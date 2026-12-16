// STEP 38 welcome-board communication browser check (comment, like, follow -> following feed -> unfollow).
// Isolated Chrome contexts, ONLY test accounts A/B, publishable key. One [STEP38-TEST] post (created by A through the member
// session) and one comment (via the UI by B) per viewport; everything is removed by exact IDs created in this run.
// Required: MIDHIGH_BROWSER_BASE_URL (local server), MIDHIGH_TEST_USER_A_*/B_*, NEXT_PUBLIC_SUPABASE_*,
//           MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-SOCIAL
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

delete process.env.SUPABASE_SECRET_KEY;
const env = process.env;
const base = env.MIDHIGH_BROWSER_BASE_URL;
const needed = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "MIDHIGH_TEST_USER_A_EMAIL", "MIDHIGH_TEST_USER_A_PASSWORD", "MIDHIGH_TEST_USER_B_EMAIL", "MIDHIGH_TEST_USER_B_PASSWORD"];
if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP38-TEST-SOCIAL" || !base || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base) || needed.some((n) => !env[n])) {
  console.log("BLOCKED 승인 값, 로컬 서버 주소, 시험 계정 환경변수가 필요합니다.");
  process.exit(2);
}

const results = [];
const report = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};
const authOpts = { auth: { persistSession: false, autoRefreshToken: false } };
const make = () => createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, authOpts);
const [dbA, dbB] = [make(), make()];
const [loginA, loginB] = await Promise.all([
  dbA.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_A_EMAIL, password: env.MIDHIGH_TEST_USER_A_PASSWORD }),
  dbB.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_B_EMAIL, password: env.MIDHIGH_TEST_USER_B_PASSWORD }),
]);
if (loginA.error || loginB.error || !loginA.data.user || !loginB.data.user) {
  console.log("BLOCKED 시험 계정 A/B 로그인 실패");
  process.exit(2);
}
const idA = loginA.data.user.id;
const idB = loginB.data.user.id;
const runId = randomBytes(5).toString("hex");
const followCount = async () => (await dbB.from("follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", idB).eq("following_id", idA)).count;
if ((await followCount()) !== 0) {
  console.log("BLOCKED B가 이미 A를 팔로우 중이어서 기존 관계 보호를 위해 중단합니다.");
  process.exit(2);
}

async function signIn(page, email, password) {
  await page.goto(`${base}/auth`, { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').click();
  await page.getByRole("heading", { name: "로그인 완료" }).waitFor({ timeout: 20000 });
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

const created = { posts: [], comments: [] };
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [label, viewport, tag] of [["PC 1280px", { width: 1280, height: 800 }, "pc"], ["모바일 375px", { width: 375, height: 812 }, "m"]].filter(([, , t]) => !env.MIDHIGH_BROWSER_ONLY || env.MIDHIGH_BROWSER_ONLY === t)) {
    const title = `[STEP38-TEST] ${runId} social ${tag}`;
    const touch = viewport.width < 500;
    const contextA = await browser.newContext({ viewport, hasTouch: touch });
    const contextB = await browser.newContext({ viewport, hasTouch: touch });
    let postId = null;
    let step = "setup";
    try {
      const post = await dbA.from("posts").insert({ author_id: idA, board_type: "welcome", title, content: "소통 기능 브라우저 시험" }).select("id").single();
      postId = post.data?.id ?? null;
      if (!postId) throw new Error("post create failed");
      created.posts.push(postId);

      const pageB = await contextB.newPage();
      pageB.on("dialog", (dialog) => dialog.accept());
      await signIn(pageB, env.MIDHIGH_TEST_USER_B_EMAIL, env.MIDHIGH_TEST_USER_B_PASSWORD);
      await pageB.goto(`${base}/board/welcome?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(title).first().waitFor({ timeout: 20000 });

      step = "comment";
      const commentText = `STEP38 댓글 ${runId} ${tag}`;
      await pageB.locator("textarea#comment").fill(commentText);
      await pageB.getByRole("button", { name: "댓글 등록" }).click();
      // 입력창 값이 비워지고 입력창 밖에 댓글이 나타날 때까지 기다린다(입력창 텍스트와 혼동 방지).
      step = "comment-submit";
      await pageB.waitForFunction(() => document.querySelector("textarea#comment")?.value === "", null, { timeout: 20000 });
      step = "comment-render";
      const shown = pageB.locator("body *:not(textarea)").filter({ hasText: commentText }).last();
      await shown.waitFor({ state: "visible", timeout: 20000 });
      step = "comment-db";
      const row = await dbB.from("comments").select("id, author_id, post_id, content").eq("post_id", postId).eq("author_id", idB);
      const mine = (row.data ?? []).filter((c) => c.content === commentText);
      if (mine[0]?.id) created.comments.push(mine[0].id);
      const overflowFree = await noOverflow(pageB);
      report(`${label}: B 댓글 화면 표시`, true);
      report(`${label}: B 댓글 DB 저장`, mine.length === 1, `postComments=${row.data?.length ?? "n/a"} exact=${mine.length} error=${row.error?.code ?? "none"}`);
      report(`${label}: 댓글 작성 후 가로 넘침 없음`, overflowFree);
      if (env.MIDHIGH_BROWSER_STOP_AFTER === "comment") continue;

      step = "like";
      const like = pageB.locator("button[aria-pressed]:has(svg)").first();
      await like.click();
      await pageB.locator("button[aria-pressed='true']:has(svg)").first().waitFor({ timeout: 15000 });
      const liked = await dbB.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("user_id", idB);
      await like.click();
      await pageB.locator("button[aria-pressed='false']:has(svg)").first().waitFor({ timeout: 15000 });
      const unliked = await dbB.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("user_id", idB);
      report(`${label}: B 좋아요 → 취소 (DB 반영)`, liked.count === 1 && unliked.count === 0);

      step = "follow";
      await pageB.getByRole("button", { name: "＋ 구독" }).click();
      await pageB.getByRole("button", { name: "구독 중 ✓" }).first().waitFor({ timeout: 15000 });
      report(`${label}: B가 A 팔로우 (DB 반영)`, (await followCount()) === 1);

      step = "following-feed";
      await pageB.goto(`${base}/feed/following`, { waitUntil: "domcontentloaded" });
      const item = pageB.getByRole("heading", { name: title, level: 2 });
      await item.waitFor({ timeout: 20000 });
      const badge = (await pageB.getByText(/가입인사 ·/).count()) > 0;
      const link = (await pageB.locator(`a[href="/board/welcome?post=${postId}"]`).count()) === 1;
      report(`${label}: 팔로잉 피드에 가입인사 글·게시판 라벨·원문 링크 표시, 가로 넘침 없음`, badge && link && (await noOverflow(pageB)));

      await pageB.goto(`${base}/feed`, { waitUntil: "domcontentloaded" });
      await pageB.getByRole("button", { name: "구독 중", exact: true }).first().click();
      await pageB.getByRole("heading", { name: title, level: 2 }).waitFor({ timeout: 20000 });
      report(`${label}: 통합피드의 팔로잉 탭에도 가입인사 글 표시`, true);
      await pageB.getByRole("button", { name: /^전체/ }).first().click();
      await pageB.waitForTimeout(2500);
      report(`${label}: 통합피드 전체 탭에는 가입인사 글 미노출`, (await pageB.getByRole("heading", { name: title, level: 2 }).count()) === 0);

      step = "unfollow";
      await pageB.goto(`${base}/feed/following`, { waitUntil: "domcontentloaded" });
      await item.waitFor({ timeout: 20000 });
      await pageB.locator("article", { has: item }).getByRole("button", { name: "구독 중 ✓" }).click();
      // STEP 52-5: 구독 탭에서 구독을 취소하면 목록이 다시 불러와져 해당 글이 사라진다.
      await item.waitFor({ state: "detached", timeout: 15000 });
      const afterUnfollow = await followCount();
      await pageB.goto(`${base}/feed/following`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(/아직 구독한 선생님이 없습니다|구독한 선생님의 게시글이 없습니다/).first().waitFor({ timeout: 6000 }).catch(() => {});
      await pageB.waitForTimeout(1500);
      report(`${label}: 팔로우 해제 후 DB 반영, 팔로잉 피드에서 가입인사 글 제외`, afterUnfollow === 0 && (await pageB.getByRole("heading", { name: title, level: 2 }).count()) === 0);

      step = "author-view";
      const pageA = await contextA.newPage();
      await signIn(pageA, env.MIDHIGH_TEST_USER_A_EMAIL, env.MIDHIGH_TEST_USER_A_PASSWORD);
      await pageA.goto(`${base}/board/welcome?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageA.getByText(commentText).first().waitFor({ timeout: 20000 });
      const noCommentDelete = (await pageA.locator("button.text-xs", { hasText: "삭제" }).count()) === 0;
      report(`${label}: A 화면에서 B 댓글 표시, B 댓글 삭제 버튼 없음(참고용, RLS는 DB 검증)`, noCommentDelete);

      step = "delete-comment";
      await pageB.goto(`${base}/board/welcome?post=${postId}`, { waitUntil: "domcontentloaded" });
      await pageB.getByText(commentText).first().waitFor({ timeout: 20000 });
      await pageB.locator("button.text-xs", { hasText: "삭제" }).first().click();
      await pageB.getByText(commentText).first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
      const gone = await dbB.from("comments").select("id").eq("post_id", postId).eq("author_id", idB);
      report(`${label}: B 본인 댓글 UI 삭제 후 DB에서 제거`, gone.data?.length === 0);
    } catch (error) {
      report(`${label}: 소통 흐름 실행`, false, `${error?.name ?? "Error"} at ${step}: ${String(error?.message ?? "").split("\n").slice(0, 3).join(" | ").slice(0, 300)}`);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  }
} finally {
  await browser.close();
  // Cleanup limited to IDs created in this run (plus the B->A pair that was absent at start).
  await dbB.from("follows").delete().eq("follower_id", idB).eq("following_id", idA);
  for (const id of created.comments) await dbB.from("comments").delete().eq("id", id).eq("author_id", idB);
  for (const id of created.posts) {
    await dbB.from("post_likes").delete().eq("post_id", id).eq("user_id", idB);
    await dbA.from("posts").delete().eq("id", id).eq("author_id", idA).like("title", `[STEP38-TEST] ${runId}%`);
  }
  const leftPosts = await dbA.from("posts").select("id", { count: "exact", head: true }).eq("author_id", idA).like("title", `[STEP38-TEST] ${runId}%`);
  let leftOther = 0;
  for (const id of created.posts) {
    leftOther += (await dbA.from("comments").select("id", { count: "exact", head: true }).eq("post_id", id)).count ?? 0;
    // post_likes SELECT 는 본인 행만 허용되므로 A/B 각자의 본인 행을 합산한다 (글 삭제 후라 총개수 RPC 는 쓸 수 없음).
    leftOther += (await dbA.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", id).eq("user_id", idA)).count ?? 0;
    leftOther += (await dbB.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", id).eq("user_id", idB)).count ?? 0;
  }
  report("이번 실행 데이터 정리 (글·댓글·좋아요 잔여 0, 팔로우 시작 상태 복원)", leftPosts.count === 0 && leftOther === 0 && (await followCount()) === 0, `글 ${leftPosts.count} / 댓글·좋아요 ${leftOther}`);
  await Promise.all([dbA.auth.signOut(), dbB.auth.signOut()]);
}
process.exit(results.every(Boolean) ? 0 : 1);
