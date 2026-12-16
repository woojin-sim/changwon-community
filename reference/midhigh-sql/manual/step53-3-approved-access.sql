-- =====================================================================
-- MIDHIGH STEP 53-3 - 승인 교사 전용 게시글 접근 통제 보강 (적용안)
--
-- 상태: 작성만 완료. 실제 Supabase 에는 적용하지 않았습니다. (운영자 검토·승인 전 실행 금지)
-- 선행: STEP 52-3 적용(midhigh_is_approved_peer), STEP 50 적용(post_likes 본인 SELECT), STEP 53-2 감사 결과 검토.
--       이 파일을 적용한 뒤 step50-feed-like-privacy.sql 은 다시 실행하지 않습니다(그 게이트는 RESTRICTIVE SELECT 정책이 있으면 중단함).
--
-- 실DB 감사 결과(운영자 보고)에서 확정된 사실
--   * posts SELECT, comments SELECT : authenticated USING (true) - 승인 검사 없음
--   * posts INSERT/UPDATE/DELETE, comments INSERT/DELETE, post_likes INSERT/DELETE : 작성자·본인 여부만 검사
--   * post_likes SELECT : 본인 행만 (STEP 50). anon 은 대상 테이블 권한 없음
--   * storage.objects 'Midhigh read post attachments' SELECT : 게시글·경로만 검사, 승인 검사 없음
--   * reserve_post_attachment / can_upload_reserved_post_attachment : 로그인·소유권·예약만 검사 (소스가 저장소에 없음)
--   * public.midhigh_is_approved_peer(uuid) : SECURITY DEFINER, search_path 고정, authenticated 실행 가능
--
-- 설계: 기존 정책을 지우거나 고치지 않고 RESTRICTIVE 정책을 "추가"합니다.
--   * RESTRICTIVE 정책은 기존 PERMISSIVE 정책 결과와 AND 로 결합됩니다. 기존 정책 이름·조건을 몰라도, 승인 검사 없는 PERMISSIVE
--     정책이 남아 있어도(앞으로 추가되어도) 우회되지 않습니다. 기존 소유권 검사·게시판 규칙·STEP 50 본인 전용 SELECT 는 그대로 유지됩니다.
--   * 호출자 승인 판정은 기존 헬퍼 public.midhigh_is_approved_peer(auth.uid()) (자기 자신 판정: 호출자가 approved 인지)를 재사용합니다.
--     새 함수를 만들지 않습니다. 헬퍼는 SECURITY DEFINER 라 profiles RLS 를 타지 않고 posts/comments/post_likes 를 읽지 않으므로
--     정책 재귀가 없습니다. (select ...) 로 감싸 한 문장에서 한 번만 평가합니다.
--   * 정책은 to authenticated 로만 둡니다. anon 은 이 헬퍼의 EXECUTE 가 없어 정책 평가 자체가 오류가 되기 때문입니다(anon 은 테이블 권한이 없어 이미 차단됨. 게이트가 확인).
--
-- 추가하는 정책
--   public.posts       midhigh_posts_approved_only          RESTRICTIVE FOR ALL  USING / WITH CHECK 호출자 승인
--   public.comments    midhigh_comments_approved_only       RESTRICTIVE FOR ALL
--                      midhigh_comments_post_visible        RESTRICTIVE FOR INSERT  연결된 post_id 가 호출자에게 보이는 게시글일 것
--   public.post_likes  midhigh_post_likes_approved_only     RESTRICTIVE FOR ALL
--                      midhigh_post_likes_post_visible      RESTRICTIVE FOR INSERT  (위와 같음)
--   storage.objects    midhigh_post_attachments_read_approved    RESTRICTIVE FOR SELECT, bucket 'post-attachments' 만 승인 필요 (Part A2, 별도 트랜잭션)
--                      midhigh_post_attachments_insert_approved  RESTRICTIVE FOR INSERT, 같은 조건 (승인 취소 회원은 기존 예약이 있어도 업로드 불가)
--                      midhigh_post_attachments_update_approved  RESTRICTIVE FOR UPDATE, 같은 조건
--
-- 추가하는 함수 변경 (Part A3, 별도 트랜잭션) - 본문을 다시 쓰지 않는 "래퍼" 방식
--   * 실DB 확인 사실: public.reserve_post_attachment(uuid,bigint,text) = SECURITY DEFINER, search_path='', authenticated 실행 가능,
--     auth.uid() = posts.author_id 와 board_type='free' 검사, 승인 검사 없음. 전체 본문은 저장소에 없으므로 재구성하지 않습니다.
--   * 기존 함수를 이름만 midhigh_reserve_post_attachment_core 로 바꿔 본문·잠금·제한 로직을 그대로 보존하고(authenticated/anon/PUBLIC 실행 권한 회수),
--     같은 이름·같은 인자명·같은 반환형의 SECURITY DEFINER 래퍼(search_path='')를 만듭니다. 래퍼는 auth.uid() 가 approved 인지
--     midhigh_is_approved_peer 로 먼저 확인(아니면 42501)한 뒤 core 를 그대로 호출합니다. 인자·반환형·업로드 제한·예약 잠금·소유권 확인은 core 가 그대로 수행합니다.
--     인자·반환형은 pg_proc 에서 읽어 만들며(추측 없음), 의존 객체(정책·트리거·뷰 등)가 있거나 기본값/OUT 인자가 있으면 게이트가 중단합니다.
--   * can_upload_reserved_post_attachment(text,bigint): 본문·이름·권한을 바꾸지 않습니다(전체 정의 미확보, Storage 정책이 OID 로 참조할 가능성이 있어
--     이름 변경은 우회 위험). 대신 위 Storage INSERT/UPDATE RESTRICTIVE 정책으로 승인 취소 회원의 업로드를 DB 에서 막습니다.
--
-- 결과 동작
--   * 승인(approved) 회원: 이전과 동일.
--   * 미승인(pending/rejected/승인 취소) 회원: 공개 게시글·댓글·본인 좋아요 행을 읽지 못하고(0행, 오류 아님), 쓰기·수정·삭제는 42501 로 거절,
--     첨부 파일 목록·서명 URL 발급 불가. 교사 인증 신청·서류 제출·프로필 등 다른 테이블은 영향 없음.
--   * 승인 취소된 회원이 이미 받은 서명 URL 은 만료(코드상 120~3600초)까지 유효합니다(Storage 서명 URL 의 특성).
--   * 가입인사·질문 게시판도 같은 posts 테이블이므로 승인 회원만 이용합니다(미승인 회원의 가입인사 작성은 막힙니다).
--   * service_role(서버 전용 키)은 RLS 를 우회합니다. 서버 라우트(/api/post-attachments)는 회원 JWT 로 승인을 직접 확인하도록 코드에서 보강했습니다.
--
-- 이 파일이 하지 않는 것
--   * 기존 정책·함수·트리거·데이터 변경, review_teacher_request 권한, anon_private/익명게시판, STEP 42 코드, STEP 54-1 객체.
--   * reserve_post_attachment / can_upload_reserved_post_attachment 본문 재작성: 소스가 저장소에 없어 다시 쓰지 않습니다(위 래퍼·Storage 정책으로 보강).
--     can_upload_reserved_post_attachment 가 직접 RPC 로 호출되면 원래 결과(true/false)를 그대로 돌려줍니다(쓰기 없음). 업로드 자체는 Storage INSERT 정책이 막습니다.
--   * notifications, 쪽지, 구독 정책(이미 승인 검사 또는 본인 전용), 라우트 가드/랜딩(STEP 53-4~5).
--
-- STEP 54-1 호환: 이 파일은 트리거를 만들지 않으므로 midhigh_zz_posts_rich_guard 의 실행 순서에 영향이 없습니다.
--   다만 이 파일을 먼저 적용했다면 54-1 Part B-5(posts 정책 무변경)에는 midhigh_posts_approved_only 1행이 더 보이는 것이 정상입니다.
--
-- 실행 순서
--   Part 0   읽기 전용 사전 점검 (0-1 ~ 0-5, 번호 하나씩 선택 실행)
--   Part A   테이블 정책 적용 (A-1 확인 값 2개를 바꾼 뒤 begin 부터 commit 까지 한 번에 실행)
--   Part A2  Storage 읽기·업로드 정책 적용 (별도 트랜잭션. 권한 오류가 나도 Part A 는 영향 없음)
--   Part A3  reserve_post_attachment 승인 래퍼 적용 (별도 트랜잭션. Part 0-6 이 모두 true 일 때만)
--   Part B   읽기 전용 사후 검증
--   Part C   롤백 (주석 처리됨)
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (변경 없음). SQL Editor 에서 번호 하나씩 선택 실행하세요.
-- =====================================================================

-- 0-1. Part A 게이트 요약 (한 행. 모든 열이 true 여야 합니다)
--   위험 신호: false 인 열 = 해소 전에는 Part A 를 실행하지 않습니다.
select
  (select count(*) from pg_class c
    where c.oid in ('public.posts'::regclass, 'public.comments'::regclass, 'public.post_likes'::regclass)
      and c.relkind = 'r' and c.relrowsecurity) = 3                                              as three_tables_rls_enabled,
  (select count(*) from pg_attribute a
    where a.attname = 'post_id' and not a.attisdropped
      and a.attrelid in ('public.comments'::regclass, 'public.post_likes'::regclass)) = 2         as post_id_columns_exist,
  to_regprocedure('public.midhigh_is_approved_peer(uuid)') is not null                            as approval_helper_exists,
  coalesce((select p.prosecdef and coalesce(p.proconfig, '{}'::text[])::text ~ 'search_path='
              and has_function_privilege('authenticated', p.oid, 'EXECUTE')
              and not has_function_privilege('anon', p.oid, 'EXECUTE')
            from pg_proc p where p.oid = to_regprocedure('public.midhigh_is_approved_peer(uuid)')), false) as helper_properties_ok,
  not exists (select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
                and (p.policyname like 'midhigh\_%\_approved\_only' escape '\' or p.policyname like 'midhigh\_%\_post\_visible' escape '\')) as new_policy_names_free,
  not exists (select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
                and p.permissive = 'RESTRICTIVE')                                                  as no_existing_restrictive,
  not exists (select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename = 'post_likes' and p.cmd in ('SELECT', 'ALL')
                and p.permissive = 'PERMISSIVE' and btrim(coalesce(p.qual, ''), '() ') = 'true') as post_likes_select_still_private,
  not (has_table_privilege('anon', 'public.posts', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', 'public.comments', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', 'public.post_likes', 'SELECT,INSERT,UPDATE,DELETE'))           as anon_has_no_table_access,
  exists (select 1 from public.profiles where verification_status = 'approved')                    as at_least_one_approved_member;


-- 0-2. 대상 테이블의 현재 정책 전체 (적용 전 기록용. Part B-2 와 비교)
--   기대: 감사 1-1 결과와 같음. 이 파일은 아래 정책을 지우거나 바꾸지 않습니다.
select p.tablename, p.policyname, p.cmd, p.permissive, p.roles::text as roles, p.qual as using_expr, p.with_check as with_check_expr
from pg_policies p
where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
order by p.tablename, p.cmd, p.policyname;


-- 0-3. storage.objects 중 첨부 버킷에 관련되거나 버킷 조건이 없는 정책 (Part A2 게이트의 기준)
--   기대: 행마다 roles 에 anon/public 이 없음. (anon/public 이 post-attachments 를 읽을 수 있으면 Part A2 가 중단됩니다.
--   그 경우 정책의 roles 를 authenticated 로 좁힌 뒤 진행하세요.)
select p.policyname, p.cmd, p.permissive, p.roles::text as roles, p.qual as using_expr, p.with_check as with_check_expr,
       (p.roles && array['public', 'anon']::name[]) as open_to_anon
from pg_policies p
where p.schemaname = 'storage' and p.tablename = 'objects'
  and (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~* 'post-attachments|^(?!.*bucket_id)'
order by p.cmd, p.policyname;


-- 0-4. 영향 범위: 회원 인증 상태별 인원과 대상 테이블 행 수 (집계만. 개인 식별 정보 없음)
--   기대: approved 이외 상태의 회원은 적용 후 공개 게시글을 읽지 못합니다(의도). 관리자 계정도 approved 여야 커뮤니티를 볼 수 있습니다.
select 'profiles:' || coalesce(verification_status, '(null)') as item, count(*) as n from public.profiles group by verification_status
union all select 'posts', count(*) from public.posts
union all select 'comments', count(*) from public.comments
union all select 'post_likes', count(*) from public.post_likes
order by 1;


-- 0-5. storage.objects 소유자와 현재 세션의 권한 (Part A2 에서 정책을 만들 수 있는지)
--   기대: can_create_policy = true. false 이면 Part A2 는 "must be owner" 오류가 날 수 있으니 Dashboard > Storage > Policies 에서 같은 조건으로 만드세요.
select pg_get_userbyid(c.relowner) as owner, current_user as session_user_name,
       pg_has_role(current_user, c.relowner, 'USAGE') as can_create_policy,
       c.relrowsecurity as rls_enabled,
       exists (select 1 from storage.buckets b where b.id = 'post-attachments') as bucket_exists
from pg_class c where c.oid = 'storage.objects'::regclass;


-- 0-6. Part A3(예약 함수 래퍼) 게이트 요약 (한 행. 모든 열이 true 여야 합니다. false 가 있으면 Part A3 를 실행하지 마세요)
--   old = public.reserve_post_attachment(uuid,bigint,text). 본문 전체는 출력하지 않고 속성만 확인합니다.
select
  o.oid is not null                                                                                  as reserve_fn_exists,
  coalesce(o.prosecdef and coalesce(o.proconfig, '{}'::text[])::text ~ 'search_path=', false)       as secdef_fixed_search_path,
  coalesce(has_function_privilege('authenticated', o.oid, 'EXECUTE')
           and not has_function_privilege('anon', o.oid, 'EXECUTE'), false)                          as acl_authenticated_only,
  coalesce(o.prokind = 'f' and o.pronargdefaults = 0
           and (o.proargmodes is null or o.proargmodes::text ~ '^\{i,i,i(,t)*\}$'), false)         as plain_in_args_no_defaults,
  coalesce(pg_get_function_result(o.oid) is not null, false)                                         as result_type_readable,
  coalesce(pg_get_userbyid(o.proowner) = current_user, false)                                        as owner_is_current_user,
  coalesce(o.prosrc !~* 'midhigh_is_approved_peer', false)                                           as not_already_approval_checked,
  to_regprocedure('public.midhigh_reserve_post_attachment_core(uuid,bigint,text)') is null           as core_name_free,
  coalesce((select count(*) from pg_depend d
             where d.refobjid = o.oid and d.deptype = 'n'
               and d.classid::regclass::text in ('pg_policy', 'pg_trigger', 'pg_rewrite', 'pg_attrdef', 'pg_constraint', 'pg_event_trigger')) = 0, false) as no_object_depends_on_it,
  to_regprocedure('public.midhigh_is_approved_peer(uuid)') is not null                               as approval_helper_exists
from (select to_regprocedure('public.reserve_post_attachment(uuid,bigint,text)') as fn) f
left join pg_proc o on o.oid = f.fn;


-- 0-7. 첨부 함수 참조 현황 (정보용. 값이 보이면 해당 정책/함수가 이 함수를 이름으로 호출 중임)
--   기대: can_upload_reserved_post_attachment 를 참조하는 storage.objects 정책이 보이면 그 함수는 이름 변경 대상이 아님(이 파일도 변경하지 않음).
select 'storage_policy' as kind, p.policyname as name, p.cmd, p.roles::text as roles
from pg_policies p
where p.schemaname = 'storage' and p.tablename = 'objects'
  and (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~* 'can_upload_reserved_post_attachment|reserve_post_attachment'
union all
select 'function', p.oid::regprocedure::text,
       case when p.prosecdef then 'secdef' else 'invoker' end,
       'auth_exec=' || has_function_privilege('authenticated', p.oid, 'EXECUTE') || ', anon_exec=' || has_function_privilege('anon', p.oid, 'EXECUTE')
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('reserve_post_attachment', 'can_upload_reserved_post_attachment', 'midhigh_reserve_post_attachment_core')
order by 1, 2;


-- =====================================================================
-- Part A. posts / comments / post_likes 정책 적용 (한 트랜잭션). A-1 의 확인 값 2개를 바꾼 뒤 begin 부터 commit 까지 한 번에 실행합니다.
--   값이 기본값이면 A-2 게이트가 예외로 중단하고 트랜잭션 전체가 롤백되어 아무 것도 바뀌지 않습니다.
--   (SQL Editor 가 오류 후 트랜잭션을 열어 둔 경우 ROLLBACK; 을 한 번 실행하세요.)
-- =====================================================================
begin;

set local lock_timeout = '5s';

-- A-1. 사람이 바꿔야 하는 확인 값 2개
--   AUDIT_REVIEWED                      : 감사 1-1/1-9 결과와 Part 0 을 검토했고 이 파일의 설계(RESTRICTIVE 추가)에 동의한다.
--   UNAPPROVED_ACCESS_LOSS_ACKNOWLEDGED : 적용 즉시 미승인·승인 취소 회원이 공개 게시글을 볼 수 없게 되며(홈/게시판은 빈 화면이 됨),
--                                         승인된 운영자·테스트 계정이 있음을 확인했다.
set local step53_3.confirm = 'AUDIT_REVIEWED';
set local step53_3.impact = 'UNAPPROVED_ACCESS_LOSS_ACKNOWLEDGED';

-- A-2. 게이트: 하나라도 어긋나면 예외로 중단 (트랜잭션 전체 롤백)
do $gate$
declare
  v_def text;
begin
  if coalesce(current_setting('step53_3.confirm', true), '') <> 'AUDIT_REVIEWED' then
    raise exception 'step53_3 abort: audit results not confirmed by an operator (step53_3.confirm)';
  end if;
  if coalesce(current_setting('step53_3.impact', true), '') <> 'UNAPPROVED_ACCESS_LOSS_ACKNOWLEDGED' then
    raise exception 'step53_3 abort: access-loss impact not acknowledged by an operator (step53_3.impact)';
  end if;

  if (select count(*) from pg_class c
       where c.oid in ('public.posts'::regclass, 'public.comments'::regclass, 'public.post_likes'::regclass)
         and c.relkind = 'r' and c.relrowsecurity) <> 3 then
    raise exception 'step53_3 abort: posts/comments/post_likes must be ordinary tables with RLS enabled';
  end if;
  if (select count(*) from pg_attribute a
       where a.attname = 'post_id' and not a.attisdropped
         and a.attrelid in ('public.comments'::regclass, 'public.post_likes'::regclass)) <> 2 then
    raise exception 'step53_3 abort: comments.post_id / post_likes.post_id columns not found';
  end if;

  if to_regprocedure('public.midhigh_is_approved_peer(uuid)') is null then
    raise exception 'step53_3 abort: public.midhigh_is_approved_peer(uuid) not found (apply step52-3 first)';
  end if;
  if not (select p.prosecdef and coalesce(p.proconfig, '{}'::text[])::text ~ 'search_path='
          from pg_proc p where p.oid = 'public.midhigh_is_approved_peer(uuid)'::regprocedure) then
    raise exception 'step53_3 abort: approval helper is not SECURITY DEFINER with a fixed search_path';
  end if;
  if has_function_privilege('anon', 'public.midhigh_is_approved_peer(uuid)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.midhigh_is_approved_peer(uuid)', 'EXECUTE') then
    raise exception 'step53_3 abort: approval helper EXECUTE privileges differ from step52-3';
  end if;

  if exists (select 1 from pg_policies p
             where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
               and p.policyname in ('midhigh_posts_approved_only', 'midhigh_comments_approved_only', 'midhigh_comments_post_visible',
                                    'midhigh_post_likes_approved_only', 'midhigh_post_likes_post_visible')) then
    raise exception 'step53_3 abort: one of the new policy names is already in use';
  end if;
  -- 이미 있는 RESTRICTIVE 정책은 이 파일이 가정하지 않은 상태이므로 운영자가 먼저 검토
  if exists (select 1 from pg_policies p
             where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes') and p.permissive = 'RESTRICTIVE') then
    raise exception 'step53_3 abort: a RESTRICTIVE policy already exists on posts/comments/post_likes (review Part 0-2)';
  end if;
  -- STEP 50 의 좋아요 개인정보 보호가 유지되어야 함(무조건 SELECT 정책이 되살아나 있으면 중단)
  if exists (select 1 from pg_policies p
             where p.schemaname = 'public' and p.tablename = 'post_likes' and p.cmd in ('SELECT', 'ALL')
               and p.permissive = 'PERMISSIVE' and btrim(coalesce(p.qual, ''), '() ') = 'true') then
    raise exception 'step53_3 abort: post_likes has an unconditional SELECT policy (STEP 50 privacy not in effect)';
  end if;

  if has_table_privilege('anon', 'public.posts', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.comments', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'public.post_likes', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'step53_3 abort: anon has table privileges on posts/comments/post_likes';
  end if;

  -- 모든 회원이 잠기는 사고를 막기 위해 승인 회원이 한 명 이상 있어야 함
  if not exists (select 1 from public.profiles where verification_status = 'approved') then
    raise exception 'step53_3 abort: no approved member exists (everyone would be locked out)';
  end if;

  -- 기존 정책 불변 확인용 기준선과 행 수 기준선 (트랜잭션 로컬)
  perform set_config('step53_3.policy_fp',
    (select coalesce(md5(string_agg(concat_ws('|', p.tablename, p.policyname, p.cmd, p.permissive, p.roles::text, p.qual, p.with_check),
                                    E'\n' order by p.tablename, p.policyname)), 'none')
       from pg_policies p where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')), true);
  perform set_config('step53_3.rows_before',
    (select (select count(*) from public.posts)::text || ':' || (select count(*) from public.comments)::text || ':' || (select count(*) from public.post_likes)::text), true);
end
$gate$;

-- A-3. 정책 추가 (기존 정책은 건드리지 않음)
create policy midhigh_posts_approved_only on public.posts
  as restrictive for all to authenticated
  using ((select public.midhigh_is_approved_peer((select auth.uid()))))
  with check ((select public.midhigh_is_approved_peer((select auth.uid()))));

create policy midhigh_comments_approved_only on public.comments
  as restrictive for all to authenticated
  using ((select public.midhigh_is_approved_peer((select auth.uid()))))
  with check ((select public.midhigh_is_approved_peer((select auth.uid()))));

create policy midhigh_post_likes_approved_only on public.post_likes
  as restrictive for all to authenticated
  using ((select public.midhigh_is_approved_peer((select auth.uid()))))
  with check ((select public.midhigh_is_approved_peer((select auth.uid()))));

-- 댓글·좋아요는 호출자에게 보이는 게시글에만 연결 (posts 정책이 나중에 좁아져도 따라감. 서브쿼리는 호출자의 posts RLS 를 적용받음)
create policy midhigh_comments_post_visible on public.comments
  as restrictive for insert to authenticated
  with check (exists (select 1 from public.posts p where p.id = post_id));

create policy midhigh_post_likes_post_visible on public.post_likes
  as restrictive for insert to authenticated
  with check (exists (select 1 from public.posts p where p.id = post_id));

-- A-4. 사후 확인과 자체 시험: 하나라도 어긋나면 전체 롤백 (읽기만 함. 데이터는 쓰지 않음)
do $verify$
declare
  v_ghost    uuid := gen_random_uuid();
  v_approved uuid;
  v_n        bigint;
  v_posts    bigint := (select count(*) from public.posts);
  v_comments bigint := (select count(*) from public.comments);
  v_fp       text;
begin
  -- 구조: 정책 5개가 의도한 모양이어야 함
  if (select count(*) from pg_policies p
       where p.schemaname = 'public' and p.permissive = 'RESTRICTIVE' and p.roles = array['authenticated']::name[]
         and (((p.tablename, p.policyname, p.cmd) in (('posts', 'midhigh_posts_approved_only', 'ALL'),
                                                       ('comments', 'midhigh_comments_approved_only', 'ALL'),
                                                       ('post_likes', 'midhigh_post_likes_approved_only', 'ALL'))
               and p.qual like '%midhigh_is_approved_peer%' and p.with_check like '%midhigh_is_approved_peer%')
           or ((p.tablename, p.policyname, p.cmd) in (('comments', 'midhigh_comments_post_visible', 'INSERT'),
                                                       ('post_likes', 'midhigh_post_likes_post_visible', 'INSERT'))
               and p.with_check like '%posts%'))) <> 5 then
    raise exception 'step53_3 verify: the five new policies are not as expected';
  end if;

  -- 기존 정책 불변 (새 정책 5개 제외)
  select coalesce(md5(string_agg(concat_ws('|', p.tablename, p.policyname, p.cmd, p.permissive, p.roles::text, p.qual, p.with_check),
                                 E'\n' order by p.tablename, p.policyname)), 'none') into v_fp
    from pg_policies p
   where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
     and p.policyname not in ('midhigh_posts_approved_only', 'midhigh_comments_approved_only', 'midhigh_comments_post_visible',
                              'midhigh_post_likes_approved_only', 'midhigh_post_likes_post_visible');
  if v_fp is distinct from current_setting('step53_3.policy_fp', true) then
    raise exception 'step53_3 verify: existing policies changed';
  end if;
  if (select (select count(*) from public.posts)::text || ':' || (select count(*) from public.comments)::text || ':' || (select count(*) from public.post_likes)::text)
       is distinct from current_setting('step53_3.rows_before', true) then
    raise exception 'step53_3 verify: row counts changed';
  end if;

  -- 존재하지 않는(= 미승인) 사용자: 세 테이블 모두 0행이어야 함
  perform set_config('request.jwt.claim.sub', v_ghost::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ghost, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.posts;
  if v_n <> 0 then raise exception 'step53_3 verify: unapproved caller can still read % post(s)', v_n; end if;
  select count(*) into v_n from public.comments;
  if v_n <> 0 then raise exception 'step53_3 verify: unapproved caller can still read % comment(s)', v_n; end if;
  select count(*) into v_n from public.post_likes;
  if v_n <> 0 then raise exception 'step53_3 verify: unapproved caller can still read % like(s)', v_n; end if;
  execute 'reset role';

  -- 승인 회원 한 명(식별자는 출력하지 않음): 이전과 같은 건수를 읽어야 함. 없으면 SKIP
  begin
    select p.id into v_approved from public.profiles p where p.verification_status = 'approved' order by p.id limit 1;
  exception when others then
    v_approved := null;
  end;
  if v_approved is null then
    raise notice 'step53_3 verify: approved-member read path SKIPPED (no approved profile); verify it with Part B-6';
  else
    perform set_config('request.jwt.claim.sub', v_approved::text, true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_approved, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into v_n from public.posts;
    if v_n <> v_posts then raise exception 'step53_3 verify: approved caller reads % of % posts', v_n, v_posts; end if;
    select count(*) into v_n from public.comments;
    if v_n <> v_comments then raise exception 'step53_3 verify: approved caller reads % of % comments', v_n, v_comments; end if;
    execute 'reset role';
  end if;

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end
$verify$;

commit;


-- =====================================================================
-- Part A2. Storage 첨부 읽기·업로드 정책 (별도 트랜잭션). Part A 를 먼저 적용한 뒤 실행하세요.
--   storage.objects 의 소유자 권한이 없어 오류가 나면(0-5 의 can_create_policy=false) Dashboard 에서 같은 조건으로 만들고 Part B 로 진행하세요.
--   세 정책 모두 조건이 "bucket_id <> 'post-attachments' or 호출자 승인" 이라 post-attachments 버킷에만 승인이 필요합니다.
--   다른 버킷(교사 서류 teacher-documents, 프로필 사진 profile-avatars 등)은 bucket_id <> ... 가 true 라 영향이 없습니다.
--   정책은 authenticated 에만 적용되며 service_role 은 RLS 를 우회합니다(서버 업로드 라우트는 코드에서 승인 검사).
-- =====================================================================
begin;

set local lock_timeout = '5s';

set local step53_3.confirm = 'AUDIT_REVIEWED';

do $gate2$
begin
  if coalesce(current_setting('step53_3.confirm', true), '') <> 'AUDIT_REVIEWED' then
    raise exception 'step53_3 A2 abort: audit results not confirmed by an operator (step53_3.confirm)';
  end if;
  if to_regprocedure('public.midhigh_is_approved_peer(uuid)') is null then
    raise exception 'step53_3 A2 abort: public.midhigh_is_approved_peer(uuid) not found';
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'storage.objects'::regclass) then
    raise exception 'step53_3 A2 abort: RLS is not enabled on storage.objects';
  end if;
  if not exists (select 1 from storage.buckets b where b.id = 'post-attachments') then
    raise exception 'step53_3 A2 abort: bucket post-attachments not found';
  end if;
  if exists (select 1 from pg_policies p
             where p.schemaname = 'storage' and p.tablename = 'objects'
               and p.policyname in ('midhigh_post_attachments_read_approved', 'midhigh_post_attachments_insert_approved', 'midhigh_post_attachments_update_approved')) then
    raise exception 'step53_3 A2 abort: a new policy name is already in use';
  end if;
  -- anon/public 이 첨부 버킷(또는 버킷 조건 없이 전체)을 읽을 수 있으면 authenticated 전용 정책으로는 막을 수 없으므로 중단
  if exists (select 1 from pg_policies p
             where p.schemaname = 'storage' and p.tablename = 'objects' and p.cmd in ('SELECT', 'INSERT', 'UPDATE', 'ALL') and p.permissive = 'PERMISSIVE'
               and p.roles && array['public', 'anon']::name[]
               and ((coalesce(p.qual, '') || coalesce(p.with_check, '')) ~* 'post-attachments' or (coalesce(p.qual, '') || coalesce(p.with_check, '')) !~* 'bucket_id')) then
    raise exception 'step53_3 A2 abort: a SELECT/INSERT/UPDATE policy open to anon/public covers post-attachments (narrow its roles first, see Part 0-3)';
  end if;
  if exists (select 1 from pg_policies p
             where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'RESTRICTIVE') then
    raise exception 'step53_3 A2 abort: a RESTRICTIVE policy already exists on storage.objects (review it first)';
  end if;
  perform set_config('step53_3.storage_fp',
    (select coalesce(md5(string_agg(concat_ws('|', p.policyname, p.cmd, p.permissive, p.roles::text, p.qual, p.with_check), E'\n' order by p.policyname)), 'none')
       from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects'), true);
end
$gate2$;

create policy midhigh_post_attachments_read_approved on storage.objects
  as restrictive for select to authenticated
  using (bucket_id <> 'post-attachments' or (select public.midhigh_is_approved_peer((select auth.uid()))));

create policy midhigh_post_attachments_insert_approved on storage.objects
  as restrictive for insert to authenticated
  with check (bucket_id <> 'post-attachments' or (select public.midhigh_is_approved_peer((select auth.uid()))));

create policy midhigh_post_attachments_update_approved on storage.objects
  as restrictive for update to authenticated
  using (bucket_id <> 'post-attachments' or (select public.midhigh_is_approved_peer((select auth.uid()))))
  with check (bucket_id <> 'post-attachments' or (select public.midhigh_is_approved_peer((select auth.uid()))));

do $verify2$
declare
  v_ghost uuid := gen_random_uuid();
  v_n     bigint;
begin
  if (select count(*) from pg_policies p
       where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'RESTRICTIVE' and p.roles = array['authenticated']::name[]
         and p.policyname like 'midhigh\_post\_attachments\_%\_approved' escape '\'
         and ((p.cmd = 'SELECT' and p.qual like '%post-attachments%' and p.qual like '%midhigh_is_approved_peer%')
           or (p.cmd = 'INSERT' and p.with_check like '%post-attachments%' and p.with_check like '%midhigh_is_approved_peer%')
           or (p.cmd = 'UPDATE' and p.qual like '%post-attachments%' and p.qual like '%midhigh_is_approved_peer%'
               and p.with_check like '%post-attachments%' and p.with_check like '%midhigh_is_approved_peer%'))) <> 3 then
    raise exception 'step53_3 A2 verify: storage policies are not as expected';
  end if;
  if (select coalesce(md5(string_agg(concat_ws('|', p.policyname, p.cmd, p.permissive, p.roles::text, p.qual, p.with_check), E'\n' order by p.policyname)), 'none')
        from pg_policies p
       where p.schemaname = 'storage' and p.tablename = 'objects'
         and p.policyname not in ('midhigh_post_attachments_read_approved', 'midhigh_post_attachments_insert_approved', 'midhigh_post_attachments_update_approved'))
     is distinct from current_setting('step53_3.storage_fp', true) then
    raise exception 'step53_3 A2 verify: existing storage policies changed';
  end if;

  perform set_config('request.jwt.claim.sub', v_ghost::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ghost, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'post-attachments';
  if v_n <> 0 then raise exception 'step53_3 A2 verify: unapproved caller can list % attachment object(s)', v_n; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  raise notice 'step53_3 A2: approved-member attachment read is NOT exercised here; verify it with Part B-6';
end
$verify2$;

commit;


-- =====================================================================
-- Part A3. reserve_post_attachment 승인 래퍼 (별도 트랜잭션). Part 0-6 이 모두 true 일 때만 실행하세요.
--   기존 함수는 이름만 midhigh_reserve_post_attachment_core 로 바뀌고 본문은 그대로입니다(실행 권한만 service_role 등 기존 것에서 authenticated/anon/PUBLIC 회수).
--   같은 이름·인자명·반환형·변동성의 래퍼가 auth.uid() 의 approved 여부를 확인한 뒤 core 를 호출합니다. 예약 테이블·데이터는 건드리지 않습니다.
--   함수 이름 변경은 짧은 잠금이 필요합니다(lock_timeout 5초). 업로드가 한산한 시간에 실행하세요.
--   이 단계는 예약 데이터를 쓰지 않습니다(자체 시험은 존재하지 않는 uuid 로 승인 거절만 확인). 승인 교사의 실제 예약 성공은 Part B-6 으로 확인하세요.
-- =====================================================================
begin;

set local lock_timeout = '5s';

set local step53_3.confirm = 'AUDIT_REVIEWED';

do $gate3$
declare
  o pg_proc%rowtype;
begin
  if coalesce(current_setting('step53_3.confirm', true), '') <> 'AUDIT_REVIEWED' then
    raise exception 'step53_3 A3 abort: audit results not confirmed by an operator (step53_3.confirm)';
  end if;
  if to_regprocedure('public.midhigh_is_approved_peer(uuid)') is null then
    raise exception 'step53_3 A3 abort: public.midhigh_is_approved_peer(uuid) not found';
  end if;
  select * into o from pg_proc p where p.oid = to_regprocedure('public.reserve_post_attachment(uuid,bigint,text)');
  if not found then
    raise exception 'step53_3 A3 abort: public.reserve_post_attachment(uuid,bigint,text) not found';
  end if;
  if not (o.prosecdef and coalesce(o.proconfig, '{}'::text[])::text ~ 'search_path=') then
    raise exception 'step53_3 A3 abort: reserve_post_attachment is not SECURITY DEFINER with a fixed search_path';
  end if;
  if not has_function_privilege('authenticated', o.oid, 'EXECUTE') or has_function_privilege('anon', o.oid, 'EXECUTE') then
    raise exception 'step53_3 A3 abort: reserve_post_attachment EXECUTE privileges differ from the audited state';
  end if;
  if o.prokind <> 'f' or o.pronargdefaults <> 0 or (o.proargmodes is not null and o.proargmodes::text !~ '^\{i,i,i(,t)*\}$') then
    raise exception 'step53_3 A3 abort: reserve_post_attachment has defaults/OUT arguments or is not a plain function (wrapper cannot be generated safely)';
  end if;
  if pg_get_function_result(o.oid) is null or pg_get_userbyid(o.proowner) <> current_user then
    raise exception 'step53_3 A3 abort: return type unreadable or function owner differs from the current user';
  end if;
  if o.prosrc ~* 'midhigh_is_approved_peer' then
    raise exception 'step53_3 A3 abort: reserve_post_attachment already checks approval (nothing to do)';
  end if;
  if to_regprocedure('public.midhigh_reserve_post_attachment_core(uuid,bigint,text)') is not null then
    raise exception 'step53_3 A3 abort: core function name already exists (wrapper may already be applied)';
  end if;
  -- 정책·트리거·뷰·기본값·제약이 OID 로 이 함수를 참조하면 이름 변경 시 래퍼를 우회하므로 중단
  if exists (select 1 from pg_depend d
              where d.refobjid = o.oid and d.deptype = 'n'
                and d.classid::regclass::text in ('pg_policy', 'pg_trigger', 'pg_rewrite', 'pg_attrdef', 'pg_constraint', 'pg_event_trigger')) then
    raise exception 'step53_3 A3 abort: a policy/trigger/view/default depends on reserve_post_attachment by OID (renaming would bypass the wrapper)';
  end if;
  perform set_config('step53_3.reserve_sig',
    pg_get_function_identity_arguments(o.oid) || ' => ' || pg_get_function_result(o.oid) || ' ' || o.provolatile::text, true);
  perform set_config('step53_3.reserve_srcmd5', md5(o.prosrc), true);
end
$gate3$;

do $apply3$
declare
  v_old oid := 'public.reserve_post_attachment(uuid,bigint,text)'::regprocedure::oid;
  v_args text;
  v_res  text;
  v_vol  text;
  v_set  boolean;
  v_svc  boolean;
  v_call text := 'public.midhigh_reserve_post_attachment_core($1, $2, $3)';
begin
  select pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid),
         case p.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end, p.proretset
    into v_args, v_res, v_vol, v_set
    from pg_proc p where p.oid = v_old;
  v_svc := exists (select 1 from pg_roles where rolname = 'service_role') and has_function_privilege('service_role', v_old, 'EXECUTE');

  execute 'alter function public.reserve_post_attachment(uuid, bigint, text) rename to midhigh_reserve_post_attachment_core';
  execute 'revoke all on function public.midhigh_reserve_post_attachment_core(uuid, bigint, text) from public, anon, authenticated';

  execute format($f$create function public.reserve_post_attachment(%s) returns %s language plpgsql %s security definer set search_path = ''
as $w$
begin
  if auth.uid() is null or not coalesce(public.midhigh_is_approved_peer(auth.uid()), false) then
    raise exception 'teacher approval required' using errcode = '42501';
  end if;
  %s
end
$w$
$f$, v_args, v_res, v_vol,
    case when v_set then 'return query select * from ' || v_call || ';' else 'return ' || v_call || ';' end);

  execute 'revoke all on function public.reserve_post_attachment(uuid, bigint, text) from public, anon';
  execute 'grant execute on function public.reserve_post_attachment(uuid, bigint, text) to authenticated';
  if v_svc then
    execute 'grant execute on function public.reserve_post_attachment(uuid, bigint, text) to service_role';
  end if;
end
$apply3$;

do $verify3$
declare
  v_ghost uuid := gen_random_uuid();
  w pg_proc%rowtype;
  c pg_proc%rowtype;
begin
  select * into w from pg_proc p where p.oid = 'public.reserve_post_attachment(uuid,bigint,text)'::regprocedure;
  select * into c from pg_proc p where p.oid = 'public.midhigh_reserve_post_attachment_core(uuid,bigint,text)'::regprocedure;

  if not (w.prosecdef and coalesce(w.proconfig, '{}'::text[])::text ~ 'search_path=')
     or not has_function_privilege('authenticated', w.oid, 'EXECUTE') or has_function_privilege('anon', w.oid, 'EXECUTE')
     or w.prosrc !~ 'midhigh_is_approved_peer' or w.prosrc !~ 'midhigh_reserve_post_attachment_core' then
    raise exception 'step53_3 A3 verify: wrapper properties are not as expected';
  end if;
  if (pg_get_function_identity_arguments(w.oid) || ' => ' || pg_get_function_result(w.oid) || ' ' || w.provolatile::text)
       is distinct from current_setting('step53_3.reserve_sig', true) then
    raise exception 'step53_3 A3 verify: wrapper signature/return type differs from the original';
  end if;
  if md5(c.prosrc) is distinct from current_setting('step53_3.reserve_srcmd5', true)
     or has_function_privilege('authenticated', c.oid, 'EXECUTE') or has_function_privilege('anon', c.oid, 'EXECUTE') then
    raise exception 'step53_3 A3 verify: core body changed or core is still callable by authenticated/anon';
  end if;

  perform set_config('request.jwt.claim.sub', v_ghost::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ghost, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    perform public.reserve_post_attachment(gen_random_uuid(), 1::bigint, 'png');
    raise exception 'step53_3 A3 verify: unapproved caller reached the reservation function' using errcode = 'XX001';
  exception when insufficient_privilege then
    null;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  raise notice 'step53_3 A3: approved-member reservation is NOT exercised here (no data is written); verify it with Part B-6';
end
$verify3$;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (기대값과 일치해야 함). 번호 하나씩 선택 실행하세요.
-- =====================================================================

-- B-1. 새 정책 (기대: 테이블 정책 5행 + storage 3행. 모두 permissive=RESTRICTIVE, roles={authenticated})
select p.schemaname, p.tablename, p.policyname, p.cmd, p.permissive, p.roles::text as roles, p.qual, p.with_check
from pg_policies p
where p.policyname in ('midhigh_posts_approved_only', 'midhigh_comments_approved_only', 'midhigh_comments_post_visible',
                       'midhigh_post_likes_approved_only', 'midhigh_post_likes_post_visible',
                       'midhigh_post_attachments_read_approved', 'midhigh_post_attachments_insert_approved', 'midhigh_post_attachments_update_approved')
order by p.schemaname, p.tablename, p.policyname;

-- B-2. 기존 정책 무변경 (기대: 0-2 결과에 위 5행만 추가된 것과 같음. 이름이 midhigh_ 로 시작하는 새 정책을 제외하고 비교)
select p.tablename, p.policyname, p.cmd, p.permissive, p.roles::text as roles, p.qual as using_expr, p.with_check as with_check_expr
from pg_policies p
where p.schemaname = 'public' and p.tablename in ('posts', 'comments', 'post_likes')
  and p.policyname not in ('midhigh_posts_approved_only', 'midhigh_comments_approved_only', 'midhigh_comments_post_visible',
                           'midhigh_post_likes_approved_only', 'midhigh_post_likes_post_visible')
order by p.tablename, p.cmd, p.policyname;

-- B-3. 행 수 불변 (기대: 0-4 와 같음)
select (select count(*) from public.posts) as posts, (select count(*) from public.comments) as comments, (select count(*) from public.post_likes) as post_likes;

-- B-4. 승인 헬퍼 권한 무변경 (기대: secdef=true, search_path 고정, anon_exec=false, auth_exec=true)
select p.oid::regprocedure::text as fn, p.prosecdef as secdef, p.proconfig::text as config,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p where p.oid = 'public.midhigh_is_approved_peer(uuid)'::regprocedure;

-- B-5. anon 직접 접근 여전히 차단 (기대: 모두 false)
select has_table_privilege('anon', 'public.posts', 'SELECT,INSERT,UPDATE,DELETE') as anon_posts,
       has_table_privilege('anon', 'public.comments', 'SELECT,INSERT,UPDATE,DELETE') as anon_comments,
       has_table_privilege('anon', 'public.post_likes', 'SELECT,INSERT,UPDATE,DELETE') as anon_post_likes;

-- B-5a. 첨부 예약 함수 상태 (기대: 래퍼 secdef=true·search_path 고정·auth_exec=true·anon_exec=false·본문에 승인 헬퍼 호출 있음,
--        core secdef=true·auth_exec=false·anon_exec=false, can_upload_reserved_post_attachment 는 적용 전과 동일(변경 없음))
select p.oid::regprocedure::text as fn, p.prosecdef as secdef, p.proconfig::text as config,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       (p.prosrc ~* 'midhigh_is_approved_peer') as checks_approval,
       pg_get_function_result(p.oid) as result_type
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('reserve_post_attachment', 'midhigh_reserve_post_attachment_core', 'can_upload_reserved_post_attachment')
order by p.proname;

-- B-5b. 다른 버킷 영향 없음 확인 (기대: 위 3개 정책의 식이 모두 "bucket_id <> 'post-attachments' or ..." 형태이며 다른 버킷 조건 없음)
select p.policyname, p.cmd, p.qual, p.with_check
from pg_policies p
where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname like 'midhigh\_post\_attachments\_%' escape '\'
order by p.policyname;

-- B-6. 적용 직후 반드시 할 실사용 시험 (이 파일은 실행하지 않음 - 승인 교사 계정 1개와 미승인 계정 1개 필요. 미승인 계정이 없으면 SKIP 으로 기록)
--   승인 교사 JWT:
--     1) 홈·자유·가입인사·질문 게시판 목록과 글 상세, 댓글 목록이 이전과 같음
--     2) 글 작성·수정·삭제, 댓글 작성·삭제, 좋아요 추가·취소가 동작하고 좋아요 개수가 그대로
--     3) 파일 첨부 업로드·목록·다운로드(서명 URL)가 동작, 피드·알림·나의 활동이 그대로
--   미승인(pending) JWT:
--     4) REST 로 posts/comments 조회 -> 빈 배열(오류 아님), insert/update/delete -> 42501 또는 0행
--     5) /api/post-attachments/validate · upload -> 403, storage list/createSignedUrl(post-attachments) -> 빈 목록 또는 거절,
--        rpc('reserve_post_attachment') 직접 호출 -> 42501 'teacher approval required'
--     (승인 취소 회원의 기존 예약으로 storage 직접 업로드 -> 거절. 서버 라우트는 승인 검사로 거절)
--     6) 교사 인증 신청·서류 제출·프로필 편집은 계속 동작
--   승인 취소로 상태를 바꾼 계정은 실제 회원이 아닌 테스트 계정으로만 시험하고, review_teacher_request 권한은 열지 않습니다.


-- =====================================================================
-- Part C. 롤백 (필요 시에만, 기본 주석 처리). 정책 삭제와 예약 함수 복원만 하며 데이터·기존 정책은 그대로입니다.
--   롤백하면 미승인 회원도 다시 공개 게시글을 읽을 수 있습니다(적용 전 상태). 순서 상관 없이 안전합니다.
-- =====================================================================
-- begin;
-- set local lock_timeout = '5s';
-- drop policy if exists midhigh_post_attachments_update_approved on storage.objects;
-- drop policy if exists midhigh_post_attachments_insert_approved on storage.objects;
-- drop policy if exists midhigh_post_attachments_read_approved on storage.objects;
-- drop policy if exists midhigh_post_likes_post_visible on public.post_likes;
-- drop policy if exists midhigh_post_likes_approved_only on public.post_likes;
-- drop policy if exists midhigh_comments_post_visible on public.comments;
-- drop policy if exists midhigh_comments_approved_only on public.comments;
-- drop policy if exists midhigh_posts_approved_only on public.posts;
-- commit;
--
-- Part A3 롤백 (래퍼를 지우고 원래 함수 이름·권한을 복원. 예약 데이터는 그대로):
-- begin;
-- set local lock_timeout = '5s';
-- drop function public.reserve_post_attachment(uuid, bigint, text);
-- alter function public.midhigh_reserve_post_attachment_core(uuid, bigint, text) rename to reserve_post_attachment;
-- grant execute on function public.reserve_post_attachment(uuid, bigint, text) to authenticated;
-- commit;
