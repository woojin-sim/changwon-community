# 창원 부동산 커뮤니티 (가칭 창부장)

- 프로젝트 식별명: `changwon-community` / 서비스명: 창부장(가칭, 공식 브랜드명 미확정)
- 정식 출시 목표: 2027-03-31 / 개발 단계: STEP 01~50
- 스택: Next.js 16, React 19, TypeScript, Supabase

현재 STEP 02 까지 완료된 **기반 정리 상태**이며 실행 환경(신규 Supabase 프로젝트, 환경변수, 로그인)은 아직 구성되지 않았습니다.

## 문서
- 개발 지침: [`AGENTS.md`](AGENTS.md), [`.github/copilot-instructions.md`](.github/copilot-instructions.md)
- SQL 마이그레이션: [`docs/sql-migration-workflow.md`](docs/sql-migration-workflow.md)
- STEP 02 후속 과제: [`docs/step02-followups.md`](docs/step02-followups.md)
- 브랜드 설정: [`src/config/brand.ts`](src/config/brand.ts)

## 참고 자료 (실행 지침 아님)
- 이전 서비스(MIDHIGH) README 개발 이력: [`docs/midhigh-history.md`](docs/midhigh-history.md)
- 이전 서비스 SQL·스크립트·개발 페이지: [`reference/`](reference/README.md) — 실행·적용 금지

## 개발
```powershell
npm.cmd install
npm.cmd run dev
```
환경변수(`.env.local`)와 신규 Supabase 프로젝트 연결은 STEP 04 이후 사용자 승인 하에 구성합니다. 비밀값은 커밋하지 않습니다.
