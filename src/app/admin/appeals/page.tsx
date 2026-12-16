"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import AdminNav from "@/components/AdminNav";
import {
  APPEAL_STATUS_LABELS,
  MODERATION_RPC,
  SANCTION_STATUS_LABELS,
  describeModerationError,
  parseAdminAppeals,
  sanctionDurationLabel,
  sanctionKindLabel,
  validateHideReason,
  type AdminAppealRow,
} from "@/lib/moderation";

const PAGE_SIZE = 20;

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR");
}

// 이의신청 목록·결정은 RPC 가 midhigh_admins 로 다시 검사한다. 인용하면 해당 제재가 DB 에서 함께 해제된다.
export default function AdminAppealsPage() {
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [status, setStatus] = useState<"open" | "accepted" | "rejected" | "">("open");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<AdminAppealRow[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        setAuthorized(false);
        setError("로그인이 필요합니다.");
        return;
      }
      const { data: admin, error: adminError } = await supabase
        .from("midhigh_admins")
        .select("user_id")
        .eq("user_id", auth.user.id)
        .maybeSingle();
      if (adminError || !admin) {
        setAuthorized(false);
        setError("관리자 권한이 없습니다.");
        return;
      }
      setAuthorized(true);
      const { data, error: rpcError } = await supabase.rpc(MODERATION_RPC.appealList, {
        p_status: status === "" ? null : status,
        p_page: page,
      });
      if (rpcError) {
        setError(describeModerationError(rpcError));
        return;
      }
      setRows(parseAdminAppeals(data));
    } catch {
      setError(describeModerationError(null));
    } finally {
      setLoading(false);
    }
  }, [status, page]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function decide(row: AdminAppealRow, decision: "accepted" | "rejected") {
    if (busyId !== null) return;
    const note = notes[row.id] ?? "";
    const problem = validateHideReason(note);
    if (problem) {
      setError(`검토 의견을 입력해 주세요. ${problem}`);
      return;
    }
    setBusyId(row.id);
    setError("");
    setMessage("");
    try {
      const { error: rpcError } = await createClient().rpc(MODERATION_RPC.appealDecide, {
        p_appeal_id: row.id,
        p_decision: decision,
        p_note: note.trim(),
      });
      if (rpcError) {
        setError(describeModerationError(rpcError));
        return;
      }
      setMessage(decision === "accepted" ? "인용했습니다. 해당 제재가 해제되었습니다." : "기각했습니다.");
      await load();
    } catch {
      setError(describeModerationError(null));
    } finally {
      setBusyId(null);
    }
  }

  const total = rows[0]?.total_count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <Link href="/admin/reports" className="text-sm font-semibold text-sky-700">← 신고 관리</Link>
        <h1 className="mt-4 text-2xl font-bold text-stone-900">제재 이의신청</h1>
        <p className="mt-2 text-sm text-stone-600">회원이 제출한 이의신청을 검토합니다. 신고자 정보는 표시되지 않으며 회원에게 공개되지 않습니다.</p>

        {loading && <p role="status" className="mt-6 text-stone-500">불러오는 중...</p>}
        {error && <p role="alert" className="mt-6 text-red-600">{error}</p>}
        {message && <p role="status" className="mt-6 text-emerald-700">{message}</p>}

        {!loading && authorized && (
          <div className="mt-6">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="appeal-status-filter" className="text-sm font-medium text-stone-700">상태</label>
              <select
                id="appeal-status-filter"
                value={status}
                onChange={(event) => {
                  setPage(1);
                  setStatus(event.target.value as typeof status);
                }}
                className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm"
              >
                <option value="">전체</option>
                <option value="open">검토 대기</option>
                <option value="accepted">인용</option>
                <option value="rejected">기각</option>
              </select>
              <span className="text-sm text-stone-500">총 {total}건</span>
            </div>

            {rows.length === 0 ? (
              <p className="mt-6 rounded-xl bg-stone-50 p-6 text-stone-500">이의신청이 없습니다.</p>
            ) : (
              <ul className="mt-4 space-y-4">
                {rows.map((row) => (
                  <li key={row.id} data-testid="admin-appeal" className="rounded-xl border border-stone-200 p-4 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-stone-900">이의 #{row.id}</span>
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">{APPEAL_STATUS_LABELS[row.status] ?? row.status}</span>
                      <span className="text-stone-500">{formatDate(row.created_at)}</span>
                    </div>
                    <p className="mt-2 text-stone-700">
                      회원: {row.member_nickname ?? "(탈퇴·미설정)"} · 제재 #{row.sanction_id} {sanctionKindLabel(row.kind)}
                      {row.duration_code ? `(${sanctionDurationLabel(row.duration_code)})` : ""} · {SANCTION_STATUS_LABELS[row.sanction_status] ?? row.sanction_status}
                      {row.source_report_id ? ` · 신고 #${row.source_report_id}` : ""}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-stone-600">제재 사유: {row.sanction_reason}</p>
                    <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 text-stone-700">{row.message}</p>
                    {row.decision_note && <p className="mt-2 whitespace-pre-wrap break-words text-stone-600">검토 의견: {row.decision_note} ({formatDate(row.decided_at)})</p>}

                    {row.status === "open" && (
                      <div className="mt-3 space-y-2">
                        <label htmlFor={`appeal-note-${row.id}`} className="block text-xs text-stone-500">검토 의견 (필수 · 회원에게 안내됩니다)</label>
                        <input
                          id={`appeal-note-${row.id}`}
                          type="text"
                          maxLength={500}
                          value={notes[row.id] ?? ""}
                          onChange={(event) => setNotes((prev) => ({ ...prev, [row.id]: event.target.value }))}
                          className="min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => decide(row, "accepted")}
                            className="min-h-11 rounded-xl bg-sky-700 px-4 font-semibold text-white disabled:opacity-50"
                          >
                            인용(제재 해제)
                          </button>
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => decide(row, "rejected")}
                            className="min-h-11 rounded-xl border border-stone-300 px-4 disabled:opacity-50"
                          >
                            기각
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-6 flex items-center justify-between">
              <button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)} className="min-h-11 rounded-xl border border-stone-200 px-4 text-sm disabled:opacity-40">이전</button>
              <span className="text-sm text-stone-500">{page} / {lastPage}</span>
              <button type="button" disabled={page >= lastPage} onClick={() => setPage((value) => value + 1)} className="min-h-11 rounded-xl border border-stone-200 px-4 text-sm disabled:opacity-40">다음</button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
