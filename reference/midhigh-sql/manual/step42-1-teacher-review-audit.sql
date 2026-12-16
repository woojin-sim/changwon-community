-- =====================================================================
-- MIDHIGH STEP 42-1 - 교사 인증 승인 경로 읽기 전용 보안 점검 (결과 표 1개)
--
-- 상태: 작성만 완료. 실행 여부는 사용자가 결정합니다.
-- 성격: 아래에는 SELECT 문장 1개만 있습니다. INSERT/UPDATE/DELETE/DDL/GRANT/REVOKE/SET 이 없고,
--       review_teacher_request 를 포함한 어떤 RPC 도 호출하지 않습니다(카탈로그 조회와 건수 집계만).
--       6·7 구역의 건수 집계는 query_to_xml 안의 SELECT 문자열로만 실행되며, 필요한 컬럼이 실제로 있을 때만 실행됩니다.
-- 실행: Supabase SQL Editor 에 이 파일 전체를 붙여 넣고 Run 한 번. 결과 표 1개(k 순)가 나옵니다.
--       결과는 Export(CSV) 또는 전체 복사로 전달하십시오.
-- 개인정보: 회원 ID·이메일·닉네임은 출력하지 않습니다(건수만). 단, 함수 정의(1-08, 2-90)와 RLS 정책식(4-x-8-xx)에
--       UUID 가 하드코딩되어 있으면 그대로 보이므로 공유 전에 확인하십시오.
-- 결과 열: k(정렬 키) / area / item / value / expected / verdict
--   verdict  OK=기대와 일치 / RISK=승인 권한을 열면 안 되는 상태 / CHECK=사람이 value 를 읽고 판단 /
--            INFO=참고 / MISSING=대상 객체 없음 / SKIP=필요 컬럼이 없어 집계 생략
--   1-1x 정규식 힌트는 '필요조건' 확인용일 뿐 안전 증명이 아닙니다. 최종 판단은 1-08 정의 전문으로 합니다.
-- 실행 역할: postgres (SQL Editor 기본). 다른 역할이면 일부 카탈로그·건수 조회가 권한 오류로 실패할 수 있습니다.
-- =====================================================================
with
roles as (
  select (select oid from pg_roles where rolname = 'anon')          as anon_oid,
         (select oid from pg_roles where rolname = 'authenticated') as auth_oid
),
fn as (
  select p.oid, p.proowner, p.prosecdef, p.proconfig, p.proacl, p.prokind, p.provolatile,
         l.lanname, o.rolname as owner, o.rolsuper, o.rolbypassrls,
         pg_get_functiondef(p.oid) as def
  from pg_proc p
  join pg_language l on l.oid = p.prolang
  join pg_roles o on o.oid = p.proowner
  where p.oid = to_regprocedure('public.review_teacher_request(uuid,text)')
),
f as (
  select fn.*,
         has_function_privilege(r.anon_oid, fn.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, fn.oid, 'EXECUTE') as auth_exec,
         exists (select 1 from aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) a
                 where a.grantee = 0 and a.privilege_type = 'EXECUTE')   as public_exec
  from roles r left join fn on true
),
h as (
  select f.def ~* 'auth\.uid\s*\(\s*\)'                                        as uses_uid,
         f.def ~* 'midhigh_admins'                                              as uses_admins,
         f.def ~* '\m(current_user|session_user|current_role)\M'               as uses_current_user,
         f.def ~* '(user_metadata|raw_user_meta_data)'                          as uses_user_meta,
         f.def ~* '(auth\.jwt\s*\(|request\.jwt)'                               as uses_jwt,
         f.def ~* '\mexecute\M'                                                 as uses_dynamic,
         f.def ~* '''approved''' and f.def ~* '''rejected'''                    as has_decisions,
         f.def ~* '''pending'''                                                 as has_pending,
         f.def ~* 'for\s+(no\s+key\s+)?update'                                  as has_row_lock,
         f.def ~* '(\mfound\M|get\s+diagnostics|row_count)'                     as checks_rowcount,
         f.def ~* 'teacher_identity_checks'                                     as uses_identity,
         f.def ~* 'verification_status'                                         as sets_profile,
         f.def ~* 'insert\s+into\s+[a-z0-9_."]*(audit|log|history|review)'      as writes_audit,
         f.def ~* 'exception\s+when'                                            as has_exception_block,
         f.def ~* '(\mcommit\M|\mrollback\M|dblink|pg_background|net\.http)'    as non_atomic_call
  from f
),
g as (
  select exists (select 1 from pg_trigger t
                 where t.tgrelid = to_regclass('public.teacher_verification_requests')
                   and t.tgname = 'midhigh_no_self_review'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_review()')
                   and t.tgenabled in ('O', 'A')) as guard_review,
         exists (select 1 from pg_trigger t
                 where t.tgrelid = to_regclass('public.teacher_identity_checks')
                   and t.tgname = 'midhigh_no_self_identity_check'
                   and t.tgfoid = to_regprocedure('public.midhigh_block_self_identity_check()')
                   and t.tgenabled in ('O', 'A')) as guard_identity
),
s0 as (
  select '0-01' as k, '0 개요' as area, '점검 시각 / 서버 버전 / DB' as item,
         format('%s / %s / %s', now(), current_setting('server_version'), current_database()) as value,
         'STEP 42-1 읽기 전용 점검' as expected, 'INFO' as verdict
),
s1 as (
  select v.* from f cross join h cross join g cross join lateral (values
    ('1-01', '1 승인 RPC', 'review_teacher_request 오버로드 (모든 스키마)',
     (select coalesce(string_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ', '
                                 order by n.nspname, p.oid), '없음')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'review_teacher_request'),
     'public.review_teacher_request(uuid, text) 1개뿐',
     case when f.oid is null then 'MISSING'
          when (select count(*) from pg_proc where proname = 'review_teacher_request') = 1 then 'OK' else 'RISK' end),
    ('1-02', '1 승인 RPC', 'SECURITY DEFINER', f.prosecdef::text, 'true',
     case when f.oid is null then 'MISSING' when f.prosecdef then 'OK' else 'RISK' end),
    ('1-03', '1 승인 RPC', '소유자 / superuser / bypassrls',
     format('%s / super=%s / bypassrls=%s', f.owner, f.rolsuper::text, f.rolbypassrls::text),
     'postgres (RLS 를 우회하므로 함수 본문 검사가 유일한 방어선)',
     case when f.oid is null then 'MISSING' when f.owner = 'postgres' then 'INFO' else 'CHECK' end),
    ('1-04', '1 승인 RPC', 'search_path (proconfig)', coalesce(array_to_string(f.proconfig, ' | '), '설정 없음'),
     'search_path="" (모든 객체 스키마 명시) 권장',
     case when f.oid is null then 'MISSING'
          when f.proconfig @> array['search_path=""'] then 'OK'
          when exists (select 1 from unnest(f.proconfig) c where c like 'search_path=%') then 'CHECK'
          else 'RISK' end),
    ('1-05', '1 승인 RPC', 'EXECUTE (anon / authenticated / PUBLIC) + ACL',
     format('anon=%s authenticated=%s PUBLIC=%s | acl=%s', f.anon_exec::text, f.auth_exec::text, f.public_exec::text,
            coalesce(f.proacl::text, 'NULL(기본값=PUBLIC EXECUTE)')),
     'anon=false authenticated=false PUBLIC=false (승인 권한을 열기 전 현재 상태)',
     case when f.oid is null then 'MISSING'
          when f.anon_exec or f.auth_exec or f.public_exec then 'RISK' else 'OK' end),
    ('1-06', '1 승인 RPC', '언어 / 변동성 / 종류', format('%s / %s / %s', f.lanname, f.provolatile, f.prokind),
     'plpgsql / v / f', case when f.oid is null then 'MISSING' else 'INFO' end),
    ('1-07', '1 승인 RPC', '정의 md5', md5(f.def), 'STEP 41-A Part A 의 step41a.def_md5 와 같아야 함', 'INFO'),
    ('1-08', '1 승인 RPC', '정의 전문 (사람 검토 필수)', f.def, '1-1x 점검표를 정의에서 직접 확인',
     case when f.oid is null then 'MISSING' else 'CHECK' end),
    ('1-10', '1 승인 RPC 힌트', '호출자 = auth.uid()', h.uses_uid::text, 'true',
     case when h.uses_uid is null then 'MISSING' when h.uses_uid then 'CHECK' else 'RISK' end),
    ('1-11', '1 승인 RPC 힌트', 'midhigh_admins 로 관리자 판정', h.uses_admins::text, 'true (NULL 에도 거절되는 EXISTS 형태)',
     case when h.uses_admins is null then 'MISSING' when h.uses_admins then 'CHECK' else 'RISK' end),
    ('1-12', '1 승인 RPC 힌트', 'current_user/session_user 사용 (definer 안에서는 소유자로 평가)', h.uses_current_user::text, 'false',
     case when h.uses_current_user is null then 'MISSING' when h.uses_current_user then 'RISK' else 'OK' end),
    ('1-13', '1 승인 RPC 힌트', 'user_metadata / JWT 기반 판정',
     format('user_metadata=%s jwt=%s', h.uses_user_meta::text, h.uses_jwt::text),
     'user_metadata=false (회원이 직접 수정 가능한 값)',
     case when h.uses_user_meta is null then 'MISSING' when h.uses_user_meta then 'RISK'
          when h.uses_jwt then 'CHECK' else 'OK' end),
    ('1-14', '1 승인 RPC 힌트', '동적 SQL (EXECUTE)', h.uses_dynamic::text, 'false (있다면 입력은 USING 또는 %L/%I 로만)',
     case when h.uses_dynamic is null then 'MISSING' when h.uses_dynamic then 'CHECK' else 'OK' end),
    ('1-15', '1 승인 RPC 힌트', 'p_decision 허용값 approved/rejected', h.has_decisions::text, 'true (그 외 값은 거절)',
     case when h.has_decisions is null then 'MISSING' when h.has_decisions then 'CHECK' else 'RISK' end),
    ('1-16', '1 승인 RPC 힌트', 'pending 확인 + 동시 처리 방지',
     format('pending=%s for_update=%s found/row_count=%s', h.has_pending::text, h.has_row_lock::text, h.checks_rowcount::text),
     'pending=true 이고 (for_update=true 또는 조건부 UPDATE 후 found 확인)',
     case when h.has_pending is null then 'MISSING'
          when h.has_pending and (h.has_row_lock or h.checks_rowcount) then 'CHECK' else 'RISK' end),
    ('1-17', '1 승인 RPC 힌트', '승인 전 teacher_identity_checks 확인', h.uses_identity::text, 'true (해당 신청의 기록)',
     case when h.uses_identity is null then 'MISSING' when h.uses_identity then 'CHECK' else 'RISK' end),
    ('1-18', '1 승인 RPC 힌트', '같은 함수에서 profiles.verification_status 갱신', h.sets_profile::text,
     'true (false 이면 3 구역 트리거가 같은 트랜잭션에서 동기화하는지 확인)',
     case when h.sets_profile is null then 'MISSING' else 'CHECK' end),
    ('1-19', '1 승인 RPC 힌트', '감사 기록 INSERT', h.writes_audit::text,
     'true (false 이면 3 구역 트리거 또는 5 구역 감사 구조 확인)',
     case when h.writes_audit is null then 'MISSING' else 'CHECK' end),
    ('1-20', '1 승인 RPC 힌트', 'EXCEPTION WHEN 블록 (오류를 삼키면 일부만 반영될 수 있음)', h.has_exception_block::text,
     'false 또는 블록 안에서 다시 raise',
     case when h.has_exception_block is null then 'MISSING' when h.has_exception_block then 'CHECK' else 'OK' end),
    ('1-21', '1 승인 RPC 힌트', '트랜잭션 밖 부수효과 (commit/rollback/dblink/pg_background/net.http)', h.non_atomic_call::text,
     'false', case when h.non_atomic_call is null then 'MISSING' when h.non_atomic_call then 'CHECK' else 'OK' end),
    ('1-22', '1 승인 RPC 힌트', '관리자 본인 신청 승인 차단',
     '정규식으로 판정할 수 없음: 1-08 에서 신청 행의 user_id = auth.uid() 이면 거절하는 분기를 확인 (6-02 와 함께 판단). STEP 42-2 실DB 감사: 분기 없음 → 1-23 가드',
     '거절 분기 있음 또는 1-23 OK', case when f.oid is null then 'MISSING' else 'CHECK' end),
    ('1-23', '1 승인 RPC', 'STEP 42-2 본인 신청 심사·신분 확인 차단 가드 (트리거 2개)',
     format('midhigh_no_self_review=%s midhigh_no_self_identity_check=%s', g.guard_review::text, g.guard_identity::text),
     '둘 다 true (scripts/sql/step42-2-self-review-guard.sql 적용, 활성 상태)',
     case when g.guard_review and g.guard_identity then 'OK' else 'RISK' end)
  ) v(k, area, item, value, expected, verdict)
),
rel as (
  select p.oid, n.nspname, p.proname, p.prosecdef, p.proconfig, p.prosrc,
         pg_get_userbyid(p.proowner) as owner,
         p.prorettype = 'trigger'::regtype as is_trigger,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+[a-z0-9_."]*(profiles|teacher_verification_requests|teacher_identity_checks|midhigh_admins)\M'
           as writes
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join roles r
  where n.nspname not in ('pg_catalog', 'information_schema')
    and p.prokind = 'f'
    and not (n.nspname = 'public' and p.proname = 'review_teacher_request')
    and p.prosrc ~* '(verification_status|teacher_verification_requests|teacher_identity_checks|midhigh_admins|raw_user_meta_data)'
    and not exists (select 1 from pg_depend d
                    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
s2 as (
  select '2-00' as k, '2 관련 함수 (다른 변경 경로)' as area,
         '인증 상태·관리자·신분 확인 테이블 또는 가입 메타데이터를 다루는 함수 수' as item,
         count(*)::text as value, '아래 각 행 검토' as expected, 'INFO' as verdict
  from rel
  union all
  select '2-' || lpad(row_number() over (order by rel.nspname, rel.proname, rel.oid)::text, 2, '0'),
         '2 관련 함수 (다른 변경 경로)',
         rel.nspname || '.' || rel.proname || '(' || pg_get_function_identity_arguments(rel.oid) || ')',
         format('secdef=%s owner=%s config=%s anon_exec=%s auth_exec=%s trigger_fn=%s writes=%s md5=%s',
                rel.prosecdef::text, rel.owner, coalesce(array_to_string(rel.proconfig, ' | '), '-'),
                rel.anon_exec::text, rel.auth_exec::text, rel.is_trigger::text, rel.writes::text, md5(rel.prosrc)),
         '회원이 실행 가능하고 writes=true 이면 관리자 검사 확인; 가입 트리거는 메타데이터로 인증 상태를 정하지 않아야 함',
         case when rel.is_trigger and rel.prosrc ~* 'raw_user_meta_data' and rel.prosrc ~* 'verification_status' then 'RISK'
              when not rel.is_trigger and rel.writes and (rel.anon_exec or rel.auth_exec) then 'CHECK'
              else 'INFO' end
  from rel
  union all
  select '2-90', '2 관련 함수 (다른 변경 경로)',
         'record_teacher_identity_check 정의 전문 (신분 확인 기록 = 승인 전제조건)',
         coalesce(string_agg(format('-- auth_exec=%s anon_exec=%s', has_function_privilege(r.auth_oid, p.oid, 'EXECUTE')::text,
                                    has_function_privilege(r.anon_oid, p.oid, 'EXECUTE')::text)
                             || E'\n' || pg_get_functiondef(p.oid), E'\n\n' order by p.oid), '없음'),
         '관리자 검사(auth.uid() ∈ midhigh_admins), pending 신청만, 본인 신청 기록 차단, 확인자 = auth.uid()',
         case when count(p.oid) = 0 then 'MISSING' else 'CHECK' end
  from roles r
  left join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check'
),
tbl as (
  select x.ord, x.name, to_regclass(x.name) as oid
  from (values (1, 'public.midhigh_admins'), (2, 'public.teacher_verification_requests'),
               (3, 'public.teacher_identity_checks'), (4, 'public.profiles')) x(ord, name)
),
tp as (
  select t.ord, t.name, t.oid, c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
         pg_get_userbyid(c.relowner) as owner,
         has_any_column_privilege(r.auth_oid, t.oid, 'SELECT') as a_sel,
         has_any_column_privilege(r.auth_oid, t.oid, 'INSERT') as a_ins,
         has_any_column_privilege(r.auth_oid, t.oid, 'UPDATE') as a_upd,
         has_table_privilege(r.auth_oid, t.oid, 'DELETE')      as a_del,
         has_table_privilege(r.auth_oid, t.oid, 'TRUNCATE')    as a_trn,
         has_any_column_privilege(r.anon_oid, t.oid, 'SELECT') as n_sel,
         has_any_column_privilege(r.anon_oid, t.oid, 'INSERT') as n_ins,
         has_any_column_privilege(r.anon_oid, t.oid, 'UPDATE') as n_upd,
         has_table_privilege(r.anon_oid, t.oid, 'DELETE')      as n_del,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('a', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_ins_pol,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('w', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_upd_pol,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('d', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_del_pol,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('a', 'w', 'd', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.anon_oid])) as n_write_pol,
         (select string_agg(a.attname, ',' order by a.attnum) from pg_attribute a
           where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
             and has_column_privilege(r.auth_oid, t.oid, a.attnum, 'INSERT')) as a_ins_cols,
         (select string_agg(a.attname, ',' order by a.attnum) from pg_attribute a
           where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
             and has_column_privilege(r.auth_oid, t.oid, a.attnum, 'UPDATE')) as a_upd_cols,
         (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                            || case when a.attnotnull then ' not null' else '' end
                            || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''), ', ' order by a.attnum)
            from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
           where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) as cols,
         (select string_agg(cn.conname || ': ' || pg_get_constraintdef(cn.oid), ' | ' order by cn.conname)
            from pg_constraint cn where cn.conrelid = t.oid) as cons
  from tbl t cross join roles r left join pg_class c on c.oid = t.oid
),
te as (
  select tp.*,
         tp.a_ins and (not tp.rls or tp.a_ins_pol) as a_ins_eff,
         tp.a_upd and (not tp.rls or tp.a_upd_pol) as a_upd_eff,
         tp.a_del and (not tp.rls or tp.a_del_pol) as a_del_eff,
         (tp.n_ins or tp.n_upd or tp.n_del) and (not tp.rls or tp.n_write_pol) as n_write_eff
  from tp
),
s4 as (
  select v.* from te cross join lateral (values
    ('4-' || te.ord || '-1', '4 테이블 ' || te.name, 'RLS / FORCE RLS / 소유자',
     case when te.oid is null then '없음'
          else format('rls=%s force=%s owner=%s', te.rls::text, te.force_rls::text, te.owner) end,
     'rls=true',
     case when te.oid is null then 'MISSING' when te.rls then 'OK' else 'RISK' end),
    ('4-' || te.ord || '-2', '4 테이블 ' || te.name, 'authenticated GRANT (INSERT/UPDATE 는 컬럼 단위 GRANT 포함)',
     format('SELECT=%s INSERT=%s UPDATE=%s DELETE=%s TRUNCATE=%s',
            te.a_sel::text, te.a_ins::text, te.a_upd::text, te.a_del::text, te.a_trn::text),
     case when te.name in ('public.midhigh_admins', 'public.teacher_identity_checks')
            then '쓰기 GRANT 없음 (RLS 가 막더라도 GRANT 가 있으면 STEP 41-A Part A 게이트가 중단 → REVOKE 필요)'
          else '쓰기 GRANT 는 RLS 가 막아야 함 (4-x-4). TRUNCATE 는 RLS 대상이 아니지만 PostgREST 로는 호출 불가' end,
     case when te.oid is null then 'MISSING'
          when te.name in ('public.midhigh_admins', 'public.teacher_identity_checks')
            then case when te.a_ins or te.a_upd or te.a_del or te.a_trn then 'CHECK' else 'OK' end
          else 'INFO' end),
    ('4-' || te.ord || '-3', '4 테이블 ' || te.name, 'anon GRANT / 쓰기 경로 존재',
     format('SELECT=%s INSERT=%s UPDATE=%s DELETE=%s | 쓰기 경로=%s',
            te.n_sel::text, te.n_ins::text, te.n_upd::text, te.n_del::text, te.n_write_eff::text),
     '쓰기 경로=false',
     case when te.oid is null then 'MISSING' when te.n_write_eff then 'RISK' else 'OK' end),
    ('4-' || te.ord || '-4', '4 테이블 ' || te.name, 'authenticated 쓰기 경로 존재 (GRANT 그리고 (RLS 꺼짐 또는 허용 정책 존재))',
     format('INSERT=%s UPDATE=%s DELETE=%s', te.a_ins_eff::text, te.a_upd_eff::text, te.a_del_eff::text),
     case te.name
       when 'public.midhigh_admins' then 'INSERT=false UPDATE=false DELETE=false (회원이 스스로 관리자가 될 수 없어야 함)'
       when 'public.teacher_identity_checks' then 'INSERT=false UPDATE=false DELETE=false (기록은 관리자 RPC 로만)'
       when 'public.teacher_verification_requests'
         then 'INSERT=true 는 신청용(정책이 user_id=auth.uid() 와 status=pending 을 강제해야 함), UPDATE=false DELETE=false'
       else '4-4-5 에서 verification_status 를 INSERT/UPDATE 할 수 없어야 함'
     end,
     case when te.oid is null then 'MISSING'
          when te.name in ('public.midhigh_admins', 'public.teacher_identity_checks')
            then case when te.a_ins_eff or te.a_upd_eff or te.a_del_eff then 'RISK' else 'OK' end
          when te.name = 'public.teacher_verification_requests'
            then case when te.a_upd_eff or te.a_del_eff then 'RISK' when te.a_ins_eff then 'CHECK' else 'OK' end
          else 'INFO' end),
    ('4-' || te.ord || '-5', '4 테이블 ' || te.name, 'authenticated 가 INSERT / UPDATE 할 수 있는 컬럼 (GRANT 기준)',
     format('INSERT: %s | UPDATE: %s', coalesce(te.a_ins_cols, '-'), coalesce(te.a_upd_cols, '-')),
     case te.name
       when 'public.profiles'
         then 'verification_status 가 INSERT/UPDATE 목록에 없음 (GRANT 만 있어도 Part A 게이트 중단 → REVOKE 필요)'
       when 'public.teacher_verification_requests'
         then '검토 결과 컬럼(검토자·검토 시각 등)은 INSERT/UPDATE 목록에 없어야 함. status 가 UPDATE 목록에 있으면 Part A 게이트 중단'
       else '참고 (실제 가능 여부는 4-x-4)'
     end,
     case when te.oid is null then 'MISSING'
          when te.name = 'public.profiles' then
            case when coalesce(te.a_upd_cols, '') ~ '(^|,)verification_status(,|$)' and te.a_upd_eff then 'RISK'
                 when coalesce(te.a_ins_cols, '') ~ '(^|,)verification_status(,|$)' and te.a_ins_eff then 'CHECK'
                 when coalesce(te.a_ins_cols, '') || ',' || coalesce(te.a_upd_cols, '') ~ '(^|,)verification_status(,|$)'
                   then 'CHECK'
                 else 'OK' end
          when te.name = 'public.teacher_verification_requests'
               and (te.a_ins_eff or coalesce(te.a_upd_cols, '') ~ '(^|,)status(,|$)') then 'CHECK'
          else 'INFO' end),
    ('4-' || te.ord || '-6', '4 테이블 ' || te.name, '컬럼 구조', coalesce(te.cols, '-'),
     '감사·검토 컬럼 존재 여부 확인', case when te.oid is null then 'MISSING' else 'INFO' end),
    ('4-' || te.ord || '-7', '4 테이블 ' || te.name, '제약조건', coalesce(te.cons, '-'),
     '상태 CHECK, 신청 FK(삭제 제한 여부), 중복 방지 UNIQUE', case when te.oid is null then 'MISSING' else 'INFO' end)
  ) v(k, area, item, value, expected, verdict)
),
s4p as (
  select '4-' || t.ord || '-8-00' as k, '4 테이블 ' || t.name as area, 'RLS 정책 수' as item,
         count(p.policyname)::text as value, '아래 정책별 행 확인' as expected, 'INFO' as verdict
  from tbl t left join pg_policies p on p.schemaname || '.' || p.tablename = t.name
  group by t.ord, t.name
  union all
  select '4-' || t.ord || '-8-' || lpad(row_number() over (partition by t.ord order by p.policyname)::text, 2, '0'),
         '4 테이블 ' || t.name, 'RLS 정책 ' || p.policyname,
         format('%s %s roles=%s | USING: %s | WITH CHECK: %s',
                p.permissive, p.cmd, p.roles::text, coalesce(p.qual, '-'), coalesce(p.with_check, '-')),
         '쓰기 정책이 회원에게 상태·관리자·확인 기록 변경을 허용하지 않는지',
         'CHECK'
  from tbl t join pg_policies p on p.schemaname || '.' || p.tablename = t.name
),
s3 as (
  select '3-00' as k, '3 트리거' as area, '관련 테이블 + auth.users 의 사용자 트리거 수' as item,
         count(*)::text as value, '아래 각 행 검토' as expected, 'INFO' as verdict
  from pg_trigger t
  where not t.tgisinternal
    and t.tgrelid in (select oid from tbl where oid is not null union all select to_regclass('auth.users'))
  union all
  select '3-' || lpad(row_number() over (order by c.oid::regclass::text, t.tgname)::text, 2, '0'),
         '3 트리거',
         c.oid::regclass::text || ' / ' || t.tgname,
         format('enabled=%s fn=%s secdef=%s | %s', t.tgenabled, p.oid::regprocedure::text, p.prosecdef::text,
                pg_get_triggerdef(t.oid)),
         '인증 상태 동기화·감사 기록 트리거 확인. auth.users 트리거는 가입 메타데이터로 verification_status 를 정하지 않아야 함',
         'CHECK'
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_proc p on p.oid = t.tgfoid
  where not t.tgisinternal
    and t.tgrelid in (select oid from tbl where oid is not null union all select to_regclass('auth.users'))
),
aud as (
  select c.oid, n.nspname || '.' || c.relname as name, c.relkind, c.relrowsecurity as rls,
         has_any_column_privilege(r.auth_oid, c.oid, 'INSERT') as a_ins,
         has_any_column_privilege(r.auth_oid, c.oid, 'UPDATE') as a_upd,
         has_table_privilege(r.auth_oid, c.oid, 'DELETE')      as a_del,
         exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polpermissive and p.polcmd in ('a', 'w', 'd', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_write_pol,
         (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
            from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as cols
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join roles r
  where c.relkind in ('r', 'p', 'v', 'm')
    and n.nspname <> all (array['pg_catalog', 'information_schema', 'auth', 'storage', 'realtime', '_realtime',
                                'supabase_functions', 'supabase_migrations', 'extensions', 'graphql', 'graphql_public',
                                'vault', 'pgsodium', 'pgsodium_masks', 'net', 'cron', 'pgbouncer', '_analytics', 'pgmq',
                                'anon_private'])
    and n.nspname !~ '^pg_'
    and c.relname ~* '(audit|log|history|review|decision|approval)'
),
s5 as (
  select '5-00' as k, '5 감사 기록' as area,
         '감사 후보 테이블·뷰 수 (이름에 audit/log/history/review/decision/approval)' as item,
         count(*)::text as value,
         '1개 이상: 승인자(auth.uid())·시각·결정·이전/이후 상태·신청 ID 를 회원이 쓸 수 없게 기록' as expected,
         case when count(*) = 0 then 'RISK' else 'CHECK' end as verdict
  from aud
  union all
  select '5-' || lpad(row_number() over (order by aud.name)::text, 2, '0'), '5 감사 기록',
         aud.name || ' (relkind=' || aud.relkind::text || ')',
         format('rls=%s | authenticated GRANT INSERT=%s UPDATE=%s DELETE=%s 쓰기정책=%s | rows=%s | cols: %s',
                aud.rls::text, aud.a_ins::text, aud.a_upd::text, aud.a_del::text, aud.a_write_pol::text,
                case when aud.relkind in ('r', 'p') and has_table_privilege(aud.oid, 'SELECT') then
                  substring(query_to_xml(format('select count(*) as c from %s', aud.oid::regclass), false, true, '')::text
                            from '<c>([^<]*)</c>')
                when aud.relkind in ('r', 'p') then 'SELECT 권한 없음'
                else '-' end,
                coalesce(aud.cols, '-')),
         '회원 쓰기 불가 (append-only), 승인 RPC 와 같은 트랜잭션에서 기록',
         case when aud.relkind in ('r', 'p') and (aud.a_ins or aud.a_upd or aud.a_del) and (not aud.rls or aud.a_write_pol)
              then 'RISK' else 'CHECK' end
  from aud
),
colx as (
  select x.tbl, x.col,
         exists (select 1 from pg_attribute a
                 where a.attrelid = to_regclass(x.tbl) and a.attname = x.col and a.attnum > 0 and not a.attisdropped)
         and has_table_privilege(to_regclass(x.tbl), 'SELECT') as ok
  from (values ('public.midhigh_admins', 'user_id'),
               ('public.teacher_verification_requests', 'id'),
               ('public.teacher_verification_requests', 'user_id'),
               ('public.teacher_verification_requests', 'status'),
               ('public.teacher_identity_checks', 'request_id'),
               ('public.profiles', 'id'),
               ('public.profiles', 'verification_status')) x(tbl, col)
),
ck as (
  select bool_and(ok) as ok, string_agg(case when not ok then tbl || '.' || col end, ', ') as missing from colx
),
q as (
  select v.k, v.area, v.item,
         case when ck.ok then substring(query_to_xml(v.sql, false, true, '')::text from '<c>([^<]*)</c>')
              else 'SKIP: 컬럼 없음 또는 SELECT 권한 없음 ' || ck.missing end as value,
         v.expected, v.mode
  from ck cross join (values
    ('6-01', '6 본인 승인 노출', '관리자 수 (ID 는 출력하지 않음)',
     $q$select count(*) as c from public.midhigh_admins$q$,
     '1명 이상', 'info'),
    ('6-02', '6 본인 승인 노출', '본인 인증 신청이 있는 관리자 수 (신청 상태별)',
     $q$select coalesce(string_agg(s || '=' || n, ', ' order by s), 'none') as c
        from (select coalesce(r.status, 'NULL') as s, count(distinct r.user_id) as n
                from public.teacher_verification_requests r
               where r.user_id in (select a.user_id from public.midhigh_admins a)
               group by 1) x$q$,
     'none 이 아니면 RPC 의 본인 승인 차단이 반드시 필요', 'self'),
    ('6-03', '6 본인 승인 노출', 'verification_status=approved 인 관리자 수',
     $q$select count(*) as c from public.profiles p
        where p.verification_status = 'approved' and p.id in (select a.user_id from public.midhigh_admins a)$q$,
     '참고', 'info'),
    ('7-01', '7 상태 일관성', '신청 상태 분포',
     $q$select coalesce(string_agg(s || '=' || n, ', ' order by s), 'none') as c
        from (select coalesce(status, 'NULL') as s, count(*) as n from public.teacher_verification_requests group by 1) x$q$,
     '참고', 'info'),
    ('7-02', '7 상태 일관성', '회원 verification_status 분포',
     $q$select coalesce(string_agg(s || '=' || n, ', ' order by s), 'none') as c
        from (select coalesce(verification_status, 'NULL') as s, count(*) as n from public.profiles group by 1) x$q$,
     'STEP 42 기준 pending 6', 'info'),
    ('7-03', '7 상태 일관성', 'approved 회원인데 approved 신청 없음',
     $q$select count(*) as c from public.profiles p
        where p.verification_status = 'approved'
          and not exists (select 1 from public.teacher_verification_requests r
                          where r.user_id = p.id and r.status = 'approved')$q$,
     '0', 'zero'),
    ('7-04', '7 상태 일관성', 'approved 신청인데 회원 상태가 approved 아님',
     $q$select count(*) as c from public.teacher_verification_requests r
        where r.status = 'approved'
          and not exists (select 1 from public.profiles p
                          where p.id = r.user_id and p.verification_status = 'approved')$q$,
     '0', 'zero'),
    ('7-05', '7 상태 일관성', 'approved 신청인데 신분 확인 기록 없음',
     $q$select count(*) as c from public.teacher_verification_requests r
        where r.status = 'approved'
          and not exists (select 1 from public.teacher_identity_checks c where c.request_id = r.id)$q$,
     '0', 'zero'),
    ('7-06', '7 상태 일관성', '신청이 없는 신분 확인 기록',
     $q$select count(*) as c from public.teacher_identity_checks c
        where not exists (select 1 from public.teacher_verification_requests r where r.id = c.request_id)$q$,
     '0', 'zero'),
    ('7-07', '7 상태 일관성', '신청이 2건 이상인 회원 수',
     $q$select count(*) as c
        from (select user_id from public.teacher_verification_requests group by user_id having count(*) > 1) x$q$,
     '0 (아니면 재신청 정책 확인)', 'zero')
  ) v(k, area, item, sql, expected, mode)
),
s67 as (
  select q.k, q.area, q.item, q.value, q.expected,
         case when q.value like 'SKIP:%' then 'SKIP'
              when q.mode = 'zero' then case when q.value = '0' then 'OK' else 'RISK' end
              when q.mode = 'self' then case when q.value = 'none' then 'INFO' else 'CHECK' end
              else 'INFO' end as verdict
  from q
),
s8 as (
  select v.* from roles r cross join lateral (values
    ('8-01', '8 환경', '실행 역할',
     (select format('%s super=%s bypassrls=%s', rolname, rolsuper::text, rolbypassrls::text)
        from pg_roles where rolname = current_user),
     'postgres (모든 카탈로그·건수 조회 가능)', 'INFO'),
    ('8-02', '8 환경', 'anon / authenticated 의 superuser·BYPASSRLS',
     (select string_agg(format('%s super=%s bypassrls=%s', rolname, rolsuper::text, rolbypassrls::text), ' | ' order by rolname)
        from pg_roles where oid in (r.anon_oid, r.auth_oid)),
     '모두 false',
     case when exists (select 1 from pg_roles where oid in (r.anon_oid, r.auth_oid) and (rolsuper or rolbypassrls))
          then 'RISK' else 'OK' end),
    ('8-03', '8 환경', 'public 스키마 CREATE / DB TEMP',
     format('anon CREATE=%s TEMP=%s | authenticated CREATE=%s TEMP=%s',
            has_schema_privilege(r.anon_oid, 'public', 'CREATE')::text,
            has_database_privilege(r.anon_oid, current_database(), 'TEMP')::text,
            has_schema_privilege(r.auth_oid, 'public', 'CREATE')::text,
            has_database_privilege(r.auth_oid, current_database(), 'TEMP')::text),
     'CREATE=false (TEMP 는 PostgREST 로 쓸 수 없고 search_path="" 이면 무관)',
     case when has_schema_privilege(r.anon_oid, 'public', 'CREATE') or has_schema_privilege(r.auth_oid, 'public', 'CREATE')
          then 'RISK' else 'OK' end),
    ('8-04', '8 환경', 'public 기본 권한 (ALTER DEFAULT PRIVILEGES)',
     (select coalesce(string_agg(format('%s/%s: %s', pg_get_userbyid(d.defaclrole), d.defaclobjtype, d.defaclacl::text), ' | '
                                 order by d.defaclrole, d.defaclobjtype), '없음')
        from pg_default_acl d where d.defaclnamespace in (0, 'public'::regnamespace::oid)),
     '함수(f) 기본 EXECUTE 가 anon/authenticated/PUBLIC 에 있으면 함수를 DROP 후 다시 만들 때 자동 노출 → 수정 SQL 은 REVOKE 명시',
     case when exists (select 1 from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
                       where d.defaclobjtype = 'f' and d.defaclnamespace in (0, 'public'::regnamespace::oid)
                         and a.privilege_type = 'EXECUTE' and a.grantee in (0, r.anon_oid, r.auth_oid))
          then 'CHECK' else 'INFO' end),
    ('8-05', '8 환경', 'user_metadata 로 판정하는 RLS 정책 (모든 스키마)',
     (select count(*)::text || coalesce(' : ' || string_agg(schemaname || '.' || tablename || '.' || policyname, ', '), '')
        from pg_policies
       where coalesce(qual, '') ~* 'user_metadata' or coalesce(with_check, '') ~* 'user_metadata'),
     '0 (회원이 수정 가능한 값으로 권한을 판정하면 안 됨)',
     case when exists (select 1 from pg_policies
                       where coalesce(qual, '') ~* 'user_metadata' or coalesce(with_check, '') ~* 'user_metadata')
          then 'RISK' else 'OK' end)
  ) v(k, area, item, value, expected, verdict)
)
select k, area, item, value, expected, verdict
from (
  select k, area, item, value, expected, verdict from s0
  union all select k, area, item, value, expected, verdict from s1
  union all select k, area, item, value, expected, verdict from s2
  union all select k, area, item, value, expected, verdict from s3
  union all select k, area, item, value, expected, verdict from s4
  union all select k, area, item, value, expected, verdict from s4p
  union all select k, area, item, value, expected, verdict from s5
  union all select k, area, item, value, expected, verdict from s67
  union all select k, area, item, value, expected, verdict from s8
) audit_rows
order by k collate "C";
