import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path, deps = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const require = (name) => deps[name] ?? {};
  vm.runInNewContext(compiled, { exports, require, URL, Date, Set, Number, JSON, Math, Array, Map }, { filename: path });
  return exports;
}

const retention = loadModule("src/lib/teacherRetention.ts");
const alerts = loadModule("src/lib/adminOpsAlerts.ts", { "./teacherRetention": retention });

const task = (key, pending, overdue = 0) => ({ key, label: key, href: `/admin/${key}`, pending, oldestAt: null, overdue });
const tasks = (over = {}) => [
  task("verifications", over.verifications ?? 2, over.vOverdue ?? 0),
  task("identity", over.identity ?? 1, 0),
  task("reports", over.reports ?? 0, over.rOverdue ?? 0),
  task("appeals", over.appeals ?? 0),
  task("inquiries", over.inquiries ?? 0),
];

test("장기 미처리는 기존 참고 기준 초과 건수에서만 나오고 조회 실패는 알림이 아니다", () => {
  const list = tasks({ rOverdue: 2 });
  list[3] = task("appeals", null, 5);
  const result = alerts.buildOpsAlerts(list, null);
  assert.deepEqual(Array.from(result.map((a) => a.id)), ["overdue:reports"]);
  assert.equal(result[0].href, "/admin/reports");
});

test("신규는 마지막 확인 이후 증가분만이며 같은 상태에서 반복 조회해도 늘지 않는다", () => {
  const first = alerts.snapshotFromTasks(tasks(), Date.parse("2026-12-05T00:00:00Z"));
  assert.equal(alerts.buildOpsAlerts(tasks(), first).length, 0);
  assert.equal(alerts.buildOpsAlerts(tasks(), first).length, 0);
  const grown = alerts.buildOpsAlerts(tasks({ verifications: 5, inquiries: 3 }), first);
  assert.deepEqual(Array.from(grown.map((a) => [a.id, a.text])), [
    ["new:verifications", "마지막 확인 이후 3건 증가"],
    ["new:inquiries", "마지막 확인 이후 3건 증가"],
  ]);
  // 감소(처리 완료)는 알림이 아니다.
  assert.equal(alerts.buildOpsAlerts(tasks({ verifications: 0 }), first).length, 0);
});

test("신원 확인은 같은 신청이라 신규 알림에서 제외하고, 확인 기록이 없으면 신규 알림도 없다", () => {
  const first = alerts.snapshotFromTasks(tasks({ identity: 0 }));
  assert.equal(alerts.buildOpsAlerts(tasks({ identity: 9 }), first).some((a) => a.id === "new:identity"), false);
  assert.equal(alerts.buildOpsAlerts(tasks({ verifications: 9 }), null).length, 0);
});

test("스냅샷은 조회 실패 값을 저장하지 않고 손상된 저장값은 무시한다", () => {
  const list = tasks();
  list[2] = task("reports", null);
  const snap = alerts.snapshotFromTasks(list);
  assert.equal("reports" in snap.counts, false);
  assert.equal(alerts.parseSeenSnapshot("not-json"), null);
  assert.equal(alerts.parseSeenSnapshot(JSON.stringify({ at: "x", counts: {} })), null);
  assert.equal(alerts.parseSeenSnapshot(JSON.stringify({ at: snap.at, counts: { verifications: -1, reports: "3", appeals: 2 } })).counts.appeals, 2);
  assert.equal("verifications" in alerts.parseSeenSnapshot(JSON.stringify({ at: snap.at, counts: { verifications: -1 } })).counts, false);
});

test("정리 현황: 재시도 대기와 3회 이상 실패를 구분하고 0건·권한 없음·조회 실패를 구분한다", () => {
  const counts = retention.parseRetentionCounts({
    purge_waiting: 4, purge_failed: 2, expired_uploads: 1, queue_pending: 3, queue_failed: 1,
    last_run_at: "2026-12-05T00:00:00Z", last_run_finished: true, overdue_uploads: 0, queue_stale: 0, stuck: 1, last_run_age_minutes: 10,
  });
  const view = alerts.describeCleanupStatus(counts);
  const row = (label) => view.rows.find((r) => r.label.startsWith(label));
  assert.equal(row("실패 후 자동 재시도 대기").value, "2건");
  assert.equal(row("3회 이상 실패").value, "1건");
  assert.ok(view.warnings.some((w) => w.includes("3회 이상")));
  const zero = alerts.describeCleanupStatus(retention.parseRetentionCounts({ last_run_at: "2026-12-05T00:00:00Z", last_run_finished: true, last_run_age_minutes: 5 }));
  assert.equal(zero.rows.find((r) => r.label.startsWith("파기 대기")).value, "0건");
  assert.equal(zero.rows.find((r) => r.label.startsWith("실패 후")).tone, "normal");
  assert.equal(alerts.classifyCleanupError({ code: "42501" }), "denied");
  assert.equal(alerts.classifyCleanupError({ code: "PGRST202" }), "failed");
  assert.equal(alerts.classifyCleanupError(null), "failed");
});

test("정리 화면은 실삭제를 실행하지 않는다(dry-run 전용·mode=execute 없음)·민감 정보 비노출", () => {
  const panel = read("src/components/AdminCleanupStatus.tsx");
  assert.equal(/mode=execute/.test(panel), false);
  assert.ok(panel.includes('method: "POST"') && panel.includes("teacher_retention_status"));
  assert.equal(/storage_path|storagePath|signed|service_role|createStorageAdminClient/i.test(panel), false);
  assert.ok(panel.includes("삭제하지 않았습니다") && panel.includes("실제 삭제를 실행하지 않으며"));
  const bell = read("src/components/AdminOpsAlerts.tsx");
  assert.equal(/localStorage/.test(bell) && /\.rpc\(|fetch\(/.test(bell), false);
});

test("/admin 은 두 구역을 관리자 영역 안에서만 쓰고 STEP 53 정리 로직·SQL 은 바뀌지 않는다", () => {
  const page = read("src/app/admin/page.tsx");
  assert.ok(page.includes("<AdminOpsAlerts") && page.includes("<AdminCleanupStatus"));
  assert.ok(page.indexOf("<AdminCleanupStatus") > page.indexOf("authorized &&"));
  assert.ok(existsSync(new URL("../src/components/RetentionStatusPanel.tsx", import.meta.url)));
  // 24시간·7일·pending 제외 정책은 STEP 53 SQL 이 이미 강제한다(이번 단계는 표시만).
  const sql = read("scripts/sql/step53-teacher-document-retention.sql");
  assert.match(sql, /r\.status in \('approved', 'rejected'\)/);
  assert.match(sql, /interval '23 hours'/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /not exists \(select 1 from public\.teacher_application_uploads u where u\.storage_path = d\.storage_path and u\.consumed_at is null\)/);
});

test("STEP 60-3 은 신규 마이그레이션을 만들지 않는다(최신은 STEP 59)", () => {
  const files = readdirSync(fileURLToPath(new URL("supabase/migrations/", root))).sort();
  assert.equal(files.at(-1), "20261207000000_step59_motion_ads_cheer.sql");
});
