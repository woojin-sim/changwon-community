// 창원 부동산 커뮤니티 SQL 마이그레이션 도구. 사용법은 docs/sql-migration-workflow.md.
// 기존 MIDHIGH SQL 은 reference/midhigh-sql/ 에 격리되어 있으며 이 도구는 supabase/migrations/ 만 대상으로 한다.
// 이 도구는 비밀번호·키를 읽거나 저장하지 않고, 'migration repair'·--include-all 등 이력 조정 명령은 호출하지 않는다.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { approvalToken, lintAll, newMigration } from "./migration-lint.mjs";
import { assertSafeCliArgs, blockedCommandReason, checkTarget, collectTargets, redactSecrets } from "./project-guard.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");
// 설치된 로컬 CLI(node_modules/supabase)를 Node 로 직접 실행한다. npx·셸을 거치지 않으므로 버전이 package-lock 과 일치하고 인자가 셸에 해석되지 않는다.
const CLI_ENTRY = join(ROOT, "node_modules", "supabase", "dist", "supabase.js");

function loadFiles() {
  if (!existsSync(MIGRATIONS)) return [];
  return readdirSync(MIGRATIONS)
    .filter((f) => !f.startsWith("."))
    .sort()
    .map((name) => ({ name, content: readFileSync(join(MIGRATIONS, name), "utf8") }));
}

function printLint(report) {
  for (const r of report.results) {
    const risks = r.risks.length ? ` 위험:${r.risks.join(",")}` : "";
    console.log(`${r.errors.length ? "FAIL" : "ok  "} ${r.name} [승인:${r.gate}${risks}]`);
    for (const e of r.errors) console.log(`     - ${e}`);
    for (const w of r.warnings) console.log(`     ~ ${w}`);
  }
}

function runCli(args) {
  const safe = assertSafeCliArgs(args);
  if (!safe.ok) { console.error(`BLOCKED: ${safe.reason}`); return 1; }
  if (!existsSync(CLI_ENTRY)) { console.error("BLOCKED: 설치된 Supabase CLI(node_modules/supabase)를 찾을 수 없습니다. npm ci 후 다시 실행하세요."); return 1; }
  // 출력은 비밀값을 가린 뒤에만 표시한다. CLI 는 확인 프롬프트가 필요 없도록 stdin 을 연결하지 않는다.
  const res = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", shell: false });
  if (res.stdout) process.stdout.write(redactSecrets(res.stdout));
  if (res.stderr) process.stderr.write(redactSecrets(res.stderr));
  return res.status ?? 1;
}

// 원격 명령 전에 연결 대상이 창부대로 신규 프로젝트인지 확인한다. 확인할 수 없거나 다르면 실행하지 않는다.
// 통과하면 검증된 프로젝트 ref 를 반환하며, 승인 토큰이 이 값에 묶인다.
function requireLinked() {
  const targets = collectTargets(ROOT);
  const check = checkTarget(targets);
  if (check.ok) return targets.linkedRef;
  console.error(`BLOCKED: ${check.reason} 운영자가 신규 프로젝트로 연결했는지 확인하세요(참고: docs/sql-migration-workflow.md). 값은 출력하지 않습니다.`);
  return null;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const blocked = blockedCommandReason(cmd);
  if (blocked) { console.error(`BLOCKED: ${blocked}`); return 2; }
  switch (cmd) {
    case "new": {
      const made = newMigration(rest[0]);
      if (made.error) { console.error(made.error); return 2; }
      mkdirSync(MIGRATIONS, { recursive: true });
      const path = join(MIGRATIONS, made.filename);
      if (existsSync(path)) { console.error("같은 이름의 파일이 이미 있습니다."); return 2; }
      writeFileSync(path, made.content, { encoding: "utf8", flag: "wx" });
      console.log(`생성: supabase/migrations/${made.filename}\n헤더(operator-approval·risk-ack·rollback)를 채우고 SQL 을 작성한 뒤 npm run db:lint 를 실행하세요. 원격에는 적용되지 않았습니다.`);
      return 0;
    }
    case "lint": {
      const report = lintAll(loadFiles(), { strict: false });
      printLint(report);
      console.log(report.ok ? `검사 통과(${report.results.length}개 파일). 원격 DB 접속 없음.` : "검사 실패.");
      return report.ok ? 0 : 1;
    }
    case "status": {
      if (!requireLinked()) return 3;
      return runCli(["migration", "list", "--remote"]); // 읽기 전용: 로컬·원격 이력 비교
    }
    case "plan": {
      const files = loadFiles();
      const report = lintAll(files, { strict: false });
      printLint(report);
      if (!report.ok) return 1;
      const pending = report.results.filter((r) => r.gate !== "CONFIRMED").length;
      if (pending) console.log(`\n주의: 운영자 승인(CONFIRMED) 전 파일 ${pending}개. 적용하려면 승인 기록 후 다시 plan 을 실행하세요.`);
      const projectRef = requireLinked();
      if (!projectRef) return 3;
      const code = runCli(["db", "push", "--remote", "--dry-run"]); // 원격 변경 없음
      if (code !== 0) return code;
      console.log(`\n승인 토큰: ${approvalToken(files, projectRef)}  (대상 프로젝트나 파일 내용이 바뀌면 달라집니다)`);
      console.log("위 변경 목록을 검토·승인한 뒤: npm run db:apply -- --approve <토큰>");
      return 0;
    }
    case "apply": {
      const i = rest.indexOf("--approve");
      const given = i >= 0 ? rest[i + 1] : "";
      const files = loadFiles();
      const report = lintAll(files, { strict: true });
      printLint(report);
      if (!report.ok) { console.error("BLOCKED: 검사 실패 또는 운영자 승인(CONFIRMED) 미기록 파일이 있어 적용하지 않습니다."); return 1; }
      const projectRef = requireLinked();
      if (!projectRef) return 3;
      const token = approvalToken(files, projectRef);
      if (!given || given !== token) {
        console.error("BLOCKED: --approve 토큰이 없거나 현재 대상 프로젝트·파일 내용과 일치하지 않습니다. npm run db:plan 으로 변경을 다시 확인하세요.");
        return 1;
      }
      // 토큰·승인 헤더·위험 SQL 검사를 모두 통과한 뒤에만 도달한다. 에이전트 모드 CLI 는 --yes 없이는 아무것도 적용하지 않는다.
      return runCli(["db", "push", "--remote", "--yes"]);
    }
    default:
      console.log("사용법: node scripts/db/migrate.mjs <new <이름> | lint | status | plan | apply --approve <토큰>>");
      return cmd ? 2 : 0;
  }
}

process.exitCode = main(process.argv.slice(2));
