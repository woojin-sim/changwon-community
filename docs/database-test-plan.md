# 신규 DB 테스트 계획과 결과 (STEP 05-1 계획 → STEP 05-2 실행)

STEP 05-2(2026-12-16)에서 로컬 Supabase 스택(Docker, PostgreSQL 17, 프로젝트 `changwon-community`)에서 실제 실행했다. 원격 Supabase(신규·이전 서비스 모두)에는 접속하지 않았고 `.env.local` 은 사용하지 않았다. 결과 표기: **PASS / FAIL / NOT_TESTED**. 실행하지 않은 항목은 NOT_TESTED 이다.

## 1. 자동화 테스트 구성과 실행 방법

| 구분 | 위치 | 내용 |
| --- | --- | --- |
| pgTAP (4파일, 189개) | `supabase/tests/database/*.test.sql` | 실제 DB 역할(`SET LOCAL ROLE anon/authenticated/service_role`)과 `request.jwt.claims` 세션으로 권한·RLS·트리거·FK 연쇄를 검증. 각 파일은 트랜잭션 안에서 실행 후 `rollback` 하므로 데이터가 남지 않는다. |
| HTTP e2e (37개) | `scripts/db/local-e2e.mjs` | 실제 GoTrue 가상 회원(`@example.invalid`)·JWT, PostgREST, GoTrue 회원 삭제로 검증. 종료 시 만든 회원·감사 기록을 정리하고 `auth.users/admin_roles/admin_audit_logs` 가 0/0/0 으로 돌아왔는지 확인한다. |
| 오프라인 단위 테스트 (10개) | `scripts/db-migrate.test.mjs` | 마이그레이션 도구 안전장치(승인 토큰, 위험 명령 차단, 잘못된 ref 차단, 정적 린트). DB 불필요. |

실행(Docker Desktop 과 `npx supabase start` 로 로컬 스택이 떠 있어야 한다):

```
npm.cmd run db:test        # pgTAP 189개 (supabase test db --network-id <자동 감지>)
npm.cmd run db:test:e2e    # HTTP e2e 37개 (빈 로컬 DB 에서만 실행, 끝나면 정리)
npm.cmd test               # 오프라인 단위 테스트
npm.cmd run db:lint        # 마이그레이션 정적 검사
```

- 러너는 `supabase/config.toml` 의 `project_id` 가 `changwon-community` 이고 로컬 DB 컨테이너가 있을 때만 실행하며, 컨테이너가 붙은 Docker 네트워크를 자동으로 사용한다(이 환경의 네트워크 이름은 `changwon-local`). `--linked`·`--db-url` 은 쓰지 않는다.
- e2e 는 로컬 API(127.0.0.1/localhost)만 허용하고, 시작 시 기존 데이터가 있으면 중단한다. 키는 `supabase status` 에서만 읽고 출력하지 않는다.
- 새 마이그레이션을 추가할 때마다 `supabase/tests/database/` 에 `NNN_<이름>.test.sql` 을 추가한다. `000_foundation_privileges` 의 공통 점검(모든 public 테이블 RLS, 함수의 PUBLIC EXECUTE 없음, SECURITY DEFINER 허용 목록, `search_path`)은 새 객체에도 자동 적용된다.
- 로컬 스택 포트는 `supabase/config.toml` 기준 54321(API)·54322(DB)·54323(Studio)·54324(메일 테스트)·54327(분석)이다.

## 2. 항목별 결과

| # | 항목 | 검증 수단 | 결과 |
| --- | --- | --- | --- |
| 1 | 빈 DB 에서 마이그레이션 재현 | STEP 05-2 최종 검수: `supabase db reset --last 1`(앱 마이그레이션 제외 기준 상태) → `db reset`(전체, `--remote` 미사용, 대상 127.0.0.1:54322). 이력 1건, 객체 목록이 설계와 일치, 이후 pgTAP·e2e 재실행 통과 | PASS |
| 2 | 같은 마이그레이션 재적용 | `supabase migration up` 재실행: 적용 0건·이력 1건 유지. 같은 SQL 을 직접 재실행하면 단일 트랜잭션(`-1`)에서 첫 CREATE 가 `already exists` 로 실패하고 롤백(객체 변경 없음, 마이그레이션은 멱등이 아니라 이력 도구가 중복 적용을 막는 구조) | PASS |
| 3 | 비회원(anon) 접근 제한 | pgTAP 010, e2e(anon 키로 `admin_roles`·`admin_audit_logs` 조회, `is_admin()` 호출 → 42501) | PASS |
| 4 | 일반 회원의 타인 관리자 정보 조회 차단 | pgTAP 010, e2e(실제 JWT: 조회 0건, `granted_by` 열 조회 42501, 감사 기록 42501) | PASS |
| 5 | 관리자 권한 자기 부여 차단 | pgTAP 010, e2e(자기 부여·부여자 위조·역할 변경·삭제 모두 42501) | PASS |
| 6 | 트리거 방어선 | pgTAP 010(권한·정책을 임시로 연 상태에서 로그인 세션 쓰기 → 트리거 42501) | PASS |
| 7 | 서버 키 등록 경로 | pgTAP 010, e2e(최초 최고 관리자 NULL 부여자 등록, 유효 최고 관리자를 부여자로 일반 관리자 등록, 자기 부여 CHECK, 허용 열 밖 변경·삭제 거부) | PASS |
| 7-1 | 유효 권한 중복 방지·이력 보존 | pgTAP 010 (유효 행 중복 unique 위반, 해제 후 새 행 부여, 해제 행 동결, 재활성화 23514) / e2e 재활성화 차단 | PASS |
| 7-2 | 회원 삭제와 트리거 충돌 | pgTAP 030(서버 경로·로그인 세션 claim 경로 모두), e2e(실제 GoTrue 회원 삭제 2건). `auth.users` 삭제가 트리거 안에서 보인다는 핵심 가정 확인 | PASS |
| 8 | 관리자 확인 함수 | pgTAP 010, e2e(`is_admin`/`is_super_admin` — 일반·관리자·최고 관리자·해제됨·anon·service_role) | PASS |
| 9 | 기본 권한 회수·service_role 의 `auth.uid()` | pgTAP 000(임시 테이블·시퀀스·함수의 실제 권한), pgTAP 010, e2e. service_role 의 `auth.uid()` 는 NULL 로 평가됨 | PASS |
| 10 | 잘못된 프로젝트 ref 차단 | 오프라인 단위 테스트 | PASS |
| 11 | 중복·잘못된 마이그레이션 방지 | 오프라인 단위 테스트 | PASS |
| 12 | 위험 명령(reset·repair·link·db-url) 차단 | 오프라인 단위 테스트, CLI 직접 실행 | PASS |
| 13 | 정적 검사 | `npm run db:lint` | PASS |
| 14 | 승인 토큰 무효화 | 오프라인 단위 테스트 | PASS |
| 15 | 허용·금지 명령 충돌 없음 | 오프라인 단위 테스트 | PASS |
| 16 | 권한 변경 감사 기록 자동 생성 | pgTAP 020(`grant_first`·`grant_additional`·`revoke`·`role_change`·`note_change`·`record_delete`, 수행 주체 구분), e2e(`grant_first,grant_first,revoke`) | PASS |
| 17 | 감사 기록 무단 수정·삭제 차단 | pgTAP 020(anon·authenticated·service_role·소유자의 INSERT/UPDATE/DELETE, TRUNCATE, `DISABLE TRIGGER`), e2e(service_role 의 삭제·수정·추가 42501) | PASS (소유자 `postgres` 는 트리거 비활성화 후 우회 가능 — 7절 위험 참고) |
| 18 | 관리자 탈퇴 시 감사 기록 보존 | pgTAP 030, e2e(`grant_first/admin_member`, `member_withdrawal/system`, 수행 주체 uuid NULL, 과거 기록 불변) | PASS |
| 19 | FK 정리 예외 악용 방지 | pgTAP 010·030(살아 있는 회원 대상 `granted_by`/`revoked_by` NULL 갱신, 다른 열 동시 갱신, 존재하지 않는 uuid·일반 관리자·해제된 최고 관리자 지정, 소유자 경로) | PASS |
| 20 | 실제 기본 권한·객체별 권한 | pgTAP 000(테이블·열·함수 권한, RLS, 정책, `SECURITY DEFINER` 2개와 빈 `search_path`, 트리거 5개 활성, `pg_default_acl`). 최종 검수: 기준 상태(`db reset --last 1`)와 전체 적용 후의 카탈로그 스냅샷(스키마·릴레이션·함수·열·기본 권한·확장·역할·멤버십·정책·트리거) 비교 | PASS. 차이는 앱 public 객체 추가, `postgres` 의 public 기본 권한(anon/authenticated/service_role) 회수, CLI 이력 테이블 `supabase_migrations.schema_migrations` 생성뿐이며 `auth`·`storage`·확장·역할·`supabase_admin` 기본 권한은 변하지 않음 |
| 21 | 감사와 권한 변경의 원자성 | pgTAP 020(감사 쓰기 실패 시 권한 변경도 롤백) | PASS |
| 22 | 로그인 세션 직접 변경 | pgTAP 010, e2e | PASS |
| 23 | 마이그레이션 SQL 정적 구조 | 오프라인 단위 테스트(정적 문자열 검사이며 실제 실행·권한 판정은 아님). 실제 판정은 위 항목들에서 수행 | PASS (정적) |
| 24 | 인코딩 | UTF-8(BOM 없음)·LF, U+FFFD 0건 | PASS |
| 25 | SECURITY DEFINER 함수 직접 호출 차단 | pgTAP 000·020(`has_function_privilege` 및 anon·authenticated·service_role 직접 호출 거부). e2e 에서는 트리거 함수가 PostgREST 에 노출되지 않아 404(PGRST202)로 호출 불가 | PASS |
| 26 | 수행 주체 위조 가능성 | pgTAP 020 | PASS (알려진 한계 있음 — 7절 ②) |
| 27 | 외부 기기에서의 포트 접근 차단 | 이 PC 안에서 읽기 전용으로 방화벽 규칙·리스닝 주소만 확인 | NOT_TESTED (규칙 존재는 확인, 다른 기기에서의 실제 차단은 미검증) |

## 3. 로컬 네트워크 점검 (읽기 전용, 설정 변경 없음)
- Windows 방화벽: 도메인·개인·공용 프로필 모두 사용 중. 인바운드 차단 규칙 `Changwon Supabase Local Protection`(TCP 54321, 54322, 54323, 54324, 54327, 모든 원격 주소, 모든 프로필)이 활성. Windows 방화벽은 허용보다 차단 규칙을 우선한다.
- Docker 포트 게시: Kong 54321, DB 54322, Studio 54323, 메일 테스트 54324, 분석 54327 이 `0.0.0.0` 과 `::` 로 게시되어 있다. 방화벽 차단 규칙이 없으면 같은 네트워크의 다른 기기에서 접근할 수 있는 구성이므로 방화벽에 의존하는 상태다.
- 게시 주소를 `127.0.0.1` 로 제한하는 방법은 이번 STEP 에서 검토·변경하지 않았다(Docker 설정 변경 금지). 후속 검토 대상이다.
- 다른 기기에서의 접속 시도는 하지 않았으므로 외부 차단은 NOT_TESTED 이다. Docker 원격(TCP) 데몬은 열지 않았고 방화벽·Docker 설정은 변경하지 않았다.

## 4. 향후 RLS 통합 테스트 방법
- 격리된 시험 데이터(가상 회원)만 사용한다. 운영·이전 서비스 데이터와 실제 회원 계정은 쓰지 않는다.
- 새 기능의 DB 규칙은 pgTAP 으로 `supabase/tests/database/` 에 추가하고, 트랜잭션 안에서 `reset role; set local request.jwt.claims = '{"sub":"<시험 uuid>","role":"authenticated"}'; set local role authenticated;` 형태로 역할을 바꿔 검증한 뒤 `rollback` 한다. service_role 은 `sub` 없는 `{"role":"service_role"}`.
- HTTP 경로(PostgREST·GoTrue) 확인이 필요한 항목만 `local-e2e.mjs` 방식으로 가상 회원을 만들고 정리한다.
- 영역마다 표준 시나리오: ① anon ② 일반 회원 본인 ③ 일반 회원이 타인 데이터 접근 ④ 관리자 ⑤ 해제된 관리자 ⑥ 서비스 키(서버).
- CI 는 오프라인 검사(`typecheck`, `lint`, `test`, `db:lint`)만 돌리고 원격 DB 에 접속하지 않는다. 로컬 DB 테스트는 Docker 가 있는 개발 PC 에서 실행한다.

## 5. 도구 설치 현황 (STEP 05-2 기준)
Docker Desktop, WSL, Supabase CLI 3.6.0(`devDependencies` 의 `supabase`, 사용자가 추가) 가 설치되어 있다. `supabase/.temp`(Git 제외)는 운영자가 신규 프로젝트로 연결했으며 도구가 ref 일치를 먼저 검사한다.

## 6. 원격 적용 결과 (STEP 05 최종 마무리, 2026-12-16)
운영자가 `operator-approval: CONFIRMED 심우진 2026-12-16` 을 기록하고 신규 프로젝트(`fqhhxqvqmuzysexvolpg`)에 `20261216000000_step05_foundation.sql` 1건을 적용했다. 이후 `supabase db query --remote --read-only`(읽기 전용 트랜잭션)로 다음을 확인했다. 쓰기·추가 SQL 은 실행하지 않았다.

| 항목 | 결과 |
| --- | --- |
| 마이그레이션 이력 | 로컬·원격 모두 `20261216000000` 1건, 일치 — PASS |
| `admin_roles`, `admin_audit_logs`(+시퀀스) 존재 | PASS |
| 함수 6개(`is_admin`, `is_super_admin`, `admin_roles_guard`, `admin_roles_audit`, `admin_reject_change`, `set_updated_at`) 존재, `search_path` 고정, SECURITY DEFINER 는 `admin_roles_guard`·`admin_roles_audit` 2개뿐, 소유자 postgres | PASS |
| 두 테이블 RLS 활성, 정책은 `admin_roles_select_own`(authenticated SELECT) 1개, 감사 테이블 정책 없음 | PASS |
| 트리거 5개(`admin_roles` guard·audit·reject_clear, `admin_audit_logs` reject_row_change·reject_clear) 활성 | PASS |
| 유효 권한: anon 은 두 테이블·시퀀스 권한 없음, authenticated 는 `admin_roles` SELECT(컬럼 한정)만, service_role 은 `admin_roles` SELECT/INSERT/UPDATE·`admin_audit_logs` SELECT 만 | PASS (로컬과 동일) |
| 함수 EXECUTE: anon 전부 불가, PUBLIC 부여 함수 없음, authenticated 는 `is_admin`·`is_super_admin` 만, service_role 도 두 판별 함수만 | PASS |
| `postgres` 기본 권한: public 에서 anon/authenticated/service_role 제외(로컬과 동일), `supabase_admin` 기본 권한은 Supabase 기본값 | PASS |
| `admin_roles`·`admin_audit_logs`·`auth.users` 행 수 | 0 / 0 / 0 — PASS (실제 관리자·테스트 데이터 없음) |
| 원격에서 pgTAP·HTTP e2e·쓰기 시나리오(권한 자기 부여 차단, 감사 기록 생성 등) | NOT_TESTED (원격 데이터를 만들지 않기 위해 로컬에서만 검증) |
| 원격 로그인 세션·실제 JWT 기반 `auth.uid()` 평가 | NOT_TESTED (STEP 06 이후 인증 구축 후) |

## 7. 알려진 한계와 위험 (테스트에서 확인, 후속 STEP 에서 결정)
1. **새 함수의 PUBLIC EXECUTE**: PostgreSQL 은 함수 생성 시 PUBLIC 에 EXECUTE 를 부여하고, 스키마 한정 `alter default privileges` 로는 이를 제거할 수 없다. 새 함수마다 `revoke ... from public, anon, authenticated` 를 명시해야 하며 pgTAP 000 이 모든 public 함수를 점검한다.
2. **서버 키의 부여자 지정**: service_role 이 유효한 활성 최고 관리자 uuid 를 `granted_by`/`revoked_by` 에 쓸 수 있다. DB 는 값의 유효성은 검증하지만 실제 요청자는 확인하지 못한다. 서버 코드가 로그인 세션을 검증한 뒤에만 호출하도록 STEP 06~10, 40 에서 설계한다. 서버 키는 서버 환경에만 둔다.
3. **소유자(postgres) 우회**: 소유자는 트리거를 비활성화하거나 감사 행을 직접 넣고 `admin_roles` 행을 지울 수 있다. 앱은 소유자 계정을 쓰지 않는다. 보존기간 만료 삭제 절차는 STEP 46 에서 확정한다.
4. **`role_change` 분류는 추정**: 직전 행의 `revoked_at` 과 새 행의 `granted_at` 이 같고 역할이 다르면 `role_change` 로 기록한다. 같은 트랜잭션 시각에 여러 행이 있으면 어느 행을 직전으로 볼지 모호할 수 있다.
5. **`supabase_admin` 이 만드는 객체**: `supabase_admin` 소유 기본 권한은 public 의 신규 테이블·시퀀스·함수에 anon·authenticated·service_role 전체 권한을 부여한다(Supabase 기본값). 이 마이그레이션의 객체는 모두 `postgres` 소유라 영향이 없지만, `supabase_admin` 으로 만든 객체와 Studio 에서 만든 객체는 별도 점검이 필요하다. 모든 테이블은 RLS 를 켜고 명시적 GRANT/REVOKE 를 둔다(pgTAP 000 이 RLS 누락을 잡는다).
6. **포트 게시 범위**: 3절 참고. 외부 차단은 NOT_TESTED.
7. **`postgres` 기본 권한 회수의 부수 효과**: public 에서 `postgres` 가 만드는 새 테이블·시퀀스·함수에는 anon/authenticated/service_role 권한이 자동으로 붙지 않는다(의도). 따라서 새 마이그레이션은 필요한 GRANT 를 객체마다 명시해야 하고, Studio SQL 편집기로 만든 객체도 마찬가지다.

## 7-1. STEP 06 추가 검증 (프로필·인증, 로컬, 2026-12-16)
- `supabase db reset --no-seed --network-id changwon-local`(로컬 기본 대상)로 빈 DB 에서 `20261216000000`, `20261216142000` 두 마이그레이션이 순서대로 재현됨을 확인했다.
- pgTAP **246개 PASS**(5파일: 기존 189 + `040_profiles.test.sql` 57). 내용: RLS·비회원 접근 차단, 본인 행만 insert/update, `id`·`created_at`·`status` 자기 변경 차단(소유자 포함), 설정된 닉네임 잠금, 닉네임 형식·예약어·중복(UNIQUE), 프로필 이미지 경로 형식, `ensure_my_profile()` 멱등·권한, 관리자 연동, 탈퇴 시 연쇄 삭제, 권한 표(anon 없음, service_role select 만).
- HTTP e2e **전체 통과**(기존 37 + 프로필 18): 실제 GoTrue 가상 회원 JWT 로 PostgREST 호출. 종료 후 `users/roles/audit/profiles = 0/0/0/0`.
- 오프라인 단위 16개 PASS(기존 10 + `scripts/step06.test.mjs` 6: `next` 검증, 닉네임 검증, 접근 정책, 환경 가드, 로컬 실행 환경).
- 브라우저(로컬 앱 + 로컬 Supabase): `docs/step06-profile-auth.md` 4절. 가상 회원은 삭제했고 로컬 DB 는 0건이다.
- NOT_TESTED: 원격 DB 적용·원격 로그인, 소셜 로그인(STEP 07~09), 게시판 본문 정책 RLS(STEP 11~14), 동시 닉네임 등록의 다중 세션 경합 부하 시험(유일 인덱스로 보장하나 경합 재현은 하지 않음).

### 7-1-1. STEP 06 최종 보완 후 재검증 (닉네임 정책 기반·프로필 보안, 로컬)
- 두 마이그레이션을 `db reset` 으로 빈 로컬 DB 에서 다시 재현했다(`db:lint` 통과).
- pgTAP **263개 PASS**(기존 189 + `040_profiles.test.sql` 74). 추가분: 닉네임 시각 열(`nickname_set_at`, `nickname_changed_at`) 열 권한·자기 초기화 차단·소유자 UPDATE 차단, 본인 전용 뷰 `my_profile_nickname_state`(본인 행만, anon·service_role·타 회원 차단, 60일 값, 온보딩 회원 0행), INSERT 시 정지 상태 거부·`created_at`/`updated_at`/`nickname_set_at` 서버 시각 덮어쓰기, 이전 교사 전용 열(`verification_status`, `school_level`, `subject`, `email`)·RPC(`midhigh_is_approved_peer`, `profile_avatar_*`, `reserve_post_*`)·`midhigh_admins` 부재, `profiles_insert_guard()` 실행 권한 없음.
- HTTP e2e **전체 통과**(기존 55 + 닉네임 시각 6): 실제 JWT 로 시각 초기화 차단, 시각 열 직접 조회 차단, 뷰 본인 행만·온보딩 회원 0행·anon 차단. 종료 후 `users/roles/audit/profiles = 0/0/0/0`.
- 발견·수정: `ensure_my_profile()` 이 `select *` 를 써서 새 시각 열(열 권한 없음)에서 permission denied 가 났다 → 공개 6열 + NULL 두 개로 교체. PostgREST 의 `select=*`·`return=representation` 도 같은 이유로 실패하므로 e2e·앱은 열을 명시한다.
- 이전 교사 전용 API(`comment-images`, `post-attachments/*`, `profile-avatar`)는 7-1-2 에서 실제 HTTP 로 검증했다.
- NOT_TESTED: 닉네임 변경 허용(60일) 동작(STEP 10 구현 대상), 계정 상태 변경 절차(STEP 42~45), Supabase 어드바이저의 뷰 경고 실제 출력.

### 7-1-2. STEP 06 원격 적용 전 최종 검증 (로컬 HTTP, SQL 변경 없음)
- **닉네임 상태 뷰 `my_profile_nickname_state`** (HTTP e2e 추가 11건 PASS): 닉네임을 설정한 두 회원이 있어도 각자 본인 행만 반환, 타 회원 ID 필터·`or=(id.eq.A,id.neq.A)` 우회 차단, 다음 변경 가능일이 약 +60일, 원본 시각 열(`nickname_set_at`/`nickname_changed_at`) 직접 조회 및 `select=*` 차단, service_role 키·비회원 차단, 회원의 POST/PATCH/DELETE 쓰기 차단. DB 확인(읽기 전용): 소유자 `postgres`, `security_barrier=true`, ACL 은 `authenticated=r` 뿐(PUBLIC·anon·service_role 권한 없음), 정의에 `id = (select auth.uid())` 필터. 소유자 권한 뷰이므로 RLS 우회는 `auth.uid()` 필터에만 의존하며 위 시험으로 확인했다.
- **이전 교사 전용 API 4개 라우트(핸들러 12개 요청 변형)**: 최초 시험에서 28건 FAIL(`GET upload/validate` 가 비회원에게 200, `comment-images` DELETE 는 프로필 검사 없이 RPC 부재에만 의존, 일부 400/500)이어서 `src/lib/legacyApiGate.ts` 고정 게이트(HTTP 403)를 모든 핸들러 맨 앞에 추가했다. 재시험 `npm.cmd run db:test:legacy-api`(로컬 앱 3100 + 로컬 Supabase, 비회원·형식 오류 토큰·anon 키·정상 회원·최고 관리자 5종 × 12) **60건 모두 401/403, Storage·프로필 변경 없음, 정리 후 0/0/0/0/0**.
- 실행 방법: `npm.cmd run dev:local` 로 로컬 앱을 띄운 뒤 빈 로컬 DB 에서 `npm.cmd run db:test:legacy-api`(원격 주소면 즉시 중단). e2e 두 스크립트는 빈 DB 전제이므로 동시에 실행하지 않는다.

### 7-1-3. STEP 06 원격 적용 후 읽기 전용 검증 (2026-12-16)
운영자가 `20261216142000_step06_profiles.sql`(`operator-approval: CONFIRMED 심우진 2026-12-16`)을 신규 프로젝트 `fqhhxqvqmuzysexvolpg` 에 적용했다. 이후 `supabase db query --remote --read-only`(읽기 전용 트랜잭션)로 시스템 카탈로그만 조회했다. 데이터 생성·수정과 추가 SQL 은 없었다. 같은 질의를 로컬 DB(검증을 통과한 기준)에도 실행해 **결과 문서를 항목별로 비교**했다.

| 항목 | 결과 |
| --- | --- |
| 마이그레이션 이력 | 로컬·원격 `20261216000000`, `20261216142000` 일치 — PASS |
| 열(`profiles` 포함 public 전체, 타입·NOT NULL·기본값) | 로컬과 동일 — PASS |
| 제약조건·CHECK·FK·UNIQUE, 인덱스(닉네임 대소문자 무시 유일 인덱스 포함) | 로컬과 동일 — PASS |
| RLS 활성·소유자·`reloptions`(뷰 `security_barrier`)·테이블 ACL | 로컬과 동일 — PASS |
| 정책(`pg_policies`), 트리거 정의·활성 상태 | 로컬과 동일 — PASS |
| 함수(`prosecdef`, `search_path` 설정, 소유자, ACL, 정의 해시) 및 역할별(anon/authenticated/service_role) EXECUTE 권한 | 로컬과 동일 — PASS |
| 뷰 `my_profile_nickname_state` 정의 해시 | 로컬과 동일 — PASS |
| 컬럼 단위 권한(`aclexplode`) | 로컬과 동일 — PASS |
| STEP 05 보안 구조(`admin_roles`, `admin_audit_logs`, 함수 6개, 트리거, 권한) 유지 | 위 비교에 포함, 동일 — PASS |
| `postgres`·`supabase_admin` 기본 권한(public) | 로컬과 동일 — PASS (로컬에만 있는 `supabase_functions` 스키마 항목 차이는 Supabase 관리 스키마) |
| 행 수 `auth.users` / `admin_roles` / `admin_audit_logs` / `profiles` | 0 / 0 / 0 / 0 — PASS (실제 회원·관리자·테스트 데이터 없음) |
| 원격 pgTAP·HTTP e2e·쓰기 시나리오, 원격 로그인·JWT 로 `auth.uid()` 평가 | NOT_TESTED (원격 데이터를 만들지 않기 위해 로컬에서만 검증) |

메모: `db query --remote` 는 Management API 를 쓰므로 질의 텍스트에 특정 단어(`privilege_type` 등)가 있으면 전송 오류가 나는 경우가 있었다. 해당 열은 별칭(`aclexplode(...) as x(gr,ge,pt,gp)`)으로 바꿔 조회했다. `pg_catalog` 조회를 권장한다.

### 7-1-4. STEP 07 소셜 로그인 콜백 e2e (로컬, SQL 변경 없음)
`npm.cmd run db:test:oauth` — 로컬 앱(3100)·로컬 Supabase·로컬 메일함(Mailpit)만 사용하며 원격 주소·기존 회원이 있으면 즉시 중단한다. 실제 Google 코드 대신 이메일 매직링크 PKCE 코드로 `exchangeCodeForSession` 경로를 검증한다(가상 회원만 생성, 종료 후 회원·프로필·관리자·감사 기록 0/0/0/0 확인). 결과와 항목: `docs/step07-google-login.md` 5절. 실제 Google 계정 흐름은 2026-12-17 운영자가 로컬에서 수행해 성공했고(`docs/step07-google-login.md` 5-1), 시험 회원은 정리했다. 운영 도메인 기준 로그인은 NOT_TESTED. `db:test:legacy-api` 와 동시에 실행하지 않는다(빈 DB 전제).

## 8. 재현 절차 메모 (로컬 전용)
- `npx.cmd supabase db reset --no-seed --network-id <네트워크>` 는 **기본이 로컬**이며 `--remote` 를 붙이지 않는다. 로컬 데이터는 모두 삭제되므로 실행 전 `auth.users`·`admin_roles`·`admin_audit_logs`·`storage.objects` 가 비어 있는지 확인한다. `npm run db:*` 도구는 원격 대상 `reset` 을 차단하므로 이 절차는 CLI 를 직접 쓴다.
- 앱 마이그레이션이 없는 기준 상태가 필요하면 `--last 1`(마지막 로컬 마이그레이션 제외).
