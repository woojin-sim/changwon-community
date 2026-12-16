# 창원 부동산 커뮤니티 (창부대로) — 에이전트 지침

전체 개발 지침은 `.github/copilot-instructions.md`, SQL 은 `.github/instructions/sql-migrations.instructions.md` 를 따른다. 핵심 원칙:

- 이 저장소는 창원 부동산 커뮤니티를 **독립 개발**한다. MIDHIGH 원본·백업은 영구 보존하며 수정·연결하지 않는다(GitHub·Supabase·환경변수·운영 데이터 포함).
- 서비스명은 **창부대로**(공식 확정). 로고·대표 색상·슬로건·도메인은 미확정이며 브랜드 값은 `src/config/brand.ts` 에서만 관리한다. 식별명 `changwon-community` 는 유지한다. 정식 출시 목표 2027-03-31, STEP 01~50 순차 개발, 요청된 STEP 만 수행한다.
- 네이버·카카오·구글 간편 로그인 필수 / 교사 인증·익명게시판 미도입 / 모바일 우선 / 고급 에디터 / 실거래가 자동화 / 광고는 광고 게시판·공식 배너 이용권 분리, 무료·유료·가격·기간·노출 비율은 관리자 설정(하드코딩 금지)·겸직허가 범위 내 유료 광고(수익화 기본 OFF)(요구사항 문서 참조) / 규칙 기반 자동화(AI 는 의심 사례만) / 운영규칙 기반 제재(중대 제재는 관리자 검토) / 개인정보 보호.
- DB 변경 전 사용자 승인, STEP 별 검증과 한국어 완료 보고, 승인된 기능 임의 삭제 금지. 권한 검사 우회·비밀정보 출력·`git push` 는 승인 없이 하지 않는다.
- `reference/` 는 이전 서비스 참고 자료이므로 실행·적용하지 않는다.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
