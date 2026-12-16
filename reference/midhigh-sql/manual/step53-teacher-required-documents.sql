-- =====================================================================
-- MIDHIGH STEP 53 - 교사 인증 필수 서류 첨부 (신청 = 서류 업로드 검증 완료 후에만 생성)
--
-- 상태: 작성만 완료. 실제 Supabase 에 적용하지 않았습니다. (운영자 승인 후 Part 0 -> A -> B 순서로 직접 실행)
-- 저장소에는 기존 teacher_documents / register_teacher_document / teacher-documents 버킷 정책의 정의 원문이 없습니다.
-- 이 파일은 그 정의를 추측해 재작성하지 않고, 필요한 열·권한을 Part A 게이트가 직접 검사해 맞지 않으면 중단합니다.
--
-- 설계 요약
--   * 신청(teacher_verification_requests)은 더 이상 회원이 직접 INSERT 하지 못합니다(authenticated 의 INSERT 권한 회수).
--     신청은 RPC submit_teacher_verification 으로만 만들어지며, 이 RPC 는
--       (1) 서버 라우트(/api/teacher-documents)가 형식·크기를 검증하고 저장한 서류 기록(teacher_application_uploads)이 있고,
--       (2) 그 파일이 teacher-documents 버킷(storage.objects)에 실제로 존재하며 본인 경로이고,
--       (3) 개인정보 수집·이용 동의 버전이 일치할 때에만
--     신청 행과 teacher_documents 행을 한 트랜잭션에서 만듭니다. 파일 없이 직접 신청하는 경로가 없습니다.
--   * teacher_application_uploads: 서버 전용 기록. RLS 활성 + 정책 0개 + 클라이언트 권한 전부 회수.
--   * teacher_application_stage / teacher_application_discard: service_role 전용 RPC (회원 JWT 로는 호출 불가).
--   * 기존 신청·서류·회원 상태 행은 변경하지 않습니다. 서류가 없는 기존 pending 신청은 그대로 두며
--     기존 /teacher-document-upload(register_teacher_document, PDF 전용)로 계속 제출할 수 있습니다.
--   * review_teacher_request / record_teacher_identity_check 본문·권한, STEP 53-3 정책, 익명게시판은 건드리지 않습니다.
--
-- 적용 전제 / 순서
--   1) Part 0 (읽기 전용) 결과를 직접 검토  2) Part A 의 확인 값 변경 후 BEGIN~COMMIT 한 번에 실행
--   3) Part B 로 구조·권한 확인  4) 그 뒤에 새 클라이언트/API 배포 (순서 반대면 신청 화면이 오류를 표시합니다)
--   Part A 적용 후에는 구 클라이언트의 '직접 INSERT 신청'이 거절됩니다. 개발용 /security-test 페이지의 신청 삽입도 거절됩니다.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (각 쿼리를 따로 실행해 결과를 확인)
-- =====================================================================

-- 0-1. 객체 존재 여부 (new_* 는 false 여야 함)
select
  to_regclass('public.teacher_verification_requests') is not null as requests_table,
  to_regclass('public.teacher_documents')             is not null as documents_table,
  to_regprocedure('public.register_teacher_document(uuid,uuid)') is not null as legacy_register_rpc,
  to_regclass('public.teacher_application_uploads')   is null     as new_uploads_table_absent,
  to_regprocedure('public.submit_teacher_verification(uuid,text)') is null as new_submit_absent,
  to_regprocedure('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)') is null as new_stage_absent,
  to_regprocedure('public.teacher_application_discard(uuid)') is null as new_discard_absent;

-- 0-2. 두 테이블의 열 (Part A 게이트는 'NOT NULL + 기본값 없음' 열이 우리가 채우는 열뿐일 때만 통과)
select table_name, column_name, data_type, is_nullable, column_default, is_identity, is_generated
from information_schema.columns
where table_schema = 'public' and table_name in ('teacher_verification_requests', 'teacher_documents')
order by table_name, ordinal_position;

-- 0-3. 권한 (authenticated 의 INSERT 가 있으면 Part A 가 회수합니다)
select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name in ('teacher_verification_requests', 'teacher_documents')
  and grantee in ('anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

-- 0-4. RLS 정책 (정의를 읽고, 직접 INSERT 정책이 있다면 회수 후에도 무력함을 확인)
select tablename, policyname, cmd, roles::text, qual, with_check
from pg_policies
where schemaname = 'public' and tablename in ('teacher_verification_requests', 'teacher_documents')
order by tablename, cmd, policyname;

-- 0-5. 트리거 (신청 INSERT 시 동작하는 트리거를 직접 읽어 RPC 안의 INSERT 와 충돌이 없는지 확인)
select c.relname as table_name, t.tgname, t.tgenabled::text, pg_get_triggerdef(t.oid) as definition
from pg_trigger t join pg_class c on c.oid = t.tgrelid
where not t.tgisinternal and c.relnamespace = 'public'::regnamespace
  and c.relname in ('teacher_verification_requests', 'teacher_documents')
order by c.relname, t.tgname;

-- 0-6. teacher-documents 버킷 (public=false 필수. allowed_mime_types / file_size_limit 이 PDF 전용이거나 5MiB 미만이면 Part A 의 bucket_update 필요)
select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id = 'teacher-documents';

-- 0-7. storage.objects 정책 중 teacher-documents 관련 (회원이 업로드 후 파일을 직접 UPDATE/DELETE 할 수 있는 정책이 없는지 확인)
select policyname, cmd, roles::text, qual, with_check
from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%teacher-documents%'
order by cmd, policyname;

-- 0-8. 기준선 건수 (Part B 와 비교: 어떤 값도 줄거나 바뀌면 안 됨)
select
  (select count(*) from public.teacher_verification_requests) as requests_total,
  (select count(*) from public.teacher_verification_requests where status = 'pending') as requests_pending,
  (select count(*) from public.teacher_documents) as documents_total,
  (select count(*) from public.teacher_documents where deleted_at is null) as documents_active,
  (select count(*) from public.teacher_verification_requests r
     where r.status = 'pending'
       and not exists (select 1 from public.teacher_documents d where d.request_id = r.id and d.deleted_at is null)) as pending_without_document;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션). 확인 값을 바꾼 뒤 BEGIN 부터 COMMIT 까지 한 번에 실행합니다.
--   값이 기본값이면 게이트가 예외로 중단하며 트랜잭션 전체가 롤백됩니다. (오류 후 열린 트랜잭션이면 ROLLBACK; 한 번 실행)
-- =====================================================================
begin;

set local lock_timeout = '5s';

-- 운영자가 Part 0-2/0-4/0-5/0-6/0-7 을 직접 읽고 문제가 없음을 확인했다면 'REQUIRED_DOCS_REVIEWED'
set local step53_docs.confirm = 'NOT_CONFIRMED';
-- 버킷 허용 형식·용량을 PDF/JPG/PNG·5MiB 로 바꾸는 것을 승인했다면 'YES' (0-6 이 이미 허용하면 'NO' 로 둠)
set local step53_docs.bucket_update = 'NO';

-- A-1. 게이트
do $gate$
declare
  v_missing text;
  v_pub boolean;
  v_mimes text[];
  v_limit bigint;
begin
  if coalesce(current_setting('step53_docs.confirm', true), '') <> 'REQUIRED_DOCS_REVIEWED' then
    raise exception 'step53_docs abort: Part 0 results not confirmed by a human (step53_docs.confirm)';
  end if;

  if to_regclass('public.teacher_verification_requests') is null or to_regclass('public.teacher_documents') is null then
    raise exception 'step53_docs abort: teacher_verification_requests / teacher_documents not found';
  end if;
  if to_regclass('public.teacher_application_uploads') is not null
     or to_regprocedure('public.submit_teacher_verification(uuid,text)') is not null
     or to_regprocedure('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)') is not null
     or to_regprocedure('public.teacher_application_discard(uuid)') is not null then
    raise exception 'step53_docs abort: new objects already exist (do not re-run Part A)';
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.teacher_verification_requests'::regclass)
     or not (select c.relrowsecurity from pg_class c where c.oid = 'public.teacher_documents'::regclass) then
    raise exception 'step53_docs abort: RLS is not enabled on an existing teacher table';
  end if;

  -- 우리가 채우지 않는 NOT NULL 열(기본값 없음)이 있으면 RPC 의 INSERT 가 실패하므로 중단
  select string_agg(c.column_name, ', ') into v_missing
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'teacher_verification_requests'
    and c.is_nullable = 'NO' and c.column_default is null and c.is_identity = 'NO' and c.is_generated = 'NEVER'
    and c.column_name not in ('id', 'user_id', 'status');
  if v_missing is not null then
    raise exception 'step53_docs abort: teacher_verification_requests has required columns this script does not fill: %', v_missing;
  end if;

  select string_agg(c.column_name, ', ') into v_missing
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'teacher_documents'
    and c.is_nullable = 'NO' and c.column_default is null and c.is_identity = 'NO' and c.is_generated = 'NEVER'
    and c.column_name not in ('request_id', 'user_id', 'storage_path');
  if v_missing is not null then
    raise exception 'step53_docs abort: teacher_documents has required columns this script does not fill (id needs a default): %', v_missing;
  end if;

  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_documents'
          and c.column_name in ('id', 'request_id', 'user_id', 'storage_path', 'uploaded_at', 'deleted_at')) <> 6 then
    raise exception 'step53_docs abort: teacher_documents columns differ from the repository usage';
  end if;
  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_verification_requests'
          and c.column_name in ('id', 'user_id', 'status', 'created_at')) <> 4 then
    raise exception 'step53_docs abort: teacher_verification_requests columns differ from the repository usage';
  end if;
  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'profiles'
          and c.column_name in ('id', 'nickname', 'verification_status')) <> 3 then
    raise exception 'step53_docs abort: profiles columns (id, nickname, verification_status) not found';
  end if;

  select b.public, b.allowed_mime_types, b.file_size_limit into v_pub, v_mimes, v_limit
  from storage.buckets b where b.id = 'teacher-documents';
  if not found then
    raise exception 'step53_docs abort: bucket teacher-documents not found';
  end if;
  if v_pub then
    raise exception 'step53_docs abort: bucket teacher-documents is PUBLIC';
  end if;

  if coalesce(current_setting('step53_docs.bucket_update', true), '') <> 'YES' then
    if (v_mimes is not null and not (v_mimes @> array['application/pdf', 'image/jpeg', 'image/png']))
       or (v_limit is not null and v_limit < 5242880) then
      raise exception 'step53_docs abort: bucket limits block PDF/JPG/PNG 5MiB (allowed=%, limit=%). Approve step53_docs.bucket_update=YES or change the bucket manually',
        v_mimes, v_limit;
    end if;
  end if;
end
$gate$;

-- A-2. 버킷 설정 (승인한 경우에만, PDF/JPG/PNG 5MiB. 이전 값은 Part 0-6 결과를 보관해 두세요)
do $bucket$
begin
  if coalesce(current_setting('step53_docs.bucket_update', true), '') = 'YES' then
    update storage.buckets
       set allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png'],
           file_size_limit = 5242880
     where id = 'teacher-documents';
  end if;
end
$bucket$;

-- A-3. 서버 전용 서류 검증 기록 (회원은 읽기·쓰기 불가)
create table public.teacher_application_uploads (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  request_id      uuid not null,
  file_id         uuid not null,
  storage_path    text not null,
  mime_type       text not null,
  size_bytes      bigint not null,
  created_at      timestamptz not null default now(),
  consent_version text,
  consented_at    timestamptz,
  consumed_at     timestamptz,
  constraint teacher_application_uploads_mime_chk check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  constraint teacher_application_uploads_size_chk check (size_bytes between 1 and 5242880),
  constraint teacher_application_uploads_path_chk check (
    storage_path = user_id::text || '/' || request_id::text || '/' || file_id::text || '.' ||
      case mime_type when 'application/pdf' then 'pdf' when 'image/jpeg' then 'jpg' else 'png' end),
  constraint teacher_application_uploads_path_uq unique (storage_path),
  constraint teacher_application_uploads_request_uq unique (request_id)
);

-- 회원당 미사용(신청 전) 서류는 한 건만
create unique index teacher_application_uploads_one_open_per_user
  on public.teacher_application_uploads (user_id) where consumed_at is null;

alter table public.teacher_application_uploads enable row level security;
revoke all on table public.teacher_application_uploads from public, anon, authenticated;

-- A-4. 서버 전용: 신청 전 미사용 서류 기록 제거 후 객체 경로 반환 (파일 삭제는 서버가 Storage API 로 수행)
create function public.teacher_application_discard(p_user_id uuid)
returns table (object_path text)
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if auth.uid() is not null then
    raise exception 'step53_docs: service role only' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'step53_docs: user required' using errcode = '22023';
  end if;

  return query
    with d as (
      delete from public.teacher_application_uploads u
       where u.user_id = p_user_id and u.consumed_at is null
      returning u.storage_path
    )
    select d.storage_path from d;
end
$fn$;

-- A-5. 서버 전용: 서버가 검증·저장한 서류를 기록 (파일이 실제로 있어야 함)
create function public.teacher_application_stage(
  p_user_id uuid, p_request_id uuid, p_file_id uuid, p_ext text, p_mime text, p_size bigint
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_path text;
  v_id uuid;
  v_nick text;
  v_status text;
begin
  if auth.uid() is not null then
    raise exception 'step53_docs: service role only' using errcode = '42501';
  end if;
  if p_user_id is null or p_request_id is null or p_file_id is null then
    raise exception 'step53_docs: invalid input' using errcode = '22023';
  end if;
  if not ((p_ext = 'pdf' and p_mime = 'application/pdf')
       or (p_ext = 'jpg' and p_mime = 'image/jpeg')
       or (p_ext = 'png' and p_mime = 'image/png')) then
    raise exception 'step53_docs: invalid type' using errcode = '22023';
  end if;
  if p_size is null or p_size < 1 or p_size > 5242880 then
    raise exception 'step53_docs: invalid size' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('teacher_application:' || p_user_id::text, 53));

  select pr.nickname, pr.verification_status into v_nick, v_status
  from public.profiles pr where pr.id = p_user_id;
  if not found or coalesce(btrim(v_nick), '') = '' then
    raise exception 'teacher_doc:profile_required' using errcode = 'P0001';
  end if;
  if coalesce(v_status, '') = 'approved' then
    raise exception 'teacher_doc:already_approved' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.teacher_verification_requests r where r.user_id = p_user_id) then
    raise exception 'teacher_doc:request_exists' using errcode = 'P0001';
  end if;

  v_path := p_user_id::text || '/' || p_request_id::text || '/' || p_file_id::text || '.' || p_ext;

  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'teacher-documents' and o.name = v_path
       and (o.metadata ->> 'size' is null or (o.metadata ->> 'size')::bigint = p_size)
  ) then
    raise exception 'teacher_doc:object_missing' using errcode = 'P0002';
  end if;

  insert into public.teacher_application_uploads (user_id, request_id, file_id, storage_path, mime_type, size_bytes)
  values (p_user_id, p_request_id, p_file_id, v_path, p_mime, p_size)
  returning id into v_id;

  return v_id;
end
$fn$;

-- A-6. 회원: 서류 검증이 끝난 기록 + 동의로만 신청 생성 (신청 행·서류 행·소비 표시가 한 트랜잭션)
create function public.submit_teacher_verification(p_upload_id uuid, p_consent_version text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_up public.teacher_application_uploads%rowtype;
  v_nick text;
  v_status text;
begin
  if v_uid is null then
    raise exception 'step53_docs: login required' using errcode = '42501';
  end if;
  if p_upload_id is null then
    raise exception 'teacher_doc:upload_not_found' using errcode = 'P0002';
  end if;
  if coalesce(p_consent_version, '') <> 'v1' then
    raise exception 'teacher_doc:consent_required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('teacher_application:' || v_uid::text, 53));

  select * into v_up
  from public.teacher_application_uploads u
  where u.id = p_upload_id and u.user_id = v_uid and u.consumed_at is null
  for update;
  if not found then
    raise exception 'teacher_doc:upload_not_found' using errcode = 'P0002';
  end if;

  select pr.nickname, pr.verification_status into v_nick, v_status
  from public.profiles pr where pr.id = v_uid;
  if not found or coalesce(btrim(v_nick), '') = '' then
    raise exception 'teacher_doc:profile_required' using errcode = 'P0001';
  end if;
  if coalesce(v_status, '') = 'approved' then
    raise exception 'teacher_doc:already_approved' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.teacher_verification_requests r where r.user_id = v_uid) then
    raise exception 'teacher_doc:request_exists' using errcode = '23505';
  end if;

  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'teacher-documents' and o.name = v_up.storage_path
       and (o.metadata ->> 'size' is null or (o.metadata ->> 'size')::bigint = v_up.size_bytes)
  ) then
    raise exception 'teacher_doc:object_missing' using errcode = 'P0002';
  end if;

  insert into public.teacher_verification_requests (id, user_id, status)
  values (v_up.request_id, v_uid, 'pending');

  insert into public.teacher_documents (request_id, user_id, storage_path)
  values (v_up.request_id, v_uid, v_up.storage_path);

  update public.teacher_application_uploads
     set consumed_at = now(), consent_version = p_consent_version, consented_at = now()
   where id = v_up.id;

  return v_up.request_id;
end
$fn$;

-- A-7. 실행 권한
revoke all on function public.teacher_application_discard(uuid) from public, anon, authenticated;
revoke all on function public.teacher_application_stage(uuid, uuid, uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.submit_teacher_verification(uuid, text) from public, anon;
grant execute on function public.teacher_application_discard(uuid) to service_role;
grant execute on function public.teacher_application_stage(uuid, uuid, uuid, text, text, bigint) to service_role;
grant execute on function public.submit_teacher_verification(uuid, text) to authenticated;

-- A-8. 직접 신청 경로 차단 (서류 없는 신청을 REST 로 만들 수 없게 함. 기존 행·RLS 정책은 그대로)
revoke insert on public.teacher_verification_requests from anon, authenticated;

-- A-9. 사후 확인 (실패 시 전체 롤백)
do $post$
begin
  if has_table_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT')
     or has_any_column_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT')
     or has_any_column_privilege('anon', 'public.teacher_verification_requests', 'INSERT') then
    raise exception 'step53_docs abort: direct INSERT on teacher_verification_requests is still possible (column grant or inherited role privilege) - rolled back';
  end if;
  if has_table_privilege('authenticated', 'public.teacher_application_uploads', 'SELECT')
     or has_table_privilege('anon', 'public.teacher_application_uploads', 'SELECT') then
    raise exception 'step53_docs abort: uploads table is readable by clients';
  end if;
end
$post$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값을 모두 확인)
-- =====================================================================

-- B-1. 구조·권한 (기대: 모든 값 true)
select
  (select c.relrowsecurity from pg_class c where c.oid = 'public.teacher_application_uploads'::regclass) as uploads_rls_on,
  (select count(*) = 0 from pg_policies where schemaname = 'public' and tablename = 'teacher_application_uploads') as uploads_no_policies,
  not has_table_privilege('authenticated', 'public.teacher_application_uploads', 'SELECT, INSERT, UPDATE, DELETE') as uploads_no_auth_priv,
  not has_table_privilege('anon', 'public.teacher_application_uploads', 'SELECT, INSERT, UPDATE, DELETE') as uploads_no_anon_priv,
  not has_table_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT')
    and not has_any_column_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT') as requests_direct_insert_blocked,
  has_function_privilege('authenticated', 'public.submit_teacher_verification(uuid,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.submit_teacher_verification(uuid,text)', 'EXECUTE') as submit_exec_ok,
  not has_function_privilege('authenticated', 'public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)', 'EXECUTE') as stage_service_only,
  not has_function_privilege('authenticated', 'public.teacher_application_discard(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.teacher_application_discard(uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.teacher_application_discard(uuid)', 'EXECUTE') as discard_service_only,
  (select count(*) = 3 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('submit_teacher_verification', 'teacher_application_stage', 'teacher_application_discard')
       and p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) as functions_definer_fixed_path,
  (select not b.public from storage.buckets b where b.id = 'teacher-documents') as bucket_private,
  not exists (select 1 from pg_publication_tables where tablename = 'teacher_application_uploads') as no_realtime;

-- B-2. 기존 데이터 불변 (Part 0-8 과 동일해야 함. uploads_total 은 0)
select
  (select count(*) from public.teacher_verification_requests) as requests_total,
  (select count(*) from public.teacher_verification_requests where status = 'pending') as requests_pending,
  (select count(*) from public.teacher_documents) as documents_total,
  (select count(*) from public.teacher_documents where deleted_at is null) as documents_active,
  (select count(*) from public.teacher_verification_requests r
     where r.status = 'pending'
       and not exists (select 1 from public.teacher_documents d where d.request_id = r.id and d.deleted_at is null)) as pending_without_document,
  (select count(*) from public.teacher_application_uploads) as uploads_total;

-- B-3. 기존 관리자 RPC 권한 무변경 확인 (STEP 53-2A 이후 상태와 동일해야 함)
select
  has_function_privilege('authenticated', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as review_rpc_authenticated_exec,
  has_function_privilege('anon', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as review_rpc_anon_exec;

-- B-4. 계정 시험(운영자가 직접, 동의받은 새 계정으로. 이 파일은 실행하지 않음)
--   * 서류 없이 REST 로 신청 INSERT -> 42501(permission denied) 이어야 함
--   * 서류 업로드 없이 rpc submit_teacher_verification(임의 uuid, 'v1') -> P0002 teacher_doc:upload_not_found
--   * 다른 회원의 upload id 로 호출 -> P0002 (소유 불일치를 구분해 알려주지 않음)
--   * 승인 상태가 pending 인 기존 회원은 변화 없음 (B-2)


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리. 신청·서류 행은 삭제하지 않음)
-- =====================================================================
-- begin;
-- grant insert on public.teacher_verification_requests to authenticated;   -- 0-3 에서 확인한 원래 권한으로 복원
-- drop function if exists public.submit_teacher_verification(uuid, text);
-- drop function if exists public.teacher_application_stage(uuid, uuid, uuid, text, text, bigint);
-- drop function if exists public.teacher_application_discard(uuid);
-- -- 아래는 업로드 기록(동의 기록 포함)을 삭제합니다. 보관 정책 결정 후에만 실행하세요.
-- -- drop table public.teacher_application_uploads;
-- -- 버킷 설정은 Part 0-6 에서 보관한 이전 값으로 직접 복원 (Part A 에서 bucket_update=YES 를 쓴 경우)
-- commit;
