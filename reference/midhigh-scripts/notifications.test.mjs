import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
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
const sqlText = read("scripts/sql/step44-comment-notifications.sql");
const clientText = read("src/components/NotificationsPage.tsx");
const lines = sqlText.split(/\r?\n/);
const partAStart = lines.findIndex((line) => /^-- Part A\./.test(line));
const partBStart = lines.findIndex((line) => /^-- Part B\./.test(line));
const partCStart = lines.findIndex((line) => /^-- Part C\./.test(line));
const partA = lines.slice(partAStart, partBStart).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");

function fn(name) {
  const match = partA.match(new RegExp(`create function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  assert.ok(match, `missing function ${name}`);
  return match[0];
}

test("client: kind labels follow the board config; question is 답변, others 댓글", () => {
  assert.equal(lib.notificationKindLabel("answer"), "답변");
  assert.equal(lib.notificationKindLabel("comment"), "댓글");
  assert.equal(boardConfig.BOARD_CONFIGS.question.commentLabel, "답변");
  assert.equal(lib.notificationText("가나", "answer"), "가나님이 내 글에 답변을 남겼습니다.");
  assert.equal(lib.notificationText("가나", "comment"), "가나님이 내 글에 댓글을 남겼습니다.");
  assert.match(lib.notificationText(undefined, "comment"), /^회원님이/);
});

test("client: links go to the original post in its own public board; unknown boards get no link", () => {
  assert.equal(lib.notificationHref({ board_type: "free", post_id: "p1" }), "/board/free?post=p1");
  assert.equal(lib.notificationHref({ board_type: "welcome", post_id: "p1" }), "/board/welcome?post=p1");
  assert.equal(lib.notificationHref({ board_type: "question", post_id: "p1" }), "/board/question?post=p1");
  for (const type of ["anonymous", "oneline", "constructor", "", "__proto__"]) {
    assert.equal(lib.notificationHref({ board_type: type, post_id: "p1" }), null, type);
  }
});

test("client: row guard requires every field and a valid kind", () => {
  const row = { id: 1, kind: "comment", actor_id: "u", post_id: "p", board_type: "free", post_title: "t", created_at: "d", read_at: null };
  assert.equal(lib.isAppNotification(row), true);
  assert.equal(lib.isAppNotification({ ...row, kind: "bogus" }), false);
  for (const key of Object.keys(row)) assert.equal(lib.isAppNotification({ ...row, [key]: undefined }), false, key);
  assert.equal(lib.isAppNotification(null), false);
});

test("client: error messages never echo raw database text", () => {
  assert.match(lib.describeNotificationError({ code: "28000", message: "x" }), /로그인/);
  const text = lib.describeNotificationError({ code: "XX000", message: "relation public.notifications secret" });
  assert.ok(!text.includes("secret") && !text.includes("notifications"));
});

test("client: page reads only through the RPC, sends no user id, and shows nickname, title, kind and a link", () => {
  assert.equal(lib.NOTIFICATION_RPC.list, "notification_list");
  assert.ok(sqlText.includes("function public.notification_list("));
  assert.doesNotMatch(clientText, /supabase\s*\.from\(|\.insert\(|\.update\(|\.delete\(/);
  assert.match(clientText, /supabase\.rpc\(NOTIFICATION_RPC\.list\)/);
  assert.doesNotMatch(clientText, /recipient|p_user_id:\s*auth|user_id:/);
  assert.match(clientText, /get_public_profiles/);
  assert.match(clientText, /post_title/);
  assert.match(clientText, /notificationKindLabel/);
  assert.match(clientText, /notificationHref\(row\)/);
  assert.match(clientText, /min-h-11/);
  // 읽음 상태는 STEP 46(별도 SQL)에서 다룬다. STEP 44 SQL 자체에는 읽음 컬럼이 없다.
  assert.doesNotMatch(sqlText, /read_at|is_read|mark_read/);
});

test("SQL: recipient is decided by the DB from posts.author_id; no client-supplied recipient anywhere", () => {
  const trigger = fn("notify_on_comment_insert");
  assert.match(trigger, /select p\.author_id, p\.board_type into v_recipient, v_board\s+from public\.posts p\s+where p\.id = new\.post_id/);
  assert.match(trigger, /values \(v_recipient, new\.author_id,/);
  assert.match(trigger, /if v_recipient is null or v_recipient = new\.author_id then\s+return new;/);
  const list = fn("notification_list");
  assert.match(list, /create function public\.notification_list\(\)/);
  assert.match(list, /where n\.recipient_id = v_uid/);
  assert.match(list, /v_uid uuid := auth\.uid\(\)/);
  assert.match(list, /notification_login_required[\s\S]*?'28000'/);
  assert.match(partA, /constraint notifications_not_self_check check \(recipient_id <> actor_id\)/);
  assert.doesNotMatch(executable, /p_recipient|p_user_id|p_actor/);
});

test("SQL: question posts yield 'answer', other public boards 'comment', and only free/welcome/question are notified", () => {
  const trigger = fn("notify_on_comment_insert");
  assert.match(trigger, /case when v_board = 'question' then 'answer' else 'comment' end/);
  assert.match(trigger, /v_board not in \('free', 'welcome', 'question'\)/);
  assert.match(fn("notification_list"), /p\.board_type in \('free', 'welcome', 'question'\)/);
  assert.match(partA, /check \(kind in \('comment', 'answer'\)\)/);
  const keys = [...trigger.match(/v_board not in \(([^)]*)\)/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, [...boardConfig.BOARD_KEYS]);
});

test("SQL: notification failure never cancels the comment insert, and the cause is logged (not silently swallowed)", () => {
  const trigger = fn("notify_on_comment_insert");
  assert.match(trigger, /exception when others then\s+raise warning 'step44 notify failed: sqlstate=% message=% comment_id=% post_id=%',\s+sqlstate, sqlerrm, new\.id, new\.post_id;/);
  // The handler wraps only the notification work and always hands the comment row back.
  assert.match(trigger, /end;\s+return new;\s+end\s+\$\$;?\s*$/);
  // No bare 'when others then null' and no raised error inside the handler.
  assert.doesNotMatch(trigger, /when others then\s+(null|return)/);
  assert.doesNotMatch(trigger.split(/exception when others/)[1], /raise exception/);
  // Message bodies and nicknames are never logged.
  assert.doesNotMatch(trigger, /new\.content|nickname/);
  // STEP 45 prerequisites are documented, not implemented.
  assert.match(sqlText, /STEP 45 확장 시 필요한 변경[\s\S]*comment_id 는 현재 NOT NULL[\s\S]*notifications_kind_check/);
  assert.match(partA, /comment_id\s+uuid\s+not null references public\.comments/);
});

test("SQL: anonymous board is never referenced; trigger sits on public.comments only", () => {
  assert.doesNotMatch(executable, /anon_private|anon_(list|get|create|update|delete|my)_/);
  const triggers = [...executable.matchAll(/create trigger \w+\s+after insert on (public\.\w+)/g)].map((m) => m[1]);
  assert.deepEqual(triggers, ["public.comments"]);
  assert.doesNotMatch(clientText + read("src/lib/notifications.ts"), /anon_private|anonymous|Anonymous|oneline/);
});

test("SQL: notifications table is closed to app roles; functions are definer with fixed search_path and tight EXECUTE", () => {
  assert.match(partA, /alter table public\.notifications enable row level security/);
  assert.match(partA, /revoke all on table public\.notifications from public, anon, authenticated/);
  assert.match(partA, /revoke all on sequence public\.notifications_id_seq from public, anon, authenticated/);
  assert.doesNotMatch(executable, /create policy|grant (select|insert|update|delete|all)/i);
  for (const name of ["notify_on_comment_insert", "notification_list"]) {
    const body = fn(name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
    assert.doesNotMatch(body, /execute\s+(format|')|format\(/i, `${name}: no dynamic SQL`);
  }
  assert.match(partA, /revoke all on function public\.notify_on_comment_insert\(\) from public, anon, authenticated;/);
  assert.match(partA, /revoke all on function public\.notification_list\(\) from public, anon, authenticated;/);
  assert.match(partA, /grant execute on function public\.notification_list\(\) to authenticated;/);
  assert.doesNotMatch(executable, /grant [^;]* to (anon|public)\b/i);
  assert.doesNotMatch(executable, /grant execute on function public\.notify_on_comment_insert/i);
});

test("SQL: references cascade so deleted posts/comments/users leave no stale notifications; one per comment", () => {
  assert.match(partA, /post_id\s+uuid\s+not null references public\.posts \(id\) on delete cascade/);
  assert.match(partA, /comment_id\s+uuid\s+not null references public\.comments \(id\) on delete cascade/);
  assert.match(partA, /recipient_id\s+uuid\s+not null references auth\.users \(id\) on delete cascade/);
  assert.match(partA, /constraint notifications_comment_unique unique \(comment_id\)/);
});

test("SQL: existing posts/comments columns, policies and other triggers are never altered", () => {
  assert.doesNotMatch(executable, /alter table public\.(posts|comments)|create policy|alter policy|drop policy|drop trigger/i);
  assert.doesNotMatch(executable, /(insert into|update|delete from) public\.(posts|comments|profiles|post_likes)\b/i);
  assert.doesNotMatch(executable, /disable trigger|enable trigger/i);
});

test("SQL: gate checks column types, REFERENCES, RLS bypass, publication and name collisions; rollback stays commented", () => {
  for (const text of [
    "public.posts / public.comments not found",
    "unexpected or missing columns",
    "auth.uid() not found",
    "cannot REFERENCE auth.users / posts / comments",
    "neither owns public.posts nor bypasses RLS",
    "FOR ALL TABLES publication exists",
    "public.notifications already exists",
    "notification functions already exist",
  ]) assert.ok(partA.includes(text), text);
  for (const col of ["('posts', 'id', 'uuid')", "('comments', 'post_id', 'uuid')", "('comments', 'id', 'uuid')"]) {
    assert.ok(partA.includes(col), col);
  }
  assert.match(partA, /^begin;$/m);
  assert.match(partA, /^commit;$/m);
  const rollback = lines.slice(partCStart).filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(rollback.length, 0);
});

test("scope: no like/follow/message notifications and no changes to the STEP 42 guard or anonymous/oneline code", () => {
  assert.doesNotMatch(executable, /post_likes|follows|messages|oneline|review_teacher_request|midhigh_admins/);
  assert.match(read("src/app/admin/verifications/page.tsx"), /REVIEW_ACTIONS_ENABLED\s*=\s*true/);
  assert.ok(existsSync(new URL("src/app/notifications/page.tsx", root)));
  assert.match(read("src/app/notifications/page.tsx"), /NotificationsPage/);
  const home = read("src/app/page.tsx");
  assert.match(read("src/components/SiteHeader.tsx"), /href="\/notifications"/);
  assert.match(home, /<SiteShell inline[\s>]/);
  for (const file of ["src/components/SiteSidebar.tsx", "src/components/SiteShell.tsx", "src/lib/siteMenu.ts",
    "src/lib/publicBoards.ts", "src/lib/boardConfig.ts", "src/components/AnonymousBoardPage.tsx", "src/lib/anonymousBoard.ts"]) {
    assert.doesNotMatch(read(file), /notification/i, file);
  }
});
