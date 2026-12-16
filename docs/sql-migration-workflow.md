# SQL 마이그레이션 워크플로 (창원 부동산 커뮤니티)

신규 DB 마이그레이션은 **STEP 05 이후** 이 프로젝트 전용으로 작성한다. 이전 서비스(MIDHIGH)의 SQL 은 `reference/midhigh-sql/` 참고 자료이며 이 워크플로의 대상이 아니다. **원격 적용은 사용자 승인 후 운영자가 직접 수행한다.** Copilot 의 Supabase MCP 는 읽기 전용이다.

## 현재 상태
- `supabase/migrations/20261216000000_step05_foundation.sql`(STEP 05, 관리자 권한 기반)은 **승인 `CONFIRMED 심우진 2026-12-16` 후 운영자가 신규 프로젝트에 적용했다(로컬·원격 이력 1건 일치).** 적용된 파일은 수정하지 않으며 변경은 새 마이그레이션으로 한다. 로컬 pgTAP·e2e 결과와 원격 읽기 전용 검증 결과는 `docs/database-test-plan.md`. 설계는 `docs/database-architecture.md`, 기존 코드 의존성 교체 계획은 `docs/auth-dependency-plan.md`.
- `supabase/migrations/20261216142000_step06_profiles.sql`(STEP 06, 회원 프로필·닉네임 기반)도 **승인 `CONFIRMED 심우진 2026-12-16` 후 운영자가 같은 프로젝트에 적용했다(로컬·원격 이력 2건 일치).** 원격 읽기 전용 검증은 `docs/database-test-plan.md` 7-1-3. 마찬가지로 수정하지 않는다.
- 원격 대상은 신규 프로젝트 `fqhhxqvqmuzysexvolpg` 로 연결되어 있다(`supabase/.temp`, Git 제외). 도구는 이 ref 가 아니면 원격 명령을 차단한다. `.env.local` 은 Git 에서 제외된다.
- `supabase/config.toml` 의 `project_id` 는 `changwon-community` 이다. 이전 서비스 프로젝트 ref 로 link 하지 않는다.
- 도구(`scripts/db/*`)는 `supabase/migrations/` 만 스캔하므로 `reference/` 의 SQL 은 자동 실행되지 않는다.

## 명령어 (프로젝트 루트에서)
| 명령 | 동작 | 원격 영향 |
|---|---|---|
| `npm run db:new -- <이름>` | `supabase/migrations/<UTC타임스탬프>_<이름>.sql` 템플릿 생성 | 없음 |
| `npm run db:lint` | 정적 검사(파일명·비밀값·위험 작업·RLS·헤더) | 없음(접속 안 함) |
| `npm run db:status` | 로컬·원격 이력 비교 | 읽기 전용 |
| `npm run db:plan` | lint + dry-run + **승인 토큰** 출력 | 변경 없음 |
| `npm run db:apply -- --approve <토큰>` | lint(strict) + 토큰 확인 후 적용 | **원격 DB 변경 — 운영자만** |

## 표준 흐름
1. **작성** — `npm run db:new -- <stepNN_기능>` 후 SQL 작성. 헤더: `operator-approval: NOT_CONFIRMED`, `risk-ack: ...`, `rollback: ...`.
2. **검토** — `npm run db:lint`. 새 `public` 테이블은 RLS 필수, `service_role` 키·DB 접속 문자열 금지.
3. **사용자 승인** — 운영자가 SQL 을 검토하고 헤더를 `CONFIRMED <승인자> <YYYY-MM-DD>` 로 바꾼다.
4. **적용 전 확인** — `npm run db:plan`.
5. **적용** — 운영자가 `npm run db:apply -- --approve <토큰>`. 승인 이후 파일을 수정하면 토큰이 달라져 거절된다. DB 비밀번호는 저장소·`.env` 에 두지 않는다.
6. **결과 확인** — MCP 읽기 전용으로 객체·권한·이력을 검증한다. 적용된 파일은 수정하지 않고 새 파일로 보정한다.

## 위험 범주 (명시적 `risk-ack` 필요)
`DROP`, `TRUNCATE`, `DATA`, `RLS`, `GRANT`, `PROTECTED`(`auth`/`storage`/`supabase_migrations` 객체 변경). 정적 검사는 보조 수단이며 동적 SQL 안의 위험 작업은 감지하지 못하므로 사람의 검토가 필요하다.

## 대상 프로젝트 안전장치 (`scripts/db/project-guard.mjs`)
원격 명령(`db:status`, `db:plan`, `db:apply`)은 실행 전에 다음을 검사하고 하나라도 어긋나면 차단한다.
- 연결 대상(`supabase/.temp/project-ref`)이 없거나 확인할 수 없으면 차단한다.
- 연결 ref, `NEXT_PUBLIC_SUPABASE_URL` 의 ref, 환경변수 ref 가 모두 **허용 목록의 신규 프로젝트 ref** 와 같아야 한다. 이전 서비스를 포함해 그 밖의 ref 는 전부 차단한다.
- `SUPABASE_DB_URL`·`DATABASE_URL` 이 설정되어 있으면 차단한다(비밀번호가 담긴 직접 접속 금지).
- Supabase CLI 에 넘기는 인자는 `migration list --remote`, `db push --remote --dry-run`, `db push --remote --yes` 세 가지뿐이다(CLI 3.6.0 은 `--linked` 대신 `--remote` 를 쓴다). CLI 는 `npx` 가 아니라 설치된 `node_modules/supabase`(package-lock 의 버전)를 Node 로 직접 실행하며 셸을 거치지 않는다. `--linked`, `--remote=<값>`, `--local`, `--db-url`, `--password`, `--include-all`, `--project-ref` 등은 거부한다.
- `reset`, `repair`, `link`, `login`, `pull`, `dump`, `drop`, `wipe`, `truncate`, `seed` 같은 명령 이름은 도구가 실행하지 않는다.
- 출력은 JWT·`sb_secret_`·`sbp_`·접속 문자열 비밀번호·민감 환경변수 값을 가린 뒤 표시한다.
- 적용(`db:apply`)은 헤더 `CONFIRMED` + 승인 토큰이 없으면 실행되지 않는다. 토큰은 **검증된 대상 프로젝트 ref + 파일명 + SQL 전체 내용(승인 헤더 포함)** 의 해시이므로, SQL·승인 기록·대상 프로젝트 중 하나라도 바뀌면 이전 토큰은 무효가 된다. 토큰 확인은 lint(strict)와 대상 검증 뒤, 원격 명령 실행 전에 한다.
- 도구의 하위 명령 차단 목록(`push`, `reset` 등)은 사용자가 직접 입력하는 명령 이름에 대한 것이고, `plan`/`apply` 가 내부에서 쓰는 CLI 호출 3가지는 별도 허용 목록이며 서로 충돌하지 않는다(테스트로 확인).

테스트: `npm test`(`scripts/db-migrate.test.mjs`).

## 하지 않는 것
- 도구는 `migration repair`, `--include-all`, `--password`, `db reset`, 원격 `db pull/dump` 를 호출하지 않는다.
- 이전 서비스 SQL 을 신규 DB 에 그대로 적용하지 않는다.
