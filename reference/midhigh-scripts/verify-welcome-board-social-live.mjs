// STEP 38 welcome-board communication live check: comments, likes, follow + following-feed policy and RLS.
// General member sessions A/B + publishable key only (no secret/service_role key).
// Writes: 1 [STEP38-TEST] welcome post (A), 2 comments, likes (A,B), follow B->A. Everything is removed by exact
// IDs / key pairs created in this run. If B already follows A the follow part is skipped (never touched).
//   node --use-system-ca --env-file=.env.test.local scripts/verify-welcome-board-social-live.mjs
//   requires MIDHIGH_LIVE_WRITE_APPROVED=STEP38-TEST-SOCIAL
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

// post_likes SELECT 는 본인 행만 허용되므로 총개수는 post_like_counts RPC 로 확인한다 (글이 존재하는 동안만 유효).
const rpcLikeCount = async (db, id) => {
  const r = await db.rpc("post_like_counts", { p_post_ids: [id] });
  return r.error ? { count: null, error: r.error } : { count: Number(r.data?.find((x) => x.post_id === id)?.like_count ?? 0), error: null };
};
const results = [];
const report = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

async function main() {
  delete process.env.SUPABASE_SECRET_KEY;
  const env = process.env;
  if (env.MIDHIGH_LIVE_WRITE_APPROVED !== "STEP38-TEST-SOCIAL") {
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
  const [a, b, anon] = [make(), make(), make()];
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
  const title = `[STEP38-TEST] ${runId} social`;
  let postId = null;
  const commentIds = { A: null, B: null };
  const likes = { A: false, B: false };
  let followCreated = false;
  let followPreexisting = false;

  try {
    const post = await a.from("posts").insert({ author_id: idA, board_type: "welcome", title, content: "소통 기능 시험" }).select("id").single();
    postId = post.data?.id ?? null;
    report("A: 시험 가입인사 글 작성", !!postId, post.error?.code ?? "");
    if (!postId) return 1;

    // Comments
    const cB = await b.from("comments").insert({ post_id: postId, author_id: idB, content: `B 댓글 ${runId}` }).select("id, author_id, post_id").single();
    commentIds.B = cB.data?.id ?? null;
    const cA = await a.from("comments").insert({ post_id: postId, author_id: idA, content: `A 댓글 ${runId}` }).select("id").single();
    commentIds.A = cA.data?.id ?? null;
    report("A/B: 가입인사 글에 댓글 작성 허용", !!commentIds.A && !!commentIds.B, cB.error?.code ?? cA.error?.code ?? "");

    const read = await b.from("comments").select("id, author_id, content", { count: "exact" }).eq("post_id", postId).order("created_at", { ascending: true }).order("id", { ascending: true });
    report("B: 댓글 2건 조회", read.count === 2 && read.data?.length === 2, `count=${read.count}`);

    const spoofComment = await b.from("comments").insert({ post_id: postId, author_id: idA, content: `위장 ${runId}` }).select("id");
    if (spoofComment.data?.length) {
      // Identified by this run's post and content; remove through the owner session.
      await a.from("comments").delete().in("id", spoofComment.data.map((row) => row.id)).eq("author_id", idA).eq("post_id", postId);
    }
    report("RLS: B가 author_id=A로 위장 댓글 INSERT 차단", !!spoofComment.error && !spoofComment.data?.length, spoofComment.error?.code ?? "허용됨");
    const anonComment = await anon.from("comments").insert({ post_id: postId, author_id: idA, content: `비로그인 ${runId}` });
    report("RLS: 비로그인 댓글 INSERT 차단", !!anonComment.error, anonComment.error?.code ?? "허용됨");

    if (commentIds.A) {
      const upd = await b.from("comments").update({ content: "변조" }).eq("id", commentIds.A).select("id");
      const del = await b.from("comments").delete().eq("id", commentIds.A).select("id");
      const still = await a.from("comments").select("content").eq("id", commentIds.A).single();
      report("RLS: B의 A 댓글 UPDATE 차단", (upd.data?.length ?? 0) === 0 && still.data?.content === `A 댓글 ${runId}`, upd.error?.code ?? "0행");
      report("RLS: B의 A 댓글 DELETE 차단", (del.data?.length ?? 0) === 0 && !!still.data, del.error?.code ?? "0행");
    }
    const bDelOwn = commentIds.B ? await b.from("comments").delete().eq("id", commentIds.B).eq("author_id", idB).select("id") : null;
    report("B: 본인 댓글 삭제 허용", bDelOwn?.data?.length === 1, bDelOwn?.error?.code ?? "");
    if (bDelOwn?.data?.length === 1) commentIds.B = null;

    // Likes
    const likeB = await b.from("post_likes").insert({ post_id: postId, user_id: idB });
    likes.B = !likeB.error;
    const likeA = await a.from("post_likes").insert({ post_id: postId, user_id: idA });
    likes.A = !likeA.error;
    const likeCount = await rpcLikeCount(a, postId);
    report("A/B: 가입인사 글 좋아요 허용, 건수 2 (post_like_counts RPC)", likes.A && likes.B && likeCount.count === 2, likeB.error?.code ?? likeA.error?.code ?? `count=${likeCount.count}`);
    const spoofLike = await anon.from("post_likes").insert({ post_id: postId, user_id: idA });
    report("RLS: 비로그인 좋아요 INSERT 차단", !!spoofLike.error, spoofLike.error?.code ?? "허용됨");
    const bUnlikeA = await b.from("post_likes").delete().eq("post_id", postId).eq("user_id", idA).select("post_id");
    const afterTry = await a.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("user_id", idA);
    report("RLS: B가 A의 좋아요 취소 불가", (bUnlikeA.data?.length ?? 0) === 0 && afterTry.count === 1, bUnlikeA.error?.code ?? "0행");
    const unlikeB = await b.from("post_likes").delete().eq("post_id", postId).eq("user_id", idB).select("post_id");
    if (unlikeB.data?.length === 1) likes.B = false;
    const unlikeA = await a.from("post_likes").delete().eq("post_id", postId).eq("user_id", idA).select("post_id");
    if (unlikeA.data?.length === 1) likes.A = false;
    const likeLeft = await rpcLikeCount(a, postId);
    report("A/B: 본인 좋아요 취소 허용, 잔여 0 (post_like_counts RPC)", unlikeB.data?.length === 1 && unlikeA.data?.length === 1 && likeLeft.count === 0);

    // Follow + following-feed policy (same filters as the app)
    const pre = await b.from("follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", idB).eq("following_id", idA);
    if (pre.error || pre.count !== 0) {
      followPreexisting = !pre.error;
      report("팔로우 시험 (B가 이미 A를 팔로우 중이어서 기존 관계 보호를 위해 건너뜀)", false, pre.error?.code ?? "기존 관계");
    } else {
      const spoofFollow = await b.from("follows").insert({ follower_id: idA, following_id: idB });
      if (!spoofFollow.error) await a.from("follows").delete().eq("follower_id", idA).eq("following_id", idB);
      report("RLS: B가 follower_id=A로 위장 팔로우 INSERT 차단", !!spoofFollow.error, spoofFollow.error?.code ?? "허용됨");

      const follow = await b.from("follows").insert({ follower_id: idB, following_id: idA });
      followCreated = !follow.error;
      report("B: A 팔로우 허용", followCreated, follow.error?.code ?? "");
      const feedQuery = async () => {
        const ids = (await b.from("follows").select("following_id").eq("follower_id", idB).limit(1000)).data?.map((row) => row.following_id) ?? [];
        return b.from("posts").select("id", { count: "exact" }).in("board_type", ["free", "welcome"]).in("author_id", ids.length ? ids : ["00000000-0000-4000-8000-000000000000"]).like("title", `[STEP38-TEST] ${runId}%`);
      };
      const withFollow = await feedQuery();
      report("팔로잉 피드 조회(free+welcome): 팔로우 중이면 A의 가입인사 글 포함", withFollow.data?.some((row) => row.id === postId) === true);
      const aDelFollow = await a.from("follows").delete().eq("follower_id", idB).eq("following_id", idA).select("follower_id");
      const stillFollowing = await b.from("follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", idB).eq("following_id", idA);
      report("RLS: A가 B의 팔로우 관계를 삭제할 수 없음", (aDelFollow.data?.length ?? 0) === 0 && stillFollowing.count === 1, aDelFollow.error?.code ?? "0행");
      const unfollow = await b.from("follows").delete().eq("follower_id", idB).eq("following_id", idA).select("follower_id");
      if (unfollow.data?.length === 1) followCreated = false;
      report("B: 팔로우 해제 허용", unfollow.data?.length === 1, unfollow.error?.code ?? "");
      const afterUnfollow = await feedQuery();
      report("팔로잉 피드 조회: 해제 후 A의 가입인사 글 미포함", afterUnfollow.data?.some((row) => row.id === postId) === false);
    }
  } finally {
    // Cleanup limited to IDs/key pairs created in this run.
    if (followCreated) await b.from("follows").delete().eq("follower_id", idB).eq("following_id", idA);
    if (postId) {
      if (likes.B) await b.from("post_likes").delete().eq("post_id", postId).eq("user_id", idB);
      if (likes.A) await a.from("post_likes").delete().eq("post_id", postId).eq("user_id", idA);
      if (commentIds.B) await b.from("comments").delete().eq("id", commentIds.B).eq("author_id", idB).eq("post_id", postId);
      if (commentIds.A) await a.from("comments").delete().eq("id", commentIds.A).eq("author_id", idA).eq("post_id", postId);
      const leftLikesRpc = await rpcLikeCount(a, postId);
      const del = await a.from("posts").delete().eq("id", postId).eq("author_id", idA).eq("title", title).select("id");
      const leftPost = await a.from("posts").select("id", { count: "exact", head: true }).eq("id", postId);
      const leftComments = await a.from("comments").select("id", { count: "exact", head: true }).eq("post_id", postId);
      // 글 삭제 후에는 RPC 가 행을 돌려주지 않으므로, 삭제 전 RPC 총개수 + 삭제 후 각자의 본인 행을 함께 확인한다.
      const ownLeft = (await a.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("user_id", idA)).count
        + (await b.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("user_id", idB)).count;
      const leftLikes = { count: leftLikesRpc.count === 0 ? ownLeft : null };
      const leftFollow = await b.from("follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", idB).eq("following_id", idA);
      report("이번 실행 데이터 정리 (글·댓글·좋아요 잔여 0, 팔로우는 시작 상태로 복원)", del.data?.length === 1 && leftPost.count === 0 && leftComments.count === 0 && leftLikes.count === 0 && (followCreated ? false : leftFollow.count === (followPreexisting ? 1 : 0)), `글 ${leftPost.count} / 댓글 ${leftComments.count} / 좋아요 ${leftLikes.count} / 팔로우 ${leftFollow.count}`);
    }
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  return failed === 0 ? 0 : 1;
}

main().then((code) => process.exit(code), (error) => {
  console.log(`ERROR ${error?.message ?? "unknown"}`);
  process.exit(1);
});
