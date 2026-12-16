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
  vm.runInNewContext(compiled, { exports, require: (name) => assert.fail(`Unexpected dependency: ${name}`), setTimeout, clearTimeout, Date, Promise, Set, Map, Array, Object, TypeError }, { filename: path });
  return exports;
}

const follows = loadModule("src/lib/follows.ts");

// follows 테이블과 get_public_profiles 를 흉내 내는 가짜 클라이언트. 호출 기록을 남긴다.
function fakeClient({ rows, approved }) {
  const log = { queries: [], rpc: [] };
  const client = {
    rpc: async (name, args) => {
      log.rpc.push({ name, args });
      return { data: args.p_user_ids.filter((id) => approved.has(id)).map((id) => ({ id, nickname: `n-${id}`, school_level: "middle", subject: "수학" })), error: null };
    },
    from: (table) => {
      const q = { table, filters: [], select: null, head: false, range: null };
      log.queries.push(q);
      const builder = {
        select: (columns, options) => { q.select = columns; q.head = Boolean(options?.head); return builder; },
        eq: (column, value) => { q.filters.push(["eq", column, value]); return builder; },
        in: (column, values) => { q.filters.push(["in", column, values]); return builder; },
        order: () => builder,
        range: (from, to) => { q.range = [from, to]; return builder; },
        then: (resolve, reject) => {
          let data = rows.filter((row) => q.filters.every(([op, column, value]) => (op === "eq" ? row[column] === value : value.includes(row[column]))));
          const count = data.length;
          if (q.range) data = data.slice(q.range[0], q.range[1] + 1);
          return Promise.resolve({ data: q.head ? null : data, count, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    auth: { getSession: async () => ({ data: { session: { user: { id: "me" } } }, error: null }) },
  };
  return { client, log };
}

test("describeFollowError maps DB errors to Korean guidance and never leaks the raw message", () => {
  const raw = "new row violates row-level security policy for table \"follows\"";
  const message = follows.describeFollowError({ code: "42501", message: raw });
  assert.match(message, /승인된 교사/);
  assert.ok(!message.includes("row-level"));
  assert.equal(follows.describeFollowError({ code: "23505", message: "duplicate key" }), "이미 구독 중인 회원입니다.");
  assert.equal(follows.describeFollowError({ code: "23514", message: "check" }), "자기 자신은 구독할 수 없습니다.");
  assert.match(follows.describeFollowError(new TypeError("Failed to fetch")), /네트워크/);
  assert.equal(follows.describeFollowError({ code: "XX", message: "boom: secret detail" }), follows.FOLLOW_MESSAGES.saveFailed);
  assert.equal(follows.describeFollowError(null, "대체"), "대체");
});

test("fetchFollowPage reads limit+1 rows, reports hasMore and drops profiles that are not public", async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ follower_id: `f${i}`, following_id: "owner", created_at: i }));
  const approved = new Set(rows.map((row) => row.follower_id).filter((id) => id !== "f3"));
  const { client, log } = fakeClient({ rows, approved });

  const page = await follows.fetchFollowPage(client, "owner", "followers", 0, 20);
  assert.deepEqual(log.queries[0].range, [0, 20]);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 20);
  assert.equal(page.members.length, 19, "비공개(미승인) 프로필은 목록에서 빠진다");
  assert.ok(!page.members.some((member) => member.id === "f3"));
  assert.ok(log.rpc.every((call) => call.args.p_user_ids.length <= 100), "get_public_profiles 입력은 항상 100개 이하");

  const last = await follows.fetchFollowPage(client, "owner", "followers", 20, 20);
  assert.equal(last.hasMore, false);
  assert.equal(last.members.length, 5);
});

test("fetchFollowCounts recounts the viewer's own following by visible profiles only", async () => {
  const rows = [
    { follower_id: "me", following_id: "a" },
    { follower_id: "me", following_id: "b" },
    { follower_id: "me", following_id: "gone" },
    { follower_id: "x", following_id: "me" },
  ];
  const approved = new Set(["a", "b"]);
  const own = await follows.fetchFollowCounts(fakeClient({ rows, approved }).client, "me", "me");
  assert.deepEqual({ ...own }, { followers: 1, following: 2 });

  const other = await follows.fetchFollowCounts(fakeClient({ rows, approved }).client, "me", "someone");
  assert.equal(other.following, 3, "다른 회원의 숫자는 RLS 가 이미 같은 기준이라 그대로 센다");
});

test("checkFollowing batches many buttons into a single follows query", async () => {
  const rows = [{ follower_id: "me", following_id: "a" }];
  const { client, log } = fakeClient({ rows, approved: new Set() });
  const results = await Promise.all(["a", "b", "c"].map((id) => follows.checkFollowing(client, "me", id)));
  assert.deepEqual(results, [true, false, false]);
  assert.equal(log.queries.filter((q) => q.table === "follows").length, 1);
});

test("getFollowViewer reads the local session and caches the approval lookup", async () => {
  const { client, log } = fakeClient({ rows: [], approved: new Set(["me"]) });
  const first = await follows.getFollowViewer(client);
  const second = await follows.getFollowViewer(client);
  assert.deepEqual({ ...first }, { userId: "me", approved: true });
  assert.deepEqual({ ...second }, { userId: "me", approved: true });
  assert.equal(log.rpc.length, 1);
});

test("source: UI uses 구독 wording, reuses AuthorAvatar and keeps writes on the existing follows path", () => {
  function files(dir) {
    return readdirSync(fileURLToPath(new URL(`${dir}/`, root)), { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    });
  }
  for (const path of files("src")) assert.doesNotMatch(read(path), /팔로/, path);

  const list = read("src/app/profile/[id]/connections/ConnectionsClient.tsx");
  assert.match(list, /AuthorAvatar/);
  assert.match(list, /href=\{`\/profile\/\$\{member\.id\}`\}/);
  assert.match(list, /더 보기/);
  assert.match(list, /member\.id !== viewer\.userId/);
  assert.match(list, /initialFollowing=\{followingIds\.has\(member\.id\)\}/);
  assert.doesNotMatch(list, /\.from\("follows"\)/, "목록 화면은 구독 상태를 배치 헬퍼로만 조회한다");

  const button = read("src/components/FollowButton.tsx");
  assert.match(button, /\.from\("follows"\)\.delete\(\)\.eq\("follower_id", authUserId\)\.eq\("following_id", targetUserId\)/);
  assert.match(button, /insert\(\{ follower_id: authUserId, following_id: targetUserId \}\)/);
  assert.match(button, /busyRef\.current/);
  assert.match(button, /describeFollowError/);
  assert.doesNotMatch(button, /setErrorMessage\(\s*error instanceof Error/);

  const profile = read("src/app/profile/[id]/ProfileClient.tsx");
  assert.match(profile, /fetchFollowCounts/);
  assert.match(profile, /onChange=\{refreshFollowCounts\}/);

  const lib = read("src/lib/follows.ts");
  assert.doesNotMatch(lib, /\.(insert|delete|update|upsert)\(/, "쓰기는 FollowButton 의 기존 경로(RLS)만 사용한다");
  assert.doesNotMatch(lib, /anon_private|anonymous|notification/i);
});
