"use client";

import { useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DM_REPORT_DETAIL_MAX,
  DM_REPORT_REASONS,
  DM_RPC,
  describeDmReportError,
  validateDmReport,
} from "@/lib/directMessages";

// 모달 없이 상세 화면 안에서 여는 인라인 신고 폼(받은 쪽지 전용). 신고 가능 여부(쪽지 수신자 본인)는 dm_report 가 DB 에서 다시 확인한다.
export default function MessageReportForm({ supabase, messageId }: { supabase: SupabaseClient; messageId: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const invalid = validateDmReport(reason, detail);
    if (invalid) {
      setMessage(invalid);
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await supabase.rpc(DM_RPC.report, {
        p_message_id: messageId,
        p_reason: reason,
        p_detail: detail.trim() === "" ? null : detail.trim(),
      });
      if (error) {
        setMessage(describeDmReportError(error));
        return;
      }
      setDone(true);
      setOpen(false);
      setMessage(data === false ? "이미 신고한 쪽지입니다. 운영자가 검토합니다." : "신고가 접수되었습니다. 운영자가 검토합니다.");
    } catch {
      setMessage(describeDmReportError(null));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4">
      {!open && !done && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center rounded-xl border border-red-200 px-4 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
        >
          쪽지 신고
        </button>
      )}
      {open && (
        <form onSubmit={submit} className="space-y-3 rounded-xl border border-gray-200 p-4">
          <div>
            <label htmlFor="dm-report-reason" className="block text-sm font-medium text-gray-700">신고 사유</label>
            <select
              id="dm-report-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3 text-base"
            >
              <option value="">선택해 주세요</option>
              {DM_REPORT_REASONS.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="dm-report-detail" className="block text-sm font-medium text-gray-700">
              설명 (선택, 기타는 필수)
            </label>
            <textarea
              id="dm-report-detail"
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              rows={4}
              maxLength={DM_REPORT_DETAIL_MAX + 100}
              className="mt-1 w-full rounded-lg border border-gray-300 p-3 text-base"
            />
            <p className="mt-1 text-xs text-gray-500">{detail.length}/{DM_REPORT_DETAIL_MAX}자 · 신고 내용은 운영자만 열람합니다.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-11 items-center rounded-xl bg-red-600 px-5 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "접수 중..." : "신고 접수"}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={busy}
              className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-5 font-medium text-gray-700 hover:bg-gray-50"
            >
              취소
            </button>
          </div>
        </form>
      )}
      {message && (
        <p role={done ? "status" : "alert"} className="mt-3 rounded-lg bg-gray-50 p-3 text-sm text-gray-700">{message}</p>
      )}
    </div>
  );
}
