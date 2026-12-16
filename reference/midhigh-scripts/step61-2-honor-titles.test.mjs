import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261209000000_step61_honor_titles.sql");
const body = sql.replace(/^--.*$/gm, "");
const fn = (name) => {
  const start = body.indexOf(`function public.${name}(`);
  assert.ok(start >= 0, name);
  return body.slice(start, body.indexOf("$f$;", body.indexOf("$f$", start) + 3) + 4);
};

test("헤더: 신규 마이그레이션은 NOT_CONFIRMED 이고 적용 완료 STEP 61-1 SQL 은 그대로 CONFIRMED", () => {
  assert.match(sql, /^-- operator-approval: NOT_CONFIRMED$/m);
  assert.match(read("supabase/migrations/20261208000000_step61_member_levels.sql"), /^-- operator-approval: CONFIRMED woojin-sim 2026-12-04$/m);
});

test("창립 명예: 20개 AND 100개, 승인 회원, 61-1 지표 재사용, 30명 상한(락+기본키 제약)", () => {
  const check = fn("member_honor_founder_check");
  assert.match(check, /member_level_metrics\(p_user_id\)/);
  assert.match(check, /m\.post_count < 20 or m\.comment_count < 100/);
  assert.match(check, /verification_status = 'approved'/);
  assert.match(check, /pg_advisory_xact_lock\(hashtextextended\('midhigh_honor_founder'/);
  assert.match(check, />= 30/);
  assert.match(check, /v_seq > 30/);
  assert.match(check, /on conflict do nothing/);
  assert.match(body, /seq smallint primary key check \(seq between 1 and 30\)/);
  assert.match(body, /user_id uuid unique/);
  // 락 획득 후 중복 보유를 다시 확인한다
  const lockAt = check.indexOf("pg_advisory_xact_lock");
  assert.ok(check.indexOf("member_honor_founders f where f.user_id = p_user_id", lockAt) > lockAt);
});

test("창립 명예 영구 보유: 회수·삭제·갱신 문이 없고 탈퇴 시 기록은 user_id 만 비운다", () => {
  assert.doesNotMatch(body, /\bdelete\s+from\b/i);
  assert.doesNotMatch(body, /\bupdate\s+public\./i);
  assert.doesNotMatch(body, /\btruncate\b/i);
  assert.match(body, /user_id uuid unique references auth\.users \(id\) on delete set null/);
});

test("익명 제외: anon_private 를 참조하지 않고 일반 게시판 3종·숨김 제외 조건만 사용", () => {
  assert.doesNotMatch(body, /anon_private|anonymous/i);
  assert.match(fn("admin_honor_annual_activity"), /board_type in \('free', 'welcome', 'question'\)/);
  assert.match(fn("admin_honor_annual_activity"), /moderation_hidden_at is null/);
  const check = fn("member_honor_founder_check");
  assert.match(check, /board_type in \('free', 'welcome', 'question'\)/);
  assert.match(check, /c\.moderation_hidden_at is null/);
});

test("기존 STEP 61-1 트리거 함수 확장: 새 트리거 없이 등급 갱신 호출을 유지하고 두 단계는 서로 오류를 격리", () => {
  const trg = fn("member_level_trg_author");
  assert.match(trg, /member_level_refresh\(new\.author_id\)/);
  assert.match(trg, /member_honor_founder_check\(new\.author_id\)/);
  assert.equal((trg.match(/exception when others then/g) ?? []).length, 2);
  assert.equal((body.match(/create trigger/g) ?? []).length, 1);
  assert.match(body, /create trigger member_honor_special_cap\s+before insert on public\.member_honor_special_awards/);
  assert.doesNotMatch(body, /create or replace function public\.member_level_(metrics|refresh|for|snapshot)/);
  assert.doesNotMatch(body, /\bmember_levels\b[^;]*\b(insert|update)\b/i);
});

test("특별명예: 연 10명 상한 트리거·연도별 중복 수상 차단, 수여(쓰기) RPC 없음", () => {
  assert.match(body, /unique \(award_year, user_id\)/);
  const cap = fn("member_honor_special_cap");
  assert.match(cap, /pg_advisory_xact_lock/);
  assert.match(cap, />= 10/);
  assert.doesNotMatch(body, /function public\.admin_honor_(award|grant|confirm|revoke)/);
  assert.doesNotMatch(body, /insert into public\.member_honor_special_awards/);
});

test("특별명예 연간 집계: KST 연도 경계, 관리자만, 점수·가중치 없음, 정렬 열 화이트리스트, 행 수 제한", () => {
  const f = fn("admin_honor_annual_activity");
  assert.match(f, /make_timestamptz\(p_year, 1, 1, 0, 0, 0, 'Asia\/Seoul'\)/);
  assert.match(f, /make_timestamptz\(p_year \+ 1, 1, 1, 0, 0, 0, 'Asia\/Seoul'\)/);
  assert.match(f, /created_at >= v_from and x\.created_at < v_to/);
  assert.match(f, /p_sort not in \('posts', 'comments', 'likes'\)/);
  assert.match(f, /limit 100/);
  assert.doesNotMatch(f, /score|weight|rank\(|row_number/i);
  assert.match(f, /pl\.user_id <> lp\.author_id/);
  assert.match(f, /liker\.verification_status = 'approved'/);
});

test("관리자 RPC: midhigh_admins 서버 재검증, 공개 RPC 는 승인 회원 한정·100개 제한·순번/수치 미반환", () => {
  for (const name of ["admin_honor_overview", "admin_honor_annual_activity"]) {
    assert.match(fn(name), /v_uid is null or not exists \(select 1 from public\.midhigh_admins a where a\.user_id = v_uid\)/, name);
  }
  const pub = fn("member_honors_get");
  assert.match(pub, /auth\.uid\(\)/);
  assert.match(pub, /cardinality\(p_user_ids\) > 100/);
  assert.match(pub, /verification_status = 'approved'/);
  assert.match(pub, /returns table \(user_id uuid, honor text\)/);
  assert.doesNotMatch(pub, /seq|qualified_at|post_count|comment_count/);
});

test("보안: RLS 활성·정책 없음·직접 권한 회수, 모든 SECURITY DEFINER 함수 search_path 고정, 내부 함수 EXECUTE 없음", () => {
  for (const t of ["member_honor_founders", "member_honor_special_awards"]) assert.match(body, new RegExp(`alter table public\\.${t} enable row level security`));
  assert.match(body, /revoke all on table public\.member_honor_founders, public\.member_honor_special_awards from public, anon, authenticated/);
  assert.doesNotMatch(body, /create policy/i);
  const defs = body.match(/create (?:or replace )?function[\s\S]*?\$f\$;/g) ?? [];
  assert.equal(defs.length, 6);
  for (const d of defs) {
    assert.match(d, /security definer/);
    assert.match(d, /set search_path = ''/);
  }
  const grants = [...body.matchAll(/grant execute on function public\.(\w+)\([^)]*\) to (\w+);/g)].map((x) => `${x[1]}:${x[2]}`);
  assert.deepEqual(grants.sort(), ["admin_honor_annual_activity:authenticated", "admin_honor_overview:authenticated", "member_honors_get:authenticated"]);
  for (const internal of ["member_honor_special_cap()", "member_honor_founder_check(uuid)", "member_level_trg_author()"]) {
    assert.ok(body.includes(`revoke all on function public.${internal} from public, anon, authenticated;`), internal);
  }
});

test("클라이언트: 창립 명예는 텍스트 칭호·등급 배지와 분리, 익명 화면에는 연결하지 않음", () => {
  const badge = read("src/components/MemberHonorBadge.tsx");
  assert.match(badge, /창립 명예/);
  assert.doesNotMatch(badge, /MemberLevelBadge|memberLevelClient/);
  assert.match(read("src/lib/memberHonorClient.ts"), /member_honors_get/);
  for (const path of ["src/components/AuthorChip.tsx", "src/components/IntegratedFeed.tsx", "src/app/profile/[id]/ProfileClient.tsx"]) {
    assert.match(read(path), /MemberHonorBadge/, path);
  }
  const listFiles = (dir) =>
    readdirSync(fileURLToPath(new URL(dir, root)), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}${e.name}`;
      return e.isDirectory() ? listFiles(`${rel}/`) : [rel];
    });
  const anonFiles = listFiles("src/").filter((p) => /anon/i.test(p) && /\.(ts|tsx)$/.test(p));
  assert.ok(anonFiles.length > 0);
  for (const p of anonFiles) assert.doesNotMatch(read(p), /MemberHonorBadge|memberHonorClient|member_honors_get|AuthorChip/, p);
});

test("관리자 화면: /admin/honors 가 센터·내비에 연결되고 확정(수여) 호출 없이 조회 RPC 만 사용", () => {
  assert.ok(existsSync(new URL("../src/app/admin/honors/page.tsx", import.meta.url)));
  assert.match(read("src/lib/adminCenter.ts"), /href: "\/admin\/honors"/);
  assert.match(read("src/components/AdminNav.tsx"), /href: "\/admin\/honors"/);
  const page = read("src/app/admin/honors/page.tsx");
  assert.match(page, /useAdminGate/);
  assert.match(page, /<AdminNav \/>/);
  assert.match(page, /admin_honor_overview/);
  assert.match(page, /admin_honor_annual_activity/);
  assert.match(page, /수상자 확정 기능은 제공하지 않습니다/);
  const rpcs = [...page.matchAll(/\.rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(rpcs, ["admin_honor_annual_activity", "admin_honor_overview"]);
});
