# STEP 07 구글 소셜 로그인

범위: Supabase Auth 공식 Google OAuth(PKCE), 안전한 콜백 라우트, `Google로 시작하기` 버튼, 취소·실패 안내, 소셜 로그인 공통 구조(STEP 08 카카오·STEP 09 네이버 재사용). 카카오·네이버 로그인, 계정 연결 정책, 최종 회원가입 방식(STEP 10)은 구현하지 않았다. **새 마이그레이션 없음**(STEP 05·06 SQL 무변경), 원격 Auth 설정·원격 데이터 변경 없음.

## 1. 로그인 흐름

1. `/auth` 의 `Google로 시작하기` → `startSocialLogin()`(`src/lib/auth/socialLogin.ts`)이 `signInWithOAuth({ provider: "google", options: { redirectTo: <앱>/auth/callback?next=…, queryParams: { prompt: "select_account" } } })` 호출. `@supabase/ssr` 브라우저 클라이언트가 PKCE `code_verifier` 를 쿠키에 저장한다.
2. Supabase Auth → Google 동의 화면 → Supabase `…/auth/v1/callback` → 앱 `/auth/callback?code=…&next=…`.
3. `src/app/auth/callback/route.ts` 가 `exchangeCodeForSession(code)` 로 세션을 만들고(code verifier 쿠키가 있는 같은 브라우저만 성공), `ensure_my_profile()`(멱등)을 호출한다.
4. 이동: 닉네임 없음(신규) → `/profile-setup?next=…`, 닉네임 있음(기존) → `next`, `status != active`(정지) → 세션 삭제 후 `/auth?error=account_suspended`, 실패·취소 → `/auth?error=oauth_failed|oauth_cancelled`.
5. 로그인 화면은 `error` 값을 고정 문구로만 안내하고 주소에서 지운다(새로고침 시 반복 방지).

## 2. 구조 (STEP 08·09 재사용 지점)

| 파일 | 역할 |
| --- | --- |
| `src/lib/auth/socialProviders.ts` | 공급자 등록부. `google`·`kakao`(STEP 08)·`naver`(STEP 09, `custom:naver`, `docs/step09-naver-login.md`) |
| `src/lib/auth/socialLogin.ts` | 공급자 공통 시작 함수(클라이언트) |
| `src/lib/auth/oauthCallback.ts` | 콜백 판정·오류 코드·이동 경로 순수 함수(공용·단위 시험 대상) |
| `src/app/auth/callback/route.ts` | 공급자 공통 콜백(코드 교환·프로필 보장·정지 차단) |
| `src/components/SocialLoginButtons.tsx` | 등록부 기반 버튼 묶음, 중복 클릭 잠금(뒤로 가기 시 해제) |

## 3. 보안 설계

- 복귀 경로는 `sanitizeNext`(`src/lib/safeNext.ts`)만 거친다. 콜백은 **상대 경로 `Location`(303)** 으로만 이동하므로 외부 주소로 보낼 수 없고, 프록시·개발 서버가 호스트를 다르게 보고해도 세션 쿠키를 받은 호스트에서 이어진다.
- 모든 콜백 응답: `Cache-Control: no-store, max-age=0`, `Pragma: no-cache`, `Referrer-Policy: no-referrer`. 인증 코드·토큰·공급자 오류 문구·이메일은 로그·URL·응답에 남기지 않는다(고정 오류 코드만).
- 인증 코드는 길이 상한(512)과 공백·제어문자 검사를 거친 뒤에만 교환한다. 교환 실패·예외는 쿠키를 싣지 않고 종료한다(fail closed).
- 정지 회원: 교환 직후 `signOut({ scope: "local" })` 와 함께 응답의 세션 쿠키를 모두 삭제 지시로 덮어쓴다.
- **이메일 문자열로 계정을 합치거나 프로필을 덮어쓰지 않는다**(앱 코드). 프로필은 `auth.users.id` 기준 `ensure_my_profile()` 만 사용(중복 생성 불가: PK + `on conflict do nothing`).
- 비밀키는 코드·Git 어디에도 없다. 클라이언트 ID·비밀키는 Supabase 쪽(대시보드 또는 로컬 `supabase/.env`)에만 두며 브라우저에 노출되지 않는다.
- 기존 로컬/운영 분리(`envGuard`, `dev:local`)는 콜백에도 적용된다.

## 4. 운영자가 직접 할 일 (Google Cloud → Supabase → 시험)

### 4-1. Google Cloud Console
1. 프로젝트 선택(또는 새로 생성) → **API 및 서비스 → OAuth 동의 화면**: 앱 이름 `창부대로`, 사용자 지원 이메일·개발자 연락처 입력(운영 도메인·고객지원 연락처가 확정되면 갱신), 범위는 기본 `openid`, `email`, `profile` 만 사용. 게시(프로덕션) 전에는 테스트 사용자에 시험 계정을 추가한다.
2. **사용자 인증 정보 → OAuth 클라이언트 ID 만들기 → 유형 `웹 애플리케이션`**.
3. **승인된 리디렉션 URI** 에 아래를 추가한다(자바스크립트 원본은 불필요).
   - 운영(신규 프로젝트): `https://fqhhxqvqmuzysexvolpg.supabase.co/auth/v1/callback`
   - 로컬 시험용: `http://127.0.0.1:54321/auth/v1/callback`
4. 생성된 **클라이언트 ID / 클라이언트 보안 비밀**을 안전한 곳에만 보관한다(채팅·Git·로그에 붙여넣지 않는다).
5. 이전 서비스(MIDHIGH)의 Google 클라이언트·프로젝트는 재사용하지 않는다.

### 4-2. Supabase 대시보드 (운영, 프로젝트 `fqhhxqvqmuzysexvolpg`)
1. **Authentication → Sign In / Providers → Google**: 활성화, Client ID·Client Secret 입력. 화면에 표시된 **Callback URL** 이 위 4-1 의 운영 URI 와 같은지 확인한다. `Skip nonce checks` 는 켜지 않는다.
2. **Authentication → URL Configuration**: 운영 도메인이 확정되면 Site URL 과 Redirect URLs 에 `https://<운영 도메인>/auth/callback` 정확한 주소만 등록한다(와일드카드·타 사이트 금지). 도메인 확정 전에는 운영 앱 주소를 등록하지 않는다.
3. 이전 서비스(MIDHIGH) 프로젝트의 Auth 설정은 건드리지 않는다.

### 4-3. 로컬 시험(실제 Google 계정으로)
1. `supabase/.env.example` 을 `supabase/.env` 로 복사해 로컬 시험용 클라이언트 ID·비밀키를 넣는다(`supabase/.env` 는 Git 제외).
2. `supabase/config.toml` 의 `[auth.external.google]` 을 `enabled = true` 로 바꾸고 스택을 다시 시작한다(시험 후 `false` 로 되돌려 커밋 상태를 유지).
3. `npm.cmd run dev:local` 로 앱을 `http://127.0.0.1:3100` 에서 실행하고 `/auth` 에서 `Google로 시작하기` 를 눌러 확인한다.

### 4-4. 운영 시험 후 확인 항목 (운영자 수행 후 NOT_TESTED → 결과 기록)
신규 계정 → 닉네임 설정 화면 / 같은 계정 재로그인 → 기존 프로필 유지 / 동의 화면 취소 → 안내 문구 / 로그아웃 후 보호 경로 접근 차단.

## 5. 검증 결과 (2026-12-16, 로컬 전용)

- 단위 시험 `npm.cmd test`: 22/22 PASS(STEP 07 신규 6건 포함: 공급자 목록 Google 단독, 오류 분류, 고정 문구, 코드 판정, 외부·변형 `next` 차단, 이동 경로).
- 로컬 HTTP e2e `npm.cmd run db:test:oauth`: 모든 검사 PASS, 종료 후 회원·프로필·관리자·감사 기록 0/0/0/0. 코드 누락·잘못된 코드·긴 코드·제어문자 코드, 공급자 취소/오류, 외부·변형 `next` 11종(인코딩 2형태), POST 거절, **PKCE 정상 교환(신규 회원)** → 프로필 1행 생성·`/profile-setup` 이동·세션 쿠키·no-store, 코드 재사용 거절, 서버 가드(비회원 `/auth`, 닉네임 미설정 `/profile-setup`), 기존 회원 복귀·프로필 불변·중복 없음, **정지 회원 세션 미발급**, code verifier 없는 코드 거절, 로컬 Google 인증 주소(`redirect_uri` 로컬 콜백, 비밀키 미포함), 카카오·네이버·애플 400.
  - 실제 Google 코드 대신 이메일 매직링크 PKCE 코드를 사용했다(같은 `exchangeCodeForSession` 경로). 시험 중에는 로컬 `[auth.external.google]` 을 더미 값으로 켰고(시험 후 `enabled = false` 로 복원), Google 인증 주소 3건은 이 설정이 켜져 있어야 PASS 한다.
- 브라우저(로컬): `/auth` 에 `Google로 시작하기` 단독 표시(카카오·네이버 없음, 비밀번호 찾기 화면에서는 숨김), `?error=oauth_cancelled` → 고정 안내 문구 표시 + 주소 정리, 버튼 클릭 → 로컬 인증 서버 → `accounts.google.com`(시험용 더미 클라이언트라 `invalid_client` 로 거절되는 것이 정상), 메인 화면 `창부대로` 표시·MIDHIGH 잔존 없음.

## 5-1. 실제 Google 로그인 성공 기록 (2026-12-17, 로컬 앱 + 로컬 Supabase)

운영자가 실제 Google 계정으로 동의 → 콜백 → 닉네임 설정 → 로그인까지 성공했다(로컬 `http://127.0.0.1:3100`, 로컬 Auth 가 Google 과 직접 통신).

- **원인 정리(`401 invalid_client`)**: 시험 중 로컬 인증 서버에 더미 클라이언트가 남아 있었다. 실제 값을 `supabase/.env` 에 넣은 뒤 스택을 다시 시작하자 컨테이너 값이 `.env` 와 일치(SHA-256 지문·길이 비교, 값 미출력)했고 Google 이 클라이언트를 인식했다. 그 전에 실제 값이 `supabase/.env.example` 에도 저장되어 있어 빈 자리표시자로 되돌렸다(예시 파일은 Git 추적 예외 대상이므로 **실제 값 금지**).
- **DB 확인(로컬, 개인정보 미출력)**: `auth.users` 1 · Google `identities` 1 · `profiles` 1(`active`, 닉네임 설정됨) · 고아 프로필 0 · 프로필 없는 회원 0 · 중복 프로필 0 · 세션 1 · 관리자 역할·감사 기록 0.
- **화면 확인 범위**: 운영자는 실제 Google 인증·닉네임 설정·로그인 성공을 확인했다. 닉네임 안내 문구의 60일 정책은 코드(`src/app/profile-setup/page.tsx`)에 반영했고(변경 기능은 STEP 10 에서 열리기 전까지 변경 차단 유지), `Google로 시작하기` 버튼의 Google 4색 G 로고(`src/components/SocialLoginButtons.tsx`)는 브라우저에서 표시를 확인했다. **로그아웃과 로그아웃 후 세션 처리는 이번에 실제로 확인하지 않았다(NOT_TESTED, 후속 확인 대상)**.
- **시험 후 정리**: 로컬 시험 회원만 삭제(회원·신원·세션·토큰·프로필 0건 확인), `[auth.external.google]` 을 `enabled = false` 로 복구하고 스택을 재시작해 컨테이너 `GOTRUE_EXTERNAL_GOOGLE_ENABLED=false` 와 Google 인증 요청 400 을 확인했다. `supabase/.env` 의 실제 값은 보존(Git 제외·미추적), 실제 값이 Git 추적·미추적 파일 어디에도 없음을 확인했다. 운영 Supabase·원격 데이터는 변경하지 않았다.
- **다시 시험할 때**: `supabase/.env` 값은 그대로 두고 `config.toml` 의 Google `enabled = true` → 스택 재시작 → 시험 → `false` 복구.

## 5-2. STEP 08 카카오 로그인 인계

- 확장 지점: `src/lib/auth/socialProviders.ts` 등록부에 카카오 항목 추가, `SocialLoginButtons` 는 등록부 기반이라 버튼만 늘어난다(공급자별 로고는 `provider.id` 분기로 추가). 콜백(`/auth/callback`)·`startSocialLogin`·`oauthCallback.ts`·`next` 정리·정지 회원 차단·no-store 헤더는 그대로 재사용한다.
- 카카오 설정은 로컬 `config.toml` `[auth.external.kakao]` + `supabase/.env`(Git 제외), 운영은 Supabase 대시보드에서 한다. 실제 값은 `.env.example` 에 쓰지 않는다.
- 카카오는 이메일 제공 동의 여부에 따라 이메일이 없을 수 있다. 이메일 없는 신원의 처리와 계정 연결 정책은 STEP 10 에서 확정하며, 앱 코드는 이메일로 계정을 합치지 않는다.
- 로컬 e2e(`npm.cmd run db:test:oauth`)는 Google 공급자 활성 상태와 회원 0명을 전제로 하므로, 실행 전 Google `enabled` 와 DB 상태를 확인한다.

## 6. NOT_TESTED / 후속

- ~~실제 Google 계정으로 동의 → 콜백 → 세션 전체 흐름~~ → **로컬에서 로그인·닉네임 설정까지 성공(5-1)**. **로그아웃·로그아웃 후 세션 처리의 실제 확인은 NOT_TESTED**(후속). 운영 도메인 기준(운영 Supabase 콜백) 로그인은 도메인 확정 후 NOT_TESTED.
- 운영 Supabase 의 Google 공급자 설정 상태(원격 Auth 설정은 변경·조회하지 않음).
- 모바일 실기기·실제 브라우저 쿠키 정책(서드파티·시크릿 모드) 차이.
- Google `prompt=select_account` 동작과 동의 화면 문구는 실제 Google 에서만 확인 가능.
- **STEP 10 결정 필요(계정 연결)**: Supabase Auth 는 기본적으로 같은 검증된 이메일의 소셜 신원을 기존 사용자에 자동 연결한다. 이메일 가입 계정과 Google 의 이메일이 같을 때 연결·충돌·미검증 이메일 선점 위험을 STEP 10 에서 정책으로 확정한다(앱 코드는 이메일로 합치지 않음). 이메일 로그인(개발·검증용)은 유지하며 최종 가입 방식도 STEP 10.
- 공급자 비활성/오설정 시 Supabase 인증 서버가 JSON 400 을 돌려줘 브라우저에 오류 JSON 이 보일 수 있다(운영자 설정 오류 상황). 설정 점검 절차로 예방한다.
- 로컬 `supabase/config.toml` 의 Google 항목은 `enabled = false` 기본값. 로컬 CLI 캐시가 가리키는 postgrest 이미지 태그가 없으면 `supabase/.temp/rest-version`(Git 제외 캐시)을 로컬 이미지에 맞춰야 시작된다.
