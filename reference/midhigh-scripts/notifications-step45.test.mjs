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
const sqlText = read("scripts/sql/step45-like-follow-notifications.sql");
const lines = sqlText.split(/\r?\n/);
const partAStart = lines.findIndex((line) => /^-- Part A\./.test(line));
const partBStart = lines.findIndex((line) => /^-- Part B\./.test(line));
const partCStart = lines.findIndex((line) => /^-- Part C\./.test(line));
const partA = lines.slice(partAStart, partBStart).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");

function fn(name) {
  const match = partA.match(new RegExp(`create (?:or replace )?function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  assert.ok(match, `missing function ${name}`);
  return match[0];
}

const like = { id: 1, kind: "like", actor_id: "u1", post_id: "p1", board_type: "free", post_title: "제목", created_at: "d", read_at: null };
const follow = { id: 2, kind: "follow", actor_id: "u2", post_id: null, board_type: null, post_title: null, created_at: "d", read_at: null };

test("client: like and follow rows are accepted only in their own shape", () => {
  assert.equal(lib.isAppNotification(like), true);
  assert.equal(lib.isAppNotification(follow), true);
  assert.equal(lib.isAppNotification({ ...follow, post_id: "p1" }), false);
  assert.equal(lib.isAppNotification({ ...like, post_id: null }), false);
  assert.equal(lib.isAppNotification({ ...like, post_title: null }), false);
  assert.equal(lib.isAppNotification({ ...like, kind: "message" }), false);
});

test("client: labels, text and links for like/follow; comment/answer behaviour unchanged", () => {
  assert.equal(lib.notificationKindLabel("like"), "좋아요");
  assert.equal(lib.notificationKindLabel("follow"), "구독");
  assert.equal(lib.notificationKindLabel("answer"), "답변");
  assert.equal(lib.notificationKindLabel("comment"), "댓글");
  assert.equal(lib.notificationText("가나", "like"), "가나님이 내 글에 좋아요를 눌렀습니다.");
  assert.equal(lib.notificationText("가나", "follow"), "가나님이 나를 구독했습니다.");
  assert.equal(lib.notificationText("가나", "answer"), "가나님이 내 글에 답변을 남겼습니다.");
  assert.equal(lib.notificationHref(like), "/board/free?post=p1");
  assert.equal(lib.notificationHref(follow), "/profile/u2");
  assert.equal(lib.notificationHref({ ...like, board_type: "anonymous" }), null);
  assert.equal(lib.notificationHref({ board_type: null, post_id: null }), null);
});

test("SQL: migration targets STEP 45 objects only and never re-creates STEP 44 objects", () => {
  assert.doesNotMatch(executable, /create table|create function public\.(notify_on_comment_insert)|create trigger notify_on_comment_insert/i);
  assert.doesNotMatch(executable, /drop (table|function public\.notify_on_comment_insert)|truncate/i);
  assert.doesNotMatch(executable, /anon_private|anon_(list|get|create|update|delete|my)_/);
  const triggers = [...executable.matchAll(/create trigger \w+\s+after (insert|delete) on (public\.\w+)/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(triggers, ["insert:public.post_likes", "delete:public.post_likes", "insert:public.follows", "delete:public.follows"]);
});

test("SQL: notifications relaxed minimally; shape, kind and uniqueness are enforced by the DB", () => {
  assert.match(partA, /alter column post_id\s+drop not null/);
  assert.match(partA, /alter column comment_id drop not null/);
  assert.match(partA, /check \(kind in \('comment', 'answer', 'like', 'follow'\)\)/);
  assert.match(partA, /kind in \('comment', 'answer'\) and post_id is not null and comment_id is not null/);
  assert.match(partA, /kind = 'like'\s+and post_id is not null and comment_id is null/);
  assert.match(partA, /kind = 'follow'\s+and post_id is null\s+and comment_id is null/);
  assert.match(partA, /unique index notifications_like_unique\s+on public\.notifications \(actor_id, post_id\)\s+where kind = 'like'/);
  assert.match(partA, /unique index notifications_follow_unique on public\.notifications \(actor_id, recipient_id\) where kind = 'follow'/);
  assert.doesNotMatch(executable, /notifications_comment_unique|drop constraint notifications_(not_self|comment)/);
  assert.doesNotMatch(executable, /update public\.notifications|delete from public\.notifications(?! n\b)/);
});

test("SQL: recipients come from the DB; self like/follow are skipped; duplicates do nothing", () => {
  const likeIns = fn("notify_on_like_insert");
  assert.match(likeIns, /select p\.author_id, p\.board_type into v_recipient, v_board\s+from public\.posts p\s+where p\.id = new\.post_id/);
  assert.match(likeIns, /v_recipient is null or v_recipient = new\.user_id then\s+return new;/);
  assert.match(likeIns, /v_board not in \('free', 'welcome', 'question'\)/);
  assert.match(likeIns, /on conflict \(actor_id, post_id\) where kind = 'like' do nothing/);
  const keys = [...likeIns.match(/v_board not in \(([^)]*)\)/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, [...boardConfig.BOARD_KEYS]);
  const followIns = fn("notify_on_follow_insert");
  assert.match(followIns, /new\.follower_id = new\.following_id then\s+return new;/);
  assert.match(followIns, /values \(new\.following_id, new\.follower_id, 'follow'\)/);
  assert.match(followIns, /on conflict \(actor_id, recipient_id\) where kind = 'follow' do nothing/);
  assert.doesNotMatch(executable, /p_recipient|p_user_id|p_actor/);
});

test("SQL: cancelling a like/follow removes only that notification", () => {
  assert.match(fn("notify_on_like_delete"), /delete from public\.notifications n\s+where n\.kind = 'like' and n\.actor_id = old\.user_id and n\.post_id = old\.post_id/);
  assert.match(fn("notify_on_follow_delete"), /delete from public\.notifications n\s+where n\.kind = 'follow' and n\.actor_id = old\.follower_id and n\.recipient_id = old\.following_id/);
});

test("SQL: all four trigger functions isolate failures, log ids only, and stay closed to app roles", () => {
  for (const name of ["notify_on_like_insert", "notify_on_like_delete", "notify_on_follow_insert", "notify_on_follow_delete"]) {
    const body = fn(name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
    assert.match(body, /exception when others then\s+raise warning 'step45 notify failed: trigger=\w+ sqlstate=% message=%/, name);
    assert.doesNotMatch(body.split(/exception when others/)[1], /raise exception/, name);
    assert.doesNotMatch(body, /nickname|content|email/i, name);
    assert.doesNotMatch(body, /execute\s+(format|')|format\(/i, name);
    assert.match(partA, new RegExp(`revoke all on function public\\.${name}\\(\\)\\s+from public, anon, authenticated;`), name);
  }
  assert.doesNotMatch(executable, /grant execute on function public\.notify_on_/i);
  assert.doesNotMatch(executable, /create policy|grant (select|insert|update|delete|all)/i);
  assert.doesNotMatch(executable, /disable trigger|enable trigger|alter table public\.(post_likes|follows|posts|comments)|(insert into|update) public\.(post_likes|follows|posts|comments|profiles)\b/i);
});

test("SQL: notification_list keeps its return columns, grants and follow handling", () => {
  const list = fn("notification_list");
  assert.match(list, /create or replace function public\.notification_list\(\)/);
  assert.match(list, /id\s+bigint,\s+kind\s+text,\s+actor_id\s+uuid,\s+post_id\s+uuid,\s+board_type\s+text,\s+post_title\s+text,\s+created_at\s+timestamptz/);
  assert.match(list, /left join public\.posts p on p\.id = n\.post_id/);
  assert.match(list, /n\.kind = 'follow' or p\.board_type in \('free', 'welcome', 'question'\)/);
  assert.match(list, /where n\.recipient_id = v_uid/);
  assert.match(list, /notification_login_required[\s\S]*?'28000'/);
  assert.match(partA, /grant execute on function public\.notification_list\(\) to authenticated;/);
});

test("SQL: gate verifies prerequisites; rollback stays commented", () => {
  for (const text of [
    "STEP 44 objects (notifications / notification_list / notify_on_comment_insert) not found",
    "public.posts / post_likes / follows not found",
    "unexpected or missing columns",
    "notifications_kind_check not found",
    "current role does not own public.notifications",
    "cannot create triggers on public.post_likes / public.follows",
    "STEP 45 objects already exist",
  ]) assert.ok(partA.includes(text), text);
  for (const col of ["('post_likes', 'user_id', 'uuid')", "('follows', 'following_id', 'uuid')", "('notifications', 'comment_id', 'uuid')"]) {
    assert.ok(partA.includes(col), col);
  }
  assert.match(partA, /^begin;$/m);
  assert.match(partA, /^commit;$/m);
  const rollback = lines.slice(partCStart).filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(rollback.length, 0);
});

test("scope: STEP 44 SQL untouched in behaviour; page remains RPC-only; no read state or messages", () => {
  const page = read("src/components/NotificationsPage.tsx");
  assert.doesNotMatch(page, /supabase\s*\.from\(|\.insert\(|\.update\(|\.delete\(/);
  // 읽음 상태는 STEP 46(별도 SQL)에서 다룬다. STEP 45 SQL 자체에는 읽음 컬럼이 없고 쪽지도 없다.
  assert.doesNotMatch(executable, /read_at|is_read|mark_read/);
  assert.doesNotMatch(page + read("src/lib/notifications.ts") + executable, /public\.messages|direct_message/);
  assert.doesNotMatch(page + read("src/lib/notifications.ts"), /anon_private|anonymous|Anonymous/);
  assert.match(read("src/app/admin/verifications/page.tsx"), /REVIEW_ACTIONS_ENABLED\s*=\s*true/);
  const step44 = read("scripts/sql/step44-comment-notifications.sql");
  assert.match(step44, /create function public\.notify_on_comment_insert\(\)/);
  for (const file of ["src/components/PostLikeButton.tsx", "src/components/FollowButton.tsx", "src/components/BoardPage.tsx"]) {
    assert.doesNotMatch(read(file), /notification/i, file);
  }
});
