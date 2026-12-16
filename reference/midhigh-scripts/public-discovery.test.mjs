import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createElement } from "react";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const feedPath = "src/components/IntegratedFeed.tsx";
const followingPath = "src/app/feed/following/page.tsx";
const profilePath = "src/app/profile/[id]/ProfileClient.tsx";
const owner = randomUUID();

// Only explicitly supplied mocks enter page modules: no real client or environment.
function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    URLSearchParams,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const boardConfig = loadModule("src/lib/boardConfig.ts");
const boards = loadModule("src/lib/publicBoards.ts", { "@/lib/boardConfig": boardConfig });
const menu = loadModule("src/lib/siteMenu.ts");
const pagination = loadModule("src/lib/pagination.ts");
const adsLib = loadModule("src/lib/ads.ts");
const postLikes = loadModule("src/lib/postLikes.ts");
const profileLib = loadModule("src/lib/profile.ts");
const followsLib = loadModule("src/lib/follows.ts");
const profileExtrasLib = loadModule("src/lib/profileExtras.ts", {
  "@/lib/profileAvatar": loadModule("src/lib/profileAvatar.ts"),
});

function fixture(publicCount = 23, excludedCount = 205, welcomeCount = 0, questionCount = 0) {
  const time = new Date().toISOString();
  const post = (id, board, author = owner) => ({
    id, board_type: board, author_id: author,
    title: "Fixture post", content: "Synthetic content", created_at: time,
  });
  const excludedTypes = ["anonymous", "teacher-rights", "union-news", "future-board", "", null];
  return [
    ...Array.from({ length: excludedCount }, (_, i) =>
      post(`z-excluded-${i}`, excludedTypes[i % excludedTypes.length])),
    ...Array.from({ length: welcomeCount }, (_, i) =>
      post(`welcome-${String(i).padStart(3, "0")}`, "welcome")),
    ...Array.from({ length: questionCount }, (_, i) =>
      post(`question-${String(i).padStart(3, "0")}`, "question")),
    ...Array.from({ length: publicCount }, (_, i) =>
      post(`free-${String(i).padStart(3, "0")}`, "free")),
  ];
}

function mockClient(posts, options = {}) {
  const queries = [];
  const rpcCalls = [];
  const tables = {
    posts,
    follows: options.follows ?? [
      { follower_id: "viewer", following_id: owner },
      { follower_id: owner, following_id: "another-member" },
    ],
    // post_likes is only reachable through the post_like_counts RPC mock below; from("post_likes") is rejected.
    post_likes: [{ post_id: "free-000" }, { post_id: "z-excluded-0" }],
    comments: [{ post_id: "free-000" }, { post_id: "z-excluded-0" }],
  };
  const client = {
    auth: {
      async getUser() {
        return {
          data: { user: options.loggedOut ? null : { id: options.userId ?? "viewer" } },
          error: null,
        };
      },
      async getSession() {
        return { data: { session: options.loggedOut ? null : { user: { id: options.userId ?? "viewer" } } }, error: null };
      },
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === "post_like_counts") {
        assert.ok(args.p_post_ids.length <= 100);
        const publicTypes = ["free", "welcome", "question"];
        return { data: posts
          .filter((row) => args.p_post_ids.includes(row.id) && publicTypes.includes(row.board_type))
          .map((row) => ({ post_id: row.id, like_count: tables.post_likes.filter((like) => like.post_id === row.id).length })),
        error: null };
      }
      if (name === "profile_region_get_public") {
        return { data: options.publicRegion ? [{ region: options.publicRegion }] : [], error: null };
      }
      if (name === "profile_extras_get_public") {
        return { data: options.publicExtras ? [options.publicExtras] : [], error: null };
      }
      assert.equal(name, "get_public_profiles");
      return { data: args.p_user_ids.map((id) => ({
        id, nickname: "Fixture member", school_level: null, subject: null,
      })), error: null };
    },
    from(table) {
      assert.ok(Object.hasOwn(tables, table));
      assert.notEqual(table, "post_likes", "post_likes is never read directly");
      const query = { table, filters: [], orders: [], columns: "", selectOptions: {} };
      queries.push(query);
      const builder = {
        select(columns, settings = {}) { query.columns = columns; query.selectOptions = settings; return builder; },
        in(column, values) { query.filters.push({ op: "in", column, values: [...values] }); return builder; },
        eq(column, value) { query.filters.push({ op: "eq", column, value }); return builder; },
        gte(column, value) { query.filters.push({ op: "gte", column, value }); return builder; },
        order(column, { ascending }) { query.orders.push({ column, ascending }); return builder; },
        limit(value) { query.limit = value; return builder; },
        range(from, to) { query.range = [from, to]; return builder; },
        then(resolve, reject) {
          options.onQuery?.(query, tables);
          if (options.failPosts && table === "posts") {
            return Promise.resolve({ data: null, count: null, error: { message: "Fixture query failure" } }).then(resolve, reject);
          }
          let rows = tables[table].filter((row) => query.filters.every((filter) => {
            if (filter.op === "in") return filter.values.includes(row[filter.column]);
            if (filter.op === "eq") return row[filter.column] === filter.value;
            return row[filter.column] >= filter.value;
          }));
          const count = query.selectOptions.count === "exact" ? rows.length : null;
          rows.sort((a, b) => {
            for (const { column, ascending } of query.orders) {
              if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
            }
            return 0;
          });
          if (query.range) rows = rows.slice(query.range[0], query.range[1] + 1);
          if (query.limit !== undefined) rows = rows.slice(0, query.limit);
          const data = query.selectOptions.head ? null : rows.map((row) =>
            Object.fromEntries(query.columns.split(",").map((column) => {
              const key = column.trim();
              return [key, row[key]];
            })));
          return Promise.resolve({ data, count, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return { client, queries, rpcCalls };
}

function renderPage(path, client) {
  const states = [];
  const effects = [];
  const callbacks = [];
  const page = loadModule(path, {
    react: {
      useState(value) {
        const index = states.length;
        states.push(value);
        return [value, (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
      },
      useCallback(fn) { callbacks.push(fn); return fn; },
      useEffect(fn) { effects.push(fn); },
      useMemo(fn) { return fn(); },
      useRef(value) { return { current: value }; },
    },
    "react/jsx-runtime": jsxRuntime,
    "next/link": { default: "a" },
    "next/navigation": { useParams: () => ({ id: owner }) },
    "@/lib/supabase/client": { createClient: () => client },
    "@/lib/publicBoards": boards,
    "@/lib/pagination": pagination,
    "@/lib/postLikes": postLikes,
    "@/lib/profile": profileLib,
    "@/lib/profileExtras": profileExtrasLib,
    "@/lib/follows": followsLib,
    "@/components/ProfileAvatar": { default: () => null },
    "@/lib/usePageParam": { usePageParam: () => ({ page: 1, ready: true, setPage() {} }) },
    "@/components/ActivityList": { default: () => null },
    "@/components/PostLikeButton": { default: () => null },
    "@/components/FollowButton": { default: () => null },
    "@/components/AuthorAvatar": { default: () => null },
    "@/lib/directMessages": { fetchDmNicknames: async () => ({}) },
    "@/components/Pagination": { default: () => null },
    "@/components/AdSlot": { InfeedAdRow: () => null },
    "@/components/GlobalNotices": { default: () => null },
    "@/lib/ads": adsLib,
  });
  page.default();
  return { states, effects, loadFeed: callbacks[0] };
}

function assertFiltered(queries, expected = ["free", "question"]) {
  const postQueries = queries.filter((query) => query.table === "posts");
  assert.ok(postQueries.length > 0);
  for (const query of postQueries) {
    assert.ok(query.filters.some((filter) =>
      filter.op === "in" && filter.column === "board_type" &&
      JSON.stringify(filter.values) === JSON.stringify(expected)));
  }
}

test("menu: approved order, labels and only the implemented board links", () => {
  assert.deepEqual(plain(menu.MENU_SECTIONS.map(({ number, title, items }) =>
    [number, title, items.map((item) => item.label)])), [
    ["01", "커뮤니티", ["오늘의 한 줄", "가입인사", "자유게시판", "질문게시판"]],
    ["02", "교권 및 노조", ["교사 권익", "노조 소식"]],
    ["03", "미드하이 안내", ["공지사항", "서비스 안내", "불편·건의"]],
  ]);
  assert.deepEqual(plain(menu.MENU_SECTIONS.flatMap((section) =>
    section.items.filter((item) => item.href))), [
    { label: "오늘의 한 줄", href: "/board/oneline" },
    { label: "가입인사", href: "/board/welcome" },
    { label: "자유게시판", href: "/board/free" },
    { label: "질문게시판", href: "/board/question" },
    { label: "공지사항", href: "/notices" },
    { label: "서비스 안내", href: "/guide" },
    { label: "불편·건의", href: "/feedback" },
  ]);
  // STEP 39: each surface has its own allowlist. Welcome: following feed + profiles. Question: all, following and profiles, never popular.
  assert.equal(boards.PUBLIC_BOARD_TYPES, undefined);
  assert.deepEqual(plain(boards.INTEGRATED_FEED_BOARD_TYPES), ["free", "question"]);
  assert.deepEqual(plain(boards.POPULAR_FEED_BOARD_TYPES), ["free"]);
  assert.deepEqual(plain(boards.FOLLOWING_FEED_BOARD_TYPES), ["free", "welcome", "question"]);
  assert.deepEqual(plain(boards.PROFILE_BOARD_TYPES), ["free", "welcome", "question"]);
  assert.deepEqual(plain(boards.feedBoardTypes("all")), ["free", "question"]);
  assert.deepEqual(plain(boards.feedBoardTypes("popular")), ["free"]);
  assert.deepEqual(plain(boards.feedBoardTypes("following")), ["free", "welcome", "question"]);
  for (const list of [boards.INTEGRATED_FEED_BOARD_TYPES, boards.POPULAR_FEED_BOARD_TYPES,
    boards.FOLLOWING_FEED_BOARD_TYPES, boards.PROFILE_BOARD_TYPES]) {
    assert.ok(!list.includes("anonymous"));
  }
  assert.ok(!boards.POPULAR_FEED_BOARD_TYPES.includes("question"));
  assert.equal(boards.boardLabel("welcome"), "가입인사");
  assert.equal(boards.boardLabel("question"), "질문게시판");
  assert.equal(boards.boardLabel("free"), "자유게시판");
  assert.equal(boards.boardLabel("anonymous"), "anonymous");
  assert.equal(boards.boardPostHref("welcome", "p1"), "/board/welcome?post=p1");
  assert.equal(boards.boardPostHref("question", "p1"), "/board/question?post=p1");
  assert.equal(boards.boardPostHref("free", "p1"), "/board/free?post=p1");
  assert.equal(boards.boardPostHref("anonymous", "p1"), null);
  assert.equal(boards.boardPostHref("constructor", "p1"), null);
});

test("home rendering: real routes only; coming-soon entries are not links; legacy menus retained but hidden", () => {
  const SiteSidebar = loadModule("src/components/SiteSidebar.tsx", {
    react, "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" },
    "next/navigation": { usePathname: () => "/" }, "@/lib/siteMenu": menu,
  }).default;
  // STEP 59: 공통 상단(헤더 + 응원 문구/광고 슬롯)은 실제 SiteHeader·SiteTop 을 그대로 렌더링한다.
  const SiteHeader = loadModule("src/components/SiteHeader.tsx", {
    "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" },
    // STEP 46: the bell badge is a client component that renders nothing without a session.
    "@/components/NotificationBadge": { default: () => null },
    // 프로필 메뉴(내 프로필·편집·나의 활동·로그아웃)는 로그인 세션이 필요한 클라이언트 컴포넌트다.
    "@/components/HeaderProfileMenu": { default: () => null },
  }).default;
  const SiteTop = loadModule("src/components/SiteTop.tsx", {
    "react/jsx-runtime": jsxRuntime, "@/components/SiteHeader": { default: SiteHeader }, "@/components/AdSlot": { default: () => null },
  }).default;
  const SiteShell = loadModule("src/components/SiteShell.tsx", {
    react, "react/jsx-runtime": jsxRuntime, "@/components/SiteSidebar": { default: SiteSidebar }, "@/components/AdSlot": { default: () => null },
    "@/components/SiteTop": { default: SiteTop },
  }).default;
  const Home = loadModule("src/app/page.tsx", {
    "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" }, "@/components/SiteShell": { default: SiteShell },
    "@/components/SiteTop": { default: SiteTop },
   // 홈 중앙 통합피드는 /feed 와 같은 클라이언트 컴포넌트이며 로그인 세션·데이터가 필요하다.
   "@/components/IntegratedFeed": { default: () => null },
   // STEP 59: 광고 슬롯은 로그인 세션과 DB 응답이 있어야 렌더링하는 클라이언트 컴포넌트다(없으면 아무것도 그리지 않는다).
   "@/components/AdSlot": { default: () => null },
   // 홈 피드 영역을 감싸는 승인 회원 게이트는 세션이 필요하므로 테스트에서는 자식만 그대로 렌더링한다.
   "@/components/ApprovedOnly": { default: ({ children }) => children },
  }).default;
  const html = renderToStaticMarkup(createElement(Home));
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1]);
  // STEP 43: the menu entry and the home hero both link to /board/oneline. STEP 44: the bell links to /notifications. STEP 59: 공지사항 links to /notices.
  assert.deepEqual(links.sort(), ["/board/free", "/board/oneline", "/board/oneline", "/board/question", "/board/welcome", "/feedback", "/guide", "/messages", "/notices", "/notifications"]);
  for (const href of links) assert.ok(existsSync(fileURLToPath(new URL(`src/app${href}/page.tsx`, root))));
  assert.equal((html.match(/준비 중/g) ?? []).length, 2);
  assert.equal(menu.HIDDEN_MENU_SECTIONS.length, 2);
  assert.equal(menu.HIDDEN_MENU_SECTIONS.flatMap((section) => section.items).length, 7);
  for (const section of menu.HIDDEN_MENU_SECTIONS) assert.ok(!html.includes(section.title));
  assert.doesNotMatch(html, /익명게시판|고민상담/);
  assert.match(html, /aria-label="게시판 메뉴"/);
});

test("menu: 미드하이 안내 has exactly three items; 서비스 안내 and 불편·건의 share one tab frame with unchanged status labels", () => {
  const titles = menu.MENU_SECTIONS.map((section) => section.title);
  assert.ok(!titles.includes("불편 및 건의사항"));
  const info = menu.MENU_SECTIONS.find((section) => section.title === "미드하이 안내");
  assert.equal(info.items.length, 3);
  const tabs = loadModule("src/lib/serviceSections.ts");
  assert.deepEqual(plain(tabs.GUIDE_TABS.map((tab) => tab.label)), ["이용 안내", "커뮤니티 운영원칙", "자주 묻는 질문"]);
  assert.deepEqual(plain(tabs.FEEDBACK_TABS.map((tab) => tab.label)), ["서비스 오류 신고", "기능 개선 제안", "운영 관련 의견"]);
  for (const [dir, list] of [["guide", tabs.GUIDE_TABS], ["feedback", tabs.FEEDBACK_TABS]]) {
    assert.match(read(`src/app/${dir}/layout.tsx`), /<SiteShell>[\s\S]*<SectionTabs[\s\S]*<\/SiteShell>/);
    assert.match(read(`src/app/${dir}/page.tsx`), new RegExp(`redirect\\(\`/${dir}/\\$\\{[A-Z_]+\\[0\\]\\.slug\\}\``));
    assert.ok(existsSync(fileURLToPath(new URL(`src/app/${dir}/[tab]/page.tsx`, root))));
    assert.equal(list.length, 3);
  }
  assert.doesNotMatch(read("src/components/SectionTabs.tsx"), /router\.back|supabase/i);
});

test("source contract: every public posts query uses its surface allowlist, including popular detail queries", () => {
  const allowed = {
    [feedPath]: /\.in\("board_type", boardTypes\)/,
    [profilePath]: /\.in\("board_type", PROFILE_BOARD_TYPES\)/,
  };
  for (const [path, expectedCount] of [[feedPath, 3], [profilePath, 2]]) {
    const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let queries = 0;
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "from" && node.arguments[0]?.text === "posts") {
        queries += 1;
        let chain = node;
        while (ts.isPropertyAccessExpression(chain.parent) || ts.isCallExpression(chain.parent)) chain = chain.parent;
        assert.match(chain.getText(source), allowed[path], path);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.equal(queries, expectedCount);
  }
  assert.match(read(feedPath), /const boardTypes = feedBoardTypes\(tab\);/);
});

test("all feed: excluded boards do not consume pages or counts; equal timestamps stay stable across pages", async () => {
  const { client, queries } = mockClient(fixture());
  const { loadFeed } = renderPage(feedPath, client);
  const seen = [];
  for (let page = 1; page <= 3; page += 1) {
    const result = await loadFeed("all", page);
    assert.equal(result.total, 23);
    assert.equal(result.page, page);
    assert.equal(result.posts.length, page === 3 ? 3 : 10);
    seen.push(...result.posts.map((post) => post.id));
  }
  assert.equal(new Set(seen).size, 23);
  assert.deepEqual(seen, fixture(23, 0).sort(pagination.compareNewest).map((post) => post.id));
  assertFiltered(queries);
});

test("following scope: board AND author filters in the home following tab", async () => {
  const posts = fixture();
  posts.push({ ...posts.at(-1), id: "not-followed", author_id: "not-followed-member" });
  const { client, queries } = mockClient(posts);
  const { loadFeed } = renderPage(feedPath, client);
  const result = await loadFeed("following", 1);
  assert.equal(result.total, 23);
  assert.equal(result.followingCount, 1);
  assert.equal(result.posts.length, 10);
  assert.ok(result.posts.every((post) => post.board_type === "free" && post.author_id === owner));
  assert.deepEqual(plain(result.followedIds), [owner]);
  assertFiltered(queries, ["free", "welcome", "question"]);
});

test("surface policy: welcome posts reach the following feeds and profile only; never all/popular; anonymous never", async () => {
  const posts = fixture(23, 205, 4);
  const ids = (result) => plain(result.posts.map((post) => post.id));

  const all = mockClient(posts);
  const allResults = [];
  for (let page = 1; page <= 3; page += 1) allResults.push(...(await renderPage(feedPath, all.client).loadFeed("all", page)).posts);
  assert.equal(allResults.length, 23);
  assert.ok(allResults.every((post) => post.board_type === "free"));
  assertFiltered(all.queries, ["free", "question"]);

  const popular = mockClient(posts);
  const popularResult = await renderPage(feedPath, popular.client).loadFeed("popular", 1);
  assert.equal(popularResult.total, 23);
  assert.ok(popularResult.posts.every((post) => post.board_type === "free"));
  for (const query of popular.queries.filter((entry) => ["comments", "post_likes"].includes(entry.table))) {
    assert.ok(query.filters.find((filter) => filter.column === "post_id").values.every((id) => id.startsWith("free-")));
  }
  assertFiltered(popular.queries, ["free"]);

  {
    const following = mockClient(posts);
    const { loadFeed } = renderPage(feedPath, following.client);
    const seen = [];
    for (let page = 1; page <= 3; page += 1) {
      const result = await loadFeed("following", page);
      assert.equal(result.total, 27);
      seen.push(...result.posts);
    }
    assert.equal(seen.length, 27);
    assert.equal(new Set(seen.map((post) => post.id)).size, 27);
    assert.equal(seen.filter((post) => post.board_type === "welcome").length, 4);
    assert.ok(seen.every((post) => ["free", "welcome"].includes(post.board_type)));
    assert.deepEqual(ids({ posts: seen }), plain(posts.filter((post) => ["free", "welcome"].includes(post.board_type))
      .sort(pagination.compareNewest).map((post) => post.id)));
    assertFiltered(following.queries, ["free", "welcome", "question"]);
  }

  const profile = mockClient(posts);
  const page = renderPage(profilePath, profile.client);
  page.effects[0]();
  await new Promise(setImmediate);
  assert.equal(page.states[0].postCount, 27);
  assert.equal(page.states[0].posts.length, 27);
  assert.equal(page.states[0].posts.filter((post) => post.board_type === "welcome").length, 4);
  assert.ok(page.states[0].posts.every((post) => ["free", "welcome"].includes(post.board_type)));
  assertFiltered(profile.queries, ["free", "welcome", "question"]);
});

test("surface policy: question posts reach all, following and profile surfaces but never popular; anonymous never", async () => {
  const posts = fixture(23, 205, 0, 4);
  const questionIds = posts.filter((post) => post.board_type === "question").map((post) => post.id);

  const all = mockClient(posts);
  const allResults = [];
  for (let page = 1; page <= 3; page += 1) allResults.push(...(await renderPage(feedPath, all.client).loadFeed("all", page)).posts);
  assert.equal(allResults.length, 27);
  assert.deepEqual(plain(allResults.filter((post) => post.board_type === "question").map((post) => post.id)).sort(), [...questionIds].sort());
  assert.ok(allResults.every((post) => ["free", "question"].includes(post.board_type)));
  assertFiltered(all.queries, ["free", "question"]);

  const popular = mockClient(posts);
  const popularResult = await renderPage(feedPath, popular.client).loadFeed("popular", 1);
  assert.equal(popularResult.total, 23);
  assert.ok(popularResult.posts.every((post) => post.board_type === "free"));
  assertFiltered(popular.queries, ["free"]);

  {
    const following = mockClient(posts);
    const { loadFeed } = renderPage(feedPath, following.client);
    const seen = [];
    for (let page = 1; page <= 3; page += 1) seen.push(...(await loadFeed("following", page)).posts);
    assert.equal(seen.length, 27);
    assert.equal(seen.filter((post) => post.board_type === "question").length, 4);
    assertFiltered(following.queries, ["free", "welcome", "question"]);
  }

  const profile = mockClient(posts);
  const page = renderPage(profilePath, profile.client);
  page.effects[0]();
  await new Promise(setImmediate);
  assert.equal(page.states[0].postCount, 27);
  assert.equal(page.states[0].posts.filter((post) => post.board_type === "question").length, 4);
  assertFiltered(profile.queries, ["free", "welcome", "question"]);
});

test("popular: allowlist precedes the 200-candidate cap, counts and score inputs; ranking is preserved", async () => {
  const { client, queries, rpcCalls } = mockClient(fixture());
  const result = await renderPage(feedPath, client).loadFeed("popular", 1);
  assert.equal(result.total, 23);
  assert.equal(result.candidateLimited, false);
  assert.equal(result.posts.length, 10);
  assert.equal(result.posts[0].id, "free-000");
  assert.equal(result.posts[0].popularityScore, 5);
  assert.deepEqual(plain(result.posts.slice(1).map((post) => post.id)),
    fixture(23, 0).sort(pagination.compareNewest).slice(0, 9).map((post) => post.id));
  for (const query of queries.filter((entry) => ["comments", "post_likes"].includes(entry.table))) {
    assert.ok(query.filters.find((filter) => filter.column === "post_id").values.every((id) => id.startsWith("free-")));
  }
  assert.ok(!queries.some((entry) => entry.table === "post_likes"));
  assert.ok(rpcCalls.some((call) => call.name === "post_like_counts" && call.args.p_post_ids.every((id) => id.startsWith("free-"))));
  assertFiltered(queries, ["free"]);
});

test("popular: excluded-only data yields no ranking, detail or activity queries", async () => {
  const { client, queries, rpcCalls } = mockClient(fixture(0));
  const result = await renderPage(feedPath, client).loadFeed("popular", 1);
  assert.equal(result.total, 0);
  assert.equal(result.posts.length, 0);
  assert.equal(result.candidateLimited, false);
  assert.equal(queries.filter((query) => query.table === "posts").length, 1);
  assert.ok(!queries.some((query) => ["comments", "post_likes"].includes(query.table)));
  assert.ok(!rpcCalls.some((call) => call.name === "post_like_counts"));
});

test("popular: details recheck the allowlist if a candidate changes board between requests", async () => {
  const { client, queries } = mockClient(fixture(1, 0), {
    onQuery(query, tables) {
      if (query.table === "posts" && query.columns.includes("content")) tables.posts[0].board_type = "future-board";
    },
  });
  const result = await renderPage(feedPath, client).loadFeed("popular", 1);
  assert.equal(result.posts.length, 0);
  assertFiltered(queries, ["free"]);
});

test("out-of-range pages clamp using eligible counts in the feed loader", async () => {
  const { client, queries } = mockClient(fixture());
  const { loadFeed } = renderPage(feedPath, client);
  const result = await loadFeed("all", 99);
  assert.equal(result.page, 3);
  assert.equal(result.total, 23);
  assert.equal(result.posts.length, 3);
  assert.equal(queries.filter((query) => query.table === "posts").length, 2);
  assertFiltered(queries, ["free", "question"]);
});

test("profile: exact public-post total is not the 30-row list size; follow counts are unchanged", async () => {
  const { client, queries } = mockClient(fixture(45));
  const page = renderPage(profilePath, client);
  const cleanup = page.effects[0]();
  await new Promise(setImmediate);
  const data = page.states[0];
  assert.equal(page.states[2], false);
  assert.equal(page.states[3], "");
  assert.equal(data.postCount, 45);
  assert.equal(data.posts.length, 30);
  assert.ok(data.posts.every((post) => post.board_type === "free"));
  assert.equal(data.followerCount, 1);
  assert.equal(data.followingCount, 1);
  assertFiltered(queries, ["free", "welcome", "question"]);
  cleanup();
});

test("profile: own profile with only excluded activity has no public posts or post count", async () => {
  const { client, queries } = mockClient(fixture(0), { userId: owner });
  const page = renderPage(profilePath, client);
  page.effects[0]();
  await new Promise(setImmediate);
  assert.equal(page.states[0].postCount, 0);
  assert.equal(page.states[0].posts.length, 0);
  assertFiltered(queries, ["free", "welcome", "question"]);
});

test("feed query errors propagate without an unfiltered retry or success-shaped empty result", async () => {
  for (const tab of ["all", "following", "popular"]) {
    const { client, queries } = mockClient(fixture(), { failPosts: true });
    const { loadFeed } = renderPage(feedPath, client);
    await assert.rejects(loadFeed(tab, 1), (error) => error.message === "Fixture query failure");
    assert.equal(queries.filter((query) => query.table === "posts").length, 1);
    assertFiltered(queries, tab === "all" ? ["free", "question"] : tab === "popular" ? ["free"] : ["free", "welcome", "question"]);
  }
});

test("profile query failures show an error, not zero activity counts", async () => {
  const { client } = mockClient(fixture(), { failPosts: true });
  const page = renderPage(profilePath, client);
  page.effects[0]();
  await new Promise(setImmediate);
  assert.equal(page.states[0], null);
  assert.equal(page.states[2], false);
  assert.ok(page.states[3].length > 0);
});

test("authentication and no-following early returns remain in the feed", async () => {
  for (const options of [{ loggedOut: true }, { follows: [] }]) {
    const { client, queries } = mockClient(fixture(), options);
    const { loadFeed } = renderPage(feedPath, client);
    const result = await loadFeed("following", 1);
    assert.equal(result.loggedIn, !options.loggedOut);
    assert.equal(result.posts.length, 0);
    assert.ok(!queries.some((query) => query.table === "posts"));
  }
});

test("STEP 52-5: /feed/following only redirects to the home following tab; the home tab is read from ?tab=", () => {
  const source = read(followingPath);
  assert.match(source, /redirect\("\/\?tab=following"\)/);
  assert.doesNotMatch(source, /supabase|from\("posts"\)|FollowButton/);
  const feed = read(feedPath);
  assert.match(feed, /get\("tab"\)/);
  assert.doesNotMatch(feed, /<Link href="\/feed"/);
});

test("STEP 52-5: following tab only loads follows for that tab and reuses one follow-state query per page", async () => {
  const all = mockClient(fixture());
  const allResult = await renderPage(feedPath, all.client).loadFeed("all", 1);
  assert.equal(all.queries.filter((query) => query.table === "follows").length, 1);
  assert.ok(all.queries.filter((query) => query.table === "follows").every((query) => query.filters.some((filter) => filter.column === "following_id")));
  assert.deepEqual(plain(allResult.followedIds), [owner]);
  assert.equal(allResult.followingCount, 0);

  const following = mockClient(fixture());
  await renderPage(feedPath, following.client).loadFeed("following", 1);
  assert.equal(following.queries.filter((query) => query.table === "follows").length, 1);
});

test("STEP 52-5: many followed authors are split into URL-safe chunks and merged into the same page", async () => {
  const time = "2024-01-01T00:00:00.000Z";
  const members = Array.from({ length: 230 }, (_, i) => `member-${String(i).padStart(3, "0")}`);
  const posts = members.map((author, i) => ({
    id: `p-${String(i).padStart(3, "0")}`, board_type: "free", author_id: author, title: "t", content: "c",
    created_at: new Date(Date.parse(time) + i * 1000).toISOString(),
  }));
  const { client, queries } = mockClient(posts, { follows: members.map((id) => ({ follower_id: "viewer", following_id: id })) });
  const { loadFeed } = renderPage(feedPath, client);
  const first = await loadFeed("following", 1);
  assert.equal(first.total, 230);
  assert.equal(first.followingCount, 230);
  assert.deepEqual(plain(first.posts.map((post) => post.id)), posts.slice(-10).reverse().map((post) => post.id));
  const postQueries = queries.filter((query) => query.table === "posts");
  assert.equal(postQueries.length, 3);
  for (const query of postQueries) {
    assert.ok(query.filters.find((filter) => filter.column === "author_id").values.length <= 100);
    assert.deepEqual(query.range, [0, 9]);
  }
  const third = await loadFeed("following", 3);
  assert.deepEqual(plain(third.posts.map((post) => post.id)), posts.slice(-30, -20).reverse().map((post) => post.id));
});
