// STEP 55: 댓글 사진 클라이언트 보조. 업로드·삭제는 모두 서버 라우트(/api/comment-images)가 처리한다.
import { createClient } from "@/lib/supabase/client";
import { COMMENT_IMAGE_MAX_BYTES, type CommentImageKind } from "@/lib/commentImageConfig";

export { COMMENT_IMAGE_ACCEPT, COMMENT_IMAGE_BUCKETS, COMMENT_IMAGE_MAX_BYTES, type CommentImageKind } from "@/lib/commentImageConfig";

const EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);

export function validateCommentImage(file: File): string | null {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!EXTENSIONS.has(extension)) return "JPG, PNG, WEBP 이미지만 첨부할 수 있습니다.";
  if (file.size < 1 || file.size > COMMENT_IMAGE_MAX_BYTES) return "사진은 8MB 이하여야 합니다.";
  return null;
}

async function accessToken(): Promise<string> {
  const { data } = await createClient().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
  return token;
}

async function call(init: RequestInit): Promise<{ removed?: number; path?: string }> {
  const response = await fetch("/api/comment-images", { ...init, cache: "no-store" });
  const result: { ok?: boolean; message?: string; removed?: number; path?: string } = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(result.message || `HTTP ${response.status}`);
  return result;
}

export async function uploadCommentImage(kind: CommentImageKind, commentId: string | number, file: File): Promise<void> {
  const form = new FormData();
  form.append("kind", kind);
  form.append("commentId", String(commentId));
  form.append("file", file);
  await call({ method: "POST", headers: { Authorization: `Bearer ${await accessToken()}` }, body: form });
}

// 댓글 삭제 전에 호출한다. 사진이 없으면 아무것도 하지 않는다.
export async function removeCommentImage(kind: CommentImageKind, commentId: string | number): Promise<void> {
  await call({
    method: "DELETE",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ kind, commentId: String(commentId) }),
  });
}

// 글·댓글 삭제 뒤(관리자 삭제·연쇄 삭제로 남은 파일 포함) DB 정리 큐를 서버가 처리하게 한다. 실패해도 무시한다.
export async function requestFileCleanup(): Promise<void> {
  try {
    await call({ method: "PATCH", headers: { Authorization: `Bearer ${await accessToken()}` } });
  } catch {
    // 큐에 남아 다음 정리 때 다시 처리된다.
  }
}

// 글 삭제 전에 호출한다(그 글 모든 댓글의 사진 정리).
export async function removeCommentImagesForPost(kind: CommentImageKind, postId: string | number): Promise<void> {
  await call({
    method: "DELETE",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ kind, postId: String(postId) }),
  });
}
