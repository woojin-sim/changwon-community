// STEP 38 welcome-board live DB/RLS check (general member sessions + publishable key only).
// Writes at most 4 "[STEP38-TEST]" posts authored by test account A and deletes only the IDs created in this run
// (ID AND author_id AND run-specific title). Never uses a secret/service_role key.
//   node --use-system-ca --env-file=.env.test.local scripts/verify-welcome-board-live.mjs
//   requires MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-POSTS-ONLY
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const PREFIX = "[STEP38-TEST]";
const results = [];
const report = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

async function main() {
  delete process.env.SUPABASE_SECRET_KEY;
  const env = process.env;
  if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP38-TEST-POSTS-ONLY") {
    console.log("BLOCKED 승인 값이 없어 아무 요청도 보내지 않았습니다.");
    return 2;
  }
  const needed = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "MIDHIGH_TEST_USER_A_EMAIL", "MIDHIGH_TEST_USER_A_PASSWORD", "MIDHIGH_TEST_USER_B_EMAIL", "MIDHIGH_TEST_USER_B_PASSWORD"];
  if (needed.some((name) => !env[name]) || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.startsWith("sb_secret_")) {
    console.log("BLOCKED 환경변수 누락 또는 허용되지 않는 키");
    return 2;
  }
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const make = () => createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, opts);
  const a = make();
  const b = make();
  const anon = make();
  const [loginA, loginB] = await Promise.all([
    a.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_A_EMAIL, password: env.MIDHIGH_TEST_USER_A_PASSWORD }),
    b.auth.signInWithPassword({ email: env.MIDHIGH_TEST_USER_B_EMAIL, password: env.MIDHIGH_TEST_USER_B_PASSWORD }),
  ]);
  if (loginA.error || loginB.error || !loginA.data.user || !loginB.data.user) {
    console.log("BLOCKED 시험 계정 A/B 로그인 실패");
    return 2;
  }
  const idA = loginA.data.user.id;
  const idB = loginB.data.user.id;
  const runId = randomBytes(6).toString("hex");
  const token = `tok${runId}`;
  const like = `${PREFIX} ${runId}%`;
  const created = [];
  const title = (label) => `${PREFIX} ${runId} ${label}`;
  const insert = async (client, authorId, label, content, extra = {}) => {
    const res = await client
      .from("posts")
      .insert({ author_id: authorId, board_type: "welcome", title: title(label), content, ...extra })
      .select("id, board_type, category, subcategory")
      .single();
    // Track only rows authored by A; anything else would be unidentified and is never deleted.
    if (res.data?.id && authorId === idA && client === a) created.push(res.data.id);
    return res;
  };

  try {
    const p1 = await insert(a, idA, "one", `인사 ${token} 첫 번째`);
    report("A: 가입인사(board_type=welcome, 분류 없음) INSERT 허용", !p1.error && p1.data?.board_type === "welcome" && p1.data.category === null && p1.data.subcategory === null, p1.error?.code ?? "");
    const p2 = await insert(a, idA, "two", `인사 ${token} 두 번째`);
    const p3 = await insert(a, idA, "three", "다른 내용");
    report("A: 가입인사 추가 2건 INSERT 허용", !p2.error && !p3.error, p2.error?.code ?? p3.error?.code ?? "");

    const probe = await insert(a, idA, "category-probe", "분류 지정 시도", { category: "daily", subcategory: null });
    report("A: 가입인사에 자유게시판 분류 지정 시 CHECK 거부(23514)", probe.error?.code === "23514" && !probe.data, probe.error?.code ?? "허용됨");

    const list = await a.from("posts").select("id, created_at", { count: "exact" }).eq("board_type", "welcome").like("title", like).order("created_at", { ascending: false }).order("id", { ascending: false }).range(0, 9);
    report("정확한 건수와 정렬 (welcome 필터, 3건)", list.count === 3 && list.data?.length === 3, `count=${list.count}`);
    const sorted = (list.data ?? []).every((row, i, rows) => i === 0 || rows[i - 1].created_at > row.created_at || (rows[i - 1].created_at === row.created_at && rows[i - 1].id > row.id));
    report("정렬 안정성 (created_at DESC, id DESC)", sorted);

    const search = await a.from("posts").select("id", { count: "exact" }).eq("board_type", "welcome").like("title", like).or(`title.ilike.%${token}%,content.ilike.%${token}%`);
    report("서버 측 검색 (고유 토큰 2건)", search.count === 2, `count=${search.count}`);

    const asFree = await a.from("posts").select("id", { count: "exact", head: true }).eq("board_type", "free").like("title", like);
    report("자유게시판 필터에는 가입인사 글 미포함", asFree.count === 0);
    const integrated = await a.from("posts").select("id", { count: "exact", head: true }).in("board_type", ["free"]).like("title", like);
    const following = await a.from("posts").select("id", { count: "exact", head: true }).in("board_type", ["free", "welcome"]).like("title", like);
    report("조회 허용목록: 통합·인기(free)=0건, 팔로잉·프로필(free+welcome)=3건", integrated.count === 0 && following.count === 3, `${integrated.count}/${following.count}`);

    const seenByB = await b.from("posts").select("id", { count: "exact", head: true }).eq("board_type", "welcome").like("title", like);
    report("B: A의 가입인사 글 조회 가능", seenByB.count === 3, `count=${seenByB.count}`);

    if (p1.data?.id) {
      const edit = await a.from("posts").update({ title: title("one-edited"), content: `수정 ${token}` }).eq("id", p1.data.id).eq("author_id", idA).eq("board_type", "welcome").select("id, board_type, category");
      report("A: 본인 가입인사 수정 허용 (board_type 유지)", !edit.error && edit.data?.length === 1 && edit.data[0].board_type === "welcome" && edit.data[0].category === null, edit.error?.code ?? "");

      const bUpdate = await b.from("posts").update({ title: title("hijacked") }).eq("id", p1.data.id).select("id");
      const bDelete = await b.from("posts").delete().eq("id", p1.data.id).select("id");
      const still = await a.from("posts").select("title").eq("id", p1.data.id).single();
      report("RLS: B의 A 가입인사 UPDATE 차단", (bUpdate.data?.length ?? 0) === 0 && still.data?.title === title("one-edited"), bUpdate.error?.code ?? "0행");
      report("RLS: B의 A 가입인사 DELETE 차단", (bDelete.data?.length ?? 0) === 0 && !!still.data, bDelete.error?.code ?? "0행");
    }

    const spoof = await insert(b, idA, "spoof", "위장 작성");
    report("RLS: B가 author_id=A로 위장 INSERT 차단", !!spoof.error && !spoof.data, spoof.error?.code ?? "허용됨");
    const anonInsert = await anon.from("posts").insert({ author_id: idA, board_type: "welcome", title: title("anon"), content: "비로그인" });
    report("RLS: 비로그인 INSERT 차단", !!anonInsert.error, anonInsert.error?.code ?? "허용됨");
    void idB;
  } finally {
    let deleted = 0;
    for (const id of created) {
      const del = await a.from("posts").delete().eq("id", id).eq("author_id", idA).like("title", like).select("id");
      deleted += del.data?.length ?? 0;
    }
    const left = await a.from("posts").select("id", { count: "exact", head: true }).eq("author_id", idA).like("title", like);
    report("이번 실행 시험 글 정리", deleted === created.length && left.count === 0, `생성 ${created.length}건 / 삭제 ${deleted}건 / 잔여 ${left.count}건`);
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  return failed === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (error) => {
  console.log(`ERROR ${error?.message ?? "unknown"}`);
  process.exit(1);
});
