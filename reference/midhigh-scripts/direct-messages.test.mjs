import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const exists = (path) => existsSync(fileURLToPath(new URL(path, root)));
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadModule(path) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      assert.fail(`Unexpected dependency: ${name}`);
    },
  }, { filename: path });
  return exports;
}

const lib = loadModule("src/lib/directMessages.ts");
const sqlText = read("scripts/sql/step47-direct-messages.sql");
const lines = sqlText.split(/\r?\n/);
const partAStart = lines.findIndex((line) => /^-- Part A\./.test(line));
const partBStart = lines.findIndex((line) => /^-- Part B\./.test(line));
const partA = lines.slice(partAStart, partBStart).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");

const COMPONENTS = ["MessagesFrame", "MessageBoxPage", "MessageComposePage", "MessageDetailPage"];
const clientFiles = [
  ...COMPONENTS.map((name) => `src/components/${name}.tsx`),
  "src/lib/directMessages.ts",
  "src/lib/useDmAccess.ts",
];
const clientText = clientFiles.map(read).join("\n");

function fn(name) {
  const match = partA.match(new RegExp(`create function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  assert.ok(match, `missing function ${name}`);
  return match[0];
}

const RPCS = ["dm_find_recipient", "dm_send", "dm_list", "dm_get"];

test("client: body validation mirrors the DB limits (code points, whitespace, control characters)", () => {
  assert.equal(lib.DM_BODY_MAX, 1000);
  assert.match(lib.validateDmBody(""), /입력/);
  assert.match(lib.validateDmBody("  \n\t "), /입력/);
  assert.match(lib.validateDmBody("\u3000"), /입력/);
  assert.equal(lib.validateDmBody("가".repeat(1000)), "");
  assert.equal(lib.validateDmBody("😀".repeat(1000)), "");
  assert.match(lib.validateDmBody("😀".repeat(1001)), /1000자/);
  assert.equal(lib.validateDmBody("첫 줄\n둘째 줄\t끝"), "");
  assert.match(lib.validateDmBody("a\u0001b"), /사용할 수 없는/);
  assert.equal(lib.validateDmNickname("교사B"), "");
  assert.match(lib.validateDmNickname("  "), /입력/);
  assert.match(lib.validateDmNickname("가".repeat(31)), /30자/);
});

test("client: ids, links and fixed Korean error messages", () => {
  assert.equal(lib.parseDmId("12"), 12);
  for (const bad of ["0", "012", "-1", "1.5", "abc", "", null, undefined, "1".repeat(16)]) assert.equal(lib.parseDmId(bad), null, String(bad));
  assert.equal(lib.isUuid("00000000-0000-0000-0000-00000000000a"), true);
  assert.equal(lib.isUuid("nope"), false);
  assert.equal(lib.dmBoxHref("inbox"), "/messages");
  assert.equal(lib.dmBoxHref("sent"), "/messages/sent");
  assert.equal(lib.dmComposeHref(), "/messages/new");
  assert.equal(lib.dmComposeHref("a b"), "/messages/new?to=a%20b");
  assert.equal(lib.dmDetailHref(7), "/messages/7");
  const cases = {
    dm_login_required: /로그인/, dm_teacher_required: /교사 인증/, dm_self_message: /본인에게/,
    dm_recipient_invalid: /받을 수 없는/, dm_invalid_body: /내용/, dm_rate_limited: /너무 많은/, dm_not_found: /열람 권한/,
  };
  for (const [message, pattern] of Object.entries(cases)) assert.match(lib.describeDmError({ code: "XX", message }), pattern, message);
  assert.match(lib.describeDmError({ code: "28000", message: "" }), /로그인/);
  const raw = "relation public.direct_messages secret detail";
  assert.ok(!lib.describeDmError({ code: "XX000", message: raw }).includes("secret"));
  assert.ok(!lib.describeDmError(null).includes("undefined"));
});

test("client: row guards require every field with the right type", () => {
  const list = { id: 1, other_id: "u", preview: "x", created_at: "t", total_count: 1 };
  const msg = { id: 1, sender_id: "a", recipient_id: "b", body: "x", created_at: "t", is_mine: true };
  const rec = { id: "u", nickname: "n", school_level: null, subject: "수학" };
  for (const [guard, row] of [[lib.isDmListRow, list], [lib.isDmMessage, msg], [lib.isDmRecipient, rec]]) {
    assert.equal(guard(row), true);
    assert.equal(guard(null), false);
    for (const key of Object.keys(row)) assert.equal(guard({ ...row, [key]: undefined }), false, key);
  }
});

test("client: STEP 47 data access still goes through the four dm_* RPCs, with argument names matching the SQL", () => {
  assert.deepEqual(
    { findRecipient: lib.DM_RPC.findRecipient, send: lib.DM_RPC.send, list: lib.DM_RPC.list, get: lib.DM_RPC.get },
    { findRecipient: "dm_find_recipient", send: "dm_send", list: "dm_list", get: "dm_get" },
  );
  for (const name of RPCS) assert.ok(sqlText.includes(`function public.${name}(`), name);
  assert.match(fn("dm_find_recipient"), /dm_find_recipient\(p_nickname text\)/);
  assert.match(fn("dm_send"), /dm_send\(p_recipient_id uuid, p_body text\)/);
  assert.match(fn("dm_list"), /dm_list\(p_box text, p_page integer\)/);
  assert.match(fn("dm_get"), /dm_get\(p_id bigint\)/);
  assert.match(read("src/components/MessageComposePage.tsx"), /\{ p_recipient_id: recipient\.id, p_body: body \}/);
  assert.match(read("src/components/MessageComposePage.tsx"), /\{ p_nickname: nickname\.trim\(\) \}/);
  assert.match(read("src/components/MessageBoxPage.tsx"), /\{ p_box: box, p_page: requestedPage \}/);
  assert.match(read("src/components/MessageDetailPage.tsx"), /\{ p_id: id \}/);
  assert.doesNotMatch(clientText, /\.from\("direct_messages"|\.from\('direct_messages'/);
  // The client never sends a sender/viewer id; the DB derives it from auth.uid().
  assert.doesNotMatch(clientText, /p_sender|p_user_id\b|p_viewer|\.rpc\([^)]*\b(sender_id|user_id)\b/);
  assert.match(clientText, /min-h-11/);
});

test("client: no link to the anonymous board", () => {
  assert.doesNotMatch(clientText, /anon_|anonymous|Anonymous|익명게시판\s*작성|useAnonymousBoard/);
  for (const file of ["src/lib/anonymousBoard.ts", "src/lib/useAnonymousBoard.ts", "src/components/AnonymousBoardPage.tsx",
    "src/components/AnonymousActivityPage.tsx", "src/app/board/anonymous/page.tsx", "src/app/board/anonymous/my/page.tsx", "scripts/sql/step41-anonymous-board.sql"]) {
    assert.doesNotMatch(read(file), /direct_messages|dm_(send|list|get|find)|\/messages|directMessages/, file);
  }
});

test("routes: inbox, sent, compose and detail exist under the shared two-column shell; menu is unchanged", () => {
  for (const route of ["messages", "messages/sent", "messages/new", "messages/[id]"]) assert.ok(exists(`src/app/${route}/page.tsx`), route);
  const layout = read("src/app/messages/layout.tsx");
  assert.match(layout, /<SiteShell>\{children\}<\/SiteShell>/);
  assert.doesNotMatch(read("src/lib/siteMenu.ts"), /messages|쪽지/);
  assert.doesNotMatch(read("src/components/SiteSidebar.tsx"), /messages|쪽지/);
  assert.match(read("src/app/profile/[id]/ProfileClient.tsx"), /myId && myId !== profileId[\s\S]*?\/messages\/new\?to=\$\{encodeURIComponent\(profileId\)\}[\s\S]*?쪽지 보내기/);
  assert.match(read("src/components/SiteHeader.tsx"), /href="\/messages"/);
});

test("SQL: table is closed to app roles (RLS on, no policies, grants revoked) and cannot hold self messages or bad bodies", () => {
  assert.match(partA, /alter table public\.direct_messages enable row level security/);
  assert.match(partA, /revoke all on table public\.direct_messages from public, anon, authenticated/);
  assert.match(partA, /revoke all on sequence public\.direct_messages_id_seq from public, anon, authenticated/);
  assert.doesNotMatch(executable, /create policy|grant (select|insert|update|delete|all)/i);
  assert.doesNotMatch(executable, /anon_private|alter policy|drop policy/);
  assert.match(partA, /sender_id\s+uuid\s+not null references auth\.users \(id\) on delete cascade/);
  assert.match(partA, /recipient_id\s+uuid\s+not null references auth\.users \(id\) on delete cascade/);
  assert.match(partA, /constraint direct_messages_no_self check \(sender_id <> recipient_id\)/);
  assert.match(partA, /char_length\(body\) between 1 and 1000/);
  assert.match(partA, /body ~ '\[\^\[:space:\]\]'/);
  assert.ok(!/post_id|comment_id|anon/.test(partA.match(/create table public\.direct_messages[\s\S]*?\n\);/)[0]), "no post/comment/anonymous linkage columns");
});

test("SQL: every RPC is SECURITY DEFINER, login + approved teacher gated, derived from auth.uid(), no dynamic SQL", () => {
  for (const name of RPCS) {
    const body = fn(name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
    assert.match(body, /v_uid\s+uuid := auth\.uid\(\)/, name);
    assert.match(body, /if v_uid is null then[\s\S]*?dm_login_required[\s\S]*?'28000'/, name);
    assert.match(body, /pr\.id = v_uid and pr\.verification_status = 'approved'[\s\S]*?dm_teacher_required[\s\S]*?'42501'/, name);
    assert.ok(body.indexOf("dm_teacher_required") < body.search(/return query|insert into/), `${name}: gate before data access`);
    assert.doesNotMatch(body, /execute\s+(format|')|format\(/i, `${name}: no dynamic SQL`);
    assert.doesNotMatch(body, /p_(sender|user|viewer|author)\w*\s/i, `${name}: no caller-supplied identity`);
    assert.match(partA, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\)\\s+to authenticated;`), name);
  }
  assert.doesNotMatch(executable, /grant [^;]* to (anon|public)\b/i);
  for (const sig of ["dm_find_recipient(text)", "dm_send(uuid, text)", "dm_list(text, integer)", "dm_get(bigint)"]) {
    assert.match(partA, new RegExp(`revoke all on function public\\.${sig.replace(/[()]/g, "\\$&")}\\s+from public, anon, authenticated;`), sig);
  }
});

test("SQL: send derives the sender from auth.uid(), blocks self / bad body / invalid recipient, and is rate limited", () => {
  const send = fn("dm_send");
  assert.match(send, /p_recipient_id = v_uid[\s\S]*?dm_self_message[\s\S]*?'22023'/);
  assert.match(send, /char_length\(v_body\) not between 1 and 1000/);
  assert.match(send, /dm_invalid_body/);
  assert.match(send, /pr\.id = p_recipient_id and pr\.verification_status = 'approved'[\s\S]*?dm_recipient_invalid[\s\S]*?'P0002'/);
  assert.match(send, /insert into public\.direct_messages \(sender_id, recipient_id, body\)\s+values \(v_uid, p_recipient_id, v_body\)/);
  assert.match(send, /pg_advisory_xact_lock/);
  assert.match(send, /dm_rate_limited' using errcode = '54000'/);
  assert.ok(send.indexOf("dm_invalid_body") < send.indexOf("dm_recipient_invalid"));
});

test("SQL: only sender or recipient can read; others get the same error as a missing message", () => {
  const get = fn("dm_get");
  assert.match(get, /where dm\.id = p_id and \(dm\.sender_id = v_uid or dm\.recipient_id = v_uid\)/);
  assert.match(get, /dm_not_found' using errcode = 'P0002'/);
  assert.doesNotMatch(get, /42501'.*not_found|forbidden/);
  const list = fn("dm_list");
  assert.match(list, /p_box = 'inbox' and dm\.recipient_id = v_uid/);
  assert.match(list, /p_box = 'sent' and dm\.sender_id = v_uid/);
  assert.match(list, /limit 10 offset \(v_page - 1\) \* 10/);
  assert.match(list, /left\(dm\.body, 80\)/);
  const find = fn("dm_find_recipient");
  assert.match(find, /m\.same_nickname = 1/);
  assert.match(find, /m\.verification_status = 'approved'/);
  assert.match(find, /m\.id <> v_uid/);
});

test("SQL: no STEP 48 objects (notifications, blocks, reports) and no change to existing objects", () => {
  assert.doesNotMatch(executable, /dm_notif|dm_block|dm_report|create trigger/i);
  assert.doesNotMatch(executable, /(insert into|update|delete from|alter table) public\.(profiles|posts|comments|notifications|post_likes|follows)\b/i);
  assert.doesNotMatch(executable, /drop (table|function) (?!if exists)/i);
  assert.match(sqlText, /Part C\. 롤백/);
});
