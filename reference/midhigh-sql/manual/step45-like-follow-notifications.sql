-- =====================================================================
-- MIDHIGH STEP 45 — 좋아요·구독 알림 (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- STEP 44(step44-comment-notifications.sql)가 이미 적용된 DB 위에서 사용자가 Supabase SQL Editor 에서
-- Part 0 -> Part A -> Part B 순서로 직접 수행합니다. STEP 44 SQL 은 다시 실행하지 않습니다.
--
-- 정책
--   * 기존 public.notifications / notification_list() / 알림 페이지를 확장합니다(새 알림 시스템 없음).
--   * 좋아요: 다른 회원이 공개 게시판(free / welcome / question) 글에 좋아요를 누르면 글 작성자에게 kind='like'.
--     수신자는 DB 가 public.posts.author_id 로 정합니다. 본인 글에 누른 좋아요는 알림 없음.
--   * 구독: 다른 회원이 나를 구독(public.follows)하면 kind='follow'. 수신자는 follows.following_id.
--     자기 구독은 알림 없음.
--   * 취소 정책: 좋아요 취소 / 구독 취소 시 해당 알림을 삭제합니다. 다시 누르면 새 알림 1건만 존재합니다.
--     (알림이 쌓이지 않고, 취소된 행위가 알림에 남지 않습니다.)
--   * 중복 방지: (actor_id, post_id) where kind='like' / (actor_id, recipient_id) where kind='follow' 부분 고유 인덱스와
--     ON CONFLICT DO NOTHING. 기존 unique (comment_id) 는 그대로 둡니다(NULL 은 중복 허용).
--   * 실패 격리: 알림 생성/삭제 중 오류가 나도 좋아요·구독 동작은 취소되지 않습니다.
--     원인은 WARNING 으로 DB 로그에 남기며 ID 만 기록합니다(닉네임·본문 없음).
--   * 익명게시판(anon_private)과는 무관합니다. 이 파일은 anon_private 를 참조하지 않으며 트리거는
--     public.post_likes / public.follows 에만 걸립니다.
--   * 기존 comments 알림(STEP 44) 트리거·함수는 변경하지 않습니다. 기존 알림 행은 그대로 보존됩니다.
--   * public.post_likes / follows 의 컬럼·RLS·GRANT·기존 트리거는 변경하지 않습니다(트리거 각 2개 추가만).
--   * 읽음 상태(STEP 46), 쪽지(STEP 47)는 포함하지 않습니다.
--
-- notifications 변경 범위(필요한 만큼만)
--   * post_id, comment_id: NOT NULL 해제(구독은 글이 없고, 좋아요는 댓글이 없음). 대신 notifications_shape_check 로
--     종류별 필수/금지 컬럼을 DB 가 강제합니다.
--   * notifications_kind_check: ('comment','answer','like','follow').
--   * notification_list(): 반환 컬럼은 그대로이며, 구독 알림은 post_id/board_type/post_title 이 NULL.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * post_likes(post_id uuid, user_id uuid), follows(follower_id uuid, following_id uuid) 컬럼 존재.
--   * 좋아요/구독 행을 만드는 쪽의 권한(자기 user_id / follower_id 만 INSERT)은 기존 RLS 에 의존합니다.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. STEP 44 객체가 있어야 하고 STEP 45 객체는 없어야 함 (기대: STEP 44 4행 present, STEP 45 행 없음)
select 'present' as state, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'notifications'
union all
select 'present', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('notification_list', 'notify_on_comment_insert')
union all
select 'STEP45-already-exists', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('notify_on_like_insert', 'notify_on_like_delete', 'notify_on_follow_insert', 'notify_on_follow_delete')
union all
select 'STEP45-already-exists', i.relname
from pg_class i join pg_namespace n on n.oid = i.relnamespace
where n.nspname = 'public' and i.relname in ('notifications_like_unique', 'notifications_follow_unique');

-- 0-2. 전제 컬럼 타입 (기대: 모두 uuid)
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'post_likes' and column_name in ('post_id', 'user_id'))
    or (table_name = 'follows'    and column_name in ('follower_id', 'following_id'))
    or (table_name = 'notifications' and column_name in ('recipient_id', 'actor_id', 'post_id', 'comment_id', 'kind')))
order by table_name, column_name;

-- 0-3. post_likes / follows 의 기존 제약과 트리거 (기록용: 적용 후에도 동일하고 notify 트리거만 추가되어야 함)
select conrelid::regclass as table_name, conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid in ('public.post_likes'::regclass, 'public.follows'::regclass) order by 1, 2;
select tgrelid::regclass as table_name, tgname, tgenabled, pg_get_triggerdef(oid) as definition
from pg_trigger where tgrelid in ('public.post_likes'::regclass, 'public.follows'::regclass) and not tgisinternal order by 1, 2;

-- 0-4. post_likes / follows 의 RLS 정책 (기록용: 적용 후 동일해야 함)
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public' and tablename in ('post_likes', 'follows') order by 1, 2;

-- 0-5. 현재 notifications 제약과 기존 알림 종류별 건수 (기록용: 적용 후 건수가 동일해야 함)
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.notifications'::regclass order by 1;
select kind, count(*) as rows from public.notifications group by kind order by 1;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
-- =====================================================================
begin;

do $$
declare
  v_missing text;
begin
  if to_regclass('public.notifications') is null
     or to_regprocedure('public.notification_list()') is null
     or to_regprocedure('public.notify_on_comment_insert()') is null then
    raise exception 'step45 abort: STEP 44 objects (notifications / notification_list / notify_on_comment_insert) not found';
  end if;
  if to_regclass('public.posts') is null or to_regclass('public.post_likes') is null or to_regclass('public.follows') is null then
    raise exception 'step45 abort: public.posts / post_likes / follows not found';
  end if;

  -- 필요한 컬럼과 타입을 확인한다(추측하지 않음).
  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_missing
  from (values
    ('post_likes', 'post_id', 'uuid'), ('post_likes', 'user_id', 'uuid'),
    ('follows', 'follower_id', 'uuid'), ('follows', 'following_id', 'uuid'),
    ('posts', 'id', 'uuid'), ('posts', 'author_id', 'uuid'), ('posts', 'board_type', 'text'),
    ('notifications', 'recipient_id', 'uuid'), ('notifications', 'actor_id', 'uuid'), ('notifications', 'kind', 'text'),
    ('notifications', 'post_id', 'uuid'), ('notifications', 'comment_id', 'uuid')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c and ic.data_type = want.ty
  );
  if v_missing is not null then
    raise exception 'step45 abort: unexpected or missing columns: %', v_missing;
  end if;

  if not exists (select 1 from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_kind_check') then
    raise exception 'step45 abort: notifications_kind_check not found (STEP 44 schema differs)';
  end if;
  if not exists (
    select 1 from pg_class c where c.oid = 'public.notifications'::regclass and pg_has_role(current_user, c.relowner, 'USAGE')
  ) then
    raise exception 'step45 abort: current role does not own public.notifications';
  end if;
  if not has_table_privilege(current_user, 'public.post_likes', 'TRIGGER')
     or not has_table_privilege(current_user, 'public.follows', 'TRIGGER') then
    raise exception 'step45 abort: current role cannot create triggers on public.post_likes / public.follows';
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('notify_on_like_insert', 'notify_on_like_delete', 'notify_on_follow_insert', 'notify_on_follow_delete')
  ) or to_regclass('public.notifications_like_unique') is not null or to_regclass('public.notifications_follow_unique') is not null then
    raise exception 'step45 abort: STEP 45 objects already exist';
  end if;
end
$$;

-- A-1. notifications 확장 (기존 행 보존: 기존 comment/answer 행은 새 제약을 그대로 만족한다)
alter table public.notifications alter column post_id    drop not null;
alter table public.notifications alter column comment_id drop not null;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('comment', 'answer', 'like', 'follow'));

-- 종류별 필수/금지 컬럼을 DB 가 강제한다.
alter table public.notifications add constraint notifications_shape_check check (
     (kind in ('comment', 'answer') and post_id is not null and comment_id is not null)
  or (kind = 'like'                 and post_id is not null and comment_id is null)
  or (kind = 'follow'               and post_id is null     and comment_id is null)
);

-- 중복 방지: 같은 사람이 같은 글에 낸 좋아요 알림 1건, 같은 사람이 같은 회원에게 낸 구독 알림 1건.
create unique index notifications_like_unique   on public.notifications (actor_id, post_id)      where kind = 'like';
create unique index notifications_follow_unique on public.notifications (actor_id, recipient_id) where kind = 'follow';

-- A-2. 좋아요 알림 생성. 수신자 = posts.author_id (DB 에서 결정). 공개 게시판 3종만, 본인 글은 제외.
create function public.notify_on_like_insert()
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
  -- 알림은 부가 기능이므로 실패해도 좋아요 INSERT 는 취소하지 않는다. 원인은 WARNING 으로 로그에 남긴다
  -- (Supabase Dashboard > Logs > Postgres 에서 'step45 notify failed' 로 검색). ID 만 기록한다.
  begin
    select p.author_id, p.board_type into v_recipient, v_board
    from public.posts p
    where p.id = new.post_id;

    if v_recipient is null or v_recipient = new.user_id then
      return new;
    end if;
    if v_board is null or v_board not in ('free', 'welcome', 'question') then
      return new;
    end if;

    insert into public.notifications (recipient_id, actor_id, kind, post_id)
    values (v_recipient, new.user_id, 'like', new.post_id)
    on conflict (actor_id, post_id) where kind = 'like' do nothing;
  exception when others then
    raise warning 'step45 notify failed: trigger=like_insert sqlstate=% message=% post_id=%',
      sqlstate, sqlerrm, new.post_id;
  end;
  return new;
end
$$;

-- A-3. 좋아요 취소 시 해당 좋아요 알림 삭제
create function public.notify_on_like_delete()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  begin
    delete from public.notifications n
    where n.kind = 'like' and n.actor_id = old.user_id and n.post_id = old.post_id;
  exception when others then
    raise warning 'step45 notify failed: trigger=like_delete sqlstate=% message=% post_id=%',
      sqlstate, sqlerrm, old.post_id;
  end;
  return old;
end
$$;

-- A-4. 구독 알림 생성. 수신자 = follows.following_id. 자기 구독은 제외.
create function public.notify_on_follow_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  begin
    if new.follower_id is null or new.following_id is null or new.follower_id = new.following_id then
      return new;
    end if;

    insert into public.notifications (recipient_id, actor_id, kind)
    values (new.following_id, new.follower_id, 'follow')
    on conflict (actor_id, recipient_id) where kind = 'follow' do nothing;
  exception when others then
    raise warning 'step45 notify failed: trigger=follow_insert sqlstate=% message=% actor_id=% recipient_id=%',
      sqlstate, sqlerrm, new.follower_id, new.following_id;
  end;
  return new;
end
$$;

-- A-5. 구독 취소 시 해당 구독 알림 삭제
create function public.notify_on_follow_delete()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  begin
    delete from public.notifications n
    where n.kind = 'follow' and n.actor_id = old.follower_id and n.recipient_id = old.following_id;
  exception when others then
    raise warning 'step45 notify failed: trigger=follow_delete sqlstate=% message=% actor_id=% recipient_id=%',
      sqlstate, sqlerrm, old.follower_id, old.following_id;
  end;
  return old;
end
$$;

revoke all on function public.notify_on_like_insert()   from public, anon, authenticated;
revoke all on function public.notify_on_like_delete()   from public, anon, authenticated;
revoke all on function public.notify_on_follow_insert() from public, anon, authenticated;
revoke all on function public.notify_on_follow_delete() from public, anon, authenticated;

create trigger notify_on_like_insert
  after insert on public.post_likes
  for each row execute function public.notify_on_like_insert();
create trigger notify_on_like_delete
  after delete on public.post_likes
  for each row execute function public.notify_on_like_delete();
create trigger notify_on_follow_insert
  after insert on public.follows
  for each row execute function public.notify_on_follow_insert();
create trigger notify_on_follow_delete
  after delete on public.follows
  for each row execute function public.notify_on_follow_delete();

-- A-6. 내 알림 목록 (최신순 최대 30건). 반환 컬럼은 STEP 44 와 동일하다.
--      구독 알림은 글이 없으므로 post_id / board_type / post_title 이 NULL. 글 관련 알림은 공개 게시판 3종만 보인다.
create or replace function public.notification_list()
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
  left join public.posts p on p.id = n.post_id
  where n.recipient_id = v_uid
    and (n.kind = 'follow' or p.board_type in ('free', 'welcome', 'question'))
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

-- B-1. notifications 제약 (기대: kind_check 4종, shape_check 존재, notifications_comment_unique 유지) 와 종류별 건수(Part 0-5 와 동일)
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.notifications'::regclass order by 1;
select kind, count(*) as rows from public.notifications group by kind order by 1;
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'notifications' order by 1;

-- B-2. 테이블은 여전히 닫혀 있음 (기대: anon_access=false, auth_access=false, rls_enabled=true, 정책 0행)
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access,
       c.relrowsecurity                                                           as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'notifications';
select * from pg_policies where schemaname = 'public' and tablename = 'notifications';

-- B-3. 함수: SECURITY DEFINER, search_path 고정, 실행 권한
--      (기대: notification_list = anon false / authenticated true, notify_on_* 5개 = 둘 다 false)
select p.proname,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner,
       pg_get_functiondef(p.oid) like '%exception when others%' as error_handling
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('notification_list', 'notify_on_comment_insert', 'notify_on_like_insert', 'notify_on_like_delete',
                    'notify_on_follow_insert', 'notify_on_follow_delete')
order by 1;

-- B-4. 트리거 (기대: comments 1개 유지, post_likes / follows 에 notify 트리거 각 2개 추가 enabled='O', 그 외는 Part 0-3 과 동일)
select tgrelid::regclass as table_name, tgname, tgenabled, tgfoid::regproc as function_name
from pg_trigger
where tgrelid in ('public.comments'::regclass, 'public.post_likes'::regclass, 'public.follows'::regclass) and not tgisinternal
order by 1, 2;

-- B-5. 게시(Realtime) 대상 아님 (기대: 0행)
select * from pg_publication_tables where schemaname = 'public' and tablename = 'notifications';

-- B-6. 기존 정책 무변경 (Part 0-4 결과와 동일해야 함)
select tablename, policyname, cmd from pg_policies where schemaname = 'public' and tablename in ('post_likes', 'follows', 'comments', 'posts') order by 1, 2;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: like / follow 알림 행이 영구 삭제됩니다(comment / answer 알림은 보존). 좋아요·구독·게시글 데이터에는 영향이 없습니다.
--       트리거를 먼저 제거해야 좋아요·구독 동작에 영향이 없습니다.
--       notification_list() 는 STEP 44 정의(inner join posts)로 되돌립니다.
-- =====================================================================
-- begin;
-- drop trigger if exists notify_on_like_insert   on public.post_likes;
-- drop trigger if exists notify_on_like_delete   on public.post_likes;
-- drop trigger if exists notify_on_follow_insert on public.follows;
-- drop trigger if exists notify_on_follow_delete on public.follows;
-- drop function if exists public.notify_on_like_insert();
-- drop function if exists public.notify_on_like_delete();
-- drop function if exists public.notify_on_follow_insert();
-- drop function if exists public.notify_on_follow_delete();
-- delete from public.notifications where kind in ('like', 'follow');
-- drop index if exists public.notifications_like_unique;
-- drop index if exists public.notifications_follow_unique;
-- alter table public.notifications drop constraint notifications_shape_check;
-- alter table public.notifications drop constraint notifications_kind_check;
-- alter table public.notifications add constraint notifications_kind_check check (kind in ('comment', 'answer'));
-- alter table public.notifications alter column post_id    set not null;
-- alter table public.notifications alter column comment_id set not null;
-- create or replace function public.notification_list()
-- returns table (id bigint, kind text, actor_id uuid, post_id uuid, board_type text, post_title text, created_at timestamptz)
-- language plpgsql stable security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid();
-- begin
--   if v_uid is null then raise exception 'notification_login_required' using errcode = '28000'; end if;
--   return query
--   select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at
--   from public.notifications n join public.posts p on p.id = n.post_id
--   where n.recipient_id = v_uid and p.board_type in ('free', 'welcome', 'question')
--   order by n.created_at desc, n.id desc limit 30;
-- end
-- $f$;
-- revoke all on function public.notification_list() from public, anon, authenticated;
-- grant execute on function public.notification_list() to authenticated;
-- commit;
