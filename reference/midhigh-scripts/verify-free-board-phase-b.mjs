// Phase B trigger smoke check (general member session + publishable key only).
// Writes only "[STEP37-TEST]" posts authored by test account A and deletes only the IDs created in this run.
//   node --use-system-ca --env-file=.env.test.local scripts/verify-free-board-phase-b.mjs
//   requires MIDHIGH_LIVE_WRITE_APPROVED=STEP37-TEST-POSTS-ONLY
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const PREFIX = "[STEP37-TEST]";
const results = [];

function report(name, ok, detail = "") {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  if (process.env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP37-TEST-POSTS-ONLY") {
    console.log("BLOCKED 승인 값이 없어 아무 요청도 보내지 않았습니다.");
    return 2;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const email = process.env.MIDHIGH_TEST_USER_A_EMAIL;
  const password = process.env.MIDHIGH_TEST_USER_A_PASSWORD;
  if (!url || !key || !email || !password || key.startsWith("sb_secret_")) {
    console.log("BLOCKED 환경변수 누락 또는 허용되지 않는 키");
    return 2;
  }
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error || !login.data.user) {
    console.log("BLOCKED 시험 계정 A 로그인 실패");
    return 2;
  }
  const authorId = login.data.user.id;
  const runId = randomBytes(6).toString("hex");
  const created = [];
  const title = (label) => `${PREFIX} ${runId} phaseB ${label}`;
  const insert = (label, extra) =>
    client
      .from("posts")
      .insert({ author_id: authorId, board_type: "free", title: title(label), content: "Phase B 시험", ...extra })
      .select("id")
      .single();

  try {
    const noCat = await insert("no-category", {});
    if (noCat.data?.id) created.push(noCat.data.id);
    report("분류 없는 INSERT 차단(23514)", noCat.error?.code === "23514" && !noCat.data, noCat.error?.code ?? "허용됨");

    const infoNoSub = await insert("info-no-sub", { category: "information" });
    if (infoNoSub.data?.id) created.push(infoNoSub.data.id);
    report("정보 공유 + 세부분류 없음 INSERT 차단(23514)", infoNoSub.error?.code === "23514" && !infoNoSub.data, infoNoSub.error?.code ?? "허용됨");

    const validInfo = await insert("valid-info", { category: "information", subcategory: "teaching" });
    if (validInfo.data?.id) created.push(validInfo.data.id);
    report("유효한 정보 공유/수업 INSERT 허용", !validInfo.error && !!validInfo.data, validInfo.error?.code ?? "");

    const validDaily = await insert("valid-daily", { category: "daily", subcategory: null });
    if (validDaily.data?.id) created.push(validDaily.data.id);
    report("유효한 일상 이야기 INSERT 허용", !validDaily.error && !!validDaily.data, validDaily.error?.code ?? "");

    if (validInfo.data?.id) {
      const edit = await client
        .from("posts")
        .update({ title: title("valid-info-edited"), content: "수정됨", category: "daily", subcategory: null })
        .eq("id", validInfo.data.id)
        .eq("author_id", authorId)
        .select("id, category, subcategory")
        .single();
      report("본인 시험 글 정상 수정 허용", !edit.error && edit.data?.category === "daily" && edit.data?.subcategory === null, edit.error?.code ?? "");

      const nullOut = await client
        .from("posts")
        .update({ category: null, subcategory: null })
        .eq("id", validInfo.data.id)
        .eq("author_id", authorId)
        .select("id");
      report("시험 글을 분류 없음으로 UPDATE 차단(23514)", nullOut.error?.code === "23514", nullOut.error?.code ?? "허용됨");
    }
  } finally {
    let deleted = 0;
    for (const id of created) {
      const del = await client.from("posts").delete().eq("id", id).eq("author_id", authorId).like("title", `${PREFIX} ${runId}%`).select("id");
      deleted += del.data?.length ?? 0;
    }
    const left = await client.from("posts").select("id", { count: "exact", head: true }).eq("author_id", authorId).like("title", `${PREFIX} ${runId}%`);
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
