import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createStorageAdminClient } from "@/lib/supabase/storage-admin";
import { legacyApiBlocked } from "@/lib/legacyApiGate";
import { processStorageCleanup } from "@/lib/storageCleanup";
import { AVATAR_MIME, avatarTypeFromFilename, avatarTypeFromMime, sanitizeAvatarImage } from "@/lib/profileAvatar";
import { COMMENT_IMAGE_BUCKETS, COMMENT_IMAGE_MAX_BYTES, type CommentImageKind } from "@/lib/commentImageConfig";

// STEP 55: 댓글 사진 서버 라우트.
// 호출자는 로그인 JWT 로 확인하고, Storage 접근은 서버 전용 키로만 한다. 저장 경로는 서버가 만들며 클라이언트가 보낸 경로는 쓰지 않는다.
const MAX_REQUEST_BYTES = COMMENT_IMAGE_MAX_BYTES + 64 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonError(message: string, status: number) {
  return NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });
}

type Caller = { supabase: SupabaseClient; userId: string };

async function authenticate(request: NextRequest): Promise<Caller | NextResponse> {
  const authorization = request.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+$/i.test(authorization)) return jsonError("로그인 인증 토큰이 필요합니다.", 401);
  const token = authorization.replace(/^Bearer\s+/i, "").trim();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return jsonError("Supabase 서버 환경 변수를 확인해 주세요.", 500);

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data, error } = await supabase.auth.getClaims(token);
  const userId = data?.claims?.sub;
  if (error && (error.name === "AuthRetryableFetchError" || (typeof error.status === "number" && error.status >= 500))) {
    return jsonError("인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.", 503);
  }
  if (error || typeof userId !== "string" || !UUID_RE.test(userId)) return jsonError("로그인 세션 검증에 실패했습니다.", 401);
  return { supabase, userId };
}

function parseKind(value: unknown): CommentImageKind | null {
  return value === "public" ? value : null;
}

function validId(_kind: CommentImageKind, value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value);
  return UUID_RE.test(text) ? text.toLowerCase() : null;
}

function rpcFailure(error: { code?: string; message?: string }) {
  if (error.code === "42501" || error.message?.includes("forbidden") || error.message?.includes("require")) {
    return jsonError("사진을 붙일 수 있는 댓글이 아닙니다.", 403);
  }
  if (error.code === "23505" || error.message?.includes("exists")) return jsonError("이 댓글에는 이미 사진이 있습니다.", 409);
  if (error.code === "22023") return jsonError("사진 정보가 올바르지 않습니다.", 400);
  return jsonError("댓글 사진을 처리하지 못했습니다.", 500);
}

async function removeObjects(kind: CommentImageKind, paths: string[]) {
  if (!paths.length) return;
  try {
    await createStorageAdminClient().storage.from(COMMENT_IMAGE_BUCKETS[kind]).remove(paths);
  } catch {
    // 파일 정리는 최선 노력이다. DB 연결은 이미 해제되어 있어 남은 파일은 어디에도 연결되지 않는다.
  }
}

async function runCleanup() {
  try {
    await processStorageCleanup();
  } catch {
    // 큐에 남은 항목은 다음 호출에서 다시 처리한다.
  }
}

async function readBoundedBody(request: NextRequest): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return total > 0 ? body : null;
}

export async function POST(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    const caller = await authenticate(request);
    if (caller instanceof NextResponse) return caller;
    const { supabase, userId } = caller;

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) return jsonError("multipart/form-data 요청만 지원합니다.", 415);

    // 권한이 확인된 회원만 저장소를 쓸 수 있다(파일 처리 전에 확인). 판단 기준은 이미지·첨부 저장소를 새 DB 로 구현하는 STEP 18~25 에서 신규 권한 모델로 교체한다(그 전까지 접근 차단).
    const { data: profile } = await supabase.from("profiles").select("verification_status").eq("id", userId).maybeSingle();
    if (profile?.verification_status !== "approved") return jsonError("이용 권한이 있는 회원만 사진을 올릴 수 있습니다.", 403);

    const body = await readBoundedBody(request);
    if (!body) return jsonError("사진 파일은 8MB 이하로 올려 주세요.", 413);

    let form: FormData;
    try {
      form = await new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: new Blob([body.buffer as ArrayBuffer]),
      }).formData();
    } catch {
      return jsonError("업로드 요청을 해석하지 못했습니다.", 400);
    }

    const kind = parseKind(form.get("kind"));
    const commentId = kind ? validId(kind, form.get("commentId")) : null;
    if (!kind || !commentId) return jsonError("댓글 정보가 올바르지 않습니다.", 400);

    const file = form.get("file");
    if (!(file instanceof File) || form.getAll("file").length !== 1) return jsonError("업로드할 사진 1장을 선택해 주세요.", 400);
    if (file.size < 1 || file.size > COMMENT_IMAGE_MAX_BYTES) return jsonError("사진은 8MB 이하여야 합니다.", 400);

    const byName = avatarTypeFromFilename(file.name);
    const byMime = avatarTypeFromMime(file.type);
    if (!byName || !byMime || byName !== byMime) return jsonError("JPG, PNG, WEBP 이미지 파일만 올릴 수 있습니다.", 400);

    // 실제 파일 구조를 검증하고 위치 정보 등 메타데이터를 제거한 바이트만 저장한다.
    const image = sanitizeAvatarImage(new Uint8Array(await file.arrayBuffer()), COMMENT_IMAGE_MAX_BYTES);
    if (!image || image.type !== byName) return jsonError("이미지 파일이 올바르지 않거나 크기(최대 4096x4096)를 넘습니다.", 400);

    // 업로드 전에 본인 댓글인지 확인한다.
    const { data: own } = await supabase.from("comments").select("id").eq("id", commentId).eq("author_id", userId).maybeSingle();
    if (!own) return jsonError("사진을 붙일 수 있는 댓글이 아닙니다.", 403);

    const path = `${userId}/${commentId}/${randomUUID()}.${image.type}`;
    const { error: uploadError } = await createStorageAdminClient()
      .storage.from(COMMENT_IMAGE_BUCKETS[kind])
      .upload(path, image.bytes, { upsert: false, cacheControl: "3600", contentType: AVATAR_MIME[image.type] });
    if (uploadError) return jsonError("사진을 저장하지 못했습니다.", 502);

    // 연결은 DB(RPC)가 호출자·댓글 작성자·경로 형식을 다시 확인한다. 실패하면 방금 올린 파일을 지운다.
    const { error: attachError } = await supabase.rpc("comment_image_attach", { p_comment_id: commentId, p_path: path });
    if (attachError) {
      await removeObjects(kind, [path]);
      return rpcFailure(attachError);
    }

    return NextResponse.json({ ok: true, path }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("댓글 사진 요청을 처리하지 못했습니다.", 500);
  }
}

// body: { kind, commentId } 는 댓글 1개의 사진, { kind, postId } 는 글 삭제 전 그 글 모든 댓글의 사진을 정리한다.
export async function DELETE(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    const caller = await authenticate(request);
    if (caller instanceof NextResponse) return caller;
    const { supabase } = caller;

    const input: { kind?: unknown; commentId?: unknown; postId?: unknown } = await request.json().catch(() => ({}));
    const kind = parseKind(input.kind);
    if (!kind) return jsonError("요청 정보가 올바르지 않습니다.", 400);

    if (input.postId !== undefined) {
      const postId = validId(kind, input.postId);
      if (!postId) return jsonError("게시글 정보가 올바르지 않습니다.", 400);
      const { data, error } = await supabase.rpc("comment_image_detach_for_post", { p_post_id: postId });
      if (error) return rpcFailure(error);
      const paths = Array.isArray(data) ? data.filter((path): path is string => typeof path === "string") : [];
      await removeObjects(kind, paths);
      await runCleanup();
      return NextResponse.json({ ok: true, removed: paths.length }, { headers: { "Cache-Control": "no-store" } });
    }

    const commentId = validId(kind, input.commentId);
    if (!commentId) return jsonError("댓글 정보가 올바르지 않습니다.", 400);
    const { data, error } = await supabase.rpc("comment_image_detach", { p_comment_id: commentId });
    if (error) return rpcFailure(error);
    if (typeof data === "string") await removeObjects(kind, [data]);
    await runCleanup();
    return NextResponse.json({ ok: true, removed: typeof data === "string" ? 1 : 0 }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("댓글 사진 요청을 처리하지 못했습니다.", 500);
  }
}

// 권한이 확인된 회원이 호출하면 DB 정리 큐(사용자·관리자·연쇄 삭제로 남은 파일)를 처리한다. 입력 경로는 받지 않는다.
export async function PATCH(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    const caller = await authenticate(request);
    if (caller instanceof NextResponse) return caller;
    const { supabase, userId } = caller;
    const { data: profile } = await supabase.from("profiles").select("verification_status").eq("id", userId).maybeSingle();
    if (profile?.verification_status !== "approved") return jsonError("이용 권한이 있는 회원만 요청할 수 있습니다.", 403);
    const result = await processStorageCleanup().catch(() => ({ done: 0, failed: 0 }));
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("정리 요청을 처리하지 못했습니다.", 500);
  }
}
