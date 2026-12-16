import { NextRequest, NextResponse } from "next/server";

import { createClient } from "@supabase/supabase-js";
import { legacyApiBlocked } from "@/lib/legacyApiGate";

 

const BUCKET = "post-attachments";

const MAX_FILES = 10;

const MAX_FILE_BYTES = 20 * 1024 * 1024;

const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([

  "jpg", "jpeg", "png", "webp", "pdf", "hwp", "hwpx",

  "docx", "pptx", "xlsx", "zip",

]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

 

type CandidateFile = { name: string; size: number };

type RequestBody = { postId?: unknown; files?: unknown };

 

function result(message: string, status: number) {

  return NextResponse.json({ ok: false, message }, {

    status,

    headers: { "Cache-Control": "no-store" },

  });

}

 

export async function GET() {
  const gate = legacyApiBlocked();
  if (gate) return gate;

  return NextResponse.json(

    { ok: true, stage: "STEP 33-13-3", mode: "validation-only" },

    { headers: { "Cache-Control": "no-store" } },

  );

}

 

export async function POST(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;

  try {

    const authorization = request.headers.get("authorization") ?? "";

    if (!/^Bearer\s+\S+$/i.test(authorization)) {

      return result("로그인 인증 토큰이 필요합니다.", 401);

    }

    const token = authorization.replace(/^Bearer\s+/i, "").trim();

 

    const bodyText = await request.text();

    if (bodyText.length > 16_384) {

      return result("파일 목록 요청이 너무 깁니다.", 413);

    }

 

    let body: RequestBody;

    try {

      body = JSON.parse(bodyText) as RequestBody;

    } catch {

      return result("요청 형식이 올바르지 않습니다.", 400);

    }

    if (!body || typeof body !== "object" || typeof body.postId !== "string" || !UUID_RE.test(body.postId)) {

      return result("게시글 ID가 올바르지 않습니다.", 400);

    }

    if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > MAX_FILES) {

      return result("한 번에 선택할 수 있는 파일은 1~10개입니다.", 400);

    }

 

    const candidates: CandidateFile[] = [];

    let proposedBytes = 0;

    for (const item of body.files as unknown[]) {

      if (!item || typeof item !== "object") return result("파일 정보가 올바르지 않습니다.", 400);

      const file = item as Record<string, unknown>;

      if (typeof file.name !== "string" || file.name.length < 1 || file.name.length > 255 ||

          file.name.includes("/") || file.name.includes("\\") || file.name.includes("\0")) {

        return result("파일 이름이 올바르지 않습니다.", 400);

      }

      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";

      if (!ALLOWED_EXTENSIONS.has(ext)) return result("지원하지 않는 파일 형식입니다.", 400);

      if (typeof file.size !== "number" || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_FILE_BYTES) {

        return result("개별 파일은 20MiB 이하여야 합니다.", 400);

      }

      proposedBytes += file.size;

      candidates.push({ name: file.name, size: file.size });

    }

    if (proposedBytes > MAX_TOTAL_BYTES) return result("선택한 파일의 총용량이 100MiB를 초과했습니다.", 400);

 

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;

    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!url || !key) return result("서버의 Supabase 환경 변수를 확인해 주세요.", 500);

 

    // 이 클라이언트는 요청 회원의 JWT를 사용하며 service_role을 사용하지 않습니다.

    const supabase = createClient(url, key, {

      global: { headers: { Authorization: `Bearer ${token}` } },

      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },

    });

 

    // getUser(token)가 user_missing을 반환하는 경우를 분리하기 위해

    // 공식 검증 API인 getClaims(token)으로 서명을 검증합니다.

    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims(token);

    const subject = claimsData?.claims?.sub;

    if (claimsError || typeof subject !== "string" || !UUID_RE.test(subject)) {

const reason = claimsError
  ? `${claimsError.code ?? "no_code"}: ${claimsError.message}`
  : "claims_missing_without_error";

return result(`로그인 토큰 검증 실패 (${reason}).`, 401);

    }

 

    // STEP 53-3: 이용 권한이 확인된 회원만 첨부 가능 (회원 JWT로 DB 승인 헬퍼 호출, 실패 시 거절). 판단 기준은 STEP 06~10 에서 교체한다.
    const { data: approved, error: approvedError } = await supabase.rpc("midhigh_is_approved_peer", { p_user_id: subject });
    if (approvedError) return result("이용 권한을 확인하지 못했습니다.", 500);
    if (approved !== true) return result("이용 권한이 확인된 회원만 첨부할 수 있습니다.", 403);

    const { data: post, error: postError } = await supabase

      .from("posts")

      .select("id, author_id, board_type")

      .eq("id", body.postId)

      .maybeSingle();

    if (postError) return result("게시글을 확인할 수 없습니다.", 500);

    if (!post || post.author_id !== subject || post.board_type !== "free") {

      return result("본인의 자유게시판 게시글에만 첨부할 수 있습니다.", 403);

    }

 

    const prefix = `${subject}/${post.id}`;

    const { data: objects, error: listError } = await supabase.storage

      .from(BUCKET)

      .list(prefix, { limit: 100, offset: 0 });

    if (listError || !objects) return result("기존 첨부파일을 확인하지 못했습니다.", 500);

 

    const storedFiles = objects.filter((item) => item.id !== null);

    if (storedFiles.length + candidates.length > MAX_FILES) {

      return result("게시글의 첨부파일은 최대 10개입니다.", 409);

    }

    let storedBytes = 0;

    for (const item of storedFiles) {

      const rawSize = item.metadata?.size;

      const size = typeof rawSize === "number" ? rawSize : Number(rawSize);

      if (!Number.isSafeInteger(size) || size < 0) {

        return result("기존 파일의 크기를 확인할 수 없어 업로드를 중단합니다.", 409);

      }

      storedBytes += size;

    }

    if (storedBytes + proposedBytes > MAX_TOTAL_BYTES) {

      return result("기존 파일을 포함한 총용량이 100MiB를 초과합니다.", 409);

    }

 

    return NextResponse.json({

      ok: true,

      postId: post.id,

      existingCount: storedFiles.length,

      selectedCount: candidates.length,

      projectedCount: storedFiles.length + candidates.length,

      projectedBytes: storedBytes + proposedBytes,

    }, { headers: { "Cache-Control": "no-store" } });

  } catch {

    return result("검증 중 오류가 발생했습니다. 요청을 다시 확인해 주세요.", 500);

  }

}