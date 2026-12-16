# 창원 부동산 커뮤니티 (창부대로)

- 프로젝트 식별명: `changwon-community` / 서비스명: 창부대로(공식 확정, 로고·색상·슬로건·도메인은 미확정)
- 정식 출시 목표: 2027-03-31 / 개발 단계: STEP 01~50
- 스택: Next.js 16, React 19, TypeScript, Supabase

STEP 03 까지 완료된 **기반 정리·독립 환경 검증 상태**입니다. 신규 GitHub 저장소와 신규 Supabase 프로젝트가 연결되어 있으며(`.env.local` 은 Git 에서 제외), 로그인·DB 스키마는 이후 STEP 에서 구축합니다.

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
npm.cmd ci            # 의존성 설치(package-lock.json 기준)
npm.cmd run dev       # 개발 서버
npm.cmd run typecheck # next typegen + tsc --noEmit
npm.cmd run lint
npm.cmd test          # 오프라인 마이그레이션 도구 테스트
npm.cmd run build
```
환경변수는 `.env.local` 에 두며 비밀값은 커밋하지 않습니다.
