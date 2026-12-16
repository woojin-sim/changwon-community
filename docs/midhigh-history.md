> **참고 기록 전용 — 실행 지침이 아닙니다.**
> 이 문서는 이전 서비스(MIDHIGH)의 README 개발 이력입니다. 재사용할 코드를 파악하기 위한 기록으로만 보존하며,
> 여기에 적힌 정책·DB 상태·SQL 적용 이력·검증 결과는 창원 부동산 커뮤니티(가칭 창부장)에 적용되지 않습니다.
> 실행 지침은 `AGENTS.md`, `.github/copilot-instructions.md`, `.github/instructions/` 를 따릅니다.

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Public navigation and discovery (STEP 36-2)

- [Menu configuration](src/lib/siteMenu.ts) defines the four visible sections.
  Only implemented pages have links; other entries display a coming-soon label.
  Legacy teaching/materials and teacher-practice menu definitions are retained but hidden.
- [Public board allowlist](src/lib/publicBoards.ts) is managed per surface (STEP 39): integrated
  `free`+`question`, popular `free`, following and public profile `free`+`welcome`+`question`.
  Integrated feeds (all, popular, following), the standalone following feed, and
  public-profile post lists/counts apply it in the Supabase query before pagination or limits.
  Popular-feed candidate counts, ranking inputs and detail queries use the same scope.
  New board types are excluded unless explicitly added to the allowlist.
- Profile activity currently consists of post counts and follow counts. Post counts
  cover only allowed boards; follower/following counts retain their existing meaning.
  There is no profile comment-count, points or activity-history feature yet.
- This is a public-discovery filter, **not an authorization boundary**. It does not
  change RLS, RPCs, Storage, authentication or existing data, and does not implement
  anonymous-board privacy. Real Supabase access/concurrency/expiration tests remain
  required before release.
- Existing limits remain: 10 posts per feed page; popular ranking among the newest
  200 eligible posts in seven days; 1,000 followed accounts; 30 profile posts.
  STEP 37 replaces the free-board search's former 100-result cap with server pagination.

Local regression checks (mock queries; no real Supabase mutations):

```powershell
node --test .\scripts\public-discovery.test.mjs .\scripts\pagination.test.mjs .\scripts\attachment-regression.test.mjs
npx.cmd tsc --noEmit --incremental false
npm.cmd run build
```

The attachment HTTP-gate check is skipped unless `MIDHIGH_TEST_LOCAL_ORIGIN`
points to a temporary local production server. The remaining attachment checks
use mocks/source contracts, not actual member access or Storage deletion.

### Final local verification scope

- 54 automated tests passed: 15 public-discovery, 12 pagination and 27 attachment
  checks, including the local production HTTP gates.
- TypeScript and the production build passed. ESLint on changed source/test files
  had no errors and retained the existing home-page `img` warning.
- The home menu structure was observed in the browser. PC/mobile viewport
  measurements and live link interaction checks remain unverified: shared pages
  navigated away during inspection, and isolated browser contexts were unavailable.
- No live Supabase write tests were run. These local results are not release
  approval or proof of member-access authorization, anonymity or DB enforcement.

## Free-board categories (STEP 37, Phase A integration)

The user applied Phase A in Supabase SQL Editor and confirmed nullable text
`posts.category` / `posts.subcategory` and the validated
`posts_free_category_shape_check`, including the agreed values and NULL/NULL case.
This is user-confirmed database metadata, not an authorization test by this code.
Do not rerun Phase A. This implementation executes no migration or policy changes.

- [The existing free board](src/app/board/free/page.tsx) now selects classifications
  for its list, direct-link detail and create/edit responses. Existing NULL/NULL
  posts display as unclassified and remain in the all-category list and search.
- [Shared rules and adapters](src/lib/freeBoardCategories.ts) validate seven primary
  categories and five information-sharing topics. Domain/URL `topic` maps to storage
  `subcategory`; query-only "all" is never written. Missing/malformed stored
  classifications produce errors rather than silently becoming legacy posts.
- [Create/edit fields](src/components/FreeBoardCategoryFields.tsx) require a real
  category and, for information sharing, a real topic. Editing an unclassified
  post starts with blank selections; its author must choose explicitly. No
  automatic backfill occurs. Other categories are saved with a NULL subcategory.
- [Category filters](src/components/FreeBoardCategoryTabs.tsx) use wrapping,
  touch-friendly buttons and selected states. Only information sharing shows
  the secondary filters.
- [Shared URL state](src/lib/usePageParam.ts) keeps `category`, `topic`, `q` and
  `page` synchronized with native history and back/forward navigation. Changes
  to filters/search reset the page, preserving unrelated parameters and hashes.
  Invalid classification/search URLs show an error and an explicit reset action,
  rather than silently broadening the query.
- List and search share one server query: `board_type = free`, optional category
  predicates, title/content OR, exact count, `created_at DESC, id DESC`, and
  10 rows per page. Matching both title and content does not duplicate a post.
  The former 100-result search cap is removed; the 100-character input limit remains.
- Search terms are escaped as literal text, including PostgREST quoting.
  Normal terms use ILIKE; terms containing `*` use an escaped literal IMATCH
  pattern because PostgREST aliases `*` to the LIKE wildcard. Neither accepts
  user-supplied pattern syntax. Actual PostgreSQL/PostgREST behavior still needs
  live verification.
- Expired list requests are aborted/ignored. Loading, empty and error states
  never present a failed count as zero. A page beyond the result count is replaced
  with the last valid page. PostgREST `PGRST103` range errors additionally use a
  head-only exact recount with identical filters before redirecting.
- Creation returns the background list to all categories, no search, page 1.
  Edits/deletes refresh current filters/counts so changed classifications or search
  membership cannot leave stale cards. Comment mutations also refresh list counts.
  Existing authentication/ownership checks, attachments, likes/follows and all
  public-feed/profile allowlists are preserved.

**Phase B is not applied and requires separate approval.** The current UI requires
classification, but Phase A's CHECK still permits NULL/NULL inserts/edits from old
or direct API clients. It is not complete database-level mandatory classification.
Before Phase B, verify the integrated client in an approved test environment,
refresh all writing clients, and inspect any RPC/indirect writes to the trigger's
target columns. Existing authenticated-read RLS is unchanged; UI filters are not
an anonymity or authorization boundary.

```powershell
node --test .\scripts\free-board-categories.test.mjs .\scripts\free-board-integration.test.mjs .\scripts\public-discovery.test.mjs .\scripts\pagination.test.mjs .\scripts\attachment-regression.test.mjs
npx.cmd --no-install tsc --noEmit --incremental false
npm.cmd run build
```

Local tests cover category rules, real page handlers with in-memory Supabase/hook
doubles, the actual Supabase SDK with a mocked HTTP response, URL history, >100
search matches, stale responses, errors, count/range recovery, and fixture CRUD.
Final local verification passed 104 tests with zero failures/skips, including
production HTTP gates. TypeScript and the production build passed. Scoped ESLint
reported zero errors and two existing attachment-image warnings. Local production
`/board/free` returned HTTP 200 with category controls in its server-rendered HTML.
No actual member/post/attachment data is mutated. These are not real React DOM
interaction, PostgreSQL enforcement, or Supabase A/B authorization tests.
PC/mobile viewport/keyboard checks and live persistence/permissions remain
unverified. Exact counts and substring search may scan many rows; production
latency and concurrent offset-pagination changes also require live verification.

## Welcome board (STEP 38)

`/board/welcome` (menu: 가입인사) reuses the shared, config-driven
`src/components/BoardPage.tsx` (`src/lib/boardConfig.ts`); `/board/free` is a thin
wrapper with unchanged behavior. Welcome posts use `board_type='welcome'`, no
category/subcategory and no attachments. Author lines show only existing public
RPC fields (nickname, school level, subject), with profile link and follow button.

Exposure policy (confirmed): welcome posts appear on the welcome board, in the
following feed (`/feed/following` and the `/feed` following tab) and on the author's
public profile post list. They are excluded from the integrated (all) and popular
feeds; anonymous boards are never exposed. Allowlists are per surface in
`src/lib/publicBoards.ts` (`INTEGRATED_FEED_BOARD_TYPES`, `POPULAR_FEED_BOARD_TYPES`,
`FOLLOWING_FEED_BOARD_TYPES`, `PROFILE_BOARD_TYPES`); free-board exposure is unchanged.
No schema/RLS/GRANT change was made. Live checks (test accounts A/B, `[STEP38-TEST]`
posts only, publishable key + member sessions): `scripts/verify-welcome-board-live.mjs`
(needs `MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-POSTS-ONLY`) and
`scripts/verify-welcome-board-browser.mjs`. Communication checks (comments, likes, B follows A
→ following feed → unfollow, B's RLS rejections): `scripts/verify-welcome-board-social-live.mjs`
(DB, 19/19) and `scripts/verify-welcome-board-social-browser.mjs` (PC 1280px / mobile 375px),
both needing `MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-SOCIAL`; the browser script also needs a
local server in `MIDHIGH_BROWSER_BASE_URL`. Optional `MIDHIGH_BROWSER_ONLY=pc|m` and
`MIDHIGH_BROWSER_STOP_AFTER=comment` narrow a rerun.

Follow-up integration items (not verified / carried over):
- Mobile 375px social browser flow timed out intermittently before the comment submit in
  2 of 5 runs (cause not identified; later runs passed 11/11, no app defect found).
- Board-specific comment/like policies and any `board_type` constraint (DB metadata not
  readable with a member session).
- Welcome-board pagination beyond 10 posts (local tests only).
- Editing a real legacy NULL/NULL free post through the UI; attachment A/B access,
  concurrency and reservation expiry.
- The one skipped local test needs `MIDHIGH_TEST_LOCAL_ORIGIN` and a running local server.

## Question board (STEP 39)

`/board/question` (menu: 질문게시판) is a third config in `src/lib/boardConfig.ts` rendered by the
shared `src/components/BoardPage.tsx` (`src/app/board/question/page.tsx` is a thin wrapper).
Posts use `board_type='question'`, no category/subcategory and no attachments; create, view, edit,
delete, search, pagination, likes, profile/follow entry points are the shared behavior. Comments are
labelled "답변" through the new `commentLabel` config (free/welcome keep "댓글"). The author line is the
nickname only (`authorMeta: false`), like the free board; no anonymous-board logic was added.

Exposure policy (confirmed): question posts appear in the integrated feed, the following feed and the
author's public profile, and are **not** in the popular feed (`src/lib/publicBoards.ts`, test-covered;
the anonymous space stays separate). Not implemented because no confirmed design exists: accepted
answer, solved status, question categories (they need a schema change, which requires approval).
Attachments remain disabled; answers reuse the existing comment system.

Left sidebar: `src/components/SiteSidebar.tsx` via `src/components/SiteShell.tsx`, applied by
`src/app/{board,feed,profile}/layout.tsx` and, with the `inline` variant that keeps the home design,
by `src/app/page.tsx`. The whole-menu and per-section open/closed state lives in a module store backed
by `sessionStorage` (`midhigh.sidebar.v1`), so it survives navigation and reloads. Default: open on
desktop (md+), closed on mobile for board/feed/profile pages; the home menu stays below the content on
mobile and open by default, as before. Auth, profile-setup, teacher/admin and test pages do not use it.

Verified (approved test data, accounts A/B, `[STEP39-TEST]` only, all removed by exact ID):
`scripts/verify-question-board-live.mjs` (DB/RLS) and `scripts/verify-question-board-browser.mjs`
(PC 1280 / mobile 375; needs `MIDHIGH_LIVE_WRITE_APPROVED=STEP39-TEST`, `MIDHIGH_BROWSER_BASE_URL`).
Following feed (live, `scripts/verify-question-board-following-live.mjs`): with B→A follow created and
removed through the UI, A's question post appeared in B's following feed (label, link; PC and mobile),
disappeared after unfollow, stayed in the integrated feed and was absent from popular.
Note: after the first DB/RLS run (23/24) the "answer edit" check in `verify-question-board-live.mjs` was
rewritten to expect the existing no-UPDATE-policy denial; that corrected script was **not re-run**.

## Question topics and subjects (STEP 40)

Question posts require one topic, stored in its own columns (never in the free board's
`category`/`subcategory`, which keep their own CHECK rules and trigger): `posts.question_topic`,
`posts.question_subject_group`, `posts.question_subject`. Stable English keys and Korean labels live in
`src/lib/questionTopics.ts`: 7 topics (수업·교과, 평가·수행평가, 생활기록부, 공문·행정, 복무·겸직, 학급 운영,
기타 질문); "전체" is a read filter only and cannot be saved. Only 수업·교과 and 평가·수행평가 ask for a
subject: first the 교과군 (11 groups), then, for multi-subject groups, a 세부 교과 that is either the
distinct value `group_common` ("교과군 공통") or one of the group's own subjects. 국어·수학·영어 are complete
after step 1 (`question_subject` NULL). Any other topic, or a topic change away from these two, stores NULL
group/subject (the payload carries explicit NULLs so an update clears them).

`BoardConfig.topics` (question only) switches on `QuestionTopicFields` (conditional 2-step selects in
create/edit), `QuestionTopicTabs` (8 tabs) and, only while the tab is 수업·교과 or 평가·수행평가,
`QuestionSubjectFilter` (2-step search filter: 전체 교과 + 11 groups, then, only for multi-subject groups,
세부 교과 = 전체 / 교과군 공통 / the group's subjects) in the shared `BoardPage`.
URL state: `?topic=<value>|all&group=<value>|all&subject=<value>|all&q=&page=`; `group` is only valid with
those two topics and `subject` only with a multi-subject group (`group_common` or one of its subjects);
invalid/duplicate/misplaced values are explicit errors (never silently turned into 전체). A topic change
drops `group`, `subject` and `page`, a group change drops `subject` and `page` (세부 교과 back to 전체), a
subject change drops `page`, search keeps all. Filters are server queries (`.eq("question_topic", …)`,
`.eq("question_subject_group", …)`, `.eq("question_subject", …)`) combined with search, ordering and the
10-per-page range; 세부 교과 전체 includes `group_common` and every subject of the group, and 전체 교과
(no group filter) also includes rows without a group. No new column is used for the filter. A legacy question with all three columns NULL shows as
"미분류", is never auto-classified and needs a topic (and subject) on its next save. The columns are
selected only by the question board, so free/welcome and the feed/profile queries are unchanged (public
allowlist and original-post links unchanged).

**Applied to Supabase** (STEP 40 SQL, read-only structure check: 3 question columns, question CHECK valid, free CHECK valid with the new sub-categories, 1 question trigger). The single final
proposal (pre-checks, apply, verification, rollback) is `scripts/sql/step40-question-classification.sql`;
it replaces the earlier `question_topic`-only SQL, which must not be applied. It has two parts applied in
one transaction: Part A (question columns, CHECK, trigger, GRANT) and Part B (extends only
`posts_free_category_shape_check` with the free-board information sub-categories `student_records`
(생활기록부) and `other` (기타), read from the live definition and replaced in a single ALTER so the rule is
never weakened; it aborts if the definition has an unexpected shape; the free trigger and RLS are untouched).
Rollback blocks are commented out and independent; 3-B refuses to run while rows use the new sub-categories,
and dropping the question columns (3-A) discards their classification values.
The question trigger requires a topic for new questions and for posts moved into the question board by an
UPDATE of `board_type`; legacy NULL-topic questions stay editable but a set topic can never be cleared.
Part B is gated: it aborts unless the live `posts_free_category_shape_check` definition has the reviewed md5
(`97bdc3f2c83111a0d7f6849ae1742c00`, read-only pre-check), and the whole transaction then rolls back. The
dry-run tests accept a rejection only when SQLSTATE and `constraint_name` (or the trigger message) match the
expected rule; they never disable triggers. Legacy NULL-topic question editing is not verified by SQL.
The free board's 정보 공유 now has 7 stored sub-categories (teaching, assessment, student_records,
administration, employment, class_management, other); the first five and their data are unchanged.
A unit test keeps the SQL value lists in sync with the app catalog.
Local verification: unit/integration tests (`scripts/free-board-integration.test.mjs`,
`scripts/question-topic-ui.test.mjs`) and a network-mocked browser check (no database writes).

Real-environment verification (test accounts A/B, general member sessions, publishable key only), two
scripts that refuse to run without `MIDHIGH_LIVE_WRITE_APPROVED=STEP40-TEST` and a local
`MIDHIGH_BROWSER_BASE_URL`, and delete only the IDs they created (ID AND author condition):
`scripts/verify-question-classification-live.mjs` (run 1: 124 PASS / 4 FAIL of 128) and
`scripts/verify-free-subtopics-live.mjs` (run 2: 38 PASS / 2 FAIL of 40); total 162 PASS / 6 FAIL of 168.
The 6 FAILs are not product defects: 2 were a test-script selector error on the free-board write form (the
`getByLabel` text included the option list; fixed with `select[name=…]`, run 2 covers those steps and passed),
2 mobile question-filter counts of run 1 (전체 5건, 기타 질문 0건) after the PC step aborted and left one
UI-created test question (cause inferred, exact counts not recorded: still unverified), and 2 expectations in run 2 that
expected SQLSTATE 23514 for moving a free post to `question` while the member session is stopped earlier by
the missing `board_type` column GRANT (42501, which is the intended block; expectation corrected, not re-run).
Not verified: the `trigger:move` path, exact mobile filter counts, pagination beyond 10 rows, legacy NULL-topic
question editing (no such rows), following-feed exposure in this run (no existing B→A follow; verified in STEP 39),
and the intermittent mobile TimeoutError (not reproduced). Answer editing stays unsupported by policy.

## Anonymous board (STEP 41)

Teacher-verified members only (`profiles.verification_status = 'approved'`); tabs 익명 자유 / 익명 고민 / 익명 질문,
route `/board/anonymous` (private management view: `/board/anonymous/my`). **Status: the SQL (Part A) was applied to Supabase
and its structure was checked read-only (5 private tables with RLS, 10 `anon_*` RPCs: postgres-owned, SECURITY DEFINER,
fixed search_path, anon EXECUTE=false, authenticated EXECUTE=true; no private-schema access for anon/authenticated;
no Realtime exposure). Behaviour with approved member accounts (A/B) is NOT verified yet — moved to STEP 42, together
with the admin approval path, which stays locked.**

Design (anonymity is enforced in the database, not in the UI):
- `public.posts` is readable by every authenticated member, so anonymous rows are never stored there.
- Everything lives in a private schema `anon_private` (not exposed by PostgREST; no USAGE/table GRANT for
  `anon`/`authenticated`; RLS enabled with no policies). Posts and comments have **no author column**; the
  author mapping is in separate `post_authors` / `comment_authors` tables, and per-post comment numbers in
  `comment_aliases` (unique per post, never shared across posts).
- Clients can only call ten `public.anon_*` RPCs: `SECURITY DEFINER`, `SET search_path = ''`, `REVOKE` from
  PUBLIC/anon, `GRANT EXECUTE` to `authenticated` only. Each starts with `anon_private.require_teacher()`
  (login + approved status). Return columns are derived values only (`is_mine`, `author_label`).
  Update/delete match the caller's own mapping row; "not found" and "not yours" return the same error.
- Comment labels: `게시글 작성자`, `익명1`, `익명2` …; numbers are assigned per post under a row lock and stay
  stable after a comment is deleted. Anonymous comments can be edited/deleted by their author **inside the
  anonymous structure only**; the public `comments` policy (no edit) is unchanged.
- Entry point: the board is intentionally **not** in the left sidebar menu (`src/lib/siteMenu.ts`) nor in the
  community counts; the confirmed design enters it through the right-column 익명 라운지 of the future 3-column
  home. That column does not exist yet and no placeholder was built; only the standalone routes are kept.
- Likes and attachments are not offered **in this step** (not dropped from the roadmap): a like row or file URL
  could link back to a member. A future anonymous-only design needs likes stored in `anon_private` keyed by a
  per-post random token (never `post_likes`, never author ids) and attachments in a private bucket served
  through short-lived signed URLs with randomized names and metadata stripped.
- Accounts that are deleted lose their mapping rows (cascade); their anonymous content stays, shown with a
  neutral label, and can then only be removed by an operator (retention vs. deletion is an open policy).
- Pages above 10000 are rejected with `anon_invalid_page` (no silent clamping, no integer overflow).
- Excluded from every public surface by construction: feeds/profiles read only `posts` with the allowlists in
  `src/lib/publicBoards.ts` (anonymous is not in any list; a regression test enforces this). Notifications,
  grades, points and badges do not exist yet; when added they must read only `public.*` tables and never
  `anon_private`.
- Reporting/moderation (STEP 57): add an operator-only, audited function behind `midhigh_admins`; never give
  members or official accounts a trace path.

Threat-model limits (anonymity is not absolute): operators/DB administrators and backups can read the private
mapping; users can identify themselves by what they write; request logs/IP and timing (exact `created_at`,
sequential ids) can correlate activity; a verified teacher is still a known member at sign-up time; small
member counts reduce anonymity sets.

Files: `scripts/sql/step41-anonymous-board.sql` (Part 0 read-only pre-check, Part A apply in one transaction,
Part B read-only post-check, Part C commented rollback — rollback permanently deletes anonymous content),
`src/lib/anonymousBoard.ts`, `src/lib/useAnonymousBoard.ts`, `src/components/AnonymousBoardPage.tsx`,
`src/components/AnonymousActivityPage.tsx`, `scripts/anonymous-board.test.mjs`.

## Teacher approval path audit (STEP 42-1)

The admin approval RPC `public.review_teacher_request(uuid,text)` stays **closed** (no `authenticated` EXECUTE) and
`REVIEW_ACTIONS_ENABLED = false` in `src/app/admin/verifications/page.tsx`. Approval directly controls access to the
anonymous board (`require_teacher()`), so it is opened only after:
1. `scripts/sql/step42-1-teacher-review-audit.sql` — one read-only `SELECT`, one result table (columns
   `k, area, item, value, expected, verdict`; counts only, no member ids). Paste the whole file into the SQL Editor
   and export the result. Required: zero `RISK` rows and every `CHECK` row reviewed by a person (function body:
   admin check via `auth.uid()` + `midhigh_admins`, self-approval blocked, pending row locked, identity check
   required, append-only audit written in the same transaction; request INSERT policy forces `pending`).
2. Before opening EXECUTE, test the reviewed bodies and self-review guard as described in STEP 42-3.
   Reuse the completed audit; revisit only unresolved items or changed definitions/permissions.
3. Only then `scripts/sql/step41a-teacher-review-grant.sql` Part A with two human-set confirmations (`confirm`,
   `step42_audit = 'STEP42_1_AUDIT_PASSED'`); both RPC md5 values are pinned in STEP 42-3.
   Its gate also rejects column-level INSERT/UPDATE grants on
   `midhigh_admins` / `teacher_identity_checks` and INSERT/UPDATE of `profiles.verification_status`.
4. After the grant, test real authenticated sessions, including non-admin denial, self-review denial, missing
   identity checks, duplicate decisions and concurrency. Unlocking the UI flag is a separate, later approval.
   Anonymous board A/B tests follow the STEP 42-4 entry conditions below.

Tests: `scripts/teacher-review-grant.test.mjs`, `scripts/teacher-review-audit.test.mjs` (static checks only).

## Teacher self-review guard (STEP 42-2)

The real-DB audit showed that neither `review_teacher_request` nor `record_teacher_identity_check` rejects a request
whose owner is the reviewer (`auth.uid()`), so the only admin could approve their own request.
`scripts/sql/step42-2-self-review-guard.sql` (applied to the real DB; both triggers enabled) fixes this **without rewriting either RPC**: their
verified bodies are not in this repository, so both definitions (md5), owners, grants, `search_path`, admin check,
row lock, pending check and audit INSERT stay unchanged. It adds two `BEFORE` triggers (SECURITY INVOKER,
`search_path = ''`, no EXECUTE for `anon`/`authenticated`):
- `midhigh_no_self_review` on `teacher_verification_requests`: a signed-in session cannot move its own request out of
  `pending` or change `user_id` (42501).
- `midhigh_no_self_identity_check` on `teacher_identity_checks`: a signed-in session cannot record a check for its
  own request (42501); a check for a missing request fails closed (P0002).
A raised error rolls back the whole RPC (request, profile and audit), so partial writes cannot remain. Sessions
without a JWT (SQL Editor / service role) are not blocked; operator self-approval is forbidden by policy and is
detected by audit rows 7-03 / 7-05.

Order:
1. `scripts/sql/step42-2-readonly-check.sql` — one read-only `SELECT`, one result table. Section 1 prints every
   `auth.users` trigger function (including `midhigh_create_profile()`) in full and never marks it OK; section 2 shows
   FK `ON DELETE` actions and member delete paths for requests, identity checks, audit logs and documents; section 3
   gives the two RPC md5 values and guard prerequisites.
2. Apply the guard with `step42_2.review_md5`, `step42_2.identity_md5` and
   `step42_2.confirm = 'SELF_REVIEW_GUARD_REVIEWED'` (separate approval). The gate aborts if an RPC body changed, does
   not write the guarded table, is not SECURITY DEFINER, or if the review RPC is already executable by members.
3. Re-run the STEP 42-1 audit: row 1-23 must be OK. `step41a` Part A now also aborts while the guard is missing.
4. Real-account blocking test (guard file Part B-2, always rolled back), then the initial admin procedure below.

Initial admin (one admin, zero approved admins): the guard is never disabled for this, and no permanent second admin
is kept (one-person operation). Admin A reviews only other members; A's own request stays `pending` until the
STEP 42-3 one-time independent-verifier procedure below. Forbidden: operator SQL updates of A's own status,
disabling/dropping the triggers, or a second account controlled by A.

Retention: deleting a request (or an account that cascades to it) may remove or orphan identity checks, audit logs
and document rows depending on the FK actions in section 2. A written retention policy is needed (audit/identity
retention period, pseudonymisation on account deletion, no member DELETE on requests, non-cascading audit FKs,
privacy-policy disclosure); no DDL is proposed until those FK actions are confirmed.

Tests: `scripts/teacher-self-review-guard.test.mjs` (static checks only).

## Initial operator verification and review activation (STEP 42-3)

Nothing in this section has been run against the real DB. `REVIEW_ACTIONS_ENABLED = false` and the review RPC's
`authenticated` EXECUTE stays closed until each step below is separately approved.

### A/B comparison and recommendation

| | A: temporary independent verifier | B: independent evidence bootstrap |
|---|---|---|
| Independent decision | A real verifier V signs in and attests personally | An external verifier signs a request-bound finding; the operator cannot author or replace that finding |
| Authority | One request, one successful use, two-hour grant; no ongoing admin membership | A separate consumer must validate issuer, signature, subject, request, expiry and replay protection |
| Evidence/audit | Signed finding + grant/usage/revocation record + existing identity/review audit attributed to V | Signed finding + validation/consumption audit + attributable independent executor |
| Existing RPC fit | Reuses both RPCs and their admin checks via transaction-scoped membership | Evidence alone cannot satisfy `auth.uid()`/admin checks; preserving those RPCs requires a distinct authorized executor, converging on A |
| One-person operation | No permanent second admin | No permanent second admin, but still requires an independent person or authority |
| Current choice | Recommended, conditional on securing V and verifying the new prerequisites | Defer a separate implementation; retain evidence only, without changing verification status |

B is not inherently self-approval. What is forbidden is treating an operator-authored assertion as independent
evidence or consuming it through an operator-JWT/privileged status-update shortcut. No such path is proposed.
Neither design assumes that a verifier or a confirmed identity already exists.

Initial operator (design A, `scripts/sql/step42-3-operator-bootstrap.sql`, **unapplied proposal**): a real person V other than the operator,
using an ordinary member account, verifies the operator's identity/employment offline and submits once on the unlinked
page `/operator-verification`. `public.midhigh_bootstrap_verify_operator(text, boolean)` checks V's one-time grant
(target = the only admin's single pending request, 2 hours, stored in the non-API schema `midhigh_bootstrap`), then
**inside one transaction** inserts V into `midhigh_admins`, calls the unchanged `record_teacher_identity_check` and
`review_teacher_request(…, 'approved')` (checker and reviewer = V; the STEP 42-2 guard still applies), deletes V's
admin row and marks the grant used. Any failure rolls everything back, so V is never an admin outside that call.
The function re-checks both RPC md5 pins and the guard triggers at run time. Limit: the operator controls the DB and
Auth, so independence is detectable (V's own session, audit rows, V's signed statement), not technically enforced.
Until a real V exists, the operator stays `pending`. Admin authorization is separate from teacher approval; the
operator can review other members once the normal approval path passes its gates.

Evidence must link the subject, request, verifier account, grant record, actual check method and timestamp to V's
signed finding and consent. Keep a reference/hash and a copy controlled by V in access-restricted storage, not in
source code or chat; avoid retaining raw identity documents unnecessarily. Establish retention, account-deletion
handling and access rules before use. Record expiry/revocation and verify that the identity/review audit still names V.
The new grant table does not replace the existing audit or resolve its unverified FK/retention policy.

### What the DB enforces vs what is only described (STEP 42-3 final supplement)

| Claim | Status |
|---|---|
| Only V's own API session may call it | **Enforced**: needs `auth.uid()=V`, and the function raises 42501 when `session_user = current_user` (a direct DB/SQL Editor session that spoofs JWT claims). Assumes PostgREST connects as `authenticator`; if not, it fails closed. Not a defence against the owner minting V's JWT. |
| One request only | **Enforced**: the function has no target argument; the target is the only admin's single pending request (partial unique indexes: one open grant per verifier and per request). |
| Two-hour window | **Enforced** by the table CHECK (`expires_at <= created_at + interval '2 hours'`) once applied; Part A aborts if an older table has the 24-hour CHECK. The owner can still edit the table. |
| "One time" | **Successful use only**. A failed call rolls back and leaves the grant open; retries before expiry are not limited by the DB and failures are not recorded (a raised exception rolls back any log). Only API/Postgres logs show attempts. |
| V is an admin only inside the call | **Enforced**: insert and delete in one transaction; other sessions never see the row; removal is asserted. |
| Records name V | **Asserted at run time**: the function checks `teacher_identity_checks.checked_by = V` and that a `verification_audit_logs.reviewer_id = V` row was added, otherwise everything rolls back. The real RPC bodies are not in the repo; this assertion is what protects against that unverified assumption. |
| Grant/revoke audit | Admin membership leaves no separate row. Trace = `grants.used_at/method` + identity check + audit row (all by V). |

FK handling: V's temporary `midhigh_admins` row conflicts with nothing (the gate and Part 0 row 0-06 abort if any FK
references `midhigh_admins`; `checked_by` / `reviewer_id` reference `auth.users`, which V already is). The real
`checked_by` / `reviewer_id` columns and their `ON DELETE` actions are **unverified**; Part 0 row 0-12 reads them and
Part A aborts unless each is `uuid` and any FK is a plain `auth.users` reference with NO ACTION/RESTRICT. With CASCADE or SET NULL,
deleting V's account would erase or detach the operator's evidence. With NO ACTION/RESTRICT the evidence is kept but
V's account cannot be deleted until a retention policy is decided. Row 0-13 shows whether the `authenticator` role exists.

After applying Part A, test with real sessions (not SQL simulation) before relying on it: a non-grantee member call
→ 42501; the operator's own JWT → 42501; a SQL Editor session with spoofed claims → 42501.

### Application order (each write, test and deployment requires separate approval)

1. Reuse STEP 42-1/42-2 results and the two reported md5 values. Resolve remaining signup-trigger, audit-retention,
   identity-RPC signature/EXECUTE and new bootstrap prerequisites; do not infer them from the hashes.
   Bootstrap Part 0 is a supplemental read-only result, not a requirement to repeat the completed audit.
   Its 0-06 requires that no FK references `midhigh_admins`; 0-12 must not be `RISK` (0-12 `CHECK` = no FK, evidence
   can be orphaned: decide retention first); 0-13 is `CHECK` by nature. Unexpected structure stops the proposal.
2. Before bootstrap, while the operator is still pending, run
   `scripts/sql/step42-3-review-activation-tests.sql` in `definer-claims` mode. It is a `DO` block that always
   raises its report and rolls back. Explicitly supply a consenting real non-admin's `c_nonadmin_user_id`;
   null/default values abort. T3/T4 additionally require `c_include_member_rows = true`, a consented
   `c_member_request_id`, and actual identity verification for T4's attestation. T4 also checks that the identity
   check and audit row name the acting admin. No arbitrary member is selected.
3. Separately approve step41a Part A. It changes only the review RPC's EXECUTE; definitions, guards and member
   statuses remain unchanged. Both md5 pins, human confirmations, intact guard functions and an unchanged,
   `authenticated`-executable identity RPC are required.
4. Repeat the activation tests in `authenticated-role` mode before the bootstrap consumes the pending request.
   These are SQL role/claim simulations, **not real JWT/PostgREST tests**. Also test real non-admin/admin sessions.
   Required: `FAIL=0`, no unresolved `CHECK`, and completed T1–T4 evidence (not skipped tests). An arbitrary error
   is never proof of the intended rejection: compare SQLSTATE/message with the reviewed RPC.
   T2c failing for missing identity evidence does not by itself prove the self-review guard; retain T2a/T2b results.
5. If V has been secured and has independently checked the evidence: deploy the isolated verifier page while the
   normal review UI remains locked; approve bootstrap Part A (V's id + `INDEPENDENT_VERIFIER_CONFIRMED`).
   V submits within two hours from V's own session → Part B and identity/audit attribution check → Part C
   immediately (drop the function, revoke unused grants, retain evidence). Verify one admin remains and V is not
   an admin; remove the verifier page. If no V exists, do not issue a grant or approve the operator.
6. Only after the applicable tests and cleanup, separately approve the normal review UI flag/deployment.
   Both admin pages disable own-request actions, but DB checks remain authoritative. Test concurrent decisions
   only against a specifically consented request: one decision/audit transition, the other rejected as non-pending.

The STEP 42-1 audit is a **pre-grant** baseline: row **1-05** deliberately marks `authenticated EXECUTE=true` as
`RISK`. Do not demand zero raw `RISK` rows after the authorized grant or silently ignore that row. Validate the
exact approved difference using step41a Part B (`authenticated=true`, `anon/PUBLIC=false`, unchanged definitions);
all other risks/checks must be resolved. Recheck affected metadata after actual changes rather than repeating
the initial investigation now.

STEP 42-4 (anonymous board real-account tests) requires: the approved grant and post-grant checks, completed
negative/normal/concurrent approval tests with real-session evidence, bootstrap absent or cleaned up, and at least
two consenting, independently verified real approved accounts. Confirm the ten anonymous RPC permissions are
unchanged. Keep separate evidence that the grant alone did not change any of the six member statuses; only a
later explicitly approved verification may change its named subject. STEP 42-4 readiness is not release readiness.

Tests: `scripts/teacher-operator-bootstrap.test.mjs`, `scripts/teacher-review-grant.test.mjs` (static checks only).

## STEP 42 wrap-up: scope-limited security check (STEP 42-4)

This is a **security check completed only within the verifiable scope**. It is **not** a service security approval
and not release readiness.

| Check | Result |
|---|---|
| Anonymous-board RPCs ×10, not signed in (publishable key only) | PASS: HTTP 401 / 42501 `permission denied for function` for all 10 |
| Same RPCs ×10 with two real `pending` member sessions (A, B) | PASS: HTTP 403 / 42501 `anon_teacher_required` for all 10 (20/20) |
| `anon_private` tables via the API (signed in and signed out) | PASS: schema not exposed (PGRST106). This shows API non-exposure only, not an RLS test inside the schema |
| Public feed / profile do not reference anonymous data | PASS (static: `anonymous-board.test.mjs`); the real-DB side is limited to the API non-exposure above |
| Approved-teacher A/B real-session checks (write, read, edit, delete, comment aliases, anonymity) | **SKIP / not done**: no approved accounts exist and none were approved |
| Review-RPC `authenticated` EXECUTE, `REVIEW_ACTIONS_ENABLED`, bootstrap Part A | Unchanged (closed / `false` / not applied) |

Real sessions were obtained only by signing in with the existing, git-ignored test accounts; no account was created
and no JWT forged. Sign-in updates Auth bookkeeping such as `last_sign_in_at`. TLS had to use the system CA store
(`node --use-system-ca`) because of an intercepting certificate; verification was not disabled.

Must be completed separately before release: (1) apply the review gate and bootstrap through the steps above and
verify a real independent verifier; (2) approved-account A/B real-environment tests of the anonymous board;
(3) normalize the admin approval flow (grant, activation tests, UI flag) and run the real-JWT negative tests;
(4) decide the audit/identity-evidence retention policy and verify `checked_by`/`reviewer_id` FK actions and the
`midhigh_create_profile()` signup trigger body.

## 오늘의 한 줄 (STEP 43)

Teachers leave one short sentence (max 100 chars, no line breaks) and read everyone's newest first. It is a
nickname-based public activity, fully separate from the anonymous board and the shared `posts` board. Route:
`/board/oneline` (menu entry and the home hero link to it).

- **실DB 적용 및 구조 권한 검증 완료.** `scripts/sql/step43-oneline.sql`을 Supabase에 적용했고 Part B 구조 검증을 통과했다
  (table_count=2, rls_count=2, policy_count=0, directly_accessible_tables=0, rpc_count=4, secure_rpc_count=4,
  published_tables=0).
- **DB-enforced rules.** Two new tables (`oneline_posts`, `oneline_likes`) have RLS on, no policies and no
  `anon`/`authenticated` grants. Access is only through four `SECURITY DEFINER` RPCs (`search_path=''`,
  `authenticated` only) that derive the user from `auth.uid()`: `oneline_list`, `oneline_create` (requires
  `profiles.verification_status='approved'`), `oneline_delete` (own entries only; not-found and forbidden are
  indistinguishable) and `oneline_set_like` (idempotent). Reading, liking and deleting own entries need login only.
- **Exposure.** Not added to `BOARD_KEYS` or any feed/profile allowlist; the shared `post_likes` is not used.
- **Policy decisions to confirm.** Reading is login-only (opening to visitors is a `grant execute ... to anon`
  change); no daily write limit; no comments (the home hero line now reads "한 줄 작성 · 공감 · 소통" to match the
  implemented features; the question phrase is unchanged); deleting a member's account deletes their entries.
- **Verified.** Static tests (`scripts/oneline.test.mjs`), the SQL against a local in-memory Postgres (PGlite) with
  mocked roles/`auth.uid()`, and the real-DB structure/permission check above. **Not verified (incomplete):**
  approved-teacher write and like real-environment tests (no approved account exists), real-session behaviour,
  concurrent like/delete races, and the PC/mobile visual layout.

## 댓글·답변 알림 (STEP 44)

When another member comments on your post in a public board (`free` / `welcome` / `question`), the post's author gets a
notification (`답변` on the question board, `댓글` elsewhere). Own comments on own posts make none. The list lives at
`/notifications`; the bell on the home header now links to it. Each row shows the commenter's nickname, the post title,
the kind and links to the original post (`boardPostHref`).

- **Applied.** `scripts/sql/step44-comment-notifications.sql` (including the latest failure-isolating trigger function)
  has been applied to Supabase by the operator. Real-DB check of the trigger function: error handling and WARNING logging
  present, trigger enabled (`O`), `SECURITY DEFINER`, no EXECUTE for `anon`/`authenticated`.
- **DB-enforced rules.** New table `public.notifications` (RLS on, no policies, no `anon`/`authenticated` grants). An
  `AFTER INSERT` trigger on `public.comments` (`SECURITY DEFINER`, `search_path=''`, no EXECUTE for app roles)
  takes the recipient from `posts.author_id`; no function accepts a recipient, so the client cannot choose one. The
  only read path is `notification_list()` (no arguments, `auth.uid()` only, newest 30, `authenticated` only).
- **Anonymous board.** Not referenced anywhere. Anonymous comments live in `anon_private.comments`, which has no trigger,
  so they can never create, appear in, or link from a notification.
- **Gate (nothing assumed).** `posts.id`, `comments.id` and `comments.post_id` must be `uuid` (their real types were not
  confirmed from the repo); otherwise Part A aborts. Existing `posts`/`comments` columns, RLS and triggers are untouched;
  only one trigger is added to `comments`. Part 0-3/0-4 record the existing triggers and policies to compare afterwards.
- **Out of scope.** Read state and the unified notification center (STEP 46), like/follow notifications (STEP 45) and
  messages (STEP 47). Deleting a comment, post or account removes its notifications.
- **Failure isolation.** The trigger catches errors raised while creating a notification, so the comment INSERT is never
  cancelled; the cause is logged as `WARNING 'step44 notify failed: sqlstate=… message=… comment_id=… post_id=…'`
  (ids only, no content). STEP 45 will need `notifications.comment_id` made nullable and `notifications_kind_check` extended.
- **Verified.** Static tests (`scripts/notifications.test.mjs`) and the SQL against a local in-memory Postgres (PGlite)
  with mocked roles/`auth.uid()` (creation rules, self/non-public/no-author cases, spoofed author rejected, direct table
  access denied, cascades, injected failure keeps the comment and logs the cause, Part C rollback), plus the real-DB
  trigger-function check above. **Not verified (incomplete):** two approved members commenting/receiving in a real
  environment, real-DB permission check of the `notification_list()` RPC, the PC/mobile layout, and navigation from a
  notification to the post.

## 좋아요·구독 알림 (STEP 45)

Extends the STEP 44 system (same `notifications` table, `notification_list()` RPC and `/notifications` page). A like on
your public post (`free` / `welcome` / `question`) and a new follow ("구독") of you create notifications; own likes and
own follows make none. A like row links to the post, a follow row to `/profile/<actor_id>`.

- **Applied.** `scripts/sql/step45-like-follow-notifications.sql` has been applied to Supabase by the operator
  (Part 0, A, B). Real-DB structure/permission check passed: 6 notification functions, 4 new security functions, 4 new
  enabled triggers, `notifications` RLS on with direct access denied and not exposed to Realtime, `notification_list()`
  `anon` EXECUTE=false / `authenticated` EXECUTE=true, 3 notification constraints, 2 new unique indexes. Do **not**
  re-run the STEP 44 SQL or Part A. Part C is a commented rollback.
- **Migration (data preserved).** `post_id`/`comment_id` become nullable, `kind` CHECK allows
  `comment`/`answer`/`like`/`follow`, a shape CHECK ties each kind to its columns, and partial unique indexes prevent
  duplicate like (`actor_id, post_id`) and follow (`actor_id, recipient_id`) notifications. `notification_list()` keeps its
  7 columns (LEFT JOIN on `posts`; follow rows have null post fields).
- **Cancel policy.** Unliking/unfollowing deletes that notification, so toggling leaves exactly one. Recipients are taken
  from `posts.author_id` / `follows.following_id` inside `SECURITY DEFINER` triggers (`search_path=''`, no app-role
  EXECUTE); the client cannot choose a recipient. `PostLikeButton`/`FollowButton` are unchanged.
- **Failure isolation.** Errors while creating/removing a notification are caught and logged as
  `WARNING 'step45 notify failed: trigger=… sqlstate=… message=… <ids>'` (ids only); the like/follow still succeeds.
- **Anonymous board.** Not referenced; triggers exist only on `post_likes` and `follows`.
- **Verified.** Static tests plus the SQL on local PGlite (mocked roles/`auth.uid()`; existing rows preserved, re-apply
  refused, creation/self/non-public rules, toggle, constraints, privileges, injected failure, cascades, Part C rollback),
  `tsc`, ESLint, plus the real-DB structure/permission check above. **Not verified (incomplete):** real like/follow
  notification flow with two approved members, click-through from a notification, PC/mobile layout, and preservation of
  existing rows on the real DB (there were 0 comment/answer notifications, so it was not exercised with real data; it was
  only tested on PGlite). Read state is STEP 46.

## 알림 읽음 관리 (STEP 46)

Adds read state to the same notification system (table `notifications`, `notification_list()`, `/notifications`). Each row
shows a `새 알림` marker until read, the page shows `읽지 않은 알림 N개` and a `모두 읽음` button, and the home bell (`♧`)
shows an unread badge (`99+` above 99). Clicking a row marks it read and then navigates (comment/answer/like → the original
post, follow → `/profile/<actor_id>`); if marking fails or takes longer than 1.5 s the navigation proceeds anyway, and
ctrl/cmd/shift-click keeps the browser's default (the row is still marked read).

- **운영자 보고 기준: 실DB SQL 적용 및 구조·권한 조회 완료.** 운영자가 Supabase SQL Editor에서 직접
  `scripts/sql/step46-notification-read.sql`의 Part 0, Part A, Part B를 실행했다. Part A는 `Success. No rows returned.`,
  Part B는 `read_at_ok=1`, `unread_index_ok=1`, `secure_rpcs=4`, `active_triggers=5`, `protected_table=1`,
  `policy_count=0`, `realtime_count=0`, `notifications_count=0`으로 보고되었다. 이 값은 운영자가 확인해 전달한 것이며
  원본 출력은 저장소에 보존되어 있지 않다. **Copilot 독립 실DB 검증: 미수행**(Copilot은 DB에 직접 접속하지 않았다).
  Do **not** re-run the STEP 44/45 SQL or Part A. Part C is a commented rollback (it drops `read_at`; roll the STEP 46
  client code back first).
- **DB-enforced rules.** `notifications.read_at timestamptz` (NULL = unread; existing rows stay unread) plus a partial index.
  `notification_mark_read(p_id)`, `notification_mark_all_read()` and `notification_unread_count()` are `SECURITY DEFINER`
  (`search_path=''`, `authenticated` only, 28000 without login) and only touch rows with `recipient_id = auth.uid()`,
  `read_at is null` and the same visibility as the list (follow, or a post on a public board `free`/`welcome`/`question`),
  so a notification that is not shown is never marked read; another member's or unknown id returns `false` (no existence
  leak) and read rows can never be set back
  to unread. `notification_list()` is dropped and recreated with one extra column `read_at` (same filter/order/limit 30,
  same grants). The table stays closed (RLS, no policies, no direct grants, no Realtime).
- **Unchanged.** STEP 44/45 triggers, constraints and unique indexes; unlike/unfollow still deletes the notification
  (read or not) and a new like/follow creates one new unread notification. The anonymous board is not referenced; the
  unread count uses the same public-board filter as the list.
- **Verified.** Static tests (`scripts/notifications-step46.test.mjs`, updated STEP 44/45 and `public-discovery` tests),
  the SQL on local PGlite (existing rows preserved and unread, other users' ids/rows untouched, mark-all scoped to the
  caller, hidden-board rows excluded from count/list, no-login 28000, `anon` 42501, direct table access denied,
  re-apply refused, STEP 45 prerequisite gate, Part C rollback and re-apply), `tsc`, ESLint, plus the operator-reported
  real-DB structure/permission query above. **Not verified (incomplete):** independent real-DB verification by Copilot
  (not performed), real read/mark-all flow with two approved members, click-through and the home badge in a real
  session, the PC/mobile layout, and preservation of existing rows on the real DB (0 notifications existed; only tested
  on PGlite).

## 1:1 쪽지 (STEP 47)

Approved teachers send and read 1:1 messages by nickname. Routes (shared two-column shell, menu unchanged): `/messages`
(받은 쪽지함), `/messages/sent` (보낸 쪽지함), `/messages/new` (쪽지 쓰기, optional `?to=<member id>`), `/messages/<id>` (상세,
답장). Entry points: `쪽지 보내기` on another member's public profile and a `✉` icon next to the home header bell.

- **운영자 보고 기준: 실DB SQL 적용 및 구조·권한 검증 완료.** The operator ran `scripts/sql/step47-direct-messages.sql`
  (Part 0 → A → B, Part C rollback commented) in the Supabase SQL Editor and reported: Part 0 all 8 items normal, Part A
  `Success`, Part B `protected_table=1`, `policy_count=0`, `secure_rpcs=4`, `index_count=3`, `realtime_count=0`,
  `message_count=0`. These values were reported by the operator; **Copilot did not independently verify the real DB**
  (독립 실DB 검증 미수행). Nothing in the repo executes the SQL.
- **DB-enforced rules.** New table `direct_messages` (RLS on, no policies, no `anon`/`authenticated` grants, no Realtime) and four
  `SECURITY DEFINER` RPCs (`search_path=''`, `authenticated` only): `dm_find_recipient(p_nickname)`, `dm_send(p_recipient_id,
  p_body)`, `dm_list(p_box, p_page)`, `dm_get(p_id)`. Every RPC derives the user from `auth.uid()` (no client-supplied sender or
  viewer id) and requires `profiles.verification_status = 'approved'`; `dm_send` also requires an approved recipient (unknown,
  unapproved and null recipients get the same error). Self messages are rejected (RPC + CHECK), bodies are trimmed 1–1000 code
  points (whitespace-only and control characters other than line breaks/tabs rejected, also by CHECK). Only the sender or
  recipient can open a message; another member's id and a missing id return the same `dm_not_found`. Nickname lookup is an exact
  match and returns a member only when exactly one profile has that nickname (nickname uniqueness is not confirmed from the repo).
  Flood guard: 20 messages per 10 minutes per sender.
- **Anonymous board.** Not referenced by the SQL or the UI; messages carry no post/comment/author link, and a test checks the
  anonymous-board files never mention the message objects.
- **Out of scope (STEP 48).** Notifications/unread badge, read state, blocking, reporting — see the STEP 48 section below. Also not built: deleting messages.
  Deleting a member's account deletes the messages they sent or received.
- **Verified.** Static tests (`scripts/direct-messages.test.mjs`, updated `public-discovery` link list), `tsc`, ESLint on changed
  files, `next build`, and the SQL on a local in-memory Postgres (PGlite, mocked roles/`auth.uid()`: 12 checks covering access
  control, validation, rate limit, cascade, gates, Part C). **미완료 (not verified):** real send/receive between two approved
  members (승인 회원 2명 실제 쪽지 송수신), blocking of access by a third member (타인 접근 차단 실사용 검증), PC/mobile layout in a
  browser (PC·모바일 화면), nickname uniqueness and `get_public_profiles` behaviour on the real DB, and any Copilot-run
  verification against the real DB.

## 쪽지 알림·차단·신고 (STEP 48)

Extends STEP 47 messages. SQL: `scripts/sql/step48-direct-message-safety.sql` (Part 0 read-only precheck → Part A single
transaction → Part B read-only check, Part C rollback commented out).

- **운영자 보고 기준: 실DB SQL 적용 및 주요 구조·권한 검증 완료.** The operator ran Part 0 · Part A · Part B in the Supabase
  SQL Editor. Reported: Part 0 — base objects 3, base functions 8, STEP 48 new objects/functions/columns all 0, existing
  notification constraints 2, existing message triggers 0, FOR ALL TABLES publication 0, existing messages 0; Part A — Success;
  Part B — protected_tables=4, policy_count=0, secure_rpcs=15, dm_notification_trigger=1, realtime_count=0, block_count=0,
  report_count=0, message_count=0. **Copilot did not independently verify the real DB (Copilot 독립 실DB 검증 미수행).**

- **Deploy order.** Deploy this client first, then apply the SQL. Before the SQL, the client tolerates the old responses
  (`dm_list` without `is_unread`, no `dm_id` on notifications, unread count/block/report RPC errors are shown or ignored).
  If the SQL is applied first, the previous notification page rejects the new `kind = 'message'` rows and shows an error.
- **Notification.** `notify_on_dm_insert` (AFTER INSERT on `direct_messages`) adds one `kind='message'` notification for the
  recipient (`dm_id` only — no body or preview; unique per message). Any failure inside the trigger is swallowed with a WARNING so
  the message is still sent. Existing `notification_list/unread_count/mark_read/mark_all_read` are reused (`notification_list`
  gets a trailing `dm_id` column). The notification links to `/messages/<id>`; access is re-checked by `dm_get`.
- **Read state.** `direct_messages.read_at`; `dm_mark_read(p_id)` only changes the caller's own received, unread message (and its
  notification); `dm_unread_count()` is computed server-side; `dm_list` adds `is_unread` (inbox only). Senders cannot see or
  change read state. The inbox shows `새 쪽지`, the inbox tab shows the unread count.
- **Block (messages only).** `direct_message_blocks` (private table). `dm_block/dm_unblock/dm_block_list/dm_is_blocked`;
  self-block rejected, duplicate block is a no-op, max 200 blocks. **Blocking is bidirectional for new messages:** if A blocks B,
  both A→B and B→A are rejected. `dm_send` and `dm_find_recipient` treat a blocked pair exactly like an unknown recipient
  (`dm_recipient_invalid`), so blocking is not revealed. Existing messages are kept. Not extended to posts, comments or follows.
  UI: block/unblock on the message detail (reply is hidden for a blocked member), list at `/messages/blocked`.
- **Concurrency.** `dm_send` and `dm_block` take transaction-level advisory locks (sender/blocker lock first, then a shared
  pair lock `dm_pair:<least>:<greatest>` last, so no lock-order deadlock). A send that obtains the pair lock after a block
  commits sees the block; a message committed before the block is treated as earlier. Assumes READ COMMITTED (Supabase default).
  The 20 messages / 10 minutes limit is unchanged.
- **Report.** `direct_message_reports` (private table, RLS on, no policy, no grants, not in Realtime). `dm_report(p_message_id,
  p_reason, p_detail)`: **only the message's recipient can report its sender** (the sender, third parties and missing ids all
  get `dm_not_found`; the report form is shown on received messages only); reasons spam / harassment /
  inappropriate / privacy / other (other needs a description ≤ 500 chars); one report per member per message; 10 reports/hour.
  A snapshot of the body is stored so a report survives message/account deletion (FKs `on delete set null`). No RPC lets
  members read reports, and no operator access to `direct_messages` is granted (and none must be added later): a later operator
  RPC (STEP 57–59) should read only `direct_message_reports`. The operator screen is not built.
- **Compatibility with STEP 45/46.** Part A gates on the real baseline: `notifications_kind_check` must still allow
  comment/answer/like/follow, `notification_list()` must match the STEP 46 8-column return, and the unread/mark RPC types and
  grants must match. Only `message` is added to the kind check; existing constraints/indexes are untouched; `notification_list()`
  is dropped and recreated with a trailing `dm_id` column (same grants). Apply order: client deploy → Part 0 → Part A → Part B.
- **Verified locally.** Static tests (`scripts/direct-message-safety.test.mjs`, updated `direct-messages.test.mjs`), `tsc`, ESLint,
  `next build`, and the SQL on local PGlite (9 groups on top of the real STEP 44–47 SQL: existing notification constraints,
  RPC types/grants, bidirectional block and search, recipient-only report, notification without body and trigger failure,
  read ownership, 20/10-min limit, Part C rollback and re-apply with existing data preserved). PGlite uses one connection, so
  true concurrent block-vs-send is **not** verified (only lock SQL validity and sequential interleavings).
- **미완료 / 미검증 (not verified).** Copilot's independent real-DB verification; real send/receive, notification, read, block
  and report flow between 2–3 approved accounts; true parallel-connection concurrency (block vs send); PC/mobile browser
  checks; nickname uniqueness and `get_public_profiles` on the real DB.
- **정책 결정 필요.** (1) Report snapshot retention period and automatic deletion are an **open item for STEP 60** (no legal
  period assumed; snapshots survive withdrawal). (2) Blocking is bidirectional, so the blocker also cannot send; the blocked
  member is not told. (3) Only recipients can report. (4) Limits: 200 blocks, 10 reports/hour. (5) Read receipts are hidden
  from senders.

## 나의 활동 (STEP 49)

승인된 교사가 자신이 **좋아요한 공개 글**, **작성한 공개 글**, **작성한 공개 댓글**을 `/my-activity`에서 탭으로 본다.
헤더의 `♙` 아이콘이 진입점이다 (`siteMenu.ts` 미변경).

- **공개 범위.** 자유·새내기·질문 게시판(`PROFILE_BOARD_TYPES`)만 노출한다. 익명게시판(`anon_private`)의 글·댓글·좋아요·
  작성자 매핑은 어떤 목록에도 연결하지 않는다. 좋아요를 취소했거나 삭제·숨김 처리된 글은 나오지 않는다.
- **목록.** 10건 단위 페이지네이션, 로딩·빈 상태·오류 상태, 게시글 링크(`boardPostHref`). 좋아요한 글은
  **`post_likes.created_at DESC, post_id DESC`**(좋아요 누른 시각, NULL은 맨 뒤, 목록에 "좋아요 날짜" 표시), 작성한 글·댓글은 작성 시각 최신순이다.
- **재사용 구조 (STEP 51).** 조회 로직은 `src/lib/myActivity.ts`, UI는 `src/components/ActivityList.tsx`로 분리했고
  `userId`를 받으므로 공개 프로필에서 글·댓글 탭을 그대로 쓸 수 있다. 좋아요 목록은 본인 전용이다. 프로필 재설계는 하지 않았다.
- **SQL.** `scripts/sql/step49-my-activity.sql` (Part 0/A/B/C). 읽기 전용 **SECURITY INVOKER** 함수 2개
  (`activity_liked_posts`, `activity_comments`)만 추가하며 테이블·정책·쓰기는 없다. 호출자의 기존 RLS를 그대로 따르고
  anon은 실행 불가, 롤백은 함수 drop 2개(데이터 손실 없음). 필수 컬럼 게이트에 `post_likes.created_at`(timestamptz, SELECT 권한)이 포함된다.
  **작성한 글 탭은 SQL이 필요 없다.** 클라이언트 배포 후 SQL 적용을 권장했다(적용 전에는 좋아요·댓글 탭이 오류 안내를 표시).
- **테스트.** `node --test scripts/my-activity.test.mjs` (13개), 로컬 PGlite DB 테스트(임시 하네스, 저장소 미포함),
  `tsc --noEmit`, ESLint, `npm run build` 통과.
- **실DB 적용 상태.** **운영자 보고 기준: STEP 49 실DB SQL 적용 및 주요 구조·권한 검증 완료.** (Part A: Success. Part B: functions=2,
  definer_functions=0, anon_exec=0, auth_exec=2, liked_at_returned=1, secure_configuration=2.) **Copilot의 독립 실DB 검증은 미수행**이다.
- **운영자 확인 사항(보고 기준).** `post_likes.created_at` 존재, SELECT 정책 `"Authenticated users can read post likes"` `USING (true)`,
  INSERT·DELETE는 `user_id = auth.uid()`만 허용. Copilot이 독립 확인한 것은 아니다.
- **미완료 / 미검증.** Copilot 독립 실DB 검증, 승인 회원 실사용, PC·모바일 브라우저, 실DB RLS 동작과 인덱스 성능,
  `post_likes` FK, `get_public_profiles` 실DB 동작, 닉네임 유일성.
- **`post_likes` SELECT 정책: 이번 STEP에서 변경하지 않았다 (`USING (true)` 유지).** 로그인 회원이면 직접 API로 타 회원의 좋아요
  (누가 어떤 글을 언제 눌렀는지)를 조회할 수 있는 기존 상태 그대로다. 본인 전용(`user_id = auth.uid()`)으로 바꾸면 영향받는 기능:
  (1) `PostLikeButton`의 글별 좋아요 **총 개수**(본인 1건만 보여 0/1이 됨, 게시판·피드·팔로잉 피드 전부), (2) `/feed`의
  `countPostRows(supabase, "post_likes", …)` 좋아요 수·인기 정렬, (3) `verify-*-live.mjs` 등 일반 계정으로 좋아요 수를 세는 라이브 검증 스크립트.
  영향받지 않는 것: 좋아요 등록·취소(INSERT/DELETE 정책 그대로, `PostLikeButton`은 `returning`을 쓰지 않음), 좋아요 알림 트리거
  (`notify_on_like_insert/delete`는 SECURITY DEFINER), 내 좋아요 여부 조회, STEP 49 좋아요 목록(본인 행만 읽음), 익명게시판(`post_likes` 미사용).
  **안전한 변경 방안(향후, 별도 STEP).** ① SECURITY DEFINER RPC(예: `post_like_counts(post_ids uuid[])`, search_path 고정, 공개 게시판 글만,
  개수만 반환, 최대 id 수 제한)를 먼저 추가하고 ② 클라이언트(`PostLikeButton`·`countPostRows("post_likes")`)를 RPC로 교체·배포한 뒤
  ③ 마지막에 SELECT 정책을 `user_id = auth.uid()`로 교체한다(롤백 SQL 병기, 순서가 바뀌면 개수가 일시적으로 틀어짐).
- **STEP 50 과제.** 좋아요 집계 RPC와 회원별 좋아요 기록 보호(`post_likes` SELECT 본인 전용화)를 **함께** 개선한다. 기존 좋아요 수
  (`PostLikeButton`)와 `/feed` 인기 정렬(`popularityScore`)이 깨지지 않도록, 위 순서(RPC 추가 → 클라이언트 교체·배포 → 정책 교체)를 지킨다.
- **정책 결정 필요.** 좋아요 개수를 계속 공개할지(개수만 공개·누가는 비공개 권장), `post_likes` 본인 전용 전환 시점.

## 피드 정비 및 좋아요 개인정보 보호 (STEP 50)

**상태.** 운영자가 Supabase SQL Editor에서 Part A~D를 적용했다(아래 "운영자 보고 기준" 참고). Copilot은 실DB에 SQL을 실행하지 않았다.

- **목표.** 좋아요 *총개수*는 승인 교사에게 계속 공개하고, *누가 좋아했는지*(`post_likes` 행)는 본인만 읽게 한다.
- **신규 RPC `post_like_counts(p_post_ids uuid[])`** → `(post_id, like_count)`. SECURITY DEFINER·`search_path` 고정·`auth.uid()` + 승인 교사 검사,
  id 1~100개(NULL 원소·빈 배열·초과는 `22023`), 공개 게시판(free/welcome/question) 글만 반환(그 밖·없는 글은 행 없음 → 클라이언트 0 처리),
  좋아요 누른 회원 id·시각은 반환하지 않음, `authenticated`만 EXECUTE.
- **posts 열람 규칙 게이트(Part 0-9 / Part A).** DEFINER는 posts RLS를 우회하는데 저장소에는 posts SELECT 정책 정의와 삭제·숨김·초안 컬럼이 없다
  (삭제는 실제 DELETE, 앱은 `board_type`만 거름). 그래서 Part A는 posts에 상태 컬럼이 있거나, RESTRICTIVE SELECT 정책이 있거나,
  authenticated에 무조건 허용되는 SELECT 정책이 없으면 **중단**한다(함수 미생성). 중단되면 Part 0-9로 정책을 확인해 RPC 조건을 열람 규칙과 맞춘 뒤 진행한다.
- **클라이언트 변경(`src/lib/postLikes.ts` 신규).** `PostLikeButton`의 총개수와 `/feed` 인기 탭의 좋아요 집계가 RPC를 쓴다(100개씩 묶음, 오류는 0으로 숨기지 않음).
  `countPostRows`는 `comments` 전용으로 좁혔다. 내 좋아요 여부 조회·좋아요 INSERT·DELETE·알림·STEP 49 목록은 그대로다.
- **피드 점검(변경 없음).** 통합피드(`/feed`: 전체=free+question, 구독=free+welcome+question, 인기=free 최근 7일 최대 200개 후보)와 `/feed/following`은
  기존 공개 게시판 allowlist·10개 단위 `range` 페이지네이션·`created_at desc, id desc` 정렬을 그대로 쓰며, 익명게시판 데이터를 읽지 않는다.
- **SQL: `scripts/sql/step50-feed-like-privacy.sql` (실행 순서 엄수).**
  1. Part 0 사전 점검 → 2. **Part A** RPC 추가 → 3. Part B 검증 → 4. **클라이언트 배포·검증** → 5. **Part C** `post_likes` SELECT 정책을 `user_id = auth.uid()`로 교체
  (기존 정책 `"Authenticated users can read post likes"` 삭제, 다른 SELECT/ALL 정책이 남아 있으면 중단) → 6. Part D 검증 → Part E 롤백(주석, 정책 복원 → RPC 삭제 순).
- **호환성 위험.** Part C를 클라이언트 배포보다 먼저 하면 구버전 클라이언트(직접 count)가 본인 행만 세어 좋아요 수·인기 정렬이 틀어진다(열린 구버전 탭은 새로고침 필요).
  새 클라이언트를 Part A보다 먼저 배포하면 좋아요 수 조회가 오류가 된다. 비승인 로그인 회원은 RPC가 거부되어 좋아요 수가 보이지 않는다(게시판은 승인 교사 전용).
- **라이브 검증 스크립트 갱신.** `verify-question-board-live`·`verify-welcome-board-social-live`의 좋아요 총개수 단언은 `post_like_counts` RPC로, 글 삭제 후 잔여 확인
  (`verify-question-classification-live`·`verify-welcome-board-social-browser` 포함)은 A/B 각자의 본인 행(`user_id` 필터) 합산으로 바꿨다. 내 좋아요 여부 검증은 기존 본인 행 SELECT 그대로다.
  Realtime 게시 여부·`post_likes(post_id)` 인덱스(개수 집계 성능)는 운영자가 Part 0에서 확인한다.
- **PostLikeButton 수정.** 내 좋아요 조회와 총개수 RPC를 분리(`Promise.allSettled`)해 RPC 실패 시 "미좋아요"로 오인하던 문제(INSERT 409/23505)를 고쳤다.
  내 좋아요 여부 확인 전에는 클릭 불가, 중복 클릭은 `useRef`로 즉시 차단, INSERT 23505는 "이미 좋아요"로 처리, 오류 메시지는 `message`에서 직접 읽는다.
- **테스트.** `scripts/feed-like-privacy.test.mjs`(정적), `public-discovery.test.mjs`(RPC 모킹으로 갱신, 홈 링크 기대값에 STEP 49의 `/my-activity` 반영), 임시 PGlite 로컬 DB 18개 점검(통과 후 삭제).
- **운영자 보고 기준: STEP 50 Part A~D 실DB SQL 적용 및 구조 검증 완료.**
  - Part B: functions=1, definer_functions=1, anon_exec=0, auth_exec=1, search_path_fixed=1, returns_counts_only=1.
  - Part C 적용 전 승인 테스트 계정으로 좋아요·취소·인기순·나의 활동 브라우저 검증 통과(운영자 보고).
  - Part C(`post_likes` SELECT 본인 전용) 적용 성공, Part D: rls_enabled=1, select_policies=1, own_row_select=1, open_select=0, insert_policies=1, delete_policies=1, realtime_count=0.
- **Copilot의 독립 실DB 검증은 수행하지 않았다.**
- **미검증(미완료).** Part C 적용 후 브라우저 재검증, 승인 회원 2명 간 실제 RLS 접근 테스트(타인 좋아요 행 비노출), 진짜 병렬 연결, PC·모바일 브라우저, 인덱스 성능,
  수정한 라이브 검증 스크립트의 실DB 실행, 알림 흐름 재확인.

## 회원 프로필 완성 (STEP 51)

**상태.** 코드와 SQL 작성·로컬 검증까지 완료. 운영자 보고 기준: `scripts/sql/step51-profile.sql` Part A 적용 성공 및 Part B 구조·권한 점검 통과(Copilot 독립 실DB 검증은 미수행). 이 파일은 적용 후 수정·재실행하지 않으며, 후속 기능은 순차 마이그레이션(아래 STEP 51-2)으로 추가한다. 커밋·push·배포는 하지 않았다.

- **기존 구현 재사용.** `profile-setup`(닉네임·학교급·교과, `profiles` 직접 UPDATE), `ProfileClient`(`get_public_profiles`·게시글·팔로우 수·쪽지/구독 버튼),
  STEP 49 `ActivityList`/`activity_comments`(공개 댓글 목록), 구독 목록(`ConnectionsClient`)은 그대로다. 프로필 사진·관심 교과·한 줄 자기소개·상태 메시지 기능은 저장소에 **없어서** 제거할 것도 없었다.
- **닉네임 정책(DB 강제).** `profiles`는 바꾸지 않고 `BEFORE UPDATE OF nickname` 트리거 `profiles_nickname_guard`, `BEFORE INSERT`(닉네임이 NULL이 아닐 때) 트리거 `profiles_nickname_insert_guard`(같은 함수), 비공개 테이블 `profile_nickname_state(user_id, last_changed_at)`로 처리한다.
  - **신규 프로필 INSERT.** 저장소에는 `profiles` INSERT 코드·가입 트리거 정의가 없고 `signUp`은 이메일·비밀번호만 보낸다(프로필 행은 라이브 DB가 만든다고 추정, 미확인). INSERT 트리거는 호출자·`auth.uid()` NULL 여부와 무관하게
    닉네임이 NULL/빈 문자열이면 "미설정"으로 허용하고, 그 외에는 앞뒤 공백 금지·2~15자(`nickname_invalid`)를 요구하며 대소문자 무시 중복은 유일 인덱스가 막는다. INSERT는 변경 시각을 기록하지 않아(최초 설정) 60일 제한에 포함되지 않는다.
    **게이트 0-9:** 닉네임을 직접 채워 `profiles`에 INSERT 하는 함수가 DB에 있으면 가입 실패 위험이 있으므로 Part A가 중단된다(fail-closed). 운영자는 Part 0-9·0-10(`auth.users` 트리거 함수 본문)으로 정의를 검토한 뒤 진행한다. 닉네임을 넣지 않는 가입 트리거는 영향이 없다.
  - 최초 설정(기존 닉네임 NULL/빈 값)은 제한 없음. 이후 변경은 마지막 변경으로부터 1440시간(= 60일) 경과 필요, 미달 시 `nickname_change_too_soon`(22023). 형식(앞뒤 공백 없음, 2~15자) 위반은 `nickname_invalid`.
  - 대소문자 무시 전체 중복 금지: `create unique index profiles_nickname_lower_key on profiles (lower(nickname))`. UPDATE의 행 잠금과 유일 인덱스가 동시 변경을 직렬화하고, 실패한 UPDATE는 변경 시각도 함께 롤백된다.
  - `auth.uid()`가 NULL인 서비스 롤·SQL Editor 작업은 규칙을 적용하지 않는다. 이전 닉네임·변경 이력은 저장하지 않으며 익명게시판과 연결되지 않는다.
  - `profile_nickname_status()`(본인 전용)가 `can_change`·`next_change_at`을 반환하고, 편집 화면이 변경 가능일을 표시한다. 회원 ID를 쓰는 게시글·댓글·구독·쪽지·인증 상태는 영향이 없다.
  - **정책 결정 사항.** (1) 기존 회원은 변경 시각 기록이 없어 **첫 변경은 즉시 허용**되고 그때부터 60일이 시작된다. (2) 최초 설정은 시각을 기록하지 않으므로 최초 설정 직후 1회 수정은 가능하다. 바꾸려면 트리거에서 최초 설정도 기록하도록 수정한다.
- **지역 보호 구조.** `profiles`의 SELECT 범위와 `get_public_profiles` 정의가 저장소에서 확인되지 않아 컬럼을 추가하지 않고 비공개 테이블 `profile_regions(user_id, region 17개 시·도 CHECK, is_public default false)`를 만들었다.
  RLS 활성화·정책 0개·anon/authenticated 권한 전부 회수, RPC 3개(`profile_region_get_mine/set/get_public`, DEFINER·`search_path` 고정·`auth.uid()` 검사)만 접근한다.
  `profile_region_get_public(p_user_id)`는 호출자·대상 모두 승인 교사이고 대상이 공개한 경우에만 `region` 1건을 반환하며, 비공개·미설정·본인·미승인·없는 회원은 구분 불가한 0행이다(여러 명 일괄 조회 없음).
  지역은 프로필 편집(본인)과 **다른 회원의 프로필 상세**(학교급·교과 옆, 없으면 항목 생략)에서만 쓰이며, 게시글·댓글·피드·검색·구독·쪽지·알림·익명게시판·등급 계산과 `get_public_profiles`는 변경하지 않았다. 지역 기반 검색·추천은 만들지 않았다.
- **프로필 화면.** 기존 목록 위에 "작성한 공개 게시글 / 작성한 공개 댓글" 구분 버튼을 추가했고 댓글은 `ActivityList(kind="comments")`를 재사용한다(익명 활동 제외). 통계·팔로우·쪽지·디자인은 유지.
  SQL 미적용 환경에서도 편집·프로필 화면이 동작하도록 닉네임 상태·지역 RPC 실패는 해당 항목만 생략한다(배포 순서: SQL 적용과 클라이언트 배포 어느 쪽이 먼저여도 오류 없음).
- **SQL 적용 순서.** Part 0(읽기 전용; 0-4 대소문자 중복 닉네임 0행 필수, 0-2·0-3·0-7로 `profiles` 컬럼·정책·`get_public_profiles` 반환 컬럼 기록) → Part A(단일 트랜잭션, 게이트 실패 시 전체 중단) → Part B(기대: protected_tables=2, policy_count=0,
  client_table_privs=0, secure_rpcs=4, trigger_count=2, unique_index=1, realtime_count=0) → 클라이언트 배포. Part C 롤백은 주석(지역·변경 시각 데이터가 삭제되므로 사전 백업).
- **구현 상태 구분.** 구현됨: 닉네임(60일·대소문자 중복·INSERT 규칙), 학교급(`school_level` middle/high), 담당 교과(`subject`), 구독, 지역 선택·공개, 공개 글/댓글 탭.
  **STEP 51 시점의 미구현 항목(프로필 사진, 관심 교과, 한 줄 자기소개)은 아래 STEP 51-2에서 구현했다**(상태 메시지 15종은 계획에서 제외). 라이브 DB의 해당 컬럼 유무는 미확인(Part 0-2).
- **테스트.** `scripts/profile-step51.test.mjs`(정적 11개), `public-discovery.test.mjs`(프로필 하니스에 지역 RPC·`useMemo` 반영), 임시 PGlite 로컬 DB 44개 점검(통과 후 삭제: 중복 게이트, 닉네임 INSERT 규칙(NULL·빈 값 허용, 공백·1자·16자 거절, 대소문자 중복 23505, 시각 미기록),
  가입 함수 게이트 0-9 중단/닉네임 없는 가입 트리거 통과, 60일 경계 59:59/정확히 60일, 실패 시 시각 미기록, 직접 접근 차단, 지역 설정·변경·삭제·공개, 비승인·타인·본인 조회, 롤백·재적용), `tsc`·ESLint·빌드(최초 구현 시).
- **미검증(미완료).** 실DB 적용 및 Copilot 독립 실DB 검증, 라이브 `profiles` 컬럼·SELECT 정책·`get_public_profiles` 실제 정의, 가입 트리거 실체와 닉네임 삽입 여부(Part 0-9·0-10), 기존 대소문자 중복 닉네임 유무, 진짜 병렬 연결 동시성(로컬은 단일 연결 순차 에뮬레이션),
  승인 회원 실사용, PC·모바일 브라우저, 팔로우 목록·회원 검색 회귀의 브라우저 확인.

## 프로필 사진·관심 교과·한 줄 자기소개 (STEP 51-2)

**상태.** 코드와 `scripts/sql/step51-2-profile-extras.sql` 작성·로컬 검증 완료. **실DB 미적용**(운영자가 Part 0 → A → B 순서로 직접 실행). 커밋·push·배포는 하지 않았다. 이미 적용한 `step51-profile.sql`은 수정하지 않았다.

- **공개 범위.** 사진·관심 교과·자기소개는 공개 프로필 정보이지만 **회원 상세 프로필(승인 교사끼리)과 본인 편집 화면에서만** 읽는다. 검색·피드·구독 목록·쪽지·알림·익명게시판·등급 계산에는 연결하지 않았고 `get_public_profiles`와 `profiles`(컬럼·정책)는 변경하지 않았다. 지역은 기존 비공개 테이블 그대로다.
- **DB 설계.** 비공개 테이블 `profile_extras(user_id, bio, interest_subjects, avatar_path, ...)`: RLS 활성화·정책 0개·클라이언트 권한 전부 회수. CHECK로 자기소개 1~80자(앞뒤 공백·제어문자 불가), 관심 교과 최대 5개·허용 16종, 사진 경로 `<본인 uid>/avatar-<32hex>.(jpg|png|webp)` 형식을 강제한다.
  RPC 6개(`profile_extras_get_mine/save/get_public`, `profile_avatar_set/clear/get_path`)는 DEFINER·`search_path` 고정·`auth.uid()` 기반이며 `authenticated`에만 EXECUTE를 준다. 저장 대상은 항상 호출자 본인이고, 공개 조회·사진 경로 조회는 호출자·대상 모두 승인 교사여야 한다(아니면 0행/NULL로 구분 불가).
- **Storage 설계.** 새 **비공개** 버킷 `profile-avatars`(2MiB, jpeg/png/webp). `storage.objects` 정책을 만들지 않으므로 클라이언트가 직접 읽기·쓰기·삭제할 수 없고, 서버 라우트 `/api/profile-avatar`(서버 전용 키)만 접근한다. 기존 `post-attachments` 버킷·STEP 42 코드는 건드리지 않았다.
- **로그인·저장 후 홈 이동.** `/auth` 는 로그인 성공 + `getUser()` 세션 확인 후, 이미 로그인된 회원은 `getUser()` 확인 후 `router.replace("/")`(이메일 인증 대기·실패는 `/auth` 유지). `/profile-setup` 저장 버튼은 프로필·자기소개/관심 교과·지역 저장이 모두 성공한 뒤에만 홈으로 이동하고, 실패 시 입력을 유지한 채 오류를 표시한다. 사진 업로드·삭제는 기존처럼 즉시 실행(이동 없음). 브라우저 실사용 확인은 미완료.
- **프로필 설정/편집 구분.** `/profile-setup` 은 로드 시점의 DB 필수 정보(닉네임 2~15자·학교급·담당 교과)가 모두 있으면 '프로필 편집'(저장 후 화면 유지 + '변경사항이 저장되었습니다.', 취소·내 프로필 보기·미저장 확인), 없으면 최초 '프로필 설정'(저장 성공 시에만 `router.replace("/")`)으로 동작한다. 사진·자기소개·관심 교과·지역은 선택 항목이다. 브라우저 실사용 확인은 미완료.
- **홈 PC 3열·한 줄 홈 복귀.** 홈 컨테이너 `max-w-[1560px]`, 좌 메뉴 240px(접힘 56px)·간격 24px·우측 예약 열(xl≥1280px, 18%, 192~240px, 콘텐츠 없음 — STEP 62 구현 예정). `/board/oneline` 상단에 `←  홈으로 돌아가기`(`href="/"`) 링크 추가. 브라우저 실사용 확인은 미완료.
- **홈 중앙 배치.** 홈(`/`)은 상단 compact 가로형 '오늘의 한 줄' 카드(`/board/oneline` 링크, 한 줄 글은 피드와 섞지 않음) → 하단 `<IntegratedFeed embedded />` 순서. 통합피드 구현은 `src/components/IntegratedFeed.tsx` 로 옮겨 홈과 `/feed`(`<IntegratedFeed />` 래퍼)가 같은 코드·조회를 공유한다. 브라우저 실사용 확인은 미완료.
- **세션 검증 오류 구분.** 라우트가 Supabase Auth(JWKS)에 연결하지 못하면(`AuthRetryableFetchError` 등) 401 대신 503 "인증 서버에 연결하지 못했습니다"를 반환하고 서버 로그에 오류 종류·상태만 남긴다(토큰 미기록). 토큰 만료·위조는 기존대로 401. 이 개발 PC의 Node `fetch` 는 `SELF_SIGNED_CERT_IN_CHAIN` 으로 Supabase TLS 검증에 실패함을 확인했다(원인은 추정: 보안 프로그램·프록시의 TLS 가로채기). 브라우저 실사용 재확인은 미완료.
  - POST: Bearer JWT 검증 → 승인 교사 게이트 → 확장자·MIME 일치 → 실제 JPEG/PNG/WebP 구조 검증과 **메타데이터(EXIF·GPS 등) 제거**, 4096px 초과 거절 → 서버가 만든 무작위 경로로 업로드(`upsert:false`) → `profile_avatar_set`. 실패하면 새 객체를 삭제한다.
  - 교체·삭제 시 지우는 파일은 **DB에 저장된 본인의 이전 경로**뿐이다(클라이언트가 보낸 URL·경로는 사용하지 않음).
  - GET `?user=<uuid>`: 승인 교사 간에만 이미지를 전달(`nosniff`, CSP sandbox, `private` 캐시). 권한 없음·사진 없음은 동일한 404.
- **정책 결정 사항.** (1) 사진 업로드·등록은 승인 교사만(저장소 남용 방지); 자기소개·관심 교과 저장은 승인 여부와 무관(`profile-setup` 접근 정책 유지); 본인 사진 삭제는 승인 여부와 무관. (2) 회원 탈퇴 시 `profile_extras` 행은 CASCADE 삭제되지만 **Storage 객체는 남으므로** 고아 파일 정리는 운영자 결정 사항이다. (3) 단기 반복 업로드 빈도 제한은 구현하지 않았다(교체 시 이전 파일을 삭제해 회원당 1개만 유지).
- **UI.** 편집 화면(`profile-setup`): 사진 업로드/변경/삭제(선택 즉시 저장, 폼 저장과 독립), 한 줄 자기소개(80자 카운터), 관심 교과 칩(복수·최대 5개). 상세 화면(`ProfileClient`): 사진(없으면 기본 아바타 SVG), 자기소개(일반 텍스트, React 이스케이프), 관심 교과 칩.
  SQL 미적용 환경에서는 RPC 실패 시 새 항목만 숨겨지므로 배포 순서와 무관하게 기존 화면이 동작한다.
- **SQL 적용 순서.** Part 0(읽기 전용; 0-1 기존 객체 0행, 0-6 버킷 조건 없는 `storage.objects` 정책 0행 필수) → Part A(단일 트랜잭션, 게이트 실패 시 중단) → Part B(기대: protected_tables=1, policy_count=0, client_table_privs=0, secure_rpcs=6, bucket_private=1, bucket_limits=1, bucket_policies=0, check_constraints=3, realtime_count=0, extras_rows=0)
  → 클라이언트 배포(`SUPABASE_SECRET_KEY` 서버 환경 변수 필요, 기존 업로드 라우트와 동일). Part C 롤백은 주석(자기소개·관심 교과·사진 경로 삭제; 버킷은 대시보드/Storage API로 파일을 비운 뒤 삭제).
- **테스트.** `scripts/profile-extras.test.mjs`(정적·단위 14개: 합성 JPEG/PNG/WebP 메타데이터 제거·잘못된 시그니처·크기 초과 거절, 경로·확장자·MIME 검사, 자기소개 정규화, 허용 교과 TS↔SQL 일치, RPC 보안 속성, 라우트·UI 안전성, 노출 범위), `public-discovery.test.mjs` 하니스에 새 모듈 모킹 반영,
  전체 정적 테스트 322 통과(0 실패), 임시 PGlite 로컬 DB 77개 점검(통과 후 삭제: 선행 미적용·버킷 조건 없는 정책·인증 상태 UPDATE 권한 게이트 중단, 직접 접근·anon EXECUTE 차단, 자기소개 80/81자·개행·허용 외·6개 초과·중복 제거, 타인 행 불변, 승인·미승인·없음 공개 조회,
  사진 경로 위조·타인 폴더·경로 이동·없는 객체·다른 버킷 거절, 교체 시 이전 경로 반환, 정리, 승인 해제 후 숨김, 닉네임·지역 회귀, Part B 기대값, 롤백·재적용), `tsc`·변경 파일 ESLint·빌드 통과.
- **미검증(미완료).** 실DB 적용 및 Copilot 독립 실DB 검증, 라이브 `storage.objects` 정책 실체와 `SUPABASE_SECRET_KEY`, 실제 업로드·표시·삭제(실제 사진 파일 포함), 이미지 구조 파서의 실제 카메라·편집기 산출 파일 호환성(합성 파일로만 검증), 진짜 병렬 연결 동시성,
  승인 회원 2명 이상의 실사용, PC·모바일 브라우저 확인. 프로젝트 전체 ESLint에는 이번 변경과 무관한 기존 오류 4건(예: `ConnectionsClient.tsx`)이 남아 있다.

## 공통 3열 레이아웃 및 작성자 사진·프로필 링크

- **레이아웃.** `SiteShell`(비 inline)이 홈과 같은 1560px 프레임을 제공한다: 좌측 메뉴 240px(접힘 56px) / 중앙 가변 / 우측 예약 열(xl 이상, 내용 없음). 각 라우트 `layout.tsx`가 `SiteShell`을 감싸고, 페이지는 `max-w-*`·개별 마진 없이 `w-full`을 쓴다. `notifications`에 `layout.tsx`를 추가했다. 접힘 상태는 기존 sessionStorage 방식을 그대로 쓴다.
- **작성자 사진.** 게시글·댓글 테이블에 경로를 저장하지 않는다. `GET /api/profile-avatar?users=<id,…>`(최대 50)가 호출자의 JWT를 `getClaims`로 검증하고 `profile_avatar_get_path` RPC(승인 교사 양쪽 검증)를 회원별로 호출해 파일명 버전만 돌려준다(경로·URL 비노출, `private, no-store`).
  클라이언트 `authorAvatars.ts`는 30ms 배치 + 60초 메모리 캐시 + 진행 중 요청 중복 제거로 N+1을 막고, 본인이 사진을 바꾸면 `invalidateAuthorAvatar()`로 즉시 갱신한다. 버킷은 private 그대로이며 새 SQL은 없다.
- **적용 범위.** `BoardPage`(목록·상세·댓글), 통합피드, 팔로잉 피드, 나의 활동(`ActivityList`)에서 사진·닉네임이 `/profile/[id]`로 연결된다. 익명게시판·오늘의 한 줄·쪽지에는 적용하지 않는다.
- **미검증.** 실DB에서의 사진 표시, 사진 교체·삭제 후 과거 글 반영(다른 탭·회원은 최대 60초 지연), 모바일 메뉴 위치, 승인 회원 2명 이상의 실사용.

## 구독 · 승인 교사 접근 통제 · 관리자 승인 활성화 대기 (STEP 52~53, 기록 정리)

운영자 보고·로컬 결과를 구분해 적는다. **Copilot 독립 실DB 검증은 모두 미수행**이다.

- **STEP 52 (구독).** 로컬 커밋 `7c6a79e`. 실DB 적용 여부·세부 검증은 해당 커밋과 운영자 기록을 따른다(이 README에는 상세 설계를 옮기지 않았다).
- **STEP 53-2 / 53-2A.** `scripts/sql/step53-2-access-audit.sql`(읽기 전용 감사), `step53-2a-review-rpc-grant.sql`(관리자 승인 RPC `authenticated` EXECUTE 부여안). 운영자 보고 기준: 53-2A Part A·B 적용, STEP 42-3 definer-claims·authenticated-role 시험 완료(PASS=7 CHECK=5 FAIL=0 SKIP=2, OVERALL REVIEW_REQUIRED, CHECK 5건은 RPC 정의와 대조해 예상 사유 일치). Copilot 독립 실DB 검증은 미수행. `REVIEW_ACTIONS_ENABLED=false`(`src/app/admin/verifications/page.tsx`)는 유지한다.
- **STEP 53-3 (승인 교사 전용 접근).** `scripts/sql/step53-3-approved-access.sql`. 운영자 보고 기준: posts·comments·post_likes RESTRICTIVE RLS 5개, Storage RLS 3개, `reserve_post_attachment` 승인 검사 래퍼 **실DB 적용 및 구조 검증 완료**, 기존 게시글 21·댓글 3·좋아요 6 보존.
  승인 교사 실계정의 기존 글 조회와 pending 계정의 비노출은 운영자가 실제 홈페이지에서 확인했다. 이 파일은 적용 후 수정·재실행하지 않는다.
- **STEP 53-4·53-5 (서버 가드·안내 화면).** `src/lib/teacherAccess.ts`(`resolveTeacherAccess`: anonymous/error/approved/pending/rejected/no_request, 승인 외는 모두 fail closed), `src/lib/supabase/server.ts`, `src/components/ApprovedOnly.tsx`(홈·board·feed·messages·my-activity·notifications·profile 레이아웃),
  `/verification-status` 안내 화면, `src/proxy.ts`(세션 쿠키 갱신 전용, 차단 없음). 비로그인→`/auth?reason=session`, pending/rejected/신청 없음→`/verification-status`. 승인 실계정·pending 실계정 화면은 운영자가 확인했다.
  테스트 `scripts/step53-4-access.test.mjs`. **한계:** 서버 가드는 화면 보호용이며 데이터 보호는 DB RLS·RPC가 담당한다. `/api/profile-avatar` 는 승인 검사를 하지 않는다(정책 결정 필요). 개발용 `*-test` 페이지는 가드하지 않았다.
  `rejected`·신청 없음 계정의 실브라우저 동작과 무한 새로고침의 정확한 원인(서버가 세션을 못 읽는 조건)은 **미검증**이다.
- **관리자 승인 활성화 상태: 대기(BLOCKED).** 남은 일: ① 실제 로그인 JWT 차단 시험(아래 '승인 RPC 접근 점검', 일반 회원·관리자 각 1회), ② 관리자 본인 pending 신청 대상 시험(DB 트리거·화면 차단 재확인, 운영자 승인 후), ③ 동의받은 계정으로 실제 승인·반려 시험, ④ 마지막에 `REVIEW_ACTIONS_ENABLED=true` 와 이를 단언하는 정적 테스트 갱신.
  42-3은 DB 안의 역할·claim 모의이며 실제 로그인 JWT/PostgREST 시험이 아니다. 상세 절차는 각 SQL 파일 머리말을 따른다.
- **승인 RPC 접근 점검(개발 서버 전용).** `src/components/ReviewRpcProbe.tsx` + `src/lib/reviewProbe.ts`, `/admin/verifications` 하단. `npm run dev` 에서만 표시(production 미렌더링). 로그인 세션으로 존재하지 않는 UUID `00000000-…` 만 `review_teacher_request`·`record_teacher_identity_check` 에 호출하며 토큰·키 입력·출력 없음. 일반 회원은 42501 이면 PASS, 관리자는 P0002/22023 이면 PASS, 성공 반환은 STOP(중단). 테스트 `scripts/review-probe.test.mjs`. 운영자 보고 기준: 일반 회원 JWT 차단 확인, 관리자 JWT 두 RPC 접근 확인, 관리자 서류 목록·signed URL 열람 실사용 확인(Copilot 독립 검증 미수행).
- **관리자 심사 화면 개선(승인 활성화 준비, 플래그 false 유지).** `src/lib/adminReviewView.ts`(닉네임 조회·서류 삭제 가드), `/admin/verifications`·`/identity-checks`·`/documents` 에 닉네임·신청일·서류·신분 확인·심사 상태 표시, 신청 ID·회원 UUID 는 '상세 정보'로 접음. 신분 확인은 서류 열람 검토 체크 후에만 기록, 반려 시 '사유는 저장·전달되지 않음' 안내(DB 에 사유 컬럼 없음), 심사 대기·상태 불명 신청의 서류는 `실제 파일 삭제` 비활성화. 테스트 `scripts/admin-review-view.test.mjs`. 한계: 삭제 보호는 화면 수준이며 Storage 정책·`finalize_teacher_document_deletion` 은 변경하지 않았다. 닉네임은 `profiles` 읽기 권한이 없으면 '확인 불가'로 표시(RLS 미변경, 실DB 미검증).
- **STEP 54-1.** `step54-1-rich-content-audit.sql`, `step54-1-rich-content.sql` 작성·PGlite 검증까지만 완료, **실DB 미적용**. STEP 54-2(Tiptap 편집기)·STEP 55(본문 이미지)는 미구현.

## 교사 인증 필수 서류 첨부 (STEP 53 내 추가, 운영자 보고 기준 SQL Part A·B 적용 완료)

운영자 보고 기준: `step53-teacher-required-documents.sql` Part A 적용, Part B 11개 검증 통과. Copilot 독립 실DB 검증은 미수행. 저장소 원본은 안전 기본값(`confirm='NOT_CONFIRMED'`, `bucket_update='NO'`)이며 재실행하지 않는다.

- **흐름.** 프로필 닉네임 → 개인정보 수집·이용 동의(필수) → 파일 선택(PDF/JPG/PNG, 5MB) → `POST /api/teacher-documents`(Bearer + `getClaims`, 서버가 이름·MIME·매직바이트·크기 재검증, 서버 전용 키로 비공개 `teacher-documents` 버킷에 `<uid>/<requestId>/<fileId>.<ext>` 저장, `teacher_application_stage` 로 기록) → 성공 시 받은 `uploadId` 가 있어야만 '교사 인증 신청하기' 활성화 → RPC `submit_teacher_verification(p_upload_id, p_consent_version)` 가 소유·미사용·파일 존재·동의·중복 신청을 DB에서 검사한 뒤 신청 행과 `teacher_documents` 행을 한 트랜잭션에서 생성.
- **우회 차단.** 적용안은 `authenticated` 의 `teacher_verification_requests` INSERT 권한을 회수해 서류 없는 직접 REST 신청을 막는다(개발용 `/security-test` 의 신청 삽입도 거절됨). 신규 `teacher_application_uploads` 는 RLS 활성·정책 0개·클라이언트 권한 없음, stage/discard RPC 는 `service_role` 전용.
- **파일.** `src/lib/teacherDocuments.ts`, `src/app/api/teacher-documents/route.ts`, `src/app/teacher-verification/page.tsx`, `src/app/admin/verifications/page.tsx`(서류 제출 여부 표시만), `src/app/admin/documents/page.tsx`(파일 형식 표시만), `scripts/sql/step53-teacher-required-documents.sql`, 테스트 `scripts/teacher-document-required.test.mjs`. `REVIEW_ACTIONS_ENABLED=false` 는 그대로다.
- **운영자 적용 순서(이미 적용됨, 기록용).** Part 0(읽기 전용) 결과 검토 → Part A 의 `step53_docs.confirm`(필요 시 `bucket_update`) 변경 후 한 번에 실행 → Part B 확인 → 그 다음에 코드 배포. SQL 이전에 배포하면 신청 화면이 '준비 중' 오류를 표시한다.
- **기존 pending·서류 없음 회원.** 기존 `/teacher-document-upload`(PDF 전용, `register_teacher_document`)로 계속 제출한다. 이 페이지의 '개발 테스트 단계, 실제 재직증명서 업로드 금지' 안내문은 실서류 수집과 모순되므로 **운영자 결정 필요**(이번에 수정하지 않음).
- **미검증.** Copilot 독립 실DB 검증, 실제 브라우저 업로드·신청, 승인/반려 흐름, 개인정보 동의 문구 법률 검토. 기존 `teacher_documents`·`register_teacher_document`·버킷·`storage.objects` 정책의 정의 원문은 저장소에 없어 Part 0·Part A 게이트가 직접 확인하도록 했다. PGlite 미설치로 SQL 동작은 로컬에서도 **미검증**(정적 검사만).
- **운영자 결정 필요.** 서류·동의 기록의 보유 기간, 반려·탈퇴 시 삭제 시점, 미사용 임시 업로드·탈퇴 시 Storage 객체 정리, 이미지 EXIF 보존 여부(심사 원본이라 제거하지 않음), PDF 내부 스크립트 검사 도입 여부. 관리자 승인 활성화 전에는 접수한 서류를 심사할 수 없다.

## 교사 인증 심사 기한·서류 자동 삭제 (STEP 53 내 추가, **운영자 보고 기준: 실DB SQL Part A 적용·Part B 10개 통과, 소비 완료 업로드 보정 SQL 적용·Part B PASS · 스케줄러 미설정 · 실제 자동 삭제 미수행**)

운영 정책(운영자 확정): ① 접수 후 30일 이내 심사 목표, 초과해도 자동 승인·반려·서류 삭제 없음 ② 심사 완료(approved/rejected) 서류 원본은 지체 없이 파기하되 최장 7일 이내 자동 삭제 ③ 미사용 임시 업로드는 24시간 이내 정리 ④ 삭제 실패는 기록·재처리. Copilot 독립 실DB 검증은 **미수행**, 로컬은 가짜 클라이언트·정적 검사만 수행(실DB·실Storage 동작 **미검증**).

- **자동화 구조.** SQL 은 Storage 파일을 지울 수 없으므로 `POST/GET /api/teacher-document-retention`(`src/lib/teacherRetention.ts`)이 Storage API 로 삭제하고 DB 함수로 결과를 확정한다. 서류 순서는 *Storage 삭제 → `storage.objects` 부재 확인 → `teacher_documents.deleted_at`* 이라 삭제 실패 시 DB 행이 남아 다음 실행에서 재시도된다. 만료 임시 업로드는 행 삭제와 같은 트랜잭션에서 `teacher_storage_cleanup_queue` 에 경로를 적재(`FOR UPDATE SKIP LOCKED`, 신청 제출과 경합해도 안전)하고, 기존 `teacher_application_discard` 도 같은 방식으로 경로를 적재하도록 `CREATE OR REPLACE` 한다(시그니처·권한 동일). 중복 실행은 `teacher_retention_begin`(15분 내 미종료 실행이 있으면 거절)이 막고, 이력은 `teacher_retention_runs`·`teacher_document_purge_log` 에 남는다.
- **안전장치.** pending·상태 불명 신청의 서류는 후보에서 제외된다. 기본은 건수만 보는 dry-run 이며 `?mode=execute` **와** 환경 변수 `TEACHER_DOC_RETENTION_EXECUTE=yes` 가 모두 있어야 실제 삭제한다. GET 은 `Authorization: Bearer <CRON_SECRET>`(16자 이상, timing-safe 비교), POST 는 관리자 JWT(`teacher_retention_status` RPC 가 `midhigh_admins` 확인). 새 테이블은 RLS 활성·정책 0개·클라이언트 권한 없음, 함수는 `SECURITY DEFINER`+`search_path=''`, 관리자 승인 RPC·STEP 53-3 RLS·Storage 정책·알림·익명게시판은 변경하지 않는다.
- **관리자 화면.** `/admin/verifications` 에 pending 신청의 '접수 N일째'(3·7·14일 이상 대기 강조, 30일 **초과** 빨간 표시)와 '서류 자동 삭제 상태' 패널(파기 대기·만료 임시 업로드·대기열·실패·마지막 실행, '지금 재처리')을 추가했다. 승인·반려 버튼 상태는 아래 '승인·반려 시험 운용 활성화' 항목을 따른다(현재 `REVIEW_ACTIONS_ENABLED=true`).
- **알림 연동은 보류.** `notifications` 는 `actor_id NOT NULL`·`recipient<>actor` 제약, kind 허용값 5종, `notification_list` 반환 컬럼 고정이라 관리자 리마인더(3·7·14·30일)를 넣으려면 제약·함수·UI 변경이 필요하다(기존 알림·익명 보호 영향). 이번에는 일수 배지로 대체했다. **운영자 결정 필요.**
- **스케줄러(필수·미설정).** 저장소에 `vercel.json`·GitHub Actions·cron 설정이 없고 배포 플랫폼이 확정되지 않았다. 실제 삭제 시각 = 유예 + 스케줄러 지연이므로 임시 업로드 유예를 **23시간**(`teacher_cleanup_claim_expired`)으로 두고 **1시간 이하 주기**(매시간 `GET /api/teacher-document-retention?mode=execute`)로 실행해야 24시간 이내를 충족한다(주기가 N시간이면 유예는 24−N시간). Vercel Hobby(일 1회)는 부적합하고 GitHub Actions schedule 은 지연될 수 있어 보장이 약하다. Supabase pg_cron+pg_net·Vercel Pro·모니터링되는 외부 스케줄러를 권장한다. 패널이 마지막 실행 후 90분 초과·실행 기록 없음을 경고한다. 심사 완료 서류는 일 1회 이상 실행으로 7일 이내를 충족한다(DB 에 심사 완료 시각 열이 확실치 않아 경과일은 측정하지 않음).
- **운영자 순서(Part A·B 는 적용 완료, 기록용).** `scripts/sql/step53-teacher-document-retention.sql` Part 0(0-1~0-11 실DB 확인 완료: 감사 테이블 구조·트리거·기준선·경로 공유 0행) → Part A(`step53_retention.confirm='RETENTION_REVIEWED'` 로 바꿔 BEGIN~COMMIT 한 번에) → Part B → 코드 배포 → `CRON_SECRET` 설정·dry-run 으로 대상 수 확인 → 필요 시 `TEACHER_DOC_RETENTION_EXECUTE=yes` → 스케줄러 설정. 적용 후 저장소 원본의 confirm 값은 `NOT_CONFIRMED` 로 되돌린다(현재 되돌려져 있음). **아직 남은 단계는 `CRON_SECRET`·dry-run·`TEACHER_DOC_RETENTION_EXECUTE`·스케줄러다.** 자동 파기를 가동하면 `src/lib/teacherDocuments.ts` 의 `TEACHER_DOC_RETENTION_AUTOMATION_ACTIVE` 를 `true` 로 바꿔 신청 화면의 기한 안내를 '가동 중' 문구로 전환한다.
- **감사 기록(최종 수정).** 기존 `teacher_document_deletion_logs`(`deleted_by` NOT NULL·`auth.users` FK)와 수동 삭제 RPC `finalize_teacher_document_deletion` 은 **변경하지 않고 자동 삭제가 쓰지도 않는다**(임의 관리자 UUID 없음). 자동 삭제 이력은 `teacher_document_purge_log`(`actor='system'` 고정, 대상·성공/실패·시각)에만 남는다. 신규 읽기 전용 관리자 RPC `teacher_document_deletion_sources` 가 수동(감사 테이블)/자동(purge_log 성공 건)을 구분해 돌려주고(`deleted_by` 비반환, `midhigh_admins` 전용), `/admin/documents` 가 '삭제 완료 · 수동 삭제(관리자)/자동 삭제(시스템)'으로 표시한다(RPC 미적용·오류 시 기존 표시 유지). Part A 게이트는 감사 테이블의 존재와 `document_id`·`deleted_at` 열만 확인한다.
- **동시성.** 후보 조회는 pending 서류와 다른 활성 서류·임시 업로드가 같은 `storage_path` 를 공유하는 경우를 제외하고, 서버는 Storage 삭제 직전 `teacher_document_purge_verify` 로 다시 검증해 **반환된 경로만** 삭제한다(NULL 이면 건너뜀). 잔여 위험: 검증과 삭제 사이에 심사 완료 신청이 pending 으로 수동 되돌려지는 경우는 막지 못한다(상태 전이가 단방향이라는 가정, 추정).
- **반복 실패.** 실패 이력이 있는 항목은 `30분×실패횟수`(최대 24시간) 백오프 뒤에만 후보에 나오고, 정렬은 신규 우선·마지막 실패가 오래된 순이라 뒤 항목을 막지 않는다. 한 실행은 최대 5라운드(각 `limit` 건), 같은 ID 는 한 번만 처리한다. 3회 이상 실패는 'stuck' 경고, 1시간 넘게 처리되지 않은 대기열은 `queue_stale` 경고로 표시한다.
- **알려진 한계.** `finalize_teacher_document_deletion` 원문은 저장소에 없다(0-5 로 확인된 기록 열만 읽는다). 이미 approved/rejected 인 기존 서류는 첫 execute 에서 일괄 삭제 대상이다(0-6·dry-run 으로 먼저 확인). 신청에 사용된 `teacher_application_uploads` 메타 행과 과거 고아 파일은 자동 삭제하지 않는다(0-7 읽기 전용 점검). 개인정보 처리방침 페이지는 아직 없고 신청 화면의 동의 안내(`v1`)만 있다(문구는 아래 '개인정보 동의 안내 정비' 참조, 법률 검토 **미완료**). PGlite 미설치로 SQL 동작은 정적 검사만 수행했다.
- **결함 보정(소비 완료 업로드 행, 적용 완료 — 운영자 보고).** 안전성 점검에서 `teacher_document_purge_candidates`·`_verify` 가 `consumed_at` 이 채워진 `teacher_application_uploads` 행(신규 방식 서류 자신의 메타 행)까지 '경로 공유'로 보아 심사 완료 후에도 파기 후보에서 영구 제외하는 결함을 확인했다(삭제 누락, 오삭제 아님). 두 함수의 조건을 미소비(`consumed_at is null`) 업로드로 한정했고, 이미 적용된 실DB 용으로 `scripts/sql/step53-teacher-document-retention-fix-consumed-uploads.sql`(함수 2개 `CREATE OR REPLACE`, 운영자 게이트 `step53_retention_fix.confirm='FIX_REVIEWED'`)을 별도로 만들었다. **원본 `step53-teacher-document-retention.sql` Part A 는 다시 실행하지 않는다.** 운영자가 보정 Part A 를 적용했고(Success), Copilot 이 읽기 전용 MCP 로 Part B(B-1~B-3)를 확인해 PASS(두 함수 새 조건 반영, `SECURITY DEFINER`·`search_path=''`·service_role 전용 권한 유지, 심사 미완료 후보 0건, 실행 이력 3테이블 0건)였다. 게이트는 `NOT_CONFIRMED` 로 복원된 상태다. 자동 삭제 **실행·스케줄러는 여전히 미가동**이다.
- **관리자 닉네임 '확인 불가' 수정(운영자 보고 기준: 실DB SQL 적용·실제 화면 정상 확인).** 원인: 화면이 `profiles` 를 브라우저 JWT 로 직접 SELECT 하고 오류·0행을 모두 '확인 불가'로 처리한다. 컬럼명(`id`, `nickname`)은 `get_public_profiles` 와 같아 문제가 아니며, 승인 전 신청자의 `profiles` 행이 RLS 로 관리자에게 보이지 않는 것이 가장 유력하다(**추정**, 실DB 정책은 `scripts/sql/step53-admin-applicant-nicknames.sql` Part 0-2 로 확인). RLS 는 완화하지 않고 관리자 전용 읽기 전용 RPC `admin_applicant_nicknames(uuid[])`(신청·서류가 있는 회원의 id·닉네임만, 비관리자 42501, anon 불가)를 추가했고, `fetchApplicantNicknames` 가 RPC → (못 받은 ID 만) 직접 조회 순으로 쓴다. 세 관리자 화면이 같은 함수를 쓰므로 같은 닉네임이 표시되며 요청하지 않은 ID 는 무시한다. **SQL 을 적용해야 화면이 고쳐진다(적용 완료, 운영자 보고).** 적용 순서(기록용): Part 0 → Part A(`step53_nick.confirm='NICKNAMES_REVIEWED'` 로 바꿔 한 번에, 적용 후 원본은 `NOT_CONFIRMED`) → Part B. 반려 사유는 DB 에 저장·전달되지 않는 한계를 화면 확인창에 계속 안내한다(이후 '반려 사유 안내·재신청' 항목에서 해소). Copilot 독립 실DB 검증 **미수행**(읽기 전용 MCP 메타데이터 확인 제외).
- **승인·반려 시험 운용 활성화.** 운영자 지시로 `src/app/admin/verifications/page.tsx` 의 `REVIEW_ACTIONS_ENABLED` 를 `true` 로 전환했다(시험 계정 실사용 시험용 임시 활성화). 본인 신청 차단(UI `isOwn`·DB 트리거), 승인 전 신분 확인 기록 필수(`canApprove` 의 `checked`), 처리 중 중복 클릭 차단(`processing`·`reviewLock`), 최종 권한 판정(DB RPC 관리자 검사)은 그대로다. Copilot 은 승인·반려 RPC 를 호출하지 않았고 실제 클릭은 운영자가 수행한다. 시험 종료 후 운영 정책에 따라 `false` 로 되돌릴지 운영자가 결정한다. 실사용 시험은 **미완료**.
- **파일.** `scripts/sql/step53-teacher-document-retention.sql`, `src/lib/teacherRetention.ts`, `src/app/api/teacher-document-retention/route.ts`, `src/components/RetentionStatusPanel.tsx`, `src/lib/adminReviewView.ts`(`reviewAge`), `src/app/admin/verifications/page.tsx`, `src/app/admin/documents/page.tsx`(삭제 출처 표시), `src/app/api/teacher-documents/route.ts`(stage 실패 후 삭제 실패 시 대기열 적재), 테스트 `scripts/teacher-document-retention.test.mjs`.

## 교사 인증 반려 사유 안내·재신청 (STEP 53 내 추가, **운영자 보고 기준: 실DB SQL Part A 적용·Part B 전체 통과, 실브라우저 신청·승인·반려·재신청 동작 확인** · Copilot 독립 실DB 검증은 읽기 전용 MCP 메타데이터 확인 범위만 수행)

- **반려 시 DB 상태(코드 근거 범위).** `review_teacher_request(uuid, 'approved'|'rejected')` 는 사유 인자가 없고 `teacher_verification_requests.status` 를 바꾼다(`step42-2` 주석). 반려 시 `profiles.verification_status` 도 함께 변경된다(운영자 실DB Part 0-7 확인: 승인·반려 모두 `requests.status` 와 `profiles.verification_status` 를 변경, 승인에는 신분 확인 기록 필요). 서류는 반려로 삭제되지 않고 기존 보존·자동 삭제 정책(최장 7일, 실행 비활성)을 따른다.
- **변경 전 한계.** `submit_teacher_verification`·`teacher_application_stage`·서류 업로드 API 가 회원에게 신청 행이 하나라도 있으면 거절해 **반려 회원은 재신청할 수 없었고** 사유도 저장되지 않았다.
- **구현(운영자 결정: 사전 정의 사유 코드 + 반려 이력 보존 + 새 신청 행).**
  - 사유: 비공개 테이블 `teacher_rejection_reasons`(RLS 켬·정책 0·직접 권한 0, 코드 5종 CHECK, 자유 입력 없음) + 관리자 RPC `admin_set_rejection_reason`/`admin_rejection_reasons` + 본인 RPC `my_rejection_reason()`(본인 **최신** 신청이 반려일 때만). 신청자 본인·관리자만 열람 가능. `review_teacher_request` 는 변경하지 않고 반려 확정 **뒤에** 사유를 별도 RPC 로 기록하며, 기록 실패 시 반려는 유지하고 관리자에게 재저장을 안내한다(반려 카드의 '사유 저장'으로 사후 기록도 가능).
  - 재신청: stage/submit 의 거절 조건을 `status is distinct from 'rejected'`(심사 대기·승인 등 반려가 아닌 신청이 있을 때만 거절)로 좁혔다. 반려 행은 삭제·수정하지 않고 새 신청은 새 `request_id` 행으로 추가되며 서류 경로(`user/request/file`)가 겹치지 않는다. 승인 회원 거절·서류 존재·소유·동의 검증·직접 INSERT 차단·본인 심사 차단은 그대로다.
  - 클라이언트: `teacherAccess`·`/teacher-verification`·업로드 API 는 가장 최근 신청(`created_at desc limit 1`) 기준으로 판정하고 반려일 때만 업로드·재신청을 허용한다. `/verification-status` 와 `/teacher-verification` 은 반려 사유(또는 '기록 없음/불러오기 실패')와 재신청 안내를 보여준다. 관리자 화면은 반려 시 사유 선택을 요구한다(확인창 문구 변경).
- **적용 순서(운영자).** `scripts/sql/step53-rejection-reapply.sql` Part 0(0-2 의 `blocks_reapply=true`·0-2b 전부 true, 0-4 `other_status=0`·`multi_row_users=0`, 0-5 두 값 true) → Part A(`step53_reapply.confirm='REJECTION_REAPPLY_REVIEWED'` 로 바꿔 BEGIN~COMMIT 한 번에, 적용 후 원본은 `NOT_CONFIRMED`) → Part B(boolean 전부 true, 건수가 Part 0-4 와 같음) → 코드 배포. **실DB Part 0 에서 `teacher_verification_user_unique`(user_id 단독 UNIQUE)가 재신청을 막는 것이 확인되었다.** Part A 는 이 인덱스가 예상 정의 그대로이고 제약·FK 와 무관할 때만 같은 트랜잭션에서 부분 UNIQUE `teacher_verification_user_active_unique (user_id) WHERE status IN ('pending','approved')` 를 먼저 만든 뒤 옛 인덱스를 제거한다(회원당 pending/approved 합산 1건, rejected 이력은 여러 건). 신청·회원 행은 수정하지 않고, 적용 전후 지문(md5) 비교가 다르면 전체 롤백한다. 재신청은 프로필·최신 신청이 모두 `rejected` 일 때만 허용하고(`reapply_not_allowed`), 동시 재신청은 advisory lock 과 부분 UNIQUE(23505)가 차단한다. **롤백 주의:** 재신청 이력이 생긴 뒤에는 옛 단독 UNIQUE 를 복원할 수 없다(Part C 방어 블록이 중단). 코드는 SQL 적용 전에도 안전하게 동작한다(재신청 시 RPC 가 기존처럼 `request_exists` 거절, 사유 RPC 없음은 '불러오기 실패'로 표시). 단 **신청 행이 둘 이상이면 SQL 적용 전 구버전 서버 코드의 `maybeSingle` 은 오류**가 되므로 코드와 SQL 을 함께 적용한다.
- **실사용 시험(운영자 통제·동의 계정 2개 권장).** ① 시험 전 기준선: 전체 `requests_total`·`pending`·`approved` 건수와 시험 계정의 신청 행 수 기록 ② 계정 A pending 신청 → 관리자가 사유 선택 후 반려 → 신청자 `/verification-status` 에 사유·'서류 다시 제출하고 재신청' 표시 확인(타 회원·비관리자는 사유 RPC 가 본인 것만 반환) ③ 계정 A 로 서류 재업로드·동의 후 재신청 → 새 pending 행 생성·이전 반려 행 보존 확인 ④ 이 시험 외 다른 pending 신청·회원 상태가 기준선과 같은지 Part B-3 형식 쿼리로 확인. 실패(500·예상 외 상태 변경) 시 즉시 중단하고 Part C 로 롤백한다.
- **운영자 결정 필요.** 반려 사유 코드 보유 기간(신청 행 삭제 시 함께 삭제), 재신청 횟수·대기 기간 제한 여부, 반려 후 이전 서류 7일 자동 삭제와 재심사 시 이전 서류 참조 필요성.
- **미검증.** 실DB 적용·동작(RLS/권한/동시 재신청), 실제 2계정 반려→재신청, 모바일·PC 화면. 로컬은 정적 검사·mock 만 수행했다(PGlite 미설치). 파일: `scripts/sql/step53-rejection-reapply.sql`, `src/lib/teacherRejection.ts`, `src/lib/teacherAccess.ts`, `src/app/teacher-verification/page.tsx`, `src/app/verification-status/page.tsx`, `src/app/api/teacher-documents/route.ts`, `src/app/admin/verifications/page.tsx`, 테스트 `scripts/step53-reapply.test.mjs`(신규)·`step53-4-access.test.mjs`·`admin-review-view.test.mjs`(문구·mock 갱신).

## 개인정보 동의 안내 정비 (STEP 53 내 추가, 문구만 수정 · DB·SQL 변경 없음)

- **변경.** `/teacher-verification` 의 '보유 및 이용 기간: 운영 정책이 확정되면…' 문구를 확정 정책으로 교체했다: 수집 항목·이용 목적, 접수 후 30일 이내 심사 목표(초과해도 자동 반려·삭제 없음), 심사 완료 후 서류 7일 이내 파기 목표, 미사용 임시 업로드 24시간 이내 정리 목표, 동의 거부 시 불이익. 자동 파기가 비활성인 동안은 `TEACHER_DOC_RETENTION_AUTOMATION_ACTIVE=false`(`src/lib/teacherDocuments.ts`)로 '목표이며 보장되지 않는다'고 표시한다. 가동 후 운영자가 `true` 로 바꾼다.
- **동의 버전 `v1` 유지(이번에는 변경하지 않음).** 버전 값은 클라이언트 상수, `/api/teacher-documents`(`consent !== "v1"` 거절), DB `submit_teacher_verification`(`p_consent_version <> 'v1'` 거절)이 맞물려 있다. 올리려면 SQL(stage/submit 허용 값)과 서버·클라이언트를 함께 바꿔야 하며, 한쪽만 바꾸면 신청이 전부 거절된다. 전환 시 v1·v2 를 모두 허용하는 이행기 SQL 이 필요하다. 처리방침·법률 검토로 문구가 최종 확정되면 그때 한 번에 올리는 것을 권장한다(운영자 결정).
- **운영자 결정·법률 검토 필요(미완료).** 개인정보 처리방침 페이지는 `src` 에 없다. 서류 외 신청 이력·동의 기록·반려 사유의 보유 기간, 회원 탈퇴 시 처리, 처리 위탁·국외 이전 고지(Supabase 등 사용 인프라), 동의 철회·열람·삭제 요구 절차, 개인정보 보호책임자·문의처, 심사에 불필요한 정보(주민등록번호 등) 제출 시 처리, 법령상 보존 의무와 7일 파기 목표의 충돌 여부는 법률 검토 없이 확정하지 않았다.

## 개인정보 처리방침 초안 (STEP 53 내 추가, **법률 검토 전 초안 · 아직 게시·링크하지 않음**)

- **파일.** `src/app/privacy/page.tsx`(정적 서버 컴포넌트, 비로그인 접근 가능, `robots: noindex`, DB·Supabase 접근 없음), 테스트 `scripts/teacher-document-required.test.mjs` 의 처리방침 항목. 기존 화면·메뉴·`proxy.ts` 매처는 바꾸지 않았다(`/privacy` 는 보호 경로가 아님).
- **근거.** 수집 항목은 DB 열 구조(메타데이터)와 코드(`/auth`·`/profile-setup`·교사 인증·게시판·쪽지)에서 확인된 것만 적었다. 서비스 코드에 분석·광고 도구는 없고, 계정 탈퇴 기능은 없다(비밀번호 재설정은 `/auth` 에서 메일로 가능, 아래 '통합 마무리' 참조). 코드·DB 로 알 수 없거나 정책이 미정인 항목은 `[운영자 확인 필요]` 로 표시했다.
- **게시 전 필수.** 모든 `[운영자 확인 필요]` 해소, 법률 검토, 초안 배너·`noindex` 제거, 시행일 기재, 신청 화면 동의 안내·홈 하단에서 링크 연결, 문구가 동의 안내와 달라지면 동의 버전 재검토(`v1` 은 이번에 변경하지 않음). `TEACHER_DOC_RETENTION_AUTOMATION_ACTIVE` 를 바꾸면 이 페이지의 파기 문구도 함께 전환된다.

## STEP 53 통합 마무리 (자동 삭제 시험 도구·`pending_docs_deleted` 조사·비밀번호 재설정)

**수행한 것(코드·로컬 테스트·읽기 전용 MCP)과 준비만 한 것을 구분한다. 실DB 변경·Storage 삭제·CRON·환경 변수 설정·배포·commit·push 는 하지 않았다.**

- **`pending_docs_deleted=1` 조사(읽기 전용 MCP, 개인정보·서류 내용·Storage 원본 미열람).** 이 수치는 '현재 상태가 pending 인 신청에 속한 `deleted_at` 있는 서류 수'로, 삭제 시점이 아닌 **현재 신청 상태** 기준 스냅샷이다. 해당 1건은 **관리자 본인 계정 신청**의 서류이며, `teacher_document_deletion_logs` 에 관리자 수동 삭제(`finalize_teacher_document_deletion`) 1건으로 기록되어 있다(`request_id`·시각 일치). 자동 삭제 이력(`teacher_retention_runs`·`teacher_storage_cleanup_queue`·`teacher_document_purge_log`)은 전부 0건이므로 **자동 삭제는 아니다.** 같은 신청에 본인 승인 감사 기록이 삭제보다 먼저 있고, 현재는 신청 `pending`·프로필 `approved` 로 불일치한다. `review_teacher_request` 에는 pending 으로 되돌리는 코드가 없어 SQL Editor 등 RPC 밖의 변경으로 **추정**한다(상태 변경 이력 테이블이 없어 **확정 불가**). 삭제 당시 신청 상태도 기록이 없어 **확정 불가**다. 판정: 정상 pending 서류가 자동 삭제로 잘못 삭제된 증거는 없으나, 삭제 시점 상태·pending 복귀 경위가 불명이라 **안전하다고 단정하지 않는다**(운영자 확인 필요). 이 신청의 현재 활성 서류는 pending 이라 자동 삭제로부터 보호된다. 수동 삭제 RPC 는 서류 상태를 검사하지 않으므로 수동 경로의 보호는 UI 가드에 의존한다.
- **dry-run·실행 비교 도구(구현).** `GET/POST /api/teacher-document-retention` 의 dry-run 응답에 `candidates`(파기 후보 서류 ID 목록, 경로·회원 정보 없음)를 추가했고, 실행 응답에 `documents.purged/failed/skipped`(서류 ID 목록)를 추가했다. 선택 파라미터 `documentId=<소문자 UUID>` 로 **지정한 서류 1건만** 처리한다(임시 업로드 정리·대기열 처리는 건너뜀, 후보이면서 `verify` 를 통과할 때만 삭제, 형식 오류는 400 이며 전체 실행으로 넘어가지 않는다). 인증(CRON_SECRET/관리자 JWT), dry-run 기본값, `TEACHER_DOC_RETENTION_EXECUTE` 잠금은 변경하지 않았다. 범위 지정 실행도 실행 이력(`teacher_retention_begin`)을 남기므로 관리자 패널 '마지막 실행' 경고를 일시적으로 가릴 수 있다.
- **실삭제 시험 절차(운영자 승인 후에만, 시험 서류만).** ① 동의한 시험 계정이 신청 → 관리자가 승인 또는 반려 ② 환경 변수 `CRON_SECRET`(16자 이상)·`TEACHER_DOC_RETENTION_EXECUTE=yes` 설정 후 코드 배포 ③ dry-run(`mode` 생략)으로 `candidates` 에 시험 서류 ID 가 있는지 확인(기존 approved/rejected 서류 2건도 후보에 보일 수 있음) ④ `?mode=execute&documentId=<시험 서류 ID>` 한 건만 실행 ⑤ 응답 `documents.purged` 가 dry-run `candidates` 의 해당 ID 와 일치하는지 비교 ⑥ 읽기 전용으로 `deleted_at`·`teacher_document_purge_log` 1건·Storage 객체 부재·다른 pending 서류 불변 확인. 시험 전에는 기존 회원 서류를 삭제하지 않는다.
- **스케줄러·환경 변수 절차(준비만, 미설정).** 1시간 이하 주기 호출 방법과 예시 파일은 아래 'STEP 53 최종 마무리 — 진행 현황'에 정리했다. 가동 후 `TEACHER_DOC_RETENTION_AUTOMATION_ACTIVE` 를 `true` 로 전환한다.
- **비밀번호 재설정(구현).** `/auth` 에 '비밀번호를 잊으셨나요?'(재설정 메일 요청)를 추가하고, 메일 링크가 오는 `/auth/reset`(새 비밀번호 설정, 8자 이상)을 신설했다. 가입 여부가 드러나지 않도록 요청 한도 초과(429) 외에는 같은 안내를 보인다. DB·RLS 변경 없음, Supabase Auth 기능만 사용한다. **운영자 설정 필요(미검증):** Supabase Auth 의 Redirect URLs 에 `<배포 도메인>/auth/reset` 허용, 재설정 메일 템플릿·발송 한도 확인. 실제 메일 수신·링크 동작은 **미검증**이다.
- **회원 탈퇴(미구현, 구현하지 않음).** 안전한 최소 구현이 불가능해 구현하지 않았다. 계정 삭제는 `auth.users` 삭제와 연쇄되는 FK, 쪽지·신고 증거 보존, 익명게시판 `anon_private` 데이터, 교사 서류·신청 이력 처리 정책과 법률 검토가 선행되어야 하며 DB 변경이 필요하다. 처리방침 초안에는 `[운영자 확인 필요]` 로 남겨 두었다.
- **관리자 시험 신청 상태 정리(운영자 보고 기준 `scripts/sql/step53-admin-test-request-align.sql` 실행 완료, Copilot 읽기 전용 MCP 확인 PASS).** 관리자 본인 시험 신청 `<신청 ID 삭제됨>` 의 `pending` 을 프로필·과거 승인 감사 기록과 맞춰 `approved` 로 정리했다(요청 1행의 `status` 한 열만 변경, 감사 행·신분 확인 기록은 만들지 않음). MCP 로 신청·프로필이 모두 `approved` 임만 확인했고 SQL 의 다른 검증(Part B 전체)은 재확인하지 않았다. 신분 확인 기록이 없는 승인 상태는 레거시 시험 데이터로 남는다. 저장소의 게이트 값은 `NOT_CONFIRMED` 이며 재실행하지 않는다.
- **테스트.** `scripts/teacher-document-retention.test.mjs`(26건: dry-run 후보 목록, 범위 지정 실행, 후보 아닌 서류 무삭제, 형식 검증, 정리 SQL 정적 검사, 시험 단계 잠금·시험 서류 사전 확인·삭제 직후 건수 재확인), `scripts/teacher-document-required.test.mjs`(비밀번호 재설정 정적 검사 추가). 모두 가짜 클라이언트·정적 검사이며 실DB·실Storage 동작은 **미검증**이다. Copilot 의 실DB 검증은 읽기 전용 MCP 메타데이터·집계 범위만 수행했다.

## STEP 53 최종 마무리 — 진행 현황 (서류 삭제 시험 준비·스케줄러 준비·개인정보 정리)

**실제 수행한 것:** 읽기 전용 MCP 조회, 로컬 dev 서버(임시 `CRON_SECRET`, 삭제 잠금 유지)에서 **dry-run 실행**, 점검 도구·예시 파일·검증 SQL 작성, 테스트. **하지 않은 것(승인 필요):** 실DB 변경, Storage 삭제, 스케줄러·환경 변수 설정, 배포, commit·push. 실제 삭제는 한 번도 실행하지 않았다(실행 이력·파기 기록·대기열 모두 0건, 확인 시점 기준).

| 항목 | 상태 |
|---|---|
| 신청·승인·반려·재신청, 반려 사유, 서류 삭제 보정 SQL | 완료(운영자 보고 + 읽기 전용 MCP 확인), 이번에 재검사하지 않음 |
| 관리자 시험 신청 상태 정리 | 완료(신청·프로필 모두 `approved`, MCP PASS) |
| 서류 삭제 시험 도구·검증 SQL | 작성 완료, **실삭제 시험은 운영자 승인 대기** |
| 스케줄러 | **예시 파일만 준비, 미설정·미가동** |
| `/privacy` | **법률 검토 전 초안**, 사이트 어디에도 링크하지 않음, 게시 전 `[운영자 확인 필요]` 해소 필요 |
| 회원 탈퇴 | 미구현(아래 후속 작업) |
| 비밀번호 재설정 메일 실제 수신 | **미검증** |

### 삭제 대상 (읽기 전용 MCP 확인)
- 관리자 시험 신청(`<신청 ID 삭제됨>`, `approved`)의 활성 서류 1건: `<서류 ID 삭제됨>`. 같은 경로를 쓰는 다른 서류·미소비 업로드 참조가 없어 파기 후보다. 같은 신청의 다른 서류 1건은 11-02 수동 삭제로 이미 삭제됨.
- 현재 dry-run 후보는 **정확히 3건**(approved 활성 2건 + rejected 활성 1건, 관리자 시험 서류 포함)이고 pending 신청 서류는 후보에 없다. 로컬 dry-run 결과(`purgeWaiting=3`, `expiredUploads=1`)가 MCP 계산과 일치했다.
- **첫 전체 실행의 실제 파기 범위:** 위 서류 3건(Storage 파일 + `deleted_at`) + 23시간을 넘긴 미소비 임시 업로드 1건(Storage 파일 + 업로드 행). 시험 서류 외 2건은 다른 회원의 승인·반려 서류이며, 시험 서류 삭제 승인을 이 2건으로 확대하지 않는다.
- 심사 완료 시각 열이 없어 '7일 유예' 없이 첫 실행에서 바로 삭제된다(7일 이내 목표와는 충돌하지 않음).

### 환경 변수·스케줄러 준비 (값은 저장소에 쓰지 않음)
- 저장소에 배포 설정(`vercel.json`·workflow)이 없고 배포 플랫폼은 확정되지 않았다. **Vercel cron 은 Hobby 에서 하루 1회로 제한되고 매시간 식은 배포가 실패한다**(Pro 이상 필요). 그래서 설정 파일은 루트에 두지 않았다.
- 예시(적용되지 않음): `scripts/ops/vercel.cron.example.json`(매시 17분), `scripts/ops/github-actions-retention.example.yml`(`.github/workflows` 밖, GitHub schedule 은 지연될 수 있어 24시간 보장이 약함).
- 환경 변수(배포 플랫폼의 서버 환경 변수, 변경 후 재배포 필요): `CRON_SECRET`(16자 이상 무작위, 공유 금지), `TEACHER_DOC_RETENTION_EXECUTE=yes`(**마지막에** 설정), `SUPABASE_SECRET_KEY`(기존 업로드 라우트와 동일, 이미 필요). 서버 외 위치·클라이언트 번들에 두지 않는다.
- **시험 단계 서버 잠금(`TEACHER_DOC_RETENTION_ONLY_DOCUMENT_ID`).** 이 서버 환경 변수에 서류 UUID 를 지정하면 `mode=execute` 는 `documentId` 가 정확히 그 값일 때만 서버가 허용한다. 전체 실행(스케줄러 GET, 관리자 '지금 재처리')·다른 서류 ID·UUID 가 아닌 잠금값은 모두 403(`scopeLocked`)으로 거절하고(fail closed) 임시 업로드 정리·대기열 처리도 하지 않는다. 실행 직전 서버가 해당 서류가 미삭제이고, 소속 신청이 `approved` 이며, 신청자가 `midhigh_admins` 에 있는지 읽기 전용으로 다시 확인하고 하나라도 틀리면 409 로 중단한다(DB·승인 기록은 변경하지 않음). dry-run 은 잠금 중에도 허용되며 기본으로 그 서류만 본다. 잠금 변수가 없으면 기존 동작 그대로다.
- **주의:** 잠금 없이 `TEACHER_DOC_RETENTION_EXECUTE=yes` 만 설정하면 '지금 재처리'(`mode=execute` 전체 실행)가 후보 3건과 임시 업로드를 모두 삭제한다. 반드시 잠금 변수를 먼저(또는 함께) 설정한다.

### 실삭제 시험 절차 (운영자 승인 후, 위 서류 `<서류 ID 삭제됨>` 1건만)
승인 범위는 이 서류 1건이다. 타 회원 서류 2건과 임시 업로드 1건은 별도 승인 전까지 건드리지 않는다. 스케줄러는 켜지 않는다.
1. 서버 환경 변수 `CRON_SECRET` 설정·재배포(`EXECUTE`·잠금은 아직 설정하지 않음).
2. dry-run: `$env:CRON_SECRET='<값>'; $env:RETENTION_BASE_URL='https://<배포 도메인>'; node scripts/ops/retention-check.mjs dry-run --document-id <서류 ID>` → `candidates` 에 해당 ID 1건.
3. 서버 환경 변수 `TEACHER_DOC_RETENTION_ONLY_DOCUMENT_ID=<서류 ID>` 와 `TEACHER_DOC_RETENTION_EXECUTE=yes` 를 함께 설정·재배포.
4. 실행: `node scripts/ops/retention-check.mjs execute-one --document-id <서류 ID> --confirm <서류 ID>` → `verdict.ok=true`(dry-run 후보와 `purged` 일치, 다른 서류 없음)이고 `afterCheck.ok=true`(삭제 직후 같은 서버 dry-run 재조회: 대상이 후보에서 사라지고 `purgeWaiting` 정확히 1 감소, `expiredUploads` 불변). 후보가 아니거나 `--confirm` 이 다르면 도구가 실행하지 않고, 서버 잠금·사전 확인이 불합격이면 삭제하지 않는다. 종료 코드 0 이 정상이다.
5. **즉시 `TEACHER_DOC_RETENTION_EXECUTE` 를 제거(또는 `yes` 가 아닌 값)하고, 그 다음 `TEACHER_DOC_RETENTION_ONLY_DOCUMENT_ID` 를 제거해 재배포한다.** `EXECUTE` 를 먼저 끈다(잠금만 먼저 지우고 `EXECUTE=yes` 가 남으면 전체 실행이 열린다).
6. 읽기 전용 검증: `scripts/sql/step53-retention-test-verify.sql`(V-1~V-5; 기대값은 파일에 적혀 있음). 서류 행·신청·프로필은 변경되지 않고 해당 서류의 `deleted_at` 만 채워져야 한다.
7. 정상일 때만, 별도 승인으로 스케줄러를 설정하고 `src/lib/teacherDocuments.ts` 의 `TEACHER_DOC_RETENTION_AUTOMATION_ACTIVE` 를 `true` 로 바꿔 배포한다. 그 시점에 나머지 후보 2건과 임시 업로드 1건이 첫 실행에서 삭제된다.

### 안전성 검토 (이번에 변경하지 않은 기존 구현 기준)
- 중복 실행: `teacher_retention_begin` 이 실행 중이면 null → `busy`(삭제 없음). 부분 삭제: Storage 삭제 → DB 확정 순서이고 Storage `remove` 는 멱등이라 확정 실패 시 다음 실행에서 재확정된다. 실패 재시도: DB 백오프(대기열 30분×시도 횟수)와 같은 실행 내 중복 처리 방지. 로그·응답: 건수와 서류 ID 만 담고 경로·회원 정보·비밀값은 담지 않으며 서버 코드는 `console` 로 기록하지 않는다.
- 남은 한계: 한 번의 호출이 최대 5라운드×50건이라 호스팅의 함수 실행 시간 제한을 넘으면 중단될 수 있다(재실행 안전). `documentId` 범위 실행은 후보 상위 50건 안에서만 찾는다(현재 후보 3건이라 해당 없음, 못 찾으면 삭제하지 않음). 실DB·Storage 실삭제 동작은 **미검증**(시험 전).

### 개인정보 정리 결과
- `/privacy` 와 신청 화면 안내의 보유·파기 문구(30일 심사 목표, 7일 파기 목표, 24시간 임시 업로드, 자동 파기 비활성 시 '보장되지 않음')는 일치하며 코드 수정은 하지 않았다.
- **불일치 1건(운영자 결정):** `/privacy` 는 수집 항목에 '관리자 신분 확인 기록·심사 결정 기록(심사자·시각)'을 적었으나 신청 화면 동의 문구의 수집 항목에는 없다. 동의 문구를 고치면 `v1` 을 유지한 채 본문만 바뀌는 문제가 생기므로 이번에 바꾸지 않았다(문구 보강 시 동의 버전 `v2` 전환 여부는 운영자·법률 검토 사항이며, 버전은 `TEACHER_DOC_CONSENT_VERSION` 으로 서버 라우트와 `p_consent_version` RPC 인자에 쓰인다).
- **동의 문구 확인(읽기 전용 MCP).** `/privacy` 의 '신분 확인 기록(확인 관리자·방법·시각)'은 `teacher_identity_checks`(request_id, checked_by, check_method, checked_at), '심사 결정 기록(심사자·결정·시각)'은 `verification_audit_logs`(request_id, reviewer_id, decision, created_at)와 일치한다. 신청 화면 v1 동의 문구에는 이 두 항목이 없다. v1 문구는 변경하지 않았다.
- **동의 v2 전환 방법(실행하지 않음, 운영자 승인·법률 검토 필요).** 실DB `submit_teacher_verification` 이 `coalesce(p_consent_version,'') <> 'v1'` 이면 `teacher_doc:consent_required` 로 거절하므로 순서가 중요하다. ① DB 를 먼저 `v1`·`v2` 모두 허용하도록 해당 함수만 `CREATE OR REPLACE`(별도 SQL·운영자 승인, 기존 정의 전체를 그대로 두고 검사 한 줄만 변경). ② 그 후 `src/lib/teacherDocuments.ts` 의 `TEACHER_DOC_CONSENT_VERSION` 을 `"v2"` 로 바꾸고 `src/app/teacher-verification/page.tsx` 동의 문구의 수집 항목에 '관리자의 신분 확인 기록(확인 관리자·방법·시각)'과 '심사 결정 기록(심사자·결정·시각)'을 추가해 배포. 클라이언트를 먼저 배포하면 신청이 모두 `consent_required` 로 실패한다. 기존 v1 동의 기록은 `teacher_application_uploads` 에 그대로 남는다. 서류 외 보유 기간·탈퇴 처리 등 다른 정책 문구는 확정하지 않는다.
- 운영자 결정·법률 검토 대상(처리방침의 `[운영자 확인 필요]`): 서류 외 신청 이력·동의·심사·반려 사유·쪽지·신고·게시물 보유 기간, 회원 탈퇴 시 처리, 접수 창구·보호책임자, 위탁·국외 이전(Supabase 리전·메일 발송·호스팅), 익명 게시판 운영자 열람 범위, 접속 기록.
- **후속 작업 로드맵(이번 STEP 에서 구현하지 않음):** ① 회원 탈퇴(`auth.users` 연쇄 FK, 쪽지·신고 증거 보존, `anon_private`, 서류·신청 이력, Storage 고아 파일 정책 선행) ② 처리방침 확정·링크 연결·`noindex` 제거 ③ 동의 문구·버전 정합 ④ 비밀번호 재설정 메일 실수신·Redirect URL 확인.

## 고급 글쓰기 에디터·게시글 투표 (STEP 54, **완료 · 마이그레이션 3개 production 적용(운영자 보고)**)

- **에디터(`src/components/RichTextEditor.tsx`, Tiptap).** 굵게·기울임·밑줄·취소선, H2/H3, 글머리표·번호 목록, 인용, 링크(http/https/mailto만), 실행 취소·다시 실행, 단축키, 텍스트 선택 시 BubbleMenu, 800ms 로컬(localStorage) 임시저장·복구. 파일·이미지 붙여넣기/드롭은 차단(본문 이미지는 STEP 55). 적용 대상은 `BoardPage`(자유·질문·가입인사) 작성·수정이며 익명라운지는 플레인 텍스트를 유지한다.
- **저장 구조.** `posts.content_rich`(jsonb, NULL=기존 글). 클라이언트(`src/lib/richContent.ts` `sanitizeRichDoc`)와 DB 트리거가 허용 노드·마크만 검사하고 `posts.content` 를 파생 텍스트로 덮어쓰므로 목록·검색·알림·나의 활동은 기존 그대로다. 표시는 React 노드만 사용(`dangerouslySetInnerHTML` 없음). 기존 글은 변경하지 않는다.
- **투표.** `welcome`·`oneline` 을 제외한 게시판(현재 자유·질문·익명라운지, 향후 추가 게시판 포함)에서 단일/복수 선택, 선택지 2~10개, 종료일(5분~30일 후, 자동 마감), 득표수·비율 막대, 작성자 투표 가능, 최종 투표(수정·취소 없음). 작성 후 1시간 이내 1회만 생성. 모든 접근은 승인 교사 전용 SECURITY DEFINER RPC(`poll_create/poll_vote/poll_get`, 익명은 `anon_poll_*` + `anon_private`)이며 테이블은 RLS 활성·정책 없음·직접 권한 없음. 익명 투표는 투표자 식별값을 반환하지 않고 알림·활동·피드와 연결하지 않는다. 교사 권익·노조 소식·공지사항 게시판은 현재 존재하지 않아 만들지 않았다.
- **운영 반영 상태(운영자 보고 기준).** 3개 마이그레이션이 production 에 적용되어 `db:status` 4건(기준선 포함) 이력이 일치하고, 운영자가 일반 글쓰기·투표 동작을 확인했다. 익명 투표·PC/모바일 전체 화면·Copilot 독립 실DB 검증은 미수행. 아래 SQL 은 재적용하지 않는다. Next.js 는 16.4.6 으로 패치했고 `next build` 종료코드 0 을 확인했다.
- **마이그레이션(순서대로, 헤더 `CONFIRMED woojin-sim 2026-11-23`).** `20261124000000_step54_rich_content.sql` → `20261124000100_step54_post_polls.sql` → `20261124000200_step54_anon_polls.sql`. 기존 `scripts/sql/step54-1-rich-content*.sql`(미적용)은 이 3개로 대체하며 함께 적용하지 않는다. **SQL 을 먼저 적용한 뒤 코드를 배포**해야 한다(`content_rich` 쓰기·투표 RPC 는 적용 전 실패, 읽기는 기존 표시로 폴백).
- **검증.** `node --test scripts/step54-rich-polls.test.mjs`(13건), `anonymous-board.test.mjs` 회귀(익명 화면이 바뀌어 모의 의존성만 보강), `tsc --noEmit`, `db:lint`/`db:plan` 통과. `next build` 는 16.4.6 에서 종료코드 0. `posts.id` uuid·열 GRANT 는 MCP 읽기 전용으로 확인. **미검증:** 익명 투표 실동작, 붙여넣기·BubbleMenu·PC/모바일 화면, Copilot 독립 실DB 검증.

## 본문 이미지·동영상·댓글 사진 (STEP 55, **로컬 구현 완료 · 마이그레이션 `NOT_CONFIRMED`(미적용) · 로컬 커밋만, push 안 함**)

- **본문 이미지.** Tiptap 에디터에 이미지 버튼 추가(`RichImage` 노드, `src/components/richMediaExtensions.tsx`). 선택한 파일은 즉시 업로드하지 않고 미리보기(pending)로 두었다가 **글 저장 후** 기존 `/api/post-attachments/upload` 로 올리고 `content_rich` 를 경로로 갱신한다(저장 전 취소하면 업로드 없음). 크기(소·중·대)·정렬(좌·중·우), 클릭 확대(Esc 닫기), 모바일 반응형. 외부 URL·붙여넣기 이미지는 허용하지 않고 `<작성자>/<글>/<파일>` 내부 경로만 허용한다(클라이언트 `sanitizeRichDoc` = DB `midhigh_rich_node_ok` 규칙 일치, 글당 이미지 10·동영상 5). 본문 이미지는 **자유·질문·가입인사**에서 지원한다(`boardConfig.bodyImages`). 질문·가입인사는 이미지(jpg/png/webp)만 허용하는 별도 RPC `reserve_post_image` 를 사용하고, 일반 파일(PDF 등) 첨부는 자유게시판 전용으로 유지한다. **익명라운지 본문 이미지는 미구현**: 익명 글이 plain textarea + `anon_create_post` 구조라 Tiptap·`content_rich` 가 없고, 안전하게 지원하려면 무작위 경로 버킷·연결 테이블·글 RPC 변경·EXIF 제거가 필요해 익명성 보호가 확실치 않아 보류했다(후속 STEP 후보).
- **동영상.** YouTube·Vimeo 주소만 받아 `provider+id` 로 저장(iframe·HTML 저장 없음). 표시는 "재생" 클릭 후에만 sandbox iframe 을 열며 YouTube 는 `youtube-nocookie.com`, Vimeo 는 `dnt=1`. 대용량 동영상 파일 업로드는 만들지 않았다. 모든 게시판에서 사용 가능.
- **댓글 사진(일반·익명라운지).** 서버 라우트 `/api/comment-images`(POST·DELETE)가 로그인·승인 확인 → 시그니처 검증 → EXIF 제거(`sanitizeAvatarImage`) → 서버가 만든 경로로 저장 → SECURITY DEFINER RPC 로 연결(실패 시 파일 삭제). 일반은 `comment-images` 버킷 `{uid}/{commentId}/{uuid}`, 익명은 `anon-comment-images` 버킷 **무작위 32hex 경로**(사용자·글·댓글 ID·원본 파일명 없음)와 `anon_private.comment_images`(권한 없음)에 저장하고 `anon_comment_images` RPC 는 `comment_id, image_path` 만 반환한다. 댓글 1개당 사진 1장, 미리보기·첨부 취소·클릭 확대 지원.
- **대댓글(1단계, 일반·익명).** `comments.parent_id`·`anon_private.comments.parent_id`(on delete cascade) + BEFORE INSERT 가드(같은 글의 최상위 댓글만 부모). 일반은 기존 INSERT 에 `parent_id` 열 GRANT, 익명은 `anon_create_reply` RPC(기존 `anon_create_comment` 의 익명 번호 규칙 재사용)와 `anon_comment_parents`(`comment_id, parent_comment_id` 만 반환, 작성자 식별 없음). 부모 삭제 시 대댓글도 함께 삭제(UI 확인 문구 안내). 대댓글에도 사진 첨부 동일 지원. 일반 댓글 수정은 UPDATE 권한을 열지 않고 `comment_update` RPC(본인·승인 교사, 1~2000자)로 처리하며 "(수정됨)" 표시(사진 수정 없음), 익명 댓글 수정은 기존 `anon_update_comment`. SQL 미적용 상태에서도 기존 댓글 조회는 폴백으로 유지된다.
- **이미지 파일 정리 큐.** `storage_cleanup_queue`(RLS·일반 역할 권한 없음). 사용자 직접 삭제는 기존 detach RPC 가 돌려준 경로를 서버가 즉시 삭제하고, 글·댓글 삭제의 cascade·관리자 삭제는 DB 트리거(`comment_images` 일반·익명, `posts` 의 `<작성자>/<글>/` prefix)가 큐에 기록한다. 서버(`src/lib/storageCleanup.ts`, service role)가 삭제·댓글 삭제 직후 또는 `PATCH /api/comment-images` 호출 시 큐를 처리하며(경로 정규식 검증·실패 시 attempts 증가 후 재시도), claim/finish RPC 는 service_role 전용이라 일반 사용자는 큐 경로를 볼 수 없다. **정기(크론) 처리는 미구현** — 관리자 삭제분은 다음 삭제·정리 호출 때 처리된다. STEP 53 증빙서류 삭제 시스템은 변경하지 않았다.
- **마이그레이션 2개(순서대로, 둘 다 `NOT_CONFIRMED`, 미적용).** `20261125000000_step55_media.sql` → `20261125000100_step55_replies_cleanup.sql`(대댓글·댓글 수정·`reserve_post_image`·question/welcome 이미지 읽기 정책·정리 큐). `db:lint` 통과, `db:plan` 대상은 이 2개뿐. 첫 번째 파일 상세: `supabase/migrations/20261125000000_step55_media.sql`(헤더 `NOT_CONFIRMED`, 위험 `GRANT, PROTECTED, RLS`): rich JSON 검증에 image·video 추가, 이미지 경로의 소유자·존재 검증, `comment_images`(+RLS·열 GRANT), 댓글 사진 RPC 7개, 버킷 2개(private·8MiB·jpeg/png/webp), `post-attachments` 본인 폴더 DELETE 정책(기존에는 없어 본인 첨부 글 삭제 시 파일 정리가 막힐 수 있었음). 기존 STEP 54 마이그레이션·기준선은 수정하지 않았다. **운영자 승인 후 `CONFIRMED woojin-sim <날짜>` → `npm.cmd run db:plan` → `db:apply -- --approve <토큰>`, SQL 적용 후 코드 배포.** (적용 전에는 이미지·동영상 포함 글 저장이 DB 에서 거부되고 댓글 사진은 실패 안내만 표시, 기존 글·댓글 표시는 영향 없음.)
- **글자색·툴바 개편(STEP 55 추가).** 자체 `textColor` 마크(`RichTextColor`, `src/components/richMediaExtensions.tsx`)로 기본(#252525, 마크 없음)·빨강 #D94B4B·주황 #DC8138·초록 #318663·파랑 #397BC0·보라 #8065B3·회색 #777777 팔레트만 허용한다(임의 색·CSS·`textStyle` 은 제거). 같은 6색 목록을 클라이언트 `sanitizeRichDoc`(`TEXT_COLORS`/`asTextColor`), 렌더링(`RichContentView`), DB `midhigh_rich_node_ok`(`20261125000000_step55_media.sql`)가 공유하고 굵게·밑줄·링크 등 다른 마크와 함께 쓸 수 있다. 툴바는 Lucide 아이콘 버튼(한국어 `title`·`aria-label`, 선택 서식 은은한 강조, 비활성 구분, 44px 터치 영역, `flex-wrap`)으로 바꾸고 제목 H2/H3 는 드롭다운, 글자색은 팔레트 드롭다운으로 묶었다(인용·링크·실행 취소·이미지·동영상 유지). **정정(운영 상태):** STEP 55 마이그레이션 2개(`20261125000000`·`20261125000100`)는 운영자가 이미 production 에 적용했고(`db:status` 원격 이력 6건 일치) 헤더는 적용 당시의 `CONFIRMED woojin-sim 2026-11-23` 로 복원했다. `textColor` DB 검증은 적용 완료 파일을 고치지 않고 새 파일 `20261125000200_step55_text_color.sql`(`midhigh_rich_node_ok` 만 `create or replace`, `NOT_CONFIRMED`, 미적용)로 분리했다. 이 파일이 적용되기 전에는 색이 든 글 저장이 DB 에서 거부된다. 미검증: 실DB·실브라우저·PC/모바일 화면.
- **검증.** `node --test scripts/step55-media.test.mjs`(12건; 이번 보완분 포함 step55·anonymous-board·step54-rich-polls·pagination 61건 통과, `tsc`·`next build` 종료코드 0), 영향 받은 `step54-rich-polls`·`anonymous-board`·`pagination` 테스트 보정 후 통과, `tsc --noEmit`·`db:lint`·`next build` 통과. **미검증:** 실DB 적용·SQL 실행 테스트(로컬 DB 없음, 정적 lint 만), 실계정 업로드·표시, PC/모바일 화면, Copilot 독립 실DB 검증. **알려진 한계:** 글 삭제 시 댓글 사진 정리는 최선 노력(실패하면 고아 파일 가능), 관리자·cascade 삭제분은 큐에 기록되나 정기 처리(크론)가 없어 다음 정리 호출까지 지연될 수 있음, 기존 첨부는 EXIF 를 제거하지 않음(기존 동작 유지). 사전부터 `attachment-regression`·`free-board-integration` 테스트가 `next/dynamic` 모의 누락으로 실패한다(HEAD 의 BoardPage 에 이미 `next/dynamic` 존재). `profile-extras` auth 1건 실패는 이번 변경 파일과 무관해 보이나 원인은 조사하지 않았다.

## 게시글·댓글 신고 (STEP 56, **구현 완료 · 마이그레이션 production 적용(운영자 보고, MCP 읽기 전용으로 이력 8건·RPC 4개·RLS·권한 확인) · 실계정 신고 흐름은 운영자 수동 확인 대기**)

> 갱신: 아래 `NOT_CONFIRMED`·미적용 표기는 작성 당시 기록이다. 현재 헤더는 `CONFIRMED woojin-sim 2026-12-01`이며 운영 DB에 적용됐다. 원격에서 확인한 것: `content_reports`·`content_report_events` RLS 활성·정책 0·anon/authenticated 직접 권한 없음, RPC 4개 SECURITY DEFINER·`search_path=""`·anon EXECUTE 없음·authenticated EXECUTE 있음, 신고 행 0건. **미검증:** 승인 교사 2명의 실제 신고 접수(일반·익명 글·댓글)·관리자 상태 변경·PC/모바일 화면.

- **접수.** 글 상세·댓글·대댓글 헤더의 `⋯`(더보기) → `신고하기` → 사유(욕설·비방/개인정보 노출/광고·도배/부적절한 콘텐츠/기타, 기타는 상세 설명 필수) → 대상·사유 확인 → 접수 완료 안내(`src/components/ReportMenu.tsx`, 모바일은 하단 시트·PC는 중앙 대화상자). 일반 글·댓글(`BoardPage`)과 익명라운지 글·댓글(`AnonymousBoardPage`)에 연결했고 **본인 글·댓글에는 표시하지 않는다**(DB도 `report_own_content` 로 차단). 익명 화면은 대상 id 외 작성자 정보를 컴포넌트에 넘기지 않는다. 쪽지 신고(STEP 48)는 별개로 유지한다.
- **DB(`supabase/migrations/20261201000000_step56_content_reports.sql`, `NOT_CONFIRMED`, 위험 `GRANT, PROTECTED`).** `content_reports`·`content_report_events`(RLS 활성화, 정책 없음, anon/authenticated 직접 권한 없음)와 SECURITY DEFINER RPC 4개(`report_content`, `admin_report_list`, `admin_report_set_status`, `admin_report_events`; `search_path=''`, authenticated 만 EXECUTE). 승인 교사만 접수, 같은 회원의 같은 대상 중복은 유니크 인덱스로 차단, 24시간 20건 제한, 없는 대상·접근 불가 대상은 같은 오류, 익명 신고 행의 `target_author_id` 는 CHECK 로 항상 NULL(`anon_private` 작성자 매핑은 본인 판정에만 쓰고 저장·반환 없음). 접수 시점 제목·본문 300자 스냅샷을 보관한다. 기존 마이그레이션은 수정하지 않았다.
- **관리자(`/admin/reports`, `admin/verifications` 에 링크).** `midhigh_admins` 관리자만 목록(상태 필터·20건 페이지)·상태 변경(미처리/검토 중/처리 완료/기각)·처리 이력 조회. 완료·기각·재개는 처리 사유 필수, 이력은 `content_report_events` 에 기록. 글 삭제·제재 집행은 STEP 57, 종합 대시보드는 STEP 58, 모바일 드로어는 STEP 66 범위라 만들지 않았다.
- **적용 순서.** 운영자 승인 → 헤더 `CONFIRMED woojin-sim <날짜>` → `npm.cmd run db:plan` 새 토큰 → `db:apply -- --approve <토큰>`. 적용 전에는 신고 접수가 실패 안내만 표시한다(기존 화면 영향 없음).
- **검증.** `node --test scripts/step56-reports.test.mjs`(8건 통과), `anonymous-board`(ReportMenu 모의 추가 후 통과), `tsc --noEmit`·`db:lint`·`next build` 통과. **미검증:** 실DB 적용·SQL 실행(로컬 DB 없음), `posts`/`comments` 실제 컬럼·RLS(Supabase MCP·`db:plan` 연결 시간 초과로 코드·SQL 파일 기준 추정), 승인 회원 2명의 실제 신고·관리자 처리, PC/모바일 화면, Copilot 독립 실DB 검증. `step55-media` 의 `NOT_CONFIRMED` 단언 1건은 STEP 55 SQL 이 이미 `CONFIRMED` 라 사전부터 실패한다(이번 변경 무관). **운영 결정 필요:** 신고 기록 보존기간·신고자 탈퇴 시 처리(현재 `reporter_id` 만 NULL), 신고 알림·`oneline` 게시판·피드 신고는 이번 범위에 없음.

## 회원 제재·콘텐츠 숨김·이의신청 (STEP 57, **코드 구현 완료 · 마이그레이션 production 적용 완료(로컬·원격 9건 일치, 운영자 보고) · 운영자 기능 작동 확인(운영자 보고) · GitHub 반영**)

> **상태 기록.** 위 적용·작동 확인은 운영자 보고 기준이다. Copilot 은 실DB 에서 SQL 을 실행하거나 실계정 흐름을 직접 검증하지 않았다. 아래 "미검증" 항목(Storage 정책의 실제 차단 동작, `post-attachments` RLS 전파 가정, realtime·뷰 점검, PC/모바일 화면 등)은 검증 완료로 간주하지 않는다. 마이그레이션 헤더는 `CONFIRMED woojin-sim 2026-12-02`.


- **마이그레이션.** `supabase/migrations/20261202000000_step57_moderation.sql`(`CONFIRMED woojin-sim 2026-12-02`, 적용 완료(운영자 보고), 위험 `GRANT, PROTECTED, RLS`, 승인 토큰은 파일 내용이 바뀌면 달라지므로 승인 시점에 `db:plan` 으로 다시 확인). 신규 테이블 4개(`member_sanctions`, `member_sanction_events`, `sanction_appeals`, `content_moderation_actions`)는 RLS 활성·정책 없음·anon/authenticated 직접 권한 없음. 숨김 열 4개(`posts.moderation_hidden_at`, `comments.moderation_hidden_at`, `anon_private.posts.hidden_at`, `anon_private.comments.hidden_at`)를 추가한다. 기존 마이그레이션은 수정하지 않았다.
- **제재.** `/admin/reports` 의 각 신고에서 `조치` → 경고/활동 제한(1일·3일·7일·30일·영구)/콘텐츠 숨김·복구 → 사유(필수, 영구는 10자 이상) → 영향 범위 확인 → 실행. 대상 회원은 클라이언트가 지정하지 않고 RPC 가 신고 행의 작성자로 정한다(`admin_report_apply_sanction(report_id, …)`). 본인·관리자·탈퇴 회원 대상, 기각된 신고, 같은 신고의 중복 조치는 DB 가 거부하고 회원별 advisory lock 으로 경합을 막는다. 모든 조치는 `member_sanction_events`·`content_report_events` 에 이력으로 남는다. 경고 누적·위험도(`risk_hint`)는 규칙 기반 참고값이며 자동 영구 제재·자동 집행은 없다.
- **쓰기 제한(DB 트리거).** 제한 중인 회원은 일반 글·수정·댓글·대댓글·투표 참여·투표 생성·첨부 예약·댓글 이미지·한줄, 익명 글·댓글·댓글 이미지·투표에서 `sanction_restricted` 로 차단된다. 만료는 `ends_at > now()` 판정이라 크론 없이 자동 종료되며, 영구는 `ends_at IS NULL`. 읽기·로그인·쪽지(DM)·좋아요·팔로우·이의신청은 제한하지 않는다(**영구 제재도 열람·로그인 유지가 기본값**).
- **숨김.** 숨김은 삭제가 아니며 본문·첨부를 보존한다. `posts`/`comments` 는 RESTRICTIVE SELECT 정책(숨김 글의 댓글·대댓글도 `moderation_post_hidden_from_me` 로 함께 가림), `comment_images` 와 Storage `comment-images`·`anon-comment-images` 객체는 부모 댓글이 보일 때만 읽히는 RESTRICTIVE SELECT 정책, `poll_get`/`anon_poll_get` 은 숨김 글이면 `null`, 익명 `anon_get_post`/`anon_list_posts`/`anon_list_comments`/`anon_comment_images` 와 `notification_list` 는 함수에서 필터한다. 관리자(`midhigh_admins`)는 위 경로에서 숨김 글·댓글을 검토용으로 직접 열 수 있다(익명은 `anon_get_post`·`anon_list_comments`·`anon_comment_images`; 목록 `anon_list_posts` 는 관리자에게도 숨김 제외). 숨김 글에는 투표 참여·댓글 작성이 트리거로 막힌다. `post-attachments` 파일은 기존 정책이 `posts` 를 호출자 RLS 로 조회하므로 숨김 글이면 함께 막힌다(RLS 전파 가정, 실DB 미검증). 숨김 열은 authenticated 가 직접 바꿀 수 없다(트리거). 작성자는 `/my-activity/sanctions` 에서 숨김 사유를 본다.
- **익명 보호.** 익명 작성자는 관리자도 식별하지 않으므로 **익명 글·댓글은 숨김·복구만 가능하고 회원 제재는 불가**(`moderation_anon_target`). 작성자 매핑 테이블은 본인의 숨김 안내를 서버 안에서 찾을 때만 쓰며 응답·이력에 복사하지 않는다. 신고자 정보는 어떤 회원용 응답에도 없다.
- **이의신청.** `/my-activity/sanctions`(헤더 프로필 메뉴 `제재·조치 안내`)에서 본인 제재·종료 시각·사유 확인과 이의신청(10~1000자, 제재당 1회, 미결 5건 제한), `/admin/appeals` 에서 관리자 인용(해당 제재 자동 해제)/기각. 숨김 콘텐츠에 대한 이의신청은 별도 구현하지 않았다(문의 기능 안내).
- **검증.** `node --test scripts/step57-moderation.test.mjs`(13건 통과), SQL 구문 파싱(libpg-query, 107문), `db:lint`(9개 파일 통과), `db:plan`(적용 대상은 이 파일 1건, 보안 보완 후 토큰 `d9c40a5ab411`, 파일이 바뀌면 달라짐), `tsc --noEmit`. **미검증:** 실DB 적용·SQL 실행(로컬 DB 없음, 구문·정적 검증만), 실계정 제재·숨김·이의신청 흐름, 숨김 글의 Storage·댓글 이미지 접근 차단 실동작, realtime publication·`public` 뷰 점검(Supabase MCP 연결 오류로 실측 못 함), 다른 쓰기 경로(예: 이후 추가될 RPC)의 제한 누락 여부, PC/모바일 화면, Copilot 독립 실DB 검증. **알려진 한계:** 일반 게시판 작성자는 숨겨진 자기 글·댓글을 RLS 가시성 때문에 직접 삭제할 수 없고(익명은 `anon_delete_*` RPC 로 가능), 관리자는 일반 화면에서 숨김 콘텐츠를 구분 표시 없이 보며, 회원 탈퇴 시 제재 이력은 cascade 로 삭제된다. **운영 결정 필요:** 익명 작성자 제재 불가 정책, 영구 제재의 열람·로그인 범위, 쪽지·좋아요 제한 여부, 제재 이력 보존기간, 숨김 콘텐츠 이의신청, 관리자 권한 등급(현재 `midhigh_admins` 는 등급 없음).

## 통합 운영 대시보드 (STEP 58, **코드 구현 완료 · 마이그레이션 production 적용 완료(운영자 보고) · 운영자 화면 정상 표시 확인(운영자 보고) · GitHub 반영**)

> **상태 기록.** SQL 적용과 `/admin` 화면 정상 표시는 운영자 보고 기준이다. Copilot 은 SQL 을 실DB 에 적용하거나 실계정 화면을 직접 검증하지 않았고, 적용 전 원격 스키마를 MCP 읽기 전용으로 대조했을 뿐이다. 아래 "출시 전 점검 항목"은 검증 완료로 간주하지 않는다.

- **화면.** `/admin`(헤더 프로필 메뉴 `관리자 대시보드`). 핵심 현황 카드 6개(교사 인증 대기·미처리 신고·검토 중 신고·미처리 이의신청·효력 중 활동 제한·파일 정리 대기), 운영 우선순위(고위험 신고 → 처리 지연 → 일반 대기), 일/주/월 통계(KST, 막대 차트 + 표)와 누계 요약. 카드·항목은 기존 `/admin/verifications`·`/admin/reports`·`/admin/appeals` 로 연결된다(활동 제한은 전용 목록이 없어 `/admin/reports`, 파일 정리는 `/admin/verifications` 로 연결). 5개 기존 관리자 페이지 상단에 공통 `AdminNav` 를 추가했고 기존 내용은 변경하지 않았다.
- **마이그레이션.** `supabase/migrations/20261203000000_step58_admin_dashboard.sql`(`CONFIRMED woojin-sim 2026-12-02`, 적용 완료(운영자 보고), 위험 `GRANT, PROTECTED`). 읽기 전용 집계 RPC 3개(`admin_dashboard_summary`, `admin_dashboard_priority`, `admin_dashboard_stats`)만 만들고 테이블·정책·데이터는 바꾸지 않는다. 모두 `SECURITY DEFINER`·`search_path=''`·`stable`, 함수 안에서 `midhigh_admins` 를 다시 검사(`42501`), anon·public 실행 권한 없음. 응답은 건수·시각·사유 코드·위험도·행 ID 뿐이며 신고자·작성자·신청자·증빙파일·본문은 없다. 익명 글·댓글은 `anon_private` 의 시각 열만 세어 작성량으로 합산하고 작성자 매핑 테이블은 읽지 않는다.
- **원칙.** 수치는 DB 집계값만 쓰고, 값이 없거나 RPC 실패 시 0 이 아니라 `미집계`/`확인 불가` 로 표시한다. 자동 갱신·realtime 없이 수동 새로고침과 60초 sessionStorage 캐시만 쓴다. 신고 위험도는 사유·대기 시간 기반 참고값이며 자동 제재·삭제는 없다. 통계 기간은 서버에서 상한(일 60·주 26·월 24)을 둔다.
- **검증.** `node --test scripts/step58-admin-dashboard.test.mjs`(12건 통과), SQL 구문 파싱(libpg-query, 9문 + PL/pgSQL 3개), `db:lint`(10개 파일 통과), `db:plan`(적용 대상은 이 파일 1건), 적용 전 MCP 읽기 전용 스키마 대조(열·자료형·제약·함수 이름 충돌 없음), `tsc --noEmit`, eslint(신규 3파일), `next build` 통과. **출시 전 점검 항목(미확인):** 집계 수치의 정밀 검증(실데이터와 직접 대조), 실DB 성능(`posts`·`comments`·`content_reports` 에 `created_at` 인덱스 없음, 현재 데이터가 적어 문제 없다고 판단했을 뿐 부하 측정 안 함), 일반 회원·비로그인의 RPC 호출 차단 실동작(SQL 정적 검토만), 실계정 PC/모바일 레이아웃, Copilot 독립 실DB 검증. **알려진 한계:** `midhigh_admins` 에 최고관리자/일반관리자 등급이 없어 구분하지 않으며, 교사 인증은 처리 시각 열이 없어 추이는 접수 기준·처리 현황은 상태별 누계만 제공한다. 자동 분류·크론·재시도 자동화는 STEP 60 범위로 남겼다.

## 광고·공지사항·회원 문의 관리 (STEP 59, **완료 · 운영 DB 마이그레이션 14건 로컬·원격 일치(운영자 보고) · 운영자 확인(운영자 보고): 광고 등록·노출·개별 삭제, 전체·위치별 ON/OFF, 응원 문구 관리, 일반·중요·전체 공지, 회원 문의·답변 정상 · GitHub 반영**)

> **STEP 59 최종 상태(2026-12-03).**
>
> - **완료:** 광고 등록·수정·개별 삭제 / 광고 전체 ON/OFF 및 6개 위치별 ON/OFF / 광고 예약·즉시 중단·노출 통계 / PC 공통 응원 배너 및 문구 관리 / 모바일 게시글 15개마다 인피드 광고 / GIF·Animated WebP 지원 코드 / 일반·중요·전체 공지 / 회원 문의 및 관리자 답변 / 광고 이미지 `object-contain` 표시 방식(잘림·왜곡 없음, 관리자 미리보기와 동일 클래스, 커밋 `5c4026c`) / 운영 DB 마이그레이션 14건 반영(로컬·원격 일치).
> - **실사용 확인(운영자 보고):** 광고 등록·노출·삭제, 전체·위치별 스위치, 공지, 문의, 응원 문구 기능 / GIF 애니메이션 재생.
> - **미검증으로 유지:** 광고 이미지 잘림 수정 후 실제 화면의 상하좌우 표시 확인(정적 테스트·타입 검사만 통과) / Animated WebP 실제 업로드·재생 / 모바일 인피드 실제 스크롤 환경 / Storage 정책 및 파일 검증의 독립 보안 점검(매직바이트는 화면에서만 검사, 서버는 확장자·MIME·객체 크기 확인) / 광고 통계·성능 및 삭제된 광고의 고아 이미지 정리 실동작(`admin_ad_orphan_images`·'남은 이미지 정리' 버튼). **알려진 한계:** 기존 서명 URL 최대 1시간 유효, 광고 OFF 방문자 반영 최대 약 60초 지연. 기존 테스트의 무관한 실패(`profile-extras`·`free-board-integration`·`follow-step52-4`·`step53-3-access`·`step55-media`·`step56-reports`, eslint `BoardPage.tsx` 1건)는 그대로이며, Copilot 독립 실DB 검증은 읽기 전용 MCP 메타데이터 대조까지만 수행했다.
> - **후속 계획:**
>   - STEP 60: 운영 자동화 및 프로필의 중복 관리자 메뉴('관리자 페이지'·'관리자 대시보드')를 '관리자 센터' 하나로 통합. STEP 59 에서는 메뉴를 변경하지 않았다.
>   - STEP 61: 회원 등급·PC 우측 사이드바 완성 및 광고 슬롯 규격 결정.
>   - STEP 62: PC·모바일 전체 디자인 개선. 충분한 사전 토론 후 통합 지시문을 작성하고, 따뜻한 일러스트 기반 응원 배너 디자인을 검토한다.
>
> 아래의 "운영 DB 미적용"·"`NOT_CONFIRMED`"·"push 안 함" 표현은 당시 기록이며, `20261205`~`20261207` 도 이후 운영자가 적용했다(운영자 보고 기준 14건 일치).

> **최신 상태(보완).** 아래 상태 기록·마이그레이션 항목의 "운영 DB 미적용"·"`NOT_CONFIRMED`" 설명은 적용 전 기록이며, `20261204000000_step59_ads_notices_inquiries.sql` 은 이후 운영자가 적용했다(운영자 보고 기준, Copilot 독립 실DB 검증은 읽기 전용 MCP 메타데이터 범위). 적용된 파일은 수정하지 않았고, 이번 보완은 신규 `supabase/migrations/20261205000000_step59_ad_slots_global_notices.sql`(승인 헤더 `CONFIRMED woojin-sim 2026-12-03`, 위험 `DROP, GRANT`, 운영 DB 미적용)에만 있다. 2026-12-03 MCP 읽기 전용 대조: 운영에 `ad_slot_settings*`·`notices.is_global`·`notice_global_list` 등 신규 객체 없음(충돌 없음), `admin_notice_save` 는 6인자 한 개뿐(drop 대상과 일치), 교체 대상 함수 10개 모두 SECURITY DEFINER·`search_path=""`·EXECUTE 는 authenticated(+service_role)만(`create or replace` 가 권한 유지), `notices` 1행(중요·게시 중)은 새 CHECK 를 만족, `ad_settings.ads_enabled=false`, `ad-banners` 읽기 정책이 `ad_image_readable` 에 위임. 코드(`p_is_global` 전달)는 SQL 적용 후에 배포해야 한다.
>
> - **광고 위치별 ON/OFF.** 위치 식별자는 기존 값 그대로 `pc_top`(상단 슬림)·`pc_center`(중앙)·`pc_side`(우측 사이드바 — 요청서의 `pc_right`)·`pc_bottom`(하단)·`m_top`(모바일 상단)·`mobile_infeed`(15개마다 인피드) 6개이며 새 식별자를 만들지 않았다. 새 테이블 `ad_slot_settings`(6행, **모두 기본 OFF**)·`ad_slot_settings_history`(감사 로그)는 RLS 활성·직접 권한 회수이고, 관리자 전용 RPC `admin_ad_set_slot_enabled` 로만 바꾼다(값이 바뀔 때만 기록). **노출 조건 = 전체 광고 ON AND 해당 위치 ON AND 광고별 활성(미중단) AND 노출 기간(서버 `now()`).** 하나라도 OFF 면 `ad_get_active` 가 광고를 주지 않고, `ad_record_event`(노출·클릭)가 기록하지 않으며, Storage 읽기 정책이 위임하는 `ad_image_readable` 이 회원에게 새 서명 URL 을 주지 않는다(관리자 미리보기는 예외). 전체 스위치와 위치 스위치는 서로·광고별 상태를 바꾸지 않으므로 전체를 다시 켜도 위치별 OFF 가 유지되고, 전체 OFF 에서도 위치 설정을 미리 저장할 수 있다(실제 노출은 전체 ON 이후). OFF 위치는 서버가 광고를 빼 주므로 클라이언트가 슬롯·여백을 그리지 않는다(`pc_top` 은 응원 문구만 유지, 100% 응원 문구·50:50 정책 그대로). `/admin/ads` 에 전체 스위치와 6개 위치 스위치를 구분해 표시한다. **한계:** 방문자 반영은 클라이언트 캐시(60초)로 최대 약 1분, OFF 전환 전에 발급된 서명 URL 은 최대 1시간 유효.
> - **전체 공지.** 공지 유형 3단계: 일반(공지사항 게시판)·중요(`is_pinned`, 기존 최대 3개 유지)·전체(`is_global`, 새 열, 모든 일반 게시판 목록 최상단, **게시 중·예정 최대 2개**). 일반/중요/전체는 `check (not (is_global and is_pinned))` 로 배타적이며 기존 행은 모두 `is_global=false` 로 보존된다. 최대 2개는 `admin_notice_save`·`admin_notice_set_published`·`admin_notice_set_global` 에서 advisory lock 아래 DB 가 강제한다(`notice_global_limit`). `admin_notice_save` 는 인자 2개(`p_is_global`, `p_global_order`, 기본값 null)가 늘어 기존 6개 인자 함수를 drop 하고 재생성했다(기존 호출 호환). 방문자용 `notice_global_list` 는 승인 회원·관리자만, 게시 기간 안의 공지 제목·게시일만(본문·관리자 정보 없음) 반환하고 공지 원본 1건을 참조하므로 복제 저장하지 않는다. `/admin/notices` 에서 유형 선택·표시 순서(1~9)·게시 기간(KST)·즉시 해제(`admin_notice_set_global`, 이력 `update` + 스냅샷의 `is_global`)를 한다. **적용 화면:** 홈 통합피드·`/feed`(`IntegratedFeed`)와 자유·새내기·질문 게시판(`BoardPage`) 목록 상단. 목록 데이터(`posts`)·게시글 수·페이지네이션·모바일 인피드 15개 간격 계산에는 포함하지 않는 별도 영역이다. 게시글·공지 상세·프로필·알림·관리자·쪽지, 익명라운지·오늘의 한 줄에는 넣지 않았다(익명성·기존 구조 보호). "수업·자료" 게시판은 현재 코드에 없어 적용 대상이 아니다. 캐시 60초.
> - **검증.** `scripts/step59-slots-global-notices.test.mjs`(15건: 위치 6개 기본 OFF·RLS, 전체/위치/광고별/기간 노출 조건, 위치 OFF 시 조회·서명 URL·이벤트 차단, 관리자 전용·감사 로그·설정 보존, 전체 공지 최대 2개·중요 3개 유지·배타, 기간 전후 차단, grant, 적용 화면 한정, 15개 간격 14/15/16/30/31) + 기존 `step59-admin-ops`(29건) 통과, `public-discovery`(20건)·`attachment-regression`(27건)은 새 `GlobalNotices` 의존성 모킹만 보완해 통과(단언 유지), `db:lint`(12개 파일 통과), `db:plan`(적용 대상 신규 1건), `tsc --noEmit` 통과. 사전 실패(무관): `free-board-integration` 11건·`profile-extras` 1건, eslint 오류 1건(`BoardPage.tsx` 의 기존 `loadAttachments` 선언 순서). **미검증(실DB·실화면):** 신규 SQL 의 실DB 실행·RPC 동작·advisory lock 동시성·Storage 정책 실동작, 위치별 노출 차단, 전체 공지 PC·모바일 실화면, Copilot 독립 실DB 검증. 운영 적용은 헤더를 `CONFIRMED woojin-sim <날짜>` 로 바꾼 뒤 `npm run db:plan` 새 토큰으로 `npm run db:apply -- --approve <토큰>`. 적용 후 6개 위치는 모두 OFF 이므로 운영자가 전체 스위치와 필요한 위치를 직접 켜야 한다.

> **상태 기록.** SQL 은 운영 DB 에 적용하지 않았다. 이전에 발급한 승인 토큰(`886fd36f0792`, `3b97771f586d`)은 무효이며, 2026-12-03 최종 검증 후 헤더를 `CONFIRMED woojin-sim 2026-12-03` 으로 바꿨다(새 토큰은 `db:plan` 출력 기준, 파일이 바뀌면 달라진다). 2026-12-03 에 Copilot 이 MCP 읽기 전용으로 원격 호환성을 다시 대조했다(기존 이력 10건, STEP 59 테이블·함수·`ad-banners` 버킷 미존재로 충돌 없음, `midhigh_admins` 열, `moderation_viewer_is_admin()` 소유자 postgres·SECURITY DEFINER, `storage.objects` 기존 RESTRICTIVE 정책 5개가 모두 버킷별 조건이라 `ad-banners` 를 막지 않음). `profiles` 열 재조회는 MCP 전송 오류로 실패했고 이전 검토 결과를 따랐다. 전체 광고 OFF 게이트·감사 로그·RPC 정확성·Storage 정책 실동작·성능·클릭 집계 보호는 실DB 에서 실행해 보지 않았고(정적 테스트·SQL 정독 기준), PC·모바일 실화면도 확인하지 않았다.

- **광고 전체 ON/OFF.** `/admin/ads` 의 '전체 광고 사용' 스위치(`admin_ad_set_enabled`, 관리자 전용). **초기값은 OFF**(`ad_settings.ads_enabled default false`, 신규 적용 직후 OFF). OFF 이면 PC 4곳·모바일 상단·인피드가 모두 노출되지 않는다. 서버·DB 에서도 강제한다: `ad_get_active` 는 빈 목록을 반환하고, `ad_record_event`(노출·클릭)는 기록하지 않으며, 광고 이미지 Storage 읽기 정책(`ad_image_readable`)은 회원에게 새 서명 URL 을 주지 않는다(관리자 미리보기는 예외). 광고별 `is_active`·예약 일정·통계·이력은 건드리지 않으므로 ON 으로 되돌리면 활성이고 노출 기간인 광고만 다시 보인다. 값이 실제로 바뀔 때만 `ad_settings_history` 에 감사 로그(`ads_enabled`/`ads_disabled`, 관리자 ID)를 남긴다. 방문자 응답에는 `ads_enabled`·응원 문구 비율만 포함한다. **한계:** 클라이언트 캐시(60초) 때문에 방문자 화면 반영은 최대 약 1분 걸리며, OFF 전환 전에 이미 발급된 서명 URL 은 최대 1시간 동안 유효하다.
- **PC 공통 상단·응원 문구.** 홈 헤더를 `SiteHeader` 로 추출하고 헤더 + 상단 슬림 슬롯을 `SiteTop` 으로 묶어, 홈과 `SiteShell` 을 쓰는 모든 PC 화면(게시판·피드·공지·문의·안내·쪽지·프로필·알림·나의 활동)에서 같은 헤더와 응원 문구 배너(높이 56px)를 보여 준다. 홈은 `SiteTop` 1개만 써서 중복이 없다. 광고 전체 OFF 이거나 유효한 광고가 없으면 응원 문구만 보이고, 응원 문구 비율(기본 100%, 관리자가 50:50 까지 설정)과 실제 노출이 일치한다. 모바일에는 PC 식 응원 문구·헤더를 추가하지 않았다(기존에도 모바일에는 응원 문구 슬롯이 없었고 홈 모바일 구성은 그대로 유지). 관리자·로그인·교사 인증 화면은 `SiteShell` 을 쓰지 않아 확장하지 않았다.

- **마이그레이션.** `supabase/migrations/20261204000000_step59_ads_notices_inquiries.sql`(`NOT_CONFIRMED`, 미적용, 위험 `GRANT, PROTECTED, RLS`). 테이블 11개(모두 RLS 활성·직접 권한 회수, 전체 광고 설정 감사 로그 `ad_settings_history` 포함), 비공개 Storage 버킷 `ad-banners`(2MB, jpeg/png/webp)와 정책 3개, 모두 `SECURITY DEFINER`·`search_path=''`·`auth.uid()` 검사인 RPC 23개(광고 8·공지 6·문의 6·대시보드 `admin_ops_overview` 등)와 Storage 정책용 판정 함수 2개를 만든다. 기존 테이블·정책은 바꾸지 않는다. 적용은 승인 헤더 기록 후 `db:plan` 토큰으로 `db:apply` 를 실행한다. 광고 이미지는 비공개 버킷이므로 승인 회원의 Storage 권한으로 만든 1시간짜리 서명 URL 로만 표시한다(이미 발급된 URL 은 광고 중단 후 최대 1시간 유효).
- **광고 위치.** 홈은 PC 4곳·모바일 상단 1곳, 공통 레이아웃(`SiteShell`: 게시판·피드·프로필·공지·문의 등)은 PC 상단·우측·하단과 모바일 상단을 둔다. **모바일 하단 고정 광고(`m_bottom`)는 없앴다.** 대신 모바일 게시글 목록에 `mobile_infeed` 광고를 누적 게시글 15개마다 1개 끼워 넣는다(14개→0, 15·16개→1, 30·31개→2). 적용 화면은 홈 통합피드·`/feed`(`IntegratedFeed`)와 자유·새내기·질문 게시판(`BoardPage`)이며, PC·게시글 상세·공지·마이페이지·관리자·오늘의 한 줄·익명라운지에는 넣지 않았다. 광고 행은 화면 행으로만 삽입되고 게시글 데이터·수·번호에 영향이 없으며, 페이지(10개씩)를 넘겨도 누적 위치 기준이라 중복·간격 변동이 없다. 중앙 광고는 홈 `오늘의 한 줄` 위 전용이다. 공통 레이아웃의 상단 슬림 칸은 응원 문구 또는 광고가 있을 때 보인다(PC 응원 문구는 홈 외 `SiteShell` 화면에도 표시). 광고가 없거나 권한이 없으면 아무것도(여백 포함) 렌더링하지 않는다.
- **광고(`/admin/ads`).** 제목·광고주 표시명·이미지·http(s) URL·노출 위치·KST 시작/종료·활성/즉시 중단·우선순위·미리보기·7일 일별 순노출/순클릭/CTR·등록·수정·중단 이력·상단 슬림 배너 응원 문구 비율 설정. 노출 여부는 서버 `now()` 로만 판단하므로 만료·예약은 크론 없이 반영된다. 통계는 (광고·회원·종류·KST 날짜)당 1회만 세는 일일 salt 해시 기준이라 노출·클릭 수는 **일별 순노출·순클릭**이며 CTR 도 같은 기준이다. 개인정보는 저장하지 않는다. 위치별로 1건만 노출하되 `mobile_infeed` 는 노출 중인 광고(우선순위 순, 최대 10건)를 인피드 칸 번호 순서로 돌려 쓰므로 광고 상품을 칸마다 따로 만들 필요가 없다. 인피드 노출은 광고가 화면에 50% 이상 보이고 이미지가 불러와졌을 때(`IntersectionObserver`)만 기록하며 같은 광고의 중복 요청은 막는다. 우측 사이드바의 익명라운지 고정은 STEP 62 범위로 구현하지 않았다.
- **공지(`/admin/notices`, 회원 `/notices`).** 작성·수정·게시/비게시·상단 고정(최대 3개)·KST 게시 기간·이력. 공지 본문은 이미지·동영상을 거부한다. 메뉴에 `공지사항`을 추가했다.
- **문의(`/admin/inquiries`, 회원 `/feedback/[tab]`).** 회원은 문의 작성과 본인 문의·답변만 조회(남의 문의와 없는 문의는 동일 오류). 관리자는 상태(미처리·처리 중·답변 완료)·유형 필터·검색·답변·내부 메모·이력을 다룬다. `admin_memo` 는 회원 RPC 에 없고 답변은 `answered` 일 때만 회원에게 보인다. 답변 알림은 구현하지 않았다. `/admin` 대시보드에 문의·광고·공지 카드를 추가했고(RPC 실패 시 해당 카드만 `미집계`) 기존 STEP 58 RPC 는 수정하지 않았다.
- **검증.** `scripts/step59-admin-ops.test.mjs`(29건: 인피드 경계 14/15/16/30/31개·페이지 경계·광고 0건/비활성/조회 실패·모바일 하단 제거·PC 4곳 유지·PC 공통 상단·전체 OFF 기본값/서버 차단/관리자 전용/감사 로그/OFF 응답 파싱/관리자 스위치)·`public-discovery`(20건)·`attachment-regression`(27건, `next/dynamic` 모킹 보완)·`header-profile-menu`·`my-activity`·`direct-messages`·`notifications*`(헤더가 `SiteHeader` 로 이동한 데 맞춰 읽는 파일만 변경, 단언 유지) 통과, `db:lint`(11개 파일 통과, STEP 59 만 `NOT_CONFIRMED`), `db:plan`(적용 대상 이 파일 1건), `tsc --noEmit`, `next build` 통과. 사전 실패(이번 변경과 무관): `profile-extras` 1건("auth: redirects home…"), `free-board-integration`(`next/dynamic` 모킹 보완으로 45건 중 34건 통과, 남은 11건은 STEP 54 이후 `BoardPage` 저장 payload(`content_rich` 등)·세션 호출 구조 변경에 대한 낡은 기대값 — 단언은 약화하지 않음), `follow-step52-4`·`step53-3-access`·`step55-media`·`step56-reports` 각 1건(이전 STEP 헤더·문구 단언이 최신 상태와 불일치). **미검증:** 실DB RPC 정확성·전체 OFF 게이트·감사 로그·Storage 정책 실동작·성능·클릭 집계 보호, 실계정 PC/모바일 화면(공통 상단·인피드 광고 실제 노출·스크롤), Copilot 독립 실DB 검증. 관리자 등급(최고/일반) 구분은 없다.

> - **광고 개별 삭제(`20261206000000_step59_ad_delete.sql`, `CONFIRMED woojin-sim 2026-12-03`·운영 DB 미적용, 코드는 SQL 적용 후 사용).** `/admin/ads` 광고 항목의 '삭제' 버튼 → 확인창('이 광고 배너를 삭제하시겠습니까? 삭제하면 광고가 더 이상 노출되지 않으며 복구할 수 없습니다.') 확인 시에만 관리자 전용 RPC `admin_ad_delete` 로 **영구 삭제**한다(소프트 삭제 열을 만들면 조회·서명 URL·이벤트·목록 RPC 6개를 다시 교체해야 해 영구 삭제 + 이력 보존을 택함). 삭제 전 `ad_banner_history` 에 `delete` 이력(삭제 직전 행 전체 snapshot: ID·제목·위치·일정·이미지 경로, 관리자 ID, 시각)을 남기고, 이력·일별 통계는 지우지 않도록 두 테이블의 `ad_id` 외래키만 제거한다(광고 ID 는 identity 라 재사용되지 않음). 삭제된 광고는 행이 없어 조회·새 서명 URL·노출/클릭 기록·관리자 목록에서 빠지며 전체·위치별 ON/OFF 와 다른 광고는 바뀌지 않는다. 같은 이미지를 쓰는 다른 광고가 없을 때만 RPC 가 경로를 돌려주고, 화면이 기존 Storage 정책(관리자·미참조)으로 파일을 지운다(실패하면 안내하고 고아 파일로 남음). **Storage 정리 재처리:** 관리자 전용 RPC `admin_ad_orphan_images`(삭제 이력의 경로 중 파일이 남아 있고 어떤 광고도 쓰지 않는 것만 반환, 파일 삭제는 하지 않음)와 `/admin/ads` 의 '남은 이미지 정리' 버튼으로 다시 정리한다. 중복 삭제는 `ad_not_found` → '이미 삭제된 광고입니다'. **한계:** 삭제 전에 발급된 서명 URL 은 최대 1시간 유효하며, DB 삭제 성공 후 네트워크 오류로 파일 정리를 못 하면 고아 이미지가 남을 수 있다. 테스트 `scripts/step59-ad-delete.test.mjs`(7건, 정적·로직), 실DB·실화면은 미검증.
> - **움직이는 광고·응원 배너 관리(`20261207000000_step59_motion_ads_cheer.sql`, `CONFIRMED woojin-sim 2026-12-03`·운영 DB 미적용 · `db:plan` 적용 대상은 `20261206…` 삭제 SQL → 이 파일 2건 순서, 코드는 SQL 적용 후 사용; Copilot 검증은 로컬 정적 테스트와 MCP 읽기 전용 메타데이터 대조까지이며 실DB 쓰기·실브라우저 애니메이션은 미검증).** ① **GIF·Animated WebP 는 기존에 미지원**이어서 추가했다: 경로 CHECK·Storage insert 정책·`admin_ad_save` 경로 검증에 `gif` 를 넣고 버킷을 5MB·`image/gif` 허용으로 올렸다(읽기 정책·비공개·1시간 서명 URL 은 그대로). 한도는 JPG·PNG·정지 WebP 2MB, GIF·Animated WebP(WebP VP8X 애니메이션 비트로 판별) 5MB 이며 GIF 는 `GIF87a/89a` 매직바이트, 화면 검사 + DB(`admin_ad_save` 가 실제 Storage 객체 크기 확인)가 함께 막는다. 이미지 변환·재인코딩 없이 서명 URL 원본을 `<img>` 로 표시해 애니메이션이 유지되고(PC 4곳·모바일 상단·인피드 동일 `AdImage`), 화면 움직임 줄이기 설정(`prefers-reduced-motion`)에서는 첫 장면 정지 이미지로 대체한다. 관리자 화면에 점멸(1초 3회 초과 금지)·빠른 전환 회피 안내를 넣었고, 2~3회 반복 후 정지는 파일 자체 설정에 달려 있어 보장하지 않는다(MP4·HTML5·외부 SDK 없음). ② **응원 배너 관리:** `cheer_messages`·`cheer_message_history`(RLS·직접 권한 회수, 이력은 외래키 없이 보존), 관리자 전용 RPC `admin_cheer_list/save/delete`(등록·수정·삭제·순서·활성 전환·이력, 최대 20개, advisory lock 으로 동시 요청 직렬화), `ad_get_active` 응답에 활성 문구(`cheer_messages`)만 추가(전체 광고 OFF 여도 내려감). 기존 4개 문구를 시드로 넣어(고유 인덱스 `cheer_messages_message_uniq` + `on conflict do nothing` 으로 중복 방지) 적용 직후 화면이 같다. PC 상단 56px 슬롯은 문구가 여러 개면 6초 간격 페이드 전환, 문구·광고가 모두 없으면 슬롯 제거, 모바일 변경 없음. `/admin/ads` 의 '응원 배너 관리'(`CheerAdmin`)에서 미리보기·이력 확인. 테스트 `scripts/step59-motion-cheer.test.mjs`(10건). 실DB·실화면·실제 GIF 업로드는 미검증.
> - **광고 삭제 SQL 안전성 검토(정적):** FK 제거는 `ad_banner_history`·`ad_banner_daily_stats` 의 `ad_id` 두 개뿐이고 행은 지우지 않아 통계·감사 기록이 보존된다. 광고 ID 는 identity 라 재사용되지 않는다. 삭제 중 노출 집계가 겹치면 고아 통계 행이 생길 수 있으나 FK 가 없어 오류는 없다. Storage 정리에 실패하면 고아 이미지가 남고(방문자 비노출) 관리자 전용 `admin_ad_orphan_images` 와 '남은 이미지 정리' 버튼으로 다시 정리할 수 있다(실동작 미검증).

## STEP 60-1 관리자 센터 통합 (로컬 구현, 신규 SQL 없음)

- **진입 메뉴 통합.** 프로필 메뉴의 '관리자 대시보드'(`/admin`)·'관리자 페이지'(`/admin/verifications`) 두 항목을 `/admin` 으로 가는 '관리자 센터' 하나로 합쳤다(`state.isAdmin` 일 때만 표시, 기존 `midhigh_admins` 조회 유지). `AdminNav` 첫 항목 라벨도 '관리자 센터'로 맞췄다.
- **`/admin` 시작 화면.** 제목을 '관리자 센터'로 바꾸고 영역별 바로가기(`src/lib/adminCenter.ts`)를 추가했으며, 기존 대시보드 집계(핵심 현황·문의·광고·공지·운영 우선순위·운영 통계)는 '운영 현황'으로 그대로 재사용한다. 영역: 회원 관리(`/admin/verifications`·`/admin/identity-checks`·`/admin/documents`), 신고·제재(`/admin/reports`·`/admin/appeals`), 콘텐츠·소통(`/admin/notices`·`/admin/inquiries`), 광고·홍보(`/admin/ads`, 응원 문구 관리 포함). 존재하지 않는 화면은 연결하지 않았고 기존 URL 은 바뀌지 않았다. 모바일 1열·PC 2열.
- **권한.** 메뉴 숨김은 편의 기능이며, 각 관리자 화면의 `midhigh_admins` 확인과 서버 RPC·RLS 검사는 그대로다. 신규 DB·RPC 없음.
- **테스트.** `header-profile-menu`·`step58-admin-dashboard`·`step59-admin-ops`(49건) 통과, `tsc --noEmit`·변경 파일 eslint 통과. 실제 브라우저 화면 검증은 미수행.
- **이월.** 운영 자동화(STEP 60-2 이후)는 이번 범위가 아니다.

## STEP 60-2 처리할 업무 집계·우선 확인 (로컬 구현, 신규 SQL 없음)

- **재사용.** `admin_dashboard_summary`·`admin_dashboard_priority`(STEP 58)·`admin_ops_overview`(STEP 59) 결과와 `adminDashboard.ts` 파서를 그대로 쓴다. 새 RPC·마이그레이션 없음(최신 마이그레이션은 `20261207…`).
- **`/admin` '처리할 업무'(`src/lib/adminWorkQueue.ts`).** 5개 업무를 건수·가장 오래된 건의 대기 시간·관리 화면 링크로 보여 준다. 교사 인증 승인 대기=`teacher_verification_requests.status='pending'`, 신고 미처리=`content_reports.status='pending'`(검토 중·개인정보 사유 건수는 보조 문구), 이의신청 미처리=`sanction_appeals.status='open'`, 회원 문의 미답변=`member_inquiries.status='open'`(처리 중 건수는 보조 문구). **신원 확인 미처리**만 기존 집계에 없어 관리자 화면(`/admin/identity-checks`)과 같은 테이블에서 대기 신청의 `id·created_at` 과 `teacher_identity_checks.request_id` 만 읽어 '확인 기록 없는 대기 신청'을 센다(대기 신청 200건 초과 시 건수를 단정하지 않고 조회 실패로 표시, 신청자·본문 정보 없음). 같은 신청이므로 교사 인증 대기와 합산하지 않는다고 화면에 표시했다.
- **표시 상태.** 0건=`0건 · 처리 완료`, 집계 실패=`조회 실패`(0 과 구분, 해당 업무만), 건수>0=건수+`가장 오래된 건 N 대기`. '오래 대기 N건(참고 기준)'은 STEP 58·59 가 이미 쓰는 기준(신고 48h·검토 중 168h·그 외 72h)을 재사용한 것으로 확정 SLA 가 아니다. 새 SLA·AI 심각도·자동 승인/제재/삭제/답변은 없다. 긴급 구분은 기존 신고 사유(`privacy`) 분류만 쓴다.
- **우선 확인.** 기존 '운영 우선순위' 목록을 '우선 확인'으로 바꾸고 신고·인증·이의신청·문의를 `kind+ref` 로 중복 제거한 뒤 우선순위(고위험 신고→오래 대기→일반) → 오래된 순으로 정렬한다. 신원 확인 건은 교사 인증 신청과 같은 건이라 목록에 따로 넣지 않는다. '처리할 업무'가 다루는 기존 카드 5개(교사 인증 대기·미처리 신고·검토 중 신고·미처리 이의신청·미처리 문의)는 중복 표시를 피해 핵심 현황 카드에서 뺐다(검토 중 신고·처리 중 문의 수는 업무 카드 보조 문구에 있다).
- **권한.** 관리자 확인·RPC·RLS 는 그대로이며 새로 열린 조회는 없다.
- **테스트.** `scripts/step60-2-work-queue.test.mjs`(5건)+`step58-admin-dashboard`·`header-profile-menu` 통과, `tsc --noEmit`·변경 파일 eslint 통과. 실DB 집계·실제 브라우저 화면은 미검증. 알림·스케줄러·재시도는 STEP 60-3.

## STEP 60-3 관리자 운영 알림·자동 정리 현황 (로컬 구현, 신규 SQL 없음)

- **재사용.** STEP 53 정리 체계(`teacher_retention_status` RPC·`teacher_retention_*`·`teacher_storage_cleanup_queue`·`teacher_document_purge_log`·`/api/teacher-document-retention`·`RetentionStatusPanel`)와 STEP 60-2 '처리할 업무' 집계. 새 테이블·RPC·마이그레이션 없음(최신은 `20261207…`). 기존 알림(`notifications`)은 일반 회원용이라 관리자 알림에 쓰지 않았다.
- **`/admin` 운영 알림(`AdminOpsAlerts`, `src/lib/adminOpsAlerts.ts`).** ① 장기 미처리=기존 집계의 '참고 기준 초과' 건수(확정 SLA 아님) ② 신규=이 브라우저의 '확인함' 시점 대비 대기 건수 **순증가**(접수·처리가 섞이면 실제 접수 수와 다를 수 있음). 마지막 확인은 `localStorage` 스냅샷(건수·시각만, 업무당 1개 덮어쓰기)이라 반복 조회로 알림이 쌓이지 않고 서버·다른 기기와 공유되지 않는다. 신원 확인 미처리는 교사 인증 신청과 같은 건이라 신규 알림에서 제외, 조회 실패는 알림이 아님. 항목 클릭 시 기존 처리 화면으로 이동. 이메일·문자·푸시 없음.
- **`/admin` 자동 정리 현황(`AdminCleanupStatus`, 읽기 전용).** `teacher_retention_status`(관리자 전용)의 건수·마지막 실행·경고를 표시하고 오류는 권한 없음(42501)/조회 실패/0건으로 구분한다. 실패는 '자동 재시도 대기'와 '3회 이상 실패(수동 확인)'로 나눠 보인다. **실제 삭제 실행 버튼은 없다.** '정리 대상 미리보기'는 dry-run(`mode` 미지정 POST)이라 삭제·실행 기록을 남기지 않는다. 승인된 재처리 절차는 기존 `/admin/verifications` 패널에 그대로 있다.
- **정리 정책 대조(STEP 53 SQL 변경 없음).** 심사 완료(approved/rejected) 서류만 파기 후보, pending 은 대기 기간만으로 삭제하지 않음, 다른 활성 신청·미소비 업로드와 경로를 공유하면 제외, 임시 업로드는 유예 23시간+스케줄러 1시간=24시간 이내, 경로 형식 검사와 중복 실행 방지(advisory lock·15분 실행 잠금), 성공은 Storage 부재 확인 후에만 기록. 게시글 첨부·광고 이미지·일반 `storage_cleanup_queue` 는 대상 아님.
- **보류·한계.** 실삭제 스케줄러·환경변수(`TEACHER_DOC_RETENTION_EXECUTE`) 활성화는 운영자 승인 전까지 하지 않음(실삭제 미실행 상태). 영구 실패 항목은 중단 상태 없이 백오프(최대 24시간)로 재시도되며 3회 이상이면 경고만 한다(영구 실패 자동 중단·알림 영속 저장·서버 공유 읽음 상태는 신규 SQL 필요라 보류). 관리자 알림 서버 저장이 필요하면 별도 마이그레이션으로 논의한다.
- **테스트.** `scripts/step60-3-admin-alerts.test.mjs`(8건)+`step60-2`·`step59-admin-ops` 합계 42건 통과, `tsc --noEmit`·변경 파일 eslint 통과. 실제 브라우저·실DB(`teacher_retention_status` 응답) 검증은 미수행.

## STEP 60 최종 상태 (GitHub 반영, 신규 SQL·운영 DB 변경 없음)

- **범위.** 60-1 관리자 센터 통합(`88f80a0`), 60-2 처리할 업무 집계(`1aa9bf9`), 60-3 운영 알림·자동 정리 현황(`5c203e6`). 위 세 절의 '로컬 구현' 표기는 작성 당시 기준이며 이 절에서 GitHub 반영 상태로 갱신한다.
- **운영자 확인.** 운영자가 `/admin` 의 주요 화면과 기능이 정상 작동함을 확인했다(확인 범위는 운영자 보고 기준). 관련 정적 테스트·`tsc --noEmit`·변경 파일 eslint 통과.
- **미검증(유지).** ① 실DB 집계 정확성 ② 일반 회원의 관리자 경로 접근 차단 실검증 ③ 인증 서류 정리 dry-run 결과 정확성 ④ 자동 삭제 실행 및 스케줄러 활성화(미실행·미설정) ⑤ 영구 실패 재시도 중단 정책(미구현, 신규 SQL 필요) ⑥ 관리자 알림은 브라우저 `localStorage` 기반이며 서버·다른 기기와 공유되지 않고 정확한 신규 접수 건수와 다를 수 있음.
- **다음.** STEP 61(회원 등급·PC 우측 사이드바·광고 슬롯 규격), STEP 62(전체 디자인 개선).

## STEP 61-1 회원 5단계 등급·자동 승급 (운영 DB 적용 완료)

- 등급: 새내기(가입 즉시) → 이음 → 나눔 → 울림 → 으뜸. 조건은 등급별 AND이며 이전 조건을 누적 포함한다(`src/lib/memberLevels.ts` ↔ SQL `member_level_for`, 테스트로 일치 확인).
- 신규 SQL: `supabase/migrations/20261208000000_step61_member_levels.sql` — **`CONFIRMED woojin-sim 2026-12-04`, 운영 DB 적용 완료**(원격 15건 일치).
  - 테이블 `member_attendance`·`member_levels`·`member_level_history`: RLS 활성, 정책 없음, anon·authenticated 직접 권한 회수.
  - 내부 함수(`member_level_refresh` 등)는 EXECUTE 를 열지 않고, 클라이언트 RPC 는 `member_level_checkin`·`member_level_get_mine`·`member_levels_get` 3개뿐이다(전부 `auth.uid()` 기반·승인 회원만).
  - 승급은 회원별 advisory lock 으로 직렬화하며 올릴 때만 이력을 기록한다. **자동 강등은 구현하지 않았다.**
  - 글·댓글·좋아요·구독 INSERT 트리거가 해당 회원을 재산정한다(오류는 삼켜 저장을 막지 않는다). 기존 회원은 출석 기록이 쌓인 뒤 활동·본인 등급 조회 시 재산정되고, 과거 출석은 소급 생성하지 않는다.
  - 집계는 `public` 의 일반 게시판(free·welcome·question) 숨김 아닌 글·댓글, 승인 회원이 누른 본인 외 좋아요, 승인 회원의 타인 구독만 센다. 익명게시판 스키마는 읽지도 참조하지도 않는다.
- 화면: 일반 게시판 작성자 칩(`AuthorChip`)·통합피드·프로필 닉네임 옆 등급 표시, 본인 프로필의 현재 등급·다음 등급 진행률, 공통 상단(`SiteHeader`)의 하루 1회 출석 호출. 익명게시판에는 표시하지 않는다.
- 배지: 확정된 배지 이미지·디자인이 저장소에 없어 **중립 텍스트 임시 표시**(`MemberLevelBadge`)를 쓴다. 디자인 확정 전이며 이 컴포넌트만 교체하면 된다.
- 검증: 정적 테스트 15건·`tsc`·변경 파일 eslint·`db:lint`·`db:plan` 통과. **미검증**: 실DB 적용 및 RPC·트리거 동작, 실제 브라우저 표시, 동시 요청 실측, 승급 알림(기존 `notifications` 제약상 안전하게 연동 불가하여 보류).
- 운영자 확정 정책(2026-12-04): 자유·가입인사·질문 글 포함, 공지·오늘의 한 줄 제외, 댓글·답글(본인 글 댓글 포함) 포함, 타인에게 받은 승인 회원의 글 좋아요만 인정(댓글 좋아요 기능 없음), 승인 교사의 구독만 인정, KST 하루 1회 출석, 자동 강등 없음, 익명 활동 전체 제외. 댓글은 숨김 아닌 일반 게시판 글에 단 숨김 아닌 댓글만 센다(숨김 해제는 다음 재산정 때 반영, 강등 없음). 아직 미정: 승급 알림, 배지 자산.

## STEP 61-2 창립 명예·특별명예 칭호 (로컬 구현, 운영 DB 미적용)

- 신규 SQL: `supabase/migrations/20261209000000_step61_honor_titles.sql` — **`NOT_CONFIRMED`, 운영 DB 미적용**. `db:plan` 적용 대상은 이 1건뿐이며 적용된 15건은 수정하지 않았다.
- **창립 명예**(일반 등급과 별개): 일반 게시글 20개 이상 AND 일반 댓글 100개 이상을 먼저 달성한 승인 회원 최초 30명. 지표는 STEP 61-1 `member_level_metrics`(숨김·익명 제외)를 그대로 재사용한다.
  - 판정은 기존 61-1 글·댓글 트리거 함수(`member_level_trg_author`)를 `create or replace` 로 확장해 수행한다(새 트리거 없음, 등급 갱신과 오류를 서로 격리, 저장을 막지 않음). 실패해도 다음 글·댓글 작성 때 다시 판정된다.
  - 30명 상한: 전역 advisory lock + `seq` 기본키(1~30) check + `user_id` unique. 부여 후 회수·삭제 코드는 없고, 탈퇴 시에도 기록은 남고 `user_id`만 비운다. 달성 시각·순번과 도배 검토용 근거(달성 시 글·댓글 수, 직전 24시간 활동량)를 기록하며 **자동 박탈은 없다**.
  - **소급 선정 없음**: 삭제·숨김·승인 시점 이력으로 과거 달성 순서를 증명할 수 없어 SQL 적용 이전 활동은 판정하지 않는다. 운영 DB 읽기 전용 조회 결과(작성 시점 기준) 20/100을 충족한 회원은 없었다(최대 글 20·최대 댓글 4).
- **특별명예**: 수상 기록 테이블(`member_honor_special_awards`, 연 10명 트리거·동일 연도 중복 unique)과 관리자 전용 연간 원자료 조회(`admin_honor_annual_activity`, KST 연도 경계, 점수·순위 없음)만 제공한다. **수상자 확정(수여) 기능은 보류**: 점수 가중치·동점 처리·표시 기간·회수 정책이 미확정이다. 연간 확정은 일반 등급 승급과 독립이다.
- 보안: 새 테이블 RLS·정책 0·직접 권한 회수, 모든 SECURITY DEFINER 함수 `search_path=''`, 내부 함수 EXECUTE 없음. 클라이언트에 열린 RPC는 `member_honors_get`(승인 회원, 창립 명예 보유 여부만 반환)와 관리자 RPC 2개(`admin_honor_overview`·`admin_honor_annual_activity`, `midhigh_admins` 서버 재검증)뿐이다. 익명게시판 스키마는 읽지도 참조하지도 않으며 익명 화면에는 칭호를 표시하지 않는다.
- 화면: 일반 게시판 작성자 칩·통합피드·프로필에 텍스트 칭호 `창립 명예`(`MemberHonorBadge`, 등급 배지와 분리), 관리자 `/admin/honors`(창립 명예 현황 N/30·순번·달성 시각, 특별명예 연간 원자료·수상 기록, 조회 전용)를 `/admin` 센터·`AdminNav`에 연결했다.
- 검증: 정적 테스트 11건(+변경 영향 테스트)·`tsc`·변경 파일 eslint·`db:lint`·`db:plan` 통과. **미검증**: 실DB 적용 및 함수·트리거 실행(로컬 DB 없음, SQL 문법·동시성 미실측), 실제 브라우저 표시, 승인 회원의 실제 칭호 부여, 관리자 화면 실제 동작.
- 운영자 확정 필요: 특별명예 점수 가중치·동점 처리·확정 방식·표시 기간·회수 정책, 창립 명예 의심 사례 검토 절차, 칭호 배지 디자인(STEP 62).

## SQL 마이그레이션 자동화 (STEP 54~, 원격 연결·기준선 등록 완료)

`supabase/` 폴더(CLI 구조)와 `npm run db:new | db:lint | db:status | db:plan | db:apply` 로 SQL 을 파일 기반으로 관리한다. 원격 적용은 운영자 승인(헤더 `CONFIRMED`)과 `db:plan` 이 출력하는 승인 토큰이 있어야 하며, Copilot 은 `db:lint` 까지만 실행한다. 기존 `scripts/sql/*.sql`(STEP 40~53, 수동 적용·게이트 `NOT_CONFIRMED`)은 옮기거나 재실행하지 않는다. 전체 절차·최초 연결 방법은 [docs/sql-migration-workflow.md](docs/sql-migration-workflow.md).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
