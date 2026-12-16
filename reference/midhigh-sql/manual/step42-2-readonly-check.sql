-- =====================================================================
-- MIDHIGH STEP 42-2 - 자기 심사 차단 적용 전 읽기 전용 확인 (결과 표 1개)
--
-- 상태: 작성만 완료. 실행 여부는 사용자가 결정합니다.
-- 성격: SELECT 문장 1개. INSERT/UPDATE/DELETE/DDL/GRANT/REVOKE/SET 이 없고 어떤 RPC 도 호출하지 않습니다(카탈로그 조회만).
-- 실행: Supabase SQL Editor 에 이 파일 전체를 붙여 넣고 Run 한 번 → 결과 표 1개(k 순). Export(CSV) 로 전달하십시오.
-- 개인정보: 회원 ID·이메일·닉네임·건수를 출력하지 않습니다. 함수 정의에 UUID 가 하드코딩되어 있으면 보이므로 공유 전 확인하십시오.
-- 구역:
--   1  가입 트리거(auth.users) 와 midhigh_create_profile() 정의 전문 → 확인 전에는 안전하다고 판정하지 않음(OK 없음)
--   2  인증 신청·계정 삭제 시 신분 확인·감사·서류 기록 보존 (FK ON DELETE, 회원 삭제 권한, 삭제 함수, 트리거, 감사 정책)
--   3  scripts/sql/step42-2-self-review-guard.sql 적용 전제 (두 RPC 의 md5, 트리거가 승인 경로에 놓이는지, 이름 충돌, 컬럼 형식)
-- verdict: OK / RISK / CHECK / INFO / MISSING (STEP 42-1 과 같은 의미)
-- 실행 역할: postgres (SQL Editor 기본)
-- =====================================================================
with
roles as (
  select (select oid from pg_roles where rolname = 'anon')          as anon_oid,
         (select oid from pg_roles where rolname = 'authenticated') as auth_oid
),
tbl as (
  select x.ord, x.name, to_regclass(x.name) as oid
  from (values (1, 'public.teacher_verification_requests'), (2, 'public.teacher_identity_checks'),
               (3, 'public.verification_audit_logs'), (4, 'public.teacher_documents'),
               (5, 'public.profiles'), (6, 'public.midhigh_admins')) x(ord, name)
),
sig as (
  select t.oid as tgoid, t.tgname, t.tgenabled::text as tgenabled, p.oid as fnoid, p.prosecdef, p.proconfig,
         pg_get_userbyid(p.proowner) as owner, pg_get_functiondef(p.oid) as def,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         lpad(row_number() over (order by t.tgname)::text, 2, '0') as n
  from pg_trigger t
  join pg_proc p on p.oid = t.tgfoid
  cross join roles r
  where t.tgrelid = to_regclass('auth.users') and not t.tgisinternal
),
sigh as (
  select sig.*,
         sig.def ~* '(meta_data|metadata)\s*(->>?|#>>?)\s*''\{?verification_status'                     as meta_status,
         sig.def ~* 'jsonb?_populate_record'                                                           as populate,
         sig.def ~* '''approved'''                                                                     as approved_lit,
         sig.def ~* 'verification_status'                                                              as mentions_status,
         sig.def ~* '(insert\s+into|update|delete\s+from)\s+[a-z0-9_."]*midhigh_admins\M'               as writes_admins,
         sig.def ~* '(insert\s+into|update|delete\s+from)\s+[a-z0-9_."]*teacher_verification_requests\M' as writes_requests,
         sig.def ~* '(insert\s+into|update|delete\s+from)\s+[a-z0-9_."]*teacher_identity_checks\M'      as writes_identity,
         sig.def ~* 'on\s+conflict[^;]*do\s+update'                                                    as on_conflict_update,
         sig.def ~* 'exception\s+when'                                                                 as has_exception
  from sig
),
s1 as (
  select '1-00' as k, '1 가입 트리거' as area, 'auth.users 사용자 트리거 수 / midhigh_create_profile 위치' as item,
         format('%s개 | %s', count(sigh.tgoid),
                (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid), 'midhigh_create_profile 없음')
                   from pg_proc p where p.proname = 'midhigh_create_profile')) as value,
         'midhigh_on_user_created → midhigh_create_profile() (다른 트리거도 아래에서 함께 검토)' as expected,
         case when to_regclass('auth.users') is null then 'MISSING' else 'INFO' end as verdict
  from (select 1) d left join sigh on true
  union all
  select '1-' || sigh.n || '-1', '1 가입 트리거', sigh.tgname || ' : 트리거·함수 속성',
         format('enabled=%s fn=%s secdef=%s owner=%s config=%s anon_exec=%s auth_exec=%s md5=%s | %s',
                sigh.tgenabled, sigh.fnoid::regprocedure::text, sigh.prosecdef::text, sigh.owner,
                coalesce(array_to_string(sigh.proconfig, ' | '), '-'), sigh.anon_exec::text, sigh.auth_exec::text,
                md5(sigh.def), pg_get_triggerdef(sigh.tgoid)),
         'search_path 고정(특히 secdef=true 일 때), anon/authenticated EXECUTE=false',
         'CHECK'
  from sigh
  union all
  select '1-' || sigh.n || '-2', '1 가입 트리거', sigh.tgname || ' : 본문 힌트 (필요조건일 뿐 안전 판정 아님)',
         format('meta→verification_status=%s populate_record=%s ''approved''=%s verification_status 언급=%s '
                || 'writes_admins=%s writes_requests=%s writes_identity=%s on_conflict_do_update=%s exception_when=%s',
                sigh.meta_status::text, sigh.populate::text, sigh.approved_lit::text, sigh.mentions_status::text,
                sigh.writes_admins::text, sigh.writes_requests::text, sigh.writes_identity::text,
                sigh.on_conflict_update::text, sigh.has_exception::text),
         'meta→verification_status / populate_record / ''approved'' / writes_admins / writes_identity 모두 false',
         case when sigh.meta_status or sigh.populate or sigh.approved_lit or sigh.writes_admins or sigh.writes_identity
              then 'RISK' else 'CHECK' end
  from sigh
  union all
  select '1-' || sigh.n || '-3', '1 가입 트리거', sigh.tgname || ' : 함수 정의 전문 (사람 검토 필수)', sigh.def,
         '가입 메타데이터(회원이 정하는 값)로 인증 상태·관리자·신분 확인 기록을 정하지 않음. 상태는 고정값 또는 컬럼 기본값',
         'CHECK'
  from sigh
),
fk as (
  select c.oid, c.conname, c.conrelid, c.confrelid, pg_get_constraintdef(c.oid) as def,
         case c.confdeltype when 'a' then 'NO ACTION' when 'r' then 'RESTRICT' when 'c' then 'CASCADE'
                            when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' else c.confdeltype::text end as ondel
  from pg_constraint c
  where c.contype = 'f'
    and (c.conrelid in (select oid from tbl where oid is not null)
         or c.confrelid in (select oid from tbl where ord <= 4 and oid is not null))
),
pairs as (
  select v.k, v.item, v.child, v.parent, v.expected,
         to_regclass(v.child) is not null and to_regclass(v.parent) is not null as both_exist,
         (select string_agg(fk.conname || '=' || fk.ondel, ', ' order by fk.conname) from fk
           where fk.conrelid = to_regclass(v.child) and fk.confrelid = to_regclass(v.parent)) as ondel
  from (values
    ('2-01', '신청 삭제 시 신분 확인 기록', 'public.teacher_identity_checks', 'public.teacher_verification_requests',
     'RESTRICT/NO ACTION 이면 기록이 있는 신청은 삭제 불가(보존). CASCADE 면 함께 삭제(증적 소실). FK 없음이면 고아 기록'),
    ('2-02', '신청 삭제 시 감사 기록', 'public.verification_audit_logs', 'public.teacher_verification_requests',
     'CASCADE 면 신청 삭제로 감사 기록도 사라짐. 감사 기록은 FK 없음 또는 SET NULL + 신청 ID 사본 보관이 일반적'),
    ('2-03', '신청 삭제 시 서류 기록', 'public.teacher_documents', 'public.teacher_verification_requests',
     'CASCADE 면 서류 행이 사라져도 Storage 파일은 남을 수 있음(파일 삭제는 Storage API 별도)'),
    ('2-04', '계정 삭제 시 인증 신청', 'public.teacher_verification_requests', 'auth.users',
     'CASCADE 면 계정 삭제 → 신청 삭제 → 2-01·2-02·2-03 연쇄. RESTRICT 면 계정 삭제가 막힘'),
    ('2-05', '프로필 삭제 시 인증 신청', 'public.teacher_verification_requests', 'public.profiles', '2-04 와 같은 방식으로 판단'),
    ('2-06', '계정 삭제 시 감사 기록', 'public.verification_audit_logs', 'auth.users',
     'CASCADE 면 신청자 또는 심사자 계정 삭제로 감사 기록이 사라짐'),
    ('2-07', '프로필 삭제 시 감사 기록', 'public.verification_audit_logs', 'public.profiles', '2-06 과 같은 방식으로 판단'),
    ('2-08', '계정 삭제 시 프로필', 'public.profiles', 'auth.users', '참고 (보통 CASCADE)')
  ) v(k, item, child, parent, expected)
),
dp as (
  select t.ord, t.name, t.oid, c.relrowsecurity as rls,
         has_table_privilege(r.auth_oid, t.oid, 'DELETE')        as a_del,
         has_any_column_privilege(r.auth_oid, t.oid, 'UPDATE')   as a_upd,
         has_table_privilege(r.auth_oid, t.oid, 'TRUNCATE')      as a_trn,
         has_table_privilege(r.anon_oid, t.oid, 'DELETE')        as n_del,
         has_any_column_privilege(r.anon_oid, t.oid, 'UPDATE')   as n_upd,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('d', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_del_pol,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('w', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.auth_oid])) as a_upd_pol,
         exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polpermissive and p.polcmd in ('w', 'd', '*')
                 and (p.polroles @> array[0::oid] or p.polroles @> array[r.anon_oid])) as n_pol
  from tbl t cross join roles r left join pg_class c on c.oid = t.oid
  where t.ord <= 4
),
dpe as (
  select dp.*,
         dp.a_del and (not dp.rls or dp.a_del_pol) as a_del_eff,
         dp.a_upd and (not dp.rls or dp.a_upd_pol) as a_upd_eff,
         (dp.n_del or dp.n_upd) and (not dp.rls or dp.n_pol) as n_eff
  from dp
),
df as (
  select p.oid, n.nspname, p.proname, p.prosecdef, pg_get_userbyid(p.proowner) as owner,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         p.prorettype = 'trigger'::regtype as is_trigger,
         pg_get_functiondef(p.oid) as def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join roles r
  where n.nspname not in ('pg_catalog', 'information_schema')
    and p.prokind = 'f'
    and (p.prosrc ~* 'delete\s+from\s+[a-z0-9_."]*(teacher_verification_requests|teacher_identity_checks|verification_audit_logs|teacher_documents|midhigh_admins)\M'
         or p.prosrc ~* 'delete\s+from\s+"?auth"?\."?users\M')
    and not exists (select 1 from pg_depend d
                    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
tg as (
  select t.oid, t.tgname, t.tgrelid, p.oid as fnoid, p.prosecdef
  from pg_trigger t
  join pg_proc p on p.oid = t.tgfoid
  where not t.tgisinternal and t.tgrelid in (select oid from tbl where ord <= 4 and oid is not null)
),
s2 as (
  select p.k, '2 삭제와 기록 보존' as area, p.item || ' (' || p.child || ' → ' || p.parent || ')' as item,
         case when not p.both_exist then '테이블 없음' else coalesce(p.ondel, 'FK 없음') end as value,
         p.expected,
         case when not p.both_exist then 'MISSING' else 'CHECK' end as verdict
  from pairs p
  union all
  select '2-1-' || lpad(row_number() over (order by fk.conrelid::regclass::text, fk.conname)::text, 2, '0'),
         '2 삭제와 기록 보존', 'FK ' || fk.conrelid::regclass::text || '.' || fk.conname,
         format('%s → %s | ON DELETE %s | %s', fk.conrelid::regclass, fk.confrelid::regclass, fk.ondel, fk.def),
         '2-0x 요약의 근거', 'INFO'
  from fk
  union all
  select '2-2-' || dpe.ord, '2 삭제와 기록 보존', dpe.name || ' : 회원 삭제·수정 경로',
         case when dpe.oid is null then '없음'
              else format('rls=%s | authenticated DELETE=%s(정책 %s) UPDATE=%s(정책 %s) TRUNCATE=%s | anon DELETE=%s UPDATE=%s'
                          || ' | 삭제 경로=%s 수정 경로=%s anon 경로=%s',
                          dpe.rls::text, dpe.a_del::text, dpe.a_del_pol::text, dpe.a_upd::text, dpe.a_upd_pol::text,
                          dpe.a_trn::text, dpe.n_del::text, dpe.n_upd::text,
                          dpe.a_del_eff::text, dpe.a_upd_eff::text, dpe.n_eff::text) end,
         case dpe.ord
           when 1 then '삭제 경로=false (회원이 신청을 지우면 2-01~2-03 대로 하위 기록이 처리됨)'
           when 4 then '삭제 경로=false (서류 삭제는 관리자 RPC finalize_teacher_document_deletion 로만)'
           else '삭제 경로=false 수정 경로=false (append-only)'
         end,
         case when dpe.oid is null then 'MISSING'
              when dpe.n_eff then 'RISK'
              when dpe.ord in (2, 3) and (dpe.a_del_eff or dpe.a_upd_eff) then 'RISK'
              when dpe.ord = 1 and dpe.a_del_eff then 'RISK'
              when dpe.a_del_eff then 'CHECK'
              else 'OK' end
  from dpe
  union all
  select '2-3-00', '2 삭제와 기록 보존', '신청·신분 확인·감사·서류·관리자 행 또는 auth.users 를 DELETE 하는 함수 수',
         count(*)::text, '아래 각 함수의 실행 권한과 관리자 검사 확인', 'INFO'
  from df
  union all
  select '2-3-' || lpad(row_number() over (order by df.nspname, df.proname, df.oid)::text, 2, '0'),
         '2 삭제와 기록 보존', df.oid::regprocedure::text,
         format('secdef=%s owner=%s anon_exec=%s auth_exec=%s trigger_fn=%s md5=%s', df.prosecdef::text, df.owner,
                df.anon_exec::text, df.auth_exec::text, df.is_trigger::text, md5(df.def)) || E'\n' || df.def,
         '회원이 실행할 수 있다면 관리자 검사가 있고 신분 확인·감사 기록을 지우지 않아야 함',
         case when not df.is_trigger and (df.anon_exec or df.auth_exec) then 'CHECK' else 'INFO' end
  from df
  union all
  select '2-4-00', '2 삭제와 기록 보존', '신청·신분 확인·감사·서류 테이블의 사용자 트리거 수', count(*)::text,
         '감사 기록 수정·삭제 방지 트리거 유무, 3-05 이름 충돌 확인', 'INFO'
  from tg
  union all
  select '2-4-' || lpad(row_number() over (order by tg.tgrelid::regclass::text, tg.tgname)::text, 2, '0'),
         '2 삭제와 기록 보존', tg.tgrelid::regclass::text || ' / ' || tg.tgname,
         format('fn=%s secdef=%s | %s', tg.fnoid::regprocedure::text, tg.prosecdef::text, pg_get_triggerdef(tg.oid)),
         '참고', 'INFO'
  from tg
  union all
  select '2-5-00', '2 삭제와 기록 보존', 'public.verification_audit_logs 컬럼 / RLS',
         coalesce((select format('rls=%s force=%s | ', c.relrowsecurity::text, c.relforcerowsecurity::text)
                     from pg_class c where c.oid = to_regclass('public.verification_audit_logs'))
                  || (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                                        || case when a.attnotnull then ' not null' else '' end, ', ' order by a.attnum)
                        from pg_attribute a
                       where a.attrelid = to_regclass('public.verification_audit_logs') and a.attnum > 0 and not a.attisdropped),
                  '없음'),
         '신청 ID·대상 회원·심사자·결정·시각 컬럼. 회원 쓰기 불가 (2-2-3)',
         case when to_regclass('public.verification_audit_logs') is null then 'MISSING' else 'INFO' end
  union all
  select '2-5-' || lpad(row_number() over (order by p.policyname)::text, 2, '0'), '2 삭제와 기록 보존',
         'verification_audit_logs RLS 정책 ' || p.policyname,
         format('%s %s roles=%s | USING: %s | WITH CHECK: %s',
                p.permissive, p.cmd, p.roles::text, coalesce(p.qual, '-'), coalesce(p.with_check, '-')),
         'UPDATE/DELETE 허용 정책 없음', case when p.cmd in ('UPDATE', 'DELETE', 'ALL') then 'CHECK' else 'INFO' end
  from pg_policies p
  where p.schemaname = 'public' and p.tablename = 'verification_audit_logs'
),
rv as (
  select p.oid, pg_get_functiondef(p.oid) as def,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         (select count(*) from pg_proc x where x.proname = 'review_teacher_request') as cnt
  from roles r left join pg_proc p on p.oid = to_regprocedure('public.review_teacher_request(uuid,text)')
),
ic as (
  select p.oid, p.oid::regprocedure::text as sig, pg_get_functiondef(p.oid) as def,
         p.prosecdef, pg_get_userbyid(p.proowner) as owner, p.proconfig,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         count(*) over () as cnt
  from roles r
  join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = 'record_teacher_identity_check'
),
sw as (
  select p.oid, n.nspname, p.proname, p.prosecdef,
         has_function_privilege(r.anon_oid, p.oid, 'EXECUTE') as anon_exec,
         has_function_privilege(r.auth_oid, p.oid, 'EXECUTE') as auth_exec,
         p.prorettype = 'trigger'::regtype as is_trigger,
         p.prosrc ~* '''approved''' as approved_lit,
         pg_get_functiondef(p.oid) as def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join roles r
  where n.nspname not in ('pg_catalog', 'information_schema')
    and p.prokind = 'f'
    and not (n.nspname = 'public' and p.proname in ('review_teacher_request', 'record_teacher_identity_check',
                                                     'midhigh_block_self_review', 'midhigh_block_self_identity_check'))
    and (p.prosrc ~* 'update\s+[a-z0-9_."]*teacher_verification_requests\M'
         or (p.prosrc ~* '(update\s+[a-z0-9_."]*profiles\M|insert\s+into\s+[a-z0-9_."]*profiles\M)'
             and p.prosrc ~* 'verification_status'))
    and not exists (select 1 from pg_depend d
                    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
col as (
  select (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_verification_requests') and a.attname = 'id' and not a.attisdropped) as req_id,
         (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_verification_requests') and a.attname = 'user_id' and not a.attisdropped) as req_user,
         (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_verification_requests') and a.attname = 'status' and not a.attisdropped) as req_status,
         (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = to_regclass('public.teacher_identity_checks') and a.attname = 'request_id' and not a.attisdropped) as chk_req,
         (select string_agg(pg_get_constraintdef(c.oid), ' | ' order by c.conname) from pg_constraint c
           where c.conrelid = to_regclass('public.teacher_verification_requests') and c.contype = 'c') as req_checks
),
nm as (
  select to_regprocedure('public.midhigh_block_self_review()') is not null          as fn1,
         to_regprocedure('public.midhigh_block_self_identity_check()') is not null  as fn2,
         exists (select 1 from pg_trigger t where t.tgname = 'midhigh_no_self_review'
                 and t.tgrelid = to_regclass('public.teacher_verification_requests'))  as tg1,
         exists (select 1 from pg_trigger t where t.tgname = 'midhigh_no_self_identity_check'
                 and t.tgrelid = to_regclass('public.teacher_identity_checks'))        as tg2
),
s3 as (
  select '3-01' as k, '3 가드 적용 전제' as area, 'review_teacher_request(uuid,text) md5 / 신청 UPDATE / EXECUTE' as item,
         case when rv.oid is null then '없음'
              else format('md5=%s | 오버로드 %s개 | 본문 UPDATE public.teacher_verification_requests=%s | anon_exec=%s auth_exec=%s',
                          md5(rv.def), rv.cnt, (rv.def ~* 'update\s+public\.teacher_verification_requests\M')::text,
                          rv.anon_exec::text, rv.auth_exec::text) end as value,
         'md5 → step42_2.review_md5 / 오버로드 1개 / UPDATE=true (트리거가 승인 경로에 놓임) / EXECUTE 모두 false' as expected,
         case when rv.oid is null then 'MISSING'
              when rv.anon_exec or rv.auth_exec or rv.cnt <> 1 then 'RISK'
              when rv.def !~* 'update\s+public\.teacher_verification_requests\M' then 'CHECK'
              else 'OK' end as verdict
  from rv
  union all
  select '3-02', '3 가드 적용 전제', 'record_teacher_identity_check md5 / 신분 확인 INSERT / 신청 조회 / definer / EXECUTE',
         case when ic.oid is null then '없음'
              else format('%s개 | %s | md5=%s | 본문 INSERT INTO public.teacher_identity_checks=%s 신청 조회=%s'
                          || ' | secdef=%s owner=%s config=%s | anon_exec=%s auth_exec=%s',
                          ic.cnt, ic.sig, md5(ic.def), (ic.def ~* 'insert\s+into\s+public\.teacher_identity_checks\M')::text,
                          (ic.def ~* 'public\.teacher_verification_requests\M')::text, ic.prosecdef::text, ic.owner,
                          coalesce(array_to_string(ic.proconfig, ' | '), '-'), ic.anon_exec::text, ic.auth_exec::text) end,
         '1개 / md5 → step42_2.identity_md5 / INSERT=true 신청 조회=true / secdef=true (가드가 RPC 소유자 권한으로 신청을 읽음)'
         || ' / anon_exec=false (auth_exec=true 는 관리자 화면용, 본문 관리자 검사가 방어선)',
         case when ic.oid is null then 'MISSING'
              when ic.cnt <> 1 or ic.anon_exec then 'RISK'
              when ic.def !~* 'insert\s+into\s+public\.teacher_identity_checks\M'
                or ic.def !~* 'public\.teacher_verification_requests\M' or not ic.prosecdef then 'CHECK'
              else 'OK' end
  from (select 1) d left join ic on true
  union all
  select '3-03-00', '3 가드 적용 전제', '두 RPC 외에 신청 상태 또는 profiles.verification_status 를 쓰는 함수 수',
         count(*)::text, '아래 각 함수 확인 (회원 실행 가능 + ''approved'' 이면 다른 승인 경로)', 'INFO'
  from sw
  union all
  select '3-03-' || lpad(row_number() over (order by sw.nspname, sw.proname, sw.oid)::text, 2, '0'),
         '3 가드 적용 전제', sw.oid::regprocedure::text,
         format('secdef=%s anon_exec=%s auth_exec=%s trigger_fn=%s ''approved''=%s md5=%s', sw.prosecdef::text,
                sw.anon_exec::text, sw.auth_exec::text, sw.is_trigger::text, sw.approved_lit::text, md5(sw.def))
         || case when not sw.is_trigger and (sw.anon_exec or sw.auth_exec) then E'\n' || sw.def else '' end,
         '회원 실행 가능 함수는 본인 신청을 approved/rejected 로 바꾸지 않아야 함 (가드가 막으며, 정상 흐름이면 깨질 수 있음)',
         case when not sw.is_trigger and (sw.anon_exec or sw.auth_exec) and sw.approved_lit then 'RISK'
              when not sw.is_trigger and (sw.anon_exec or sw.auth_exec) then 'CHECK'
              else 'INFO' end
  from sw
  union all
  select '3-04', '3 가드 적용 전제', 'auth.uid() 존재 / 정의',
         coalesce((select format('%s returns %s | %s', p.oid::regprocedure::text, pg_get_function_result(p.oid),
                                 regexp_replace(p.prosrc, '\s+', ' ', 'g'))
                     from pg_proc p where p.oid = to_regprocedure('auth.uid()')), '없음'),
         'request.jwt.claim(s) 의 sub 를 읽음 (가드가 호출자 판정에 사용, JWT 없는 SQL Editor 세션은 NULL)',
         case when to_regprocedure('auth.uid()') is null then 'MISSING' else 'INFO' end
  union all
  select '3-05', '3 가드 적용 전제', '가드 객체 이름 (함수 2개 / 트리거 2개)',
         format('midhigh_block_self_review()=%s midhigh_block_self_identity_check()=%s '
                || 'trigger midhigh_no_self_review=%s trigger midhigh_no_self_identity_check=%s',
                nm.fn1::text, nm.fn2::text, nm.tg1::text, nm.tg2::text),
         '적용 전 모두 false (적용 후 Part B 에서 모두 true)',
         case when not (nm.fn1 or nm.fn2 or nm.tg1 or nm.tg2) then 'OK'
              when nm.fn1 and nm.fn2 and nm.tg1 and nm.tg2 then 'INFO'
              else 'RISK' end
  from nm
  union all
  select '3-06', '3 가드 적용 전제', '컬럼 형식 / 신청 상태 CHECK 제약',
         format('requests.id=%s requests.user_id=%s requests.status=%s identity_checks.request_id=%s | CHECK: %s',
                coalesce(col.req_id, '없음'), coalesce(col.req_user, '없음'), coalesce(col.req_status, '없음'),
                coalesce(col.chk_req, '없음'), coalesce(col.req_checks, '없음')),
         'user_id=uuid, request_id 형식 = requests.id 형식, 상태 값은 pending/approved/rejected 계열',
         case when col.req_id is null or col.req_user is null or col.req_status is null or col.chk_req is null then 'MISSING'
              when col.req_user = 'uuid' and col.chk_req = col.req_id then 'OK'
              else 'CHECK' end
  from col
)
select k, area, item, value, expected, verdict
from (
  select k, area, item, value, expected, verdict from s1
  union all select k, area, item, value, expected, verdict from s2
  union all select k, area, item, value, expected, verdict from s3
) check_rows
order by k collate "C";
