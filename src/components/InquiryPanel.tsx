"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  INQUIRY_BODY_MAX,
  INQUIRY_RPC,
  INQUIRY_TITLE_MAX,
  categoryLabel,
  describeInquiryError,
  parseMyInquiries,
  parseMyInquiry,
  statusLabel,
  validateInquiry,
  type InquiryCategory,
  type MyInquiryDetail,
  type MyInquiryList,
} from "@/lib/inquiries";
import { formatKst } from "@/lib/ads";
import { createClient } from "@/lib/supabase/client";

const STATUS_TONE: Record<string, string> = {
  open: "bg-amber-100 text-amber-800",
  in_progress: "bg-sky-100 text-sky-800",
  answered: "bg-emerald-100 text-emerald-800",
};

// 불편·건의 탭의 문의 작성과 '내 문의·답변' 목록. 본인 문의만 RPC 가 돌려주며 관리자 내부 메모는 응답에 없다.
export default function InquiryPanel({ category, label }: { category: InquiryCategory; label: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [list, setList] = useState<MyInquiryList | null>(null);
  const [listError, setListError] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<MyInquiryDetail | null>(null);
  const [detailError, setDetailError] = useState("");

  const load = useCallback(
    async (nextPage: number) => {
      const { data, error } = await supabase.rpc(INQUIRY_RPC.listMine, { p_page: nextPage });
      if (error) {
        setListError(describeInquiryError(error));
        setList(null);
        return;
      }
      const parsed = parseMyInquiries(data);
      setListError(parsed ? "" : "문의 목록 형식을 확인할 수 없습니다.");
      setList(parsed);
    },
    [supabase]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (!cancelled) await load(page);
    })();
    return () => {
      cancelled = true;
    };
  }, [load, page]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const problem = validateInquiry(title, body);
    if (problem) {
      setNotice({ tone: "error", text: problem });
      return;
    }
    setSending(true);
    setNotice(null);
    const { error } = await supabase.rpc(INQUIRY_RPC.create, { p_category: category, p_title: title.trim(), p_body: body.trim() });
    setSending(false);
    if (error) {
      setNotice({ tone: "error", text: describeInquiryError(error) });
      return;
    }
    setTitle("");
    setBody("");
    setNotice({ tone: "ok", text: "문의가 접수되었습니다. 답변이 등록되면 아래 '내 문의'에서 확인할 수 있습니다." });
    setPage(1);
    await load(1);
  }

  async function toggle(id: number) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setDetailError("");
    const { data, error } = await supabase.rpc(INQUIRY_RPC.getMine, { p_id: id });
    const parsed = error ? null : parseMyInquiry(data);
    if (!parsed) {
      setDetailError(error ? describeInquiryError(error) : "문의 형식을 확인할 수 없습니다.");
      return;
    }
    setDetail(parsed);
  }

  const pages = list ? Math.max(1, Math.ceil(list.total / 10)) : 1;

  return (
    <div className="space-y-8">
      <form onSubmit={submit} className="space-y-3 rounded-xl bg-gray-50 p-5" aria-labelledby="inquiry-form-title">
        <h2 id="inquiry-form-title" className="text-lg font-bold text-gray-900">
          {label}
        </h2>
        <p className="text-sm text-gray-600">운영자에게만 전달되며 다른 회원에게는 보이지 않습니다. 주민등록번호·연락처 등 개인정보는 적지 마세요.</p>
        <label className="block text-sm font-medium text-gray-800">
          제목
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={INQUIRY_TITLE_MAX}
            className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm"
          />
        </label>
        <label className="block text-sm font-medium text-gray-800">
          내용
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={INQUIRY_BODY_MAX}
            rows={6}
            className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          />
          <span className="mt-1 block text-right text-xs text-gray-500">
            {body.length}/{INQUIRY_BODY_MAX}
          </span>
        </label>
        {notice ? (
          <p role={notice.tone === "error" ? "alert" : "status"} className={`text-sm ${notice.tone === "error" ? "text-red-700" : "text-emerald-700"}`}>
            {notice.text}
          </p>
        ) : null}
        <button type="submit" disabled={sending} className="min-h-11 rounded-full bg-blue-600 px-5 text-sm font-semibold text-white disabled:opacity-50">
          {sending ? "접수 중..." : "문의 접수"}
        </button>
      </form>

      <section aria-labelledby="my-inquiries-title">
        <h2 id="my-inquiries-title" className="text-lg font-bold text-gray-900">
          내 문의
        </h2>
        {listError ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {listError}
          </p>
        ) : !list ? (
          <p className="mt-3 text-sm text-gray-500">불러오는 중...</p>
        ) : list.items.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500">접수한 문의가 없습니다.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100 rounded-xl border border-gray-200">
            {list.items.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => void toggle(item.id)} aria-expanded={openId === item.id} className="flex min-h-11 w-full flex-wrap items-center gap-2 px-4 py-3 text-left text-sm hover:bg-gray-50">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[item.status] ?? "bg-gray-100 text-gray-700"}`}>{statusLabel(item.status)}</span>
                  <span className="text-xs text-gray-500">{categoryLabel(item.category)}</span>
                  <span className="min-w-0 flex-1 truncate font-medium text-gray-900">{item.title}</span>
                  <span className="text-xs text-gray-400">{formatKst(item.createdAt)}</span>
                </button>
                {openId === item.id ? (
                  <div className="space-y-3 bg-gray-50 px-4 py-4 text-sm">
                    {detailError ? (
                      <p role="alert" className="text-red-700">
                        {detailError}
                      </p>
                    ) : !detail ? (
                      <p className="text-gray-500">불러오는 중...</p>
                    ) : (
                      <>
                        <p className="whitespace-pre-wrap break-words text-gray-800">{detail.body}</p>
                        {detail.answer ? (
                          <div className="rounded-lg border border-emerald-200 bg-white p-3">
                            <p className="text-xs font-semibold text-emerald-700">운영자 답변 · {formatKst(detail.answeredAt)}</p>
                            <p className="mt-1 whitespace-pre-wrap break-words text-gray-800">{detail.answer}</p>
                          </div>
                        ) : (
                          <p className="text-xs text-gray-500">아직 답변이 등록되지 않았습니다.</p>
                        )}
                      </>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {list && pages > 1 ? (
          <div className="mt-3 flex items-center justify-center gap-3 text-sm">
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
    </div>
  );
}
