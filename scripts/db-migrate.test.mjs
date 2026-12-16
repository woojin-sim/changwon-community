import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { approvalToken, detectRisks, lintAll, lintMigration, newMigration } from "./db/migration-lint.mjs";
import {
  ALLOWED_PROJECT_REF,
  assertSafeCliArgs,
  blockedCommandReason,
  checkTarget,
  collectTargets,
  extractRefFromUrl,
  redactSecrets,
} from "./db/project-guard.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEAD = (extra = "") => `-- operator-approval: CONFIRMED tester 2026-11-23
-- risk-ack: ${extra}
-- rollback: drop later
`;

test("위험 작업(DROP·DATA·RLS·GRANT·PROTECTED)은 risk-ack 없이는 실패하고, 함수 본문의 DML 과 auth.uid() 는 오탐하지 않는다", () => {
  const r = (sql, extra) => lintMigration("20261201000000_x.sql", HEAD(extra) + sql);
  assert.ok(r("drop table public.a;", "").errors.some((e) => e.includes("DROP")));
  assert.equal(r("drop table public.a;", "DROP").errors.length, 0);
  assert.ok(r("update public.a set b = 1;", "").errors.some((e) => e.includes("DATA")));
  assert.ok(r("create policy p on public.a for select using (true);", "").errors.some((e) => e.includes("RLS")));
  assert.ok(r("grant execute on function public.f() to authenticated;", "").errors.some((e) => e.includes("GRANT")));
  assert.ok(r("select 1 from anon_private.posts;", "").errors.some((e) => e.includes("PROTECTED")));
  const safe = r(
    "create or replace function public.f() returns void language plpgsql as $$ begin delete from public.t where u = auth.uid(); end $$;",
    "",
  );
  assert.deepEqual(safe.errors, []);
  assert.deepEqual([...detectRisks("-- drop table x; /* delete from y */ select 'update a set b';").risks], []); // 주석·문자열 무시
});

test("새 public 테이블은 RLS 활성화 필수, 비밀값·잘못된 파일명·승인 헤더 누락은 실패, strict 는 CONFIRMED 만 통과", () => {
  const base = "20261201000000_x.sql";
  assert.ok(lintMigration(base, HEAD() + "create table public.a (id int);").errors.some((e) => e.includes("row level security")));
  assert.deepEqual(lintMigration(base, HEAD() + "create table public.a (id int); alter table public.a enable row level security;").errors, []);
  const jwtLike = ["ey" + "JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "ey" + "Jyb2xlIjoic2VydmljZSJ9"].join(".");
  assert.ok(lintMigration(base, HEAD() + `select '${jwtLike}';`).errors.some((e) => e.includes("비밀값")));
  assert.ok(lintMigration("bad.sql", HEAD() + "select 1;").errors.some((e) => e.includes("파일명")));
  assert.ok(lintMigration(base, "select 1;").errors.length >= 2);
  const draft = "-- operator-approval: NOT_CONFIRMED\n-- risk-ack:\n-- rollback: none\nselect 1;";
  assert.equal(lintMigration(base, draft).errors.length, 0);
  assert.equal(lintMigration(base, draft, { strict: true }).errors.length, 1);
});

test("db:new 템플릿은 승인 전·롤백 미기재 상태라 그대로는 lint 를 통과하지 못하고, 버전 중복은 실패한다", () => {
  const made = newMigration("Step54 Polls", new Date(Date.UTC(2026, 11, 1, 2, 3, 4)));
  assert.equal(made.filename, "20261201020304_step54_polls.sql");
  assert.ok(lintMigration(made.filename, made.content + "select 1;").errors.some((e) => e.includes("rollback")));
  assert.ok(newMigration("../evil").error);
  const dup = lintAll([
    { name: "20261201000000_a.sql", content: HEAD() + "select 1;" },
    { name: "20261201000000_b.sql", content: HEAD() + "select 1;" },
  ]);
  assert.equal(dup.ok, false);
});

test("승인 토큰은 내용·줄바꿈 정규화에 안정적이고 내용·승인 기록·대상 프로젝트가 바뀌면 달라진다", () => {
  const a = [{ name: "1_a.sql", content: "select 1;\r\n" }];
  assert.equal(approvalToken(a, ALLOWED_PROJECT_REF), approvalToken([{ name: "1_a.sql", content: "select 1;\n" }], ALLOWED_PROJECT_REF));
  assert.notEqual(approvalToken(a, ALLOWED_PROJECT_REF), approvalToken([{ name: "1_a.sql", content: "select 2;\n" }], ALLOWED_PROJECT_REF)); // SQL 변경
  const approved = [{ name: "1_a.sql", content: "-- operator-approval: CONFIRMED 운영자 2026-12-17\nselect 1;\n" }];
  const pending = [{ name: "1_a.sql", content: "-- operator-approval: NOT_CONFIRMED\nselect 1;\n" }];
  assert.notEqual(approvalToken(approved, ALLOWED_PROJECT_REF), approvalToken(pending, ALLOWED_PROJECT_REF)); // 승인 기록 변경
  assert.notEqual(approvalToken(a, ALLOWED_PROJECT_REF), approvalToken(a, "abcdefghijklmnopqrst")); // 같은 SQL 이라도 대상 프로젝트가 다르면 무효
  assert.match(approvalToken(a, ALLOWED_PROJECT_REF), /^[0-9a-f]{12}$/);
});

test("저장소 마이그레이션 폴더는 전체 lint 를 통과하고 기존 MIDHIGH SQL 은 격리 폴더에만 있다", () => {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const files = names.map((name) => ({ name, content: readFileSync(new URL(name, dir), "utf8") }));
  const report = lintAll(files, { strict: false });
  assert.equal(report.ok, true, JSON.stringify(report.results));
  // 기존 MIDHIGH SQL(step40~61)은 supabase/migrations 에 있으면 안 된다. 신규 파일은 step05 이후 이름만 사용한다.
  assert.equal(names.filter((n) => /step(4\d|5\d|6\d)/.test(n)).length, 0);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts["db:apply"], /migrate\.mjs apply/);
  const cli = readFileSync(new URL("./db/migrate.mjs", import.meta.url), "utf8");
  const code = cli.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /migration repair|--include-all|--password|SUPABASE_DB_PASSWORD/); // 이력 조정·비밀번호 처리 코드 없음
  // --yes 는 apply 의 push 한 곳에만 있고, 토큰·strict lint 검사 뒤에 도달한다. plan(dry-run)에는 전달하지 않는다.
  assert.equal((code.match(/--yes"/g) ?? []).length, 1); // db push 의 --yes 한 곳뿐
  assert.doesNotMatch(code, /shell:\s*(true|isWin)|npx/); // 셸 경유(DEP0190)·npx 임의 버전 실행 없음
  assert.match(code, /process\.execPath, \[CLI_ENTRY/); // 설치된 로컬 CLI 를 Node 로 직접 실행
  const apply = code.slice(code.indexOf('case "apply"'), code.indexOf("default:"));
  assert.match(apply, /runCli\(\["db", "push", "--remote", "--yes"\]\)/);
  assert.ok(apply.indexOf("lintAll(files, { strict: true })") < apply.indexOf("approvalToken(files, projectRef)"));
  assert.ok(apply.indexOf("requireLinked()") < apply.indexOf("approvalToken(files, projectRef)")); // 토큰은 검증된 대상 프로젝트에 묶인다
  assert.ok(apply.indexOf("given !== token") < apply.indexOf('"--yes"'));
  assert.doesNotMatch(code.slice(code.indexOf('case "plan"'), code.indexOf('case "apply"')), /"--yes"/);
});

const OTHER_REF = "abcdefghijklmnopqrst"; // 허용 ref 가 아닌 임의 값(다른 프로젝트 가정)
const GOOD = { linkedRef: ALLOWED_PROJECT_REF, urlRef: ALLOWED_PROJECT_REF, envRef: null, dbUrlSet: false };

test("대상 프로젝트 검증: 신규 ref 만 통과하고 다른 프로젝트·확인 불가·형식 오류는 차단한다", () => {
  assert.equal(checkTarget(GOOD).ok, true);
  assert.equal(checkTarget({ ...GOOD, linkedRef: OTHER_REF }).ok, false); // 다른(이전 서비스 포함) 프로젝트
  assert.equal(checkTarget({ ...GOOD, linkedRef: null }).ok, false); // 연결 대상 확인 불가
  assert.equal(checkTarget({ ...GOOD, linkedRef: "not a ref" }).ok, false);
  assert.equal(checkTarget({ ...GOOD, urlRef: OTHER_REF }).ok, false); // 환경변수 URL 불일치
  assert.equal(checkTarget({ ...GOOD, urlRef: null }).ok, false);
  assert.equal(checkTarget({ ...GOOD, envRef: OTHER_REF }).ok, false);
  assert.equal(checkTarget({ ...GOOD, dbUrlSet: true }).ok, false); // DB 접속 문자열 직접 지정
  assert.equal(extractRefFromUrl(`https://${ALLOWED_PROJECT_REF}.supabase.co`), ALLOWED_PROJECT_REF);
  assert.equal(extractRefFromUrl("https://example.com"), null);
  assert.equal(extractRefFromUrl("not a url"), null);
});

test("연결 정보 수집은 임시 폴더의 연결 표식과 .env.local 의 URL 에서 ref 만 읽는다", () => {
  const root = mkdtempSync(join(tmpdir(), "guard-"));
  assert.deepEqual(collectTargets(root, {}), { linkedRef: null, urlRef: null, envRef: null, dbUrlSet: false });
  mkdirSync(join(root, "supabase", ".temp"), { recursive: true });
  writeFileSync(join(root, "supabase", ".temp", "project-ref"), `${OTHER_REF}\n`);
  writeFileSync(join(root, ".env.local"), `NEXT_PUBLIC_SUPABASE_URL=https://${OTHER_REF}.supabase.co\n`);
  const got = collectTargets(root, {});
  assert.equal(got.linkedRef, OTHER_REF);
  assert.equal(got.urlRef, OTHER_REF);
  assert.equal(checkTarget(got).ok, false);
  assert.equal(collectTargets(root, { NEXT_PUBLIC_SUPABASE_URL: `https://${ALLOWED_PROJECT_REF}.supabase.co`, SUPABASE_DB_URL: "x" }).dbUrlSet, true);
});

test("CLI 인자는 허용 목록만 통과하고 reset·repair·link·db-url 등 위험 명령은 차단한다", () => {
  assert.equal(assertSafeCliArgs(["db", "push", "--remote", "--dry-run"]).ok, true);
  assert.equal(assertSafeCliArgs(["db", "push", "--remote", "--yes"]).ok, true);
  assert.equal(assertSafeCliArgs(["migration", "list", "--remote"]).ok, true);
  // 3.6.0 에서 쓰지 않는 --linked, 값 지정 --remote=<ref>(검증되지 않은 대상), 로컬 지정은 차단한다.
  for (const bad of [["db", "reset"], ["db", "reset", "--remote"], ["migration", "repair"], ["link", "--project-ref", OTHER_REF], ["db", "push", "--db-url", "x"], ["db", "push", "--include-all", "--remote"], ["db", "dump"], ["db", "push"], ["db", "push", "--linked", "--yes"], ["migration", "list", "--linked"], ["db", "push", `--remote=${OTHER_REF}`, "--yes"], ["migration", "list", `--remote=${OTHER_REF}`], ["db", "push", "--local", "--yes"]]) {
    assert.equal(assertSafeCliArgs(bad).ok, false, bad.join(" "));
  }
  for (const cmd of ["reset", "db-reset", "link", "push", "repair", "pull", "seed"]) assert.ok(blockedCommandReason(cmd), cmd);
  for (const cmd of ["new", "lint", "status", "plan", "apply", undefined]) assert.equal(blockedCommandReason(cmd), null, String(cmd));
  // 도구 자신의 명령(plan·apply)이 내부에서 쓰는 CLI 호출은 모두 허용 목록에 있다 — 허용·금지 규칙이 서로 충돌하지 않는다.
  const migrate = readFileSync(new URL("./db/migrate.mjs", import.meta.url), "utf8");
  const calls = [...migrate.matchAll(/runCli\((\[[^\]]*\])\)/g)].map((m) => JSON.parse(m[1]));
  assert.ok(calls.length >= 3);
  for (const args of calls) assert.equal(assertSafeCliArgs(args).ok, true, args.join(" "));
});

test("출력 보호: 키·토큰·DB 비밀번호·민감 환경변수 값을 가린다", () => {
  const jwt = ["ey" + "JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "ey" + "Jyb2xlIjoic2VydmljZSJ9", "c2lnbmF0dXJlc2lnbg"].join(".");
  const text = [jwt, "sb_secret_abcdefgh12345", "sbp_" + "a".repeat(24), "postgresql://postgres:hunter2pw@db.example.com:5432/postgres", "token=envsecretvalue99"].join("\n");
  const out = redactSecrets(text, { SOME_API_TOKEN: "envsecretvalue99" });
  for (const leaked of [jwt, "sb_secret_abcdefgh12345", "a".repeat(24), "hunter2pw", "envsecretvalue99"]) assert.ok(!out.includes(leaked), leaked);
  assert.ok(out.includes("db.example.com"));
});

test("STEP 05 기반 마이그레이션: 관리자 테이블은 사용자 쓰기 권한·정책이 없고 SECURITY DEFINER 는 감사·방어 트리거 함수 2개로 제한된다", () => {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const sql = readFileSync(new URL("20261216000000_step05_foundation.sql", dir), "utf8");
  const code = sql.replace(/--.*$/gm, "").toLowerCase();
  assert.match(code, /alter table public\.admin_roles enable row level security/);
  // SECURITY DEFINER 는 트리거 함수 2개에만 쓰고 모두 search_path 를 비우며 직접 호출 권한을 주지 않는다
  const definers = [...code.matchAll(/create function public\.(\w+)\(\)[^$]*?security definer[^$]*?set search_path = ''/g)].map((m) => m[1]).sort();
  assert.deepEqual(definers, ["admin_roles_audit", "admin_roles_guard"]);
  assert.equal((code.match(/security definer/g) ?? []).length, 2);
  assert.doesNotMatch(code, /grant execute on function public\.(admin_roles_audit|admin_roles_guard|admin_reject_change|set_updated_at)/);
  assert.doesNotMatch(code, /create policy[^;]*for (insert|update|delete|all)/);
  assert.doesNotMatch(code, /grant (insert|update|delete|all|truncate)[^;]* on (table )?public\.admin_roles to (public|anon|authenticated)/);
  assert.doesNotMatch(code, /grant execute on function public\.\w+\(\) to [^;]*\b(anon|public)\b/);
  assert.doesNotMatch(code, /insert into public\.admin_roles|service_role_key|midhigh|teacher/); // 관리자·회원 데이터 시드, 이전 서비스 참조 없음
  assert.match(sql, /^-- operator-approval: CONFIRMED \S+ \d{4}-\d{2}-\d{2}/m); // 운영자가 승인·적용한 상태. 적용된 SQL 은 수정하지 않는다
  // 최소 권한·이력 보존: service_role 은 삭제 불가·열 단위 쓰기만, 유효 권한은 회원당 1개, 기본 권한은 service_role 도 회수
  assert.doesNotMatch(code, /grant [^;]*\bdelete\b[^;]* on (table )?public\.admin_roles/);
  assert.match(code, /grant update \(revoked_at, revoked_by, note\) on public\.admin_roles to service_role/);
  assert.match(code, /grant insert \(user_id, role, granted_by, note\) on public\.admin_roles to service_role/);
  assert.match(code, /create unique index admin_roles_one_active_per_user_idx on public\.admin_roles \(user_id\) where revoked_at is null/);
  assert.match(code, /alter default privileges in schema public revoke all on tables from anon, authenticated, service_role/);
  assert.match(code, /revoke all on function public\.is_admin\(\) from public, anon, authenticated, service_role/);
  assert.match(code, /user_id uuid not null references auth\.users \(id\) on delete cascade/);
  // FK 정리 예외: 대상 회원이 auth.users 에서 이미 사라진 경우에만 부여자·해제자 NULL 화를 허용(일반 UPDATE 로 이력 지우기 차단)
  assert.match(code, /new\.granted_by is null and not exists \(select 1 from auth\.users u where u\.id = old\.granted_by\)/);
  assert.match(code, /new\.revoked_by is null and not exists \(select 1 from auth\.users u where u\.id = old\.revoked_by\)/);
  assert.doesNotMatch(code, /new\.(granted|revoked)_by is null\)/); // 무조건 NULL 허용 형태 금지
  // 부여자·해제자는 유효한 최고 관리자만 기록할 수 있다
  assert.equal((code.match(/r\.role = 'super_admin' and r\.revoked_at is null/g) ?? []).length >= 2, true);
  assert.match(code, /create trigger admin_roles_guard\s+before insert or update or delete on public\.admin_roles/);
  // 감사 기록: 회원 FK 없음, RLS, 서버 키는 조회만, 추가 전용 트리거, 같은 트랜잭션의 AFTER 트리거로 자동 기록
  const auditTable = /create table public\.admin_audit_logs \(([\s\S]*?)\n\);/.exec(code)?.[1] ?? "";
  assert.ok(auditTable.length > 0);
  assert.doesNotMatch(auditTable, /references/);
  assert.doesNotMatch(auditTable, /\b(email|phone|name|token|secret|password)\b/);
  assert.match(code, /alter table public\.admin_audit_logs enable row level security/);
  assert.match(code, /revoke all on table public\.admin_audit_logs from public, anon, authenticated, service_role/);
  const auditGrants = [...code.matchAll(/grant [^;]* on (?:table )?public\.admin_audit_logs to [^;]+/g)].map((m) => m[0].replace(/\s+/g, " "));
  assert.deepEqual(auditGrants, ["grant select on public.admin_audit_logs to service_role"]);
  assert.doesNotMatch(code, /create policy [^;]* on public\.admin_audit_logs/);
  assert.match(code, /create trigger admin_audit_logs_reject_row_change\s+before update or delete on public\.admin_audit_logs/);
  assert.match(code, /create trigger admin_audit_logs_reject_clear\s+before truncate on public\.admin_audit_logs/);
  assert.match(code, /create trigger admin_roles_reject_clear\s+before truncate on public\.admin_roles/);
  assert.match(code, /create trigger admin_roles_audit\s+after insert or update or delete on public\.admin_roles/);
  for (const action of ["grant_first", "grant_additional", "revoke", "role_change", "record_delete", "member_withdrawal"]) assert.ok(code.includes(`'${action}'`), action);
  const names = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const load = (list) => list.map((name) => ({ name, content: readFileSync(new URL(name, dir), "utf8") }));
  // 적용·승인된 STEP 05 는 strict(apply) 검사를 통과한다. 이후 마이그레이션은 승인 전(NOT_CONFIRMED)에도 일반 검사는 통과해야 한다.
  assert.equal(lintAll(load(["20261216000000_step05_foundation.sql"]), { strict: true }).ok, true);
  assert.equal(lintAll(load(names), { strict: false }).ok, true);
});
