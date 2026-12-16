-- =====================================================================
-- MIDHIGH STEP 47 — 회원 간 1:1 쪽지(DM) (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 사용자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 정책
--   * 닉네임 기반 회원 간 1:1 쪽지입니다. 익명게시판(anon_private)과 완전히 분리되며 이 파일은 anon_private 를
--     참조하지 않습니다. 쪽지에는 게시글·댓글 ID 나 익명 작성자 정보를 담는 컬럼이 없습니다.
--   * 기존 public.profiles / posts / comments / notifications 와 그 정책·트리거는 변경하지 않습니다.
--   * 테이블은 일반 역할(anon/authenticated) 직접 접근을 모두 막고(RLS 사용, 정책 없음, 권한 회수),
--     SECURITY DEFINER RPC 4개로만 접근합니다. 모든 RPC 는 auth.uid() 로만 사용자를 판정하며
--     클라이언트가 보낸 사용자 ID 는 발신자·열람자로 신뢰하지 않습니다(수신자 ID 만 입력값이며 DB 에서 검증).
--       - dm_find_recipient(p_nickname) : 닉네임 정확 일치로 쪽지를 받을 수 있는 교사 회원 1명 조회
--       - dm_send(p_recipient_id, p_body): 쪽지 전송
--       - dm_list(p_box, p_page)         : 받은/보낸 쪽지함 목록 (본인 것만, 10건 단위, 본문은 미리보기만)
--       - dm_get(p_id)                   : 쪽지 상세 (발신자 또는 수신자 본인만)
--   * 승인된 교사만: 네 RPC 모두 호출자의 profiles.verification_status = 'approved' 를 요구하고,
--     dm_send 는 수신자도 'approved' 여야 합니다. 없는 회원·미승인 회원은 같은 오류로 응답합니다.
--   * 본인에게 보내기 금지(CHECK + RPC), 본문은 앞뒤 공백 제거 후 1~1000자(코드포인트 기준), 공백만 있는 내용과
--     줄바꿈·탭 외 제어문자는 거부합니다. 줄바꿈은 허용합니다.
--   * 남용 방지: 발신자 한 명당 10분에 20건까지만 보낼 수 있습니다(차단·신고는 STEP 48 범위이며 구현하지 않습니다).
--   * 남의 쪽지 ID 와 없는 ID 는 같은 오류(dm_not_found)로 응답해 존재 여부를 알려주지 않습니다.
--   * 이 단계에서는 삭제·읽음 표시·알림이 없습니다(알림·차단·신고는 STEP 48). 회원 계정이 삭제되면 그 회원이
--     보냈거나 받은 쪽지도 함께 삭제됩니다.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * public.profiles 에 id(uuid), nickname, verification_status, school_level, subject 컬럼이 있을 것.
--   * 회원은 profiles.verification_status 를 직접 바꿀 수 없을 것.
--   * profiles.nickname 의 유일성은 저장소에서 확인되지 않았습니다(앱이 23505 를 처리함). dm_find_recipient 는
--     닉네임이 정확히 1명에게만 해당할 때만 결과를 돌려주므로, 중복이 있어도 엉뚱한 회원에게 가지 않습니다.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 이미 같은 이름의 객체가 있으면 안 됨 (기대: 0행)
select 'table' as kind, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('direct_messages', 'direct_messages_id_seq')
union all
select 'function', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'dm\_%' escape '\';

-- 0-2. profiles 컬럼과 교사 인증 값 (기대: 5개 컬럼 존재, 승인 값 'approved')
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
  and column_name in ('id', 'nickname', 'verification_status', 'school_level', 'subject')
order by column_name;
select verification_status, count(*) from public.profiles group by 1 order by 1;

-- 0-3. 회원의 교사 인증 상태 직접 수정 불가 (기대: 1행, 두 권한 모두 false)
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as auth_can_update_status,
       has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE')          as anon_can_update_status;

-- 0-4. 닉네임 유일 인덱스/제약 확인 (기록용: nickname 단독 유일 인덱스가 있는지)
select indexname, indexdef from pg_indexes
where schemaname = 'public' and tablename = 'profiles' and indexdef ilike '%nickname%';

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
  select string_agg(want.c, ', ') into v_missing
  from (values ('id'), ('nickname'), ('verification_status'), ('school_level'), ('subject')) as want (c)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = 'profiles' and ic.column_name = want.c
  );
  if v_missing is not null then
    raise exception 'step47 abort: public.profiles columns not found: %', v_missing;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'id' and data_type = 'uuid'
  ) then
    raise exception 'step47 abort: public.profiles.id is not uuid';
  end if;
  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 쪽지 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step47 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step47 abort: auth.uid() not found';
  end if;
  if not has_table_privilege(current_user, 'auth.users', 'REFERENCES') then
    raise exception 'step47 abort: current role cannot REFERENCE auth.users';
  end if;
  if exists (select 1 from pg_publication where puballtables) then
    raise exception 'step47 abort: a FOR ALL TABLES publication exists';
  end if;
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('direct_messages', 'direct_messages_id_seq')
  ) then
    raise exception 'step47 abort: public.direct_messages already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'dm\_%' escape '\'
  ) then
    raise exception 'step47 abort: public.dm_* functions already exist';
  end if;
end
$$;

-- A-1. 쪽지 (발신자/수신자 모두 회원, 본인에게 보내기 불가, 본문 1~1000자)
create table public.direct_messages (
  id            bigint      generated always as identity primary key,
  sender_id     uuid        not null references auth.users (id) on delete cascade,
  recipient_id  uuid        not null references auth.users (id) on delete cascade,
  body          text        not null,
  created_at    timestamptz not null default now(),
  constraint direct_messages_no_self check (sender_id <> recipient_id),
  constraint direct_messages_body_check check (
    body = btrim(body, E' \t\r\n')
    and char_length(body) between 1 and 1000
    and body ~ '[^[:space:]]'
    and body !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
  )
);

create index direct_messages_recipient_idx on public.direct_messages (recipient_id, created_at desc, id desc);
create index direct_messages_sender_idx    on public.direct_messages (sender_id, created_at desc, id desc);

-- A-2. RLS 활성화(정책 없음 = 일반 역할 전면 거부) + 기본 부여 권한 명시 회수
alter table public.direct_messages enable row level security;

revoke all on table public.direct_messages from public, anon, authenticated;
revoke all on sequence public.direct_messages_id_seq from public, anon, authenticated;

-- A-3. 수신자 검색 (닉네임 정확 일치, 교사 인증 회원만, 본인 제외). 일치하는 회원이 정확히 1명일 때만 1행을 돌려준다.
create function public.dm_find_recipient(p_nickname text)
returns table (
  id           uuid,
  nickname     text,
  school_level text,
  subject      text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_nick text;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  v_nick := btrim(p_nickname);
  if v_nick is null or char_length(v_nick) not between 1 and 30 or v_nick ~ '[[:cntrl:]]' then
    raise exception 'dm_invalid_nickname' using errcode = '22023';
  end if;
  return query
  select m.id, m.nickname::text, m.school_level::text, m.subject::text
  from (
    select pr.id, pr.nickname, pr.school_level, pr.subject, pr.verification_status,
           count(*) over () as same_nickname
    from public.profiles pr
    where pr.nickname = v_nick
  ) m
  where m.same_nickname = 1
    and m.verification_status = 'approved'
    and m.id <> v_uid;
end
$$;

-- A-4. 전송. 발신자는 auth.uid() 로만 정해지고, 수신자는 DB 에서 교사 인증 회원인지 확인한다.
create function public.dm_send(p_recipient_id uuid, p_body text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_body text;
  v_id   bigint;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_recipient_id is not null and p_recipient_id = v_uid then
    raise exception 'dm_self_message' using errcode = '22023';
  end if;
  v_body := btrim(p_body, E' \t\r\n');
  if v_body is null
     or char_length(v_body) not between 1 and 1000
     or v_body !~ '[^[:space:]]'
     or v_body ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' then
    raise exception 'dm_invalid_body' using errcode = '22023';
  end if;
  -- 없는 회원, 미승인 회원, NULL 은 구분하지 않고 같은 오류로 응답한다.
  if p_recipient_id is null or not exists (
    select 1 from public.profiles pr where pr.id = p_recipient_id and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_recipient_invalid' using errcode = 'P0002';
  end if;
  -- 같은 발신자의 동시 전송이 한도를 우회하지 못하도록 직렬화
  perform pg_advisory_xact_lock(hashtextextended('dm_send:' || v_uid::text, 0));
  if (select count(*) from public.direct_messages dm
      where dm.sender_id = v_uid and dm.created_at > now() - interval '10 minutes') >= 20 then
    raise exception 'dm_rate_limited' using errcode = '54000';
  end if;
  insert into public.direct_messages (sender_id, recipient_id, body)
  values (v_uid, p_recipient_id, v_body)
  returning public.direct_messages.id into v_id;
  return v_id;
end
$$;

-- A-5. 쪽지함 목록 (최신순, 10건 고정). p_box = 'inbox'(받은) | 'sent'(보낸). other_id 는 상대방(받은: 발신자, 보낸: 수신자).
create function public.dm_list(p_box text, p_page integer)
returns table (
  id          bigint,
  other_id    uuid,
  preview     text,
  created_at  timestamptz,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := coalesce(p_page, 1);
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_box is null or p_box not in ('inbox', 'sent') then
    raise exception 'dm_invalid_box' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 10000 then
    raise exception 'dm_invalid_page' using errcode = '22023';
  end if;
  return query
  select dm.id,
         case when p_box = 'inbox' then dm.sender_id else dm.recipient_id end,
         regexp_replace(left(dm.body, 80), '\s+', ' ', 'g'),
         dm.created_at,
         count(*) over ()
  from public.direct_messages dm
  where (p_box = 'inbox' and dm.recipient_id = v_uid)
     or (p_box = 'sent' and dm.sender_id = v_uid)
  order by dm.created_at desc, dm.id desc
  limit 10 offset (v_page - 1) * 10;
end
$$;

-- A-6. 상세. 발신자 또는 수신자 본인만 볼 수 있고, 없는 쪽지와 남의 쪽지는 같은 오류로 응답한다.
create function public.dm_get(p_id bigint)
returns table (
  id           bigint,
  sender_id    uuid,
  recipient_id uuid,
  body         text,
  created_at   timestamptz,
  is_mine      boolean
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
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  return query
  select dm.id, dm.sender_id, dm.recipient_id, dm.body, dm.created_at, dm.sender_id = v_uid
  from public.direct_messages dm
  where dm.id = p_id and (dm.sender_id = v_uid or dm.recipient_id = v_uid);
  if not found then
    raise exception 'dm_not_found' using errcode = 'P0002';
  end if;
end
$$;

-- A-7. EXECUTE 권한: PUBLIC/anon 제거, authenticated 만 허용 (함수 내부에서 로그인·교사 인증을 다시 검사)
revoke all on function public.dm_find_recipient(text)     from public, anon, authenticated;
revoke all on function public.dm_send(uuid, text)         from public, anon, authenticated;
revoke all on function public.dm_list(text, integer)      from public, anon, authenticated;
revoke all on function public.dm_get(bigint)              from public, anon, authenticated;

grant execute on function public.dm_find_recipient(text)  to authenticated;
grant execute on function public.dm_send(uuid, text)      to authenticated;
grant execute on function public.dm_list(text, integer)   to authenticated;
grant execute on function public.dm_get(bigint)           to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 일반 역할의 테이블 직접 접근 불가 (기대: 1행, 전부 false)
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'direct_messages';

-- B-2. RLS 활성 및 정책 없음 (기대: rls_enabled=true, 정책 0행)
select c.relname, c.relrowsecurity as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'direct_messages';
select * from pg_policies where schemaname = 'public' and tablename = 'direct_messages';

-- B-3. RPC: SECURITY DEFINER, search_path 고정, anon 실행 불가, authenticated 실행 가능
--      (기대: 4행, secdef=true, search_path_fixed=true, anon_exec=false, auth_exec=true)
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'dm\_%' escape '\'
order by 1;

-- B-4. 제약과 인덱스 (기대: direct_messages_no_self, direct_messages_body_check, 외래키 2개, 인덱스 2개 + 기본키)
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.direct_messages'::regclass order by 1;
select indexname from pg_indexes where schemaname = 'public' and tablename = 'direct_messages' order by 1;

-- B-5. 게시(Realtime) 대상 아님 (기대: 0행)
select * from pg_publication_tables where schemaname = 'public' and tablename = 'direct_messages';

-- B-6. 기존 객체 무변경 확인 (적용 전 0-2 와 동일해야 함): 공개 게시판·알림 정책 목록
select tablename, policyname, cmd from pg_policies
where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes', 'notifications') order by 1, 2;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: 테이블을 삭제하면 모든 쪽지가 영구 삭제됩니다. 운영 데이터가 생긴 뒤에는 자동 롤백하지 말고
--       백업 후 수동으로 판단하십시오. 쪽지 화면(STEP 47 클라이언트 코드)을 먼저 되돌리세요.
--       공개 게시판·알림·익명게시판에는 영향이 없습니다.
-- =====================================================================
-- begin;
-- drop function if exists public.dm_get(bigint);
-- drop function if exists public.dm_list(text, integer);
-- drop function if exists public.dm_send(uuid, text);
-- drop function if exists public.dm_find_recipient(text);
-- drop table if exists public.direct_messages;
-- commit;
