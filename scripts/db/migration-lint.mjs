// Supabase 마이그레이션 정적 검사(순수 함수). DB·네트워크에 접속하지 않는다.
import { createHash } from "node:crypto";

export const RISK_CATEGORIES = ["DROP", "TRUNCATE", "DATA", "RLS", "GRANT", "PROTECTED"];
export const FILE_PATTERN = /^(\d{14})_([a-z0-9_]{1,60})\.sql$/;

// 주석 제거, 문자열 비움, 문장 분리. 달러 인용(함수 본문)은 주석·문자열을 정리해 유지하고 top 에는 비워 둔다.
export function tokenizeSql(src) {
  const statements = [];
  let full = "";
  let top = "";
  const n = src.length;
  let i = 0;
  const push = () => {
    if (full.trim()) statements.push({ text: full, top });
    full = "";
    top = "";
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "-" && d === "-") {
      const j = src.indexOf("\n", i);
      i = j < 0 ? n : j;
      continue;
    }
    if (c === "/" && d === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === "/" && src[j + 1] === "*") { depth++; j += 2; }
        else if (src[j] === "*" && src[j + 1] === "/") { depth--; j += 2; }
        else j++;
      }
      i = j;
      full += " ";
      top += " ";
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") { j += 2; continue; }
          break;
        }
        j++;
      }
      i = j + 1;
      full += "''";
      top += "''";
      continue;
    }
    if (c === '"') {
      let j = src.indexOf('"', i + 1);
      if (j < 0) j = n - 1;
      full += src.slice(i, j + 1);
      top += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        const end = src.indexOf(tag, i + tag.length);
        const j = end < 0 ? n : end;
        const inner = tokenizeSql(src.slice(i + tag.length, j)).map((s) => s.text).join(";");
        full += tag + inner + tag;
        top += tag + tag;
        i = end < 0 ? n : j + tag.length;
        continue;
      }
    }
    if (c === ";") { push(); i++; continue; }
    full += c;
    top += c;
    i++;
  }
  push();
  return statements;
}

const PROTECTED_OPS =
  /\b(table|trigger|policy|index|view|function|insert into|update|delete from|truncate( table)?) (if (not )?exists )?(only )?(auth|storage|supabase_migrations)\s*\./;

export function detectRisks(src) {
  const risks = new Set();
  const publicTables = [];
  const rlsEnabled = new Set();
  for (const st of tokenizeSql(src)) {
    const lc = st.text.toLowerCase().replace(/\s+/g, " ");
    const isFn = /^\s*create (or replace )?(function|procedure)\b/.test(lc);
    const dataScope = (isFn ? st.top : st.text).toLowerCase().replace(/\s+/g, " ");
    if (/\bdrop\b/.test(lc)) risks.add("DROP");
    if (/\btruncate\b/.test(lc)) risks.add("TRUNCATE");
    if (/\bdelete from\b/.test(dataScope) || /\bupdate (only )?[\w."]+ set\b/.test(dataScope)) risks.add("DATA");
    if (/\bdisable row level security\b|\bno force row level security\b|\b(create|alter|drop) policy\b/.test(lc)) risks.add("RLS");
    if (/^\s*(grant|revoke)\b|\balter default privileges\b/.test(lc)) risks.add("GRANT");
    if (/\banon_private\b/.test(lc) || PROTECTED_OPS.test(lc) || /\bon (auth|storage)\.[a-z_"]+/.test(lc)) risks.add("PROTECTED");
    const created = /^\s*create (unlogged )?table (if not exists )?(?:public\s*\.\s*)?"?(\w+)"?\s*[( ]/.exec(lc);
    if (created) publicTables.push(created[3]);
    const enabled = /^\s*alter table (if exists )?(only )?(?:public\s*\.\s*)?"?(\w+)"? enable row level security\b/.exec(lc);
    if (enabled) rlsEnabled.add(enabled[3]);
  }
  return { risks, tablesWithoutRls: publicTables.filter((t) => !rlsEnabled.has(t)) };
}

const SECRET_PATTERNS = [
  [/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, "JWT 형태의 토큰"],
  [/\bsb_secret_[A-Za-z0-9_-]{8,}/, "Supabase secret key"],
  [/\bsbp_[a-z0-9]{20,}/, "Supabase access token"],
  [/postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@]+@/i, "비밀번호가 포함된 DB 접속 문자열"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "개인 키"],
];

// 헤더 값은 같은 줄에서만 읽는다([ \t] 사용: \s 는 줄바꿈을 넘어 다음 주석을 값으로 오인한다).
export function parseHeader(src) {
  const gateMatch = /^--[ \t]*operator-approval:[ \t]*(\S+)([^\n]*)$/im.exec(src);
  const ackMatch = /^--[ \t]*risk-ack:([^\n]*)$/im.exec(src);
  const rollbackMatch = /^--[ \t]*rollback:[ \t]*(\S[^\n]*)$/im.exec(src);
  let gate = "MISSING";
  if (gateMatch) {
    const confirmed = gateMatch[1].toUpperCase() === "CONFIRMED" && /\S/.test(gateMatch[2]) && /\d{4}-\d{2}-\d{2}/.test(gateMatch[2]);
    gate = confirmed ? "CONFIRMED" : "NOT_CONFIRMED";
  }
  const acked = new Set(
    (ackMatch ? ackMatch[1] : "").split(/[\s,]+/).map((t) => t.toUpperCase()).filter((t) => RISK_CATEGORIES.includes(t)),
  );
  return { gate, acked, hasRollback: Boolean(rollbackMatch) };
}

export function lintMigration(filename, src, { strict = false } = {}) {
  const errors = [];
  const warnings = [];
  if (!FILE_PATTERN.test(filename)) errors.push("파일명은 <14자리 UTC 타임스탬프>_<소문자_숫자_밑줄>.sql 이어야 합니다.");
  if (src.charCodeAt(0) === 0xfeff) errors.push("UTF-8 BOM 이 있습니다.");
  const { risks, tablesWithoutRls } = detectRisks(src);
  if (tokenizeSql(src).length === 0) errors.push("실행할 SQL 문이 없습니다.");
  for (const [re, label] of SECRET_PATTERNS) if (re.test(src)) errors.push(`비밀값으로 보이는 문자열(${label})이 있습니다.`);
  const header = parseHeader(src);
  for (const risk of risks) {
    if (!header.acked.has(risk)) errors.push(`위험 작업 ${risk} 이(가) 감지되었으나 '-- risk-ack:' 헤더에 명시되지 않았습니다.`);
  }
  for (const t of tablesWithoutRls) errors.push(`새 테이블 ${t} 에 'enable row level security' 가 없습니다.`);
  if (!header.hasRollback) errors.push("'-- rollback:' 헤더(수동 롤백 방법)가 없거나 비어 있습니다.");
  if (header.gate === "MISSING") errors.push("'-- operator-approval:' 헤더가 없습니다.");
  if (strict && header.gate !== "CONFIRMED") {
    errors.push("적용하려면 '-- operator-approval: CONFIRMED <승인자> <YYYY-MM-DD>' 로 운영자 승인이 기록되어야 합니다.");
  }
  for (const a of header.acked) if (!risks.has(a)) warnings.push(`risk-ack 에 적었으나 감지되지 않은 항목: ${a}`);
  return { errors, warnings, risks: [...risks].sort(), gate: header.gate };
}

export function lintAll(files, options) {
  const results = files.map((f) => ({ name: f.name, ...lintMigration(f.name, f.content, options) }));
  const seen = new Map();
  for (const f of files) {
    const m = FILE_PATTERN.exec(f.name);
    if (!m) continue;
    if (seen.has(m[1])) results.find((r) => r.name === f.name).errors.push(`버전 ${m[1]} 이(가) ${seen.get(m[1])} 와 중복됩니다.`);
    else seen.set(m[1], f.name);
  }
  return { ok: results.every((r) => r.errors.length === 0), results };
}

// 검토한 내용과 적용할 내용이 같음을 보증하는 토큰: 대상 프로젝트 ref + 정렬된 파일명+내용(줄바꿈 정규화)의 SHA-256 앞 12자.
// 승인 헤더(operator-approval)도 내용에 포함되므로 SQL·승인 기록·대상 프로젝트 중 하나라도 바뀌면 기존 토큰은 무효가 된다.
export function approvalToken(files, projectRef = "") {
  const hash = createHash("sha256");
  hash.update(`project:${projectRef}\0`);
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    hash.update(`${f.name}\0${f.content.replace(/\r\n/g, "\n")}\0`);
  }
  return hash.digest("hex").slice(0, 12);
}

export function newMigration(rawName, now = new Date()) {
  const name = String(rawName ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  if (!/^[a-z0-9_]{1,60}$/.test(name)) return { error: "이름은 영문 소문자·숫자·밑줄(최대 60자)만 사용할 수 있습니다. 예: step05_core_schema" };
  const pad = (v) => String(v).padStart(2, "0");
  const ts = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const filename = `${ts}_${name}.sql`;
  const content = `-- migration: ${name}
-- operator-approval: NOT_CONFIRMED
-- (운영자 검토 후 'CONFIRMED <승인자> <YYYY-MM-DD>' 로 바꾼다. 그 전에는 db:apply 가 거절한다.)
-- risk-ack:
-- (DROP, TRUNCATE, DATA, RLS, GRANT, PROTECTED 중 해당 항목을 위 줄에 쉼표로 적는다. 없으면 비워 둔다.)
-- rollback:
-- (위 줄에 수동 롤백 방법을 한 줄로 적는다. 비어 있으면 db:lint 가 실패한다.)

`;
  return { filename, content };
}
