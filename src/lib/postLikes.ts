import type { SupabaseClient } from "@supabase/supabase-js";

// 좋아요 총개수는 RPC로만 읽는다. post_likes 를 직접 집계하지 않는다(회원별 좋아요 기록은 본인 행만 읽을 수 있음).
// RPC 는 개수만 돌려주며 좋아요를 누른 사람의 ID 는 어떤 경로로도 반환하지 않는다.
export const POST_LIKE_COUNTS_RPC = "post_like_counts";
export const POST_LIKE_COUNTS_MAX_IDS = 100;

type CountRow = { post_id: string; like_count: number | string };

function isCountRow(value: unknown): value is CountRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.post_id === "string" &&
    (typeof row.like_count === "number" || typeof row.like_count === "string")
  );
}

// 응답에 없는 글(비공개 게시판·삭제된 글)은 0 으로 본다. 오류는 0 으로 숨기지 않고 그대로 던진다.
export async function fetchPostLikeCounts(
  supabase: SupabaseClient,
  postIds: string[]
): Promise<Record<string, number>> {
  const ids = Array.from(new Set(postIds.filter(Boolean)));
  const counts: Record<string, number> = {};

  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i += POST_LIKE_COUNTS_MAX_IDS) {
    groups.push(ids.slice(i, i + POST_LIKE_COUNTS_MAX_IDS));
  }

  await Promise.all(
    groups.map(async (group) => {
      const { data, error } = await supabase.rpc(POST_LIKE_COUNTS_RPC, { p_post_ids: group });
      if (error) throw error;
      if (!Array.isArray(data) || !data.every(isCountRow)) throw new Error("post_like_counts_invalid_response");
      for (const row of data) {
        const value = Number(row.like_count);
        if (!Number.isSafeInteger(value) || value < 0) throw new Error("post_like_counts_invalid_response");
        counts[row.post_id] = value;
      }
    })
  );

  return counts;
}

export async function fetchPostLikeCount(supabase: SupabaseClient, postId: string): Promise<number> {
  const counts = await fetchPostLikeCounts(supabase, [postId]);
  return counts[postId] ?? 0;
}
