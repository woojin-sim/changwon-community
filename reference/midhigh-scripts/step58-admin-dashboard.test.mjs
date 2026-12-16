import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, URL }, { filename: path });
  return exports;
}

const lib = loadModule("src/lib/adminDashboard.ts");
const sql = read("supabase/migrations/20261203000000_step58_admin_dashboard.sql");

function functionBody(name) {
  const start = sql.search(new RegExp(`create (or replace )?function public\\.${name}\\(`));
  assert.ok(start >= 0, `${name} 정의 없음`);
  const next = sql.slice(start + 10).search(/^(create|alter|revoke|grant|drop) /m);
  return sql.slice(start, next < 0 ? sql.length : start + 10 + next);
}

const FUNCTIONS = ["admin_dashboard_summary", "admin_dashboard_priority", "admin_dashboard_stats"];

test("신규 마이그레이션은 NOT_CONFIRMED 이며 rollback 헤더가 있다", () => {
  assert.match(sql, /^-- operator-approval: (NOT_CONFIRMED|CONFIRMED woojin-sim 2026-12-02)$/m);
  assert.match(sql, /^-- rollback: .+/m);
});

test("집계 함수는 security definer·search_path 고정·관리자 검사를 갖는다", () => {
  for (const name of FUNCTIONS) {
    const body = functionBody(name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
    assert.match(body, /stable/, name);
    assert.match(body, /from public\.midhigh_admins a where a\.user_id = v_uid/, name);
    assert.match(body, /auth\.uid\(\)/, name);
  }
});

test("anon·public 에는 실행 권한이 없고 authenticated 에만 부여한다", () => {
  assert.doesNotMatch(sql, /grant [^;]*\bto (anon|public)\b/i);
  assert.match(sql, /revoke all on function public\.admin_dashboard_summary\(\) from public, anon, authenticated/);
  assert.match(sql, /revoke all on function public\.admin_dashboard_priority\(integer\) from public, anon, authenticated/);
  assert.match(sql, /revoke all on function public\.admin_dashboard_stats\(text, integer\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.admin_dashboard_summary\(\) to authenticated/);
  assert.match(sql, /grant execute on function public\.admin_dashboard_priority\(integer\) to authenticated/);
  assert.match(sql, /grant execute on function public\.admin_dashboard_stats\(text, integer\) to authenticated/);
});

test("응답에 신고자·작성자·신청자·본문 정보를 담지 않는다", () => {
  const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  for (const column of ["reporter_id", "target_author", "author_id", "nickname", "snapshot", "excerpt", "storage_path", "user_id,", "reviewed_by"]) {
    assert.ok(!code.includes(column), `${column} 이(가) 집계 SQL 에 있음`);
  }
  assert.doesNotMatch(code, /'user_id'/);
});

test("익명 테이블은 시각 열만 읽고 작성자 매핑 테이블은 읽지 않는다", () => {
  const stats = functionBody("admin_dashboard_stats");
  assert.match(stats, /anon_private\.posts x where x\.created_at >= v_from/);
  assert.match(stats, /anon_private\.comments x where x\.created_at >= v_from/);
  assert.equal((sql.match(/anon_private\./g) ?? []).length, 2);
  assert.doesNotMatch(sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n"), /post_authors|comment_authors|author_map/);
});

test("통계는 단위·기간 상한을 서버에서 검증한다", () => {
  const stats = functionBody("admin_dashboard_stats");
  assert.match(stats, /p_unit not in \('day', 'week', 'month'\)/);
  assert.match(stats, /when 'day' then 60 when 'week' then 26 else 24/);
  assert.match(stats, /errcode = '22023'/);
  assert.match(stats, /Asia\/Seoul/);
  const priority = functionBody("admin_dashboard_priority");
  assert.match(priority, /least\(greatest\(coalesce\(p_limit, 20\), 1\), 50\)/);
});

test("자동 제재·삭제 쓰기 문이 없다(읽기 전용)", () => {
  const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(code, /\b(insert into|update public|delete from|truncate|drop table|alter table)\b/i);
});

test("파서는 비정상 값을 0 이 아니라 null 로 둔다", () => {
  assert.equal(lib.num(undefined), null);
  assert.equal(lib.num("3"), null);
  assert.equal(lib.num(-1), null);
  assert.equal(lib.num(0), 0);
  assert.equal(lib.parseDashboardSummary(null), null);
  const summary = lib.parseDashboardSummary({ verifications: { pending: 2 }, reports: {}, cleanup: { general: { pending: 1 }, teacher: null } });
  assert.equal(summary.verifications.pending, 2);
  assert.equal(summary.reports.pending, null);
  assert.equal(summary.cleanup.teacherPending, null);
});

test("요약 카드는 값이 없으면 null(미집계)로 남고 기존 관리자 페이지로 연결한다", () => {
  const empty = lib.buildSummaryCards(null);
  assert.equal(empty.length, 6);
  assert.ok(empty.every((card) => card.value === null));
  const links = Object.fromEntries(empty.map((card) => [card.key, card.href]));
  assert.equal(links.verifications, "/admin/verifications");
  assert.equal(links["reports-pending"], "/admin/reports");
  assert.equal(links["reports-reviewing"], "/admin/reports");
  assert.equal(links.appeals, "/admin/appeals");
  const partial = lib.buildSummaryCards(lib.parseDashboardSummary({ cleanup: { general: { pending: 4, retried: 1, stuck: 0 }, teacher: null } }));
  const cleanup = partial.find((card) => card.key === "cleanup");
  assert.equal(cleanup.value, 4);
  assert.match(cleanup.note, /일부 미집계/);
});

test("우선순위 파서는 형식이 틀린 행을 버린다", () => {
  const items = lib.parsePriorityItems([
    { kind: "report", ref: "1", reason: "privacy", status: "pending", risk: "high", stale: false, created_at: "2026-12-01T00:00:00Z", priority: 1 },
    { kind: "other", ref: "2", status: "pending", created_at: "2026-12-01T00:00:00Z", priority: 1 },
    { kind: "appeal", ref: "3", status: "open", created_at: "2026-12-01T00:00:00Z", priority: 9 },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].risk, "high");
  assert.equal(lib.parsePriorityItems("x").length, 0);
});

test("통계 파서는 숫자가 빠진 행이 있으면 전체를 거부한다", () => {
  const row = Object.fromEntries(lib.STATS_KEYS.map((key) => [key, 1]));
  assert.equal(lib.parseStats({ rows: [{ bucket: "2026-12-01", ...row }] }).length, 1);
  assert.equal(lib.parseStats({ rows: [{ bucket: "2026-12-01", ...row, posts: null }] }), null);
  assert.equal(lib.parseStats({}), null);
});

test("화면·내비게이션이 /admin 과 기존 관리자 페이지를 연결한다", () => {
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /AdminNav/);
  assert.match(page, /midhigh_admins/);
  assert.doesNotMatch(page, /setInterval|\.channel\(|realtime/i);
  const nav = read("src/components/AdminNav.tsx");
  for (const href of ["/admin\"", "/admin/verifications", "/admin/identity-checks", "/admin/documents", "/admin/reports", "/admin/appeals"]) {
    assert.ok(nav.includes(href), href);
  }
  for (const path of ["verifications", "identity-checks", "documents", "reports", "appeals"]) {
    assert.match(read(`src/app/admin/${path}/page.tsx`), /<AdminNav \/>/, path);
  }
  assert.match(read("src/components/HeaderProfileMenu.tsx"), /href="\/admin"/);
});

test("관리자 센터: /admin 이 실제 존재하는 관리자 화면만 영역별로 연결하고 서버 권한 검사·URL 은 그대로다", () => {
  const center = read("src/lib/adminCenter.ts");
  const hrefs = [...center.matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs.sort(), ["/admin/ads", "/admin/appeals", "/admin/documents", "/admin/honors", "/admin/identity-checks", "/admin/inquiries", "/admin/notices", "/admin/reports", "/admin/verifications"]);
  for (const href of hrefs) assert.ok(existsSync(new URL(`../src/app${href}/page.tsx`, import.meta.url)), href);
  for (const title of ["회원 관리", "신고·제재", "콘텐츠·소통", "광고·홍보"]) assert.ok(center.includes(`title: "${title}"`), title);
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /ADMIN_CENTER_AREAS\.map/);
  assert.match(page, /관리자 센터/);
  assert.match(page, /\.from\("midhigh_admins"\)/);
  assert.match(read("src/components/AdminNav.tsx"), /label: "관리자 센터"/);
});
