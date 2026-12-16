-- =====================================================================================================
-- MIDHIGH STEP 52-3 — 구독(follows) DB 보안 보강
--
-- 이 파일은 운영자가 검토한 뒤 Supabase SQL Editor 에서 직접 실행한다. 저장소 작업(Copilot)은 실행하지 않았고 실DB 에도 접속하지 않았다.
--
-- 근거(STEP 52-2 실DB 점검 결과, 운영자 제공)
--   follows : RLS on, PK(follower_id, following_id), CHECK(follower_id <> following_id), FK auth.users ON DELETE CASCADE,
--             authenticated = SELECT/INSERT/DELETE, anon = 권한 없음.
--             정책: DELETE 'Users can unfollow' (follower_id = auth.uid()),
--                   INSERT 'Users can follow others' (follower_id = auth.uid() AND following_id <> auth.uid()),
--                   SELECT 'Authenticated users can read follows' (true)  <- 미승인 회원도 전체 구독 관계를 읽을 수 있다.
--   profiles: SELECT/UPDATE 정책은 본인 행만(auth.uid() = id). verification_status approved 1 / pending 5.
--   get_public_profiles(uuid[]): SECURITY DEFINER, STABLE, search_path='', 반환 id·nickname·school_level·subject,
--             로그인만 검사하고 승인 여부는 검사하지 않는다 <- 미승인 회원 정보가 입력 ID 로 조회된다.
--
-- 이 파일이 바꾸는 것 (총 5가지)
--   1) public.midhigh_is_approved_peer(uuid)  새 SECURITY DEFINER 헬퍼(승인 판정 전용)
--   2) follows INSERT 정책 교체 : 같은 이름 'Users can follow others' 를 DROP 후 재생성(승인 교사 -> 승인 교사만)
--   3) follows SELECT 정책 교체 : 'Authenticated users can read follows'(true) 를 DROP 하고 새 정책으로 대체
--   4) public.get_public_profiles(uuid[]) 를 CREATE OR REPLACE : 승인 호출자 + 승인 대상만 반환(시그니처·반환 컬럼 동일)
--   5) 헬퍼 / get_public_profiles 의 EXECUTE 권한 명시
--
-- 바꾸지 않는 것
--   follows 의 데이터·컬럼·PK·CHECK·FK·인덱스·트리거·GRANT, DELETE 정책('Users can unfollow'),
--   profiles 의 정책·컬럼·트리거, profile_avatar_get_path 및 STEP 51 함수, notifications / 구독 알림 트리거,
--   anon_private(익명게시판), STEP 42 보안 코드, 기존 STEP 45~51 SQL 파일. 기존 구독 행은 삭제·수정하지 않는다.
--
-- 정책 변화 요약
--   INSERT  : 변경 전 "본인 명의 + 자기 자신 아님"                         -> 변경 후 + "호출자 승인 + 대상 승인"
--   SELECT  : 변경 전 "로그인한 누구나 전체 열람(true)"                     -> 변경 후 "내가 구독한 행(본인 follower) 또는
--                                                                               호출자·구독자·구독 대상이 모두 승인인 행"
--   DELETE  : 변경 없음(본인이 follower 인 행만 삭제 가능. 승인 상태와 무관하게 구독 취소 가능)
--   get_public_profiles : 변경 전 "로그인만 확인"                           -> 변경 후 "승인 호출자에게 승인 회원 행만 반환"
--                         미승인 호출자는 오류가 아니라 0행(기존 화면이 error 에 throw 하지 않도록 호환 우선, 존재 여부도 숨김)
--
-- 알려진 부작용 (운영자 확인 필요)
--   a) SELECT 정책 때문에 미승인 회원이 구독자 수·구독 중 수·목록을 보면 0 으로 보인다(본인이 구독한 행 제외).
--   b) 승인 회원 A 가 이미 구독 중인 B 가 미승인으로 바뀌면, A 는 본인 행이라 계속 보고 취소할 수 있다.
--      다만 B 의 프로필은 get_public_profiles 에서 빠지므로 목록 화면에서는 숨겨지고, A 의 '구독 중' 숫자에는 포함될 수 있다.
--   c) 게시글·댓글·알림 화면에서 작성자가 미승인이면 닉네임 조회가 비어 기본 표기로 대체된다(기존에는 닉네임이 보였다).
--   d) 승인 회원이 현재 1명이므로 승인 교사 2명 사이의 실제 구독/취소/목록 시험은 불가능하다. 2번째 승인 회원이 생긴 뒤 Part B-12 로 시험한다.
--   e) 승인 판정은 follows 행마다 헬퍼를 호출한다. 현재 규모에서는 문제없고, 구독이 수만 건이 되면 성능 재검토가 필요하다(추정).
--   f) 승인 상태 변경(승인 취소 등)이 follows 데이터를 자동 정리하지는 않는다. 이번 단계는 데이터를 건드리지 않는다.
--
-- 구성
--   Part 0 : 읽기 전용 사전 점검 + 롤백용 원본 저장(결과를 반드시 보관)
--   Part A : 적용(단일 트랜잭션, 사전 가드 포함)
--   Part B : 읽기 전용 사후 검증
--   Part C : 수동 롤백(전부 주석 처리)
-- =====================================================================================================


-- =====================================================================================================
-- Part 0 — 읽기 전용 사전 점검 (각 번호를 하나씩 선택 실행하고 결과를 보관한다)
-- =====================================================================================================

-- 0-1. 대상 객체와 RLS. 기대: follows·profiles 존재, follows relrowsecurity = true
select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c
where c.oid in ('public.follows'::regclass, 'public.profiles'::regclass)
order by c.relname;

-- 0-2. profiles.verification_status 존재와 값 분포(집계만). 기대: 컬럼 존재, approved 1 / pending 5 (운영자 보고와 동일)
select pr.verification_status, count(*) as members
from public.profiles pr
group by pr.verification_status
order by 1 nulls first;

-- 0-3. follows 의 현재 RLS 정책 [롤백용으로 결과 보관]. 기대: 정확히 3개
--      (DELETE 'Users can unfollow' / INSERT 'Users can follow others' / SELECT 'Authenticated users can read follows')
--      위험 신호: 이 3개 외의 permissive 정책이 더 있으면 새 정책을 우회하므로 Part A 가드가 중단시킨다.
select policyname, permissive, roles, cmd, qual as using_expr, with_check as with_check_expr
from pg_policies
where schemaname = 'public' and tablename = 'follows'
order by cmd, policyname;

-- 0-4. get_public_profiles 의 현재 정의 전문 [롤백용으로 셀 전체를 복사해 보관]
--      Part A 가드는 아래 값이 'p_user_ids uuid[]' 와 'TABLE(id uuid, nickname text, school_level text, subject text)' 인지 검사한다.
select p.oid::regprocedure::text                         as signature,
       pg_get_function_identity_arguments(p.oid)         as identity_args,
       pg_get_function_result(p.oid)                     as result_type,
       p.prosecdef                                       as security_definer,
       p.provolatile                                     as volatility,
       p.proconfig                                       as settings,
       p.proacl::text                                    as acl
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'get_public_profiles';

select pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'get_public_profiles';

-- 0-4b. [롤백 필수 보관] 기존 get_public_profiles 의 EXECUTE 권한을 복구하는 문장 생성(조회만 하며 실행되지 않는다).
--       아래 결과 문장 전체를 위 0-4 정의 전문과 함께 보관한다. PUBLIC 부여가 있으면 grant ... to PUBLIC 문장으로 나온다.
--       Part A 는 기존 EXECUTE 권한을 회수한 뒤 authenticated, service_role 에만 다시 부여하므로 권한이 바뀐다. Part C 가 이 문장으로 되돌린다.
select format('grant execute on function public.get_public_profiles(uuid[]) to %s;',
              case when a.grantee = 0 then 'PUBLIC' else quote_ident(pg_get_userbyid(a.grantee)) end) as restore_grant_statement
from pg_proc p
cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
where p.oid = 'public.get_public_profiles(uuid[])'::regprocedure
  and a.privilege_type = 'EXECUTE'
order by 1;

-- 0-5. 같은 역할의 기존 승인 판정 헬퍼가 DB 에 이미 있는지(저장소 SQL 에는 없음). 기대: 0행 또는 본 파일과 무관한 함수
--      위험 신호: 'midhigh_is_approved_peer' 가 이미 있으면 Part A 의 CREATE FUNCTION 이 실패한다(트랜잭션 전체 롤백).
select p.oid::regprocedure::text as signature, p.prosecdef as security_definer
from pg_proc p
where p.pronamespace in ('public'::regnamespace)
  and (p.proname ~* '(approved|is_teacher|teacher_approved|verified)' or p.proname = 'midhigh_is_approved_peer')
order by 1;

-- 0-6. get_public_profiles 에 의존하는 뷰·함수 [기대: 0행. CREATE OR REPLACE 는 의존 객체를 깨지 않지만 참고용]
select distinct d.classid::regclass::text as dependent_catalog, d.objid
from pg_depend d
where d.refclassid = 'pg_proc'::regclass
  and d.refobjid in (select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'get_public_profiles')
  and d.deptype = 'n';

-- 0-7. 기존 구독 데이터 영향 범위(집계만, 회원 ID 출력 없음). Part B-7 의 total 과 같아야 한다.
--      approved_pairs 가 아닌 행은 적용 후 '본인이 follower 인 경우'에만 보이게 된다(삭제되지는 않는다).
select count(*)                                                                    as total,
       count(*) filter (where fr.verification_status = 'approved' and fg.verification_status = 'approved') as approved_pairs,
       count(*) filter (where fr.verification_status is distinct from 'approved') as follower_not_approved,
       count(*) filter (where fg.verification_status is distinct from 'approved') as following_not_approved,
       count(*) filter (where f.follower_id = f.following_id)                      as self_follow_rows
from public.follows f
left join public.profiles fr on fr.id = f.follower_id
left join public.profiles fg on fg.id = f.following_id;

-- 0-8. follows 의 트리거(구독 알림 포함) [기록용: 적용 전후 동일해야 한다]
select t.tgname, t.tgenabled, p.proname as function_name
from pg_trigger t join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.follows'::regclass and not t.tgisinternal
order by t.tgname;

-- 0-9. follows 의 테이블 권한 [기록용: 적용 전후 동일해야 한다. 기대: authenticated SELECT/INSERT/DELETE, anon 없음]
select r.role_name,
       has_table_privilege(r.role_name, 'public.follows', 'SELECT') as can_select,
       has_table_privilege(r.role_name, 'public.follows', 'INSERT') as can_insert,
       has_table_privilege(r.role_name, 'public.follows', 'UPDATE') as can_update,
       has_table_privilege(r.role_name, 'public.follows', 'DELETE') as can_delete
from (values ('anon'), ('authenticated'), ('service_role')) as r(role_name);


-- =====================================================================================================
-- Part A — 적용 (아래 begin; 부터 commit; 까지를 한 번에 선택해 실행한다. 오류가 나면 전체 롤백되어 아무것도 바뀌지 않는다.)
--   실행 전 필수: Part 0-3(정책 원본), 0-4(함수 정의 전문), 0-4b(함수 권한 복구 문장)의 결과를 파일로 보관했는지 확인한다.
--   보관하지 않았다면 Part A 를 실행하지 않는다(롤백 시 기존 함수 원문과 권한을 복구할 수 없다).
-- =====================================================================================================
begin;

-- A-0. 사전 가드: 예상과 다르면 아무것도 바꾸지 않고 중단한다.
do $guard$
declare
  v_policy_total integer;
  v_policy_match integer;
  v_policies     text;
  v_args         text;
  v_result       text;
begin
  if to_regclass('public.follows') is null or to_regclass('public.profiles') is null then
    raise exception 'step52-3 abort: public.follows / public.profiles not found';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'verification_status'
  ) then
    raise exception 'step52-3 abort: public.profiles.verification_status not found';
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.follows'::regclass) then
    raise exception 'step52-3 abort: RLS is not enabled on public.follows';
  end if;

  -- follows 정책이 보고된 3개와 이름·명령·permissive·대상 role·조건까지 같아야 한다.
  --   모르는 정책(특히 permissive)이 하나라도 더 있으면 새 정책을 우회할 수 있으므로 총 개수도 3개로 고정한다.
  --   조건식은 공백·괄호·대소문자·'(SELECT auth.uid() AS uid)' 표기 차이를 제거한 뒤 비교한다(정상 정책을 표기 차이로 거부하지 않기 위함).
  --   하나라도 맞지 않으면 아무것도 바꾸지 않고 중단한다. 이때 Part 0-3 결과를 전달해 정책을 다시 확인받는다.
  select count(*) into v_policy_total
  from pg_policies p
  where p.schemaname = 'public' and p.tablename = 'follows';

  with n as (
    select p.policyname, p.cmd, p.permissive, p.roles::text as roles_text,
           regexp_replace(regexp_replace(lower(coalesce(p.qual, '')), '[[:space:]()]', '', 'g'),
                          'selectauth\.uidasuid', 'auth.uid', 'g') as q,
           regexp_replace(regexp_replace(lower(coalesce(p.with_check, '')), '[[:space:]()]', '', 'g'),
                          'selectauth\.uidasuid', 'auth.uid', 'g') as w
    from pg_policies p
    where p.schemaname = 'public' and p.tablename = 'follows'
  )
  select count(*) into v_policy_match
  from n
  where n.permissive = 'PERMISSIVE'
    and n.roles_text in ('{public}', '{authenticated}')
    and (
      (n.policyname = 'Users can unfollow' and n.cmd = 'DELETE'
         and n.q in ('follower_id=auth.uid', 'auth.uid=follower_id') and n.w = '')
      or
      (n.policyname = 'Users can follow others' and n.cmd = 'INSERT'
         and n.q = ''
         and n.w in ('follower_id=auth.uidandfollowing_id<>auth.uid', 'auth.uid=follower_idandfollowing_id<>auth.uid',
                     'follower_id=auth.uidandauth.uid<>following_id', 'auth.uid=follower_idandauth.uid<>following_id'))
      or
      (n.policyname = 'Authenticated users can read follows' and n.cmd = 'SELECT'
         and n.q = 'true' and n.w = '')
    );

  if v_policy_total <> 3 or v_policy_match <> 3 then
    select string_agg(p.policyname || ':' || p.cmd || ':' || p.permissive || ':' || p.roles::text, ' | ' order by p.cmd, p.policyname)
      into v_policies
    from pg_policies p
    where p.schemaname = 'public' and p.tablename = 'follows';
    raise exception 'step52-3 abort: follows policies differ from the reported state (total=%, matched=%): %. Send Part 0-3 output to the reviewer before applying.',
      v_policy_total, v_policy_match, coalesce(v_policies, '(none)');
  end if;

  -- get_public_profiles 의 인자 이름과 반환 시그니처를 유지할 수 있는지 확인한다.
  if to_regprocedure('public.get_public_profiles(uuid[])') is null then
    raise exception 'step52-3 abort: public.get_public_profiles(uuid[]) not found';
  end if;
  select pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid)
    into v_args, v_result
  from pg_proc p
  where p.oid = 'public.get_public_profiles(uuid[])'::regprocedure;
  if v_args is distinct from 'p_user_ids uuid[]'
     or v_result is distinct from 'TABLE(id uuid, nickname text, school_level text, subject text)' then
    raise exception 'step52-3 abort: get_public_profiles signature differs (args=%, result=%)', v_args, v_result;
  end if;

  if to_regprocedure('public.midhigh_is_approved_peer(uuid)') is not null then
    raise exception 'step52-3 abort: public.midhigh_is_approved_peer(uuid) already exists';
  end if;
end
$guard$;

-- A-1. 승인 판정 헬퍼.
--   RLS 정책 안에서 profiles 를 직접 조회하면 profiles SELECT 정책(본인 행만) 때문에 상대 회원의 승인 여부를 볼 수 없다.
--   그래서 SECURITY DEFINER 로 판정한다(소유자 권한으로 profiles 읽기, 정책 재귀 없음).
--   반환 규칙: 호출자(auth.uid())가 승인 교사이고 p_user_id 도 승인 교사일 때만 true. 그 외(비로그인·미승인 호출자·없는 회원)는 모두 false.
--   호출자 승인을 함께 검사하므로, 미승인 회원이 임의 UUID 의 승인 여부를 알아내는 도구로 쓸 수 없다.
create function public.midhigh_is_approved_peer(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $f$
  select p_user_id is not null
     and exists (
       select 1 from public.profiles me
       where me.id = (select auth.uid()) and me.verification_status = 'approved'
     )
     and exists (
       select 1 from public.profiles t
       where t.id = p_user_id and t.verification_status = 'approved'
     );
$f$;

revoke all on function public.midhigh_is_approved_peer(uuid) from public, anon, authenticated;
grant execute on function public.midhigh_is_approved_peer(uuid) to authenticated;

-- A-2. INSERT 정책 교체: 기존 조건 + 호출자·대상 모두 승인 교사.
drop policy "Users can follow others" on public.follows;
create policy "Users can follow others"
  on public.follows
  for insert
  to authenticated
  with check (
    follower_id = (select auth.uid())
    and following_id <> (select auth.uid())
    and public.midhigh_is_approved_peer(following_id)
  );

-- A-3. SELECT 정책 교체: 전체 공개(true) 를 없애고 두 가지 경우만 허용한다.
--   1) 내가 구독한 행(follower_id = 나): 승인 상태와 무관하게 보인다 -> 상태가 바뀐 뒤에도 본인이 구독 취소(DELETE 의 WHERE 조회)를 할 수 있다.
--   2) 호출자·구독자·구독 대상이 모두 승인 교사인 행: 승인 교사끼리의 공개 구독자·구독 중 목록과 구독자 수.
--   anon 은 테이블 권한이 없어 정책이 평가되지 않는다. 익명게시판 데이터와는 전혀 연결하지 않는다.
drop policy "Authenticated users can read follows" on public.follows;
create policy "Approved teachers read approved follows"
  on public.follows
  for select
  to authenticated
  using (
    follower_id = (select auth.uid())
    or (
      public.midhigh_is_approved_peer(follower_id)
      and public.midhigh_is_approved_peer(following_id)
    )
  );

-- DELETE 정책 'Users can unfollow' 는 변경하지 않는다.

-- A-4. get_public_profiles: 시그니처·반환 컬럼은 그대로, 승인 검증만 추가.
--   - 비로그인: 기존과 같이 오류(28000)
--   - 미승인 호출자: 0행(오류를 내지 않아 기존 화면이 깨지지 않고, 어떤 회원이 승인 상태인지도 드러나지 않는다)
--   - 승인 호출자: 입력 ID 중 승인 교사의 공개 4개 필드만 반환(본인이 승인 상태면 본인 포함). 미승인·없는 회원은 구분 없이 빠진다.
--   - 기존 반환 행 수 상한 limit 100 을 유지한다.
--   - 입력 배열은 200개까지 허용한다(현재 호출처 최대치는 BoardPage·IntegratedFeed 80개, ConnectionsClient 100개).
create or replace function public.get_public_profiles(p_user_ids uuid[])
returns table (id uuid, nickname text, school_level text, subject text)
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
  if p_user_ids is null then
    return;
  end if;
  if cardinality(p_user_ids) > 200 then
    raise exception 'profile_invalid_user_ids' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.profiles me where me.id = v_uid and me.verification_status = 'approved'
  ) then
    return;
  end if;

  return query
  select pr.id, pr.nickname::text, pr.school_level::text, pr.subject::text
  from public.profiles pr
  where pr.id = any (p_user_ids)
    and pr.verification_status = 'approved'
  limit 100;
end
$f$;

revoke all on function public.get_public_profiles(uuid[]) from public, anon, authenticated;
grant execute on function public.get_public_profiles(uuid[]) to authenticated, service_role;

commit;


-- =====================================================================================================
-- Part B — 읽기 전용 사후 검증 (각 번호를 하나씩 선택 실행하고 결과를 번호와 함께 제출한다)
-- =====================================================================================================

-- B-1. 헬퍼 속성. 기대: security_definer = true, volatility = 's', settings 에 search_path="" 포함
select p.oid::regprocedure::text as signature, p.prosecdef as security_definer, p.provolatile as volatility,
       p.proconfig as settings, pg_get_function_result(p.oid) as result_type
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'midhigh_is_approved_peer';

-- B-2. 헬퍼 EXECUTE 권한. 기대: authenticated = true, anon = false, service_role 는 참고용, public_grant_exists = false
--      PUBLIC 은 역할이 아니므로 has_function_privilege 로 묻지 않고 ACL 의 grantee = 0 항목으로 확인한다.
--      (proacl 이 NULL 이면 기본 ACL 을 쓰므로 acldefault 로 대체해 PUBLIC 부여를 놓치지 않는다.)
--      anon 이 true 라면 PUBLIC 부여 때문일 수 있으므로 public_grant_exists 와 함께 읽는다.
select p.oid::regprocedure::text as signature,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
       has_function_privilege('anon',          p.oid, 'EXECUTE') as anon_can_execute,
       has_function_privilege('service_role',  p.oid, 'EXECUTE') as service_role_can_execute,
       exists (
         select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) as public_grant_exists
from pg_proc p
where p.oid = 'public.midhigh_is_approved_peer(uuid)'::regprocedure;

-- B-3. follows 정책. 기대: 정확히 3개
--      DELETE 'Users can unfollow' (변경 전과 동일), INSERT 'Users can follow others'(승인 헬퍼 포함),
--      SELECT 'Approved teachers read approved follows'(true 가 아님). 'Authenticated users can read follows' 는 없어야 한다.
select policyname, permissive, roles, cmd, qual as using_expr, with_check as with_check_expr
from pg_policies
where schemaname = 'public' and tablename = 'follows'
order by cmd, policyname;

-- B-4. follows 테이블 권한·RLS 불변. 기대: Part 0-9 와 동일(authenticated SELECT/INSERT/DELETE 만, UPDATE 없음, anon 없음), rls_enabled = true
select r.role_name,
       has_table_privilege(r.role_name, 'public.follows', 'SELECT') as can_select,
       has_table_privilege(r.role_name, 'public.follows', 'INSERT') as can_insert,
       has_table_privilege(r.role_name, 'public.follows', 'UPDATE') as can_update,
       has_table_privilege(r.role_name, 'public.follows', 'DELETE') as can_delete,
       (select c.relrowsecurity from pg_class c where c.oid = 'public.follows'::regclass) as rls_enabled
from (values ('anon'), ('authenticated'), ('service_role')) as r(role_name);

-- B-5. 제약 불변. 기대: PK, CHECK(follower_id <> following_id), FK 2개(auth.users, ON DELETE CASCADE) 그대로
select conname, contype, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.follows'::regclass
order by contype, conname;

-- B-6. 트리거 불변. 기대: Part 0-8 과 동일(구독 알림 트리거 notify_on_follow_insert / notify_on_follow_delete, 모두 enabled)
select t.tgname, t.tgenabled, p.proname as function_name
from pg_trigger t join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.follows'::regclass and not t.tgisinternal
order by t.tgname;

-- B-7. 데이터 불변. 기대: total 이 Part 0-7 과 같고 self_follow_rows = 0 (구독 행은 삭제·수정되지 않았다)
select count(*) as total, count(*) filter (where follower_id = following_id) as self_follow_rows
from public.follows;

-- B-8. get_public_profiles 속성. 기대: 시그니처 동일, security_definer = true, volatility = 's', settings 에 search_path="" ,
--      result_type = TABLE(id uuid, nickname text, school_level text, subject text)
select p.oid::regprocedure::text as signature, pg_get_function_identity_arguments(p.oid) as identity_args,
       pg_get_function_result(p.oid) as result_type, p.prosecdef as security_definer,
       p.provolatile as volatility, p.proconfig as settings
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'get_public_profiles';

-- B-9. get_public_profiles EXECUTE 권한. 기대: authenticated = true, service_role = true, anon = false, public_grant_exists = false
--      PUBLIC 부여 여부는 B-2 와 같은 방식(ACL grantee = 0)으로 확인한다.
select p.oid::regprocedure::text as signature,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
       has_function_privilege('service_role',  p.oid, 'EXECUTE') as service_role_can_execute,
       has_function_privilege('anon',          p.oid, 'EXECUTE') as anon_can_execute,
       exists (
         select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) as public_grant_exists
from pg_proc p
where p.oid = 'public.get_public_profiles(uuid[])'::regprocedure;

-- B-10. get_public_profiles 본문 키워드 요약. 기대: has_approved_check, has_login_check, has_limit_100, has_input_cap 모두 true
--      (반환 컬럼 4개와 시그니처는 B-8 로 확인)
select position('verification_status' in pg_get_functiondef(p.oid)) > 0 as has_approved_check,
       position('profile_login_required' in pg_get_functiondef(p.oid)) > 0 as has_login_check,
       position('limit 100' in lower(pg_get_functiondef(p.oid))) > 0 as has_limit_100,
       position('cardinality' in lower(pg_get_functiondef(p.oid))) > 0 as has_input_cap
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'get_public_profiles';

-- B-11. profiles 정책 불변. 기대: 'Members read own profile'(SELECT, auth.uid() = id), 'Members update own profile'(UPDATE) 그대로, 새 정책 없음
select policyname, cmd, qual as using_expr, with_check as with_check_expr
from pg_policies
where schemaname = 'public' and tablename = 'profiles'
order by cmd, policyname;

-- B-12. (선택, 승인 교사가 2명 이상 생긴 뒤) 동작 시험. 아래는 모두 롤백되는 읽기 시험이며 데이터가 남지 않는다.
--       <APPROVED_A>, <APPROVED_B>, <PENDING_C> 를 운영자가 실제 UUID 로 바꿔 한 블록씩 실행한다. 결과는 UUID 대신 건수만 제출한다.
--   기대: (1) APPROVED_A 로 get_public_profiles(array[A,B,C]) -> A, B 만 2행, (2) PENDING_C 로 호출 -> 0행,
--         (3) PENDING_C 로 follows 조회 -> 본인이 follower 인 행만, (4) PENDING_C 가 insert 시도 -> RLS 위반 오류
-- begin;
-- set local role authenticated;
-- select set_config('request.jwt.claims', '{"sub":"<APPROVED_A>","role":"authenticated"}', true);
-- select count(*) from public.get_public_profiles(array['<APPROVED_A>', '<APPROVED_B>', '<PENDING_C>']::uuid[]);
-- select count(*) from public.follows;
-- rollback;

-- B-13. 연동 함수 존재 확인(변경 없음). 기대: 1행 — profile_avatar_get_path(uuid) 가 그대로 있고 자체 승인 검사를 유지한다.
select p.oid::regprocedure::text as signature, p.prosecdef as security_definer,
       position('verification_status' in pg_get_functiondef(p.oid)) > 0 as has_approved_check
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'profile_avatar_get_path';


-- =====================================================================================================
-- Part C — 수동 롤백 (전부 주석 처리. 아래 '롤백 절차'를 모두 마친 경우에만 사용한다. 구독 데이터는 건드리지 않는다.)
--   주의: 롤백하면 미승인 회원도 전체 구독 관계와 미승인 회원 프로필을 다시 조회할 수 있고 구독도 가능해진다.
--   정책의 대상 role 은 Part 0-3 에서 보관한 원본(roles 열)을 따른다. 아래 to authenticated 는 예시이며, 원본이 {public} 이면 to 절을 지운다.
--   롤백 전제: Part A 실행 전에 Part 0-3, 0-4, 0-4b 의 '실DB 원본 결과'를 보관해 두었어야 한다. 추정한 원본으로는 롤백하지 않는다.
--
--   롤백 절차
--     1) 보관한 Part 0-3(정책 원본), 0-4(함수 정의 전문), 0-4b(권한 복구 grant 문장)를 앞에 둔다. 하나라도 없으면 롤백하지 말고 중단한다.
--     2) 아래 블록의 주석(-- )을 모두 푼다.
--     3) C-0 의 세 값을 true 로 바꾼다(원본 3종을 실제로 확보했다는 확인).
--     4) 'ROLLBACK BLOCKED' 로 표시된 줄(do $stopN$ ... $stopN$;) 2개를 줄 전체째로 삭제하고, 그 자리에 각각
--        Part 0-4 함수 정의 전문 / Part 0-4b grant 문장을 붙여 넣는다.
--        붙여 넣지 않으면 그 줄이 오류를 내고 트랜잭션 전체가 롤백되어 아무것도 바뀌지 않는다.
--     5) 끝의 C-4 검증 블록이 통과해야 commit 된다(원본 함수 복원과 정책 원복이 확인되지 않으면 중단).
-- =====================================================================================================
-- begin;
--
-- -- C-0. 사전 게이트: 원본 3종을 확보했다고 확인하기 전에는 실행되지 않는다(기본값 false).
-- do $gate$
-- declare
--   v_have_part_0_3  boolean := false;  -- Part 0-3 정책 원본 결과를 보관했다면 true
--   v_have_part_0_4  boolean := false;  -- Part 0-4 함수 정의 전문을 보관했다면 true
--   v_have_part_0_4b boolean := false;  -- Part 0-4b 권한 복구 문장을 보관했다면 true
-- begin
--   if not (v_have_part_0_3 and v_have_part_0_4 and v_have_part_0_4b) then
--     raise exception 'ROLLBACK BLOCKED: Part 0-3, 0-4, 0-4b 의 실DB 원본 결과를 확보한 뒤 세 값을 true 로 바꾸세요.';
--   end if;
-- end
-- $gate$;
--
-- -- C-1. get_public_profiles 원본 정의 복원. 추정 복원본은 만들지 않는다.
-- do $stop1$ begin raise exception 'ROLLBACK BLOCKED: 이 줄 전체를 Part 0-4 의 pg_get_functiondef 전문(create or replace function ... ;)으로 교체하세요.'; end $stop1$;
--
-- -- C-2. get_public_profiles 원본 권한 복원: 현재 권한을 모두 회수한 뒤 Part 0-4b 의 grant 문장을 그대로 실행한다.
-- revoke all on function public.get_public_profiles(uuid[]) from public, anon, authenticated, service_role;
-- do $stop2$ begin raise exception 'ROLLBACK BLOCKED: 이 줄 전체를 Part 0-4b 가 생성한 grant execute ... 문장 전부로 교체하세요.'; end $stop2$;
--
-- -- C-3. SELECT / INSERT 정책 원복 (Part 0-3 원본: SELECT true, INSERT follower_id = auth.uid() AND following_id <> auth.uid())
-- drop policy if exists "Approved teachers read approved follows" on public.follows;
-- create policy "Authenticated users can read follows" on public.follows for select to authenticated using (true);
--
-- drop policy if exists "Users can follow others" on public.follows;
-- create policy "Users can follow others" on public.follows for insert to authenticated
--   with check (follower_id = auth.uid() and following_id <> auth.uid());
--
-- -- C-4. 복원 검증: 실패하면 예외로 전체 롤백된다.
-- do $verify$
-- declare
--   v_def      text;
--   v_policies text;
-- begin
--   select pg_get_functiondef('public.get_public_profiles(uuid[])'::regprocedure) into v_def;
--   if v_def like '%profile_invalid_user_ids%' then
--     raise exception 'ROLLBACK ABORTED: get_public_profiles 에 STEP 52-3 본문이 남아 있습니다. Part 0-4 원본이 반영되지 않았습니다.';
--   end if;
--   select string_agg(p.policyname || ':' || p.cmd, ', ' order by p.cmd) into v_policies
--   from pg_policies p where p.schemaname = 'public' and p.tablename = 'follows';
--   if v_policies is distinct from 'Users can unfollow:DELETE, Users can follow others:INSERT, Authenticated users can read follows:SELECT' then
--     raise exception 'ROLLBACK ABORTED: follows 정책이 원본 3개와 다릅니다: %', coalesce(v_policies, '(none)');
--   end if;
-- end
-- $verify$;
--
-- -- C-5. 정책이 헬퍼를 더 이상 참조하지 않으므로 헬퍼 제거
-- drop function if exists public.midhigh_is_approved_peer(uuid);
--
-- commit;
-- 롤백 후 Part 0-3·0-4·0-4b 를 다시 실행해 보관한 원본과 대조한다.
