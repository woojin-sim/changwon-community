-- =====================================================================
-- MIDHIGH STEP 46 — 알림 읽음 관리 (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- STEP 44(step44-comment-notifications.sql)와 STEP 45(step45-like-follow-notifications.sql)가 이미 적용된 DB 위에서
-- 사용자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
-- STEP 44 / STEP 45 SQL 은 다시 실행하지 않습니다.
--
-- 정책
--   * 기존 public.notifications / notification_list() / 알림 페이지를 확장합니다(새 알림 시스템 없음).
--   * public.notifications.read_at (timestamptz, NULL = 읽지 않음)을 추가합니다. 기존 행은 모두 NULL(읽지 않음)로 보존됩니다.
--   * 읽음 처리는 SECURITY DEFINER RPC 로만 가능합니다. 모두 auth.uid() = recipient_id 인 행만 바꾸며 클라이언트는
--     수신자 ID 를 보내지 않습니다. 남의 알림 ID 를 넘겨도 아무 행도 바뀌지 않습니다(존재 여부도 알려주지 않음).
--       - notification_mark_read(p_id bigint)  : 내 알림 1건을 읽음 처리, 바뀌었으면 true (목록에 보이는 알림만)
--       - notification_mark_all_read()         : 내 읽지 않은 알림 전체를 읽음 처리, 바뀐 건수 반환 (목록에 보이는 알림만)
--       - notification_unread_count()          : 내 읽지 않은 알림 개수(목록과 같은 공개 범위 기준)
--     "목록에 보이는 알림" = 구독 알림 + 공개 게시판(free / welcome / question) 글의 댓글·답변·좋아요 알림.
--     notification_list / unread_count / mark_read / mark_all_read 가 같은 범위를 쓰므로, 목록에 표시되지 않는 알림은
--     읽음 처리되지도 않습니다.
--   * 읽음 처리는 read_at 을 now() 로 한 번만 채웁니다(이미 읽은 행은 건드리지 않음, 읽지 않음으로 되돌리는 경로 없음).
--   * notification_list(): 반환 컬럼에 read_at 이 추가됩니다. 반환 타입이 바뀌므로 함수를 DROP 후 다시 만들며,
--     같은 트랜잭션 안에서 권한(authenticated 만)을 다시 부여합니다. 필터·정렬·최대 30건은 STEP 45 와 동일합니다.
--   * STEP 45 의 취소 정책은 그대로입니다: 좋아요/구독을 취소하면 해당 알림(읽음 여부와 무관)이 삭제되고,
--     다시 누르면 읽지 않은 새 알림 1건이 생깁니다. 트리거·제약·고유 인덱스는 변경하지 않습니다.
--   * 익명게시판(anon_private)과는 무관합니다. 이 파일은 anon_private 를 참조하지 않습니다.
--   * notifications 테이블은 계속 닫혀 있습니다(RLS 사용, 정책 없음, anon/authenticated 직접 권한 없음, Realtime 미게시).
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * STEP 44/45 객체 존재, notifications.id 는 bigint, recipient_id 는 uuid, 현재 역할이 notifications 와
--     notification_list() 의 소유자(또는 소유 역할의 구성원)일 것.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. STEP 44/45 객체는 있어야 하고 STEP 46 객체는 없어야 함 (기대: present 행들만, STEP46-already-exists 행 없음)
select 'present' as state, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('notifications', 'notifications_like_unique', 'notifications_follow_unique')
union all
select 'present', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('notification_list', 'notify_on_comment_insert', 'notify_on_like_insert', 'notify_on_follow_insert')
union all
select 'STEP46-already-exists', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('notification_unread_count', 'notification_mark_read', 'notification_mark_all_read')
union all
select 'STEP46-already-exists', 'notifications.read_at'
where exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'notifications' and column_name = 'read_at'
)
union all
select 'STEP46-already-exists', i.relname
from pg_class i join pg_namespace n on n.oid = i.relnamespace
where n.nspname = 'public' and i.relname = 'notifications_unread_idx';

-- 0-2. notifications 컬럼 (기대: id bigint, recipient_id uuid, read_at 없음)
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'notifications' order by ordinal_position;

-- 0-3. notification_list() 현재 정의와 소유자 / 권한 (기록용: 적용 후 반환 컬럼에 read_at 만 추가되어야 함)
select p.proname, pg_get_function_result(p.oid) as result, pg_get_userbyid(p.proowner) as owner,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'notification_list';

-- 0-4. 현재 알림 종류별 건수 (기록용: 적용 후 건수가 동일하고 모두 읽지 않음이어야 함)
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
    raise exception 'step46 abort: STEP 44 objects (notifications / notification_list / notify_on_comment_insert) not found';
  end if;
  if to_regprocedure('public.notify_on_like_insert()') is null
     or to_regprocedure('public.notify_on_follow_insert()') is null
     or to_regclass('public.notifications_like_unique') is null
     or to_regclass('public.notifications_follow_unique') is null
     or not exists (select 1 from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_shape_check') then
    raise exception 'step46 abort: STEP 45 objects not found (apply step45-like-follow-notifications.sql first)';
  end if;

  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_missing
  from (values
    ('notifications', 'id', 'bigint'), ('notifications', 'recipient_id', 'uuid'), ('notifications', 'kind', 'text'),
    ('notifications', 'post_id', 'uuid'), ('posts', 'id', 'uuid'), ('posts', 'board_type', 'text')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c and ic.data_type = want.ty
  );
  if v_missing is not null then
    raise exception 'step46 abort: unexpected or missing columns: %', v_missing;
  end if;

  if not exists (
    select 1 from pg_class c where c.oid = 'public.notifications'::regclass and pg_has_role(current_user, c.relowner, 'USAGE')
  ) then
    raise exception 'step46 abort: current role does not own public.notifications';
  end if;
  if not exists (
    select 1 from pg_proc p where p.oid = 'public.notification_list()'::regprocedure and pg_has_role(current_user, p.proowner, 'USAGE')
  ) then
    raise exception 'step46 abort: current role does not own public.notification_list()';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'notifications' and column_name = 'read_at'
  ) or exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('notification_unread_count', 'notification_mark_read', 'notification_mark_all_read')
  ) or to_regclass('public.notifications_unread_idx') is not null then
    raise exception 'step46 abort: STEP 46 objects already exist';
  end if;
end
$$;

-- A-1. 읽음 컬럼 (NULL = 읽지 않음). 기존 행은 모두 읽지 않음으로 보존된다.
alter table public.notifications add column read_at timestamptz;
create index notifications_unread_idx on public.notifications (recipient_id) where read_at is null;

-- A-2. 내 알림 목록 (최신순 최대 30건). STEP 45 와 같고 read_at 컬럼만 추가된다. 반환 타입이 바뀌므로 DROP 후 다시 만든다.
drop function public.notification_list();

create function public.notification_list()
returns table (
  id          bigint,
  kind        text,
  actor_id    uuid,
  post_id     uuid,
  board_type  text,
  post_title  text,
  created_at  timestamptz,
  read_at     timestamptz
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
  select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at, n.read_at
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

-- A-3. 읽지 않은 알림 개수. 목록(notification_list)과 같은 공개 범위만 센다.
create function public.notification_unread_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  select count(*)::integer into v_count
  from public.notifications n
  left join public.posts p on p.id = n.post_id
  where n.recipient_id = v_uid
    and n.read_at is null
    and (n.kind = 'follow' or p.board_type in ('free', 'welcome', 'question'));
  return v_count;
end
$$;

revoke all on function public.notification_unread_count() from public, anon, authenticated;
grant execute on function public.notification_unread_count() to authenticated;

-- A-4. 알림 1건 읽음 처리. 내 알림 중 목록에 보이는 것만 바뀌며, 남의 ID / 없는 ID / 이미 읽은 알림 / 목록에 안 보이는 알림은
--      모두 false 를 돌려준다(차이를 알려주지 않음).
create function public.notification_mark_read(p_id bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  update public.notifications n
  set read_at = now()
  where n.id = p_id and n.recipient_id = v_uid and n.read_at is null
    and (n.kind = 'follow' or exists (
      select 1 from public.posts p where p.id = n.post_id and p.board_type in ('free', 'welcome', 'question')
    ));
  return found;
end
$$;

revoke all on function public.notification_mark_read(bigint) from public, anon, authenticated;
grant execute on function public.notification_mark_read(bigint) to authenticated;

-- A-5. 모두 읽음. 내 읽지 않은 알림 중 목록에 보이는 것만 바꾸고 바뀐 건수를 돌려준다.
create function public.notification_mark_all_read()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  update public.notifications n
  set read_at = now()
  where n.recipient_id = v_uid and n.read_at is null
    and (n.kind = 'follow' or exists (
      select 1 from public.posts p where p.id = n.post_id and p.board_type in ('free', 'welcome', 'question')
    ));
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke all on function public.notification_mark_all_read() from public, anon, authenticated;
grant execute on function public.notification_mark_all_read() to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 컬럼과 인덱스 (기대: read_at timestamptz nullable, notifications_unread_idx 존재, 기존 인덱스·제약 유지)
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'notifications' and column_name = 'read_at';
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'notifications' order by 1;
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.notifications'::regclass order by 1;

-- B-2. 종류별 건수 (기대: Part 0-4 와 동일) 와 읽지 않은 건수 (기대: 기존 행은 모두 읽지 않음)
select kind, count(*) as rows, count(*) filter (where read_at is null) as unread from public.notifications group by kind order by 1;

-- B-3. 테이블은 여전히 닫혀 있음 (기대: anon_access=false, auth_access=false, rls_enabled=true, 정책 0행, Realtime 0행)
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access,
       c.relrowsecurity                                                           as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'notifications';
select * from pg_policies where schemaname = 'public' and tablename = 'notifications';
select * from pg_publication_tables where schemaname = 'public' and tablename = 'notifications';

-- B-4. 함수 (기대: notification_* 4개 모두 secdef=true, search_path_fixed=true, anon_exec=false, auth_exec=true;
--      notify_on_* 5개는 STEP 45 결과와 동일하게 anon/auth 모두 false)
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       pg_get_function_result(p.oid) as result,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('notification_list', 'notification_unread_count', 'notification_mark_read', 'notification_mark_all_read',
                    'notify_on_comment_insert', 'notify_on_like_insert', 'notify_on_like_delete',
                    'notify_on_follow_insert', 'notify_on_follow_delete')
order by 1;

-- B-5. 트리거 무변경 (기대: comments 1개, post_likes / follows 에 notify 트리거 각 2개, 모두 enabled='O', STEP 45 와 동일)
select tgrelid::regclass as table_name, tgname, tgenabled, tgfoid::regproc as function_name
from pg_trigger
where tgrelid in ('public.comments'::regclass, 'public.post_likes'::regclass, 'public.follows'::regclass) and not tgisinternal
order by 1, 2;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: read_at 컬럼이 삭제되어 읽음 기록이 사라집니다(알림 행 자체는 보존). 알림 페이지/벨 코드(STEP 46)는
--       함수가 없으면 읽음 처리와 개수 표시가 실패하므로, 롤백 전에 해당 코드를 먼저 되돌리세요.
--       notification_list() 는 STEP 45 정의(read_at 없음)로 되돌립니다.
-- =====================================================================
-- begin;
-- drop function if exists public.notification_mark_all_read();
-- drop function if exists public.notification_mark_read(bigint);
-- drop function if exists public.notification_unread_count();
-- drop function if exists public.notification_list();
-- drop index if exists public.notifications_unread_idx;
-- alter table public.notifications drop column read_at;
-- create function public.notification_list()
-- returns table (id bigint, kind text, actor_id uuid, post_id uuid, board_type text, post_title text, created_at timestamptz)
-- language plpgsql stable security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid();
-- begin
--   if v_uid is null then raise exception 'notification_login_required' using errcode = '28000'; end if;
--   return query
--   select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at
--   from public.notifications n left join public.posts p on p.id = n.post_id
--   where n.recipient_id = v_uid and (n.kind = 'follow' or p.board_type in ('free', 'welcome', 'question'))
--   order by n.created_at desc, n.id desc limit 30;
-- end
-- $f$;
-- revoke all on function public.notification_list() from public, anon, authenticated;
-- grant execute on function public.notification_list() to authenticated;
-- commit;
