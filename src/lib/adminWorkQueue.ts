// STEP 60-2: 관리자 센터 '처리할 업무'. 새 RPC·SQL 없이 STEP 58·59 집계(admin_dashboard_summary, admin_ops_overview)를 그대로 쓴다.
// 값이 없거나 조회가 실패하면 0 이 아니라 null(조회 실패)로 두어 실제 0건과 구분한다. 신청자·신고자·본문 정보는 다루지 않는다.
import type { DashboardSummary, OpsOverview, PriorityItem } from "./adminDashboard";

export type WorkTaskKey = "reports" | "appeals" | "inquiries";

export type WorkTask = {
  key: WorkTaskKey;
  label: string;
  href: string;
  // null = 조회 실패 또는 미집계. 0 과 다르다.
  pending: number | null;
  oldestAt: string | null;
  // STEP 58·59 가 이미 쓰는 대기 시간 참고 기준(신고 48h·검토 중 168h, 그 외 72h)을 넘긴 건수. 새 SLA 가 아니다.
  overdue: number | null;
  note?: string;
};

export function buildWorkTasks(summary: DashboardSummary | null, ops: OpsOverview | null): WorkTask[] {
  const reviewing = summary?.reports.reviewing;
  const privacy = summary?.reports.privacyOpen;
  const reportNotes = [
    reviewing ? `검토 중 ${reviewing}건` : "",
    privacy ? `개인정보 신고 ${privacy}건 (사유 분류 기준)` : "",
  ].filter(Boolean);
  return [
    {
      key: "reports",
      label: "신고 미처리",
      href: "/admin/reports",
      pending: summary?.reports.pending ?? null,
      oldestAt: summary?.reports.oldestPendingAt ?? null,
      overdue: summary?.reports.staleOpen ?? null,
      note: reportNotes.join(" · ") || undefined,
    },
    {
      key: "appeals",
      label: "이의신청 미처리",
      href: "/admin/appeals",
      pending: summary?.appeals.open ?? null,
      oldestAt: summary?.appeals.oldestOpenAt ?? null,
      overdue: summary?.appeals.staleOpen ?? null,
    },
    {
      key: "inquiries",
      label: "회원 문의 미답변",
      href: "/admin/inquiries",
      pending: ops?.inquiries.open ?? null,
      oldestAt: ops?.inquiries.oldestOpenAt ?? null,
      overdue: ops?.inquiries.staleOpen ?? null,
      note: ops?.inquiries.inProgress ? `처리 중 ${ops.inquiries.inProgress}건` : undefined,
    },
  ];
}

export type WorkTaskView = { state: "failed" | "clear" | "pending"; countText: string; waitText: string; overdueText: string };

export function elapsedText(from: string, now: number = Date.now()): string {
  const time = new Date(from).getTime();
  if (Number.isNaN(time)) return "";
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간` : `${Math.floor(hours / 24)}일`;
}

// now 의 기본값을 매개변수에서 계산하면 prerender 중에도 Date.now() 가 평가되므로, 시각이 필요한 분기에서만 읽는다.
export function describeWorkTask(task: WorkTask, now?: number): WorkTaskView {
  if (task.pending === null) return { state: "failed", countText: "조회 실패", waitText: "", overdueText: "" };
  if (task.pending === 0) return { state: "clear", countText: "0건 · 처리 완료", waitText: "", overdueText: "" };
  const age = task.oldestAt ? elapsedText(task.oldestAt, now ?? Date.now()) : "";
  return {
    state: "pending",
    countText: `${task.pending.toLocaleString("ko-KR")}건`,
    waitText: age ? `가장 오래된 건 ${age} 대기` : "",
    overdueText: task.overdue ? `오래 대기 ${task.overdue}건 (참고 기준)` : "",
  };
}

// 같은 건(kind+ref)은 한 번만 두고, 우선순위 → 오래된 순으로 정렬해 최근 접수 건에 오래 대기한 건이 묻히지 않게 한다.
export function mergePriorityItems(...lists: readonly (readonly PriorityItem[])[]): PriorityItem[] {
  const seen = new Set<string>();
  const merged: PriorityItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      const id = `${item.kind}:${item.ref}`;
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(item);
    }
  }
  return merged.sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.ref.localeCompare(b.ref));
}

// '처리할 업무' 가 다루는 기존 카드는 중복 표시하지 않는다(숫자는 위 목록과 같은 집계에서 나온다).
export const WORK_TASK_CARD_KEYS: readonly string[] = ["reports-pending", "reports-reviewing", "appeals", "inquiries-open"];
