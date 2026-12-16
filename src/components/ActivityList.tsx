"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import Pagination from "@/components/Pagination";
import AuthorAvatar from "@/components/AuthorAvatar";
import { fetchDmNicknames } from "@/lib/directMessages";
import {
  activityTotalPages,
  describeActivityError,
  fetchLikedPosts,
  fetchPublicComments,
  fetchPublicPosts,
  type ActivityItem,
  type ActivityKind,
} from "@/lib/myActivity";

type State = { key: string; items: ActivityItem[]; total: number; names: Record<string, string>; error: string };

const EMPTY_TEXT: Record<ActivityKind, string> = {
  liked: "좋아요한 공개 게시글이 없습니다.",
  posts: "작성한 공개 게시글이 없습니다.",
  comments: "작성한 공개 댓글이 없습니다.",
};

function formatDate(value: string) {
  return new Date(value).toLocaleDateString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" });
}

// 활동 목록 한 종류를 그리는 재사용 컴포넌트(내 공간, 이후 STEP 51 프로필). 페이지 번호는 부모가 소유한다.
// userId 는 posts/comments 조회 대상이며, liked 는 DB 가 로그인한 본인 기준으로만 조회하므로 사용하지 않는다.
export default function ActivityList({
  supabase,
  kind,
  userId,
  page,
  onPageChange,
}: {
  supabase: SupabaseClient;
  kind: ActivityKind;
  userId: string;
  page: number;
  onPageChange: (page: number, mode?: "push" | "replace") => void;
}) {
  const [state, setState] = useState<State | null>(null);
  const key = `${kind}:${userId}:${page}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result =
          kind === "liked"
            ? await fetchLikedPosts(supabase, page)
            : kind === "posts"
              ? await fetchPublicPosts(supabase, userId, page)
              : await fetchPublicComments(supabase, userId, page);
        if (cancelled) return;
        // 목록이 줄어 현재 페이지가 범위를 벗어나면 마지막 페이지로 보정한다.
        if (result.page !== page) {
          onPageChange(result.page, "replace");
          return;
        }
        const authorIds = result.items.flatMap((item) => (item.authorId ? [item.authorId] : []));
        const names = await fetchDmNicknames(supabase, authorIds).catch(() => ({}));
        if (!cancelled) setState({ key, items: result.items, total: result.total, names, error: "" });
      } catch (error) {
        if (!cancelled) setState({ key, items: [], total: 0, names: {}, error: describeActivityError(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, kind, userId, page, key, onPageChange]);

  const loading = state === null || state.key !== key;
  const totalPages = activityTotalPages(state?.total ?? 0);

  // 탭이 바뀌었거나 이전 요청이 오류였다면 이전 결과를 보여주지 않고 로딩 상태로 둔다.
  if (state === null || (loading && (!state.key.startsWith(`${kind}:`) || state.error))) {
    return <p role="status" className="py-12 text-center text-gray-400">불러오는 중입니다.</p>;
  }
  if (state.error) {
    return <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">{state.error}</p>;
  }

  return (
    <div aria-busy={loading}>
      {state.items.length === 0 && !loading ? (
        <p className="py-12 text-center text-gray-500">{EMPTY_TEXT[kind]}</p>
      ) : (
        <ul className="mt-6 space-y-3">
          {state.items.map((item) => (
            <li key={item.key} className="rounded-xl border border-gray-200 p-4">
              {item.href ? (
                <Link
                  href={item.href}
                  className="break-words font-semibold text-gray-900 hover:text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  {item.title}
                </Link>
              ) : (
                <span className="break-words font-semibold text-gray-900">{item.title}</span>
              )}
              {item.excerpt && (
                <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-gray-600">{item.excerpt}</p>
              )}
              <p className="mt-2 text-xs text-gray-400">
                {item.boardLabel}
                {item.authorId && state.names[item.authorId] ? (
                  <>
                    {" · "}
                    <Link
                      href={`/profile/${item.authorId}`}
                      className="inline-flex min-h-9 items-center gap-1.5 align-middle hover:text-blue-600 hover:underline"
                    >
                      <AuthorAvatar userId={item.authorId} className="h-5 w-5" />
                      {state.names[item.authorId]}
                    </Link>
                  </>
                ) : null}
                {item.createdAt ? ` · ${item.datePrefix ?? ""}${formatDate(item.createdAt)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="mt-6">
          <Pagination page={page} totalPages={totalPages} disabled={loading} onPageChange={(next) => onPageChange(next)} />
        </div>
      )}
    </div>
  );
}
