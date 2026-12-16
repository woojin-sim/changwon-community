"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import MessagesFrame from "@/components/MessagesFrame";
import Pagination from "@/components/Pagination";
import {
  DM_PAGE_SIZE,
  DM_RPC,
  describeDmError,
  dmDetailHref,
  fetchDmNicknames,
  isDmListRow,
  type DmBox,
  type DmListRow,
} from "@/lib/directMessages";
import { getTotalPages } from "@/lib/pagination";
import { createClient } from "@/lib/supabase/client";
import { useDmAccess } from "@/lib/useDmAccess";
import { usePageParam } from "@/lib/usePageParam";

type ListState = { key: string; rows: DmListRow[]; names: Record<string, string>; error: string };

function formatDate(date: string) {
  return new Date(date).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function MessageBoxPage({ box }: { box: DmBox }) {
  const supabase = useMemo(() => createClient(), []);
  const access = useDmAccess(supabase);
  const { page, setPage, ready } = usePageParam();
  const [list, setList] = useState<ListState | null>(null);

  const key = ready && access.status === "member" && access.approved ? `${box}:${page}` : null;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    const requestedPage = Number(key.split(":")[1]);
    (async () => {
      try {
        const { data, error } = await supabase.rpc(DM_RPC.list, { p_box: box, p_page: requestedPage });
        if (cancelled) return;
        if (error || !Array.isArray(data) || !data.every(isDmListRow)) {
          setList({ key, rows: [], names: {}, error: describeDmError(error) });
          return;
        }
        if (data.length === 0 && requestedPage > 1) {
          setPage(requestedPage - 1, "replace");
          return;
        }
        const names = await fetchDmNicknames(supabase, data.map((row) => row.other_id)).catch(() => ({}));
        if (!cancelled) setList({ key, rows: data, names, error: "" });
      } catch {
        if (!cancelled) setList({ key, rows: [], names: {}, error: describeDmError(null) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, box, key, setPage]);

  const pending = key !== null && list?.key !== key;
  const rows = list?.rows ?? [];
  const totalPages = getTotalPages(rows[0]?.total_count ?? 0, DM_PAGE_SIZE);
  const peerLabel = box === "inbox" ? "보낸 사람" : "받는 사람";

  return (
    <MessagesFrame title={box === "inbox" ? "받은 쪽지함" : "보낸 쪽지함"} active={box} access={access}>
      {list?.error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{list.error}</p>
      )}
      {key !== null && list === null ? (
        <p role="status" className="py-12 text-center text-gray-400">불러오는 중입니다.</p>
      ) : rows.length === 0 && !list?.error ? (
        <p className="py-12 text-center text-gray-500">
          {box === "inbox" ? "받은 쪽지가 없습니다." : "보낸 쪽지가 없습니다."}
        </p>
      ) : (
        <ul aria-busy={pending} className="mt-6 space-y-3">
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                href={dmDetailHref(row.id)}
                className="block rounded-xl border border-gray-200 p-4 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-500">
                  <span className="font-semibold text-gray-900">
                    <span className="sr-only">{peerLabel}: </span>
                    {list?.names[row.other_id] ?? "회원"}
                  </span>
                  <span>{formatDate(row.created_at)}</span>
                  {row.is_unread === true && <span className="font-semibold text-red-600">새 쪽지</span>}
                </span>
                <span className={`mt-2 block break-words text-base ${row.is_unread === true ? "font-semibold text-gray-900" : "text-gray-700"}`}>
                  {row.preview}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="mt-6">
          <Pagination page={page} totalPages={totalPages} disabled={pending} onPageChange={(next) => setPage(next)} />
        </div>
      )}
    </MessagesFrame>
  );
}
