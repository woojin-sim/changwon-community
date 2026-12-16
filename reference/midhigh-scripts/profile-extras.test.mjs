import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path, dependencies = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    Uint8Array,
    Array,
    String,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return exports;
}

const avatar = loadModule("src/lib/profileAvatar.ts");
const extras = loadModule("src/lib/profileExtras.ts", { "@/lib/profileAvatar": avatar });
const sql = read("scripts/sql/step51-2-profile-extras.sql");
const partA = sql.slice(sql.indexOf("\nbegin;"), sql.indexOf("\ncommit;") + 8);
const route = read("src/app/api/profile-avatar/route.ts");
const setupPage = read("src/app/profile-setup/page.tsx");
const profileClient = read("src/app/profile/[id]/ProfileClient.tsx");
const avatarComponent = read("src/components/ProfileAvatar.tsx");

const bytes = (...parts) => Uint8Array.from(parts.flat(Infinity));
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const hasText = (data, text) => Buffer.from(data).includes(Buffer.from(text));

function jpeg(width, height, withExif = true) {
  const exif = [...ascii("Exif\0\0"), ...ascii("GPS-SECRET")];
  return bytes(
    [0xff, 0xd8],
    [0xff, 0xe0, 0x00, 0x10], ascii("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 0, 0],
    withExif ? [[0xff, 0xe1, 0x00, exif.length + 2], exif] : [],
    [0xff, 0xfe, 0x00, 0x08], ascii("secret"),
    [0xff, 0xc0, 0x00, 0x0b, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0],
    [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x11, 0x22],
    [0xff, 0xd9],
  );
}

function pngChunk(type, data) {
  return [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
}

function png(width, height) {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", [...be32(width), ...be32(height), 8, 2, 0, 0, 0]),
    pngChunk("tEXt", ascii("GPS\0secret")),
    pngChunk("eXIf", ascii("GPS-SECRET")),
    pngChunk("IDAT", [1, 2, 3]),
    pngChunk("IEND", []),
  );
}

function webpChunk(type, data) {
  return [...ascii(type), ...le32(data.length), ...data, ...(data.length % 2 ? [0] : [])];
}

function webp(width, height) {
  const w = width - 1;
  const h = height - 1;
  const vp8x = [0x2c, 0, 0, 0, w & 255, (w >> 8) & 255, (w >> 16) & 255, h & 255, (h >> 8) & 255, (h >> 16) & 255];
  const vp8l = [0x2f, ...le32((w & 0x3fff) | ((h & 0x3fff) << 14))];
  const body = [...ascii("WEBP"), ...webpChunk("VP8X", vp8x), ...webpChunk("EXIF", ascii("GPS-SECRET")), ...webpChunk("VP8L", vp8l)];
  return bytes(ascii("RIFF"), le32(body.length), body);
}

test("avatar: JPEG metadata is stripped but the image structure stays valid", () => {
  const result = avatar.sanitizeAvatarImage(jpeg(300, 200));
  assert.equal(result.type, "jpg");
  assert.equal(result.width, 300);
  assert.equal(result.height, 200);
  assert.equal(hasText(result.bytes, "GPS-SECRET"), false);
  assert.equal(hasText(result.bytes, "secret"), false);
  assert.equal(hasText(result.bytes, "JFIF"), true);
  assert.deepEqual([...result.bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual([...result.bytes.subarray(-2)], [0xff, 0xd9]);
  assert.ok(avatar.sanitizeAvatarImage(result.bytes), "sanitized output is itself valid");
});

test("avatar: PNG text and EXIF chunks are stripped", () => {
  const result = avatar.sanitizeAvatarImage(png(64, 64));
  assert.equal(result.type, "png");
  assert.equal(hasText(result.bytes, "tEXt"), false);
  assert.equal(hasText(result.bytes, "eXIf"), false);
  assert.equal(hasText(result.bytes, "GPS"), false);
  assert.equal(hasText(result.bytes, "IDAT"), true);
  assert.ok(avatar.sanitizeAvatarImage(result.bytes));
});

test("avatar: WebP EXIF chunk and flags are removed with a corrected RIFF size", () => {
  const input = webp(120, 90);
  const result = avatar.sanitizeAvatarImage(input);
  assert.equal(result.type, "webp");
  assert.equal(result.width, 120);
  assert.equal(result.height, 90);
  assert.equal(hasText(result.bytes, "EXIF"), false);
  assert.equal(hasText(result.bytes, "GPS-SECRET"), false);
  const riffSize = result.bytes[4] | (result.bytes[5] << 8) | (result.bytes[6] << 16) | (result.bytes[7] << 24);
  assert.equal(riffSize, result.bytes.length - 8);
  const flags = result.bytes[20];
  assert.equal(flags & 0x0c, 0, "EXIF/XMP flags cleared");
  assert.equal(flags & 0x20, 0x20, "ICC flag untouched");
  assert.ok(avatar.sanitizeAvatarImage(result.bytes));
});

test("avatar: wrong signatures, scripts, truncation and oversized dimensions are rejected", () => {
  assert.equal(avatar.sanitizeAvatarImage(bytes(ascii("<svg onload=alert(1)></svg>"))), null);
  assert.equal(avatar.sanitizeAvatarImage(bytes(ascii("GIF89a"), new Array(40).fill(0))), null);
  assert.equal(avatar.sanitizeAvatarImage(new Uint8Array(0)), null);
  assert.equal(avatar.sanitizeAvatarImage(jpeg(300, 200).subarray(0, 30)), null);
  assert.equal(avatar.sanitizeAvatarImage(png(64, 64).subarray(0, 40)), null);
  assert.equal(avatar.sanitizeAvatarImage(jpeg(4097, 100)), null);
  assert.equal(avatar.sanitizeAvatarImage(png(100, 4097)), null);
  assert.equal(avatar.sanitizeAvatarImage(webp(5000, 10)), null);
  assert.equal(avatar.sanitizeAvatarImage(jpeg(0, 10)), null);
  assert.ok(avatar.sanitizeAvatarImage(jpeg(4096, 4096)), "exactly 4096 is allowed");
  assert.equal(avatar.sanitizeAvatarImage(new Uint8Array(avatar.AVATAR_MAX_BYTES + 1)), null);
});

test("avatar: extension, MIME and storage path checks", () => {
  assert.equal(avatar.avatarTypeFromFilename("me.JPG"), "jpg");
  assert.equal(avatar.avatarTypeFromFilename("me.jpeg"), "jpg");
  assert.equal(avatar.avatarTypeFromFilename("me.png"), "png");
  assert.equal(avatar.avatarTypeFromFilename("me.webp"), "webp");
  for (const name of ["me.svg", "me.gif", "me.html", "me", ".png", "../me.png", "a/b.png", "a\\b.png"]) {
    assert.equal(avatar.avatarTypeFromFilename(name), null, name);
  }
  assert.equal(avatar.avatarTypeFromMime("image/jpeg"), "jpg");
  assert.equal(avatar.avatarTypeFromMime("image/svg+xml"), null);
  assert.equal(avatar.avatarTypeFromMime("text/html"), null);

  const me = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const hex = "0123456789abcdef0123456789abcdef";
  assert.equal(avatar.isAvatarPathOf(`${me}/avatar-${hex}.png`, me), true);
  assert.equal(avatar.isAvatarPathOf(`${other}/avatar-${hex}.png`, me), false, "other member folder");
  assert.equal(avatar.isAvatarPathOf(`${me}/../${other}/avatar-${hex}.png`, me), false);
  assert.equal(avatar.isAvatarPathOf(`${me}/avatar-${hex}.svg`, me), false);
  assert.equal(avatar.isAvatarPathOf(`${me}/avatar-short.png`, me), false);
  assert.equal(avatar.isAvatarPathOf(null, me), false);
  assert.equal(avatar.isAvatarPathOf(`https://x.test/${me}/avatar-${hex}.png`, me), false);
});

test("bio: normalized to plain one-line text, 80 code points, no control characters", () => {
  assert.equal(extras.normalizeBio("  안녕하세요 \n 반갑습니다\t "), "안녕하세요 반갑습니다");
  assert.equal(extras.normalizeBio("   "), null);
  assert.equal(extras.validateBio(null), null);
  assert.equal(extras.validateBio("가".repeat(80)), null);
  assert.ok(extras.validateBio("가".repeat(81)));
  assert.equal(extras.validateBio("😀".repeat(80)), null, "counted by code point like char_length");
  assert.ok(extras.validateBio("a\u0007b"));
  assert.equal(extras.validateBio("<script>alert(1)</script>"), null, "stored as text and escaped on render");
});

test("interests: TS allowed list matches the SQL list and the 5-item limit", () => {
  assert.equal(extras.MAX_INTEREST_SUBJECTS, 5);
  assert.equal(extras.BIO_MAX_LENGTH, 80);
  const subjects = [...extras.INTEREST_SUBJECTS];
  assert.equal(subjects.length, 16);
  assert.equal(new Set(subjects).size, 16);
  const listed = [...partA.matchAll(/array\[([^\]]+)\]/g)]
    .map((match) => [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]))
    .filter((list) => list.length === 16);
  assert.ok(listed.length >= 2, "check constraint and RPC both carry the list");
  for (const list of listed) assert.deepEqual(list, subjects);
  assert.equal(extras.isInterestSubject("국어"), true);
  assert.equal(extras.isInterestSubject("서울"), false);
  assert.equal(extras.isInterestSubject("<b>"), false);
});

test("client extras helpers return null when the RPC is unavailable and drop unknown subjects", async () => {
  const failing = { rpc: async () => ({ data: null, error: { message: "function does not exist" } }) };
  assert.equal(await extras.fetchMyExtras(failing), null);
  assert.equal(await extras.fetchPublicExtras(failing, "u1"), null);
  const calls = [];
  const working = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return {
        data: [{ bio: "소개", interest_subjects: ["국어", "서울", "수학"], has_avatar: true, avatar_version: "v1" }],
        error: null,
      };
    },
  };
  const result = await extras.fetchPublicExtras(working, "u1");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { bio: "소개", interestSubjects: ["국어", "수학"], hasAvatar: true, avatarVersion: "v1" });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { name: "profile_extras_get_public", args: { p_user_id: "u1" } });
});

test("sql: extras live in a separate private table; profiles and storage policies stay untouched", () => {
  assert.match(partA, /create table public\.profile_extras/);
  assert.match(partA, /alter table public\.profile_extras enable row level security/);
  assert.match(partA, /revoke all on table public\.profile_extras from public, anon, authenticated/i);
  assert.doesNotMatch(partA, /create policy|drop policy|alter policy/i);
  assert.doesNotMatch(partA, /alter table public\.profiles|update public\.profiles|insert into public\.profiles/i);
  assert.doesNotMatch(partA, /anon_private|supabase_realtime/);
  assert.match(partA, /public\s*,\s*false|'profile-avatars'\s*,\s*'profile-avatars'\s*,\s*false/);
  assert.match(partA, /2097152/);
  assert.match(partA, /image\/jpeg/);
  assert.match(partA, /image\/png/);
  assert.match(partA, /image\/webp/);
  assert.doesNotMatch(partA, /image\/svg|image\/gif/);
});

test("sql: every RPC is SECURITY DEFINER with a fixed search_path, auth.uid() and authenticated-only EXECUTE", () => {
  const rpcs = ["profile_extras_get_mine", "profile_extras_save", "profile_extras_get_public", "profile_avatar_set", "profile_avatar_clear", "profile_avatar_get_path"];
  for (const name of rpcs) {
    const start = partA.indexOf(`create function public.${name}`);
    assert.ok(start > 0, `${name} exists`);
    const next = partA.indexOf("create function public.", start + 10);
    const body = partA.slice(start, next < 0 ? undefined : next);
    assert.match(body, /security definer/i, `${name} definer`);
    assert.match(body, /set search_path\s*=\s*''/i, `${name} search_path fixed to empty`);
    assert.match(body, /auth\.uid\(\)/, `${name} uses auth.uid()`);
    if (!["profile_extras_get_mine", "profile_extras_save", "profile_avatar_clear"].includes(name)) {
      assert.match(body, /verification_status\s*=\s*'approved'|is_approved_teacher/, `${name} checks approval`);
    }
  }
  // get_mine·save·clear는 본인 행만 다루며 승인을 요구하지 않는다(미승인 회원도 profile-setup 사용·본인 사진 삭제 가능).
  assert.match(partA, /revoke all on function [^;]*from public, anon, authenticated/is);
  assert.match(partA, /grant execute on function [^;]*to authenticated/is);
  assert.doesNotMatch(partA, /grant execute[^;]*to (anon|public)/is);
});

test("sql: avatar RPC validates the member-owned path and the stored object", () => {
  const body = partA.slice(partA.indexOf("create function public.profile_avatar_set"));
  assert.match(body, /avatar-\[0-9a-f\]\{32\}/);
  assert.match(body, /storage\.objects/);
  assert.match(body, /bucket_id\s*=\s*'profile-avatars'/);
  assert.match(body, /for update/i);
  assert.match(body, /profile_avatar_invalid/);
});

test("route: server-owned path, Bearer JWT, approved gate, safe delete and safe GET headers", () => {
  assert.match(route, /export async function POST/);
  assert.match(route, /export async function DELETE/);
  assert.match(route, /export async function GET/);
  assert.match(route, /getClaims/);
  assert.match(route, /sanitizeAvatarImage/);
  assert.match(route, /isAvatarPathOf/);
  assert.match(route, /randomBytes\(16\)/);
  assert.match(route, /upsert:\s*false/);
  assert.match(route, /nosniff/);
  assert.match(route, /sandbox/);
  assert.match(route, /profile_avatar_get_path/);
  assert.match(route, /profile_avatar_set/);
  assert.match(route, /profile_avatar_clear/);
  // 클라이언트가 보낸 경로·URL로 Storage 객체를 지우거나 읽지 않는다.
  assert.doesNotMatch(route, /formData\.get\(["'](path|url)["']\)|searchParams\.get\(["'](path|url)["']\)/);
  assert.doesNotMatch(route, /\.remove\(\[\s*(body|form|request)/);
  assert.doesNotMatch(route, /console\.(log|error)\([^)]*(token|SECRET)/i);
});

test("route: auth server outage (503) is distinguished from an invalid session (401)", () => {
  assert.match(route, /AuthRetryableFetchError/);
  assert.match(route, /인증 서버에 연결하지 못했습니다[^"]*", 503\)/);
  assert.match(route, /로그인 세션 검증에 실패했습니다\.", 401\)/);
  // 연결 오류만 503 이며, getClaims 실패를 성공으로 취급하는 우회 경로가 없다.
  assert.match(route, /error && isAuthServerUnreachable\(error\)/);
  assert.match(route, /if \(error \|\| typeof userId !== "string"/);
});

test("ui: bio and interests render as escaped text; avatar falls back to a default; sections hide without SQL", () => {
  for (const source of [setupPage, profileClient, avatarComponent]) {
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML/);
  }
  assert.match(profileClient, /\{extras\?\.bio && \(/);
  assert.match(profileClient, /extras\.bio\}/);
  assert.match(profileClient, /fetchPublicExtras\(supabase, profileId\)/);
  assert.match(profileClient, /<ProfileAvatar/);
  assert.match(setupPage, /maxLength=\{BIO_MAX_LENGTH\}/);
  assert.match(setupPage, /extrasAvailable &&/);
  assert.match(setupPage, /MAX_INTEREST_SUBJECTS/);
  assert.match(setupPage, /accept=\{AVATAR_ACCEPT\}/);
  assert.match(avatarComponent, /<svg/);
  assert.match(avatarComponent, /fetchAvatarObjectUrl/);
});

test("exposure: new profile data is read only by the member detail and edit screens", () => {
  const consumers = [
    "src/app/feed/page.tsx",
    "src/components/IntegratedFeed.tsx",
    "src/app/feed/following/page.tsx",
    "src/app/notifications/page.tsx",
    "src/app/messages/page.tsx",
    "src/components/ActivityList.tsx",
  ];
  for (const path of consumers) {
    let source = "";
    try {
      source = read(path);
    } catch {
      continue;
    }
    assert.doesNotMatch(source, /profileExtras|profile_extras|ProfileAvatar|profile-avatar/, path);
  }
  for (const path of ["src/lib/siteMenu.ts"]) {
    assert.doesNotMatch(read(path), /profile_extras|profile-avatar/);
  }
});

test("auth: redirects home only after a verified session; failures and email-pending sign-ups stay on /auth", () => {
  const auth = read("src/app/auth/page.tsx");
  assert.match(auth, /const router = useRouter\(\)/);
  // 이미 로그인된 회원: getUser(서버 검증) 성공일 때만 이동
  assert.match(auth, /if \(!error && data\.user\) \{\s+router\.replace\("\/"\);\s+return;/);
  // 로그인: 오류·세션 없음은 throw, 성공 시에만 enterHome(getUser 확인 후 replace)
  assert.match(auth, /if \(error\) throw error;\s+if \(!data\.session\) \{\s+throw new Error/);
  assert.match(auth, /async function enterHome[\s\S]*?if \(error \|\| !data\.user\) \{\s+throw new Error[\s\S]*?router\.replace\("\/"\)/);
  // 가입 직후 세션이 없으면(이메일 인증 대기) 이동하지 않고 안내만 한다.
  assert.match(auth, /if \(data\.session\) \{\s+await enterHome\(supabase\);\s+\} else \{\s+setMessage\(\s+"회원가입 요청이 접수되었습니다/);
  assert.equal((auth.match(/router\.replace\(/g) ?? []).length, 2);
  assert.doesNotMatch(auth, /setTimeout|router\.push/);
});

test("profile-setup: first setup redirects home only after every save; edit mode stays with a notice; keeps input and locks double submit", () => {
  const start = setupPage.indexOf("async function handleSave");
  const handler = setupPage.slice(start, setupPage.indexOf("async function handleAvatarSelected"));
  const order = [".update({", "await saveMyExtras(", "await saveMyRegion(", "if (!profileComplete) {", "navigated = true;", 'router.replace("/")', 'setNotice("변경사항이 저장되었습니다.")'].map((needle) => handler.indexOf(needle));
  assert.ok(order.every((index) => index > 0) && order.every((index, i) => i === 0 || index > order[i - 1]), "redirect/notice come after every save");
  assert.equal((handler.match(/router\.replace\(/g) ?? []).length, 1);
  // 최초 설정 여부는 로드 시점의 DB 필수 정보(닉네임·학교급·담당 교과)로만 판단한다.
  assert.match(setupPage, /setProfileComplete\(!error && isRequiredProfileDone\(data\)\)/);
  assert.match(setupPage, /nickname\.length >= 2 &&\s+nickname\.length <= 15 &&\s+subject\.length >= 1 &&/);
  // 실패는 모두 throw → catch 에서 오류 표시, 이동·성공 안내 없이 입력 state 는 건드리지 않는다.
  assert.match(handler, /throw new Error\(\s+describeExtrasError/);
  assert.match(handler, /catch \{\s+throw new Error\("프로필은 저장되었지만 지역 설정/);
  assert.match(handler, /if \(!navigated\) \{\s+saveLock\.current = false;\s+setSaving\(false\);/);
  assert.match(handler, /if \(saveLock\.current \|\| saving \|\| !userId\) return;/);
  assert.doesNotMatch(handler, /setNickname\(|setSubject\(|setInterests\(|setRegion\(/);
  // 부분 저장 후 재시도: 닉네임이 같으면 DB 트리거(old is distinct from new)가 60일 제한을 적용하지 않고, 저장된 부분은 기준값에 반영한다.
  assert.match(handler, /setBaseline\(\(base\) =>\s+base && \{ \.\.\.base, nickname: cleanNickname/);
  // 취소·내 프로필 이동은 기존 /profile/[id] 경로와 미저장 확인을 쓴다.
  assert.match(setupPage, /router\.push\(`\/profile\/\$\{userId\}`\)/);
  assert.match(setupPage, /href=\{`\/profile\/\$\{userId\}`\}/);
  assert.match(setupPage, /window\.confirm\(LEAVE_CONFIRM\)/);
  assert.match(setupPage, /"beforeunload"/);
  assert.match(setupPage, /"프로필 편집" : "프로필 설정"/);
  assert.match(setupPage, /"변경사항 저장"/);
  // 사진 업로드·삭제는 즉시 실행 방식 그대로이며 저장 후 이동에 포함되지 않는다.
  const avatarHandlers = setupPage.slice(setupPage.indexOf("async function handleAvatarSelected"));
  assert.doesNotMatch(avatarHandlers.slice(0, avatarHandlers.indexOf("return (")), /router\.replace/);
});

test("home: compact one-line card comes first, then the shared integrated feed; /feed reuses the same component", () => {
  const home = read("src/app/page.tsx");
  const card = home.indexOf("/board/oneline");
  const feed = home.indexOf("<IntegratedFeed embedded />");
  assert.ok(card > 0 && feed > card);
  assert.match(home, /오늘 당신이 남기고 싶은 한 문장은 무엇인가요\?/);
  assert.match(home, /<SiteShell inline[\s>]/);
  assert.match(home, /<SiteTop \/>/);
  const header = read("src/components/SiteHeader.tsx");
  assert.match(header, /HeaderProfileMenu/);
  assert.match(header, /NotificationBadge/);
  // 홈은 게시글을 직접 조회하지 않고 공유 컴포넌트만 쓴다.
  assert.doesNotMatch(home, /\.from\("posts"\)|createClient|supabase/);

  const feedPage = read("src/app/feed/page.tsx");
  assert.match(feedPage, /<IntegratedFeed \/>/);
  assert.doesNotMatch(feedPage, /\.from\("posts"\)/);

  const shared = read("src/components/IntegratedFeed.tsx");
  assert.match(shared, /embedded = false/);
  assert.match(shared, /<PostLikeButton/);
  assert.match(shared, /<Pagination/);

  // PC 3열: 컨테이너 1560px, 좌 메뉴 240px·열 간격 24px·우측 예약 열(빈 칸, 가짜 콘텐츠 없음), xl 미만에서는 접힘.
  assert.match(home, /max-w-\[1560px\]/);
  const shell = read("src/components/SiteShell.tsx");
  // STEP 59: 우측 열의 폭·위치는 그대로이고 안에는 광고 슬롯(광고가 없으면 아무것도 그리지 않음)만 있다.
  assert.match(shell, /className="order-3 hidden xl:ml-6 xl:block xl:w-\[18%\] xl:max-w-60 xl:min-w-48 xl:shrink-0">\s*<div className="mt-6">\s*<AdSlot placement="pc_side" \/>\s*<\/div>\s*<\/div>/);
  assert.match(read("src/components/SiteSidebar.tsx"), /md:mr-6 md:shrink-0 \$\{open \? "md:w-60" : "md:w-14"\}/);
});

test("home link: oneline, profile and boards share the same '← 미드하이 홈' Link to / (not router.back)", () => {
  const homeLink = /<Link\s+href="\/"\s+className="text-sm font-medium text-blue-600"\s*>\s*← 미드하이 홈\s*<\/Link>/;
  const page = read("src/components/OneLinePage.tsx");
  for (const source of [profileClient, page, read("src/components/BoardPage.tsx")]) assert.match(source, homeLink);
  assert.doesNotMatch(profileClient, /통합피드로 돌아가기|홈으로 돌아가기|router\.back/);
  assert.doesNotMatch(page, /홈으로 돌아가기|router\.back|history\.back/);
  assert.ok(page.indexOf("미드하이 홈") < page.indexOf("<h1"));
});
