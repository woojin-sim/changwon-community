
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createStorageAdminClient } from "@/lib/supabase/storage-admin";
import { legacyApiBlocked } from "@/lib/legacyApiGate";


const BUCKET = "post-attachments";

const BODY_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 1024 * 1024;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "pdf",
  "hwp",
  "hwpx",
  "docx",
  "pptx",
  "xlsx",
  "zip",
]);

const ZIP_EXTENSIONS = new Set([
  "zip",
  "docx",
  "pptx",
  "xlsx",
  "hwpx",
]);

function jsonError(message: string, status: number) {
  return NextResponse.json(
    {
      ok: false,
      message,
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

// STEP 34-2: 파일 시그니처 비교
function startsWithBytes(
  bytes: Uint8Array,
  signature: number[]
): boolean {
  return (
    bytes.length >= signature.length &&
    signature.every(
      (value, index) => bytes[index] === value
    )
  );
}

// STEP 34-2: 파일 확장자와 실제 시그니처 대조
async function validateFileSignature(
  file: File,
  extension: string
): Promise<boolean> {
  const bytes = new Uint8Array(
    await file.slice(0, 16).arrayBuffer()
  );

  // JPG / JPEG
  if (extension === "jpg" || extension === "jpeg") {
    return startsWithBytes(bytes, [
      0xff,
      0xd8,
      0xff,
    ]);
  }

  // PNG
  if (extension === "png") {
    return startsWithBytes(bytes, [
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
    ]);
  }

  // WEBP
  if (extension === "webp") {
    return (
      bytes.length >= 12 &&
      String.fromCharCode(
        ...bytes.slice(0, 4)
      ) === "RIFF" &&
      String.fromCharCode(
        ...bytes.slice(8, 12)
      ) === "WEBP"
    );
  }

  // PDF
  if (extension === "pdf") {
    return startsWithBytes(bytes, [
      0x25,
      0x50,
      0x44,
      0x46,
      0x2d,
    ]);
  }

  // HWP (OLE Compound File)
  if (extension === "hwp") {
    return startsWithBytes(bytes, [
      0xd0,
      0xcf,
      0x11,
      0xe0,
      0xa1,
      0xb1,
      0x1a,
      0xe1,
    ]);
  }

  // ZIP 기반 문서 및 압축 파일
  if (ZIP_EXTENSIONS.has(extension)) {
    const normalZip = startsWithBytes(bytes, [
      0x50,
      0x4b,
      0x03,
      0x04,
    ]);

    const emptyZip = startsWithBytes(bytes, [
      0x50,
      0x4b,
      0x05,
      0x06,
    ]);

    return (
      normalZip ||
      (extension === "zip" && emptyZip)
    );
  }

  return false;
}

// STEP 34-3: 요청 크기 검증 결과
type BodyReadResult =
  | {
      ok: true;
      form: FormData;
    }
  | {
      ok: false;
      status: number;
      message: string;
    };

// STEP 34-3: HTTP 요청 본문을 제한된 크기까지만 읽기
async function readBoundedFormData(
  request: NextRequest,
  contentType: string
): Promise<BodyReadResult> {
  const declaredLength =
    request.headers.get("content-length");

  // Content-Length가 존재하면 형식과 크기를 먼저 검사
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) {
      return {
        ok: false,
        status: 400,
        message: "요청 크기 정보가 올바르지 않습니다.",
      };
    }

    const length = Number(declaredLength);

    if (
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      return {
        ok: false,
        status: 400,
        message: "요청 크기 정보가 올바르지 않습니다.",
      };
    }

    if (length > MAX_REQUEST_BYTES) {
      return {
        ok: false,
        status: 413,
        message:
          "업로드 요청 전체 크기는 최대 21MiB입니다.",
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      status: 400,
      message: "업로드 요청 본문이 비어 있습니다.",
    };
  }

  const reader = request.body.getReader();

  // 요청별 고정 크기 버퍼를 사용하여 무제한 누적 방지
  const buffer = new Uint8Array(MAX_REQUEST_BYTES);

  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      if (!value) {
        continue;
      }

      // Content-Length 유무와 관계없이 실제 수신량 검사
      if (
        value.byteLength >
        MAX_REQUEST_BYTES - totalBytes
      ) {
        void reader.cancel().catch(() => {});

        return {
          ok: false,
          status: 413,
          message:
            "업로드 요청 전체 크기는 최대 21MiB입니다.",
        };
      }

      buffer.set(value, totalBytes);

      totalBytes += value.byteLength;
    }
  } catch {
    return {
      ok: false,
      status: 400,
      message: "업로드 요청 본문을 읽지 못했습니다.",
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 이미 종료된 스트림은 별도 처리하지 않음
    }
  }

  if (totalBytes === 0) {
    return {
      ok: false,
      status: 400,
      message: "업로드 요청 본문이 비어 있습니다.",
    };
  }

  try {
    // 제한 범위 내에서 수신한 본문만 FormData로 변환
    const payload = buffer.slice(0, totalBytes);

    const parsedRequest = new Request(request.url, {
      method: "POST",
      headers: {
        "Content-Type": contentType,
      },
      body: new Blob([
        payload.buffer as ArrayBuffer,
      ]),
    });

    const form = await parsedRequest.formData();

    return {
      ok: true,
      form,
    };
  } catch {
    return {
      ok: false,
      status: 400,
      message:
        "multipart/form-data 요청을 해석하지 못했습니다.",
    };
  }
}

export async function GET() {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  return NextResponse.json(
    {
      ok: true,
      stage: "STEP 34-3",
      mode: "bounded-upload-api-ready",
      maxFileBytes: MAX_FILE_BYTES,
      maxRequestBytes: MAX_REQUEST_BYTES,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function POST(request: NextRequest) {
  const gate = legacyApiBlocked();
  if (gate) return gate;
  try {
    // 1. 인증 토큰 확인
    const authorization =
      request.headers.get("authorization") ?? "";

    if (!/^Bearer\s+\S+$/i.test(authorization)) {
      return jsonError(
        "로그인 인증 토큰이 필요합니다.",
        401
      );
    }

    const token = authorization
      .replace(/^Bearer\s+/i, "")
      .trim();

    // 2. 요청 형식 확인
    const contentType =
      request.headers.get("content-type") ?? "";

    if (
      !contentType
        .toLowerCase()
        .startsWith("multipart/form-data")
    ) {
      return jsonError(
        "multipart/form-data 요청만 지원합니다.",
        415
      );
    }

    // 3. STEP 34-3: HTTP 요청 전체 크기 제한
    const bodyResult = await readBoundedFormData(
      request,
      contentType
    );

    if (!bodyResult.ok) {
      return jsonError(
        bodyResult.message,
        bodyResult.status
      );
    }

    const form = bodyResult.form;

    // 4. 업로드 파일 확인
    const postId = form.get("postId");
    const file = form.get("file");

    if (
      typeof postId !== "string" ||
      !UUID_RE.test(postId)
    ) {
      return jsonError(
        "게시글 ID가 올바르지 않습니다.",
        400
      );
    }

    if (!(file instanceof File)) {
      return jsonError(
        "업로드할 파일 1개를 선택해 주세요.",
        400
      );
    }

    // 요청당 파일 1개만 허용
    if (
      form.getAll("file").length !== 1
    ) {
      return jsonError(
        "한 번에 파일 1개만 업로드할 수 있습니다.",
        400
      );
    }

    // 5. 파일 이름 검증
    if (
      !file.name ||
      file.name.length > 255 ||
      file.name.includes("/") ||
      file.name.includes("\\") ||
      file.name.includes("\0")
    ) {
      return jsonError(
        "파일 이름이 올바르지 않습니다.",
        400
      );
    }

    // 6. 허용 확장자 검증
    const extension =
      file.name.split(".").pop()?.toLowerCase() ?? "";

    if (!EXTENSIONS.has(extension)) {
      return jsonError(
        "지원하지 않는 파일 형식입니다.",
        400
      );
    }

    // 7. 파일당 용량 제한
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 1 ||
      file.size > MAX_FILE_BYTES
    ) {
      return jsonError(
        "파일당 최대 용량은 20MiB입니다.",
        400
      );
    }

    // 8. STEP 34-2: 실제 파일 시그니처 검증
    const validSignature =
      await validateFileSignature(
        file,
        extension
      );

    if (!validSignature) {
      return jsonError(
        "파일 확장자와 실제 파일 형식이 일치하지 않습니다.",
        400
      );
    }

    // 9. Supabase 환경변수 확인
    const url =
      process.env.NEXT_PUBLIC_SUPABASE_URL;

    const key =
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!url || !key) {
      return jsonError(
        "Supabase 서버 환경 변수를 확인해 주세요.",
        500
      );
    }

    // 10. 회원 JWT 기반 Supabase 클라이언트
    const supabase = createClient(url, key, {
      global: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });

    // 11. 로그인 사용자 검증
    const {
      data: claimsData,
      error: claimsError,
    } = await supabase.auth.getClaims(token);

    const userId = claimsData?.claims?.sub;

    if (
      claimsError ||
      typeof userId !== "string" ||
      !UUID_RE.test(userId)
    ) {
      return jsonError(
        "로그인 세션 검증에 실패했습니다.",
        401
      );
    }

    // 11-1. STEP 53-3: 이용 권한이 확인된 회원만 첨부 가능 (회원 JWT로 DB 승인 헬퍼 호출, 실패 시 거절). 판단 기준은 STEP 06~10 에서 교체한다.
    const { data: approved, error: approvedError } =
      await supabase.rpc("midhigh_is_approved_peer", {
        p_user_id: userId,
      });

    if (approvedError) {
      return jsonError(
        "이용 권한을 확인하지 못했습니다.",
        500
      );
    }

    if (approved !== true) {
      return jsonError(
        "이용 권한이 확인된 회원만 첨부할 수 있습니다.",
        403
      );
    }

    // 12. 게시글 소유권 검증
    const {
      data: post,
      error: postError,
    } = await supabase
      .from("posts")
      .select("id, author_id, board_type")
      .eq("id", postId)
      .maybeSingle();

    if (postError) {
      return jsonError(
        "게시글을 확인하지 못했습니다.",
        500
      );
    }

    const isFreeBoard = post?.board_type === "free";
    const isImageBoard = post?.board_type === "welcome";

    if (
      !post ||
      post.author_id !== userId ||
      (!isFreeBoard && !isImageBoard)
    ) {
      return jsonError(
        "본인의 자유게시판·가입인사 게시글에만 첨부할 수 있습니다.",
        403
      );
    }

    // 질문·가입인사는 본문 이미지(jpg/png/webp)만 허용하고 일반 파일 첨부는 자유게시판 전용으로 유지
    if (isImageBoard && !BODY_IMAGE_EXTENSIONS.has(extension)) {
      return jsonError(
        "이 게시판에서는 본문 이미지(jpg, png, webp)만 올릴 수 있습니다.",
        400
      );
    }

    // 13. 업로드 예약 및 제한 검증
    // 예약 함수에서 개수, 총용량, 동시 요청 검사
    const {
      data: reserved,
      error: reservationError,
    } = await supabase.rpc(
      isFreeBoard
        ? "reserve_post_attachment"
        : "reserve_post_image",
      {
        p_post_id: postId,
        p_file_size: file.size,
        p_extension: extension,
      }
    );

    if (reservationError) {
      return jsonError(
        `업로드 예약 거부: ${reservationError.message}`,
        409
      );
    }

    const reservation =
      Array.isArray(reserved)
        ? reserved[0]
        : null;

    if (
      !reservation ||
      typeof reservation.object_path !== "string" ||
      !reservation.object_path.startsWith(
        `${userId}/${postId}/`
      )
    ) {
      return jsonError(
        "업로드 예약 경로를 확인하지 못했습니다.",
        500
      );
    }

    // 14. 인증 및 예약 검증 이후 서버 전용 Storage 저장
    const admin = createStorageAdminClient();

    const { error: uploadError } =
      await admin.storage
        .from(BUCKET)
        .upload(
          reservation.object_path,
          file,
          {
            upsert: false,
            cacheControl: "3600",
            contentType:
              file.type ||
              "application/octet-stream",
            metadata: {
              originalName: file.name,
            },
          }
        );

    if (uploadError) {
      // 실패한 예약은 만료 후 집계에서 제외
      return jsonError(
        `파일 저장 실패: ${uploadError.message}`,
        502
      );
    }

    // 15. 업로드 성공 응답
    return NextResponse.json(
      {
        ok: true,
        postId,
        path: reservation.object_path,
        originalName: file.name,
        size: file.size,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch {
    return jsonError(
      "업로드 요청을 처리하지 못했습니다.",
      500
    );
  }
}
