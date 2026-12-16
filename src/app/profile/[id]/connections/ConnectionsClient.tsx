"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import AuthorAvatar from "@/components/AuthorAvatar";
import FollowButton from "@/components/FollowButton";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import {
  FOLLOW_MESSAGES,
  describeFollowError,
  fetchFollowCounts,
  fetchFollowPage,
  fetchFollowingSet,
  fetchPublicProfiles,
  getFollowViewer,
  type FollowCounts,
  type FollowProfile,
  type FollowTab,
  type FollowViewer,
} from "@/lib/follows";

type Notice = "login" | "pending" | "unavailable" | "error";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function ConnectionsPage() {
  const params = useParams();
  const rawId = params?.id;
  const profileId = typeof rawId === "string" ? rawId : "";
  const validId = UUID_PATTERN.test(profileId);

  const searchParams = useSearchParams();
  const [tab, setTab] = useState<FollowTab>(searchParams.get("tab") === "following" ? "following" : "followers");
  const [profileName, setProfileName] = useState("회원");
  const [viewer, setViewer] = useState<FollowViewer | null>(null);
  const [members, setMembers] = useState<FollowProfile[]>([]);
  const [followingIds, setFollowingIds] = useState<Set<string>>(new Set());
  const [counts, setCounts] = useState<FollowCounts | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [moreError, setMoreError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    const isCurrent = () => request === requestRef.current;

    async function initialize() {
      setLoading(true);
      setNotice(null);
      setErrorMessage("");
      setMoreError("");
      setMembers([]);
      setHasMore(false);

      try {
        if (!validId) {
          setNotice("unavailable");
          return;
        }

        const supabase = createClient();
        const current = await getFollowViewer(supabase);
        if (!isCurrent()) return;
        setViewer(current);
        if (!current) {
          setNotice("login");
          return;
        }
        if (!current.approved) {
          setNotice("pending");
          return;
        }

        // 공개 프로필은 이용 권한이 확인된 회원의 것만 돌아오므로 비어 있으면 조회할 수 없는 회원입니다.
        const [owner] = await fetchPublicProfiles(supabase, [profileId]);
        if (!isCurrent()) return;
        if (!owner) {
          setNotice("unavailable");
          return;
        }

        const [page, nextCounts] = await Promise.all([
          fetchFollowPage(supabase, profileId, tab, 0),
          fetchFollowCounts(supabase, profileId, current.userId),
        ]);
        const followed = await fetchFollowingSet(
          supabase,
          current.userId,
          page.members.map((member) => member.id).filter((id) => id !== current.userId)
        );
        if (!isCurrent()) return;

        setProfileName(owner.nickname || "회원");
        setMembers(page.members);
        setFollowingIds(followed);
        setCounts(nextCounts);
        setHasMore(page.hasMore);
        setNextOffset(page.nextOffset);
      } catch (error) {
        if (isCurrent()) {
          setNotice("error");
          setErrorMessage(describeFollowError(error, FOLLOW_MESSAGES.loadFailed));
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }

    void initialize();
  }, [profileId, validId, tab, reloadKey]);

  async function loadMore() {
    if (loadingMore || !viewer || !hasMore) return;
    const request = requestRef.current;
    setLoadingMore(true);
    setMoreError("");

    try {
      const supabase = createClient();
      const page = await fetchFollowPage(supabase, profileId, tab, nextOffset);
      const followed = await fetchFollowingSet(
        supabase,
        viewer.userId,
        page.members.map((member) => member.id).filter((id) => id !== viewer.userId)
      );
      if (request !== requestRef.current) return;

      // 더 보기 도중 목록이 바뀌어도 같은 회원이 두 번 나오지 않게 합니다.
      setMembers((prev) => {
        const seen = new Set(prev.map((member) => member.id));
        return [...prev, ...page.members.filter((member) => !seen.has(member.id))];
      });
      setFollowingIds((prev) => new Set([...prev, ...followed]));
      setHasMore(page.hasMore);
      setNextOffset(page.nextOffset);
    } catch (error) {
      if (request === requestRef.current) setMoreError(describeFollowError(error, FOLLOW_MESSAGES.loadFailed));
    } finally {
      setLoadingMore(false);
    }
  }

  // 구독/구독 취소가 DB 에서 확인된 뒤에만 호출됩니다. 숫자는 같은 기준으로 다시 계산합니다.
  const handleFollowChange = useCallback(
    (memberId: string, following: boolean) => {
      setFollowingIds((prev) => {
        const next = new Set(prev);
        if (following) next.add(memberId);
        else next.delete(memberId);
        return next;
      });
      if (!viewer) return;
      const request = requestRef.current;
      void fetchFollowCounts(createClient(), profileId, viewer.userId)
        .then((nextCounts) => {
          if (request === requestRef.current) setCounts(nextCounts);
        })
        .catch(() => {
          // 숫자 갱신에 실패해도 목록은 유지하고, 다음 조회 때 바로잡힙니다.
        });
    },
    [profileId, viewer]
  );

  const total = counts ? (tab === "followers" ? counts.followers : counts.following) : 0;
  const tabLabel = tab === "followers" ? "구독자" : "구독 중";
  const tabs: Array<{ key: FollowTab; label: string }> = [
    { key: "followers", label: "구독자" },
    { key: "following", label: "구독 중" },
  ];

  return (
    <main className="py-6">
      <div className="w-full rounded-2xl bg-white p-6 shadow-sm md:p-8">
        <Link
          href={validId ? `/profile/${profileId}` : "/feed"}
          className="text-sm font-medium text-blue-600"
        >
          ← 회원 프로필로 돌아가기
        </Link>

        <p className="mt-7 text-xs font-bold tracking-widest text-blue-600">
          {BRAND_NAME} / 회원 프로필
        </p>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">
          {profileName}님의 구독
        </h1>

        <div role="tablist" aria-label="구독 목록" className="mt-6 grid grid-cols-2 border-b border-gray-200">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => setTab(item.key)}
              className={
                "border-b-2 py-4 text-sm font-semibold " +
                (tab === item.key ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500")
              }
            >
              {item.label}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="py-12 text-center text-sm text-gray-500">
            회원 목록을 불러오는 중...
          </p>
        ) : notice === "login" ? (
          <p className="mt-6 rounded-xl bg-gray-50 p-4 text-sm text-gray-600">
            로그인 후 구독 목록을 볼 수 있습니다.{" "}
            <Link href="/auth" className="font-semibold text-blue-600">로그인하기</Link>
          </p>
        ) : notice === "pending" ? (
          <p className="mt-6 rounded-xl bg-gray-50 p-4 text-sm text-gray-600">
            이용 권한이 확인되면 구독 목록을 볼 수 있습니다.
          </p>
        ) : notice === "unavailable" ? (
          <p className="mt-6 rounded-xl bg-gray-50 p-4 text-sm text-gray-600">
            조회할 수 없는 회원입니다.
          </p>
        ) : notice === "error" ? (
          <div role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-600">
            <p>{errorMessage}</p>
            <button
              type="button"
              onClick={() => setReloadKey((value) => value + 1)}
              className="mt-3 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-600"
            >
              다시 시도
            </button>
          </div>
        ) : (
          <>
            <p className="py-5 text-sm text-gray-500">
              {tabLabel} {total}명
            </p>
            {members.length === 0 ? (
              <p className="rounded-xl bg-gray-50 px-4 py-12 text-center text-sm text-gray-500">
                {tab === "followers" ? "아직 구독자가 없습니다." : "아직 구독 중인 회원이 없습니다."}
              </p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {members.map((member) => (
                  <li key={member.id} className="flex items-center gap-3 py-4">
                    <Link
                      href={`/profile/${member.id}`}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-4 rounded-lg hover:bg-gray-50"
                    >
                      <AuthorAvatar userId={member.id} className="h-11 w-11" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-gray-900">
                          {member.nickname || "회원"}
                        </span>
                      </span>
                    </Link>
                    {viewer && member.id !== viewer.userId && (
                      <div className="shrink-0">
                        <FollowButton
                          targetUserId={member.id}
                          viewer={viewer}
                          initialFollowing={followingIds.has(member.id)}
                          showCount={false}
                          onChange={({ following }) => handleFollowChange(member.id, following)}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {moreError && (
              <p role="alert" className="mt-4 text-center text-xs text-red-600">{moreError}</p>
            )}
            {hasMore && (
              <div className="mt-6 text-center">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="min-h-10 rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50"
                >
                  {loadingMore ? "불러오는 중..." : "더 보기"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
