import { BOARD_CONFIGS, BOARD_KEYS, type BoardKey } from "@/lib/boardConfig";
import { boardPostHref } from "@/lib/publicBoards";

export const NOTIFICATION_RPC = {
  list: "notification_list",
  unreadCount: "notification_unread_count",
  markRead: "notification_mark_read",
  markAllRead: "notification_mark_all_read",
} as const;

export type NotificationKind = "comment" | "answer" | "like" | "follow" | "message";

// 구독(follow)·쪽지(message) 알림은 글이 없으므로 post_id / board_type / post_title 이 null 이다.
// 쪽지 알림은 dm_id 만 가지며 본문은 없다. dm_id 는 STEP 48 이전 notification_list() 에는 없으므로 생략될 수 있다.
// read_at 이 null 이면 읽지 않은 알림이다.
export type AppNotification = {
  id: number;
  kind: NotificationKind;
  actor_id: string;
  post_id: string | null;
  board_type: string | null;
  post_title: string | null;
  created_at: string;
  read_at: string | null;
  dm_id?: number | null;
};

export function isNotificationKind(value: unknown): value is NotificationKind {
  return value === "comment" || value === "answer" || value === "like" || value === "follow" || value === "message";
}

export function isAppNotification(value: unknown): value is AppNotification {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "number" ||
    !isNotificationKind(row.kind) ||
    typeof row.actor_id !== "string" ||
    typeof row.created_at !== "string" ||
    (row.read_at !== null && typeof row.read_at !== "string")
  ) {
    return false;
  }
  if (row.dm_id !== undefined && row.dm_id !== null && typeof row.dm_id !== "number") return false;
  if (row.kind === "message") {
    return row.post_id === null && row.board_type === null && row.post_title === null && typeof row.dm_id === "number";
  }
  if (row.dm_id !== undefined && row.dm_id !== null) return false;
  if (row.kind === "follow") return row.post_id === null && row.board_type === null && row.post_title === null;
  return typeof row.post_id === "string" && typeof row.board_type === "string" && typeof row.post_title === "string";
}

// '댓글' / '답변' label. '답변'은 DB 알림 종류(answer)에 대응하는 기존 표기이다.
export function notificationKindLabel(kind: NotificationKind): string {
  if (kind === "like") return "좋아요";
  if (kind === "follow") return "구독";
  if (kind === "message") return "쪽지";
  return kind === "answer" ? "답변" : BOARD_CONFIGS.free.commentLabel;
}

// 댓글·답변·좋아요는 원글(해당 공개 게시판)로, 구독은 구독한 회원의 프로필로, 쪽지는 쪽지 상세로 이동한다(열람 권한은 DB 가 다시 확인).
// 그 밖의 게시판은 링크가 없다.
export function notificationHref(
  row: Pick<AppNotification, "board_type" | "post_id"> & Partial<Pick<AppNotification, "kind" | "actor_id" | "dm_id">>,
): string | null {
  if (row.kind === "message") {
    return typeof row.dm_id === "number" && Number.isSafeInteger(row.dm_id) && row.dm_id > 0 ? `/messages/${row.dm_id}` : null;
  }
  if (row.kind === "follow") return row.actor_id ? `/profile/${encodeURIComponent(row.actor_id)}` : null;
  if (row.board_type === null || row.post_id === null) return null;
  return (BOARD_KEYS as readonly string[]).includes(row.board_type) ? boardPostHref(row.board_type as BoardKey, row.post_id) : null;
}

export function notificationText(nickname: string | undefined, kind: NotificationKind): string {
  const name = nickname ?? "회원";
  if (kind === "like") return `${name}님이 내 글에 좋아요를 눌렀습니다.`;
  if (kind === "follow") return `${name}님이 나를 구독했습니다.`;
  if (kind === "message") return `${name}님이 쪽지를 보냈습니다.`;
  return `${name}님이 내 글에 ${notificationKindLabel(kind)}을 남겼습니다.`;
}

export function isUnreadNotification(row: Pick<AppNotification, "read_at">): boolean {
  return row.read_at === null;
}

// notification_unread_count() 가 돌려준 값만 신뢰한다. 정수가 아니거나 음수이면 null(표시 안 함).
export function parseUnreadCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

// 상단 알림 아이콘 배지 문구. 0 이면 배지를 표시하지 않는다.
export function unreadBadgeText(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// Fixed Korean text only; raw database messages are never shown.
export function describeNotificationReadError(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "28000") return "로그인이 필요합니다.";
  return "읽음 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export function describeNotificationError(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "28000") return "로그인이 필요합니다.";
  return "알림을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
