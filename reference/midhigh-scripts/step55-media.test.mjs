import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    URL,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const rich = loadModule("src/lib/richContent.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const PATH = `${U1}/${U2}/${U3}.png`;
const text = (value) => ({ type: "text", text: value });
const para = (value = "본문") => ({ type: "paragraph", content: [text(value)] });
const image = (attrs) => ({ type: "image", attrs });
const doc = (...content) => ({ type: "doc", content });

test("sanitizeRichDoc keeps body images only for internal storage paths", () => {
  const clean = plain(rich.sanitizeRichDoc(doc(para(), image({ path: PATH, size: "large", align: "left", src: "https://evil/x.png" }), para("끝"))));
  assert.deepEqual(clean.content[1], { type: "image", attrs: { path: PATH, size: "large", align: "left" } });
  assert.ok(!JSON.stringify(clean).includes("evil"));
  const defaults = plain(rich.sanitizeRichDoc(doc(para(), image({ path: PATH, size: "huge", align: "top" }))));
  assert.deepEqual(defaults.content[1].attrs, { path: PATH, size: "medium", align: "center" });
  for (const bad of ["https://example.com/a.png", `${U1}/${U2}/${U3}.gif`, `../${U2}/${U3}.png`, `${U1}/${U3}.png`, "data:image/png;base64,AAAA"]) {
    assert.deepEqual(plain(rich.sanitizeRichDoc(doc(para(), image({ path: bad })))).content.map((n) => n.type), ["paragraph"], bad);
  }
});

test("pending images are kept only for editing and resolved on save", () => {
  const input = doc(para(), image({ pendingId: U1 }));
  assert.deepEqual(plain(rich.sanitizeRichDoc(input)).content.map((n) => n.type), ["paragraph"]);
  assert.equal(plain(rich.sanitizeRichDoc(input, { keepPending: true })).content[1].attrs.pendingId, U1);
  const saved = plain(rich.sanitizeRichDoc(input, { resolve: { [U1]: PATH } }));
  assert.deepEqual(saved.content[1].attrs, { path: PATH, size: "medium", align: "center" });
  assert.deepEqual(plain(rich.sanitizeRichDoc(input, { resolve: { [U2]: PATH } })).content.map((n) => n.type), ["paragraph"]);
  assert.deepEqual(plain(rich.sanitizeRichDoc(doc(para(), image({ pendingId: U1 })), { resolve: { [U1]: "https://evil/x.png" } })).content.map((n) => n.type), ["paragraph"]);
});

test("image and video count limits reject the document and media is not allowed inside text blocks", () => {
  const many = (n) => doc(para(), ...Array.from({ length: n }, () => image({ path: PATH })));
  assert.ok(rich.sanitizeRichDoc(many(rich.RICH_LIMITS.maxImages)));
  assert.equal(rich.sanitizeRichDoc(many(rich.RICH_LIMITS.maxImages + 1)), null);
  const video = { type: "video", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } };
  assert.ok(rich.sanitizeRichDoc(doc(para(), ...Array.from({ length: rich.RICH_LIMITS.maxVideos }, () => video))));
  assert.equal(rich.sanitizeRichDoc(doc(para(), ...Array.from({ length: rich.RICH_LIMITS.maxVideos + 1 }, () => video))), null);
  const nested = plain(rich.sanitizeRichDoc(doc({ type: "paragraph", content: [text("a"), image({ path: PATH }), video] })));
  assert.ok(!JSON.stringify(nested).match(/image|video/));
});

test("parseVideoUrl accepts only YouTube and Vimeo and builds privacy-friendly embed URLs", () => {
  const ok = (url) => plain(rich.parseVideoUrl(url));
  assert.deepEqual(ok("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), { provider: "youtube", id: "dQw4w9WgXcQ" });
  assert.deepEqual(ok("https://youtu.be/dQw4w9WgXcQ"), { provider: "youtube", id: "dQw4w9WgXcQ" });
  assert.deepEqual(ok("https://vimeo.com/76979871"), { provider: "vimeo", id: "76979871" });
  for (const bad of [
    "javascript:alert(1)",
    "https://evil.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=short",
    '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>',
    "https://vimeo.com/abc",
    "ftp://youtu.be/dQw4w9WgXcQ",
  ]) {
    assert.equal(rich.parseVideoUrl(bad), null, bad);
  }
  assert.equal(rich.videoEmbedUrl("youtube", "dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(rich.videoEmbedUrl("vimeo", "76979871"), "https://player.vimeo.com/video/76979871?dnt=1");
});

test("RichContentView renders media only from sanitized nodes", () => {
  const StoredImage = ({ bucket, path }) => react.createElement("img", { "data-bucket": bucket, "data-path": path });
  const VideoEmbed = ({ provider, id }) => react.createElement("span", { "data-video": `${provider}:${id}` });
  const view = loadModule("src/components/RichContentView.tsx", {
    react,
    "react/jsx-runtime": jsxRuntime,
    "@/components/StoredImage": { default: StoredImage },
    "@/components/VideoEmbed": { default: VideoEmbed },
    "@/lib/richContent": rich,
  });
  const html = renderToStaticMarkup(
    react.createElement(view.default, {
      doc: doc(
        para("안녕"),
        image({ path: PATH }),
        image({ path: "https://evil.com/x.png" }),
        { type: "video", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } },
        { type: "video", attrs: { provider: "evil", id: "dQw4w9WgXcQ" } },
        { type: "iframe", attrs: { src: "https://evil.com" } }
      ),
    })
  );
  assert.ok(html.includes(`data-bucket="post-attachments"`) && html.includes(`data-path="${PATH}"`));
  assert.ok(html.includes(`data-video="youtube:dQw4w9WgXcQ"`));
  assert.ok(!html.includes("evil") && !html.includes("iframe"));
});

test("components never create iframes before consent and sandbox them afterwards", () => {
  const video = read("src/components/VideoEmbed.tsx");
  assert.match(video, /sandbox=/);
  assert.match(video, /videoEmbedUrl\(/);
  assert.ok(!/dangerouslySetInnerHTML/.test(video + read("src/components/StoredImage.tsx") + read("src/components/richMediaExtensions.tsx")));
  assert.match(read("src/components/richMediaExtensions.tsx"), /parseHTML\(\)\s*\{\s*return \[\]/);
});

test("comment image route validates caller, rebuilds paths server side and strips metadata", () => {
  const route = read("src/app/api/comment-images/route.ts");
  assert.match(route, /getClaims\(token\)/);
  assert.match(route, /verification_status/);
  assert.match(route, /sanitizeAvatarImage\(/);
  assert.match(route, /randomBytes\(16\)/);
  assert.match(route, /rpc\("comment_image_attach"/);
  assert.match(route, /rpc\("anon_comment_image_attach"/);
  assert.match(route, /removeObjects\(kind, \[path\]\)/);
  // 익명 사진 경로에는 사용자·댓글 ID 와 원본 파일명이 들어가지 않는다.
  assert.match(route, /: `\$\{randomBytes\(16\)\.toString\("hex"\)\}\.\$\{image\.type\}`/);
  assert.ok(!/originalName|file\.name\}/.test(route.replace(/avatarTypeFromFilename\(file\.name\)/, "")));
  const anon = read("src/components/AnonymousBoardPage.tsx");
  assert.match(anon, /ANON_RPC\.commentImages/);
  assert.match(read("src/lib/anonymousBoard.ts"), /commentImages: "anon_comment_images"/);
});

test("STEP 55 migration is gated, locked down and does not touch earlier migrations", () => {
  const sql = read("supabase/migrations/20261125000000_step55_media.sql");
  assert.match(sql, /operator-approval: CONFIRMED woojin-sim 2026-11-23/);
  const code = sql.replace(/--.*$/gm, "");
  assert.ok(!/^\s*(drop|truncate)\b/im.test(code));
  // 기존 사용자 데이터 테이블은 건드리지 않는다(삭제는 새 사진 연결 테이블 행에 한정).
  assert.ok(!/delete from (public|anon_private)\.(posts|comments|profiles|post_authors|comment_authors)\b/i.test(code));
  assert.ok(!/update (public|anon_private)\.(posts|comments|profiles)\b/i.test(code));
  const definers = code.match(/security definer/gi) ?? [];
  assert.ok(definers.length >= 8);
  assert.equal((code.match(/security definer\s+set search_path = ''/gi) ?? []).length, definers.length);
  for (const fn of [
    "comment_image_attach", "comment_image_detach", "comment_image_detach_for_post",
    "anon_comment_image_attach", "anon_comment_images", "anon_comment_image_detach", "anon_comment_image_detach_for_post",
  ]) {
    assert.match(sql, new RegExp(`function public\\.${fn}\\(`), fn);
    assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\)\\s+from public, anon`), fn);
  }
  assert.match(sql, /anon_private\.comment_images/);
  assert.match(sql, /enable row level security/i);
  assert.ok(!/grant[^;]*anon_private\.comment_images[^;]*to (anon|authenticated)/i.test(sql));
  assert.match(sql, /'comment-images'[\s\S]*false/);
  assert.match(sql, /'anon-comment-images'[\s\S]*false/);
});

test("body images are enabled for free, question and welcome only; files stay free-only", () => {
  const { BOARD_CONFIGS } = loadModule("src/lib/boardConfig.ts");
  assert.deepEqual(Object.values(BOARD_CONFIGS).map((c) => [c.boardType, c.bodyImages, c.attachments]).sort(), [
    ["free", true, true], ["question", true, false], ["welcome", true, false],
  ]);
  const route = read("src/app/api/post-attachments/upload/route.ts");
  assert.match(route, /isImageBoard[\s\S]*BODY_IMAGE_EXTENSIONS\.has\(extension\)/);
  assert.match(route, /"reserve_post_image"/);
  const board = read("src/components/BoardPage.tsx");
  assert.equal((board.match(/allowImages=\{config\.bodyImages\}/g) ?? []).length, 2);
  // the anonymous lounge editor has no body-image path: plain textarea + anon_create_post only
  assert.ok(!/allowImages|uploadPostAttachment/.test(read("src/components/AnonymousBoardPage.tsx")));
});

test("STEP 55 replies/cleanup migration: gated, one-level replies, no identity, server-only queue", () => {
  const sql = read("supabase/migrations/20261125000100_step55_replies_cleanup.sql");
  const code = sql.replace(/--.*$/gm, "");
  assert.match(sql, /operator-approval: CONFIRMED woojin-sim 2026-11-23/);
  assert.ok(!/\b(drop|truncate)\b/i.test(code));
  assert.ok(!/delete from (public|anon_private)\.(posts|comments|profiles)\b/i.test(code));
  const definers = code.match(/security definer/gi) ?? [];
  assert.equal((code.match(/security definer\s+set search_path = ''/gi) ?? []).length, definers.length);
  // replies: same post, parent must be top level, cascade, no comment UPDATE grant opened
  assert.match(code, /v_parent_post <> new\.post_id or v_parent_parent is not null/);
  assert.match(code, /parent_id uuid references public\.comments \(id\) on delete cascade/);
  assert.match(code, /parent_id bigint references anon_private\.comments \(id\) on delete cascade/);
  assert.ok(!/grant\s+update[^;]*public\.comments/i.test(code));
  assert.match(code, /function public\.comment_update[\s\S]*c\.author_id = v_uid/);
  // anonymous reply/parents RPCs only expose comment numbers
  const parents = code.match(/function public\.anon_comment_parents[\s\S]*?\$\$;?\n/)[0];
  assert.match(parents, /returns table \(comment_id bigint, parent_comment_id bigint\)/);
  assert.ok(!/author|user_id|uid\b/.test(parents.replace(/v_uid uuid := anon_private\.require_teacher\(\);/, "")));
  // cleanup queue: RLS, no client privileges, service_role only RPCs, triggers on all delete paths
  assert.match(code, /alter table public\.storage_cleanup_queue enable row level security/);
  assert.match(code, /revoke all on public\.storage_cleanup_queue from public, anon, authenticated/);
  for (const fn of ["storage_cleanup_claim(integer)", "storage_cleanup_finish(bigint[], bigint[])"]) {
    assert.match(code, new RegExp(`revoke all on function public\\.${fn.replace(/[()[\]]/g, "\\$&")} from public, anon, authenticated`), fn);
    assert.match(code, new RegExp(`grant execute on function public\\.${fn.replace(/[()[\]]/g, "\\$&")} to service_role`), fn);
  }
  for (const t of ["after delete on public.comment_images", "after delete on anon_private.comment_images", "after delete on public.posts"]) {
    assert.ok(code.includes(t), t);
  }
  // body image reservation: question/welcome only, image extensions only, own post only
  assert.match(code, /p\.board_type in \('question', 'welcome'\)/);
  assert.match(code, /v_extension not in \('jpg', 'jpeg', 'png', 'webp'\)/);
  assert.match(code, /p\.author_id = v_uid/);
});

test("storage cleanup only processes safe queue items and keeps failures for retry", async () => {
  const removed = [];
  const finished = [];
  const items = [
    { id: 1, bucket: "comment-images", object_path: PATH, is_prefix: false },
    { id: 2, bucket: "post-attachments", object_path: `${U1}/${U2}/`, is_prefix: true },
    { id: 3, bucket: "post-attachments", object_path: "../other/", is_prefix: true },
    { id: 4, bucket: "anon-comment-images", object_path: "a".repeat(32) + ".png", is_prefix: false },
    { id: 5, bucket: "comment-images", object_path: `${U1}/${U2}/${U3}.webp`, is_prefix: false },
  ];
  const admin = {
    rpc: async (name, args) => {
      if (name === "storage_cleanup_claim") return { data: items, error: null };
      finished.push(args);
      return { data: null, error: null };
    },
    storage: {
      from: (bucket) => ({
        list: async (folder) => ({ data: [{ id: "x", name: "a.png" }, { id: null, name: "sub" }], error: null, folder }),
        remove: async (paths) => {
          removed.push([bucket, paths]);
          return { error: paths[0].endsWith(".webp") ? { message: "fail" } : null };
        },
      }),
    },
  };
  const mod = loadModule("src/lib/storageCleanup.ts", {
    "server-only": {},
    "@/lib/supabase/storage-admin": { createStorageAdminClient: () => admin },
  });
  const result = await mod.processStorageCleanup(10);
  assert.deepEqual(plain(result), { done: 3, failed: 2 });
  assert.deepEqual(plain(finished[0]), { p_done: [1, 2, 4], p_failed: [3, 5] });
  assert.deepEqual(plain(removed.find(([bucket]) => bucket === "post-attachments")), ["post-attachments", [`${U1}/${U2}/a.png`]]);
});

test("reply UI: one-level replies, reply button only on top-level comments, owner-only edit", () => {
  const board = read("src/components/BoardPage.tsx");
  assert.match(board, /comment_update/);
  assert.match(board, /\{!comment\.parent_id && \(/);
  assert.match(board, /parent_id: replyTarget\.parent_id \? replyTarget\.parent_id : replyTarget\.id/);
  assert.match(board, /comment\.author_id === userId && \(/);
  const anon = read("src/components/AnonymousBoardPage.tsx");
  assert.match(anon, /ANON_RPC\.createReply/);
  assert.match(anon, /ANON_RPC\.commentParents/);
  assert.match(read("src/lib/anonymousBoard.ts"), /createReply: "anon_create_reply"/);
});

test("body image link failure shows the real DB error and retries with the already uploaded paths", () => {
  const board = read("src/components/BoardPage.tsx");
  assert.match(board, /function describeBodyError[\s\S]*error\.code[\s\S]*error\.message/);
  assert.match(board, /setBodyRetry\(\{ postId: created\.id, doc: body\.doc \}\)/);
  const retry = board.match(/async function retryBodyImages\(\)[\s\S]*?\n  \}\n/)[0];
  assert.match(retry, /\.update\(\{ content_rich: bodyRetry\.doc \}\)/);
  assert.match(retry, /\.eq\("author_id", auth\.user\.id\)/);
  assert.ok(!/uploadPostAttachment|uploadPendingImages/.test(retry), "retry must not re-upload");
});

test("text color: fixed 6-colour palette is kept next to other marks, everything else is dropped", () => {
  assert.deepEqual(plain(rich.TEXT_COLORS.map((c) => c.value)), ["#D94B4B", "#DC8138", "#318663", "#397BC0", "#8065B3", "#777777"]);
  assert.equal(rich.DEFAULT_TEXT_COLOR, "#252525");
  const marks = (list) => plain(rich.sanitizeRichDoc(doc({ type: "paragraph", content: [{ type: "text", text: "색", marks: list }] }))).content[0].content[0].marks;
  assert.deepEqual(marks([{ type: "textColor", attrs: { color: "#d94b4b" } }, { type: "bold" }, { type: "link", attrs: { href: "https://a.kr" } }]), [
    { type: "textColor", attrs: { color: "#D94B4B" } }, { type: "bold" }, { type: "link", attrs: { href: "https://a.kr" } },
  ]);
  for (const bad of ["#252525", "red", "#FF0000", "url(javascript:alert(1))", "#D94B4B;position:fixed", "", null, 5]) {
    assert.equal(marks([{ type: "textColor", attrs: { color: bad } }]), undefined, String(bad));
  }
  assert.equal(marks([{ type: "textColor" }]), undefined);
  assert.deepEqual(marks([{ type: "textColor", attrs: { color: "#318663" } }, { type: "textColor", attrs: { color: "#397BC0" } }]), [{ type: "textColor", attrs: { color: "#318663" } }]);
});

test("text color renders only palette colours as inline style; plain posts stay unstyled", () => {
  const view = loadModule("src/components/RichContentView.tsx", {
    react, "react/jsx-runtime": jsxRuntime,
    "@/components/StoredImage": { default: () => null }, "@/components/VideoEmbed": { default: () => null }, "@/lib/richContent": rich,
  });
  const html = renderToStaticMarkup(react.createElement(view.default, {
    doc: doc({ type: "paragraph", content: [
      { type: "text", text: "빨강", marks: [{ type: "textColor", attrs: { color: "#D94B4B" } }, { type: "bold" }] },
      { type: "text", text: "링크", marks: [{ type: "textColor", attrs: { color: "#397BC0" } }, { type: "link", attrs: { href: "https://a.kr" } }] },
      { type: "text", text: "해킹", marks: [{ type: "textColor", attrs: { color: "red;background:url(x)" } }] },
      { type: "text", text: "일반" },
    ] }),
  }));
  assert.match(html, /<span style="color:#D94B4B"><strong>빨강<\/strong><\/span>/);
  assert.match(html, /<a [^>]*style="color:#397BC0"/);
  assert.equal((html.match(/style=/g) ?? []).length, 3);
  assert.ok(!html.includes("url(") && !html.includes("background"));
});

test("text color: DB rich validation uses the same palette; STEP 54 SQL is untouched and migration stays unapproved", () => {
  const sql = read("supabase/migrations/20261125000200_step55_text_color.sql");
  assert.match(sql, /operator-approval: NOT_CONFIRMED/);
  assert.ok(!read("supabase/migrations/20261125000000_step55_media.sql").includes("textColor"));
  const dbColors = sql.match(/mt = 'textColor'[\s\S]*?not in \(([^)]*)\)/)[1].match(/#[0-9A-Fa-f]{6}/g);
  assert.deepEqual(dbColors, plain(rich.TEXT_COLORS.map((c) => c.value)));
  assert.ok(!read("supabase/migrations/20261124000000_step54_rich_content.sql").includes("textColor"));
});

test("editor toolbar: icon buttons with Korean labels, heading and colour dropdowns, quote kept, no stock Color/TextStyle extension", () => {
  const editor = read("src/components/RichTextEditor.tsx");
  assert.match(editor, /from "lucide-react"/);
  for (const label of ["굵게", "기울임", "밑줄", "취소선", "글머리표 목록", "번호 목록", "인용문", "링크", "실행 취소", "다시 실행", "본문에 이미지 넣기", "동영상 넣기"]) {
    assert.ok(editor.includes(`label: "${label}`) || editor.includes(`aria-label="${label}`), label);
  }
  assert.match(editor, /aria-label="제목"[\s\S]*aria-haspopup="menu"/);
  assert.match(editor, /aria-label="글자색"[\s\S]*aria-haspopup="menu"/);
  assert.match(editor, /Quote/);
  assert.ok(!/text: "(B|I|U|H2|H3)"/.test(editor));
  assert.match(editor, /h-11 min-w-11/);
  assert.match(editor, /flex flex-wrap/);
  assert.match(editor, /RichTextColor/);
  assert.doesNotMatch(editor, /extension-(color|text-style)/);
  for (const value of ["setParagraph", "level: 2", "level: 3", 'unsetMark("textColor")', 'setMark("textColor"']) assert.ok(editor.includes(value), value);
});
