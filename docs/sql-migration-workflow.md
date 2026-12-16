# SQL 마이그레이션 워크플로 (창원 부동산 커뮤니티)

신규 DB 마이그레이션은 **STEP 05 이후** 이 프로젝트 전용으로 작성한다. 이전 서비스(MIDHIGH)의 SQL 은 `reference/midhigh-sql/` 참고 자료이며 이 워크플로의 대상이 아니다. **원격 적용은 사용자 승인 후 운영자가 직접 수행한다.** Copilot 의 Supabase MCP 는 읽기 전용이다.

## 현재 상태
- `supabase/migrations/` 는 비어 있다(`.gitkeep` 만 존재). 신규 Supabase 프로젝트는 아직 연결되지 않았다(`supabase/.temp`·`.env*` 없음).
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

## 하지 않는 것
- 도구는 `migration repair`, `--include-all`, `--password`, `db reset`, 원격 `db pull/dump` 를 호출하지 않는다.
- 이전 서비스 SQL 을 신규 DB 에 그대로 적용하지 않는다.
