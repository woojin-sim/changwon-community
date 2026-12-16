-- STEP 53 반려 사유 안내 + 반려 후 재신청 허용 (SQL 적용안, 실DB 미적용)
--
-- 현재 한계(코드·SQL 원문으로 확인한 범위)
--   * teacher_verification_requests 에는 반려 사유 열이 없고 review_teacher_request(uuid,text)도 사유를 받지 않는다.
--   * submit_teacher_verification / teacher_application_stage 는 회원에게 신청 행이 하나라도 있으면(반려 포함)
--     teacher_doc:request_exists 로 거절한다. 업로드 API 도 같은 이유로 409 를 낸다 → 반려 회원은 재신청할 수 없다.
--   * review_teacher_request 의 SQL 원문은 저장소에 없다. 이 파일은 그 함수를 변경하지 않는다(권한·본인 심사 차단 트리거 유지).
--
-- 변경 내용
--   1) 반려 사유: 별도 비공개 테이블 public.teacher_rejection_reasons (RLS 켬·정책 0·직접 권한 0, Realtime 미등록).
--      사유는 사전 정의 코드 5종만 저장한다(자유 입력 없음). 신청 행 삭제 시 함께 삭제된다(ON DELETE CASCADE).
--      - admin_set_rejection_reason(uuid, text): 관리자만. 반려(status='rejected')된 타인 신청에만 기록·수정 가능. 본인 신청 불가.
--      - admin_rejection_reasons(uuid[]): 관리자만 읽기.
--      - my_rejection_reason(): 호출자 본인의 '가장 최근 신청'이 반려일 때 그 사유 코드만 반환.
--      신청자·관리자 외에는 열람할 수 없다(테이블 직접 접근 불가, 함수는 auth.uid() 로만 판정).
--   2) 재신청: teacher_application_stage / submit_teacher_verification 의 "신청 행이 있으면 거절" 조건을
--      "심사 대기·승인 등 반려가 아닌 신청이 있으면 거절"로 좁힌다. 반려 이력 행은 삭제·수정하지 않고 보존하며
--      새 신청은 새 행(새 request_id)으로 추가된다. 이전 서류·업로드 기록과 request_id/storage_path 가 겹치지 않는다.
--      본인 승인 상태(profiles.verification_status='approved') 거절, 서류 존재·소유·동의 검증, 직접 INSERT 차단은 그대로다.
--   * 위 두 함수는 create or replace 이므로 기존 EXECUTE 권한이 유지되지만, 같은 권한을 다시 명시한다.
--   3) 인덱스 교체(실DB Part 0 에서 확인된 구조): teacher_verification_requests 에는 user_id 단독 UNIQUE 인덱스
--      teacher_verification_user_unique 가 있어 반려 뒤 새 행을 넣을 수 없다. Part A 가 이 인덱스가 예상 정의 그대로이고
--      제약·FK 와 무관할 때만, 같은 트랜잭션에서 부분 UNIQUE 인덱스 teacher_verification_user_active_unique
--      (user_id) WHERE status IN ('pending','approved') 를 먼저 만든 뒤 옛 인덱스를 제거한다.
--      → 회원당 pending/approved 는 합쳐서 최대 1건, rejected 이력은 여러 건 보존. PK(id)·FK·midhigh_no_self_review 트리거·행 데이터는 그대로.
--   4) 재신청 판정(stage/submit 공통): 기존 신청 행이 있는 회원은 pending/approved 가 하나라도 있으면 request_exists 로 거절하고,
--      최신 신청 상태와 profiles.verification_status 가 둘 다 'rejected' 가 아니면 reapply_not_allowed 로 거절한다.
--      동일 회원의 동시 재신청은 기존 advisory lock 과 새 부분 UNIQUE 인덱스(두 번째 INSERT 는 23505)가 차단한다.
-- 기존 데이터(신청·서류·회원 상태)는 변경하지 않는다. 이미 반려된 신청의 사유는 관리자 화면에서 사후 기록할 수 있다.

-- =====================================================================================
-- Part 0. 읽기 전용 사전 점검 (Supabase SQL Editor 에서 먼저 실행, 결과를 확인)
-- =====================================================================================

-- 0-1. 필요한 객체가 있고 새 객체는 아직 없는가 (기대: 전부 true)
select
  to_regclass('public.teacher_verification_requests') is not null                           as requests_exists,
  to_regclass('public.midhigh_admins') is not null                                          as admins_exists,
  to_regclass('public.teacher_rejection_reasons') is null                                   as new_table_absent,
  to_regprocedure('public.admin_set_rejection_reason(uuid,text)') is null                   as new_admin_set_absent,
  to_regprocedure('public.admin_rejection_reasons(uuid[])') is null                         as new_admin_list_absent,
  to_regprocedure('public.my_rejection_reason()') is null                                   as new_my_reason_absent,
  to_regprocedure('public.submit_teacher_verification(uuid,text)') is not null              as submit_exists,
  to_regprocedure('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)') is not null as stage_exists,
  (select count(*) = 4 from information_schema.columns
    where table_schema = 'public' and table_name = 'teacher_verification_requests'
      and column_name in ('id', 'user_id', 'status', 'created_at'))                         as requests_cols_ok;

-- 0-2. teacher_verification_requests 의 UNIQUE/PK 인덱스 (핵심 점검)
--   기대(Part A 적용 전): id PK 와 teacher_verification_user_unique(user_id 단독 UNIQUE, blocks_reapply=true)가 있다.
--   Part A 는 이 인덱스를 부분 UNIQUE 로 교체한다. 정의가 다르면 Part A 가 중단된다.
select
  i.indexrelid::regclass                                  as index_name,
  i.indisunique                                           as is_unique,
  i.indpred is not null                                   as is_partial,
  pg_get_indexdef(i.indexrelid)                           as definition,
  (i.indisunique and i.indpred is null and i.indnkeyatts = 1
     and i.indkey[0] = (select a.attnum from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'user_id')) as blocks_reapply
from pg_index i
where i.indrelid = 'public.teacher_verification_requests'::regclass
order by 1;

-- 0-2b. 교체 대상 인덱스의 정의·소유 관계 (기대: 전부 true. 하나라도 false 이면 Part A 가 중단된다)
select
  (select pg_get_indexdef(c.oid) from pg_class c
    where c.relname = 'teacher_verification_user_unique' and c.relnamespace = 'public'::regnamespace)
    = 'CREATE UNIQUE INDEX teacher_verification_user_unique ON public.teacher_verification_requests USING btree (user_id)' as old_index_definition_ok,
  -- pg_constraint.conindid: UNIQUE/PK 제약의 인덱스 또는 FK 가 참조하는 인덱스 (confindid 컬럼은 존재하지 않음)
  not exists (select 1 from pg_constraint k
               where k.conindid = 'public.teacher_verification_user_unique'::regclass)  as old_index_not_constraint_or_fk_linked,
  to_regclass('public.teacher_verification_user_active_unique') is null                   as new_index_absent,
  exists (select 1 from pg_trigger t
           where t.tgrelid = 'public.teacher_verification_requests'::regclass
             and t.tgname = 'midhigh_no_self_review' and not t.tgisinternal)              as self_review_trigger_present;

-- 0-3. UNIQUE 제약(이름 확인용)과 신청 행을 참조하는 FK (참고)
select conrelid::regclass as table_name, conname, contype, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.teacher_verification_requests'::regclass
   or confrelid = 'public.teacher_verification_requests'::regclass
order by 1, 2;

-- 0-4. 현재 상태 분포 (참고: 회원당 신청 1행이 현재 전제. multi_row_users 기대값 0)
select
  count(*)                                                       as requests_total,
  count(*) filter (where status = 'pending')                     as pending,
  count(*) filter (where status = 'approved')                    as approved,
  count(*) filter (where status = 'rejected')                    as rejected,
  count(*) filter (where status not in ('pending', 'approved', 'rejected')) as other_status,
  (select count(*) from (select user_id from public.teacher_verification_requests group by user_id having count(*) > 1) m) as multi_row_users
from public.teacher_verification_requests;

-- 0-5. 두 함수의 현재 정의가 이 파일이 바꾸려는 조건을 그대로 포함하는가 (기대: 둘 다 true)
select
  strpos(pg_get_functiondef('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)'::regprocedure),
    'if exists (select 1 from public.teacher_verification_requests r where r.user_id = p_user_id) then') > 0 as stage_has_old_clause,
  strpos(pg_get_functiondef('public.submit_teacher_verification(uuid,text)'::regprocedure),
    'if exists (select 1 from public.teacher_verification_requests r where r.user_id = v_uid) then') > 0     as submit_has_old_clause;

-- 0-6. teacher_verification_requests 의 사용자 정의 트리거 (참고: 본인 심사 차단 트리거 등. 이 파일은 건드리지 않음)
select tgname, pg_get_triggerdef(oid) as definition
from pg_trigger
where tgrelid = 'public.teacher_verification_requests'::regclass and not tgisinternal;

-- 0-7. review_teacher_request 의 현재 정의 (참고: 반려 시 requests.status / profiles 변경 여부 확인용. 변경하지 않음)
select pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.oid = 'public.review_teacher_request(uuid,text)'::regprocedure;

-- =====================================================================================
-- Part A. 적용 (단일 트랜잭션, BEGIN~COMMIT 한 번에 실행). 0-1~0-5 를 확인한 뒤에만 진행한다.
-- =====================================================================================

begin;

set local step53_reapply.confirm = 'NOT_CONFIRMED';  -- 적용할 때만 'REJECTION_REAPPLY_REVIEWED' 로 바꾸고, 적용 후 저장소 원본은 되돌린다.

do $gate$
begin
  if current_setting('step53_reapply.confirm', true) is distinct from 'REJECTION_REAPPLY_REVIEWED' then
    raise exception 'step53-reapply gate: set step53_reapply.confirm to REJECTION_REAPPLY_REVIEWED after reviewing Part 0';
  end if;
  if to_regclass('public.teacher_verification_requests') is null or to_regclass('public.midhigh_admins') is null then
    raise exception 'step53-reapply gate: required table missing';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'teacher_verification_requests'
         and column_name in ('id', 'user_id', 'status', 'created_at')) <> 4
     or (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'midhigh_admins' and column_name = 'user_id') <> 1 then
    raise exception 'step53-reapply gate: required column missing';
  end if;
  if to_regclass('public.teacher_rejection_reasons') is not null
     or to_regprocedure('public.admin_set_rejection_reason(uuid,text)') is not null
     or to_regprocedure('public.admin_rejection_reasons(uuid[])') is not null
     or to_regprocedure('public.my_rejection_reason()') is not null then
    raise exception 'step53-reapply gate: new objects already exist';
  end if;
  -- 신청 행 id 는 FK 대상이어야 하므로 PK/UNIQUE 가 있어야 한다.
  if not exists (
    select 1 from pg_index i
     where i.indrelid = 'public.teacher_verification_requests'::regclass and i.indisunique and i.indpred is null
       and i.indnkeyatts = 1
       and i.indkey[0] = (select a.attnum from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'id')
  ) then
    raise exception 'step53-reapply gate: teacher_verification_requests.id has no unique index';
  end if;
  -- 교체 대상 인덱스는 예상 정의 그대로이고 제약·FK 와 무관해야 한다. 다르면 임의로 바꾸지 않고 중단한다.
  if (select pg_get_indexdef(c.oid) from pg_class c
       where c.relname = 'teacher_verification_user_unique' and c.relnamespace = 'public'::regnamespace)
       is distinct from 'CREATE UNIQUE INDEX teacher_verification_user_unique ON public.teacher_verification_requests USING btree (user_id)' then
    raise exception 'step53-reapply gate: teacher_verification_user_unique is missing or its definition differs from the expected one';
  end if;
  if not exists (
    select 1 from pg_index i
     where i.indexrelid = 'public.teacher_verification_user_unique'::regclass
       and i.indrelid = 'public.teacher_verification_requests'::regclass
       and i.indisunique and i.indpred is null and i.indisvalid
  ) then
    raise exception 'step53-reapply gate: teacher_verification_user_unique does not belong to teacher_verification_requests as a plain valid unique index';
  end if;
  if exists (select 1 from pg_constraint k where k.conindid = 'public.teacher_verification_user_unique'::regclass) then
    raise exception 'step53-reapply gate: teacher_verification_user_unique is backed by or referenced from a constraint - decide manually';
  end if;
  if to_regclass('public.teacher_verification_user_active_unique') is not null then
    raise exception 'step53-reapply gate: new index already exists';
  end if;
  -- 다른 user_id 단독 UNIQUE 가 더 있으면 재신청이 계속 막히므로 중단한다.
  if (select count(*) from pg_index i
       where i.indrelid = 'public.teacher_verification_requests'::regclass and i.indisunique and i.indpred is null
         and i.indnkeyatts = 1
         and i.indkey[0] = (select a.attnum from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'user_id')) <> 1 then
    raise exception 'step53-reapply gate: unexpected additional user_id-only unique index';
  end if;
  -- 본인 심사 방지 트리거는 유지되어야 한다(이 파일은 건드리지 않는다).
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.teacher_verification_requests'::regclass
                    and t.tgname = 'midhigh_no_self_review' and not t.tgisinternal) then
    raise exception 'step53-reapply gate: midhigh_no_self_review trigger not found';
  end if;
  -- 새 부분 UNIQUE 는 pending/approved 만 보호하므로 그 밖의 상태값·NULL 이 있으면 중단한다. 기존 행이 새 인덱스에 이미 위반되면 안 된다.
  if exists (select 1 from public.teacher_verification_requests r where r.status is null or r.status not in ('pending', 'approved', 'rejected')) then
    raise exception 'step53-reapply gate: unexpected request status value (null or outside pending/approved/rejected)';
  end if;
  if exists (select 1 from public.teacher_verification_requests r where r.status in ('pending', 'approved')
              group by r.user_id having count(*) > 1) then
    raise exception 'step53-reapply gate: a member already has more than one pending/approved request';
  end if;
  if strpos(pg_get_functiondef('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)'::regprocedure),
       'if exists (select 1 from public.teacher_verification_requests r where r.user_id = p_user_id) then') = 0
     or strpos(pg_get_functiondef('public.submit_teacher_verification(uuid,text)'::regprocedure),
       'if exists (select 1 from public.teacher_verification_requests r where r.user_id = v_uid) then') = 0 then
    raise exception 'step53-reapply gate: stage/submit definition differs from the expected original';
  end if;
end
$gate$;

-- A-0. 기존 데이터 지문 기록(같은 트랜잭션의 마지막 사후 확인에서 비교) + 인덱스 교체
--   새 부분 UNIQUE 인덱스를 먼저 만든 뒤 옛 인덱스를 제거하므로 어느 시점에도 '무제한 중복 허용' 상태가 없다.
--   테이블 행·PK·FK·트리거는 변경하지 않는다. 소규모 테이블이므로 일반(비 CONCURRENTLY) 생성이며 짧은 잠금만 쓴다.
select
  set_config('step53_reapply.before_requests',
    md5(coalesce(string_agg(r.id::text || ':' || r.user_id::text || ':' || r.status::text || ':' || r.created_at::text, ',' order by r.id), '')), true)
from public.teacher_verification_requests r;

select
  set_config('step53_reapply.before_profiles',
    md5(coalesce(string_agg(p.id::text || ':' || coalesce(p.verification_status::text, ''), ',' order by p.id), '')), true)
from public.profiles p;

create unique index teacher_verification_user_active_unique
  on public.teacher_verification_requests (user_id)
  where status in ('pending', 'approved');

drop index public.teacher_verification_user_unique;

-- A-1. 반려 사유 (비공개: RLS 켬, 정책·직접 권한 없음)
create table public.teacher_rejection_reasons (
  request_id  uuid primary key references public.teacher_verification_requests (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  reason_code text not null,
  recorded_by uuid references auth.users (id) on delete set null,
  recorded_at timestamptz not null default now(),
  constraint teacher_rejection_reasons_code_chk
    check (reason_code in ('unreadable', 'incomplete', 'mismatch', 'not_eligible', 'other'))
);

alter table public.teacher_rejection_reasons enable row level security;
revoke all on table public.teacher_rejection_reasons from public, anon, authenticated;

-- A-2. 관리자: 반려된 타인 신청의 사유 기록·수정
create function public.admin_set_rejection_reason(p_request_id uuid, p_reason_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_status text;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'step53_reject: admin only' using errcode = '42501';
  end if;
  if p_request_id is null
     or p_reason_code is null
     or p_reason_code not in ('unreadable', 'incomplete', 'mismatch', 'not_eligible', 'other') then
    raise exception 'step53_reject: invalid input' using errcode = '22023';
  end if;

  select r.user_id, r.status into v_owner, v_status
  from public.teacher_verification_requests r
  where r.id = p_request_id;
  if not found then
    raise exception 'step53_reject: request not found' using errcode = 'P0002';
  end if;
  if v_owner = v_uid then
    raise exception 'step53_reject: own request' using errcode = '42501';
  end if;
  if v_status is distinct from 'rejected' then
    raise exception 'step53_reject: request is not rejected' using errcode = '22023';
  end if;

  insert into public.teacher_rejection_reasons (request_id, user_id, reason_code, recorded_by)
  values (p_request_id, v_owner, p_reason_code, v_uid)
  on conflict (request_id) do update
    set reason_code = excluded.reason_code,
        recorded_by = excluded.recorded_by,
        recorded_at = now();
end
$fn$;

-- A-3. 관리자: 신청별 기록된 사유 읽기
create function public.admin_rejection_reasons(p_request_ids uuid[])
returns table (request_id uuid, reason_code text)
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
    raise exception 'step53_reject: admin only' using errcode = '42501';
  end if;
  if p_request_ids is null then
    return;
  end if;
  if cardinality(p_request_ids) > 200 then
    raise exception 'step53_reject: too many ids' using errcode = '22023';
  end if;

  return query
    select t.request_id, t.reason_code
      from public.teacher_rejection_reasons t
     where t.request_id = any (p_request_ids)
     limit 200;
end
$fn$;

-- A-4. 회원: 본인의 가장 최근 신청이 반려일 때 그 사유 코드만 조회
create function public.my_rejection_reason()
returns table (reason_code text, recorded_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'step53_reject: login required' using errcode = '42501';
  end if;

  return query
    select t.reason_code, t.recorded_at
      from (
        select r.id, r.status
          from public.teacher_verification_requests r
         where r.user_id = v_uid
         order by r.created_at desc, r.id desc
         limit 1
      ) l
      join public.teacher_rejection_reasons t on t.request_id = l.id and t.user_id = v_uid
     where l.status = 'rejected';
end
$fn$;

-- A-5. 재신청 허용: 반려 회원(프로필·최신 신청 모두 rejected)만 새 신청을 허용하고, pending/approved 가 있으면 거절한다. 반려 행은 그대로 보존된다.
create or replace function public.teacher_application_stage(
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
    if exists (select 1 from public.teacher_verification_requests r
                where r.user_id = p_user_id and r.status in ('pending', 'approved')) then
      raise exception 'teacher_doc:request_exists' using errcode = 'P0001';
    end if;
    -- 재신청은 프로필과 최신 신청이 모두 반려일 때만 허용한다(상태 불일치는 거절).
    if coalesce(v_status, '') <> 'rejected'
       or (select r.status from public.teacher_verification_requests r
            where r.user_id = p_user_id order by r.created_at desc, r.id desc limit 1) is distinct from 'rejected' then
      raise exception 'teacher_doc:reapply_not_allowed' using errcode = 'P0001';
    end if;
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

create or replace function public.submit_teacher_verification(p_upload_id uuid, p_consent_version text)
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
    if exists (select 1 from public.teacher_verification_requests r
                where r.user_id = v_uid and r.status in ('pending', 'approved')) then
      raise exception 'teacher_doc:request_exists' using errcode = '23505';
    end if;
    -- 재신청은 프로필과 최신 신청이 모두 반려일 때만 허용한다(상태 불일치는 거절).
    if coalesce(v_status, '') <> 'rejected'
       or (select r.status from public.teacher_verification_requests r
            where r.user_id = v_uid order by r.created_at desc, r.id desc limit 1) is distinct from 'rejected' then
      raise exception 'teacher_doc:reapply_not_allowed' using errcode = 'P0001';
    end if;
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

-- A-6. 실행 권한
revoke all on function public.admin_set_rejection_reason(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_rejection_reasons(uuid[]) from public, anon, authenticated;
revoke all on function public.my_rejection_reason() from public, anon, authenticated;
grant execute on function public.admin_set_rejection_reason(uuid, text) to authenticated;
grant execute on function public.admin_rejection_reasons(uuid[]) to authenticated;
grant execute on function public.my_rejection_reason() to authenticated;

revoke all on function public.teacher_application_stage(uuid, uuid, uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.submit_teacher_verification(uuid, text) from public, anon;
grant execute on function public.teacher_application_stage(uuid, uuid, uuid, text, text, bigint) to service_role;
grant execute on function public.submit_teacher_verification(uuid, text) to authenticated;

-- A-7. 사후 확인 (실패 시 전체 롤백)
do $post$
begin
  if has_table_privilege('authenticated', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE, DELETE')
     or has_table_privilege('anon', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE, DELETE')
     or has_any_column_privilege('authenticated', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE')
     or has_any_column_privilege('anon', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE') then
    raise exception 'step53_reapply abort: reasons table is reachable by clients - rolled back';
  end if;
  if has_function_privilege('anon', 'public.my_rejection_reason()', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_set_rejection_reason(uuid,text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_rejection_reasons(uuid[])', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)', 'EXECUTE')
     or has_function_privilege('anon', 'public.submit_teacher_verification(uuid,text)', 'EXECUTE') then
    raise exception 'step53_reapply abort: unexpected function EXECUTE grant - rolled back';
  end if;
  if has_table_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT')
     or has_any_column_privilege('authenticated', 'public.teacher_verification_requests', 'INSERT') then
    raise exception 'step53_reapply abort: direct INSERT on teacher_verification_requests is possible - rolled back';
  end if;

  -- 인덱스 교체 결과: 새 부분 UNIQUE 만 남고 옛 인덱스는 없으며, PK·본인 심사 방지 트리거는 그대로여야 한다.
  if to_regclass('public.teacher_verification_user_unique') is not null then
    raise exception 'step53_reapply abort: old user_id unique index still exists - rolled back';
  end if;
  if not exists (
    select 1 from pg_index i
     where i.indexrelid = 'public.teacher_verification_user_active_unique'::regclass
       and i.indrelid = 'public.teacher_verification_requests'::regclass
       and i.indisunique and i.indisvalid and i.indnkeyatts = 1 and i.indpred is not null
       and i.indkey[0] = (select a.attnum from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'user_id')
       and pg_get_expr(i.indpred, i.indrelid) like '%pending%'
       and pg_get_expr(i.indpred, i.indrelid) like '%approved%'
       and pg_get_expr(i.indpred, i.indrelid) not like '%rejected%'
  ) then
    raise exception 'step53_reapply abort: new partial unique index has an unexpected definition - rolled back';
  end if;
  if not exists (select 1 from pg_constraint k where k.conrelid = 'public.teacher_verification_requests'::regclass and k.contype = 'p')
     or not exists (select 1 from pg_trigger t
                     where t.tgrelid = 'public.teacher_verification_requests'::regclass
                       and t.tgname = 'midhigh_no_self_review' and not t.tgisinternal) then
    raise exception 'step53_reapply abort: primary key or midhigh_no_self_review trigger missing - rolled back';
  end if;

  -- 기존 신청·프로필 데이터가 한 줄도 바뀌지 않았는지 A-0 지문과 비교한다.
  if (select md5(coalesce(string_agg(r.id::text || ':' || r.user_id::text || ':' || r.status::text || ':' || r.created_at::text, ',' order by r.id), ''))
        from public.teacher_verification_requests r) is distinct from current_setting('step53_reapply.before_requests', true) then
    raise exception 'step53_reapply abort: teacher_verification_requests data changed - rolled back';
  end if;
  if (select md5(coalesce(string_agg(p.id::text || ':' || coalesce(p.verification_status::text, ''), ',' order by p.id), ''))
        from public.profiles p) is distinct from current_setting('step53_reapply.before_profiles', true) then
    raise exception 'step53_reapply abort: profiles verification data changed - rolled back';
  end if;
end
$post$;

commit;

-- =====================================================================================
-- Part B. 읽기 전용 사후 검증 (기대: 전부 true)
-- =====================================================================================

-- B-1. 반려 사유 테이블: RLS 켬, 정책 0, 클라이언트 직접 권한 0, Realtime 미등록
select
  (select c.relrowsecurity from pg_class c where c.oid = 'public.teacher_rejection_reasons'::regclass) as rls_on,
  (select count(*) = 0 from pg_policies where schemaname = 'public' and tablename = 'teacher_rejection_reasons') as no_policies,
  not has_table_privilege('authenticated', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon', 'public.teacher_rejection_reasons', 'SELECT, INSERT, UPDATE, DELETE') as no_client_privilege,
  (select count(*) = 0 from pg_publication_tables
    where schemaname = 'public' and tablename = 'teacher_rejection_reasons') as not_in_realtime;

-- B-2. 함수: SECURITY DEFINER·search_path 고정·EXECUTE 범위 (기대: 각 행 전부 true)
select
  p.proname,
  p.prosecdef                                                   as security_definer,
  exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c = 'search_path=""') as search_path_fixed,
  case p.proname
    when 'teacher_application_stage' then has_function_privilege('service_role', p.oid, 'EXECUTE')
                                          and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
    else has_function_privilege('authenticated', p.oid, 'EXECUTE')
  end                                                           as expected_authenticated_or_service_exec,
  not has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_blocked
from pg_proc p
where p.oid in (
  'public.admin_set_rejection_reason(uuid,text)'::regprocedure,
  'public.admin_rejection_reasons(uuid[])'::regprocedure,
  'public.my_rejection_reason()'::regprocedure,
  'public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)'::regprocedure,
  'public.submit_teacher_verification(uuid,text)'::regprocedure
)
order by 1;

-- B-3. 재신청 조건·새 인덱스 구조·기존 데이터 불변 (기대: 아래 boolean 전부 true)
--   requests_total 등 건수는 Part 0-4 결과와 같아야 한다(Part A 직후 신청·회원 행은 변하지 않는다). reasons_total 은 0 에서 시작.
select
  strpos(pg_get_functiondef('public.submit_teacher_verification(uuid,text)'::regprocedure), 'reapply_not_allowed') > 0 as submit_checks_reapply,
  strpos(pg_get_functiondef('public.teacher_application_stage(uuid,uuid,uuid,text,text,bigint)'::regprocedure), 'reapply_not_allowed') > 0 as stage_checks_reapply,
  to_regclass('public.teacher_verification_user_unique') is null as old_index_removed,
  exists (
    select 1 from pg_index i
     where i.indexrelid = 'public.teacher_verification_user_active_unique'::regclass
       and i.indrelid = 'public.teacher_verification_requests'::regclass
       and i.indisunique and i.indisvalid and i.indnkeyatts = 1 and i.indpred is not null
       and i.indkey[0] = (select a.attnum from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'user_id')
       and pg_get_expr(i.indpred, i.indrelid) like '%pending%'
       and pg_get_expr(i.indpred, i.indrelid) like '%approved%'
       and pg_get_expr(i.indpred, i.indrelid) not like '%rejected%'
  ) as new_partial_unique_ok,
  exists (select 1 from pg_constraint k where k.conrelid = 'public.teacher_verification_requests'::regclass and k.contype = 'p') as pk_present,
  exists (select 1 from pg_trigger t
           where t.tgrelid = 'public.teacher_verification_requests'::regclass
             and t.tgname = 'midhigh_no_self_review' and not t.tgisinternal) as self_review_trigger_present,
  (select count(*) from public.teacher_verification_requests) as requests_total,
  (select count(*) from public.teacher_verification_requests where status = 'pending') as pending,
  (select count(*) from public.teacher_verification_requests where status = 'approved') as approved,
  (select count(*) from public.teacher_verification_requests where status = 'rejected') as rejected,
  (select count(*) from public.teacher_rejection_reasons) as reasons_total;

-- 기능 시험은 README 의 '반려·재신청 실사용 시험' 순서(운영자가 통제하는 동의 계정)로 진행한다.

-- =====================================================================================
-- Part C. 수동 롤백 (주석 처리됨 — 필요할 때만 주석을 풀고 실행)
--   ⚠ 경고: 옛 user_id 단독 UNIQUE 인덱스는 '회원당 신청 행 1개'만 허용한다. 재신청이 한 번이라도 발생해
--     같은 회원의 행이 2개 이상이면 옛 인덱스를 복원할 수 없다(아래 방어 블록이 중단시킨다).
--     이 경우 이력을 임의로 삭제하지 말고 운영자가 먼저 보존·정리 방법을 결정한다.
--   * 반려 사유 기록은 삭제된다(신청·서류·회원 상태는 영향 없음).
--   * stage/submit 은 step53-teacher-required-documents.sql 의 A-5, A-6 `create function` 본문을
--     `create or replace function` 으로 다시 실행해 원래 조건으로 되돌린다(재신청이 다시 막힘).
--   * 권장 순서: ① stage/submit 원본 복원(새 재신청 차단) ② 아래 블록 실행(방어 확인 → 옛 인덱스 복원 → 새 인덱스 제거).
-- =====================================================================================
-- begin;
-- do $rb$
-- begin
--   if exists (select 1 from public.teacher_verification_requests group by user_id having count(*) > 1) then
--     raise exception 'rollback blocked: a member has more than one request row (re-application history). Decide manually; do not delete history';
--   end if;
-- end
-- $rb$;
-- create unique index teacher_verification_user_unique on public.teacher_verification_requests (user_id);
-- drop index if exists public.teacher_verification_user_active_unique;
-- drop function if exists public.my_rejection_reason();
-- drop function if exists public.admin_rejection_reasons(uuid[]);
-- drop function if exists public.admin_set_rejection_reason(uuid, text);
-- drop table if exists public.teacher_rejection_reasons;
-- commit;
