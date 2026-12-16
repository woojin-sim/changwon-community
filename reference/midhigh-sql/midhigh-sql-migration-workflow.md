> **이전 서비스(MIDHIGH) 기준 참고 문서 — 현재 프로젝트의 실행 지침이 아닙니다.** 신규 지침은 `docs/sql-migration-workflow.md` 입니다.

# SQL 마이그레이션 워크플로 (STEP 54~)

Supabase SQL Editor 에 SQL 을 복사·붙여넣는 방식을 대체한다. **원격 적용은 운영자 승인·실행 단계에서만** 일어난다. Copilot 의 Supabase MCP 는 계속 읽기 전용이다.

## 현재 상태 (2026-11-23 읽기 전용 MCP 확인)
- 원격 DB 에 `supabase_migrations` 스키마(이력)가 없다. STEP 40~53 의 SQL 은 SQL Editor 로 수동 적용되었다(`scripts/sql/*.sql`).
- 함수·테이블 존재 대조: STEP 40~53 항목 확인. `step54-1-rich-content*.sql` 은 미적용(STEP 54 미착수), `midhigh_bootstrap_*` 는 1회용 객체라 현재 없음(정상으로 추정).
- 기존 `scripts/sql/*.sql` 은 **옮기거나 재실행하지 않는다**(Part 0/A/B/C 구조·승인 게이트 `NOT_CONFIRMED` 유지, 이력 조정 불필요).
- 기준선: `supabase/migrations/20261123000000_step53_baseline_noop.sql`(no-op, 승인 전 상태). 이후 변경만 `supabase/migrations/` 로 관리한다.
- 원격 Postgres 17.11 = `supabase/config.toml` 의 `major_version = 17`. Docker 가 없어 로컬 DB 실행(`supabase start`/`db reset`)은 이 PC 에서 미검증이며, 로컬 검증은 정적 `db:lint` 로 한다.

## 명령어 (프로젝트 루트에서)
| 명령 | 동작 | 원격 영향 |
|---|---|---|
| `npm run db:new -- <이름>` | `supabase/migrations/<UTC타임스탬프>_<이름>.sql` 템플릿 생성 | 없음 |
| `npm run db:lint` | 정적 검사(파일명·비밀값·위험 작업·RLS·헤더) | 없음(접속 안 함) |
| `npm run db:status` | 로컬·원격 이력 비교(`migration list --linked`) | 읽기 전용 |
| `npm run db:plan` | lint + `db push --linked --dry-run` + **승인 토큰** 출력 | 변경 없음 |
| `npm run db:apply -- --approve <토큰>` | lint(strict) + 토큰 확인 후 `db push --linked --yes` | **원격 DB 변경** |

Supabase CLI 는 `npx supabase@3.2.0`(버전 고정)으로 실행하며 `package.json` 의존성은 바꾸지 않는다.

## 표준 흐름
1. **작성** — `npm run db:new -- step54_<기능>` 후 SQL 작성. 헤더 3줄을 채운다.
   - `-- operator-approval: NOT_CONFIRMED` (승인 후 `CONFIRMED <승인자> <YYYY-MM-DD>`)
   - `-- risk-ack: DROP, DATA ...` (감지된 위험 범주를 모두 명시)
   - `-- rollback: <수동 롤백 방법>` (필수)
2. **검토** — `npm run db:lint`. 새 `public` 테이블은 `enable row level security` 필수, `service_role` 키·DB 접속 문자열 금지.
3. **승인** — 운영자가 SQL 을 검토하고 헤더를 `CONFIRMED` 로 바꾼다(위험 범주가 있으면 영향 범위·롤백을 함께 확인).
4. **적용 전 확인** — `npm run db:plan` → 변경 목록과 토큰 확인.
5. **적용** — `npm run db:apply -- --approve <토큰>`. 승인 헤더·risk-ack·토큰 검사를 모두 통과한 뒤에만 CLI 에 `--yes` 를 전달하므로(CLI 확인 프롬프트 생략) 토큰 제시 자체가 최종 승인 행위다. 승인 이후 파일을 수정하면 토큰이 달라져 거절된다. DB 비밀번호는 저장소·`.env` 에 두지 않는다(link 때 CLI 가 보관).
6. **결과 확인** — Copilot 이 MCP 읽기 전용으로 객체·권한·`list_migrations` 를 검증한다. 적용된 마이그레이션 파일은 **수정하지 않고** 새 파일로 보정한다.

## 위험 범주 (명시적 `risk-ack` 필요)
`DROP`, `TRUNCATE`, `DATA`(최상위 UPDATE/DELETE, 함수 본문 제외), `RLS`(정책 생성·변경·삭제, RLS 해제), `GRANT`(GRANT/REVOKE/기본 권한), `PROTECTED`(`anon_private`, `auth`/`storage`/`supabase_migrations` 객체 변경). 정적 검사는 보조 수단이며 `E'..'` 이스케이프 문자열, 동적 SQL(`execute`) 안의 위험 작업은 감지하지 못하므로 사람의 검토가 필요하다.

## 최초 1회 운영자 작업 (원격 연결)
Copilot·스크립트는 로그인·연결·비밀번호 입력을 하지 않는다.
1. `npx supabase@3.2.0 login` (브라우저 인증, 토큰은 CLI 가 OS 자격 증명으로 관리)
2. `npx supabase@3.2.0 link --project-ref <프로젝트 ref>` (DB 비밀번호 프롬프트 — 저장소·`.env` 에 쓰지 않는다)
3. `npm run db:status` — 원격 이력이 비어 있고 로컬은 기준선 1건만 있는지 확인.
4. 기준선 승인: 파일 헤더를 `CONFIRMED <승인자> <날짜>` 로 바꾸고 `db:plan` → `db:apply`. (no-op 이며 원격에 이력 테이블만 생성된다.)
5. **이력 불일치가 보이면**(원격에만 있는 버전 등) 자동 조정하지 않는다. `supabase migration repair` 는 운영자가 직접 판단해 실행한다.

## 하지 않는 것
- 도구는 `migration repair`, `--include-all`, `--password`, `db reset`, 원격 `db pull/dump` 를 호출하지 않는다.
- 기존 수동 SQL 의 승인 게이트(`NOT_CONFIRMED`)는 변경하지 않는다.
