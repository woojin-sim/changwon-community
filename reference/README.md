# reference — 이전 서비스(MIDHIGH) 참고 자료

이 폴더는 **읽기 전용 참고 자료**입니다. 창원 부동산 커뮤니티(가칭 창부장)의 실행 대상이 아닙니다.

- 빌드·타입 검사·ESLint 대상이 아닙니다(`tsconfig.json` `exclude`, `eslint.config.mjs` `globalIgnores`).
- `supabase/migrations/` 가 아니므로 `npm run db:*` 가 읽지 않습니다.
- 이전 서비스의 운영 DB·GitHub·Supabase 프로젝트에 접근하는 코드가 포함될 수 있으므로 **실행하지 않습니다.**
- 이 안의 파일을 `src/`, `scripts/`, `supabase/` 로 옮기려면 내용을 검토해 신규 서비스 기준으로 다시 작성해야 합니다.

| 폴더 | 내용 |
| --- | --- |
| `midhigh-sql/` | 이전 서비스의 마이그레이션·수동 SQL (실행 금지). 목록은 `midhigh-sql/README.md` |
| `midhigh-scripts/` | 이전 서비스용 테스트·검증·운영 스크립트 (실행 금지) |
| `midhigh-dev-pages/` | 이전 서비스의 개발용 진단·테스트 페이지와 API (복원 금지) |
