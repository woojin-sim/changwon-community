"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  APPEAL_STATUS_LABELS,
  MODERATION_RPC,
  NOTICE_TARGET_LABELS,
  RESTRICTION_SCOPE_TEXT,
  SANCTION_STATUS_LABELS,
  activeRestriction,
  describeAppealError,
  describeModerationError,
  parseModerationNotices,
  parseMySanctions,
  sanctionDurationLabel,
  sanctionKindLabel,
  sanctionPeriodText,
  validateAppealMessage,
  type ModerationNotice,
  type MySanction,
} from "@/lib/moderation";

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR");
}

// 본인 제재·숨김 안내만 조회한다. 신고자 정보는 응답에 포함되지 않는다(RPC 가 auth.uid() 로 본인 행만 반환).
export default function MySanctionsPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sanctions, setSanctions] = useState<MySanction[]>([]);
  const [notices, setNotices] = useState<ModerationNotice[]>([]);
  const [appealFor, setAppealFor] = useState<number | null>(null);
  const [appealText, setAppealText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const [sanctionResult, noticeResult] = await Promise.all([
        supabase.rpc(MODERATION_RPC.mySanctions),
        supabase.rpc(MODERATION_RPC.myNotices),
      ]);
      if (sanctionResult.error) {
        setError(describeModerationError(sanctionResult.error));
        return;
      }
      setSanctions(parseMySanctions(sanctionResult.data));
      setNotices(noticeResult.error ? [] : parseModerationNotices(noticeResult.data));
    } catch {
      setError(describeModerationError(null));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function submitAppeal(sanctionId: number) {
    if (busy) return;
    const problem = validateAppealMessage(appealText);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { error: rpcError } = await createClient().rpc(MODERATION_RPC.appealSubmit, {
        p_sanction_id: sanctionId,
        p_message: appealText.trim(),
      });
      if (rpcError) {
        setError(describeAppealError(rpcError));
        return;
      }
      setMessage("이의신청을 접수했습니다. 관리자가 검토한 뒤 결과를 이 화면에 안내합니다.");
      setAppealFor(null);
      setAppealText("");
      await load();
    } catch {
      setError(describeAppealError(null));
    } finally {
      setBusy(false);
    }
  }

  const restriction = activeRestriction(sanctions);

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <Link href="/my-activity" className="text-sm font-semibold text-sky-700">← 나의 활동</Link>
        <h1 className="mt-4 text-2xl font-bold text-stone-900">제재·조치 안내</h1>
        <p className="mt-2 text-sm text-stone-600">운영 정책에 따라 내 계정에 적용된 조치와 사유를 확인하고, 이의가 있으면 신청할 수 있습니다.</p>

        {loading && <p role="status" className="mt-6 text-stone-500">불러오는 중...</p>}
        {error && <p role="alert" className="mt-6 text-red-600">{error}</p>}
        {message && <p role="status" className="mt-6 text-emerald-700">{message}</p>}

        {!loading && restriction && (
          <div data-testid="active-restriction" className="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-stone-800">
            <p className="font-semibold">현재 활동이 제한되어 있습니다.</p>
            <p className="mt-1">종료: {sanctionPeriodText(restriction)}</p>
            <p className="mt-1 text-stone-600">{RESTRICTION_SCOPE_TEXT}</p>
          </div>
        )}

        {!loading && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold text-stone-900">내 제재 내역</h2>
            {sanctions.length === 0 ? (
              <p className="mt-3 rounded-xl bg-stone-50 p-5 text-sm text-stone-500">적용된 제재가 없습니다.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {sanctions.map((row) => {
                  const canAppeal = row.status !== "lifted" && row.appeal_id === null;
                  return (
                    <li key={row.id} data-testid="my-sanction" className="rounded-xl border border-stone-200 p-4 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-stone-900">
                          {sanctionKindLabel(row.kind)}
                          {row.duration_code ? ` (${sanctionDurationLabel(row.duration_code)})` : ""}
                        </span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">{SANCTION_STATUS_LABELS[row.status] ?? row.status}</span>
                        <span className="text-stone-500">{formatDate(row.created_at)}</span>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap break-words text-stone-700">사유: {row.reason}</p>
                      {row.kind === "restriction" && <p className="mt-1 text-stone-600">기간: {sanctionPeriodText(row)}</p>}
                      {row.lifted_at && (
                        <p className="mt-1 text-stone-600">해제: {formatDate(row.lifted_at)}{row.lift_reason ? ` · ${row.lift_reason}` : ""}</p>
                      )}
                      {row.appeal_status && (
                        <p className="mt-2 rounded-lg bg-stone-50 p-3 text-stone-700">
                          이의신청: {APPEAL_STATUS_LABELS[row.appeal_status] ?? row.appeal_status}
                          {row.appeal_decision_note ? ` · 검토 의견: ${row.appeal_decision_note}` : ""}
                        </p>
                      )}
                      {canAppeal && appealFor !== row.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setAppealFor(row.id);
                            setAppealText("");
                            setError("");
                          }}
                          className="mt-3 min-h-11 rounded-xl border border-stone-300 px-4 text-stone-800 hover:bg-stone-50"
                        >
                          이의신청
                        </button>
                      )}
                      {appealFor === row.id && (
                        <div className="mt-3 space-y-2">
                          <label htmlFor={`appeal-${row.id}`} className="block text-xs text-stone-500">
                            이의 내용 (10~1000자 · 이의신청은 제재당 1회만 가능합니다)
                          </label>
                          <textarea
                            id={`appeal-${row.id}`}
                            rows={4}
                            maxLength={1000}
                            value={appealText}
                            onChange={(event) => setAppealText(event.target.value)}
                            className="w-full rounded-lg border border-stone-300 px-3 py-2"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => submitAppeal(row.id)}
                              className="min-h-11 rounded-xl bg-sky-700 px-4 font-semibold text-white disabled:opacity-50"
                            >
                              {busy ? "접수 중..." : "접수"}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setAppealFor(null)}
                              className="min-h-11 rounded-xl border border-stone-300 px-4"
                            >
                              취소
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {!loading && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold text-stone-900">숨김 처리된 내 콘텐츠</h2>
            {notices.length === 0 ? (
              <p className="mt-3 rounded-xl bg-stone-50 p-5 text-sm text-stone-500">숨김 처리된 콘텐츠가 없습니다.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {notices.map((item) => (
                  <li key={`${item.target_type}-${item.target_id}`} data-testid="my-notice" className="rounded-xl border border-stone-200 p-4 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-800">{NOTICE_TARGET_LABELS[item.target_type] ?? "콘텐츠"}</span>
                      <span className="text-stone-500">{formatDate(item.hidden_at)}</span>
                    </div>
                    {item.title && <p className="mt-2 break-words font-medium text-stone-800">{item.title}</p>}
                    <p className="mt-1 whitespace-pre-wrap break-words text-stone-700">숨김 사유: {item.reason}</p>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-stone-500">숨김은 삭제가 아니며 본문과 첨부파일은 보존됩니다. 숨김 콘텐츠 이의는 문의 기능을 이용해 주세요.</p>
          </section>
        )}
      </div>
    </main>
  );
}
