import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { approvalToken, detectRisks, lintAll, lintMigration, newMigration } from "./db/migration-lint.mjs";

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

test("승인 토큰은 내용·줄바꿈 정규화에 안정적이고 내용이 바뀌면 달라진다", () => {
  const a = [{ name: "1_a.sql", content: "select 1;\r\n" }];
  assert.equal(approvalToken(a), approvalToken([{ name: "1_a.sql", content: "select 1;\n" }]));
  assert.notEqual(approvalToken(a), approvalToken([{ name: "1_a.sql", content: "select 2;\n" }]));
  assert.match(approvalToken(a), /^[0-9a-f]{12}$/);
});

test("저장소 마이그레이션 폴더는 전체 lint 를 통과하고 기존 MIDHIGH SQL 은 격리 폴더에만 있다", () => {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const files = names.map((name) => ({ name, content: readFileSync(new URL(name, dir), "utf8") }));
  const report = lintAll(files, { strict: false });
  assert.equal(report.ok, true, JSON.stringify(report.results));
  // STEP 05 이전에는 신규 마이그레이션이 없다. 기존 MIDHIGH SQL(step40~61)은 supabase/migrations 에 있으면 안 된다.
  assert.equal(names.filter((n) => /step(4\d|5\d|6\d)/.test(n)).length, 0);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts["db:apply"], /migrate\.mjs apply/);
  const cli = readFileSync(new URL("./db/migrate.mjs", import.meta.url), "utf8");
  const code = cli.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /migration repair|--include-all|--password|SUPABASE_DB_PASSWORD/); // 이력 조정·비밀번호 처리 코드 없음
  // --yes 는 apply 의 push 한 곳에만 있고, 토큰·strict lint 검사 뒤에 도달한다. plan(dry-run)에는 전달하지 않는다.
  assert.equal((code.match(/--yes"/g) ?? []).length, 2); // npx 자체의 --yes 와 db push 의 --yes
  const apply = code.slice(code.indexOf('case "apply"'), code.indexOf("default:"));
  assert.match(apply, /runCli\(\["db", "push", "--linked", "--yes"\]\)/);
  assert.ok(apply.indexOf("lintAll(files, { strict: true })") < apply.indexOf("approvalToken(files)"));
  assert.ok(apply.indexOf("given !== token") < apply.indexOf('"--yes"'));
  assert.doesNotMatch(code.slice(code.indexOf('case "plan"'), code.indexOf('case "apply"')), /"--yes"/);
});
