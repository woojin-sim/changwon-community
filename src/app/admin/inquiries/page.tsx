"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AdminNav from "@/components/AdminNav";
import { formatKst } from "@/lib/ads";
import {
  INQUIRY_ANSWER_MAX,
  INQUIRY_CATEGORIES,
  INQUIRY_EVENT_LABELS,
  INQUIRY_MEMO_MAX,
  INQUIRY_RPC,
  INQUIRY_STATUSES,
  categoryLabel,
  describeInquiryError,
  parseAdminInquiries,
  parseAdminInquiry,
  statusLabel,
  type AdminInquiryDetail,
  type AdminInquiryList,
} from "@/lib/inquiries";
import { createClient } from "@/lib/supabase/client";
import { useAdminGate } from "@/lib/useAdminGate";

const PAGE_SIZE = 20;
const STATUS_TONE: Record<string, string> = {
  open: "bg-amber-100 text-amber-800",
  in_progress: "bg-sky-100 text-sky-800",
  answered: "bg-emerald-100 text-emerald-800",
};

// 문의 접수·답변 관리. 답변은 '답변 완료'일 때만 회원에게 보이고, 내부 메모는 회원 RPC 응답에 포함되지 않는다.
export default function AdminInquiriesPage() {
  const gate = useAdminGate();
  const supabase = useMemo(() => createClient(), []);
  const [status, setStatus] = useState("open");
  const [category, setCategory] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<AdminInquiryList | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<AdminInquiryDetail | null>(null);
  const [newStatus, setNewStatus] = useState("in_progress");
  const [answer, setAnswer] = useState("");
  const [memo, setMemo] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc(INQUIRY_RPC.adminList, {
      p_status: status || null,
      p_category: category || null,
      p_search: search || null,
      p_page: page,
    });
    const parsed = rpcError ? null : parseAdminInquiries(data);
    if (!parsed) {
      setError(rpcError ? describeInquiryError(rpcError) : "문의 목록 형식을 확인할 수 없습니다.");
      return;
    }
    setError("");
    setList(parsed);
  }, [supabase, status, category, search, page]);

  useEffect(() => {
    if (gate.status !== "ok") return;
    void Promise.resolve().then(load);
  }, [gate.status, load]);

  async function open(id: number) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setError("");
    setMessage("");
    const { data, error: rpcError } = await supabase.rpc(INQUIRY_RPC.adminGet, { p_id: id });
    const parsed = rpcError ? null : parseAdminInquiry(data);
    if (!parsed) {
      setError(rpcError ? describeInquiryError(rpcError) : "문의 형식을 확인할 수 없습니다.");
      return;
    }
    setDetail(parsed);
    setNewStatus(parsed.status);
    setAnswer(parsed.answer ?? "");
    setMemo(parsed.adminMemo ?? "");
  }

  async function update() {
    if (!detail || saving) return;
    if (newStatus === "answered" && answer.trim().length < 2) {
      setError("답변 완료로 바꾸려면 답변 내용을 2자 이상 입력해야 합니다.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(INQUIRY_RPC.adminUpdate, {
      p_id: detail.id,
      p_status: newStatus,
      p_answer: answer.trim() || null,
      p_memo: memo.trim() || null,
    });
    setSaving(false);
    if (rpcError) {
      setError(describeInquiryError(rpcError));
      return;
    }
    setMessage(newStatus === "answered" ? "답변을 등록했습니다. 회원이 '내 문의'에서 확인할 수 있습니다." : "저장했습니다.");
    setOpenId(null);
    await load();
  }

  const pages = list ? Math.max(1, Math.ceil(list.total / PAGE_SIZE)) : 1;
  const selectClass = "min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm";

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <h1 className="text-2xl font-bold text-stone-900">회원 문의 관리</h1>
        <p className="mt-2 text-sm text-stone-600">회원이 접수한 문의를 확인하고 답변합니다. 내부 메모는 회원에게 보이지 않으며, 답변은 &lsquo;답변 완료&rsquo;로 저장할 때 회원에게 공개됩니다.</p>

        {gate.status === "loading" ? <p className="mt-6 text-sm text-stone-500">권한을 확인하는 중...</p> : null}
        {gate.status === "denied" ? (
          <p role="alert" className="mt-6 text-sm text-red-700">
            {gate.message}
          </p>
        ) : null}

        {gate.status === "ok" ? (
          <>
            <form
              className="mt-6 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setPage(1);
                setSearch(searchInput.trim());
              }}
            >
              <select aria-label="상태" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className={selectClass}>
                <option value="">전체 상태</option>
                {INQUIRY_STATUSES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
              <select aria-label="유형" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} className={selectClass}>
                <option value="">전체 유형</option>
                {INQUIRY_CATEGORIES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
              <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="제목·내용 검색" aria-label="검색어" maxLength={50} className={`${selectClass} min-w-0 flex-1`} />
              <button type="submit" className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white">
                검색
              </button>
            </form>

            {error ? (
              <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
                {error}
              </p>
            ) : null}
            {message ? (
              <p role="status" className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                {message}
              </p>
            ) : null}

            {!list ? <p className="mt-4 text-sm text-stone-500">불러오는 중...</p> : null}
            {list && list.items.length === 0 ? <p className="mt-4 text-sm text-stone-500">조건에 맞는 문의가 없습니다.</p> : null}
            <ul className="mt-4 space-y-2">
              {list?.items.map((item) => (
                <li key={item.id} className="rounded-xl border border-stone-200">
                  <button type="button" onClick={() => void open(item.id)} aria-expanded={openId === item.id} className="flex min-h-11 w-full flex-wrap items-center gap-2 px-4 py-3 text-left text-sm">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[item.status] ?? "bg-stone-200 text-stone-700"}`}>{statusLabel(item.status)}</span>
                    <span className="text-xs text-stone-500">{categoryLabel(item.category)}</span>
                    <span className="min-w-0 flex-1 truncate font-medium text-stone-900">{item.title}</span>
                    <span className="text-xs text-stone-500">{item.memberNickname ?? "탈퇴 회원"}</span>
                    <span className="text-xs text-stone-400">{formatKst(item.createdAt)}</span>
                  </button>
                  {openId === item.id ? (
                    <div className="space-y-3 border-t border-stone-100 bg-stone-50 px-4 py-4 text-sm">
                      {!detail ? (
                        <p className="text-stone-500">불러오는 중...</p>
                      ) : (
                        <>
                          <p className="whitespace-pre-wrap break-words text-stone-800">{detail.body}</p>
                          <label className="block text-sm font-medium text-stone-800">
                            상태
                            <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)} className={`${selectClass} mt-1 block w-full`}>
                              {INQUIRY_STATUSES.map((s) => (
                                <option key={s.value} value={s.value}>
                                  {s.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block text-sm font-medium text-stone-800">
                            회원에게 보낼 답변 (답변 완료일 때 공개)
                            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={INQUIRY_ANSWER_MAX} rows={5} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm" />
                          </label>
                          <label className="block text-sm font-medium text-stone-800">
                            내부 메모 (회원에게 보이지 않음)
                            <textarea value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={INQUIRY_MEMO_MAX} rows={3} className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm" />
                          </label>
                          <button type="button" onClick={() => void update()} disabled={saving} className="min-h-11 rounded-full bg-sky-700 px-5 text-sm font-semibold text-white disabled:opacity-50">
                            {saving ? "저장 중..." : "저장"}
                          </button>
                          {detail.events.length > 0 ? (
                            <ul className="divide-y divide-stone-200 rounded-lg bg-white text-xs text-stone-600">
                              {detail.events.map((event, index) => (
                                <li key={`${event.createdAt}-${index}`} className="px-3 py-2">
                                  {formatKst(event.createdAt)} · {INQUIRY_EVENT_LABELS[event.action] ?? event.action}
                                  {event.note ? ` · ${event.note}` : ""}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            {list && pages > 1 ? (
              <div className="mt-4 flex items-center justify-center gap-3 text-sm">
                <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="min-h-11 rounded-full border border-stone-300 px-4 disabled:opacity-40">
                  이전
                </button>
                <span>
                  {page} / {pages}
                </span>
                <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="min-h-11 rounded-full border border-stone-300 px-4 disabled:opacity-40">
                  다음
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        <Link href="/admin" className="mt-8 inline-block text-sm font-semibold text-sky-700">
          ← 운영 대시보드
        </Link>
      </div>
    </main>
  );
}
