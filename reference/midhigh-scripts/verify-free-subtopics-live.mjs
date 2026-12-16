// STEP 40 live verification, part 2 (real Supabase, general sessions of test accounts A/B, publishable key only).
// Covers the steps the first run could not reach: free-board information sub-topics (student_records / other) via UI,
// cross-board URL isolation, sidebar persistence and UI delete. Budget left after run 1: question 1, free 2.
//   requires MIDHIGH_LIVE_WRITE_APPROVED=STEP40-TEST and MIDHIGH_BROWSER_BASE_URL (local server)
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

delete process.env.SUPABASE_SECRET_KEY;
const env = process.env;
const base = env.MIDHIGH_BROWSER_BASE_URL;
if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP40-TEST" || !base || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.log("BLOCKED 승인 값과 로컬 서버 주소가 필요합니다.");
  process.exit(2);
}
const PREFIX = "[STEP40-TEST]";
const CAP = { question: 1, free: 2 };
const used = { question: 0, free: 0 };
const results = [];
const report = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`); };
const info = (text) => console.log(`INFO ${text}`);

const dbA = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const loginA = await dbA.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_A_EMAIL, password: env.MIDHIGH_TEST_USER_A_PASSWORD });
if (loginA.error) { console.log("BLOCKED 시험 계정 A 로그인 실패"); process.exit(2); }
const idA = loginA.data.user.id;
const runId = randomBytes(5).toString("hex");
const titleOf = (label) => `${PREFIX} ${runId} ${label}`;
const created = [];
const followsBefore = (await dbA.from("follows").select("follower_id", { count: "exact", head: true })).count;
const waitDb = async (fn, ok, timeout = 20000) => {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { last = await fn(); if (ok(last)) return last; await new Promise((r) => setTimeout(r, 400)); }
  return last;
};
const sameCols = (row, t, g, s) => (row?.question_topic ?? null) === t && (row?.question_subject_group ?? null) === g && (row?.question_subject ?? null) === s;
const timeouts = [];
let browser = null;
try {
  // one question (budget: 1) used for cross-board isolation, sidebar and UI delete
  const qIns = await dbA.from("posts").insert({ author_id: idA, board_type: "question", title: titleOf("Q-iso"), content: `iso ${runId}`, question_topic: "school_record" }).select("id").single();
  if (qIns.data?.id) { used.question += 1; created.push(qIns.data.id); }
  report("DB INSERT: 격리 시험용 질문(생활기록부) 1건", !qIns.error && !!qIns.data?.id, qIns.error?.message ?? "");
  const qid = qIns.data.id;

  browser = await chromium.launch({ channel: "chrome", headless: true });
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  for (const [label, viewport, tag] of [["PC 1280px", { width: 1280, height: 800 }, "pc"], ["모바일 375px", { width: 375, height: 812 }, "m"]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(25000);
    page.on("dialog", (d) => d.accept());
    let step = "login";
    const bodyHas = async (text) => (await page.locator("body").innerText()).includes(text);
    const quiet = async () => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(1500); };
    try {
      await page.goto(`${base}/auth`, { waitUntil: "domcontentloaded" });
      await page.locator('input[type="email"]').fill(env.MIDHIGH_TEST_USER_A_EMAIL);
      await page.locator('input[type="password"]').first().fill(env.MIDHIGH_TEST_USER_A_PASSWORD);
      await page.locator('button[type="submit"]').click();
      await page.getByRole("heading", { name: "로그인 완료" }).waitFor({ timeout: 25000 });

      step = "free-create";
      if (used.free >= CAP.free) throw new Error("free budget exhausted");
      const sub = tag === "pc" ? { value: "student_records", label: "생활기록부" } : { value: "other", label: "기타" };
      const alt = tag === "pc" ? { value: "other", label: "기타" } : { value: "student_records", label: "생활기록부" };
      const fTitle = titleOf(`FREE-${tag}`);
      await page.goto(`${base}/board/free`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "+ 글쓰기" }).click();
      await page.locator("form input[type='text']").first().fill(fTitle);
      await page.locator("form textarea").first().fill(`자유 본문 ${runId} ${tag}`);
      const cat = page.locator("form select[name='category']");
      const topic = page.locator("form select[name='topic']");
      await cat.selectOption("daily");
      report(`${label}: 정보 공유 외 카테고리에서는 하위 분류 선택 UI 없음`, (await topic.count()) === 0);
      await cat.selectOption("information");
      const subOpts = await topic.locator("option").allInnerTexts();
      report(`${label}: 정보 공유 세부 주제 7개(생활기록부·기타 포함)`, subOpts.slice(1).join("|") === "수업|평가|생활기록부|공문·행정|복무·겸직|학급 운영|기타", subOpts.join("|"));
      await topic.selectOption(sub.value);
      await page.getByRole("button", { name: "등록하기" }).click();
      const frow = await waitDb(() => dbA.from("posts").select("id, board_type, category, subcategory, question_topic, question_subject_group, question_subject").eq("author_id", idA).eq("title", fTitle), (r) => (r.data?.length ?? 0) >= 1);
      const fid = frow.data?.[0]?.id ?? null;
      if (fid) { used.free += 1; created.push(fid); }
      report(`${label}: 자유게시판 UI 작성 → DB information/${sub.value} 저장(질문 컬럼 NULL)`, frow.data?.length === 1 && frow.data[0].board_type === "free" && frow.data[0].category === "information" && frow.data[0].subcategory === sub.value && sameCols(frow.data[0], null, null, null));
      if (!fid) throw new Error("free post not saved");
      await page.getByText(fTitle).first().waitFor();

      step = "free-filter";
      await page.goto(`${base}/board/free?${new URLSearchParams({ category: "information", topic: sub.value, q: `${runId} FREE-${tag}` })}`, { waitUntil: "domcontentloaded" });
      await page.getByText(fTitle).first().waitFor();
      report(`${label}: 정보 공유 > ${sub.label} 필터·검색 → 작성 글 조회`, /총 1개/.test(await page.locator("body").innerText()));
      await page.goto(`${base}/board/free?${new URLSearchParams({ category: "information", topic: alt.value, q: `${runId} FREE-${tag}` })}`, { waitUntil: "domcontentloaded" });
      await quiet();
      report(`${label}: 다른 하위 분류(${alt.label}) 필터에는 미노출`, !(await bodyHas(fTitle)));
      await page.goto(`${base}/board/free?${new URLSearchParams({ category: "daily", q: `${runId} FREE-${tag}` })}`, { waitUntil: "domcontentloaded" });
      await quiet();
      report(`${label}: 일상 카테고리 필터에도 미노출`, !(await bodyHas(fTitle)));
      report(`${label}: 자유게시판 가로 넘침 없음·사이드바 1개`, (await noOverflow(page)) && (await page.locator("aside:visible").count()) === 1);

      step = "free-edit";
      await page.goto(`${base}/board/free?post=${fid}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "수정", exact: true }).click();
      report(`${label}: 수정 화면에 information/${sub.value} 정확 표시`, (await cat.inputValue()) === "information" && (await topic.inputValue()) === sub.value);
      await topic.selectOption(alt.value);
      await page.getByRole("button", { name: "수정 저장" }).click();
      const fe = await waitDb(() => dbA.from("posts").select("category, subcategory").eq("id", fid).single(), (r) => r.data?.subcategory === alt.value);
      report(`${label}: 수정 저장 → DB 하위 분류 ${alt.value} 반영`, fe.data?.category === "information" && fe.data?.subcategory === alt.value);

      step = "isolation";
      await page.goto(`${base}/board/question?post=${fid}`, { waitUntil: "domcontentloaded" });
      await quiet();
      report(`${label}: 자유 글 ID를 질문게시판 주소로 열어도 표시되지 않음`, !(await bodyHas(fTitle)));
      await page.goto(`${base}/board/free?post=${qid}`, { waitUntil: "domcontentloaded" });
      await quiet();
      report(`${label}: 질문 글 ID를 자유게시판 주소로 열어도 표시되지 않음`, !(await bodyHas(titleOf("Q-iso"))));
      await page.goto(`${base}/board/welcome?post=${qid}`, { waitUntil: "domcontentloaded" });
      await quiet();
      report(`${label}: 질문 글 ID를 가입인사 주소로 열어도 표시되지 않음`, !(await bodyHas(titleOf("Q-iso"))));
      await page.goto(`${base}/board/question?post=${qid}`, { waitUntil: "domcontentloaded" });
      await page.getByText(titleOf("Q-iso")).first().waitFor();
      report(`${label}: 질문 글은 질문게시판 주소에서 정상 표시(생활기록부 라벨)`, await bodyHas("생활기록부"));
      const move = await dbA.from("posts").update({ board_type: "question" }).eq("id", fid).eq("author_id", idA).select("id");
      if (move.data?.length) await dbA.from("posts").update({ board_type: "free" }).eq("id", fid).eq("author_id", idA);
      const moved = move.error ? `${move.error.code} ${move.error.message}` : move.data?.length ? "accepted" : "0rows";
      // board_type has no UPDATE column grant for authenticated, so 42501 is the expected block. The
      // trigger:move path (23514 "moved into the question board") is unreachable with a member session and stays unverified.
      report(`${label}: 자유 글을 question으로 이동 UPDATE 차단(컬럼 GRANT 42501, trigger:move 경로는 미검증)`, !!move.error && move.error.code === "42501" && !move.data?.length, moved);

      step = "sidebar";
      const aside = () => page.locator("aside:visible");
      const toggle = () => aside().locator("button").first();
      const nav = () => aside().locator("nav");
      await page.goto(`${base}/board/question`, { waitUntil: "domcontentloaded" });
      await toggle().waitFor();
      if (!(await nav().isVisible())) await toggle().click();
      await toggle().click();
      let kept = !(await nav().isVisible());
      for (const path of ["/feed", `/profile/${idA}`, `/board/free?post=${fid}`, `/board/question?post=${qid}`, "/board/welcome"]) {
        await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle").catch(() => {});
        const count = await aside().count();
        const open = count ? await nav().isVisible() : null;
        kept = kept && count === 1 && open === false;
        if (!(count === 1 && open === false)) info(`${label}: 사이드바 상태 이탈 ${path} aside=${count} nav=${open}`);
      }
      report(`${label}: 사이드바 접힘 유지(질문→피드→프로필→자유 상세→질문 상세→가입인사), 화면당 1개`, kept);
      await page.reload({ waitUntil: "domcontentloaded" });
      await toggle().waitFor();
      report(`${label}: 새로고침 후에도 접힘 유지`, !(await nav().isVisible()));
      await toggle().click();
      report(`${label}: 다시 펼침 가능, 가로 넘침 없음`, (await nav().isVisible()) && (await noOverflow(page)));

      step = "delete";
      const targets = tag === "m" ? [[fid, "free"], [qid, "question"]] : [[fid, "free"]];
      for (const [id, path] of targets) {
        await page.goto(`${base}/board/${path}?post=${id}`, { waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "삭제", exact: true }).first().click();
        const gone = await waitDb(() => dbA.from("posts").select("id", { count: "exact", head: true }).eq("id", id), (r) => r.count === 0);
        report(`${label}: UI 삭제 → DB 삭제 (${path})`, gone.count === 0);
        if (gone.count === 0) created.splice(created.indexOf(id), 1);
      }
    } catch (error) {
      const msg = String(error?.message ?? error).split("\n")[0];
      if (/Timeout/i.test(msg)) timeouts.push(`${label}/${step}`);
      report(`${label}: 시험 단계 '${step}' 완료`, false, msg);
    } finally {
      await ctx.close();
    }
  }
} catch (error) {
  report("시험 진행", false, String(error?.message ?? error).split("\n")[0]);
} finally {
  if (browser) await browser.close();
  for (const id of [...created]) {
    const del = await dbA.from("posts").delete().eq("id", id).eq("author_id", idA).like("title", `${PREFIX}%`).select("id");
    if ((del.data?.length ?? 0) === 1) created.splice(created.indexOf(id), 1);
  }
  const left = await dbA.from("posts").select("id", { count: "exact", head: true }).like("title", `${PREFIX}%`);
  report("정리: [STEP40-TEST] 시험 글 잔여 0건", left.count === 0 && created.length === 0, `잔여 ${left.count}`);
  const followsAfter = (await dbA.from("follows").select("follower_id", { count: "exact", head: true })).count;
  report("팔로우 관계 불변(읽기 전용 확인)", followsAfter === followsBefore, `전체 ${followsBefore}→${followsAfter}`);
  info(`누적 사용량(2차): 질문 ${used.question}/${CAP.question}, 자유 ${used.free}/${CAP.free}`);
  if (timeouts.length) info(`브라우저 TimeoutError 발생: ${timeouts.join(", ")}`);
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  process.exit(failed === 0 ? 0 : 1);
}
