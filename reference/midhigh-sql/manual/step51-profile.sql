-- =====================================================================
-- MIDHIGH STEP 51 — 회원 프로필 완성: 닉네임 변경 정책(60일·대소문자 무시 중복 금지) + 선택적 공개 지역
-- (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 적용은 운영자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 설계 요약
--   1) 닉네임
--      * 최초 설정(기존 닉네임이 NULL/빈 문자열)은 제한 없음. 이후 변경은 "마지막 변경 시각 + 정확히 60일(1440시간)"이 지나야 함.
--        (기존 회원은 마지막 변경 시각이 없으므로 앱이 첫 변경을 허용하고, 그 변경부터 60일이 시작됨 → 정책 결정 사항으로 README 에 기록)
--      * 대소문자만 다른 닉네임도 중복으로 막는 유일 인덱스 profiles_nickname_lower_key (lower(nickname)).
--      * 규칙은 profiles BEFORE INSERT 트리거(profiles_nickname_insert_guard)와 BEFORE UPDATE OF nickname 트리거(profiles_nickname_guard)가
--        같은 함수로 INSERT·UPDATE 와 같은 문장·같은 트랜잭션에서 강제합니다. 신규 프로필의 최초 닉네임도 앞뒤 공백 없음·2~15자·대소문자 무시 중복 금지
--        (닉네임 NULL/빈 문자열 = 미설정은 허용하여 닉네임 없는 가입 흐름을 보호). 최초 설정은 60일 제한·변경 시각 기록 대상이 아닙니다.
--        행 잠금 때문에 같은 회원의 동시 변경은 직렬화되고, 서로 다른 회원이 같은 닉네임을 동시에 잡으면 유일 인덱스가 한쪽을 거절합니다.
--        기존 클라이언트의 profiles UPDATE 경로(profile-setup)를 그대로 쓰므로 직접 UPDATE 로 우회할 수 없습니다.
--      * 마지막 변경 시각만 비공개 테이블 profile_nickname_state 에 둡니다(이전 닉네임·변경 이력은 저장하지 않음).
--      * profiles 의 정책·GRANT·기존 컬럼·내부 회원 ID 는 변경하지 않습니다. 게시글·댓글·구독·쪽지·인증 상태는 회원 ID 를 쓰므로 영향이 없습니다.
--   2) 지역(전국 17개 시·도, 선택 사항)
--      * profiles 에 컬럼을 추가하지 않고 별도 비공개 테이블 profile_regions 를 둡니다. profiles 의 SELECT 범위와
--        get_public_profiles 의 반환 컬럼이 저장소에서 확인되지 않으므로, 컬럼을 추가하면 원본이 새어 나갈 수 있기 때문입니다.
--      * 테이블은 RLS 활성화 + 정책 0개 + anon/authenticated 권한 전부 회수 → 직접 SELECT/INSERT/UPDATE/DELETE 불가.
--        접근은 SECURITY DEFINER RPC 3개(search_path 고정, auth.uid() 검증)뿐입니다.
--          - profile_region_get_mine()            : 본인 지역·공개 여부
--          - profile_region_set(region, is_public) : 본인 지역 설정·변경·삭제(NULL 이면 삭제), 공개 여부 변경
--          - profile_region_get_public(user_id)    : 다른 회원 "1명"의 공개 지역만(승인 회원 간, 비공개·미설정·본인·미승인 대상은
--                                                    모두 0행이라 구분할 수 없음). 여러 명을 한 번에 돌려주는 경로는 없음.
--      * 지역 미설정 = 행 없음(NULL), 공개 여부 기본 false. 익명게시판(anon_private)·STEP 42·등급 계산·검색·추천은 참조하지 않습니다.
--
-- 이 STEP 에서 하지 않는 것: profiles 정책/GRANT 변경, 기존 데이터 삭제·수정, 지역 기반 검색·추천, 상태 메시지(저장소에 구현 없음).
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * profiles(id uuid PK, nickname text/varchar, verification_status text) 가 있을 것.
--   * 대소문자만 다른 중복 닉네임이 없을 것(있으면 적용이 중단됩니다. 데이터는 자동으로 삭제·수정하지 않으므로 운영자가 먼저 정리해야 함).
--   * 함수 소유자가 RLS 를 우회할 수 있을 것(Supabase SQL Editor 의 postgres).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 이미 있으면 안 되는 객체 (기대: 모두 0행)
select 'table' as kind, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('profile_regions', 'profile_nickname_state')
union all
select 'function', p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('profile_nickname_status', 'profile_region_get_mine', 'profile_region_set',
                                             'profile_region_get_public', 'profiles_nickname_guard')
union all
select 'index', indexname from pg_indexes where schemaname = 'public' and indexname = 'profiles_nickname_lower_key'
union all
select 'trigger', tgname from pg_trigger where tgrelid = 'public.profiles'::regclass
  and tgname in ('profiles_nickname_guard', 'profiles_nickname_insert_guard');

-- 0-2. profiles 컬럼 전체 (기록용: 상태 메시지·지역 등 이 STEP 과 겹치는 컬럼이 이미 있는지 운영자가 확인)
select column_name, data_type, is_nullable from information_schema.columns
where table_schema = 'public' and table_name = 'profiles' order by ordinal_position;

-- 0-3. profiles 제약·인덱스·트리거·정책 (기록용: id PK 존재, 닉네임 유일 제약/인덱스, 기존 트리거와의 상호작용)
select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'public.profiles'::regclass order by 1;
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'profiles' order by 1;
select tgname, pg_get_triggerdef(oid) as def from pg_trigger where tgrelid = 'public.profiles'::regclass and not tgisinternal order by 1;
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'profiles' order by cmd, policyname;

-- 0-4. 대소문자 무시 중복 닉네임 (기대: 0행. 1행 이상이면 Part A 가 중단되므로 운영자가 해당 회원과 협의해 먼저 정리)
select lower(nickname) as nickname_lower, count(*) as members
from public.profiles where nickname is not null and btrim(nickname) <> ''
group by 1 having count(*) > 1;

-- 0-5. 닉네임 형식 위반(앞뒤 공백, 2~15자 밖) 현황 (기록용: 새 규칙은 "닉네임을 새로 넣거나 바꿀 때"만 적용되며 기존 값은 그대로 둠)
select count(*) filter (where nickname <> btrim(nickname)) as padded,
       count(*) filter (where char_length(nickname) < 2 or char_length(nickname) > 15) as bad_length,
       count(*) filter (where nickname is null or btrim(nickname) = '') as no_nickname,
       count(*) as total
from public.profiles;

-- 0-6. 권한 (기대: verification_status UPDATE 불가. nickname UPDATE 는 앱이 쓰는 경로라 가능해야 함)
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as auth_update_status,
       has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE')          as anon_update_status,
       has_column_privilege('authenticated', 'public.profiles', 'nickname', 'UPDATE')            as auth_update_nickname;

-- 0-7. get_public_profiles 반환 컬럼 (기록용: 지역·변경 시각 같은 컬럼이 없어야 함. 이 STEP 은 이 함수를 변경하지 않음)
select p.proname, p.prosecdef as security_definer, pg_get_function_result(p.oid) as returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'get_public_profiles';

-- 0-8. Realtime 게시 범위 (기대: FOR ALL TABLES 가 아니고 profiles 가 게시되지 않음)
select pubname, puballtables from pg_publication;
select schemaname, tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'profiles';

-- 0-9. 신규 프로필 INSERT 경로 (기대: 0행. 행이 있으면 해당 함수가 닉네임을 직접 넣는 것이므로 Part A 가 중단됨 → 정의를 검토해 새 INSERT 규칙
--      (NULL/빈 문자열 또는 앞뒤 공백 없는 2~15자, 대소문자 무시 유일)과 맞는지 확인한 뒤 진행)
select n.nspname as schema, p.proname, p.prosecdef as security_definer
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f'
  and p.prosrc ~* 'insert\s+into\s+("?public"?\.)?"?profiles"?' and p.prosrc ~* 'nickname';

-- 0-10. 가입(auth.users) 트리거와 profiles INSERT 권한·정책 (기록용: 신규 프로필 행을 누가 만드는지 운영자가 확인)
select t.tgname, pg_get_triggerdef(t.oid) as def from pg_trigger t where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal order by 1;
select p.proname, left(p.prosrc, 400) as body_head
from pg_trigger t join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal;
select has_table_privilege('authenticated', 'public.profiles', 'INSERT') as auth_insert,
       has_table_privilege('anon', 'public.profiles', 'INSERT')          as anon_insert,
       has_column_privilege('authenticated', 'public.profiles', 'nickname', 'INSERT') as auth_insert_nickname;
select count(*) as profiles_without_nickname from public.profiles where nickname is null or btrim(nickname) = '';


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
--   기존 데이터·정책·GRANT 를 바꾸지 않고 객체만 "추가"합니다.
-- =====================================================================
begin;

do $$
declare
  v_bad text;
begin
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step51 abort: auth.uid() not found';
  end if;
  if to_regclass('public.profiles') is null then
    raise exception 'step51 abort: public.profiles not found';
  end if;

  select string_agg(want.c || ' (' || want.ty || ')', ', ') into v_bad
  from (values ('id', 'uuid'), ('nickname', 'text'), ('verification_status', 'text')) as want (c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = 'profiles' and ic.column_name = want.c
      and (ic.data_type = want.ty or (want.ty = 'text' and ic.data_type in ('text', 'character varying')))
  );
  if v_bad is not null then
    raise exception 'step51 abort: unexpected profiles columns/types: %', v_bad;
  end if;

  -- profile_regions / profile_nickname_state 가 profiles(id) 를 참조하려면 id 에 PK 또는 유일 제약이 있어야 한다.
  if not exists (
    select 1 from pg_constraint c
    where c.conrelid = 'public.profiles'::regclass and c.contype in ('p', 'u')
      and c.conkey = array[(select a.attnum from pg_attribute a where a.attrelid = 'public.profiles'::regclass and a.attname = 'id')]
  ) then
    raise exception 'step51 abort: profiles.id has no primary/unique constraint';
  end if;

  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 승인 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step51 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;

  -- 트리거·RPC 가 비공개 테이블을 읽고 쓰려면 소유자가 RLS 를 우회할 수 있어야 한다(테이블은 RLS 활성화 상태로 만들어짐).
  if not exists (select 1 from pg_roles r where r.rolname = current_user and (r.rolsuper or r.rolbypassrls)) then
    if exists (
      select 1 from pg_class c where c.oid = 'public.profiles'::regclass and c.relforcerowsecurity
    ) then
      raise exception 'step51 abort: function owner (%) cannot bypass RLS', current_user;
    end if;
  end if;

  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relname in ('profile_regions', 'profile_nickname_state'))
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname in ('profile_nickname_status', 'profile_region_get_mine',
                  'profile_region_set', 'profile_region_get_public', 'profiles_nickname_guard'))
     or exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'profiles_nickname_lower_key')
     or exists (select 1 from pg_trigger where tgrelid = 'public.profiles'::regclass
                and tgname in ('profiles_nickname_guard', 'profiles_nickname_insert_guard')) then
    raise exception 'step51 abort: STEP 51 objects already exist';
  end if;

  -- 신규 가입 흐름 보호: 클라이언트는 profiles 에 INSERT 하지 않고 signUp 에 닉네임도 보내지 않는다(저장소 확인).
  -- 프로필 행은 DB 쪽(가입 트리거 등)이 만든다고 보며, 그 함수가 닉네임을 직접 채우면 새 INSERT 규칙(2~15자·공백 금지·대소문자 중복 금지)에
  -- 걸려 가입이 실패할 수 있다. 저장소에 정의가 없으므로 그런 함수가 있으면 적용을 중단하고 Part 0-9 로 정의를 검토하게 한다.
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f'
      and p.prosrc ~* 'insert\s+into\s+("?public"?\.)?"?profiles"?' and p.prosrc ~* 'nickname'
  ) then
    raise exception 'step51 abort: a function inserts profiles with nickname (see Part 0-9); review it before applying';
  end if;

  -- 대소문자 무시 유일 인덱스를 만들 수 있어야 한다. 기존 데이터는 삭제·수정하지 않는다.
  if exists (
    select 1 from public.profiles where nickname is not null and btrim(nickname) <> ''
    group by lower(nickname) having count(*) > 1
  ) then
    raise exception 'step51 abort: case-insensitive duplicate nicknames exist (see Part 0-4); resolve them first';
  end if;
end
$$;

-- A-1. 닉네임: 대소문자 무시 전체 회원 유일 (빈 닉네임은 제외)
create unique index profiles_nickname_lower_key on public.profiles (lower(nickname))
  where nickname is not null and btrim(nickname) <> '';

-- A-2. 닉네임 마지막 변경 시각 (비공개: RLS 활성화, 정책 없음, 클라이언트 권한 없음. 변경 이력·이전 닉네임은 저장하지 않음)
create table public.profile_nickname_state (
  user_id         uuid primary key references public.profiles (id) on delete cascade,
  last_changed_at timestamptz not null default now()
);
alter table public.profile_nickname_state enable row level security;
revoke all on table public.profile_nickname_state from public, anon, authenticated;

-- A-3. 지역 (비공개: 같은 방식. 미설정 = 행 없음, 공개 여부 기본 false)
create table public.profile_regions (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  region     text not null check (region in (
               '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종',
               '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주')),
  is_public  boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.profile_regions enable row level security;
revoke all on table public.profile_regions from public, anon, authenticated;

-- A-4. 닉네임 규칙 트리거 (INSERT·UPDATE 와 같은 문장·트랜잭션에서 실행되어 원자적)
--   * INSERT(신규 프로필): 호출자와 무관하게(auth.uid() 가 NULL 인 가입 트리거 포함) 닉네임이 NULL 또는 빈 문자열이면 "미설정"으로 허용하고,
--     그 외에는 앞뒤 공백 없음·2~15자를 요구한다. 대소문자 무시 중복은 A-1 의 유일 인덱스가 막는다. 변경 시각은 기록하지 않는다(최초 설정).
--   * UPDATE: auth.uid() 가 NULL(서비스 롤·SQL Editor 운영 작업)이면 규칙을 적용하지 않는다. 클라이언트 요청은 항상 uid 가 있다.
--   * 최초 설정(기존 닉네임 NULL/빈 문자열)은 형식 검사만 하고 제한 없음이며 변경 시각을 기록하지 않는다.
--   * 그 외 변경은 형식 검사(앞뒤 공백 없음, 2~15자) 후 마지막 변경으로부터 1440시간(= 정확히 60일) 경과를 요구하고 시각을 기록한다.
--   * 이 UPDATE 가 이후 유일 인덱스 위반 등으로 실패하면 같은 트랜잭션의 시각 기록도 함께 롤백된다.
create function public.profiles_nickname_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid  uuid := auth.uid();
  v_last timestamptz;
begin
  if tg_op = 'INSERT' then
    if new.nickname is not null and new.nickname <> ''
       and (new.nickname <> btrim(new.nickname) or char_length(new.nickname) not between 2 and 15) then
      raise exception 'nickname_invalid' using errcode = '22023';
    end if;
    return new;
  end if;
  if v_uid is null then
    return new;
  end if;
  if old.nickname is null or btrim(old.nickname) = '' then
    if new.nickname is not null and (new.nickname <> btrim(new.nickname) or char_length(new.nickname) not between 2 and 15) then
      raise exception 'nickname_invalid' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.nickname is null or new.nickname <> btrim(new.nickname) or char_length(new.nickname) not between 2 and 15 then
    raise exception 'nickname_invalid' using errcode = '22023';
  end if;

  select s.last_changed_at into v_last from public.profile_nickname_state s where s.user_id = old.id for update;
  if v_last is not null and now() < v_last + make_interval(hours => 1440) then
    raise exception 'nickname_change_too_soon' using errcode = '22023';
  end if;

  insert into public.profile_nickname_state (user_id, last_changed_at) values (old.id, now())
  on conflict (user_id) do update set last_changed_at = excluded.last_changed_at;
  return new;
end
$f$;
revoke all on function public.profiles_nickname_guard() from public, anon, authenticated;

create trigger profiles_nickname_guard
  before update of nickname on public.profiles
  for each row
  when (old.nickname is distinct from new.nickname)
  execute function public.profiles_nickname_guard();

create trigger profiles_nickname_insert_guard
  before insert on public.profiles
  for each row
  when (new.nickname is not null)
  execute function public.profiles_nickname_guard();

-- A-5. 닉네임 변경 가능 여부 (본인만, auth.uid() 기준. 변경 이력은 돌려주지 않음)
create function public.profile_nickname_status()
returns table (can_change boolean, next_change_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid  uuid := auth.uid();
  v_next timestamptz;
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  select s.last_changed_at + make_interval(hours => 1440) into v_next
  from public.profile_nickname_state s where s.user_id = v_uid;
  if v_next is null or now() >= v_next then
    return query select true, null::timestamptz;
  else
    return query select false, v_next;
  end if;
end
$f$;

-- A-6. 본인 지역 조회 (미설정이면 region NULL, is_public false 한 행)
create function public.profile_region_get_mine()
returns table (region text, is_public boolean)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  return query select r.region, r.is_public from public.profile_regions r where r.user_id = v_uid;
  if not found then
    return query select null::text, false;
  end if;
end
$f$;

-- A-7. 본인 지역 설정·변경·삭제 (p_region 이 NULL/빈 문자열이면 삭제. 대상은 항상 auth.uid())
create function public.profile_region_set(p_region text, p_is_public boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid    uuid := auth.uid();
  v_region text := nullif(btrim(coalesce(p_region, '')), '');
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  if v_region is null then
    delete from public.profile_regions where user_id = v_uid;
    return;
  end if;
  if v_region not in ('서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종',
                      '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주') then
    raise exception 'profile_region_invalid' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    raise exception 'profile_not_found' using errcode = '22023';
  end if;

  insert into public.profile_regions (user_id, region, is_public, updated_at)
  values (v_uid, v_region, coalesce(p_is_public, false), now())
  on conflict (user_id) do update
    set region = excluded.region, is_public = excluded.is_public, updated_at = excluded.updated_at;
end
$f$;

-- A-8. 다른 회원 1명의 공개 지역 (프로필 상세 전용)
--   호출자와 대상 모두 승인 교사여야 하고, 대상이 공개로 설정한 경우에만 1행을 돌려준다.
--   비공개·미설정·본인·미승인 대상·없는 회원은 모두 0행이라 서로 구분할 수 없다. 대상 ID 를 한 개만 받는다.
create function public.profile_region_get_public(p_user_id uuid)
returns table (region text)
language plpgsql
stable
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'profile_teacher_required' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'profile_invalid_user' using errcode = '22023';
  end if;
  if p_user_id = v_uid then
    return;
  end if;

  return query
  select r.region
  from public.profile_regions r
  join public.profiles pr on pr.id = r.user_id and pr.verification_status = 'approved'
  where r.user_id = p_user_id and r.is_public;
end
$f$;

-- A-9. 실행 권한: 로그인 회원만 (anon 과 PUBLIC 은 회수)
revoke all on function public.profile_nickname_status() from public, anon, authenticated;
revoke all on function public.profile_region_get_mine() from public, anon, authenticated;
revoke all on function public.profile_region_set(text, boolean) from public, anon, authenticated;
revoke all on function public.profile_region_get_public(uuid) from public, anon, authenticated;
grant execute on function public.profile_nickname_status() to authenticated;
grant execute on function public.profile_region_get_mine() to authenticated;
grant execute on function public.profile_region_set(text, boolean) to authenticated;
grant execute on function public.profile_region_get_public(uuid) to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (적용 후 실행, 쓰기 없음)
-- =====================================================================

-- B-1. 요약
--   기대: protected_tables=2, policy_count=0, client_table_privs=0, secure_rpcs=4, trigger_count=2, unique_index=1,
--         realtime_count=0, regions_set=기존 값 유지(처음엔 0), nickname_state=처음엔 0
select
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('profile_regions', 'profile_nickname_state') and c.relrowsecurity) as protected_tables,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('profile_regions', 'profile_nickname_state')) as policy_count,
  (select count(*) from (values ('profile_regions'), ('profile_nickname_state')) t (name),
          (values ('anon'), ('authenticated')) r (role)
    where has_any_column_privilege(r.role, ('public.' || t.name)::regclass, 'SELECT,INSERT,UPDATE,REFERENCES')) as client_table_privs,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('profile_nickname_status', 'profile_region_get_mine', 'profile_region_set', 'profile_region_get_public')
      and p.prosecdef
      and exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
      and not has_function_privilege('anon', p.oid, 'EXECUTE')
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')) as secure_rpcs,
  (select count(*) from pg_trigger where tgrelid = 'public.profiles'::regclass
    and tgname in ('profiles_nickname_guard', 'profiles_nickname_insert_guard') and not tgisinternal) as trigger_count,
  (select count(*) from pg_indexes where schemaname = 'public' and indexname = 'profiles_nickname_lower_key') as unique_index,
  (select count(*) from pg_publication_tables where pubname = 'supabase_realtime'
    and tablename in ('profile_regions', 'profile_nickname_state')) as realtime_count,
  (select count(*) from public.profile_regions) as regions_set,
  (select count(*) from public.profile_nickname_state) as nickname_state;

-- B-2. 트리거 함수가 클라이언트에서 호출 불가 (기대: anon_exec=false, auth_exec=false)
select p.proname, p.prosecdef as security_definer, p.proconfig as config,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'profiles_nickname_guard';

-- B-3. 기존 profiles 정책·GRANT 가 Part 0-3·0-6 과 동일 (기대: 동일), get_public_profiles 반환 컬럼 불변
select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'profiles' order by 1;
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as auth_update_status;
select pg_get_function_result(p.oid) as get_public_profiles_returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_public_profiles';


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 주의: 아래는 STEP 51 이 추가한 객체만 삭제합니다. profile_regions 의 지역 값과 profile_nickname_state 의 변경 시각은
--       이 롤백으로 사라집니다(필요하면 먼저 백업). profiles 의 데이터·정책·GRANT 는 건드리지 않으므로 닉네임·회원 ID 는 그대로입니다.
--       닉네임 규칙(60일·대소문자 유일)이 함께 사라지므로, 클라이언트 롤백(프로필 편집 화면)과 함께 판단하십시오.
-- =====================================================================
-- begin;
-- drop trigger if exists profiles_nickname_insert_guard on public.profiles;
-- drop trigger if exists profiles_nickname_guard on public.profiles;
-- drop function if exists public.profiles_nickname_guard();
-- drop function if exists public.profile_region_get_public(uuid);
-- drop function if exists public.profile_region_set(text, boolean);
-- drop function if exists public.profile_region_get_mine();
-- drop function if exists public.profile_nickname_status();
-- drop table if exists public.profile_regions;
-- drop table if exists public.profile_nickname_state;
-- drop index if exists public.profiles_nickname_lower_key;
-- commit;
