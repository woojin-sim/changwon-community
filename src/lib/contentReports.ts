// STEP 56: 게시글·댓글 신고. 화면 검증은 편의용이며 신고 가능 여부(승인·본인 글·중복·존재)는 report_content RPC 가 DB 에서 다시 확인한다.
export const REPORT_RPC = {
  report: "report_content",
  adminList: "admin_report_list",
  adminSetStatus: "admin_report_set_status",
  adminEvents: "admin_report_events",
} as const;

export const REPORT_TARGET_TYPES = ["post", "comment"] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_TARGET_LABELS: Record<ReportTargetType, string> = {
  post: "게시글",
  comment: "댓글·대댓글",
};

export const REPORT_REASONS = [
  { value: "abuse", label: "욕설·비방" },
  { value: "privacy", label: "개인정보 노출" },
  { value: "spam", label: "광고·도배" },
  { value: "inappropriate", label: "부적절한 콘텐츠" },
  { value: "other", label: "기타" },
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]["value"];

export const REPORT_DETAIL_MAX = 500;

export const REPORT_STATUSES = [
  { value: "pending", label: "미처리" },
  { value: "reviewing", label: "검토 중" },
  { value: "resolved", label: "처리 완료" },
  { value: "dismissed", label: "기각" },
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number]["value"];

export function reportReasonLabel(value: string): string {
  return REPORT_REASONS.find((item) => item.value === value)?.label ?? "알 수 없음";
}

export function reportStatusLabel(value: string): string {
  return REPORT_STATUSES.find((item) => item.value === value)?.label ?? "알 수 없음";
}

export function validateReport(reason: string, detail: string): string | null {
  if (!REPORT_REASONS.some((item) => item.value === reason)) return "신고 사유를 선택해 주세요.";
  const text = detail.trim();
  if (text.length > REPORT_DETAIL_MAX) return `상세 설명은 ${REPORT_DETAIL_MAX}자 이하로 입력해 주세요.`;
  if (reason === "other" && text.length < 2) return "기타 사유는 상세 설명을 2자 이상 입력해 주세요.";
  return null;
}

// 접수 오류를 안내 문구로 바꾼다. 없는 대상과 접근 불가 대상은 구분하지 않는다.
export function describeReportError(error: unknown): string {
  const text = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
  if (text.includes("report_duplicate")) return "이미 신고한 내용입니다. 운영자가 검토합니다.";
  if (text.includes("report_own_content")) return "본인이 작성한 글·댓글은 신고할 수 없습니다.";
  if (text.includes("report_rate_limited")) return "신고가 너무 많습니다. 잠시 후 다시 시도해 주세요.";
  if (text.includes("report_detail_required")) return "기타 사유는 상세 설명을 입력해 주세요.";
  if (text.includes("report_target_unavailable")) return "삭제되었거나 신고할 수 없는 내용입니다.";
  if (text.includes("report_forbidden")) return "이용 권한이 있는 회원만 신고할 수 있습니다.";
  if (text.includes("report_invalid")) return "신고 내용을 확인해 주세요.";
  return "신고를 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export function describeReportAdminError(error: unknown): string {
  const text = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
  if (text.includes("report_admin_only")) return "관리자 권한이 필요합니다.";
  if (text.includes("report_note_required")) return "처리 완료·기각·재개에는 처리 사유(2자 이상)가 필요합니다.";
  if (text.includes("report_no_change")) return "이미 같은 상태입니다.";
  if (text.includes("report_not_found")) return "신고를 찾을 수 없습니다.";
  if (text.includes("report_invalid")) return "입력 값을 확인해 주세요.";
  return "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export type AdminReportRow = {
  id: number;
  target_type: ReportTargetType;
  target_ref: string;
  context_ref: string | null;
  target_board: string | null;
  target_title: string | null;
  target_excerpt: string;
  target_author_id: string | null;
  reason: string;
  detail: string | null;
  status: ReportStatus;
  created_at: string;
  reviewed_at: string | null;
  resolution_note: string | null;
  total_count: number;
};

export function parseAdminReports(data: unknown): AdminReportRow[] {
  if (!Array.isArray(data)) return [];
  const rows: AdminReportRow[] = [];
  for (const raw of data) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== "number" || !REPORT_TARGET_TYPES.includes(row.target_type as ReportTargetType)) continue;
    rows.push({
      id: row.id,
      target_type: row.target_type as ReportTargetType,
      target_ref: String(row.target_ref ?? ""),
      context_ref: typeof row.context_ref === "string" ? row.context_ref : null,
      target_board: typeof row.target_board === "string" ? row.target_board : null,
      target_title: typeof row.target_title === "string" ? row.target_title : null,
      target_excerpt: String(row.target_excerpt ?? ""),
      target_author_id: typeof row.target_author_id === "string" ? row.target_author_id : null,
      reason: String(row.reason ?? ""),
      detail: typeof row.detail === "string" ? row.detail : null,
      status: (row.status as ReportStatus) ?? "pending",
      created_at: String(row.created_at ?? ""),
      reviewed_at: typeof row.reviewed_at === "string" ? row.reviewed_at : null,
      resolution_note: typeof row.resolution_note === "string" ? row.resolution_note : null,
      total_count: Number(row.total_count ?? 0),
    });
  }
  return rows;
}
