// STEP 59: 광고 배너. 노출 여부 판단과 권한 검사는 모두 DB RPC 가 하며, 이 파일의 검증·파서는 화면 편의와 방어용이다.
export const ADS_RPC = {
  active: "ad_get_active",
  recordEvent: "ad_record_event",
  adminList: "admin_ad_list",
  adminSave: "admin_ad_save",
  adminSetState: "admin_ad_set_state",
  adminHistory: "admin_ad_history",
  adminSettingsSave: "admin_ad_settings_save",
  adminSetEnabled: "admin_ad_set_enabled",
  adminSetSlotEnabled: "admin_ad_set_slot_enabled",
  adminDelete: "admin_ad_delete",
  adminOrphanImages: "admin_ad_orphan_images",
  cheerList: "admin_cheer_list",
  cheerSave: "admin_cheer_save",
  cheerDelete: "admin_cheer_delete",
} as const;

export const AD_BUCKET = "ad-banners";
export const AD_DELETE_CONFIRM = "이 광고 배너를 삭제하시겠습니까? 삭제하면 광고가 더 이상 노출되지 않으며 복구할 수 없습니다.";
// 정지 이미지(JPG·PNG·정지 WebP)는 2MB, 움직이는 이미지(GIF·Animated WebP)는 5MB 까지.
export const AD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const AD_MOTION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const AD_IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
export const AD_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";
export const AD_MOTION_GUIDE =
  "움직이는 광고(GIF·Animated WebP)는 5MB 이하로 올려 주세요. 1초에 3번 넘게 번쩍이는 화면이나 빠른 장면 전환은 피하고, 반복은 파일 자체의 설정을 따르므로 2~3회 반복 후 정지되도록 직접 제작해 주세요. 화면 움직임 줄이기 설정을 쓰는 회원에게는 첫 장면만 정지 이미지로 보입니다.";
export const AD_CACHE_MS = 60_000;

export const AD_PLACEMENTS = [
  { value: "pc_top", label: "PC 상단 슬림 배너", device: "pc", hint: "권장 1200×80 안팎의 가로로 긴 이미지" },
  { value: "pc_center", label: "PC 중앙 (홈 상단 콘텐츠 위)", device: "pc", hint: "권장 가로 3:1 안팎" },
  { value: "pc_side", label: "PC 우측 사이드바", device: "pc", hint: "권장 240×300 안팎 (1280px 이상 화면에만 표시)" },
  { value: "pc_bottom", label: "PC 하단 배너", device: "pc", hint: "권장 1200×120 안팎" },
  { value: "m_top", label: "모바일 중앙 상단", device: "mobile", hint: "권장 가로 4:1 안팎" },
  { value: "mobile_infeed", label: "모바일 인피드 (게시글 15개마다)", device: "mobile", hint: "권장 가로 4:1 안팎 · 같은 광고가 여러 위치에 순환 노출" },
] as const;
export type AdPlacement = (typeof AD_PLACEMENTS)[number]["value"];

// 모바일 피드 인피드 광고: 누적 게시글 15개마다 1개. 광고는 게시글 목록 데이터에 섞지 않고 화면 행으로만 끼워 넣는다.
export const INFEED_INTERVAL = 15;
export type InfeedRow<T> = { type: "post"; post: T } | { type: "ad"; slot: number };

// offset: 이 목록 앞에 이미 나온(이전 페이지의) 게시글 수. 광고 칸 번호(slot)는 목록 전체 기준이라 페이지가 달라도 중복되지 않는다.
export function buildInfeedRows<T>(posts: readonly T[], offset = 0): InfeedRow<T>[] {
  const start = Math.max(0, Math.trunc(offset));
  const rows: InfeedRow<T>[] = [];
  posts.forEach((post, index) => {
    rows.push({ type: "post", post });
    const count = start + index + 1;
    if (count % INFEED_INTERVAL === 0) rows.push({ type: "ad", slot: count / INFEED_INTERVAL - 1 });
  });
  return rows;
}

// 광고 상품 하나를 여러 칸에 쓰지 않고, 노출 중인 인피드 광고를 칸 번호 순서대로 돌려 쓴다. 광고가 없으면 null.
export function pickInfeedAd(ads: readonly ActiveAd[], slot: number): ActiveAd | null {
  const list = ads.filter((ad) => ad.placement === "mobile_infeed");
  if (list.length === 0 || !Number.isInteger(slot) || slot < 0) return null;
  return list[slot % list.length];
}

export function isAdPlacement(value: unknown): value is AdPlacement {
  return AD_PLACEMENTS.some((item) => item.value === value);
}

export function placementLabel(value: string): string {
  return AD_PLACEMENTS.find((item) => item.value === value)?.label ?? "알 수 없음";
}

export const AD_STATE_LABELS: Record<string, string> = {
  live: "노출 중",
  scheduled: "노출 예정",
  ended: "기간 종료",
  stopped: "즉시 중단",
  inactive: "비활성",
};

export const AD_HISTORY_LABELS: Record<string, string> = {
  create: "등록",
  update: "수정",
  stop: "즉시 중단",
  resume: "중단 해제",
  activate: "활성화",
  deactivate: "비활성화",
  delete: "삭제",
};

// 상단 슬림 배너에서 광고 대신 보여 주는 응원 문구. 광고가 아님을 화면에서 따로 표시한다.
export const CHEER_MESSAGES = [
  "오늘도 이용해 주셔서 감사합니다.",
  "회원님의 하루가 조금 더 가벼워지길 응원합니다.",
  "작은 나눔이 다른 회원에게 큰 힘이 됩니다.",
  "수고 많으셨습니다. 잠깐 쉬어 가세요.",
] as const;

export const CHEER_MAX_LENGTH = 60;
export const CHEER_MAX_COUNT = 20;
// 문구가 여러 개일 때 5~7초 간격으로 부드럽게 바꿔 보여 준다.
export const CHEER_ROTATE_MS = 6000;

export type ActiveAd = {
  id: number;
  title: string;
  advertiserName: string;
  imagePath: string;
  linkUrl: string;
  placement: AdPlacement;
};
export type ActiveAds = { topCheerRatio: number; adsEnabled: boolean; ads: ActiveAd[] };

const LINK_PATTERN = /^https?:\/\/[^\s<>"]+$/i;
const IMAGE_PATH_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$/;
export function isSafeAdLink(value: unknown): value is string {
  return typeof value === "string" && value.length <= 500 && LINK_PATTERN.test(value);
}

export function isAdImagePath(value: unknown): value is string {
  return typeof value === "string" && IMAGE_PATH_PATTERN.test(value);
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

// 형식이 맞지 않거나 위험한 링크·경로를 가진 광고는 버린다(잘못된 광고를 노출하느니 아무것도 보이지 않는 편이 안전하다).
// 전체 광고 사용이 켜져 있다고 명시된 응답(ads_enabled === true)만 광고를 인정한다. 값이 없거나 형식이 다르면 OFF 로 본다.
export function parseActiveAds(data: unknown): ActiveAds | null {
  const root = record(data);
  if (!root || !Array.isArray(root.ads)) return null;
  const ratio = int(root.top_cheer_ratio);
  const topCheerRatio = ratio === null ? 100 : Math.min(Math.max(ratio, 0), 100);
  const adsEnabled = root.ads_enabled === true;
  if (!adsEnabled) return { topCheerRatio, adsEnabled: false, ads: [] };
  const ads: ActiveAd[] = [];
  const seen = new Set<string>();
  const seenIds = new Set<number>();
  for (const raw of root.ads) {
    const row = record(raw);
    if (!row) continue;
    const id = int(row.id);
    const title = text(row.title);
    const advertiserName = text(row.advertiser_name);
    const imagePath = row.image_path;
    const linkUrl = row.link_url;
    const placement = row.placement;
    if (id === null || !title || !advertiserName || !isAdImagePath(imagePath) || !isSafeAdLink(linkUrl) || !isAdPlacement(placement)) continue;
    if (placement === "mobile_infeed" ? seenIds.has(id) : seen.has(placement)) continue;
    seenIds.add(id);
    seen.add(placement);
    ads.push({ id, title, advertiserName, imagePath, linkUrl, placement });
  }
  return { topCheerRatio, adsEnabled: true, ads };
}

export type AdminAd = {
  id: number;
  title: string;
  advertiserName: string;
  imagePath: string;
  linkUrl: string;
  placement: AdPlacement;
  startsAt: string;
  endsAt: string;
  isActive: boolean;
  stoppedAt: string | null;
  priority: number;
  sortOrder: number;
  state: string;
  impressions: number;
  clicks: number;
  impressions7d: number;
  clicks7d: number;
};
export type AdSlotSettings = Record<AdPlacement, boolean>;
export type AdminAdList = { topCheerRatio: number; adsEnabled: boolean; slots: AdSlotSettings; ads: AdminAd[] };

// 위치별 스위치 상태. 값이 없거나 true 가 아니면 OFF 로 본다(기본 OFF).
export function parseAdSlots(value: unknown): AdSlotSettings {
  const root = record(value);
  const slots = {} as AdSlotSettings;
  for (const item of AD_PLACEMENTS) slots[item.value] = root?.[item.value] === true;
  return slots;
}

export function parseAdminAds(data: unknown): AdminAdList | null {
  const root = record(data);
  if (!root || !Array.isArray(root.ads)) return null;
  const ads: AdminAd[] = [];
  for (const raw of root.ads) {
    const row = record(raw);
    if (!row) continue;
    const id = int(row.id);
    const title = text(row.title);
    const advertiserName = text(row.advertiser_name);
    const imagePath = text(row.image_path);
    const linkUrl = text(row.link_url);
    const startsAt = text(row.starts_at);
    const endsAt = text(row.ends_at);
    const state = text(row.state);
    if (id === null || !title || !advertiserName || !imagePath || !linkUrl || !startsAt || !endsAt || !state || !isAdPlacement(row.placement)) continue;
    ads.push({
      id,
      title,
      advertiserName,
      imagePath,
      linkUrl,
      placement: row.placement,
      startsAt,
      endsAt,
      isActive: row.is_active === true,
      stoppedAt: text(row.stopped_at),
      priority: int(row.priority) ?? 0,
      sortOrder: int(row.sort_order) ?? 0,
      state,
      impressions: int(row.impressions) ?? 0,
      clicks: int(row.clicks) ?? 0,
      impressions7d: int(row.impressions_7d) ?? 0,
      clicks7d: int(row.clicks_7d) ?? 0,
    });
  }
  const ratio = int(root.top_cheer_ratio);
  return { topCheerRatio: ratio === null ? 100 : Math.min(Math.max(ratio, 0), 100), adsEnabled: root.ads_enabled === true, slots: parseAdSlots(root.slots), ads };
}

export type AdHistoryItem = { id: number; action: string; actorNickname: string | null; createdAt: string; title: string | null; placement: string | null };

export function parseAdHistory(data: unknown): AdHistoryItem[] {
  if (!Array.isArray(data)) return [];
  const items: AdHistoryItem[] = [];
  for (const raw of data) {
    const row = record(raw);
    const id = row ? int(row.id) : null;
    const action = row ? text(row.action) : null;
    const createdAt = row ? text(row.created_at) : null;
    if (!row || id === null || !action || !createdAt) continue;
    items.push({ id, action, actorNickname: text(row.actor_nickname), createdAt, title: text(row.title), placement: text(row.placement) });
  }
  return items;
}

export function ctr(impressions: number, clicks: number): string {
  if (impressions <= 0) return "-";
  return `${((clicks / impressions) * 100).toFixed(1)}%`;
}

// ---- 한국 시간(KST, UTC+9) 입력·표시. 서버는 timestamptz 로 저장하므로 브라우저 시간대와 무관하게 항상 KST 로 해석한다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const KST_INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function kstInputToIso(value: string): string | null {
  if (!KST_INPUT.test(value)) return null;
  const date = new Date(`${value}:00+09:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function isoToKstInput(iso: string): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "";
  return new Date(time + KST_OFFSET_MS).toISOString().slice(0, 16);
}

export function formatKst(iso: string | null | undefined): string {
  if (!iso) return "-";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "-";
  return `${new Date(time + KST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")} (KST)`;
}

export type AdFormInput = {
  title: string;
  advertiserName: string;
  linkUrl: string;
  placement: string;
  startsAt: string;
  endsAt: string;
  imagePath: string | null;
  priority: string;
  sortOrder: string;
};

export type AdFormValue = {
  title: string;
  advertiserName: string;
  linkUrl: string;
  placement: AdPlacement;
  startsAtIso: string;
  endsAtIso: string;
  imagePath: string;
  priority: number;
  sortOrder: number;
};

export function validateAdForm(input: AdFormInput): { ok: true; value: AdFormValue } | { ok: false; message: string } {
  const title = input.title.trim();
  const advertiserName = input.advertiserName.trim();
  const linkUrl = input.linkUrl.trim();
  if (title.length < 1 || title.length > 80) return { ok: false, message: "광고 제목은 1~80자로 입력해 주세요." };
  if (advertiserName.length < 1 || advertiserName.length > 40) return { ok: false, message: "광고주 표시명은 1~40자로 입력해 주세요." };
  if (!isSafeAdLink(linkUrl)) return { ok: false, message: "이동 URL 은 http:// 또는 https:// 로 시작하는 주소만 사용할 수 있습니다." };
  if (!isAdPlacement(input.placement)) return { ok: false, message: "노출 위치를 선택해 주세요." };
  const startsAtIso = kstInputToIso(input.startsAt);
  const endsAtIso = kstInputToIso(input.endsAt);
  if (!startsAtIso || !endsAtIso) return { ok: false, message: "시작·종료 일시를 한국 시간으로 입력해 주세요." };
  if (new Date(endsAtIso).getTime() <= new Date(startsAtIso).getTime()) return { ok: false, message: "종료 일시는 시작 일시보다 뒤여야 합니다." };
  if (!input.imagePath || !isAdImagePath(input.imagePath)) return { ok: false, message: "광고 이미지를 업로드해 주세요." };
  const priority = Number(input.priority === "" ? "0" : input.priority);
  const sortOrder = Number(input.sortOrder === "" ? "0" : input.sortOrder);
  if (!Number.isInteger(priority) || Math.abs(priority) > 1000 || !Number.isInteger(sortOrder) || Math.abs(sortOrder) > 1000) {
    return { ok: false, message: "우선순위와 노출 순서는 -1000~1000 사이 정수여야 합니다." };
  }
  return { ok: true, value: { title, advertiserName, linkUrl, placement: input.placement, startsAtIso, endsAtIso, imagePath: input.imagePath, priority, sortOrder } };
}

// 업로드 전 확인: 형식·크기와 파일 머리글(매직 바이트). 서버(Storage 버킷 제한·RPC 존재 확인)가 다시 검사한다.
export function detectAdImageType(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | "image/gif" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

// WebP 가 움직이는 이미지인지: 확장 형식(VP8X) 머리글의 애니메이션 비트(0x02)를 본다. 변환·재인코딩 없이 원본 파일을 그대로 올린다.
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 21 &&
    bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58 &&
    (bytes[20] & 0x02) !== 0
  );
}

// 형식별 업로드 한도(바이트). GIF 는 움직이는 이미지로 보고 5MB, WebP 는 애니메이션일 때만 5MB, JPG·PNG 는 2MB.
export function adImageMaxBytes(mime: string, head: Uint8Array): number {
  if (mime === "image/gif") return AD_MOTION_IMAGE_MAX_BYTES;
  if (mime === "image/webp" && isAnimatedWebp(head)) return AD_MOTION_IMAGE_MAX_BYTES;
  return AD_IMAGE_MAX_BYTES;
}

// 방문자 응답의 활성 응원 문구. 필드가 없으면(null) 이전 서버 응답이므로 호출 쪽이 기본 문구를 쓰고, 빈 배열이면 문구 없음이다.
export function parseCheerMessages(data: unknown): string[] | null {
  const raw = record(data)?.cheer_messages;
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const message = item.trim();
    if (message.length < 2 || message.length > CHEER_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(message)) continue;
    out.push(message);
    if (out.length >= CHEER_MAX_COUNT) break;
  }
  return out;
}

export type AdminCheer = { id: number; message: string; sortOrder: number; isActive: boolean };
export type AdminCheerHistory = { id: number; cheerId: number; action: string; message: string; actorNickname: string; createdAt: string };

export function parseAdminCheers(data: unknown): { items: AdminCheer[]; history: AdminCheerHistory[] } | null {
  const root = record(data);
  if (!root || !Array.isArray(root.items)) return null;
  const items: AdminCheer[] = [];
  for (const raw of root.items) {
    const row = record(raw);
    if (!row) continue;
    const id = int(row.id);
    const message = text(row.message);
    const sortOrder = int(row.sort_order);
    if (id === null || message === null || sortOrder === null) continue;
    items.push({ id, message, sortOrder, isActive: row.is_active === true });
  }
  const history: AdminCheerHistory[] = [];
  for (const raw of Array.isArray(root.history) ? root.history : []) {
    const row = record(raw);
    if (!row) continue;
    const id = int(row.id);
    const cheerId = int(row.cheer_id);
    const action = text(row.action);
    const createdAt = text(row.created_at);
    if (id === null || cheerId === null || !action || !createdAt) continue;
    history.push({ id, cheerId, action, message: text(row.message) ?? "", actorNickname: text(row.actor_nickname) ?? "알 수 없음", createdAt });
  }
  return { items, history };
}

export function validateCheerInput(messageRaw: string, sortOrderRaw: string): { ok: true; message: string; sortOrder: number } | { ok: false; message: string } {
  const message = messageRaw.trim();
  if (message.length < 2 || message.length > CHEER_MAX_LENGTH) return { ok: false, message: `응원 문구는 2~${CHEER_MAX_LENGTH}자로 입력해 주세요.` };
  if (/[\u0000-\u001f\u007f]/.test(message)) return { ok: false, message: "줄바꿈·제어 문자는 사용할 수 없습니다." };
  const sortOrder = Number(sortOrderRaw === "" ? "0" : sortOrderRaw);
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 1000) return { ok: false, message: "표시 순서는 -1000~1000 사이 정수여야 합니다." };
  return { ok: true, message, sortOrder };
}

const AD_ERROR_MESSAGES: Record<string, string> = {
  cheer_invalid: "응원 문구는 2~60자, 표시 순서는 -1000~1000 정수여야 합니다.",
  cheer_limit: "응원 문구는 최대 20개까지 등록할 수 있습니다.",
  cheer_not_found: "응원 문구를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.",
  cheer_messages_message_uniq: "이미 같은 응원 문구가 등록되어 있습니다.",
  ads_admin_only: "관리자만 사용할 수 있습니다.",
  ads_member_only: "승인된 회원만 사용할 수 있습니다.",
  ad_text_invalid: "광고 제목·광고주 표시명을 확인해 주세요.",
  ad_placement_invalid: "노출 위치가 올바르지 않습니다.",
  ad_link_invalid: "이동 URL 은 http:// 또는 https:// 주소만 사용할 수 있습니다.",
  ad_period_invalid: "시작·종료 일시를 확인해 주세요.",
  ad_order_invalid: "우선순위와 노출 순서는 -1000~1000 사이 정수여야 합니다.",
  ad_image_invalid: "광고 이미지를 찾을 수 없습니다. 다시 업로드해 주세요.",
  ad_not_found: "광고를 찾을 수 없습니다.",
  ad_invalid: "요청 값이 올바르지 않습니다.",
};

export function describeAdError(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : "";
  for (const key of Object.keys(AD_ERROR_MESSAGES)) {
    if (message.includes(key)) return AD_ERROR_MESSAGES[key];
  }
  return "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

// 상단 슬림 배너: 노출 대상이 광고 하나뿐일 때 응원 문구와 광고 중 무엇을 보일지 정한다. ratio = 응원 문구 비율(%).
export function pickTopSlot(ratio: number, hasAd: boolean, random: number): "cheer" | "ad" {
  if (!hasAd) return "cheer";
  if (ratio >= 100) return "cheer";
  if (ratio <= 0) return "ad";
  return random * 100 < ratio ? "cheer" : "ad";
}
