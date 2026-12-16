import assert from "node:assert/strict";
import { File } from "node:buffer";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { classifyRejection, isPublicKey } from "./verify-post-attachment-access.mjs";

// Run from the project root: node --test .\scripts\attachment-regression.test.mjs
// Supabase is never contacted. HTTP checks require MIDHIGH_TEST_LOCAL_ORIGIN
// pointing to a temporary local production server, e.g. http://127.0.0.1:43185.

const ROOT = new URL("../", import.meta.url);
const MIB = 1024 * 1024;
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const POST = "33333333-3333-4333-8333-333333333333";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlS8AAAAASUVORK5CYII=",
  "base64",
);

// Execute the real handler with an allowlisted dependency set and synthetic env.
// Neither actual Supabase clients nor host environment variables enter the VM.
function loadModule(relativePath, dependencies, env = {}, privateExports = []) {
  const filename = fileURLToPath(new URL(relativePath, ROOT));
  const source = readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  const expose = privateExports.map((name) => {
    assert.match(name, /^[a-zA-Z_$][\w$]*$/);
    return `exports.${name} = ${name};`;
  }).join("\n");
  vm.runInNewContext(`${compiled}\n${expose}`, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    process: { env },
    Request,
    Response,
    Blob,
    File,
    Uint8Array,
    ArrayBuffer,
  }, { filename });
  return exports;
}

function uploadHarness(options = {}) {
  const calls = { clients: 0, reservations: [], uploads: [], admins: 0 };
  const query = {
    select() { return query; },
    eq() { return query; },
    async maybeSingle() {
      return {
        data: options.missingPost ? null : {
          id: POST,
          author_id: options.author ?? USER,
          board_type: options.board ?? "free",
        },
        error: options.postError ?? null,
      };
    },
  };
  const client = {
    auth: {
      async getClaims() {
        return {
          data: { claims: { sub: options.subject ?? USER } },
          error: options.authError ?? null,
        };
      },
    },
    from(name) {
      assert.equal(name, "posts");
      return query;
    },
    async rpc(name, params) {
      if (name === "midhigh_is_approved_peer") {
        return { data: "approved" in options ? options.approved : true, error: options.approvalError ?? null };
      }
      assert.equal(name, "reserve_post_attachment");
      calls.reservations.push(params);
      return {
        data: options.reserved ?? [{ object_path: `${USER}/${POST}/fixture.png` }],
        error: options.reservationError ?? null,
      };
    },
  };
  const route = loadModule("src/app/api/post-attachments/upload/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@supabase/supabase-js": {
      createClient() {
        calls.clients += 1;
        return client;
      },
    },
    "@/lib/supabase/storage-admin": {
      createStorageAdminClient() {
        calls.admins += 1;
        return {
          storage: {
            from(name) {
              assert.equal(name, "post-attachments");
              return {
                async upload(...args) {
                  calls.uploads.push(args);
                  return { error: options.uploadError ?? null };
                },
              };
            },
          },
        };
      },
    },
  }, {
    NEXT_PUBLIC_SUPABASE_URL: "https://local-test.invalid",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic-public-key",
  });
  return { route, calls };
}

function request(file = new File([PNG], "fixture.png", { type: "image/png" }), headers = {}) {
  const form = new FormData();
  form.set("postId", POST);
  form.set("file", file);
  return new Request("http://localhost/api/post-attachments/upload", {
    method: "POST",
    headers: { Authorization: "Bearer synthetic-test-token", ...headers },
    body: form,
  });
}

async function checkResponse(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.ok, status === 200);
  if (status !== 200) assert.equal(typeof body.message, "string");
  return body;
}

test("Normal PNG: real handler reserves and stores bytes with original metadata (mock Storage)", async () => {
  const { route, calls } = uploadHarness();
  const body = await checkResponse(await route.POST(request()), 200);
  assert.equal(body.size, PNG.length);
  assert.equal(body.originalName, "fixture.png");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.reservations[0])), {
    p_post_id: POST, p_file_size: PNG.length, p_extension: "png",
  });
  assert.equal(calls.uploads.length, 1);
  assert.equal(calls.uploads[0][2].upsert, false);
  assert.equal(calls.uploads[0][2].metadata.originalName, "fixture.png");
  assert.deepEqual(Buffer.from(await calls.uploads[0][1].arrayBuffer()), PNG);
});

test("Forbidden extension and disguised PNG fail before reservations", async () => {
  for (const file of [
    new File([PNG], "fixture.exe"),
    new File(["not an image"], "fixture.png", { type: "image/png" }),
    new File([PNG], "fixture.pdf", { type: "application/pdf" }),
  ]) {
    const { route, calls } = uploadHarness();
    await checkResponse(await route.POST(request(file)), 400);
    assert.equal(calls.clients, 0);
    assert.equal(calls.reservations.length, 0);
    assert.equal(calls.admins, 0);
  }
});

test("File size: exactly 20MiB accepted, 20MiB + 1 byte rejected", async () => {
  for (const size of [20 * MIB, 20 * MIB + 1]) {
    const { route, calls } = uploadHarness();
    const data = new Uint8Array(size);
    data.set(PNG);
    await checkResponse(
      await route.POST(request(new File([data], "fixture.png"))),
      size === 20 * MIB ? 200 : 400,
    );
    assert.equal(calls.reservations.length, size === 20 * MIB ? 1 : 0);
  }
});

test("Request size: declared 21MiB + 1 rejected with HTTP 413", async () => {
  const { route, calls } = uploadHarness();
  await checkResponse(await route.POST(request(undefined, {
    "Content-Length": String(21 * MIB + 1),
  })), 413);
  assert.equal(calls.clients, 0);
});

test("Request size: actual stream limit enforced even without or with false Content-Length", async () => {
  for (const declaredLength of [null, "1"]) {
    const { route, calls } = uploadHarness();
    const headers = {
      Authorization: "Bearer synthetic-test-token",
      "Content-Type": "multipart/form-data; boundary=fixture",
    };
    if (declaredLength !== null) headers["Content-Length"] = declaredLength;
    const req = new Request("http://localhost/api/post-attachments/upload", {
      method: "POST", headers, duplex: "half",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(21 * MIB));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      }),
    });
    await checkResponse(await route.POST(req), 413);
    assert.equal(calls.clients, 0);
  }
});

test("Request size: exactly 21MiB is parsed (malformed multipart is 400, not 413)", async () => {
  const { route } = uploadHarness();
  await checkResponse(await route.POST(new Request(
    "http://localhost/api/post-attachments/upload",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer synthetic-test-token",
        "Content-Type": "multipart/form-data; boundary=fixture",
        "Content-Length": String(21 * MIB),
      },
      body: new Uint8Array(21 * MIB),
    },
  )), 400);
});

test("Unauthenticated and invalid-token requests cannot reserve or upload", async () => {
  const unauth = uploadHarness();
  const req = request();
  req.headers.delete("Authorization");
  await checkResponse(await unauth.route.POST(req), 401);
  assert.equal(unauth.calls.clients, 0);
  const invalid = uploadHarness({ authError: { message: "synthetic auth failure" } });
  await checkResponse(await invalid.route.POST(request()), 401);
  assert.equal(invalid.calls.reservations.length, 0);
  assert.equal(invalid.calls.admins, 0);
});

test("Foreign, missing and non-free posts cannot upload", async () => {
  for (const options of [{ author: OTHER }, { missingPost: true }, { board: "private" }]) {
    const { route, calls } = uploadHarness(options);
    await checkResponse(await route.POST(request()), 403);
    assert.equal(calls.reservations.length, 0);
    assert.equal(calls.admins, 0);
  }
});

test("Unapproved or unverifiable approval cannot reserve or upload (STEP 53-3)", async () => {
  for (const [options, status] of [
    [{ approved: false }, 403],
    [{ approved: null }, 403],
    [{ approvalError: { message: "synthetic rpc failure" } }, 500],
  ]) {
    const { route, calls } = uploadHarness(options);
    await checkResponse(await route.POST(request()), status);
    assert.equal(calls.reservations.length, 0);
    assert.equal(calls.uploads.length, 0);
    assert.equal(calls.admins, 0);
  }
});

test("Count and total-byte RPC rejection propagates as 409 (does not verify DB limits)", async () => {
  for (const message of ["count limit", "total byte limit"]) {
    const { route, calls } = uploadHarness({ reservationError: { message } });
    await checkResponse(await route.POST(request()), 409);
    assert.equal(calls.reservations.length, 1);
    assert.equal(calls.admins, 0);
  }
});

test("Existing client selection validation: 10 files / 100MiB boundaries (not DB enforcement)", () => {
  const { validateFileSelection } = loadModule("src/components/BoardPage.tsx", {
    react: {},
    "next/link": {},
    "next/dynamic": { default: () => null },
    "@/components/RichContentView": {},
    "@/components/PollPanel": {},
    "@/components/PollCreateFields": {},
    "@/components/StoredImage": {},
    "@/components/ReportMenu": {},
    "@/lib/richDraft": {},
    "@/lib/richContent": {},
    "@/lib/richImages": {},
    "@/lib/commentImages": {},
    "@/lib/polls": {},
    "react/jsx-runtime": {},
    "@/lib/supabase/client": {},
    "@/components/PostLikeButton": {},
    "@/components/FollowButton": {},
    "@/components/Pagination": {},
    "@/components/AdSlot": {},
    "@/components/GlobalNotices": {},
    "@/lib/ads": {},
    "@/components/AuthorChip": {},
    "@/components/FreeBoardCategoryFields": {},
    "@/components/FreeBoardCategoryTabs": {},
    "@/components/QuestionTopicFields": {},
    "@/components/QuestionSubjectFilter": {},
    "@/components/QuestionTopicTabs": {},
    "@/lib/questionTopics": {},
    "@/lib/freeBoardCategories": {},
    "@/lib/pagination": {},
    "@/lib/usePageParam": {},
    "@/lib/boardConfig": {},
  }, {}, ["validateFileSelection"]);
  const tinyFiles = Array.from({ length: 10 }, () => ({ name: "fixture.png", size: 1 }));
  assert.doesNotThrow(() => validateFileSelection(tinyFiles));
  assert.throws(() => validateFileSelection([...tinyFiles, tinyFiles[0]]));
  const fullFiles = Array.from({ length: 5 }, () => ({ name: "fixture.png", size: 20 * MIB }));
  assert.doesNotThrow(() => validateFileSelection(fullFiles));
  assert.throws(() => validateFileSelection([...fullFiles, tinyFiles[0]]));
  assert.doesNotThrow(() => validateFileSelection([fullFiles[0]], fullFiles.slice(1)));
  assert.throws(() => validateFileSelection([fullFiles[0], tinyFiles[0]], fullFiles.slice(1)));
});

test("Reservation path mismatch cannot reach privileged Storage", async () => {
  const { route, calls } = uploadHarness({
    reserved: [{ object_path: `${OTHER}/${POST}/fixture.png` }],
  });
  await checkResponse(await route.POST(request()), 500);
  assert.equal(calls.admins, 0);
});

test("Storage failure is reported as 502, not upload success (DB expiration not simulated)", async () => {
  const { route, calls } = uploadHarness({ uploadError: { message: "synthetic failure" } });
  await checkResponse(await route.POST(request()), 502);
  assert.equal(calls.reservations.length, 1);
  assert.equal(calls.uploads.length, 1);
});

test("Only one multipart file accepted; malformed Content-Length rejected", async () => {
  const multi = uploadHarness();
  const form = new FormData();
  form.set("postId", POST);
  form.append("file", new File([PNG], "first.png"));
  form.append("file", new File([PNG], "second.png"));
  await checkResponse(await multi.route.POST(new Request("http://localhost/upload", {
    method: "POST", headers: { Authorization: "Bearer synthetic-test-token" }, body: form,
  })), 400);
  assert.equal(multi.calls.reservations.length, 0);
  const malformed = uploadHarness();
  await checkResponse(await malformed.route.POST(request(undefined, {
    "Content-Length": "-1",
  })), 400);
});

test("Access test cannot treat transport/server errors as successful access denial", () => {
  assert.equal(classifyRejection({ error: { status: 403 } }), "PASS");
  assert.equal(classifyRejection({ error: { statusCode: "404" } }, true), "PASS");
  assert.equal(classifyRejection({ error: { status: 500 } }), "NOT RUN");
  assert.equal(classifyRejection({ error: { message: "network failure" } }), "NOT RUN");
  assert.equal(classifyRejection({ data: { signedUrl: "fixture" }, error: null }), "FAIL");
  assert.equal(classifyRejection({ data: null, error: null }), "NOT RUN");
  assert.equal(classifyRejection({ error: { status: 400, message: "Object not found" } }, true), "PASS");
});

test("Access test refuses service-role/secret keys", () => {
  assert.equal(isPublicKey("sb_secret_fixture"), false);
  assert.equal(isPublicKey("sb_publishable_fixture"), true);
  const jwt = (role) => `header.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature`;
  assert.equal(isPublicKey(jwt("service_role")), false);
  assert.equal(isPublicKey(jwt("anon")), true);
  assert.equal(isPublicKey("invalid"), false);
});

test("Existing UI signed URL lifetimes remain 3600s preview and 120s download (source contract)", () => {
  const filename = fileURLToPath(new URL("src/components/BoardPage.tsx", ROOT));
  const source = ts.createSourceFile(filename, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const expiries = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createSignedUrl") {
      expiries.push(Number(node.arguments[1]?.getText(source)));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.deepEqual(expiries.sort((a, b) => a - b), [120, 3600]);
});

const testRoutes = [
  "attachment-validation-test", "comment-security-test", "post-upload-test",
  "security-test", "storage-delete-test", "storage-security-test", "test-connection",
  "post-upload-security-test", "reservation-concurrency-test",
];

for (const route of testRoutes) {
  test(`${route}: production layout denies, development layout preserves children`, () => {
    const notFoundError = new Error("not found");
    const dependencies = {
      "next/navigation": { notFound() { throw notFoundError; } },
      "react/jsx-runtime": { Fragment: "fragment", jsx: (_type, props) => props.children },
    };
    const path = `src/app/${route}/layout.tsx`;
    const production = loadModule(path, dependencies, { NODE_ENV: "production" });
    assert.throws(() => production.default({ children: "fixture" }), (error) => error === notFoundError);
    const development = loadModule(path, dependencies, { NODE_ENV: "development" });
    assert.equal(development.default({ children: "fixture" }), "fixture");
  });
}

test("Admin diagnostic route blocks production before creating an admin client", async () => {
  const route = loadModule("src/app/api/post-attachments/admin-diagnostic/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/supabase/storage-admin": {
      createStorageAdminClient() { assert.fail("Production must not create an admin client"); },
    },
  }, { NODE_ENV: "production" });
  const response = await route.GET({ nextUrl: { hostname: "localhost" } });
  assert.equal(response.status, 404);
});

test("Production HTTP gates and anonymous upload (local server only)", {
  skip: !process.env.MIDHIGH_TEST_LOCAL_ORIGIN
    ? "NOT RUN: MIDHIGH_TEST_LOCAL_ORIGIN and a running local production server are required"
    : false,
}, async () => {
  const origin = new URL(process.env.MIDHIGH_TEST_LOCAL_ORIGIN);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname));
  assert.ok(["http:", "https:"].includes(origin.protocol));
  assert.equal(origin.username, "");
  assert.equal(origin.password, "");
  for (const path of [...testRoutes, "api/post-attachments/admin-diagnostic"]) {
    const response = await fetch(new URL(`/${path}`, origin), {
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
    await response.body?.cancel();
    assert.equal(response.status, 404, `/${path} must be inaccessible in production`);
  }
  const board = await fetch(new URL("/board/free", origin), {
    signal: AbortSignal.timeout(10_000), redirect: "manual",
  });
  await board.body?.cancel();
  assert.equal(board.status, 200);
  const upload = await fetch(new URL("/api/post-attachments/upload", origin), {
    method: "POST", signal: AbortSignal.timeout(10_000), redirect: "manual",
  });
  await upload.body?.cancel();
  assert.equal(upload.status, 401);
});
