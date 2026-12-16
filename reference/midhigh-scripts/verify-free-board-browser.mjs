// STEP 37 read-only browser check for /board/free (PC 1280px and mobile 375px).
// Uses an isolated, throw-away browser context and test account A. It performs no writes.
// Required: MIDHIGH_BROWSER_BASE_URL (local server), MIDHIGH_TEST_USER_A_EMAIL / _PASSWORD.
import { chromium } from "playwright";

const base = process.env.MIDHIGH_BROWSER_BASE_URL;
const email = process.env.MIDHIGH_TEST_USER_A_EMAIL;
const password = process.env.MIDHIGH_TEST_USER_A_PASSWORD;
if (!base || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base) || !email || !password) {
  console.log("BLOCKED 로컬 서버 주소와 시험 계정 A 환경변수가 필요합니다.");
  process.exit(2);
}

const results = [];
const report = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [label, viewport] of [["PC 1280px", { width: 1280, height: 800 }], ["모바일 375px", { width: 375, height: 812 }]]) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", () => errors.push("pageerror"));
    try {
      await page.goto(`${base}/auth`, { waitUntil: "domcontentloaded" });
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').first().fill(password);
      await page.locator('button[type="submit"]').click();
      // /auth stays on the same URL and shows a "로그인 완료" heading on success.
      const loggedIn = await page.getByRole("heading", { name: "로그인 완료" }).waitFor({ timeout: 20000 }).then(() => true, () => false);
      report(`${label}: 시험 계정 A 로그인`, loggedIn);

      await page.goto(`${base}/board/free`, { waitUntil: "domcontentloaded" });
      const primary = page.getByRole("group", { name: "자유게시판 주제" });
      await primary.waitFor({ timeout: 20000 });
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      report(`${label}: 1차 분류 탭 표시와 가로 넘침 없음`, (await primary.getByRole("button").count()) === 8 && !(await overflow()));

      const sizes = await primary.getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      report(`${label}: 분류 버튼 높이 44px 이상`, sizes.every((h) => h >= 43.5), `min ${Math.min(...sizes).toFixed(0)}px`);

      await primary.getByRole("button", { name: "정보 공유" }).click();
      await page.waitForURL(/category=information/, { timeout: 10000 });
      const secondary = page.getByRole("group", { name: "정보 공유 세부 주제" });
      await secondary.waitFor({ timeout: 10000 });
      report(`${label}: 정보 공유 선택 시 URL 동기화와 세부 탭 표시`, (await secondary.getByRole("button").count()) === 6 && !(await overflow()));

      await secondary.getByRole("button", { name: "수업" }).click();
      await page.waitForURL(/topic=teaching/, { timeout: 10000 });
      const pressed = await secondary.getByRole("button", { name: "수업" }).getAttribute("aria-pressed");
      report(`${label}: 세부 탭 선택 상태(aria-pressed)`, pressed === "true");

      await primary.getByRole("button", { name: "일상 이야기" }).click();
      await page.waitForFunction(() => !location.search.includes("topic="), null, { timeout: 10000 });
      report(`${label}: 다른 1차 분류 선택 시 세부 분류 해제`, (await secondary.count()) === 0);

      await page.goto(`${base}/board/free?category=bogus`, { waitUntil: "domcontentloaded" });
      const reset = page.getByRole("button", { name: "조회 조건 초기화" });
      await reset.waitFor({ timeout: 15000 });
      report(`${label}: 잘못된 URL 분류는 오류와 초기화 버튼 표시`, true);
      await reset.click();
      await primary.waitFor({ timeout: 15000 });
      report(`${label}: 초기화 후 정상 목록 복귀`, !page.url().includes("bogus"));
    } catch (error) {
      report(`${label}: 브라우저 검증 실행`, false, error?.name ?? "Error");
    } finally {
      report(`${label}: 페이지 스크립트 오류 없음`, errors.length === 0);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(results.every(Boolean) ? 0 : 1);
