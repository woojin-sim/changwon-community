# STEP 08 — 카카오 소셜 로그인

기준: STEP 07 CLEAR(`169a9ff`), 대상 프로젝트 `fqhhxqvqmuzysexvolpg`. **개발 완료(2026-12-18): 모의 OAuth·코드 검증 통과, 실제 카카오 로그인은 NOT_TESTED(STEP 48 필수 검증으로 이관).**
범위: Supabase 공식 Kakao OAuth(PKCE, STEP 07 공통 구조 재사용), `카카오로 시작하기` 버튼, 이메일 미제공·미검증 예외 처리, 로컬 설정, 운영자 설정 절차. 네이버(STEP 09)·통합 계정 관리·계정 연결 정책(STEP 10)은 구현하지 않았다. **새 마이그레이션 없음**(STEP 05·06 SQL 무변경), 원격 Auth 설정·원격 데이터 변경 없음.

> **정식 출시 금지 조건:** 실제 카카오 계정의 로그인·로그아웃·재로그인이 검증되기 전에는 정식 출시하지 않는다(아래 6절, STEP 48 필수 검증).

## 1. 구현

| 파일 | 내용 |
|------|------|
| `src/lib/auth/socialProviders.ts` | 등록부에 `kakao` 추가(`supabaseProvider: "kakao"`, 추가 질의값 없음 — 동의항목은 Supabase Auth 가 요청) |
| `src/components/SocialLoginButtons.tsx` | 카카오 버튼(카카오 노랑 `#FEE500`, 검정 `#000000` 말풍선 심볼, radius 12px). Google 버튼과 같은 크기·간격·정렬(`BUTTON_BASE` 공유, 색상만 공급자별) |
| `src/lib/auth/socialLogin.ts`, `socialProviders.ts` | 시작 함수가 `"started" / "unavailable" / "failed"` 를 돌려준다. 시작 전에 공개 설정(`/auth/v1/settings`)을 읽어 공급자가 꺼져 있다고 명시된 경우 Auth 의 JSON 오류 화면 대신 "현재 이용할 수 없는 로그인 방식입니다" 를 보여 준다(`isProviderAvailable`). 설정을 읽지 못하면 서버 검증에 맡기는 사전 안내일 뿐 우회가 아니다 |
| `src/lib/auth/oauthCallback.ts` | 고정 오류 코드 2종 추가: `oauth_email_unverified`(Auth 의 `error_code=provider_email_needs_verification`), `oauth_email_required`(이메일 미제공). 공급자 오류 문구는 판별에만 쓰고 화면·주소·로그로 내보내지 않는다. 미검증 거부가 `access_denied` 로 오기 때문에 '취소'로 오인되지 않도록 `error_code` 를 먼저 본다 |
| `supabase/config.toml` | `[auth.external.kakao]` 추가(기본 `enabled = false`, `email_optional = false`, 값은 `env(...)` 치환) |
| `supabase/.env.example` | `SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID` / `_SECRET` 빈 자리표시자(Google 키 보존, 모두 빈 값) |
| `scripts/db/local-kakao-e2e.mjs` (`npm.cmd run db:test:kakao`) | 모의 카카오 서버로 실제 로컬 Auth 의 카카오 흐름·이메일 안전성 검증 |
| `scripts/step08.test.mjs`, `scripts/step07.test.mjs`, `scripts/db/local-oauth-e2e.mjs` | 단위·HTTP 검증 추가/갱신 |

콜백(`/auth/callback`)·`startSocialLogin`·`ensure_my_profile()`·정지 회원 차단·`safeNext`·no-store 헤더는 변경 없이 그대로 재사용한다(공급자 공통). 신규 회원은 닉네임 설정, 기존 회원은 프로필·활동 유지.

## 2. 이메일 안전성 조사 결과 (공식 문서 + 설치 버전 실측)

- 카카오 `account_email` 동의항목은 **비즈 앱(사업자 정보 등록)** 에서만 사용할 수 있고, 동의 시에도 선택 동의라 사용자가 거부하면 이메일이 오지 않는다. GoTrue 는 이메일을 `is_email_verified && is_email_valid` 일 때만 '검증됨'으로 취급한다. 기본 요청 scope 는 `account_email profile_image profile_nickname` 로 **고정**이라, 동의항목이 설정되지 않은 앱은 카카오가 scope 오류로 거부한다.
- 설치된 Auth(`gotrue v2.199.0`)를 **모의 카카오 서버**로 실측했다(`db:test:kakao`).

| 시나리오 | 이메일 확인(Confirm email) ON | 이메일 확인 OFF(이전 로컬 기본값, 현재는 사용하지 않음) |
|---------|------------------------------|------------------------------|
| 검증된 이메일 신규 | 가입·세션 | 가입·세션 |
| 같은 카카오 계정 재로그인 | 같은 회원(중복 없음) | 같은 회원 |
| 이메일 미제공 | **거부**(`server_error`, "Error getting user email…"), 회원 미생성 | 거부 |
| 미검증 이메일(신규) | **거부**(`access_denied` / `provider_email_needs_verification`), 세션 없음 | 가입·세션 발급 |
| 기존 회원과 같은 **검증** 이메일 | 기존 회원 계정에 kakao 아이덴티티 연결(회원 1명 유지) | 동일 |
| 기존 회원과 같은 **미검증** 이메일 | **거부**, 연결·세션 없음 | **기존 계정에 연결되고 세션 발급(계정 탈취 가능)** |
| 대소문자만 다른 미검증 이메일 | 거부 | 연결·세션 발급 |

결론
1. **이메일 확인(Confirm email)이 켜져 있어야 미검증 이메일의 자동 연결이 차단된다.** 운영(원격)은 읽기 전용 공개 설정 조회로 `mailer_autoconfirm=false` 임을 확인했다(원격 설정 변경 없음). 로컬 `enable_confirmations=false` 에서는 취약하므로 **로컬 카카오 시험·활성화는 `enable_confirmations = true` 에서만** 한다(2026-12-18 로컬 기본값을 `true` 로 변경·유지, `scripts/step08.test.mjs` 가 되돌림을 감시).
2. 이메일 없는 회원은 만들지 않는다(`email_optional = false`). 앱은 고정 안내 문구로 '이메일 제공 동의 후 재시도 또는 다른 로그인 방법'을 안내한다.
3. 동일한 **검증** 이메일의 자동 연결은 Supabase Auth 의 기본 동작이며 확정된 정책(안전한 연결 조건 충족 시 기존 계정 유지)과 일치한다. 수동 연결 UI·세부 정책은 STEP 10.
4. 미검증 이메일 거부 시 Auth 가 해당 주소로 확인 메일을 보내고 확인 대기 회원 행(`+1`)이 남을 수 있다(실측). 미확인 행 정리·메일 남용 방지는 STEP 10·42~45 에서 검토한다.
5. 안전하지 않은 구성(이메일 확인 OFF)에서는 카카오를 켜지 않는다. 운영자가 원격 Kakao 공급자를 켜기 전에 아래 3단계에서 `Confirm email` 이 ON 인지 반드시 확인한다.

## 3. 운영자 설정 절차 (운영자가 직접 해야 하는 작업만)

### 3-1. 카카오 개발자 콘솔 (https://developers.kakao.com)
1. 로그인 후 **내 애플리케이션 → 애플리케이션 추가** (앱 이름: 창부대로 등, 사업자명 입력).
2. **앱 설정 → 일반 → 사업자 정보**에서 **비즈 앱으로 전환**(사업자등록 정보 필요). 이메일 동의항목(`account_email`)은 비즈 앱만 사용할 수 있다. *비즈 앱 전환이 어렵다면 이메일 없이는 가입할 수 없으므로 카카오 로그인을 보류하고 STEP 10 의 대체 로그인 정책으로 처리한다.*
3. **제품 설정 → 카카오 로그인**에서 **활성화 ON**.
4. **카카오 로그인 → Redirect URI** 에 등록(앱 키 > REST API 키 항목 기준):
   - 운영: `https://fqhhxqvqmuzysexvolpg.supabase.co/auth/v1/callback`
   - 로컬 시험용: `http://127.0.0.1:54321/auth/v1/callback`
5. **카카오 로그인 → 동의항목**: `닉네임(profile_nickname)`, `프로필 사진(profile_image)`, `카카오계정(이메일)(account_email)` 을 설정한다. 이메일은 가능하면 **필수 동의**로 설정(선택 동의면 거부 시 가입이 거절된다). 검수가 필요한 항목은 심사를 신청한다.
6. **보안 → Client Secret** 생성 후 **활성화 상태: 사용**. **앱 키 → REST API 키**를 확인한다.
7. 앱을 서비스에 공개하기 전에는 **팀원(테스트 계정)** 으로 등록된 카카오 계정만 로그인할 수 있다. 시험할 카카오 계정을 팀원으로 추가한다.

### 3-2. Supabase 대시보드 (운영, 프로젝트 `fqhhxqvqmuzysexvolpg`)
1. **Authentication → Providers → Email**: **Confirm email 이 ON** 인지 확인한다(OFF 이면 켜기 전까지 카카오를 활성화하지 않는다).
2. **Authentication → Providers → Kakao**: `Kakao enabled` ON, **Client ID = REST API 키**, **Client Secret = 카카오 Client Secret** 입력. **Allow users without an email 은 OFF 로 둔다**(이메일 없는 계정 생성 금지).
3. **Authentication → URL Configuration**: Site URL·Redirect URLs 에 운영 도메인의 `/auth/callback` 이 등록되어 있는지 확인한다(도메인 확정 전에는 로컬만).

### 3-3. 로컬 실제 카카오 로그인 시험 (파일 수정·재시작은 Copilot 이 수행)
운영자는 3-1 의 REST API 키와 Client Secret 값을 `supabase/.env`(Git 제외)에 `SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID`, `SUPABASE_AUTH_EXTERNAL_KAKAO_SECRET` 으로 저장했다고 알려 주면 된다(값을 채팅에 쓰지 않는다). 그 뒤 Copilot 이 `[auth.external.kakao] enabled = true`(`enable_confirmations = true` 는 항상 유지)로 바꾸고 스택을 재시작해 시험하고, 끝나면 `enabled = false` 로 복구한다. 시험 PC 의 네트워크가 TLS 검사(아래 6절)를 하지 않는지 먼저 확인한다.

## 4. 검증 결과 (2026-12-17)

| 항목 | 결과 |
|------|------|
| 모의 카카오 e2e `db:test:kakao` (이메일 확인 ON) | PASS 전체 — authorize → 카카오 인증 주소, 로컬 콜백 `redirect_uri`, 기본 scope 3종, 신규·재로그인(중복 없음), 이메일 미제공 거부, 미검증 이메일 거부(신규·기존 계정·대소문자 변형), 검증 이메일 기존 계정 유지(회원 1명), 종료 후 0/0/0 |
| 같은 e2e (이메일 확인 OFF) | **FAIL 4건 = 위 표의 취약 구성 실측**(미검증 이메일 연결·세션 발급) → 해당 구성에서는 카카오 비활성 유지 |
| Google 회귀 `db:test:oauth` | PASS 전체(신규 이메일 거부 콜백 2건 포함), 종료 후 0/0/0/0 |
| 단위 `npm.cmd test` | 29/29 PASS |
| `typecheck` / `lint` / `build` / `db:lint` / `npm.cmd audit` | 모두 통과 (취약점 0건, 마이그레이션 CONFIRMED ×2 변경 없음) |
| 브라우저(로컬) `/auth` | Google·카카오 버튼 동일 크기·간격·정렬, 카카오 노랑 버튼 + 말풍선 심볼, `?error=oauth_email_unverified` → 고정 안내 문구 표시 |
| 로컬 환경 복구(2026-12-17 시점) | `GOTRUE_EXTERNAL_KAKAO_ENABLED=false`, `GOOGLE_ENABLED=false`, 회원·프로필·아이덴티티 0건, 마이그레이션 2건. (이후 2026-12-18 에 `enable_confirmations=true` 로 변경 — 6절) |

### NOT_TESTED
- 실제 카카오 계정 인증(운영자 콘솔 설정 이후), 실제 카카오 동의 화면·비즈 앱 이메일 동의 동작.
- 운영 도메인에서의 카카오 로그인, 실기기 모바일 쿠키·브라우저 동작, 로그아웃 이후 세션(STEP 07 기록과 동일).
- 카카오 공식 로고 에셋 대조: 공식 에셋은 카카오디벨로퍼스 콘솔 [도구] > [리소스 다운로드] > [카카오 로그인](PNG·PSD, 로그인 필요)에서만 받을 수 있어 **공식 에셋은 적용하지 못했다**. 현재 심볼은 직접 그린 SVG 이며 공식 디자인 가이드의 색상 규정(컨테이너 `#FEE500`, 심볼 `#000000`, 레이블 `#000000` 85%, 컨테이너 radius 12px)만 맞췄다. 가이드는 "심볼의 형태·비율을 변경할 수 없다"고 하므로 **출시 전 공식 심볼로 교체**한다. 또 가이드의 레이블은 `카카오 로그인`(완성형)/`로그인`(축약형)인데 현재는 지시에 따라 `카카오로 시작하기` 를 쓴다 — 출시 전 허용 여부를 확인한다.
- 원격 Auth 의 카카오 공급자 설정 상태(공개 설정 조회상 현재 `kakao: false`).
- 최종 계정 연결·통합 계정 관리 정책(STEP 10).

## 5. 후속 과제
- STEP 09 네이버: **완료(2026-12-18)** — 공식 `custom:naver` 는 중첩 응답과 비호환이라 UserInfo 중계 Edge Function 으로 해결했다. 상세는 `docs/step09-naver-login.md`.
- STEP 10: 이메일 미제공·미검증 신원의 대체 인증(추가 이메일 인증) 흐름, 미확인 회원 행 정리, 수동 연결.
- 로컬 `enable_confirmations` 는 운영(Confirm email ON)과 맞춰 `true` 로 변경했다(2026-12-18).
- **동의항목 최소화(STEP 10 검토)**: 현재 Supabase Auth(`v2.199.0` 공식 소스 `kakao.go`)는 요청 scope 를 `account_email profile_image profile_nickname` 로 **고정**하고, 클라이언트 `scopes` 는 추가만 가능하다. 따라서 `account_email` 만 요청할 수 없다. 카카오 콘솔에서 닉네임·프로필 사진을 선택 동의로 두면 사용자가 거부할 수 있다. 완전한 최소 수집이 필요하면 별도 OIDC 방식을 검토한다. 앱은 소셜 공급자의 닉네임·프로필 사진을 `profiles` 로 복제하지 않는다(닉네임은 앱 온보딩에서 직접 설정, `scripts/step08.test.mjs` 가 `src/` 의 복제 코드 유입을 감시). 공급자 값은 Supabase Auth 내부(`auth.users`)에만 남는다.
- 비활성 공급자: 버튼 클릭 전 공개 설정을 확인해 안내 문구로 처리했다(1절). 운영 배포 후 공급자를 끄는 경우에도 같은 안내가 나온다.

## 6. 실제 카카오 로그인 시험 시도와 TLS 실패 (2026-12-17) — NOT_TESTED 유지

운영자가 카카오 앱(비즈 앱 전환 진행, 이메일 필수 동의, Client Secret 활성화)·운영 Supabase Kakao 공급자·`supabase/.env` 를 준비했고, 로컬 Auth 는 `enabled=true`·`enable_confirmations=true` 로 시험했다. 카카오 인증 요청(`/authorize` → `kauth.kakao.com`)과 카카오 로그인 화면 진입까지는 정상이었으나, 로그인 후 콜백에서 **"로그인을 완료하지 못했습니다"** 가 표시되었다.

- **실제 로그 근거(로컬 Auth 컨테이너, 이메일·코드 마스킹)**
  ```
  500: Unable to exchange external code
  Post "https://kauth.kakao.com/oauth/token": tls: failed to verify certificate: x509: certificate signed by unknown authority
  ```
  시험 시도마다 같은 오류가 기록되었다. TLS 연결 단계 실패라 카카오 서버에는 토큰 요청이 도달하지 않았고, Client Secret 도 전송되지 않았다.
- **원인(코드 문제 아님)**: 이 PC 의 네트워크에서 `kakao.com` 인증서가 공인 인증기관이 아니라 `GNE_CERT`(O=GNE, C=KR) 로 발급되어 내려온다(네트워크 TLS 검사 장비로 추정, 장비 자체는 확인하지 못했다). `GNE_CERT` 는 이 PC 의 Windows 신뢰 저장소에 설치되어 있어 브라우저는 통과하지만 Docker 컨테이너(Go)는 신뢰하지 않는다. 같은 네트워크에서 Google 은 정상 공인 체인이라 영향이 없었다.
- **조치**: TLS 검증 완화·인증서 신뢰 추가는 **하지 않았다**(추가하면 Client Secret·인증 코드가 검사 장비를 통과한다). 운영자가 실제 로그인 시험의 연기를 승인했다.
- **진단 중 확인한 사항**: `auth.users`·`identities`·`profiles` 0건(콜백 이후 단계 미도달), 컨테이너의 카카오 Client ID·Secret 은 `.env` 와 일치(값은 출력하지 않음), 로컬 Auth `MAILER_AUTOCONFIRM=false`·`EMAIL_OPTIONAL=false`.
- **참고(보안)**: 같은 네트워크에서 브라우저가 카카오 로그인 화면에 입력하는 계정 정보도 이 검사 장비를 거칠 수 있다. 실제 시험은 TLS 검사가 없는 네트워크(예: 휴대폰 핫스팟)에서 하는 것을 권장한다.
- **정리(2026-12-18)**: 로컬 `[auth.external.kakao] enabled = false` 복구, Google 비활성 유지, `enable_confirmations = true` 유지, 회원·프로필·아이덴티티·세션 0건과 시험용 PKCE 흐름 상태(`auth.flow_state` 42건, 로컬 전용) 삭제, 메일함 0건, 실제 인증 정보는 Git 제외 파일(`supabase/.env`)에만 보존.

### STEP 48 필수 검증으로 이관 (정식 출시 금지 조건)
아래를 실제 카카오 계정으로 통과하기 전에는 **정식 출시하지 않는다**. 운영 도메인과 모바일 실기기에서도 확인한다.
1. 실제 카카오 로그인(신규 회원: 닉네임 설정 → 메인 복귀, 기존 회원: 프로필·활동 유지, 정지 회원 차단)
2. 로그아웃(세션 쿠키 삭제, 로그아웃 후 보호 화면 접근 차단)
3. 재로그인(같은 회원 계속 사용, 중복 프로필·계정 없음)
4. 이메일 동의 거부·미제공·미검증 안내와 계정 중복 방지
5. 운영 Supabase Kakao 공급자(Confirm email ON, Allow users without an email OFF)
6. 공식 카카오 로그인 심볼·레이블 적용 확인
