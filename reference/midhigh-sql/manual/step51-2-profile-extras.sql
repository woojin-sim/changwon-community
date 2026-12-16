-- =====================================================================
-- MIDHIGH STEP 51-2 — 프로필 필수 기능 3종: 프로필 사진 · 관심 교과(복수) · 한 줄 자기소개(최대 80자)
-- (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- 이미 적용된 step51-profile.sql 은 수정·재실행하지 않습니다. 이 파일은 그 "다음" 순차 마이그레이션입니다.
-- 적용은 운영자가 Supabase SQL Editor 에서 Part 0 -> Part A -> Part B 순서로 직접 수행합니다.
--
-- 설계 요약
--   * 기존 profiles 의 컬럼·정책·GRANT·get_public_profiles 는 바꾸지 않습니다. school_level(학교급)·subject(담당 교과)·닉네임 규칙·
--     비공개 지역 RPC(step51-profile.sql)도 그대로입니다. 새 정보는 별도 비공개 테이블 public.profile_extras 에만 둡니다.
--     (profiles 의 SELECT 범위가 저장소에서 확인되지 않으므로 컬럼을 추가하면 목록·검색 응답으로 새어 나갈 수 있기 때문입니다.)
--   * profile_extras(user_id PK -> profiles(id), bio, interest_subjects, avatar_path, ...) 는 RLS 활성화 + 정책 0개 + anon/authenticated 권한 전부 회수.
--     직접 SELECT/INSERT/UPDATE/DELETE 는 불가하고 접근은 SECURITY DEFINER RPC 6개(search_path 고정, auth.uid() 검증)뿐입니다.
--       - profile_extras_get_mine()                 : 본인 자기소개·관심 교과·사진 유무
--       - profile_extras_save(bio, interests)       : 본인 자기소개(최대 80자, 한 줄)·관심 교과(허용 16종 중 최대 5개) 저장. 대상은 항상 auth.uid()
--       - profile_extras_get_public(user_id)        : 다른 회원 "1명"의 공개 프로필 정보(호출자·대상 모두 승인 교사일 때만, 아니면 0행). 목록 일괄 조회 경로 없음
--       - profile_avatar_set(path)                  : 본인 사진 경로 등록(승인 교사만, 경로는 '<본인 uid>/avatar-<32 hex>.<jpg|png|webp>' 형식 + 실제 객체 존재). 이전 경로 반환
--       - profile_avatar_clear()                    : 본인 사진 해제. 이전 경로 반환
--       - profile_avatar_get_path(user_id)          : 승인 교사 간 사진 경로 조회(서버 라우트 전용 용도)
--   * 사진 파일은 새 비공개 버킷 profile-avatars(public=false, 2MiB, jpeg/png/webp)에 둡니다. storage.objects 에 이 버킷용 정책을 만들지 않으므로
--     클라이언트(anon/authenticated)는 목록·다운로드·업로드·삭제를 직접 할 수 없고, Next.js 서버 라우트(/api/profile-avatar)만 서버 전용 키로 접근합니다.
--       업로드: 로그인 JWT 검증 -> 확장자·MIME·시그니처·용량 검증 -> 서버가 만든 무작위 경로로 저장 -> profile_avatar_set(RPC, auth.uid() 기준) -> 이전 파일 삭제
--       삭제  : profile_avatar_clear 가 돌려준 "DB 에 저장된 본인 이전 경로"만 삭제(클라이언트가 보낸 URL·경로는 사용하지 않음)
--       조회  : profile_avatar_get_path 로 승인 교사 간 권한 확인 후 서버가 바이트를 전달(공개 URL 없음)
--   * 익명게시판(anon_private)·STEP 42·등급 계산·검색·피드·구독 목록·쪽지·알림은 참조하지 않습니다. 새 정보는 회원 상세 프로필(및 본인 편집)에서만 읽습니다.
--
-- 이 STEP 에서 하지 않는 것: profiles 변경, 기존 storage 버킷·정책 변경, 기존 데이터 삭제·수정, 검색/추천/피드에 새 정보 노출.
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * STEP 51(step51-profile.sql)이 적용되어 있을 것.
--   * storage.buckets / storage.objects 가 있을 것(Supabase Storage). storage.objects 에 버킷 조건 없는 정책(전 버킷 공개)이 없을 것.
--   * 함수 소유자가 RLS 를 우회할 수 있을 것(Supabase SQL Editor 의 postgres).
--
-- 미결 정책(운영자 판단): 회원 탈퇴 시 profile_extras 행은 FK CASCADE 로 삭제되지만 Storage 객체는 자동 삭제되지 않습니다(고아 파일 정리 절차 필요).
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. 이미 있으면 안 되는 객체 (기대: 모두 0행)
select 'table' as kind, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'profile_extras'
union all
select 'function', p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('profile_extras_get_mine', 'profile_extras_save', 'profile_extras_get_public',
                                             'profile_avatar_set', 'profile_avatar_clear', 'profile_avatar_get_path')
union all
select 'bucket', b.id from storage.buckets b where b.id = 'profile-avatars';

-- 0-2. STEP 51 선행 객체 (기대: 테이블 2, 함수 5, 트리거 2 — 모두 있어야 Part A 가 진행됨)
select
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('profile_regions', 'profile_nickname_state')) as step51_tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('profile_nickname_status', 'profile_region_get_mine', 'profile_region_set',
                                                 'profile_region_get_public', 'profiles_nickname_guard')) as step51_functions,
  (select count(*) from pg_trigger where tgrelid = 'public.profiles'::regclass
    and tgname in ('profiles_nickname_guard', 'profiles_nickname_insert_guard')) as step51_triggers;

-- 0-3. profiles 에 이미 사진·소개·관심 관련 컬럼이 있는지 (기록용: 있다면 이 STEP 과 중복되므로 운영자가 확인)
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
  and column_name ~* '(bio|intro|avatar|photo|image|picture|interest)'
order by ordinal_position;

-- 0-4. Storage 버킷 목록과 buckets 컬럼 (기록용: file_size_limit·allowed_mime_types 컬럼이 있어야 함)
select id, public, file_size_limit, allowed_mime_types from storage.buckets order by id;
select column_name from information_schema.columns where table_schema = 'storage' and table_name = 'buckets'
  and column_name in ('file_size_limit', 'allowed_mime_types');

-- 0-5. storage.objects RLS 와 전체 정책 (기록용)
select relrowsecurity as rls_enabled from pg_class where oid = 'storage.objects'::regclass;
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname;

-- 0-6. 버킷 조건 없는 storage.objects 정책 (기대: 0행. 행이 있으면 새 버킷도 노출될 수 있어 Part A 가 중단됨 → 정책을 먼저 버킷 단위로 좁힐 것)
select policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and (roles && array['public', 'anon', 'authenticated']::name[])
  and coalesce(qual, '') || ' ' || coalesce(with_check, '') !~ 'bucket_id';

-- 0-7. Realtime 게시 범위 (기대: FOR ALL TABLES 가 아님)
select pubname, puballtables from pg_publication;

-- 0-8. 승인 회원 수 (기록용)
select count(*) filter (where verification_status = 'approved') as approved, count(*) as total from public.profiles;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
--   기존 데이터·정책·GRANT 를 바꾸지 않고 객체만 "추가"합니다.
-- =====================================================================
begin;

do $$
begin
  if to_regprocedure('auth.uid()') is null then
    raise exception 'step51-2 abort: auth.uid() not found';
  end if;
  if to_regclass('public.profiles') is null or to_regclass('public.profile_nickname_state') is null
     or to_regclass('public.profile_regions') is null then
    raise exception 'step51-2 abort: STEP 51 (step51-profile.sql) is not applied';
  end if;
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise exception 'step51-2 abort: storage.buckets / storage.objects not found';
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'storage' and table_name = 'buckets'
        and column_name in ('file_size_limit', 'allowed_mime_types')) <> 2 then
    raise exception 'step51-2 abort: storage.buckets lacks file_size_limit/allowed_mime_types';
  end if;

  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relname = 'profile_extras')
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname in ('profile_extras_get_mine', 'profile_extras_save',
                  'profile_extras_get_public', 'profile_avatar_set', 'profile_avatar_clear', 'profile_avatar_get_path'))
     or exists (select 1 from storage.buckets where id = 'profile-avatars') then
    raise exception 'step51-2 abort: STEP 51-2 objects already exist';
  end if;

  -- 버킷 조건 없는 storage.objects 정책이 있으면 새 비공개 버킷도 클라이언트에 노출될 수 있으므로 중단
  if exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (roles && array['public', 'anon', 'authenticated']::name[])
      and coalesce(qual, '') || ' ' || coalesce(with_check, '') !~ 'bucket_id'
  ) then
    raise exception 'step51-2 abort: a storage.objects policy is not scoped by bucket_id (see Part 0-6)';
  end if;

  -- 회원이 스스로 교사 인증 상태를 바꿀 수 있으면 승인 게이트가 무의미해지므로 중단
  if has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE')
     or has_column_privilege('anon', 'public.profiles', 'verification_status', 'UPDATE') then
    raise exception 'step51-2 abort: anon/authenticated can UPDATE profiles.verification_status';
  end if;
end
$$;

-- A-1. 비공개 테이블 (RLS 활성화, 정책 없음, 클라이언트 권한 없음. 허용 교과·길이·경로 형식은 DB 제약으로 강제)
create table public.profile_extras (
  user_id           uuid primary key references public.profiles (id) on delete cascade,
  bio               text check (bio is null or (
                      bio = btrim(bio) and char_length(bio) between 1 and 80 and bio !~ '[[:cntrl:]]')),
  interest_subjects text[] not null default '{}'::text[] check (
                      cardinality(interest_subjects) <= 5
                      and interest_subjects <@ array['국어', '수학', '영어', '사회', '역사', '도덕', '과학', '기술·가정',
                                                     '정보', '체육', '음악', '미술', '제2외국어', '한문', '진로·상담', '기타']::text[]),
  avatar_path       text check (avatar_path is null or
                      avatar_path ~ ('^' || user_id::text || '/avatar-[0-9a-f]{32}\.(jpg|png|webp)$')),
  avatar_updated_at timestamptz,
  updated_at        timestamptz not null default now()
);
alter table public.profile_extras enable row level security;
revoke all on table public.profile_extras from public, anon, authenticated;

-- A-2. 본인 조회 (행이 없으면 빈 값 한 행)
create function public.profile_extras_get_mine()
returns table (bio text, interest_subjects text[], has_avatar boolean, avatar_version timestamptz)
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
  return query
  select e.bio, e.interest_subjects, e.avatar_path is not null, e.avatar_updated_at
  from public.profile_extras e where e.user_id = v_uid;
  if not found then
    return query select null::text, '{}'::text[], false, null::timestamptz;
  end if;
end
$f$;

-- A-3. 본인 자기소개·관심 교과 저장 (대상은 항상 auth.uid(). 사진 경로는 건드리지 않음)
--   p_bio: 앞뒤 공백 제거 후 빈 문자열이면 삭제, 최대 80자, 제어문자(줄바꿈 포함) 불가.
--   p_interests: NULL/빈 배열이면 삭제, 허용 16종만, 중복은 제거, 최대 5개.
create function public.profile_extras_save(p_bio text, p_interests text[])
returns void
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid       uuid := auth.uid();
  v_bio       text := nullif(btrim(coalesce(p_bio, '')), '');
  v_allowed   text[] := array['국어', '수학', '영어', '사회', '역사', '도덕', '과학', '기술·가정',
                              '정보', '체육', '음악', '미술', '제2외국어', '한문', '진로·상담', '기타'];
  v_interests text[];
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    raise exception 'profile_not_found' using errcode = '22023';
  end if;
  if v_bio is not null and (char_length(v_bio) > 80 or v_bio ~ '[[:cntrl:]]') then
    raise exception 'profile_bio_invalid' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_interests), 0) > 20 then
    raise exception 'profile_interest_invalid' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_interests, '{}'::text[])) as s where s is null or s <> all (v_allowed)) then
    raise exception 'profile_interest_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(t.s order by t.first_pos), '{}'::text[]) into v_interests
  from (select s, min(o) as first_pos from unnest(coalesce(p_interests, '{}'::text[])) with ordinality as u (s, o) group by s) t;
  if cardinality(v_interests) > 5 then
    raise exception 'profile_interest_invalid' using errcode = '22023';
  end if;

  insert into public.profile_extras (user_id, bio, interest_subjects, updated_at)
  values (v_uid, v_bio, v_interests, now())
  on conflict (user_id) do update
    set bio = excluded.bio, interest_subjects = excluded.interest_subjects, updated_at = excluded.updated_at;
end
$f$;

-- A-4. 다른 회원 1명의 공개 프로필 정보 (프로필 상세 전용)
--   호출자·대상 모두 승인 교사일 때만 1행. 미승인·없는 회원·정보 없음은 모두 0행이라 구분할 수 없다. 본인 조회는 허용(미리보기).
create function public.profile_extras_get_public(p_user_id uuid)
returns table (bio text, interest_subjects text[], has_avatar boolean, avatar_version timestamptz)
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

  return query
  select e.bio, e.interest_subjects, e.avatar_path is not null, e.avatar_updated_at
  from public.profile_extras e
  join public.profiles pr on pr.id = e.user_id and pr.verification_status = 'approved'
  where e.user_id = p_user_id;
end
$f$;

-- A-5. 본인 사진 경로 등록. 서버 라우트가 Storage 에 올린 뒤 호출하며, 이전 경로(있다면)를 돌려줘 서버가 삭제하게 한다.
--   경로는 반드시 본인 uid 로 시작하는 서버 생성 형식이고 profile-avatars 버킷에 실제로 있어야 한다.
--   먼저 행을 만들고 FOR UPDATE 로 잠가 동시 교체 시 이전 파일이 고아가 되지 않게 한다.
create function public.profile_avatar_set(p_path text)
returns text
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
  v_old text;
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'profile_teacher_required' using errcode = '42501';
  end if;
  if p_path is null or p_path !~ ('^' || v_uid::text || '/avatar-[0-9a-f]{32}\.(jpg|png|webp)$') then
    raise exception 'profile_avatar_invalid' using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'profile-avatars' and o.name = p_path) then
    raise exception 'profile_avatar_invalid' using errcode = '22023';
  end if;

  insert into public.profile_extras (user_id) values (v_uid) on conflict (user_id) do nothing;
  select e.avatar_path into v_old from public.profile_extras e where e.user_id = v_uid for update;
  update public.profile_extras
     set avatar_path = p_path, avatar_updated_at = now(), updated_at = now()
   where user_id = v_uid;
  return case when v_old is distinct from p_path then v_old end;
end
$f$;

-- A-6. 본인 사진 해제. 이전 경로를 돌려줘 서버가 삭제하게 한다(대상은 항상 auth.uid()).
create function public.profile_avatar_clear()
returns text
language plpgsql
security definer
set search_path = ''
as $f$
declare
  v_uid uuid := auth.uid();
  v_old text;
begin
  if v_uid is null then
    raise exception 'profile_login_required' using errcode = '28000';
  end if;
  select e.avatar_path into v_old from public.profile_extras e where e.user_id = v_uid for update;
  if v_old is null then
    return null;
  end if;
  update public.profile_extras
     set avatar_path = null, avatar_updated_at = now(), updated_at = now()
   where user_id = v_uid;
  return v_old;
end
$f$;

-- A-7. 사진 경로 조회 (서버 라우트 전용 용도). 호출자·대상 모두 승인 교사일 때만(본인 포함), 아니면 NULL.
create function public.profile_avatar_get_path(p_user_id uuid)
returns text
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
    return null;
  end if;
  return (select e.avatar_path from public.profile_extras e
          join public.profiles pr on pr.id = e.user_id and pr.verification_status = 'approved'
          where e.user_id = p_user_id);
end
$f$;

-- A-8. 실행 권한: 로그인 회원만 (anon 과 PUBLIC 은 회수)
revoke all on function public.profile_extras_get_mine() from public, anon, authenticated;
revoke all on function public.profile_extras_save(text, text[]) from public, anon, authenticated;
revoke all on function public.profile_extras_get_public(uuid) from public, anon, authenticated;
revoke all on function public.profile_avatar_set(text) from public, anon, authenticated;
revoke all on function public.profile_avatar_clear() from public, anon, authenticated;
revoke all on function public.profile_avatar_get_path(uuid) from public, anon, authenticated;
grant execute on function public.profile_extras_get_mine() to authenticated;
grant execute on function public.profile_extras_save(text, text[]) to authenticated;
grant execute on function public.profile_extras_get_public(uuid) to authenticated;
grant execute on function public.profile_avatar_set(text) to authenticated;
grant execute on function public.profile_avatar_clear() to authenticated;
grant execute on function public.profile_avatar_get_path(uuid) to authenticated;

-- A-9. 비공개 버킷 (공개 URL 없음, 2MiB, jpeg/png/webp). storage.objects 정책은 만들지 않으므로 서버 전용 키로만 접근된다.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-avatars', 'profile-avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']);

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (적용 후 실행, 쓰기 없음)
-- =====================================================================

-- B-1. 요약
--   기대: protected_tables=1, policy_count=0, client_table_privs=0, secure_rpcs=6, bucket_private=1, bucket_limits=1,
--         bucket_policies=0, check_constraints=3, realtime_count=0, extras_rows=처음엔 0
select
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'profile_extras' and c.relrowsecurity) as protected_tables,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'profile_extras') as policy_count,
  (select count(*) from (values ('anon'), ('authenticated')) r (role)
    where has_any_column_privilege(r.role, 'public.profile_extras'::regclass, 'SELECT,INSERT,UPDATE,REFERENCES')) as client_table_privs,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('profile_extras_get_mine', 'profile_extras_save', 'profile_extras_get_public',
                        'profile_avatar_set', 'profile_avatar_clear', 'profile_avatar_get_path')
      and p.prosecdef
      and exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
      and not has_function_privilege('anon', p.oid, 'EXECUTE')
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')) as secure_rpcs,
  (select count(*) from storage.buckets where id = 'profile-avatars' and not public) as bucket_private,
  (select count(*) from storage.buckets where id = 'profile-avatars' and file_size_limit = 2097152
    and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']) as bucket_limits,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and coalesce(qual, '') || ' ' || coalesce(with_check, '') like '%profile-avatars%') as bucket_policies,
  (select count(*) from pg_constraint where conrelid = 'public.profile_extras'::regclass and contype = 'c') as check_constraints,
  (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'profile_extras') as realtime_count,
  (select count(*) from public.profile_extras) as extras_rows;

-- B-2. 기존 profiles 정책·GRANT 와 STEP 51 객체가 그대로 (기대: Part 0 / step51 Part B 와 동일)
select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'profiles' order by 1;
select has_column_privilege('authenticated', 'public.profiles', 'verification_status', 'UPDATE') as auth_update_status;
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('profile_nickname_status', 'profile_region_get_mine', 'profile_region_set',
                                                 'profile_region_get_public') and p.prosecdef) as step51_rpcs,
  (select count(*) from pg_trigger where tgrelid = 'public.profiles'::regclass
    and tgname in ('profiles_nickname_guard', 'profiles_nickname_insert_guard')) as step51_triggers;

-- B-3. 새 버킷 외 기존 storage 정책 수가 Part 0-5 와 동일 (기대: 동일)
select count(*) as storage_object_policies from pg_policies where schemaname = 'storage' and tablename = 'objects';


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 주의: 아래는 STEP 51-2 가 추가한 객체만 삭제합니다. profile_extras 의 자기소개·관심 교과·사진 경로는 이 롤백으로 사라집니다(필요하면 먼저 백업).
--       profiles 와 STEP 51 객체(닉네임·지역)는 건드리지 않습니다. 클라이언트도 함께 롤백하십시오(RPC 가 없으면 프로필 편집의 새 항목은 숨겨짐).
--       버킷 삭제 전에 업로드된 파일을 먼저 비워야 합니다. Supabase 는 SQL 로 storage.objects / storage.buckets 를 직접 삭제하는 것을 막을 수 있으므로
--       대시보드(Storage) 또는 Storage API 로 'profile-avatars' 버킷의 파일을 비우고 버킷을 삭제하십시오.
-- =====================================================================
-- begin;
-- drop function if exists public.profile_avatar_get_path(uuid);
-- drop function if exists public.profile_avatar_clear();
-- drop function if exists public.profile_avatar_set(text);
-- drop function if exists public.profile_extras_get_public(uuid);
-- drop function if exists public.profile_extras_save(text, text[]);
-- drop function if exists public.profile_extras_get_mine();
-- drop table if exists public.profile_extras;
-- commit;
-- (별도) 대시보드/Storage API 로 버킷 'profile-avatars' 의 파일을 모두 삭제한 뒤 버킷을 삭제
