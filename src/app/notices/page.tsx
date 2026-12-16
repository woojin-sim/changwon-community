"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatKst } from "@/lib/ads";
import { NOTICE_PAGE_SIZE, NOTICE_RPC, describeNoticeError, parseNoticeList, type NoticeList } from "@/lib/notices";
import { createClient } from "@/lib/supabase/client";

export default function NoticesPage() {
  const supabase = useMemo(() => createClient(), []);
  const [page, setPage] = useState(1);
  const [list, setList] = useState<NoticeList | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc(NOTICE_RPC.list, { p_page: page });
    const parsed = rpcError ? null : parseNoticeList(data);
    if (!parsed) {
      setError(rpcError ? describeNoticeError(rpcError) : "공지 목록 형식을 확인할 수 없습니다.");
      return;
    }
    setError("");
    setList(parsed);
  }, [supabase, page]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const pages = list ? Math.max(1, Math.ceil(list.total / NOTICE_PAGE_SIZE)) : 1;

  return (
    <section aria-labelledby="notices-title" className="rounded-xl bg-white p-4 sm:p-6">
      <h1 id="notices-title" className="text-xl font-bold text-gray-900">
        공지사항
      </h1>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {error}
        </p>
      ) : !list ? (
        <p className="mt-4 text-sm text-gray-500">불러오는 중...</p>
      ) : list.items.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">등록된 공지사항이 없습니다.</p>
      ) : (
        <ul className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-200">
          {list.items.map((item) => (
            <li key={item.id}>
              <Link href={`/notices/${item.id}`} className="flex min-h-11 flex-wrap items-center gap-2 px-4 py-3 text-sm hover:bg-gray-50">
                {item.isPinned ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">중요</span> : null}
                {item.isGlobal ? <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800">전체</span> : null}
                <span className="min-w-0 flex-1 truncate font-medium text-gray-900">{item.title}</span>
                <span className="text-xs text-gray-400">{formatKst(item.publishedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list && pages > 1 ? (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="min-h-11 rounded-full border border-gray-300 px-4 disabled:opacity-40">
            이전
          </button>
          <span>
            {page} / {pages}
          </span>
          <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="min-h-11 rounded-full border border-gray-300 px-4 disabled:opacity-40">
            다음
          </button>
        </div>
      ) : null}
    </section>
  );
}
