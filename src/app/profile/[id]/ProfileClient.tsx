"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import ActivityList from "@/components/ActivityList";
import FollowButton from "@/components/FollowButton";
import ProfileAvatar from "@/components/ProfileAvatar";
import MemberHonorBadge from "@/components/MemberHonorBadge";
import MemberLevelBadge from "@/components/MemberLevelBadge";
import MemberLevelProgress from "@/components/MemberLevelProgress";
import { boardLabel, boardPostHref, PROFILE_BOARD_TYPES } from "@/lib/publicBoards";
import { fetchPublicRegion, type ProfileRegion } from "@/lib/profile";
import { fetchPublicExtras, type ProfileExtras } from "@/lib/profileExtras";
import { fetchFollowCounts } from "@/lib/follows";

type PublicProfile = {
  id: string;
  nickname: string | null;
  school_level: string | null;
  subject: string | null;
};

type Post = {
  id: string;
  title: string;
  content: string;
  board_type: string;
  created_at: string;
};

type ProfileData = {
  profile: PublicProfile;
  posts: Post[];
  postCount: number;
  followerCount: number;
  followingCount: number;
};

function formatDate(value: string) {
  return new Date(value).toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}

export default function PublicProfilePage() {
  const params = useParams();
  const userIdParam = params.id;
  const profileId =
    typeof userIdParam === "string" ? userIdParam : "";

  const [data, setData] = useState<ProfileData | null>(null);
  const [myId, setMyId] = useState("");
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  // STEP 51: 다른 회원 프로필에서만 조회되는 공개 지역과 게시글·댓글 탭
  const [region, setRegion] = useState<ProfileRegion | null>(null);
  // STEP 51-2: 공개 프로필 정보(사진·관심 항목·한 줄 자기소개). 없으면 항목을 생략한다.
  const [extras, setExtras] = useState<ProfileExtras | null>(null);
  const [tab, setTab] = useState<"posts" | "comments">("posts");
  const [commentPage, setCommentPage] = useState(1);
  const activityClient = useMemo(() => createClient(), []);

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setData(null);
      setRegion(null);
      setExtras(null);
      setErrorMessage("");

      try {
        if (!isUuid(profileId)) {
          throw new Error("올바르지 않은 회원 프로필 주소입니다.");
        }

        const supabase = createClient();
        const { data: auth, error: authError } =
          await supabase.auth.getUser();

        if (authError) throw authError;
        if (!auth.user) {
          throw new Error("로그인 후 회원 프로필을 볼 수 있습니다.");
        }

        if (active) setMyId(auth.user.id);

        const { data: profiles, error: profileError } =
          await supabase.rpc("get_public_profiles", {
            p_user_ids: [profileId],
          });

        if (profileError) throw profileError;

        const profile = (profiles?.[0] ?? null) as PublicProfile | null;
        if (!profile || profile.id !== profileId) {
          throw new Error("해당 회원의 공개 프로필을 찾을 수 없습니다.");
        }

        const [postsResult, countResult, followCounts] =
          await Promise.all([
            supabase
              .from("posts")
              .select("id, title, content, board_type, created_at")
              .in("board_type", PROFILE_BOARD_TYPES)
              .eq("author_id", profileId)
              .order("created_at", { ascending: false })
              .order("id", { ascending: false })
              .limit(30),
            supabase
              .from("posts")
              .select("id", { count: "exact", head: true })
              .in("board_type", PROFILE_BOARD_TYPES)
              .eq("author_id", profileId),
            fetchFollowCounts(supabase, profileId, auth.user.id),
          ]);

        if (postsResult.error) throw postsResult.error;
        if (countResult.error) throw countResult.error;

        // 본인 프로필에서는 조회하지 않으며, 비공개·미설정·조회 실패는 모두 null 이라 항목을 생략한다.
        const publicRegion =
          auth.user.id !== profileId ? await fetchPublicRegion(supabase, profileId) : null;
        const publicExtras = await fetchPublicExtras(supabase, profileId);

        if (active) {
          setRegion(publicRegion);
          setExtras(publicExtras);
          setData({
            profile,
            posts: (postsResult.data ?? []) as Post[],
            postCount: countResult.count ?? 0,
            followerCount: followCounts.followers,
            followingCount: followCounts.following,
          });
        }
      } catch (error) {
        if (active) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "회원 프로필을 불러오지 못했습니다."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [profileId]);

  // 구독·구독 취소가 DB 에서 확인된 뒤 상단 숫자를 같은 기준으로 다시 계산한다(실패하면 기존 값을 유지한다).
  const refreshFollowCounts = useCallback(() => {
    if (!myId) return;
    void fetchFollowCounts(activityClient, profileId, myId)
      .then((counts) =>
        setData((prev) =>
          prev ? { ...prev, followerCount: counts.followers, followingCount: counts.following } : prev
        )
      )
      .catch(() => {
        // 숫자 갱신 실패는 화면 오류로 보이지 않게 하고 다음 조회 때 바로잡는다.
      });
  }, [activityClient, myId, profileId]);

  return (
    <main className="py-6">
          <div className="w-full rounded-2xl bg-white p-6 shadow-sm md:p-8">
        <Link href="/" className="text-sm font-medium text-blue-600">
          ← {BRAND_NAME} 홈
        </Link>

        <p className="mt-7 text-xs font-bold tracking-widest text-blue-600">
          {BRAND_NAME} / 회원 프로필
        </p>

        {loading ? (
          <p className="py-16 text-center text-gray-500">
            회원 프로필을 불러오는 중입니다...
          </p>
        ) : errorMessage ? (
          <div className="mt-6 rounded-xl bg-red-50 p-5 text-sm text-red-700" role="alert">
            {errorMessage}
            <div className="mt-4">
              <Link href="/feed" className="font-semibold text-blue-600">
                통합피드로 이동
              </Link>
            </div>
          </div>
        ) : data ? (
          <>
            <section className="mt-6 border-b border-gray-200 pb-7">
              <div className="flex flex-wrap items-center gap-4">
                <ProfileAvatar
                  supabase={activityClient}
                  userId={profileId}
                  hasAvatar={extras?.hasAvatar === true}
                  version={extras?.avatarVersion ?? null}
                  label={`${data.profile.nickname || "회원"}님의 프로필 사진`}
                  className="h-16 w-16"
                />

                <div className="min-w-0 flex-1">
                  <h1 className="break-words text-2xl font-bold text-gray-900">
                    {data.profile.nickname || "회원"}
                    <span className="ml-2 align-middle">
                      <MemberLevelBadge userId={profileId} />
                      <MemberHonorBadge userId={profileId} />
                    </span>
                  </h1>
                  {myId !== profileId && region && (
                    <p className="mt-1 text-sm text-gray-500">{region}</p>
                  )}
                </div>
              </div>

              {myId === profileId && <MemberLevelProgress />}

              {extras?.bio && (
                <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">{extras.bio}</p>
              )}

              {myId && myId !== profileId && (
                <FollowButton targetUserId={profileId} showCount={false} onChange={refreshFollowCounts} />
              )}
              {myId && myId !== profileId && (
                <Link
                  href={`/messages/new?to=${encodeURIComponent(profileId)}`}
                  className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-blue-600 px-5 text-sm font-semibold text-blue-600 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  쪽지 보내기
                </Link>
              )}

              <div className="mt-7 grid grid-cols-3 gap-3 rounded-xl bg-gray-50 p-5 text-center">
                <div>
                  <p className="text-xl font-bold text-gray-900">{data.postCount}</p>
                  <p className="mt-1 text-xs text-gray-500">공개 게시글</p>
                </div>
                <Link
                  href={`/profile/${profileId}/connections?tab=followers`}
                  className="rounded-lg py-1 transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  aria-label={`구독자 ${data.followerCount}명 목록 보기`}
                >
                  <p className="text-xl font-bold text-gray-900">{data.followerCount}</p>
                  <p className="mt-1 text-xs text-blue-600">구독자</p>
                </Link>
                <Link
                  href={`/profile/${profileId}/connections?tab=following`}
                  className="rounded-lg py-1 transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  aria-label={`구독 중 ${data.followingCount}명 목록 보기`}
                >
                  <p className="text-xl font-bold text-gray-900">{data.followingCount}</p>
                  <p className="mt-1 text-xs text-blue-600">구독 중</p>
                </Link>
              </div>
            </section>

            <section className="mt-7">
              <div className="flex gap-2" role="group" aria-label="공개 활동 구분">
                {([["posts", "작성한 공개 게시글"], ["comments", "작성한 공개 댓글"]] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={tab === key}
                    onClick={() => setTab(key)}
                    className={`min-h-11 rounded-xl px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                      tab === key ? "bg-blue-600 text-white" : "border border-gray-200 text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === "comments" ? (
                <ActivityList
                  supabase={activityClient}
                  kind="comments"
                  userId={profileId}
                  page={commentPage}
                  onPageChange={setCommentPage}
                />
              ) : (
                <>
              <h2 className="mt-5 text-lg font-bold text-gray-900">작성한 공개 게시글</h2>
              <p className="mt-1 text-xs text-gray-400">공개 허용 게시판의 최근 글 최대 30개 표시</p>

              {data.posts.length === 0 ? (
                <p className="py-12 text-center text-sm text-gray-500">
                  표시할 공개 게시글이 없습니다.
                </p>
              ) : (
                <div className="mt-4 divide-y divide-gray-100">
                  {data.posts.map((post) => (
                    <div key={post.id} className="py-5">
                      {boardPostHref(post.board_type, post.id) ? (
                        <Link
                          href={boardPostHref(post.board_type, post.id) as string}
                          className="font-semibold text-gray-900 hover:text-blue-600"
                        >
                          {post.title}
                        </Link>
                      ) : (
                        <h3 className="font-semibold text-gray-900">{post.title}</h3>
                      )}
                      <p className="mt-2 line-clamp-2 whitespace-pre-wrap break-words text-sm text-gray-600">
                        {post.content}
                      </p>
                      <p className="mt-2 text-xs text-gray-400">
                        {boardLabel(post.board_type)} · {formatDate(post.created_at)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
                </>
              )}
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
