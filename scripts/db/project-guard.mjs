// 마이그레이션 도구의 대상 프로젝트 검증과 출력 보호(순수 함수 중심). DB·네트워크에 접속하지 않는다.
// 허용 목록 방식이므로 허용된 ref 하나 외의 모든 프로젝트(이전 서비스 포함)는 자동으로 차단된다.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 창원 부동산 커뮤니티(창부대로) 신규 Supabase 프로젝트. ref 는 비밀값이 아니다.
export const ALLOWED_PROJECT_REF = "fqhhxqvqmuzysexvolpg";
const REF_PATTERN = /^[a-z]{20}$/;

// 도구가 호출할 수 있는 supabase CLI 인자 조합. 이 목록에 없는 조합은 실행하지 않는다.
// 3.6.0 에서 원격 대상은 --remote(연결된 프로젝트)로 지정한다. 값을 붙인 --remote=<ref|url> 형태는 목록에 없으므로 차단된다.
const ALLOWED_CLI = [
  ["migration", "list", "--remote"],
  ["db", "push", "--remote", "--dry-run"],
  ["db", "push", "--remote", "--yes"],
];
const FORBIDDEN_CLI_WORDS = ["reset", "repair", "link", "login", "--linked", "--local", "--db-url", "--password", "--include-all", "--debug", "--project-ref", "dump", "pull"];

export function assertSafeCliArgs(args) {
  const joined = args.join(" ");
  const forbidden = FORBIDDEN_CLI_WORDS.find((w) => args.includes(w));
  if (forbidden) return { ok: false, reason: `허용되지 않는 CLI 인자(${forbidden})` };
  if (!ALLOWED_CLI.some((a) => a.join(" ") === joined)) return { ok: false, reason: "허용 목록에 없는 CLI 명령" };
  return { ok: true };
}

// 위험한 서브명령을 직접 요청한 경우를 구분해 안내한다(db:reset 같은 별칭 포함).
export function blockedCommandReason(cmd) {
  if (!cmd) return null;
  const c = String(cmd).toLowerCase();
  if (/(reset|repair|link|login|push|pull|dump|drop|wipe|truncate|seed)/.test(c)) {
    return `'${c}' 은(는) 이 도구에서 지원하지 않는 위험 명령입니다. 허용 명령: new, lint, status, plan, apply.`;
  }
  return null;
}

export function extractRefFromUrl(url) {
  try {
    const host = new URL(String(url).trim()).hostname.toLowerCase();
    const m = /^([a-z0-9]+)\.supabase\.co$/.exec(host);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function readEnvFileVar(path, name) {
  if (!existsSync(path)) return null;
  const line = readFileSync(path, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "") : null;
}

// 연결 대상 정보를 모은다. 값(키·URL)은 반환하되 호출자가 출력하지 않는다.
export function collectTargets(root, env = process.env) {
  const marker = join(root, "supabase", ".temp", "project-ref");
  const linkedRef = existsSync(marker) ? readFileSync(marker, "utf8").trim() : null;
  const urlRef = extractRefFromUrl(env.NEXT_PUBLIC_SUPABASE_URL ?? readEnvFileVar(join(root, ".env.local"), "NEXT_PUBLIC_SUPABASE_URL") ?? "");
  return { linkedRef, urlRef, envRef: env.SUPABASE_PROJECT_REF ?? env.SUPABASE_PROJECT_ID ?? null, dbUrlSet: Boolean(env.SUPABASE_DB_URL || env.DATABASE_URL) };
}

// 원격 명령 실행 전 검사. 하나라도 어긋나거나 확인할 수 없으면 차단한다.
export function checkTarget({ linkedRef, urlRef, envRef, dbUrlSet }, allowed = ALLOWED_PROJECT_REF) {
  if (!linkedRef) return { ok: false, reason: "연결된 프로젝트를 확인할 수 없습니다(supabase/.temp/project-ref 없음)." };
  if (!REF_PATTERN.test(linkedRef)) return { ok: false, reason: "연결된 프로젝트 ref 형식이 올바르지 않아 확인할 수 없습니다." };
  if (linkedRef !== allowed) return { ok: false, reason: "연결된 프로젝트가 창부대로 신규 프로젝트가 아닙니다." };
  if (!urlRef) return { ok: false, reason: "NEXT_PUBLIC_SUPABASE_URL 에서 프로젝트를 확인할 수 없습니다." };
  if (urlRef !== allowed) return { ok: false, reason: "환경변수의 Supabase URL 이 창부대로 신규 프로젝트가 아닙니다." };
  if (envRef && envRef !== allowed) return { ok: false, reason: "환경변수의 프로젝트 ref 가 창부대로 신규 프로젝트가 아닙니다." };
  if (dbUrlSet) return { ok: false, reason: "SUPABASE_DB_URL/DATABASE_URL 이 설정되어 있어 대상 DB 를 확인할 수 없습니다. 제거 후 다시 실행하세요." };
  return { ok: true };
}

const SECRET_PATTERNS = [
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
  /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g,
  /\bsbp_[a-z0-9]{20,}/g,
  /(postgres(?:ql)?:\/\/[^\s:@/]+:)[^\s@]+@/gi,
];
const SECRET_ENV_NAME = /(KEY|SECRET|TOKEN|PASSWORD|DB_URL|DATABASE_URL)/i;

// CLI 출력에 비밀값이 섞여도 그대로 표시하지 않는다.
export function redactSecrets(text, env = process.env) {
  let out = String(text);
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 8 && SECRET_ENV_NAME.test(name)) out = out.split(value).join("[REDACTED]");
  }
  out = out.replace(SECRET_PATTERNS[3], "$1[REDACTED]@");
  for (const re of SECRET_PATTERNS.slice(0, 3)) out = out.replace(re, "[REDACTED]");
  return out;
}
