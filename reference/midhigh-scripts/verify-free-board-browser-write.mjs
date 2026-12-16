// STEP 37 browser write-flow check (create -> list/filter/search -> edit -> other-user view -> delete).
// Uses the isolated Chrome context and ONLY test accounts A/B. Writes one [STEP37-TEST] post per viewport,
// then deletes it through the UI; a fallback cleanup removes only posts matching this run's id AND author A.
// Required: MIDHIGH_BROWSER_BASE_URL (local server), MIDHIGH_TEST_USER_A_*/B_*, NEXT_PUBLIC_SUPABASE_*,
//           MIDHIGH_LIVE_WRITE_APPROVED=STEP37-TEST-POSTS-ONLY
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

delete process.env.SUPABASE_SECRET_KEY;
const env = process.env;
const base = env.MIDHIGH_BROWSER_BASE_URL;
const needed = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "MIDHIGH_TEST_USER_A_EMAIL", "MIDHIGH_TEST_USER_A_PASSWORD", "MIDHIGH_TEST_USER_B_EMAIL", "MIDHIGH_TEST_USER_B_PASSWORD"];
if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP37-TEST-POSTS-ONLY" || !base || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base) || needed.some((n) => !env[n])) {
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

const findPosts = (like) => db.from("posts").select("id, author_id, title, category, subcategory, board_type").eq("author_id", idA).like("title", like);

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [label, viewport, tag] of [["PC 1280px", { width: 1280, height: 800 }, "pc"], ["모바일 375px", { width: 375, height: 812 }, "m"]]) {
    const title = `[STEP37-TEST] ${runId} ${tag}`;
    const contextA = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const contextB = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const page = await contextA.newPage();
    page.on("dialog", (dialog) => dialog.accept());
    let postId = null;
    let step = "setup";
    try {
      await signIn(page, env.MIDHIGH_TEST_USER_A_EMAIL, env.MIDHIGH_TEST_USER_A_PASSWORD);
      await page.goto(`${base}/board/free`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "+ 글쓰기" }).click();
      const form = page.locator("form", { has: page.getByRole("button", { name: "등록하기" }) });
      await form.getByPlaceholder("제목을 입력하세요.").fill(title);
      await form.locator("textarea").fill("STEP37 browser write flow");

      await form.getByRole("button", { name: "등록하기" }).click();
      const categoryBlocked = await form.locator("select").first().evaluate((el) => !el.checkValidity());
      report(`${label}: 분류 미선택 시 작성 차단(필수 선택)`, categoryBlocked && (await findPosts(`${title}%`)).data?.length === 0);

      await form.locator("select").first().selectOption("information");
      await form.getByRole("button", { name: "등록하기" }).click();
      const topicBlocked = await form.locator("select").nth(1).evaluate((el) => !el.checkValidity());
      report(`${label}: 정보 공유 세부 분류 미선택 시 작성 차단(필수 선택)`, topicBlocked && (await findPosts(`${title}%`)).data?.length === 0);

      step = "create";
      await form.locator("select").nth(1).selectOption("teaching");
      await form.getByRole("button", { name: "등록하기" }).click();
      await page.getByText(/등록되었습니다/).first().waitFor({ timeout: 20000 }).catch(() => {});
      const created = await findPosts(`${title}%`);
      postId = created.data?.[0]?.id ?? null;
      report(`${label}: 작성 저장 (information/teaching, board_type free)`, created.data?.length === 1 && created.data[0].category === "information" && created.data[0].subcategory === "teaching" && created.data[0].board_type === "free");
      if (!postId) throw new Error("created post not found");

      step = "search";
      await page.getByRole("button", { name: "← 목록으로" }).click();
      const search = async (term) => {
        await page.locator('input[name="q"]').fill(term);
        await page.getByRole("button", { name: "검색", exact: true }).click();
      };
      const heading = page.getByRole("heading", { name: title, level: 3 });
      const group = page.getByRole("group", { name: "자유게시판 주제" });
      await search(title);
      await heading.waitFor({ timeout: 15000 });
      report(`${label}: 검색으로 새 글 조회`, true);
      await group.getByRole("button", { name: "정보 공유" }).click();
      await heading.waitFor({ timeout: 15000 });
      report(`${label}: 분류 + 검색 조합에서 새 글 표시`, true);
      await group.getByRole("button", { name: "일상 이야기" }).click();
      await page.getByText("검색 결과가 없습니다").waitFor({ timeout: 15000 });
      report(`${label}: 다른 분류에서는 새 글 미표시`, (await heading.count()) === 0);
      await group.getByRole("button", { name: "정보 공유" }).click();
      await heading.waitFor({ timeout: 15000 });

      step = "edit";
      await heading.click();
      await page.getByRole("button", { name: "수정", exact: true }).click();
      const edit = page.locator("form", { has: page.getByRole("button", { name: "수정 저장" }) });
      await edit.locator("select").first().selectOption("daily");
      const topicGone = (await edit.locator("select").count()) === 1;
      await edit.locator("input[type=text]").fill(`${title} edited`);
      await edit.getByRole("button", { name: "수정 저장" }).click();
      await page.getByText("게시글이 수정되었습니다.").first().waitFor({ timeout: 20000 }).catch(() => {});
      const edited = await db.from("posts").select("title, category, subcategory").eq("id", postId).single();
      report(`${label}: UI 수정 저장 (information → daily, 세부 분류 해제)`, topicGone && edited.data?.category === "daily" && edited.data?.subcategory === null && edited.data?.title === `${title} edited`);

      step = "other-user";
      const pageB = await contextB.newPage();
      await signIn(pageB, env.MIDHIGH_TEST_USER_B_EMAIL, env.MIDHIGH_TEST_USER_B_PASSWORD);
      await pageB.goto(`${base}/board/free?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(`${title} edited`).first().waitFor({ timeout: 20000 });
      const noOwnerButtons = (await pageB.getByRole("button", { name: "수정", exact: true }).count()) === 0 && (await pageB.getByRole("button", { name: "삭제", exact: true }).count()) === 0;
      report(`${label}: 계정 B 화면에서 A 글 수정·삭제 버튼 없음 (참고용, RLS는 별도 DB 검증)`, noOwnerButtons);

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
  // Fallback cleanup: only this run's posts authored by A.
  const left = await findPosts(`[STEP37-TEST] ${runId}%`);
  const ids = (left.data ?? []).filter((row) => row.author_id === idA).map((row) => row.id);
  if (ids.length) await db.from("posts").delete().in("id", ids).eq("author_id", idA);
  const after = await findPosts(`[STEP37-TEST] ${runId}%`);
  report("이번 실행 시험 글 잔여 0건", after.data?.length === 0, ids.length ? `${ids.length}건 대체 정리` : "UI 삭제로 정리됨");
  await db.auth.signOut();
}
process.exit(results.every(Boolean) ? 0 : 1);
