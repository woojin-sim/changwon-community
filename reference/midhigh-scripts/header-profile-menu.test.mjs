import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");
const menu = read("src/components/HeaderProfileMenu.tsx");
// STEP 59: 홈 헤더는 공통 SiteHeader 로 추출되었다(홈은 SiteTop 으로 이를 사용한다).
const home = read("src/components/SiteHeader.tsx");

test("home header keeps the message and notification entries and mounts the profile menu", () => {
  assert.match(home, /href="\/messages"/);
  assert.match(home, /href="\/notifications"/);
  assert.match(home, /<NotificationBadge \/>/);
  assert.match(home, /<HeaderProfileMenu \/>/);
  assert.doesNotMatch(home, /♙/);
});

test("menu links reuse existing routes and the own profile uses the signed-in user id", () => {
  assert.match(menu, /href=\{`\/profile\/\$\{state\.userId\}`\}/);
  assert.match(menu, /href="\/profile-setup"/);
  assert.match(menu, /href="\/my-activity"/);
  assert.match(menu, /href="\/auth"/);
  for (const route of ["src/app/profile/[id]/page.tsx", "src/app/profile-setup/page.tsx", "src/app/my-activity/page.tsx", "src/app/auth/page.tsx"]) {
    assert.ok(existsSync(fileURLToPath(new URL(route, root))), route);
  }
});

test("logout uses Supabase Auth signOut, only clears the UI on success, then goes to /auth", () => {
  assert.match(menu, /supabase\.auth\.signOut\(\)/);
  const body = menu.slice(menu.indexOf("async function handleLogout"), menu.indexOf('if (state === "checking")'));
  assert.ok(body.indexOf("if (signOutError) throw signOutError") < body.indexOf('setState("anonymous")'));
  assert.ok(body.indexOf('setState("anonymous")') < body.indexOf('router.replace("/auth")'));
  assert.match(body, /if \(busy\) return/);
  assert.match(body, /role="alert"|setError\(/);
  assert.doesNotMatch(menu, /localStorage|sessionStorage|document\.cookie/);
});

test("anonymous visitors get a login link and no member menu", () => {
  const anonymous = menu.slice(menu.indexOf('if (state === "anonymous")'), menu.indexOf("const close"));
  assert.match(anonymous, /href="\/auth"/);
  assert.doesNotMatch(anonymous, /\/profile|my-activity|로그아웃/);
});

test("avatar shows the member photo through ProfileAvatar and falls back to the default avatar", () => {
  assert.match(menu, /<ProfileAvatar/);
  assert.match(menu, /fetchMyExtras\(supabase\)/);
  assert.match(menu, /hasAvatar: false/);
});

test("accessibility: labelled toggle, expanded state, Escape, outside click, 44px targets, no nested interactive", () => {
  assert.match(menu, /aria-label="내 프로필 메뉴"/);
  assert.match(menu, /aria-expanded=\{open\}/);
  assert.match(menu, /aria-controls=\{panelId\}/);
  assert.match(menu, /event\.key === "Escape"/);
  assert.match(menu, /trigger\.current\?\.focus\(\)/);
  assert.match(menu, /pointerdown/);
  assert.match(menu, /min-h-11/);
  assert.match(menu, /h-11 w-11/);
  assert.match(menu, /max-w-\[calc\(100vw-2\.5rem\)\]/);
  assert.doesNotMatch(menu, /dangerouslySetInnerHTML/);
});

test("admin entry: shown only to admins in the profile menu, reuses existing admin routes, server-side checks stay in the pages", () => {
  assert.match(menu, /\{state\.isAdmin && \(\s*<Link href="\/admin"[^>]*>\s*관리자 센터\s*<\/Link>\s*\)\}/);
  assert.equal((menu.match(/관리자 센터/g) ?? []).length, 1);
  assert.doesNotMatch(menu, /관리자 페이지|관리자 대시보드/);
  assert.equal((menu.match(/href="\/admin/g) ?? []).length, 1);
  const anonymous = menu.slice(menu.indexOf('if (state === "anonymous")'), menu.indexOf("const close"));
  assert.doesNotMatch(anonymous, /admin|관리자/);
  // 기본값은 일반 회원, 조회 실패·오류는 모두 비관리자로 처리한다.
  assert.match(menu, /isAdmin: false/);
  const check = menu.slice(menu.indexOf("async function checkAdmin"), menu.indexOf("supabase.auth\n"));
  assert.match(check, /\.from\("midhigh_admins"\)[\s\S]*\.eq\("user_id", userId\)/);
  assert.match(check, /return !adminError && Boolean\(data\)/);
  assert.match(check, /catch \{\s*return false;/);
  for (const route of ["verifications", "identity-checks", "documents"]) {
    const page = read(`src/app/admin/${route}/page.tsx`);
    assert.match(page, /\.from\("midhigh_admins"\)/); // 메뉴 표시와 무관하게 페이지가 관리자 여부를 다시 확인
    assert.match(page, /관리자 권한이 없습니다/);
  }
  const hub = read("src/app/admin/verifications/page.tsx");
  assert.match(hub, /href="\/admin\/identity-checks"/);
  assert.match(hub, /href="\/admin\/documents"/);
});
