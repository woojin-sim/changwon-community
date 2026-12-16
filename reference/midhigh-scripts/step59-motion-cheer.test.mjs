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
const sql = read("supabase/migrations/20261207000000_step59_motion_ads_cheer.sql");
const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const slot = read("src/components/AdSlot.tsx");
const cheerAdmin = read("src/components/CheerAdmin.tsx");
const page = read("src/app/admin/ads/page.tsx");
const plain = (value) => JSON.parse(JSON.stringify(value));

const bytes = (...list) => new Uint8Array([...list, ...new Array(Math.max(0, 32 - list.length)).fill(0)]);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
const webp = (flags) => {
  const head = bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii("VP8X"), 10, 0, 0, 0, flags);
  return head;
};

test("Storage 정리 실패 재처리: 삭제 이력 경로 중 파일이 남고 미참조인 것만 관리자에게 돌려주고, 시드 중복은 고유 인덱스로 막는다", () => {
  const del = read("supabase/migrations/20261206000000_step59_ad_delete.sql");
  const delCode = del.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  const fnStart = delCode.indexOf("create function public.admin_ad_orphan_images");
  const body = delCode.slice(fnStart, delCode.indexOf("$$;", fnStart + 60));
  assert.match(body, /security definer/);
  assert.match(body, /set search_path = ''/);
  assert.match(body, /midhigh_admins a where a\.user_id = v_uid/);
  assert.match(body, /h\.action = 'delete'/);
  assert.match(body, /storage\.objects o where o\.bucket_id = 'ad-banners'/);
  assert.match(body, /not exists \(select 1 from public\.ad_banners b where b\.image_path = p\.path\)/);
  assert.match(delCode, /revoke all on function public\.admin_ad_orphan_images\(\) from public, anon, authenticated/);
  assert.match(delCode, /grant execute on function public\.admin_ad_orphan_images\(\) to authenticated/);
  assert.doesNotMatch(delCode, /delete from storage/i);
  assert.match(page, /ADS_RPC\.adminOrphanImages/);
  assert.match(page, /storage\.from\(AD_BUCKET\)\.remove\(orphans\)/);
  assert.match(code, /create unique index cheer_messages_message_uniq on public\.cheer_messages \(\(btrim\(message\)\)\)/);
  assert.match(code, /\(.수고 많으셨습니다\. 잠깐 쉬어 가세요\.., 40\)\s*on conflict do nothing;/);
  assert.match(ads.describeAdError({ message: 'duplicate key value violates unique constraint "cheer_messages_message_uniq"' }), /이미 같은 응원 문구/);
});

test("광고 이미지 크기: 잘리지 않게 contain·원본 비율·확대 없음·중립 배경, 관리자 미리보기도 같은 클래스, 애니메이션·통계 로직은 그대로", () => {
  const block = slot.slice(slot.indexOf("const IMAGE_BASE"), slot.indexOf("// 인피드 노출은"));
  assert.doesNotMatch(block, /object-cover/);
  assert.doesNotMatch(slot, /object-cover/);
  assert.match(block, /IMAGE_BASE = "mx-auto block h-auto w-auto max-w-full object-contain"/);
  for (const key of ["pc_top", "pc_center", "pc_side", "pc_bottom", "m_top", "mobile_infeed"]) assert.match(block, new RegExp(`${key}: `));
  assert.match(block, /pc_center: `\$\{IMAGE_BASE\} max-h-56`/);
  assert.match(block, /AD_IMAGE_FRAME_CLASS = "block overflow-hidden rounded-lg bg-stone-100"/);
  assert.match(slot, /className=\{`\$\{AD_IMAGE_FRAME_CLASS\} focus-visible/);
  assert.doesNotMatch(page, /object-cover/);
  assert.match(page, /adImageClass\(form\.placement\)/);
  assert.match(page, /adImageClass\(ad\.placement\)/);
  assert.match(slot, /context\.drawImage\(img, 0, 0\)/);
  assert.match(slot, /record\("impression"\)/);
});

test("신규 SQL: 위험 구문은 DROP·GRANT 로 표시", () => {
  assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-03$/m);
  assert.match(sql, /^-- risk-ack: DATA, DROP, GRANT, PROTECTED, RLS$/m);
  assert.match(sql, /^-- rollback: .+/m);
  assert.match(read("supabase/migrations/20261204000000_step59_ads_notices_inquiries.sql"), /^-- operator-approval: CONFIRMED /m);
  assert.match(read("supabase/migrations/20261205000000_step59_ad_slots_global_notices.sql"), /^-- operator-approval: CONFIRMED /m);
  assert.doesNotMatch(code, /\b(truncate|drop table)\b/i);
  assert.doesNotMatch(code, /delete from public\.(ad_banners|ad_banner_history|ad_banner_daily_stats|notices)/i);
});

test("GIF·Animated WebP: 경로 CHECK·Storage insert 정책·버킷(5MB·image/gif)·광고 저장 검증이 함께 확장된다", () => {
  assert.match(code, /drop constraint ad_banners_image_check/);
  assert.equal((code.match(/\(jpg\|png\|webp\|gif\)/g) ?? []).length, 3);
  assert.match(code, /file_size_limit = 5242880/);
  assert.match(code, /array\['image\/jpeg', 'image\/png', 'image\/webp', 'image\/gif'\]/);
  assert.match(code, /drop policy midhigh_ad_banners_insert on storage\.objects;\s*create policy midhigh_ad_banners_insert/);
  assert.match(code, /public\.moderation_viewer_is_admin\(\)/);
  // JPG·PNG 는 2MB, WebP·GIF 는 5MB 를 DB 가 실제 파일 크기로 다시 확인한다.
  assert.match(code, /case when p_image_path ~ '\\\.\(webp\|gif\)\$' then 5242880 else 2097152 end/);
  // 이미지 접근 정책(비공개 버킷 읽기)은 건드리지 않는다.
  assert.doesNotMatch(code, /ad_image_readable|midhigh_ad_banners_read|update storage\.buckets[^;]*public\s*=\s*true/);
  assert.match(code, /update storage\.buckets[\s\S]*where id = 'ad-banners'/);
});

test("업로드 검증: GIF 매직바이트·WebP 애니메이션 판별·형식별 한도(2MB/5MB), 잘못된 형식은 거부", () => {
  assert.equal(ads.AD_IMAGE_TYPES["image/gif"], "gif");
  assert.equal(ads.detectAdImageType(bytes(...ascii("GIF89a"))), "image/gif");
  assert.equal(ads.detectAdImageType(bytes(...ascii("GIF87a"))), "image/gif");
  assert.equal(ads.detectAdImageType(bytes(...ascii("GIF88a"))), null);
  assert.equal(ads.detectAdImageType(bytes(...ascii("<svg"))), null);
  assert.equal(ads.detectAdImageType(webp(0x02)), "image/webp");
  assert.equal(ads.isAnimatedWebp(webp(0x02)), true);
  assert.equal(ads.isAnimatedWebp(webp(0x10)), false);
  assert.equal(ads.isAnimatedWebp(bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii("VP8 "))), false);
  const MB = 1024 * 1024;
  assert.equal(ads.AD_MOTION_IMAGE_MAX_BYTES, 5 * MB);
  assert.equal(ads.adImageMaxBytes("image/gif", bytes(...ascii("GIF89a"))), 5 * MB);
  assert.equal(ads.adImageMaxBytes("image/webp", webp(0x02)), 5 * MB);
  assert.equal(ads.adImageMaxBytes("image/webp", webp(0x10)), 2 * MB);
  assert.equal(ads.adImageMaxBytes("image/png", bytes(0x89, 0x50, 0x4e, 0x47)), 2 * MB);
  // 서버가 받는 경로 형식과 클라이언트 파서가 같다.
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(ads.isAdImagePath(`${uuid}.gif`), true);
  assert.equal(ads.isAdImagePath(`${uuid}.svg`), false);
  assert.equal(ads.isAdImagePath(`${uuid}.mp4`), false);
  assert.match(page, /file\.size > AD_MOTION_IMAGE_MAX_BYTES/);
  assert.match(page, /file\.size > adImageMaxBytes\(file\.type, head\)/);
  assert.match(page, /AD_MOTION_GUIDE/);
  assert.match(ads.AD_MOTION_GUIDE, /번쩍/);
});

test("렌더링: 서명 URL 원본을 변환 없이 <img> 로 표시(애니메이션 유지)하고 화면 움직임 줄이기에서는 첫 장면으로 정지", () => {
  assert.doesNotMatch(slot, /transform\s*:|\.getPublicUrl|\/render\/image/);
  assert.match(slot, /createSignedUrl\(path, SIGNED_URL_SECONDS\)/);
  assert.match(slot, /prefers-reduced-motion: reduce/);
  assert.match(slot, /drawImage\(img, 0, 0\)/);
  // 모든 위치(PC 4곳·모바일 상단·인피드)가 같은 AdImage 를 쓴다.
  assert.equal((slot.match(/<AdImage/g) ?? []).length, 1);
  assert.match(slot, /pc_top[\s\S]*pc_center[\s\S]*pc_side[\s\S]*pc_bottom[\s\S]*m_top[\s\S]*mobile_infeed/);
});

test("응원 문구 테이블: RLS·직접 권한 회수, 이력은 외래키 없이 보존, 기본 4문구 시드", () => {
  assert.match(code, /create table public\.cheer_messages/);
  assert.match(code, /create table public\.cheer_message_history/);
  assert.match(code, /alter table public\.cheer_messages enable row level security/);
  assert.match(code, /alter table public\.cheer_message_history enable row level security/);
  assert.match(code, /revoke all on public\.cheer_messages from public, anon, authenticated/);
  assert.match(code, /revoke all on public\.cheer_message_history from public, anon, authenticated/);
  assert.doesNotMatch(code, /grant (select|insert|update|delete|all) on public\.cheer/i);
  assert.doesNotMatch(code.slice(code.indexOf("create table public.cheer_message_history"), code.indexOf("alter table public.cheer_messages enable")), /references public\.cheer_messages/);
  assert.equal((code.match(/^\s+\('.+', \d+\),?$/gm) ?? []).length, 4);
  assert.match(code, /char_length\(btrim\(message\)\) between 2 and 60/);
});

test("응원 관리 RPC: 관리자 전용·SECURITY DEFINER·search_path 고정, authenticated 에만 EXECUTE", () => {
  for (const name of ["admin_cheer_list", "admin_cheer_save", "admin_cheer_delete"]) {
    const start = code.indexOf(`create function public.${name}`);
    assert.ok(start >= 0, name);
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("$$", start + 40) + 2));
    assert.match(body, /security definer/);
    assert.match(body, /set search_path = ''/);
    assert.match(body, /v_uid is null or not exists \(select 1 from public\.midhigh_admins a where a\.user_id = v_uid\)/);
    assert.match(body, /ads_admin_only/);
    assert.match(code, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated`));
    assert.match(code, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated`));
    assert.doesNotMatch(code, new RegExp(`grant execute on function public\\.${name}[^;]* to (anon|public)`));
  }
  // 변경은 이력과 함께, 동시 요청은 advisory lock 으로 직렬화해 20개 제한을 우회할 수 없다.
  assert.match(code, /cheer_limit/);
  assert.match(code, /pg_advisory_xact_lock/);
  assert.match(code, /insert into public\.cheer_message_history/);
  assert.match(code, /'activate'/);
  assert.match(code, /'deactivate'/);
  assert.match(code, /action in \('create', 'update', 'activate', 'deactivate', 'delete'\)/);
});

test("방문자 응답: 활성 문구만 순서대로 내려가고 전체 광고 OFF 여도 문구는 내려가며, 광고 노출 조건은 그대로", () => {
  const body = code.slice(code.indexOf("create or replace function public.ad_get_active"), code.indexOf("create function public.admin_cheer_list"));
  assert.match(body, /'cheer_messages'/);
  assert.match(body, /where x\.is_active order by x\.sort_order, x\.id limit 20/);
  // 문구는 광고 OFF 분기 밖에서 만들어진다.
  assert.ok(body.indexOf("'cheer_messages'") < body.indexOf("case when not coalesce"));
  assert.match(body, /join public\.ad_slot_settings ss on ss\.placement = b\.placement and ss\.enabled/);
  assert.match(body, /b\.is_active and b\.stopped_at is null and b\.starts_at <= now\(\) and b\.ends_at > now\(\)/);
  assert.match(body, /'ads_enabled', coalesce/);
  // 방문자 응답에 작성자·이력·내부 정보는 없다.
  assert.doesNotMatch(body, /created_by|updated_by|cheer_message_history/);
});

test("클라이언트 파서: 문구 정리·상한, 필드 없음(null)과 빈 배열 구분, 관리자 입력 검증", () => {
  assert.equal(ads.parseCheerMessages({ ads: [] }), null);
  assert.deepEqual(plain(ads.parseCheerMessages({ cheer_messages: [] })), []);
  assert.deepEqual(plain(ads.parseCheerMessages({ cheer_messages: [" 힘내세요 ", "a", 3, "x".repeat(61), "줄\n바꿈", "오늘도 수고하셨습니다"] })), ["힘내세요", "오늘도 수고하셨습니다"]);
  assert.equal(ads.parseCheerMessages({ cheer_messages: Array.from({ length: 40 }, (_, i) => `문구 ${i}`) }).length, 20);
  assert.equal(ads.validateCheerInput("가", "0").ok, false);
  assert.equal(ads.validateCheerInput("x".repeat(61), "0").ok, false);
  assert.equal(ads.validateCheerInput("좋은 하루 되세요", "2000").ok, false);
  assert.deepEqual(plain(ads.validateCheerInput("  좋은 하루 되세요 ", "")), { ok: true, message: "좋은 하루 되세요", sortOrder: 0 });
  const admin = ads.parseAdminCheers({ items: [{ id: 1, message: "a b", sort_order: 5, is_active: true }, { id: "x" }], history: [{ id: 2, cheer_id: 1, action: "create", message: "a b", actor_nickname: null, created_at: "2026-12-03T00:00:00Z" }] });
  assert.equal(admin.items.length, 1);
  assert.equal(admin.history[0].actorNickname, "알 수 없음");
  assert.equal(ads.parseAdminCheers(null), null);
  assert.match(ads.describeAdError({ message: "cheer_limit" }), /20개/);
  assert.match(ads.describeAdError({ message: "cheer_not_found" }), /찾을 수 없습니다/);
});

test("응원 배너 표시: 전체 광고 OFF·광고 없음에서도 문구 표시, 6초 페이드 전환, 0건이면 슬롯 제거, 모바일 추가 없음", () => {
  assert.equal(ads.CHEER_ROTATE_MS, 6000);
  // 전체 OFF 에서는 광고가 비어 pickTopSlot 이 항상 응원 문구를 고른다.
  assert.equal(ads.pickTopSlot(50, false, 0.99), "cheer");
  assert.equal(ads.pickTopSlot(100, true, 0.99), "cheer");
  assert.equal(ads.pickTopSlot(50, true, 0.4), "cheer");
  assert.equal(ads.pickTopSlot(50, true, 0.6), "ad");
  assert.match(slot, /cheerMessages: parseCheerMessages\(data\)/);
  assert.match(slot, /result\.data\?\.cheerMessages \?\? \[\.\.\.CHEER_MESSAGES\]/);
  assert.match(slot, /if \(messages\.length === 0\) return null;/);
  assert.match(slot, /setInterval\([\s\S]*CHEER_ROTATE_MS/);
  assert.match(slot, /transition-opacity duration-500 motion-reduce:transition-none/);
  assert.match(slot, /h-14/);
  // PC 상단 슬롯에서만 쓰고 모바일 쪽은 변경하지 않는다(pc_top 은 768px 이상에서만 렌더링).
  assert.match(slot, /pc_top: "\(min-width: 768px\)"/);
  assert.match(slot, /if \(placement === "pc_top"\)/);
  assert.match(slot, /m_top: "\(max-width: 767px\)"/);
});

test("관리자 화면: /admin/ads 안의 '응원 배너 관리'에서 등록·수정·삭제·활성 전환·순서·미리보기·이력, 삭제 확인창", () => {
  assert.match(page, /<CheerAdmin \/>/);
  assert.match(cheerAdmin, /응원 배너 관리/);
  assert.match(cheerAdmin, /ADS_RPC\.cheerList/);
  assert.match(cheerAdmin, /ADS_RPC\.cheerSave/);
  assert.match(cheerAdmin, /ADS_RPC\.cheerDelete/);
  assert.match(cheerAdmin, /window\.confirm\(CHEER_DELETE_CONFIRM\)/);
  assert.match(cheerAdmin, /<CheerLine /);
  assert.match(cheerAdmin, /변경 이력/);
  assert.match(cheerAdmin, /표시 순서/);
  assert.match(cheerAdmin, /비활성화/);
  // 클라이언트가 직접 테이블을 읽거나 쓰지 않는다.
  assert.doesNotMatch(cheerAdmin, /\.from\(["']cheer_messages|\.from\(["']cheer_message_history/);
});
