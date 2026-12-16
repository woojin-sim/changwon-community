-- pgTAP: profiles(STEP 06) 동작 검증. 역할별 실제 세션: anon / authenticated / service_role / 소유자.
-- 로컬 DB 전용. 가상 회원만 사용하고 ROLLBACK 으로 종료하므로 데이터가 남지 않는다.
-- 세션 모사: SET LOCAL ROLE + request.jwt.claims(auth.uid() 는 sub 클레임을 읽는다).
begin;

create extension if not exists pgtap with schema extensions;

select plan(74);

-- 가상 회원: b1=신규(프로필 없음), b2=닉네임 설정 회원, b3=제재 중 회원, b4=온보딩 전 회원, b5=관리자 후보(관리자 아님 검증용)
insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
values
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b1@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b2@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b3@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b4@example.invalid', now(), now()),
  ('00000000-0000-4000-8000-0000000000b5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-b5@example.invalid', now(), now());

-- 소유자 권한으로 고정 상태를 준비한다. 제재 중 회원은 생성·수정 가드 때문에 만들 수 없으므로 시험 준비 동안에만 생성 가드를 끈다(트랜잭션 안, ROLLBACK 으로 폐기).
insert into public.profiles (id, nickname) values ('00000000-0000-4000-8000-0000000000b2', '가나다라');
alter table public.profiles disable trigger profiles_insert_guard_trg;
insert into public.profiles (id, nickname, status, nickname_set_at) values ('00000000-0000-4000-8000-0000000000b3', '제재회원', 'suspended', now());
alter table public.profiles enable trigger profiles_insert_guard_trg;
insert into public.profiles (id) values ('00000000-0000-4000-8000-0000000000b4');

-- ===== A. 구조·권한(카탈로그) =====
select is(
  (select relrowsecurity from pg_class where oid = 'public.profiles'::regclass),
  true, 'profiles 에 RLS 가 켜져 있다'
);
select is(
  (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'profiles'),
  array['profiles_insert_own', 'profiles_select_visible', 'profiles_update_own'],
  'profiles 정책은 3개(조회·본인 생성·본인 수정)뿐이고 삭제 정책은 없다'
);
select is(
  (select count(*) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege('anon', 'public.profiles', p) or has_any_column_privilege('anon', 'public.profiles', 'select')
      or has_any_column_privilege('anon', 'public.profiles', 'insert') or has_any_column_privilege('anon', 'public.profiles', 'update')),
  0::bigint, 'anon 은 profiles 에 어떤 권한도 없다'
);
select is(
  (select count(*) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege('authenticated', 'public.profiles', p)),
  0::bigint, 'authenticated 는 profiles 테이블 단위 권한이 없다(열 단위만)'
);
select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'update')),
  array['nickname', 'avatar_path'],
  'authenticated 의 UPDATE 가능 열은 nickname, avatar_path 뿐이다(status·id·created_at 불가)'
);
select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
     and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert')),
  array['id'],
  'authenticated 의 INSERT 가능 열은 id 뿐이다'
);
select is(
  (select array_agg(p order by p) from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
   where has_table_privilege('service_role', 'public.profiles', p)),
  array['select'], 'service_role 은 profiles 조회만 가능하다'
);
select is(
  (select count(*) from unnest(array['insert', 'update']) p where has_any_column_privilege('service_role', 'public.profiles', p)),
  0::bigint, 'service_role 은 profiles 의 어떤 열도 쓸 수 없다'
);
select is(
  (select array_agg(r.rolname::text order by r.rolname) from pg_proc p
   cross join lateral aclexplode(p.proacl) a join pg_roles r on r.oid = a.grantee
   where p.oid = 'public.ensure_my_profile()'::regprocedure and a.privilege_type = 'EXECUTE'),
  array['authenticated', 'postgres'],
  'ensure_my_profile() 실행 권한은 authenticated(+소유자)뿐이다'
);
select ok(
  not has_function_privilege('anon', 'public.ensure_my_profile()', 'execute')
  and not has_function_privilege('service_role', 'public.ensure_my_profile()', 'execute'),
  'anon·service_role 은 ensure_my_profile() 를 실행할 수 없다'
);
select ok(
  not has_function_privilege('anon', 'public.profiles_guard()', 'execute')
  and not has_function_privilege('authenticated', 'public.profiles_guard()', 'execute')
  and not has_function_privilege('service_role', 'public.profiles_guard()', 'execute'),
  '트리거 함수 profiles_guard() 는 직접 호출할 수 없다'
);
select is(
  (select prosecdef from pg_proc where oid = 'public.ensure_my_profile()'::regprocedure),
  false, 'ensure_my_profile() 는 SECURITY INVOKER 이다(RLS 적용)'
);

-- ===== B. 비회원(anon) =====
reset role;
set local request.jwt.claims = '{"role":"anon"}';
set local role anon;

select throws_ok($$select id from public.profiles$$, '42501', null, 'anon 은 profiles 를 조회할 수 없다');
select throws_ok($$insert into public.profiles (id) values ('00000000-0000-4000-8000-0000000000b1')$$, '42501', null, 'anon 은 profiles 를 만들 수 없다');
select throws_ok($$select public.ensure_my_profile()$$, '42501', null, 'anon 은 ensure_my_profile() 를 호출할 수 없다');
select throws_ok($$select * from public.my_profile_nickname_state$$, '42501', null, 'anon 은 닉네임 시각 뷰를 조회할 수 없다');

-- ===== C. 신규 회원 b1: 프로필 생성·온보딩 =====
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
set local role authenticated;

select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 0::bigint, '신규 회원은 처음에 프로필 행이 없다');
select is((select (public.ensure_my_profile()).id), '00000000-0000-4000-8000-0000000000b1'::uuid, 'ensure_my_profile() 가 본인 프로필을 만든다');
select is((select (public.ensure_my_profile()).nickname), null::text, '새 프로필은 닉네임이 NULL(온보딩 필요) 이다');
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 1::bigint, 'ensure_my_profile() 를 반복해도 행은 1개다(멱등)');
select is((select status from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 'active', '새 프로필의 상태는 active 이다');

select throws_ok($$insert into public.profiles (id) values ('00000000-0000-4000-8000-0000000000b2')$$, '42501', null, '다른 회원 ID 로 프로필을 만들 수 없다(RLS)');
select throws_ok($$insert into public.profiles (id, status) values ('00000000-0000-4000-8000-0000000000b1', 'active')$$, '42501', null, 'status 열은 INSERT 할 수 없다');

select throws_ok($$update public.profiles set nickname = '창부대로' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '예약어 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = '관리자님' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '관리자 사칭 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = 'a' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '1자 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = '열여섯글자열여섯글자열여섯글자열' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '16자 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = '공 백' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '공백이 든 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = '<b>태그</b>' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '특수문자 닉네임은 거부된다');
select throws_ok($$update public.profiles set nickname = '가나다라' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23505', null, '이미 쓰이는 닉네임은 거부된다(UNIQUE)');
select lives_ok($$update public.profiles set nickname = 'Pgtap_Name' where id = '00000000-0000-4000-8000-0000000000b4'$$, '다른 회원의 프로필 수정 시도는 0행에 그친다(E 에서 NULL 유지를 확인)');

select lives_ok($$update public.profiles set nickname = 'Pgtap_Nick' where id = '00000000-0000-4000-8000-0000000000b1'$$, '온보딩: 유효한 닉네임을 설정할 수 있다');
select is((select nickname from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 'Pgtap_Nick', '닉네임이 저장되었다');
select throws_ok($$update public.profiles set nickname = '다른이름' where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', 'profile_nickname_locked: 설정한 닉네임은 변경할 수 없습니다.', '설정한 닉네임은 DB 가 변경을 막는다');
select throws_ok($$update public.profiles set nickname = null where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', 'profile_nickname_locked: 설정한 닉네임은 변경할 수 없습니다.', '설정한 닉네임을 NULL 로 초기화할 수 없다');

-- 닉네임 시각: 회원은 읽지도 쓰지도 못하고, 자기 값만 뷰로 본다(다음 변경 가능일 = 최초 설정 + 60일)
select throws_ok($$select nickname_set_at from public.profiles$$, '42501', null, '닉네임 시각 열은 회원이 직접 조회할 수 없다(타인 노출 방지)');
select throws_ok($$update public.profiles set nickname_set_at = now() where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, '닉네임 최초 설정 시각을 회원이 쓸 수 없다');
select throws_ok($$update public.profiles set nickname_changed_at = null where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, '닉네임 변경 시각을 회원이 초기화할 수 없다');
select is((select count(*) from public.my_profile_nickname_state), 1::bigint, '뷰는 내 행 1개만 반환한다(타인 0)');
select is(
  (select next_nickname_change_at - nickname_set_at from public.my_profile_nickname_state),
  interval '60 days', '다음 변경 가능일은 최초 설정 시각 + 60일이다'
);

-- 시스템 필드 자기 변경 차단
select throws_ok($$update public.profiles set status = 'suspended' where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, '자기 계정 상태를 바꿀 수 없다(열 권한)');
select throws_ok($$update public.profiles set id = '00000000-0000-4000-8000-0000000000b5' where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, 'id 는 바꿀 수 없다');
select throws_ok($$update public.profiles set created_at = now() - interval '1 year' where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, '가입 시각은 바꿀 수 없다');
select throws_ok($$update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000000b2/a.png' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '다른 회원 경로의 프로필 이미지 경로는 거부된다');
select throws_ok($$update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000000b1/../x.png' where id = '00000000-0000-4000-8000-0000000000b1'$$, '23514', null, '경로 탈출(..) 이미지 경로는 거부된다');
select lives_ok($$update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000000b1/a.png' where id = '00000000-0000-4000-8000-0000000000b1'$$, '본인 경로의 프로필 이미지 경로는 저장할 수 있다');

-- 조회 범위: 본인 + 닉네임이 설정된 정상 회원. 온보딩 전·제재 중 회원은 보이지 않는다.
select is(
  (select array_agg(id::text order by id) from public.profiles),
  array['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2'],
  '다른 회원 중에는 닉네임이 설정된 정상 회원만 보인다(온보딩 전·제재 중 제외)'
);
select throws_ok($$select email from public.profiles$$, '42703', null, 'profiles 에는 이메일 열이 없다');
select throws_ok($$delete from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'$$, '42501', null, '회원은 프로필 행을 삭제할 수 없다');
select throws_ok($$truncate public.profiles$$, '42501', null, '회원은 profiles 를 비울 수 없다');

-- 관리자 권한과의 분리: 프로필이 있어도 관리자가 아니고, 권한을 스스로 줄 수 없다.
select is(public.is_admin(), false, '일반 회원은 프로필이 있어도 is_admin() 이 false 다');
select is(public.is_super_admin(), false, '일반 회원은 is_super_admin() 이 false 다');
select throws_ok($$insert into public.admin_roles (user_id, role) values ('00000000-0000-4000-8000-0000000000b1', 'admin')$$, '42501', null, '일반 회원은 관리자 권한을 스스로 부여할 수 없다');

-- ===== D. 제재 중 회원 b3 =====
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b3","role":"authenticated"}';
set local role authenticated;

select is((select status from public.profiles where id = '00000000-0000-4000-8000-0000000000b3'), 'suspended', '제재 중 회원은 자기 상태를 볼 수 있다');
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000b2'), 1::bigint, '제재 중 회원도 정상 회원의 공개 프로필은 읽는다');
select lives_ok(
  $$update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000000b3/a.png' where id = '00000000-0000-4000-8000-0000000000b3'$$,
  '제재 중 회원의 프로필 수정 시도는 오류 없이 0행에 그친다'
);
reset role;
select is(
  (select avatar_path from public.profiles where id = '00000000-0000-4000-8000-0000000000b3'),
  null::text, '제재 중 회원의 프로필은 실제로 수정되지 않았다'
);

-- ===== E. 온보딩 전 회원 b4 =====
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b4","role":"authenticated"}';
set local role authenticated;

select is((select nickname from public.profiles where id = '00000000-0000-4000-8000-0000000000b4'), null::text, '온보딩 전 회원은 자기 행(닉네임 NULL)을 읽는다');
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000b3'), 0::bigint, '다른 회원의 제재 상태 행은 보이지 않는다');
select is((select count(*) from public.my_profile_nickname_state), 0::bigint, '닉네임 설정 전 회원은 닉네임 시각 뷰에 행이 없다');

-- ===== F. service_role =====
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;

select is((select count(*) from public.profiles), 4::bigint, 'service_role 은 모든 프로필을 조회할 수 있다');
select throws_ok($$update public.profiles set status = 'active' where id = '00000000-0000-4000-8000-0000000000b3'$$, '42501', null, 'service_role 도 계정 상태를 바꿀 수 없다(별도 절차 전까지)');
select throws_ok($$insert into public.profiles (id) values ('00000000-0000-4000-8000-0000000000b5')$$, '42501', null, 'service_role 은 profiles 에 직접 쓸 수 없다');
select throws_ok($$select * from public.my_profile_nickname_state$$, '42501', null, 'service_role 은 닉네임 시각 뷰를 조회할 수 없다');

-- ===== G. 회원 탈퇴(FK 연쇄) =====
reset role;
select lives_ok($$delete from auth.users where id = '00000000-0000-4000-8000-0000000000b1'$$, '프로필이 있는 회원을 탈퇴(auth.users 삭제)시킬 수 있다');
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 0::bigint, '탈퇴하면 프로필도 함께 삭제된다');

-- ===== H. 소유자 경로의 시스템 필드 조작 차단과 기존 교사 전용 객체 부재 =====
select throws_ok($$insert into public.profiles (id, status) values ('00000000-0000-4000-8000-0000000000b5', 'suspended')$$, '42501', null, '소유자도 정지 상태로 프로필을 만들 수 없다');
insert into public.profiles (id, nickname, created_at, updated_at, nickname_set_at, nickname_changed_at)
values ('00000000-0000-4000-8000-0000000000b5', 'Forge_Nick', '2000-01-01', '2000-01-01', '2000-01-01', '2000-01-02');
select ok(
  (select created_at = now() and updated_at = now() and nickname_set_at = now() and nickname_changed_at is null
   from public.profiles where id = '00000000-0000-4000-8000-0000000000b5'),
  '생성 시 가입 시각·닉네임 시각은 서버 시각으로 덮어쓰이고 위조 값은 버려진다'
);
select throws_ok($$update public.profiles set nickname_set_at = '2000-01-01' where id = '00000000-0000-4000-8000-0000000000b5'$$, '42501', null, '소유자도 닉네임 최초 설정 시각을 바꿀 수 없다');
select throws_ok($$update public.profiles set nickname_changed_at = now() where id = '00000000-0000-4000-8000-0000000000b5'$$, '42501', null, '소유자도 닉네임 변경 시각을 직접 쓸 수 없다(STEP 10 절차 전까지)');
select throws_ok($$update public.profiles set status = 'suspended' where id = '00000000-0000-4000-8000-0000000000b5'$$, '42501', null, '소유자도 계정 상태를 직접 바꿀 수 없다(제재 절차는 STEP 42~45 에서 가드와 함께 추가)');
select is(
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name in ('verification_status', 'school_level', 'subject', 'email')),
  0::bigint, 'profiles 에 교사 인증·학교급·교과·이메일 열이 없다'
);
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('midhigh_is_approved_peer', 'profile_avatar_get_path', 'profile_avatar_set', 'profile_avatar_clear', 'reserve_post_attachment', 'reserve_post_image'))
  + (case when to_regclass('public.midhigh_admins') is null then 0 else 1 end),
  0::bigint, '이전 서비스의 승인·관리자 RPC 와 테이블이 신규 DB 에 없다(교사 전용 API 는 호출 실패로 계속 차단된다)'
);
select ok(
  not has_function_privilege('anon', 'public.profiles_insert_guard()', 'execute')
  and not has_function_privilege('authenticated', 'public.profiles_insert_guard()', 'execute')
  and not has_function_privilege('service_role', 'public.profiles_insert_guard()', 'execute'),
  '트리거 함수 profiles_insert_guard() 는 직접 호출할 수 없다'
);

select * from finish();
rollback;
