import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
  vm.runInNewContext(compiled, { exports, URL, Date, Set, Number }, { filename: path });
  return exports;
}

const dash = loadModule("src/lib/adminDashboard.ts");
const work = loadModule("src/lib/adminWorkQueue.ts");

const summaryData = {
  generated_at: "2026-12-04T00:00:00Z",
  verifications: { pending: 3, oldest_pending_at: "2026-12-01T00:00:00Z", stale_pending: 1 },
  reports: { pending: 2, reviewing: 4, oldest_pending_at: "2026-12-02T00:00:00Z", privacy_open: 1, stale_open: 2 },
  appeals: { open: 0, oldest_open_at: null, stale_open: 0 },
};
const opsData = { inquiries: { open: 5, in_progress: 2, stale_open: 3, oldest_open_at: "2026-12-03T00:00:00Z" } };
const NOW = Date.parse("2026-12-04T00:00:00Z");

test("기존 집계 값과 처리할 업무가 일치한다(5개 업무, 실제 관리자 경로)", () => {
  const summary = dash.parseDashboardSummary(summaryData);
  const ops = dash.parseOpsOverview(opsData);
  const tasks = work.buildWorkTasks(summary, ops, { unchecked: 2, oldestAt: "2026-12-02T12:00:00Z" });
  assert.deepEqual(Array.from(tasks.map((t) => [t.key, t.href, t.pending])), [
    ["verifications", "/admin/verifications", 3],
    ["identity", "/admin/identity-checks", 2],
    ["reports", "/admin/reports", 2],
    ["appeals", "/admin/appeals", 0],
    ["inquiries", "/admin/inquiries", 5],
  ]);
  const cards = dash.buildSummaryCards(summary);
  assert.equal(cards.find((c) => c.key === "verifications").value, tasks[0].pending);
  assert.equal(cards.find((c) => c.key === "reports-pending").value, tasks[2].pending);
  assert.equal(cards.find((c) => c.key === "appeals").value, tasks[3].pending);
  assert.equal(dash.buildOpsCards(ops).find((c) => c.key === "inquiries-open").value, tasks[4].pending);
  assert.equal(tasks[2].note, "검토 중 4건 · 개인정보 신고 1건 (사유 분류 기준)");
  for (const task of tasks) assert.ok(existsSync(new URL(`../src/app${task.href}/page.tsx`, import.meta.url)), task.href);
  // 같은 건이 두 번 보이지 않도록, 업무가 다루는 기존 카드는 제외 대상이다.
  for (const key of ["verifications", "reports-pending", "reports-reviewing", "appeals", "inquiries-open"]) assert.ok(work.WORK_TASK_CARD_KEYS.includes(key), key);
});

test("0건·여러 건·조회 실패를 구분한다", () => {
  const summary = dash.parseDashboardSummary(summaryData);
  const ops = dash.parseOpsOverview(opsData);
  const [verif, , , appeals, inquiries] = work.buildWorkTasks(summary, ops, null);
  assert.deepEqual({ ...work.describeWorkTask(appeals, NOW) }, { state: "clear", countText: "0건 · 처리 완료", waitText: "", overdueText: "" });
  const many = work.describeWorkTask(verif, NOW);
  assert.equal(many.state, "pending");
  assert.equal(many.countText, "3건");
  assert.equal(many.waitText, "가장 오래된 건 3일 대기");
  assert.equal(many.overdueText, "오래 대기 1건 (참고 기준)");
  assert.equal(work.describeWorkTask(inquiries, NOW).waitText, "가장 오래된 건 1일 대기");
  // 집계 실패(null)는 0 이 아니라 조회 실패
  const failed = work.buildWorkTasks(null, null, null);
  for (const task of failed) {
    assert.equal(task.pending, null, task.key);
    assert.equal(work.describeWorkTask(task, NOW).state, "failed", task.key);
  }
  // 문의만 실패해도 나머지는 정상
  const partial = work.buildWorkTasks(summary, null, null);
  assert.equal(partial[0].pending, 3);
  assert.equal(partial[4].pending, null);
  assert.equal(work.elapsedText("2026-12-03T23:30:00Z", NOW), "30분");
  assert.equal(work.elapsedText("2026-12-03T10:00:00Z", NOW), "14시간");
});

test("신원 확인 미처리는 대기 신청 중 확인 기록이 없는 건만 세고, 한도 초과·실패 시 단정하지 않는다", () => {
  const rows = [
    { id: "a", created_at: "2026-12-01T00:00:00Z" },
    { id: "b", created_at: "2026-12-02T00:00:00Z" },
    { id: "c", created_at: "2026-12-03T00:00:00Z" },
  ];
  assert.deepEqual({ ...work.summarizeIdentityBacklog(rows, new Set(["a"])) }, { unchecked: 2, oldestAt: "2026-12-02T00:00:00Z" });
  assert.deepEqual({ ...work.summarizeIdentityBacklog(rows, new Set(["a", "b", "c"])) }, { unchecked: 0, oldestAt: null });
  assert.deepEqual({ ...work.summarizeIdentityBacklog([], new Set()) }, { unchecked: 0, oldestAt: null });
  assert.equal(work.summarizeIdentityBacklog(rows, new Set(), 3).unchecked, null);
  assert.equal(work.buildWorkTasks(null, null, null)[1].pending, null);
});

test("우선 확인은 중복을 제거하고 우선순위 → 오래된 순으로 정렬한다", () => {
  const item = (kind, ref, priority, createdAt) => ({ kind, ref, reason: null, status: "pending", risk: null, stale: priority === 2, createdAt, priority });
  const merged = work.mergePriorityItems(
    [item("report", "1", 3, "2026-12-03T00:00:00Z"), item("verification", "9", 2, "2026-11-20T00:00:00Z"), item("report", "1", 3, "2026-12-03T00:00:00Z")],
    [item("inquiry", "5", 2, "2026-11-01T00:00:00Z"), item("report", "7", 1, "2026-12-03T23:00:00Z")]
  );
  assert.deepEqual(Array.from(merged.map((m) => `${m.kind}:${m.ref}`)), ["report:7", "inquiry:5", "verification:9", "report:1"]);
});

test("화면·RPC: 새 SQL 없이 기존 RPC 를 쓰고 관리자 확인·개인정보 비노출·자동 처리 없음", () => {
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /buildWorkTasks\(summary, ops, identity\)/);
  assert.match(page, /mergePriorityItems\(priority, ops\?\.priority \?\? \[\]\)/);
  assert.match(page, /\.from\("midhigh_admins"\)/);
  assert.match(page, /\.select\("id, created_at"\)/);
  assert.match(page, /\.select\("request_id"\)\.in\("request_id", ids\)/);
  assert.doesNotMatch(page, /nickname|setInterval|\.channel\(|realtime/i);
  assert.match(page, /실제 0건이 아니라 조회에 실패/);
  const lib = read("src/lib/adminWorkQueue.ts");
  assert.doesNotMatch(lib, /\.rpc\(|createClient|auto|자동 (승인|제재|삭제|답변)/);
  // STEP 60-2 는 신규 마이그레이션을 만들지 않는다(최신은 STEP 59 의 20261207).
  const latest = readdirSync(fileURLToPath(new URL("supabase/migrations/", root))).filter((f) => f.endsWith(".sql")).sort().at(-1);
  assert.equal(latest, "20261207000000_step59_motion_ads_cheer.sql");
});
