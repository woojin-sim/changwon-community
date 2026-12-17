# STEP 06 회원 프로필 및 인증 기반

범위: 프로필 테이블, 인증 세션·접근 상태 판별, 로컬 개발 환경 분리, 교사 전용 의존성 교체. 소셜 로그인(STEP 07~09)과 통합 온보딩·계정 관리(STEP 10)는 구현하지 않았다(STEP 07 Google 로그인은 `docs/step07-google-login.md` 참고). 마이그레이션 `20261216142000_step06_profiles.sql` 은 로컬 검증 후 운영자 승인(`CONFIRMED`)을 거쳐 신규 프로젝트에 **원격 적용 완료**했고 읽기 전용 검증을 마쳤다(`docs/database-test-plan.md` 7-1-3). 적용된 SQL 은 수정하지 않는다.

## 1. 프로필 설계 (`supabase/migrations/20261216142000_step06_profiles.sql`)
| 열 | 내용 |
| --- | --- |
| `id` | PK, `auth.users(id)` 삭제 시 연쇄 삭제 |
| `nickname` | NULL = 온보딩 필요. 한글·영문·숫자·`_` 2~15자 CHECK, 예약어 CHECK, `lower(nickname)` 유일 인덱스(동시 등록 방지) |
| `nickname_set_at`, `nickname_changed_at` | 최초 설정·마지막 변경 서버 시각(변경 전 NULL). 트리거만 기록하고 회원·소유자·서비스 키 모두 직접 쓰거나 초기화할 수 없음. 회원에게 열 SELECT 권한 없음 |
| `avatar_path` | 선택. 형식 CHECK. 업로드 기능은 STEP 16~25 |
| `status` | `active`(기본) / `suspended` |
| `created_at`, `updated_at` | `timestamptz`, `updated_at` 은 `set_updated_at` 트리거 |

- 이메일·전화번호 등은 `profiles` 에 두지 않는다(공개 정보만). 등급·팔로워·기념회원·활동 통계는 해당 STEP 에서 별도 테이블로 만든다.
- RLS: anon 은 접근 불가. authenticated 는 본인 행 또는 `active` + 닉네임 설정 행만 조회, 본인 행 insert(`id`만), 본인 `nickname`/`avatar_path` 만 update. service_role 은 select 만.
- `profiles_guard()` BEFORE UPDATE 트리거가 `id`·`created_at`·`status`·닉네임 시각 변경(소유자 포함)과 설정된 닉네임의 재변경·NULL 초기화를 막는다. `profiles_insert_guard()` BEFORE INSERT 트리거는 정지 상태 생성을 거부하고 `created_at`·`updated_at`·`nickname_set_at` 을 서버 시각으로 덮어쓴다.
- **닉네임 정책(60일 변경)과의 호환**: 확정 정책은 `docs/requirements.md` '회원 닉네임 정책'. STEP 10 전까지 변경은 차단 유지. STEP 10 에서 새 마이그레이션으로 `profiles_guard()` 의 잠금 분기를 '정상 상태 + 마지막 변경(없으면 최초 설정) 후 60일 경과' 로 바꾸고 `nickname_changed_at` 기록과 관리자 전용 이력 테이블을 추가한다. 다음 변경 가능일은 본인 전용 뷰 `my_profile_nickname_state`(본인 행만, 타인·비회원·서비스 키 조회 불가)로 마이페이지에 표시한다. 뷰는 소유자 권한으로 읽되 `auth.uid()` 행만 반환하는 구조라 Supabase 어드바이저의 'security definer view' 경고 대상이다(의도된 설계).
- 앱 주의: `nickname_set_at` 등은 열 권한이 없어 `select *` 나 `return=representation`(전체 열 반환)은 권한 오류가 난다. 항상 열을 명시한다. `ensure_my_profile()` 의 반환값에서 두 시각은 NULL 이다.
- **계정 상태 변경 절차와의 호환**: `status` 는 지금 누구도 바꿀 수 없다. STEP 42~45(제재)·STEP 10(탈퇴 대기)에서 `status` CHECK 를 확장하고, 관리자 확인(`is_admin()`)과 `admin_audit_logs` 기록을 갖춘 서버 절차를 만들면서 가드의 상태 변경 차단 조건을 그 절차만 통과하도록 교체한다(가드·정책 우회용 세션 변수는 쓰지 않는다).
- **정지 회원·기존 교사 전용 API**: 정지 회원은 RLS(`status = 'active'` 만 수정)와 서버 가드(`MemberOnly`)로 차단된다. `comment-images`·`post-attachments/{upload,validate}`·`profile-avatar` 의 **모든 핸들러(12개 요청 변형)는 맨 앞에서 `src/lib/legacyApiGate.ts` 의 `legacyApiBlocked()` 로 인증·본문·DB·Storage 처리 전에 HTTP 403 을 반환**한다(환경 변수 등으로 열 수 없는 고정 차단). 이전에는 신규 DB 에 없는 열·RPC 의 부재에만 의존했고 `comment-images` DELETE 는 프로필 검사조차 없어 RPC 가 생기면 열릴 수 있었으며, `GET upload/validate` 는 비회원에게도 200 을 반환했다. 로컬 HTTP 시험 `npm.cmd run db:test:legacy-api`(비회원·형식 오류 토큰·anon 키·정상 회원·최고 관리자 5종 × 12 요청 = 60건)에서 전부 401/403 이며 Storage·프로필 변경 없음, 정리 후 0/0/0/0/0 을 확인했다. 게이트는 STEP 18~25 에서 새 권한 모델·Storage 정책으로 라우트를 교체할 때 제거한다. pgTAP 은 해당 이전 객체가 신규 DB 에 존재하지 않음도 검사한다.
- `ensure_my_profile()`: `SECURITY INVOKER`, `search_path=''`, authenticated 만 실행. 로그인 직후 행이 없으면 만들고 있으면 그대로 둔다(멱등). `auth.users` 트리거와 새 `SECURITY DEFINER` 는 없다.

## 2. 접근 상태 (`src/lib/memberAccess.ts`)
`anonymous` → `needs_profile`(닉네임 미설정) → `member`, 그 외 `suspended`, `error`(조회 실패, 접근 차단). 서버는 `getClaims()` 로 JWT 를 검증하고 `profiles`·`is_admin()`·`is_super_admin()` 으로 일반 회원/관리자를 구분한다. 화면용 판별이며 실제 권한은 RLS 가 다시 검사한다.
- 서버 가드: `src/components/MemberOnly.tsx`(기존 `ApprovedOnly` 대체). 비회원 → `/auth?reason=session&next=…`, 닉네임 미설정 → `/profile-setup?next=…`, 정지·오류 → 접근 차단 카드. 권한을 무조건 통과시키는 경로는 없다.
- `next` 복귀: `src/lib/safeNext.ts` 가 내부 경로만 허용(외부 URL·`//`·역슬래시 차단). `src/proxy.ts` 가 요청 경로를 헤더로 전달한다.
- 게시판 정책 기반: `src/lib/accessPolicy.ts` (모든 제목 공개, 가입인사 본문만 비회원 공개, 나머지 본문·댓글 회원 전용). **실제 강제는 STEP 11~14 의 게시판 DB RLS·Storage 정책**으로 한다.

## 3. 로컬 개발 환경 분리
- `npm run dev:local`: 로컬 Supabase(`changwon-community` 프로젝트 컨테이너) 상태를 읽어 `127.0.0.1:3100` 으로 `next dev` 를 실행한다. `.env.local`(원격)은 읽거나 수정하지 않고, 산출물은 `.next-local/`(Git 제외)에 둔다. 서버 전용 키(service_role 등)는 앱 환경에서 제거하고 `NEXT_PUBLIC_*` 에는 로컬 공개 키만 넣는다.
- 가드: `scripts/lib/local-env.mjs`(로컬 API 만 허용, 기존 서비스 ref 차단), 앱 측 `src/lib/supabase/envGuard.ts`(`NEXT_PUBLIC_APP_ENV=local` 인데 대상이 로컬이 아니거나 기존 서비스 ref 이면 즉시 예외). 이 두 파일과 테스트에는 차단용으로 기존 서비스 ref 문자열이 의도적으로 들어 있다(허용된 예외).

## 4. 화면 상태 (로컬 브라우저 확인)
비로그인 메인, 보호 페이지 접근 시 로그인 이동, 가입 → 프로필 설정(닉네임, 예약어 거부) → 원래 페이지 복귀, 로그인 후 헤더 계정 메뉴(닉네임·프로필 설정·로그아웃), 로그아웃 후 보호 페이지 재차단, 재로그인 후 `next` 복귀를 확인했다. 확인에 쓴 가상 회원은 삭제했다. 최종 디자인은 STEP 26~29.
- 임시로 숨긴 헤더 메뉴(프로필 보기·나의 활동·제재 안내)는 각 기능 STEP 에서 복원한다.
- 개발 모드에서 `redirect()` 시 "Could not validate `instant` …" 콘솔 메시지가 보일 수 있다(개발용 검증 메시지, 동작에는 영향 없음).
- 홈의 일부 컴포넌트(피드·알림·광고·공지·등급 등)가 아직 이전 서비스 테이블·RPC 를 호출해 로컬/신규 DB 에서 404 콘솔 오류와 "요청을 처리하지 못했습니다" 안내가 보인다. 신규 DB 에 해당 객체가 생기는 STEP(11~15, 33, 39, 40, 41)에서 교체한다.

## 5. 아직 남은 기존 의존성 (모두 접근 차단 유지, 우회 금지)
`docs/auth-dependency-plan.md` 의 '남은 항목' 참조.
