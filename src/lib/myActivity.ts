import type { SupabaseClient } from "@supabase/supabase-js";
import { clampPage, getPageRange, getTotalPages } from "@/lib/pagination";
import { boardLabel, boardPostHref, PROFILE_BOARD_TYPES } from "@/lib/publicBoards";

// 나의 공간·공개 프로필이 함께 쓰는 활동 목록 조회 로직(화면과 분리).
export const ACTIVITY_PAGE_SIZE = 10;

export const ACTIVITY_RPC = {
  likedPosts: "activity_liked_posts",
  comments: "activity_comments",
} as const;

export const ACTIVITY_TABS = [
  { key: "liked", label: "좋아요한 글" },
  { key: "posts", label: "작성한 글" },
  { key: "comments", label: "작성한 댓글" },
] as const;

export type ActivityKind = (typeof ACTIVITY_TABS)[number]["key"];

export function parseActivityKind(value: string | null | undefined): ActivityKind {
  return ACTIVITY_TABS.some((tab) => tab.key === value) ? (value as ActivityKind) : "liked";
}

// 화면이 그대로 그리는 공통 항목. 종류마다 DB 행 모양이 달라도 여기서 한 번만 변환한다.
export type ActivityItem = {
  key: string;
  title: string;
  boardLabel: string;
  href: string | null;
  createdAt: string | null;
  datePrefix?: string;
  excerpt?: string;
  authorId?: string;
};

export type ActivityPage = { items: ActivityItem[]; total: number; page: number };

type LikedRow = {
  post_id: string;
  title: string;
  board_type: string;
  liked_at: string | null;
  author_id: string;
  total_count: number;
};

type CommentRow = {
  comment_id: string;
  post_id: string;
  content: string;
  created_at: string;
  post_title: string;
  board_type: string;
  total_count: number;
};

type PostRow = { id: string; title: string; board_type: string; created_at: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const isStr = (value: unknown): value is string => typeof value === "string";

export function isLikedRow(value: unknown): value is LikedRow {
  return (
    isObject(value) &&
    isStr(value.post_id) &&
    isStr(value.title) &&
    isStr(value.board_type) &&
    (value.liked_at === null || isStr(value.liked_at)) &&
    isStr(value.author_id) &&
    typeof value.total_count === "number"
  );
}

export function isCommentRow(value: unknown): value is CommentRow {
  return (
    isObject(value) &&
    isStr(value.comment_id) &&
    isStr(value.post_id) &&
    isStr(value.content) &&
    isStr(value.created_at) &&
    isStr(value.post_title) &&
    isStr(value.board_type) &&
    typeof value.total_count === "number"
  );
}

export function isPostRow(value: unknown): value is PostRow {
  return isObject(value) && isStr(value.id) && isStr(value.title) && isStr(value.board_type) && isStr(value.created_at);
}

// 공개 게시판이 아닌 행은 DB 가 이미 걸렀더라도 한 번 더 버린다(다른 게시판 값이 섞여도 목록에 나오지 않음).
function isPublicBoard(boardType: string): boolean {
  return (PROFILE_BOARD_TYPES as readonly string[]).includes(boardType);
}

export function likedToItems(rows: LikedRow[]): ActivityItem[] {
  return rows
    .filter((row) => isPublicBoard(row.board_type))
    .map((row) => ({
      key: `liked:${row.post_id}`,
      title: row.title,
      boardLabel: boardLabel(row.board_type),
      href: boardPostHref(row.board_type, row.post_id),
      createdAt: row.liked_at,
      datePrefix: "좋아요 ",
      authorId: row.author_id,
    }));
}

export function commentsToItems(rows: CommentRow[]): ActivityItem[] {
  return rows
    .filter((row) => isPublicBoard(row.board_type))
    .map((row) => ({
      key: `comment:${row.comment_id}`,
      title: row.post_title,
      boardLabel: boardLabel(row.board_type),
      href: boardPostHref(row.board_type, row.post_id),
      createdAt: row.created_at,
      excerpt: row.content,
    }));
}

export function postsToItems(rows: PostRow[]): ActivityItem[] {
  return rows
    .filter((row) => isPublicBoard(row.board_type))
    .map((row) => ({
      key: `post:${row.id}`,
      title: row.title,
      boardLabel: boardLabel(row.board_type),
      href: boardPostHref(row.board_type, row.id),
      createdAt: row.created_at,
    }));
}

// DB 오류 문구는 그대로 보여주지 않고 고정 문구로 바꾼다.
export function describeActivityError(error: unknown): string {
  const code = isObject(error) && isStr(error.code) ? error.code : "";
  const message = isObject(error) && isStr(error.message) ? error.message : "";
  if (code === "28000" || message.includes("activity_login_required")) return "로그인이 필요합니다.";
  if (message.includes("activity_teacher_required") || code === "42501") {
    return "이용 권한이 있는 회원만 활동 목록을 볼 수 있습니다.";
  }
  if (message.includes("activity_invalid")) return "요청 값이 올바르지 않습니다.";
  return "활동 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

// 내가 좋아요한 공개 게시글. 대상 회원 ID 를 보내지 않는다(DB 가 auth.uid() 로만 판단).
export async function fetchLikedPosts(supabase: SupabaseClient, page: number): Promise<ActivityPage> {
  const { data, error } = await supabase.rpc(ACTIVITY_RPC.likedPosts, { p_page: page });
  if (error) throw error;
  if (!Array.isArray(data) || !data.every(isLikedRow)) throw new Error("activity_invalid_response");
  const total = data[0]?.total_count ?? 0;
  return { items: likedToItems(data), total, page: clampPage(page, total, ACTIVITY_PAGE_SIZE) };
}

// 회원이 공개 게시글에 작성한 댓글. 내 공간(내 ID)과 STEP 51 프로필(해당 회원 ID)에서 공용으로 쓴다.
export async function fetchPublicComments(supabase: SupabaseClient, userId: string, page: number): Promise<ActivityPage> {
  const { data, error } = await supabase.rpc(ACTIVITY_RPC.comments, { p_user_id: userId, p_page: page });
  if (error) throw error;
  if (!Array.isArray(data) || !data.every(isCommentRow)) throw new Error("activity_invalid_response");
  const total = data[0]?.total_count ?? 0;
  return { items: commentsToItems(data), total, page: clampPage(page, total, ACTIVITY_PAGE_SIZE) };
}

// 회원이 공개 게시판에 작성한 게시글. 프로필과 같은 allowlist 직접 조회이며 SQL 이 필요 없다.
export async function fetchPublicPosts(supabase: SupabaseClient, userId: string, page: number): Promise<ActivityPage> {
  const base = () => supabase.from("posts").select("id, title, board_type, created_at", { count: "exact" });
  const counted = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .in("board_type", PROFILE_BOARD_TYPES)
    .eq("author_id", userId);
  if (counted.error) throw counted.error;
  const total = counted.count ?? 0;
  const safePage = clampPage(page, total, ACTIVITY_PAGE_SIZE);
  if (total === 0) return { items: [], total: 0, page: 1 };

  const { from, to } = getPageRange(safePage, ACTIVITY_PAGE_SIZE);
  const { data, error } = await base()
    .in("board_type", PROFILE_BOARD_TYPES)
    .eq("author_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  if (error) throw error;
  if (!Array.isArray(data) || !data.every(isPostRow)) throw new Error("activity_invalid_response");
  return { items: postsToItems(data), total, page: safePage };
}

export function activityTotalPages(total: number): number {
  return getTotalPages(total, ACTIVITY_PAGE_SIZE);
}

export function myActivityHref(kind?: ActivityKind): string {
  return kind && kind !== "liked" ? `/my-activity?tab=${kind}` : "/my-activity";
}
