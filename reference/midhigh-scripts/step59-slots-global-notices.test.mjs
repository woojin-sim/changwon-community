import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

const plain = (value) => JSON.parse(JSON.stringify(value));
const ads = loadModule("src/lib/ads.ts");
const notices = loadModule("src/lib/notices.ts");
const FILE = "supabase/migrations/20261205000000_step59_ad_slots_global_notices.sql";
const sql = read(FILE);
const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const applied = read("supabase/migrations/20261204000000_step59_ads_notices_inquiries.sql");

function functionBody(name) {
  const start = code.search(new RegExp(`create (or replace )?function public\\.${name}\\(`));
  assert.ok(start >= 0, `${name} 정의 없음`);
  const next = code.slice(start + 10).search(/^(create|alter|revoke|grant|drop|insert) /m);
  return code.slice(start, next < 0 ? code.length : start + 10 + next);
}

const PLACEMENTS = ["pc_top", "pc_center", "pc_side", "pc_bottom", "m_top", "mobile_infeed"];

test("신규 SQL: 승인 헤더 CONFIRMED woojin-sim 2026-12-03·rollback 헤더, 기존 적용 마이그레이션은 이 파일이 대체하지 않는다", () => {
  assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-03$/m);
  assert.match(sql, /^-- rollback: .+/m);
  assert.match(applied, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-03$/m);
  assert.doesNotMatch(code, /(drop|truncate|delete from) +(table +)?public\.(ad_banners|notices|ad_settings|member_inquiries)\b/i);
});

test("위치 설정 테이블: 6개 위치가 모두 기본 OFF 이고 RLS·직접 권한 회수", () => {
  assert.ok(code.includes(`check (placement in ('${PLACEMENTS.join("', '")}'))`));
  assert.match(code, /enabled\s+boolean not null default false/);
  const seed = code.match(/insert into public\.ad_slot_settings \(placement, enabled\)\s*values ([^;]+);/);
  assert.ok(seed, "초기 행");
  for (const placement of PLACEMENTS) assert.ok(seed[1].includes(`('${placement}', false)`), placement);
  assert.equal((seed[1].match(/\('/g) ?? []).length, 6);
  assert.doesNotMatch(seed[1], /true/);
  for (const table of ["ad_slot_settings", "ad_slot_settings_history"]) {
    assert.match(code, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(code, new RegExp(`revoke all on public\\.${table} from public, anon, authenticated`), table);
  }
  assert.doesNotMatch(code, /grant [^;]*\bon (table )?public\./i);
  assert.deepEqual(plain(ads.AD_PLACEMENTS.map((item) => item.value)), PLACEMENTS);
});

test("노출 조건 = 전체 ON AND 위치 ON AND 광고 활성 AND 기간: 조회·서명 URL(Storage)·이벤트 모두 위치 OFF 를 서버에서 차단한다", () => {
  const slotJoin = /join public\.ad_slot_settings ss on ss\.placement = b\.placement and ss\.enabled/;
  const active = functionBody("ad_get_active");
  assert.match(active, slotJoin);
  assert.match(active, /not coalesce\(\(select s\.ads_enabled from public\.ad_settings s where s\.id = 1\), false\) then '\[\]'::jsonb/);
  for (const clause of ["b.is_active", "b.stopped_at is null", "b.starts_at <= now()", "b.ends_at > now()"]) assert.ok(active.includes(clause), clause);

  const image = functionBody("ad_image_readable");
  assert.match(image, slotJoin);
  assert.match(image, /ad_settings s where s\.id = 1/);
  assert.match(image, /verification_status = 'approved'/);
  // Storage 정책은 이미 적용된 마이그레이션에서 ad_image_readable 에 위임한다 → 위치 OFF 이면 새 서명 URL 도 거부된다.
  assert.match(applied, /midhigh_ad_banners_read[\s\S]{0,300}ad_image_readable\(name\)/);

  const record = functionBody("ad_record_event");
  assert.match(record, slotJoin);
  assert.match(record, /ads_enabled/);
  assert.match(record, /ad_event_dedup/);
  assert.ok(record.indexOf("ad_slot_settings") < record.indexOf("insert into public.ad_banner_daily_stats"), "집계 전에 위치 검사");
  assert.match(record, /\n {4}return;\n/);
});

test("위치 설정 변경은 관리자만, 값이 바뀔 때만 감사 로그를 남기고 전체 스위치·광고별 상태는 건드리지 않는다", () => {
  const body = functionBody("admin_ad_set_slot_enabled");
  assert.match(body, /security definer/);
  assert.match(body, /set search_path = ''/);
  assert.match(body, /midhigh_admins/);
  assert.match(body, /ad_placement_invalid/);
  assert.match(body, /for update/);
  assert.match(body, /v_current is distinct from p_enabled/);
  assert.match(body, /ad_slot_settings_history/);
  assert.doesNotMatch(body, /public\.ad_settings\b/);
  assert.doesNotMatch(body, /public\.ad_banners\b/);
  assert.match(code, /revoke all on function public\.admin_ad_set_slot_enabled\(text, boolean\) from public, anon, authenticated/);
  assert.match(code, /grant execute on function public\.admin_ad_set_slot_enabled\(text, boolean\) to authenticated/);
  assert.doesNotMatch(code, /grant [^;]*\bto (anon|public)\b/i);
  // 위치 변경 RPC 는 ad_banners·ad_settings 를 갱신하지 않으므로 OFF/ON 재전환해도 광고별 설정이 보존된다. 전체 ON/OFF RPC 도 위치 테이블을 건드리지 않는다.
  assert.doesNotMatch(applied.match(/create function public\.admin_ad_set_enabled[\s\S]*?\n\$\$;/)?.[0] ?? "", /ad_slot_settings/);
});

test("관리자 목록은 위치별 상태를 돌려주고 파서는 값이 없으면 OFF 로 본다", () => {
  assert.match(functionBody("admin_ad_list"), /'slots', \(select coalesce\(jsonb_object_agg\(ss\.placement, ss\.enabled\), '\{\}'::jsonb\) from public\.ad_slot_settings ss\)/);
  assert.match(functionBody("admin_ad_list"), /midhigh_admins/);
  assert.equal(ads.ADS_RPC.adminSetSlotEnabled, "admin_ad_set_slot_enabled");
  const none = plain(ads.parseAdminAds({ top_cheer_ratio: 100, ads: [] }));
  assert.deepEqual(none.slots, Object.fromEntries(PLACEMENTS.map((p) => [p, false])));
  const mixed = plain(ads.parseAdminAds({ ads_enabled: true, ads: [], slots: { pc_top: true, pc_side: true, m_top: "true", mobile_infeed: false, bogus: true } }));
  assert.equal(mixed.adsEnabled, true);
  assert.deepEqual(mixed.slots, { pc_top: true, pc_center: false, pc_side: true, pc_bottom: false, m_top: false, mobile_infeed: false });
});

test("방문자 응답은 서버가 위치 OFF 광고를 내려주지 않으며, 전체 OFF 이면 위치 ON 이어도 비어 있다", () => {
  const ad = (id, placement) => ({ id, title: "광고", advertiser_name: "광고주", image_path: `${String(id).padStart(8, "0")}-0000-4000-8000-000000000000.png`, link_url: "https://example.com", placement });
  const on = ads.parseActiveAds({ ads_enabled: true, top_cheer_ratio: 100, ads: [ad(1, "pc_top"), ad(2, "mobile_infeed")] });
  assert.equal(on.ads.length, 2);
  const off = ads.parseActiveAds({ ads_enabled: false, top_cheer_ratio: 100, ads: [ad(1, "pc_top")] });
  assert.deepEqual(plain(off.ads), []);
  // 위치 OFF 로 서버가 광고를 빼 주면 해당 위치는 광고가 없다 → 인피드는 광고 행을 만들지 않고 게시글 간격은 그대로다.
  const noInfeed = ads.parseActiveAds({ ads_enabled: true, top_cheer_ratio: 100, ads: [ad(1, "pc_top")] });
  assert.equal(ads.pickInfeedAd(noInfeed.ads, 0), null);
  assert.equal(ads.pickTopSlot !== undefined, true);
});

test("PC 응원 문구와 인피드 15개 간격은 그대로이고 전체 공지는 게시글 계산에 들어가지 않는다", () => {
  const rows = (n, offset = 0) => ads.buildInfeedRows(Array.from({ length: n }, (_, i) => i), offset);
  const adCount = (n) => rows(n).filter((row) => row.type === "ad").length;
  assert.deepEqual([14, 15, 16, 30, 31].map(adCount), [0, 1, 1, 2, 2]);
  assert.equal(ads.INFEED_INTERVAL, 15);
  const adSlot = read("src/components/AdSlot.tsx");
  assert.match(adSlot, /CHEER_MESSAGES/);
  assert.doesNotMatch(read("src/components/GlobalNotices.tsx"), /buildInfeedRows|posts/);
  for (const file of ["src/components/IntegratedFeed.tsx", "src/components/BoardPage.tsx"]) {
    const source = read(file);
    assert.match(source, /<GlobalNotices \/>/, file);
    assert.equal((source.match(/<GlobalNotices \/>/g) ?? []).length, 1, file);
    assert.doesNotMatch(source, /buildInfeedRows\([^)]*(globalNotices|GlobalNotice)/);
  }
});

test("관리자 광고 화면: 전체 스위치와 6개 위치 스위치를 구분하고 전체 OFF 에서도 위치 설정을 저장할 수 있다", () => {
  const page = read("src/app/admin/ads/page.tsx");
  assert.match(page, /전체 광고 사용/);
  assert.match(page, /위치별 광고 사용/);
  assert.match(page, /AD_PLACEMENTS\.map/);
  assert.match(page, /ADS_RPC\.adminSetSlotEnabled, \{ p_placement: placement, p_enabled: next \}/);
  assert.match(page, /role="switch"/);
  assert.match(page, /최대 약 1분/);
  assert.match(page, /최대 1시간/);
  const slotSwitch = page.slice(page.indexOf("위치별 광고 사용"));
  assert.doesNotMatch(slotSwitch.slice(0, slotSwitch.indexOf("top-ratio-title")), /disabled=\{[^}]*adsEnabled/);
  assert.match(page, /전체 광고가 OFF 라서 아래 위치가 ON 이어도 노출되지 않습니다/);
});

test("전체 공지 컬럼·제약: 일반/중요/전체 배타, 기존 행은 모두 일반 공지로 보존", () => {
  assert.match(code, /add column is_global boolean not null default false/);
  assert.match(code, /add column global_order smallint not null default 1/);
  assert.match(code, /notices_type_exclusive_check check \(not \(is_global and is_pinned\)\)/);
  assert.match(code, /create index notices_global_idx on public\.notices \(global_order, published_at desc, id desc\) where is_published and is_global/);
  assert.doesNotMatch(code, /update public\.notices\s+set is_pinned/);
  assert.equal(notices.NOTICE_GLOBAL_LIMIT, 2);
  assert.equal(notices.NOTICE_PIN_LIMIT, 3);
});

test("전체 공지 최대 2개는 저장·게시·지정 RPC 모두에서 advisory lock 아래 DB 가 강제하고 중요 3개 제한은 유지된다", () => {
  for (const name of ["admin_notice_save", "admin_notice_set_published", "admin_notice_set_global"]) {
    const body = functionBody(name);
    assert.match(body, /hashtextextended\('notice_global', 0\)/, name);
    assert.match(body, />= 2 then\s+raise exception 'notice_global_limit' using errcode = '54000'/, name);
    assert.match(body, /midhigh_admins/, name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
  }
  const save = functionBody("admin_notice_save");
  assert.match(save, />= 3 then\s+raise exception 'notice_pin_limit'/);
  assert.match(save, /v_pinned and v_global/);
  assert.match(save, /notice_type_invalid/);
  assert.match(functionBody("admin_notice_set_global"), /p_is_global and v_row\.is_pinned/);
  // 기존 6개 인자 호출과 호환: 새 인자는 기본값이 있다.
  assert.match(save, /p_is_global boolean default null/);
  assert.match(save, /p_global_order integer default null/);
  assert.match(code, /drop function public\.admin_notice_save\(bigint, text, jsonb, boolean, timestamptz, timestamptz\)/);
});

test("전체 공지 해제·순서 변경은 관리자만 하고 이력을 남기며, 게시 기간 밖 공지는 방문자 목록에 나오지 않는다", () => {
  const set = functionBody("admin_notice_set_global");
  assert.match(set, /insert into public\.notice_history/);
  assert.match(set, /'is_global', v_row\.is_global/);
  const list = functionBody("notice_global_list");
  assert.match(list, /n\.is_published and n\.is_global/);
  assert.match(list, /visible_from is null or n\.visible_from <= now\(\)/);
  assert.match(list, /visible_until is null or n\.visible_until > now\(\)/);
  assert.match(list, /order by n\.global_order, n\.published_at desc, n\.id desc\s+limit 2/);
  assert.match(list, /verification_status = 'approved'/);
  assert.match(list, /midhigh_admins/);
  assert.doesNotMatch(list, /content|created_by|updated_by|admin_memo/);
});

test("전체 공지 grant: authenticated 만 실행, anon·public 회수", () => {
  for (const signature of [
    "admin_notice_save\\(bigint, text, jsonb, boolean, timestamptz, timestamptz, boolean, integer\\)",
    "admin_notice_set_global\\(bigint, boolean, integer\\)",
    "notice_global_list\\(\\)",
  ]) {
    assert.match(code, new RegExp(`revoke all on function public\\.${signature} from public, anon, authenticated`), signature);
    assert.match(code, new RegExp(`grant execute on function public\\.${signature} to authenticated`), signature);
  }
});

test("전체 공지 파서: 최대 2개만 받고 본문·관리자 정보는 다루지 않는다", () => {
  const parsed = plain(notices.parseGlobalNotices({ items: [{ id: 1, title: "가", published_at: "2026-12-01T00:00:00Z", content: "비밀" }, { id: 2, title: "나" }, { id: 3, title: "다" }, { id: "x", title: "깨짐" }] }));
  assert.deepEqual(parsed.map((item) => item.id), [1, 2]);
  assert.ok(!("content" in parsed[0]));
  assert.deepEqual(plain(notices.parseGlobalNotices(null)), []);
  assert.deepEqual(plain(notices.parseGlobalNotices({ items: "x" })), []);
  assert.equal(plain(notices.parseNoticeList({ items: [{ id: 1, title: "공지", is_global: true }] })).items[0].isGlobal, true);
  assert.equal(plain(notices.parseNoticeList({ items: [{ id: 1, title: "공지" }] })).items[0].isGlobal, false);
  assert.match(notices.describeNoticeError({ message: "notice_global_limit" }), /최대 2개/);
  assert.match(notices.describeNoticeError({ message: "notice_pin_limit" }), /최대 3개/);
});

test("전체 공지는 홈·/feed·자유·새내기·질문 목록에만 넣고 상세·프로필·알림·관리자·쪽지·익명·오늘의 한 줄에는 넣지 않는다", () => {
  const importers = ["src/app", "src/components"];
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(fileURLToPath(new URL(`${dir}/`, root)), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && read(path).includes("@/components/GlobalNotices")) found.push(path);
    }
  };
  importers.forEach(walk);
  assert.deepEqual(found.sort(), ["src/components/BoardPage.tsx", "src/components/IntegratedFeed.tsx"]);
  const component = read("src/components/GlobalNotices.tsx");
  assert.match(component, /\/notices\/\$\{item\.id\}/);
  assert.match(component, /NOTICE_RPC\.globalList/);
  assert.match(component, /if \(items\.length === 0\) return null/);
  assert.doesNotMatch(read("src/app/notices/[id]/page.tsx"), /GlobalNotices/);
});

test("관리자 공지 화면: 일반/중요/전체 선택, 순서, 즉시 해제는 RPC 로만 한다", () => {
  const page = read("src/app/admin/notices/page.tsx");
  assert.match(page, /p_is_pinned: form\.noticeType === "pinned"/);
  assert.match(page, /p_is_global: form\.noticeType === "global"/);
  assert.match(page, /NOTICE_RPC\.adminSetGlobal, \{ p_id: id, p_is_global: false/);
  assert.match(page, /전체 공지 해제/);
  assert.match(page, /type="radio"/);
});
