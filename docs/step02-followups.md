# STEP 02 후속 과제 (인증·DB 의존성 기록)

STEP 02 에서 MIDHIGH 전용 기능(교사 인증·익명·교사 전용)의 화면·라우트·컴포넌트·라이브러리·테스트를 제거·분리했다.
아래 항목은 **DB 또는 인증 구조 재설계가 필요해 임의로 우회하지 않고** 남겨 둔 의존성이다. 모두 접근 차단(fail-closed) 상태이며 권한 검사를 완화하지 않았다.

## STEP 06~10 (인증·권한)
- `src/lib/memberAccess.ts`, `src/components/ApprovedOnly.tsx`: `profiles.verification_status === "approved"` 를 이용 권한 기준으로 임시 사용. 소셜 로그인·신규 회원 권한 모델로 교체한다.
- `src/app/api/comment-images/route.ts`: 동일 기준(`verification_status`)으로 서버 검증.
- `src/app/api/post-attachments/{upload,validate}/route.ts`: RPC `midhigh_is_approved_peer` 호출.
- `src/app/api/profile-avatar/route.ts`: 오류 코드 `profile_teacher_required`, 승인 회원 판별 RPC.
- `src/lib/useDmAccess.ts`, `src/lib/directMessages.ts`, `src/lib/follows.ts`, `src/lib/myActivity.ts`, `src/lib/polls.ts`: 오류 코드 `dm_teacher_required`·`activity_teacher_required`·`poll_teacher_required` 문자열 매칭(사용자 노출 문구만 일반화함). DB 함수가 바뀌면 함께 교체한다.
- 관리자 판별: `midhigh_admins` 테이블 사용(`useAdminGate`, `HeaderProfileMenu`, `admin/page`, `admin/appeals`, `admin/reports`). 신규 관리자 모델 필요.
- `src/proxy.ts`, 홈·관리자 그룹: 제거된 교사 인증·익명 경로 참조를 정리했으나, 신규 로그인 흐름 연결은 후속 단계.

## STEP 05 (DB 설계)
- STEP 05-1: 설계 `docs/database-architecture.md`, 테스트 계획 `docs/database-test-plan.md`, 아래 의존성의 교체 계획 `docs/auth-dependency-plan.md` 를 작성했다(코드는 변경하지 않음). 관리자 판별은 `public.admin_roles`/`is_admin()` 로 교체 예정이다(마이그레이션 `20261216000000_step05_foundation.sql`, 신규 프로젝트에 적용 완료·원격 읽기 전용 검증 통과, 로컬 DB 검증: pgTAP 189개·e2e 37개 통과, 결과·알려진 한계는 `docs/database-test-plan.md`). 같은 마이그레이션에 관리자 권한 변경 감사 기록 `admin_audit_logs` 기반을 포함했다(조회 UI STEP 40, 보존기간·개인정보 기준 STEP 46, 최고 관리자 관리·비상 복구 절차는 `docs/database-architecture.md` 4-2).
- RPC 이름(`poll_*`, `report_content`, `dm_*`, `admin_dashboard_*`, `admin_ops_overview`)과 테이블은 이전 DB 를 전제로 한다. 관리자 RPC 는 교사 인증·익명 지표를 여전히 반환할 수 있으나 UI 파서가 무시한다.
- 앱이 더 이상 참조하지 않는 이전 DB 객체: `anon_*` RPC, `anon-comment-images` 버킷, 교사 서류 버킷·보존 객체. 신규 DB 에는 만들지 않는다.
- `profiles.school_level`, `profiles.subject`: `profile-setup` 이 필수 입력·저장에 사용하고 `follows.ts`·`MessageComposePage`·`directMessages.ts` 의 타입이 컬럼을 읽는다. 프로필 모델 확정 후 제거한다(현재 공개 화면 표시는 제거함).
- `src/lib/profileExtras.ts` `INTEREST_SUBJECTS`(교과 목록)와 프로필의 관심 항목: 신규 서비스 관심사(지역·부동산 등)로 교체 필요.
- `src/lib/freeBoardCategories.ts` `INFORMATION_TOPICS`·`subcategory`: 교사 성격의 말머리. 게시판·카테고리 재설계 시 교체.
- 질문(Q&A) 게시판 전용 파일(`/board/question`, `questionTopics`, `QuestionTopic*`, `QuestionSubjectFilter`, 관련 라이브 검증 스크립트)은 제거했다. 공통 게시판 코드는 보존했다. 독립 질문게시판은 도입하지 않으며, 질문은 자유게시판의 게시글 유형으로 **STEP 11~15** 에서 개발한다(`docs/requirements.md` 의 커뮤니티 구조). 아래 공통 기반은 그대로 재사용한다.

## 질문 유형(자유게시판, STEP 11~15) 재사용 기반
- `src/lib/boardConfig.ts`: `BOARD_KEYS`·`BOARD_CONFIGS` 에 키를 추가하면 게시판이 늘어난다(경로·문구·`categories`·`attachments`·`bodyImages`·`commentLabel` 설정). 질문 유형 글은 새 게시판이 아니라 자유게시판의 유형이므로, 유형에 따라 댓글 라벨을 "답변" 으로 바꾸는 방식으로 확장한다.
- `src/lib/publicBoards.ts`: 화면별 허용 목록(`INTEGRATED_FEED_BOARD_TYPES`, `POPULAR_FEED_BOARD_TYPES`, `FOLLOWING_FEED_BOARD_TYPES`, `PROFILE_BOARD_TYPES`)에 명시적으로 추가해야 노출된다. `boardLabel`·`boardPostHref` 는 설정을 따른다.
- `src/components/BoardPage.tsx`: 목록·검색·페이지네이션·작성·수정·삭제·댓글·대댓글·좋아요·투표·Tiptap 본문·첨부가 보드 설정 기반이다. 질문 전용 분류(topic/subject) 분기만 제거했다. 새 분류가 필요하면 보드 설정에 확장 지점을 추가한다.
- `src/app/api/post-attachments/upload/route.ts`: 게시판 종류별 첨부 허용을 `board_type` 으로 판단(`free` 파일·이미지, `welcome` 이미지). 질문 유형 글의 이미지·파일을 허용하려면 여기와 DB 정책을 함께 확장한다.
- `src/lib/notifications.ts`: 알림 종류 `answer` 와 '답변' 표기를 보존했다. 답변 채택 알림은 STEP 05 DB 설계 후 종류를 추가한다.
- 댓글·대댓글(`commentImages*`, 댓글 UI), 좋아요(`postLikes`), 투표(`polls`, `PollPanel`), 신고·제재, 팔로우·피드 필터(`publicBoards`), `src/lib/writeEntry.ts`(글쓰기 진입 목록), `src/lib/siteMenu.ts`(메뉴)에 새 게시판 항목을 추가하는 방식으로 연결한다.
- 신규로 필요한 것(STEP 05 이후 설계): 질문 상태, 답변 채택(채택 답변·채택 시각·권한), 질문 분류 컬럼, 채택 알림. 이전 서비스의 `reference/midhigh-sql/manual/step40-question-classification.sql` 은 교사 전용 분류라 참고만 한다.

## 보존했지만 이름이 이전 서비스를 가리키는 식별자 (일괄 치환 금지)
- 테이블 `midhigh_admins`, RPC `midhigh_is_approved_peer`.
- 브라우저 저장 키는 STEP 02-1 에서 `changwon-community:` 접두어로 바꿨다(`changwon-community:admin-dashboard-v2`, `:checkin:`, `:sidebar.v1`, `:pagechange`, `:editor-draft:`, `:admin-ops-seen-v1`). 사용처는 localStorage(`richDraft`, `MemberLevelCheckin`, `AdminOpsAlerts`)·sessionStorage(`SiteSidebar`, `admin/page`)·window 이벤트(`usePageParam`)뿐이며 쿠키·IndexedDB 직접 사용은 없다. 기존 키의 값(임시저장 글 등)은 옮기지 않으므로 이전 브라우저 값은 사용되지 않는다. DB 테이블·RPC 이름은 STEP 05 에서 정리한다.

## 기타
- `src/app/privacy/page.tsx`: 초안 상태(noindex). 신규 서비스의 수집 항목·소셜 로그인 기준으로 재작성하고 법적 검토 필요(`<Todo>` 표시).
- 로고·슬로건·영문 서비스명·도메인·고객지원 이메일은 미확정(`src/config/brand.ts` 의 null). 서비스명은 STEP 03 에서 "창부대로"로 확정. 디자인 STEP 에서 나머지를 확정.
- `reference/midhigh-scripts/*.test.mjs` 는 이전 소스를 전제로 하므로 재사용하려면 신규 구조에 맞게 다시 작성한다.
- 테스트 계정·시험 환경 스크립트(`reference/midhigh-scripts/setup-test-env.ps1` 등)는 신규 환경 구성 후 새로 작성한다.

## 정적 검사 결과 후속 (STEP 02 시점 기록, STEP 04 에서 처리 결과를 아래에 덧붙임)
- TypeScript 오류 1건: `src/app/layout.tsx` 의 `LayoutProps`. **STEP 04 해결**: 코드 결함이 아니라 `next typegen`/`next dev`/`next build` 가 생성하는 전역 타입이라, `npm run typecheck`(= `next typegen && tsc --noEmit`)로 검사하도록 정리했다. 결과 0건.
- ESLint 오류 3건·경고 6건. **STEP 04 해결**: `StoredImage.tsx`·`admin/reports/page.tsx`(효과 안 동기 setState 제거), `BoardPage.tsx`(`loadAttachments` 를 `useCallback` 으로 사용 전에 선언, 미사용 상수·잘못 놓인 `eslint-disable` 정리). 규칙 비활성화·기능 삭제 없음. 결과 오류 0건·경고 0건.
- 프로덕션 빌드: **STEP 04 해결**. `Date.now()` 를 prerender 중 평가하던 `/admin`(`adminWorkQueue.describeWorkTask`)·`/admin/honors`(연도 초기값)를 조회 시점 계산으로 바꿔 `npm run build` 가 통과한다.
- 여전히 미검증: 인증·OAuth·DB 연동 기능과 실제 화면 동작(신규 DB 스키마 없음). 인증·DB(STEP 05~10) 구성 후 STEP 별로 검증한다.
- 교사 인증·관리자 권한 의존성(`verification_status`, `midhigh_is_approved_peer`, `midhigh_admins`, `*_teacher_required` 오류 코드)은 위 'STEP 06~10' 절 기준으로 해결한다.

## STEP 04 기록 (개발 환경·테스트 체계)
- 명령: `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd test`(마이그레이션 도구 오프라인 테스트 5건), `npm.cmd run build`.
- 이식 필요한 이전 서비스 전용 테스트: `reference/midhigh-scripts/*.test.mjs`(약 30건: 첨부·아바타·쪽지·알림·팔로우·게시판·마이페이지·투표·미디어·신고·제재·관리자 대시보드·광고·업무 큐·칭호·회원 등급 등)는 이전 소스·DB 를 전제로 하므로 `npm test` 대상이 아니다. 해당 기능을 신규 스키마에 맞게 개편하는 STEP 에서 다시 작성한다. `verify-*-live.mjs`·`setup-test-env.ps1` 은 이전 운영 DB 를 가리키므로 실행하지 않고 신규 환경용으로 새로 작성한다.
- 개발 서버 확인(`/`, `/privacy`, `/admin`): 200 응답, `<html lang="ko">`, 제목 "창부대로". `/guide` 는 리다이렉트 페이지라 dev 에서 `instant` 검증 메시지가 출력된다(동작에는 영향 없음, 가이드 화면 개편 때 확인).
- 프로덕션 빌드 도중 새 DB 스키마가 없어서 생기는 오류는 없었다(데이터 조회는 모두 런타임 클라이언트 호출).

## STEP 05 완료 기록과 STEP 06 이후 인계 항목 (2026-12-16)
- STEP 05 완료: 마이그레이션 `20261216000000` 을 운영자가 신규 프로젝트에 적용(승인 `CONFIRMED`), 원격 읽기 전용 검증 통과(`docs/database-test-plan.md` 6절). 원격 쓰기 시나리오·실제 JWT 평가는 NOT_TESTED. 적용된 SQL 은 수정하지 않고 변경은 새 마이그레이션으로 한다.
- 이어서 처리할 항목(기존 후속 과제 유지):
  - **비회원 게시글 열람 정책** (STEP 11~15, RLS·Storage): 모든 제목 공개, 가입인사 본문만 비회원 공개, 나머지 본문 회원 전용, 본문·첨부 우회 접근 차단(`docs/requirements.md` 비회원 열람 정책).
  - **교사 전용 인증·프로필 제거** (STEP 06~10): `profiles.verification_status`, `midhigh_is_approved_peer`, `*_teacher_required`, `ApprovedOnly`, 프로필 설정의 학교급·교과 UI(`docs/auth-dependency-plan.md`).
  - **네이버·카카오·구글 소셜 로그인 3종** (STEP 06~10).
  - **로그인 이후 화면의 브랜드 잔존 검증**: 로그인 후 메인·헤더(PC·모바일)는 인증이 없어 아직 브라우저로 확인하지 못했다(NOT_TESTED). 인증 구축 후 렌더링 화면으로 점검한다.
  - **서버 측 관리자 수행 주체 검증**, **로컬·운영 환경 분리**: 위 'STEP 05-2 최종 검수 후속 기록' 참조.

## STEP 05-2 최종 검수 후속 기록
검증 결과는 `docs/database-test-plan.md`. 아래는 후속 STEP 에서 처리할 항목이다.
- **서버 측 관리자 세션·수행 주체 검증 (STEP 06~10, 40)**: 서버 키(service_role)는 유효한 활성 최고 관리자 uuid 를 `granted_by`/`revoked_by` 에 쓸 수 있고 DB 는 실제 요청자를 확인하지 못한다. 서버 코드가 로그인 세션을 검증해 수행 주체를 정한 뒤에만 호출하도록 설계한다. 서버 키는 서버 환경에만 둔다.
- **명시적 역할 변경 감사 이벤트 (STEP 40)**: 현재 `role_change` 는 직전 행의 `revoked_at` 과 새 행의 `granted_at` 이 같고 역할이 다르면 붙이는 추정 분류다. 같은 트랜잭션 시각의 여러 행에서 모호할 수 있으므로 역할 변경을 한 번에 처리하는 서버 절차(함수)와 명시적 이벤트로 바꾼다.
- **DB 소유자 접근 통제와 감사 기록 보존 (STEP 46)**: 소유자(`postgres`)는 트리거를 끄고 감사 기록을 우회할 수 있다. 소유자 접근 제한, 보존기간 만료 삭제 절차, 개인정보 처리 기준을 확정한다.
- **신규 public 객체의 유효 권한 자동 검증 (매 STEP)**: `supabase/tests/database/000_foundation_privileges.test.sql` 의 공통 점검(RLS, PUBLIC EXECUTE 없음, SECURITY DEFINER 허용 목록, `search_path`)을 새 테이블·함수를 추가하는 STEP 마다 확장한다. `supabase_admin` 이 만드는 객체는 기본 권한이 열려 있으므로(Supabase 기본값) 별도 점검한다.
- **외부 기기 네트워크 접근 차단 미검증**: 방화벽 차단 규칙은 확인했으나 다른 기기에서의 접속 시도는 하지 않았다(NOT_TESTED). Docker 가 로컬 포트를 `0.0.0.0` 으로 게시하므로 게시 주소 제한 방안을 검토한다.
- **로컬 환경과 운영 환경 분리 (STEP 06 이전 준비)**: `.env.local` 은 원격 신규 Supabase 를 가리키고 로컬 DB 테스트 도구는 `.env.local` 을 읽지 않는다. 앱을 로컬 DB 로 실행하려면 별도 파일(예: Git 제외 `.env.test.local` 등)과 실행 명령을 정하고, 원격 대상 명령은 기존처럼 승인 토큰을 거치도록 유지한다.
- **프로필 설정 화면의 학교급·담당 교과·관심 교과**: `src/app/profile-setup/page.tsx` 가 `profiles.school_level`/`subject` 의 필수 입력을 아직 요구한다(위 'STEP 06~10' 절의 컬럼 의존). 신규 프로필 모델 확정 시 화면에서 제거한다.
- **브랜드(STEP 05-2 최종 검수 수정)**: 로그인·회원가입(`src/app/auth/page.tsx`)과 비밀번호 재설정(`src/app/auth/reset/page.tsx`)에 하드코딩되어 있던 `MID`/`HIGH` 텍스트 로고를 `BRAND_NAME` 으로 교체했고, `/privacy` 제목의 브랜드 중복을 제거했다. 분리된 글자 표기는 문자열 검색에 걸리지 않으므로 앞으로 브랜드 점검에는 렌더링된 화면 확인을 병행한다.
