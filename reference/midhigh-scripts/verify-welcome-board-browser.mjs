// STEP 38 welcome-board browser write-flow check (create -> list/search -> edit -> other-user view/profile -> delete).
// Isolated Chrome contexts, ONLY test accounts A/B. Writes one [STEP38-TEST] post per viewport (no comments, likes or follows),
// deletes it through the UI; fallback cleanup removes only posts matching this run's id AND author A.
// Required: MIDHIGH_BROWSER_BASE_URL (local server), MIDHIGH_TEST_USER_A_*/B_*, NEXT_PUBLIC_SUPABASE_*,
//           MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-POSTS-ONLY
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

delete process.env.SUPABASE_SECRET_KEY;
const env = process.env;
const base = env.MIDHIGH_BROWSER_BASE_URL;
const needed = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "MIDHIGH_TEST_USER_A_EMAIL", "MIDHIGH_TEST_USER_A_PASSWORD", "MIDHIGH_TEST_USER_B_EMAIL", "MIDHIGH_TEST_USER_B_PASSWORD"];
if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP38-TEST-POSTS-ONLY" || !base || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base) || needed.some((n) => !env[n])) {
  console.log("BLOCKED 승인 값, 로컬 서버 주소, 시험 계정 환경변수가 필요합니다.");
  process.exit(2);
}

const results = [];
const report = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};
const authOpts = { auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, authOpts);
const { data: login, error: loginError } = await db.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_A_EMAIL, password: env.MIDHIGH_TEST_USER_A_PASSWORD });
if (loginError || !login.user) {
  console.log("BLOCKED 시험 계정 A 로그인 실패");
  process.exit(2);
}
const idA = login.user.id;
const runId = randomBytes(5).toString("hex");

async function signIn(page, email, password) {
  await page.goto(`${base}/auth`, { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("heading", { name: "로그인 완료" }).waitFor({ timeout: 20000 });
}

const findPosts = (like) => db.from("posts").select("id, author_id, title, board_type, category, subcategory").eq("author_id", idA).like("title", like);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [label, viewport, tag] of [["PC 1280px", { width: 1280, height: 800 }, "pc"], ["모바일 375px", { width: 375, height: 812 }, "m"]]) {
    const title = `[STEP38-TEST] ${runId} ${tag}`;
    const contextA = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const contextB = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const page = await contextA.newPage();
    page.on("dialog", (dialog) => dialog.accept());
    let postId = null;
    let step = "setup";
    try {
      await signIn(page, env.MIDHIGH_TEST_USER_A_EMAIL, env.MIDHIGH_TEST_USER_A_PASSWORD);
      await page.goto(`${base}/board/welcome`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "가입인사", level: 1 }).waitFor({ timeout: 20000 });
      const tabs = await page.getByRole("group", { name: "자유게시판 주제" }).count();
      report(`${label}: 가입인사 목록 표시, 자유게시판 분류 탭 없음, 가로 넘침 없음`, tabs === 0 && (await noOverflow(page)));

      step = "create";
      await page.getByRole("button", { name: "+ 글쓰기" }).click();
      const form = page.locator("form", { has: page.getByRole("button", { name: "등록하기" }) });
      await form.getByPlaceholder("예: 안녕하세요, 새로 왔어요!").fill(title);
      await form.locator("textarea").fill("STEP38 browser write flow");
      const noCategory = (await form.locator("select").count()) === 0 && (await form.locator('input[type="file"]').count()) === 0;
      const notice = await page.getByText(/개인을 특정할 수 있는 정보/).count();
      report(`${label}: 작성 폼에 분류·첨부 없음, 개인정보 안내 표시`, noCategory && notice > 0);
      await form.getByRole("button", { name: "등록하기" }).click();
      await page.getByText(/가입인사가 등록되었습니다/).first().waitFor({ timeout: 20000 }).catch(() => {});
      const created = await findPosts(`${title}%`);
      postId = created.data?.[0]?.id ?? null;
      report(`${label}: 작성 저장 (board_type welcome, 분류 NULL)`, created.data?.length === 1 && created.data[0].board_type === "welcome" && created.data[0].category === null && created.data[0].subcategory === null);
      if (!postId) throw new Error("created post not found");

      step = "search";
      await page.getByRole("button", { name: "← 목록으로" }).click();
      await page.locator('input[name="q"]').fill(title);
      await page.getByRole("button", { name: "검색", exact: true }).click();
      const heading = page.getByRole("heading", { name: title, level: 3 });
      await heading.waitFor({ timeout: 15000 });
      report(`${label}: 검색으로 새 글 조회`, true);

      step = "edit";
      await heading.click();
      await page.getByRole("button", { name: "수정", exact: true }).click();
      const edit = page.locator("form", { has: page.getByRole("button", { name: "수정 저장" }) });
      const editNoCategory = (await edit.locator("select").count()) === 0;
      await edit.locator("input[type=text]").fill(`${title} edited`);
      await edit.getByRole("button", { name: "수정 저장" }).click();
      await page.getByText("게시글이 수정되었습니다.").first().waitFor({ timeout: 20000 }).catch(() => {});
      const edited = await db.from("posts").select("title, board_type, category").eq("id", postId).single();
      report(`${label}: UI 수정 저장 (분류 입력 강제 없음, board_type 유지)`, editNoCategory && edited.data?.title === `${title} edited` && edited.data?.board_type === "welcome" && edited.data?.category === null);

      step = "other-user";
      const pageB = await contextB.newPage();
      await signIn(pageB, env.MIDHIGH_TEST_USER_B_EMAIL, env.MIDHIGH_TEST_USER_B_PASSWORD);
      await pageB.goto(`${base}/board/welcome?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(`${title} edited`).first().waitFor({ timeout: 20000 });
      const noOwnerButtons = (await pageB.getByRole("button", { name: "수정", exact: true }).count()) === 0 && (await pageB.getByRole("button", { name: "삭제", exact: true }).count()) === 0;
      const hasComment = (await pageB.locator("textarea#comment").count()) === 1;
      const profileLink = pageB.locator('a[href^="/profile/"]').first();
      const hasProfileLink = (await profileLink.count()) > 0;
      report(`${label}: B 화면 - 수정·삭제 버튼 없음(참고용), 댓글 입력·작성자 프로필 링크 표시, 가로 넘침 없음`, noOwnerButtons && hasComment && hasProfileLink && (await noOverflow(pageB)));

      const freeDeepLink = await pageB.goto(`${base}/board/free?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText("해당 게시글을 찾을 수 없거나 열람 권한이 없습니다").first().waitFor({ timeout: 20000 });
      report(`${label}: 자유게시판 경로로는 가입인사 글이 열리지 않음`, freeDeepLink !== null);

      await pageB.goto(`${base}/profile/${idA}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(`${title} edited`).first().waitFor({ timeout: 20000 });
      const profilePostLink = pageB.locator(`a[href="/board/welcome?post=${postId}"]`);
      report(`${label}: A 공개 프로필 게시글 탭에 가입인사 글 표시·가입인사 링크`, (await profilePostLink.count()) === 1 && (await pageB.getByText(/가입인사 ·/).count()) > 0 && (await noOverflow(pageB)));

      await pageB.goto(`${base}/feed`, { waitUntil: "domcontentloaded" });
      await pageB.getByText("전체", { exact: true }).first().waitFor({ timeout: 20000 });
      await pageB.waitForTimeout(2500);
      report(`${label}: 통합피드(전체)에는 가입인사 글 미노출`, (await pageB.getByText(`${title} edited`).count()) === 0);

      step = "delete";
      await page.getByRole("button", { name: "삭제", exact: true }).click();
      await page.getByText("게시글이 삭제되었습니다.").first().waitFor({ timeout: 20000 }).catch(() => {});
      const gone = await db.from("posts").select("id").eq("id", postId);
      report(`${label}: UI 삭제 후 DB에서 제거`, gone.data?.length === 0);
    } catch (error) {
      report(`${label}: 작성·수정 흐름 실행`, false, `${error?.name ?? "Error"} at ${step}`);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  }
} finally {
  await browser.close();
  const left = await findPosts(`[STEP38-TEST] ${runId}%`);
  const ids = (left.data ?? []).filter((row) => row.author_id === idA).map((row) => row.id);
  if (ids.length) await db.from("posts").delete().in("id", ids).eq("author_id", idA);
  const after = await findPosts(`[STEP38-TEST] ${runId}%`);
  report("이번 실행 시험 글 잔여 0건", after.data?.length === 0, ids.length ? `${ids.length}건 대체 정리` : "UI 삭제로 정리됨");
  await db.auth.signOut();
}
process.exit(results.every(Boolean) ? 0 : 1);
