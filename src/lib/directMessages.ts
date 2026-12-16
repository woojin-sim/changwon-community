import type { SupabaseClient } from "@supabase/supabase-js";

export const DM_BODY_MAX = 1000;
export const DM_PAGE_SIZE = 10;
export const DM_NICKNAME_MAX = 30;

export const DM_RPC = {
  findRecipient: "dm_find_recipient",
  send: "dm_send",
  list: "dm_list",
  get: "dm_get",
  markRead: "dm_mark_read",
  unreadCount: "dm_unread_count",
  block: "dm_block",
  unblock: "dm_unblock",
  blockList: "dm_block_list",
  isBlocked: "dm_is_blocked",
  report: "dm_report",
} as const;

export const DM_REPORT_DETAIL_MAX = 500;

export const DM_REPORT_REASONS = [
  { value: "spam", label: "스팸·광고" },
  { value: "harassment", label: "욕설·괴롭힘" },
  { value: "inappropriate", label: "부적절한 내용" },
  { value: "privacy", label: "개인정보 노출" },
  { value: "other", label: "기타 (설명 필수)" },
] as const;

export type DmReportReason = (typeof DM_REPORT_REASONS)[number]["value"];

export type DmBox = "inbox" | "sent";

// is_unread 는 STEP 48 이전 dm_list 에는 없으므로 생략될 수 있다(생략 = 읽음으로 취급).
export type DmListRow = {
  id: number;
  other_id: string;
  preview: string;
  created_at: string;
  total_count: number;
  is_unread?: boolean;
};

export type DmBlockedMember = {
  member_id: string;
  blocked_at: string;
};

export type DmMessage = {
  id: number;
  sender_id: string;
  recipient_id: string;
  body: string;
  created_at: string;
  is_mine: boolean;
};

export type DmRecipient = {
  id: string;
  nickname: string;
  school_level: string | null;
  subject: string | null;
};

// Same shape as the dm_send body CHECK: no control characters except line breaks and tabs.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

// The DB counts code points, so emoji and other surrogate pairs count once.
export function dmLength(value: string): number {
  return Array.from(value).length;
}

// Mirrors the direct_messages CHECK and dm_send so the form can explain a rejection before calling the DB.
export function validateDmBody(value: string): string {
  const text = value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  if (!text || !/\S/.test(text)) return "쪽지 내용을 입력해 주세요.";
  if (dmLength(text) > DM_BODY_MAX) return `쪽지는 ${DM_BODY_MAX}자 이하로 입력해 주세요.`;
  if (CONTROL_CHARS.test(text)) return "쪽지에 사용할 수 없는 문자가 포함되어 있습니다.";
  return "";
}

export function validateDmNickname(value: string): string {
  const text = value.trim();
  if (!text) return "닉네임을 입력해 주세요.";
  if (dmLength(text) > DM_NICKNAME_MAX) return `닉네임은 ${DM_NICKNAME_MAX}자 이하로 입력해 주세요.`;
  if (ANY_CONTROL.test(text)) return "닉네임을 확인해 주세요.";
  return "";
}

export function parseDmId(value: string | null | undefined): number | null {
  if (!value || !/^[1-9]\d{0,14}$/.test(value)) return null;
  return Number(value);
}

// dm_unread_count() 가 돌려준 값만 신뢰한다. 정수가 아니거나 음수이면 null(표시 안 함).
export function parseDmUnread(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export function dmUnreadBadgeText(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// Mirrors dm_report so the form can explain a rejection before calling the DB.
export function validateDmReport(reason: string, detail: string): string {
  if (!DM_REPORT_REASONS.some((item) => item.value === reason)) return "신고 사유를 선택해 주세요.";
  const text = detail.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  if (reason === "other" && !text) return "기타 사유는 설명을 입력해 주세요.";
  if (dmLength(text) > DM_REPORT_DETAIL_MAX) return `설명은 ${DM_REPORT_DETAIL_MAX}자 이하로 입력해 주세요.`;
  if (CONTROL_CHARS.test(text)) return "설명에 사용할 수 없는 문자가 포함되어 있습니다.";
  return "";
}

export function dmBlockedHref(): string {
  return "/messages/blocked";
}

export function dmBoxHref(box: DmBox): string {
  return box === "sent" ? "/messages/sent" : "/messages";
}

export function dmComposeHref(recipientId?: string): string {
  return recipientId ? `/messages/new?to=${encodeURIComponent(recipientId)}` : "/messages/new";
}

export function dmDetailHref(id: number): string {
  return `/messages/${id}`;
}

// Maps DB error codes to fixed Korean text. Raw database messages are never shown to members.
export function describeDmError(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  const message =
    typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  if (code === "28000" || message.includes("dm_login_required")) return "로그인이 필요합니다.";
  if (message.includes("dm_teacher_required")) return "이용 권한이 있는 회원만 쪽지를 이용할 수 있습니다.";
  if (message.includes("dm_self_message")) return "본인에게는 쪽지를 보낼 수 없습니다.";
  if (message.includes("dm_recipient_invalid")) return "쪽지를 받을 수 없는 회원입니다. 수신자를 다시 확인해 주세요.";
  if (message.includes("dm_invalid_body")) return "쪽지 내용을 확인해 주세요. (1~1000자, 빈 내용 불가)";
  if (message.includes("dm_invalid_nickname")) return "닉네임을 확인해 주세요.";
  if (message.includes("dm_self_block")) return "본인은 차단할 수 없습니다.";
  if (message.includes("dm_member_invalid")) return "회원을 찾을 수 없습니다.";
  if (message.includes("dm_block_limit")) return "차단할 수 있는 회원 수를 초과했습니다. 차단 목록을 정리해 주세요.";
  if (message.includes("dm_invalid_report")) return "신고 사유와 설명을 확인해 주세요.";
  if (message.includes("dm_rate_limited") || code === "54000") {
    return "짧은 시간에 너무 많은 쪽지를 보냈습니다. 잠시 후 다시 시도해 주세요.";
  }
  if (message.includes("dm_not_found") || code === "P0002") return "찾을 수 없거나 열람 권한이 없는 쪽지입니다.";
  if (code === "42501") return "권한이 없습니다.";
  if (code === "22023") return "요청 값이 올바르지 않습니다.";
  return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// 신고 전용: 한도 초과(54000)를 쪽지 전송 문구가 아닌 신고 문구로 보여준다.
export function describeDmReportError(error: unknown): string {
  const code = isObject(error) && typeof error.code === "string" ? error.code : "";
  const message = isObject(error) && typeof error.message === "string" ? error.message : "";
  if (message.includes("dm_rate_limited") || code === "54000") {
    return "짧은 시간에 너무 많은 신고를 접수했습니다. 잠시 후 다시 시도해 주세요.";
  }
  return describeDmError(error);
}

export function isDmListRow(value: unknown): value is DmListRow {
  if (!isObject(value)) return false;
  return (
    typeof value.id === "number" &&
    typeof value.other_id === "string" &&
    typeof value.preview === "string" &&
    typeof value.created_at === "string" &&
    typeof value.total_count === "number" &&
    (value.is_unread === undefined || typeof value.is_unread === "boolean")
  );
}

export function isDmBlockedMember(value: unknown): value is DmBlockedMember {
  return isObject(value) && typeof value.member_id === "string" && typeof value.blocked_at === "string";
}

export function isDmMessage(value: unknown): value is DmMessage {
  if (!isObject(value)) return false;
  return (
    typeof value.id === "number" &&
    typeof value.sender_id === "string" &&
    typeof value.recipient_id === "string" &&
    typeof value.body === "string" &&
    typeof value.created_at === "string" &&
    typeof value.is_mine === "boolean"
  );
}

export function isDmRecipient(value: unknown): value is DmRecipient {
  if (!isObject(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.nickname === "string" &&
    (value.school_level === null || typeof value.school_level === "string") &&
    (value.subject === null || typeof value.subject === "string")
  );
}

// Nicknames for display only; the DB already decided who may see which message.
export async function fetchDmNicknames(supabase: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return names;
  const { data } = await supabase.rpc("get_public_profiles", { p_user_ids: unique });
  for (const profile of data ?? []) {
    if (typeof profile.id === "string" && typeof profile.nickname === "string") names[profile.id] = profile.nickname;
  }
  return names;
}
