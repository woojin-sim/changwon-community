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
const plain = (value) => JSON.parse(JSON.stringify(value));
const inquiries = loadModule("src/lib/inquiries.ts");
const dashboard = loadModule("src/lib/adminDashboard.ts");
const sql = read("supabase/migrations/20261204000000_step59_ads_notices_inquiries.sql");
const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");

function functionBody(name) {
  const start = code.search(new RegExp(`create (or replace )?function public\\.${name}\\(`));
  assert.ok(start >= 0, `${name} 정의 없음`);
  const next = code.slice(start + 10).search(/^(create|alter|revoke|grant|drop) /m);
  return code.slice(start, next < 0 ? code.length : start + 10 + next);
}

const ADMIN_FUNCTIONS = [
  "admin_ad_list", "admin_ad_save", "admin_ad_set_state", "admin_ad_history", "admin_ad_settings_save", "admin_ad_set_enabled",
  "admin_notice_list", "admin_notice_get", "admin_notice_save", "admin_notice_set_published",
  "admin_inquiry_list", "admin_inquiry_get", "admin_inquiry_update", "admin_ops_overview",
];
const MEMBER_FUNCTIONS = ["ad_get_active", "ad_record_event", "notice_list", "notice_get", "inquiry_create", "inquiry_list_mine", "inquiry_get_mine"];
const TABLES = [
  "ad_banners", "ad_banner_history", "ad_banner_daily_stats", "ad_event_dedup", "ad_daily_salt", "ad_settings", "ad_settings_history",
  "notices", "notice_history", "member_inquiries", "member_inquiry_events",
];

test("신규 마이그레이션은 운영자 승인 헤더와 rollback 헤더가 있다", () => {
  assert.match(sql, /^-- operator-approval: CONFIRMED woojin-sim 2026-12-03$/m);
  assert.match(sql, /^-- rollback: .+/m);
});

test("신규 테이블은 모두 RLS 를 켜고 직접 권한을 회수한다", () => {
  for (const table of TABLES) {
    assert.match(code, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(code, new RegExp(`revoke all on public\\.${table} from [^;]*anon`), table);
  }
  assert.doesNotMatch(code, /grant [^;]*\bon (table )?public\.(ad_|notice|member_inq)/i);
});

test("모든 RPC 는 security definer·search_path 고정·auth.uid 검사를 갖고 anon 에 열리지 않는다", () => {
  for (const name of [...ADMIN_FUNCTIONS, ...MEMBER_FUNCTIONS]) {
    const body = functionBody(name);
    assert.match(body, /security definer/, name);
    assert.match(body, /set search_path = ''/, name);
    assert.match(body, /auth\.uid\(\)/, name);
    assert.match(code, new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated`), name);
    assert.match(code, new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated`), name);
  }
  assert.doesNotMatch(code, /grant [^;]*\bto (anon|public)\b/i);
});

test("관리자 RPC 는 midhigh_admins 로 권한을 검사한다", () => {
  for (const name of ADMIN_FUNCTIONS) {
    assert.match(functionBody(name), /midhigh_admins/, name);
  }
});

test("회원용 문의 RPC 는 내부 메모를 반환하지 않고 남의 문의를 구분하지 않는다", () => {
  for (const name of ["inquiry_create", "inquiry_list_mine", "inquiry_get_mine"]) {
    assert.doesNotMatch(functionBody(name), /admin_memo/, name);
  }
  const body = functionBody("inquiry_get_mine");
  assert.match(body, /user_id = v_uid/);
  assert.match(body, /inquiry_not_found/);
  assert.match(body, /status = 'answered'/);
});

test("광고 URL 은 http/https 만 허용하고 노출 여부는 서버 시각으로 판단한다", () => {
  assert.match(functionBody("admin_ad_save"), /!~ '\^https\?:\/\//);
  assert.match(code, /link_url ~ '\^https\?:\/\//);
  const active = functionBody("ad_get_active");
  assert.match(active, /starts_at <= now\(\)/);
  assert.match(active, /ends_at > now\(\)/);
  assert.match(active, /stopped_at is null/);
  assert.match(active, /verification_status = 'approved'/);
});

test("광고 위치 값은 DB 제약·저장 RPC·클라이언트가 일치하고 mobile_infeed 로 바뀌었다", () => {
  const placements = ["pc_top", "pc_center", "pc_side", "pc_bottom", "m_top", "mobile_infeed"];
  assert.deepEqual(plain(ads.AD_PLACEMENTS.map((item) => item.value)), placements);
  const list = `'${placements.join("', '")}'`;
  assert.ok(code.includes(`check (placement in (${list}))`), "check 제약");
  assert.ok(functionBody("admin_ad_save").includes(`not in (${list})`), "admin_ad_save 검증");
  assert.doesNotMatch(code, /m_bottom/);
  // 인피드만 여러 건(최대 10)을 돌려주고 나머지 위치는 위치당 1건이다. 상태·기간 검사는 그대로다.
  const active = functionBody("ad_get_active");
  assert.match(active, /r\.rn = 1 or \(r\.placement = 'mobile_infeed' and r\.rn <= 10\)/);
  assert.match(active, /partition by b\.placement order by b\.priority desc, b\.sort_order, b\.id/);
});

test("인피드 광고 삽입 간격: 게시글 14·15·16·30·31개 경계", () => {
  const posts = (n) => Array.from({ length: n }, (_, i) => i + 1);
  const adSlots = (n, offset = 0) => plain(ads.buildInfeedRows(posts(n), offset).filter((row) => row.type === "ad").map((row) => row.slot));
  assert.deepEqual(adSlots(0), []);
  assert.deepEqual(adSlots(14), []);
  assert.deepEqual(adSlots(15), [0]);
  assert.deepEqual(adSlots(16), [0]);
  assert.deepEqual(adSlots(30), [0, 1]);
  assert.deepEqual(adSlots(31), [0, 1]);
  assert.deepEqual(adSlots(45), [0, 1, 2]);
  // 광고는 15번째 게시글 바로 뒤에 들어가고 게시글 순서·개수는 변하지 않는다.
  const rows = plain(ads.buildInfeedRows(posts(16)));
  assert.equal(rows.length, 17);
  assert.deepEqual(rows[14], { type: "post", post: 15 });
  assert.deepEqual(rows[15], { type: "ad", slot: 0 });
  assert.deepEqual(rows.filter((row) => row.type === "post").map((row) => row.post), posts(16));
});

test("인피드 광고는 페이지(10개씩)를 넘겨도 누적 15개 간격을 유지하고 중복되지 않는다", () => {
  const all = Array.from({ length: 50 }, (_, i) => i + 1);
  const slots = [];
  for (let page = 1; page <= 5; page += 1) {
    const rows = plain(ads.buildInfeedRows(all.slice((page - 1) * 10, page * 10), (page - 1) * 10));
    rows.forEach((row, index) => {
      if (row.type === "ad") {
        assert.equal(rows[index - 1].post % 15, 0, `page ${page}`);
        slots.push(row.slot);
      }
    });
  }
  assert.deepEqual(slots, [0, 1, 2]);
  assert.deepEqual(plain(ads.buildInfeedRows([11, 12, 13, 14], 10).filter((row) => row.type === "ad")), []);
  assert.deepEqual(plain(ads.buildInfeedRows([], 30)), []);
});

test("인피드 광고 선택: 없음·비활성·만료는 서버가 제외하고, 여러 칸은 광고를 순환한다", () => {
  const make = (id, placement = "mobile_infeed") => ({ id, title: "t", advertiserName: "a", imagePath: "x", linkUrl: "https://e.com", placement });
  assert.equal(ads.pickInfeedAd([], 0), null);
  assert.equal(ads.pickInfeedAd([make(1, "m_top")], 0), null);
  const list = [make(1), make(2), make(3, "pc_top")];
  assert.equal(ads.pickInfeedAd(list, 0).id, 1);
  assert.equal(ads.pickInfeedAd(list, 1).id, 2);
  assert.equal(ads.pickInfeedAd(list, 2).id, 1);
  assert.equal(ads.pickInfeedAd([make(1)], 5).id, 1);
  assert.equal(ads.pickInfeedAd(list, -1), null);
  // 조회 실패(null 응답)·형식 오류 광고는 파서가 버린다.
  assert.equal(ads.parseActiveAds(null), null);
  const row = (id) => ({ id, title: "t", advertiser_name: "a", image_path: "123e4567-e89b-42d3-a456-426614174000.png", link_url: "https://e.com", placement: "mobile_infeed" });
  assert.equal(ads.parseActiveAds({ ads_enabled: true, top_cheer_ratio: 100, ads: [row(1), row(2), row(2), { ...row(3), link_url: "javascript:x" }, { ...row(4), placement: "m_bottom" }] }).ads.length, 2);
});

test("인피드 컴포넌트: 모바일 전용, 화면에 보일 때만 노출 기록, 비어 있으면 여백 없음", () => {
  const slot = read("src/components/AdSlot.tsx");
  assert.match(slot, /export function InfeedAdRow/);
  assert.match(slot, /SLOT_QUERY\.mobile_infeed/);
  assert.match(slot, /new IntersectionObserver/);
  assert.match(slot, /if \(counted\.current \|\| !loaded\.current \|\| !visible\.current\) return;/);
  assert.match(slot, /return ad \? <AdBox ad=\{ad\} observe wrapperClass=\{className\} \/> : null;/);
  assert.match(slot, /rel="noopener noreferrer sponsored"/);
  assert.doesNotMatch(slot, /getPublicUrl/);
  assert.doesNotMatch(slot, /m_bottom/);
});

test("인피드 광고는 홈·/feed(IntegratedFeed)와 자유·새내기·질문 게시판(BoardPage)에만 쓴다", () => {
  const feed = read("src/components/IntegratedFeed.tsx");
  const board = read("src/components/BoardPage.tsx");
  assert.match(feed, /buildInfeedRows\(posts, \(page - 1\) \* POSTS_PER_PAGE\)/);
  assert.match(board, /buildInfeedRows\(posts, \(listPage - 1\) \* POSTS_PER_PAGE\)/);
  for (const path of [
    "src/components/AnonymousBoardPage.tsx", "src/components/SiteShell.tsx", "src/app/admin/ads/page.tsx",
    "src/app/board/oneline/page.tsx", "src/app/notices/page.tsx",
  ]) {
    let text = "";
    try { text = read(path); } catch { /* 없는 파일은 해당 없음 */ }
    assert.doesNotMatch(text, /InfeedAdRow|buildInfeedRows/, path);
  }
  const admin = read("src/app/admin/ads/page.tsx");
  assert.match(admin, /일별 순노출/);
  assert.match(admin, /일별 순클릭/);
});

test("광고 집계는 회원 식별 정보를 저장하지 않고 중복 집계를 막는다", () => {
  const body = functionBody("ad_record_event");
  assert.match(body, /sha256/);
  assert.match(body, /on conflict/);
  assert.doesNotMatch(code.match(/create table public\.ad_event_dedup[\s\S]*?\);/)?.[0] ?? "", /user_id|uuid references auth/);
});

test("광고 이미지 버킷은 비공개이고 업로드는 관리자에게만 허용한다", () => {
  assert.match(code, /values \('ad-banners', 'ad-banners', false, 2097152, array\['image\/jpeg', 'image\/png', 'image\/webp'\]\)/);
  const insert = code.match(/create policy midhigh_ad_banners_insert on storage\.objects[\s\S]*?;/)?.[0] ?? "";
  assert.match(insert, /for insert/);
  assert.match(insert, /moderation_viewer_is_admin\(\)/);
  const del = code.match(/create policy midhigh_ad_banners_delete_orphan on storage\.objects[\s\S]*?;/)?.[0] ?? "";
  assert.match(del, /moderation_viewer_is_admin\(\)/);
  assert.match(del, /ad_image_unreferenced/);
  const read = code.match(/create policy midhigh_ad_banners_read on storage\.objects[\s\S]*?;/)?.[0] ?? "";
  assert.match(read, /ad_image_readable/);
});

test("공지는 이미지·동영상을 거부하고 상단 고정은 3개까지다", () => {
  const body = functionBody("admin_notice_save");
  assert.match(body, /jsonb_path_exists/);
  assert.match(body, /notice_pin_limit/);
});

test("대시보드 연동: 문의·광고·공지 현황 RPC 와 우선순위 종류", () => {
  assert.equal(dashboard.DASHBOARD_RPC.ops, "admin_ops_overview");
  assert.equal(dashboard.PRIORITY_KIND_HREF.inquiry, "/admin/inquiries");
  const parsed = dashboard.parseOpsOverview({
    inquiries: { open: 2, in_progress: 1, stale_open: 1, oldest_open_at: "2026-12-01T00:00:00Z" },
    ads: { live: 3, ending_soon: 1, scheduled: 0 },
    notices: { live: 4 },
    priority: [{ kind: "inquiry", ref: "7", reason: "bug", status: "open", stale: true, created_at: "2026-12-01T00:00:00Z", priority: 2 }],
  });
  assert.equal(parsed.inquiries.open, 2);
  assert.equal(parsed.notices.drafts, null);
  assert.equal(parsed.priority[0].kind, "inquiry");
  const cards = dashboard.buildOpsCards(null);
  assert.equal(cards.length, 6);
  assert.ok(cards.every((card) => card.value === null));
  assert.equal(dashboard.parseOpsOverview("x"), null);
  assert.equal(dashboard.buildSummaryCards(null).length, 6);
});

test("KST 변환은 브라우저 시간대와 무관하다", () => {
  assert.equal(ads.kstInputToIso("2026-12-01T09:00"), "2026-12-01T00:00:00.000Z");
  assert.equal(ads.isoToKstInput("2026-12-01T00:00:00.000Z"), "2026-12-01T09:00");
  assert.equal(ads.kstInputToIso("2026-12-01"), null);
  assert.equal(ads.formatKst(null), "-");
});

test("광고 폼 검증: URL·기간·이미지·위치", () => {
  const base = {
    title: "광고", advertiserName: "광고주", linkUrl: "https://example.com/a", placement: "pc_center",
    startsAt: "2026-12-01T09:00", endsAt: "2026-12-31T09:00",
    imagePath: "123e4567-e89b-42d3-a456-426614174000.png", priority: "0", sortOrder: "0",
  };
  assert.equal(ads.validateAdForm(base).ok, true);
  for (const link of ["javascript:alert(1)", "data:text/html,x", "//evil.com", "ftp://x.com"]) {
    assert.equal(ads.validateAdForm({ ...base, linkUrl: link }).ok, false, link);
  }
  assert.equal(ads.validateAdForm({ ...base, endsAt: base.startsAt }).ok, false);
  assert.equal(ads.validateAdForm({ ...base, imagePath: null }).ok, false);
  assert.equal(ads.validateAdForm({ ...base, imagePath: "../x.png" }).ok, false);
  assert.equal(ads.validateAdForm({ ...base, placement: "pc_unknown" }).ok, false);
});

test("이미지 매직 바이트와 상단 슬림 배너 비율", () => {
  assert.equal(ads.detectAdImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "image/jpeg");
  assert.equal(ads.detectAdImageType(new Uint8Array(16)), null);
  assert.equal(ads.pickTopSlot(100, true, 0.99), "cheer");
  assert.equal(ads.pickTopSlot(0, true, 0.01), "ad");
  assert.equal(ads.pickTopSlot(50, true, 0.4), "cheer");
  assert.equal(ads.pickTopSlot(50, true, 0.6), "ad");
  assert.equal(ads.pickTopSlot(0, false, 0.5), "cheer");
});

test("문의 검증·파서", () => {
  assert.equal(inquiries.validateInquiry("제목입니다", "내용을 충분히 적었습니다"), null);
  assert.ok(inquiries.validateInquiry("", "내용을 충분히 적었습니다"));
  assert.ok(inquiries.validateInquiry("제목입니다", "짧음"));
  assert.equal(inquiries.isInquiryCategory("bug"), true);
  assert.equal(inquiries.isInquiryCategory("other"), false);
  const mine = inquiries.parseMyInquiry({ id: 1, category: "bug", title: "t", status: "answered", created_at: "2026-12-01T00:00:00Z", body: "b", answer: "a", admin_memo: "비밀" });
  assert.equal(mine.answer, "a");
  assert.equal("adminMemo" in mine, false);
});

test("광고는 홈에 PC 4곳·모바일 상단 1곳 슬롯으로 배치하고 오늘의 한 줄 위에 중앙 광고를 둔다(모바일 하단 없음)", () => {
  const page = read("src/app/page.tsx");
  // 상단 슬림 배너(pc_top)는 헤더와 함께 공통 SiteTop 이 그린다. 홈에는 직접 두지 않아 응원 배너가 두 번 나오지 않는다.
  for (const placement of ["pc_center", "pc_side", "pc_bottom", "m_top"]) {
    assert.equal((page.match(new RegExp(`placement="${placement}"`, "g")) ?? []).length, 1, placement);
  }
  assert.doesNotMatch(page, /placement="pc_top"/);
  assert.equal((page.match(/<SiteTop \/>/g) ?? []).length, 1);
  assert.doesNotMatch(page, /<header|SiteHeader|HeaderProfileMenu/);
  assert.doesNotMatch(page, /m_bottom|mobile_infeed/);
  assert.ok(page.indexOf('placement="pc_center"') < page.indexOf("오늘의 한 줄"));
  const slot = read("src/components/AdSlot.tsx");
  assert.match(slot, /return null/);
  assert.match(slot, /rel="noopener noreferrer sponsored"/);
  assert.match(slot, /광고/);
});

test("공통 레이아웃(SiteShell)은 SiteTop(헤더+응원 배너)·PC 하단·우측·모바일 상단을 두고 이미지는 서명 URL 로만 제공한다", () => {
  const shell = read("src/components/SiteShell.tsx");
  for (const placement of ["pc_side", "pc_bottom", "m_top"]) {
    assert.equal((shell.match(new RegExp(`placement="${placement}"`, "g")) ?? []).length, 1, placement);
  }
  assert.equal((shell.match(/<SiteTop pcOnly \/>/g) ?? []).length, 1);
  assert.doesNotMatch(shell, /m_bottom/);
  assert.doesNotMatch(shell, /pc_center/);
  assert.doesNotMatch(shell, /adOnly/);
  const slot = read("src/components/AdSlot.tsx");
  assert.match(slot, /createSignedUrl/);
  assert.doesNotMatch(slot, /getPublicUrl/);
  assert.match(slot, /error\.code === "42501"/);
});

test("PC 공통 상단: 홈·게시판이 같은 SiteTop 을 쓰고 모바일 일반 게시판에는 헤더·응원 문구를 더하지 않는다", () => {
  const top = read("src/components/SiteTop.tsx");
  assert.equal((top.match(/placement="pc_top"/g) ?? []).length, 1);
  assert.match(top, /pcOnly \? "hidden md:flex" : "flex"/);
  const header = read("src/components/SiteHeader.tsx");
  for (const needle of ["h-20", "/messages", "/notifications", "HeaderProfileMenu", "midhigh-logo.png"]) assert.ok(header.includes(needle), needle);
  const slot = read("src/components/AdSlot.tsx");
  // 응원 문구 슬롯은 PC(768px 이상) 전용이다. 모바일 하단·모바일 게시판 응원 문구는 없다.
  assert.match(slot, /pc_top: "\(min-width: 768px\)"/);
  assert.match(slot, /h-14 items-center justify-center/);
  assert.match(slot, /placement === "pc_top" \? <div aria-hidden="true" className="mt-3 h-14" \/> : null/);
  assert.match(slot, /if \(choice === "ad" && ad\) return <AdBox ad=\{ad\} \/>;/);
  assert.doesNotMatch(slot, /adOnly/);
  const shell = read("src/components/SiteShell.tsx");
  assert.ok(shell.indexOf("<SiteTop pcOnly />") < shell.indexOf("<SiteSidebar />"));
});

test("전체 광고 ON/OFF: 기본 OFF 이고 서버가 조회·이미지·노출·클릭을 모두 막는다", () => {
  assert.match(code, /ads_enabled\s+boolean not null default false/);
  assert.match(code, /insert into public\.ad_settings \(id, top_cheer_ratio, ads_enabled\) values \(1, 100, false\)/);
  const gate = /coalesce\(\(select s\.ads_enabled from public\.ad_settings s where s\.id = 1\), false\)/;
  assert.match(functionBody("ad_get_active"), gate);
  assert.match(functionBody("ad_get_active"), /'ads_enabled'/);
  assert.match(functionBody("ad_get_active"), /when not coalesce\(\(select s\.ads_enabled from public\.ad_settings s where s\.id = 1\), false\) then '\[\]'::jsonb/);
  assert.match(functionBody("ad_record_event"), /if not coalesce\(\(select s\.ads_enabled[\s\S]*?\), false\) or not exists/);
  assert.match(functionBody("ad_image_readable"), gate);
  assert.match(functionBody("admin_ad_list"), /'ads_enabled'/);
  // 스토리지 읽기 정책은 ad_image_readable 을 거치므로 OFF 면 회원은 새 서명 URL 을 받을 수 없다(관리자 미리보기는 예외).
  assert.match(code.match(/create policy midhigh_ad_banners_read on storage\.objects[\s\S]*?;/)?.[0] ?? "", /moderation_viewer_is_admin\(\) or public\.ad_image_readable\(name\)/);
});

test("전체 광고 전환은 관리자만 하고, 광고별 상태를 건드리지 않으며, 감사 로그를 남긴다", () => {
  const body = functionBody("admin_ad_set_enabled");
  assert.match(body, /midhigh_admins/);
  assert.match(body, /ads_admin_only/);
  assert.match(body, /for update/);
  assert.match(body, /insert into public\.ad_settings_history/);
  assert.match(body, /'ads_enabled' else 'ads_disabled'/);
  assert.doesNotMatch(body, /ad_banners|ad_banner_history|ad_banner_daily_stats/);
  assert.match(code, /grant execute on function public\.admin_ad_set_enabled\(boolean\) to authenticated/);
  // 방문자용 RPC 는 광고 설정 변경 권한이 없다.
  for (const name of MEMBER_FUNCTIONS) assert.doesNotMatch(functionBody(name), /update public\.ad_settings/, name);
  assert.doesNotMatch(code, /grant [^;]*\bon (table )?public\.ad_settings/i);
});

test("전체 OFF 응답은 광고를 비우고, ON 이면 유효한 광고만 다시 쓰이며, 값이 없으면 OFF 로 본다", () => {
  const row = (id, placement) => ({ id, title: "t", advertiser_name: "a", image_path: "123e4567-e89b-42d3-a456-426614174000.png", link_url: "https://e.com", placement });
  const rows = [row(1, "pc_top"), row(2, "pc_side"), row(3, "mobile_infeed")];
  const off = plain(ads.parseActiveAds({ ads_enabled: false, top_cheer_ratio: 50, ads: rows }));
  assert.deepEqual(off, { topCheerRatio: 50, adsEnabled: false, ads: [] });
  assert.deepEqual(plain(ads.parseActiveAds({ top_cheer_ratio: 50, ads: rows })).ads, []);
  assert.deepEqual(plain(ads.parseActiveAds({ ads_enabled: "true", ads: rows })).ads, []);
  const on = plain(ads.parseActiveAds({ ads_enabled: true, top_cheer_ratio: 50, ads: [...rows, { ...row(4, "pc_bottom"), link_url: "javascript:x" }] }));
  assert.equal(on.adsEnabled, true);
  assert.deepEqual(on.ads.map((ad) => ad.id), [1, 2, 3]);
  // OFF 에서는 비율이 50 이어도 광고가 없으므로 pickTopSlot 은 응원 문구만 고른다.
  assert.equal(ads.pickTopSlot(off.topCheerRatio, off.ads.length > 0, 0.99), "cheer");
  assert.equal(ads.pickTopSlot(0, false, 0.5), "cheer");
  // 관리자 목록 파서는 전환 상태를 그대로 전달하고, 값이 없으면 OFF 이다.
  assert.equal(ads.parseAdminAds({ ads_enabled: true, ads: [] }).adsEnabled, true);
  assert.equal(ads.parseAdminAds({ ads: [] }).adsEnabled, false);
  // 광고별 상태 파싱은 전체 스위치와 독립이다.
  const adminRow = { ...row(1, "pc_top"), starts_at: "a", ends_at: "b", state: "inactive", is_active: false };
  assert.equal(ads.parseAdminAds({ ads_enabled: false, ads: [adminRow] }).ads[0].isActive, false);
});

test("광고 OFF 에서는 광고 이미지·이벤트 코드가 실행되지 않고 응원 문구는 유지된다", () => {
  const slot = read("src/components/AdSlot.tsx");
  assert.match(slot, /result\.data\?\.adsEnabled \? \(result\.data\.ads\.find/);
  assert.equal((slot.match(/<AdBox /g) ?? []).length, 3);
  // 광고가 없으면(전체 OFF 포함) 응원 문구를 그린다.
  assert.match(slot, /aria-label="응원 문구"/);
  // 이미지·노출·클릭은 AdBox(광고가 있을 때만 렌더링) 안에서만 일어난다.
  const outside = slot.slice(0, slot.indexOf("function AdBox"));
  assert.doesNotMatch(outside.replace(/export function AdImage[\s\S]*?\n}\n/, ""), /recordEvent/);
});

test("관리자 광고 화면: 전체 광고 사용 스위치가 관리 RPC 로만 전환된다", () => {
  const page = read("src/app/admin/ads/page.tsx");
  assert.match(page, /role="switch"/);
  assert.match(page, /aria-checked=\{adsEnabled\}/);
  assert.match(page, /supabase\.rpc\(ADS_RPC\.adminSetEnabled, \{ p_enabled: next \}\)/);
  assert.match(page, /setAdsEnabled\(parsed\.adsEnabled\)/);
  assert.match(page, /useState\(false\)/);
  assert.equal(ads.ADS_RPC.adminSetEnabled, "admin_ad_set_enabled");
});

test("관리자 화면은 AdminNav 로 연결되고 실시간 구독·polling 을 쓰지 않는다", () => {
  const nav = read("src/components/AdminNav.tsx");
  for (const href of ["/admin/ads", "/admin/notices", "/admin/inquiries"]) assert.ok(nav.includes(href), href);
  for (const path of ["ads", "notices", "inquiries"]) {
    const page = read(`src/app/admin/${path}/page.tsx`);
    assert.match(page, /<AdminNav \/>/, path);
    assert.match(page, /useAdminGate/, path);
    assert.doesNotMatch(page, /setInterval|\.channel\(|realtime/i, path);
  }
  const menu = read("src/lib/siteMenu.ts");
  assert.match(menu, /label: "공지사항", href: "\/notices"/);
});
