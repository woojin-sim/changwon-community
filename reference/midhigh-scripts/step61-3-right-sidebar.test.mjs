import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");
const exists = (path) => existsSync(fileURLToPath(new URL(path, root)));

const shell = read("src/components/SiteShell.tsx");
const side = read("src/components/SiteRightSidebar.tsx");
const entry = read("src/lib/writeEntry.ts");

// STEP 61-3: 우측 사이드바 구조 검증(정적).
test("both shell variants share one right sidebar; pc_side is rendered only through it", () => {
  assert.equal((shell.match(/<SiteRightSidebar \/>/g) ?? []).length, 2);
  assert.doesNotMatch(shell, /placement="pc_side"/);
  assert.match(side, /<AdSlot placement="pc_side" \/>/);
  assert.match(shell, /xl:block/);
  assert.doesNotMatch(shell, /overflow-x/);
});

test("right sidebar data comes from existing level, follow and profile lookups and does not use honor data", () => {
  assert.match(side, /fetchMyLevelSnapshot/);
  assert.match(side, /fetchFollowCounts/);
  assert.match(side, /fetchPublicProfiles/);
  assert.doesNotMatch(side, /memberHonor|member_honors/);
});

test("anonymous screens skip the identity-based profile, level and follow lookups", () => {
  assert.match(side, /anonymousArea = pathname\?\.startsWith\("\/board\/anonymous"\)/);
  assert.match(side, /if \(anonymousArea\) return;\n/);
  assert.match(side, /!anonymousArea && \(/);
});

test("sidebar links point at routes that exist", () => {
  const routes = [
    "src/app/my-activity/page.tsx",
    "src/app/profile/[id]/page.tsx",
    "src/app/profile/[id]/connections/page.tsx",
    "src/app/board/anonymous/page.tsx",
    "src/app/board/oneline/page.tsx",
    "src/app/verification-status/page.tsx",
    "src/app/auth/page.tsx",
  ];
  for (const route of routes) assert.ok(exists(route), route);
  assert.match(side, /href="\/my-activity\?tab=posts"/);
  assert.match(side, /href="\/\?tab=following"/);
  assert.match(side, /connections\?tab=following/);
  assert.match(side, /href="\/board\/anonymous"/);
});

test("write entry targets existing boards; each board opens its existing form from ?write=1 without toggling", () => {
  for (const path of ["/board/anonymous", "/board/oneline"]) assert.match(entry, new RegExp(`path: "${path}"`));
  assert.match(entry, /BOARD_CONFIGS\.free\.path/);
  assert.match(entry, /BOARD_CONFIGS\.question\.path/);
  assert.match(entry, /BOARD_CONFIGS\.welcome\.path/);
  assert.match(read("src/components/BoardPage.tsx"), /useWriteRequest\(Boolean\(userId\), openWriteForm\)/);
  assert.match(read("src/components/BoardPage.tsx"), /setWriting\(true\);/);
  const anonymous = read("src/components/AnonymousBoardPage.tsx");
  assert.match(anonymous, /useWriteRequest\(access\.status === "ok"/);
  assert.match(anonymous, /if \(writing\) return;/);
});

test("the one-line entry stays on its dedicated form instead of the general write flow", () => {
  assert.match(entry, /kind: "oneline"/);
  assert.match(side, /oneline-input/);
  assert.match(read("src/components/OneLinePage.tsx"), /id="oneline-input"/);
});
