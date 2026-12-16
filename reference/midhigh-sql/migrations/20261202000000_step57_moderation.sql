-- MIDHIGH migration: step57_moderation
-- operator-approval: CONFIRMED woojin-sim 2026-12-02
-- risk-ack: GRANT, PROTECTED, RLS
-- rollback: 제재·조치 기록이 아직 없거나 운영자가 보존 여부를 결정한 뒤(운영자 승인 필요) 이 파일이 만든 트리거·정책·함수와 테이블(member_sanctions, member_sanction_events, sanction_appeals, content_moderation_actions)을 제거하고 열(posts/comments.moderation_hidden_at, anon_private.posts/comments.hidden_at)을 삭제한다. anon_get_post, anon_list_posts, anon_list_comments, anon_comment_images, notification_list 는 이 파일 이전 정의(STEP 55 이전 마이그레이션·운영 DB 원본)로 되돌려야 한다. 제재 이력이 사라지므로 별도 승인이 필요하다.

-- STEP 57: 회원 제재(경고·활동 제한)·콘텐츠 숨김/복구·이의신청.
--   * 모든 조치는 STEP 56 신고(content_reports)에 연결된 관리자 RPC 로만 실행한다. 대상 회원·콘텐츠는 신고 행에서 서버가 정하므로 클라이언트가 임의 대상을 지정할 수 없다.
--   * 익명 게시글·댓글은 숨김·복구만 가능하다. 익명 작성자 식별값은 어떤 테이블·응답에도 복사하지 않으며, 익명 작성자에 대한 회원 제재는 이 파일에 없다(익명 보호 우선, 정책 결정 필요).
--   * 활동 제한은 쓰기 경로(글·댓글·대댓글·투표·투표 생성·첨부 예약·댓글 이미지·한줄)의 DB 트리거가 auth.uid() 기준으로 강제한다. 읽기·로그인·쪽지·좋아요·이의신청은 제한하지 않는다(기본값).
--   * 제재 만료는 ends_at <= now() 로 DB 가 실시간 판정한다(별도 크론 없음). 영구 제재는 ends_at 이 NULL 이며 자동 해제되지 않고 관리자 해제·이의신청 인용으로만 풀린다.
--   * 경고 누적은 관리자 화면 요약·위험도 힌트(risk_hint, 참고용)에만 쓰이며 자동 제재·자동 영구 제재는 없다.
--   * 새 테이블은 RLS 활성화·정책 없음·anon/authenticated 직접 권한 없음이다. 신고자 정보는 대상 회원에게 어떤 응답으로도 나가지 않는다.
--   * 기존 STEP 41~56 마이그레이션은 수정하지 않는다. posts/comments 는 열 추가·트리거·제한(RESTRICTIVE) 조회 정책만 더한다.

do $$
begin
  if to_regclass('public.content_reports') is null or to_regclass('public.content_report_events') is null
     or to_regclass('public.midhigh_admins') is null or to_regclass('public.posts') is null or to_regclass('public.comments') is null then
    raise exception 'step57 abort: STEP 56 report tables or core tables are missing';
  end if;
  if to_regclass('anon_private.posts') is null or to_regclass('anon_private.comments') is null
     or to_regclass('anon_private.post_authors') is null or to_regclass('anon_private.comment_authors') is null
     or to_regclass('anon_private.comment_images') is null or to_regclass('anon_private.post_polls') is null
     or to_regclass('anon_private.post_poll_ballots') is null then
    raise exception 'step57 abort: anon_private tables are missing';
  end if;
  if to_regclass('public.oneline_posts') is null or to_regclass('public.comment_images') is null
     or to_regclass('public.post_attachment_upload_reservations') is null
     or to_regclass('public.post_polls') is null or to_regclass('public.post_poll_ballots') is null then
    raise exception 'step57 abort: write-path tables are missing';
  end if;
  if to_regprocedure('anon_private.require_teacher()') is null then
    raise exception 'step57 abort: anon_private.require_teacher() is missing';
  end if;
  if to_regclass('public.member_sanctions') is not null or to_regclass('public.member_sanction_events') is not null
     or to_regclass('public.sanction_appeals') is not null or to_regclass('public.content_moderation_actions') is not null then
    raise exception 'step57 abort: moderation tables already exist';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name in ('posts', 'comments') and column_name = 'moderation_hidden_at')
     or exists (select 1 from information_schema.columns where table_schema = 'anon_private' and table_name in ('posts', 'comments') and column_name = 'hidden_at') then
    raise exception 'step57 abort: moderation columns already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'moderation_viewer_is_admin', 'moderation_is_restricted', 'moderation_guard_write', 'moderation_guard_public_child',
      'moderation_guard_anon_child', 'moderation_protect_hidden', 'admin_report_apply_sanction', 'admin_report_set_content_hidden',
      'admin_sanction_lift', 'admin_report_context', 'admin_report_member_sanctions', 'admin_appeal_list', 'admin_appeal_decide',
      'my_sanctions', 'my_moderation_notices', 'sanction_appeal_submit'
    )
  ) then
    raise exception 'step57 abort: moderation functions already exist';
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------------------------------
create table public.member_sanctions (
  id               bigint generated always as identity primary key,
  user_id          uuid not null references auth.users (id) on delete cascade,
  kind             text not null,
  duration_code    text,
  reason           text not null,
  starts_at        timestamptz not null default now(),
  ends_at          timestamptz,
  source_report_id bigint references public.content_reports (id) on delete set null,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  lifted_at        timestamptz,
  lifted_by        uuid references auth.users (id) on delete set null,
  lift_reason      text,
  constraint member_sanctions_kind_check check (kind in ('warning', 'restriction')),
  constraint member_sanctions_duration_check check (
    (kind = 'warning' and duration_code is null and ends_at is null)
    or (kind = 'restriction' and duration_code in ('1d', '3d', '7d', '30d', 'permanent')
        and ((duration_code = 'permanent' and ends_at is null) or (duration_code <> 'permanent' and ends_at is not null and ends_at > starts_at)))
  ),
  constraint member_sanctions_reason_check check (char_length(btrim(reason)) between 2 and 500),
  constraint member_sanctions_lift_reason_check check (lift_reason is null or char_length(lift_reason) <= 500)
);

create index member_sanctions_user_idx on public.member_sanctions (user_id, id desc);
create index member_sanctions_active_restriction_idx on public.member_sanctions (user_id) where kind = 'restriction' and lifted_at is null;
-- 같은 신고에서 같은 종류의 유효한 조치는 하나만 허용한다(중복·경합 처리 방지).
create unique index member_sanctions_report_once_idx on public.member_sanctions (source_report_id, kind) where source_report_id is not null and lifted_at is null;

create table public.member_sanction_events (
  id          bigint generated always as identity primary key,
  sanction_id bigint not null references public.member_sanctions (id) on delete cascade,
  action      text not null,
  actor_id    uuid references auth.users (id) on delete set null,
  note        text,
  created_at  timestamptz not null default now(),
  constraint member_sanction_events_action_check check (action in ('apply', 'lift', 'appeal', 'appeal_accepted', 'appeal_rejected')),
  constraint member_sanction_events_note_check check (note is null or char_length(note) <= 1000)
);

create index member_sanction_events_sanction_idx on public.member_sanction_events (sanction_id, id);

create table public.sanction_appeals (
  id            bigint generated always as identity primary key,
  sanction_id   bigint not null unique references public.member_sanctions (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  message       text not null,
  status        text not null default 'open',
  decision_note text,
  decided_by    uuid references auth.users (id) on delete set null,
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  constraint sanction_appeals_message_check check (char_length(btrim(message)) between 10 and 1000),
  constraint sanction_appeals_status_check check (status in ('open', 'accepted', 'rejected')),
  constraint sanction_appeals_note_check check (decision_note is null or char_length(decision_note) <= 1000)
);

create index sanction_appeals_status_idx on public.sanction_appeals (status, id desc);
create index sanction_appeals_user_idx on public.sanction_appeals (user_id, status);

create table public.content_moderation_actions (
  id          bigint generated always as identity primary key,
  target_type text not null,
  target_uuid uuid,
  target_num  bigint,
  action      text not null,
  reason      text not null,
  admin_id    uuid references auth.users (id) on delete set null,
  report_id   bigint references public.content_reports (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint content_moderation_actions_type_check check (target_type in ('post', 'comment', 'anon_post', 'anon_comment')),
  constraint content_moderation_actions_target_check check (
    (target_type in ('post', 'comment') and target_uuid is not null and target_num is null)
    or (target_type in ('anon_post', 'anon_comment') and target_num is not null and target_uuid is null)
  ),
  constraint content_moderation_actions_action_check check (action in ('hide', 'restore')),
  constraint content_moderation_actions_reason_check check (char_length(btrim(reason)) between 2 and 500)
);

create index content_moderation_actions_uuid_idx on public.content_moderation_actions (target_type, target_uuid, id desc) where target_uuid is not null;
create index content_moderation_actions_num_idx on public.content_moderation_actions (target_type, target_num, id desc) where target_num is not null;

alter table public.member_sanctions enable row level security;
alter table public.member_sanction_events enable row level security;
alter table public.sanction_appeals enable row level security;
alter table public.content_moderation_actions enable row level security;

revoke all on public.member_sanctions from public, anon, authenticated;
revoke all on public.member_sanction_events from public, anon, authenticated;
revoke all on public.sanction_appeals from public, anon, authenticated;
revoke all on public.content_moderation_actions from public, anon, authenticated;
revoke all on sequence public.member_sanctions_id_seq from public, anon, authenticated;
revoke all on sequence public.member_sanction_events_id_seq from public, anon, authenticated;
revoke all on sequence public.sanction_appeals_id_seq from public, anon, authenticated;
revoke all on sequence public.content_moderation_actions_id_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. 숨김 상태 열 (삭제가 아니라 노출 차단. 본문·첨부파일은 그대로 보존한다)
-- ---------------------------------------------------------------------------------------------
alter table public.posts add column moderation_hidden_at timestamptz;
alter table public.comments add column moderation_hidden_at timestamptz;
alter table anon_private.posts add column hidden_at timestamptz;
alter table anon_private.comments add column hidden_at timestamptz;

-- ---------------------------------------------------------------------------------------------
-- 3. 판정 함수와 쓰기 차단 트리거
-- ---------------------------------------------------------------------------------------------
-- 호출자 본인의 관리자 여부만 알려 준다(RLS 정책에서 쓰기 위해 authenticated 에 실행 권한 부여).
create function public.moderation_viewer_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.midhigh_admins a where a.user_id = auth.uid())
$$;

-- 현재 시각 기준 유효한 활동 제한 여부. 만료 시각이 지나면 별도 작업 없이 false 가 된다. 트리거(SECURITY DEFINER)에서만 호출한다.
create function public.moderation_is_restricted(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.member_sanctions s
    where s.user_id = p_user_id and s.kind = 'restriction' and s.lifted_at is null
      and s.starts_at <= now() and (s.ends_at is null or s.ends_at > now())
  )
$$;

create function public.moderation_guard_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and public.moderation_is_restricted(auth.uid()) then
    raise exception '활동이 제한된 계정입니다. 제재·조치 안내에서 종료 시각을 확인해 주세요. (sanction_restricted)' using errcode = '42501';
  end if;
  return new;
end
$$;

create function public.moderation_guard_public_child()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and public.moderation_is_restricted(auth.uid()) then
    raise exception '활동이 제한된 계정입니다. 제재·조치 안내에서 종료 시각을 확인해 주세요. (sanction_restricted)' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and exists (select 1 from public.posts p where p.id = new.post_id and p.moderation_hidden_at is not null) then
    raise exception 'moderation_target_hidden' using errcode = '42501';
  end if;
  return new;
end
$$;

create function public.moderation_guard_anon_child()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and public.moderation_is_restricted(auth.uid()) then
    raise exception '활동이 제한된 계정입니다. 제재·조치 안내에서 종료 시각을 확인해 주세요. (sanction_restricted)' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and exists (select 1 from anon_private.posts p where p.id = new.post_id and p.hidden_at is not null) then
    raise exception 'moderation_target_hidden' using errcode = '42501';
  end if;
  return new;
end
$$;

-- 회원(authenticated/anon 역할)이 자기 글·댓글의 숨김 열을 직접 바꾸지 못하게 한다. 관리자 RPC(SECURITY DEFINER, 소유자 역할)만 바꿀 수 있다.
create function public.moderation_protect_hidden()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.moderation_hidden_at := null;
    elsif new.moderation_hidden_at is distinct from old.moderation_hidden_at then
      raise exception 'moderation_forbidden' using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.moderation_is_restricted(uuid) from public, anon, authenticated;
revoke all on function public.moderation_guard_write() from public, anon, authenticated;
revoke all on function public.moderation_guard_public_child() from public, anon, authenticated;
revoke all on function public.moderation_guard_anon_child() from public, anon, authenticated;
revoke all on function public.moderation_protect_hidden() from public, anon, authenticated;
revoke all on function public.moderation_viewer_is_admin() from public, anon, authenticated;
grant execute on function public.moderation_viewer_is_admin() to authenticated;

-- 일반 글·댓글·대댓글 / 한줄 / 첨부 예약 / 댓글 이미지
create trigger moderation_guard_posts
  before insert or update of title, content, content_rich, board_type, category, subcategory, question_topic, question_subject_group, question_subject
  on public.posts for each row execute function public.moderation_guard_write();
create trigger moderation_guard_comments
  before insert or update of content, post_id, parent_id
  on public.comments for each row execute function public.moderation_guard_public_child();
create trigger moderation_guard_oneline
  before insert on public.oneline_posts for each row execute function public.moderation_guard_write();
create trigger moderation_guard_reservations
  before insert on public.post_attachment_upload_reservations for each row execute function public.moderation_guard_write();
create trigger moderation_guard_comment_images
  before insert on public.comment_images for each row execute function public.moderation_guard_write();
-- 투표 생성·참여(일반)
create trigger moderation_guard_polls
  before insert on public.post_polls for each row execute function public.moderation_guard_public_child();
create trigger moderation_guard_ballots
  before insert on public.post_poll_ballots for each row execute function public.moderation_guard_public_child();
-- 익명라운지 글·댓글·대댓글·투표·댓글 이미지. 익명 테이블에는 작성자 열이 없으므로 호출자 auth.uid() 로 판정한다.
create trigger moderation_guard_anon_posts
  before insert or update of title, content, category
  on anon_private.posts for each row execute function public.moderation_guard_write();
create trigger moderation_guard_anon_comments
  before insert or update of content
  on anon_private.comments for each row execute function public.moderation_guard_anon_child();
create trigger moderation_guard_anon_comment_images
  before insert on anon_private.comment_images for each row execute function public.moderation_guard_write();
create trigger moderation_guard_anon_polls
  before insert on anon_private.post_polls for each row execute function public.moderation_guard_anon_child();
create trigger moderation_guard_anon_ballots
  before insert on anon_private.post_poll_ballots for each row execute function public.moderation_guard_anon_child();

create trigger moderation_protect_posts
  before insert or update on public.posts for each row execute function public.moderation_protect_hidden();
create trigger moderation_protect_comments
  before insert or update on public.comments for each row execute function public.moderation_protect_hidden();

-- ---------------------------------------------------------------------------------------------
-- 4. 숨김 콘텐츠 조회 차단 (일반 회원). 작성자 본인도 목록·상세에서는 보이지 않고 my_moderation_notices 로 조치 안내를 받는다.
-- ---------------------------------------------------------------------------------------------
create policy moderation_hidden_posts on public.posts
  as restrictive for select to authenticated
  using (moderation_hidden_at is null or (select public.moderation_viewer_is_admin()));

-- 정책 안의 서브쿼리는 호출자 RLS 를 받아 숨김 글을 '없는 글'로 오판하므로, 숨김 판정은 SECURITY DEFINER 헬퍼로 한다.
-- 의미: 글이 숨김 상태이고 호출자가 관리자가 아니다. 숨김 글의 댓글·대댓글·이미지·투표를 일반 회원에게서 함께 가리는 데 쓴다.
create function public.moderation_post_hidden_from_me(p_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.posts p where p.id = p_post_id and p.moderation_hidden_at is not null)
     and not exists (select 1 from public.midhigh_admins a where a.user_id = auth.uid())
$$;

-- 익명 글 숨김 판정(bigint). 익명 RPC 와 anon-comment-images 스토리지 정책이 쓴다.
create function public.moderation_anon_post_hidden_from_me(p_post_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from anon_private.posts p where p.id = p_post_id and p.hidden_at is not null)
     and not exists (select 1 from public.midhigh_admins a where a.user_id = auth.uid())
$$;

-- anon-comment-images 객체(경로에 댓글 ID 가 없음)가 숨김 글·숨김 댓글에 속하는지 판정한다. 일반 회원에게만 true.
create function public.moderation_anon_image_hidden_from_me(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from anon_private.comment_images ci
    join anon_private.comments c on c.id = ci.comment_id
    join anon_private.posts p on p.id = c.post_id
    where ci.storage_path = p_path and (c.hidden_at is not null or p.hidden_at is not null)
  ) and not exists (select 1 from public.midhigh_admins a where a.user_id = auth.uid())
$$;

revoke all on function public.moderation_post_hidden_from_me(uuid) from public, anon, authenticated;
revoke all on function public.moderation_anon_post_hidden_from_me(bigint) from public, anon, authenticated;
revoke all on function public.moderation_anon_image_hidden_from_me(text) from public, anon, authenticated;
grant execute on function public.moderation_post_hidden_from_me(uuid) to authenticated;
grant execute on function public.moderation_anon_post_hidden_from_me(bigint) to authenticated;
grant execute on function public.moderation_anon_image_hidden_from_me(text) to authenticated;

-- 댓글: 댓글 자체가 숨김이거나 부모 글이 숨김이면 일반 회원에게 보이지 않는다.
create policy moderation_hidden_comments on public.comments
  as restrictive for select to authenticated
  using (
    (select public.moderation_viewer_is_admin())
    or (moderation_hidden_at is null and not (select public.moderation_post_hidden_from_me(post_id)))
  );

-- 댓글 이미지 메타데이터: 부모 댓글이 호출자에게 보일 때만 보인다(comments 의 RLS 가 숨김 댓글·숨김 글의 댓글을 걸러 준다).
create policy moderation_hidden_comment_images on public.comment_images
  as restrictive for select to authenticated
  using (exists (select 1 from public.comments c where c.id = comment_images.comment_id));

-- 댓글 이미지 파일(Storage). 업로드는 서버(서비스 키)만 하므로 영향이 없다. 다른 버킷은 조건식 때문에 통과한다.
create policy moderation_hidden_comment_image_objects on storage.objects
  as restrictive for select to authenticated
  using (
    bucket_id <> 'comment-images'
    or exists (
      select 1 from public.comments c
      where c.id = case
        when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then ((storage.foldername(name))[2])::uuid
      end
    )
  );

create policy moderation_hidden_anon_comment_image_objects on storage.objects
  as restrictive for select to authenticated
  using (bucket_id <> 'anon-comment-images' or not (select public.moderation_anon_image_hidden_from_me(name)));

-- 투표 조회: 숨김 글이면 일반 회원에게는 투표가 없는 것처럼(null) 응답한다. 시그니처·반환값·본문은 STEP 54 와 같고 숨김 판정 한 줄만 추가했다.
create or replace function public.poll_get(p_post_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_poll record;
begin
  if v_uid is null then
    raise exception 'poll_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'poll_teacher_required' using errcode = '42501';
  end if;
  if public.moderation_post_hidden_from_me(p_post_id) then
    return null;
  end if;

  select pp.multiple, pp.ends_at into v_poll
  from public.post_polls pp join public.posts p on p.id = pp.post_id
  where pp.post_id = p_post_id and p.board_type not in ('welcome', 'oneline');
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'multiple', v_poll.multiple,
    'ends_at', v_poll.ends_at,
    'closed', v_poll.ends_at <= now(),
    'total_voters', (select count(*) from public.post_poll_ballots b where b.post_id = p_post_id),
    'options', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'label', o.label,
        'votes', (select count(*) from public.post_poll_votes v where v.option_id = o.id)
      ) order by o.sort_order), '[]'::jsonb)
      from public.post_poll_options o where o.post_id = p_post_id
    ),
    'my_option_ids', (
      select coalesce(jsonb_agg(v.option_id order by v.option_id), '[]'::jsonb)
      from public.post_poll_votes v where v.post_id = p_post_id and v.user_id = v_uid
    )
  );
end
$$;

create or replace function public.anon_poll_get(p_post_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := anon_private.require_teacher();
  v_poll record;
begin
  if public.moderation_anon_post_hidden_from_me(p_post_id) then
    return null;
  end if;

  select pp.multiple, pp.ends_at into v_poll
  from anon_private.post_polls pp
  where pp.post_id = p_post_id;
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'multiple', v_poll.multiple,
    'ends_at', v_poll.ends_at,
    'closed', v_poll.ends_at <= now(),
    'total_voters', (select count(*) from anon_private.post_poll_ballots b where b.post_id = p_post_id),
    'options', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'label', o.label,
        'votes', (select count(*) from anon_private.post_poll_votes v where v.option_id = o.id)
      ) order by o.sort_order), '[]'::jsonb)
      from anon_private.post_poll_options o where o.post_id = p_post_id
    ),
    'my_option_ids', (
      select coalesce(jsonb_agg(v.option_id order by v.option_id), '[]'::jsonb)
      from anon_private.post_poll_votes v where v.post_id = p_post_id and v.voter_id = v_uid
    )
  );
end
$$;

-- 익명라운지 조회 RPC(정의는 기존과 같고 hidden_at 조건만 추가)
create or replace function public.anon_get_post(p_post_id bigint)
 returns table(id bigint, category text, title text, content text, created_at timestamp with time zone, updated_at timestamp with time zone, is_mine boolean)
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
  select
    ap.id, ap.category, ap.title, ap.content, ap.created_at, ap.updated_at,
    exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid)
  from anon_private.posts ap
  where ap.id = p_post_id and (ap.hidden_at is null or public.moderation_viewer_is_admin());
end
$function$;

create or replace function public.anon_list_comments(p_post_id bigint)
 returns table(id bigint, content text, created_at timestamp with time zone, updated_at timestamp with time zone, author_label text, is_mine boolean)
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
  select
    ac.id,
    ac.content,
    ac.created_at,
    ac.updated_at,
    case
      when ca.author_id is not null and ca.author_id = pa.author_id then '게시글 작성자'
      else '익명' || coalesce(al.alias_no::text, '?')
    end,
    coalesce(ca.author_id = v_uid, false)
  from anon_private.comments ac
  -- 탈퇴(auth.users 삭제)로 매핑 행이 사라져도 댓글이 목록에서 사라지지 않도록 left join
  left join anon_private.comment_authors ca on ca.comment_id = ac.id
  left join anon_private.post_authors pa on pa.post_id = ac.post_id
  left join anon_private.comment_aliases al on al.post_id = ac.post_id and al.author_id = ca.author_id
  where ac.post_id = p_post_id
    and not public.moderation_anon_post_hidden_from_me(p_post_id)
    and (ac.hidden_at is null or public.moderation_viewer_is_admin())
  order by ac.id asc;
end
$function$;

create or replace function public.anon_list_posts(p_category text default null::text, p_query text default null::text, p_page integer default 1)
 returns table(id bigint, category text, title text, excerpt text, created_at timestamp with time zone, comment_count bigint, is_mine boolean, total_count bigint)
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid   uuid := anon_private.require_teacher();
  v_page  integer := greatest(coalesce(p_page, 1), 1);
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_like  text;
begin
  if p_category is not null and p_category not in ('free', 'worry', 'question') then
    raise exception 'anon_invalid_category' using errcode = '22023';
  end if;
  -- offset 계산의 정수 오버플로·비정상적으로 큰 offset 방지 (조용히 보정하지 않고 거부)
  if v_page > 10000 then
    raise exception 'anon_invalid_page' using errcode = '22023';
  end if;
  if v_query is not null then
    if char_length(v_query) > 100 then
      raise exception 'anon_invalid_query' using errcode = '22023';
    end if;
    v_like := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
  select
    ap.id,
    ap.category,
    ap.title,
    left(ap.content, 120),
    ap.created_at,
    (select count(*) from anon_private.comments ac where ac.post_id = ap.id and ac.hidden_at is null),
    exists (select 1 from anon_private.post_authors pa where pa.post_id = ap.id and pa.author_id = v_uid),
    count(*) over ()
  from anon_private.posts ap
  where ap.hidden_at is null
    and (p_category is null or ap.category = p_category)
    and (v_like is null or ap.title ilike v_like or ap.content ilike v_like)
  order by ap.id desc
  limit 10 offset (v_page - 1) * 10;
end
$function$;

create or replace function public.anon_comment_images(p_post_id bigint)
 returns table(comment_id bigint, image_path text)
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
    select ci.comment_id, ci.storage_path
    from anon_private.comment_images ci join anon_private.comments c on c.id = ci.comment_id
    where c.post_id = p_post_id
      and not public.moderation_anon_post_hidden_from_me(p_post_id)
      and (c.hidden_at is null or public.moderation_viewer_is_admin());
end
$function$;

-- 알림 목록: 숨겨진 글·댓글에 대한 알림은 일반 회원에게 보이지 않는다(반환 열·정렬·개수 제한은 기존과 같다).
create or replace function public.notification_list()
 returns table(id bigint, kind text, actor_id uuid, post_id uuid, board_type text, post_title text, created_at timestamp with time zone, read_at timestamp with time zone, dm_id bigint)
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  return query
  select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at, n.read_at, n.dm_id
  from public.notifications n
  left join public.posts p on p.id = n.post_id
  left join public.comments c on c.id = n.comment_id
  where n.recipient_id = v_uid
    and (n.kind in ('follow', 'message') or (p.board_type in ('free', 'welcome', 'question') and p.moderation_hidden_at is null and c.moderation_hidden_at is null))
  order by n.created_at desc, n.id desc
  limit 30;
end
$function$;

-- ---------------------------------------------------------------------------------------------
-- 5. 관리자 조치 (신고에 연결, 사유·이력 필수)
-- ---------------------------------------------------------------------------------------------
create function public.admin_report_apply_sanction(p_report_id bigint, p_kind text, p_duration text, p_reason text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_rep     public.content_reports%rowtype;
  v_ends    timestamptz;
  v_id      bigint;
  v_label   text;
  v_to      text;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  if p_kind not in ('warning', 'restriction') then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if p_kind = 'warning' and p_duration is not null then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if p_kind = 'restriction' and (p_duration is null or p_duration not in ('1d', '3d', '7d', '30d', 'permanent')) then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if char_length(v_reason) < 2 or char_length(v_reason) > 500 then
    raise exception 'moderation_reason_required' using errcode = '22023';
  end if;
  -- 영구 제한은 피해가 크므로 더 구체적인 사유(10자 이상)를 요구한다.
  if p_duration = 'permanent' and char_length(v_reason) < 10 then
    raise exception 'moderation_reason_required' using errcode = '22023';
  end if;

  select * into v_rep from public.content_reports r where r.id = p_report_id for update;
  if not found then
    raise exception 'moderation_not_found' using errcode = 'P0002';
  end if;
  if v_rep.status = 'dismissed' then
    raise exception 'moderation_report_dismissed' using errcode = '22023';
  end if;
  -- 익명 신고(또는 탈퇴한 작성자)에는 대상 회원이 없다. 익명 작성자는 식별하지 않는다.
  if v_rep.target_author_id is null then
    raise exception 'moderation_anon_target' using errcode = '22023';
  end if;
  if v_rep.target_author_id = v_uid then
    raise exception 'moderation_self_target' using errcode = '42501';
  end if;
  if exists (select 1 from public.midhigh_admins a where a.user_id = v_rep.target_author_id) then
    raise exception 'moderation_admin_target' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sanction:' || v_rep.target_author_id::text, 0));
  if p_kind = 'restriction' and public.moderation_is_restricted(v_rep.target_author_id) then
    raise exception 'sanction_duplicate' using errcode = '23505';
  end if;

  v_ends := case p_duration
    when '1d' then now() + interval '1 day'
    when '3d' then now() + interval '3 days'
    when '7d' then now() + interval '7 days'
    when '30d' then now() + interval '30 days'
    else null
  end;

  begin
    insert into public.member_sanctions (user_id, kind, duration_code, reason, starts_at, ends_at, source_report_id, created_by)
    values (v_rep.target_author_id, p_kind, p_duration, v_reason, now(), v_ends, p_report_id, v_uid)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'sanction_duplicate' using errcode = '23505';
  end;

  insert into public.member_sanction_events (sanction_id, actor_id, action, note) values (v_id, v_uid, 'apply', v_reason);

  v_label := case when p_kind = 'warning' then '경고 부여' else '활동 제한(' || p_duration || ') 부여' end;
  v_to := case when v_rep.status = 'pending' then 'reviewing' else v_rep.status end;
  if v_rep.status = 'pending' then
    update public.content_reports set status = 'reviewing', reviewed_by = v_uid, reviewed_at = now() where id = p_report_id;
  end if;
  insert into public.content_report_events (report_id, admin_id, from_status, to_status, note)
  values (p_report_id, v_uid, v_rep.status, v_to, left('[조치] ' || v_label || ' #' || v_id::text || ': ' || v_reason, 1000));

  return v_id;
end
$$;

create function public.admin_report_set_content_hidden(p_report_id bigint, p_hidden boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_rep    public.content_reports%rowtype;
  v_cur    timestamptz;
  v_found  boolean;
  v_to     text;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  if p_hidden is null then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if char_length(v_reason) < 2 or char_length(v_reason) > 500 then
    raise exception 'moderation_reason_required' using errcode = '22023';
  end if;

  select * into v_rep from public.content_reports r where r.id = p_report_id for update;
  if not found then
    raise exception 'moderation_not_found' using errcode = 'P0002';
  end if;
  if v_rep.status = 'dismissed' then
    raise exception 'moderation_report_dismissed' using errcode = '22023';
  end if;

  if v_rep.target_type = 'post' then
    select p.moderation_hidden_at into v_cur from public.posts p where p.id = v_rep.target_uuid for update;
    v_found := found;
  elsif v_rep.target_type = 'comment' then
    select c.moderation_hidden_at into v_cur from public.comments c where c.id = v_rep.target_uuid for update;
    v_found := found;
  elsif v_rep.target_type = 'anon_post' then
    select p.hidden_at into v_cur from anon_private.posts p where p.id = v_rep.target_num for update;
    v_found := found;
  else
    select c.hidden_at into v_cur from anon_private.comments c where c.id = v_rep.target_num for update;
    v_found := found;
  end if;
  if not v_found then
    raise exception 'moderation_target_gone' using errcode = 'P0002';
  end if;
  if (v_cur is not null) = p_hidden then
    raise exception 'moderation_no_change' using errcode = '22023';
  end if;

  if v_rep.target_type = 'post' then
    update public.posts set moderation_hidden_at = case when p_hidden then now() else null end where id = v_rep.target_uuid;
  elsif v_rep.target_type = 'comment' then
    update public.comments set moderation_hidden_at = case when p_hidden then now() else null end where id = v_rep.target_uuid;
  elsif v_rep.target_type = 'anon_post' then
    update anon_private.posts set hidden_at = case when p_hidden then now() else null end where id = v_rep.target_num;
  else
    update anon_private.comments set hidden_at = case when p_hidden then now() else null end where id = v_rep.target_num;
  end if;

  insert into public.content_moderation_actions (target_type, target_uuid, target_num, action, reason, admin_id, report_id)
  values (v_rep.target_type, v_rep.target_uuid, v_rep.target_num, case when p_hidden then 'hide' else 'restore' end, v_reason, v_uid, p_report_id);

  v_to := case when v_rep.status = 'pending' then 'reviewing' else v_rep.status end;
  if v_rep.status = 'pending' then
    update public.content_reports set status = 'reviewing', reviewed_by = v_uid, reviewed_at = now() where id = p_report_id;
  end if;
  insert into public.content_report_events (report_id, admin_id, from_status, to_status, note)
  values (p_report_id, v_uid, v_rep.status, v_to, left('[조치] ' || case when p_hidden then '콘텐츠 숨김' else '콘텐츠 복구' end || ': ' || v_reason, 1000));
end
$$;

create function public.admin_sanction_lift(p_sanction_id bigint, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_rep    bigint;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  if char_length(v_reason) < 2 or char_length(v_reason) > 500 then
    raise exception 'moderation_reason_required' using errcode = '22023';
  end if;
  update public.member_sanctions
     set lifted_at = now(), lifted_by = v_uid, lift_reason = v_reason
   where id = p_sanction_id and lifted_at is null
   returning source_report_id into v_rep;
  if not found then
    raise exception 'moderation_no_change' using errcode = '22023';
  end if;
  insert into public.member_sanction_events (sanction_id, actor_id, action, note) values (p_sanction_id, v_uid, 'lift', v_reason);
  if v_rep is not null then
    insert into public.content_report_events (report_id, admin_id, from_status, to_status, note)
    select r.id, v_uid, r.status, r.status, left('[조치] 제재 #' || p_sanction_id::text || ' 해제: ' || v_reason, 1000)
    from public.content_reports r where r.id = v_rep;
  end if;
end
$$;

-- 신고 한 건에 대한 요약(관리자 전용). risk_hint 는 단순 규칙 기반 참고값이며 어떤 조치도 자동 집행하지 않는다(STEP 58~60 자동 분류의 확장 지점).
create function public.admin_report_context(p_report_id bigint)
returns table (
  target_hidden boolean,
  target_gone boolean,
  same_target_reports integer,
  can_sanction boolean,
  author_active_warnings integer,
  author_restricted boolean,
  author_restriction_ends_at timestamptz,
  author_report_count integer,
  risk_hint text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid    uuid := auth.uid();
  v_rep    public.content_reports%rowtype;
  v_hidden timestamptz;
  v_found  boolean;
  v_same   integer;
  v_warn   integer := 0;
  v_rest   boolean := false;
  v_ends   timestamptz;
  v_count  integer := 0;
  v_can    boolean := false;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  select * into v_rep from public.content_reports r where r.id = p_report_id;
  if not found then
    raise exception 'moderation_not_found' using errcode = 'P0002';
  end if;

  if v_rep.target_type = 'post' then
    select p.moderation_hidden_at into v_hidden from public.posts p where p.id = v_rep.target_uuid;
  elsif v_rep.target_type = 'comment' then
    select c.moderation_hidden_at into v_hidden from public.comments c where c.id = v_rep.target_uuid;
  elsif v_rep.target_type = 'anon_post' then
    select p.hidden_at into v_hidden from anon_private.posts p where p.id = v_rep.target_num;
  else
    select c.hidden_at into v_hidden from anon_private.comments c where c.id = v_rep.target_num;
  end if;
  v_found := found;

  select count(*)::integer into v_same from public.content_reports r
  where r.target_type = v_rep.target_type and r.target_uuid is not distinct from v_rep.target_uuid and r.target_num is not distinct from v_rep.target_num;

  if v_rep.target_author_id is not null then
    v_can := v_rep.target_author_id <> v_uid and not exists (select 1 from public.midhigh_admins a where a.user_id = v_rep.target_author_id);
    select count(*)::integer into v_warn from public.member_sanctions s
      where s.user_id = v_rep.target_author_id and s.kind = 'warning' and s.lifted_at is null;
    select s.ends_at into v_ends from public.member_sanctions s
      where s.user_id = v_rep.target_author_id and s.kind = 'restriction' and s.lifted_at is null
        and s.starts_at <= now() and (s.ends_at is null or s.ends_at > now())
      order by s.ends_at desc nulls first limit 1;
    v_rest := found;
    select count(*)::integer into v_count from public.content_reports r
      where r.target_author_id = v_rep.target_author_id and r.status <> 'dismissed';
  end if;

  return query select
    v_hidden is not null,
    not v_found,
    v_same,
    v_can,
    v_warn,
    v_rest,
    v_ends,
    v_count,
    case
      when v_same >= 3 or v_warn >= 2 then 'high'
      when v_same >= 2 or v_warn >= 1 or v_count >= 3 then 'medium'
      else 'low'
    end;
end
$$;

-- 신고 대상 회원의 제재 이력(관리자 전용). 대상 회원은 신고 행에서 서버가 정하며 익명 신고에는 없다.
create function public.admin_report_member_sanctions(p_report_id bigint)
returns table (
  id bigint,
  kind text,
  duration_code text,
  reason text,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  source_report_id bigint,
  created_at timestamptz,
  lifted_at timestamptz,
  lift_reason text,
  appeal_status text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid  uuid := auth.uid();
  v_user uuid;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  select r.target_author_id into v_user from public.content_reports r where r.id = p_report_id;
  if not found then
    raise exception 'moderation_not_found' using errcode = 'P0002';
  end if;
  if v_user is null then
    return;
  end if;
  return query
  select s.id, s.kind, s.duration_code, s.reason, s.starts_at, s.ends_at,
         case
           when s.lifted_at is not null then 'lifted'
           when s.kind = 'restriction' and s.ends_at is not null and s.ends_at <= now() then 'expired'
           else 'active'
         end,
         s.source_report_id, s.created_at, s.lifted_at, s.lift_reason, ap.status
  from public.member_sanctions s
  left join public.sanction_appeals ap on ap.sanction_id = s.id
  where s.user_id = v_user
  order by s.id desc
  limit 30;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. 회원 본인용 (제재 내역·숨김 안내·이의신청). 신고자·관리자 식별값은 반환하지 않는다.
-- ---------------------------------------------------------------------------------------------
create function public.my_sanctions()
returns table (
  id bigint,
  kind text,
  duration_code text,
  reason text,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  created_at timestamptz,
  lifted_at timestamptz,
  lift_reason text,
  appeal_id bigint,
  appeal_status text,
  appeal_decision_note text,
  appeal_decided_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'moderation_login_required' using errcode = '28000';
  end if;
  return query
  select s.id, s.kind, s.duration_code, s.reason, s.starts_at, s.ends_at,
         case
           when s.lifted_at is not null then 'lifted'
           when s.kind = 'restriction' and s.ends_at is not null and s.ends_at <= now() then 'expired'
           else 'active'
         end,
         s.created_at, s.lifted_at, s.lift_reason, ap.id, ap.status, ap.decision_note, ap.decided_at
  from public.member_sanctions s
  left join public.sanction_appeals ap on ap.sanction_id = s.id
  where s.user_id = v_uid
  order by s.id desc
  limit 50;
end
$$;

create function public.my_moderation_notices()
returns table (
  target_type text,
  target_id text,
  title text,
  reason text,
  hidden_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'moderation_login_required' using errcode = '28000';
  end if;
  return query
  select t.target_type, t.target_id, t.title, t.reason, t.hidden_at
  from (
    select 'post'::text as target_type, p.id::text as target_id, p.title as title,
           coalesce((select a.reason from public.content_moderation_actions a where a.target_type = 'post' and a.target_uuid = p.id and a.action = 'hide' order by a.id desc limit 1), '') as reason,
           p.moderation_hidden_at as hidden_at
    from public.posts p where p.author_id = v_uid and p.moderation_hidden_at is not null
    union all
    select 'comment'::text, c.id::text, left(c.content, 60),
           coalesce((select a.reason from public.content_moderation_actions a where a.target_type = 'comment' and a.target_uuid = c.id and a.action = 'hide' order by a.id desc limit 1), ''),
           c.moderation_hidden_at
    from public.comments c where c.author_id = v_uid and c.moderation_hidden_at is not null
    union all
    select 'anon_post'::text, ap.id::text, ap.title,
           coalesce((select a.reason from public.content_moderation_actions a where a.target_type = 'anon_post' and a.target_num = ap.id and a.action = 'hide' order by a.id desc limit 1), ''),
           ap.hidden_at
    from anon_private.posts ap join anon_private.post_authors pa on pa.post_id = ap.id
    where pa.author_id = v_uid and ap.hidden_at is not null
    union all
    select 'anon_comment'::text, ac.id::text, left(ac.content, 60),
           coalesce((select a.reason from public.content_moderation_actions a where a.target_type = 'anon_comment' and a.target_num = ac.id and a.action = 'hide' order by a.id desc limit 1), ''),
           ac.hidden_at
    from anon_private.comments ac join anon_private.comment_authors ca on ca.comment_id = ac.id
    where ca.author_id = v_uid and ac.hidden_at is not null
  ) t
  order by t.hidden_at desc
  limit 50;
end
$$;

create function public.sanction_appeal_submit(p_sanction_id bigint, p_message text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_message text := btrim(coalesce(p_message, ''));
  v_id      bigint;
begin
  if v_uid is null then
    raise exception 'moderation_login_required' using errcode = '28000';
  end if;
  if char_length(v_message) < 10 or char_length(v_message) > 1000 then
    raise exception 'appeal_message_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('appeal:' || v_uid::text, 0));
  -- 본인 제재만, 해제되지 않은 것만 이의신청할 수 있다. 남의 제재 번호와 없는 번호는 같은 오류로 응답한다.
  if not exists (select 1 from public.member_sanctions s where s.id = p_sanction_id and s.user_id = v_uid and s.lifted_at is null) then
    raise exception 'appeal_not_found' using errcode = '42501';
  end if;
  if (select count(*) from public.sanction_appeals ap where ap.user_id = v_uid and ap.status = 'open') >= 5 then
    raise exception 'appeal_rate_limited' using errcode = '54000';
  end if;
  begin
    insert into public.sanction_appeals (sanction_id, user_id, message) values (p_sanction_id, v_uid, v_message) returning id into v_id;
  exception when unique_violation then
    raise exception 'appeal_duplicate' using errcode = '23505';
  end;
  insert into public.member_sanction_events (sanction_id, actor_id, action, note) values (p_sanction_id, v_uid, 'appeal', null);
  return v_id;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. 이의신청 관리자 검토
-- ---------------------------------------------------------------------------------------------
create function public.admin_appeal_list(p_status text default null, p_page integer default 1)
returns table (
  id bigint,
  sanction_id bigint,
  member_id uuid,
  member_nickname text,
  kind text,
  duration_code text,
  sanction_reason text,
  sanction_status text,
  source_report_id bigint,
  message text,
  status text,
  decision_note text,
  created_at timestamptz,
  decided_at timestamptz,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid  uuid := auth.uid();
  v_page integer := greatest(coalesce(p_page, 1), 1);
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('open', 'accepted', 'rejected') then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if v_page > 10000 then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  return query
  select ap.id, ap.sanction_id, ap.user_id, pr.nickname, s.kind, s.duration_code, s.reason,
         case
           when s.lifted_at is not null then 'lifted'
           when s.kind = 'restriction' and s.ends_at is not null and s.ends_at <= now() then 'expired'
           else 'active'
         end,
         s.source_report_id, ap.message, ap.status, ap.decision_note, ap.created_at, ap.decided_at,
         count(*) over ()
  from public.sanction_appeals ap
  join public.member_sanctions s on s.id = ap.sanction_id
  left join public.profiles pr on pr.id = ap.user_id
  where (p_status is null or ap.status = p_status)
  order by (ap.status = 'open') desc, ap.id desc
  limit 20 offset (v_page - 1) * 20;
end
$$;

create function public.admin_appeal_decide(p_appeal_id bigint, p_decision text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_note text := btrim(coalesce(p_note, ''));
  v_ap   public.sanction_appeals%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'moderation_admin_only' using errcode = '42501';
  end if;
  if p_decision not in ('accepted', 'rejected') then
    raise exception 'moderation_invalid' using errcode = '22023';
  end if;
  if char_length(v_note) < 2 or char_length(v_note) > 1000 then
    raise exception 'moderation_reason_required' using errcode = '22023';
  end if;
  select * into v_ap from public.sanction_appeals ap where ap.id = p_appeal_id for update;
  if not found then
    raise exception 'moderation_not_found' using errcode = 'P0002';
  end if;
  if v_ap.status <> 'open' then
    raise exception 'moderation_no_change' using errcode = '22023';
  end if;
  update public.sanction_appeals
     set status = p_decision, decision_note = v_note, decided_by = v_uid, decided_at = now()
   where id = p_appeal_id;
  insert into public.member_sanction_events (sanction_id, actor_id, action, note)
  values (v_ap.sanction_id, v_uid, case when p_decision = 'accepted' then 'appeal_accepted' else 'appeal_rejected' end, v_note);
  if p_decision = 'accepted' then
    update public.member_sanctions
       set lifted_at = now(), lifted_by = v_uid, lift_reason = '이의신청 인용'
     where id = v_ap.sanction_id and lifted_at is null;
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. 권한
-- ---------------------------------------------------------------------------------------------
revoke all on function public.admin_report_apply_sanction(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_report_set_content_hidden(bigint, boolean, text) from public, anon, authenticated;
revoke all on function public.admin_sanction_lift(bigint, text) from public, anon, authenticated;
revoke all on function public.admin_report_context(bigint) from public, anon, authenticated;
revoke all on function public.admin_report_member_sanctions(bigint) from public, anon, authenticated;
revoke all on function public.my_sanctions() from public, anon, authenticated;
revoke all on function public.my_moderation_notices() from public, anon, authenticated;
revoke all on function public.sanction_appeal_submit(bigint, text) from public, anon, authenticated;
revoke all on function public.admin_appeal_list(text, integer) from public, anon, authenticated;
revoke all on function public.admin_appeal_decide(bigint, text, text) from public, anon, authenticated;

grant execute on function public.admin_report_apply_sanction(bigint, text, text, text) to authenticated;
grant execute on function public.admin_report_set_content_hidden(bigint, boolean, text) to authenticated;
grant execute on function public.admin_sanction_lift(bigint, text) to authenticated;
grant execute on function public.admin_report_context(bigint) to authenticated;
grant execute on function public.admin_report_member_sanctions(bigint) to authenticated;
grant execute on function public.my_sanctions() to authenticated;
grant execute on function public.my_moderation_notices() to authenticated;
grant execute on function public.sanction_appeal_submit(bigint, text) to authenticated;
grant execute on function public.admin_appeal_list(text, integer) to authenticated;
grant execute on function public.admin_appeal_decide(bigint, text, text) to authenticated;
