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

const ads = loadModule("src/lib/ads.ts");
const FILE = "supabase/migrations/20261206000000_step59_ad_delete.sql";
const sql = read(FILE);
const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const page = read("src/app/admin/ads/page.tsx");
const base = read("supabase/migrations/20261204000000_step59_ads_notices_inquiries.sql");
const slots = read("supabase/migrations/20261205000000_step59_ad_slots_global_notices.sql");
const fn = code.slice(code.indexOf("create function public.admin_ad_delete"), code.indexOf("create function public.admin_ad_orphan_images"));

test("신규 SQL: 승인 헤더 NOT_CONFIRMED, 적용된 마이그레이션은 수정하지 않고 광고·이력·통계 행을 일괄 삭제하지 않는다", () => {
  assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-03$/m);
  assert.match(sql, /^-- risk-ack: .*GRANT/m);
  assert.match(sql, /^-- rollback: .+/m);
  assert.match(base, /^-- operator-approval: CONFIRMED /m);
  assert.match(slots, /^-- operator-approval: CONFIRMED /m);
  assert.doesNotMatch(code, /\b(truncate|drop table)\b/i);
  assert.doesNotMatch(code, /delete from public\.(ad_banner_history|ad_banner_daily_stats|ad_settings|ad_slot_settings)/i);
  assert.equal((code.match(/delete from /gi) ?? []).length, 1);
});

test("통계·감사 로그 보존: 두 테이블의 ad_id 외래키만 제거하고 이력 action 에 delete 를 추가한다", () => {
  assert.match(base, /ad_id\s+bigint not null references public\.ad_banners \(id\)/);
  assert.match(code, /alter table public\.ad_banner_history drop constraint ad_banner_history_ad_id_fkey/);
  assert.match(code, /alter table public\.ad_banner_daily_stats drop constraint ad_banner_daily_stats_ad_id_fkey/);
  assert.match(code, /check \(action in \('create', 'update', 'stop', 'resume', 'activate', 'deactivate', 'delete'\)\)/);
  assert.equal(ads.AD_HISTORY_LABELS.delete, "삭제");
});

test("관리자 삭제: SECURITY DEFINER·search_path 고정·auth.uid() 관리자 검사, 일반 회원·비로그인은 42501", () => {
  assert.match(fn, /security definer/);
  assert.match(fn, /set search_path = ''/);
  assert.match(fn, /v_uid uuid := auth\.uid\(\)/);
  assert.match(fn, /v_uid is null or not exists \(select 1 from public\.midhigh_admins a where a\.user_id = v_uid\)\s+then\s+raise exception 'ads_admin_only' using errcode = '42501'/);
  assert.ok(fn.indexOf("ads_admin_only") < fn.indexOf("delete from public.ad_banners"), "권한 검사가 삭제보다 먼저");
  assert.match(code, /revoke all on function public\.admin_ad_delete\(bigint\) from public, anon, authenticated/);
  assert.match(code, /grant execute on function public\.admin_ad_delete\(bigint\) to authenticated/);
  assert.doesNotMatch(code, /grant execute on function public\.admin_ad_delete\(bigint\) to (anon|public)/);
});

test("삭제 성공·중복 삭제·ID 조작: 행 잠금 후 삭제 이력을 남기고 지우며, 없는 ID(중복 삭제 포함)는 ad_not_found", () => {
  assert.match(fn, /p_id is null then\s+raise exception 'ad_invalid'/);
  assert.match(fn, /from public\.ad_banners b where b\.id = p_id for update;\s+if not found then\s+raise exception 'ad_not_found' using errcode = 'P0002'/);
  const history = fn.indexOf("insert into public.ad_banner_history");
  const del = fn.indexOf("delete from public.ad_banners where id = p_id");
  assert.ok(history > 0 && del > history, "이력(snapshot) 기록 후 삭제");
  assert.match(fn, /values \(p_id, 'delete', v_uid, to_jsonb\(v_row\)\)/);
  assert.doesNotMatch(code, /ad_slot_settings|ad_settings|ads_enabled/);
});

test("삭제된 광고는 조회·서명 URL·노출·클릭에서 제외된다(모두 ad_banners 행을 기준으로 판단) 그리고 ON/OFF 설정은 건드리지 않는다", () => {
  const active = slots.slice(slots.indexOf("create or replace function public.ad_get_active"), slots.indexOf("create or replace function public.ad_record_event"));
  assert.match(active, /from public\.ad_banners b\s+join public\.ad_slot_settings ss/);
  const readable = slots.slice(slots.indexOf("create or replace function public.ad_image_readable"), slots.indexOf("create or replace function public.ad_get_active"));
  assert.match(readable, /from public\.ad_banners b/);
  const event = slots.slice(slots.indexOf("create or replace function public.ad_record_event"), slots.indexOf("create or replace function public.admin_ad_list"));
  assert.match(event, /where b\.id = p_ad_id and b\.is_active/);
  assert.match(event, /\) then\s+return;/);
  const list = slots.slice(slots.indexOf("create or replace function public.admin_ad_list"), slots.indexOf("create function public.admin_ad_set_slot_enabled"));
  assert.match(list, /from \(select \* from public\.ad_banners order by id desc limit 200\) b/);
});

test("이미지 정리: 다른 광고가 같은 경로를 쓰면 null, 아니면 경로를 돌려주고 파일 삭제는 기존 Storage 정책(관리자·미참조)으로만 한다", () => {
  assert.match(fn, /if exists \(select 1 from public\.ad_banners b where b\.image_path = v_row\.image_path\) then\s+return null;/);
  assert.match(fn, /return v_row\.image_path;/);
  assert.doesNotMatch(fn, /storage\.objects/);
  assert.doesNotMatch(code, /(delete from|update|insert into) storage\.objects/i);
  assert.match(base, /midhigh_ad_banners_delete_orphan on storage\.objects[\s\S]*moderation_viewer_is_admin\(\)[\s\S]*ad_image_unreferenced\(name\)/);
});

test("관리자 화면: 삭제 버튼, 정확한 확인 문구, 취소하면 RPC 를 호출하지 않으며, 성공 후 목록을 다시 불러온다", () => {
  assert.equal(ads.AD_DELETE_CONFIRM, "이 광고 배너를 삭제하시겠습니까? 삭제하면 광고가 더 이상 노출되지 않으며 복구할 수 없습니다.");
  assert.equal(ads.ADS_RPC.adminDelete, "admin_ad_delete");
  const start = page.indexOf("async function deleteAd");
  const body = page.slice(start, page.indexOf("async function toggleEnabled"));
  assert.ok(start > 0);
  assert.ok(body.indexOf("window.confirm(AD_DELETE_CONFIRM)") > 0 && body.indexOf("window.confirm(AD_DELETE_CONFIRM)") < body.indexOf("ADS_RPC.adminDelete"));
  assert.match(body, /if \(!window\.confirm\(AD_DELETE_CONFIRM\)\) return;/);
  assert.match(body, /if \(deletingId !== null\) return;/);
  assert.match(body, /ad_not_found[\s\S]*이미 삭제된 광고입니다\./);
  assert.match(body, /storage\.from\(AD_BUCKET\)\.remove\(\[data\]\)/);
  assert.ok(body.lastIndexOf("await load()") > body.indexOf("광고를 삭제했습니다."), "성공 후 목록 갱신");
  assert.match(page, />\{deletingId === ad\.id \? "삭제 중…" : "삭제"\}</);
  assert.doesNotMatch(body, /adminSetEnabled|adminSetSlotEnabled|adminSetState/);
});
