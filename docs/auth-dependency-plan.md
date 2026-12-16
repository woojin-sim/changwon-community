# 기존 인증·권한 의존성 교체 계획 (STEP 05-1 기록)

이전 서비스(MIDHIGH) 구조에 의존하는 코드의 교체 방안이다. **이번 단계에서는 코드를 바꾸지 않았고** 접근 차단(fail-closed) 상태를 그대로 유지한다. 교체는 STEP 06~10 에서 새 권한 모델과 함께 진행한다. 상세 파일 목록은 `docs/step02-followups.md`.

신규 권한 모델의 전제: 회원 = Supabase Auth 사용자 + `profiles`(STEP 06~10), 관리자 = `public.admin_roles`(STEP 05-1, `is_admin()`).

| 기존 의존성 | 현재 상태 | 교체 방안 | 해결 STEP |
| --- | --- | --- | --- |
| `profiles.verification_status` | 이용 권한 판별에 임시 사용, 신규 DB 에는 컬럼 없음 → 항상 차단 | 컬럼을 만들지 않는다. 권한은 `profiles.status`(정상·정지 등)와 로그인 여부, 회원 등급(STEP 39)으로 판단한다. 호출부(`memberAccess`, `comment-images` API)는 `profiles` 상태 조회로 교체 | STEP 06~10 |
| RPC `midhigh_is_approved_peer` | 첨부 업로드·검증 API 가 호출, 신규 DB 에 없음 → 차단 | RPC 를 복제하지 않는다. 서버(API Route)가 Supabase Auth 세션으로 사용자를 확인하고 `profiles` 상태를 RLS 로 조회. 첨부 정책은 STEP 18~25 의 `media_assets` 설계에 포함 | STEP 06~10, 18~25 |
| 테이블 `midhigh_admins` | 관리자 화면 판별(`useAdminGate`, `HeaderProfileMenu`, `admin/*`) | `public.admin_roles` 와 `is_admin()`/`is_super_admin()` 로 교체(테이블 이름·열 이름 다름). 화면은 안내용이며 **실제 권한은 RLS·서버 함수가 다시 검사**한다. `admin_*` RPC 는 STEP 별로 새로 작성하며 `is_admin()` 을 호출 | STEP 06 이후 화면별(관리자 센터 STEP 40 에서 재구성) |
| 오류 코드 `*_teacher_required` (`profile_`, `dm_`, `activity_`, `poll_`) | 문자열 매칭만 남음 | 새 RPC·정책의 오류 코드 규약(예: `not_authenticated`, `member_restricted`)을 정해 교체. 사용자 노출 문구는 이미 일반화됨 | 각 기능 STEP(쪽지·알림 33, 투표 16~17 등) |
| `ApprovedOnly` 컴포넌트 | 미승인으로 간주해 화면 차단 | 신규 로그인 상태·회원 상태를 읽는 `MemberOnly`(가칭)로 교체하거나 `ApprovedOnly` 내부를 새 모델로 바꾼다. **무조건 통과시키는 구현 금지** | STEP 06~10 |
| `src/lib/memberAccess.ts` | `verification_status` 기준 | 소셜 로그인 세션 + `profiles.status` 기준 함수로 재작성. 서버·클라이언트가 같은 규칙을 쓰도록 한 곳에 둔다 | STEP 06~10 |

## STEP 06 처리 결과 (2026-12-16, 로컬 검증·원격 미적용)
| 기존 의존성 | 결과 |
| --- | --- |
| `profiles.verification_status`, `memberAccess` | **교체 완료.** `src/lib/memberAccess.ts` 가 JWT(`getClaims`) + `profiles.status`/닉네임 + `is_admin()`/`is_super_admin()` 기준으로 재작성됨 |
| `ApprovedOnly` | **교체 완료.** `src/components/MemberOnly.tsx`(서버 가드, 비회원·온보딩·정지·오류 모두 차단/이동). 컴포넌트 삭제 |
| `midhigh_admins` | **화면 판별 교체 완료.** `src/lib/adminAccess.ts`(`checkIsAdmin`/`checkIsSuperAdmin`)로 `admin/*`, `useAdminGate` 교체. 관리자 RPC·테이블은 STEP 40 |
| `useDmAccess` | `profiles.status`+닉네임 기준으로 교체(쪽지 본 기능은 STEP 33) |
| 프로필 설정의 학교급·담당 교과·관심 교과 입력 | **제거 완료.** `/profile-setup` 은 닉네임 온보딩만 수행 |

### 남은 항목 (접근 차단 유지, 해당 STEP 에서 교체)
`comment-images`, `post-attachments/{upload,validate}`, `profile-avatar` 라우트는 아래 이전 의존성과 별개로 모든 핸들러 앞단에서 `src/lib/legacyApiGate.ts` 로 HTTP 403 을 고정 반환한다(교체 STEP 18~25 에서 게이트 제거).

| 항목 | 위치 | 해결 STEP |
| --- | --- | --- |
| `profiles.verification_status` 조회 | `src/app/api/comment-images/route.ts` | 18~25 |
| RPC `midhigh_is_approved_peer` | `src/app/api/post-attachments/{upload,validate}/route.ts` | 18~25 |
| RPC `profile_teacher_required` 계열 | `src/app/api/profile-avatar/route.ts` | 16~25 |
| 이전 프로필 열(`school_level`, `subject` 등) 필드·타입 | `src/lib/follows.ts`, `src/lib/directMessages.ts`, `src/components/MessageComposePage.tsx`, `src/app/profile/[id]/ProfileClient.tsx`, `src/lib/profileExtras.ts`(`INTEREST_SUBJECTS`), `src/lib/profile.ts`(이전 RPC·지역 목록) | 16~17, 33 |
| `*_teacher_required` 오류 코드 문자열 | `src/lib/{directMessages,myActivity,polls}.ts` | 16~17, 33 |
| 이전 테이블·RPC 를 호출하는 홈 컴포넌트(404 콘솔 오류 발생) | `IntegratedFeed`, `AdSlot`, `NotificationBadge`, `MemberLevelCheckin`, `GlobalNotices`, `SiteRightSidebar`, `ProfileAvatar` | 11~15, 33, 39, 40, 41 |
| 숨긴 헤더 메뉴(프로필 보기·나의 활동·제재 안내) | `src/components/HeaderProfileMenu.tsx` | 각 기능 STEP |
| 닉네임 변경 정책, 소셜 로그인 3종, 통합 온보딩 | `profiles_guard()` 가 설정된 닉네임을 잠금 | 07~10 |
| 게시판 본문·댓글·첨부 비회원 차단(RLS·Storage) | `src/lib/accessPolicy.ts` 는 판별 기반만 제공 | 11~14 |

## 교체 원칙
- 먼저 신규 DB 객체와 정책을 만든 뒤 호출부를 바꾼다. 순서가 반대이면 권한 검사가 비는 시간이 생기므로 하지 않는다.
- 권한 검사를 임시로 완화하지 않는다(무조건 `true`, 관리자 검사 제거, 인증 실패 시 허용, 서비스 키 우회 모두 금지).
- 관리자 최초 등록은 STEP 06 이후 운영자 승인 절차로 수행하며, 시험용 가짜 관리자를 만들지 않는다.
- 교체한 호출부마다 정책 테스트(`docs/database-test-plan.md` 3절의 표준 시나리오)를 추가한다.
