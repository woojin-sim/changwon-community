---
applyTo: "supabase/migrations/**,scripts/sql/**"
---
# 창원 부동산 커뮤니티 SQL 마이그레이션 지시문

DB 스키마·함수·권한·RLS 변경은 `docs/sql-migration-workflow.md` 의 흐름을 따른다.

1. 신규 DB 마이그레이션은 **STEP 05 이후** 창원 부동산 커뮤니티 전용으로 작성한다. 이전 서비스(MIDHIGH)의 SQL(`reference/midhigh-sql/`)은 참고 자료이며 복사 적용·실행·수정 후 적용을 하지 않는다.
2. 파일은 `npm run db:new -- <step번호_이름>` 으로 만든 `supabase/migrations/*.sql` 에 작성한다. 적용된 마이그레이션은 수정하지 않고 새 파일로 보정한다.
3. 헤더를 채운다: `operator-approval: NOT_CONFIRMED`(승인은 운영자만 `CONFIRMED <승인자> <날짜>` 로 바꾼다. Copilot 이 직접 바꾸지 않는다), 감지되는 위험 범주를 모두 적은 `risk-ack`, 한 줄 `rollback`.
4. 새 `public` 테이블은 같은 파일에서 RLS 를 켜고 최소 권한으로 설계한다. `SECURITY DEFINER` 함수는 `search_path` 를 고정하고 `auth.uid()` 로 호출자를 검증하며 EXECUTE 권한을 명시한다. 권한 상승을 막는 구조를 약화하지 않는다.
5. 작성 후 `npm run db:lint` 만 실행한다. **`db:apply`, `supabase db push`, `migration repair`, 로그인·link, DB 비밀번호 입력은 Copilot 이 실행하지 않는다.** 필요한 경우 `npm run db:plan` 결과 확인까지만 안내하고 운영자 승인을 기다린다. **DB 변경 전에는 사용자 승인을 받는다.**
6. 승인 헤더·승인 토큰·risk-ack 안전장치를 바꾸거나 우회하지 않는다. 위험 여부가 불명확하면 실행하지 않는다.
7. Supabase MCP 는 읽기 전용(SELECT·메타데이터)으로만 사용하며, 이전 서비스(MIDHIGH) 프로젝트에는 접속하지 않는다.
8. 서비스 역할 키·DB 비밀번호·토큰을 파일·로그·보고서에 쓰지 않는다. 회원 개인정보 행은 조회하지 않는다.
9. 보고에는 작성한 파일, `db:lint` 결과, 승인 필요 여부, 미적용·미검증 항목을 구분해 한국어로 적는다.
