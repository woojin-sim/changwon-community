import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createClient } from "@supabase/supabase-js";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");
const compiled = new Map();
function load(path, dependencies = {}, globals = {}) {
  if (!compiled.has(path)) compiled.set(path, ts.transpileModule(source(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText);
  const exports = {};
  vm.runInNewContext(compiled.get(path), {
    exports, URL, URLSearchParams, AbortController, Event, console, ...globals,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}
const c = load("src/lib/freeBoardCategories.ts");
const p = load("src/lib/pagination.ts");
const q = load("src/lib/questionTopics.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// This validates the wire grammar locally; it is not a PostgreSQL execution test.
function decodeSearch(expression) {
  const result = [];
  let rest = expression;
  while (rest) {
    const match = /^(title|content)\.(ilike|imatch)\."((?:\\[\s\S]|[^"\\])*)"/.exec(rest);
    assert.ok(match, "Each OR alternative must contain one quoted literal");
    const [, column, operator, encoded] = match;
    const pattern = encoded.replace(/\\([\s\S])/g, "$1");
    result.push({ column, operator, pattern });
    rest = rest.slice(match[0].length);
    if (rest) {
      assert.equal(rest[0], ",");
      rest = rest.slice(1);
      assert.ok(rest);
    }
  }
  assert.deepEqual(result.map((item) => item.column), ["title", "content"]);
  return result;
}

function matchesSearch(row, expression) {
  return decodeSearch(expression).some(({ column, operator, pattern }) => {
    if (operator === "imatch") return new RegExp(pattern, "isu").test(row[column]);
    let regex = "^";
    for (let i = 0; i < pattern.length; i++) {
      const char = pattern[i];
      if (char === "\\") regex += regexEscape(pattern[++i]);
      else if (char === "%") regex += ".*";
      else if (char === "_") regex += ".";
      else regex += regexEscape(char);
    }
    return new RegExp(regex + "$", "isu").test(row[column]);
  });
}

function row(index, overrides = {}) {
  return {
    id: `post-${String(index).padStart(4, "0")}`, author_id: "fixture-author",
    board_type: "free", title: `수업 ${index}`, content: "본문",
    created_at: "2026-01-01T00:00:00.000Z", category: null, subcategory: null,
    ...overrides,
  };
}
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement(node)) return [];
  return [node, ...nodes(node.props.children)];
}
function text(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(text).join("");
  return React.isValidElement(node) ? text(node.props.children) : String(node);
}
const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
const richDocs = load("src/lib/richContent.ts");
// 본문 입력은 리치 에디터의 onChange(doc, text, fullDoc) 로 들어온다(새 글 에디터 id=new-post-content).
function typeBody(h, value) {
  const doc = richDocs.plainTextToRichDoc(value);
  h.find("textarea", (node) => String(node.props.id).includes("-post-content")).props.onChange(doc, value, doc);
}

function harness({ rows = [row(1)], comments = [], search = "", intercept, board = "free" } = {}) {
  let currentUrl = new URL(`http://localhost/board/${board}${search}`);
  const window = new EventTarget();
  Object.defineProperty(window, "location", { get: () => currentUrl });
  const historyCalls = [];
  window.history = {
    state: null,
    pushState(_state, _unused, url) { currentUrl = new URL(url, currentUrl); historyCalls.push("push"); },
    replaceState(_state, _unused, url) { currentUrl = new URL(url, currentUrl); historyCalls.push("replace"); },
  };
  window.scrollTo = () => {};
  window.confirm = () => true;
  const store = { posts: structuredClone(rows), comments: structuredClone(comments), user: { id: "fixture-author" } };
  const calls = [];
  const storageCalls = [];
  function builder(table) {
    const request = { table, action: "read", filters: [], orders: [] };
    const api = {
      select(columns, options) { request.columns = columns; request.options = options; return api; },
      eq(column, value) { request.filters.push([column, value]); return api; },
      in(column, values) { request.in = [column, values]; return api; },
      or(value) { request.or = value; return api; },
      order(column, options) { request.orders.push([column, options]); return api; },
      range(from, to) { request.range = [from, to]; return api; },
      limit(limit) { request.limit = limit; return api; },
      abortSignal(signal) { request.signal = signal; return api; },
      insert(payload) { request.action = "insert"; request.payload = plain(payload); return api; },
      update(payload) { request.action = "update"; request.payload = plain(payload); return api; },
      delete() { request.action = "delete"; return api; },
      single() { request.single = true; return api; },
      maybeSingle() { request.single = true; return api; },
      async then(resolve, reject) {
        try {
          calls.push(request);
          const intercepted = await intercept?.(request, store);
          if (intercepted !== undefined) return resolve(intercepted);
          if (table === "profiles") return resolve({ data: { nickname: "테스트 회원" }, error: null });
          assert.ok(table === "posts" || table === "comments", "No unrelated table access");
          let selected = store[table].filter((item) =>
            request.filters.every(([column, value]) => item[column] === value)
            && (!request.in || request.in[1].includes(item[request.in[0]]))
            && (!request.or || matchesSearch(item, request.or)));
          if (request.action === "insert") {
            const created = table === "posts" ? row(9000, request.payload)
              : { id: "comment-new", created_at: "2026-01-02T00:00:00.000Z", ...request.payload };
            store[table].push(created);
            selected = [created];
          } else if (request.action === "update") {
            selected.forEach((item) => Object.assign(item, request.payload));
          } else if (request.action === "delete") {
            store[table] = store[table].filter((item) => !selected.includes(item));
          }
          selected.sort((a, b) => {
            for (const [column, options] of request.orders) {
              if (a[column] === b[column]) continue;
              return (a[column] < b[column] ? -1 : 1) * (options.ascending ? 1 : -1);
            }
            return 0;
          });
          const count = request.options?.count === "exact" ? selected.length : null;
          if (request.range) selected = selected.slice(request.range[0], request.range[1] + 1);
          if (request.limit !== undefined) selected = selected.slice(0, request.limit);
          const data = request.options?.head ? null : request.single ? selected[0] ?? null : selected;
          resolve({ data: structuredClone(data), count, error: null });
        } catch (error) { reject(error); }
      },
    };
    return api;
  }
  const client = {
    from: builder,
    auth: { getUser: async () => ({ data: { user: store.user }, error: null }) },
    rpc: async (name, args) => {
      assert.equal(name, "get_public_profiles");
      return { data: args.p_user_ids.map((id) => ({ id, nickname: "테스트 회원", school_level: "middle", subject: "국어" })), error: null };
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "post-attachments");
        return { list: async () => { storageCalls.push("list"); return { data: [], error: null }; } };
      },
    },
  };
  const slots = [];
  let cursor = 0, dirty = true, tree, effects = [];
  function slot() { return cursor++; }
  const hooks = {
    useState(initial) {
      const index = slot();
      if (!slots[index]) slots[index] = {
        value: typeof initial === "function" ? initial() : initial,
        set(value) {
          const next = typeof value === "function" ? value(slots[index].value) : value;
          if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; }
        },
      };
      return [slots[index].value, slots[index].set];
    },
    useRef(initial) {
      const index = slot();
      slots[index] ??= { current: initial };
      return slots[index];
    },
    useMemo(factory, deps) {
      const index = slot();
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: factory(), deps };
      return slots[index].value;
    },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useEffect(effect, deps) {
      const index = slot();
      if (!sameDeps(slots[index]?.deps, deps)) {
        const previous = slots[index];
        slots[index] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = effect(); });
      }
    },
    useSyncExternalStore(subscribe, snapshot) {
      const index = slot();
      if (!slots[index]) slots[index] = { cleanup: subscribe(() => { dirty = true; }) };
      return snapshot();
    },
  };
  const urlHook = load("src/lib/usePageParam.ts", { react: hooks, "@/lib/pagination": p }, { window });
  const components = Object.fromEntries([
    "PostLikeButton", "FollowButton", "Pagination", "FreeBoardCategoryFields", "FreeBoardCategoryTabs",
    "QuestionTopicFields", "QuestionTopicTabs", "QuestionSubjectFilter", "AuthorChip",
  ].map((name) => {
    const component = () => null;
    Object.defineProperty(component, "name", { value: name });
    return [`@/components/${name}`, { default: component }];
  }));
  const richContent = load("src/lib/richContent.ts");
  const stubComponent = (name) => {
    const component = () => null;
    Object.defineProperty(component, "name", { value: name });
    return { default: component };
  };
  const Page = load("src/components/BoardPage.tsx", {
    react: hooks, "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" },
    // BoardPage 는 에디터를 next/dynamic 으로 불러온다. 이 테스트에서는 에디터 대신 문자열 요소("textarea")로 두고 typeBody 로 onChange(doc, text, fullDoc)를 호출한다.
    "next/dynamic": { default: () => "textarea" },
    "@/lib/supabase/client": { createClient: () => client },
    "@/lib/pagination": p, "@/lib/usePageParam": urlHook, "@/lib/freeBoardCategories": c, "@/lib/questionTopics": q,
    "@/lib/boardConfig": load("src/lib/boardConfig.ts"),
    "@/components/AdSlot": { InfeedAdRow: () => null },
    "@/components/GlobalNotices": { default: () => null },
    "@/lib/ads": load("src/lib/ads.ts"),
    "@/lib/richContent": richContent,
    "@/lib/richDraft": load("src/lib/richDraft.ts", { "@/lib/richContent": richContent }),
    "@/lib/richImages": load("src/lib/richImages.ts", { "@/lib/richContent": richContent }),
    "@/lib/polls": load("src/lib/polls.ts"),
    "@/lib/commentImages": load("src/lib/commentImages.ts", {
      "@/lib/supabase/client": { createClient: () => client },
      "@/lib/commentImageConfig": load("src/lib/commentImageConfig.ts"),
    }),
    "@/components/RichContentView": stubComponent("RichContentView"),
    "@/components/PollPanel": stubComponent("PollPanel"),
    "@/components/PollCreateFields": stubComponent("PollCreateFields"),
    "@/components/StoredImage": stubComponent("StoredImage"),
    "@/components/ReportMenu": stubComponent("ReportMenu"),
    ...components,
  }, {
    window,
    FormData: class { constructor(values) { this.values = values; } get(key) { return this.values[key] ?? null; } },
    fetch: () => assert.fail("Integration tests must not use a network"),
  }).default;
  const h = {
    store, calls, historyCalls, storageCalls,
    get url() { return currentUrl; },
    get tree() { return tree; },
    get text() { return text(tree); },
    find(type, predicate = () => true) {
      const found = nodes(tree).find((node) =>
        (node.type === type || node.type.name === type) && predicate(node));
      assert.ok(found, `Missing element: ${type}`);
      return found;
    },
    button(label) { return h.find("button", (node) => text(node).trim() === label); },
    form(name) { return h.find("form", (node) => node.props.onSubmit.name === name); },
    async flush() {
      for (let i = 0; i < 40; i++) {
        if (dirty) {
          dirty = false; cursor = 0; effects = [];
          tree = Page({ board });
          effects.forEach((effect) => effect());
        }
        await new Promise(setImmediate);
        if (!dirty) return;
      }
      assert.fail("Render/effect loop did not settle");
    },
    async navigate(search) {
      currentUrl = new URL(`/board/${board}${search}`, currentUrl);
      window.dispatchEvent(new Event("popstate"));
      await h.flush();
    },
    async action(callback) { await callback(); await h.flush(); },
    dispose() { slots.forEach((entry) => entry?.cleanup?.()); },
  };
  return h;
}
async function setup(options, t) {
  const h = harness(options);
  t.after(() => h.dispose());
  await h.flush();
  return h;
}
const listCalls = (h) => h.calls.filter((call) => call.table === "posts" && call.options?.count === "exact");
const writes = (h) => h.calls.filter((call) => call.action !== "read");
const submit = (h, name, values = {}) =>
  h.action(() => h.form(name).props.onSubmit({ preventDefault() {}, currentTarget: values }));

test("query helpers: strict combined URL validation, labels and search-only reset", () => {
  assert.equal(c.readFreeBoardQuery(new URLSearchParams("q=a&q=b")).value, null);
  assert.equal(c.readFreeBoardQuery(new URLSearchParams({ q: "x".repeat(101) })).value, null);
  assert.equal(c.readFreeBoardQuery(new URLSearchParams("category=daily&topic=teaching")).value, null);
  assert.equal(c.readFreeBoardQuery(new URLSearchParams("q=%20수업%20")).value.term, "수업");
  assert.equal(c.freeBoardCategoryLabel({ category: null, subcategory: null }), "미분류");
  assert.equal(c.freeBoardCategoryLabel({ category: "information", subcategory: "assessment" }), "정보 공유 · 평가");
  assert.throws(() => c.freeBoardCategoryLabel({ category: undefined, subcategory: undefined }));
  const current = new URLSearchParams("category=information&topic=teaching&q=old&page=9&post=fixture");
  const next = c.buildFreeBoardSearchParams(current, "  new  ");
  assert.equal(next.get("q"), "new");
  assert.equal(next.get("topic"), "teaching");
  assert.equal(next.get("post"), "fixture");
  assert.equal(next.has("page"), false);
  assert.equal(current.get("page"), "9");
  assert.equal(c.buildFreeBoardSearchParams(next, "").has("q"), false);
});

test("search wire grammar: special characters stay literal and cannot add OR alternatives", () => {
  for (const term of [
    "수업", '쉼표,괄호(평가):"따옴표"', "50%_완료", "C:\\lesson\\file",
    "*,id.neq.null", "a*b", ".*", "^$[]{}+?|", "a\nb", '"),board_type.neq.free,content.ilike.("%',
  ]) {
    const expression = c.buildFreeBoardSearchOr(term);
    assert.equal(decodeSearch(expression).length, 2);
    assert.ok(matchesSearch({ title: `앞 ${term} 뒤`, content: "" }, expression), term);
    assert.ok(matchesSearch({ title: "", content: `앞 ${term} 뒤` }, expression), term);
    assert.equal(matchesSearch({ title: "unrelated", content: "unrelated" }, expression), false);
  }
  assert.equal(matchesSearch({ title: "50XYZ완료", content: "" }, c.buildFreeBoardSearchOr("50%_완료")), false);
  assert.equal(matchesSearch({ title: "axb", content: "" }, c.buildFreeBoardSearchOr("a*b")), false);
  assert.equal(matchesSearch({ title: "LESSON", content: "" }, c.buildFreeBoardSearchOr("lesson")), true);
});

test("Supabase transport: OR quoting survives URL encoding; exact count and range share filters", async () => {
  let seen;
  const client = createClient("https://example.invalid", "fixture-public-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      seen = { url: new URL(url), headers: new Headers(init.headers) };
      return new Response("[]", { status: 200, headers: { "content-type": "application/json", "content-range": "0-0/237" } });
    } },
  });
  const expression = c.buildFreeBoardSearchOr('수업, "50%_\\*"');
  const result = await client.from("posts").select("id,category,subcategory", { count: "exact" })
    .eq("board_type", "free").eq("category", "information").eq("subcategory", "teaching")
    .or(expression).order("created_at", { ascending: false }).order("id", { ascending: false }).range(230, 239);
  assert.equal(result.error, null);
  assert.equal(result.count, 237);
  assert.equal(seen.url.searchParams.get("or"), `(${expression})`);
  assert.equal(seen.url.searchParams.get("board_type"), "eq.free");
  assert.equal(seen.url.searchParams.get("subcategory"), "eq.teaching");
  assert.equal(seen.url.searchParams.get("offset"), "230");
  assert.equal(seen.url.searchParams.get("limit"), "10");
  assert.equal(seen.url.searchParams.get("order"), "created_at.desc,id.desc");
  assert.match(seen.headers.get("prefer"), /count=exact/);
});

test("integrated list: >100 matches, one paged posts request, exact combined count, stable order", async (t) => {
  const rows = Array.from({ length: 237 }, (_, i) => row(i, { category: "information", subcategory: "teaching" }));
  rows.push(row(800, { category: "daily" }), row(801, { board_type: "anonymous" }));
  const h = await setup({ rows, search: "?category=information&topic=teaching&q=수업&page=24" }, t);
  assert.match(h.text, /총 237개 · 24\/24페이지/);
  assert.deepEqual(nodes(h.tree).filter((node) => node.type === "h3").map(text),
    ["수업 6", "수업 5", "수업 4", "수업 3", "수업 2", "수업 1", "수업 0"]);
  assert.equal(listCalls(h).length, 1);
  const call = listCalls(h)[0];
  assert.deepEqual(call.range, [230, 239]);
  assert.equal(call.limit, undefined);
  assert.match(call.columns, /category, subcategory$/);
  assert.deepEqual(call.filters, [["board_type", "free"], ["category", "information"], ["subcategory", "teaching"]]);
  assert.equal(h.find("Pagination").props.totalPages, 24);
  assert.ok(h.calls.filter((item) => item.table === "comments").every((item) => item.in[1].length <= 10));
});

test("legacy posts: list and opened detail keep NULL/NULL without any write", async (t) => {
  const h = await setup({}, t);
  assert.match(h.text, /미분류/);
  await h.action(() => h.find("button", (node) => text(node).includes("수업 1")).props.onClick());
  assert.match(h.text, /미분류/);
  assert.equal(writes(h).length, 0);
  assert.equal(h.store.posts[0].category, null);
});

test("deep link: detail selects categories and stays free-only even outside current category filter", async (t) => {
  const id = "00000000-0000-4000-8000-000000000001";
  const h = await setup({ rows: [row(1, { id })], search: `?category=daily&post=${id}` }, t);
  assert.match(h.text, /미분류/);
  const detail = h.calls.find((call) => call.table === "posts" && call.single);
  assert.match(detail.columns, /category, subcategory$/);
  assert.deepEqual(detail.filters, [["id", id], ["board_type", "free"]]);
  assert.equal(writes(h).length, 0);
});

test("invalid URL: no broadened posts query, explicit alert, user-controlled recovery", async (t) => {
  const h = await setup({ search: "?category=unknown" }, t);
  assert.equal(listCalls(h).length, 0);
  assert.match(h.text, /주소의 게시글 주제가 올바르지 않습니다/);
  await h.action(() => h.button("조회 조건 초기화").props.onClick());
  assert.equal(listCalls(h).length, 1);
  assert.equal(h.url.search, "");
});

test("category/search/page URL: atomic reset, history navigation, search clearing and unrelated params", async (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => row(i, { category: "information", subcategory: "teaching" }));
  const h = await setup({ rows, search: "?q=수업&page=2&view=compact#list" }, t);
  await h.action(() => h.find("FreeBoardCategoryTabs").props.onChange({ category: "information", topic: "teaching" }));
  assert.equal(h.url.searchParams.has("page"), false);
  assert.equal(h.url.searchParams.get("q"), "수업");
  assert.equal(h.url.searchParams.get("view"), "compact");
  assert.equal(h.url.hash, "#list");
  await h.action(() => h.find("Pagination").props.onPageChange(2));
  assert.equal(h.url.searchParams.get("topic"), "teaching");
  assert.equal(h.url.searchParams.get("page"), "2");
  await h.action(() => h.button("검색 해제").props.onClick());
  assert.equal(h.url.searchParams.has("q"), false);
  assert.equal(h.url.searchParams.has("page"), false);
  assert.equal(h.url.searchParams.get("category"), "information");
  await h.navigate("?q=수업&page=2");
  assert.equal(h.find("input", (node) => node.props.name === "q").props.defaultValue, "수업");
  assert.equal(h.find("Pagination").props.page, 2);
  assert.equal(h.find("FreeBoardCategoryTabs").props.value.category, null);
  assert.ok(h.historyCalls.includes("push"));
});

test("out-of-range pages: clamp positive and empty results with at most one extra posts request", async (t) => {
  for (const rows of [[row(1)], []]) {
    const h = await setup({ rows, search: "?category=all&page=999" }, t);
    assert.equal(h.url.searchParams.has("page"), false);
    assert.equal(listCalls(h).length, 2);
    assert.equal(h.historyCalls.at(-1), "replace");
    assert.match(h.text, new RegExp(`총 ${rows.length}개 · 1/1페이지`));
  }
});

test("PostgREST 416: recount with identical filters, then replace URL and fetch the valid page", async (t) => {
  const h = await setup({
    rows: [row(1, { category: "information", subcategory: "teaching" })],
    search: "?category=information&topic=teaching&q=수업&page=999",
    intercept(request) {
      if (request.table === "posts" && request.range?.[0] > 0) {
        return { data: null, count: null, error: { code: "PGRST103", message: "Invalid range" } };
      }
    },
  }, t);
  assert.match(h.text, /총 1개 · 1\/1페이지/);
  const [failed, recount, valid] = listCalls(h);
  assert.equal(listCalls(h).length, 3);
  assert.equal(recount.options.head, true);
  assert.equal(recount.range, undefined);
  assert.deepEqual(recount.filters, failed.filters);
  assert.equal(recount.or, failed.or);
  assert.equal(valid.or, failed.or);
  assert.deepEqual(valid.range, [0, 9]);
  assert.equal(h.url.searchParams.get("category"), "information");
  assert.equal(h.url.searchParams.has("page"), false);
});

test("PostgREST 416: failed recount is explicit, never a fake zero or a redirect loop", async (t) => {
  const h = await setup({
    search: "?page=99",
    intercept(request) {
      if (request.table !== "posts") return;
      if (request.options?.head) return { error: { message: "fixture count failure" }, count: null };
      return { data: null, count: null, error: { code: "PGRST103", message: "Invalid range" } };
    },
  }, t);
  assert.match(h.text, /fixture count failure/);
  assert.doesNotMatch(h.text, /총 0개/);
  assert.equal(listCalls(h).length, 2);
  assert.equal(h.url.searchParams.get("page"), "99");
});

test("server search: a post matching both title and content is counted once", async (t) => {
  const h = await setup({
    rows: [row(1, { content: "수업" }), row(2, { title: "다른 제목", content: "수업" })],
    search: "?q=수업",
  }, t);
  assert.match(h.text, /총 2개/);
  assert.equal(nodes(h.tree).filter((node) => node.type === "h3").length, 2);
  assert.equal(listCalls(h).length, 1);
});

test("request race: late success and late failure cannot overwrite the newest filter", async (t) => {
  for (const lateError of [false, true]) {
    let finish;
    let hold = true;
    const h = await setup({
      rows: [row(1, { category: "daily" })],
      intercept(request) {
        if (hold && request.table === "posts" && request.options?.count === "exact") {
          hold = false;
          return new Promise((resolve) => { finish = resolve; });
        }
      },
    }, t);
    assert.match(h.text, /불러오는 중/);
    await h.navigate("?category=daily");
    assert.match(h.text, /총 1개/);
    finish(lateError ? { error: { message: "stale failure" } } : { data: [], count: 0, error: null });
    await h.flush();
    assert.match(h.text, /총 1개/);
    assert.doesNotMatch(h.text, /stale failure/);
    assert.equal(listCalls(h)[0].signal.aborted, true);
  }
});

test("request errors: failed query or missing exact count is not an empty success; retry recovers", async (t) => {
  for (const result of [{ error: { message: "fixture query failure" } }, { data: [], count: null, error: null }]) {
    let fail = true;
    const h = await setup({
      intercept(request) {
        if (fail && request.table === "posts" && request.options?.count === "exact") {
          fail = false; return result;
        }
      },
    }, t);
    assert.match(h.text, /조회 실패/);
    assert.doesNotMatch(h.text, /총 0개/);
    await h.action(() => h.button("다시 시도").props.onClick());
    assert.match(h.text, /총 1개/);
    assert.doesNotMatch(h.text, /조회 실패/);
    assert.doesNotMatch(h.text, /새로고침/);
  }
});

test("list comment counts: server row cap falls back to exact count for visible posts", async (t) => {
  const comments = Array.from({ length: 1301 }, (_, i) => ({
    id: `comment-${i}`, post_id: "post-0001", author_id: "fixture-author", content: "댓글",
    created_at: "2026-01-01T00:00:00.000Z",
  }));
  const h = await setup({ comments }, t);
  assert.ok(nodes(h.tree).some((node) => node.type === "span" && text(node) === "1301"));
  assert.ok(h.calls.some((call) => call.table === "comments" && call.options?.head));
});

async function openCreate(h) {
  await h.action(() => h.button("+ 글쓰기").props.onClick());
  await h.action(() => {
    h.find("input", (node) => node.props.placeholder === "제목을 입력하세요.").props.onChange({ target: { value: "새 글" } });
    typeBody(h, "새 본문");
  });
}

test("create: all/blank/information-without-topic rejected; valid payload maps subcategory and resets list", async (t) => {
  const h = await setup({ search: "?category=daily&q=old&page=1" }, t);
  await openCreate(h);
  for (const draft of [{ category: "", topic: "" }, { category: "all", topic: "" }, { category: "information", topic: "" }]) {
    await h.action(() => h.find("FreeBoardCategoryFields").props.onChange(draft));
    await submit(h, "createPost");
    assert.equal(writes(h).length, 0);
    assert.equal(h.find("FreeBoardCategoryFields").props.showErrors, true);
  }
  await h.action(() => h.find("FreeBoardCategoryFields").props.onChange({ category: "information", topic: "assessment" }));
  await submit(h, "createPost");
  const insert = writes(h)[0];
  assert.equal(insert.table, "posts");
  assert.deepEqual(insert.payload, {
    author_id: "fixture-author", board_type: "free", title: "새 글", content: "새 본문",
    category: "information", subcategory: "assessment",
  });
  assert.equal(h.url.search, "");
  assert.match(h.text, /정보 공유 · 평가/);
  assert.equal(h.store.posts[0].category, null);
  assert.equal(listCalls(h).length, 2);
});

test("free board: student_records/other are writable, editable, filterable with search and paging; other categories/boards untouched", async (t) => {
  for (const topic of ["student_records", "other"]) {
    const h = await setup({ search: "?category=daily&q=old&page=1" }, t);
    await openCreate(h);
    await h.action(() => h.find("FreeBoardCategoryFields").props.onChange({ category: "information", topic }));
    await submit(h, "createPost");
    assert.deepEqual(writes(h)[0].payload, {
      author_id: "fixture-author", board_type: "free", title: "새 글", content: "새 본문", category: "information", subcategory: topic,
    });
    assert.match(h.text, new RegExp(`정보 공유 · ${topic === "other" ? "기타" : "생활기록부"}`));
  }
  // Edit: the saved sub-topic is shown and can be changed between old and new values.
  const edit = await setup({ rows: [row(1, { category: "information", subcategory: "student_records" })] }, t);
  await edit.action(() => edit.find("button", (node) => text(node).includes("수업 1")).props.onClick());
  await edit.action(() => edit.button("수정").props.onClick());
  assert.deepEqual(plain(edit.find("FreeBoardCategoryFields").props.value), { category: "information", topic: "student_records" });
  await edit.action(() => edit.find("FreeBoardCategoryFields").props.onChange({ category: "information", topic: "other" }));
  await submit(edit, "saveEditedPost");
  assert.deepEqual(writes(edit)[0].payload.subcategory, "other");
  assert.equal(edit.store.posts[0].subcategory, "other");
  // Filter + search + 10 per page + URL, server side.
  const rows = Array.from({ length: 23 }, (_, i) => row(i, { category: "information", subcategory: i < 12 ? "student_records" : "other" }));
  const list = await setup({ rows, search: "?category=information&topic=student_records&q=수업&page=2" }, t);
  const call = listCalls(list).at(-1);
  assert.deepEqual(call.filters, [["board_type", "free"], ["category", "information"], ["subcategory", "student_records"]]);
  assert.deepEqual(call.range, [10, 19]);
  assert.match(list.text, /총 12개 · 2\/2페이지/);
  await list.action(() => list.find("FreeBoardCategoryTabs").props.onChange({ category: "information", topic: "other" }));
  assert.equal(list.url.searchParams.get("topic"), "other");
  assert.equal(list.url.searchParams.has("page"), false);
  assert.deepEqual(listCalls(list).at(-1).filters.at(-1), ["subcategory", "other"]);
  assert.equal(listCalls(list).at(-1).filters.some(([column]) => column.startsWith("question_")), false);
  // Non-information categories still reject any sub-topic; "all" is never storable.
  assert.notEqual(c.validateFreeBoardDraft({ category: "daily", topic: "other" }).error, null);
  assert.notEqual(c.validateFreeBoardDraft({ category: "information", topic: "all" }).error, null);
  assert.equal(c.freeBoardCategoryLabel({ category: "information", subcategory: "student_records" }), "정보 공유 · 생활기록부");
});

test("create: changed authentication cannot write despite valid classification", async (t) => {
  const h = await setup({}, t);
  await openCreate(h);
  await h.action(() => h.find("FreeBoardCategoryFields").props.onChange({ category: "daily", topic: "" }));
  h.store.user = { id: "different-fixture-author" };
  await submit(h, "createPost");
  assert.equal(writes(h).length, 0);
  assert.match(h.text, /로그인 정보가 변경/);
});

test("edit legacy: no auto-classification; explicit selection required and original identifiers/time preserved", async (t) => {
  const h = await setup({}, t);
  const original = structuredClone(h.store.posts[0]);
  await h.action(() => h.find("button", (node) => text(node).includes("수업 1")).props.onClick());
  await h.action(() => h.button("수정").props.onClick());
  assert.deepEqual(plain(h.find("FreeBoardCategoryFields").props.value), { category: "", topic: "" });
  assert.match(h.text, /기존 무분류 글/);
  await submit(h, "saveEditedPost");
  assert.equal(writes(h).length, 0);
  await h.action(() => h.find("FreeBoardCategoryFields").props.onChange({ category: "daily", topic: "" }));
  await submit(h, "saveEditedPost");
  const update = writes(h)[0];
  assert.deepEqual(update.payload, { title: original.title, content: original.content, category: "daily", subcategory: null });
  assert.deepEqual(update.filters, [["id", original.id], ["author_id", original.author_id], ["board_type", "free"]]);
  for (const key of ["id", "author_id", "board_type", "title", "content", "created_at"]) {
    assert.equal(h.store.posts[0][key], original[key]);
  }
});

test("edit: recategorization and search membership refresh exact results rather than patching stale cards", async (t) => {
  const h = await setup({
    rows: [row(1, { category: "information", subcategory: "teaching" })],
    search: "?category=information&topic=teaching&q=수업",
  }, t);
  await h.action(() => h.find("button", (node) => text(node).includes("수업 1")).props.onClick());
  await h.action(() => h.button("수정").props.onClick());
  await h.action(() => {
    h.find("FreeBoardCategoryFields").props.onChange({ category: "daily", topic: "" });
    h.find("input").props.onChange({ target: { value: "다른 제목" } });
  });
  await submit(h, "saveEditedPost");
  await h.action(() => h.button("← 목록으로").props.onClick());
  assert.match(h.text, /총 0개/);
  assert.match(h.text, /검색 결과가 없습니다/);
  assert.equal(h.store.posts[0].subcategory, null);
});

test("delete: local fixture deletion refreshes count and clamps the last page without changing other rows", async (t) => {
  const rows = Array.from({ length: 11 }, (_, i) => row(i));
  const h = await setup({ rows, search: "?page=2" }, t);
  await h.action(() => h.find("button", (node) => text(node).includes("수업 0")).props.onClick());
  await h.action(() => h.button("삭제").props.onClick());
  assert.equal(h.store.posts.length, 10);
  assert.equal(h.url.searchParams.has("page"), false);
  assert.match(h.text, /총 10개 · 1\/1페이지/);
  assert.deepEqual([...h.store.posts].sort((a, b) => a.id.localeCompare(b.id)), rows.slice(1));
});

test("comments: local create/delete refresh selected comments and list counts without rewriting posts", async (t) => {
  const h = await setup({}, t);
  await h.action(() => h.find("button", (node) => text(node).includes("수업 1")).props.onClick());
  await h.action(() => h.find("textarea", (node) => node.props.id === "comment").props.onChange({ target: { value: "댓글" } }));
  await submit(h, "createComment");
  assert.equal(h.store.comments.length, 1);
  await h.action(() => h.find("button", (node) => text(node).trim() === "삭제" && node.props.className.includes("text-xs")).props.onClick());
  assert.equal(h.store.comments.length, 0);
  assert.ok(writes(h).every((call) => call.table === "comments"));
  assert.equal(h.store.posts[0].category, null);
});

const welcomeRow = (index, overrides = {}) => row(index, { board_type: "welcome", title: `인사 ${index}`, ...overrides });

test("welcome board: only welcome posts, URL category params ignored, no category UI or labels", async (t) => {
  const rows = [welcomeRow(1), welcomeRow(2), row(3, { title: "자유 글" })];
  const h = await setup({ board: "welcome", rows, search: "?category=daily&topic=teaching" }, t);
  assert.match(h.text, /가입인사/);
  assert.match(h.text, /총 2개 · 1\/1페이지/);
  assert.doesNotMatch(h.text, /자유 글|미분류/);
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "FreeBoardCategoryTabs"), false);
  const call = listCalls(h)[0];
  assert.deepEqual(call.filters, [["board_type", "welcome"]]);
  assert.deepEqual(call.range, [0, 9]);
  assert.deepEqual(call.orders.map(([column]) => column), ["created_at", "id"]);
  assert.equal(writes(h).length, 0);
});

test("welcome board: search, author profile link, follow entry and public author labels only", async (t) => {
  const rows = [welcomeRow(1, { content: "국어 교사입니다" }), welcomeRow(2)];
  const h = await setup({ board: "welcome", rows, search: "?q=국어" }, t);
  assert.match(h.text, /총 1개/);
  assert.match(h.text, /중학교 · 국어/);
  assert.deepEqual(listCalls(h)[0].filters, [["board_type", "welcome"]]);
  assert.ok(listCalls(h)[0].or.includes("국어"));
  const link = nodes(h.tree).find((node) => node.type === "a" && String(node.props.href).startsWith("/profile/"));
  assert.equal(link.props.href, "/profile/fixture-author");
  await h.action(() => h.button("검색 해제").props.onClick());
  await h.action(() => h.find("button", (node) => text(node).includes("인사 1")).props.onClick());
  assert.equal(h.find("FollowButton").props.targetUserId, "fixture-author");
  assert.ok(nodes(h.tree).some((node) => node.type?.name === "PostLikeButton"));
  const free = await setup({ rows: [row(1)] }, t);
  assert.doesNotMatch(free.text, /중학교 · 국어/);
});

test("welcome board: create writes board_type welcome without category, attachments or storage access", async (t) => {
  const h = await setup({ board: "welcome", rows: [welcomeRow(1)] }, t);
  await h.action(() => h.button("+ 글쓰기").props.onClick());
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "FreeBoardCategoryFields"), false);
  assert.doesNotMatch(h.text, /첨부/);
  assert.match(h.text, /개인을 특정할 수 있는 정보/);
  await h.action(() => {
    h.find("input", (node) => node.props.maxLength === 100).props.onChange({ target: { value: "안녕하세요" } });
    typeBody(h, "반갑습니다");
  });
  await submit(h, "createPost");
  const insert = writes(h)[0];
  assert.deepEqual(insert.payload, {
    author_id: "fixture-author", board_type: "welcome", title: "안녕하세요", content: "반갑습니다",
  });
  assert.match(h.text, /가입인사가 등록되었습니다/);
  assert.deepEqual(h.storageCalls, []);
  assert.equal(h.store.posts.find((post) => post.id === "post-0001").category, null);
});

test("welcome board: edit sends title/content only and delete never touches Storage", async (t) => {
  const h = await setup({ board: "welcome", rows: [welcomeRow(1)] }, t);
  await h.action(() => h.find("button", (node) => text(node).includes("인사 1")).props.onClick());
  await h.action(() => h.button("수정").props.onClick());
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "FreeBoardCategoryFields"), false);
  assert.doesNotMatch(h.text, /기존 무분류 글/);
  await h.action(() => h.find("input").props.onChange({ target: { value: "수정한 인사" } }));
  await submit(h, "saveEditedPost");
  const update = writes(h)[0];
  assert.deepEqual(update.payload, { title: "수정한 인사", content: "본문" });
  assert.deepEqual(update.filters, [["id", "post-0001"], ["author_id", "fixture-author"], ["board_type", "welcome"]]);
  await h.action(() => h.button("삭제").props.onClick());
  assert.equal(h.store.posts.length, 0);
  assert.deepEqual(h.storageCalls, []);
});

test("welcome board: deep link is welcome-only and a free-board post id is not opened", async (t) => {
  const id = "00000000-0000-4000-8000-000000000002";
  const h = await setup({ board: "welcome", rows: [row(1, { id })], search: `?post=${id}` }, t);
  const detail = h.calls.find((call) => call.table === "posts" && call.single);
  assert.deepEqual(detail.filters, [["id", id], ["board_type", "welcome"]]);
  assert.match(h.text, /해당 게시글을 찾을 수 없거나 열람 권한이 없습니다/);
});

test("board config: welcome route matches the menu and public feed policy stays free-only", () => {
  const config = load("src/lib/boardConfig.ts");
  const menu = load("src/lib/siteMenu.ts");
  const hrefs = menu.MENU_SECTIONS.flatMap((section) => section.items).filter((item) => item.href).map((item) => item.href);
  assert.ok(hrefs.includes(config.BOARD_CONFIGS.welcome.path));
  assert.equal(config.BOARD_CONFIGS.welcome.categories, false);
  assert.equal(config.BOARD_CONFIGS.welcome.attachments, false);
  assert.equal(config.BOARD_CONFIGS.free.categories && config.BOARD_CONFIGS.free.attachments, true);
});

const questionRow = (index, overrides = {}) =>
  row(index, {
    board_type: "question", title: `질문 ${index}`,
    question_topic: "teaching", question_subject_group: "korean", question_subject: null,
    ...overrides,
  });
// A topic without a subject (생활기록부 etc.) stores NULL group and subject.
const noSubject = (topic) => ({ question_topic: topic, question_subject_group: null, question_subject: null });
const EMPTY = { topic: "", group: "", subject: "" };

test("question board: only question posts, free-board URL params ignored, topic tabs instead of category UI", async (t) => {
  const rows = [questionRow(1), questionRow(2), welcomeRow(3), row(4, { title: "자유 글" })];
  const h = await setup({ board: "question", rows, search: "?category=daily&subcategory=teaching" }, t);
  assert.match(h.text, /질문게시판/);
  assert.match(h.text, /총 2개 · 1\/1페이지/);
  assert.doesNotMatch(h.text, /자유 글|인사 3|미분류/);
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "FreeBoardCategoryTabs"), false);
  assert.equal(h.find("QuestionTopicTabs").props.value, null);
  const call = listCalls(h)[0];
  assert.deepEqual(call.filters, [["board_type", "question"]]);
  for (const column of ["question_topic", "question_subject_group", "question_subject"]) {
    assert.ok(call.columns.includes(column), column);
  }
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "QuestionSubjectFilter"), false);
  assert.deepEqual(call.range, [0, 9]);
  assert.equal(writes(h).length, 0);
});

test("question board: create requires a topic; 전체/blank/unknown are rejected and the valid payload stores the three question columns", async (t) => {
  const h = await setup({ board: "question", rows: [questionRow(1)] }, t);
  await h.action(() => h.button("+ 글쓰기").props.onClick());
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "FreeBoardCategoryFields"), false);
  assert.deepEqual(plain(h.find("QuestionTopicFields").props.value), EMPTY);
  assert.doesNotMatch(h.text, /첨부/);
  assert.match(h.text, /질문 작성/);
  await h.action(() => {
    h.find("input", (node) => node.props.maxLength === 100).props.onChange({ target: { value: "생기부 기재 질문" } });
    typeBody(h, "어떻게 하시나요?");
  });
  for (const invalid of ["", "all", "전체", "information"]) {
    await h.action(() => h.find("QuestionTopicFields").props.onChange({ ...EMPTY, topic: invalid }));
    await submit(h, "createPost");
    assert.equal(writes(h).length, 0, `topic "${invalid}" must not reach the database`);
    assert.equal(h.find("QuestionTopicFields").props.showErrors, true);
  }
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ ...EMPTY, topic: "school_record" }));
  await submit(h, "createPost");
  const insert = writes(h)[0];
  assert.deepEqual(insert.payload, {
    author_id: "fixture-author", board_type: "question", title: "생기부 기재 질문", content: "어떻게 하시나요?",
    ...noSubject("school_record"),
  });
  assert.equal(Object.hasOwn(insert.payload, "category"), false);
  assert.equal(Object.hasOwn(insert.payload, "subcategory"), false);
  assert.match(h.text, /질문이 등록되었습니다/);
  assert.match(h.text, /생활기록부/);
  assert.deepEqual(h.storageCalls, []);
});

test("question board: edit shows the saved topic, can change it, clears the subject and keeps the author/board scope", async (t) => {
  const h = await setup({ board: "question", rows: [questionRow(1, noSubject("school_record"))] }, t);
  await h.action(() => h.find("button", (node) => text(node).includes("질문 1")).props.onClick());
  assert.match(h.text, /생활기록부/);
  await h.action(() => h.button("수정").props.onClick());
  assert.deepEqual(plain(h.find("QuestionTopicFields").props.value), { topic: "school_record", group: "", subject: "" });
  assert.doesNotMatch(h.text, /기존 미분류 질문/);
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ ...EMPTY, topic: "administration" }));
  await submit(h, "saveEditedPost");
  const update = writes(h).find((call) => call.table === "posts");
  assert.deepEqual(update.payload, { title: "질문 1", content: "본문", ...noSubject("administration") });
  assert.deepEqual(update.filters, [["id", "post-0001"], ["author_id", "fixture-author"], ["board_type", "question"]]);
  assert.equal(h.store.posts[0].question_topic, "administration");
});

test("question board: subject group/subject are saved, shown, kept on edit and cleared as explicit NULL when the topic stops using them", async (t) => {
  const h = await setup({ board: "question", rows: [], }, t);
  await h.action(() => h.button("+ 글쓰기").props.onClick());
  await h.action(() => {
    h.find("input", (node) => node.props.maxLength === 100).props.onChange({ target: { value: "물리 평가 질문" } });
    typeBody(h, "수행평가 기준");
  });
  // Group without the required subject is rejected; a single-subject group needs no subject.
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ topic: "assessment", group: "science", subject: "" }));
  await submit(h, "createPost");
  assert.equal(writes(h).length, 0);
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ topic: "assessment", group: "science", subject: "physics" }));
  await submit(h, "createPost");
  assert.deepEqual(plain(writes(h)[0].payload), {
    author_id: "fixture-author", board_type: "question", title: "물리 평가 질문", content: "수행평가 기준",
    question_topic: "assessment", question_subject_group: "science", question_subject: "physics",
  });
  assert.match(h.text, /평가·수행평가 · 과학 · 물리학/);
  await h.action(() => h.button("수정").props.onClick());
  assert.deepEqual(plain(h.find("QuestionTopicFields").props.value), { topic: "assessment", group: "science", subject: "physics" });
  // Switching to a topic that does not use subjects clears both columns with explicit NULLs.
  // The real field component normalizes on change (see question-topic-ui tests); saving normalizes again,
  // so even a stale draft can never persist a subject under a topic that does not use one.
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ ...h.find("QuestionTopicFields").props.value, topic: "school_record" }));
  await submit(h, "saveEditedPost");
  const update = writes(h).find((call) => call.table === "posts" && call.action === "update");
  assert.deepEqual(plain(update.payload), {
    title: "물리 평가 질문", content: "수행평가 기준", ...noSubject("school_record"),
  });
  assert.equal(Object.hasOwn(h.store.posts[0], "question_subject"), true);
  assert.equal(h.store.posts[0].question_subject, null);
  assert.equal(h.store.posts[0].question_subject_group, null);
});

test("question board: legacy all-NULL question is readable as 미분류, never auto-classified and needs a topic (and subject) to save", async (t) => {
  const h = await setup({ board: "question", rows: [questionRow(1, noSubject(null))] }, t);
  assert.match(h.text, /미분류/);
  await h.action(() => h.find("button", (node) => text(node).includes("질문 1")).props.onClick());
  await h.action(() => h.button("수정").props.onClick());
  assert.match(h.text, /기존 미분류 질문/);
  assert.deepEqual(plain(h.find("QuestionTopicFields").props.value), EMPTY);
  await submit(h, "saveEditedPost");
  assert.equal(writes(h).length, 0);
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ ...EMPTY, topic: "teaching" }));
  await submit(h, "saveEditedPost");
  assert.equal(writes(h).length, 0, "teaching without a subject group must not be saved");
  await h.action(() => h.find("QuestionTopicFields").props.onChange({ topic: "teaching", group: "math", subject: "" }));
  await submit(h, "saveEditedPost");
  assert.deepEqual(plain(writes(h)[0].payload), {
    title: "질문 1", content: "본문",
    question_topic: "teaching", question_subject_group: "math", question_subject: null,
  });
});

test("question board: topic tab filters on the server, composes with search/page and keeps the URL state", async (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => questionRow(i + 1, {
    ...(i < 12 ? noSubject("school_record") : {}),
    title: i % 2 ? `생기부 ${i + 1}` : `기재 ${i + 1}`,
  }));
  const h = await setup({ board: "question", rows, search: "?topic=school_record&page=2" }, t);
  let call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "school_record"]]);
  assert.deepEqual(call.range, [10, 19]);
  assert.equal(h.find("QuestionTopicTabs").props.value, "school_record");
  assert.match(h.text, /총 12개 · 2\/2페이지/);
  await h.action(() => h.find("QuestionTopicTabs").props.onChange("teaching"));
  assert.equal(h.url.searchParams.get("topic"), "teaching");
  assert.equal(h.url.searchParams.has("page"), false);
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "teaching"]]);
  assert.deepEqual(call.range, [0, 9]);
  assert.match(h.text, /총 13개/);
  await h.navigate("?topic=school_record&q=생기부");
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "school_record"]]);
  assert.ok(call.or.includes("생기부"));
  await h.action(() => h.find("QuestionTopicTabs").props.onChange(null));
  assert.equal(h.url.searchParams.has("topic"), false);
  assert.equal(h.url.searchParams.get("q"), "생기부");
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"]]);
  assert.equal(writes(h).length, 0);
});

test("question board: subject-group filter runs on the server with topic/search/page, resets on topic change and exists only for 교과 topics", async (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => questionRow(i + 1, {
    question_topic: "teaching", question_subject_group: i < 12 ? "science" : "math",
    question_subject: i < 12 ? "physics" : null,
    title: i % 2 ? `물리 ${i + 1}` : `기재 ${i + 1}`,
  }));
  const h = await setup({ board: "question", rows, search: "?topic=teaching&group=science&page=2" }, t);
  let call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "teaching"], ["question_subject_group", "science"]]);
  assert.deepEqual(call.range, [10, 19]);
  assert.match(h.text, /총 12개 · 2\/2페이지/);
  assert.equal(h.find("QuestionSubjectFilter").props.group, "science");
  assert.equal(h.find("QuestionSubjectFilter").props.subject, null);
  await h.action(() => h.find("QuestionSubjectFilter").props.onGroupChange("math"));
  assert.equal(h.url.searchParams.get("group"), "math");
  assert.equal(h.url.searchParams.has("page"), false);
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "teaching"], ["question_subject_group", "math"]]);
  assert.deepEqual(call.range, [0, 9]);
  // 세부 교과 is not queried while it is 전체.
  assert.equal(h.calls.some((item) => item.filters?.some(([column]) => column === "question_subject")), false);
  await h.navigate("?topic=teaching&group=science&q=물리");
  assert.ok(listCalls(h).at(-1).or.includes("물리"));
  await h.action(() => h.find("QuestionSubjectFilter").props.onGroupChange(null));
  assert.equal(h.url.searchParams.has("group"), false);
  assert.equal(h.url.searchParams.get("q"), "물리");
  assert.deepEqual(listCalls(h).at(-1).filters, [["board_type", "question"], ["question_topic", "teaching"]]);
  await h.navigate("?topic=teaching&group=science&q=물리");
  await h.action(() => h.find("QuestionTopicTabs").props.onChange("assessment"));
  assert.equal(h.url.searchParams.has("group"), false);
  assert.equal(h.url.searchParams.get("q"), "물리");
  await h.action(() => h.find("QuestionTopicTabs").props.onChange("school_record"));
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "QuestionSubjectFilter"), false);
  await h.action(() => h.find("QuestionTopicTabs").props.onChange(null));
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "QuestionSubjectFilter"), false);
  assert.equal(writes(h).length, 0);
});

test("question board: 세부 교과 filter is a server query combined with topic/group/search/page; group change resets it; 교과군 공통 is separate", async (t) => {
  const rows = Array.from({ length: 30 }, (_, i) => questionRow(i + 1, {
    question_topic: "assessment", question_subject_group: "science",
    question_subject: i < 14 ? "physics" : i < 20 ? "group_common" : "chemistry",
    title: `과학 ${i + 1}`,
  }));
  const h = await setup({ board: "question", rows, search: "?topic=assessment&group=science&subject=physics&q=과학&page=2" }, t);
  let call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "assessment"], ["question_subject_group", "science"], ["question_subject", "physics"]]);
  assert.ok(call.or.includes("과학"));
  assert.deepEqual(call.range, [10, 19]);
  assert.match(h.text, /총 14개 · 2\/2페이지/);
  assert.equal(h.find("QuestionSubjectFilter").props.subject, "physics");
  // 교과군 공통 is queried as its own stored value.
  await h.action(() => h.find("QuestionSubjectFilter").props.onSubjectChange("group_common"));
  assert.equal(h.url.searchParams.get("subject"), "group_common");
  assert.equal(h.url.searchParams.has("page"), false);
  assert.equal(h.url.searchParams.get("q"), "과학");
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters.at(-1), ["question_subject", "group_common"]);
  assert.deepEqual(call.range, [0, 9]);
  assert.match(h.text, /총 6개/);
  // 전체 세부 교과: no subject condition, every subject of the group (and 교과군 공통) is included.
  await h.action(() => h.find("QuestionSubjectFilter").props.onSubjectChange(null));
  assert.equal(h.url.searchParams.has("subject"), false);
  call = listCalls(h).at(-1);
  assert.deepEqual(call.filters, [["board_type", "question"], ["question_topic", "assessment"], ["question_subject_group", "science"]]);
  assert.match(h.text, /총 30개/);
  // Changing the group resets the subject to 전체 and the page to 1.
  await h.navigate("?topic=assessment&group=science&subject=chemistry&page=2");
  await h.action(() => h.find("QuestionSubjectFilter").props.onGroupChange("arts_pe"));
  assert.equal(h.url.searchParams.get("group"), "arts_pe");
  assert.equal(h.url.searchParams.has("subject"), false);
  assert.equal(h.url.searchParams.has("page"), false);
  assert.equal(h.find("QuestionSubjectFilter").props.subject, null);
  assert.equal(listCalls(h).at(-1).filters.some(([column]) => column === "question_subject"), false);
  // Single-subject group and 전체 교과: no subject condition possible; a topic change clears everything.
  await h.action(() => h.find("QuestionSubjectFilter").props.onGroupChange("math"));
  assert.deepEqual(listCalls(h).at(-1).filters, [["board_type", "question"], ["question_topic", "assessment"], ["question_subject_group", "math"]]);
  await h.navigate("?topic=assessment&group=science&subject=physics");
  await h.action(() => h.find("QuestionTopicTabs").props.onChange("teaching"));
  assert.equal(h.url.searchParams.has("group") || h.url.searchParams.has("subject"), false);
  assert.deepEqual(listCalls(h).at(-1).filters, [["board_type", "question"], ["question_topic", "teaching"]]);
  await h.action(() => h.find("QuestionTopicTabs").props.onChange("school_record"));
  assert.equal(nodes(h.tree).some((node) => node.type?.name === "QuestionSubjectFilter"), false);
  assert.equal(writes(h).length, 0);
});

test("question board: invalid 세부 교과 URLs are explicit errors and the reset action clears group/subject too", async (t) => {
  for (const search of [
    "?subject=physics", "?topic=teaching&subject=physics", "?topic=teaching&group=all&subject=physics", "?topic=teaching&group=math&subject=physics",
    "?topic=teaching&group=science&subject=history", "?topic=teaching&group=science&subject=physics&subject=chemistry",
  ]) {
    const h = await setup({ board: "question", rows: [questionRow(1)], search }, t);
    assert.equal(listCalls(h).length, 0, search);
    assert.match(h.text, /세부 교과|교과군/);
  }
  const h = await setup({ board: "question", rows: [questionRow(1)], search: "?topic=teaching&group=science&subject=history&q=a" }, t);
  await h.action(() => h.button("조회 조건 초기화").props.onClick());
  assert.equal(h.url.search, "");
  assert.equal(listCalls(h).length, 1);
});

test("question board: invalid or duplicated topic/group URL is an explicit error, never broadened to 전체", async (t) => {
  const searches = [
    "?topic=free", "?topic=teaching&topic=other", "?topic=information",
    "?group=science", "?topic=school_record&group=science", "?topic=teaching&group=bogus", "?topic=teaching&group=science&group=math",
  ];
  for (const search of searches) {
    const h = await setup({ board: "question", rows: [questionRow(1)], search }, t);
    assert.equal(listCalls(h).length, 0, search);
    assert.match(h.text, /질문 주제|중복|교과군/);
  }
});


test("question board: search, profile link and nickname-only author line (no school/subject label)", async (t) => {
  const rows = [questionRow(1, { content: "평가 질문" }), questionRow(2)];
  const h = await setup({ board: "question", rows, search: "?q=평가" }, t);
  assert.match(h.text, /총 1개/);
  assert.doesNotMatch(h.text, /중학교 · 국어/);
  assert.deepEqual(listCalls(h)[0].filters, [["board_type", "question"]]);
  assert.ok(listCalls(h)[0].or.includes("평가"));
  await h.action(() => h.button("검색 해제").props.onClick());
  await h.action(() => h.find("button", (node) => text(node).includes("질문 1")).props.onClick());
  assert.equal(h.find("FollowButton").props.targetUserId, "fixture-author");
  assert.ok(nodes(h.tree).some((node) => node.type?.name === "PostLikeButton"));
});

test("question board: edit and delete are scoped to the author and board; answers use the answer label", async (t) => {
  const h = await setup({ board: "question", rows: [questionRow(1)] }, t);
  await h.action(() => h.find("button", (node) => text(node).includes("질문 1")).props.onClick());
  assert.match(h.text, /답변 작성/);
  assert.doesNotMatch(h.text, /댓글/);
  await h.action(() => h.find("textarea", (node) => node.props.id === "comment").props.onChange({ target: { value: "이렇게 합니다" } }));
  await submit(h, "createComment");
  assert.equal(h.store.comments.length, 1);
  assert.match(h.text, /답변이 등록되었습니다/);
  await h.action(() => h.find("button", (node) => text(node).trim() === "삭제" && node.props.className.includes("text-xs")).props.onClick());
  assert.equal(h.store.comments.length, 0);
  await h.action(() => h.button("수정").props.onClick());
  await h.action(() => h.find("input").props.onChange({ target: { value: "수정한 질문" } }));
  await submit(h, "saveEditedPost");
  const update = writes(h).find((call) => call.table === "posts");
  assert.deepEqual(plain(update.payload), {
    title: "수정한 질문", content: "본문",
    question_topic: "teaching", question_subject_group: "korean", question_subject: null,
  });
  assert.deepEqual(update.filters, [["id", "post-0001"], ["author_id", "fixture-author"], ["board_type", "question"]]);
  await h.action(() => h.button("삭제").props.onClick());
  assert.equal(h.store.posts.length, 0);
  assert.deepEqual(h.storageCalls, []);
});

test("question board: deep link is question-only; free and welcome boards keep the comment label", async (t) => {
  const id = "00000000-0000-4000-8000-000000000003";
  const h = await setup({ board: "question", rows: [row(1, { id })], search: `?post=${id}` }, t);
  const detail = h.calls.find((call) => call.table === "posts" && call.single);
  assert.deepEqual(detail.filters, [["id", id], ["board_type", "question"]]);
  assert.match(h.text, /해당 게시글을 찾을 수 없거나 열람 권한이 없습니다/);
  const config = load("src/lib/boardConfig.ts");
  assert.equal(config.BOARD_CONFIGS.free.commentLabel, "댓글");
  assert.equal(config.BOARD_CONFIGS.welcome.commentLabel, "댓글");
});

test("board config: question route matches the menu; it adds topics only, no attachments or free categories", () => {
  const config = load("src/lib/boardConfig.ts");
  const menu = load("src/lib/siteMenu.ts");
  const hrefs = menu.MENU_SECTIONS.flatMap((section) => section.items).filter((item) => item.href).map((item) => item.href);
  assert.equal(config.BOARD_CONFIGS.question.path, "/board/question");
  assert.ok(hrefs.includes(config.BOARD_CONFIGS.question.path));
  assert.equal(config.BOARD_CONFIGS.question.categories, false);
  assert.equal(config.BOARD_CONFIGS.question.topics, true);
  assert.equal(config.BOARD_CONFIGS.free.topics, false);
  assert.equal(config.BOARD_CONFIGS.welcome.topics, false);
  assert.equal(config.BOARD_CONFIGS.question.attachments, false);
  assert.equal(config.BOARD_CONFIGS.question.authorMeta, false);
});

test("board isolation: free and welcome never select, filter or write question columns; question never touches category", async (t) => {
  const free = await setup({ board: "free", rows: [row(1, { category: "daily" })], search: "?category=daily" }, t);
  const welcome = await setup({ board: "welcome", rows: [welcomeRow(1)], search: "?topic=school_record&category=daily&group=science" }, t);
  const questionColumns = ["question_topic", "question_subject_group", "question_subject"];
  for (const h of [free, welcome]) {
    for (const call of h.calls.filter((item) => item.table === "posts")) {
      for (const column of questionColumns) {
        assert.equal(call.columns.includes(column), false);
        assert.equal(call.filters.some(([name]) => name === column), false);
      }
    }
    assert.equal(nodes(h.tree).some((node) => ["QuestionTopicTabs", "QuestionSubjectFilter"].includes(node.type?.name)), false);
  }
  const ignored = await setup({ board: "free", rows: [row(1)], search: "?topic=school_record" }, t);
  assert.equal(listCalls(ignored).length, 0);
  assert.match(ignored.text, /주소의 정보 공유 세부 주제|세부 주제 조회는 정보 공유에서만/);
  const question = await setup({ board: "question", rows: [questionRow(1)] }, t);
  for (const call of question.calls.filter((item) => item.table === "posts")) {
    assert.equal(call.filters.some(([column]) => column === "category" || column === "subcategory"), false);
  }
});

test("question topics: exact labels/order incl. 생활기록부, 전체 is read-only, URL grammar and labels", () => {
  assert.deepEqual(plain(q.QUESTION_TOPICS.map((item) => item.label)), [
    "수업·교과", "평가·수행평가", "생활기록부", "공문·행정", "복무·겸직", "학급 운영", "기타 질문",
  ]);
  assert.ok(q.QUESTION_TOPICS.some((item) => item.value === "school_record" && item.label === "생활기록부"));
  assert.equal(q.QUESTION_TOPICS.some((item) => ["all", ""].includes(item.value)), false);
  for (const invalid of [null, undefined, "", "all", "전체", "information", "daily"]) {
    assert.equal(q.toQuestionColumns({ topic: invalid ?? "", group: "", subject: "" }).value, null);
  }
  assert.deepEqual(plain(q.toQuestionColumns({ topic: "school_record", group: "", subject: "" }).value), {
    question_topic: "school_record", question_subject_group: null, question_subject: null,
  });
  assert.deepEqual(plain(q.fromQuestionColumns({ question_topic: null, question_subject_group: null, question_subject: null }).value), { topic: "", group: "", subject: "" });
  assert.notEqual(q.fromQuestionColumns({}).error, null);
  assert.notEqual(q.fromQuestionColumns({ question_topic: "bogus", question_subject_group: null, question_subject: null }).error, null);
  assert.equal(q.questionLabel({ question_topic: null, question_subject_group: null, question_subject: null }), "미분류");
  assert.equal(q.questionLabel({ question_topic: "school_record", question_subject_group: null, question_subject: null }), "생활기록부");
  const read = (value) => q.readQuestionQuery(new URLSearchParams(value));
  assert.deepEqual(plain(read("").value), { topic: null, group: null, subject: null, term: "" });
  assert.deepEqual(plain(read("topic=all").value), { topic: null, group: null, subject: null, term: "" });
  assert.deepEqual(plain(read("topic=school_record&q=%20기재%20").value), { topic: "school_record", group: null, subject: null, term: "기재" });
  assert.deepEqual(plain(read("topic=assessment&group=science").value), { topic: "assessment", group: "science", subject: null, term: "" });
  assert.deepEqual(plain(read("topic=teaching&group=all").value), { topic: "teaching", group: null, subject: null, term: "" });
  assert.deepEqual(plain(read("topic=teaching&group=science&subject=group_common").value), { topic: "teaching", group: "science", subject: "group_common", term: "" });
  for (const bad of ["topic=x", "topic=a&topic=b", "q=a&q=b", `q=${"x".repeat(101)}`, "group=science", "topic=other&group=math", "topic=teaching&group=physics", "topic=teaching&group=science&subject=bogus"]) {
    assert.equal(read(bad).value, null, bad);
  }
  const next = q.buildQuestionFilterSearch(new URLSearchParams("q=a&page=3&post=z&group=science"), "school_record");
  assert.equal(next.get("topic"), "school_record");
  assert.equal(next.get("q"), "a");
  assert.equal(next.get("post"), "z");
  assert.equal(next.has("page"), false);
  assert.equal(next.has("group"), false);
  assert.equal(q.buildQuestionFilterSearch(next, null).has("topic"), false);
  const grouped = q.buildQuestionGroupSearch(new URLSearchParams("topic=teaching&q=a&page=3"), "science");
  assert.equal(grouped.get("group"), "science");
  assert.equal(grouped.get("topic"), "teaching");
  assert.equal(grouped.has("page"), false);
  assert.equal(q.buildQuestionGroupSearch(grouped, null).has("group"), false);
});

test("question subjects: exact 2-level catalog, stable English keys, single subjects and combination rules", () => {
  const groups = q.QUESTION_SUBJECT_GROUPS;
  assert.deepEqual(plain(groups.map((g) => g.label)), [
    "국어", "수학", "영어", "사회·도덕", "과학", "기술·가정·정보", "예술·체육", "제2외국어·한문", "선택·교양", "전문·특수", "공통·기타",
  ]);
  const labels = (value) => plain(q.findSubjectGroup(value).subjects.map((s) => s.label));
  assert.deepEqual(labels("social_moral"), ["사회", "역사", "지리", "일반사회", "도덕·윤리"]);
  assert.deepEqual(labels("science"), ["통합과학", "물리학", "화학", "생명과학", "지구과학"]);
  assert.deepEqual(labels("tech_home_info"), ["기술", "가정", "정보"]);
  assert.deepEqual(labels("arts_pe"), ["음악", "미술", "체육"]);
  assert.deepEqual(labels("second_language"), ["일본어", "중국어", "독일어", "프랑스어", "스페인어", "러시아어", "아랍어", "베트남어", "한문", "기타 외국어"]);
  assert.deepEqual(labels("elective"), ["진로·직업", "보건", "환경", "교양"]);
  assert.deepEqual(labels("vocational_special"), ["전문교과", "특수교육"]);
  assert.deepEqual(labels("common_other"), ["공통·융합", "기타"]);
  for (const single of ["korean", "math", "english"]) assert.equal(q.findSubjectGroup(single).subjects.length, 0);
  const all = groups.flatMap((g) => [g.value, ...g.subjects.map((s) => s.value)]);
  assert.equal(new Set(all).size, all.length, "stored keys are unique");
  assert.ok(all.every((value) => /^[a-z_]+$/.test(value)), "stored keys are English snake_case");

  const to = (draft) => q.toQuestionColumns(draft);
  for (const topic of ["teaching", "assessment"]) {
    assert.equal(to({ topic, group: "", subject: "" }).error.field, "group");
    assert.equal(to({ topic, group: "bogus", subject: "" }).error.field, "group");
    assert.equal(to({ topic, group: "science", subject: "" }).error.field, "subject");
    assert.equal(to({ topic, group: "science", subject: "history" }).error.field, "subject");
    assert.deepEqual(plain(to({ topic, group: "math", subject: "" }).value), {
      question_topic: topic, question_subject_group: "math", question_subject: null,
    });
    assert.deepEqual(plain(to({ topic, group: "math", subject: "physics" }).value), {
      question_topic: topic, question_subject_group: "math", question_subject: null,
    });
    assert.deepEqual(plain(to({ topic, group: "science", subject: "physics" }).value), {
      question_topic: topic, question_subject_group: "science", question_subject: "physics",
    });
  }
  for (const topic of ["school_record", "administration", "employment", "class_management", "other"]) {
    assert.deepEqual(plain(to({ topic, group: "science", subject: "physics" }).value), {
      question_topic: topic, question_subject_group: null, question_subject: null,
    });
  }
  assert.deepEqual(plain(q.normalizeQuestionDraft({ topic: "teaching", group: "science", subject: "physics" })), { topic: "teaching", group: "science", subject: "physics" });
  // 교과군 공통 is a distinct stored value, valid for every multi-subject group and never for a single-subject group.
  assert.equal(q.GROUP_COMMON_SUBJECT.value, "group_common");
  assert.equal(all.includes("group_common"), false, "group_common is not one of any group's own subjects");
  for (const topic of ["teaching", "assessment"]) {
    for (const g of groups.filter((item) => item.subjects.length > 0)) {
      assert.deepEqual(plain(to({ topic, group: g.value, subject: "group_common" }).value), {
        question_topic: topic, question_subject_group: g.value, question_subject: "group_common",
      });
    }
    for (const single of ["korean", "math", "english"]) {
      assert.deepEqual(plain(to({ topic, group: single, subject: "group_common" }).value), {
        question_topic: topic, question_subject_group: single, question_subject: null,
      });
    }
  }
  assert.equal(q.questionLabel({ question_topic: "teaching", question_subject_group: "science", question_subject: "group_common" }), "수업·교과 · 과학 · 교과군 공통");
  assert.notEqual(q.fromQuestionColumns({ question_topic: "teaching", question_subject_group: "math", question_subject: "group_common" }).error, null);
  assert.notEqual(q.fromQuestionColumns({ question_topic: "other", question_subject_group: "science", question_subject: "group_common" }).error, null);
  assert.deepEqual(plain(q.normalizeQuestionDraft({ topic: "teaching", group: "math", subject: "physics" })), { topic: "teaching", group: "math", subject: "" });
  assert.deepEqual(plain(q.normalizeQuestionDraft({ topic: "other", group: "science", subject: "physics" })), { topic: "other", group: "", subject: "" });
  const stored = (topic, group, subject) => ({ question_topic: topic, question_subject_group: group, question_subject: subject });
  assert.equal(q.questionLabel(stored("teaching", "science", "physics")), "수업·교과 · 과학 · 물리학");
  assert.equal(q.questionLabel(stored("assessment", "korean", null)), "평가·수행평가 · 국어");
  for (const bad of [
    stored("teaching", null, null), stored("teaching", "science", null), stored("teaching", "math", "physics"),
    stored("other", "science", "physics"), stored(null, "science", null), stored("school_record", "math", null),
  ]) assert.notEqual(q.fromQuestionColumns(bad).error, null, JSON.stringify(bad));
});
