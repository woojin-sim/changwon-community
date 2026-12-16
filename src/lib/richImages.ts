// STEP 55: 본문 이미지 편집 보조. 아직 올라가지 않은 이미지는 글 저장 전까지 이 브라우저 메모리에만 둔다.
import { sanitizeRichDoc, type RichDoc, type RichNode } from "@/lib/richContent";

export const BODY_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
export const BODY_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const BODY_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);

type Pending = { file: File; url: string };
const pending = new Map<string, Pending>();

export function validateBodyImage(file: File): string | null {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!BODY_IMAGE_EXTENSIONS.has(extension)) return "JPG, PNG, WEBP 이미지만 넣을 수 있습니다.";
  if (file.size < 1 || file.size > BODY_IMAGE_MAX_BYTES) return "이미지는 10MB 이하여야 합니다.";
  return null;
}

export function registerPendingImage(file: File): string {
  const id = crypto.randomUUID();
  pending.set(id, { file, url: URL.createObjectURL(file) });
  return id;
}

export function getPendingImage(id: string | null | undefined): Pending | null {
  return id ? pending.get(id) ?? null : null;
}

export function releasePendingImages(ids: Iterable<string>) {
  for (const id of ids) {
    const entry = pending.get(id);
    if (entry) URL.revokeObjectURL(entry.url);
    pending.delete(id);
  }
}

export function collectImagePaths(doc: RichDoc | null): string[] {
  const paths: string[] = [];
  const walk = (nodes: RichNode[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === "image" && node.attrs?.path) paths.push(node.attrs.path);
      walk(node.content);
    }
  };
  walk(doc?.content);
  return paths;
}

export function pendingImageIds(doc: RichDoc | null): string[] {
  const ids: string[] = [];
  const walk = (nodes: RichNode[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === "image" && node.attrs?.pendingId) ids.push(node.attrs.pendingId);
      walk(node.content);
    }
  };
  walk(doc?.content);
  return ids;
}

export type UploadImage = (file: File) => Promise<string>;

// 기존 첨부 업로드 API 를 그대로 사용해 파일 1개를 올리고 저장 경로를 돌려준다.
export async function uploadPostAttachment(postId: string, file: File, accessToken: string): Promise<string> {
  const form = new FormData();
  form.append("postId", postId);
  form.append("file", file);
  const response = await fetch("/api/post-attachments/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    cache: "no-store",
  });
  const result: { ok?: boolean; message?: string; path?: string } = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true || typeof result.path !== "string") {
    throw new Error(`${file.name} 업로드 실패: ${result.message || `HTTP ${response.status}`}`);
  }
  return result.path;
}

// 편집 중인 본문(pendingId 포함)의 이미지를 순서대로 올리고, 저장 가능한 본문(경로만 포함)과 실패 목록을 돌려준다.
// 업로드 자체는 기존 /api/post-attachments/upload 가 검증·예약한다(개수·용량·승인 회원·본인 글).
export async function uploadPendingImages(
  doc: RichDoc | null,
  upload: UploadImage
): Promise<{ doc: RichDoc | null; failures: string[] }> {
  const resolve: Record<string, string> = {};
  const failures: string[] = [];
  for (const id of pendingImageIds(doc)) {
    const entry = pending.get(id);
    if (!entry) continue;
    try {
      resolve[id] = await upload(entry.file);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : `${entry.file.name} 업로드 실패`);
    }
  }
  return { doc: doc ? sanitizeRichDoc(doc, { resolve }) : null, failures };
}
