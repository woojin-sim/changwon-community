import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const exists = (path) => existsSync(fileURLToPath(new URL(path, root)));

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      if (name in dependencies) return dependencies[name];
      assert.fail(`Unexpected dependency: ${name}`);
    },
  }, { filename: path });
  return exports;
}

const dm = loadModule("src/lib/directMessages.ts");
const boardConfig = loadModule("src/lib/boardConfig.ts");
const boards = loadModule("src/lib/publicBoards.ts", { "@/lib/boardConfig": boardConfig });
const notif = loadModule("src/lib/notifications.ts", { "@/lib/boardConfig": boardConfig, "@/lib/publicBoards": boards });
const sqlText = read("scripts/sql/step48-direct-message-safety.sql");
const lines = sqlText.split(/\r?\n/);
const partIndex = (letter) => lines.findIndex((line) => new RegExp(`^-- Part ${letter}\\.`).test(line));
const partA = lines.slice(partIndex("A"), partIndex("B")).join("\n");
const partB = lines.slice(partIndex("B"), partIndex("C")).join("\n");
const partC = lines.slice(partIndex("C")).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");
const fn = (name) => {
  const match = partA.match(new RegExp(`create (?:or replace )?function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  assert.ok(match, name);
  return match[0];
};

test("SQL: Part 0/A/B/C layout, single transaction, rollback commented out", () => {
  assert.ok(partIndex("A") > 0 && partIndex("B") > partIndex("A") && partIndex("C") > partIndex("B"));
  assert.match(partA, /^begin;/m);
  assert.match(partA, /^commit;/m);
  assert.ok(lines.filter((line) => /^begin;/.test(line)).length === 1);
  assert.doesNotMatch(executable, /drop table|truncate|delete from public\.(direct_messages|notifications)/i);
  assert.match(partB, /rollback|select/i);
  for (const line of partC.split(/\r?\n/).filter((l) => l.trim() && !/^-- Part C/.test(l))) {
    assert.match(line, /^\s*--/, "Part C must stay commented out");
  }
});

test("SQL: new tables are private (RLS, no policy, revoked, not in realtime)", () => {
  for (const table of ["direct_message_blocks", "direct_message_reports"]) {
    assert.match(partA, new RegExp(`alter table public\\.${table}\\s+enable row level security`));
    assert.match(partA, new RegExp(`revoke all on table public\\.${table}\\s+from public, anon, authenticated`));
    assert.doesNotMatch(executable, new RegExp(`create policy[^;]*public\\.${table}`, "i"));
  }
  assert.doesNotMatch(executable, /alter publication supabase_realtime add table/i);
});

test("SQL: every new RPC is SECURITY DEFINER, search_path fixed, auth.uid() based, authenticated-only", () => {
  for (const name of ["dm_mark_read", "dm_unread_count", "dm_block", "dm_unblock", "dm_block_list", "dm_is_blocked", "dm_report"]) {
    const body = fn(name);
    assert.match(body, /security definer/);
    assert.match(body, /set search_path = ''/);
    assert.match(body, /auth\.uid\(\)/);
    assert.match(partA, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\)\\s+from public, anon`));
    assert.match(partA, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\)\\s+to authenticated`));
  }
});

test("SQL: notification trigger never reads the message body and cannot cancel the send", () => {
  const trigger = fn("notify_on_dm_insert");
  assert.doesNotMatch(trigger, /new\.body|\.body\b|left\(/);
  assert.match(trigger, /exception\s+when others/);
  assert.match(trigger, /on conflict \(dm_id\) where kind = 'message' do nothing/);
  assert.doesNotMatch(partA, /anon_private|anonymous_|post_authors/i);
});

test("SQL: blocked sender gets the same error as an invalid recipient, in both directions, under a pair lock", () => {
  const send = fn("dm_send");
  assert.match(send, /direct_message_blocks/);
  assert.match(send, /b\.blocker_id = p_recipient_id and b\.blocked_id = v_uid\) or \(b\.blocker_id = v_uid and b\.blocked_id = p_recipient_id/);
  assert.match(send, /dm_recipient_invalid/);
  assert.doesNotMatch(send, /dm_blocked|blocked_by|raise exception '[^']*block/i);
  const find = fn("dm_find_recipient");
  assert.match(find, /b\.blocker_id = m\.id and b\.blocked_id = v_uid\) or \(b\.blocker_id = v_uid and b\.blocked_id = m\.id/);
  // the pair lock is taken before the block is read, after the sender lock, and the 20/10min limit is kept
  const pairLock = send.indexOf("'dm_pair:'");
  assert.ok(send.indexOf("'dm_send:'") > 0 && send.indexOf("'dm_send:'") < pairLock);
  assert.ok(pairLock < send.indexOf("direct_message_blocks"));
  assert.match(send, /interval '10 minutes'\) >= 20/);
  assert.match(fn("dm_block"), /'dm_pair:' \|\| least\(v_uid, p_member_id\)::text \|\| ':' \|\| greatest\(v_uid, p_member_id\)::text/);
  assert.match(send, /'dm_pair:' \|\| least\(v_uid, p_recipient_id\)::text \|\| ':' \|\| greatest\(v_uid, p_recipient_id\)::text/);
});

test("SQL: only the recipient can report, with snapshot, duplicate guard and hourly limit", () => {
  const report = fn("dm_report");
  assert.match(report, /where dm\.id = p_message_id and dm\.recipient_id = v_uid;/);
  assert.doesNotMatch(report, /dm\.sender_id = v_uid|reporter_role/);
  assert.match(report, /dm_not_found/);
  assert.match(report, /message_body/);
  assert.match(report, /interval '1 hour'\) >= 10/);
  assert.match(partA, /unique \(reporter_id, message_id\)/i);
  assert.doesNotMatch(partA, /reporter_role/);
});

test("SQL: STEP 45/46 notification baseline is checked and old kinds are not weakened", () => {
  assert.match(partA, /step48 abort: notifications_kind_check \/ notifications_shape_check differ from STEP 45/);
  assert.match(partA, /step48 abort: notification_\* return types differ from STEP 46/);
  assert.match(partA, /check \(kind in \('comment', 'answer', 'like', 'follow', 'message'\)\)/);
  for (const kind of ["comment', 'answer')", "like'", "follow'"]) assert.ok(partA.includes(kind));
  assert.match(partA, /kind in \('comment', 'answer'\) and post_id is not null and comment_id is not null and dm_id is null/);
  assert.match(partA, /kind = 'like'\s+and post_id is not null and comment_id is null\s+and dm_id is null/);
  assert.match(partA, /kind = 'follow'\s+and post_id is null\s+and comment_id is null\s+and dm_id is null/);
  assert.doesNotMatch(executable, /drop (constraint|index)[^;]*notifications_(not_self|comment_unique|like_unique|follow_unique)/i);
  assert.match(sqlText, /STEP 60/);
});

test("SQL: protected objects are untouched", () => {
  assert.doesNotMatch(executable, /anon_private|public\.anonymous|siteMenu|profiles_role|set role/i);
  assert.doesNotMatch(executable, /(update|delete from|alter table) public\.(profiles|posts|comments|post_likes|follows)\b/i);
});

test("client: RPC names and argument names match the SQL", () => {
  assert.deepEqual(
    { ...dm.DM_RPC },
    {
      findRecipient: "dm_find_recipient", send: "dm_send", list: "dm_list", get: "dm_get",
      markRead: "dm_mark_read", unreadCount: "dm_unread_count", block: "dm_block", unblock: "dm_unblock",
      blockList: "dm_block_list", isBlocked: "dm_is_blocked", report: "dm_report",
    },
  );
  assert.match(fn("dm_mark_read"), /dm_mark_read\(p_id bigint\)/);
  assert.match(fn("dm_block"), /dm_block\(p_member_id uuid\)/);
  assert.match(fn("dm_unblock"), /dm_unblock\(p_member_id uuid\)/);
  assert.match(fn("dm_is_blocked"), /dm_is_blocked\(p_member_id uuid\)/);
  assert.match(fn("dm_report"), /dm_report\(p_message_id bigint, p_reason text, p_detail text\)/);
  const detail = read("src/components/MessageDetailPage.tsx");
  const form = read("src/components/MessageReportForm.tsx");
  assert.match(detail, /DM_RPC\.markRead, \{ p_id: id \}/);
  assert.match(detail, /\{ p_member_id: peer \}/);
  assert.match(detail, /\{ p_member_id: peerId \}/);
  assert.match(form, /p_message_id: messageId/);
  assert.match(form, /p_reason: reason/);
  assert.match(form, /p_detail:/);
  // the report entry point is shown to the recipient only, and a blocked peer is not offered a reply link
  assert.match(detail, /!message\.is_mine && <MessageReportForm/);
  assert.match(detail, /!message\.is_mine && current\.blocked !== true/);
  assert.match(read("src/components/MessageBlockedPage.tsx"), /서로 새 쪽지를 보낼 수 없습니다/);
  assert.match(detail, /서로 새 쪽지를 보낼 수 없으며/);
  const all = [detail, form, read("src/components/MessageBlockedPage.tsx"), read("src/components/MessagesFrame.tsx")].join("\n");
  assert.doesNotMatch(all, /p_user_id\b|p_reporter|p_blocker|p_viewer|\.from\("direct_message_(blocks|reports)"/);
  assert.doesNotMatch(all, /anon_|anonymous|Anonymous|useAnonymousBoard/);
  assert.ok(exists("src/app/messages/blocked/page.tsx"));
});

test("client: unread flag is optional so a pre-STEP 48 dm_list response still works", () => {
  const row = { id: 1, other_id: "u", preview: "x", created_at: "t", total_count: 1 };
  assert.equal(dm.isDmListRow(row), true);
  assert.equal(dm.isDmListRow({ ...row, is_unread: true }), true);
  assert.equal(dm.isDmListRow({ ...row, is_unread: "yes" }), false);
  assert.equal(dm.parseDmUnread(3), 3);
  for (const bad of [-1, 1.5, "3", null, undefined]) assert.equal(dm.parseDmUnread(bad), null);
  assert.equal(dm.dmUnreadBadgeText(0), "");
  assert.equal(dm.dmUnreadBadgeText(120), "99+");
});

test("client: report validation mirrors dm_report", () => {
  assert.notEqual(dm.validateDmReport("", ""), "");
  assert.notEqual(dm.validateDmReport("nope", ""), "");
  assert.notEqual(dm.validateDmReport("other", "  "), "");
  assert.equal(dm.validateDmReport("spam", ""), "");
  assert.equal(dm.validateDmReport("other", "사유"), "");
  assert.notEqual(dm.validateDmReport("spam", "가".repeat(501)), "");
  assert.equal(dm.validateDmReport("spam", "가".repeat(500)), "");
  assert.notEqual(dm.validateDmReport("spam", "a\u0000b"), "");
  assert.match(dm.describeDmError({ message: "dm_self_block" }), /본인/);
  assert.match(dm.describeDmReportError({ code: "54000", message: "dm_rate_limited" }), /신고/);
  assert.match(dm.describeDmError({ code: "54000", message: "dm_block_limit" }), /차단/);
});

test("notifications: message kind carries only dm_id and links to the message detail", () => {
  const base = {
    id: 1, kind: "message", actor_id: "a", board_type: null, post_id: null, post_title: null,
    comment_id: null, created_at: "t", read_at: null, dm_id: 7,
  };
  assert.equal(notif.isAppNotification(base), true);
  assert.equal(notif.isAppNotification({ ...base, dm_id: null }), false);
  assert.equal(notif.isAppNotification({ ...base, post_id: 3 }), false);
  assert.equal(notif.isAppNotification({ ...base, kind: "like", dm_id: 7 }), false);
  assert.equal(notif.notificationHref(base), "/messages/7");
  assert.equal(notif.notificationHref({ ...base, dm_id: 0 }), null);
  assert.equal(notif.notificationKindLabel("message"), "쪽지");
  assert.match(notif.notificationText("교사", "message"), /쪽지/);
  assert.doesNotMatch(notif.notificationText("교사", "message"), /본문|미리보기/);
});
