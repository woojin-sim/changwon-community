-- pgTAP: 기반 마이그레이션(20261216000000_step05_foundation)의 RLS·권한·함수 속성 검증.
-- 로컬 DB(supabase start)에서만 실행한다. 트랜잭션으로 감싸 종료 시 ROLLBACK 하므로 데이터가 남지 않는다.
-- 실행: npm run db:test
begin;

create extension if not exists pgtap with schema extensions;

select plan(33);

-- 1) RLS ------------------------------------------------------------------
-- 재사용 항목: 이후 마이그레이션이 만드는 public 테이블에도 그대로 적용된다.
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity),
  0::bigint,
  'public 의 모든 테이블에 RLS 가 켜져 있다'
);

select is(
  (select array_agg(policyname::text order by policyname) from pg_policies
   where schemaname = 'public' and tablename = 'admin_roles'),
  array['admin_roles_select_own'],
  'admin_roles 정책은 본인 행 조회 1개뿐이다(쓰기 정책 없음)'
);

select is(
  (select array_append(roles::text[], cmd::text) from pg_policies where schemaname = 'public' and policyname = 'admin_roles_select_own'),
  array['authenticated', 'SELECT'],
  'admin_roles_select_own 은 authenticated 대상 SELECT 정책이다'
);

select is(
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'admin_audit_logs'),
  0::bigint,
  'admin_audit_logs 에는 정책이 없다(RLS 대상 역할은 어떤 행도 접근 불가)'
);

-- 2) admin_roles 테이블·열 권한 ----------------------------------------------
select is(
  (select count(*) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   cross join unnest(array['anon', 'authenticated']) r
   where has_table_privilege(r, 'public.admin_roles', p)),
  0::bigint,
  'anon·authenticated 는 admin_roles 테이블 단위 권한이 하나도 없다'
);

select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.admin_roles'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'select')),
  array['user_id', 'role', 'granted_at', 'revoked_at'],
  'authenticated 가 읽을 수 있는 열은 user_id, role, granted_at, revoked_at 뿐이다(granted_by·revoked_by·note 숨김)'
);

select is(
  (select count(*) from unnest(array['insert', 'update']) p
   where has_any_column_privilege('authenticated', 'public.admin_roles', p)
      or has_any_column_privilege('anon', 'public.admin_roles', p)),
  0::bigint,
  'anon·authenticated 는 admin_roles 에 어떤 열도 쓸 수 없다'
);

select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.admin_roles'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('service_role', a.attrelid, a.attnum, 'insert')),
  array['user_id', 'role', 'granted_by', 'note'],
  'service_role 의 INSERT 가능 열은 user_id, role, granted_by, note 뿐이다'
);

select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.admin_roles'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('service_role', a.attrelid, a.attnum, 'update')),
  array['revoked_at', 'revoked_by', 'note'],
  'service_role 의 UPDATE 가능 열은 revoked_at, revoked_by, note 뿐이다'
);

select is(
  (select count(*) from unnest(array['delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege('service_role', 'public.admin_roles', p)),
  0::bigint,
  'service_role 은 admin_roles 를 삭제·비우기·참조·트리거 생성할 수 없다'
);

select ok(
  has_table_privilege('service_role', 'public.admin_roles', 'select'),
  'service_role 은 admin_roles 를 조회할 수 있다'
);

-- 3) admin_audit_logs 테이블 권한 ---------------------------------------------
select is(
  (select count(*) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   cross join unnest(array['anon', 'authenticated']) r
   where has_table_privilege(r, 'public.admin_audit_logs', p)
      or has_any_column_privilege(r, 'public.admin_audit_logs', 'select')
      or has_any_column_privilege(r, 'public.admin_audit_logs', 'insert')
      or has_any_column_privilege(r, 'public.admin_audit_logs', 'update')),
  0::bigint,
  'anon·authenticated 는 admin_audit_logs 에 어떤 권한도 없다'
);

select is(
  (select array_agg(p order by p) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege('service_role', 'public.admin_audit_logs', p)),
  array['select'],
  'service_role 은 admin_audit_logs 조회만 가능하다'
);

select is(
  (select count(*) from unnest(array['insert', 'update']) p
   where has_any_column_privilege('service_role', 'public.admin_audit_logs', p)),
  0::bigint,
  'service_role 은 admin_audit_logs 의 어떤 열도 쓸 수 없다'
);

-- 4) 함수 권한·속성 -----------------------------------------------------------
-- 재사용 항목: 이후 public 함수 전체에 적용된다(PUBLIC 암묵 EXECUTE 포함).
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where n.nspname = 'public' and a.privilege_type = 'EXECUTE' and a.grantee = 0),
  0::bigint,
  'public 함수에 PUBLIC EXECUTE 가 남아 있지 않다'
);

select is(
  (select array_agg(r.rolname::text order by r.rolname) from pg_proc p
   cross join lateral aclexplode(p.proacl) a join pg_roles r on r.oid = a.grantee
   where p.oid = 'public.is_admin()'::regprocedure and a.privilege_type = 'EXECUTE'),
  array['authenticated', 'postgres', 'service_role'],
  'is_admin() 실행 권한: authenticated, service_role(+소유자)'
);

select is(
  (select array_agg(r.rolname::text order by r.rolname) from pg_proc p
   cross join lateral aclexplode(p.proacl) a join pg_roles r on r.oid = a.grantee
   where p.oid = 'public.is_super_admin()'::regprocedure and a.privilege_type = 'EXECUTE'),
  array['authenticated', 'postgres', 'service_role'],
  'is_super_admin() 실행 권한: authenticated, service_role(+소유자)'
);

select is(
  (select count(*) from unnest(array[
      'public.set_updated_at()', 'public.admin_reject_change()', 'public.admin_roles_guard()', 'public.admin_roles_audit()'
    ]) f cross join unnest(array['anon', 'authenticated', 'service_role']) r
   where has_function_privilege(r, f, 'execute')),
  0::bigint,
  '트리거 함수 4개는 anon·authenticated·service_role 이 직접 호출할 수 없다'
);

select ok(
  not has_function_privilege('anon', 'public.is_admin()', 'execute')
  and not has_function_privilege('anon', 'public.is_super_admin()', 'execute'),
  'anon 은 is_admin()·is_super_admin() 를 실행할 수 없다'
);

-- SECURITY DEFINER 허용 목록(변경 시 보안 검토 필수).
select is(
  (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef),
  array['admin_roles_audit', 'admin_roles_guard'],
  'SECURITY DEFINER 함수는 허용 목록(admin_roles_audit, admin_roles_guard)뿐이다'
);

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and not ('search_path=""' = any (coalesce(p.proconfig, '{}')))),
  0::bigint,
  'public 의 모든 함수는 search_path 를 빈 값으로 고정했다'
);

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proowner <> 'postgres'::regrole),
  0::bigint,
  'public 함수의 소유자는 모두 postgres 다'
);

-- 5) 트리거 -------------------------------------------------------------------
select is(
  (select array_agg(tgname::text order by tgname) from pg_trigger
   where tgrelid in ('public.admin_roles'::regclass, 'public.admin_audit_logs'::regclass) and not tgisinternal),
  array['admin_audit_logs_reject_clear', 'admin_audit_logs_reject_row_change', 'admin_roles_audit', 'admin_roles_guard', 'admin_roles_reject_clear'],
  '관리자 테이블 트리거 5개가 모두 존재한다'
);

select is(
  (select count(*) from pg_trigger
   where tgrelid in ('public.admin_roles'::regclass, 'public.admin_audit_logs'::regclass) and not tgisinternal and tgenabled <> 'O'),
  0::bigint,
  '관리자 테이블 트리거는 모두 활성 상태다'
);

-- 6) 기본 권한 -----------------------------------------------------------------
select is(
  (select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
   join pg_roles g on g.oid = a.grantee
   where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
     and g.rolname in ('anon', 'authenticated', 'service_role')),
  0::bigint,
  'postgres 가 public 에 만드는 객체의 기본 권한에 anon·authenticated·service_role 항목이 없다'
);

-- 실제 효과: 새 객체를 만들어 유효 권한을 확인한다(롤백됨).
create table public.zz_default_acl_probe (id serial primary key);
create function public.zz_default_acl_probe_fn() returns int language sql as 'select 1';

select is(
  (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) r
   cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege(r, 'public.zz_default_acl_probe', p)),
  0::bigint,
  '새로 만든 테이블에는 anon·authenticated·service_role 권한이 자동 부여되지 않는다'
);

select is(
  (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) r
   cross join unnest(array['usage', 'select', 'update']) p
   where has_sequence_privilege(r, 'public.zz_default_acl_probe_id_seq', p)),
  0::bigint,
  '새로 만든 시퀀스에는 anon·authenticated·service_role 권한이 자동 부여되지 않는다'
);

-- 알려진 한계: 스키마 한정 기본 권한으로는 함수의 PUBLIC 암묵 EXECUTE 를 회수할 수 없다.
-- 따라서 새 함수는 만든 파일에서 명시적으로 revoke 해야 한다(위 4) 항목이 이를 감시한다).
select is(
  has_function_privilege('anon', 'public.zz_default_acl_probe_fn()', 'execute'),
  true,
  'KNOWN: 새 함수는 PUBLIC EXECUTE 때문에 anon 도 실행 가능 → 함수마다 명시적 revoke 필요'
);

-- Supabase 관리 스키마에 앱 객체가 생기지 않았는지.
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('auth', 'storage', 'realtime') and c.relname like 'admin\_%'),
  0::bigint,
  'auth·storage·realtime 스키마에 admin_* 객체가 없다'
);

select is(
  (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'auth' and not t.tgisinternal and t.tgfoid::regproc::text like 'public.%'),
  0::bigint,
  'auth 스키마 테이블에 public 함수를 호출하는 트리거가 없다'
);

-- 7) 구조 제약 ------------------------------------------------------------------
select is(
  (select count(*) from pg_constraint where conrelid = 'public.admin_audit_logs'::regclass and contype = 'f'),
  0::bigint,
  'admin_audit_logs 에는 FK 가 없다(회원 탈퇴가 기록을 지우지 않음)'
);

select is(
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
   where table_schema = 'public' and table_name = 'admin_audit_logs'),
  array['id', 'seq', 'occurred_at', 'target_user_id', 'actor_user_id', 'actor_kind', 'action', 'admin_role_id', 'old_role', 'new_role', 'old_status', 'new_status', 'reason'],
  'admin_audit_logs 열은 설계된 13개뿐이다(이메일·전화번호·키 열 없음)'
);

select is(
  (select count(*) from information_schema.columns
   where table_schema = 'public' and table_name in ('admin_roles', 'admin_audit_logs') and data_type = 'timestamp without time zone'),
  0::bigint,
  '관리자 테이블의 시각 열은 모두 timestamptz 다'
);

select * from finish();

rollback;
