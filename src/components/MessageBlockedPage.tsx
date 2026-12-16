"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import MessagesFrame from "@/components/MessagesFrame";
import { DM_RPC, describeDmError, fetchDmNicknames, isDmBlockedMember, type DmBlockedMember } from "@/lib/directMessages";
import { createClient } from "@/lib/supabase/client";
import { useDmAccess } from "@/lib/useDmAccess";

type BlockedState = { rows: DmBlockedMember[]; names: Record<string, string>; error: string };

export default function MessageBlockedPage() {
  const supabase = useMemo(() => createClient(), []);
  const access = useDmAccess(supabase);
  const approved = access.status === "member" && access.approved;
  const [state, setState] = useState<BlockedState | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!approved) return;
    let cancelled = false;
    (async () => {
      try {
        // 차단 목록은 dm_block_list 가 auth.uid() 기준으로 본인이 건 차단만 돌려준다.
        const { data, error } = await supabase.rpc(DM_RPC.blockList);
        if (cancelled) return;
        if (error || !Array.isArray(data) || !data.every(isDmBlockedMember)) {
          setState({ rows: [], names: {}, error: describeDmError(error) });
          return;
        }
        const names = await fetchDmNicknames(supabase, data.map((row) => row.member_id)).catch(() => ({}));
        if (!cancelled) setState({ rows: data, names, error: "" });
      } catch {
        if (!cancelled) setState({ rows: [], names: {}, error: describeDmError(null) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, approved]);

  async function unblock(memberId: string) {
    if (busyId) return;
    setBusyId(memberId);
    setMessage("");
    try {
      const { error } = await supabase.rpc(DM_RPC.unblock, { p_member_id: memberId });
      if (error) {
        setMessage(describeDmError(error));
        return;
      }
      setState((prev) => (prev ? { ...prev, rows: prev.rows.filter((row) => row.member_id !== memberId) } : prev));
      setMessage("차단을 해제했습니다.");
    } catch {
      setMessage(describeDmError(null));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <MessagesFrame title="차단 목록" active="blocked" access={access}>
      <p className="mt-4 text-sm text-gray-500">
        차단한 회원과는 서로 새 쪽지를 보낼 수 없습니다(나도 보낼 수 없음). 차단 사실은 상대방에게 알려지지 않으며, 기존 쪽지는 유지됩니다.
      </p>
      {message && <p role="status" className="mt-3 rounded-lg bg-gray-50 p-3 text-sm text-gray-700">{message}</p>}
      {state?.error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{state.error}</p>}
      {state === null ? (
        <p role="status" className="py-12 text-center text-gray-400">불러오는 중입니다.</p>
      ) : state.rows.length === 0 && !state.error ? (
        <p className="py-12 text-center text-gray-500">차단한 회원이 없습니다.</p>
      ) : (
        <ul className="mt-6 space-y-3">
          {state.rows.map((row) => (
            <li key={row.member_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 p-4">
              <Link
                href={`/profile/${row.member_id}`}
                className="inline-flex min-h-11 min-w-0 items-center break-words font-semibold text-gray-900 hover:text-blue-600 hover:underline"
              >
                {state.names[row.member_id] ?? "회원"}
              </Link>
              <button
                type="button"
                onClick={() => unblock(row.member_id)}
                disabled={busyId !== null}
                className="inline-flex min-h-11 items-center rounded-xl border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyId === row.member_id ? "처리 중..." : "차단 해제"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </MessagesFrame>
  );
}
