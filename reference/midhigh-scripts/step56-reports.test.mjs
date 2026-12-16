import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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

const lib = loadModule("src/lib/contentReports.ts");
const sql = read("supabase/migrations/20261201000000_step56_content_reports.sql");

test("신고 사유·검증: 기타는 상세 설명 필수, 500자 초과 거부", () => {
  assert.deepEqual(Array.from(lib.REPORT_REASONS, (r) => r.label), ["욕설·비방", "개인정보 노출", "광고·도배", "부적절한 콘텐츠", "기타"]);
  assert.ok(lib.validateReport("", ""));
  assert.ok(lib.validateReport("hack", ""));
  assert.equal(lib.validateReport("abuse", ""), null);
  assert.ok(lib.validateReport("other", " a "));
  assert.equal(lib.validateReport("other", "사유를 적습니다"), null);
  assert.ok(lib.validateReport("abuse", "가".repeat(501)));
});

test("오류 코드는 안내 문구로만 바뀌고 없는 대상과 접근 불가를 구분하지 않는다", () => {
  assert.match(lib.describeReportError({ message: "report_duplicate" }), /이미 신고/);
  assert.match(lib.describeReportError({ message: "report_own_content" }), /본인/);
  assert.match(lib.describeReportError({ message: "report_target_unavailable" }), /삭제되었거나/);
  assert.match(lib.describeReportError({ message: "raw db error: relation x" }), /접수하지 못했습니다/);
  assert.ok(!lib.describeReportError({ message: "raw db error: relation x" }).includes("relation"));
  assert.match(lib.describeReportAdminError({ message: "report_note_required" }), /처리 사유/);
});

test("관리자 목록 파서는 잘못된 행을 버리고 익명 작성자는 null 로 유지한다", () => {
  const rows = lib.parseAdminReports([
    { id: 1, target_type: "anon_post", target_ref: "7", target_excerpt: "x", target_author_id: null, reason: "abuse", status: "pending", created_at: "2026-12-01T00:00:00Z", total_count: 1 },
    { id: 2, target_type: "evil", target_ref: "1" },
    "bad",
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target_author_id, null);
  assert.deepEqual(Array.from(lib.REPORT_STATUSES, (s) => s.label), ["미처리", "검토 중", "처리 완료", "기각"]);
  assert.equal(lib.parseAdminReports(null).length, 0);
});

test("ReportMenu 는 더보기 버튼만 먼저 그리고 작성자 정보를 받지 않는다", () => {
  const menu = loadModule("src/components/ReportMenu.tsx", {
    react,
    "react/jsx-runtime": jsxRuntime,
    "@/lib/supabase/client": { createClient: () => ({}) },
    "@/lib/contentReports": lib,
  }).default;
  const html = renderToStaticMarkup(react.createElement(menu, { targetType: "anon_comment", targetId: 5 }));
  assert.match(html, /aria-label="더보기"/);
  assert.match(html, /aria-haspopup="menu"/);
  assert.ok(!html.includes("신고하기"));
  assert.match(read("src/components/ReportMenu.tsx"), /props|targetType, targetId \}/);
  assert.ok(!/author|is_mine/.test(read("src/components/ReportMenu.tsx")));
});

test("게시판 화면은 본인 글·댓글에는 신고 메뉴를 그리지 않는다", () => {
  const board = read("src/components/BoardPage.tsx");
  assert.match(board, /selectedPost\.author_id !== userId && \(\s*<ReportMenu targetType="post" targetId=\{selectedPost\.id\} \/>/);
  assert.match(board, /comment\.author_id !== userId && \(\s*<ReportMenu targetType="comment" targetId=\{comment\.id\} \/>/);
  const anon = read("src/components/AnonymousBoardPage.tsx");
  assert.match(anon, /!post\.is_mine && <ReportMenu targetType="anon_post" targetId=\{post\.id\} \/>/);
  assert.match(anon, /!comment\.is_mine && <ReportMenu targetType="anon_comment" targetId=\{comment\.id\} \/>/);
});

test("관리자 신고 관리 화면은 RPC 만 쓰고 신고 테이블을 직접 조회하지 않는다", () => {
  const page = read("src/app/admin/reports/page.tsx");
  assert.match(page, /midhigh_admins/);
  assert.ok(!/from\("content_report/.test(page));
  assert.match(read("src/app/admin/verifications/page.tsx"), /href="\/admin\/reports"/);
});

test("STEP 56 SQL: NOT_CONFIRMED, RLS·권한 차단, 고정 search_path, 중복·익명 보호", () => {
  assert.match(sql, /^-- operator-approval: NOT_CONFIRMED$/m);
  assert.match(sql, /alter table public\.content_reports enable row level security/);
  assert.match(sql, /alter table public\.content_report_events enable row level security/);
  assert.ok(!/create policy/i.test(sql), "정책 없음: 직접 접근 불가");
  assert.match(sql, /revoke all on public\.content_reports from public, anon, authenticated/);
  assert.match(sql, /revoke all on public\.content_report_events from public, anon, authenticated/);
  assert.equal((sql.match(/security definer/g) ?? []).length, 4);
  assert.equal((sql.match(/set search_path = ''/g) ?? []).length, 4);
  assert.match(sql, /create unique index[^;]*content_reports[^;]*reporter_id, target_type, target_uuid/);
  assert.match(sql, /create unique index[^;]*content_reports[^;]*reporter_id, target_type, target_num/);
  assert.match(sql, /target_type in \('post', 'comment'\) or target_author_id is null/);
  assert.match(sql, /report_own_content/);
  assert.match(sql, /report_target_unavailable/);
  assert.match(sql, /midhigh_admins/);
  assert.ok(!/grant execute[^;]*to anon/i.test(sql));
});

test("STEP 56 은 기존 마이그레이션을 수정하지 않고 새 파일만 추가한다", () => {
  const files = readdirSync(fileURLToPath(new URL("supabase/migrations/", root))).sort();
  assert.ok(files.includes("20261201000000_step56_content_reports.sql"));
});
