// STEP 37 live verification for /board/free categories, search, pagination and RLS.
//
// Writes only [STEP37-TEST] posts owned by dedicated test account A and deletes them at the end.
// It never reads or uses SUPABASE_SECRET_KEY / service_role and refuses to run without approval.
//
// Required environment (never committed, never printed):
//   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
//   MIDHIGH_TEST_USER_A_EMAIL / _PASSWORD, MIDHIGH_TEST_USER_B_EMAIL / _PASSWORD
//   MIDHIGH_LIVE_WRITE_APPROVED=STEP37-TEST-POSTS-ONLY
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createClient } from "@supabase/supabase-js";
import ts from "typescript";

delete process.env.SUPABASE_SECRET_KEY;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const APPROVAL = "STEP37-TEST-POSTS-ONLY";
const PREFIX = "[STEP37-TEST]";
const PAGE_SIZE = 10;
const COLUMNS = "id, author_id, board_type, title, content, created_at, category, subcategory";
const results = [];

function report(name, ok, detail = "") {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
}

function loadCategories() {
  const path = fileURLToPath(new URL("../src/lib/freeBoardCategories.ts", import.meta.url));
  const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, URLSearchParams }, { filename: path });
  return exports;
}

function isServiceKey(key) {
  if (key.startsWith("sb_secret_")) return true;
  try {
    const payload = JSON.parse(Buffer.from(key.split(".")[1] ?? "", "base64url").toString());
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

function makeClient(url, key) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function main() {
  const names = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "MIDHIGH_TEST_USER_A_EMAIL",
    "MIDHIGH_TEST_USER_A_PASSWORD",
    "MIDHIGH_TEST_USER_B_EMAIL",
    "MIDHIGH_TEST_USER_B_PASSWORD",
  ];
  if (process.env.MIDHIGH_LIVE_WRITE_APPROVED !== APPROVAL) {
    console.log("BLOCKED 실제 DB 쓰기 승인 값(MIDHIGH_LIVE_WRITE_APPROVED)이 없어 아무 요청도 보내지 않았습니다.");
    return 2;
  }
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.log(`BLOCKED 누락된 환경변수: ${missing.join(", ")}`);
    return 2;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (isServiceKey(key)) {
    console.log("BLOCKED 서비스 역할/비밀 키는 권한 검증에 사용할 수 없습니다.");
    return 2;
  }

  const c = loadCategories();
  const clientA = makeClient(url, key);
  const clientB = makeClient(url, key);
  const anon = makeClient(url, key);
  const loginA = await clientA.auth.signInWithPassword({
    email: process.env.MIDHIGH_TEST_USER_A_EMAIL,
    password: process.env.MIDHIGH_TEST_USER_A_PASSWORD,
  });
  const loginB = await clientB.auth.signInWithPassword({
    email: process.env.MIDHIGH_TEST_USER_B_EMAIL,
    password: process.env.MIDHIGH_TEST_USER_B_PASSWORD,
  });
  if (loginA.error || loginB.error || !loginA.data.user || !loginB.data.user) {
    console.log(`BLOCKED 시험 계정 로그인 실패 (A:${loginA.error ? "실패" : "성공"}, B:${loginB.error ? "실패" : "성공"})`);
    return 2;
  }
  const idA = loginA.data.user.id;
  const idB = loginB.data.user.id;
  report("시험 계정 A/B가 서로 다른 일반 회원 세션", idA !== idB);
  if (idA === idB) return 1;

  const runId = randomBytes(6).toString("hex");
  const title = (label) => `${PREFIX} ${runId} ${label}`;
  const createdIds = [];

  const list = (client, { category = null, topic = null, term = runId, page = 1, head = false } = {}) => {
    let request = client.from("posts").select(COLUMNS, { count: "exact", head }).eq("board_type", "free");
    if (category !== null) request = request.eq("category", category);
    if (topic !== null) request = request.eq("subcategory", topic);
    if (term) request = request.or(c.buildFreeBoardSearchOr(term));
    const from = (page - 1) * PAGE_SIZE;
    return request
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
  };

  try {
    // 1. CHECK 제약: 잘못된 분류 조합은 거부되어야 한다.
    const invalid = [
      ["정보 공유 + 세부 분류 없음", { category: "information", subcategory: null }],
      ["정보 공유 + 알 수 없는 세부 분류", { category: "information", subcategory: "bogus" }],
      ["일상 이야기 + 세부 분류", { category: "daily", subcategory: "teaching" }],
      ["알 수 없는 1차 분류", { category: "bogus", subcategory: null }],
    ];
    for (const [label, columns] of invalid) {
      const { data, error } = await clientA
        .from("posts")
        .insert({ author_id: idA, board_type: "free", title: title(label), content: "x", ...columns })
        .select("id");
      if (data?.length) createdIds.push(...data.map((row) => row.id));
      report(`DB CHECK 거부: ${label}`, Boolean(error) && !data?.length, error ? `code ${error.code}` : "저장됨");
    }

    // 2. 유효한 분류 저장 (같은 INSERT 문은 created_at이 같을 수 있어 정렬 tie-breaker도 검증된다).
    const rows = [];
    const add = (label, classification, content = "step37 live test") => {
      const converted = c.toFreeBoardCategoryColumns(classification);
      if (converted.error !== null) throw new Error("헬퍼가 시험 분류를 거부했습니다.");
      rows.push({
        author_id: idA,
        board_type: "free",
        title: title(label),
        content,
        ...converted.value,
      });
    };
    for (let i = 1; i <= 11; i += 1) add(`info-teaching ${i}`, { category: "information", topic: "teaching" });
    add("info-assessment", { category: "information", topic: "assessment" });
    add("daily plain", { category: "daily", topic: null });
    add("daily special", { category: "daily", topic: null }, "literal 100%_ wild*card [x] \"quote\" (paren)");
    const inserted = await clientA.from("posts").insert(rows).select(COLUMNS);
    if (inserted.data) createdIds.push(...inserted.data.map((row) => row.id));
    report("분류가 포함된 시험 글 14건 저장", inserted.data?.length === 14, inserted.error ? `code ${inserted.error.code}` : "");
    if (inserted.data?.length !== 14) return 1;
    const stored = inserted.data;
    const storedShapeOk = stored.every((row) => row.board_type === "free")
      && stored.filter((row) => row.category === "information" && row.subcategory === "teaching").length === 11
      && stored.filter((row) => row.category === "information" && row.subcategory === "assessment").length === 1
      && stored.filter((row) => row.category === "daily" && row.subcategory === null).length === 2;
    report("저장된 category/subcategory 값 확인", storedShapeOk);

    // 3. 조회·필터·검색·페이지네이션 (앱과 같은 쿼리 구성).
    const all = await list(clientA);
    report("전체 + 검색 건수 14", all.count === 14 && all.data?.length === PAGE_SIZE, all.error ? `code ${all.error.code}` : `count ${all.count}`);
    const info = await list(clientA, { category: "information" });
    report("정보 공유 필터 건수 12", info.count === 12, info.error ? `code ${info.error.code}` : `count ${info.count}`);
    const teachingP1 = await list(clientA, { category: "information", topic: "teaching" });
    const teachingP2 = await list(clientA, { category: "information", topic: "teaching", page: 2 });
    const ids = [...(teachingP1.data ?? []), ...(teachingP2.data ?? [])].map((row) => row.id);
    report("수업 세부 필터 11건: 1페이지 10건 / 2페이지 1건", teachingP1.count === 11 && teachingP1.data?.length === 10 && teachingP2.data?.length === 1);
    report("페이지 간 중복·누락 없음", new Set(ids).size === 11);
    const sorted = (teachingP1.data ?? []).every((row, i, arr) => {
      const prev = arr[i - 1];
      return !prev || prev.created_at > row.created_at || (prev.created_at === row.created_at && prev.id > row.id);
    });
    report("created_at DESC, id DESC 정렬 유지", sorted);
    const beyond = await list(clientA, { category: "information", topic: "teaching", page: 3 });
    report("범위 밖 페이지는 빈 결과 또는 PGRST103", beyond.data?.length === 0 || beyond.error?.code === "PGRST103", beyond.error ? `code ${beyond.error.code}` : "빈 결과");
    const daily = await list(clientA, { category: "daily" });
    report("일상 이야기 필터 건수 2", daily.count === 2);
    const percent = await list(clientA, { term: "100%_" });
    report("LIKE 와일드카드(%, _)는 문자 그대로 검색", percent.count === 1 && percent.data?.[0]?.category === "daily");
    const star = await list(clientA, { term: "wild*card" });
    report("* 포함 검색은 문자 그대로 검색", star.count === 1);
    const combined = await list(clientA, { category: "daily", term: `${runId} daily special` });
    report("분류 + 검색 동시 적용", combined.count === 1);
    const none = await list(clientA, { term: `${runId} no-such-title` });
    report("결과 없음은 0건", none.count === 0 && none.data?.length === 0);
    const asB = await list(clientB);
    report("계정 B도 공개 글 조회 가능 (정책상 SELECT 허용)", asB.count === 14);

    // 4. 작성자 수정 (A) — 유효·무효.
    const target = stored.find((row) => row.subcategory === "teaching");
    const okUpdate = await clientA
      .from("posts")
      .update({ title: title("edited"), category: "daily", subcategory: null })
      .eq("id", target.id)
      .eq("board_type", "free")
      .select(COLUMNS);
    report("작성자 A 수정: 정보 공유 → 일상 이야기", okUpdate.data?.length === 1 && okUpdate.data[0].category === "daily" && okUpdate.data[0].subcategory === null);
    const badUpdate = await clientA
      .from("posts")
      .update({ category: "daily", subcategory: "teaching" })
      .eq("id", target.id)
      .select("id");
    report("작성자 A 수정: 잘못된 분류 조합 DB 거부", Boolean(badUpdate.error), badUpdate.error ? `code ${badUpdate.error.code}` : "저장됨");
    const afterEdit = await list(clientA, { category: "information", topic: "teaching" });
    report("수정 후 필터 건수 반영(수업 10건)", afterEdit.count === 10);

    // 5. RLS: 계정 B의 실제 세션으로 A의 글 변경/삭제 시도.
    const victim = stored.find((row) => row.id !== target.id && row.subcategory === "teaching");
    const bUpdate = await clientB.from("posts").update({ title: title("hacked") }).eq("id", victim.id).select("id");
    const afterBUpdate = await clientA.from("posts").select("title").eq("id", victim.id).single();
    report("RLS: B의 A 글 UPDATE 차단(0행 또는 오류, 원본 유지)", (bUpdate.data?.length ?? 0) === 0 && afterBUpdate.data?.title === victim.title, bUpdate.error ? `code ${bUpdate.error.code}` : "0행");
    const bCategory = await clientB.from("posts").update({ category: "thoughts", subcategory: null }).eq("id", victim.id).select("id");
    const afterBCategory = await clientA.from("posts").select("category, subcategory").eq("id", victim.id).single();
    report("RLS: B의 A 글 분류 변경 차단", (bCategory.data?.length ?? 0) === 0 && afterBCategory.data?.category === "information");
    const bDelete = await clientB.from("posts").delete().eq("id", victim.id).select("id");
    const stillThere = await clientA.from("posts").select("id").eq("id", victim.id);
    report("RLS: B의 A 글 DELETE 차단(0행 또는 오류, 원본 존재)", (bDelete.data?.length ?? 0) === 0 && stillThere.data?.length === 1, bDelete.error ? `code ${bDelete.error.code}` : "0행");
    const spoof = await clientB.from("posts").insert({ author_id: idA, board_type: "free", title: title("spoof"), content: "x", category: "daily", subcategory: null }).select("id");
    if (spoof.data?.length) createdIds.push(...spoof.data.map((row) => row.id));
    report("RLS: B가 작성자를 A로 위장한 INSERT 차단", Boolean(spoof.error) && !spoof.data?.length, spoof.error ? `code ${spoof.error.code}` : "저장됨");
    const anonInsert = await anon.from("posts").insert({ author_id: idA, board_type: "free", title: title("anon"), content: "x", category: "daily", subcategory: null }).select("id");
    if (anonInsert.data?.length) createdIds.push(...anonInsert.data.map((row) => row.id));
    report("RLS: 비로그인 INSERT 차단", Boolean(anonInsert.error) && !anonInsert.data?.length);
  } finally {
    // 6. 정리: 이번 실행에서 계정 A가 만든 글만 삭제.
    if (createdIds.length > 0) {
      const removed = await clientA.from("posts").delete().in("id", createdIds).eq("author_id", idA).select("id");
      const left = await clientA.from("posts").select("id", { count: "exact", head: true }).in("id", createdIds);
      report("시험 글 정리(A가 만든 글만)", !removed.error && left.count === 0, removed.error ? `code ${removed.error.code}` : `${removed.data?.length ?? 0}건 삭제`);
    }
    await Promise.all([clientA.auth.signOut(), clientB.auth.signOut()]);
  }
  return results.every(Boolean) ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.log(`ERROR 검증 중 예외: ${error?.name ?? "Error"}`);
    process.exit(1);
  });
