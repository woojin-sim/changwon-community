"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  FOLLOW_MESSAGES,
  checkFollowing,
  describeFollowError,
  fetchFollowerCount,
  fetchFollowingSet,
  fetchSharedFollowerCount,
  followerLabel,
  getFollowViewer,
  invalidateFollowCaches,
  type FollowViewer,
} from "@/lib/follows";

type Props = {
  targetUserId: string;
  // 목록처럼 여러 버튼을 한 번에 그릴 때 부모가 이미 조회한 값을 넘기면 버튼별 조회를 건너뛴다.
  viewer?: FollowViewer | null;
  initialFollowing?: boolean;
  showCount?: boolean;
  onChange?: (state: { following: boolean }) => void;
};

export default function FollowButton({
  targetUserId,
  viewer: viewerProp,
  initialFollowing,
  showCount = true,
  onChange,
}: Props) {
  const preloaded = viewerProp !== undefined && initialFollowing !== undefined;
  const [viewer, setViewer] = useState<FollowViewer | null>(preloaded ? viewerProp : null);
  const [following, setFollowing] = useState(Boolean(initialFollowing));
  const [followers, setFollowers] = useState(0);
  const [loading, setLoading] = useState(!preloaded);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const busyRef = useRef(false);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!preloaded || busyRef.current) return;
    setViewer(viewerProp);
    setFollowing(initialFollowing);
  }, [preloaded, viewerProp, initialFollowing]);

  useEffect(() => {
    let active = true;

    async function initialize() {
      setErrorMessage("");
      try {
        const supabase = createClient();
        const current = preloaded ? viewerProp : await getFollowViewer(supabase);
        const canFollow = Boolean(current?.approved) && current?.userId !== targetUserId;
        const [count, isFollowing] = await Promise.all([
          showCount ? fetchSharedFollowerCount(supabase, current?.userId ?? "", targetUserId) : Promise.resolve(0),
          !preloaded && current && canFollow
            ? checkFollowing(supabase, current.userId, targetUserId)
            : Promise.resolve(Boolean(initialFollowing)),
        ]);
        if (!active) return;
        setViewer(current ?? null);
        setFollowers(count);
        setFollowing(isFollowing);
      } catch (error) {
        if (active) setErrorMessage(describeFollowError(error, FOLLOW_MESSAGES.loadFailed));
      } finally {
        if (active) setLoading(false);
      }
    }

    void initialize();
    return () => {
      active = false;
    };
    // preloaded 모드의 값 변경은 위 effect 에서 반영한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUserId, showCount]);

  // 쓰기 결과는 항상 DB 에서 다시 읽어 화면 상태를 맞춘다(실패해도 실제 상태와 어긋나지 않게 한다).
  const syncFromDb = useCallback(
    async (viewerId: string) => {
      const supabase = createClient();
      // 구독자 수 재사용 캐시를 비워 방금 바뀐 값을 다시 읽는다.
      invalidateFollowCaches();
      const [set, count] = await Promise.all([
        fetchFollowingSet(supabase, viewerId, [targetUserId]),
        showCount ? fetchFollowerCount(supabase, targetUserId) : Promise.resolve(0),
      ]);
      return { following: set.has(targetUserId), followers: count };
    },
    [targetUserId, showCount]
  );

  async function toggleFollow() {
    if (busyRef.current || loading || !viewer?.approved) return;
    busyRef.current = true;
    setSaving(true);
    setErrorMessage("");

    let failure: unknown = null;
    try {
      const supabase = createClient();
      const { data, error: authError } = await supabase.auth.getUser();
      const authUserId = data.user?.id ?? "";

      if (authError || !authUserId) throw Object.assign(new Error("auth"), { code: "28000" });
      if (authUserId === targetUserId) throw Object.assign(new Error("self"), { code: "23514" });
      if (authUserId !== viewer.userId) throw new Error(FOLLOW_MESSAGES.sessionChanged);

      const result = following
        ? await supabase.from("follows").delete().eq("follower_id", authUserId).eq("following_id", targetUserId)
        : await supabase.from("follows").insert({ follower_id: authUserId, following_id: targetUserId });
      if (result.error) failure = result.error;
    } catch (error) {
      failure = error;
    }

    let message = failure
      ? failure instanceof Error && failure.message === FOLLOW_MESSAGES.sessionChanged
        ? FOLLOW_MESSAGES.sessionChanged
        : describeFollowError(failure)
      : "";

    try {
      const next = await syncFromDb(viewer.userId);
      const changed = next.following !== following;
      setFollowing(next.following);
      if (showCount) setFollowers(next.followers);
      if (changed) onChangeRef.current?.({ following: next.following });
      // 중복 구독(이미 구독 중)처럼 DB 상태가 요청과 같아진 경우는 실패로 보이지 않게 한다.
      if (failure && next.following === !following) message = "";
    } catch {
      if (!message) message = FOLLOW_MESSAGES.verifyFailed;
    } finally {
      busyRef.current = false;
      setSaving(false);
      setErrorMessage(message);
    }
  }

  const isSelf = Boolean(viewer) && viewer?.userId === targetUserId;

  return (
    <div className={showCount ? "mt-4" : ""}>
      {loading ? (
        <p className="text-sm text-gray-400">구독 정보 확인 중...</p>
      ) : !viewer ? (
        <p className="text-sm text-gray-500">{FOLLOW_MESSAGES.loginRequired}</p>
      ) : isSelf ? (
        showCount ? <p className="text-sm text-gray-500">내 게시글 · {followerLabel(followers)}</p> : null
      ) : !viewer.approved ? (
        <p className="text-sm text-gray-500">이용 권한 확인 후 구독할 수 있습니다.</p>
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggleFollow}
            disabled={saving}
            aria-pressed={following}
            className={
              "min-h-9 rounded-lg px-4 py-2 text-sm font-semibold " +
              "disabled:opacity-50 " +
              (following ? "border border-gray-300 bg-white text-gray-700" : "bg-blue-600 text-white")
            }
          >
            {saving ? "처리 중..." : following ? "구독 중 ✓" : "＋ 구독"}
          </button>

          {showCount && <span className="text-sm text-gray-500">{followerLabel(followers)}</span>}
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
