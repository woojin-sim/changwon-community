// 통합 운영 대시보드. 화면의 관리자 확인은 안내용이며 집계 RPC 는 STEP 40 에서 신규 DB 에 is_admin() 기반으로 다시 구현한다.
// 값이 없거나 형식이 틀리면 0 으로 바꾸지 않고 null(미집계)로 둔다.
export const DASHBOARD_RPC = {
  summary: "admin_dashboard_summary",
  priority: "admin_dashboard_priority",
  stats: "admin_dashboard_stats",
  // STEP 59: 문의·광고·공지 현황. STEP 58 집계 함수는 바꾸지 않고 별도 RPC 로 가져온다.
  ops: "admin_ops_overview",
} as const;

export const STATS_UNITS = [
  { value: "day", label: "일별", periods: 14 },
  { value: "week", label: "주별", periods: 12 },
  { value: "month", label: "월별", periods: 12 },
] as const;
export type StatsUnit = (typeof STATS_UNITS)[number]["value"];

export const SUMMARY_CACHE_MS = 60_000;

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export type DashboardSummary = {
  generatedAt: string | null;
  members: { total: number | null; joined7d: number | null; joined30d: number | null };
  reports: { pending: number | null; reviewing: number | null; resolved: number | null; dismissed: number | null; oldestPendingAt: string | null; privacyOpen: number | null; staleOpen: number | null };
  appeals: { open: number | null; accepted: number | null; rejected: number | null; oldestOpenAt: string | null; staleOpen: number | null };
  sanctions: { activeRestrictions: number | null; activePermanent: number | null; warnings30d: number | null };
  cleanup: { generalPending: number | null; generalRetried: number | null; generalStuck: number | null };
};

export function parseDashboardSummary(data: unknown): DashboardSummary | null {
  if (!isObj(data)) return null;
  const section = (key: string): Obj => (isObj(data[key]) ? (data[key] as Obj) : {});
  const members = section("members");
  const reports = section("reports");
  const appeals = section("appeals");
  const sanctions = section("sanctions");
  const cleanup = section("cleanup");
  const general = isObj(cleanup.general) ? cleanup.general : {};
  return {
    generatedAt: text(data.generated_at),
    members: { total: num(members.total), joined7d: num(members.joined_7d), joined30d: num(members.joined_30d) },
    reports: {
      pending: num(reports.pending),
      reviewing: num(reports.reviewing),
      resolved: num(reports.resolved),
      dismissed: num(reports.dismissed),
      oldestPendingAt: text(reports.oldest_pending_at),
      privacyOpen: num(reports.privacy_open),
      staleOpen: num(reports.stale_open),
    },
    appeals: {
      open: num(appeals.open),
      accepted: num(appeals.accepted),
      rejected: num(appeals.rejected),
      oldestOpenAt: text(appeals.oldest_open_at),
      staleOpen: num(appeals.stale_open),
    },
    sanctions: { activeRestrictions: num(sanctions.active_restrictions), activePermanent: num(sanctions.active_permanent), warnings30d: num(sanctions.warnings_30d) },
    cleanup: {
      generalPending: num(general.pending),
      generalRetried: num(general.retried),
      generalStuck: num(general.stuck),
    },
  };
}

export type PriorityKind = "report" | "appeal" | "inquiry";
export type PriorityItem = {
  kind: PriorityKind;
  ref: string;
  reason: string | null;
  status: string;
  risk: "high" | "medium" | "low" | null;
  stale: boolean;
  createdAt: string;
  priority: 1 | 2 | 3;
};

export function parsePriorityItems(data: unknown): PriorityItem[] {
  if (!Array.isArray(data)) return [];
  const items: PriorityItem[] = [];
  for (const row of data) {
    if (!isObj(row)) continue;
    const kind = row.kind;
    const priority = row.priority;
    const createdAt = text(row.created_at);
    const ref = text(row.ref);
    const status = text(row.status);
    if ((kind !== "report" && kind !== "appeal" && kind !== "inquiry") || !createdAt || !ref || !status) continue;
    if (priority !== 1 && priority !== 2 && priority !== 3) continue;
    const risk = row.risk === "high" || row.risk === "medium" || row.risk === "low" ? row.risk : null;
    items.push({ kind, ref, reason: text(row.reason), status, risk, stale: row.stale === true, createdAt, priority });
  }
  return items;
}

export const STATS_KEYS = [
  "members",
  "posts",
  "comments",
  "reports_received",
  "reports_closed",
  "warnings",
  "restrictions",
  "appeals_received",
  "appeals_decided",
] as const;
export type StatsKey = (typeof STATS_KEYS)[number];
export type StatsRow = { bucket: string } & Record<StatsKey, number>;

export function parseStats(data: unknown): StatsRow[] | null {
  if (!isObj(data) || !Array.isArray(data.rows)) return null;
  const rows: StatsRow[] = [];
  for (const raw of data.rows) {
    if (!isObj(raw)) return null;
    const bucket = text(raw.bucket);
    if (!bucket) return null;
    const row = { bucket } as StatsRow;
    for (const key of STATS_KEYS) {
      const value = num(raw[key]);
      if (value === null) return null;
      row[key] = value;
    }
    rows.push(row);
  }
  return rows;
}

export function bucketLabel(bucket: string, unit: StatsUnit): string {
  const [year, month, day] = bucket.split("-");
  if (!year || !month || !day) return bucket;
  if (unit === "month") return `${year}.${month}`;
  return unit === "week" ? `${month}/${day}~` : `${month}/${day}`;
}

export const REPORT_REASON_LABELS: Record<string, string> = {
  abuse: "욕설·비방",
  privacy: "개인정보 노출",
  spam: "광고·도배",
  inappropriate: "부적절한 콘텐츠",
  other: "기타",
};

export const PRIORITY_KIND_LABELS: Record<PriorityKind, string> = {
  report: "신고",
  appeal: "이의신청",
  inquiry: "회원 문의",
};

export const PRIORITY_KIND_HREF: Record<PriorityKind, string> = {
  report: "/admin/reports",
  appeal: "/admin/appeals",
  inquiry: "/admin/inquiries",
};

export const PRIORITY_GROUP_LABELS: Record<1 | 2 | 3, string> = {
  1: "신속 검토 (개인정보 등 고위험 신고)",
  2: "처리 지연 (오래 대기 중)",
  3: "일반 대기",
};

export const RISK_LABELS: Record<"high" | "medium" | "low", string> = { high: "높음", medium: "보통", low: "낮음" };

export function waitingText(createdAt: string, now: number = Date.now()): string {
  const time = new Date(createdAt).getTime();
  if (Number.isNaN(time)) return "";
  const hours = Math.max(0, Math.floor((now - time) / 3_600_000));
  return hours < 24 ? `${hours}시간 대기` : `${Math.floor(hours / 24)}일 대기`;
}

export function describeDashboardError(error: unknown): string {
  const code = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
  if (code.includes("dashboard_admin_only")) return "관리자 권한이 없습니다.";
  return "운영 현황을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
}

export type SummaryCard = {
  key: string;
  label: string;
  value: number | null;
  href: string;
  note?: string;
  tone: "alert" | "normal";
};

export function buildSummaryCards(summary: DashboardSummary | null): SummaryCard[] {
  const s = summary;
  return [
    { key: "reports-pending", label: "미처리 신고", value: s?.reports.pending ?? null, href: "/admin/reports", tone: "alert" },
    { key: "reports-reviewing", label: "검토 중 신고", value: s?.reports.reviewing ?? null, href: "/admin/reports", tone: "normal" },
    { key: "appeals", label: "미처리 이의신청", value: s?.appeals.open ?? null, href: "/admin/appeals", tone: "alert" },
    {
      key: "restrictions",
      label: "효력 중 활동 제한",
      value: s?.sanctions.activeRestrictions ?? null,
      href: "/admin/reports",
      note: "제재는 신고 관리에서 처리·해제",
      tone: "normal",
    },
    {
      key: "cleanup",
      label: "파일 정리 대기",
      value: s?.cleanup.generalPending ?? null,
      href: "/admin",
      note: s ? `재시도 중 ${s.cleanup.generalRetried ?? 0}건${s.cleanup.generalStuck ? ` · 한도 초과 ${s.cleanup.generalStuck}건` : ""}` : undefined,
      tone: "normal",
    },
  ];
}

export type OpsOverview = {
  inquiries: { open: number | null; inProgress: number | null; staleOpen: number | null; oldestOpenAt: string | null };
  ads: { live: number | null; endingSoon: number | null; scheduled: number | null };
  notices: { live: number | null; drafts: number | null };
  priority: PriorityItem[];
};

// 값이 없거나 형식이 틀린 항목은 0 이 아니라 null(미집계)로 둔다.
export function parseOpsOverview(data: unknown): OpsOverview | null {
  if (!isObj(data)) return null;
  const section = (key: string): Obj => (isObj(data[key]) ? (data[key] as Obj) : {});
  const inquiries = section("inquiries");
  const ads = section("ads");
  const notices = section("notices");
  return {
    inquiries: { open: num(inquiries.open), inProgress: num(inquiries.in_progress), staleOpen: num(inquiries.stale_open), oldestOpenAt: text(inquiries.oldest_open_at) },
    ads: { live: num(ads.live), endingSoon: num(ads.ending_soon), scheduled: num(ads.scheduled) },
    notices: { live: num(notices.live), drafts: num(notices.drafts) },
    priority: parsePriorityItems(data.priority),
  };
}

export function buildOpsCards(ops: OpsOverview | null): SummaryCard[] {
  const o = ops;
  return [
    { key: "inquiries-open", label: "미처리 문의", value: o?.inquiries.open ?? null, href: "/admin/inquiries", note: o?.inquiries.staleOpen ? `72시간 이상 대기 ${o.inquiries.staleOpen}건` : undefined, tone: "alert" },
    { key: "inquiries-progress", label: "처리 중 문의", value: o?.inquiries.inProgress ?? null, href: "/admin/inquiries", tone: "normal" },
    { key: "ads-live", label: "노출 중 광고", value: o?.ads.live ?? null, href: "/admin/ads", note: o?.ads.endingSoon ? `7일 내 종료 ${o.ads.endingSoon}건` : undefined, tone: "normal" },
    { key: "ads-scheduled", label: "게시 예정 광고", value: o?.ads.scheduled ?? null, href: "/admin/ads", tone: "normal" },
    { key: "notices-live", label: "게시 중 공지", value: o?.notices.live ?? null, href: "/admin/notices", tone: "normal" },
    { key: "notices-drafts", label: "비게시 공지", value: o?.notices.drafts ?? null, href: "/admin/notices", tone: "normal" },
  ];
}
