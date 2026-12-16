-- migration: step06_profiles
-- operator-approval: CONFIRMED 심우진 2026-12-16
-- (운영자 검토 후 'CONFIRMED <승인자> <YYYY-MM-DD>' 로 바꾼다. 그 전에는 db:apply 가 거절한다.)
-- risk-ack: RLS, GRANT
-- rollback: 신규 DB 에 한해 수동 롤백 - public.my_profile_nickname_state 뷰, public.ensure_my_profile(), public.profiles_insert_guard(), public.profiles_guard() 함수와 public.profiles 테이블(트리거·정책·인덱스 포함)을 삭제한다. 프로필(닉네임) 데이터가 사라지므로 롤백 전에 반드시 백업한다.
--
-- STEP 06: 회원 프로필 기반.
--  1) public.profiles : auth.users.id 기반 회원 프로필(닉네임·선택 프로필 이미지 경로·계정 상태)
--  2) 닉네임 중복·동시 등록 방지(대소문자 무시 UNIQUE), 형식·예약어 CHECK
--  3) 계정 상태·시스템 필드(닉네임 설정·변경 시각 포함)의 자기 변경 차단(열 단위 GRANT + 생성·수정 트리거)
--  4) ensure_my_profile() : 로그인한 회원이 자기 프로필 행을 멱등하게 만든다(SECURITY INVOKER, RLS 적용)
--
-- 설계 메모
--  - 온보딩 상태는 별도 열 없이 nickname IS NULL 로 판별한다(닉네임 설정 전 = 온보딩 필요).
--  - auth.users 에 트리거를 달지 않는다(Supabase 관리 스키마 불변 원칙). 프로필 행은 최초 로그인 후 앱이 ensure_my_profile() 로 만든다.
--  - 이메일·전화번호 등 비공개 정보는 profiles 에 저장하지 않는다(auth.users 가 보관).
--  - 등급·팔로워·기념회원·활동 통계는 해당 STEP 에서 별도 테이블로 추가한다.
--  - 비회원(anon)에게는 profiles 접근을 주지 않는다. 비회원에게 보일 작성자 표시는 STEP 11~14 에서 정한다.
--  - 닉네임 변경 정책(확정): 최초 설정 후 60일마다 변경 가능, 횟수 제한·관리자 승인 없음, 변경 이력은 관리자만 열람. 변경 기능·UI·이력 테이블은 STEP 10 에서 구현한다.
--    이 마이그레이션은 기반만 둔다: nickname_set_at(최초 설정 시각), nickname_changed_at(마지막 변경 시각, 변경 전 NULL)을 서버 시각(now())으로만 기록하고
--    회원이 직접 쓰거나 초기화할 수 없다. 그 전까지는 한 번 정한 닉네임을 DB 가 변경하지 못하게 막는다(profiles_guard).
--    다음 변경 가능일 = coalesce(nickname_changed_at, nickname_set_at) + 60일. 회원은 뷰 my_profile_nickname_state 로 자기 값만 본다(타인에게 노출하지 않음).
--  - 계정 상태(status)를 바꾸는 절차(제재)는 STEP 42~45 에서 만든다. 지금은 일반 회원·서비스 키 모두 쓸 수 없다.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nickname text,
  avatar_path text,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  nickname_set_at timestamptz,
  nickname_changed_at timestamptz,
  constraint profiles_nickname_format check (nickname is null or nickname ~ '^[가-힣A-Za-z0-9_]{2,15}$'),
  constraint profiles_nickname_not_reserved check (
    nickname is null or nickname !~* '(admin|moderator|staff|system|관리자|운영자|운영진|운영팀|관리팀|시스템|창부대로)'
  ),
  constraint profiles_avatar_path_check check (
    avatar_path is null
    or (char_length(avatar_path) <= 200 and avatar_path like id::text || '/%' and avatar_path !~ '(\.\.|//|\\)')
  ),
  constraint profiles_status_check check (status in ('active', 'suspended')),
  constraint profiles_nickname_state_check check (
    (nickname is null) = (nickname_set_at is null)
    and (nickname_changed_at is null or (nickname_set_at is not null and nickname_changed_at >= nickname_set_at))
  )
);

comment on table public.profiles is '회원 프로필. auth.users.id 와 1:1. 이메일 등 비공개 정보는 저장하지 않는다. 온보딩 상태 = nickname IS NULL.';
comment on column public.profiles.nickname is '표시 닉네임. 온보딩 전에는 NULL. 대소문자 무시 UNIQUE.';
comment on column public.profiles.avatar_path is '프로필 이미지 저장소 경로(선택). 업로드 기능은 STEP 16~25 에서 구현한다.';
comment on column public.profiles.status is 'active: 정상, suspended: 제재 중. 회원이 직접 바꿀 수 없다.';
comment on column public.profiles.nickname_set_at is '닉네임을 처음 설정한 서버 시각. 트리거가 기록하며 회원이 쓸 수 없다. 타인에게 노출하지 않는다.';
comment on column public.profiles.nickname_changed_at is '닉네임을 마지막으로 변경한 서버 시각(변경 전 NULL). STEP 10 의 변경 절차만 기록한다. 타인에게 노출하지 않는다.';

create unique index profiles_nickname_lower_key on public.profiles (lower(nickname)) where nickname is not null;

alter table public.profiles enable row level security;

revoke all on table public.profiles from public, anon, authenticated, service_role;
-- 로그인한 회원: 자기 행과 '닉네임이 설정된 정상 회원'의 공개 열만 읽는다(닉네임 시각 열은 제외). 쓰기는 id(생성)·nickname·avatar_path 로 한정한다.
grant select (id, nickname, avatar_path, status, created_at, updated_at) on public.profiles to authenticated;
grant insert (id) on public.profiles to authenticated;
grant update (nickname, avatar_path) on public.profiles to authenticated;
-- 서버 키: 조회만 가능하다. 계정 상태 변경 등 쓰기 권한은 해당 절차를 만드는 STEP 에서 최소 범위로 추가한다.
grant select on public.profiles to service_role;

create policy profiles_select_visible on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or (status = 'active' and nickname is not null)
  );

create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check (id = (select auth.uid()));

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) and status = 'active')
  with check (id = (select auth.uid()) and status = 'active');

-- 생성 시 시스템 필드를 서버 값으로 고정한다. 회원은 id 열만 쓸 수 있지만(열 GRANT), 다른 경로(소유자·향후 서버 절차)에서도 상태·시각 조작을 막는 이중 방어이다.
create function public.profiles_insert_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from 'active' then
    raise exception 'profiles 는 정상(active) 상태로만 생성할 수 있습니다.' using errcode = '42501';
  end if;
  new.created_at := now();
  new.updated_at := now();
  new.nickname_set_at := case when new.nickname is not null then now() end;
  new.nickname_changed_at := null;
  return new;
end;
$$;

revoke all on function public.profiles_insert_guard() from public, anon, authenticated, service_role;

create trigger profiles_insert_guard_trg
  before insert on public.profiles
  for each row execute function public.profiles_insert_guard();

-- 시스템 필드 보호: id·status·created_at·닉네임 시각은 어떤 역할도 UPDATE 로 바꿀 수 없고, 한 번 정한 닉네임은 바꿀 수 없다.
-- 최초 설정(NULL → 값) 때만 닉네임 설정 시각을 서버 시각으로 기록한다.
-- STEP 10 에서 60일 변경을 열 때는 이 함수의 '닉네임 잠금' 분기를 (정상 상태 + 마지막 변경/최초 설정 후 60일 경과) 조건으로 바꾸고
-- nickname_changed_at 과 이력 기록을 함께 갱신한다. 새 마이그레이션에서 함수를 교체한다.
create function public.profiles_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.created_at is distinct from old.created_at
     or new.status is distinct from old.status
     or new.nickname_set_at is distinct from old.nickname_set_at
     or new.nickname_changed_at is distinct from old.nickname_changed_at then
    raise exception 'profiles 의 id·created_at·status·닉네임 시각은 변경할 수 없습니다.' using errcode = '42501';
  end if;
  if old.nickname is not null and new.nickname is distinct from old.nickname then
    raise exception 'profile_nickname_locked: 설정한 닉네임은 변경할 수 없습니다.' using errcode = '42501';
  end if;
  if old.nickname is null and new.nickname is not null then
    new.nickname_set_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.profiles_guard() from public, anon, authenticated, service_role;

create trigger profiles_guard_trg
  before update on public.profiles
  for each row execute function public.profiles_guard();

create trigger profiles_set_updated_at_trg
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- 마이페이지용: 자기 닉네임 시각과 다음 변경 가능일만 보여 준다. 뷰는 소유자 권한으로 읽되 auth.uid() 행만 반환한다(타인·비회원 0행).
create view public.my_profile_nickname_state
with (security_barrier = true)
as
select
  p.id,
  p.nickname_set_at,
  p.nickname_changed_at,
  coalesce(p.nickname_changed_at, p.nickname_set_at) + interval '60 days' as next_nickname_change_at
from public.profiles p
where p.id = (select auth.uid()) and p.nickname_set_at is not null;

comment on view public.my_profile_nickname_state is '내 닉네임 설정·변경 시각과 다음 변경 가능일(60일 정책). 본인 행만 반환한다.';

revoke all on table public.my_profile_nickname_state from public, anon, authenticated, service_role;
grant select on table public.my_profile_nickname_state to authenticated;

-- 내 프로필 행을 멱등하게 만들고 반환한다. SECURITY INVOKER 이므로 RLS·열 권한이 그대로 적용된다.
create function public.ensure_my_profile()
returns public.profiles
language plpgsql
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  result public.profiles;
begin
  if me is null then
    raise exception '로그인이 필요합니다.' using errcode = '28000';
  end if;
  insert into public.profiles (id) values (me) on conflict (id) do nothing;
  -- 닉네임 시각 열은 회원에게 열 권한이 없으므로 공개 열만 읽고 나머지는 NULL 로 채운다.
  select p.id, p.nickname, p.avatar_path, p.status, p.created_at, p.updated_at, null::timestamptz, null::timestamptz
    into result from public.profiles p where p.id = me;
  return result;
end;
$$;

revoke all on function public.ensure_my_profile() from public, anon, authenticated, service_role;
grant execute on function public.ensure_my_profile() to authenticated;
