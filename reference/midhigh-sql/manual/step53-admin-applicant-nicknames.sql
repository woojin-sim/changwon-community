-- STEP 53 관리자 심사 화면 '닉네임 확인 불가' 수정 — 신규 읽기 전용 관리자 RPC (SQL 적용안, 실DB 미적용)
--
-- 원인(코드로 확인한 범위): 관리자 화면(adminReviewView.fetchApplicantNicknames)이 profiles 를 브라우저 JWT 로 직접 SELECT 한다.
--   컬럼(id, nickname)은 get_public_profiles 정의와 같아 컬럼명 문제는 아니다. 조회 오류·0행은 모두 '확인 불가'로 처리되고,
--   get_public_profiles 는 승인 회원만 반환한다. 따라서 승인 전(pending) 신청자의 profiles 행이 profiles SELECT RLS 때문에
--   관리자에게 보이지 않는 것이 가장 유력하다(추정). 실제 profiles 정책은 저장소에 없고 이 SQL 의 Part 0-2 로 확인한다.
--
-- 해결: profiles RLS 는 그대로 두고, 관리자만 호출 가능한 SECURITY DEFINER 읽기 전용 함수 1개를 추가한다.
--   * public.admin_applicant_nicknames(uuid[]) returns table (user_id uuid, nickname text)
--   * auth.uid() 가 midhigh_admins 에 있어야 하며 아니면 42501. anon 불가, authenticated 만 EXECUTE(내부에서 관리자 확인).
--   * 교사 인증 신청(teacher_verification_requests) 또는 제출 서류(teacher_documents)가 있는 회원의 닉네임만 반환한다.
--     그 외 회원·없는 회원은 구분 없이 빠진다(임의 회원 닉네임 열람 불가). 반환 열은 id·nickname 뿐이며 인증 상태·학교·과목은 반환하지 않는다.
--   * 입력 200개까지, 결과는 입력 ID 와만 일치(다른 회원 닉네임 오연결 없음).
-- 기존 테이블·정책·함수·권한·데이터는 변경하지 않는다. Part A 는 함수 1개 생성 + 권한 설정이며 롤백은 Part C.

-- =====================================================================================
-- Part 0. 읽기 전용 사전 점검 (Supabase SQL Editor 에서 먼저 실행, 결과를 확인)
-- =====================================================================================

-- 0-1. 필요한 테이블·열·함수가 있는가 (기대: 전부 true)
select
  to_regclass('public.profiles') is not null                                           as profiles_exists,
  to_regclass('public.midhigh_admins') is not null                                     as admins_exists,
  to_regclass('public.teacher_verification_requests') is not null                      as requests_exists,
  to_regclass('public.teacher_documents') is not null                                  as documents_exists,
  (select count(*) = 2 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name in ('id', 'nickname')) as profiles_cols_ok,
  (select count(*) = 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'midhigh_admins' and column_name = 'user_id')      as admins_cols_ok,
  (select count(*) = 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'teacher_verification_requests' and column_name = 'user_id') as requests_cols_ok,
  (select count(*) = 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'teacher_documents' and column_name = 'user_id')   as documents_cols_ok,
  to_regprocedure('public.admin_applicant_nicknames(uuid[])') is null                  as new_function_not_yet_created;

-- 0-2. profiles SELECT 정책 확인(참고용 — 원인 확인). 신청자 행을 관리자가 읽을 수 있는 정책이 없으면 추정 원인과 일치한다.
select policyname, cmd, roles, qual
from pg_policies
where schemaname = 'public' and tablename = 'profiles'
order by cmd, policyname;

-- 0-3. 닉네임이 비어 있는 신청자가 있는지(참고용). nickname_blank > 0 이면 RLS 가 아니라 데이터 문제이므로 화면에 '확인 불가'가 남는다.
select
  count(*) filter (where p.id is null)                                    as applicants_without_profile_row,
  count(*) filter (where p.id is not null and btrim(coalesce(p.nickname, '')) = '') as nickname_blank,
  count(*)                                                                as applicants_total
from (select distinct user_id from public.teacher_verification_requests) r
left join public.profiles p on p.id = r.user_id;

-- =====================================================================================
-- Part A. 적용 (단일 트랜잭션, BEGIN~COMMIT 한 번에 실행). 0-1 이 전부 true 일 때만 진행한다.
-- =====================================================================================

begin;

set local step53_nick.confirm = 'NOT_CONFIRMED';  -- 적용할 때만 'NICKNAMES_REVIEWED' 로 바꾸고, 적용 후 저장소 원본은 되돌린다.

do $gate$
begin
  if current_setting('step53_nick.confirm', true) is distinct from 'NICKNAMES_REVIEWED' then
    raise exception 'step53-nick gate: set step53_nick.confirm to NICKNAMES_REVIEWED after reviewing Part 0';
  end if;
  if to_regclass('public.profiles') is null
     or to_regclass('public.midhigh_admins') is null
     or to_regclass('public.teacher_verification_requests') is null
     or to_regclass('public.teacher_documents') is null then
    raise exception 'step53-nick gate: required table missing';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'profiles' and column_name in ('id', 'nickname')) <> 2
     or (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'midhigh_admins' and column_name = 'user_id') <> 1
     or (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'teacher_verification_requests' and column_name = 'user_id') <> 1
     or (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'teacher_documents' and column_name = 'user_id') <> 1 then
    raise exception 'step53-nick gate: required column missing';
  end if;
end
$gate$;

create or replace function public.admin_applicant_nicknames(p_user_ids uuid[])
returns table (user_id uuid, nickname text)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'step53_nick: admin only' using errcode = '42501';
  end if;
  if p_user_ids is null then
    return;
  end if;
  if cardinality(p_user_ids) > 200 then
    raise exception 'step53_nick: too many ids' using errcode = '22023';
  end if;

  return query
    select pr.id, pr.nickname::text
      from public.profiles pr
     where pr.id = any (p_user_ids)
       and btrim(coalesce(pr.nickname, '')) <> ''
       and (
         exists (select 1 from public.teacher_verification_requests r where r.user_id = pr.id)
         or exists (select 1 from public.teacher_documents d where d.user_id = pr.id)
       )
     limit 200;
end
$fn$;

revoke all on function public.admin_applicant_nicknames(uuid[]) from public, anon, authenticated;
grant execute on function public.admin_applicant_nicknames(uuid[]) to authenticated;

commit;

-- =====================================================================================
-- Part B. 읽기 전용 사후 검증 (기대: 전부 true)
-- =====================================================================================

select
  p.prosecdef                                                        as security_definer,
  coalesce(p.proconfig::text, '') like '%search_path=""%'            as search_path_fixed,
  p.provolatile = 's'                                                as is_stable,
  has_function_privilege('authenticated', p.oid, 'EXECUTE')          as authenticated_exec,
  not has_function_privilege('anon', p.oid, 'EXECUTE')               as anon_blocked,
  p.prosrc like '%midhigh_admins%'                                   as checks_admin,
  p.prosrc !~* '(insert\s+into|update\s+public|delete\s+from)'       as read_only_body
from pg_proc p
where p.oid = 'public.admin_applicant_nicknames(uuid[])'::regprocedure;

-- 기존 승인 RPC 권한은 이 파일이 건드리지 않았다(기존 상태 그대로여야 함).
select
  has_function_privilege('authenticated', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as review_rpc_authenticated_exec,
  has_function_privilege('anon', 'public.review_teacher_request(uuid,text)', 'EXECUTE')          as review_rpc_anon_exec;

-- 기능 시험은 관리자 계정으로 /admin/verifications 를 열어 신청자 닉네임이 표시되는지 확인한다(일반 회원 JWT 호출은 42501 이어야 함).

-- =====================================================================================
-- Part C. 수동 롤백 (주석 처리됨 — 필요할 때만 주석을 풀고 실행)
-- =====================================================================================
-- begin;
-- drop function if exists public.admin_applicant_nicknames(uuid[]);
-- commit;
