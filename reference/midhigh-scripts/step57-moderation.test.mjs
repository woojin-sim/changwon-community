import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, URL }, { filename: path });
  return exports;
}

const lib = loadModule("src/lib/moderation.ts");
const sql = read("supabase/migrations/20261202000000_step57_moderation.sql");

function functionBody(name) {
  const start = sql.search(new RegExp(`create (or replace )?function ${name.replace(".", "\\.")}\\(`));
  assert.ok(start >= 0, `${name} 정의 없음`);
  const next = sql.slice(start + 10).search(/^(create|alter|revoke|grant|drop) /m);
  return sql.slice(start, next < 0 ? sql.length : start + 10 + next);
}

test("신규 마이그레이션은 승인 헤더 형식을 유지한다", () => {
  assert.match(sql, /^-- operator-approval: (NOT_CONFIRMED|CONFIRMED woojin-sim 2026-12-02)$/m);
});

test("제재 입력 검증: 기간·사유 길이·영구 제한 10자", () => {
  assert.deepEqual(Array.from(lib.SANCTION_DURATIONS, (d) => d.label), ["1일", "3일", "7일", "30일", "영구"]);
  assert.equal(lib.validateSanctionInput("warning", "", "경고 사유"), null);
  assert.ok(lib.validateSanctionInput("hack", "7d", "사유입니다"));
  assert.ok(lib.validateSanctionInput("restriction", "2d", "사유입니다"));
  assert.ok(lib.validateSanctionInput("restriction", "7d", "가"));
  assert.ok(lib.validateSanctionInput("restriction", "7d", "가".repeat(501)));
  assert.ok(lib.validateSanctionInput("restriction", "permanent", "짧은 사유"));
  assert.equal(lib.validateSanctionInput("restriction", "permanent", "반복적인 광고 게시로 영구 제한"), null);
  assert.ok(lib.validateAppealMessage("짧음"));
  assert.equal(lib.validateAppealMessage("가".repeat(10)), null);
  assert.ok(lib.validateAppealMessage("가".repeat(1001)));
});

test("오류 문구는 식별 정보 없이 코드별 안내만 반환한다", () => {
  assert.match(lib.describeModerationError({ message: "moderation_anon_target" }), /익명/);
  assert.match(lib.describeModerationError({ message: "sanction_duplicate" }), /이미 유효/);
  assert.match(lib.describeAppealError({ message: "appeal_duplicate" }), /이미/);
  assert.ok(!lib.describeModerationError({ message: "relation member_sanctions failed" }).includes("member_sanctions"));
  assert.equal(lib.isSanctionRestrictedError({ message: "활동이 제한된 계정입니다 (sanction_restricted)" }), true);
  assert.match(read("src/lib/anonymousBoard.ts"), /sanction_restricted/);
});

test("파서는 잘못된 행을 버리고 활동 제한 상태를 찾는다", () => {
  const rows = lib.parseMySanctions([
    { id: 1, kind: "warning", reason: "r", status: "active" },
    { id: 2, kind: "restriction", duration_code: "7d", reason: "r", status: "active", ends_at: "2030-01-01T00:00:00Z" },
    { id: 3, kind: "evil", reason: "r" },
    { kind: "warning" },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(lib.activeRestriction(rows)?.id, 2);
  assert.equal(lib.activeRestriction([rows[0]]), null);
  assert.equal(JSON.stringify(lib.parseMySanctions(null)), "[]");
  assert.equal(lib.parseReportContext([{ risk_hint: "bogus" }]).risk_hint, "low");
  assert.equal(lib.parseReportContext([{ risk_hint: "high", can_sanction: true }]).can_sanction, true);
});

test("테이블은 RLS 활성·정책 없음·직접 권한 회수", () => {
  for (const table of ["member_sanctions", "member_sanction_events", "sanction_appeals", "content_moderation_actions"]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.ok(!new RegExp(`create policy \\w+ on public\\.${table}\\b`).test(sql), `${table} 에 정책이 있으면 안 됨`);
    assert.match(sql, new RegExp(`revoke all on public\\.${table} from public, anon, authenticated`));
  }
});

test("모든 SECURITY DEFINER 함수는 search_path 를 고정하고 anon 실행 권한이 없다", () => {
  const header = (body) => body.split(/\bas \$\w*\$/i)[0];
  const definers = sql.split(/create (?:or replace )?function /).slice(1).filter((body) => /security definer/i.test(header(body)));
  assert.ok(definers.length >= 15);
  for (const body of definers) {
    assert.match(header(body), /set search_path (=|to) ''/i, body.slice(0, 60));
  }
  assert.ok(!/grant execute[^;]*to (anon|public)/i.test(sql));
  assert.match(sql, /revoke all on function public\.moderation_is_restricted\(uuid\) from public, anon, authenticated/);
});

test("관리자 RPC 는 호출자 관리자 여부를 DB 에서 검사한다", () => {
  for (const name of [
    "public.admin_report_apply_sanction",
    "public.admin_report_set_content_hidden",
    "public.admin_sanction_lift",
    "public.admin_report_context",
    "public.admin_report_member_sanctions",
    "public.admin_appeal_list",
    "public.admin_appeal_decide",
  ]) {
    assert.match(functionBody(name), /midhigh_admins|moderation_admin_only/, name);
  }
});

test("회원 제재 대상은 서버가 신고에서 정하며 익명·본인·관리자 대상은 거부한다", () => {
  const body = functionBody("public.admin_report_apply_sanction");
  assert.match(body, /target_author_id/);
  assert.match(body, /moderation_anon_target/);
  assert.match(body, /moderation_self_target/);
  assert.match(body, /moderation_admin_target/);
  assert.match(body, /moderation_report_dismissed/);
  assert.match(body, /advisory_xact_lock/);
  assert.match(body, /sanction_duplicate/);
  assert.ok(!/p_user_id|p_target_user/.test(body), "클라이언트가 대상 회원을 지정하면 안 됨");
});

test("쓰기 경로 트리거: 일반·익명 글·댓글·투표·첨부·한줄", () => {
  for (const trigger of [
    "moderation_guard_posts", "moderation_guard_comments", "moderation_guard_oneline", "moderation_guard_reservations",
    "moderation_guard_comment_images", "moderation_guard_polls", "moderation_guard_ballots",
    "moderation_guard_anon_posts", "moderation_guard_anon_comments", "moderation_guard_anon_comment_images",
    "moderation_guard_anon_polls", "moderation_guard_anon_ballots",
  ]) {
    assert.match(sql, new RegExp(`create trigger ${trigger}\\b`));
  }
  assert.match(sql, /ends_at is null or [\w.]*ends_at > now\(\)/);
  assert.match(sql, /lifted_at is null/);
});

test("숨김: 제한적 SELECT 정책과 익명·알림 RPC 필터, 숨김 열 직접 변경 차단", () => {
  assert.match(sql, /create policy moderation_hidden_posts on public\.posts\s+as restrictive/i);
  assert.match(sql, /create policy moderation_hidden_comments on public\.comments\s+as restrictive/i);
  for (const name of ["public.anon_get_post", "public.anon_list_comments", "public.anon_list_posts", "public.anon_comment_images", "public.notification_list"]) {
    assert.match(functionBody(name), /hidden_at|moderation_hidden_at/, `${name} 숨김 필터`);
  }
  assert.match(functionBody("public.moderation_protect_hidden"), /moderation_forbidden/);
});

test("숨김 글·댓글 정보 노출 차단: 댓글 정책, 댓글 이미지·Storage, 투표 조회, 관리자 예외", () => {
  const commentPolicy = sql.match(/create policy moderation_hidden_comments on public\.comments[\s\S]*?;\n/)[0];
  assert.match(commentPolicy, /moderation_post_hidden_from_me\(post_id\)/);
  assert.match(commentPolicy, /moderation_viewer_is_admin/);
  assert.match(sql, /create policy moderation_hidden_comment_images on public\.comment_images\s+as restrictive for select[\s\S]*?from public\.comments c where c\.id = comment_images\.comment_id/);
  assert.match(sql, /create policy moderation_hidden_comment_image_objects on storage\.objects\s+as restrictive for select[\s\S]*?bucket_id <> 'comment-images'/);
  assert.match(sql, /create policy moderation_hidden_anon_comment_image_objects on storage\.objects\s+as restrictive for select[\s\S]*?bucket_id <> 'anon-comment-images'[\s\S]*?moderation_anon_image_hidden_from_me\(name\)/);
  assert.match(functionBody("public.poll_get"), /moderation_post_hidden_from_me\(p_post_id\)\s+then\s+return null/);
  assert.match(functionBody("public.anon_poll_get"), /moderation_anon_post_hidden_from_me\(p_post_id\)\s+then\s+return null/);
  assert.match(functionBody("public.anon_get_post"), /hidden_at is null or public\.moderation_viewer_is_admin\(\)/);
  for (const name of ["public.anon_list_comments", "public.anon_comment_images"]) {
    const body = functionBody(name);
    assert.match(body, /not public\.moderation_anon_post_hidden_from_me\(p_post_id\)/, `${name} 부모 글 숨김`);
    assert.match(body, /hidden_at is null or public\.moderation_viewer_is_admin\(\)/, `${name} 관리자 예외`);
  }
  // 헬퍼는 호출자가 관리자가 아닐 때만 true 이므로 관리자 검토 접근은 유지된다.
  for (const name of ["public.moderation_post_hidden_from_me", "public.moderation_anon_post_hidden_from_me", "public.moderation_anon_image_hidden_from_me"]) {
    assert.match(functionBody(name), /not exists \(select 1 from public\.midhigh_admins/, name);
    assert.match(sql, new RegExp(`revoke all on function ${name.replace(".", "\\.")}\\([^)]*\\) from public, anon, authenticated`));
  }
  // 숨김 글 투표 참여는 ballots 트리거가 계속 막는다.
  assert.match(sql, /moderation_guard_ballots\s+before insert on public\.post_poll_ballots[\s\S]*?moderation_guard_public_child/);
  assert.match(sql, /moderation_guard_anon_ballots\s+before insert on anon_private\.post_poll_ballots[\s\S]*?moderation_guard_anon_child/);
});

test("신고자 식별값과 익명 작성자 식별값은 제재·알림 응답에 복사되지 않는다", () => {
  for (const name of ["public.my_sanctions", "public.my_moderation_notices", "public.admin_report_context", "public.admin_appeal_list"]) {
    assert.ok(!/reporter_id/.test(functionBody(name)), `${name} 에 reporter_id`);
  }
  for (const name of ["public.my_sanctions", "public.admin_report_context", "public.admin_appeal_list"]) {
    assert.ok(!/post_authors|comment_authors/.test(functionBody(name)), `${name} 이 익명 작성자 테이블을 조회`);
  }
  assert.ok(!/anon_private\.\w+_authors[^;]*insert into public\./is.test(sql));
});

test("UI 연결: 신고 관리에 조치 패널, 메뉴 링크, 이의신청 화면", () => {
  assert.match(read("src/app/admin/reports/page.tsx"), /<ReportModerationPanel report=\{row\}/);
  assert.match(read("src/components/HeaderProfileMenu.tsx"), /href="\/my-activity\/sanctions"/);
  assert.match(read("src/components/ReportModerationPanel.tsx"), /role="alertdialog"/);
  assert.match(read("src/app/admin/appeals/page.tsx"), /MODERATION_RPC\.appealDecide/);
  assert.ok(!/user_id|p_user_id/.test(read("src/components/ReportModerationPanel.tsx")), "패널은 대상 회원 ID 를 전달하지 않음");
});
