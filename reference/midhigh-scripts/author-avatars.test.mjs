import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8").replace(/\r\n/g, "\n");

function loadModule(path, dependencies = {}, globals = {}) {
  const compiled = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(
    compiled,
    {
      exports,
      setTimeout,
      Date,
      require(name) {
        assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
        return dependencies[name];
      },
      ...globals,
    },
    { filename: path }
  );
  return exports;
}

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";

test("authorAvatars: one batched version request per render burst, one image fetch per member with a photo, no duplicates", async () => {
  const versionCalls = [];
  const imageCalls = [];
  const lib = loadModule("src/lib/authorAvatars.ts", {
    "@/lib/supabase/client": { createClient: () => ({}) },
    "@/lib/profileExtras": {
      fetchAvatarVersions: async (_supabase, ids) => {
        versionCalls.push([...ids]);
        return { [U1]: "a".repeat(32) };
      },
      fetchAvatarObjectUrl: async (_supabase, id, version) => {
        imageCalls.push([id, version]);
        return `blob:${id}`;
      },
    },
  });

  const results = await Promise.all([
    lib.getAuthorAvatarUrl(U1),
    lib.getAuthorAvatarUrl(U2),
    lib.getAuthorAvatarUrl(U1),
    lib.getAuthorAvatarUrl(U3),
  ]);
  assert.deepEqual([...results], [`blob:${U1}`, null, `blob:${U1}`, null]);
  assert.equal(versionCalls.length, 1);
  assert.deepEqual([...versionCalls[0]].sort(), [U1, U2, U3]);
  assert.equal(imageCalls.length, 1);

  // 캐시 구간에서는 다시 요청하지 않고, 무효화하면 최신 상태를 다시 확인한다.
  assert.equal(await lib.getAuthorAvatarUrl(U1), `blob:${U1}`);
  assert.equal(versionCalls.length, 1);
  lib.invalidateAuthorAvatar();
  await lib.getAuthorAvatarUrl(U2);
  assert.equal(versionCalls.length, 2);
});

test("authorAvatars: a failed version request falls back to null (default avatar) without throwing", async () => {
  const lib = loadModule("src/lib/authorAvatars.ts", {
    "@/lib/supabase/client": { createClient: () => ({}) },
    "@/lib/profileExtras": {
      fetchAvatarVersions: async () => null,
      fetchAvatarObjectUrl: async () => assert.fail("no image request without versions"),
    },
  });
  assert.equal(await lib.getAuthorAvatarUrl(U1), null);
});

test("route: batch lookup returns only versions for approved callers, capped, never paths or URLs", () => {
  const route = read("src/app/api/profile-avatar/route.ts");
  assert.match(route, /searchParams\.get\("users"\)/);
  assert.match(route, /MAX_VERSION_BATCH = 50/);
  const batch = route.slice(route.indexOf("async function avatarVersions"), route.indexOf("export async function GET"));
  assert.match(batch, /UUID_RE\.test/);
  assert.match(batch, /profile_avatar_get_path/);
  assert.match(batch, /isAvatarPathOf\(data, id\)/);
  assert.match(batch, /rpcFailure\(failed\.error\)/);
  assert.match(batch, /"Cache-Control": "private, no-store"/);
  assert.match(batch, /Vary: "Authorization"/);
  assert.doesNotMatch(batch, /createStorageAdminClient|\.download\(|signedUrl|getPublicUrl|avatars\[id\] = (path|data)/);
  // 개별 사진 조회는 여전히 인증 + 승인 검증 + private 캐시이다.
  assert.match(route, /"Cache-Control": "private, max-age=300"/);
  assert.match(route, /Vary: "Authorization"/);
});

test("authorAvatars: public lists use the shared avatar and link to /profile/[id]; the bucket stays private", () => {
  const sql = read("scripts/sql/step51-2-profile-extras.sql");
  assert.doesNotMatch(sql, /public\s*=\s*true|set public/i);

  const board = read("src/components/BoardPage.tsx");
  assert.equal(board.match(/<AuthorChip /g)?.length, 3);
  for (const id of ["selectedPost.author_id", "comment.author_id", "post.author_id"]) {
    assert.match(board, new RegExp("href=\\{`/profile/\\$\\{" + id.replace(".", "\\.") + "\\}`\\}"));
  }

  const feed = read("src/components/IntegratedFeed.tsx");
  assert.match(feed, /<AuthorAvatar userId=\{post\.author_id\}/);
  const activity = read("src/components/ActivityList.tsx");
  assert.match(activity, /item\.authorId && state\.names\[item\.authorId\]/);
  assert.match(activity, /<AuthorAvatar userId=\{item\.authorId\}/);

  // 사진 링크는 닉네임 링크와 중복되므로 키보드 순서·보조기기에서는 제외하고, 링크 안에 링크·버튼을 넣지 않는다.
  for (const source of [feed]) {
    assert.match(source, /tabIndex=\{-1\}\s+aria-hidden="true"/);
  }
  const avatarSource = read("src/components/AuthorAvatar.tsx");
  assert.doesNotMatch(avatarSource, /<Link|<button|<a\b|dangerouslySetInnerHTML/);
  assert.match(avatarSource, /onError/);
  assert.match(avatarSource, /<DefaultAvatar \/>/);
  // 게시글·댓글 쪽에는 사진 경로를 저장하거나 선택하는 코드가 없다.
  for (const source of [board, feed, activity]) {
    assert.doesNotMatch(source, /avatar_path|avatar_url|profile-avatars/);
  }
});

test("anonymous: anonymous screens never import the avatar, member links or public profile data", () => {
  const files = [
    "src/components/AnonymousBoardPage.tsx",
    "src/components/AnonymousActivityPage.tsx",
    "src/app/board/anonymous/page.tsx",
  ];
  for (const path of files) {
    let source = "";
    try {
      source = read(path);
    } catch {
      continue;
    }
    assert.doesNotMatch(source, /AuthorAvatar|AuthorChip|authorAvatars|ProfileAvatar|profileExtras|profile-avatar|avatar_path|\/profile\/|get_public_profiles/, path);
  }
  for (const path of ["src/components/AuthorAvatar.tsx", "src/components/AuthorChip.tsx", "src/lib/authorAvatars.ts"]) {
    assert.doesNotMatch(read(path), /anonymous|anon_private|익명/i, path);
  }
});

test("layout: every shell page shares the 1560px three-column frame without its own narrow wrapper", () => {
  const shell = read("src/components/SiteShell.tsx");
  const plain = shell.slice(shell.indexOf("// 게시판"));
  assert.match(plain, /max-w-\[1560px\]/);
  assert.match(plain, /<SiteSidebar \/>/);
  assert.match(plain, /xl:w-\[18%\] xl:max-w-60 xl:min-w-48/);
  assert.match(read("src/components/SiteSidebar.tsx"), /md:mr-6 md:shrink-0 md:border-b-0/);

  for (const dir of ["feed", "board", "profile", "messages", "my-activity", "notifications"]) {
    assert.match(read(`src/app/${dir}/layout.tsx`), /<SiteShell>\{children\}<\/SiteShell>/, dir);
  }
  const pages = [
    "src/components/BoardPage.tsx",
    "src/components/AnonymousBoardPage.tsx",
    "src/components/AnonymousActivityPage.tsx",
    "src/components/IntegratedFeed.tsx",
    "src/components/NotificationsPage.tsx",
    "src/components/OneLinePage.tsx",
    "src/components/MessagesFrame.tsx",
    "src/components/MyActivityPage.tsx",
    "src/app/feed/following/page.tsx",
    "src/app/profile/[id]/ProfileClient.tsx",
    "src/app/profile/[id]/page.tsx",
    "src/app/profile/[id]/connections/page.tsx",
    "src/app/profile/[id]/connections/ConnectionsClient.tsx",
  ];
  for (const path of pages) {
    const source = read(path);
    assert.doesNotMatch(source, /mx-auto max-w-(2xl|3xl|4xl|5xl)|mx-auto w-full max-w-/, path);
    assert.doesNotMatch(source, /"min-h-screen bg-gray-50 px-4 py-\d+"/, path);
  }
});
