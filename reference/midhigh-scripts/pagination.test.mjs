import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

function loadPagination() {
  const compiled = ts.transpileModule(read("src/lib/pagination.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require: () => ({}) });
  return mod.exports;
}

const p = loadPagination();

test("parsePageParam: invalid, zero, negative, decimal and huge values fall back to 1", () => {
  for (const value of [null, undefined, "", "0", "-1", "1.5", "abc", "1e3", "9999999", "100001"]) {
    assert.equal(p.parsePageParam(value), 1, String(value));
  }
  assert.equal(p.parsePageParam("3"), 3);
  assert.equal(p.parsePageParam("100000"), 100000);
});

test("page math: total pages, clamp and range", () => {
  assert.equal(p.getTotalPages(0), 1);
  assert.equal(p.getTotalPages(10), 1);
  assert.equal(p.getTotalPages(11), 2);
  assert.equal(p.clampPage(9, 25), 3);
  assert.equal(p.clampPage(0, 25), 1);
  assert.deepEqual({ ...p.getPageRange(1) }, { from: 0, to: 9 });
  assert.deepEqual({ ...p.getPageRange(3) }, { from: 20, to: 29 });
});

test("paginate: pages are disjoint and cover every item exactly once", () => {
  const items = Array.from({ length: 23 }, (_, i) => i);
  const seen = [];
  for (let page = 1; page <= p.getTotalPages(items.length); page += 1) seen.push(...p.paginate(items, page));
  assert.deepEqual(seen, items);
  assert.deepEqual([...p.paginate(items, 99)], []);
});

test("buildPageItems: windows with ellipsis and always includes first/last", () => {
  assert.deepEqual([...p.buildPageItems(1, 1)], [1]);
  assert.deepEqual([...p.buildPageItems(2, 4)], [1, 2, 3, 4]);
  assert.deepEqual([...p.buildPageItems(1, 20)], [1, 2, "ellipsis-end", 20]);
  assert.deepEqual([...p.buildPageItems(10, 20)], [1, "ellipsis-start", 9, 10, 11, "ellipsis-end", 20]);
  assert.deepEqual([...p.buildPageItems(20, 20)], [1, "ellipsis-start", 19, 20]);
});

test("compareNewest: same created_at is ordered by id desc, so sorting is deterministic", () => {
  const t = "2026-01-01T00:00:00.000Z";
  const rows = [
    { id: "a", created_at: t },
    { id: "c", created_at: t },
    { id: "b", created_at: t },
    { id: "z", created_at: "2025-12-31T00:00:00.000Z" },
  ];
  const sorted = [...rows].sort(p.compareNewest).map((r) => r.id);
  assert.deepEqual(sorted, ["c", "b", "a", "z"]);
  assert.deepEqual([...rows].reverse().sort(p.compareNewest).map((r) => r.id), sorted);
});

test("comparePopularity: score first, then newest, then id", () => {
  const t = "2026-01-01T00:00:00.000Z";
  const rows = [
    { id: "a", created_at: t, popularityScore: 1 },
    { id: "b", created_at: t, popularityScore: 5 },
    { id: "c", created_at: t, popularityScore: 5 },
    { id: "d", created_at: "2026-02-01T00:00:00.000Z", popularityScore: 5 },
  ];
  assert.deepEqual(rows.sort(p.comparePopularity).map((r) => r.id), ["d", "c", "b", "a"]);
  assert.equal(p.popularityScore(2, 3), 13);
});

test("fetchCountsByPostId: counts rows per post in one request per group", async () => {
  let rowCalls = 0;
  const counts = await p.fetchCountsByPostId(
    ["p1", "p2", "p3"],
    async () => {
      rowCalls += 1;
      const rows = [{ post_id: "p1" }, { post_id: "p1" }, { post_id: "p3" }];
      return { rows, total: rows.length, error: null };
    },
    async () => assert.fail("exact fallback must not run")
  );
  assert.equal(rowCalls, 1);
  assert.deepEqual({ ...counts }, { p1: 2, p3: 1 });
});

test("fetchCountsByPostId: server row cap triggers exact per-post counts instead of undercounting", async () => {
  const exactCalls = [];
  const counts = await p.fetchCountsByPostId(
    ["p1", "p2"],
    async () => ({ rows: Array.from({ length: 1000 }, () => ({ post_id: "p1" })), total: 1500, error: null }),
    async (id) => {
      exactCalls.push(id);
      return { count: id === "p1" ? 1500 : 3, error: null };
    }
  );
  assert.deepEqual(exactCalls.sort(), ["p1", "p2"]);
  assert.deepEqual({ ...counts }, { p1: 1500, p2: 3 });
});

test("fetchCountsByPostId: unknown total is treated as truncated; many ids are grouped by 25", async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `p${i}`);
  const sizes = [];
  await p.fetchCountsByPostId(
    ids,
    async (group) => {
      sizes.push(group.length);
      return { rows: [], total: 0, error: null };
    },
    async () => assert.fail("no fallback expected")
  );
  assert.deepEqual(sizes.sort((a, b) => b - a), [25, 25, 10]);

  let exact = 0;
  await p.fetchCountsByPostId(["x"], async () => ({ rows: [], total: null, error: null }), async () => {
    exact += 1;
    return { count: 0, error: null };
  });
  assert.equal(exact, 1);
});

test("fetchCountsByPostId: query errors propagate and are never reported as zero counts", async () => {
  const failure = { message: "boom" };
  await assert.rejects(
    p.fetchCountsByPostId(["p1"], async () => ({ rows: null, total: null, error: failure }), async () => ({ count: 0, error: null })),
    (error) => error === failure
  );
});

test("source contract: every paginated list uses stable order, range/count, Pagination and no 10000-row aggregation", () => {
  const freeBoard = read("src/components/BoardPage.tsx");
  const feed = read("src/components/IntegratedFeed.tsx");

  for (const [name, source] of [["free", freeBoard], ["feed", feed]]) {
    assert.match(source, /<Pagination/, `${name}: Pagination rendered`);
    assert.match(source, /\.order\("id", \{ ascending: false \}\)/, `${name}: id tiebreaker`);
    assert.match(source, /count: "exact"/, `${name}: total count`);
    assert.doesNotMatch(source, /\.limit\(10000\)/, `${name}: no capped aggregation`);
  }
  assert.match(freeBoard, /\.range\(from, to\)/);
  assert.match(feed, /\.range\(from, to\)/);
  assert.doesNotMatch(freeBoard, /\.limit\(100\);/, "free board list no longer capped at 100");
  assert.doesNotMatch(feed, /\.limit\(50\)/, "feeds no longer capped at 50");
});

test("source contract: STEP 34 attachment flows untouched in free board", () => {
  const freeBoard = read("src/components/BoardPage.tsx");
  assert.match(freeBoard + read("src/lib/richImages.ts"), /\/api\/post-attachments\/upload/);
  assert.match(freeBoard, /createSignedUrl\(path, 3600\)/);
  assert.match(freeBoard, /createSignedUrl\(item\.path, 120/);
});
