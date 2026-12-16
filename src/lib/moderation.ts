// STEP 57: 회원 제재·콘텐츠 숨김·이의신청. 화면 검증은 편의용이며 권한·대상·중복·만료 판정은 모두 DB RPC/트리거가 다시 한다.
export const MODERATION_RPC = {
  applySanction: "admin_report_apply_sanction",
  setContentHidden: "admin_report_set_content_hidden",
  liftSanction: "admin_sanction_lift",
  reportContext: "admin_report_context",
  reportMemberSanctions: "admin_report_member_sanctions",
  appealList: "admin_appeal_list",
  appealDecide: "admin_appeal_decide",
  mySanctions: "my_sanctions",
  myNotices: "my_moderation_notices",
  appealSubmit: "sanction_appeal_submit",
} as const;

export const SANCTION_KINDS = [
  { value: "warning", label: "경고" },
  { value: "restriction", label: "활동 제한" },
] as const;
export type SanctionKind = (typeof SANCTION_KINDS)[number]["value"];

export const SANCTION_DURATIONS = [
  { value: "1d", label: "1일" },
  { value: "3d", label: "3일" },
  { value: "7d", label: "7일" },
  { value: "30d", label: "30일" },
  { value: "permanent", label: "영구" },
] as const;
export type SanctionDuration = (typeof SANCTION_DURATIONS)[number]["value"];

export const MODERATION_REASON_MAX = 500;
export const PERMANENT_REASON_MIN = 10;
export const APPEAL_MIN = 10;
export const APPEAL_MAX = 1000;

// 활동 제한이 막는 쓰기 작업. 읽기·로그인·쪽지·좋아요·이의신청은 제한하지 않는다.
export const RESTRICTION_SCOPE_TEXT =
  "글쓰기·수정, 댓글·대댓글, 투표 참여·생성, 파일·사진 업로드, 한줄 작성이 제한됩니다. 읽기와 로그인, 이의신청은 유지됩니다.";

export const SANCTION_STATUS_LABELS: Record<string, string> = {
  active: "적용 중",
  expired: "기간 종료",
  lifted: "해제됨",
};

export const APPEAL_STATUS_LABELS: Record<string, string> = {
  open: "검토 대기",
  accepted: "인용(제재 해제)",
  rejected: "기각",
};

export const NOTICE_TARGET_LABELS: Record<string, string> = {
  post: "게시글",
  comment: "댓글·대댓글",
};

export function sanctionKindLabel(kind: string): string {
  return SANCTION_KINDS.find((item) => item.value === kind)?.label ?? "알 수 없음";
}

export function sanctionDurationLabel(code: string | null): string {
  if (code === null) return "";
  return SANCTION_DURATIONS.find((item) => item.value === code)?.label ?? "";
}

export function sanctionPeriodText(row: { kind: string; ends_at: string | null; duration_code: string | null }): string {
  if (row.kind === "warning") return "경고";
  if (row.duration_code === "permanent" || row.ends_at === null) return "영구 (관리자 해제 또는 이의신청 인용 시까지)";
  const date = new Date(row.ends_at);
  return Number.isNaN(date.getTime()) ? "" : `${date.toLocaleString("ko-KR")} 까지`;
}

export function validateSanctionInput(kind: string, duration: string, reason: string): string | null {
  if (!SANCTION_KINDS.some((item) => item.value === kind)) return "조치 종류를 선택해 주세요.";
  if (kind === "restriction" && !SANCTION_DURATIONS.some((item) => item.value === duration)) return "제한 기간을 선택해 주세요.";
  const text = reason.trim();
  if (text.length < 2) return "조치 사유를 2자 이상 입력해 주세요.";
  if (text.length > MODERATION_REASON_MAX) return `조치 사유는 ${MODERATION_REASON_MAX}자 이하로 입력해 주세요.`;
  if (kind === "restriction" && duration === "permanent" && text.length < PERMANENT_REASON_MIN) {
    return `영구 제한은 사유를 ${PERMANENT_REASON_MIN}자 이상 구체적으로 입력해 주세요.`;
  }
  return null;
}

export function validateHideReason(reason: string): string | null {
  const text = reason.trim();
  if (text.length < 2) return "조치 사유를 2자 이상 입력해 주세요.";
  if (text.length > MODERATION_REASON_MAX) return `조치 사유는 ${MODERATION_REASON_MAX}자 이하로 입력해 주세요.`;
  return null;
}

export function validateAppealMessage(message: string): string | null {
  const text = message.trim();
  if (text.length < APPEAL_MIN) return `이의신청 내용을 ${APPEAL_MIN}자 이상 입력해 주세요.`;
  if (text.length > APPEAL_MAX) return `이의신청 내용은 ${APPEAL_MAX}자 이하로 입력해 주세요.`;
  return null;
}

function errorText(error: unknown): string {
  return typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
}

export function isSanctionRestrictedError(error: unknown): boolean {
  return errorText(error).includes("sanction_restricted");
}

// 신고자·대상자 식별 정보는 오류 문구에 포함하지 않는다.
export function describeModerationError(error: unknown): string {
  const text = errorText(error);
  if (text.includes("moderation_admin_only")) return "관리자 권한이 필요합니다.";
  if (text.includes("moderation_reason_required")) return "조치 사유를 입력해 주세요. (영구 제한은 10자 이상)";
  if (text.includes("moderation_report_dismissed")) return "기각된 신고에는 조치할 수 없습니다. 신고를 다시 열어 주세요.";
  if (text.includes("moderation_self_target")) return "본인에게는 조치할 수 없습니다.";
  if (text.includes("moderation_admin_target")) return "관리자 계정에는 조치할 수 없습니다.";
  if (text.includes("moderation_target_gone")) return "대상 콘텐츠가 이미 삭제되었습니다.";
  if (text.includes("moderation_no_change")) return "이미 같은 상태입니다.";
  if (text.includes("moderation_not_found")) return "대상을 찾을 수 없습니다.";
  if (text.includes("sanction_duplicate")) return "이미 유효한 같은 조치가 있습니다. 기존 조치를 해제한 뒤 다시 시도해 주세요.";
  if (text.includes("moderation_invalid")) return "입력 값을 확인해 주세요.";
  return "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export function describeAppealError(error: unknown): string {
  const text = errorText(error);
  if (text.includes("appeal_message_invalid")) return `이의신청 내용은 ${APPEAL_MIN}~${APPEAL_MAX}자로 입력해 주세요.`;
  if (text.includes("appeal_duplicate")) return "이미 이의신청을 접수했습니다. 결과를 기다려 주세요.";
  if (text.includes("appeal_rate_limited")) return "검토 대기 중인 이의신청이 너무 많습니다.";
  if (text.includes("appeal_not_found")) return "이의신청할 수 없는 제재입니다.";
  if (text.includes("moderation_login_required")) return "로그인 후 이용해 주세요.";
  return "이의신청을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

export type MySanction = {
  id: number;
  kind: SanctionKind;
  duration_code: string | null;
  reason: string;
  starts_at: string;
  ends_at: string | null;
  status: string;
  created_at: string;
  lifted_at: string | null;
  lift_reason: string | null;
  appeal_id: number | null;
  appeal_status: string | null;
  appeal_decision_note: string | null;
  appeal_decided_at: string | null;
};

export function parseMySanctions(data: unknown): MySanction[] {
  if (!Array.isArray(data)) return [];
  const rows: MySanction[] = [];
  for (const raw of data) {
    if (!isObject(raw) || typeof raw.id !== "number") continue;
    if (raw.kind !== "warning" && raw.kind !== "restriction") continue;
    rows.push({
      id: raw.id,
      kind: raw.kind,
      duration_code: str(raw.duration_code),
      reason: String(raw.reason ?? ""),
      starts_at: String(raw.starts_at ?? ""),
      ends_at: str(raw.ends_at),
      status: String(raw.status ?? "active"),
      created_at: String(raw.created_at ?? ""),
      lifted_at: str(raw.lifted_at),
      lift_reason: str(raw.lift_reason),
      appeal_id: typeof raw.appeal_id === "number" ? raw.appeal_id : null,
      appeal_status: str(raw.appeal_status),
      appeal_decision_note: str(raw.appeal_decision_note),
      appeal_decided_at: str(raw.appeal_decided_at),
    });
  }
  return rows;
}

// 현재 활동 제한이 적용 중인지(안내용). 실제 제한은 DB 트리거가 판정한다.
export function activeRestriction(rows: MySanction[]): MySanction | null {
  return rows.find((row) => row.kind === "restriction" && row.status === "active") ?? null;
}

export type ModerationNotice = {
  target_type: string;
  target_id: string;
  title: string;
  reason: string;
  hidden_at: string;
};

export function parseModerationNotices(data: unknown): ModerationNotice[] {
  if (!Array.isArray(data)) return [];
  const rows: ModerationNotice[] = [];
  for (const raw of data) {
    if (!isObject(raw) || typeof raw.target_type !== "string" || typeof raw.target_id !== "string") continue;
    rows.push({
      target_type: raw.target_type,
      target_id: raw.target_id,
      title: String(raw.title ?? ""),
      reason: String(raw.reason ?? ""),
      hidden_at: String(raw.hidden_at ?? ""),
    });
  }
  return rows;
}

export type ReportContext = {
  target_hidden: boolean;
  target_gone: boolean;
  same_target_reports: number;
  can_sanction: boolean;
  author_active_warnings: number;
  author_restricted: boolean;
  author_restriction_ends_at: string | null;
  author_report_count: number;
  risk_hint: "low" | "medium" | "high";
};

export const RISK_HINT_LABELS: Record<string, string> = { low: "낮음", medium: "보통", high: "높음" };

export function parseReportContext(data: unknown): ReportContext | null {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!isObject(raw)) return null;
  const hint = raw.risk_hint === "high" || raw.risk_hint === "medium" ? raw.risk_hint : "low";
  return {
    target_hidden: raw.target_hidden === true,
    target_gone: raw.target_gone === true,
    same_target_reports: Number(raw.same_target_reports ?? 0),
    can_sanction: raw.can_sanction === true,
    author_active_warnings: Number(raw.author_active_warnings ?? 0),
    author_restricted: raw.author_restricted === true,
    author_restriction_ends_at: str(raw.author_restriction_ends_at),
    author_report_count: Number(raw.author_report_count ?? 0),
    risk_hint: hint,
  };
}

export type AdminSanctionRow = {
  id: number;
  kind: SanctionKind;
  duration_code: string | null;
  reason: string;
  starts_at: string;
  ends_at: string | null;
  status: string;
  source_report_id: number | null;
  created_at: string;
  lifted_at: string | null;
  lift_reason: string | null;
  appeal_status: string | null;
};

export function parseAdminSanctions(data: unknown): AdminSanctionRow[] {
  if (!Array.isArray(data)) return [];
  const rows: AdminSanctionRow[] = [];
  for (const raw of data) {
    if (!isObject(raw) || typeof raw.id !== "number") continue;
    if (raw.kind !== "warning" && raw.kind !== "restriction") continue;
    rows.push({
      id: raw.id,
      kind: raw.kind,
      duration_code: str(raw.duration_code),
      reason: String(raw.reason ?? ""),
      starts_at: String(raw.starts_at ?? ""),
      ends_at: str(raw.ends_at),
      status: String(raw.status ?? "active"),
      source_report_id: typeof raw.source_report_id === "number" ? raw.source_report_id : null,
      created_at: String(raw.created_at ?? ""),
      lifted_at: str(raw.lifted_at),
      lift_reason: str(raw.lift_reason),
      appeal_status: str(raw.appeal_status),
    });
  }
  return rows;
}

export type AdminAppealRow = {
  id: number;
  sanction_id: number;
  member_id: string;
  member_nickname: string | null;
  kind: SanctionKind;
  duration_code: string | null;
  sanction_reason: string;
  sanction_status: string;
  source_report_id: number | null;
  message: string;
  status: string;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  total_count: number;
};

export function parseAdminAppeals(data: unknown): AdminAppealRow[] {
  if (!Array.isArray(data)) return [];
  const rows: AdminAppealRow[] = [];
  for (const raw of data) {
    if (!isObject(raw) || typeof raw.id !== "number" || typeof raw.sanction_id !== "number") continue;
    if (raw.kind !== "warning" && raw.kind !== "restriction") continue;
    rows.push({
      id: raw.id,
      sanction_id: raw.sanction_id,
      member_id: String(raw.member_id ?? ""),
      member_nickname: str(raw.member_nickname),
      kind: raw.kind,
      duration_code: str(raw.duration_code),
      sanction_reason: String(raw.sanction_reason ?? ""),
      sanction_status: String(raw.sanction_status ?? "active"),
      source_report_id: typeof raw.source_report_id === "number" ? raw.source_report_id : null,
      message: String(raw.message ?? ""),
      status: String(raw.status ?? "open"),
      decision_note: str(raw.decision_note),
      created_at: String(raw.created_at ?? ""),
      decided_at: str(raw.decided_at),
      total_count: Number(raw.total_count ?? 0),
    });
  }
  return rows;
}
