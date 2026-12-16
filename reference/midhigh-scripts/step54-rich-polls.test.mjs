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
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const rich = loadModule("src/lib/richContent.ts");
const polls = loadModule("src/lib/polls.ts");
const view = loadModule("src/components/RichContentView.tsx", {
  react,
  "react/jsx-runtime": jsxRuntime,
  "@/components/StoredImage": { default: () => null },
  "@/components/VideoEmbed": { default: () => null },
  "@/lib/richContent": rich,
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const text = (value, marks) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: "paragraph", content });
const doc = (...content) => ({ type: "doc", content });

// --- 리치 텍스트 허용 목록 ------------------------------------------------------------
test("sanitizeRichDoc keeps only the allowed nodes, marks and link schemes", () => {
  const dirty = doc(
    { type: "heading", attrs: { level: 1, style: "x" }, content: [text("제목")] },
    para(
      text("굵게", [{ type: "bold" }, { type: "highlight" }, { type: "textStyle", attrs: { color: "red" } }]),
      text("링크", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
      text("정상", [{ type: "link", attrs: { href: "https://example.com/a?b=1", onclick: "x()" } }]),
      { type: "image", attrs: { src: "https://x/y.png" } }
    ),
    { type: "script", content: [text("alert(1)")] },
    { type: "codeBlock", content: [text("code")] },
    { type: "bulletList", content: [{ type: "listItem", content: [para(text("항목"))] }, para(text("목록 밖"))] }
  );
  const clean = plain(rich.sanitizeRichDoc(dirty));
  assert.deepEqual(clean.content[0], { type: "heading", attrs: { level: 2 }, content: [text("제목")] });
  assert.deepEqual(clean.content[1].content[0], text("굵게", [{ type: "bold" }]));
  assert.deepEqual(clean.content[1].content[1], text("링크"));
  assert.deepEqual(clean.content[1].content[2], text("정상", [{ type: "link", attrs: { href: "https://example.com/a?b=1" } }]));
  assert.equal(clean.content[1].content.length, 3);
  assert.deepEqual(clean.content.map((node) => node.type), ["heading", "paragraph", "bulletList"]);
  assert.equal(clean.content[2].content.length, 1);
  assert.ok(!JSON.stringify(clean).match(/script|image|codeBlock|onclick|javascript/));
});

test("sanitizeRichDoc rejects malformed or over-limit documents instead of truncating", () => {
  assert.equal(rich.sanitizeRichDoc(null), null);
  assert.equal(rich.sanitizeRichDoc({ type: "paragraph" }), null);
  assert.equal(rich.sanitizeRichDoc(doc()), null);
  assert.equal(rich.sanitizeRichDoc(doc({ type: "script" })), null);
  assert.equal(rich.sanitizeRichDoc(doc(para(text("a".repeat(20001))))), null);
  assert.ok(rich.sanitizeRichDoc(doc(para(text("a".repeat(20000))))));
  let nested = para(text("깊음"));
  for (let i = 0; i < 25; i += 1) nested = { type: "blockquote", content: [nested] };
  assert.equal(rich.sanitizeRichDoc(doc(nested)), null);
  const many = doc(...Array.from({ length: 5001 }, () => ({ type: "paragraph" })));
  assert.equal(rich.sanitizeRichDoc(many), null);
});

test("richDocToText derives the plain content stored for lists, search and feeds", () => {
  const value = doc(
    { type: "heading", attrs: { level: 2 }, content: [text("제목")] },
    para(text("첫 줄"), { type: "hardBreak" }, text("둘째 줄", [{ type: "bold" }])),
    { type: "bulletList", content: [{ type: "listItem", content: [para(text("가"))] }, { type: "listItem", content: [para(text("나"))] }] },
    { type: "orderedList", content: [{ type: "listItem", content: [para(text("하나"))] }] },
    { type: "blockquote", content: [para(text("인용"))] }
  );
  assert.equal(rich.richDocToText(rich.sanitizeRichDoc(value)), "제목\n첫 줄\n둘째 줄\n- 가\n- 나\n1. 하나\n> 인용");
  assert.equal(rich.richDocIsEmpty(doc({ type: "paragraph" })), true);
  assert.equal(rich.richDocIsEmpty(doc(para(text("내용")))), false);
});

test("plainTextToRichDoc keeps legacy text and blank lines", () => {
  const value = rich.plainTextToRichDoc("첫째\r\n\r\n셋째 <b>태그</b>");
  assert.deepEqual(plain(value).content.map((node) => node.content?.[0]?.text ?? ""), ["첫째", "", "셋째 <b>태그</b>"]);
  assert.equal(rich.richDocToText(value), "첫째\n\n셋째 <b>태그</b>");
});

test("RichContentView renders React nodes only and never raw HTML", () => {
  const html = renderToStaticMarkup(
    view.default({
      doc: doc(
        para(text("<img src=x onerror=alert(1)>", [{ type: "italic" }])),
        para(text("안전", [{ type: "link", attrs: { href: "https://example.com" } }]), text("위험", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])),
        { type: "script", content: [text("alert(1)")] }
      ),
    })
  );
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("<img") && !html.includes("<script") && !html.includes("javascript:"));
  assert.ok(html.includes('href="https://example.com"') && html.includes("noopener noreferrer"));
  assert.equal(view.default({ doc: { type: "bad" } }), null);
  assert.ok(!read("src/components/RichContentView.tsx").includes("dangerouslySetInnerHTML"));
});

// --- 투표 정책·검증 -------------------------------------------------------------------
test("polls are allowed on every board except welcome and oneline", () => {
  for (const board of ["free", "question", "anonymous", "future-board"]) assert.equal(polls.pollsAllowedForBoard(board), true, board);
  for (const board of ["welcome", "oneline", ""]) assert.equal(polls.pollsAllowedForBoard(board), false, board);
});

test("validatePollDraft enforces 2-10 options, uniqueness and an end date window", () => {
  const now = Date.parse("2026-11-24T00:00:00Z");
  const local = (ms) => {
    const d = new Date(now + ms);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const draft = (patch) => ({ enabled: true, multiple: false, options: ["가", "나"], endsAt: local(3_600_000), ...patch });
  assert.deepEqual(plain(polls.validatePollDraft({ ...draft(), enabled: false }, now)), { value: null, error: null });
  assert.ok(polls.validatePollDraft(draft({ options: ["가", " "] }), now).error);
  assert.ok(polls.validatePollDraft(draft({ options: Array.from({ length: 11 }, (_, i) => `선택${i}`) }), now).error);
  assert.ok(polls.validatePollDraft(draft({ options: ["가", " 가 "] }), now).error);
  assert.ok(polls.validatePollDraft(draft({ options: ["가", "나".repeat(101)] }), now).error);
  assert.ok(polls.validatePollDraft(draft({ endsAt: "" }), now).error);
  assert.ok(polls.validatePollDraft(draft({ endsAt: local(60_000) }), now).error);
  assert.ok(polls.validatePollDraft(draft({ endsAt: local(31 * 86_400_000) }), now).error);
  const ok = polls.validatePollDraft(draft({ multiple: true, options: Array.from({ length: 10 }, (_, i) => `선택${i}`) }), now);
  assert.equal(ok.error, null);
  assert.equal(ok.value.multiple, true);
  assert.equal(ok.value.options.length, 10);
});

test("poll results: percent, view parsing and vote eligibility", () => {
  assert.equal(polls.pollPercent(1, 3), 33.3);
  assert.equal(polls.pollPercent(0, 0), 0);
  assert.equal(polls.pollPercent(5, 3), 100);
  const raw = {
    multiple: false,
    ends_at: "2026-12-01T00:00:00Z",
    closed: false,
    total_voters: 2,
    options: [{ id: 1, label: "가", votes: 1, user_id: "leak" }, { id: 2, label: "나", votes: 1 }],
    my_option_ids: [],
    voter_ids: ["leak"],
  };
  const parsed = polls.parsePollView(raw);
  assert.ok(!JSON.stringify(parsed).includes("leak"));
  assert.equal(polls.parsePollView({ ...raw, options: [{ id: "x" }] }), null);
  assert.equal(polls.parsePollView(null), null);
  assert.equal(polls.pollCanVote(parsed, Date.parse("2026-11-30T00:00:00Z")), true);
  assert.equal(polls.pollCanVote(parsed, Date.parse("2026-12-02T00:00:00Z")), false);
  assert.equal(polls.pollCanVote({ ...parsed, my_option_ids: [1] }, Date.parse("2026-11-30T00:00:00Z")), false);
  assert.equal(polls.pollCanVote({ ...parsed, closed: true }, Date.parse("2026-11-30T00:00:00Z")), false);
  assert.equal(polls.pollErrorMessage({ message: "anon_poll_already_voted" }), "이미 투표했습니다.");
});

// --- 마이그레이션(정적) ---------------------------------------------------------------
const richSql = read("supabase/migrations/20261124000000_step54_rich_content.sql");
const pollSql = read("supabase/migrations/20261124000100_step54_post_polls.sql");
const anonSql = read("supabase/migrations/20261124000200_step54_anon_polls.sql");
const code = (sql) => sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");

test("STEP 54 migrations carry the operator approval and never touch existing rows", () => {
  for (const sql of [richSql, pollSql, anonSql]) {
    assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-11-23$/m);
    assert.match(sql, /^-- rollback: \S/m);
    assert.doesNotMatch(code(sql), /^\s*(update|delete\s+from|truncate)\b/im);
    assert.doesNotMatch(code(sql), /\bcreate\s+policy\b|\balter\s+policy\b/i);
  }
  assert.match(read("supabase/migrations/20261123000000_step53_baseline_noop.sql"), /^-- operator-approval: CONFIRMED /m);
});

test("rich content migration adds one nullable column and a validating trigger", () => {
  assert.match(code(richSql), /alter table public\.posts add column content_rich jsonb;/);
  assert.equal((code(richSql).match(/alter table/gi) ?? []).length, 1);
  assert.match(code(richSql), /create trigger midhigh_zz_posts_rich_guard\s+before insert or update of content, content_rich/);
  assert.match(code(richSql), /new\.content := derived;/);
  assert.match(code(richSql), /midhigh_posts_rich_guard\(\)\s+returns trigger\s+language plpgsql\s+security definer\s+set search_path = ''/);
  assert.match(code(richSql), /grant (select|insert|update) \(content_rich\) on public\.posts to authenticated;/);
  assert.doesNotMatch(code(richSql), /'image'|"image"/);
  for (const level of ["'2'", "'3'"]) assert.ok(richSql.includes(level));
});

test("poll tables are RLS-locked and only reachable through approved-teacher RPCs", () => {
  for (const [sql, tables, schema] of [
    [pollSql, ["post_polls", "post_poll_options", "post_poll_ballots", "post_poll_votes"], "public"],
    [anonSql, ["post_polls", "post_poll_options", "post_poll_ballots", "post_poll_votes"], "anon_private"],
  ]) {
    for (const table of tables) {
      assert.match(code(sql), new RegExp(`alter table ${schema}\\.${table}\\s+enable row level security;`), `${schema}.${table} RLS`);
      assert.match(code(sql), new RegExp(`revoke all on ${schema}\\.${table}\\s+from public, anon, authenticated;`), `${schema}.${table} revoke`);
    }
    assert.doesNotMatch(code(sql), /grant\s+(select|insert|update|delete|all)\b[^;]*\bon\s+(table\s+)?(public|anon_private)\.post_poll/i);
    for (const match of code(sql).matchAll(/create function [\s\S]*?\n\$\$;/g)) {
      assert.match(match[0], /security definer\s+set search_path = ''/);
    }
    assert.match(code(sql), /grant execute on function [^;]+ to authenticated;/);
    assert.doesNotMatch(code(sql), /\bto (anon|public)\b/);
    assert.match(code(sql), /for share/);
    assert.match(code(sql), /where exclusive;/);
    assert.match(code(sql), /primary key \(post_id, (user_id|voter_id)\)/);
  }
  assert.match(code(pollSql), /v_uid\s+uuid := auth\.uid\(\)/);
  assert.match(code(pollSql), /verification_status = 'approved'/);
  assert.match(code(pollSql), /board_type (not )?in \('welcome', 'oneline'\)/);
  assert.match(code(anonSql), /anon_private\.require_teacher\(\)/);
});

test("poll migrations do not leak voters, authors or activity", () => {
  assert.doesNotMatch(code(pollSql), /anon_private/);
  for (const sql of [pollSql, anonSql]) {
    assert.doesNotMatch(code(sql), /create trigger|notifications|create (or replace )?view|realtime|supabase_realtime/i);
    // 반환 JSON 에는 집계와 본인 선택만 들어간다.
    const getFn = /create function public\.(anon_)?poll_get[\s\S]*?\n\$\$;/.exec(code(sql))[0];
    assert.doesNotMatch(getFn, /'(user_id|voter_id|author_id|voters)'/);
  }
  const anonCreate = /create function public\.anon_poll_create[\s\S]*?\n\$\$;/.exec(code(anonSql))[0];
  assert.match(anonCreate, /post_authors/);
  assert.match(anonCreate, /interval '1 hour'/);
});

// --- 화면 연결(정적) ------------------------------------------------------------------
test("board and anonymous pages wire the editor and polls without widening exposure", () => {
  const board = read("src/components/BoardPage.tsx");
  assert.match(board, /pollsAllowedForBoard\(config\.boardType\)/);
  assert.match(board, /<RichTextEditor/);
  assert.match(board, /content_rich: newDoc/);
  assert.match(board, /content_rich: nextDoc/);
  assert.match(board, /<PollPanel\s+key=\{[^}]+\}\s+kind="public"/);
  assert.doesNotMatch(board, /dangerouslySetInnerHTML/);
  const anon = read("src/components/AnonymousBoardPage.tsx");
  assert.match(anon, /<PollPanel\s+key=\{[^}]+\}\s+kind="anonymous"/);
  assert.match(anon, /createPollForPost\(supabase, "anonymous"/);
  assert.doesNotMatch(anon, /RichTextEditor|content_rich/);
  const panel = read("src/components/PollPanel.tsx");
  assert.match(panel, /"anon_poll_get" : "poll_get"/);
  assert.match(panel, /"anon_poll_vote" : "poll_vote"/);
  const editor = read("src/components/RichTextEditor.tsx");
  assert.match(editor, /levels: \[2, 3\]/);
  assert.match(editor, /codeBlock: false/);
  assert.match(editor, /isAllowedUri: \(url\) => isSafeLinkHref\(url\)/);
  // STEP 55: 이미지는 Tiptap 기본 Image 가 아니라 내부 경로만 허용하는 자체 노드(RichImage)만 쓴다.
  assert.doesNotMatch(editor, /extension-image|\bImage\.configure/);
});
