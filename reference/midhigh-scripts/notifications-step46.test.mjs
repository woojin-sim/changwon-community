import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const boardConfig = loadModule("src/lib/boardConfig.ts");
const boards = loadModule("src/lib/publicBoards.ts", { "@/lib/boardConfig": boardConfig });
const lib = loadModule("src/lib/notifications.ts", { "@/lib/boardConfig": boardConfig, "@/lib/publicBoards": boards });
const sqlText = read("scripts/sql/step46-notification-read.sql");
const lines = sqlText.split(/\r?\n/);
const partAStart = lines.findIndex((line) => /^-- Part A\./.test(line));
const partBStart = lines.findIndex((line) => /^-- Part B\./.test(line));
const partCStart = lines.findIndex((line) => /^-- Part C\./.test(line));
const partA = lines.slice(partAStart, partBStart).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");
const page = read("src/components/NotificationsPage.tsx");
const badge = read("src/components/NotificationBadge.tsx");

function fn(name) {
  const match = partA.match(new RegExp(`create function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  assert.ok(match, `missing function ${name}`);
  return match[0];
}

const row = { id: 1, kind: "like", actor_id: "u1", post_id: "p1", board_type: "free", post_title: "제목", created_at: "d", read_at: null };

test("client: rows must carry read_at (null = unread, string = read); other shapes are rejected", () => {
  assert.equal(lib.isAppNotification(row), true);
  assert.equal(lib.isAppNotification({ ...row, read_at: "2026-01-01T00:00:00Z" }), true);
  assert.equal(lib.isAppNotification({ ...row, read_at: undefined }), false);
  assert.equal(lib.isAppNotification({ ...row, read_at: 1 }), false);
  assert.equal(lib.isAppNotification({ ...row, kind: "follow", post_id: null, board_type: null, post_title: null }), true);
  assert.equal(lib.isUnreadNotification(row), true);
  assert.equal(lib.isUnreadNotification({ read_at: "x" }), false);
});

test("client: unread count parsing and badge text", () => {
  assert.equal(lib.parseUnreadCount(3), 3);
  assert.equal(lib.parseUnreadCount(0), 0);
  for (const bad of [-1, 1.5, "3", null, undefined, NaN]) assert.equal(lib.parseUnreadCount(bad), null, String(bad));
  assert.equal(lib.unreadBadgeText(0), "");
  assert.equal(lib.unreadBadgeText(7), "7");
  assert.equal(lib.unreadBadgeText(99), "99");
  assert.equal(lib.unreadBadgeText(100), "99+");
});

test("client: destinations and labels are unchanged (comment/answer/like -> post, follow -> profile)", () => {
  assert.equal(lib.notificationHref({ ...row, kind: "comment" }), "/board/free?post=p1");
  assert.equal(lib.notificationHref(row), "/board/free?post=p1");
  assert.equal(lib.notificationHref({ ...row, kind: "follow", actor_id: "u2", post_id: null, board_type: null }), "/profile/u2");
  assert.equal(lib.notificationHref({ ...row, board_type: "anonymous" }), null);
  assert.equal(lib.notificationKindLabel("answer"), "답변");
  assert.equal(lib.notificationKindLabel("follow"), "구독");
});

test("client: read errors show fixed Korean text, never raw database text", () => {
  assert.match(lib.describeNotificationReadError({ code: "28000", message: "x" }), /로그인/);
  const text = lib.describeNotificationReadError({ code: "XX000", message: "relation public.notifications secret" });
  assert.match(text, /읽음 처리하지 못했습니다/);
  assert.ok(!text.includes("secret") && !text.includes("notifications"));
  assert.deepEqual({ ...lib.NOTIFICATION_RPC }, {
    list: "notification_list",
    unreadCount: "notification_unread_count",
    markRead: "notification_mark_read",
    markAllRead: "notification_mark_all_read",
  });
});

test("client: page reads and marks only through RPCs, sends no recipient, and never blocks navigation on failure", () => {
  assert.doesNotMatch(page, /supabase\s*\.from\(|\.insert\(|\.update\(|\.delete\(/);
  assert.doesNotMatch(page, /recipient|user_id:|p_user_id:\s*auth/);
  assert.match(page, /supabase\.rpc\(NOTIFICATION_RPC\.list\)/);
  assert.match(page, /supabase\.rpc\(NOTIFICATION_RPC\.unreadCount\)/);
  assert.match(page, /supabase\.rpc\(NOTIFICATION_RPC\.markRead, \{ p_id: id \}\)/);
  assert.match(page, /supabase\.rpc\(NOTIFICATION_RPC\.markAllRead\)/);
  assert.match(page, /모두 읽음/);
  assert.match(page, /읽지 않은 알림 \$\{state\.unread\}개/);
  // 읽음 처리는 시간 제한이 있고 실패해도 예외를 던지지 않으며, 이동은 finally 에서 항상 수행된다.
  assert.match(page, /Promise\.race\(\[markRead\(row\.id\), new Promise<void>/);
  assert.match(page, /finally \{\s*opening\.current = false;\s*router\.push\(href\);\s*\}/);
  const markRead = page.match(/async function markRead\([\s\S]*?\r?\n  \}\r?\n/);
  assert.ok(markRead && /try \{[\s\S]*catch \{/.test(markRead[0]), "markRead must swallow failures");
  // 새 탭 열기 등 수정 키 클릭은 기본 동작을 막지 않는다.
  assert.match(page, /event\.metaKey|event\.ctrlKey/);
  assert.match(page, /notificationHref\(row\)/);
  assert.match(page, /min-h-11/);
});

test("client: header bell badge uses only the count RPC for logged-in sessions; home layout is unchanged", () => {
  assert.match(badge, /getSession\(\)/);
  assert.match(badge, /supabase\.rpc\(NOTIFICATION_RPC\.unreadCount\)/);
  assert.doesNotMatch(badge, /\.from\(|\.insert\(|\.update\(|\.delete\(|anon_private|anonymous/i);
  const home = read("src/app/page.tsx");
  assert.match(read("src/components/SiteHeader.tsx"), /href="\/notifications"/);
  assert.match(read("src/components/SiteHeader.tsx"), /<NotificationBadge \/>/);
  assert.match(home, /<SiteShell inline[\s>]/);
  assert.doesNotMatch(home, /grid-cols-3|lg:grid-cols-\[/);
  for (const file of ["src/components/SiteSidebar.tsx", "src/components/SiteShell.tsx", "src/lib/siteMenu.ts"]) {
    assert.doesNotMatch(read(file), /notification|NotificationBadge/i, file);
  }
});

test("SQL: read_at is added without touching existing rows, and a partial index serves unread lookups", () => {
  assert.match(partA, /alter table public\.notifications add column read_at timestamptz;/);
  assert.equal((executable.match(/read_at\s+timestamptz/g) ?? []).length, 2); // 컬럼 추가 1회 + 목록 반환 컬럼 1회
  assert.doesNotMatch(executable, /add column read_at[^;]*(not null|default)/);
  assert.match(partA, /create index notifications_unread_idx on public\.notifications \(recipient_id\) where read_at is null;/);
});

test("SQL: marking is decided by auth.uid(); only recipient's unread rows change; no recipient is accepted from the client", () => {
  const one = fn("notification_mark_read");
  assert.match(one, /notification_mark_read\(p_id bigint\)/);
  assert.match(one, /v_uid uuid := auth\.uid\(\)/);
  assert.match(one, /notification_login_required[\s\S]*?'28000'/);
  assert.match(one, /set read_at = now\(\)\s+where n\.id = p_id and n\.recipient_id = v_uid and n\.read_at is null\s+and \(n\.kind = 'follow' or exists \(\s+select 1 from public\.posts p where p\.id = n\.post_id and p\.board_type in \('free', 'welcome', 'question'\)\s+\)\);/);
  assert.match(one, /return found;/);
  const all = fn("notification_mark_all_read");
  assert.match(all, /notification_mark_all_read\(\)/);
  assert.match(all, /set read_at = now\(\)\s+where n\.recipient_id = v_uid and n\.read_at is null\s+and \(n\.kind = 'follow' or exists \(\s+select 1 from public\.posts p where p\.id = n\.post_id and p\.board_type in \('free', 'welcome', 'question'\)\s+\)\);/);
  assert.match(all, /get diagnostics v_count = row_count;/);
  for (const text of [one, all]) {
    assert.match(text, /security definer\s+set search_path = ''/);
    assert.doesNotMatch(text, /p_user_id|p_recipient|recipient_id\s*=\s*p_/);
    assert.equal((text.match(/update public\.notifications/g) ?? []).length, 1);
    assert.doesNotMatch(text, /read_at\s*=\s*null|delete from|insert into/);
  }
});

test("SQL: unread count and list share the STEP 45 visibility filter and stay auth.uid()-scoped", () => {
  const count = fn("notification_unread_count");
  const list = fn("notification_list");
  for (const text of [count, list]) {
    assert.match(text, /left join public\.posts p on p\.id = n\.post_id/);
    assert.match(text, /n\.recipient_id = v_uid/);
    assert.match(text, /\(n\.kind = 'follow' or p\.board_type in \('free', 'welcome', 'question'\)\)/);
    assert.match(text, /notification_login_required[\s\S]*?'28000'/);
    assert.match(text, /security definer\s+set search_path = ''/);
  }
  assert.match(count, /n\.read_at is null/);
  assert.match(list, /created_at\s+timestamptz,\s+read_at\s+timestamptz/);
  assert.match(list, /n\.created_at, n\.read_at/);
  assert.match(list, /order by n\.created_at desc, n\.id desc\s+limit 30;/);
  assert.match(partA, /drop function public\.notification_list\(\);\s+create function public\.notification_list\(\)/);
});

test("SQL: every new/recreated function is closed to public/anon and opened to authenticated only", () => {
  for (const sig of ["notification_list()", "notification_unread_count()", "notification_mark_read(bigint)", "notification_mark_all_read()"]) {
    const esc = sig.replace(/[()]/g, "\\$&");
    assert.match(partA, new RegExp(`revoke all on function public\\.${esc} from public, anon, authenticated;`), sig);
    assert.match(partA, new RegExp(`grant execute on function public\\.${esc} to authenticated;`), sig);
  }
  assert.doesNotMatch(executable, /grant [^;]*\bon (table )?public\.notifications\b/i);
  assert.doesNotMatch(executable, /to anon|to public/i);
  assert.doesNotMatch(executable, /alter publication|create policy|disable row level security/i);
});

test("SQL: STEP 44/45 objects are not recreated or altered, and the anonymous board is never referenced", () => {
  assert.doesNotMatch(executable, /create table|create trigger|drop trigger|disable trigger|alter table public\.(post_likes|follows|comments|posts)/i);
  assert.doesNotMatch(executable, /(create|drop)( or replace)? function public\.notify_on_/i);
  assert.doesNotMatch(executable, /(alter|drop) [^;]*(notifications_kind_check|notifications_shape_check|notifications_like_unique|notifications_follow_unique|comment_unique)/);
  assert.doesNotMatch(executable, /anon_private|anonymous_/i);
  assert.doesNotMatch(executable, /delete from public\.notifications|truncate/i);
});

test("SQL: gate checks STEP 44/45 prerequisites, ownership and name collisions; rollback stays commented", () => {
  for (const text of [
    "STEP 44 objects (notifications / notification_list / notify_on_comment_insert) not found",
    "STEP 45 objects not found (apply step45-like-follow-notifications.sql first)",
    "unexpected or missing columns",
    "current role does not own public.notifications",
    "current role does not own public.notification_list()",
    "STEP 46 objects already exist",
  ]) assert.ok(partA.includes(text), text);
  assert.ok(partA.includes("('notifications', 'id', 'bigint')"));
  assert.match(partA, /^begin;$/m);
  assert.match(partA, /^commit;$/m);
  const rollback = lines.slice(partCStart).filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(rollback.length, 0);
});

test("scope: unlike/unfollow deletion policy, STEP 42 guard flag and public/anonymous code are untouched", () => {
  assert.match(read("scripts/sql/step45-like-follow-notifications.sql"), /create function public\.notify_on_like_delete\(\)/);
  assert.match(read("src/app/admin/verifications/page.tsx"), /REVIEW_ACTIONS_ENABLED\s*=\s*true/);
  for (const file of ["src/components/PostLikeButton.tsx", "src/components/FollowButton.tsx", "src/components/BoardPage.tsx",
    "src/components/AnonymousBoardPage.tsx", "src/lib/anonymousBoard.ts"]) {
    assert.doesNotMatch(read(file), /notification|read_at/i, file);
  }
  assert.doesNotMatch(page + badge + read("src/lib/notifications.ts"), /anon_private|anonymous|Anonymous/);
});
