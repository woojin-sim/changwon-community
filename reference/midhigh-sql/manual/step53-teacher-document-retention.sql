-- =====================================================================
-- MIDHIGH STEP 53 - 교사 인증 서류 보존·자동 삭제 (심사 완료 서류 파기, 미사용 임시 업로드 24시간 정리, 삭제 실패 재처리)
--
-- 상태: 작성만 완료. 실제 Supabase 에 적용하지 않았습니다. (운영자 승인 후 Part 0 -> A -> B 순서로 직접 실행)
-- 전제: step53-teacher-required-documents.sql Part A 적용 완료 (teacher_application_uploads / teacher_application_discard 존재).
--
-- 운영 정책(운영자 확정)
--   1) 접수 후 30일 이내 심사가 목표이며, 초과해도 자동 승인·반려나 서류 삭제를 하지 않습니다 (이 파일은 pending 서류를 절대 삭제하지 않음).
--   2) 심사 완료(approved/rejected) 서류 원본은 파기합니다. 작업이 실행될 때마다 처리하므로 실행 주기가 곧 최장 지연입니다(7일 이내 목표).
--   3) 신청에 쓰이지 않은 임시 업로드는 '24시간 이내' 파기가 요건입니다. 실제 삭제 시각 = 유예 + 스케줄러 지연이므로
--      유예를 23시간으로 두고(teacher_cleanup_claim_expired), 스케줄러를 1시간 간격으로 실행해야 24시간 안에 들어옵니다.
--      스케줄러 간격이 N시간이면 유예는 (24 - N)시간이어야 합니다. 스케줄러가 멈추면 관리자 화면이 경고합니다(last_run_age_minutes).
--   4) 삭제 실패는 기록·재시도되며 관리자 화면에서 확인할 수 있습니다. 실패 항목은 뒤쪽 순서·백오프(최대 24시간)로 밀려
--      새 삭제 대상을 지연시키지 않으며, 3회 이상 실패한 항목은 '반복 실패(stuck)'로 경고합니다.
--   5) 기존 감사 테이블 teacher_document_deletion_logs 는 변경하지 않으며 자동 삭제가 쓰지도 않습니다(deleted_by 가 auth.users FK 의 NOT NULL 이라
--      시스템 삭제를 넣을 수 없고, 임의 관리자 UUID 를 넣지 않습니다). 자동 삭제는 teacher_document_purge_log(actor='system', 결과, 시각)에만 기록하며,
--      관리자 화면은 읽기 전용 RPC teacher_document_deletion_sources 로 수동 삭제(기존 감사 테이블)와 자동 삭제(purge_log)를 구분해 표시합니다.
--
-- 설계 요약
--   * Storage 파일은 SQL 로 삭제하지 않습니다(storage.objects 행만 지우면 실제 파일이 남음). 서버 라우트
--     /api/teacher-document-retention 이 Storage API 로 삭제한 뒤 이 파일의 함수로 결과를 확정합니다.
--   * 서류 삭제 순서: Storage 삭제 -> storage.objects 에 객체가 없음을 DB 에서 확인 -> teacher_documents.deleted_at 기록.
--     Storage 삭제가 실패하면 DB 행은 그대로(deleted_at null)라 다음 실행에서 다시 시도됩니다. 'DB 만 지워지고 파일이 남는' 경로가 없습니다.
--   * 임시 업로드 정리: 만료된 teacher_application_uploads 행을 삭제하는 같은 트랜잭션에서 경로를 teacher_storage_cleanup_queue 에 적재.
--     행 잠금(FOR UPDATE SKIP LOCKED)과 submit_teacher_verification 의 행 잠금으로 신청 제출과 경쟁하지 않습니다.
--   * 기존 teacher_application_discard 는 같은 시그니처로 교체(CREATE OR REPLACE)되어 삭제한 경로를 큐에도 적재합니다.
--     서버가 Storage 삭제에 실패해도 경로가 남습니다. 권한은 그대로(service_role 전용)입니다.
--   * 중복 실행 방지: teacher_retention_begin 이 15분 이내 미완료 실행이 있으면 NULL 을 반환(어드바이저리 락으로 원자적).
--   * 모든 새 테이블: RLS 활성·정책 0개·클라이언트 권한 회수. 함수: SECURITY DEFINER + search_path 고정, service_role 전용
--     (관리자 상태 조회 teacher_retention_status 만 authenticated, 내부에서 midhigh_admins 확인).
--   * 변경하지 않는 것: review_teacher_request / record_teacher_identity_check / finalize_teacher_document_deletion,
--     teacher_documents·teacher_verification_requests 의 RLS·권한, STEP 53-3 정책, notifications, 익명게시판.
--
-- 저장소에 없는 정의 (추측하지 않음)
--   * finalize_teacher_document_deletion(관리자 화면의 '삭제 기록 동기화')은 service_role(auth.uid() NULL)로는 관리자 검사에서 거절될 수
--     있어 재사용하지 않습니다. 운영자 확인(0-5): 이 함수는 teacher_document_deletion_logs 에 document_id, request_id, deleted_by 를 기록합니다.
--     감사 테이블 구조(운영자 확인 0-8): id bigint NOT NULL(기본값 없음), document_id/request_id uuid NOT NULL, deleted_by uuid NOT NULL(auth.users FK),
--     deleted_at timestamptz NOT NULL default now(). 사용자 트리거·CHECK 없음. 이 파일은 이 테이블을 쓰지 않고 읽기만 합니다(관리자 조회 RPC).
--     자동 삭제는 teacher_documents.deleted_at 과 자체 이력(teacher_document_purge_log)에만 기록합니다.
--     관리자 문서 화면은 teacher_documents.deleted_at 으로 '삭제 완료'를 표시하므로(감사 테이블을 읽지 않음) 자동 삭제 건도 누락되지 않습니다.
--   * teacher_documents 에는 사용자 정의 트리거가 없음을 운영자가 확인했습니다(0-4).
--
-- 적용 순서
--   1) Part 0 (읽기 전용) 결과 검토, 특히 0-6 의 '첫 실행 시 삭제될 기존 서류 수'  2) Part A (한 번에 BEGIN~COMMIT)
--   3) Part B  4) 서버 배포 + 환경 변수(CRON_SECRET, TEACHER_DOC_RETENTION_EXECUTE) + 스케줄러 설정 (README 참조)
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (각 쿼리를 따로 실행해 결과를 확인)
-- =====================================================================

-- 0-1. 선행 객체(true 여야 함)와 새 객체(absent 는 true 여야 함)
select
  to_regclass('public.teacher_application_uploads') is not null as uploads_table,
  to_regprocedure('public.teacher_application_discard(uuid)') is not null as discard_fn,
  to_regclass('public.teacher_documents') is not null as documents_table,
  to_regclass('public.teacher_verification_requests') is not null as requests_table,
  to_regclass('public.midhigh_admins') is not null as admins_table,
  to_regclass('public.teacher_retention_runs') is null as runs_absent,
  to_regclass('public.teacher_storage_cleanup_queue') is null as queue_absent,
  to_regclass('public.teacher_document_purge_log') is null as log_absent,
  to_regprocedure('public.teacher_retention_status()') is null as status_absent;

-- 0-2. 열 확인 (Part A 게이트와 동일 기준)
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'teacher_documents' and column_name in ('id', 'request_id', 'storage_path', 'uploaded_at', 'deleted_at'))
    or (table_name = 'teacher_verification_requests' and column_name in ('id', 'user_id', 'status', 'created_at'))
    or (table_name = 'teacher_application_uploads' and column_name in ('id', 'storage_path', 'created_at', 'consumed_at'))
    or (table_name = 'midhigh_admins' and column_name = 'user_id'))
order by table_name, column_name;

-- 0-3. 현재 teacher_application_discard 정의 (Part A 가 같은 시그니처로 교체합니다. 롤백용으로 결과를 보관하세요)
select pg_get_functiondef('public.teacher_application_discard(uuid)'::regprocedure) as discard_definition;

-- 0-4. teacher_documents 트리거 (deleted_at UPDATE 를 막거나 부수 효과를 내는 트리거가 없는지 직접 읽기)
select c.relname as table_name, t.tgname, t.tgenabled::text, pg_get_triggerdef(t.oid) as definition
from pg_trigger t join pg_class c on c.oid = t.tgrelid
where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname = 'teacher_documents'
order by t.tgname;

-- 0-5. 기존 삭제 RPC 정의 (자동 삭제가 남기지 못하는 감사 기록이 있는지 읽기. 이 파일은 이 함수를 호출·변경하지 않음)
select p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prosrc
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname = 'finalize_teacher_document_deletion';

-- 0-6. 기준선·첫 실행 영향 (docs_reviewed_active: 자동 삭제를 켜면 첫 실행에서 파기될 기존 심사 완료 서류 수)
select
  (select count(*) from public.teacher_verification_requests) as requests_total,
  (select count(*) from public.teacher_verification_requests where status = 'pending') as requests_pending,
  (select count(*) from public.teacher_documents) as documents_total,
  (select count(*) from public.teacher_documents where deleted_at is null) as documents_active,
  (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
     where d.deleted_at is null and r.status in ('approved', 'rejected')) as docs_reviewed_active,
  (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
     where d.deleted_at is null and r.status = 'pending') as docs_pending_active_never_deleted,
  (select count(*) from public.teacher_application_uploads) as uploads_total,
  (select count(*) from public.teacher_application_uploads where consumed_at is null and created_at < now() - interval '24 hours') as uploads_expired_unused,
  (select count(*) from public.teacher_verification_requests where status = 'pending' and created_at < now() - interval '30 days') as pending_over_30d;

-- 0-7. 어디에도 연결되지 않은 teacher-documents 객체 수 (읽기 전용 참고. 이 파일은 버킷 전체를 훑어 삭제하지 않습니다)
select count(*) as unlinked_objects
from storage.objects o
where o.bucket_id = 'teacher-documents'
  and not exists (select 1 from public.teacher_documents d where d.storage_path = o.name)
  and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = o.name);

-- 0-8. 기존 감사 테이블 구조 (참고용·읽기 전용. 이 파일은 이 테이블을 변경하거나 쓰지 않으며, 게이트는 조회에 쓰는 document_id·deleted_at 열 존재만 확인)
select c.column_name, c.data_type, c.is_nullable, c.column_default
from information_schema.columns c
where c.table_schema = 'public' and c.table_name = 'teacher_document_deletion_logs'
order by c.ordinal_position;

-- 0-9. 감사 테이블의 제약·트리거·RLS 정책 (참고용·읽기 전용)
select 'constraint' as kind, con.conname as name, pg_get_constraintdef(con.oid) as definition
from pg_constraint con where con.conrelid = 'public.teacher_document_deletion_logs'::regclass
union all
select 'trigger', t.tgname, pg_get_triggerdef(t.oid)
from pg_trigger t where t.tgrelid = 'public.teacher_document_deletion_logs'::regclass and not t.tgisinternal
union all
select 'policy', p.policyname, p.cmd || ' ' || coalesce(p.qual, '') from pg_policies p
where p.schemaname = 'public' and p.tablename = 'teacher_document_deletion_logs';

-- 0-10. 감사 테이블 기준선 (행 수·삭제된 서류 수·감사 행이 없는 삭제 서류 수)
select
  (select count(*) from public.teacher_document_deletion_logs) as logs_total,
  (select count(*) from public.teacher_documents where deleted_at is not null) as documents_deleted,
  (select count(*) from public.teacher_documents d where d.deleted_at is not null
     and not exists (select 1 from public.teacher_document_deletion_logs l where l.document_id::text = d.id::text)) as deleted_without_log;

-- 0-11. 같은 Storage 경로를 여러 행이 참조하는지 (기대: 0 행. 있으면 자동 삭제가 해당 서류를 건너뛰므로 원인 확인)
select d.storage_path, count(*) as refs
from (select storage_path from public.teacher_documents where deleted_at is null
      union all select storage_path from public.teacher_application_uploads) d
group by d.storage_path having count(*) > 1;


-- =====================================================================
-- Part A. 적용 (한 트랜잭션). 확인 값을 바꾼 뒤 BEGIN 부터 COMMIT 까지 한 번에 실행합니다.
--   값이 기본값이면 게이트가 예외로 중단하며 트랜잭션 전체가 롤백됩니다. (오류 후 열린 트랜잭션이면 ROLLBACK; 한 번 실행)
--   이 Part 는 기존 서류·신청·회원 행을 읽기만 하며 변경하지 않습니다. Storage 파일도 삭제하지 않습니다.
-- =====================================================================
begin;

set local lock_timeout = '5s';

-- 운영자가 Part 0 결과(특히 0-3 정의 보관, 0-4 트리거, 0-5 기존 삭제 RPC, 0-6 첫 실행 삭제 대상 수)를 확인했다면 'RETENTION_REVIEWED'
set local step53_retention.confirm = 'NOT_CONFIRMED';

-- A-1. 게이트
do $gate$
begin
  if coalesce(current_setting('step53_retention.confirm', true), '') <> 'RETENTION_REVIEWED' then
    raise exception 'step53_retention abort: Part 0 results not confirmed by a human (step53_retention.confirm)';
  end if;

  if to_regclass('public.teacher_application_uploads') is null
     or to_regprocedure('public.teacher_application_discard(uuid)') is null
     or to_regclass('public.teacher_documents') is null
     or to_regclass('public.teacher_verification_requests') is null
     or to_regclass('public.midhigh_admins') is null
     or to_regclass('public.teacher_document_deletion_logs') is null then
    raise exception 'step53_retention abort: prerequisite objects missing (apply step53-teacher-required-documents.sql first)';
  end if;

  -- 기존 감사 테이블은 변경·쓰기하지 않는다. 관리자 조회 RPC 가 읽는 열만 확인한다.
  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_document_deletion_logs'
          and c.column_name in ('document_id', 'deleted_at')) <> 2 then
    raise exception 'step53_retention abort: teacher_document_deletion_logs must have document_id and deleted_at';
  end if;

  if to_regclass('public.teacher_retention_runs') is not null
     or to_regclass('public.teacher_storage_cleanup_queue') is not null
     or to_regclass('public.teacher_document_purge_log') is not null
     or to_regprocedure('public.teacher_retention_status()') is not null
     or to_regprocedure('public.teacher_retention_counts()') is not null then
    raise exception 'step53_retention abort: new objects already exist (do not re-run Part A)';
  end if;

  if (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_documents'
          and c.column_name in ('id', 'request_id', 'storage_path', 'uploaded_at', 'deleted_at')) <> 5
     or (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_verification_requests'
          and c.column_name in ('id', 'user_id', 'status', 'created_at')) <> 4
     or (select count(*) from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'teacher_application_uploads'
          and c.column_name in ('id', 'storage_path', 'created_at', 'consumed_at')) <> 4
     or not exists (select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'midhigh_admins' and c.column_name = 'user_id') then
    raise exception 'step53_retention abort: table columns differ from the repository usage';
  end if;

  -- 교체 대상 함수가 step53-teacher-required-documents.sql 의 정의인지 확인 (service_role 전용 + 미사용 업로드만 삭제)
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.teacher_application_discard(uuid)'::regprocedure
      and p.prosecdef
      and p.prosrc like '%service role only%'
      and p.prosrc like '%consumed_at is null%'
      and p.prosrc like '%teacher_application_uploads%'
  ) then
    raise exception 'step53_retention abort: teacher_application_discard differs from the expected definition';
  end if;

  if (select b.public from storage.buckets b where b.id = 'teacher-documents') is distinct from false then
    raise exception 'step53_retention abort: bucket teacher-documents missing or public';
  end if;
end
$gate$;

-- A-2. 실행 이력 (중복 실행 방지·마지막 실행 표시)
create table public.teacher_retention_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  stats       jsonb not null default '{}'::jsonb
);

-- A-3. Storage 삭제 대기열 (경로만 저장. 개인 식별 정보 없음. 형식은 서버가 만드는 <uid>/<uuid>/<uuid>.<ext> 로 제한)
create table public.teacher_storage_cleanup_queue (
  id              bigint generated always as identity primary key,
  storage_path    text not null,
  reason          text not null,
  queued_at       timestamptz not null default now(),
  attempts        integer not null default 0,
  last_attempt_at timestamptz,
  last_error      text,
  done_at         timestamptz,
  constraint teacher_storage_cleanup_queue_reason_chk check (reason in ('upload_expired', 'upload_discarded', 'stage_failed')),
  constraint teacher_storage_cleanup_queue_path_chk check (
    storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png)$')
);
create unique index teacher_storage_cleanup_queue_path_uq on public.teacher_storage_cleanup_queue (storage_path);
create index teacher_storage_cleanup_queue_open_idx on public.teacher_storage_cleanup_queue (id) where done_at is null;

-- A-4. 심사 완료 서류 파기 이력 (서류 ID·신청 ID·경로·결과만. 서류 내용·회원 정보 없음). 실행 주체는 항상 'system' (관리자 UUID 를 기록하지 않음)
create table public.teacher_document_purge_log (
  id           bigint generated always as identity primary key,
  run_id       bigint,
  document_id  text not null,
  request_id   uuid,
  storage_path text not null,
  outcome      text not null,
  note         text,
  actor        text not null default 'system',
  created_at   timestamptz not null default now(),
  constraint teacher_document_purge_log_outcome_chk check (outcome in ('deleted', 'failed')),
  constraint teacher_document_purge_log_actor_chk check (actor = 'system')
);
create index teacher_document_purge_log_doc_idx on public.teacher_document_purge_log (document_id, id desc);

-- A-5. RLS 활성(정책 0개) + 클라이언트 권한 회수 (service_role 은 아래 SECURITY DEFINER 함수로만 접근)
alter table public.teacher_retention_runs      enable row level security;
alter table public.teacher_storage_cleanup_queue enable row level security;
alter table public.teacher_document_purge_log  enable row level security;
revoke all on table public.teacher_retention_runs        from public, anon, authenticated;
revoke all on table public.teacher_storage_cleanup_queue from public, anon, authenticated;
revoke all on table public.teacher_document_purge_log    from public, anon, authenticated;
revoke all on sequence public.teacher_retention_runs_id_seq        from public, anon, authenticated;
revoke all on sequence public.teacher_storage_cleanup_queue_id_seq from public, anon, authenticated;
revoke all on sequence public.teacher_document_purge_log_id_seq    from public, anon, authenticated;

-- A-6. 실행 시작/종료 (중복 실행 방지)
create function public.teacher_retention_begin()
returns bigint
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id bigint;
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('teacher_retention_run', 53));

  if exists (select 1 from public.teacher_retention_runs r
              where r.finished_at is null and r.started_at > now() - interval '15 minutes') then
    return null;
  end if;

  update public.teacher_retention_runs r
     set finished_at = now(), stats = r.stats || '{"abandoned": true}'::jsonb
   where r.finished_at is null;

  insert into public.teacher_retention_runs default values returning id into v_id;
  return v_id;
end
$fn$;

create function public.teacher_retention_finish(p_run_id bigint, p_stats jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;
  update public.teacher_retention_runs r
     set finished_at = now(), stats = coalesce(p_stats, '{}'::jsonb)
   where r.id = p_run_id and r.finished_at is null;
end
$fn$;

-- A-7. 심사 완료(approved/rejected) 서류만 파기 대상. pending·상태 불명 신청의 서류, 다른 활성 신청·미소비 임시 업로드와 경로를 공유하는 서류는 제외.
--   소비 완료(consumed_at 있음) 업로드 행은 서류 자신의 메타 행이므로 제외 사유가 아니다(제외하면 신규 방식 서류가 영구 보존된다).
--   이미 실DB 에 적용된 경우 이 정의는 step53-teacher-document-retention-fix-consumed-uploads.sql 로 교체한다(Part A 재실행 금지).
--   순서: 신규(실패 이력 없음) 먼저 -> 실패 이력 항목은 마지막 실패가 오래된 순. 실패 항목은 30분 x 실패 횟수(최대 24시간) 백오프 뒤에만 재시도되어
--   반복 실패가 뒤의 새 삭제 대상을 밀어내지 못한다.
create function public.teacher_document_purge_candidates(p_limit integer)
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

-- A-7b. Storage 삭제 직전 재검증. 후보 조회와 삭제 사이에 상태가 바뀌었거나 경로가 공유되면 NULL. 서버는 여기서 반환된 경로만 삭제한다.
create function public.teacher_document_purge_verify(p_document_id text)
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

-- A-8. 삭제 결과 확정. 성공은 'Storage 에 객체가 실제로 없고, 신청이 여전히 심사 완료 상태일 때만' 기록한다.
create function public.teacher_document_purge_confirm(p_run_id bigint, p_document_id text, p_ok boolean, p_note text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_doc record;
  v_note text := left(coalesce(p_note, ''), 120);
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;
  if p_document_id is null or btrim(p_document_id) = '' then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('teacher_doc_purge:' || p_document_id, 53));

  select d.id::text as id, d.request_id, d.storage_path, d.deleted_at, r.status
    into v_doc
    from public.teacher_documents d
    join public.teacher_verification_requests r on r.id = d.request_id
   where d.id::text = p_document_id;
  if not found then
    return false;
  end if;
  if v_doc.deleted_at is not null then
    return true;
  end if;

  if not coalesce(p_ok, false) then
    insert into public.teacher_document_purge_log (run_id, document_id, request_id, storage_path, outcome, note)
    values (p_run_id, v_doc.id, v_doc.request_id, v_doc.storage_path, 'failed', nullif(v_note, ''));
    return false;
  end if;

  if v_doc.status not in ('approved', 'rejected') then
    insert into public.teacher_document_purge_log (run_id, document_id, request_id, storage_path, outcome, note)
    values (p_run_id, v_doc.id, v_doc.request_id, v_doc.storage_path, 'failed', 'request_not_reviewed');
    return false;
  end if;

  if exists (select 1 from storage.objects o where o.bucket_id = 'teacher-documents' and o.name = v_doc.storage_path) then
    insert into public.teacher_document_purge_log (run_id, document_id, request_id, storage_path, outcome, note)
    values (p_run_id, v_doc.id, v_doc.request_id, v_doc.storage_path, 'failed', 'object_still_present');
    return false;
  end if;

  update public.teacher_documents d set deleted_at = now()
   where d.id::text = p_document_id and d.deleted_at is null;

  insert into public.teacher_document_purge_log (run_id, document_id, request_id, storage_path, outcome, note)
  values (p_run_id, v_doc.id, v_doc.request_id, v_doc.storage_path, 'deleted', null);
  return true;
end
$fn$;

-- A-9. 만료된 미사용 임시 업로드 -> 삭제 대기열 (행 삭제와 적재가 한 문장 = 한 트랜잭션. 제출 중인 행은 건너뜀)
--   유예 23시간 + 스케줄러 1시간 간격 = 24시간 이내 파기. 스케줄러 간격을 바꾸면 이 값(유예)도 함께 조정해야 한다.
create function public.teacher_cleanup_claim_expired(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_n integer;
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;

  with c as (
    select u.id
      from public.teacher_application_uploads u
     where u.consumed_at is null and u.created_at < now() - interval '23 hours'
     order by u.created_at
     limit greatest(1, least(coalesce(p_limit, 50), 100))
     for update skip locked
  ), d as (
    delete from public.teacher_application_uploads u
     using c
     where u.id = c.id and u.consumed_at is null
    returning u.storage_path
  ), q as (
    insert into public.teacher_storage_cleanup_queue (storage_path, reason)
    select d.storage_path, 'upload_expired' from d
    on conflict (storage_path) do nothing
    returning 1
  )
  select count(*)::integer into v_n from d;

  return v_n;
end
$fn$;

-- A-10. 대기열 조회. 신청·서류가 참조 중인 경로는 절대 반환하지 않는다(살아 있는 파일 보호).
create function public.teacher_cleanup_queue_pending(p_limit integer)
returns table (id bigint, storage_path text)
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
    select q.id, q.storage_path
      from public.teacher_storage_cleanup_queue q
     where q.done_at is null
       and (q.attempts = 0 or q.last_attempt_at < now() - interval '30 minutes' * least(q.attempts, 48))
       and not exists (select 1 from public.teacher_application_uploads u where u.storage_path = q.storage_path)
       and not exists (select 1 from public.teacher_documents d where d.storage_path = q.storage_path and d.deleted_at is null)
     order by (q.attempts > 0), q.last_attempt_at nulls first, q.id
     limit greatest(1, least(coalesce(p_limit, 50), 100));
end
$fn$;

-- A-11. 대기열 결과. 성공은 객체가 실제로 없을 때만 완료 처리, 실패는 횟수·사유 기록(재시도 대상으로 유지)
create function public.teacher_cleanup_queue_result(p_id bigint, p_ok boolean, p_note text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_path text;
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;

  select q.storage_path into v_path
    from public.teacher_storage_cleanup_queue q
   where q.id = p_id and q.done_at is null
   for update;
  if not found then
    return false;
  end if;

  if coalesce(p_ok, false)
     and not exists (select 1 from storage.objects o where o.bucket_id = 'teacher-documents' and o.name = v_path) then
    update public.teacher_storage_cleanup_queue q
       set done_at = now(), last_attempt_at = now(), last_error = null
     where q.id = p_id;
    return true;
  end if;

  update public.teacher_storage_cleanup_queue q
     set attempts = q.attempts + 1, last_attempt_at = now(),
         last_error = case when coalesce(p_ok, false) then 'object_still_present' else left(coalesce(nullif(p_note, ''), 'storage_remove_failed'), 120) end
   where q.id = p_id;
  return false;
end
$fn$;

-- A-12. 서버가 업로드 직후 검증 실패 + Storage 삭제 실패를 알릴 때 경로를 적재(참조 중인 경로·형식 불일치는 거절)
create function public.teacher_storage_cleanup_enqueue(p_user_id uuid, p_path text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if auth.uid() is not null then
    raise exception 'step53_retention: service role only' using errcode = '42501';
  end if;
  if p_user_id is null or p_path is null
     or p_path !~ ('^' || p_user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png)$') then
    return false;
  end if;
  if exists (select 1 from public.teacher_application_uploads u where u.storage_path = p_path)
     or exists (select 1 from public.teacher_documents d where d.storage_path = p_path and d.deleted_at is null) then
    return false;
  end if;

  insert into public.teacher_storage_cleanup_queue (storage_path, reason)
  values (p_path, 'stage_failed')
  on conflict (storage_path) do nothing;
  return true;
end
$fn$;

-- A-13. 기존 discard 교체: 시그니처·반환 형식·권한 동일. 삭제한 경로를 큐에도 적재한다(서버 Storage 삭제가 실패해도 경로가 남음).
create or replace function public.teacher_application_discard(p_user_id uuid)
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
    ), q as (
      insert into public.teacher_storage_cleanup_queue (storage_path, reason)
      select d.storage_path, 'upload_discarded' from d
      on conflict (storage_path) do nothing
      returning 1
    )
    select d.storage_path from d;
end
$fn$;

-- A-14. 집계 (service_role 전용. 관리자 조회 함수가 내부에서 호출)
--   overdue_uploads: 24시간을 넘겨 아직 남은 미사용 업로드(요건 위반 징후), queue_stale: 대기열에서 1시간 넘게 처리되지 않은 항목,
--   stuck: 3회 이상 연속 실패한 서류·대기열 항목, last_run_age_minutes: 마지막 실행 후 경과 분(서버 시각 기준, 스케줄러 중단 감지).
create function public.teacher_retention_counts()
returns table (
  purge_waiting       bigint,
  purge_failed        bigint,
  expired_uploads     bigint,
  queue_pending       bigint,
  queue_failed        bigint,
  last_run_at         timestamptz,
  last_run_finished   boolean,
  overdue_uploads     bigint,
  queue_stale         bigint,
  stuck               bigint,
  last_run_age_minutes bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
begin
  return query
  select
    (select count(*) from public.teacher_documents d
       join public.teacher_verification_requests r on r.id = d.request_id
      where d.deleted_at is null and r.status in ('approved', 'rejected')),
    (select count(*) from public.teacher_documents d
       join public.teacher_verification_requests r on r.id = d.request_id
      where d.deleted_at is null and r.status in ('approved', 'rejected')
        and exists (select 1 from public.teacher_document_purge_log l where l.document_id = d.id::text and l.outcome = 'failed')),
    (select count(*) from public.teacher_application_uploads u
      where u.consumed_at is null and u.created_at < now() - interval '23 hours'),
    (select count(*) from public.teacher_storage_cleanup_queue q where q.done_at is null),
    (select count(*) from public.teacher_storage_cleanup_queue q where q.done_at is null and q.attempts > 0),
    (select max(r.started_at) from public.teacher_retention_runs r),
    (select r.finished_at is not null from public.teacher_retention_runs r order by r.id desc limit 1),
    (select count(*) from public.teacher_application_uploads u
      where u.consumed_at is null and u.created_at < now() - interval '24 hours'),
    (select count(*) from public.teacher_storage_cleanup_queue q
      where q.done_at is null and q.queued_at < now() - interval '1 hour'),
    (select count(*) from public.teacher_storage_cleanup_queue q where q.done_at is null and q.attempts >= 3)
      + (select count(*) from public.teacher_documents d
           join public.teacher_verification_requests r on r.id = d.request_id
          where d.deleted_at is null and r.status in ('approved', 'rejected')
            and (select count(*) from public.teacher_document_purge_log l
                  where l.document_id = d.id::text and l.outcome = 'failed') >= 3),
    (select floor(extract(epoch from (now() - max(r.started_at))) / 60)::bigint from public.teacher_retention_runs r);
end
$fn$;

-- A-15. 관리자 상태 조회 (auth.uid() 로 관리자 확인. 비관리자·비로그인은 42501)
create function public.teacher_retention_status()
returns table (
  purge_waiting       bigint,
  purge_failed        bigint,
  expired_uploads     bigint,
  queue_pending       bigint,
  queue_failed        bigint,
  last_run_at         timestamptz,
  last_run_finished   boolean,
  overdue_uploads     bigint,
  queue_stale         bigint,
  stuck               bigint,
  last_run_age_minutes bigint
)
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
    raise exception 'step53_retention: admin only' using errcode = '42501';
  end if;
  return query select * from public.teacher_retention_counts();
end
$fn$;

-- A-15b. 삭제 출처 조회 (관리자 전용·읽기 전용). 서류별로 수동 삭제(기존 감사 테이블)와 자동 삭제(purge_log, 성공 건)를 구분해 돌려준다.
--   기존 감사 테이블은 읽기만 하며 deleted_by(관리자 UUID)는 반환하지 않는다.
create function public.teacher_document_deletion_sources(p_limit integer default 500)
returns table (document_id text, source text, occurred_at timestamptz)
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
    raise exception 'step53_retention: admin only' using errcode = '42501';
  end if;
  return query
    select s.document_id, s.source, s.occurred_at
      from (
        select l.document_id::text as document_id, 'manual'::text as source, l.deleted_at as occurred_at
          from public.teacher_document_deletion_logs l
        union all
        select p.document_id, 'system'::text, p.created_at
          from public.teacher_document_purge_log p
         where p.outcome = 'deleted'
      ) s
     order by s.occurred_at desc
     limit greatest(1, least(coalesce(p_limit, 500), 2000));
end
$fn$;

-- A-16. 실행 권한
revoke all on function public.teacher_retention_begin() from public, anon, authenticated;
revoke all on function public.teacher_retention_finish(bigint, jsonb) from public, anon, authenticated;
revoke all on function public.teacher_document_purge_candidates(integer) from public, anon, authenticated;
revoke all on function public.teacher_document_purge_confirm(bigint, text, boolean, text) from public, anon, authenticated;
revoke all on function public.teacher_document_purge_verify(text) from public, anon, authenticated;
revoke all on function public.teacher_cleanup_claim_expired(integer) from public, anon, authenticated;
revoke all on function public.teacher_cleanup_queue_pending(integer) from public, anon, authenticated;
revoke all on function public.teacher_cleanup_queue_result(bigint, boolean, text) from public, anon, authenticated;
revoke all on function public.teacher_storage_cleanup_enqueue(uuid, text) from public, anon, authenticated;
revoke all on function public.teacher_retention_counts() from public, anon, authenticated;
revoke all on function public.teacher_application_discard(uuid) from public, anon, authenticated;
revoke all on function public.teacher_retention_status() from public, anon;
revoke all on function public.teacher_document_deletion_sources(integer) from public, anon;

grant execute on function public.teacher_retention_begin() to service_role;
grant execute on function public.teacher_retention_finish(bigint, jsonb) to service_role;
grant execute on function public.teacher_document_purge_candidates(integer) to service_role;
grant execute on function public.teacher_document_purge_confirm(bigint, text, boolean, text) to service_role;
grant execute on function public.teacher_document_purge_verify(text) to service_role;
grant execute on function public.teacher_cleanup_claim_expired(integer) to service_role;
grant execute on function public.teacher_cleanup_queue_pending(integer) to service_role;
grant execute on function public.teacher_cleanup_queue_result(bigint, boolean, text) to service_role;
grant execute on function public.teacher_storage_cleanup_enqueue(uuid, text) to service_role;
grant execute on function public.teacher_retention_counts() to service_role;
grant execute on function public.teacher_application_discard(uuid) to service_role;
grant execute on function public.teacher_retention_status() to authenticated;
grant execute on function public.teacher_document_deletion_sources(integer) to authenticated;

-- A-17. 사후 확인 (실패 시 전체 롤백)
do $post$
begin
  if has_table_privilege('authenticated', 'public.teacher_storage_cleanup_queue', 'SELECT')
     or has_table_privilege('anon', 'public.teacher_storage_cleanup_queue', 'SELECT')
     or has_table_privilege('authenticated', 'public.teacher_document_purge_log', 'SELECT')
     or has_table_privilege('anon', 'public.teacher_document_purge_log', 'SELECT')
     or has_table_privilege('authenticated', 'public.teacher_retention_runs', 'SELECT')
     or has_table_privilege('anon', 'public.teacher_retention_runs', 'SELECT') then
    raise exception 'step53_retention abort: new tables are readable by clients';
  end if;
  if has_function_privilege('authenticated', 'public.teacher_application_discard(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.teacher_application_discard(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.teacher_document_purge_confirm(bigint,text,boolean,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.teacher_document_purge_verify(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.teacher_document_purge_verify(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.teacher_document_deletion_sources(integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.teacher_retention_counts()', 'EXECUTE') then
    raise exception 'step53_retention abort: service-only functions are executable by clients';
  end if;
  if exists (select 1 from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
              where r.status = 'pending' and d.deleted_at is not null
                and d.deleted_at > now() - interval '1 minute') then
    raise exception 'step53_retention abort: a pending document was modified';
  end if;
end
$post$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값을 모두 확인)
-- =====================================================================

-- B-1. 구조·권한 (기대: 모든 값 true)
select
  (select count(*) = 3 from pg_class c
     where c.oid in ('public.teacher_retention_runs'::regclass, 'public.teacher_storage_cleanup_queue'::regclass, 'public.teacher_document_purge_log'::regclass)
       and c.relrowsecurity) as new_tables_rls_on,
  (select count(*) = 0 from pg_policies where schemaname = 'public'
     and tablename in ('teacher_retention_runs', 'teacher_storage_cleanup_queue', 'teacher_document_purge_log')) as new_tables_no_policies,
  not has_table_privilege('authenticated', 'public.teacher_storage_cleanup_queue', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon', 'public.teacher_storage_cleanup_queue', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('authenticated', 'public.teacher_document_purge_log', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon', 'public.teacher_document_purge_log', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('authenticated', 'public.teacher_retention_runs', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon', 'public.teacher_retention_runs', 'SELECT, INSERT, UPDATE, DELETE') as new_tables_no_client_priv,
  (select count(*) = 12 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('teacher_retention_begin', 'teacher_retention_finish', 'teacher_document_purge_candidates',
                         'teacher_document_purge_confirm', 'teacher_document_purge_verify', 'teacher_cleanup_claim_expired',
                         'teacher_cleanup_queue_pending', 'teacher_cleanup_queue_result', 'teacher_storage_cleanup_enqueue',
                         'teacher_retention_counts', 'teacher_retention_status', 'teacher_document_deletion_sources')
       and p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) as functions_definer_fixed_path,
  (select bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')
                   and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
                   and not has_function_privilege('anon', p.oid, 'EXECUTE'))
     from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('teacher_retention_begin', 'teacher_retention_finish', 'teacher_document_purge_candidates',
                         'teacher_document_purge_confirm', 'teacher_document_purge_verify', 'teacher_cleanup_claim_expired',
                         'teacher_cleanup_queue_pending', 'teacher_cleanup_queue_result', 'teacher_storage_cleanup_enqueue',
                         'teacher_retention_counts', 'teacher_application_discard')) as service_only_functions,
  has_function_privilege('authenticated', 'public.teacher_retention_status()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.teacher_retention_status()', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.teacher_document_deletion_sources(integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.teacher_document_deletion_sources(integer)', 'EXECUTE') as status_admin_rpc_exec,
  not exists (select 1 from pg_publication_tables
               where tablename in ('teacher_retention_runs', 'teacher_storage_cleanup_queue', 'teacher_document_purge_log')) as no_realtime,
  (select p.prosrc like '%teacher_storage_cleanup_queue%' from pg_proc p
     where p.oid = 'public.teacher_application_discard(uuid)'::regprocedure) as discard_enqueues,
  (select p.prosrc not like '%teacher_document_deletion_logs%' from pg_proc p
     where p.oid = 'public.teacher_document_purge_confirm(bigint,text,boolean,text)'::regprocedure) as confirm_leaves_audit_table_alone,
  (select p.prosrc like '%23 hours%' from pg_proc p
     where p.oid = 'public.teacher_cleanup_claim_expired(integer)'::regprocedure) as upload_grace_23h;

-- B-2. 기존 데이터 불변 (Part 0-6 과 동일해야 함. 새 테이블 건수는 모두 0)
select
  (select count(*) from public.teacher_verification_requests) as requests_total,
  (select count(*) from public.teacher_verification_requests where status = 'pending') as requests_pending,
  (select count(*) from public.teacher_documents) as documents_total,
  (select count(*) from public.teacher_documents where deleted_at is null) as documents_active,
  (select count(*) from public.teacher_documents d join public.teacher_verification_requests r on r.id = d.request_id
     where d.deleted_at is null and r.status = 'pending') as docs_pending_active,
  (select count(*) from public.teacher_application_uploads) as uploads_total,
  (select count(*) from public.teacher_retention_runs) as runs_total,
  (select count(*) from public.teacher_storage_cleanup_queue) as queue_total,
  (select count(*) from public.teacher_document_purge_log) as purge_log_total;

-- B-3. 다른 관리자 RPC 권한 무변경 (STEP 53-2A 이후 상태와 동일해야 함)
select
  has_function_privilege('authenticated', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as review_rpc_authenticated_exec,
  has_function_privilege('anon', 'public.review_teacher_request(uuid,text)', 'EXECUTE') as review_rpc_anon_exec;

-- B-4. 동작 시험 (운영자가 직접. 이 파일은 실행하지 않음. 서버 배포·환경 변수 설정 후)
--   * 관리자 로그인 상태에서 /admin/verifications 의 '서류 자동 삭제 상태' 가 숫자를 표시하는지 (비관리자는 화면이 열리지 않음)
--   * mode=dry-run 호출 결과의 purge_waiting 이 0-6 의 docs_reviewed_active 와 같은지 -> 첫 execute 의 삭제 범위
--   * 첫 execute 는 삭제 대상이 적은 시점(또는 대상 수를 확인한 뒤)에 한 번 실행하고 purge_log·deleted_at·Storage 객체 부재를 확인
--   * 삭제 실패 재처리: 일부러 실패시키지 말고, 실패가 관측되면 queue_failed/purge_failed 와 재처리 버튼으로 확인


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리. 신청·서류·회원 행과 Storage 파일은 건드리지 않음)
-- =====================================================================
-- begin;
-- -- 1) discard 를 Part 0-3 에서 보관한 원래 정의로 복원 (아래는 step53-teacher-required-documents.sql 의 원본)
-- create or replace function public.teacher_application_discard(p_user_id uuid)
-- returns table (object_path text) language plpgsql security definer set search_path = '' as $fn$
-- begin
--   if auth.uid() is not null then raise exception 'step53_docs: service role only' using errcode = '42501'; end if;
--   if p_user_id is null then raise exception 'step53_docs: user required' using errcode = '22023'; end if;
--   return query
--     with d as (delete from public.teacher_application_uploads u where u.user_id = p_user_id and u.consumed_at is null returning u.storage_path)
--     select d.storage_path from d;
-- end
-- $fn$;
-- -- 2) 새 함수 제거
-- drop function if exists public.teacher_document_deletion_sources(integer);
-- drop function if exists public.teacher_retention_status();
-- drop function if exists public.teacher_retention_counts();
-- drop function if exists public.teacher_storage_cleanup_enqueue(uuid, text);
-- drop function if exists public.teacher_cleanup_queue_result(bigint, boolean, text);
-- drop function if exists public.teacher_cleanup_queue_pending(integer);
-- drop function if exists public.teacher_cleanup_claim_expired(integer);
-- drop function if exists public.teacher_document_purge_verify(text);
-- drop function if exists public.teacher_document_purge_confirm(bigint, text, boolean, text);
-- drop function if exists public.teacher_document_purge_candidates(integer);
-- drop function if exists public.teacher_retention_finish(bigint, jsonb);
-- drop function if exists public.teacher_retention_begin();
-- -- 3) 새 테이블은 이력 보존을 위해 기본 유지. 대기열에 미삭제 경로가 남아 있지 않은지 확인한 뒤에만 삭제하세요.
-- -- drop table public.teacher_document_purge_log;
-- -- drop table public.teacher_storage_cleanup_queue;
-- -- drop table public.teacher_retention_runs;
-- -- 서버 쪽은 TEACHER_DOC_RETENTION_EXECUTE 를 제거(또는 'yes' 가 아닌 값)하고 스케줄러를 중지하면 자동 삭제가 멈춥니다.
-- commit;
