# midhigh-scripts — 실행 금지

이전 서비스(MIDHIGH) 기준의 테스트·검증·운영 스크립트 보관소입니다.

- `verify-*.mjs`, `ops/*`, `setup-test-env.ps1`: 이전 서비스의 운영/테스트 DB 또는 배포 환경을 대상으로 하므로 **실행하지 않습니다.**
- `*.test.mjs`: 이전 서비스의 소스(교사 인증·익명 기능 포함)를 전제로 작성되어 현재 `src/` 와 맞지 않습니다. 재사용하려면 신규 구조에 맞게 다시 작성해야 합니다.
- `sql-split.mjs`: 이전 SQL 을 나누는 도구입니다. 신규 마이그레이션에는 사용하지 않습니다.
- `package.json` 의 `scripts` 에 연결하지 않았습니다. 활성 스크립트는 `scripts/` 의 `db:*` 도구와 `scripts/db-migrate.test.mjs` 뿐입니다.
