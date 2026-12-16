"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import ActivityList from "@/components/ActivityList";
import { BRAND_NAME } from "@/config/brand";
import { ACTIVITY_TABS, parseActivityKind, type ActivityKind } from "@/lib/myActivity";
import { createClient } from "@/lib/supabase/client";
import { useDmAccess } from "@/lib/useDmAccess";
import { usePageParam } from "@/lib/usePageParam";

// 나의 공개 활동: 좋아요한 글 / 작성한 글 / 작성한 댓글. 로그인·승인 여부는 화면 안내용이며 실제 권한은 DB 가 다시 검사한다.
export default function MyActivityPage() {
  const supabase = useMemo(() => createClient(), []);
  const access = useDmAccess(supabase);
  const { page, setPage, ready, search, setSearchParams } = usePageParam();
  const [userId, setUserId] = useState("");
  const kind = parseActivityKind(new URLSearchParams(search).get("tab"));
  const approved = access.status === "member" && access.approved;

  useEffect(() => {
    if (!approved) return;
    let cancelled = false;
    supabase.auth
      .getUser()
      .then(({ data }) => {
        if (!cancelled) setUserId(data.user?.id ?? "");
      })
      .catch(() => {
        if (!cancelled) setUserId("");
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, approved]);

  function selectTab(next: ActivityKind) {
    if (next === kind) return;
    setSearchParams((params) => {
      if (next === "liked") params.delete("tab");
      else params.set("tab", next);
      params.delete("page");
      return params;
    });
  }

  return (
    <section className="w-full py-6">
      <p className="text-sm font-medium text-blue-600">{BRAND_NAME} / 나의 공간</p>
      <h1 className="mt-2 text-2xl font-bold text-gray-900 md:text-3xl">나의 활동</h1>
      <p className="mt-2 text-xs text-gray-500">
        공개 게시판의 활동만 보여 줍니다. 좋아요한 글은 본인에게만 보입니다.
      </p>

      {access.status === "loading" && (
        <p role="status" className="py-12 text-center text-gray-400">회원 정보를 확인하는 중입니다.</p>
      )}
      {access.status === "error" && (
        <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">
          회원 정보를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.
        </p>
      )}
      {access.status === "login_required" && (
        <div className="mt-6 rounded-xl border border-gray-200 p-6 text-center">
          <p className="text-gray-700">나의 활동은 로그인한 회원이 볼 수 있습니다.</p>
          <Link href="/auth" className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-5 font-semibold text-white">
            로그인하기
          </Link>
        </div>
      )}
      {access.status === "member" && !access.approved && (
        <div className="mt-6 rounded-xl border border-gray-200 p-4 text-sm text-gray-700">
          나의 활동은 이용 권한이 있는 회원만 볼 수 있습니다. 회원 권한 체계 정비 후 이용 방법을 안내합니다.
        </div>
      )}

      {approved && (
        <>
          <nav aria-label="나의 활동 탭" className="mt-5 flex flex-wrap gap-2">
            {ACTIVITY_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => selectTab(tab.key)}
                aria-current={kind === tab.key ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  kind === tab.key
                    ? "border-blue-600 bg-blue-50 text-blue-700"
                    : "border-gray-200 text-gray-600 hover:bg-gray-50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {ready && userId && (
            <ActivityList supabase={supabase} kind={kind} userId={userId} page={page} onPageChange={setPage} />
          )}
        </>
      )}
    </section>
  );
}
