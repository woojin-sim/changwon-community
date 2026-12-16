"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  REPORT_DETAIL_MAX,
  REPORT_REASONS,
  REPORT_RPC,
  REPORT_TARGET_LABELS,
  describeReportError,
  reportReasonLabel,
  validateReport,
  type ReportTargetType,
} from "@/lib/contentReports";

// 더보기(⋯) 메뉴의 '신고하기' → 사유 선택 → 확인 → 접수. 호출하는 쪽에서 본인 글·댓글에는 렌더링하지 않으며,
// 접수 가능 여부(승인·본인 여부·중복·존재)는 report_content RPC 가 DB 에서 다시 확인한다.
export default function ReportMenu({ targetType, targetId }: { targetType: ReportTargetType; targetId: string | number }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: Event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("touchstart", onPointer);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("touchstart", onPointer);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setDialogOpen(false);
    };
    document.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [dialogOpen, busy]);

  function openDialog() {
    setMenuOpen(false);
    setStep("form");
    setReason("");
    setDetail("");
    setError("");
    setResult("");
    setDialogOpen(true);
  }

  function review() {
    const invalid = validateReport(reason, detail);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError("");
    setStep("confirm");
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { error: rpcError } = await createClient().rpc(REPORT_RPC.report, {
        p_target_type: targetType,
        p_target_id: String(targetId),
        p_reason: reason,
        p_detail: detail.trim() === "" ? null : detail.trim(),
      });
      if (rpcError) {
        setError(describeReportError(rpcError));
        if (String(rpcError.message).includes("report_duplicate")) {
          setResult("이미 신고한 내용입니다. 운영자가 검토합니다.");
          setStep("done");
        } else {
          setStep("form");
        }
        return;
      }
      setResult("신고가 접수되었습니다. 운영자가 검토합니다.");
      setStep("done");
    } catch {
      setError(describeReportError(null));
      setStep("form");
    } finally {
      setBusy(false);
    }
  }

  const targetLabel = REPORT_TARGET_LABELS[targetType];

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        aria-label="더보기"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="더보기"
        onClick={() => setMenuOpen((value) => !value)}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-lg leading-none text-stone-500 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 sm:h-9 sm:w-9"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {menuOpen && (
        <div role="menu" aria-label="더보기" className="absolute right-0 top-full z-20 mt-1 min-w-32 rounded-xl border border-stone-200 bg-white p-1 shadow-sm">
          <button
            type="button"
            role="menuitem"
            onClick={openDialog}
            className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm text-stone-700 hover:bg-stone-100 sm:min-h-9"
          >
            신고하기
          </button>
        </div>
      )}
      {dialogOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 sm:items-center sm:p-4" onClick={() => !busy && setDialogOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${targetLabel} 신고`}
            onClick={(event) => event.stopPropagation()}
            className="max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-[#FFFDF8] p-5 text-left shadow-lg sm:max-w-md sm:rounded-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-lg font-semibold text-stone-900">{targetLabel} 신고</h2>
              <button ref={closeRef} type="button" aria-label="닫기" onClick={() => setDialogOpen(false)} disabled={busy} className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 sm:h-9 sm:w-9">
                <span aria-hidden="true">✕</span>
              </button>
            </div>

            {step === "form" && (
              <div className="mt-3 space-y-4">
                <fieldset>
                  <legend className="text-sm font-medium text-stone-700">신고 사유</legend>
                  <div className="mt-2 space-y-1">
                    {REPORT_REASONS.map((item) => (
                      <label key={item.value} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm text-stone-800 hover:bg-stone-100 sm:min-h-9">
                        <input type="radio" name="report-reason" value={item.value} checked={reason === item.value} onChange={() => setReason(item.value)} className="h-4 w-4" />
                        {item.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div>
                  <label htmlFor="report-detail" className="block text-sm font-medium text-stone-700">
                    상세 설명 {reason === "other" ? "(필수)" : "(선택)"}
                  </label>
                  <textarea
                    id="report-detail"
                    value={detail}
                    onChange={(event) => setDetail(event.target.value)}
                    rows={4}
                    maxLength={REPORT_DETAIL_MAX + 100}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white p-3 text-base sm:text-sm"
                  />
                  <p className="mt-1 text-xs text-stone-500">{detail.length}/{REPORT_DETAIL_MAX}자 · 신고자와 신고 내용은 대상 작성자에게 공개되지 않고 운영자만 확인합니다.</p>
                </div>
                {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setDialogOpen(false)} className="min-h-11 rounded-xl border border-stone-200 px-5 text-sm font-medium text-stone-700 hover:bg-stone-50">취소</button>
                  <button type="button" onClick={review} className="min-h-11 rounded-xl bg-sky-700 px-5 text-sm font-semibold text-white hover:bg-sky-800">다음</button>
                </div>
              </div>
            )}

            {step === "confirm" && (
              <div className="mt-3 space-y-4">
                <dl className="space-y-2 rounded-xl bg-stone-50 p-4 text-sm">
                  <div className="flex gap-3"><dt className="w-16 shrink-0 text-stone-500">대상</dt><dd className="text-stone-900">{targetLabel}</dd></div>
                  <div className="flex gap-3"><dt className="w-16 shrink-0 text-stone-500">사유</dt><dd className="text-stone-900">{reportReasonLabel(reason)}</dd></div>
                  {detail.trim() !== "" && (
                    <div className="flex gap-3"><dt className="w-16 shrink-0 text-stone-500">설명</dt><dd className="whitespace-pre-wrap break-words text-stone-900">{detail.trim()}</dd></div>
                  )}
                </dl>
                <p className="text-sm text-stone-600">이 내용으로 신고를 접수할까요? 같은 내용은 다시 신고할 수 없습니다.</p>
                {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setStep("form")} disabled={busy} className="min-h-11 rounded-xl border border-stone-200 px-5 text-sm font-medium text-stone-700 hover:bg-stone-50">이전</button>
                  <button type="button" onClick={submit} disabled={busy} className="min-h-11 rounded-xl bg-red-600 px-5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "접수 중..." : "신고 접수"}</button>
                </div>
              </div>
            )}

            {step === "done" && (
              <div className="mt-3 space-y-4">
                <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">{result}</p>
                <div className="flex justify-end">
                  <button type="button" onClick={() => setDialogOpen(false)} className="min-h-11 rounded-xl bg-sky-700 px-5 text-sm font-semibold text-white hover:bg-sky-800">확인</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
