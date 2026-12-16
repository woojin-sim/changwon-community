"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";import PostLikeButton from "@/components/PostLikeButton";
import FollowButton from "@/components/FollowButton";
import AuthorAvatar from "@/components/AuthorAvatar";
import MemberHonorBadge from "@/components/MemberHonorBadge";
import MemberLevelBadge from "@/components/MemberLevelBadge";
import Pagination from "@/components/Pagination";
import { InfeedAdRow } from "@/components/AdSlot";
import GlobalNotices from "@/components/GlobalNotices";
import { buildInfeedRows } from "@/lib/ads";
import {
  POPULAR_CANDIDATE_LIMIT,
  POSTS_PER_PAGE,
  clampPage,
  comparePopularity,
  countPostRows,
  getPageRange,
  getTotalPages,
  paginate,
  popularityScore,
} from "@/lib/pagination";
import { usePageParam } from "@/lib/usePageParam";
import {
  fetchFollowingAuthorIds,
  fetchFollowingSet,
  getFollowViewer,
  mergeFeedChunks,
  splitAuthorIds,
  type FeedChunk,
  type FollowViewer,
} from "@/lib/follows";
import { fetchPostLikeCounts } from "@/lib/postLikes";
import { boardLabel, boardPostHref, feedBoardTypes } from "@/lib/publicBoards";

type FeedTab = "all" | "following" | "popular";

type Post = {
  id: string;
  author_id: string;
  board_type: string;
  title: string;
  content: string;
  created_at: string;
};

type RankedPost = Post & {
  likeCount: number;
  commentCount: number;
  popularityScore: number;
};

type FeedResult = {
  loggedIn: boolean;
  posts: RankedPost[];
  followingCount: number;
  publicNicknames: Record<string, string>;
  page: number;
  total: number;
  candidateLimited: boolean;
  viewer: FollowViewer | null;
  // 현재 페이지 작성자 중 내가 구독 중인 회원. null 이면 조회에 실패해 각 버튼이 직접 확인합니다.
  followedIds: string[] | null;
};

function emptyResult(loggedIn: boolean, followingCount = 0, viewer: FollowViewer | null = null): FeedResult {
  return {
    loggedIn,
    posts: [],
    followingCount,
    publicNicknames: {},
    page: 1,
    total: 0,
    candidateLimited: false,
    viewer,
    followedIds: [],
  };
}

function formatDate(date: string) {
  return new Date(date).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 공개 가능한 닉네임만 조회합니다. 기존 profiles RLS는 변경하지 않습니다.
async function fetchPublicNicknames(ids: string[]): Promise<Record<string, string>> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  const names: Record<string, string> = {};
  if (uniqueIds.length === 0) return names;

  const supabase = createClient();
  // RPC는 최대 100개를 반환하므로 80명씩 나누어 조회합니다.
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const { data, error } = await supabase.rpc("get_public_profiles", {
      p_user_ids: uniqueIds.slice(i, i + 80),
    });
    if (error) throw error;
    for (const row of data ?? []) {
      if (typeof row.id === "string" && typeof row.nickname === "string") {
        names[row.id] = row.nickname;
      }
    }
  }
  return names;
}

// embedded: 홈(/) 중앙에 넣을 때 사용합니다. 데이터 조회·게시글 카드·정렬·페이지네이션은 /feed 와 같은 코드를 씁니다.
export default function IntegratedFeed({ embedded = false }: { embedded?: boolean } = {}) {
  const Title = embedded ? "h2" : "h1";
  const gutter = embedded ? "px-0" : "px-6";
  const gutterX = embedded ? "mx-0" : "mx-6";
  const { page, setPage, ready, search, setSearchParams } = usePageParam();
  // 탭은 ?tab=following|popular 로 직접 열 수 있습니다(없으면 전체). ?page= 와 별개로 유지됩니다.
  const tabParam = new URLSearchParams(search).get("tab");
  const activeTab: FeedTab = tabParam === "following" || tabParam === "popular" ? tabParam : "all";
  const [posts, setPosts] = useState<RankedPost[]>([]);
  const [totalPosts, setTotalPosts] = useState(0);
  const [candidateLimited, setCandidateLimited] = useState(false);
  const [followingCount, setFollowingCount] = useState(0);
  const [publicNicknames, setPublicNicknames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [retryToken, setRetryToken] = useState(0);
  const [loggedIn, setLoggedIn] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [viewer, setViewer] = useState<FollowViewer | null>(null);
  const [followedIds, setFollowedIds] = useState<Set<string> | null>(null);
  const silentReloadRef = useRef(false);

  const loadFeed = useCallback(async (tab: FeedTab, requestedPage: number): Promise<FeedResult> => {
    const supabase = createClient();
    // 세션은 로컬에서 읽고 승인 여부는 잠시 재사용합니다(요청마다 auth 서버를 호출하지 않습니다). 최종 권한은 RLS가 판단합니다.
    const viewer = await getFollowViewer(supabase);
    if (!viewer) {
      return emptyResult(false);
    }

    // 구독 탭에서만 구독 목록이 필요합니다. 공개 가능한(승인된) 회원만 대상으로 삼아 구독 목록·숫자와 같은 기준을 씁니다.
    const followingIds = tab === "following" ? await fetchFollowingAuthorIds(supabase, viewer.userId) : [];
    if (tab === "following" && followingIds.length === 0) {
      return emptyResult(true, 0, viewer);
    }

    const columns = "id, author_id, board_type, title, content, created_at";
    const boardTypes = feedBoardTypes(tab);
    let currentPage = requestedPage;
    let total = 0;
    let limited = false;
    let feedPosts: RankedPost[] = [];

    if (tab === "popular") {
      // 최근 7일 최신 글(최대 POPULAR_CANDIDATE_LIMIT개)의 점수를 계산한 뒤 현재 페이지의 본문만 조회합니다.
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data: candidates, count, error: candidateError } = await supabase
        .from("posts")
        .select("id, created_at", { count: "exact" })
        .in("board_type", boardTypes)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(POPULAR_CANDIDATE_LIMIT);
      if (candidateError) throw candidateError;

      const candidateRows = (candidates ?? []) as { id: string; created_at: string }[];
      const candidateIds = candidateRows.map((row) => row.id);
      const [likeCounts, commentCounts] = candidateIds.length
        ? await Promise.all([
            fetchPostLikeCounts(supabase, candidateIds),
            countPostRows(supabase, "comments", candidateIds),
          ])
        : [{}, {}];

      const ranked = candidateRows
        .map((row) => {
          const likeCount = likeCounts[row.id] ?? 0;
          const commentCount = commentCounts[row.id] ?? 0;
          return {
            ...row,
            likeCount,
            commentCount,
            popularityScore: popularityScore(likeCount, commentCount),
          };
        })
        .sort(comparePopularity);

      total = ranked.length;
      limited = (count ?? total) > total;
      currentPage = clampPage(requestedPage, total);
      const pageRanked = paginate(ranked, currentPage);

      if (pageRanked.length > 0) {
        const { data: details, error: detailError } = await supabase
          .from("posts")
          .select(columns)
          .in("board_type", boardTypes)
          .in("id", pageRanked.map((row) => row.id));
        if (detailError) throw detailError;
        const detailById = new Map((details ?? []).map((post) => [post.id as string, post as Post]));
        feedPosts = pageRanked.flatMap((row) => {
          const detail = detailById.get(row.id);
          return detail
            ? [
                {
                  ...detail,
                  likeCount: row.likeCount,
                  commentCount: row.commentCount,
                  popularityScore: row.popularityScore,
                },
              ]
            : [];
        });
      }
    } else {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { from, to } = getPageRange(currentPage);
        const buildQuery = () =>
          supabase
            .from("posts")
            .select(columns, { count: "exact" })
            .in("board_type", boardTypes)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false });
        const authorChunks = splitAuthorIds(followingIds);

        let data: Post[] | null;
        if (tab === "following" && authorChunks.length > 1) {
          // 구독이 많으면 작성자 ID를 나눠 조회해 URL 길이 제한을 피하고, 앞쪽 행을 최신순으로 합쳐 같은 페이지를 만듭니다.
          const parts = await Promise.all(
            authorChunks.map((ids) => buildQuery().in("author_id", ids).range(0, to))
          );
          const merged = mergeFeedChunks(parts as FeedChunk<Post>[], from, to);
          data = merged.data;
          total = merged.count;
        } else {
          let query = buildQuery().range(from, to);
          if (tab === "following") query = query.in("author_id", followingIds);
          const { data: rows, count, error: postError } = await query;
          if (postError) throw postError;
          data = rows as Post[] | null;
          total = count ?? 0;
        }
        const lastPage = clampPage(currentPage, total);
        // 마지막 페이지를 넘어간 요청(글 삭제, 잘못된 주소)은 마지막 페이지로 한 번만 다시 조회합니다.
        if ((data ?? []).length === 0 && total > 0 && lastPage !== currentPage) {
          currentPage = lastPage;
          continue;
        }
        feedPosts = (data ?? []).map((post) => ({
          ...post,
          likeCount: 0,
          commentCount: 0,
          popularityScore: 0,
        }));
        break;
      }
    }

    if (feedPosts.length === 0) {
      return {
        ...emptyResult(true, followingIds.length, viewer),
        page: currentPage,
        total,
        candidateLimited: limited,
      };
    }

    const authorIds = Array.from(new Set(feedPosts.map((post) => post.author_id)));
    let names: Record<string, string> = {};
    // 구독 상태는 현재 페이지 작성자 전체를 한 번에 조회해 카드(FollowButton)에 넘깁니다. 실패하면 버튼이 각자 조회합니다.
    let followedIds: string[] | null = null;
    const [nameResult, followResult] = await Promise.allSettled([
      fetchPublicNicknames(authorIds),
      tab === "following" || !viewer.approved
        ? Promise.resolve(new Set(tab === "following" ? authorIds : []))
        : fetchFollowingSet(supabase, viewer.userId, authorIds),
    ]);
    if (nameResult.status === "fulfilled") names = nameResult.value;
    else console.warn("통합피드 닉네임 조회 실패:", nameResult.reason);
    if (followResult.status === "fulfilled") followedIds = Array.from(followResult.value);

    return {
      loggedIn: true,
      posts: feedPosts,
      followingCount: followingIds.length,
      publicNicknames: names,
      page: currentPage,
      total,
      candidateLimited: limited,
      viewer,
      followedIds,
    };
  }, []);

  const applyResult = useCallback(
    (result: FeedResult) => {
      setPosts(result.posts);
      setPublicNicknames(result.publicNicknames);
      setLoggedIn(result.loggedIn);
      setFollowingCount(result.followingCount);
      setTotalPosts(result.total);
      setCandidateLimited(result.candidateLimited);
      setViewer(result.viewer);
      setFollowedIds(result.followedIds ? new Set(result.followedIds) : null);
      if (result.page !== page) setPage(result.page, "replace");
    },
    [page, setPage]
  );

  useEffect(() => {
    if (!ready) return;
    let active = true;

    async function initialize() {
      // 구독 상태 변경 뒤의 갱신은 목록을 비우지 않고 조용히 다시 불러옵니다.
      const silent = silentReloadRef.current;
      silentReloadRef.current = false;
      if (!silent) setLoading(true);
      setErrorMessage("");
      try {
        const result = await loadFeed(activeTab, page);
        if (!active) return;
        applyResult(result);
      } catch (error) {
        if (active) {
          setPosts([]);
          setTotalPosts(0);
          setErrorMessage(
            error instanceof Error ? error.message : "피드를 불러오지 못했습니다."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void initialize();
    return () => { active = false; };
    // applyResult는 page에 의존하므로 page 변경 시 한 번만 다시 불러옵니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, page, ready, loadFeed, retryToken]);

  function changeTab(tab: FeedTab) {
    if (tab === activeTab) return;
    // 탭과 페이지 초기화를 한 번의 주소 변경으로 처리합니다.
    setSearchParams((params) => {
      if (tab === "all") params.delete("tab");
      else params.set("tab", tab);
      params.delete("page");
      return params;
    }, "push");
  }

  // 구독·구독 취소가 성공하면 같은 작성자의 다른 카드도 즉시 맞추고, 구독 탭에서는 목록을 다시 불러옵니다.
  function handleFollowChange(authorId: string, following: boolean) {
    setFollowedIds((previous) => {
      const next = new Set(previous ?? []);
      if (following) next.add(authorId);
      else next.delete(authorId);
      return next;
    });
    if (activeTab === "following") {
      silentReloadRef.current = true;
      setRetryToken((value) => value + 1);
    }
  }

  function changePage(next: number) {
    setPage(next);
    window.scrollTo({ top: 0 });
  }

  const totalPages = getTotalPages(totalPosts, POSTS_PER_PAGE);

  const Outer = embedded ? "section" : "main";
  const outerClass = embedded ? "mt-5" : "py-6";
  const cardClass = embedded
    ? "overflow-hidden"
    : "w-full overflow-hidden rounded-2xl bg-white shadow-sm";

  return (
    <Outer className={outerClass}>
      <div className={cardClass}>
        <header className={`border-b border-gray-100 ${gutter} ${embedded ? "" : "pt-7"}`}>
          {!embedded && (
            <Link href="/" className="text-xs font-bold tracking-widest text-blue-600">
              {BRAND_NAME}
            </Link>
          )}
          <div className="mt-2 flex items-center justify-between gap-3">
            <div>
              <Title className="text-2xl font-bold text-gray-900">
                통합피드
              </Title>
              <p className="mt-2 text-sm text-gray-500">회원들의 이야기가 모이는 공간</p>
            </div>
            <Link href="/board/free" className="rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white">
              글쓰기
            </Link>
          </div>
          <div className="mt-5 grid grid-cols-3 sm:mt-7">
            {([
              ["all", "전체"],
              ["following", "구독 중"],
              ["popular", "인기"],
            ] as const).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => changeTab(tab)}
                aria-pressed={activeTab === tab}
                className={
                  "min-h-11 border-b-2 py-3 text-sm font-semibold " +
                  (activeTab === tab
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500")
                }
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        <div className={`border-b border-gray-100 ${gutter} py-4`}>
          <span className="text-xs text-gray-500">
            {activeTab === "all"
              ? "전체 최신 게시글"
              : activeTab === "following"
                ? `내가 구독한 회원 ${followingCount}명`
                : "최근 7일 인기 게시글"}
            {loggedIn && totalPosts > 0 && ` · 총 ${totalPosts}개 · ${page}/${totalPages}페이지`}
          </span>
        </div>

        <GlobalNotices />

        {activeTab === "popular" && candidateLimited && (
          <p className={`${gutterX} mt-4 text-xs text-gray-500`}>
            최근 7일 글이 많아 최신 {POPULAR_CANDIDATE_LIMIT}개를 대상으로 순위를 계산했습니다.
          </p>
        )}

        {errorMessage && (
          <div role="alert" className={`${gutterX} mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-red-50 p-4 text-sm text-red-600`}>
            <p>{errorMessage}</p>
            <button
              type="button"
              onClick={() => setRetryToken((value) => value + 1)}
              disabled={loading}
              className="min-h-11 rounded-lg border border-red-200 bg-white px-4 text-sm font-semibold text-red-600 disabled:opacity-50"
            >
              다시 시도
            </button>
          </div>
        )}

        {loading ? (
          <p className="py-16 text-center text-gray-500">게시글을 불러오는 중입니다...</p>
        ) : !loggedIn && !errorMessage ? (
          <div className={`${gutter} py-16 text-center`}>
            <p className="text-gray-600">로그인 후 통합피드를 이용할 수 있습니다.</p>
            <Link href="/auth" className="mt-5 inline-block rounded-lg bg-blue-600 px-5 py-3 text-sm text-white">
              로그인하기
            </Link>
          </div>
        ) : errorMessage ? null : posts.length === 0 ? (
          <div className={`${gutter} py-16 text-center`}>
            {activeTab === "following" && followingCount === 0 ? (
              <>
                <p className="font-semibold text-gray-800">아직 구독한 회원이 없습니다.</p>
                <p className="mt-2 text-sm text-gray-500">
                  게시글 작성자의 프로필이나 게시글의 구독 버튼으로 마음에 드는 회원을 구독해 보세요.
                </p>
                <Link href="/board/free" className="mt-4 inline-block text-sm font-semibold text-blue-600">
                  자유게시판에서 회원 찾기
                </Link>
              </>
            ) : (
              <>
                <p className="font-semibold text-gray-800">
                  {activeTab === "following"
                    ? "구독한 회원의 게시글이 없습니다."
                    : activeTab === "popular"
                      ? "최근 7일 동안 작성된 게시글이 없습니다."
                      : "아직 게시글이 없습니다."}
                </p>
                <Link href="/board/free" className="mt-4 inline-block text-sm text-blue-600">
                  자유게시판 둘러보기
                </Link>
              </>
            )}
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {buildInfeedRows(posts, (page - 1) * POSTS_PER_PAGE).map((row) => {
              if (row.type === "ad") return <InfeedAdRow key={`infeed-ad-${row.slot}`} slot={row.slot} className={`${gutter} py-4`} />;
              const post = row.post;
              const postHref = boardPostHref(post.board_type, post.id);
              const linkClass = "block cursor-pointer rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600";

              return (
              <article key={post.id} className={`${gutter} py-6 transition-colors hover:bg-gray-50/50`}>
                <div className="flex items-start gap-3">
                  <Link
                    href={`/profile/${post.author_id}`}
                    tabIndex={-1}
                    aria-hidden="true"
                    className="shrink-0"
                  >
                    <AuthorAvatar userId={post.author_id} className="h-11 w-11" />
                  </Link>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={`/profile/${post.author_id}`}
                        className="inline-flex min-h-9 items-center text-sm font-semibold text-gray-900 hover:text-blue-600 hover:underline"
                      >
                        {publicNicknames[post.author_id] || "회원"}
                      </Link>
                      <MemberLevelBadge userId={post.author_id} />
                      <MemberHonorBadge userId={post.author_id} />
                    </div>
                    <p className="mt-1 text-xs text-gray-400">
                      {boardLabel(post.board_type)} · {formatDate(post.created_at)}
                    </p>
                  </div>
                </div>

                {/* 제목·미리보기는 '댓글 보기'와 같은 게시판 상세 경로로 이동 (좋아요·구독 버튼은 링크 밖, 링크 중첩 없음) */}
                <h2 className="mt-4 text-lg font-bold text-gray-900">
                  {postHref ? (
                    <Link href={postHref} className={`${linkClass} hover:text-blue-600`}>
                      {post.title}
                    </Link>
                  ) : (
                    post.title
                  )}
                </h2>
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7 text-gray-700">
                  {postHref ? (
                    <Link href={postHref} className={`${linkClass} hover:text-blue-600`}>
                      {post.content}
                    </Link>
                  ) : (
                    post.content
                  )}
                </p>

                {activeTab === "popular" && (
                  <p className="mt-3 text-xs text-gray-500">
                    좋아요 {post.likeCount}개 · 댓글 {post.commentCount}개
                  </p>
                )}

                <FollowButton
                  targetUserId={post.author_id}
                  viewer={followedIds ? viewer : undefined}
                  initialFollowing={followedIds ? followedIds.has(post.author_id) : undefined}
                  onChange={({ following }) => handleFollowChange(post.author_id, following)}
                />
                <div className="mt-3 flex flex-wrap items-center gap-5">
                  <PostLikeButton postId={post.id} />
                  {postHref && (
                    <Link
                      href={postHref}
                      className="text-sm font-medium text-blue-600 hover:underline"
                    >
                      댓글 보기
                    </Link>
                  )}
                </div>
              </article>
              );
            })}
          </div>
        )}

        {loggedIn && !loading && !errorMessage && (
          <div className={`${gutter} pb-6`}>
            <Pagination
              page={page}
              totalPages={totalPages}
              onPageChange={changePage}
            />
          </div>
        )}

        {!embedded && (
          <footer className="border-t border-gray-100 px-6 py-5 text-center text-xs text-gray-400">
            {BRAND_NAME}
          </footer>
        )}
      </div>
    </Outer>
  );
}
