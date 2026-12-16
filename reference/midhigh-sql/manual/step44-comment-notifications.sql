-- =====================================================================
-- MIDHIGH STEP 44 — 댓글·답변 알림 (적용용 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 사용자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 정책
--   * 공개 게시판(free / welcome / question)의 글에 다른 회원이 댓글을 달면 글 작성자에게 알림을 만듭니다.
--     질문게시판(question)은 '답변'(kind='answer'), 그 외는 '댓글'(kind='comment').
--   * 수신자는 DB 가 public.posts.author_id 로 정합니다. 클라이언트가 수신자를 지정하는 경로는 없습니다.
--   * 자기 글에 단 자기 댓글은 알림을 만들지 않습니다.
--   * 익명게시판(anon_private)과는 무관합니다. 이 파일은 anon_private 를 참조하지 않으며,
--     트리거는 public.comments 에만 걸립니다(익명 댓글은 anon_private.comments 에 저장되어 트리거 대상이 아님).
--   * 기존 public.posts / comments 의 컬럼·RLS·GRANT·기존 트리거는 변경하지 않습니다(트리거 1개 추가만).
--   * 읽음 상태(STEP 46), 좋아요·구독 알림(STEP 45), 쪽지(STEP 47)는 포함하지 않습니다.
--   * 알림 생성 실패가 댓글 작성을 막지 않도록 트리거 함수가 내부 예외를 잡아 WARNING 으로 로그에 남깁니다.
--
-- STEP 45 확장 시 필요한 변경(지금은 구현하지 않음)
--   * notifications.comment_id 는 현재 NOT NULL 이므로 댓글이 없는 좋아요·구독 알림을 위해 NULL 허용으로 바꿔야 합니다.
--   * notifications_kind_check 는 ('comment','answer') 만 허용하므로 새 종류를 포함하도록 교체해야 합니다.
--   * unique (comment_id) 와 notification_list 의 반환 형식도 함께 재검토해야 합니다.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * posts.id, comments.id, comments.post_id 가 모두 uuid 이고 posts.author_id / board_type / title 이 존재.
--   * comments 에 외부에서 알림 대상을 바꿀 수 있는 쓰기 경로가 없다는 점은 기존 RLS(작성자=auth.uid())에 의존합니다.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 알림 객체가 이미 있으면 안 됨 (기대: 0행)
select 'table' as kind, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'notifications'
union all
select 'function', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and (p.proname like 'notification\_%' escape '\' or p.proname = 'notify_on_comment_insert');

-- 0-2. 전제 컬럼 타입 (기대: posts.id / comments.id / comments.post_id = uuid, author_id = uuid, board_type / title 존재)
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'posts'    and column_name in ('id', 'author_id', 'board_type', 'title'))
    or (table_name = 'comments' and column_name in ('id', 'post_id', 'author_id')))
order by table_name, column_name;

-- 0-3. comments 의 기존 트리거 (기록용: 적용 후에도 이 목록은 그대로이고 notify 트리거만 추가되어야 함)
select tgname, tgenabled, pg_get_triggerdef(oid) as definition
from pg_trigger where tgrelid = 'public.comments'::regclass and not tgisinternal order by tgname;

-- 0-4. comments 의 RLS 정책 (기록용: 적용 후 동일해야 함)
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'comments' order by policyname;

-- 0-5. FOR ALL TABLES 게시 없음 (기대: 0행)
select pubname from pg_publication where puballtables;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
-- =====================================================================
begin;

do $$
declare
  v_missing text;
begin
  if to_regclass('public.posts') is null or to_regclass('public.comments') is null then
    raise exception 'step44 abort: public.posts / public.comments not found';
  end if;
  -- 필요한 컬럼과 타입을 확인한다(추측하지 않음).
  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_missing
  from (values
    ('posts', 'id', 'uuid'), ('posts', 'author_id', 'uuid'), ('posts', 'board_type', 'text'), ('posts', 'title', 'text'),
    ('comments', 'id', 'uuid'), ('comments', 'post_id', 'uuid'), ('comments', 'author_id', 'uuid')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c
      and (ic.data_type = want.ty or (want.ty = 'text' and ic.data_type in ('text', 'character varying')))
  );
  if v_missing is not null then
    raise exception 'step44 abort: unexpected or missing columns: %', v_missing;
  end if;
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step44 abort: auth.uid() not found';
  end if;
  if not has_table_privilege(current_user, 'auth.users', 'REFERENCES')
     or not has_table_privilege(current_user, 'public.posts', 'REFERENCES')
     or not has_table_privilege(current_user, 'public.comments', 'REFERENCES') then
    raise exception 'step44 abort: current role cannot REFERENCE auth.users / posts / comments';
  end if;
  -- 트리거 함수는 SECURITY DEFINER 로 posts 를 읽는다. 소유자가 RLS 를 우회하지 못하면 알림이 조용히 사라지므로 중단.
  if not (
    pg_has_role(current_user, (select c.relowner from pg_class c where c.oid = 'public.posts'::regclass), 'USAGE')
    or (select r.rolbypassrls or r.rolsuper from pg_roles r where r.rolname = current_user)
  ) then
    raise exception 'step44 abort: current role neither owns public.posts nor bypasses RLS';
  end if;
  if exists (select 1 from pg_publication where puballtables) then
    raise exception 'step44 abort: a FOR ALL TABLES publication exists';
  end if;
  if to_regclass('public.notifications') is not null then
    raise exception 'step44 abort: public.notifications already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'notification\_%' escape '\' or p.proname = 'notify_on_comment_insert')
  ) then
    raise exception 'step44 abort: notification functions already exist';
  end if;
end
$$;

-- A-1. 알림 (수신자·행위자·글·댓글 참조만 저장. 제목·닉네임은 조회 시점의 값을 사용)
create table public.notifications (
  id            bigint      generated always as identity primary key,
  recipient_id  uuid        not null references auth.users (id) on delete cascade,
  actor_id      uuid        not null references auth.users (id) on delete cascade,
  kind          text        not null,
  post_id       uuid        not null references public.posts (id) on delete cascade,
  comment_id    uuid        not null references public.comments (id) on delete cascade,
  created_at    timestamptz not null default now(),
  constraint notifications_kind_check check (kind in ('comment', 'answer')),
  constraint notifications_not_self_check check (recipient_id <> actor_id),
  constraint notifications_comment_unique unique (comment_id)
);

create index notifications_recipient_idx on public.notifications (recipient_id, created_at desc, id desc);
create index notifications_post_idx      on public.notifications (post_id);

-- A-2. RLS 활성화(정책 없음 = 일반 역할 전면 거부) + 기본 부여 권한 명시 회수
alter table public.notifications enable row level security;
revoke all on table public.notifications from public, anon, authenticated;
revoke all on sequence public.notifications_id_seq from public, anon, authenticated;

-- A-3. 댓글 작성 시 알림 생성 트리거 함수
--      수신자 = posts.author_id (DB 에서 결정). 공개 게시판 3종만 대상. 자기 글·작성자 없음은 건너뜀.
create function public.notify_on_comment_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_recipient uuid;
  v_board     text;
begin
  -- 알림 생성은 부가 기능이므로 실패해도 댓글 INSERT 는 취소하지 않는다.
  -- 내부 블록의 예외만 하위 트랜잭션(savepoint)으로 되돌리고, 원인은 WARNING 으로 DB 로그에 남긴다
  -- (Supabase Dashboard > Logs > Postgres 에서 'step44 notify failed' 로 검색). 본문·닉네임은 기록하지 않는다.
  begin
    select p.author_id, p.board_type into v_recipient, v_board
    from public.posts p
    where p.id = new.post_id;

    if v_recipient is null or v_recipient = new.author_id then
      return new;
    end if;
    if v_board is null or v_board not in ('free', 'welcome', 'question') then
      return new;
    end if;

    insert into public.notifications (recipient_id, actor_id, kind, post_id, comment_id)
    values (v_recipient, new.author_id,
            case when v_board = 'question' then 'answer' else 'comment' end,
            new.post_id, new.id);
  exception when others then
    raise warning 'step44 notify failed: sqlstate=% message=% comment_id=% post_id=%',
      sqlstate, sqlerrm, new.id, new.post_id;
  end;
  return new;
end
$$;

revoke all on function public.notify_on_comment_insert() from public, anon, authenticated;

create trigger notify_on_comment_insert
  after insert on public.comments
  for each row execute function public.notify_on_comment_insert();

-- A-4. 내 알림 목록 (최신순 최대 30건). 수신자는 auth.uid() 로만 정해지며 인자는 없다.
create function public.notification_list()
returns table (
  id          bigint,
  kind        text,
  actor_id    uuid,
  post_id     uuid,
  board_type  text,
  post_title  text,
  created_at  timestamptz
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
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  return query
  select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at
  from public.notifications n
  join public.posts p on p.id = n.post_id
  where n.recipient_id = v_uid
    and p.board_type in ('free', 'welcome', 'question')
  order by n.created_at desc, n.id desc
  limit 30;
end
$$;

revoke all on function public.notification_list() from public, anon, authenticated;
grant execute on function public.notification_list() to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 테이블: 일반 역할 직접 접근 불가, RLS 활성, 정책 없음 (기대: anon_access=false, auth_access=false, rls_enabled=true, 정책 0행)
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access,
       c.relrowsecurity                                                           as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'notifications';
select * from pg_policies where schemaname = 'public' and tablename = 'notifications';

-- B-2. 함수: SECURITY DEFINER, search_path 고정, 실행 권한
--      (기대: notification_list = anon false / authenticated true, notify_on_comment_insert = 둘 다 false)
select p.proname,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('notification_list', 'notify_on_comment_insert')
order by 1;

-- B-3. 트리거: comments 에 notify 트리거 1개 추가, enabled='O' (그 외 기존 트리거는 Part 0-3 과 동일)
select tgname, tgenabled, tgfoid::regproc as function_name
from pg_trigger where tgrelid = 'public.comments'::regclass and not tgisinternal order by tgname;

-- B-4. 게시(Realtime) 대상 아님 (기대: 0행)
select * from pg_publication_tables where schemaname = 'public' and tablename = 'notifications';

-- B-5. 기존 comments / posts 정책 무변경 (Part 0-4 결과와 동일해야 함)
select policyname, cmd from pg_policies where schemaname = 'public' and tablename in ('posts', 'comments') order by 1, 2;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: notifications 테이블을 삭제하면 모든 알림 기록이 영구 삭제됩니다.
--       트리거를 먼저 제거해야 댓글 작성에 영향이 없습니다. 게시판·댓글 데이터에는 영향이 없습니다.
-- =====================================================================
-- begin;
-- drop trigger if exists notify_on_comment_insert on public.comments;
-- drop function if exists public.notification_list();
-- drop function if exists public.notify_on_comment_insert();
-- drop table if exists public.notifications;
-- commit;
