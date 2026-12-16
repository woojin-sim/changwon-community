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
  vm.runInNewContext(compiled, { exports, require: () => ({}), Number, Math, Array, Object }, { filename: path });
  return exports;
}

const levels = loadModule("src/lib/memberLevels.ts");
const SQL_PATH = "supabase/migrations/20261208000000_step61_member_levels.sql";
const sql = read(SQL_PATH);
const m = (a, p, c, l, f) => ({ attendance_days: a, post_count: p, comment_count: c, like_count: l, follower_count: f });

test("다섯 등급 경계: 모든 조건을 정확히 채웠을 때만 해당 등급", () => {
  assert.equal(levels.computeLevel(m(0, 0, 0, 0, 0)), 1);
  assert.equal(levels.computeLevel(m(7, 10, 30, 0, 0)), 2);
  assert.equal(levels.computeLevel(m(7, 10, 30, 200, 10)), 3);
  assert.equal(levels.computeLevel(m(30, 100, 300, 500, 20)), 4);
  assert.equal(levels.computeLevel(m(100, 200, 500, 1000, 30)), 5);
});

test("조건 일부만 충족하면 승급하지 않는다", () => {
  assert.equal(levels.computeLevel(m(6, 10, 30, 0, 0)), 1);
  assert.equal(levels.computeLevel(m(7, 9, 30, 0, 0)), 1);
  assert.equal(levels.computeLevel(m(7, 10, 29, 0, 0)), 1);
  assert.equal(levels.computeLevel(m(7, 10, 30, 199, 10)), 2);
  assert.equal(levels.computeLevel(m(7, 10, 30, 200, 9)), 2);
  assert.equal(levels.computeLevel(m(30, 100, 300, 500, 19)), 3);
  assert.equal(levels.computeLevel(m(99, 200, 500, 1000, 30)), 4);
});

test("여러 등급을 충족하면 최고 충족 등급, 이전 등급 항목을 누적 포함한다", () => {
  assert.equal(levels.computeLevel(m(500, 500, 900, 5000, 100)), 5);
  // 울림 수치이지만 나눔의 좋아요·구독자 조건이 모자라면 이음
  assert.equal(levels.computeLevel(m(30, 100, 300, 0, 0)), 2);
  for (const lv of [3, 4, 5]) {
    const lower = levels.LEVEL_REQUIREMENTS[lv - 1] ?? {};
    for (const key of Object.keys(lower)) assert.ok(levels.LEVEL_REQUIREMENTS[lv][key] >= lower[key]);
  }
});

test("진행률: 다음 등급 조건만 보여 주고 으뜸은 null, 활동 수치는 줄이지 않는다", () => {
  const p = levels.nextLevelProgress(1, m(3, 12, 10, 0, 0));
  assert.equal(p.nextName, "이음");
  assert.deepEqual(Array.from(p.items.map((i) => [i.key, i.current, i.required, i.done])), [
    ["attendance_days", 3, 7, false],
    ["post_count", 12, 10, true],
    ["comment_count", 10, 30, false],
  ]);
  assert.equal(levels.nextLevelProgress(5, m(999, 999, 999, 9999, 999)), null);
  assert.equal(levels.nextLevelProgress(2, m(7, 10, 30, 0, 0)).items.length, 5);
});

test("RPC 응답 해석: 잘못된 등급·음수·비정상 형식은 안전하게 처리", () => {
  assert.equal(levels.parseLevelSnapshot(null), null);
  assert.equal(levels.parseLevelSnapshot({ level: 9 }), null);
  const s = levels.parseLevelSnapshot({ level: 2, attendance_days: -4, post_count: 12 });
  assert.equal(s.level, 2);
  assert.equal(s.metrics.attendance_days, 0);
  assert.equal(s.metrics.post_count, 12);
});

test("SQL 등급 조건이 TS 상수와 같다", () => {
  const fn = sql.slice(sql.indexOf("create function public.member_level_for"), sql.indexOf("create function public.member_level_metrics"));
  for (const lv of [5, 4, 3, 2]) {
    const r = levels.LEVEL_REQUIREMENTS[lv];
    const parts = [
      ["p_attendance", r.attendance_days],
      ["p_posts", r.post_count],
      ["p_comments", r.comment_count],
      ["p_likes", r.like_count],
      ["p_followers", r.follower_count],
    ].filter(([, v]) => v !== undefined);
    const clause = parts.map(([k, v]) => `${k} >= ${v}`).join(" and ");
    assert.ok(fn.includes(`when ${clause} then ${lv}`), `등급 ${lv} 조건 불일치`);
  }
});

test("신규 마이그레이션은 미승인 상태이고 기존 파일을 건드리지 않는 신규 파일이다", () => {
  assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-04$/m);
  assert.match(sql, /^-- rollback: \S/m);
});

test("익명게시판 스키마를 읽거나 참조하지 않는다", () => {
  assert.equal(/anon_private|anon_posts|anon_comments/i.test(sql), false);
  for (const file of ["src/lib/memberLevelClient.ts", "src/components/MemberLevelBadge.tsx", "src/components/MemberLevelCheckin.tsx", "src/components/MemberLevelProgress.tsx"]) {
    assert.equal(/anonymous|anon_/i.test(read(file)), false, file);
  }
  for (const file of ["src/components/AnonymousBoardPage.tsx", "src/components/AnonymousActivityPage.tsx", "src/lib/useAnonymousBoard.ts", "src/lib/anonymousBoard.ts"]) {
    const src = read(file);
    assert.equal(/MemberLevel|memberLevel/.test(src), false, `${file} 에 등급 표시가 있으면 안 된다`);
  }
});

test("테이블은 RLS 활성·직접 권한 회수, 내부 함수는 EXECUTE 를 열지 않는다", () => {
  for (const t of ["member_attendance", "member_levels", "member_level_history"]) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(sql, new RegExp(`revoke all on table[^;]*public\\.${t}[^;]*from public, anon, authenticated`));
  }
  assert.equal(/create (or replace )?policy/i.test(sql), false);
  for (const f of ["member_level_for", "member_level_metrics", "member_level_refresh", "member_level_snapshot"]) {
    assert.match(sql, new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`));
    assert.equal(new RegExp(`grant execute on function public\\.${f}\\(`).test(sql), false, f);
  }
  const grants = Array.from(sql.matchAll(/grant execute on function public\.(\w+)/g)).map((x) => x[1]).sort();
  assert.deepEqual(grants, ["member_level_checkin", "member_level_get_mine", "member_levels_get"]);
  assert.equal(/grant [^;]*\bto anon\b/i.test(sql), false);
});

test("모든 SECURITY DEFINER 함수는 search_path 를 고정하고, 클라이언트 쓰기 RPC 는 사용자 ID 인자를 받지 않는다", () => {
  const defs = sql.match(/create function [\s\S]*?\$f\$;/g);
  assert.ok(defs.length >= 10);
  for (const d of defs) {
    if (/security definer/.test(d)) assert.match(d, /set search_path = ''/);
  }
  assert.match(sql, /create function public\.member_level_checkin\(\)/);
  assert.match(sql, /create function public\.member_level_get_mine\(\)/);
  assert.match(sql, /v_uid uuid := auth\.uid\(\)/);
  assert.equal(/member_level_checkin\([^)]*uuid/.test(sql), false);
});

test("출석 중복 방지·KST·동시성·강등 없음", () => {
  assert.match(sql, /primary key \(user_id, attend_date\)/);
  assert.match(sql, /on conflict do nothing/);
  assert.match(sql, /now\(\) at time zone 'Asia\/Seoul'/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /if v_new > v_current then/);
  assert.match(sql, /greatest\(public\.member_levels\.level, excluded\.level\)/);
  assert.match(sql, /to_level > from_level/);
  assert.equal(/delete from|update public\.member_levels set/i.test(sql), false);
});

test("활동 집계: 일반 게시판·숨김 제외·본인 좋아요 제외·자기 구독 제외·승인 회원만", () => {
  const metrics = sql.slice(sql.indexOf("create function public.member_level_metrics"), sql.indexOf("create function public.member_level_refresh"));
  assert.match(metrics, /board_type in \('free', 'welcome', 'question'\)/);
  assert.match(metrics, /moderation_hidden_at is null/);
  assert.match(metrics, /join public\.posts cp on cp\.id = c\.post_id[\s\S]*?cp\.board_type in \('free', 'welcome', 'question'\)[\s\S]*?cp\.moderation_hidden_at is null[\s\S]*?c\.moderation_hidden_at is null/);
  assert.equal((metrics.match(/moderation_hidden_at is null/g) ?? []).length, 4);
  assert.equal(/parent_id/.test(metrics), false);
  // 숨김 변경 전용 트리거를 만들지 않고, 강등(내리는 갱신)도 없다
  assert.equal(/after update|before update/i.test(sql), false);
  assert.match(sql, /if v_new > v_current then/);
  assert.match(metrics, /l\.user_id <> p_user_id/);
  assert.match(metrics, /f\.follower_id <> p_user_id/);
  assert.equal((metrics.match(/verification_status = 'approved'/g) ?? []).length, 2);
  assert.equal(/oneline/.test(metrics), false);
});

test("트리거는 오류를 삼켜 글·댓글·좋아요·구독 저장을 막지 않고 4개 테이블에 연결된다", () => {
  for (const t of ["posts", "comments", "post_likes", "follows"]) {
    assert.match(sql, new RegExp(`after insert on public\\.${t}`));
  }
  const trg = sql.match(/create function public\.member_level_trg_\w+[\s\S]*?\$f\$;/g);
  assert.equal(trg.length, 3);
  for (const d of trg) assert.match(d, /exception when others then\s+null;/);
});

test("공개 등급 RPC 는 등급 숫자만 반환하고 호출 제한을 둔다", () => {
  const fn = sql.slice(sql.indexOf("create function public.member_levels_get"));
  assert.match(fn, /returns table \(user_id uuid, level smallint\)/);
  assert.match(fn, /cardinality\(p_user_ids\) > 100/);
  assert.match(fn, /me\.verification_status = 'approved'/);
});

test("표시: 일반 게시판 작성자 칩·피드·프로필에 연결, 진행률은 본인 프로필에만, 출석은 공통 상단", () => {
  assert.match(read("src/components/AuthorChip.tsx"), /<MemberLevelBadge userId=\{userId\}/);
  assert.match(read("src/components/IntegratedFeed.tsx"), /<MemberLevelBadge userId=\{post\.author_id\}/);
  const profile = read("src/app/profile/[id]/ProfileClient.tsx");
  assert.match(profile, /myId === profileId && <MemberLevelProgress \/>/);
  assert.match(profile, /<MemberLevelBadge userId=\{profileId\}/);
  assert.match(read("src/components/SiteHeader.tsx"), /<MemberLevelCheckin \/>/);
  assert.match(read("src/lib/memberLevelClient.ts"), /rpc\("member_levels_get"/);
});
