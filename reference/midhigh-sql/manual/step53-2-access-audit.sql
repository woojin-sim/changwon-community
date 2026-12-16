-- =====================================================================
-- MIDHIGH STEP 53-2 - 교사 승인 기반 접근 통제 실DB 사전 감사 (읽기 전용)
-- =====================================================================
-- 목적: "승인된 교사만 커뮤니티 콘텐츠를 읽고 쓴다"는 정책을 적용하기 전에
--   저장소에 정의가 없는 객체의 "실제 상태"를 확인합니다.
--   * posts / comments / post_likes / post_like_counts / notifications /
--     profiles / teacher_verification_requests 의 RLS·정책·권한
--   * review_teacher_request, 알림 RPC, 교사 인증·서류 RPC의 실제 정의
--   * profiles.verification_status / teacher_verification_requests.status 의 값 분포와 CHECK
--   * 승인 검증 없이 열려 있는 정책·뷰·SECURITY DEFINER 함수 후보
--
-- 안전 규칙 (이 파일 전체)
--   * select 와 pg_catalog / information_schema / storage 메타 조회만 사용합니다.
--     데이터·구조·권한을 바꾸는 문장과 DO 블록은 한 줄도 없습니다.
--   * 회원 이름·이메일·UUID·닉네임·인증 서류 내용은 출력하지 않습니다.
--     실데이터는 "상태별 건수" 같은 집계로만 조회합니다.
--   * 정책 조건식과 함수 본문은 코드(구조)이며 비밀키를 쓰지 않는 구조입니다.
--     다만 함수 본문에 고정 UUID 등이 들어 있을 수 있으므로 2-1 의 has_uuid_literal
--     열이 true 인 함수는 결과를 공유하기 전에 해당 값을 가려 주세요.
--
-- 실행 방법 (Supabase SQL Editor)
--   * 여러 문장을 한꺼번에 실행하면 마지막 문장의 결과만 표시됩니다.
--     따라서 번호 하나(주석 "-- N-M." 부터 다음 번호 직전까지)만 드래그로 선택한 뒤
--     Run (선택 실행) 하세요.
--   * 번호 순서대로 실행하고, 각 결과를 번호와 함께 복사해서 전달해 주세요.
--     긴 결과(함수 본문)는 셀을 눌러 전체 텍스트를 복사하면 됩니다.
--   * 각 번호에는 "기대"와 "위험 신호"가 적혀 있습니다. 판단은 결과를 받은 뒤 함께 합니다.
--   * 0행이 나오는 번호는 "0행"이라고 번호와 함께 알려 주세요(없다는 것도 정보입니다).
--
-- 구성
--   Part 0. 대상 객체와 RLS            (0-1 ~ 0-3)
--   Part 1. 테이블 권한·정책·트리거·Storage (1-1 ~ 1-9)
--   Part 2. RPC 정의 및 실행 권한      (2-1 ~ 2-7)
--   Part 3. 인증 상태·제약 집계        (3-1 ~ 3-9)
--   Part 4. 결과 해석 가이드           (주석만)
-- =====================================================================


-- =====================================================================
-- Part 0. 대상 객체와 RLS
-- =====================================================================

-- 0-1. 대상 7개 객체의 종류(테이블/뷰)·RLS·정책 수
--   기대: posts, comments, post_likes, notifications, profiles,
--         teacher_verification_requests 는 kind=table, rls_enabled=true, policy_count>=1.
--         post_like_counts 는 이 목록에서 MISSING 일 수 있음(함수일 가능성, 0-2 에서 확인).
--   위험 신호: rls_enabled=false 인 테이블 / rls_enabled=true 인데 policy_count=0 이 아닌 의도치 않은 경우 /
--             kind=view 이면서 reloptions 에 security_invoker=true 가 없는 뷰(소유자 권한으로 RLS 우회 가능).
with targets(name) as (
  values ('posts'), ('comments'), ('post_likes'), ('post_like_counts'),
         ('notifications'), ('profiles'), ('teacher_verification_requests')
)
select
  t.name,
  coalesce(
    case c.relkind
      when 'r' then 'table'
      when 'p' then 'partitioned table'
      when 'v' then 'view'
      when 'm' then 'materialized view'
      when 'f' then 'foreign table'
      else c.relkind::text
    end,
    'MISSING'
  ) as kind,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced,
  pg_get_userbyid(c.relowner) as owner,
  c.reloptions::text as reloptions,
  (select count(*) from pg_policy pol where pol.polrelid = c.oid) as policy_count
from targets t
left join pg_class c
  on c.relname = t.name
 and c.relnamespace = 'public'::regnamespace
 and c.relkind in ('r', 'p', 'v', 'm', 'f')
order by t.name;


-- 0-2. post_like_counts 가 테이블/뷰인지 함수인지 확인
--   기대: STEP 50 기준으로 function(SECURITY DEFINER) 1건. 관계(relation) 행은 없음.
--   위험 신호: 0행(객체 없음) / relation 행이 있는데 RLS·권한이 열려 있음 / function 이 SECURITY INVOKER 가 아님에도 승인 검사 없음.
select 'relation' as found_as,
       c.relname::text as name,
       c.relkind::text as detail
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relname = 'post_like_counts'
union all
select 'function',
       p.oid::regprocedure::text,
       case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname = 'post_like_counts';


-- 0-3. public 스키마 전체 테이블·뷰의 RLS와 anon/authenticated 권한 개요 (공개 객체 점검)
--   기대: 커뮤니티 데이터 테이블은 anon 의 anon_select/insert/update/delete 가 모두 false.
--   위험 신호: anon 에게 SELECT 등이 true / rls_enabled=false 인 테이블 / 뷰인데 security_invoker 미설정.
select
  c.relname as object_name,
  case c.relkind
    when 'r' then 'table'
    when 'p' then 'partitioned table'
    when 'v' then 'view'
    when 'm' then 'materialized view'
    else 'foreign table'
  end as kind,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced,
  coalesce(c.reloptions::text ~ 'security_invoker=(true|on)', false) as view_security_invoker,
  has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
  has_table_privilege('anon', c.oid, 'INSERT') as anon_insert,
  has_table_privilege('anon', c.oid, 'UPDATE') as anon_update,
  has_table_privilege('anon', c.oid, 'DELETE') as anon_delete,
  has_table_privilege('authenticated', c.oid, 'SELECT') as auth_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') as auth_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') as auth_delete
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and not exists (
    select 1 from pg_depend d
    where d.objid = c.oid and d.deptype = 'e'
  )
order by c.relname;


-- =====================================================================
-- Part 1. 테이블 권한·정책·트리거·Storage
-- =====================================================================

-- 1-1. 대상 테이블의 RLS 정책 전체 (이름, cmd, permissive, roles, USING, WITH CHECK)
--   기대: 각 cmd(SELECT/INSERT/UPDATE/DELETE)별 정책이 있고, 현재 상태가 그대로 보임.
--   위험 신호:
--     * open_to_anon=true  : 비로그인(anon/public) 에게도 적용되는 정책
--     * unconditional_guess=true : 조건이 true/없음 -> 로그인(또는 전체) 회원 누구나 허용
--     * mentions_approval=false 인 SELECT/INSERT/UPDATE/DELETE 정책 : 승인 검증이 없음
--     * 같은 cmd 의 PERMISSIVE 정책이 2개 이상 : 하나가 열려 있으면 나머지가 무력화됨
--     * permissive=RESTRICTIVE 정책 : 있으면 별도로 영향 분석 필요
select
  p.tablename,
  p.policyname,
  p.cmd,
  p.permissive,
  p.roles::text as roles,
  p.qual as using_expr,
  p.with_check as with_check_expr,
  (p.roles && array['public', 'anon']::name[]) as open_to_anon,
  case
    when p.cmd = 'INSERT' then coalesce(btrim(p.with_check), 'true') in ('true', '(true)')
    else coalesce(btrim(p.qual), 'true') in ('true', '(true)')
  end as unconditional_guess,
  (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''))
    ~* '(verification_status|midhigh_is_approved|is_approved|approved)' as mentions_approval
from pg_policies p
where p.schemaname = 'public'
  and p.tablename in (
    'posts', 'comments', 'post_likes', 'post_like_counts',
    'notifications', 'profiles', 'teacher_verification_requests'
  )
order by p.tablename, p.cmd, p.policyname;


-- 1-2. 대상 테이블에 대한 anon / authenticated 실제(유효) 권한
--   기대: anon 은 모든 권한 false. authenticated 는 필요한 권한만 true
--         (profiles 의 INSERT/DELETE, teacher_verification_requests 의 UPDATE/DELETE 등은 false 가 자연스러움).
--   위험 신호: anon 에 SELECT 이상이 true / authenticated 에 TRUNCATE·REFERENCES·TRIGGER 가 true.
with targets(name) as (
  values ('posts'), ('comments'), ('post_likes'), ('post_like_counts'),
         ('notifications'), ('profiles'), ('teacher_verification_requests')
),
roles_to_check(role_name) as (
  values ('anon'), ('authenticated')
)
select
  t.name,
  r.role_name,
  has_table_privilege(r.role_name, c.oid, 'SELECT') as can_select,
  has_table_privilege(r.role_name, c.oid, 'INSERT') as can_insert,
  has_table_privilege(r.role_name, c.oid, 'UPDATE') as can_update,
  has_table_privilege(r.role_name, c.oid, 'DELETE') as can_delete,
  has_table_privilege(r.role_name, c.oid, 'TRUNCATE') as can_truncate,
  has_table_privilege(r.role_name, c.oid, 'REFERENCES') as can_references,
  has_table_privilege(r.role_name, c.oid, 'TRIGGER') as can_trigger
from targets t
cross join roles_to_check r
left join pg_class c
  on c.relname = t.name
 and c.relnamespace = 'public'::regnamespace
 and c.relkind in ('r', 'p', 'v', 'm', 'f')
order by t.name, r.role_name;


-- 1-3. 대상 테이블의 원본 ACL (PUBLIC 부여 여부 포함)
--   기대: PUBLIC 행이 없음. anon 행이 없음. authenticated/service_role 만 필요한 권한.
--   위험 신호: grantee=PUBLIC 또는 anon 행이 존재.
select
  c.relname as table_name,
  case a.grantee when 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as grantee,
  string_agg(a.privilege_type, ', ' order by a.privilege_type) as privileges
from pg_class c
cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
where c.relnamespace = 'public'::regnamespace
  and c.relname in (
    'posts', 'comments', 'post_likes', 'post_like_counts',
    'notifications', 'profiles', 'teacher_verification_requests'
  )
  and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role'))
group by c.relname, a.grantee
order by c.relname, grantee;


-- 1-4. 대상 테이블의 컬럼 단위 권한 (테이블 권한과 별도로 부여된 경우)
--   기대: 0행(컬럼 단위 부여 없음) 또는 의도된 컬럼만.
--   위험 신호: profiles.verification_status, teacher_verification_requests.status 에
--             authenticated/anon/PUBLIC 의 UPDATE 또는 INSERT 가 있음(스스로 승인 상태를 바꿀 수 있음).
select
  c.relname as table_name,
  a.attname as column_name,
  case x.grantee when 0 then 'PUBLIC' else pg_get_userbyid(x.grantee) end as grantee,
  string_agg(x.privilege_type, ', ' order by x.privilege_type) as privileges
from pg_class c
join pg_attribute a
  on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null
cross join lateral aclexplode(a.attacl) x
where c.relnamespace = 'public'::regnamespace
  and c.relname in (
    'posts', 'comments', 'post_likes', 'post_like_counts',
    'notifications', 'profiles', 'teacher_verification_requests'
  )
  and (x.grantee = 0 or pg_get_userbyid(x.grantee) in ('anon', 'authenticated', 'service_role'))
group by c.relname, a.attname, x.grantee
order by c.relname, a.attname, grantee;


-- 1-5. 승인 상태 컬럼에 대한 실제 쓰기 권한 (권한 상승 가능성)
--   기대: 모든 값이 false.
--   위험 신호: 하나라도 true 이면 회원이 자기 승인 상태·요청 상태를 직접 바꿀 수 있음(최우선 보고).
select
  'profiles.verification_status' as target_column,
  r.role_name,
  has_column_privilege(r.role_name, 'public.profiles', 'verification_status', 'INSERT') as can_insert,
  has_column_privilege(r.role_name, 'public.profiles', 'verification_status', 'UPDATE') as can_update
from (values ('anon'), ('authenticated')) r(role_name)
union all
select
  'teacher_verification_requests.status',
  r.role_name,
  has_column_privilege(r.role_name, 'public.teacher_verification_requests', 'status', 'INSERT'),
  has_column_privilege(r.role_name, 'public.teacher_verification_requests', 'status', 'UPDATE')
from (values ('anon'), ('authenticated')) r(role_name)
order by 1, 2;


-- 1-6. public 스키마 전체 정책 중 "승인 검증 문구가 없는" 정책 목록 (승인 우회 후보 스캔)
--   기대: 본인 소유 행만 다루는 정책(auth.uid() = ...)이나 의도된 공개 정책만 남음.
--   위험 신호: open_to_anon=true / unconditional_guess=true / 커뮤니티 콘텐츠 테이블의 mentions_approval=false SELECT·INSERT 정책.
--   (조건식은 앞 300자만 표시합니다. 전체가 필요하면 1-1 의 테이블 이름을 바꿔 조회하세요.)
select
  p.tablename,
  p.policyname,
  p.cmd,
  p.permissive,
  p.roles::text as roles,
  left(p.qual, 300) as using_expr,
  left(p.with_check, 300) as with_check_expr,
  (p.roles && array['public', 'anon']::name[]) as open_to_anon,
  case
    when p.cmd = 'INSERT' then coalesce(btrim(p.with_check), 'true') in ('true', '(true)')
    else coalesce(btrim(p.qual), 'true') in ('true', '(true)')
  end as unconditional_guess
from pg_policies p
where p.schemaname = 'public'
  and (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''))
        !~* '(verification_status|midhigh_is_approved|is_approved|approved)'
order by p.tablename, p.cmd, p.policyname;


-- 1-7. 대상 테이블의 사용자 정의 트리거 (승인 상태 보호·알림·카운트 등)
--   기대: profiles 승인 상태 보호 트리거(STEP 41/42 계열), 알림 트리거 등이 보임.
--   위험 신호: 보호 트리거가 비활성화(tgenabled 가 D)되어 있음 / 예상치 못한 SECURITY DEFINER 트리거 함수.
select
  c.relname as table_name,
  t.tgname as trigger_name,
  t.tgenabled::text as enabled_flag,
  pg_get_triggerdef(t.oid) as trigger_definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
where not t.tgisinternal
  and c.relnamespace = 'public'::regnamespace
  and c.relname in (
    'posts', 'comments', 'post_likes', 'notifications', 'profiles',
    'teacher_verification_requests', 'teacher_documents', 'teacher_identity_checks', 'midhigh_admins'
  )
order by c.relname, t.tgname;


-- 1-8. Storage 버킷 설정 (/api/post-attachments, 교사 서류, 프로필 사진 관련)
--   기대: post-attachments, teacher-documents 등 민감 버킷은 public=false.
--   위험 신호: 서류·첨부 버킷이 public=true(URL만 알면 누구나 열람).
select id, name, public, file_size_limit, allowed_mime_types
from storage.buckets
order by name;


-- 1-9. storage.objects 정책 (첨부파일·서류 파일의 읽기/쓰기 권한)
--   기대: 첨부·서류 버킷은 본인 경로 또는 승인 조건으로 제한.
--   위험 신호: roles 에 public/anon 이 있거나 조건이 bucket_id 만 확인하는 정책(승인·소유 검증 없음).
select
  p.policyname,
  p.cmd,
  p.permissive,
  p.roles::text as roles,
  p.qual as using_expr,
  p.with_check as with_check_expr,
  (p.roles && array['public', 'anon']::name[]) as open_to_anon
from pg_policies p
where p.schemaname = 'storage'
  and p.tablename = 'objects'
order by p.cmd, p.policyname;


-- =====================================================================
-- Part 2. RPC 정의 및 실행 권한
-- =====================================================================

-- 2-1. public 스키마 함수 전체 목록과 보안 속성 (RPC 발견 + 우회 가능성 1차 스캔)
--   확장 프로그램이 소유한 함수는 제외합니다.
--   기대: SECURITY DEFINER 함수는 search_path 가 고정(proconfig 에 search_path)되어 있고
--         exec_anon / exec_public 이 false.
--   위험 신호:
--     * security=SECURITY DEFINER 이면서 search_path_config 가 비어 있음
--     * exec_anon=true 또는 exec_public_acl=true 인 SECURITY DEFINER 함수
--     * SECURITY DEFINER 이면서 body_has_auth_uid=false (호출자 검증 없음)
--     * 커뮤니티 데이터를 반환하는 함수인데 body_mentions_approval=false (승인 검증 없음)
--     * has_uuid_literal=true : 본문에 고정 UUID 가 있음 -> 결과 공유 전 확인
--   body_md5 는 함수 본문의 지문입니다(예: review_teacher_request 는 STEP 41a/42 에서
--   8e5b0376c73a8cc852b3950929e434f4 로 고정 검증됨).
select
  p.oid::regprocedure::text as signature,
  case p.prokind when 'f' then 'function' when 'p' then 'procedure' else p.prokind::text end as kind,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
  p.proconfig::text as search_path_config,
  pg_get_userbyid(p.proowner) as owner,
  p.provolatile::text as volatility,
  (p.prorettype = 'trigger'::regtype) as is_trigger_function,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as exec_authenticated,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as exec_service_role,
  exists (
    select 1
    from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE'
  ) as exec_public_acl,
  (p.prosrc ~* 'auth\.uid\(\)') as body_has_auth_uid,
  (p.prosrc ~* '(verification_status|midhigh_is_approved)') as body_mentions_approval,
  (p.prosrc ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}') as has_uuid_literal,
  length(p.prosrc) as body_length,
  md5(p.prosrc) as body_md5
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p')
  and not exists (
    select 1 from pg_depend d
    where d.objid = p.oid and d.deptype = 'e'
  )
order by p.prosecdef desc, p.proname, p.oid::regprocedure::text;


-- 2-2. 교사 인증·승인·서류·운영자 관련 함수의 실제 정의
--   review_teacher_request, register_teacher_document, record_teacher_identity_check,
--   finalize_teacher_document_deletion, midhigh_bootstrap_verify_operator, midhigh_* 등.
--   이름 패턴(teacher|verif|review|identity|operator|admin|document)으로 발견합니다.
--   분석 포인트(실제 정의 기준):
--     * 승인/반려 시 profiles.verification_status 와 teacher_verification_requests.status 를
--       각각 어떤 값으로 바꾸는가 (반려 후 profiles 값, 보완 필요 상태 유무, 승인 취소 경로 유무)
--     * 호출자가 midhigh_admins 에 속하는지, auth.uid() 로 검증하는가
--     * 본인 승인 방지(self-review guard)와 search_path 고정
--     * 서류 등록·삭제가 본인/요청 상태(pending)만 허용하는가
--   위험 신호: 관리자 확인 없이 상태를 바꾸는 코드 / search_path 미고정 / anon·PUBLIC 실행 가능.
select
  p.oid::regprocedure::text as signature,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
  p.proconfig::text as search_path_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as exec_authenticated,
  md5(p.prosrc) as body_md5,
  pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p')
  and p.proname ~* '(teacher|verif|review|identity|operator|admin|document)'
  and not exists (
    select 1 from pg_depend d
    where d.objid = p.oid and d.deptype = 'e'
  )
order by p.proname, p.oid::regprocedure::text;


-- 2-3. 알림 관련 함수(조회 RPC·읽음 RPC·트리거 함수)의 실제 정의
--   notification_list / unread_count / mark_read / mark_all_read, notify_on_* 트리거 함수 등.
--   분석 포인트: 호출자 승인 검증 유무, 본인(auth.uid()) 알림만 반환하는지,
--     익명게시판 식별자가 알림에 들어가지 않는지, 알림 INSERT 실패가 본 작업을 막지 않는지.
--   위험 신호: auth.uid() 검증 없음 / anon·PUBLIC 실행 가능 / search_path 미고정.
select
  p.oid::regprocedure::text as signature,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
  p.proconfig::text as search_path_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as exec_authenticated,
  md5(p.prosrc) as body_md5,
  pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p')
  and p.proname ~* '(notif)'
  and not exists (
    select 1 from pg_depend d
    where d.objid = p.oid and d.deptype = 'e'
  )
order by p.proname, p.oid::regprocedure::text;


-- 2-4. 게시글·댓글·좋아요·첨부·승인 헬퍼·공개 프로필 관련 함수의 실제 정의
--   reserve_post_attachment, post_like_counts, midhigh_is_approved_peer, get_public_profiles,
--   profile_avatar_*, activity_* 등. 익명게시판 함수(anon_*)는 STEP 42 보호 영역이라 제외합니다
--   (익명 함수의 승인 검증 여부는 2-1 의 body_mentions_approval 열로 확인).
--   분석 포인트: 호출자의 승인 여부를 DB 에서 확인하는가, 대상 회원/게시글 범위 제한, 입력 상한.
--   위험 신호: 승인 검증 없이 posts/comments/post_likes 데이터를 반환·변경 / 승인 안 된 호출자 허용.
select
  p.oid::regprocedure::text as signature,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
  p.proconfig::text as search_path_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as exec_authenticated,
  md5(p.prosrc) as body_md5,
  pg_get_functiondef(p.oid) as definition
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p')
  and p.proname ~* '(attach|like|approved|post|comment|profile_avatar|public_profiles|activity)'
  and p.proname !~* '^anon_'
  and p.proname !~* 'notif'
  and not exists (
    select 1 from pg_depend d
    where d.objid = p.oid and d.deptype = 'e'
  )
order by p.proname, p.oid::regprocedure::text;


-- 2-5. auth.users 트리거와 연결된 함수 (가입 시 profiles 행·초기 승인 상태 생성 방식)
--   기대: 가입 시 profiles 행을 만들고 verification_status 를 pending 등 비승인 값으로 시작.
--   위험 신호: 가입 시 approved 로 시작 / 클라이언트가 보낸 메타데이터(raw_user_meta_data)로 승인 상태를 정함.
--   0행이면 트리거로 만드는 구조가 아님(가입 후 앱이 직접 만드는 구조이므로 알려 주세요).
select
  t.tgname as trigger_name,
  t.tgenabled::text as enabled_flag,
  p.oid::regprocedure::text as function_signature,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
  pg_get_functiondef(p.oid) as definition
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'auth.users'::regclass
  and not t.tgisinternal
order by t.tgname;


-- 2-6. 우회 위험 후보: SECURITY DEFINER 인데 search_path 미고정이거나 anon/PUBLIC 이 실행 가능한 함수
--   기대: 0행.
--   위험 신호: 1행 이상(함수별로 STEP 53 보강 대상 여부 판단).
select
  p.oid::regprocedure::text as signature,
  p.proconfig::text as search_path_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon,
  exists (
    select 1
    from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE'
  ) as exec_public_acl,
  (p.prosrc ~* 'auth\.uid\(\)') as body_has_auth_uid
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prokind in ('f', 'p')
  and p.prosecdef
  and not exists (
    select 1 from pg_depend d
    where d.objid = p.oid and d.deptype = 'e'
  )
  and (
    p.proconfig is null
    or not exists (
      select 1 from unnest(p.proconfig) cfg where cfg like 'search_path=%'
    )
    or has_function_privilege('anon', p.oid, 'EXECUTE')
    or exists (
      select 1
      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where a.grantee = 0 and a.privilege_type = 'EXECUTE'
    )
  )
order by p.proname, p.oid::regprocedure::text;


-- 2-7. public 뷰·머티리얼라이즈드 뷰의 정의 (RLS 우회 가능성 점검)
--   기대: 0행 또는 security_invoker=true 인 뷰만.
--   위험 신호: 뷰가 posts/comments/profiles 등을 노출하는데 security_invoker 가 아님
--             (뷰 소유자 권한으로 조회되어 RLS 를 우회) / anon 에게 SELECT 가 열려 있음(0-3 참조).
select
  c.relname as view_name,
  case c.relkind when 'v' then 'view' else 'materialized view' end as kind,
  coalesce(c.reloptions::text ~ 'security_invoker=(true|on)', false) as security_invoker,
  has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
  has_table_privilege('authenticated', c.oid, 'SELECT') as auth_select,
  pg_get_viewdef(c.oid, true) as definition
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('v', 'm')
order by c.relname;


-- =====================================================================
-- Part 3. 인증 상태·제약 집계 (집계·구조만 출력, 개인 식별 정보 없음)
-- =====================================================================

-- 3-1. 인증 관련 테이블의 컬럼 구조 (컬럼명·자료형·NULL·기본값, 데이터 값 아님)
--   기대: profiles.verification_status, teacher_verification_requests.status 의 자료형·기본값 확인.
--   위험 신호: verification_status 의 기본값이 'approved' / NULL 허용인데 NULL 을 승인으로 취급하는 코드가 있는 경우.
select
  c.table_name,
  c.ordinal_position,
  c.column_name,
  c.data_type,
  c.udt_name,
  c.is_nullable,
  c.column_default
from information_schema.columns c
where c.table_schema = 'public'
  and c.table_name in (
    'profiles', 'teacher_verification_requests', 'teacher_documents',
    'teacher_identity_checks', 'midhigh_admins', 'notifications'
  )
order by c.table_name, c.ordinal_position;


-- 3-2. 인증 관련 테이블의 제약조건 (PK / UNIQUE / CHECK / FK)
--   기대: verification_status 와 status 에 허용 값 CHECK(또는 enum), 요청 테이블 user_id UNIQUE.
--   위험 신호: 상태 컬럼에 CHECK/enum 이 없음(임의 문자열 저장 가능) /
--             허용 값에 앱이 쓰지 않는 값이 섞여 있거나, 필요한 값(거절·보완·취소)이 빠져 있음.
select
  cls.relname as table_name,
  con.conname as constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'u' then 'UNIQUE'
    when 'c' then 'CHECK'
    when 'f' then 'FOREIGN KEY'
    else con.contype::text
  end as constraint_type,
  pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class cls on cls.oid = con.conrelid
where cls.relnamespace = 'public'::regnamespace
  and cls.relname in (
    'profiles', 'teacher_verification_requests', 'teacher_documents', 'teacher_identity_checks'
  )
order by cls.relname, con.contype, con.conname;


-- 3-3. 상태 컬럼이 enum 타입이면 허용 값 목록
--   기대: 0행이면 text + CHECK 구조(3-2 참조). 행이 있으면 enum 허용 값 전체.
--   위험 신호: 정책에서 필요한 거절·보완 필요·승인 취소에 해당하는 값이 없음.
select
  c.table_name,
  c.column_name,
  e.enumsortorder,
  e.enumlabel
from information_schema.columns c
join pg_type t on t.typname = c.udt_name
join pg_namespace n on n.oid = t.typnamespace and n.nspname = c.udt_schema
join pg_enum e on e.enumtypid = t.oid
where c.table_schema = 'public'
  and c.table_name in ('profiles', 'teacher_verification_requests')
  and c.column_name in ('verification_status', 'status')
order by c.table_name, c.column_name, e.enumsortorder;


-- 3-4. profiles.verification_status 값 분포 (상태별 건수만)
--   기대: approved / pending 외에 STEP 53 이 사용할 값(거절·보완·취소)이 실제 존재하는지 확인.
--   위험 신호: (NULL) 행이 있음 / 예상하지 못한 값.
select
  coalesce(verification_status::text, '(NULL)') as verification_status,
  count(*) as member_count
from public.profiles
group by 1
order by member_count desc, 1;


-- 3-5. teacher_verification_requests.status 값 분포 (상태별 건수만)
--   기대: pending / approved / rejected 중 실제 사용 값 확인.
--   위험 신호: (NULL) 행 / 예상하지 못한 값.
select
  coalesce(status::text, '(NULL)') as request_status,
  count(*) as request_count
from public.teacher_verification_requests
group by 1
order by request_count desc, 1;


-- 3-6. profiles 상태 x 인증 요청 상태 교차 집계 (승인·반려가 profiles 에 어떻게 반영되는지 간접 확인)
--   기대: request_status=approved <-> profile_status=approved 가 일치.
--   위험 신호: request=approved 인데 profile 이 approved 가 아님(또는 반대) / 반려(rejected)된 요청의
--             profile_status 값이 무엇인지 확인(승인 대기와 구분되는지).
select
  coalesce(p.verification_status::text, '(NULL)') as profile_status,
  coalesce(r.status::text, '(요청 없음)') as request_status,
  count(*) as member_count
from public.profiles p
left join public.teacher_verification_requests r on r.user_id = p.id
group by 1, 2
order by 1, 2;


-- 3-7. 불일치 건수 요약 (건수만)
--   기대: 모두 0.
--   위험 신호: 0 이 아니면 review_teacher_request 정의(2-2)와 함께 원인 분석.
select
  count(*) filter (where p.id is null) as requests_without_profile,
  count(*) filter (
    where r.status::text = 'approved' and p.verification_status::text is distinct from 'approved'
  ) as request_approved_profile_not_approved,
  count(*) filter (
    where r.status::text <> 'approved' and p.verification_status::text = 'approved'
  ) as profile_approved_request_not_approved
from public.teacher_verification_requests r
left join public.profiles p on p.id = r.user_id;


-- 3-8. 작성자 승인 상태별 콘텐츠 건수 (승인 정책을 적용했을 때 영향 범위, 건수만)
--   기대: 미승인 작성자의 기존 콘텐츠가 얼마나 있는지 파악(삭제·숨김 정책 결정 자료).
--   위험 신호: 미승인(pending 등) 작성자의 게시글·댓글·좋아요가 이미 존재.
--   (public.posts 만 대상입니다. 익명게시판 데이터는 조회하지 않습니다.)
select 'posts' as content_type,
       coalesce(pr.verification_status::text, '(profile 없음)') as author_status,
       count(*) as row_count
from public.posts po
left join public.profiles pr on pr.id = po.author_id
group by 1, 2
union all
select 'comments',
       coalesce(pr.verification_status::text, '(profile 없음)'),
       count(*)
from public.comments co
left join public.profiles pr on pr.id = co.author_id
group by 1, 2
union all
select 'post_likes',
       coalesce(pr.verification_status::text, '(profile 없음)'),
       count(*)
from public.post_likes pl
left join public.profiles pr on pr.id = pl.user_id
group by 1, 2
order by 1, 2;


-- 3-9. 게시판 유형별 게시글 수와 관리자 계정 수 (건수만)
--   기대: 게시판 유형별 건수 확인, 관리자(midhigh_admins) 수 확인.
--   위험 신호: 예상하지 못한 board_type 값 / 관리자 수가 0 이거나 과도하게 많음.
select 'posts.board_type=' || coalesce(board_type::text, '(NULL)') as item,
       count(*) as row_count
from public.posts
group by 1
union all
select 'midhigh_admins rows', count(*) from public.midhigh_admins
order by 1;


-- =====================================================================
-- Part 4. 결과 해석 가이드 (주석만 — 실행하지 않습니다)
-- =====================================================================
--
-- 제출 순서 권장 (중요도 순)
--   1) 1-1, 1-5, 3-4, 3-5, 3-6  : 읽기 정책 / 승인 상태 값 / 권한 상승 가능성
--   2) 2-2                       : review_teacher_request 가 profiles·요청 상태를 어떻게 바꾸는지
--   3) 2-1, 2-6                  : RPC 보안 속성, 우회 후보
--   4) 0-1~0-3, 1-2~1-4, 1-6~1-9, 2-3~2-5, 2-7, 3-1~3-3, 3-7~3-9 : 나머지
--
-- 결과별 판정
--   [읽기 정책] 1-1 의 posts/comments/post_likes SELECT 정책
--     * unconditional_guess=true 이고 roles 에 authenticated 만 있음
--         -> 로그인한 모든 회원(미승인 포함)이 읽음. 승인 조건 추가 필요.
--     * open_to_anon=true 이고 unconditional_guess=true
--         -> 비로그인 방문자도 읽음. 최우선 보강 대상.
--     * mentions_approval=true
--         -> 이미 승인 검증이 있음. 조건식이 midhigh_is_approved_peer 등 의도한 함수인지 확인.
--   [쓰기 정책] 1-1 의 INSERT/UPDATE/DELETE
--     * INSERT with_check 가 author_id = auth.uid() 만 있고 승인 조건이 없음
--         -> 미승인 로그인 회원도 글·댓글·좋아요 작성 가능. 보강 대상.
--     * 같은 cmd 에 PERMISSIVE 정책이 여럿이면 가장 느슨한 정책이 적용되므로
--       보강 시 "교체" 방식이어야 함(새 정책만 추가하면 기존 정책이 우회 경로로 남음).
--   [권한 상승] 1-4, 1-5
--     * 모든 값 false/0행이면 정상. 하나라도 true 이면 즉시 보고(STEP 53 보다 우선 처리).
--   [상태 값] 3-2 ~ 3-6
--     * 3-4/3-5 에 rejected·보완 필요·승인 취소에 해당하는 값이 없고 3-2/3-3 의 허용 값에도 없으면
--       STEP 53 의 "거절·보완 필요"/"승인 취소" 화면은 새 상태 값 도입(SQL 변경)이 필요.
--     * 3-6 에서 request=rejected 인 회원의 profile_status 가 pending 이면
--       "반려"와 "승인 대기"가 profiles 만으로는 구분되지 않음 -> 요청 테이블 상태를 함께 읽어야 함.
--   [RPC] 2-1, 2-2, 2-3, 2-4, 2-6
--     * SECURITY DEFINER + search_path 미고정, 또는 anon/PUBLIC 실행 가능 -> 보강 대상.
--     * 알림·좋아요 집계·게시글 관련 RPC 에 승인 검증(body_mentions_approval=false)이 없으면
--       테이블 정책을 막아도 RPC 로 우회될 수 있으므로 함께 보강해야 함.
--   [Storage] 1-8, 1-9
--     * post-attachments 의 읽기(download/signed URL) 정책에 승인 조건이 없으면
--       게시글을 막아도 첨부 경로를 알면 파일이 열림. 버킷이 public=true 이면 더 위험.
--
-- /api/post-attachments 서버 코드 조사 결과 (코드 기준, DB 실행 없음)
--   * upload, validate 모두 Bearer 토큰을 getClaims 로 검증하고 사용자 JWT 클라이언트로 posts 소유권을 확인함.
--   * 두 경로 모두 verification_status(승인) 를 직접 검사하지 않음. 승인 여부는
--     posts 의 RLS 정책과 reserve_post_attachment RPC(소스 미확인, 2-4 에서 확인)에 전적으로 의존.
--   * upload 는 검증 통과 후 service role 클라이언트로 Storage 에 저장하므로,
--     reserve_post_attachment 가 승인을 검사하지 않으면 미승인 회원도 본인 글 경로에 업로드 가능.
--   * admin-diagnostic 은 NODE_ENV=development 이고 hostname=localhost 일 때만 동작(그 외 404).
--
-- 결과를 받은 뒤 확정할 사항
--   * posts/comments/post_likes/notifications 의 읽기·쓰기 정책 보강 범위와 방식(정책 교체)
--   * 승인 취소·거절·보완 필요 상태 값의 정의와 review_teacher_request 확장 여부
--   * Storage 첨부 읽기 정책과 reserve_post_attachment 의 승인 검증 보강 여부
--   * 미승인 작성자의 기존 콘텐츠 처리 정책(3-8 건수 기준)
-- =====================================================================
