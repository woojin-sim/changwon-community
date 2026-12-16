import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadModule(path) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (name) => assert.fail(`Unexpected dependency: ${name}`) }, { filename: path });
  return exports;
}

const sql = read("scripts/sql/step51-profile.sql").replace(/\r\n/g, "\n");
const partA = sql.slice(sql.indexOf("-- Part A."), sql.indexOf("-- Part B."));
const profile = loadModule("src/lib/profile.ts");
const REGIONS = ["서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"];

function srcFiles(dir = "src") {
  return readdirSync(fileURLToPath(new URL(`${dir}/`, root)), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return srcFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("sql: Part 0/A/B/C structure, single transaction, rollback commented", () => {
  for (const part of ["Part 0.", "Part A.", "Part B.", "Part C."]) assert.ok(sql.includes(part), part);
  assert.equal((partA.match(/^begin;/gm) ?? []).length, 1);
  assert.equal((partA.match(/^commit;/gm) ?? []).length, 1);
  const partC = sql.slice(sql.indexOf("-- Part C."));
  assert.ok(/^-- drop table if exists public\.profile_regions;/m.test(partC));
  assert.ok(!/^\s*(drop|truncate)\b/im.test(partA.replace(/--.*$/gm, "")));
  assert.ok(!/\b(alter table public\.profiles|update public\.profiles|drop policy|create policy)\b/i.test(partA.replace(/--.*$/gm, "")),
    "profiles table, its policies and data are not modified");
  assert.ok(!/anon_private|get_public_profiles/.test(partA.replace(/--.*$/gm, "")), "anonymous schema and existing profile RPC untouched");
});

test("sql: private tables use RLS with no policy and no client privileges", () => {
  for (const table of ["profile_regions", "profile_nickname_state"]) {
    assert.match(partA, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(partA, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated;`));
  }
  assert.ok(!/create policy|grant (select|insert|update|delete|all) on/i.test(partA));
  assert.match(partA, /is_public\s+boolean not null default false/);
  assert.match(partA, /user_id\s+uuid primary key references public\.profiles \(id\) on delete cascade/);
});

test("sql: region check list equals the 17 city/province names used by the client", () => {
  const listed = [...partA.match(/check \(region in \(([^)]*)\)\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(listed, REGIONS);
  assert.deepEqual(plain(profile.PROFILE_REGIONS), REGIONS);
  assert.ok(profile.isProfileRegion("서울") && !profile.isProfileRegion("서울시") && !profile.isProfileRegion(null));
});

test("sql: every function pins search_path and checks auth.uid(); only the 4 RPCs reach authenticated", () => {
  const functions = [...partA.matchAll(/create function public\.(\w+)\([\s\S]*?\n\$f\$;/g)];
  assert.equal(functions.length, 5);
  for (const [body, name] of functions) {
    assert.match(body, /security definer\nset search_path = ''/, name);
    assert.match(body, /auth\.uid\(\)/, name);
  }
  for (const rpc of ["profile_nickname_status()", "profile_region_get_mine()", "profile_region_set(text, boolean)", "profile_region_get_public(uuid)"]) {
    assert.ok(partA.includes(`grant execute on function public.${rpc} to authenticated;`), rpc);
    assert.ok(partA.includes(`revoke all on function public.${rpc} from public, anon, authenticated;`), rpc);
  }
  assert.ok(!partA.includes("grant execute on function public.profiles_nickname_guard"));
  assert.match(partA, /revoke all on function public\.profiles_nickname_guard\(\) from public, anon, authenticated;/);
});

test("sql: public region RPC needs approved caller, approved target, is_public and a single id", () => {
  const body = partA.slice(partA.indexOf("create function public.profile_region_get_public"));
  assert.match(body, /p_user_id uuid/);
  assert.ok(!/uuid\[\]/.test(body.slice(0, body.indexOf("$f$;"))), "no bulk lookup");
  assert.match(body, /pr\.id = v_uid and pr\.verification_status = 'approved'/);
  assert.match(body, /p_user_id = v_uid then\s+return;/);
  assert.match(body, /pr\.verification_status = 'approved'[\s\S]*r\.user_id = p_user_id and r\.is_public/);
  assert.match(body, /returns table \(region text\)/);
});

test("sql: nickname policy — case-insensitive unique index, 60 days, atomic trigger, first set exempt", () => {
  assert.match(partA, /create unique index profiles_nickname_lower_key on public\.profiles \(lower\(nickname\)\)/);
  assert.match(partA, /create trigger profiles_nickname_guard\s+before update of nickname on public\.profiles\s+for each row\s+when \(old\.nickname is distinct from new\.nickname\)/);
  assert.match(partA, /make_interval\(hours => 1440\)/);
  assert.equal((partA.match(/make_interval\(hours => 1440\)/g) ?? []).length, 2);
  assert.match(partA, /if old\.nickname is null or btrim\(old\.nickname\) = ''/);
  assert.match(partA, /from public\.profile_nickname_state s where s\.user_id = old\.id for update/);
  assert.match(partA, /case-insensitive duplicate nicknames exist/);
  assert.ok(!/nickname_history|old_nickname|previous_nickname/i.test(partA.replace(/--.*$/gm, "")), "no nickname history is stored");
});

test("sql: nickname rules also apply to profile INSERT; unset (NULL/empty) stays allowed; first set is not rate-limited", () => {
  assert.match(partA, /create trigger profiles_nickname_insert_guard\s+before insert on public\.profiles\s+for each row\s+when \(new\.nickname is not null\)\s+execute function public\.profiles_nickname_guard\(\)/);
  const fn = partA.slice(partA.indexOf("create function public.profiles_nickname_guard"), partA.indexOf("revoke all on function public.profiles_nickname_guard"));
  assert.match(fn, /if tg_op = 'INSERT' then\s+if new\.nickname is not null and new\.nickname <> ''\s+and \(new\.nickname <> btrim\(new\.nickname\) or char_length\(new\.nickname\) not between 2 and 15\) then\s+raise exception 'nickname_invalid'[\s\S]*?return new;\s+end if;\s+if v_uid is null then/);
  assert.ok(fn.indexOf("tg_op = 'INSERT'") < fn.indexOf("v_uid is null"), "INSERT rules apply even when auth.uid() is NULL");
  const insertBranch = fn.slice(fn.indexOf("tg_op = 'INSERT'"), fn.indexOf("if v_uid is null then"));
  assert.ok(!/profile_nickname_state/.test(insertBranch), "first set records no cooldown");
  assert.match(partA, /p\.prosrc ~\* 'insert\\s\+into\\s\+\("\?public"\?\\\.\)\?"\?profiles"\?' and p\.prosrc ~\* 'nickname'[\s\S]*?raise exception 'step51 abort: a function inserts profiles with nickname/);
  assert.match(sql, /-- 0-9\. 신규 프로필 INSERT 경로/);
  assert.match(sql, /-- drop trigger if exists profiles_nickname_insert_guard on public\.profiles;/);
  assert.match(sql, /secure_rpcs=4, trigger_count=2/);
  assert.ok(!/signUp\([\s\S]{0,200}nickname/.test(read("src/app/auth/page.tsx")), "sign-up sends no nickname");
});

test("client: region is read only through profile RPCs and only on the other member's profile page", () => {
  const offenders = srcFiles().filter((path) => path !== "src/lib/profile.ts" && /profile_regions|profile_region_|PROFILE_RPC|fetchPublicRegion|fetchMyRegion/.test(read(path)));
  assert.deepEqual(offenders.sort(), ["src/app/profile-setup/page.tsx", "src/app/profile/[id]/ProfileClient.tsx"]);
  assert.ok(!srcFiles().some((path) => /\.from\(["']profile_(regions|nickname_state)["']\)/.test(read(path))));

  const client = read("src/app/profile/[id]/ProfileClient.tsx");
  assert.match(client, /auth\.user\.id !== profileId \? await fetchPublicRegion\(supabase, profileId\) : null/);
  assert.match(client, /\{myId !== profileId && region \? ` · \$\{region\}` : ""\}/);
  assert.ok(!/비공개/.test(client.replace(/\/\/.*$/gm, "")), "no 'private' wording for hidden regions");
  assert.match(client, /<ActivityList[\s\S]*?kind="comments"/);
  assert.match(client, /작성한 공개 게시글/);
  assert.match(client, /작성한 공개 댓글/);

  const setup = read("src/app/profile-setup/page.tsx");
  assert.match(setup, /fetchNicknameStatus/);
  assert.match(setup, /formatKoreanDate\(nicknameStatus\.nextChangeAt\)/);
  assert.match(setup, /saveMyRegion/);
  assert.match(setup, /describeNicknameError\(error\)/);
});

test("client: surfaces other than the profile pages never mention region, and anonymous code stays separate", () => {
  const anonymous = srcFiles().filter((path) => /anon/i.test(path));
  for (const path of anonymous) assert.ok(!/profile_region|nickname_state|fetchPublicRegion/.test(read(path)), path);
  for (const path of ["src/lib/directMessages.ts", "src/app/feed/page.tsx", "src/components/IntegratedFeed.tsx", "src/app/feed/following/page.tsx", "src/lib/myActivity.ts",
    "src/app/profile/[id]/connections/ConnectionsClient.tsx"]) {
    assert.ok(!/region|지역/.test(read(path)), path);
  }
  for (const file of readdirSync(fileURLToPath(new URL("scripts/sql/", root))).filter((name) => /^step(4[1-9]|50)/.test(name))) {
    assert.ok(!/profile_regions|profile_region_/.test(read(`scripts/sql/${file}`)), file);
  }
});

test("client: profile edit keeps the profiles update path and maps nickname errors", () => {
  const setup = read("src/app/profile-setup/page.tsx");
  assert.match(setup, /\.from\("profiles"\)\s+\.update\(\{\s+nickname: cleanNickname,\s+school_level: schoolLevel,\s+subject: cleanSubject,/);
  assert.equal(profile.describeNicknameError({ code: "23505", message: "dup" }), "이미 사용 중인 닉네임입니다.");
  assert.match(profile.describeNicknameError({ code: "22023", message: "nickname_change_too_soon" }), /60일/);
  assert.match(profile.describeNicknameError({ code: "22023", message: "nickname_invalid" }), /2~15자/);
  assert.equal(profile.describeNicknameError({ code: "XX", message: "other" }), null);
  assert.equal(profile.describeNicknameError(null), null);
});

test("lib: RPC wrappers send only the target id, tolerate failures and clear the public flag when no region", async () => {
  const calls = [];
  const rpc = (result) => ({ rpc: async (name, args) => { calls.push({ name, args }); return result; } });

  assert.equal(await profile.fetchPublicRegion(rpc({ data: [{ region: "서울" }], error: null }), "u1"), "서울");
  assert.deepEqual(plain(calls.at(-1)), { name: "profile_region_get_public", args: { p_user_id: "u1" } });
  assert.equal(await profile.fetchPublicRegion(rpc({ data: [], error: null }), "u1"), null);
  assert.equal(await profile.fetchPublicRegion(rpc({ data: null, error: { message: "x" } }), "u1"), null);
  assert.equal(await profile.fetchPublicRegion(rpc({ data: [{ region: "서울시" }], error: null }), "u1"), null);

  assert.deepEqual(plain(await profile.fetchNicknameStatus(rpc({ data: [{ can_change: false, next_change_at: "2030-01-01T00:00:00Z" }], error: null }))),
    { canChange: false, nextChangeAt: "2030-01-01T00:00:00Z" });
  assert.equal(await profile.fetchNicknameStatus(rpc({ data: null, error: { message: "missing function" } })), null);
  assert.deepEqual(plain(await profile.fetchMyRegion(rpc({ data: [{ region: null, is_public: true }], error: null }))), { region: null, isPublic: true });

  await profile.saveMyRegion(rpc({ error: null }), null, true);
  assert.deepEqual(plain(calls.at(-1)), { name: "profile_region_set", args: { p_region: null, p_is_public: false } });
  await profile.saveMyRegion(rpc({ error: null }), "부산", true);
  assert.deepEqual(plain(calls.at(-1)), { name: "profile_region_set", args: { p_region: "부산", p_is_public: true } });
  await assert.rejects(profile.saveMyRegion(rpc({ error: { message: "fail" } }), "부산", false));
});
