-- MIDHIGH migration: step56_content_reports
-- operator-approval: CONFIRMED woojin-sim 2026-12-01
-- risk-ack: GRANT, PROTECTED
-- rollback: 신고 데이터가 아직 없거나 운영자가 보존 여부를 결정한 뒤(운영자 승인 필요) 이 파일이 만든 함수 4개(report_content, admin_report_list, admin_report_set_status, admin_report_events)와 테이블 public.content_report_events, public.content_reports 를 제거한다. 신고 기록이 사라지므로 별도 승인이 필요하다.
--
-- STEP 56: 게시글·댓글·대댓글(일반·익명라운지) 신고.
--   * public.content_reports: 신고자·대상·사유·상태·처리 기록. RLS 활성화, 정책 없음, anon/authenticated 직접 권한 없음(모든 접근은 아래 RPC 로만).
--     신고자(reporter_id)·사유·상세는 신고 대상자에게 어떤 경로로도 공개되지 않는다(대상자용 조회 RPC 없음).
--   * public.content_report_events: 관리자 처리 이력(상태 변경·사유). 같은 방식으로 직접 접근 불가.
--   * report_content: 승인 교사만. 본인 글·댓글 신고 금지(일반·익명 동일), 없는 대상·접근 불가 대상은 같은 오류로 응답,
--     같은 회원의 같은 대상 중복 신고는 유니크 인덱스로 DB 에서 차단, 회원당 24시간 20건 제한.
--     익명 대상은 anon_private 를 SECURITY DEFINER 안에서만 읽으며 작성자 식별값(post_authors/comment_authors 의 author_id)은
--     본인 여부 판정에만 쓰고 어디에도 저장·반환하지 않는다. 익명 신고 행에는 target_author_id 가 항상 NULL(CHECK).
--   * admin_report_list / admin_report_set_status / admin_report_events: public.midhigh_admins 에 있는 관리자만(기존 관리자 판정 재사용).
--     상태: pending(미처리) → reviewing(검토 중) → resolved(처리 완료) / dismissed(기각). 완료·기각·재개는 사유 필수, 이력 기록.
--     실제 글 삭제·회원 제재 집행은 STEP 57 범위이며 이 파일에는 없다.
--   * 신고 접수 시점의 제목·본문 일부(최대 300자)를 스냅샷으로 저장해 이후 글이 삭제돼도 검토할 수 있다. 신고자 탈퇴 시 reporter_id 만 NULL 이 된다.
--     법적 보존기간은 이 파일에서 정하지 않는다(운영 정책 결정 필요).
--   * 기존 STEP 41~55 테이블·함수·정책·마이그레이션은 변경하지 않는다. Realtime 게시에 추가하지 않는다.

do $$
begin
  if to_regclass('public.posts') is null or to_regclass('public.comments') is null
     or to_regclass('public.midhigh_admins') is null then
    raise exception 'step56 abort: public.posts/comments/midhigh_admins are missing';
  end if;
  if to_regclass('anon_private.posts') is null or to_regclass('anon_private.comments') is null
     or to_regclass('anon_private.post_authors') is null or to_regclass('anon_private.comment_authors') is null then
    raise exception 'step56 abort: anon_private tables are missing';
  end if;
  if to_regprocedure('public.midhigh_is_approved_peer(uuid)') is null
     or to_regprocedure('anon_private.require_teacher()') is null then
    raise exception 'step56 abort: approval helpers are missing';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name = 'parent_id') then
    raise exception 'step56 abort: STEP 55 replies migration must be applied first';
  end if;
  if to_regclass('public.content_reports') is not null or to_regclass('public.content_report_events') is not null then
    raise exception 'step56 abort: report tables already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('report_content', 'admin_report_list', 'admin_report_set_status', 'admin_report_events')
  ) then
    raise exception 'step56 abort: report functions already exist';
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------------------------------
create table public.content_reports (
  id               bigint generated always as identity primary key,
  reporter_id      uuid references auth.users (id) on delete set null,
  target_type      text not null,
  target_uuid      uuid,
  target_num       bigint,
  context_uuid     uuid,
  context_num      bigint,
  target_board     text,
  target_title     text,
  target_excerpt   text not null,
  target_author_id uuid references auth.users (id) on delete set null,
  reason           text not null,
  detail           text,
  status           text not null default 'pending',
  created_at       timestamptz not null default now(),
  reviewed_by      uuid references auth.users (id) on delete set null,
  reviewed_at      timestamptz,
  resolution_note  text,
  constraint content_reports_type_check check (target_type in ('post', 'comment', 'anon_post', 'anon_comment')),
  constraint content_reports_target_check check (
    (target_type in ('post', 'comment') and target_uuid is not null and target_num is null)
    or (target_type in ('anon_post', 'anon_comment') and target_num is not null and target_uuid is null)
  ),
  constraint content_reports_anon_author_check check (target_type in ('post', 'comment') or target_author_id is null),
  constraint content_reports_reason_check check (reason in ('abuse', 'privacy', 'spam', 'inappropriate', 'other')),
  constraint content_reports_detail_check check (
    (detail is null or char_length(detail) <= 500)
    and (reason <> 'other' or char_length(btrim(coalesce(detail, ''))) between 2 and 500)
  ),
  constraint content_reports_status_check check (status in ('pending', 'reviewing', 'resolved', 'dismissed')),
  constraint content_reports_note_check check (resolution_note is null or char_length(resolution_note) <= 1000)
);

create unique index content_reports_once_uuid_idx on public.content_reports (reporter_id, target_type, target_uuid) where target_uuid is not null;
create unique index content_reports_once_num_idx on public.content_reports (reporter_id, target_type, target_num) where target_num is not null;
create index content_reports_status_idx on public.content_reports (status, id desc);
create index content_reports_reporter_idx on public.content_reports (reporter_id, created_at desc);

create table public.content_report_events (
  id          bigint generated always as identity primary key,
  report_id   bigint not null references public.content_reports (id) on delete cascade,
  admin_id    uuid references auth.users (id) on delete set null,
  from_status text not null,
  to_status   text not null,
  note        text,
  created_at  timestamptz not null default now(),
  constraint content_report_events_status_check check (
    from_status in ('pending', 'reviewing', 'resolved', 'dismissed') and to_status in ('pending', 'reviewing', 'resolved', 'dismissed')
  ),
  constraint content_report_events_note_check check (note is null or char_length(note) <= 1000)
);

create index content_report_events_report_idx on public.content_report_events (report_id, id);

alter table public.content_reports enable row level security;
alter table public.content_report_events enable row level security;

revoke all on public.content_reports from public, anon, authenticated;
revoke all on public.content_report_events from public, anon, authenticated;
revoke all on sequence public.content_reports_id_seq from public, anon, authenticated;
revoke all on sequence public.content_report_events_id_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. 신고 접수 (승인 교사)
-- ---------------------------------------------------------------------------------------------
create function public.report_content(p_target_type text, p_target_id text, p_reason text, p_detail text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_detail  text := nullif(btrim(coalesce(p_detail, '')), '');
  v_uuid    uuid;
  v_num     bigint;
  v_ctx_uuid uuid;
  v_ctx_num  bigint;
  v_board   text;
  v_title   text;
  v_excerpt text;
  v_author  uuid;
  v_found   boolean := false;
  v_own     boolean := false;
begin
  if v_uid is null or not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'report_forbidden' using errcode = '42501';
  end if;
  if p_target_type is null or p_target_type not in ('post', 'comment', 'anon_post', 'anon_comment')
     or p_reason is null or p_reason not in ('abuse', 'privacy', 'spam', 'inappropriate', 'other')
     or p_target_id is null then
    raise exception 'report_invalid' using errcode = '22023';
  end if;
  if v_detail is not null and char_length(v_detail) > 500 then
    raise exception 'report_invalid' using errcode = '22023';
  end if;
  if p_reason = 'other' and (v_detail is null or char_length(v_detail) < 2) then
    raise exception 'report_detail_required' using errcode = '22023';
  end if;

  if p_target_type in ('post', 'comment') then
    if p_target_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'report_invalid' using errcode = '22023';
    end if;
    v_uuid := p_target_id::uuid;
  else
    if p_target_id !~ '^[0-9]{1,18}$' then
      raise exception 'report_invalid' using errcode = '22023';
    end if;
    v_num := p_target_id::bigint;
  end if;

  -- 회원별 직렬화(중복·과다 신고 경쟁 방지) 후 24시간 20건 제한
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('report:' || v_uid::text, 0));
  if (select count(*) from public.content_reports r where r.reporter_id = v_uid and r.created_at > now() - interval '24 hours') >= 20 then
    raise exception 'report_rate_limited' using errcode = '54000';
  end if;

  if p_target_type = 'post' then
    select true, p.author_id, p.board_type, p.title, left(p.content, 300)
      into v_found, v_author, v_board, v_title, v_excerpt
    from public.posts p where p.id = v_uuid;
    v_own := v_found and v_author = v_uid;
  elsif p_target_type = 'comment' then
    select true, c.author_id, c.post_id, left(c.content, 300), p.board_type
      into v_found, v_author, v_ctx_uuid, v_excerpt, v_board
    from public.comments c join public.posts p on p.id = c.post_id
    where c.id = v_uuid;
    v_own := v_found and v_author = v_uid;
  elsif p_target_type = 'anon_post' then
    select true, ap.category, ap.title, left(ap.content, 300)
      into v_found, v_board, v_title, v_excerpt
    from anon_private.posts ap where ap.id = v_num;
    v_own := v_found and exists (select 1 from anon_private.post_authors pa where pa.post_id = v_num and pa.author_id = v_uid);
    v_author := null;
  else
    select true, ac.post_id, left(ac.content, 300), ap.category
      into v_found, v_ctx_num, v_excerpt, v_board
    from anon_private.comments ac join anon_private.posts ap on ap.id = ac.post_id
    where ac.id = v_num;
    v_own := v_found and exists (select 1 from anon_private.comment_authors ca where ca.comment_id = v_num and ca.author_id = v_uid);
    v_author := null;
  end if;

  if not coalesce(v_found, false) then
    raise exception 'report_target_unavailable' using errcode = '42501';
  end if;
  if v_own then
    raise exception 'report_own_content' using errcode = '42501';
  end if;
  if p_target_type in ('anon_post', 'anon_comment') then
    v_author := null;
  end if;

  begin
    insert into public.content_reports (
      reporter_id, target_type, target_uuid, target_num, context_uuid, context_num,
      target_board, target_title, target_excerpt, target_author_id, reason, detail
    ) values (
      v_uid, p_target_type, v_uuid, v_num, v_ctx_uuid, v_ctx_num,
      v_board, v_title, coalesce(v_excerpt, ''), v_author, p_reason, v_detail
    );
  exception when unique_violation then
    raise exception 'report_duplicate' using errcode = '23505';
  end;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. 관리자 조회·처리 (public.midhigh_admins 재사용)
-- ---------------------------------------------------------------------------------------------
create function public.admin_report_list(p_status text default null, p_page integer default 1)
returns table (
  id               bigint,
  target_type      text,
  target_ref       text,
  context_ref      text,
  target_board     text,
  target_title     text,
  target_excerpt   text,
  target_author_id uuid,
  reason           text,
  detail           text,
  status           text,
  created_at       timestamptz,
  reviewed_at      timestamptz,
  resolution_note  text,
  total_count      bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := greatest(coalesce(p_page, 1), 1);
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'report_admin_only' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('pending', 'reviewing', 'resolved', 'dismissed') then
    raise exception 'report_invalid' using errcode = '22023';
  end if;
  if v_page > 10000 then
    raise exception 'report_invalid' using errcode = '22023';
  end if;

  return query
  select r.id, r.target_type,
         coalesce(r.target_uuid::text, r.target_num::text),
         coalesce(r.context_uuid::text, r.context_num::text),
         r.target_board, r.target_title, r.target_excerpt, r.target_author_id,
         r.reason, r.detail, r.status, r.created_at, r.reviewed_at, r.resolution_note,
         count(*) over ()
  from public.content_reports r
  where p_status is null or r.status = p_status
  order by r.id desc
  limit 20 offset (v_page - 1) * 20;
end
$$;

create function public.admin_report_set_status(p_report_id bigint, p_status text, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_old  text;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'report_admin_only' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('pending', 'reviewing', 'resolved', 'dismissed')
     or (v_note is not null and char_length(v_note) > 1000) then
    raise exception 'report_invalid' using errcode = '22023';
  end if;

  select r.status into v_old from public.content_reports r where r.id = p_report_id for update;
  if v_old is null then
    raise exception 'report_not_found' using errcode = 'P0002';
  end if;
  if v_old = p_status then
    raise exception 'report_no_change' using errcode = '22023';
  end if;
  -- 완료·기각, 그리고 완료·기각된 건의 재개는 처리 사유가 필수
  if (p_status in ('resolved', 'dismissed') or v_old in ('resolved', 'dismissed')) and (v_note is null or char_length(v_note) < 2) then
    raise exception 'report_note_required' using errcode = '22023';
  end if;

  update public.content_reports r
     set status = p_status,
         reviewed_by = v_uid,
         reviewed_at = now(),
         resolution_note = case when p_status in ('resolved', 'dismissed') then v_note else r.resolution_note end
   where r.id = p_report_id;

  insert into public.content_report_events (report_id, admin_id, from_status, to_status, note)
  values (p_report_id, v_uid, v_old, p_status, v_note);
end
$$;

create function public.admin_report_events(p_report_id bigint)
returns table (id bigint, from_status text, to_status text, note text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'report_admin_only' using errcode = '42501';
  end if;
  return query
  select e.id, e.from_status, e.to_status, e.note, e.created_at
  from public.content_report_events e
  where e.report_id = p_report_id
  order by e.id;
end
$$;

revoke all on function public.report_content(text, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_report_list(text, integer) from public, anon, authenticated;
revoke all on function public.admin_report_set_status(bigint, text, text) from public, anon, authenticated;
revoke all on function public.admin_report_events(bigint) from public, anon, authenticated;

grant execute on function public.report_content(text, text, text, text) to authenticated;
grant execute on function public.admin_report_list(text, integer) to authenticated;
grant execute on function public.admin_report_set_status(bigint, text, text) to authenticated;
grant execute on function public.admin_report_events(bigint) to authenticated;
