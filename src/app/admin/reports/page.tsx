"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  REPORT_RPC,
  REPORT_STATUSES,
  REPORT_TARGET_LABELS,
  describeReportAdminError,
  parseAdminReports,
  reportReasonLabel,
  reportStatusLabel,
  type AdminReportRow,
  type ReportStatus,
} from "@/lib/contentReports";
import ReportModerationPanel from "@/components/ReportModerationPanel";
import AdminNav from "@/components/AdminNav";

const PAGE_SIZE = 20;

type ReportEvent = { id: number; from_status: string; to_status: string; note: string | null; created_at: string };

// authorized 가 null 이면 권한 판단 전에 예외가 발생한 경우라 기존 값을 유지한다.
type ReportsResult = { authorized: boolean | null; error: string; rows: AdminReportRow[] | null };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR");
}

// 신고 목록 조회·상태 변경은 모두 SECURITY DEFINER RPC 가 midhigh_admins 로 다시 검사한다. 이 화면의 권한 확인은 안내용이다.
// 경고·활동 제한·숨김 조치는 ReportModerationPanel 이 신고 번호만 RPC 에 전달한다(대상은 서버가 결정).
export default function AdminReportsPage() {
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"" | ReportStatus>("");
  const [page, setPage] = useState(1);
  // 조회 조건이 바뀌면 해당 조건의 결과가 도착할 때까지 로딩 상태로 본다.
  const requestKey = `${statusFilter}|${page}`;
  const loading = loadedKey !== requestKey;
  const [rows, setRows] = useState<AdminReportRow[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [nextStatus, setNextStatus] = useState<Record<number, ReportStatus>>({});
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [events, setEvents] = useState<Record<number, ReportEvent[] | "loading">>({});

  const fetchReports = useCallback(async (): Promise<ReportsResult> => {
    try {
      const supabase = createClient();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { authorized: false, error: "로그인이 필요합니다.", rows: null };
      const { data: admin, error: adminError } = await supabase
        .from("midhigh_admins")
        .select("user_id")
        .eq("user_id", auth.user.id)
        .maybeSingle();
      if (adminError || !admin) return { authorized: false, error: "관리자 권한이 없습니다.", rows: null };
      const { data, error: rpcError } = await supabase.rpc(REPORT_RPC.adminList, {
        p_status: statusFilter === "" ? null : statusFilter,
        p_page: page,
      });
      if (rpcError) return { authorized: true, error: describeReportAdminError(rpcError), rows: null };
      return { authorized: true, error: "", rows: parseAdminReports(data) };
    } catch {
      return { authorized: null, error: describeReportAdminError(null), rows: null };
    }
  }, [statusFilter, page]);

  const applyResult = useCallback((key: string, result: ReportsResult) => {
    setError(result.error);
    if (result.authorized !== null) setAuthorized(result.authorized);
    if (result.rows) {
      setRows(result.rows);
      setTotal(result.rows[0]?.total_count ?? 0);
    }
    setLoadedKey(key);
  }, []);

  const load = useCallback(async () => {
    applyResult(`${statusFilter}|${page}`, await fetchReports());
  }, [applyResult, fetchReports, statusFilter, page]);

  useEffect(() => {
    let cancelled = false;
    const key = `${statusFilter}|${page}`;
    void fetchReports().then((result) => {
      if (!cancelled) applyResult(key, result);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchReports, applyResult, statusFilter, page]);

  // 조치 후 상태 표시만 갱신한다. 로딩 화면으로 바뀌면 열려 있는 조치 패널의 안내가 사라진다.
  const refreshRows = useCallback(async () => {
    const { data, error: rpcError } = await createClient().rpc(REPORT_RPC.adminList, {
      p_status: statusFilter === "" ? null : statusFilter,
      p_page: page,
    });
    if (rpcError) return;
    const parsed = parseAdminReports(data);
    setRows(parsed);
    setTotal(parsed[0]?.total_count ?? 0);
  }, [statusFilter, page]);

  async function changeStatus(row: AdminReportRow) {
    if (busyId !== null) return;
    const target = nextStatus[row.id] ?? row.status;
    const note = (notes[row.id] ?? "").trim();
    setBusyId(row.id);
    setError("");
    setMessage("");
    try {
      const { error: rpcError } = await createClient().rpc(REPORT_RPC.adminSetStatus, {
        p_report_id: row.id,
        p_status: target,
        p_note: note === "" ? null : note,
      });
      if (rpcError) {
        setError(describeReportAdminError(rpcError));
        return;
      }
      setMessage(`신고 #${row.id} 상태를 '${reportStatusLabel(target)}'(으)로 변경했습니다.`);
      setNotes((prev) => ({ ...prev, [row.id]: "" }));
      setEvents((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setLoadedKey(null);
      await load();
    } catch {
      setError(describeReportAdminError(null));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleEvents(row: AdminReportRow) {
    if (events[row.id]) {
      setEvents((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      return;
    }
    setEvents((prev) => ({ ...prev, [row.id]: "loading" }));
    const { data, error: rpcError } = await createClient().rpc(REPORT_RPC.adminEvents, { p_report_id: row.id });
    if (rpcError) {
      setError(describeReportAdminError(rpcError));
      setEvents((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      return;
    }
    setEvents((prev) => ({ ...prev, [row.id]: Array.isArray(data) ? (data as ReportEvent[]) : [] }));
  }

  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <Link href="/admin" className="text-sm font-semibold text-sky-700">← 관리자 홈</Link>
        <h1 className="mt-4 text-2xl font-bold text-stone-900">신고 관리</h1>
        <p className="mt-2 text-sm text-stone-600">접수된 게시글·댓글 신고를 확인하고 처리 상태를 기록합니다. 각 신고의 &lsquo;조치&rsquo;에서 경고·활동 제한·콘텐츠 숨김을 사유와 함께 실행합니다. 삭제는 하지 않습니다.</p>
        <Link href="/admin/appeals" className="mt-2 inline-block text-sm font-semibold text-sky-700">이의신청 검토 →</Link>

        {loading && <p role="status" className="mt-6 text-stone-500">불러오는 중...</p>}
        {error && <p role="alert" className="mt-6 text-red-600">{error}</p>}
        {message && <p role="status" className="mt-6 text-emerald-700">{message}</p>}

        {!loading && authorized && (
          <div className="mt-6">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="report-status-filter" className="text-sm font-medium text-stone-700">상태</label>
              <select
                id="report-status-filter"
                value={statusFilter}
                onChange={(event) => {
                  setPage(1);
                  setStatusFilter(event.target.value as "" | ReportStatus);
                }}
                className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm"
              >
                <option value="">전체</option>
                {REPORT_STATUSES.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
              <span className="text-sm text-stone-500">총 {total}건</span>
            </div>

            {rows.length === 0 ? (
              <p className="mt-6 rounded-xl bg-stone-50 p-6 text-stone-500">신고 내역이 없습니다.</p>
            ) : (
              <ul className="mt-4 space-y-4">
                {rows.map((row) => {
                  const history = events[row.id];
                  return (
                    <li key={row.id} data-testid="admin-report" className="rounded-xl border border-stone-200 p-4">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-stone-900">#{row.id}</span>
                        <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-800">{REPORT_TARGET_LABELS[row.target_type]}</span>
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-stone-700">{reportReasonLabel(row.reason)}</span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">{reportStatusLabel(row.status)}</span>
                        <span className="text-stone-500">{formatDate(row.created_at)}</span>
                      </div>
                      {row.target_title && <p className="mt-2 break-words text-sm font-medium text-stone-800">{row.target_title}</p>}
                      <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 text-sm text-stone-700">{row.target_excerpt}</p>
                      {row.detail && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-stone-600">신고 설명: {row.detail}</p>}
                      {row.resolution_note && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-stone-600">처리 사유: {row.resolution_note}</p>}

                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <div>
                          <label htmlFor={`report-next-${row.id}`} className="block text-xs text-stone-500">변경할 상태</label>
                          <select
                            id={`report-next-${row.id}`}
                            value={nextStatus[row.id] ?? row.status}
                            onChange={(event) => setNextStatus((prev) => ({ ...prev, [row.id]: event.target.value as ReportStatus }))}
                            className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm"
                          >
                            {REPORT_STATUSES.map((item) => (
                              <option key={item.value} value={item.value}>{item.label}</option>
                            ))}
                          </select>
                        </div>
                        <div className="min-w-48 flex-1">
                          <label htmlFor={`report-note-${row.id}`} className="block text-xs text-stone-500">처리 사유 (완료·기각·재개 시 필수)</label>
                          <input
                            id={`report-note-${row.id}`}
                            type="text"
                            maxLength={500}
                            value={notes[row.id] ?? ""}
                            onChange={(event) => setNotes((prev) => ({ ...prev, [row.id]: event.target.value }))}
                            className="min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => changeStatus(row)}
                          className="min-h-11 rounded-xl bg-sky-700 px-4 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          {busyId === row.id ? "저장 중..." : "상태 저장"}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleEvents(row)}
                          className="min-h-11 rounded-xl border border-stone-200 px-4 text-sm text-stone-700 hover:bg-stone-50"
                        >
                          {history ? "이력 닫기" : "처리 이력"}
                        </button>
                      </div>

                      {history === "loading" && <p className="mt-3 text-sm text-stone-500">불러오는 중...</p>}
                      {Array.isArray(history) && (
                        <ul className="mt-3 space-y-1 text-sm text-stone-600">
                          {history.length === 0 && <li>처리 이력이 없습니다.</li>}
                          {history.map((event) => (
                            <li key={event.id}>
                              {formatDate(event.created_at)} · {reportStatusLabel(event.from_status)} → {reportStatusLabel(event.to_status)}
                              {event.note ? ` · ${event.note}` : ""}
                            </li>
                          ))}
                        </ul>
                      )}

                      <ReportModerationPanel report={row} onChanged={refreshRows} />
                    </li>
                  );
                })}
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
