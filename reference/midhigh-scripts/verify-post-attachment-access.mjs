// Read-only access checks for an existing test post and attachment.
// Supply Supabase configuration and A/B credentials only through environment variables.
// Run: node .\scripts\verify-post-attachment-access.mjs [--wait-for-expiry]
// Does not load .env.local automatically or use an admin key.
// Exit codes: 0 complete PASS, 1 FAIL, 2 NOT RUN / incomplete verification.

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const BUCKET = "post-attachments";
const DOWNLOAD_URL_TTL_SECONDS = 120;
const PREVIEW_URL_TTL_SECONDS = 3600;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const requiredVariables = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "MIDHIGH_TEST_USER_A_EMAIL",
  "MIDHIGH_TEST_USER_A_PASSWORD",
  "MIDHIGH_TEST_USER_B_EMAIL",
  "MIDHIGH_TEST_USER_B_PASSWORD",
  "MIDHIGH_TEST_POST_ID",
];

const missingVariables = requiredVariables.filter(
  (name) => !process.env[name]?.trim(),
);

const publishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!publishableKey) {
  missingVariables.push(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or NEXT_PUBLIC_SUPABASE_ANON_KEY",
  );
}

const results = [];

function report(name, status, detail = "") {
  results.push(status);
  console.log(`${status} ${name}${detail ? ` — ${detail}` : ""}`);
}

function skip(name, reason) {
  report(name, "NOT RUN", reason);
}

export function isPublicKey(key) {
  if (key.startsWith("sb_publishable_")) return true;
  try {
    const claims = JSON.parse(
      Buffer.from(key.split(".")[1], "base64url").toString("utf8"),
    );
    return claims.role === "anon";
  } catch {
    return false;
  }
}

// Transport errors are not evidence of a policy denial.
export function classifyRejection({ data, error }, allowMissing = false) {
  if (!error) return data ? "FAIL" : "NOT RUN";
  const status = Number(error.statusCode ?? error.status);
  if (status === 401 || status === 403) return "PASS";
  if (allowMissing && status === 404) return "PASS";
  if (status === 400 && (
    /row.level.security|permission denied|access denied|unauthorized/i.test(error.message ?? "") ||
    (allowMissing && /object not found|invalid.*path/i.test(error.message ?? ""))
  )) return "PASS";
  return "NOT RUN";
}

function reportRejection(name, result, allowMissing = false) {
  const verdict = classifyRejection(result, allowMissing);
  report(name, verdict, verdict === "NOT RUN"
    ? "권한 거부를 확인할 수 없는 응답입니다. 네트워크·서버 상태를 확인하세요."
    : "");
}

function makeClient(url, key) {
  return createClient(url, key, {
    global: {
      fetch: (input, init) => fetch(input, {
        ...init,
        signal: init?.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
      }),
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

function hasExpectedExpiry(signedUrl, ttlSeconds) {
  try {
    const token = new URL(signedUrl).searchParams.get("token");
    const payload = token?.split(".")[1];
    if (!payload) return false;

    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (typeof claims.exp !== "number") return false;

    const remainingSeconds = claims.exp - Math.floor(Date.now() / 1000);
    return (
      remainingSeconds <= ttlSeconds + 5 &&
      remainingSeconds >= ttlSeconds - 30
    );
  } catch {
    return false;
  }
}

async function fetchWithoutAuth(signedUrl) {
  const response = await fetch(signedUrl, {
    method: "GET",
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  await response.body?.cancel();
  return response.status;
}

async function main() {
  if (missingVariables.length > 0) {
    report(
      "테스트 설정",
      "NOT RUN",
      `필수 환경변수가 없습니다: ${missingVariables.join(", ")}`,
    );
    return 2;
  }

  if (!isPublicKey(publishableKey)) {
    report("일반 회원용 공개 키 확인", "FAIL", "서비스 역할 키나 비밀 키는 허용하지 않습니다.");
    return 1;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const postId = process.env.MIDHIGH_TEST_POST_ID;

  if (!UUID_RE.test(postId)) {
    report("시험 게시글 ID 형식", "FAIL");
    return 1;
  }

  const supabaseA = makeClient(url, publishableKey);
  const supabaseB = makeClient(url, publishableKey);
  const anonymousClient = makeClient(url, publishableKey);

  try {
  let userA;
  let userB;

  const [loginA, loginB] = await Promise.all([
    supabaseA.auth.signInWithPassword({
      email: process.env.MIDHIGH_TEST_USER_A_EMAIL,
      password: process.env.MIDHIGH_TEST_USER_A_PASSWORD,
    }),
    supabaseB.auth.signInWithPassword({
      email: process.env.MIDHIGH_TEST_USER_B_EMAIL,
      password: process.env.MIDHIGH_TEST_USER_B_PASSWORD,
    }),
  ]);

  if (loginA.error || !loginA.data.user) {
    report("회원 A 로그인", "FAIL", "자격 증명을 확인하세요. 오류 상세는 숨겼습니다.");
    skip("회원 B 및 파일 접근 검사", "회원 A·B 로그인과 게시글 확인이 필요합니다.");
    return 1;
  }
  userA = loginA.data.user;
  report("회원 A 로그인", "PASS");

  if (loginB.error || !loginB.data.user) {
    report("회원 B 로그인", "FAIL", "자격 증명을 확인하세요. 오류 상세는 숨겼습니다.");
    skip("회원 간 파일 접근 검사", "회원 B 로그인이 필요합니다.");
    return 1;
  }
  userB = loginB.data.user;
  report(
    "회원 A·B 계정 구분",
    userA.id !== userB.id ? "PASS" : "FAIL",
  );
  if (userA.id === userB.id) {
    skip("회원 간 파일 접근 검사", "서로 다른 계정 A와 B가 필요합니다.");
    return 1;
  }
  report("회원 B 로그인", "PASS");

  for (const [label, client, user] of [
    ["A", supabaseA, userA],
    ["B", supabaseB, userB],
  ]) {
    const membership = await client.from("midhigh_admins")
      .select("user_id").eq("user_id", user.id).maybeSingle();
    if (membership.error) {
      skip(`회원 ${label} 일반 권한 확인`, "관리자 여부 조회가 실패했습니다.");
      return 2;
    }
    if (membership.data) {
      report(`회원 ${label} 일반 권한 확인`, "FAIL", "관리자 계정은 접근 검사에 사용할 수 없습니다.");
      return 1;
    }
    report(`회원 ${label} 일반 권한 확인`, "PASS");
  }

  const { data: post, error: postError } = await supabaseA
    .from("posts")
    .select("id, author_id, board_type")
    .eq("id", postId)
    .maybeSingle();

  if (postError || !post || post.author_id !== userA.id || post.board_type !== "free") {
    report(
      "시험 게시글 소유권 및 게시판 확인",
      "FAIL",
      "A 소유의 자유게시판 게시글 ID가 필요합니다.",
    );
    skip("첨부파일 접근 검사", "시험 게시글 확인에 실패했습니다.");
    return 1;
  }
  report("시험 게시글 소유권 및 게시판 확인", "PASS");

  const prefix = `${userA.id}/${post.id}`;
  const { data: objects, error: listError } = await supabaseA.storage
    .from(BUCKET)
    .list(prefix, { limit: 100 });
  const file = objects?.find((item) => item.id !== null && item.name);

  if (listError || !file) {
    report(
      "회원 A의 기존 첨부파일 확인",
      "FAIL",
      "시험 게시글에 A가 올린 첨부파일이 필요합니다.",
    );
    skip("회원 B 및 비로그인 접근 검사", "기존 첨부파일을 찾지 못했습니다.");
    return 1;
  }
  report("회원 A의 기존 첨부파일 확인", "PASS");

  const path = `${prefix}/${file.name}`;

  const { data: bObjects, error: bListError } = await supabaseB.storage
    .from(BUCKET)
    .list(prefix, { limit: 100 });
  const bCanSeeFile =
    !bListError && (bObjects ?? []).some((item) => item.id !== null && item.name === file.name);
  report("회원 B의 A 파일 목록 조회", bCanSeeFile ? "PASS" : "FAIL");

  const downloadSign = await supabaseB.storage
    .from(BUCKET)
    .createSignedUrl(path, DOWNLOAD_URL_TTL_SECONDS, { download: true });
  const downloadSignSucceeded = !downloadSign.error && Boolean(downloadSign.data?.signedUrl);
  report("회원 B의 다운로드 서명 URL 발급 (120초)", downloadSignSucceeded ? "PASS" : "FAIL");

  const previewSign = await supabaseB.storage
    .from(BUCKET)
    .createSignedUrl(path, PREVIEW_URL_TTL_SECONDS);
  const previewSignSucceeded = !previewSign.error && Boolean(previewSign.data?.signedUrl);
  report("회원 B의 미리보기 서명 URL 발급 (3,600초)", previewSignSucceeded ? "PASS" : "FAIL");

  if (downloadSignSucceeded) {
    report(
      "다운로드 URL 만료 설정 확인",
      hasExpectedExpiry(downloadSign.data.signedUrl, DOWNLOAD_URL_TTL_SECONDS) ? "PASS" : "FAIL",
    );
    try {
      report(
        "다운로드 서명 URL의 비로그인 사용 (만료 전)",
        (await fetchWithoutAuth(downloadSign.data.signedUrl)) === 200 ? "PASS" : "FAIL",
      );
    } catch {
      report("다운로드 서명 URL의 비로그인 사용 (만료 전)", "FAIL");
    }
  } else {
    skip("다운로드 URL 만료 설정 확인", "다운로드 URL 발급에 실패했습니다.");
    skip("다운로드 서명 URL의 비로그인 사용 (만료 전)", "다운로드 URL 발급에 실패했습니다.");
  }

  if (previewSignSucceeded) {
    report(
      "미리보기 URL 만료 설정 확인",
      hasExpectedExpiry(previewSign.data.signedUrl, PREVIEW_URL_TTL_SECONDS) ? "PASS" : "FAIL",
    );
    try {
      report(
        "미리보기 서명 URL의 비로그인 사용 (만료 전)",
        (await fetchWithoutAuth(previewSign.data.signedUrl)) === 200 ? "PASS" : "FAIL",
      );
    } catch {
      report("미리보기 서명 URL의 비로그인 사용 (만료 전)", "FAIL");
    }
  } else {
    skip("미리보기 URL 만료 설정 확인", "미리보기 URL 발급에 실패했습니다.");
    skip("미리보기 서명 URL의 비로그인 사용 (만료 전)", "미리보기 URL 발급에 실패했습니다.");
  }

  const anonymousSign = await anonymousClient.storage
      .from(BUCKET)
      .createSignedUrl(path, DOWNLOAD_URL_TTL_SECONDS);
  reportRejection(
    "비로그인 신규 서명 URL 발급 차단",
    anonymousSign,
  );

  const anonymousDownload = await anonymousClient.storage.from(BUCKET).download(path);
  reportRejection(
    "비로그인 직접 Storage 다운로드 차단",
    anonymousDownload,
  );

  const malformedSign = await supabaseB.storage
    .from(BUCKET)
    .createSignedUrl("../invalid//path", DOWNLOAD_URL_TTL_SECONDS);
  reportRejection(
    "잘못된 Storage 경로의 서명 거부",
    malformedSign,
    true,
  );

  let nonexistentPostId;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = randomUUID();
    const { data: candidatePost, error: candidateError } = await supabaseA
      .from("posts")
      .select("id")
      .eq("id", candidate)
      .maybeSingle();
    if (!candidateError && !candidatePost) {
      nonexistentPostId = candidate;
      break;
    }
  }

  if (!nonexistentPostId) {
    skip("존재하지 않는 게시글 경로의 서명 거부", "없는 게시글 ID를 안전하게 확인하지 못했습니다.");
  } else {
    const missingPostPath = `${userA.id}/${nonexistentPostId}/${file.name}`;
    const missingPostSign = await supabaseB.storage
      .from(BUCKET)
      .createSignedUrl(missingPostPath, DOWNLOAD_URL_TTL_SECONDS);
    reportRejection(
      "존재하지 않는 게시글 경로의 서명 거부",
      missingPostSign,
      true,
    );
  }

  const missingFilePath = `${path}.missing-${randomUUID()}`;
  const missingFileSign = await supabaseB.storage
    .from(BUCKET)
    .createSignedUrl(missingFilePath, DOWNLOAD_URL_TTL_SECONDS);
  reportRejection(
    "존재하지 않는 파일 경로의 서명 거부",
    missingFileSign,
    true,
  );

  if (process.argv.includes("--wait-for-expiry") && downloadSignSucceeded) {
    // Wait beyond the issued 120-second URL, without changing the UI lifetime.
    console.log("다운로드 URL 만료 검사를 위해 125초 대기합니다.");
    await new Promise((done) => setTimeout(done, 125_000));
    try {
      const status = await fetchWithoutAuth(downloadSign.data.signedUrl);
      report(
        "다운로드 URL의 실제 만료 후 거부",
        [400, 401, 403, 410].includes(status) ? "PASS" : status === 200 ? "FAIL" : "NOT RUN",
      );
    } catch {
      skip("다운로드 URL의 실제 만료 후 거부", "네트워크 오류로 만료를 확인하지 못했습니다.");
    }
  } else {
    skip("다운로드 URL의 실제 만료 후 거부", "--wait-for-expiry와 유효한 다운로드 URL이 필요합니다.");
  }
  skip("미리보기 URL의 실제 만료 후 거부", "3,600초 후 실제 응답 확인은 별도 장시간 검사가 필요합니다.");

  return results.includes("FAIL") ? 1 : results.includes("NOT RUN") ? 2 : 0;
  } finally {
    // Never invalidate the test accounts' other browser/device sessions.
    const cleanup = await Promise.all([
      supabaseA.auth.signOut({ scope: "local" }),
      supabaseB.auth.signOut({ scope: "local" }),
    ]);
    if (cleanup.some((result) => result.error)) {
      report("시험 세션 정리", "FAIL", "로컬 시험 세션 정리를 확인하지 못했습니다.");
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((exitCode) => {
      const count = (status) => results.filter((item) => item === status).length;
      console.log(`결과 요약: ${count("PASS")} PASS, ${count("FAIL")} FAIL, ${count("NOT RUN")} NOT RUN`);
      console.log("기존 게시글·파일의 업로드, 수정, 삭제는 수행하지 않았습니다.");
      process.exitCode = process.exitCode || exitCode;
    })
    .catch(() => {
      report("테스트 실행", "FAIL", "오류 상세는 민감정보 보호를 위해 출력하지 않았습니다.");
      process.exitCode = 1;
    });
}
