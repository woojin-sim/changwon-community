-- =====================================================================
-- MIDHIGH STEP 53 - 자동 삭제 보정: 소비 완료 업로드 행이 서류 파기 후보를 막는 결함 수정 (함수 2개 CREATE OR REPLACE)
--
-- 상태: 작성만 완료. 실제 Supabase 에 적용하지 않았습니다. (운영자 승인 후 Part 0 -> A -> B 순서로 직접 실행)
-- 전제: step53-teacher-document-retention.sql Part A 가 이미 실DB 에 적용되어 있음.
--
-- !! step53-teacher-document-retention.sql(약 880행)의 Part A 를 다시 실행하지 마세요. 새 객체가 이미 있어 게이트가 중단하지만,
--    이 보정은 그 파일과 별개이며 아래 Part A 만 실행합니다.
--
-- 결함
--   teacher_document_purge_candidates / teacher_document_purge_verify 가
--   'not exists (select 1 from teacher_application_uploads u where u.storage_path = d.storage_path)' 로 업로드 행이 있는 서류를 모두 제외한다.
--   submit_teacher_verification 은 사용한 업로드 행을 지우지 않고 consumed_at 만 채워 같은 storage_path 로 남기므로,
--   신규 방식으로 제출된 서류는 심사(approved/rejected) 후에도 영구히 파기 후보가 되지 못한다(삭제 누락. 오삭제는 아님).
-- 수정
--   두 함수의 조건을 'and u.consumed_at is null' 로 좁힌다. 아직 신청에 쓰이지 않은 임시 업로드와 경로를 공유할 때만 서류를 보호한다.
-- 유지하는 것(변경 없음)
--   * approved/rejected 상태 요건(pending·상태 불명 신청 서류 보호), 다른 활성 서류와의 경로 공유 제외, 실패 백오프·정렬·limit
--   * SECURITY DEFINER, search_path = '', STABLE, 시그니처·반환 형식, auth.uid() 가 있으면 42501, service_role 전용 EXECUTE
--   * teacher_document_purge_confirm / teacher_cleanup_* / teacher_retention_* / teacher_application_discard, 테이블·데이터·Storage 파일
-- 이 보정이 적용되면 심사가 끝난 신규 방식 서류도 다음 실행에서 파기 후보가 됩니다. 자동 삭제 실행·스케줄러는 여전히 별도 승인 사항입니다
-- (TEACHER_DOC_RETENTION_EXECUTE, CRON_SECRET 변경 없음).
--
-- 적용 순서
--   1) Part 0 (읽기 전용) 결과 확인  2) Part A (BEGIN~COMMIT 한 번에)  3) Part B (읽기 전용 검증)
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (각 쿼리를 따로 실행)
-- =====================================================================

-- 0-1. 대상 함수 상태 (기대: 2행, prosecdef=true, provolatile='s', proconfig 에 search_path, has_old_clause=true, has_new_clause=false,
--      acl 에 service_role 만 있고 anon/authenticated/PUBLIC 없음)
select p.oid::regprocedure::text as function_name, p.prosecdef, p.provolatile, p.proconfig, p.proacl::text as acl,
       p.prosrc like '%u.storage_path = d.storage_path)%' as has_old_clause,
       p.prosrc like '%u.consumed_at is null%' as has_new_clause
from pg_proc p
where p.oid in ('public.teacher_document_purge_candidates(integer)'::regprocedure, 'public.teacher_document_purge_verify(text)'::regprocedure);

-- 0-2. 업로드·서류 경로 공유 현황 (기대: shared_unconsumed = 0 -> 이 수정이 보호 범위를 줄이지 않음)
select count(*) filter (where u.consumed_at is not null) as shared_consumed,
       count(*) filter (where u.consumed_at is null) as shared_unconsumed,
       count(*) filter (where u.consumed_at is not null and u.request_id <> d.request_id) as shared_consumed_other_request
from public.teacher_documents d
join public.teacher_application_uploads u on u.storage_path = d.storage_path;

-- 0-3. 현재 파기 후보 수 (수정 전 기준) 와 심사 완료 활성 서류 수. 수정 후에는 후보 수가 심사 완료 활성 서류 수(경로 공유 제외)까지 늘 수 있다.
select (select count(*) from public.teacher_document_purge_candidates(100)) as candidates_now,
       (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
         where d.deleted_at is null and r.status in ('approved', 'rejected')) as reviewed_active_docs,
       (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
         where d.deleted_at is null and r.status = 'pending') as pending_active_docs;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션). 확인 값을 바꾼 뒤 BEGIN 부터 COMMIT 까지 한 번에 실행합니다.
--   값이 기본값이면 게이트가 예외로 중단하며 트랜잭션 전체가 롤백됩니다. (오류 후 열린 트랜잭션이면 ROLLBACK; 한 번 실행)
--   이 Part 는 함수 2개만 교체하며 테이블 행·Storage 파일·권한을 변경하지 않습니다.
-- =====================================================================
begin;

set local lock_timeout = '5s';

-- 운영자가 Part 0 결과를 확인했다면 'FIX_REVIEWED'
set local step53_retention_fix.confirm = 'NOT_CONFIRMED';

-- A-1. 게이트: 승인 + 기대한 현재 정의(결함 있는 원본)일 때만 진행. 이미 수정된 상태에서도 중단(중복 적용 방지)
do $gate$
declare
  v_fn regprocedure;
  v_src text;
begin
  if coalesce(current_setting('step53_retention_fix.confirm', true), '') <> 'FIX_REVIEWED' then
    raise exception 'step53_fix abort: Part 0 results not confirmed by a human (step53_retention_fix.confirm)';
  end if;

  if to_regprocedure('public.teacher_document_purge_candidates(integer)') is null
     or to_regprocedure('public.teacher_document_purge_verify(text)') is null
     or to_regprocedure('public.teacher_document_purge_confirm(bigint,text,boolean,text)') is null
     or to_regclass('public.teacher_documents') is null
     or to_regclass('public.teacher_verification_requests') is null
     or to_regclass('public.teacher_application_uploads') is null
     or to_regclass('public.teacher_document_purge_log') is null then
    raise exception 'step53_fix abort: step53-teacher-document-retention.sql Part A is not applied';
  end if;

  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_application_uploads'
          and c.column_name in ('storage_path', 'consumed_at')) <> 2
     or (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_documents'
          and c.column_name in ('id', 'request_id', 'storage_path', 'uploaded_at', 'deleted_at')) <> 5 then
    raise exception 'step53_fix abort: table columns differ from the expected structure';
  end if;

  foreach v_fn in array array[
    'public.teacher_document_purge_candidates(integer)'::regprocedure,
    'public.teacher_document_purge_verify(text)'::regprocedure] loop
    select p.prosrc into v_src
      from pg_proc p
     where p.oid = v_fn
       and p.prosecdef
       and p.provolatile = 's'
       and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""')
       and has_function_privilege('service_role', p.oid, 'EXECUTE')
       and not has_function_privilege('anon', p.oid, 'EXECUTE')
       and not has_function_privilege('authenticated', p.oid, 'EXECUTE');
    if v_src is null then
      raise exception 'step53_fix abort: % has unexpected attributes (definer/stable/search_path/privileges)', v_fn;
    end if;
    if v_src not like '%service role only%'
       or v_src not like '%r.status in (''approved'', ''rejected'')%'
       or v_src not like '%d2.storage_path = d.storage_path%' then
      raise exception 'step53_fix abort: % differs from the expected protection logic', v_fn;
    end if;
    if v_src like '%u.consumed_at is null%' then
      raise exception 'step53_fix abort: % is already fixed (do not apply twice)', v_fn;
    end if;
    if v_src not like '%u.storage_path = d.storage_path)%' then
      raise exception 'step53_fix abort: % does not contain the expected upload-reference clause', v_fn;
    end if;
  end loop;
end
$gate$;

-- A-2. 파기 후보 조회 (step53-teacher-document-retention.sql A-7 과 동일하되 업로드 행 제외를 미소비 행으로 한정)
create or replace function public.teacher_document_purge_candidates(p_limit integer)
returns table (document_id text, request_id uuid, storage_path text)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;
  return query
    select d.id::text, d.request_id, d.storage_path
      from public.teacher_documents d
      join public.teacher_verification_requests r on r.id = d.request_id
      left join lateral (
        select count(*) as fails, max(l.created_at) as last_fail
          from public.teacher_document_purge_log l
         where l.document_id = d.id::text and l.outcome = 'failed'
      ) f on true
     where d.deleted_at is null
       and r.status in ('approved', 'rejected')
       and (f.fails = 0 or f.last_fail < now() - interval '30 minutes' * least(f.fails, 48))
       and not exists (
         select 1 from public.teacher_documents d2
           left join public.teacher_verification_requests r2 on r2.id = d2.request_id
          where d2.storage_path = d.storage_path and d2.id <> d.id and d2.deleted_at is null
            and coalesce(r2.status, '') not in ('approved', 'rejected'))
       and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = d.storage_path and u.consumed_at is null)
     order by (f.fails > 0), f.last_fail nulls first, d.uploaded_at, d.id::text
     limit greatest(1, least(coalesce(p_limit, 50), 100));
end
$fn$;

-- A-3. Storage 삭제 직전 재검증 (A-7b 와 동일하되 업로드 행 제외를 미소비 행으로 한정)
create or replace function public.teacher_document_purge_verify(p_document_id text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_path text;
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;
  if p_document_id is null or btrim(p_document_id) = '' then
    return null;
  end if;

  select d.storage_path into v_path
    from public.teacher_documents d
    join public.teacher_verification_requests r on r.id = d.request_id
   where d.id::text = p_document_id
     and d.deleted_at is null
     and r.status in ('approved', 'rejected')
     and not exists (
       select 1 from public.teacher_documents d2
         left join public.teacher_verification_requests r2 on r2.id = d2.request_id
        where d2.storage_path = d.storage_path and d2.id <> d.id and d2.deleted_at is null
          and coalesce(r2.status, '') not in ('approved', 'rejected'))
     and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = d.storage_path and u.consumed_at is null);
  return v_path;
end
$fn$;

-- A-4. 권한 재확정 (CREATE OR REPLACE 는 기존 권한을 유지하지만 명시적으로 service_role 전용을 다시 보장)
revoke all on function public.teacher_document_purge_candidates(integer) from public, anon, authenticated;
revoke all on function public.teacher_document_purge_verify(text) from public, anon, authenticated;
grant execute on function public.teacher_document_purge_candidates(integer) to service_role;
grant execute on function public.teacher_document_purge_verify(text) to service_role;

-- A-5. 사후 확인 (실패 시 전체 롤백)
do $post$
declare
  v_fn regprocedure;
begin
  foreach v_fn in array array[
    'public.teacher_document_purge_candidates(integer)'::regprocedure,
    'public.teacher_document_purge_verify(text)'::regprocedure] loop
    if not exists (
      select 1 from pg_proc p
       where p.oid = v_fn
         and p.prosecdef
         and p.provolatile = 's'
         and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""')
         and p.prosrc like '%service role only%'
         and p.prosrc like '%r.status in (''approved'', ''rejected'')%'
         and p.prosrc like '%d2.storage_path = d.storage_path%'
         and p.prosrc like '%u.storage_path = d.storage_path and u.consumed_at is null%'
         and has_function_privilege('service_role', p.oid, 'EXECUTE')
         and not has_function_privilege('anon', p.oid, 'EXECUTE')
         and not has_function_privilege('authenticated', p.oid, 'EXECUTE')) then
      raise exception 'step53_fix abort: % is not in the expected state after replacement', v_fn;
    end if;
  end loop;

  -- 후보에는 심사 완료 신청의 서류만 있어야 하고, 미소비 업로드와 경로를 공유하는 서류는 없어야 한다 (pending 보호 유지)
  if exists (
    select 1 from public.teacher_document_purge_candidates(100) c
      join public.teacher_verification_requests r on r.id = c.request_id
     where r.status not in ('approved', 'rejected')) then
    raise exception 'step53_fix abort: a non-reviewed document became a purge candidate';
  end if;
  if exists (
    select 1 from public.teacher_document_purge_candidates(100) c
      join public.teacher_application_uploads u on u.storage_path = c.storage_path
     where u.consumed_at is null) then
    raise exception 'step53_fix abort: a document sharing a path with an unused upload became a purge candidate';
  end if;
end
$post$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값을 모두 확인)
-- =====================================================================

-- B-1. 함수 상태 (기대: 2행 모두 prosecdef=true, provolatile='s', has_search_path=true, has_new_clause=true, has_old_only_clause=false,
--      service_only=true)
select p.oid::regprocedure::text as function_name,
       p.prosecdef,
       p.provolatile,
       exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""') as has_search_path,
       p.prosrc like '%u.storage_path = d.storage_path and u.consumed_at is null%' as has_new_clause,
       p.prosrc like '%r.status in (''approved'', ''rejected'')%' and p.prosrc like '%d2.storage_path = d.storage_path%' as keeps_pending_and_sharing_guards,
       has_function_privilege('service_role', p.oid, 'EXECUTE')
         and not has_function_privilege('anon', p.oid, 'EXECUTE')
         and not has_function_privilege('authenticated', p.oid, 'EXECUTE') as service_only
from pg_proc p
where p.oid in ('public.teacher_document_purge_candidates(integer)'::regprocedure, 'public.teacher_document_purge_verify(text)'::regprocedure);

-- B-2. 후보 안전성 (기대: non_reviewed_candidates=0, candidates_sharing_unused_upload=0, candidates_now <= reviewed_active_docs)
select (select count(*) from public.teacher_document_purge_candidates(100) c
          join public.teacher_verification_requests r on r.id = c.request_id
         where r.status not in ('approved', 'rejected')) as non_reviewed_candidates,
       (select count(*) from public.teacher_document_purge_candidates(100) c
          join public.teacher_application_uploads u on u.storage_path = c.storage_path
         where u.consumed_at is null) as candidates_sharing_unused_upload,
       (select count(*) from public.teacher_document_purge_candidates(100)) as candidates_now,
       (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
         where d.deleted_at is null and r.status in ('approved', 'rejected')) as reviewed_active_docs;

-- B-3. 기존 데이터 불변 (Part 0 이전과 동일해야 함. 보정은 데이터를 변경하지 않음)
select (select count(*) from public.teacher_verification_requests) as requests_total,
       (select count(*) from public.teacher_verification_requests where status = 'pending') as requests_pending,
       (select count(*) from public.teacher_documents) as documents_total,
       (select count(*) from public.teacher_documents where deleted_at is null) as documents_active,
       (select count(*) from public.teacher_application_uploads) as uploads_total,
       (select count(*) from public.teacher_retention_runs) as runs_total,
       (select count(*) from public.teacher_document_purge_log) as purge_log_total;

-- B-4. 동작 시험 (운영자가 직접. 이 파일은 실행하지 않음)
--   * 자동 삭제는 여전히 비활성입니다. 서버 dry-run(/api/teacher-document-retention, mode=dry-run) 의 purge_waiting 과 B-2 의 candidates_now 를 비교하세요.
--   * 시험 계정의 신규 방식 신청을 승인 또는 반려한 뒤 candidates_now 가 1 늘고, pending 서류는 후보에 없는지 확인하세요.


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리)
--   경고: 원본(결함 있는) 정의로 되돌리면 소비 완료 업로드 행이 있는 신규 방식 서류가 다시 파기 후보에서 영구 제외됩니다(삭제 누락).
--   데이터·Storage 파일은 건드리지 않습니다. 롤백 후에는 purge_waiting 과 실제 후보 수가 다시 어긋납니다.
-- =====================================================================
-- begin;
-- create or replace function public.teacher_document_purge_candidates(p_limit integer)
-- returns table (document_id text, request_id uuid, storage_path text)
-- language plpgsql stable security definer set search_path = '' as $fn$
-- #variable_conflict use_column
-- begin
--   if auth.uid() is not null then raise exception 'step53_retention: service role only' using errcode = '42501'; end if;
--   return query
--     select d.id::text, d.request_id, d.storage_path
--       from public.teacher_documents d
--       join public.teacher_verification_requests r on r.id = d.request_id
--       left join lateral (
--         select count(*) as fails, max(l.created_at) as last_fail
--           from public.teacher_document_purge_log l where l.document_id = d.id::text and l.outcome = 'failed'
--       ) f on true
--      where d.deleted_at is null and r.status in ('approved', 'rejected')
--        and (f.fails = 0 or f.last_fail < now() - interval '30 minutes' * least(f.fails, 48))
--        and not exists (
--          select 1 from public.teacher_documents d2
--            left join public.teacher_verification_requests r2 on r2.id = d2.request_id
--           where d2.storage_path = d.storage_path and d2.id <> d.id and d2.deleted_at is null
--             and coalesce(r2.status, '') not in ('approved', 'rejected'))
--        and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = d.storage_path)
--      order by (f.fails > 0), f.last_fail nulls first, d.uploaded_at, d.id::text
--      limit greatest(1, least(coalesce(p_limit, 50), 100));
-- end
-- $fn$;
-- create or replace function public.teacher_document_purge_verify(p_document_id text)
-- returns text language plpgsql stable security definer set search_path = '' as $fn$
-- declare v_path text;
-- begin
--   if auth.uid() is not null then raise exception 'step53_retention: service role only' using errcode = '42501'; end if;
--   if p_document_id is null or btrim(p_document_id) = '' then return null; end if;
--   select d.storage_path into v_path
--     from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
--    where d.id::text = p_document_id and d.deleted_at is null and r.status in ('approved', 'rejected')
--      and not exists (
--        select 1 from public.teacher_documents d2
--          left join public.teacher_verification_requests r2 on r2.id = d2.request_id
--         where d2.storage_path = d.storage_path and d2.id <> d.id and d2.deleted_at is null
--           and coalesce(r2.status, '') not in ('approved', 'rejected'))
--      and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = d.storage_path);
--   return v_path;
-- end
-- $fn$;
-- commit;
