-- =====================================================================
-- MIDHIGH STEP 52-2 - 구독(public.follows) 실DB 읽기 전용 점검
-- =====================================================================
-- 목적: STEP 52 DB 보강 여부를 확정하기 전에, 저장소에 정의가 없는 객체의 "실제 상태"를 확인합니다.
--   * public.follows 의 컬럼·제약·인덱스·RLS·GRANT·트리거
--   * public.get_public_profiles 의 시그니처·반환 컬럼·보안 속성·승인 조건
--   * 승인 상태(profiles.verification_status) 검증 구조
--   * 구독 알림(STEP 45/46/48) 연동 상태
--   * 익명 영역(anon_private)과 구독 객체의 분리 상태
--
-- 안전 규칙 (이 파일 전체)
--   * select 와 pg_catalog / information_schema 조회만 사용합니다. 데이터 변경·구조 변경·권한 변경·함수 실행(DO 블록 포함)이 없습니다.
--   * 구독 행의 회원 ID·닉네임 등 개인정보를 출력하지 않습니다. 실데이터는 건수(집계)로만 확인합니다.
--   * 출력되는 정책식·함수 본문에는 비밀키가 들어 있지 않습니다(코드에 키를 쓰지 않는 구조). 그래도 결과를 공유하기 전에 한 번 훑어 보세요.
--
-- 실행 방법 (Supabase SQL Editor)
--   * 여러 문장을 한꺼번에 실행하면 마지막 문장의 결과만 표시됩니다.
--     따라서 번호 하나(주석 "-- N." 부터 다음 번호 직전까지)만 드래그로 선택한 뒤 Run (선택 실행) 하세요.
--   * 번호 순서대로 실행하고, 각 번호의 결과 표(또는 "0행")를 번호와 함께 복사해서 전달해 주세요.
--     긴 결과(함수 본문)는 셀을 눌러 전체 텍스트를 복사하면 됩니다.
--   * 각 번호에 "기대"와 "위험 신호"를 적어 두었습니다. 판단은 결과를 받은 뒤 함께 합니다.
--
-- 정책 방향 (비교 기준)
--   * 승인 교사만 다른 승인 교사를 구독 / 승인 교사는 다른 승인 교사의 구독자·구독 중 목록을 열람
--   * 자기 구독·중복 구독은 DB 가 차단 / 익명 활동과 구독 관계는 완전 분리 / 구독 수 상한 없음
-- =====================================================================


-- =====================================================================
-- Part 1. public.follows
-- =====================================================================

-- 1-1. 객체 종류·RLS·소유자
--   기대: 1행, relkind='r'(일반 테이블), rls_enabled=true. schema 는 public 하나.
--   위험 신호: relkind 가 'v'(뷰) / rls_enabled=false (정책이 있어도 무시됨, 전 회원 노출) / 행이 2개 이상(다른 스키마에 동명 객체).
--   참고: rls_forced 는 테이블 소유자에게도 RLS 를 적용하는 설정입니다. false 여도 앱 role(authenticated)에는 RLS 가 적용되므로 보통 정상입니다.
select n.nspname as schema,
       c.relname as name,
       c.relkind,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced,
       c.relowner::regrole::text as owner,
       c.relacl is null as acl_is_default_only
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relname = 'follows' and n.nspname not in ('pg_catalog', 'information_schema')
order by 1;

-- 1-2. 컬럼 (이름·자료형·NULL 허용·기본값)
--   기대: follower_id uuid NOT NULL, following_id uuid NOT NULL. created_at(timestamptz, 기본값 now()) 가 있으면 앱의 정렬이 동작.
--   위험 신호: follower_id / following_id 가 NULL 허용 / created_at 없음(구독 목록 정렬 쿼리가 실패) / 의도하지 않은 추가 컬럼.
select ordinal_position, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'follows'
order by ordinal_position;

-- 1-3. 제약 (PK / UNIQUE / CHECK / FK)
--   기대: (follower_id, following_id) 의 PRIMARY KEY 또는 UNIQUE 1개, CHECK (follower_id <> following_id) 1개,
--        follower_id / following_id 가 profiles(id) 또는 auth.users(id) 를 참조하는 FOREIGN KEY(탈퇴 시 CASCADE 면 관계도 함께 정리).
--   위험 신호: PK/UNIQUE 없음(중복 구독 가능) / 자기 구독 CHECK 없음 / FK 없음(존재하지 않는 회원 구독 가능).
select conname,
       case contype when 'p' then 'PRIMARY KEY' when 'u' then 'UNIQUE' when 'c' then 'CHECK'
                    when 'f' then 'FOREIGN KEY' when 'x' then 'EXCLUDE' else contype::text end as type,
       pg_get_constraintdef(oid) as definition,
       convalidated as validated
from pg_constraint
where conrelid = 'public.follows'::regclass
order by contype, conname;

-- 1-4. 인덱스
--   기대: 중복 방지용 UNIQUE 인덱스(PK 포함) + following_id 로 구독자 수·목록을 찾는 인덱스가 있으면 좋음
--        (PK 가 (follower_id, following_id) 순서면 follower_id 조회는 커버되고 following_id 조회는 별도 인덱스가 필요).
--   위험 신호: UNIQUE 인덱스 없음 / following_id 인덱스 없음(구독자 수 count 가 전체 스캔 → 규모가 커지면 느려짐).
select i.indexname, x.indisunique as is_unique, x.indisprimary as is_primary, i.indexdef
from pg_indexes i
join pg_class ic on ic.relname = i.indexname
join pg_namespace n on n.oid = ic.relnamespace and n.nspname = i.schemaname
join pg_index x on x.indexrelid = ic.oid
where i.schemaname = 'public' and i.tablename = 'follows'
order by i.indexname;

-- 1-5. 데이터 정합성 (건수만, 회원 ID 출력 없음)
--   기대: self_follow_rows=0, duplicate_pairs=0, null_id_rows=0, orphan_* = 0.
--        not_approved_* 는 0 이 이상적이나, 0 이 아니어도 "현재 승인 상태가 바뀐 회원의 과거 구독"일 수 있으므로 기록용입니다.
--   위험 신호: self_follow_rows>0 또는 duplicate_pairs>0 (제약이 없다는 증거) / orphan>0(존재하지 않는 회원 관계).
select count(*) as total_rows,
       count(*) filter (where f.follower_id = f.following_id) as self_follow_rows,
       count(*) filter (where f.follower_id is null or f.following_id is null) as null_id_rows,
       count(*) filter (where pf.id is null) as orphan_follower_rows,
       count(*) filter (where pg.id is null) as orphan_following_rows,
       count(*) filter (where pf.id is not null and pf.verification_status is distinct from 'approved') as not_approved_follower_rows,
       count(*) filter (where pg.id is not null and pg.verification_status is distinct from 'approved') as not_approved_following_rows
from public.follows f
left join public.profiles pf on pf.id = f.follower_id
left join public.profiles pg on pg.id = f.following_id;

-- 1-6. 중복 쌍 개수 (건수만)
--   기대: duplicate_pairs=0. 위험 신호: 1 이상.
select count(*) as duplicate_pairs
from (select follower_id, following_id from public.follows group by 1, 2 having count(*) > 1) d;

-- 1-7. RLS 정책 (USING / WITH CHECK / 대상 role)
--   기대(정책 방향과 비교):
--     SELECT : to authenticated, 승인 교사만(예: 호출자가 approved 이고 대상도 approved) 목록·수 조회
--     INSERT : to authenticated, with check 가 follower_id = auth.uid() 이고 호출자·대상이 모두 approved 이며 자기 구독 아님
--     DELETE : to authenticated, using 이 follower_id = auth.uid() (본인 구독만 취소)
--     UPDATE : 정책 없음(구독 행은 수정할 일이 없음)
--   위험 신호: roles 에 public/anon 포함 / qual 또는 with_check 가 true 뿐 / INSERT 에 follower_id = auth.uid() 가 없음 /
--             승인 상태(verification_status) 조건이 전혀 없음 / UPDATE 정책 존재 / permissive 정책이 서로 겹쳐 더 넓게 열림.
--   참고: SELECT 정책이 "본인 행만" 이면 다른 회원의 구독자 수·목록이 0 으로 보입니다(정책 방향과 불일치).
select policyname, permissive, roles, cmd, qual as using_expr, with_check as with_check_expr
from pg_policies
where schemaname = 'public' and tablename = 'follows'
order by cmd, policyname;

-- 1-8. 테이블 권한(GRANT) 원본 - PUBLIC / anon / authenticated 포함
--   기대: authenticated 에 select, insert, delete 정도. anon 과 PUBLIC 에는 없음. update 는 없거나 있어도 정책이 없어 차단되는 상태.
--   위험 신호: grantee 가 PUBLIC 또는 anon / truncate·references·trigger 권한이 authenticated 에 부여됨.
--   참고: 결과가 "acl 기본값 없음(owner 만)" 1행이면 별도 GRANT 가 없는 상태입니다.
select case when a.grantee is null then '(별도 GRANT 없음: owner 만)'
            when a.grantee = 0 then 'PUBLIC'
            else a.grantee::regrole::text end as grantee,
       a.privilege_type,
       a.is_grantable
from pg_class c
left join lateral aclexplode(c.relacl) a on true
where c.oid = 'public.follows'::regclass
order by 1, 2;

-- 1-9. 실제 유효 권한 확인 (role 상속·PUBLIC 포함)
--   기대: anon 은 모두 false. authenticated 는 select/insert/delete 만 true.
--   위험 신호: anon 에 true 가 하나라도 있음 / authenticated 의 update·truncate 가 true.
select r.role_name,
       has_table_privilege(r.role_name, 'public.follows', 'SELECT')   as can_select,
       has_table_privilege(r.role_name, 'public.follows', 'INSERT')   as can_insert,
       has_table_privilege(r.role_name, 'public.follows', 'UPDATE')   as can_update,
       has_table_privilege(r.role_name, 'public.follows', 'DELETE')   as can_delete,
       has_table_privilege(r.role_name, 'public.follows', 'TRUNCATE') as can_truncate
from (values ('anon'), ('authenticated')) as r(role_name);

-- 1-10. 컬럼 단위 권한(있다면)
--   기대: 0행(컬럼별 별도 GRANT 없음). 행이 있으면 어느 컬럼에 어떤 권한이 있는지 기록해 주세요.
select a.attname as column_name,
       case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as grantee,
       x.privilege_type
from pg_attribute a
cross join lateral aclexplode(a.attacl) x
where a.attrelid = 'public.follows'::regclass and a.attnum > 0 and not a.attisdropped and a.attacl is not null
order by 1, 2, 3;

-- 1-11. 트리거 목록 (INSERT / DELETE 등)과 함수 속성
--   기대: STEP 45 의 notify_on_follow_insert(after insert), notify_on_follow_delete(after delete) 2개, 모두 enabled='O'.
--        함수는 security_definer=true, search_path 고정(proconfig 에 search_path=).
--   위험 신호: 알 수 없는 추가 트리거(특히 before 트리거로 값을 바꾸거나 다른 테이블에 쓰는 것) / disabled('D') 상태 / search_path 미고정 SECURITY DEFINER.
select t.tgname as trigger_name,
       t.tgenabled as enabled,
       pg_get_triggerdef(t.oid) as trigger_def,
       p.oid::regprocedure::text as function_signature,
       p.prosecdef as security_definer,
       p.proconfig as function_settings
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.follows'::regclass and not t.tgisinternal
order by t.tgname;

-- 1-12. Realtime 공개 여부
--   기대: 0행(follows 가 supabase_realtime 에 게시되지 않음). 위험 신호: 1행(구독 변경이 실시간 채널로 노출될 수 있음) /
--        second 쿼리에서 puballtables=true 인 게시.
select pubname, schemaname, tablename from pg_publication_tables where schemaname = 'public' and tablename = 'follows';

-- 1-12b. 전체 테이블 게시 여부
--   기대: puballtables=false. 위험 신호: true.
select pubname, puballtables from pg_publication order by 1;


-- =====================================================================
-- Part 2. public.get_public_profiles
-- =====================================================================

-- 2-1. 시그니처·반환 컬럼·보안 속성 (오버로드가 여럿이면 모두 표시)
--   기대: 1행. 인자 p_user_ids uuid[]. 반환 컬럼은 공개 가능한 값만(id, nickname, school_level, subject 등)이며
--        지역·변경 시각·이메일·승인 상태·학교명 같은 비공개 컬럼이 없음.
--        security_definer=true 면 search_path 가 고정되어 있어야 함(settings 에 search_path 포함).
--   위험 신호: 오버로드가 2개 이상 / 반환에 email·verification_status·region 등 비공개 컬럼 / security_definer=true 인데 search_path 미고정 /
--             volatility 가 volatile(부작용 가능성) / 소유자가 예상 밖 role.
select p.oid::regprocedure::text as signature,
       pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as returns,
       case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security,
       p.proconfig as function_settings,
       case p.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end as volatility,
       p.proowner::regrole::text as owner,
       l.lanname as language
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_language l on l.oid = p.prolang
where n.nspname = 'public' and p.proname = 'get_public_profiles'
order by 1;

-- 2-2. EXECUTE 권한
--   기대: authenticated 만 true. anon 과 PUBLIC 은 false(미로그인 사용자가 회원 정보를 조회할 수 없음).
--   위험 신호: anon_can_execute=true / public_can_execute=true.
select p.oid::regprocedure::text as signature,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'get_public_profiles'
order by 1;

-- 2-2b. 함수 ACL 원본 (PUBLIC 포함)
--   기대: PUBLIC 행이 없고 authenticated(및 postgres/service_role) 만. 위험 신호: grantee=PUBLIC 또는 anon.
select p.oid::regprocedure::text as signature,
       case when a.grantee is null then '(별도 GRANT 없음: PUBLIC 기본 실행 권한 적용)'
            when a.grantee = 0 then 'PUBLIC'
            else a.grantee::regrole::text end as grantee,
       a.privilege_type
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
left join lateral aclexplode(p.proacl) a on true
where n.nspname = 'public' and p.proname = 'get_public_profiles'
order by 1, 2;
-- 참고: "별도 GRANT 없음" 은 PostgreSQL 기본값(PUBLIC 에 EXECUTE)이 그대로라는 뜻이므로 위 2-2 의 anon 값과 함께 판단합니다.

-- 2-3. 함수 정의 전문 (승인 조건·입력 배열 처리 확인)
--   확인할 점: (a) 호출자가 approved 인지 검사하는가 (b) 반환 대상 행을 approved 회원으로 제한하는가
--             (c) p_user_ids 에 임의 ID 를 넣어도 미승인 회원 정보가 반환되지 않는가 (d) 배열 길이 상한이 있는가 (e) 비공개 컬럼을 쓰지 않는가.
--   위험 신호: auth.uid() / verification_status 조건이 전혀 없음 / 입력 배열 그대로 profiles 를 반환 / 대량 ID 입력 제한 없음(추정: 정보 수집 가능성).
select pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'get_public_profiles' and p.prokind = 'f'
order by p.oid;

-- 2-4. 정의 본문에서 키워드 존재 여부 요약 (2-3 의 보조 확인)
--   기대: uses_auth_uid=true, mentions_verification_status=true. 위험 신호: 둘 중 하나라도 false.
select p.oid::regprocedure::text as signature,
       p.prosrc ~* 'auth\.uid\(\)'        as uses_auth_uid,
       p.prosrc ~* 'verification_status'  as mentions_verification_status,
       p.prosrc ~* 'approved'             as mentions_approved,
       p.prosrc ~* 'region|email'         as mentions_region_or_email
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'get_public_profiles'
order by 1;


-- =====================================================================
-- Part 3. 승인 상태 검사
-- =====================================================================

-- 3-1. profiles 의 승인·상태 관련 컬럼
--   기대: verification_status text 가 있음. 정지·탈퇴·차단을 나타내는 별도 컬럼(예: suspended, banned, deleted_at, is_active)이 있는지 확인.
--   위험 신호: 정지 회원을 나타내는 컬럼이 없음 → "정지 회원 접근 제한"은 verification_status 값으로만 표현해야 함(정책 결정 필요).
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
  and (column_name ~* 'status|verif|approv|suspend|ban|block|delet|active|role|admin|teacher')
order by ordinal_position;

-- 3-2. 승인 상태 값 분포 (집계만)
--   기대: 'approved' 외에 대기/반려/정지 등을 나타내는 값이 무엇인지 확인. NULL 은 미승인으로 취급되는지 확인.
--   위험 신호: 'approved' 가 아닌 승인 의미의 값(예: 'verified', 'active')이 섞여 있어 조건식이 일부 회원을 놓침.
select verification_status, count(*) as members
from public.profiles
group by 1
order by 1 nulls first;

-- 3-3. verification_status 값 제한(CHECK)
--   기대: 허용 값을 제한하는 CHECK 가 있거나, 없으면 값 집합을 운영 규칙으로 관리. 0행이어도 3-2 로 실제 값 확인.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~* 'verification_status'
order by 1;

-- 3-4. 승인 상태 변경 권한 (권한 상승 방지)
--   기대: anon / authenticated 모두 update_status=false, insert_status=false.
--   위험 신호: 하나라도 true → 회원이 스스로 승인 상태를 바꿔 구독·익명 영역에 진입 가능(STEP 41/51 게이트가 이미 막고 있어야 함).
select r.role_name,
       has_column_privilege(r.role_name, 'public.profiles', 'verification_status', 'UPDATE') as update_status,
       has_column_privilege(r.role_name, 'public.profiles', 'verification_status', 'INSERT') as insert_status
from (values ('anon'), ('authenticated')) as r(role_name);

-- 3-5. profiles RLS 활성화 및 정책
--   기대: rls_enabled=true. SELECT 정책이 로그인 회원에게 어떤 행을 허용하는지(전체 / 승인 회원만 / 본인만) 확인.
--   위험 신호: rls_enabled=false / roles 에 anon·public 포함 / 미승인 회원 행이 다른 회원에게 보이는 SELECT 정책.
select c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c where c.oid = 'public.profiles'::regclass;

-- 3-5b. profiles 정책 목록
select policyname, permissive, roles, cmd, qual as using_expr, with_check as with_check_expr
from pg_policies
where schemaname = 'public' and tablename = 'profiles'
order by cmd, policyname;

-- 3-6. profiles 트리거 (승인 상태 보호·닉네임 규칙 등)
--   기대: STEP 51 의 닉네임 보호 트리거와 (있다면) 승인 상태 변경 보호 트리거. 위험 신호: 알 수 없는 트리거가 verification_status 를 바꿈.
select t.tgname as trigger_name, t.tgenabled as enabled, pg_get_triggerdef(t.oid) as trigger_def,
       p.oid::regprocedure::text as function_signature, p.prosecdef as security_definer
from pg_trigger t join pg_proc p on p.oid = t.tgfoid
where t.tgrelid = 'public.profiles'::regclass and not t.tgisinternal
order by t.tgname;

-- 3-7. 승인 상태를 참조하는 함수 목록 (이름만)
--   기대: 승인 판정 헬퍼(예: 익명게시판·STEP 47~51 RPC)가 보임. follows 의 정책이 호출하는 헬퍼가 있다면 여기에 나타남.
--   위험 신호: follows 와 관련된 승인 검증 함수가 하나도 없음(구독 경로가 승인 상태를 검증하지 않는다는 간접 증거; 1-7 과 함께 판단).
select n.nspname as schema, p.oid::regprocedure::text as signature, p.prosecdef as security_definer
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f' and p.prosrc ~* 'verification_status'
order by 1, 2;

-- 3-8. 구독자·구독 대상 양쪽 승인 검증 여부 (정책/함수 본문 기준 요약)
--   기대: INSERT 정책 with_check 에 follower 쪽과 following 쪽 승인 확인이 모두 있어야 함(1-7 의 결과와 대조).
--   이 쿼리는 INSERT 정책식에서 키워드를 찾는 보조 요약이며, 최종 판단은 1-7 의 식 전문으로 합니다.
select policyname,
       coalesce(with_check, '') ~* 'auth\.uid\(\)'        as check_uses_auth_uid,
       coalesce(with_check, '') ~* 'follower_id'           as check_mentions_follower,
       coalesce(with_check, '') ~* 'following_id'          as check_mentions_following,
       coalesce(with_check, '') ~* 'verification_status|approved|is_approved|is_teacher' as check_mentions_approval
from pg_policies
where schemaname = 'public' and tablename = 'follows' and cmd in ('INSERT', 'ALL')
order by policyname;


-- =====================================================================
-- Part 4. 기존 알림 연동 (STEP 45 / 46 / 48)
-- =====================================================================

-- 4-1. 구독 알림 중복 방지 인덱스
--   기대: notifications_follow_unique 가 (actor_id, recipient_id) where kind='follow' 부분 UNIQUE 인덱스.
--   위험 신호: 0행(구독/취소 반복 시 알림 중복 생성 가능).
select indexname, indexdef from pg_indexes
where schemaname = 'public' and tablename = 'notifications' and indexname = 'notifications_follow_unique';

-- 4-2. notifications 제약 (종류·형태)
--   기대: kind 에 'follow' 포함(STEP 48 적용 후에는 'message' 도 포함), 구독 알림은 post_id / comment_id 가 null 인 형태.
--   위험 신호: 'follow' 가 kind 제약에 없음 / 형태 제약에 follow 가 없음.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.notifications'::regclass and contype = 'c'
order by 1;

-- 4-3. 구독 알림 트리거 함수 정의 전문
--   확인할 점: insert 트리거가 자기 구독을 제외하고 on conflict do nothing 으로 중복을 막는가 / 실패해도 구독 자체는 취소하지 않는가(예외 처리) /
--             delete 트리거가 "구독 취소 시 기존 알림을 삭제"하는가(읽은 알림 포함 여부) / SECURITY DEFINER + search_path 고정.
--   기대: STEP 45 SQL 과 동일. 위험 신호: 저장소와 다른 정의 / 예외 처리 없음.
select p.proname as function_name, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind = 'f' and p.proname in ('notify_on_follow_insert', 'notify_on_follow_delete')
order by p.proname;

-- 4-4. 트리거 함수 EXECUTE 권한 (앱 role 이 직접 호출하지 못해야 함)
--   기대: anon / authenticated 모두 false. 위험 신호: true.
select p.oid::regprocedure::text as signature,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('notify_on_follow_insert', 'notify_on_follow_delete')
order by 1;

-- 4-5. 구독 행과 구독 알림의 일치 현황 (건수만)
--   기대: follows_without_notification 과 stale_notifications 가 모두 0 이거나, 0 이 아니면 STEP 45 적용 이전 구독/알림 삭제 이력으로 설명 가능해야 함.
--   위험 신호: stale_notifications>0 (구독이 없는데 알림이 남음 - 취소 시 삭제 트리거가 동작하지 않았다는 증거).
select (select count(*) from public.notifications where kind = 'follow') as follow_notifications,
       (select count(*) from public.follows) as follows_rows,
       (select count(*) from public.follows f
         where f.follower_id <> f.following_id
           and not exists (select 1 from public.notifications n
                           where n.kind = 'follow' and n.actor_id = f.follower_id and n.recipient_id = f.following_id)) as follows_without_notification,
       (select count(*) from public.notifications n
         where n.kind = 'follow'
           and not exists (select 1 from public.follows f
                           where f.follower_id = n.actor_id and f.following_id = n.recipient_id)) as stale_notifications;


-- =====================================================================
-- Part 5. 익명 영역과 구독 관계의 분리
-- =====================================================================

-- 5-1. follows 를 참조하는 함수·뷰 (이름만)
--   기대: STEP 45 알림 트리거 함수, (있다면) 피드/프로필 관련 공개 함수만. anon_private 스키마의 객체는 없어야 함.
--   위험 신호: schema 가 anon_private 이거나, 익명 글·댓글을 다루는 함수/뷰가 follows 를 참조.
select 'function' as kind, n.nspname as schema, p.oid::regprocedure::text as name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f' and p.prosrc ~* '\mfollows\M'
union all
select 'view', schemaname, viewname
from pg_views
where schemaname not in ('pg_catalog', 'information_schema') and definition ~* '\mfollows\M'
order by 1, 2, 3;

-- 5-2. anon_private 테이블이 public.follows / public.profiles / auth.users 를 외래키로 참조하는지 (건수·대상 테이블 이름만)
--   기대: 0행(익명 작성자 매핑이 공개 프로필·구독과 DB 차원에서 연결되지 않음).
--   참고: 작성자 매핑 테이블이 auth.users 를 참조하는 것은 STEP 41 의 설계일 수 있습니다. 이 경우 follows 를 참조하는 행만 위험 신호입니다.
--   위험 신호: referenced_table 에 follows 가 나타남.
select c.conrelid::regclass::text as anon_table,
       c.confrelid::regclass::text as referenced_table,
       c.conname
from pg_constraint c
join pg_class t on t.oid = c.conrelid
join pg_namespace n on n.oid = t.relnamespace
where c.contype = 'f' and n.nspname = 'anon_private'
order by 1, 2;

-- 5-3. 앱 role 의 anon_private 접근 권한 (분리 상태 기록용)
--   기대: anon / authenticated 모두 schema_usage=false. 위험 신호: true.
select r.role_name, has_schema_privilege(r.role_name, 'anon_private', 'USAGE') as schema_usage
from (values ('anon'), ('authenticated')) as r(role_name);


-- =====================================================================
-- 제출 방법
-- =====================================================================
--   * 위 번호(1-1 ~ 5-3, 1-12b / 2-2b / 3-5b 포함)의 결과를 번호와 함께 텍스트로 붙여 넣어 전달해 주세요. (스크린샷보다 텍스트가 정확합니다.)
--   * 2-3, 4-3 의 함수 본문은 길어도 전체를 복사해 주세요.
--   * 1-5, 1-6, 3-2, 4-5 는 집계 숫자만 나오며 회원 정보는 포함되지 않습니다.
--   * 이 파일은 읽기 전용입니다. 실행해도 DB 가 바뀌지 않으며, 점검 결과를 받은 뒤에만 STEP 52 DB 보강 여부를 확정합니다.
