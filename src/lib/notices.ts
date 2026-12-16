// STEP 59: 공지사항. 게시 여부·기간·권한 판단은 DB RPC 가 하며, 이 파일은 상수와 응답 파서만 둔다.
export const NOTICE_RPC = {
  list: "notice_list",
  get: "notice_get",
  adminList: "admin_notice_list",
  adminGet: "admin_notice_get",
  adminSave: "admin_notice_save",
  adminSetPublished: "admin_notice_set_published",
  globalList: "notice_global_list",
  adminSetGlobal: "admin_notice_set_global",
} as const;

export const NOTICE_PAGE_SIZE = 20;
export const NOTICE_TITLE_MIN = 2;
export const NOTICE_TITLE_MAX = 100;
export const NOTICE_PIN_LIMIT = 3;
export const NOTICE_GLOBAL_LIMIT = 2;
export const NOTICE_GLOBAL_CACHE_MS = 60_000;

export const NOTICE_STATE_LABELS: Record<string, string> = {
  draft: "비게시(임시저장)",
  scheduled: "게시 예정",
  live: "게시 중",
  expired: "게시 기간 종료",
};

export type NoticeListItem = { id: number; title: string; isPinned: boolean; isGlobal: boolean; publishedAt: string | null };
export type NoticeList = { total: number; items: NoticeListItem[] };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function parseNoticeList(data: unknown): NoticeList | null {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return null;
  const items: NoticeListItem[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const title = row ? text(row.title) : null;
    if (!row || id === null || !title) continue;
    items.push({ id, title, isPinned: row.is_pinned === true, isGlobal: row.is_global === true, publishedAt: text(row.published_at) });
  }
  return { total: int(root.total) ?? items.length, items };
}

export type GlobalNotice = { id: number; title: string; publishedAt: string | null };

// 전체 공지는 최대 NOTICE_GLOBAL_LIMIT 개만 받아들이고, 게시글 목록 데이터와는 섞지 않는다.
export function parseGlobalNotices(data: unknown): GlobalNotice[] {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return [];
  const items: GlobalNotice[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const title = row ? text(row.title) : null;
    if (!row || id === null || !title) continue;
    items.push({ id, title, publishedAt: text(row.published_at) });
    if (items.length >= NOTICE_GLOBAL_LIMIT) break;
  }
  return items;
}

export type NoticeDetail = { id: number; title: string; contentRich: unknown; isPinned: boolean; isGlobal: boolean; publishedAt: string | null };

export function parseNoticeDetail(data: unknown): NoticeDetail | null {
  const row = record(data);
  const id = row ? int(row.id) : null;
  const title = row ? text(row.title) : null;
  if (!row || id === null || !title) return null;
  return { id, title, contentRich: row.content_rich ?? null, isPinned: row.is_pinned === true, isGlobal: row.is_global === true, publishedAt: text(row.published_at) };
}

export type AdminNoticeItem = {
  id: number;
  title: string;
  isPinned: boolean;
  isGlobal: boolean;
  globalOrder: number;
  isPublished: boolean;
  visibleFrom: string | null;
  visibleUntil: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  state: string;
};
export type AdminNoticeList = { total: number; items: AdminNoticeItem[] };

export function parseAdminNoticeList(data: unknown): AdminNoticeList | null {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return null;
  const items: AdminNoticeItem[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const title = row ? text(row.title) : null;
    const state = row ? text(row.state) : null;
    if (!row || id === null || !title || !state) continue;
    items.push({
      id,
      title,
      isPinned: row.is_pinned === true,
      isGlobal: row.is_global === true,
      globalOrder: int(row.global_order) ?? 1,
      isPublished: row.is_published === true,
      visibleFrom: text(row.visible_from),
      visibleUntil: text(row.visible_until),
      publishedAt: text(row.published_at),
      updatedAt: text(row.updated_at),
      state,
    });
  }
  return { total: int(root.total) ?? items.length, items };
}

export type AdminNoticeDetail = {
  id: number;
  title: string;
  contentRich: unknown;
  isPinned: boolean;
  isGlobal: boolean;
  globalOrder: number;
  isPublished: boolean;
  visibleFrom: string | null;
  visibleUntil: string | null;
};

export function parseAdminNoticeDetail(data: unknown): AdminNoticeDetail | null {
  const row = record(data);
  const id = row ? int(row.id) : null;
  const title = row ? text(row.title) : null;
  if (!row || id === null || !title) return null;
  return {
    id,
    title,
    contentRich: row.content_rich ?? null,
    isPinned: row.is_pinned === true,
    isGlobal: row.is_global === true,
    globalOrder: int(row.global_order) ?? 1,
    isPublished: row.is_published === true,
    visibleFrom: text(row.visible_from),
    visibleUntil: text(row.visible_until),
  };
}

const NOTICE_ERROR_MESSAGES: Record<string, string> = {
  notice_admin_only: "관리자만 사용할 수 있습니다.",
  notice_member_only: "승인된 회원만 볼 수 있습니다.",
  notice_not_found: "공지사항을 찾을 수 없습니다.",
  notice_title_invalid: "제목은 2~100자로 입력해 주세요.",
  notice_content_invalid: "본문을 확인해 주세요. 공지에는 이미지와 동영상을 넣을 수 없습니다.",
  notice_period_invalid: "게시 종료 일시는 시작 일시보다 뒤여야 합니다.",
  notice_pin_limit: `상단 고정 공지는 최대 ${NOTICE_PIN_LIMIT}개입니다. 다른 공지의 고정을 먼저 해제해 주세요.`,
  notice_global_limit: `게시 중이거나 예정인 전체 공지는 최대 ${NOTICE_GLOBAL_LIMIT}개입니다. 다른 전체 공지를 먼저 해제해 주세요.`,
  notice_type_invalid: "중요 공지와 전체 공지는 동시에 지정할 수 없습니다. 공지 유형을 하나만 선택해 주세요.",
};

export function describeNoticeError(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : "";
  for (const key of Object.keys(NOTICE_ERROR_MESSAGES)) {
    if (message.includes(key)) return NOTICE_ERROR_MESSAGES[key];
  }
  return "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
