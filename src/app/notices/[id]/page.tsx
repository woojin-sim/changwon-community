"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import RichContentView from "@/components/RichContentView";
import { formatKst } from "@/lib/ads";
import { NOTICE_RPC, describeNoticeError, parseNoticeDetail, type NoticeDetail } from "@/lib/notices";
import { createClient } from "@/lib/supabase/client";

export default function NoticeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const supabase = useMemo(() => createClient(), []);
  const [notice, setNotice] = useState<NoticeDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const numeric = /^\d{1,15}$/.test(id) ? Number(id) : null;
      if (numeric === null) {
        if (!cancelled) setError("공지사항을 찾을 수 없습니다.");
        return;
      }
      const { data, error: rpcError } = await supabase.rpc(NOTICE_RPC.get, { p_id: numeric });
      if (cancelled) return;
      const parsed = rpcError ? null : parseNoticeDetail(data);
      if (!parsed) {
        setError(rpcError ? describeNoticeError(rpcError) : "공지 형식을 확인할 수 없습니다.");
        return;
      }
      setNotice(parsed);
    })();
    return () => {
      cancelled = true;
    };
  }, [id, supabase]);

  return (
    <article className="rounded-xl bg-white p-4 sm:p-6">
      <Link href="/notices" className="text-sm font-semibold text-sky-700">
        ← 공지사항 목록
      </Link>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {error}
        </p>
      ) : !notice ? (
        <p className="mt-4 text-sm text-gray-500">불러오는 중...</p>
      ) : (
        <>
          <h1 className="mt-3 text-xl font-bold text-gray-900">
            {notice.isPinned ? <span className="mr-2 rounded-full bg-violet-100 px-2 py-0.5 align-middle text-xs font-semibold text-violet-800">중요</span> : null}
            {notice.title}
          </h1>
          <p className="mt-1 text-xs text-gray-400">{formatKst(notice.publishedAt)}</p>
          <div className="mt-5">
            <RichContentView doc={notice.contentRich} />
          </div>
        </>
      )}
    </article>
  );
}
