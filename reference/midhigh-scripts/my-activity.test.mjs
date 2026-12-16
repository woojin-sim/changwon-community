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
      if (name in dependencies) return dependencies[name];
      assert.fail(`Unexpected dependency: ${name}`);
    },
  }, { filename: path });
  return exports;
}

// 값이 vm 컨텍스트에서 만들어져 프로토타입이 달라 deepEqual 전에 평탄화한다.
const plain = (value) => JSON.parse(JSON.stringify(value));

const boardConfig = loadModule("src/lib/boardConfig.ts");
const boards = loadModule("src/lib/publicBoards.ts", { "@/lib/boardConfig": boardConfig });
const pagination = loadModule("src/lib/pagination.ts");
const act = loadModule("src/lib/myActivity.ts", { "@/lib/pagination": pagination, "@/lib/publicBoards": boards });

const lines = read("scripts/sql/step49-my-activity.sql").split(/\r?\n/);
const partIndex = (letter) => lines.findIndex((line) => new RegExp(`^-- Part ${letter}\\.`).test(line));
const partA = lines.slice(partIndex("A"), partIndex("B")).join("\n");
const partB = lines.slice(partIndex("B"), partIndex("C")).join("\n");
const partC = lines.slice(partIndex("C")).join("\n");
const executable = lines.filter((line) => !line.trimStart().startsWith("--")).join("\n");
const fnBody = (name) => {
  const match = partA.match(new RegExp(`create function public\\.${name}\\([\\s\\S]*?\\n\\$f\\$;`));
  assert.ok(match, name);
  return match[0];
};

// ---- SQL ----------------------------------------------------------------

test("SQL: Part 0/A/B/C, single transaction, rollback commented out", () => {
  assert.ok(partIndex("0") > 0 && partIndex("A") > partIndex("0") && partIndex("B") > partIndex("A") && partIndex("C") > partIndex("B"));
  assert.equal(lines.filter((line) => /^begin;/.test(line)).length, 1);
  assert.match(partA, /^begin;/m);
  assert.match(partA, /^commit;/m);
  for (const line of partC.split(/\r?\n/).filter((l) => l.trim() && !/^-- Part C/.test(l))) {
    assert.match(line, /^\s*--/, "Part C must stay commented out");
  }
  assert.match(partC, /drop function if exists public\.activity_liked_posts\(integer\)/);
  assert.match(partC, /drop function if exists public\.activity_comments\(uuid, integer\)/);
});

test("SQL: read-only — no tables, columns, policies, triggers, writes or publication changes", () => {
  assert.doesNotMatch(
    executable,
    /\b(insert into|update\s+public|delete from|truncate|create table|alter table|create policy|drop policy|create trigger|create index|alter publication|disable row level security)\b/i
  );
  assert.doesNotMatch(executable, /anon_private|anon_[a-z]+\(|anonymous/i);
  assert.doesNotMatch(executable, /security definer/i);
});

test("SQL: both functions are SECURITY INVOKER, stable, search_path fixed, auth.uid() based, approved teachers only", () => {
  for (const name of ["activity_liked_posts", "activity_comments"]) {
    const body = fnBody(name);
    assert.match(body, /security invoker/);
    assert.match(body, /\bstable\b/);
    assert.match(body, /set search_path = ''/);
    assert.match(body, /v_uid\s+uuid := auth\.uid\(\)/);
    assert.match(body, /activity_login_required/);
    assert.match(body, /pr\.id = v_uid and pr\.verification_status = 'approved'/);
    assert.match(body, /activity_invalid_page/);
    assert.match(body, /limit 10 offset \(v_page - 1\) \* 10/);
    assert.match(body, /ceil\(v_total \/ 10\.0\)/, "out-of-range pages are clamped");
  }
  assert.match(fnBody("activity_comments"), /order by c\.created_at desc, c\.id desc/);
});

test("SQL: liked list takes no member id, only reads the caller's likes and sorts by like time", () => {
  const body = fnBody("activity_liked_posts");
  assert.match(body, /activity_liked_posts\(p_page integer\)/);
  assert.doesNotMatch(body.split("as $f$")[0], /p_user_id|uuid\)/);
  assert.match(body, /pl\.user_id = v_uid/);
  assert.doesNotMatch(body, /p_user_id/);
  assert.match(body, /max\(pl\.created_at\) as liked_at/);
  assert.match(body, /order by pl\.liked_at desc nulls last, pl\.post_id desc/);
  assert.doesNotMatch(body, /order by p\.created_at/);
  assert.match(body.split("as $f$")[0], /liked_at\s+timestamptz/);
  assert.doesNotMatch(body, /post_created_at/);
});

test("SQL: comments list is restricted to a member's comments on public boards", () => {
  const body = fnBody("activity_comments");
  assert.match(body, /activity_comments\(p_user_id uuid, p_page integer\)/);
  assert.match(body, /c\.author_id = p_user_id/);
  assert.match(body, /activity_invalid_user/);
  assert.match(body, /left\(coalesce\(c\.content, ''\)::text, 200\)/);
});

test("SQL: board allowlist equals PROFILE_BOARD_TYPES", () => {
  const sqlLists = [...partA.matchAll(/board_type in \(([^)]*)\)/g)].map((m) => m[1].replace(/'/g, "").split(",").map((s) => s.trim()));
  assert.equal(sqlLists.length, 4);
  for (const list of sqlLists) assert.deepEqual(list, [...boards.PROFILE_BOARD_TYPES]);
});

test("SQL: gate checks columns/types, read grants, status-update privilege and existing objects; grants are authenticated-only", () => {
  for (const text of ["unexpected columns/types", "authenticated cannot SELECT", "can UPDATE profiles.verification_status", "functions already exist"]) {
    assert.ok(partA.includes(text), text);
  }
  assert.ok(partA.includes("('post_likes', 'created_at', 'timestamp with time zone')"), "gate requires post_likes.created_at");
  assert.ok(partA.includes("'public.post_likes', 'created_at', 'SELECT'"), "gate requires SELECT on post_likes.created_at");
  assert.match(partB, /liked_at_returned/);
  for (const name of ["activity_liked_posts(integer)", "activity_comments(uuid, integer)"]) {
    assert.ok(partA.includes(`revoke all on function public.${name} from public, anon, authenticated;`));
    assert.ok(partA.includes(`grant execute on function public.${name} to authenticated;`));
  }
  assert.match(partB, /definer_functions/);
  assert.match(partB, /anon_exec/);
});

// ---- client library -----------------------------------------------------

function mockClient({ rpc = {}, count = 0, rows = [] } = {}) {
  const log = { rpc: [], queries: [] };
  return {
    log,
    rpc: async (name, args) => {
      log.rpc.push({ name, args });
      return rpc[name] ?? { data: [], error: null };
    },
    from(table) {
      const query = { table, filters: [], order: [], range: null, head: false };
      log.queries.push(query);
      const builder = {
        select(columns, options) {
          query.columns = columns;
          query.head = Boolean(options?.head);
          return builder;
        },
        in(column, values) { query.filters.push(["in", column, values]); return builder; },
        eq(column, value) { query.filters.push(["eq", column, value]); return builder; },
        order(column, options) { query.order.push([column, options?.ascending]); return builder; },
        range(from, to) { query.range = [from, to]; return builder; },
        then(resolve) {
          resolve(query.head ? { count, data: null, error: null } : { data: rows, error: null });
        },
      };
      return builder;
    },
  };
}

const P1 = "11111111-1111-4111-8111-111111111111";

test("lib: liked posts call the RPC with the page only (no member id) and drop non-public boards", async () => {
  const client = mockClient({
    rpc: {
      activity_liked_posts: {
        error: null,
        data: [
          { post_id: P1, title: "A", board_type: "free", liked_at: "2026-01-02T00:00:00Z", author_id: "u2", total_count: 12 },
          { post_id: "p2", title: "hidden", board_type: "secret", liked_at: "2026-01-01T00:00:00Z", author_id: "u3", total_count: 12 },
          { post_id: "p3", title: "old like", board_type: "welcome", liked_at: null, author_id: "u4", total_count: 12 },
        ],
      },
    },
  });
  const result = await act.fetchLikedPosts(client, 2);
  assert.deepEqual(plain(client.log.rpc), [{ name: "activity_liked_posts", args: { p_page: 2 } }]);
  assert.equal(result.total, 12);
  assert.equal(result.page, 2);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].createdAt, "2026-01-02T00:00:00Z", "shows the like time");
  assert.equal(result.items[0].datePrefix, "좋아요 ");
  assert.equal(result.items[1].createdAt, null);
  assert.equal(result.items[0].href, `/board/free?post=${P1}`);
  assert.equal(result.items[0].authorId, "u2");
});

test("lib: comments RPC gets the member id and page; excerpt and link point at the post", async () => {
  const client = mockClient({
    rpc: {
      activity_comments: {
        error: null,
        data: [{ comment_id: "c1", post_id: P1, content: "hello", created_at: "2026-01-02T00:00:00Z", post_title: "T", board_type: "question", total_count: 1 }],
      },
    },
  });
  const result = await act.fetchPublicComments(client, "u1", 1);
  assert.deepEqual(plain(client.log.rpc), [{ name: "activity_comments", args: { p_user_id: "u1", p_page: 1 } }]);
  assert.equal(result.items[0].excerpt, "hello");
  assert.equal(result.items[0].href, `/board/question?post=${P1}`);
});

test("lib: own posts use the public-board allowlist, author filter, newest-first order and a clamped range", async () => {
  const client = mockClient({
    count: 25,
    rows: [{ id: P1, title: "mine", board_type: "welcome", created_at: "2026-01-02T00:00:00Z" }],
  });
  const result = await act.fetchPublicPosts(client, "u1", 99);
  assert.equal(result.page, 3);
  assert.equal(result.total, 25);
  const [countQuery, pageQuery] = client.log.queries;
  assert.equal(countQuery.head, true);
  for (const query of [countQuery, pageQuery]) {
    assert.equal(query.table, "posts");
    assert.deepEqual(plain(query.filters.find((f) => f[1] === "board_type")[2]), [...boards.PROFILE_BOARD_TYPES]);
    assert.deepEqual(query.filters.find((f) => f[1] === "author_id").slice(0, 3), ["eq", "author_id", "u1"]);
  }
  assert.deepEqual(plain(pageQuery.order), [["created_at", false], ["id", false]]);
  assert.deepEqual(plain(pageQuery.range), [20, 29]);
  assert.equal(result.items[0].href, `/board/welcome?post=${P1}`);
});

test("lib: empty results, shape errors and DB errors are surfaced, not turned into empty lists", async () => {
  const empty = await act.fetchPublicPosts(mockClient({ count: 0 }), "u1", 5);
  assert.deepEqual(plain({ items: empty.items, total: empty.total, page: empty.page }), { items: [], total: 0, page: 1 });
  const none = await act.fetchLikedPosts(mockClient(), 4);
  assert.deepEqual(plain({ total: none.total, page: none.page }), { total: 0, page: 1 });
  await assert.rejects(act.fetchLikedPosts(mockClient({ rpc: { activity_liked_posts: { data: [{ nope: 1 }], error: null } } }), 1), /invalid_response/);
  const failing = mockClient({ rpc: { activity_comments: { data: null, error: { code: "42883", message: "function does not exist" } } } });
  await assert.rejects(act.fetchPublicComments(failing, "u1", 1));
});

test("lib: error text is fixed Korean copy and never echoes DB messages", () => {
  assert.match(act.describeActivityError({ code: "28000" }), /로그인/);
  assert.match(act.describeActivityError({ message: "activity_teacher_required" }), /교사 인증/);
  const generic = act.describeActivityError({ code: "XX000", message: "relation public.secret does not exist" });
  assert.doesNotMatch(generic, /secret|relation/);
  assert.equal(act.parseActivityKind("posts"), "posts");
  assert.equal(act.parseActivityKind("<script>"), "liked");
  assert.equal(act.myActivityHref("comments"), "/my-activity?tab=comments");
});

// ---- UI / isolation -----------------------------------------------------

test("UI: tabs, reusable list, entry link; no anonymous data, no direct post_likes reads, menu untouched", () => {
  const files = ["src/lib/myActivity.ts", "src/components/ActivityList.tsx", "src/components/MyActivityPage.tsx", "src/app/my-activity/page.tsx"];
  for (const file of files) {
    const text = read(file);
    assert.doesNotMatch(text, /anon_private|anonymous|Anonymous|useAnonymousBoard|anon_[a-z]+/, file);
    assert.doesNotMatch(text, /from\("post_likes"\)|from\("comments"\)/, file);
  }
  const page = read("src/components/MyActivityPage.tsx");
  assert.match(page, /ACTIVITY_TABS/);
  assert.match(page, /<ActivityList/);
  const list = read("src/components/ActivityList.tsx");
  assert.match(list, /<Pagination/);
  assert.match(list, /role="alert"/);
  assert.match(list, /EMPTY_TEXT/);
  assert.match(read("src/components/HeaderProfileMenu.tsx"), /href="\/my-activity"/);
  assert.match(read("src/components/SiteHeader.tsx"), /<HeaderProfileMenu \/>/);
  assert.doesNotMatch(read("src/lib/siteMenu.ts"), /my-activity/);
  assert.deepEqual(
    plain(act.ACTIVITY_TABS.map((tab) => tab.key)),
    ["liked", "posts", "comments"]
  );
});
