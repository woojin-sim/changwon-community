// STEP 59: 회원 문의. 본인 문의 열람·관리자 권한·상태 전이는 모두 DB RPC 가 검사한다. 관리자 내부 메모는 회원용 응답에 없다.
export const INQUIRY_RPC = {
  create: "inquiry_create",
  listMine: "inquiry_list_mine",
  getMine: "inquiry_get_mine",
  adminList: "admin_inquiry_list",
  adminGet: "admin_inquiry_get",
  adminUpdate: "admin_inquiry_update",
} as const;

export const INQUIRY_CATEGORIES = [
  { value: "bug", label: "불편 신고" },
  { value: "feature", label: "기능 건의" },
  { value: "opinion", label: "의견·기타" },
] as const;
export type InquiryCategory = (typeof INQUIRY_CATEGORIES)[number]["value"];

export const INQUIRY_STATUSES = [
  { value: "open", label: "미처리" },
  { value: "in_progress", label: "처리 중" },
  { value: "answered", label: "답변 완료" },
] as const;

export const INQUIRY_TITLE_MIN = 2;
export const INQUIRY_TITLE_MAX = 100;
export const INQUIRY_BODY_MIN = 5;
export const INQUIRY_BODY_MAX = 2000;
export const INQUIRY_ANSWER_MAX = 2000;
export const INQUIRY_MEMO_MAX = 1000;

export function isInquiryCategory(value: unknown): value is InquiryCategory {
  return INQUIRY_CATEGORIES.some((item) => item.value === value);
}

// /feedback/[tab] 의 탭 슬러그(bug·feature·opinion)와 문의 유형이 같다.
export function categoryLabel(value: string): string {
  return INQUIRY_CATEGORIES.find((item) => item.value === value)?.label ?? "기타";
}

export function statusLabel(value: string): string {
  return INQUIRY_STATUSES.find((item) => item.value === value)?.label ?? "알 수 없음";
}

export function validateInquiry(title: string, body: string): string | null {
  const t = title.trim();
  const b = body.trim();
  if (t.length < INQUIRY_TITLE_MIN || t.length > INQUIRY_TITLE_MAX) return `제목은 ${INQUIRY_TITLE_MIN}~${INQUIRY_TITLE_MAX}자로 입력해 주세요.`;
  if (b.length < INQUIRY_BODY_MIN || b.length > INQUIRY_BODY_MAX) return `내용은 ${INQUIRY_BODY_MIN}~${INQUIRY_BODY_MAX}자로 입력해 주세요.`;
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export type MyInquiryItem = { id: number; category: string; title: string; status: string; createdAt: string; answeredAt: string | null };
export type MyInquiryList = { total: number; items: MyInquiryItem[] };

export function parseMyInquiries(data: unknown): MyInquiryList | null {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return null;
  const items: MyInquiryItem[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const category = row ? text(row.category) : null;
    const title = row ? text(row.title) : null;
    const status = row ? text(row.status) : null;
    const createdAt = row ? text(row.created_at) : null;
    if (!row || id === null || !category || !title || !status || !createdAt) continue;
    items.push({ id, category, title, status, createdAt, answeredAt: text(row.answered_at) });
  }
  return { total: int(root.total) ?? items.length, items };
}

export type MyInquiryDetail = MyInquiryItem & { body: string; answer: string | null };

export function parseMyInquiry(data: unknown): MyInquiryDetail | null {
  const row = record(data);
  const id = row ? int(row.id) : null;
  const category = row ? text(row.category) : null;
  const title = row ? text(row.title) : null;
  const status = row ? text(row.status) : null;
  const body = row ? text(row.body) : null;
  const createdAt = row ? text(row.created_at) : null;
  if (!row || id === null || !category || !title || !status || body === null || !createdAt) return null;
  return { id, category, title, status, body, createdAt, answeredAt: text(row.answered_at), answer: text(row.answer) };
}

export type AdminInquiryItem = {
  id: number;
  category: string;
  title: string;
  status: string;
  memberNickname: string | null;
  createdAt: string;
  answeredAt: string | null;
  hasMemo: boolean;
};
export type AdminInquiryList = { total: number; items: AdminInquiryItem[] };

export function parseAdminInquiries(data: unknown): AdminInquiryList | null {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return null;
  const items: AdminInquiryItem[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const category = row ? text(row.category) : null;
    const title = row ? text(row.title) : null;
    const status = row ? text(row.status) : null;
    const createdAt = row ? text(row.created_at) : null;
    if (!row || id === null || !category || !title || !status || !createdAt) continue;
    items.push({ id, category, title, status, memberNickname: text(row.member_nickname), createdAt, answeredAt: text(row.answered_at), hasMemo: row.has_memo === true });
  }
  return { total: int(root.total) ?? items.length, items };
}

export type AdminInquiryDetail = {
  id: number;
  category: string;
  title: string;
  body: string;
  status: string;
  answer: string | null;
  adminMemo: string | null;
  memberNickname: string | null;
  createdAt: string;
  answeredAt: string | null;
  events: { action: string; note: string | null; createdAt: string }[];
};

export const INQUIRY_EVENT_LABELS: Record<string, string> = { create: "접수", status: "상태 변경", answer: "답변 등록", memo: "내부 메모 수정" };

export function parseAdminInquiry(data: unknown): AdminInquiryDetail | null {
  const row = record(data);
  const id = row ? int(row.id) : null;
  const category = row ? text(row.category) : null;
  const title = row ? text(row.title) : null;
  const status = row ? text(row.status) : null;
  const body = row ? text(row.body) : null;
  const createdAt = row ? text(row.created_at) : null;
  if (!row || id === null || !category || !title || !status || body === null || !createdAt) return null;
  const events: AdminInquiryDetail["events"] = [];
  if (Array.isArray(row.events)) {
    for (const raw of row.events) {
      const event = record(raw);
      const action = event ? text(event.action) : null;
      const at = event ? text(event.created_at) : null;
      if (event && action && at) events.push({ action, note: text(event.note), createdAt: at });
    }
  }
  return {
    id, category, title, body, status, createdAt, events,
    answer: text(row.answer),
    adminMemo: text(row.admin_memo),
    memberNickname: text(row.member_nickname),
    answeredAt: text(row.answered_at),
  };
}

const INQUIRY_ERROR_MESSAGES: Record<string, string> = {
  inquiry_admin_only: "관리자만 사용할 수 있습니다.",
  inquiry_member_only: "승인된 회원만 사용할 수 있습니다.",
  inquiry_not_found: "문의를 찾을 수 없습니다.",
  inquiry_invalid: "입력값을 확인해 주세요.",
  inquiry_rate_limited: "처리 대기 중인 문의가 많거나 하루 문의 한도를 넘었습니다. 답변을 받은 뒤 다시 시도해 주세요.",
  inquiry_answer_required: "답변 완료로 바꾸려면 답변 내용을 2자 이상 입력해야 합니다.",
};

export function describeInquiryError(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : "";
  for (const key of Object.keys(INQUIRY_ERROR_MESSAGES)) {
    if (message.includes(key)) return INQUIRY_ERROR_MESSAGES[key];
  }
  return "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
