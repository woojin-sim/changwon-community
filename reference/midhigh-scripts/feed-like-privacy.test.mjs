import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

function loadModule(path) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: () => assert.fail("no dependencies expected") }, { filename: path });
  return exports;
}

const likes = loadModule("src/lib/postLikes.ts");

const sqlText = read("scripts/sql/step50-feed-like-privacy.sql");
const lines = sqlText.split(/\r?\n/);
const partIndex = (letter) => lines.findIndex((line) => new RegExp(`^-- Part ${letter}\\.`).test(line));
const part = (from, to) => lines.slice(partIndex(from), to ? partIndex(to) : undefined).join("\n");
const executable = (text) => text.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("--")).join("\n");
const noLiterals = (text) => executable(text).replace(/'[^']*'/g, "''");
const partA = part("A", "B");
const partC = part("C", "D");
const partE = part("E");

function rpcClient(handler) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) { calls.push({ name, args }); return handler(args, calls.length); },
    from() { assert.fail("post_likes must not be read directly"); },
  };
}

test("fetchPostLikeCounts: chunks by 100, dedupes, maps missing ids to absence and never reads tables", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `p-${i}`);
  const client = rpcClient(({ p_post_ids }) => ({
    data: p_post_ids.filter((id) => id !== "p-3").map((id) => ({ post_id: id, like_count: id === "p-0" ? "7" : 1 })),
    error: null,
  }));
  const counts = await likes.fetchPostLikeCounts(client, [...ids, "p-1", ""]);
  assert.equal(client.calls.length, 3);
  assert.ok(client.calls.every((call) => call.name === "post_like_counts" && call.args.p_post_ids.length <= 100));
  assert.equal(counts["p-0"], 7);
  assert.equal(counts["p-3"], undefined);
  assert.equal(await likes.fetchPostLikeCount(rpcClient(() => ({ data: [], error: null })), "x"), 0);
  assert.deepEqual(Object.keys(await likes.fetchPostLikeCounts(client, [])), []);
});

test("fetchPostLikeCounts: RPC errors and malformed responses are surfaced, not hidden as zero", async () => {
  await assert.rejects(likes.fetchPostLikeCounts(rpcClient(() => ({ data: null, error: new Error("denied") })), ["a"]), /denied/);
  for (const data of [null, [{ post_id: "a" }], [{ post_id: "a", like_count: -1 }], [{ post_id: "a", like_count: "x" }]]) {
    await assert.rejects(likes.fetchPostLikeCounts(rpcClient(() => ({ data, error: null })), ["a"]), /invalid_response/);
  }
});

test("client: the only post_likes reads are the user's own row; counts go through the RPC helper", () => {
  const button = read("src/components/PostLikeButton.tsx");
  assert.match(button, /fetchPostLikeCount\(createClient\(\), postId\)/);
  assert.doesNotMatch(button, /count:\s*"exact"/);
  const own = button.match(/\.from\("post_likes"\)\s*\.select\([^)]*\)([\s\S]*?)(?:\.maybeSingle|;)/);
  assert.match(own[1], /\.eq\("user_id"/);
  const feed = read("src/components/IntegratedFeed.tsx");
  assert.match(feed, /fetchPostLikeCounts\(supabase, candidateIds\)/);
  assert.doesNotMatch(feed, /post_likes/);
  assert.doesNotMatch(read("src/lib/pagination.ts"), /post_likes/);
  assert.match(read("src/lib/pagination.ts"), /table: "comments",/);
  const mine = read("src/lib/myActivity.ts") + read("src/app/my-activity/page.tsx");
  assert.doesNotMatch(mine, /from\("post_likes"\)/);
  const helper = read("src/lib/postLikes.ts");
  assert.doesNotMatch(helper, /supabase\.from\(|anon_private|anonymous/i);
});

test("verify scripts: post_likes counts are own-row or go through the post_like_counts RPC", () => {
  for (const file of readdirSync(fileURLToPath(new URL("scripts/", root))).filter((name) => /^verify-.*-(live|browser)\.mjs$/.test(name))) {
    const text = read(`scripts/${file}`);
    for (const line of text.split("\n")) {
      if (/from\("post_likes"\)\.select\([^)]*count:\s*"exact"/.test(line)) {
        assert.match(line, /\.eq\("user_id"/, `${file}: ${line.trim()}`);
      }
    }
  }
  for (const file of ["verify-question-board-live.mjs", "verify-welcome-board-social-live.mjs"]) {
    assert.match(read(`scripts/${file}`), /rpc\("post_like_counts", \{ p_post_ids: \[id\] \}\)/, file);
  }
});

test("feed: title and preview each link to the same board detail route as '댓글 보기'; controls stay outside links", () => {
  const feed = read("src/components/IntegratedFeed.tsx");
  assert.match(feed, /const postHref = boardPostHref\(post\.board_type, post\.id\);/);
  const titleBlock = feed.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)[1];
  const previewBlock = feed.match(/<p className="mt-3 whitespace-pre-wrap[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.match(titleBlock, /<Link href=\{postHref\}[^>]*>\s*\{post\.title\}\s*<\/Link>/);
  assert.match(previewBlock, /<Link href=\{postHref\}[^>]*>\s*\{post\.content\}\s*<\/Link>/);
  assert.match(feed, /cursor-pointer/);
  assert.match(feed, /focus-visible:outline/);
  // '댓글 보기' keeps the same href and no link contains another link or a control
  assert.match(feed, /<Link\s+href=\{postHref\}\s+className="text-sm font-medium text-blue-600 hover:underline"\s*>\s*댓글 보기/);
  for (const block of [titleBlock, previewBlock]) assert.doesNotMatch(block, /PostLikeButton|FollowButton|<button/);
  assert.equal((titleBlock.match(/<Link/g) ?? []).length, 1);
  assert.equal((previewBlock.match(/<Link/g) ?? []).length, 1);
  assert.doesNotMatch(feed, /\/board\/\$\{/);
});

test("PostLikeButton: count RPC failure cannot leave a stale 'not liked' state; duplicate inserts are safe", () => {
  const button = read("src/components/PostLikeButton.tsx");
  // my-like lookup and count RPC are loaded independently
  assert.match(button, /Promise\.allSettled\(\[loadMyLike\(\), loadCount\(\)\]\)/);
  // clicks are blocked until the user's own like state is known, and double clicks are blocked synchronously
  assert.match(button, /busyRef\.current \|\| loading \|\| !likeKnown/);
  assert.match(button, /disabled=\{saving \|\| loading \|\| !likeKnown\}/);
  // unique violation on insert means "already liked", not a failure
  assert.match(button, /error\.code !== "23505"/);
  // the write result is committed before the count refresh, whose failure must not revert it
  assert.ok(button.indexOf("setLiked(!wasLiked)") < button.indexOf("await loadCount()"));
  // PostgrestError is not an Error instance
  assert.doesNotMatch(button, /error instanceof Error/);
  // the old pattern (count failure aborting the whole reload) is gone
  assert.doesNotMatch(button, /loadLikes/);
});

test("SQL layout: stages are separate and ordered, with an explicit client-switch gate before the RLS change", () => {
  for (const letter of ["0", "A", "B", "C", "D", "E"]) assert.ok(partIndex(letter) >= 0, `Part ${letter}`);
  assert.ok(partIndex("0") < partIndex("A") && partIndex("A") < partIndex("B") && partIndex("B") < partIndex("C"));
  assert.ok(partIndex("C") < partIndex("D") && partIndex("D") < partIndex("E"));
  assert.match(sqlText, /클라이언트 배포·검증을 먼저 끝내십시오/);
  assert.ok(sqlText.indexOf("클라이언트 배포·검증을 먼저") < sqlText.indexOf("create policy \"Users can read own post likes\""));
  // Part 0, B and D are read-only.
  for (const [from, to] of [["0", "A"], ["B", "C"], ["D", "E"]]) {
    assert.doesNotMatch(noLiterals(part(from, to)), /\b(insert|update|delete|drop|create|alter|grant|revoke)\b/i);
  }
  // The RPC part never touches policies; the RLS part never creates functions.
  assert.doesNotMatch(executable(partA), /\b(create|drop|alter) policy|alter table/i);
  assert.doesNotMatch(executable(partC), /create function|grant execute/i);
});

test("post_like_counts: definer with fixed search_path, auth.uid + approved gate, bounded input, counts-only output", () => {
  const fn = executable(partA);
  assert.match(fn, /create function public\.post_like_counts\(p_post_ids uuid\[\]\)/);
  assert.match(fn, /returns table \(\s*post_id\s+uuid,\s*like_count bigint\s*\)/);
  assert.match(fn, /security definer\s+set search_path = ''/);
  assert.match(fn, /v_uid uuid := auth\.uid\(\)/);
  assert.match(fn, /verification_status = 'approved'/);
  assert.match(fn, /cardinality\(p_post_ids\) > 100/);
  assert.match(fn, /array_position\(p_post_ids, null\) is not null/);
  assert.match(fn, /p\.board_type in \('free', 'welcome', 'question'\)/);
  assert.match(fn, /revoke all on function public\.post_like_counts\(uuid\[\]\) from public, anon, authenticated/);
  assert.match(fn, /grant execute on function public\.post_like_counts\(uuid\[\]\) to authenticated/);
  assert.doesNotMatch(fn, /grant execute[^;]*\sto\s[^;]*\b(anon|public)\b/);
  // No voter identity leaves the function.
  const body = fn.slice(fn.indexOf("return query"), fn.indexOf("$f$;", fn.indexOf("return query")));
  assert.doesNotMatch(body, /pl\.user_id\s*(,|\bas\b)|\bpl\.created_at\b/);
  assert.doesNotMatch(sqlText.replace(/^--.*$/gm, ""), /anon_private|anonymous/i);
});

test("RLS replacement: gated on the RPC, drops only the open SELECT policy, keeps INSERT/DELETE policies", () => {
  const rls = executable(partC);
  assert.match(rls, /to_regprocedure\('public\.post_like_counts\(uuid\[\]\)'\) is null/);
  assert.match(rls, /relrowsecurity/);
  assert.match(rls, /drop policy "Authenticated users can read post likes" on public\.post_likes;/);
  assert.match(rls, /for select\s+to authenticated\s+using \(user_id = \(select auth\.uid\(\)\)\)/);
  assert.match(rls, /cmd in \('SELECT', 'ALL'\)/);
  assert.equal((rls.match(/drop policy/g) ?? []).length, 1);
  assert.doesNotMatch(rls, /for (insert|delete|update|all)/i);
  assert.doesNotMatch(executable(sqlText), /\b(delete from|truncate|update public\.|insert into|alter table)\b/i);
});

test("posts visibility gate: Part A fails closed unless the post read rule equals the RPC's board_type rule", () => {
  const fn = executable(partA);
  assert.match(fn, /visibility-state columns/);
  assert.match(fn, /'deleted_at'[\s\S]*'is_hidden'[\s\S]*'is_draft'[\s\S]*'status'/);
  assert.match(fn, /permissive = 'RESTRICTIVE' and cmd in \('SELECT', 'ALL'\)/);
  assert.match(fn, /qual in \('true'/);
  assert.ok(fn.indexOf("no unconditional authenticated SELECT policy") < fn.indexOf("create function public.post_like_counts"));
  assert.match(part("0", "A"), /0-9\./);
});

test("rollback is commented out and restores the policy before dropping the RPC", () => {
  assert.ok(partE.split(/\r?\n/).filter((line) => !line.startsWith("--") && line.trim()).length === 0);
  assert.ok(partE.indexOf("drop policy if exists \"Users can read own post likes\"") < partE.indexOf("drop function if exists public.post_like_counts"));
  assert.match(partE, /using \(true\)/);
});

test("scope: STEP 42 guard, anonymous code and menu are untouched by the like-count change", () => {
  assert.match(read("src/app/admin/verifications/page.tsx"), /REVIEW_ACTIONS_ENABLED\s*=\s*true/);
  for (const file of ["src/components/AnonymousBoardPage.tsx", "src/lib/anonymousBoard.ts"]) {
    assert.doesNotMatch(read(file), /post_like_counts|postLikes/, file);
  }
  assert.doesNotMatch(read("src/lib/siteMenu.ts"), /post_like_counts/);
});
