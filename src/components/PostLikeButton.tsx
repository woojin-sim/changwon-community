
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { fetchPostLikeCount } from "@/lib/postLikes";

type Props = {
  postId: string;
};

// PostgrestError 는 Error 인스턴스가 아니므로 message 를 직접 읽는다.
function errorText(error: unknown, fallback: string) {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}

export default function PostLikeButton({ postId }: Props) {
  const [liked, setLiked] = useState(false);
  // null = 총개수를 아직 모르거나 조회에 실패함 (0 으로 위장하지 않는다)
  const [count, setCount] = useState<number | null>(null);
  // 내 좋아요 여부가 확인된 경우에만 클릭을 허용한다 (미확인 상태에서 INSERT 하면 중복 키 오류가 난다)
  const [loading, setLoading] = useState(true);
  const [likeKnown, setLikeKnown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  // state 는 비동기로 갱신되므로 빠른 중복 클릭은 ref 로 즉시 차단한다
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const postIdRef = useRef(postId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 내 좋아요 여부 (본인 행만 조회). 총개수 RPC 와 독립적으로 조회해 한쪽 실패가 다른 쪽을 가리지 않게 한다.
  const loadMyLike = useCallback(async () => {
    const supabase = createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError) throw authError;
    if (!auth.user) return false;

    const { data, error } = await supabase
      .from("post_likes")
      .select("post_id")
      .eq("post_id", postId)
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  }, [postId]);

  // 전체 좋아요 수는 개수만 돌려주는 RPC 로 조회 (회원별 좋아요 행은 본인 것만 읽을 수 있음)
  const loadCount = useCallback(
    () => fetchPostLikeCount(createClient(), postId),
    [postId]
  );

  useEffect(() => {
    let active = true;
    postIdRef.current = postId;

    async function initialize() {
      setLoading(true);
      setLikeKnown(false);
      setCount(null);
      setErrorMessage("");

      const [mine, total] = await Promise.allSettled([loadMyLike(), loadCount()]);
      if (!active) return;

      if (mine.status === "fulfilled") {
        setLiked(mine.value);
        setLikeKnown(true);
      } else {
        setErrorMessage(errorText(mine.reason, "좋아요 상태를 확인하지 못했습니다."));
      }

      if (total.status === "fulfilled") {
        setCount(total.value);
      } else if (mine.status === "fulfilled") {
        setErrorMessage(errorText(total.reason, "좋아요 수를 불러오지 못했습니다."));
      }

      setLoading(false);
    }

    void initialize();

    return () => {
      active = false;
    };
  }, [postId, loadMyLike, loadCount]);

  async function toggleLike() {
    if (busyRef.current || loading || !likeKnown) return;

    busyRef.current = true;
    const targetPostId = postId;
    const wasLiked = liked;

    setSaving(true);
    setErrorMessage("");

    try {
      const supabase = createClient();

      const { data: auth, error: authError } =
        await supabase.auth.getUser();

      if (authError || !auth.user) {
        throw new Error(
          "좋아요를 누르려면 로그인해야 합니다."
        );
      }

      let changed = true;

      if (wasLiked) {
        // 본인의 좋아요만 취소 (이미 없어도 결과는 동일)
        const { error } = await supabase
          .from("post_likes")
          .delete()
          .eq("post_id", targetPostId)
          .eq("user_id", auth.user.id);

        if (error) throw error;
      } else {
        // 본인 계정으로 좋아요 등록. 다른 탭·기기에서 이미 눌렀다면(23505) 이미 좋아요 상태로 본다.
        const { error } = await supabase
          .from("post_likes")
          .insert({
            post_id: targetPostId,
            user_id: auth.user.id,
          });

        if (error) {
          if (error.code !== "23505") throw error;
          changed = false;
        }
      }

      if (!mountedRef.current || postIdRef.current !== targetPostId) return;

      // 쓰기가 성공했으므로 좋아요 상태는 확정한다. 총개수 갱신 실패는 쓰기 성공을 되돌리지 않는다.
      setLiked(!wasLiked);

      try {
        const total = await loadCount();
        if (mountedRef.current && postIdRef.current === targetPostId) setCount(total);
      } catch {
        if (mountedRef.current && postIdRef.current === targetPostId) {
          setCount((prev) =>
            prev === null || !changed ? prev : Math.max(0, prev + (wasLiked ? -1 : 1))
          );
        }
      }
    } catch (error) {
      if (mountedRef.current && postIdRef.current === targetPostId) {
        setErrorMessage(errorText(error, "좋아요 처리에 실패했습니다."));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  return (
    <div className="mt-5">
      <button
        type="button"
        onClick={toggleLike}
        disabled={saving || loading || !likeKnown}
        aria-pressed={liked}
        className={
          "inline-flex items-center gap-2 " +
          "rounded-lg px-3 py-2 text-sm " +
          "font-medium transition-colors " +
          "disabled:opacity-50 " +
          (liked
            ? "bg-red-50 text-red-600"
            : "bg-gray-50 text-gray-500 hover:bg-red-50 hover:text-red-600")
        }
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill={liked ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" />
        </svg>

        <span>
          {loading ? "..." : count ?? "-"}
        </span>
      </button>

      {errorMessage && (
        <p
          role="alert"
          className="mt-2 text-xs text-red-600"
        >
          {errorMessage}
        </p>
      )}
    </div>
  );
}
