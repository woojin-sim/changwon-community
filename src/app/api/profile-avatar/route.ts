import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createStorageAdminClient } from "@/lib/supabase/storage-admin";
import { legacyApiBlocked } from "@/lib/legacyApiGate";
import {
  AVATAR_MAX_BYTES,
  AVATAR_MIME,
  avatarTypeFromFilename,
  avatarTypeFromMime,
  isAvatarPathOf,
  sanitizeAvatarImage,
} from "@/lib/profileAvatar";

// STEP 51-2: 프로필 사진 서버 라우트. 업로드·삭제·조회 모두 로그인 JWT 로 호출자를 확인하고,
// Storage 접근은 서버 전용 키로만 한다. 저장 경로는 서버가 만들고(클라이언트가 보낸 경로·URL 은 사용하지 않음),
// 삭제 대상은 DB(RPC)가 돌려준 "본인의 이전 경로"뿐이다.
const BUCKET = "profile-avatars";
const MAX_REQUEST_BYTES = AVATAR_MAX_BYTES + 64 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonError(message: string, status: number) {
  return NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });
}

type Caller = { supabase: SupabaseClient; userId: string };

function isAuthServerUnreachable(error: { name?: string; status?: number }) {
  return error.name === "AuthRetryableFetchError" || (typeof error.status === "number" && error.status >= 500);
}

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
  if (error && isAuthServerUnreachable(error)) {
    // 토큰 자체의 문제가 아니라 서버가 Supabase Auth(JWKS)에 접속하지 못한 경우: 401 과 구분하고 원인 종류만 기록한다.
    console.error("[profile-avatar] auth server unreachable", { name: error.name, status: error.status });
    return jsonError("인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.", 503);
  }
  if (error || typeof userId !== "string" || !UUID_RE.test(userId)) {
    return jsonError("로그인 세션 검증에 실패했습니다.", 401);
  }
  return { supabase, userId };
}

function rpcFailure(error: { code?: string; message?: string }) {
  if (error.code === "42501" || error.message?.includes("profile_teacher_required")) {
    return jsonError("이용 권한이 있는 회원만 프로필 사진을 사용할 수 있습니다.", 403);
  }
  if (error.message?.includes("profile_avatar_invalid")) return jsonError("프로필 사진 경로가 올바르지 않습니다.", 400);
  return jsonError("프로필 사진 정보를 처리하지 못했습니다.", 500);
}

async function removeObject(path: string) {
  try {
    await createStorageAdminClient().storage.from(BUCKET).remove([path]);
  } catch {
    // 이전 파일 정리는 최선 노력이며, 실패해도 DB 에는 새 경로가 이미 반영되어 있다.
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
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return jsonError("multipart/form-data 요청만 지원합니다.", 415);
    }

    // 승인 회원 여부를 파일 처리 전에 먼저 확인한다(미승인 회원은 저장소를 쓸 수 없음).
    const gate = await supabase.rpc("profile_avatar_get_path", { p_user_id: userId });
    if (gate.error) return rpcFailure(gate.error);

    const body = await readBoundedBody(request);
    if (!body) return jsonError("사진 파일은 2MB 이하로 올려 주세요.", 413);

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

    const file = form.get("file");
    if (!(file instanceof File) || form.getAll("file").length !== 1) {
      return jsonError("업로드할 사진 1장을 선택해 주세요.", 400);
    }
    if (file.size < 1 || file.size > AVATAR_MAX_BYTES) return jsonError("프로필 사진은 2MB 이하여야 합니다.", 400);

    const byName = avatarTypeFromFilename(file.name);
    const byMime = avatarTypeFromMime(file.type);
    if (!byName || !byMime || byName !== byMime) {
      return jsonError("JPG, PNG, WEBP 이미지 파일만 올릴 수 있습니다.", 400);
    }

    // 실제 파일 구조를 검증하고 위치 정보 등 메타데이터를 제거한 바이트만 저장한다.
    const image = sanitizeAvatarImage(new Uint8Array(await file.arrayBuffer()));
    if (!image || image.type !== byName) {
      return jsonError("이미지 파일이 올바르지 않거나 크기(최대 4096x4096)를 넘습니다.", 400);
    }

    const path = `${userId}/avatar-${randomBytes(16).toString("hex")}.${image.type}`;
    const admin = createStorageAdminClient();
    const { error: uploadError } = await admin.storage.from(BUCKET).upload(path, image.bytes, {
      upsert: false,
      cacheControl: "300",
      contentType: AVATAR_MIME[image.type],
    });
    if (uploadError) return jsonError("프로필 사진을 저장하지 못했습니다.", 502);

    const { data: previous, error: setError } = await supabase.rpc("profile_avatar_set", { p_path: path });
    if (setError) {
      await removeObject(path);
      return rpcFailure(setError);
    }
    if (isAvatarPathOf(previous, userId) && previous !== path) await removeObject(previous);

    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("프로필 사진 요청을 처리하지 못했습니다.", 500);
  }
}

export async function DELETE(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    const caller = await authenticate(request);
    if (caller instanceof NextResponse) return caller;
    const { supabase, userId } = caller;

    const { data: previous, error } = await supabase.rpc("profile_avatar_clear");
    if (error) return rpcFailure(error);
    if (isAvatarPathOf(previous, userId)) await removeObject(previous);

    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("프로필 사진 요청을 처리하지 못했습니다.", 500);
  }
}

const MAX_VERSION_BATCH = 50;

// 작성자 목록용: 사진이 있는 회원의 "버전"(업로드마다 달라지는 파일명 해시)만 돌려준다. 경로·URL 은 내보내지 않으며,
// 호출자·대상이 모두 승인 회원일 때만 DB(RPC)가 경로를 알려주므로 그 외에는 항목이 빠진다.
async function avatarVersions(supabase: SupabaseClient, raw: string) {
  const ids = Array.from(new Set(raw.split(",").filter((id) => UUID_RE.test(id)))).slice(0, MAX_VERSION_BATCH);
  const results = await Promise.all(
    ids.map(async (id) => ({ id, ...(await supabase.rpc("profile_avatar_get_path", { p_user_id: id })) }))
  );
  const failed = results.find((result) => result.error);
  if (failed?.error) return rpcFailure(failed.error);

  const avatars: Record<string, string> = {};
  for (const { id, data } of results) {
    if (!isAvatarPathOf(data, id)) continue;
    const version = /\/avatar-([0-9a-f]{32})\./.exec(data)?.[1];
    if (version) avatars[id] = version;
  }
  return NextResponse.json({ ok: true, avatars }, { headers: { "Cache-Control": "private, no-store", Vary: "Authorization" } });
}

export async function GET(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    const caller = await authenticate(request);
    if (caller instanceof NextResponse) return caller;

    const batch = request.nextUrl.searchParams.get("users");
    if (batch !== null) return await avatarVersions(caller.supabase, batch);

    const target = request.nextUrl.searchParams.get("user") ?? "";
    if (!UUID_RE.test(target)) return jsonError("회원 정보가 올바르지 않습니다.", 400);

    // 호출자·대상 모두 승인 회원일 때만 경로가 돌아온다(그 외에는 NULL → 동일한 404).
    const { data: path, error } = await caller.supabase.rpc("profile_avatar_get_path", { p_user_id: target });
    if (error) return rpcFailure(error);
    if (!isAvatarPathOf(path, target)) return jsonError("프로필 사진이 없습니다.", 404);

    const { data: blob, error: downloadError } = await createStorageAdminClient().storage.from(BUCKET).download(path);
    if (downloadError || !blob) return jsonError("프로필 사진이 없습니다.", 404);

    const type = path.endsWith(".png") ? "png" : path.endsWith(".webp") ? "webp" : "jpg";
    return new NextResponse(await blob.arrayBuffer(), {
      headers: {
        "Content-Type": AVATAR_MIME[type],
        "Cache-Control": "private, max-age=300",
        Vary: "Authorization",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
      },
    });
  } catch {
    return jsonError("프로필 사진을 불러오지 못했습니다.", 500);
  }
}
