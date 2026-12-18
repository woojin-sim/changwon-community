# STEP 09 — 네이버 소셜 로그인

기준: STEP 08 CLEAR(`7050b71`), 대상 프로젝트 `fqhhxqvqmuzysexvolpg`. **개발 완료(2026-12-18): 버튼·공급자 등록부·UserInfo 중계(Edge Function)·모의 검증 통과. 실제 네이버 로그인과 공급자 활성화는 NOT_TESTED(STEP 48 필수 검증으로 이관). 네이버 공급자는 원격·로컬 모두 아직 만들지도 켜지도 않았다.**
범위: 네이버 연동 방식 결정, `네이버로 시작하기` 버튼(공식 N 로고·녹색), 사용자 정의 공급자 사전 확인, 네이버 UserInfo 중계 함수, 운영자 설정·활성화 절차. 통합 계정 관리·계정 연결 정책·이메일 인증 흐름(STEP 10)은 구현하지 않았다. **새 마이그레이션 없음**(STEP 05·06 SQL 무변경), 원격 Auth 설정·원격 데이터·원격 함수 배포 없음.

> **정식 출시 금지 조건:** 실제 네이버 계정의 로그인·로그아웃·재로그인이 검증되기 전에는 정식 출시하지 않는다(아래 6절, STEP 48 필수 검증). 이메일 안전성(5절 조건)이 확인되기 전에는 공급자를 활성화하지 않는다.

## 1. 연동 방식 결정과 근거

네이버는 Supabase 기본 공급자가 아니다. 공식 **사용자 정의 OAuth 공급자**(`custom:naver`, 관리 API·대시보드로 등록, `config.toml` 로는 설정 불가)를 먼저 검토했다.

**공식 방식 단독 사용은 비호환이다(설치 버전 소스 근거).** Auth(`gotrue v2.199.0`, 소스 태그 커밋 `0725a1d9`)의 사용자 정의 공급자는 UserInfo JSON 을 **평면 구조**(`sub`, `email`, `email_verified` …)로만 읽고, `attribute_mapping` 도 이미 읽힌 평면 값에만 작동한다. 네이버 프로필 API(`https://openapi.naver.com/v1/nid/me`)는 `{ "resultcode", "message", "response": { "id", "email", … } }` 중첩 구조라 `sub` 가 비고 `email` 도 최상위에 없다 → 고유 식별자를 얻지 못해 로그인이 성립하지 않는다.
※ 이 결론은 소스 코드 근거다. 로컬에서 직접 재현하지는 못했다(로컬 Auth 는 사용자 정의 공급자의 URL 에 **HTTPS·공개 호스트만** 허용해 모의 서버를 연결할 수 없고, 인증서를 신뢰 목록에 추가하는 방식은 금지 사항이다).

**선택한 안전한 대안(운영자 승인: A안)**: 네이버 UserInfo 를 평면 구조로 바꾸어 주는 **무상태 중계 Edge Function** `naver-userinfo` 를 공식 사용자 정의 공급자의 `userinfo_url` 로 등록한다. 임의 JWT 발급·서비스 키로 세션 생성·이메일 기반 강제 계정 병합은 하지 않는다. 세션과 계정 생성은 모두 Supabase Auth 가 수행한다.

## 2. 구현

| 파일 | 내용 |
|------|------|
| `src/lib/auth/socialProviders.ts` | 등록부에 `naver` 추가(`supabaseProvider: "custom:naver"`, 추가 질의값 없음), `isCustomSupabaseProvider`, `isAuthorizeProbeAvailable` |
| `src/lib/auth/socialLogin.ts` | 사용자 정의 공급자는 `/auth/v1/settings` 의 `external` 목록에 나타나지 않으므로 `/auth/v1/authorize?provider=custom:naver` 를 `redirect: "manual"` 로 사전 확인한다. 리디렉션이면 진행, **400/404 면 "현재 이용할 수 없는 로그인 방식입니다"**(미등록·비활성), 네트워크·CORS·5xx 는 서버 검증에 맡긴다(우회가 아닌 사전 안내) |
| `src/components/SocialLoginButtons.tsx` | 네이버 버튼: 지정 녹색 `#03A94D`(변경 금지), 흰색 레이블, 공식 N 로고 20px(가이드 최소 18px). Google·카카오와 같은 `BUTTON_BASE`(크기·간격·정렬 동일) |
| `public/auth/naver-n.png` | 네이버 공식 로그인 BI(아이콘형 H56 PNG)에서 N 영역만 **비율·형태 변경 없이** 잘라 낸 공식 에셋. 가이드: 로고 형태 변경·다른 도형과 조합 금지, 아이콘형 N 18px 이상 |
| `supabase/functions/naver-userinfo/userinfo.ts` | 중계 핵심 로직(런타임 비의존, 단위 시험 대상) |
| `supabase/functions/naver-userinfo/index.ts` | `Deno.serve` 진입점 |
| `supabase/config.toml` | `[functions.naver-userinfo] verify_jwt = false`(이 함수에만). 이메일 확인 ON·Google/Kakao `enabled=false` 는 그대로 |
| `scripts/step09.test.mjs`, `scripts/step07.test.mjs`, `package.json` | 단위 시험 17건 추가, 공급자 목록 시험을 3종으로 갱신, `npm.cmd test` 에 편입 |

콜백(`/auth/callback`)·`startSocialLogin`·`ensure_my_profile()`·정지 회원 차단·`safeNext`·no-store 헤더·고정 오류 코드(`oauth_cancelled`, `oauth_email_unverified`, `oauth_email_required`)는 변경 없이 공급자 공통으로 재사용한다. 신규 회원은 닉네임 설정, 기존 회원은 원래 페이지로 복귀한다.

### 중계 함수의 동작과 보안
- **고정 대상**: 호출 주소는 상수 `https://openapi.naver.com/v1/nid/me` 하나뿐이다. 쿼리·경로·헤더로 대상을 바꿀 수 없다(열린 중계 아님). 리디렉션 추적 금지(`redirect: "error"`), 시간 제한 8초.
- **토큰 검증**: `Authorization: Bearer <토큰>` 만 받는다. 형식(길이 10~2048, 허용 문자)이 맞지 않으면 네이버를 호출하지 않고 401. 네이버가 401/403 을 주거나, **HTTP 200 이어도 `resultcode` 가 `00` 이 아니거나 `response.id` 가 없으면** 401(네이버는 오류를 200 으로도 돌려줄 수 있다).
- **토큰·원문 비노출**: 액세스 토큰은 네이버로 전달할 때만 쓰고 저장·로그 출력이 없다(`console`·`Deno.env`·서비스 키·저장소 접근 코드 없음, 소스 점검 시험). 오류 응답은 `{"error":"invalid_token"}`·`502` 고정 문구뿐이며 네이버 응답 원문·토큰을 싣지 않는다. 응답은 `Cache-Control: no-store`.
- **평면 변환·최소 수집**: 응답은 `{ sub: response.id, email?, email_verified: false }` 만 담는다. 이름·별명·성별·생일·출생연도·전화번호·프로필 사진·연령대는 **버린다**(시험으로 확인). 앱 코드도 공급자 메타데이터를 `profiles` 로 복제하지 않는다(`scripts/step08.test.mjs` 감시).
- **이메일은 검증된 것으로 취급하지 않는다**: 네이버 프로필 API 에는 이메일 검증 여부가 없으므로 항상 `email_verified: false`. 형식이 잘못되었거나 없으면 `email` 을 비운다(공급자의 `email_optional=false` 로 로그인 거부).
- **비밀키 불필요**: 함수는 클라이언트 ID·Secret·서비스 키를 쓰지 않는다. 네이버 Client Secret 은 Supabase Auth 의 공급자 설정에만 둔다.
- 한계(기록): 함수는 공개 URL 이며(`verify_jwt=false`) 어떤 네이버 토큰이든 그 토큰 소유자의 `id`/`email` 만 돌려준다. 네이버 프로필 API 가 직접 주는 정보 이상을 새로 노출하지 않는다. 남용 방지·호출량 제한은 Supabase 플랫폼 제한에 의존하며 STEP 46(보안 점검)에서 재검토한다.

## 3. 네이버 개발자센터·Supabase 설정 (운영자가 직접 해야 하는 작업만)

### 3-1. 네이버 개발자센터 (https://developers.naver.com)
1. **Application → 애플리케이션 등록**: 사용 API 는 **네이버 로그인**.
2. **제공 정보 선택**: **이메일 주소만** 선택한다(필수). 이름·성별·생일·휴대전화·프로필 사진 등은 선택하지 않는다(개인정보 최소 수집).
3. **서비스 환경**: **PC 웹** 로 추가하고 **서비스 URL** 과 **Callback URL** 에 등록한다.
   - 운영 Callback URL: `https://fqhhxqvqmuzysexvolpg.supabase.co/auth/v1/callback`
   - 로컬 시험용 Callback URL: `http://127.0.0.1:54321/auth/v1/callback`
4. **Client ID / Client Secret** 를 확인한다(값을 채팅·Git 에 쓰지 않는다).
5. 검수 전에는 **멤버 관리**에 등록된 계정만 로그인할 수 있다. 시험할 네이버 계정을 멤버로 추가한다(정식 출시 전 검수 신청은 STEP 48).

### 3-2. 중계 함수 배포와 공급자 등록 (원격 변경 — 운영자 승인 후 Copilot 이 수행)
> 이 단계는 **운영(원격) 변경**이므로 이번 STEP 에서는 실행하지 않았다. 운영자가 승인하면 아래 순서로 진행한다.
1. 함수 배포: `node node_modules\supabase\dist\supabase.js functions deploy naver-userinfo --project-ref fqhhxqvqmuzysexvolpg --no-verify-jwt` (`--use-api` 가 필요하면 Docker 없이 배포). 함수 주소: `https://fqhhxqvqmuzysexvolpg.supabase.co/functions/v1/naver-userinfo`
2. **Authentication → Providers → New provider(Custom OAuth/OAuth2)** 또는 관리 API 로 `custom:naver` 를 **`enabled: false`(비활성) 상태로** 등록한다.

   | 항목 | 값 |
   |------|----|
   | Identifier | `custom:naver` |
   | Type | OAuth2 |
   | Client ID / Secret | 3-1 의 값(운영자가 직접 입력) |
   | Authorization URL | `https://nid.naver.com/oauth2.0/authorize` |
   | Token URL | `https://nid.naver.com/oauth2.0/token` |
   | UserInfo URL | 1단계의 함수 주소 |
   | Scopes | 비움(네이버는 OAuth scope 대신 개발자센터의 제공 정보 선택을 쓴다) |
   | PKCE | 끔(네이버는 PKCE 를 문서화하지 않음. 앱↔Supabase 구간의 PKCE 는 그대로 적용) |
   | Attribute mapping | 없음(중계가 이미 평면 구조로 변환) |
   | Allow users without an email(`email_optional`) | **끔** |
3. **Authentication → Providers → Email → Confirm email** 이 **ON** 인지 확인한다.
4. 활성화(`enabled: true`)는 **5절의 조건을 모두 확인한 뒤에만** 한다.

### 3-3. 로컬 실제 시험
로컬 Auth 는 사용자 정의 공급자를 `config.toml` 로 만들 수 없고 로컬 중계 주소(HTTP·localhost)를 허용하지 않는다. 따라서 실제 로그인 시험은 **원격(운영 프로젝트의 시험 계정) + TLS 검사가 없는 네트워크**에서 하는 것을 기본으로 한다(STEP 48).

## 4. 검증 결과 (2026-12-18)

| 항목 | 결과 |
|------|------|
| 단위·HTTP 시험 `npm.cmd test` | **49/49 PASS**(이번 신규 17건 포함: 등록부, 사전 확인 판정, 토큰 형식, 프로필 평면 변환·개인정보 제거, 이메일 누락·형식 오류, 오류 코드·구조 거부, 고정 호출 대상, 대상 변경 불가, 401·405·502 경로와 원문·토큰 비노출, 실제 HTTP 서버 경유, 소스 점검, 설정 점검, 로고 에셋) |
| 로컬 Edge Runtime(Deno 2.1.4)에서 `functions serve --no-verify-jwt` 로 함수 실행 | Supabase JWT 없이 도달: 토큰 없음 401, 형식 오류 401, POST 405 확인. 유효 형식 토큰 1회 호출은 TLS 검사 때문에 네이버에 닿지 못하고 **502 로 안전하게 종료**(재시도 없음). 확인 후 컨테이너 정리 |
| `typecheck` / `lint` / `build` / `db:lint` / `npm.cmd audit` | 모두 통과(취약점 0건, 마이그레이션 CONFIRMED ×2 변경 없음) |
| 브라우저(로컬) `/auth` | Google·카카오·네이버 버튼 동일 크기·정렬, 네이버 녹색 + 공식 N 로고. 네이버 클릭 시 공급자 미등록(400) → "현재 이용할 수 없는 로그인 방식입니다…" 안내(원시 JSON 오류 화면 없음, CORS 로 400 판독 가능 확인) |
| 요청한 시나리오 | 신규·기존 회원·중복 이메일·정지 회원은 Auth 공통 로직(STEP 07·08 로컬 e2e 로 검증된 동일 경로)이며 **네이버 경로로는 실행하지 못했다(NOT_TESTED)**. 인증 취소는 `access_denied` → `oauth_cancelled` 로 단위 검증, 이메일 누락·미검증은 중계(email 생략/`email_verified:false`)와 고정 오류 코드로 검증 |

### 로컬 e2e 를 하지 못한 이유 (NOT_TESTED)
- 사용자 정의 공급자는 URL 을 **HTTPS·공개 호스트**로만 받아(SSRF 방어) 로컬 모의 서버를 연결할 수 없고, 로컬 HTTPS 모의 서버는 컨테이너가 인증서를 신뢰해야 해 인증서 추가 금지 원칙에 어긋난다. 따라서 Google·카카오처럼 모의 공급자로 Auth 를 직접 통과시키는 e2e 는 네이버(`custom:`)에 적용할 수 없었다.

## 5. 공급자 활성화 전 확인 조건 (미충족 시 활성화 금지)
아래를 TLS 검사가 없는 네트워크에서 시험 계정으로 확인한 뒤에만 `enabled: true` 로 바꾼다. 확인하지 못했거나 하나라도 실패하면 **공급자를 켜지 않는다.**
1. 실제 로그인에서 `auth.identities.provider_id` 가 네이버 `response.id` 이고 `provider = custom:naver` 이다.
2. **Confirm email ON 에서 미검증 이메일(`email_verified:false`)이 기존 같은 이메일 계정에 연결되거나 세션이 발급되지 않는다**(카카오 실측과 같은 동작인지 `custom:` 경로에서 확인. 소스상 같은 공통 처리지만 이 경로는 미실행).
3. 이메일 미제공 시 회원이 만들어지지 않는다(`email_optional=false`).
4. 재로그인 시 같은 회원이며 중복 계정·프로필이 없다. 정지 회원은 세션이 만들어지지 않는다.
5. Auth·함수 로그에 토큰·이메일·인증 코드가 남지 않는다.
6. **중계 함수 보호 검증(공급자 활성화 전 필수):** 배포된 함수에서 (a) 호출량 제한(플랫폼 제한 또는 추가 제한)이 실제로 동작하는지, (b) 요청 검증(GET 외 거절, 토큰 형식·길이 검사, 고정 네이버 주소만 호출)이 유지되는지, (c) 토큰이 응답·로그·저장소 어디에도 남지 않는지 확인한다. (b)·(c)는 로컬 모의 테스트로 통과했으나 **배포본 기준으로는 NOT_TESTED**, (a) 호출량 제한은 **로컬·배포 모두 NOT_TESTED**(현재 플랫폼 제한 의존)이다. 하나라도 미확인이면 활성화하지 않는다.

> **STEP 10 필수 구현 항목으로 지정:** 네이버 이메일의 검증(자체 이메일 인증 연계)과 안전한 계정 연결(동일 검증 이메일 정책, 미검증·미제공 시 대체 흐름)은 STEP 10 의 필수 구현·검증 항목이며, 이 항목이 완료되기 전에는 공급자를 활성화하지 않는다.

> **알려진 귀결**: 네이버는 이메일 검증 여부를 주지 않으므로 중계는 항상 `email_verified:false` 이고, Confirm email ON 에서는 카카오와 같이 **미검증으로 거부**될 가능성이 높다(확인 메일 발송 후 재로그인 방식). 실제 사용자 흐름(네이버 이메일을 자체 이메일 인증으로 검증)은 **STEP 10** 에서 설계·검증한다. 이 흐름이 확정되기 전에는 네이버 로그인을 운영에서 켜지 않는 것이 맞다.

## 6. 학교 네트워크 TLS 사전 점검 (2026-12-18) — 실제 로그인 NOT_TESTED 유지

실제 인증 정보를 쓰기 전에 Docker Auth 환경에서 네이버 서버의 TLS 검증을 **각 1회** 확인했다(재시도 없음).

| 대상 | 호스트(PC) 인증서 발급자 | 로컬 Auth 컨테이너 접속 |
|------|-------------------------|--------------------------|
| `nid.naver.com`(인증·토큰) | `GNE_CERT`(O=GNE, C=KR) | `certificate verify failed` |
| `openapi.naver.com`(프로필) | `GNE_CERT` | `certificate verify failed` |
| `kauth.kakao.com`(비교) | `GNE_CERT` | (STEP 08: `x509: certificate signed by unknown authority`) |
| `accounts.google.com`(대조군) | `WR2`(Google Trust Services) | 정상 |

카카오와 **같은 원인**(네트워크 TLS 검사 인증서를 컨테이너가 신뢰하지 않음)이다. TLS 검증 해제·`GNE_CERT` 등록·보안 프로그램 비활성화는 **하지 않았다.** 실제 네이버 로그인·로그아웃·재로그인은 STEP 48 필수 검증으로 이관한다. 운영 Supabase 는 클라우드에서 네이버와 직접 통신하므로 이 문제가 없을 수 있으나 **미검증**이다.

### STEP 48 필수 검증으로 이관 (정식 출시 금지 조건)
1. 실제 네이버 로그인(신규: 닉네임 설정 → 원래 페이지 복귀, 기존: 프로필·활동 유지, 정지 회원 차단) — TLS 검사 없는 네트워크·운영 도메인·모바일 실기기
2. 로그아웃(세션 쿠키 삭제, 보호 화면 접근 차단)
3. 재로그인(중복 프로필·계정 없음) 및 중복 계정 검증
4. 이메일 미제공·미검증 안내와 중복 계정 방지(5절 조건 1~5)
5. 운영 Supabase `custom:naver` 공급자(Confirm email ON, `email_optional` 끔)와 중계 함수 배포 상태
6. 네이버 검수 신청·승인(멤버 외 계정 로그인) 및 공식 로그인 버튼 가이드 준수 최종 확인

## 7. 미검증·위험 기록 (NOT_TESTED)
- 네이버 토큰 발급 시 `state` 필수 문서 기재 vs GoTrue 의 토큰 요청(표준 OAuth2 교환은 `state` 미전송): 실제 교환 가능 여부 미확인. 실패하면 STEP 10 에서 대안(OIDC 호환 중계 등)을 검토한다.
- 네이버 프로필 API 호출 시 Client ID/Secret 헤더 필요 여부(문서 예시에 헤더 표기): 중계는 Bearer 만 보낸다. 필요하다고 확인되면 중계에 서버 비밀값을 둘 수 있으므로 별도 승인·검토한다.
- 네이버 측 PKCE 지원 여부(문서화되지 않음 → 공급자 PKCE 끔).
- `custom:` 경로에서의 미검증 이메일 처리(5절 2번), 원격 함수 배포·공급자 등록 상태, 운영 TLS.
- 버튼 레이블은 지시에 따라 `네이버로 시작하기`(가이드의 `네이버 로그인` 완성형과 다름 — 가이드는 목적에 맞으면 문구 변경 허용). 공식 가이드의 완성형(녹색 전체 버튼) 대신 앱 공통 버튼 스타일에 N 로고를 둔 형태이며 STEP 48 에서 최종 확인한다.

## 8. 후속 과제 (STEP 10 필수 구현 항목)
- **[필수]** 이메일 검증 및 안전한 계정 연결(아래 항목 포함)을 완료·검증해야 네이버 공급자를 활성화할 수 있다.
- 네이버 개발자센터 앱 등록과 원격 중계 함수 배포는 **보류**한다(공급자 활성화 준비 시점에 별도 승인 후 진행).
- 네이버 이메일을 자체 이메일 인증으로 검증하는 흐름, 이메일 미제공·미검증 신원의 대체 인증, 미확인 회원 행 정리, 계정 연결 최종 정책.
- 동의항목 최소화: 네이버는 제공 정보 선택으로 이메일만 받도록 설정할 수 있다(3-1). 앱은 공급자 닉네임·사진을 복제하지 않는다.
