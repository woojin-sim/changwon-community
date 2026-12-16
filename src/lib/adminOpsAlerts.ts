// STEP 60-3: 관리자 센터 '운영 알림'의 순수 로직. 새 테이블·RPC·SQL 없이 STEP 58·59·60-2 집계만 쓴다. 건수·시각만 다루며 신고 내용·신청자 정보는 다루지 않는다.
import type { WorkTask, WorkTaskKey } from "./adminWorkQueue";

export const ALERT_SEEN_KEY = "changwon-community:admin-ops-seen-v1";

// '마지막 확인'은 이 브라우저(localStorage)에만 저장하는 건수 스냅샷이다. 서버·다른 기기와 공유되지 않으며 알림 행을 만들지 않으므로
// 같은 화면을 여러 번 열어도 알림이 늘어나지 않는다(같은 작업 키는 스냅샷 1개를 덮어쓴다).
export type SeenSnapshot = { at: string; counts: Partial<Record<WorkTaskKey, number>> };

export type OpsAlert = {
  id: string;
  kind: "overdue" | "new";
  label: string;
  href: string;
  text: string;
};

const KEYS: readonly WorkTaskKey[] = ["reports", "appeals", "inquiries"];

export function snapshotFromTasks(tasks: readonly WorkTask[], now: number = Date.now()): SeenSnapshot {
  const counts: Partial<Record<WorkTaskKey, number>> = {};
  for (const task of tasks) if (task.pending !== null) counts[task.key] = task.pending;
  return { at: new Date(now).toISOString(), counts };
}

export function parseSeenSnapshot(raw: string | null | undefined): SeenSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { at?: unknown; counts?: unknown };
    if (typeof value.at !== "string" || Number.isNaN(new Date(value.at).getTime())) return null;
    if (!value.counts || typeof value.counts !== "object") return null;
    const counts: Partial<Record<WorkTaskKey, number>> = {};
    for (const key of KEYS) {
      const n = (value.counts as Record<string, unknown>)[key];
      if (typeof n === "number" && Number.isInteger(n) && n >= 0) counts[key] = n;
    }
    return { at: value.at, counts };
  } catch {
    return null;
  }
}

// 알림 근거
//  - 장기 미처리: 기존 집계가 이미 계산한 '참고 기준 초과' 건수(overdue). 확정 SLA 가 아니다.
//  - 신규: 마지막 확인 때의 대기 건수보다 지금 대기 건수가 늘어난 만큼(순증가). 접수·처리가 함께 있었다면 실제 접수 수와 다를 수 있다.
//  - 조회 실패(pending=null)는 0건과 구분하며 알림을 만들지 않는다.
export function buildOpsAlerts(tasks: readonly WorkTask[], seen: SeenSnapshot | null): OpsAlert[] {
  const alerts: OpsAlert[] = [];
  for (const task of tasks) {
    if (task.pending === null) continue;
    if (task.overdue && task.overdue > 0) {
      alerts.push({ id: `overdue:${task.key}`, kind: "overdue", label: task.label, href: task.href, text: `오래 대기 ${task.overdue}건 (참고 기준)` });
    }
  }
  if (seen) {
    for (const task of tasks) {
      if (task.pending === null) continue;
      const before = seen.counts[task.key];
      if (before === undefined) continue;
      const added = task.pending - before;
      if (added > 0) alerts.push({ id: `new:${task.key}`, kind: "new", label: task.label, href: task.href, text: `마지막 확인 이후 ${added}건 증가` });
    }
  }
  return alerts;
}
