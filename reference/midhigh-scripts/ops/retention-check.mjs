#!/usr/bin/env node
// 교사 인증 서류 자동 삭제 점검 도구 (dry-run 비교 / 승인된 시험 서류 1건 실행).
//
//   dry-run  : node scripts/ops/retention-check.mjs dry-run [--document-id <uuid>]
//   1건 실행 : node scripts/ops/retention-check.mjs execute-one --document-id <uuid> --confirm <같은 uuid>
//
// 환경 변수: CRON_SECRET(필수, 출력하지 않음), RETENTION_BASE_URL(기본 http://localhost:3000).
// 서버가 TEACHER_DOC_RETENTION_EXECUTE=yes 가 아니면 execute-one 도 삭제하지 않고 잠금 응답만 받는다.
// 출력에는 서류 ID(UUID)와 건수만 포함한다(경로·회원 정보 없음).

import { pathToFileURL } from "node:url";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    if (!key?.startsWith("--") || rest[i + 1] === undefined) return { command, flags, error: "인자 형식이 올바르지 않습니다." };
    flags[key.slice(2)] = rest[i + 1];
  }
  return { command, flags };
}

// 비밀값이 평문 http 로 나가지 않도록 https 또는 localhost 만 허용한다.
export function isSafeBaseUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

// dry-run 후보와 실행 결과의 일치 여부. 대상 1건만 purged 이고 다른 서류는 어디에도 없어야 통과한다.
export function compareScopedResult(documentId, candidates, documents) {
  const problems = [];
  const purged = documents?.purged ?? [];
  const failed = documents?.failed ?? [];
  const skipped = documents?.skipped ?? [];
  if (!Array.isArray(candidates) || !candidates.includes(documentId)) problems.push("dry-run 후보에 대상 서류가 없었습니다.");
  if (purged.length !== 1 || purged[0] !== documentId) problems.push("purged 가 대상 서류 1건과 일치하지 않습니다.");
  if (failed.length > 0) problems.push(`실패 ${failed.length}건`);
  if (skipped.length > 0) problems.push(`건너뜀 ${skipped.length}건`);
  const others = [...purged, ...failed, ...skipped].filter((id) => id !== documentId);
  if (others.length > 0) problems.push("대상이 아닌 서류가 결과에 포함되었습니다.");
  return { ok: problems.length === 0, problems };
}

// 삭제 직후 읽기 전용 재확인: 후보가 정확히 1건 줄고 임시 업로드 정리 대상 수는 그대로여야 한다(다른 서류·임시 업로드 불변).
export function compareCountsAfter(documentId, before, after, candidatesAfter) {
  const problems = [];
  if (!before || !after) return { ok: false, problems: ["건수를 확인하지 못했습니다."] };
  if (after.purgeWaiting !== before.purgeWaiting - 1) problems.push(`파기 대기 ${before.purgeWaiting}건 → ${after.purgeWaiting}건 (1건 감소 아님)`);
  if (after.expiredUploads !== before.expiredUploads) problems.push("만료 임시 업로드 수가 바뀌었습니다.");
  if (Array.isArray(candidatesAfter) && candidatesAfter.includes(documentId)) problems.push("대상 서류가 아직 후보에 남아 있습니다.");
  return { ok: problems.length === 0, problems };
}

async function call(baseUrl, secret, query) {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/teacher-document-retention${query}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}` },
    cache: "no-store",
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

function fail(message, code) {
  console.error(message);
  return code;
}

async function main() {
  const { command, flags, error } = parseArgs(process.argv.slice(2));
  const secret = process.env.CRON_SECRET;
  const baseUrl = process.env.RETENTION_BASE_URL || "http://localhost:3000";

  if (error || (command !== "dry-run" && command !== "execute-one")) {
    return fail("사용법: dry-run [--document-id <uuid>] | execute-one --document-id <uuid> --confirm <uuid>", 2);
  }
  const documentId = flags["document-id"];
  if (!secret) return fail("CRON_SECRET 환경 변수가 필요합니다.", 2);
  if (!isSafeBaseUrl(baseUrl)) return fail("RETENTION_BASE_URL 은 https 또는 localhost 만 허용합니다.", 2);
  if (documentId !== undefined && !UUID_RE.test(documentId)) return fail("--document-id 는 소문자 UUID 여야 합니다.", 2);

  const scope = documentId ? `&documentId=${documentId}` : "";
  const dry = await call(baseUrl, secret, `?mode=dry-run${scope}`);
  if (dry.status !== 200 || dry.body?.status !== "dry-run") return fail(`dry-run 실패: HTTP ${dry.status}`, 1);
  const candidates = dry.body.candidates;
  console.log(JSON.stringify({ step: "dry-run", counts: dry.body.counts, candidates }, null, 2));
  if (command === "dry-run") return 0;

  if (!documentId || flags.confirm !== documentId) return fail("execute-one 은 --document-id 와 같은 값의 --confirm 이 필요합니다.", 2);
  if (!Array.isArray(candidates) || !candidates.includes(documentId)) return fail("대상 서류가 dry-run 후보가 아니므로 실행하지 않습니다.", 1);

  const run = await call(baseUrl, secret, `?mode=execute&documentId=${documentId}`);
  if (run.status !== 200) return fail(`실행 실패: HTTP ${run.status}`, 1);
  if (run.body?.status === "dry-run") return fail("서버의 TEACHER_DOC_RETENTION_EXECUTE 가 'yes' 가 아니라 삭제하지 않았습니다(잠금).", 1);
  if (run.body?.status !== "done") return fail(`실행 결과: ${run.body?.status ?? "unknown"} ${run.body?.reason ?? ""}`, 1);

  const verdict = compareScopedResult(documentId, candidates, run.body.documents);
  // 삭제 직후 같은 서버로 읽기 전용 dry-run 을 다시 받아 대상 1건만 줄었는지 확인한다.
  const after = await call(baseUrl, secret, `?mode=dry-run&documentId=${documentId}`);
  const afterCheck =
    after.status === 200 && after.body?.status === "dry-run"
      ? compareCountsAfter(documentId, dry.body.counts, after.body.counts, after.body.candidates)
      : { ok: false, problems: [`사후 dry-run 실패: HTTP ${after.status}`] };
  console.log(JSON.stringify({ step: "execute-one", stats: run.body.stats, documents: run.body.documents, verdict, afterCheck }, null, 2));
  console.log("다음: 서버의 TEACHER_DOC_RETENTION_EXECUTE 와 TEACHER_DOC_RETENTION_ONLY_DOCUMENT_ID 를 제거(또는 EXECUTE 를 yes 가 아닌 값으로)하고 재배포하세요. 이후 scripts/sql/step53-retention-test-verify.sql 을 실행합니다.");
  return verdict.ok && afterCheck.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code));
}
