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

## STEP 06 기록과 인계 (2026-12-16, **STEP 06 완료**: 원격 적용·읽기 전용 검증)
- 처리: 프로필 설계·접근 상태·서버 가드·`next` 복귀·로컬 실행 분리(`docs/step06-profile-auth.md`), 교체 결과와 남은 의존성(`docs/auth-dependency-plan.md`). 위 'STEP 05 완료 기록' 항목 중 **교사 전용 프로필 UI 제거**, **로그인 이후 브랜드 잔존 검증(로컬 브라우저)** 은 STEP 06 에서 처리했다. 소셜 로그인 3종은 STEP 07~09, 비회원 게시글 열람 정책 강제는 STEP 11~14 로 유지한다.
- 마이그레이션 `20261216142000_step06_profiles.sql` 은 운영자 승인(`CONFIRMED 심우진 2026-12-16`) 후 신규 프로젝트 `fqhhxqvqmuzysexvolpg` 에 적용됐고 로컬·원격 이력이 일치한다. 원격 검증은 `docs/database-test-plan.md` 7-1-3. **적용된 SQL 은 수정하지 않으며** 변경이 필요하면 새 마이그레이션을 만든다.
- 서버 측 관리자 수행 주체 검증은 STEP 06 에서 화면 판별(`checkIsAdmin`)까지만 구현했고 서버 키 기반 부여·해제 절차는 STEP 40 에서 구현한다.
- 로컬·운영 환경 분리: `npm run dev:local` + 앱 측 `envGuard` 로 해결(아래 5-2 기록의 '로컬 환경과 운영 환경 분리' 항목은 앱 실행 기준 완료). 로컬 DB 테스트 도구와 `.env.local` 분리는 유지.
- 미검증(NOT_TESTED): 실제 운영 Supabase 에서의 로그인·프로필 생성, 소셜 로그인, 모바일 실기기·PC 픽셀 단위 화면, 게시판 정책 RLS.

### STEP 06 최종 보완 후속 기록 (닉네임 정책·문서 요구사항)
- **닉네임 60일 변경 (STEP 10)**: 기반(`nickname_set_at`, `nickname_changed_at`, 본인 전용 뷰 `my_profile_nickname_state`, 서버 시각 기록)만 STEP 06 SQL 에 있다. 변경 절차·UI·마이페이지의 다음 변경 가능일 표시·관리자 전용 이력(`profile_nickname_history`)은 STEP 10, 이력 조회는 STEP 40. 그 전까지 변경은 차단 유지. 글·댓글은 `profiles.id` 로 연결해 닉네임을 복사하지 않는다(STEP 11~15).
- **계정 상태 변경 절차 (STEP 42~45, 10)**: `status` 는 누구도 변경할 수 없다. 제재·탈퇴 대기 도입 시 CHECK 확장과 `profiles_guard()` 교체를 관리자 확인·감사 기록이 있는 서버 절차와 함께 한다.
- **이전 교사 전용 API 교체 (STEP 16~25)**: `comment-images`, `post-attachments/*`, `profile-avatar` 는 모든 핸들러 앞단의 고정 게이트(`src/lib/legacyApiGate.ts`, HTTP 403)로 명시적으로 차단한다. 새 권한 모델로 교체할 때 게이트를 제거하며 그 전에는 우회하지 않는다. 로컬 HTTP 시험 `npm.cmd run db:test:legacy-api` 60건 PASS.
- **커뮤니티 메뉴 최신 확정 (STEP 11, 문서만)**: 정확히 4개(전체게시판·자유게시판·광고게시판·가입인사). 광고게시판은 별도 상위 카테고리가 아니며 내부 분류 5종. (광고글 노출 규칙은 아래 '광고 노출·요금·겸직허가'로 갱신: 전체게시판·메인 피드는 제한적 포함, 자유게시판·인기글은 제외, 전체게시판 필터는 전체/자유/질문/광고/가입인사.)
- **닉네임 상태 뷰 보안 검증 (로컬 HTTP e2e 통과)**: 두 회원 격리·타 회원 ID/OR 필터 우회 차단·service_role 및 비회원 차단·쓰기 차단·원본 시각 열 직접 조회 차단·다음 변경 가능일(+60일) 확인.
- **홈 화면의 미구현 테이블·RPC 오류 (STEP 11~15, 26~29, 33~37, 41)**: 홈의 피드·알림·광고·오늘의 한 줄 등 이전 서비스 컴포넌트가 신규 DB 에 없는 테이블·RPC 를 호출해 개발 콘솔에 404/오류가 난다(화면은 빈 상태로 표시). 해당 기능 STEP 에서 새 스키마로 교체하며, 존재하지 않는 객체를 임시로 만들어 숨기지 않는다.
- **커뮤니티 현황판 (화면 STEP 26~29, 집계 STEP 40 연계)** 요구사항만 문서에 반영했다(기능 미구현).
- **최신 요구사항 반영 (문서만, 기능 미구현)**: 광고 정책(광고 게시판 이용권·배너 이용권 분리, 광고주 칭호는 배너 이용권 연동, 만료 즉시 비공개·90일 보관 후 자동 삭제·선택 복구, 이전 '1년 무광고'·'6개월 무료' 정책 폐기 → STEP 41. 한때 정했던 3개월 무료·월 2만원·'배너 출시일부터 유료' 등 구체적 무료 기간·요금·계약 기간은 아래 최신 정책으로 확정에서 제외), 기념회원 정책(광고 활동 제외 명시 → STEP 39), 해시태그('관련 검색어', 클릭 필터, 아파트 전용 게시판·강제 태그 미도입 → STEP 18~25·30~31), 공유 이미지(브랜드·기준일·출처·원문 링크, 비회원 열람 제한 우회 방지 → STEP 30), 디자인 방향(고급·세련, AI 느낌 최소화, 중장년층 접근성 → STEP 26~29). 미확정 사항은 `docs/requirements.md` 각 절에 기록했다. 50개 STEP 구성은 바뀌지 않았다.
- **광고 노출·요금·겸직허가 (최신 확정, STEP 11·40·41, 문서만)**: 광고글은 전체게시판·메인 피드에 제한적 포함(제목 앞 '광고' 표시, 연속 노출 금지, 회원 개인 설정으로 숨김, 최대 노출 비율은 관리자 설정이며 20% 는 초기 추천값), 자유게시판·실시간 인기글 제외, 승급·기념회원 실적 제외. 요금·무료 기간·계약 기간·배너 단가·가격 변경 예약·할인·노출 제한은 관리자센터 설정(하드코딩·소급 변경 금지, 변경 이력 기록). 수익화 기본 OFF, 유료 광고는 겸직허가 기간(관리자 설정) 안에서만 판매·갱신하고 종료일을 넘는 계약은 차단, 만료 시 중단·추가 허가 승인 후 재개. **미확정**: 구체 가격·기간, 광고 중단 시 광고주 보호 정책(STEP 41), 노출 비율 최종값. 구현 시 `docs/database-architecture.md` 영역 L 의 설정·겸직허가·노출 행을 따른다.
- **Supabase 어드바이저 뷰 경고**: 본인 전용 뷰 `my_profile_nickname_state` 는 소유자 권한 + `auth.uid()` 필터 설계라 'security definer view' 경고 대상이다. STEP 10 에서 변경 함수 도입 시 뷰를 INVOKER 함수로 대체할 수 있는지 재검토한다.

## STEP 07 기록과 인계 (2026-12-16, Google 로그인 구현·로컬 검증)
- 처리: Google OAuth(PKCE)·공통 콜백(`/auth/callback`)·소셜 공급자 등록부·`Google로 시작하기` 버튼(`docs/step07-google-login.md`). 신규 마이그레이션 없음, STEP 05·06 SQL 무변경, 원격 Auth 설정·데이터 무변경. 카카오(STEP 08)·네이버(STEP 09)는 선행 구현하지 않았다(등록부에 항목 추가로 확장).
- **STEP 07 완료 (2026-12-17)**: 운영자가 Google Cloud OAuth 클라이언트·운영 Supabase Google 공급자를 설정했고, 로컬에서 실제 Google 로그인·닉네임 설정이 성공했다(로그아웃은 실제 확인 전이라 NOT_TESTED 로 남긴다)(기록·정리 내역: `docs/step07-google-login.md` 5-1). 로컬 시험 회원 정리·`enabled = false` 복구 완료. 운영 도메인 확정 후 Redirect URL 등록과 운영 도메인 기준 로그인은 NOT_TESTED 로 남는다(절차: 4절).
- **STEP 08 인계**: 공급자 등록부 항목 추가 + 카카오 설정·이메일 미제공 신원 처리(`docs/step07-google-login.md` 5-2). 계정 연결·이메일 인증 필수·자체 이메일 로그인 등 최신 회원 정책은 `docs/requirements.md` '회원 가입·로그인 정책'을 따르며 구현·검증은 STEP 10.
- **후속 확인(NOT_TESTED 보존)**: 로그아웃·로그아웃 후 세션 처리 실제 확인, 운영 도메인 기준 로그인, 모바일 실기기 쿠키 동작.
- **자격증명 관리 교훈**: `supabase/.env.example` 은 Git 추적 예외 대상이므로 실제 값을 넣지 않는다(빈 자리표시자 유지). 실제 값은 Git 제외 `supabase/.env` 에만 둔다.
- **STEP 10 이관**: 계정 연결 정책(같은 검증 이메일 자동 연결·미검증 이메일 선점 위험·이메일 가입 계정과의 관계), 최종 회원가입 방식, 이메일 로그인 유지 여부. 앱 코드는 이메일로 계정을 합치지 않는다.
- 같은 호스트 유지: 콜백은 상대 경로로만 이동한다. 운영 도메인 확정 시 Site URL·Redirect URL 은 정확한 `/auth/callback` 주소만 등록한다.
- 로컬 `supabase/config.toml` 의 `[auth.external.google]` 은 기본 `enabled = false`(실제 시험 시에만 `supabase/.env` 값과 함께 켬). 로컬 CLI 의 postgrest 이미지 태그 불일치(`supabase/.temp/rest-version`)는 로컬 캐시 문제로 저장소 변경이 아니다.

## STEP 08 기록과 인계 (2026-12-18, 카카오 로그인 개발 완료 · 실제 로그인 NOT_TESTED)
- 처리: 카카오 공급자 등록·버튼·이메일 거부 고정 오류 코드·로컬 설정(`docs/step08-kakao-login.md`). 신규 마이그레이션 없음, STEP 05·06 SQL 무변경, 원격 Auth 설정·데이터 무변경, 네이버(STEP 09)·계정 연결 정책(STEP 10) 선행 구현 없음.
- **핵심 발견(실측)**: Supabase Auth(gotrue v2.199.0)는 **이메일 확인(Confirm email)이 꺼져 있으면** 카카오의 미검증 이메일을 기존 같은 이메일 계정에 연결하고 세션을 발급한다(계정 탈취 가능). 확인이 켜져 있으면 거부한다. 운영(원격)은 `mailer_autoconfirm=false` 로 안전한 구성(읽기 전용 공개 설정 조회). 로컬 `enable_confirmations=false` 기본값에서는 카카오를 켜지 않고, 시험 시에만 `true` 로 바꿔 시험 후 원복한다.
- **운영자 선행 작업**: 카카오 비즈 앱 전환(이메일 동의항목), Supabase 운영 Kakao 공급자 설정(Allow users without an email OFF, Confirm email ON 확인) — 절차는 `docs/step08-kakao-login.md` 3절. 원격 공급자는 현재 `kakao: false`.
- **NOT_TESTED 보존 → STEP 48 필수 검증 이관(정식 출시 금지 조건)**: 실제 카카오 로그인·로그아웃·재로그인, 운영 도메인 로그인, 모바일 실기기, 카카오 공식 심볼·레이블 적용(공식 에셋은 콘솔 [도구] > [리소스 다운로드] 에서 받아 교체 — 현재 심볼은 직접 그린 임시 SVG). 실제 시험 시도는 로컬 Auth 컨테이너의 TLS 검증 실패(`kauth.kakao.com` 인증서가 네트워크 TLS 검사 인증서 `GNE_CERT` 로 발급, 로그: `x509: certificate signed by unknown authority`)로 중단했고 운영자가 연기를 승인했다. TLS 검증 완화·인증서 추가는 하지 않았다. 상세·로그 근거는 `docs/step08-kakao-login.md` 6절. 시험은 TLS 검사가 없는 네트워크에서 한다.
- **동의항목 최소화(STEP 10)**: Supabase Auth 는 카카오 scope 를 `account_email profile_image profile_nickname` 로 고정해 이메일만 요청할 수 없다(소스 확인). 앱은 공급자 닉네임·프로필 사진을 `profiles` 로 복제하지 않는다. 이메일만 받는 방식은 별도 OIDC 등을 STEP 10 에서 검토한다.
- **STEP 10 이관**: 이메일 미제공·미검증 신원의 대체 인증 흐름, 미확인 회원 행(미검증 이메일 거부 시 생성·확인 메일 발송) 정리, 수동 연결, 계정 연결 최종 정책.
- 로컬·운영 환경 분리 과제: 로컬 `enable_confirmations` 를 운영(Confirm email ON)과 맞춰 `true` 로 변경했다(2026-12-18, 카카오 미검증 이메일 연결 차단). 기존 로컬 테스트는 관리자 API(`email_confirm: true`)로 회원을 만들어 호환된다.

## STEP 09 기록과 인계 (2026-12-18, 네이버 로그인 개발 완료 · 실제 로그인·공급자 활성화 NOT_TESTED)
- 처리: 네이버 공급자 등록(`custom:naver`)·공식 N 로고 버튼·사용자 정의 공급자 사전 확인·UserInfo 중계 Edge Function `supabase/functions/naver-userinfo`(`docs/step09-naver-login.md`). 신규 마이그레이션 없음, STEP 05·06 SQL 무변경, 원격 Auth 설정·데이터·함수 배포 무변경, STEP 10 선행 구현 없음.
- **핵심 발견(소스 근거)**: Supabase 공식 사용자 정의 공급자(gotrue v2.199.0)는 UserInfo 를 평면 구조로만 읽는다. 네이버는 `response.id`/`response.email` 중첩 구조라 단독으로는 `sub` 를 얻지 못해 비호환. 임의 JWT·이메일 강제 병합 없이 **무상태 중계**(고정 네이버 주소·토큰 검증·`email_verified:false`·최소 수집)로 해결했다. 로컬에서는 사용자 정의 공급자가 HTTPS·공개 호스트만 허용해 e2e 불가(NOT_TESTED).
- **운영자 선행 작업(보류 중 — 활성화 준비 시점에 별도 승인 후 진행)**: 네이버 개발자센터 앱 등록(제공 정보는 이메일만, Callback URL=Supabase `/auth/v1/callback`, 시험 계정 멤버 등록), 중계 함수 원격 배포 승인, 원격 `custom:naver` 공급자를 **비활성 상태로** 등록 — 절차는 `docs/step09-naver-login.md` 3절. 활성화는 5절 조건 확인 후에만.
- **NOT_TESTED 보존 → STEP 48 필수 검증 이관(정식 출시 금지 조건)**: 실제 네이버 로그인·로그아웃·재로그인, 이메일 미검증 처리(`custom:` 경로), 중계 함수 원격 동작, 토큰 발급 `state`·프로필 API 헤더 요건. 로컬 시도 전 TLS 사전 점검에서 `nid.naver.com`·`openapi.naver.com` 인증서가 `GNE_CERT` 로 발급되어 컨테이너 검증 실패(`certificate verify failed`, 각 1회·재시도 없음) — 카카오와 같은 원인. TLS 검증 완화·인증서 추가는 하지 않았다. 시험은 TLS 검사가 없는 네트워크에서 한다.
- **STEP 10 이관**: 네이버 이메일의 자체 이메일 인증 연계(중계는 항상 `email_verified:false`), 이메일 미제공·미검증 대체 흐름, 미확인 회원 행 정리, 계정 연결 최종 정책.
- 중계 함수는 공개 URL(`verify_jwt=false`)이다. 호출량 제한·요청 검증·토큰 보호는 **공급자 활성화 전에 배포본 기준으로 검증**한다(`step09-naver-login.md` 5절 6번). 호출량 제한은 NOT_TESTED, 추가 점검은 STEP 46.
- **확정 방침(2026-12-18)**: 네이버 공급자는 비활성 유지, 네이버 개발자센터 등록·원격 함수 배포는 보류. 이메일 검증·안전한 계정 연결은 **STEP 10 필수 구현 항목**, 실제 네이버 로그인·로그아웃·재로그인·중복 계정 검증은 **STEP 48 필수 출시 조건**이다. 네이버 실제 로그인 성공 또는 전체 연동 검증 완료로 보지 않는다.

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
