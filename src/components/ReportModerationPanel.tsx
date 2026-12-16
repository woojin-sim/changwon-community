"use client";

import { useCallback, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { AdminReportRow } from "@/lib/contentReports";
import {
  MODERATION_RPC,
  RESTRICTION_SCOPE_TEXT,
  RISK_HINT_LABELS,
  SANCTION_DURATIONS,
  SANCTION_STATUS_LABELS,
  describeModerationError,
  parseAdminSanctions,
  parseReportContext,
  sanctionDurationLabel,
  sanctionKindLabel,
  sanctionPeriodText,
  validateHideReason,
  validateSanctionInput,
  type AdminSanctionRow,
  type ReportContext,
  type SanctionDuration,
} from "@/lib/moderation";

type Action = "warning" | "restriction" | "hide" | "restore";

const ACTION_OPTIONS: { value: Action; label: string }[] = [
  { value: "warning", label: "회원 경고" },
  { value: "restriction", label: "회원 활동 제한" },
  { value: "hide", label: "콘텐츠 숨김" },
  { value: "restore", label: "콘텐츠 복구" },
];

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR");
}

// 조치 대상 회원·콘텐츠는 서버가 신고 행에서 정한다. 이 패널은 신고 번호만 보낸다.
export default function ReportModerationPanel({ report, onChanged }: { report: AdminReportRow; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [context, setContext] = useState<ReportContext | null>(null);
  const [history, setHistory] = useState<AdminSanctionRow[]>([]);
  const [action, setAction] = useState<Action>("warning");
  const [duration, setDuration] = useState<SanctionDuration>("7d");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: contextData, error: contextError } = await supabase.rpc(MODERATION_RPC.reportContext, { p_report_id: report.id });
      if (contextError) {
        setError(describeModerationError(contextError));
        return;
      }
      const parsed = parseReportContext(contextData);
      setContext(parsed);
      if (parsed) {
        setAction(parsed.target_hidden && !parsed.can_sanction ? "restore" : !parsed.can_sanction ? "hide" : "warning");
      }
      const { data: sanctionData } = await supabase.rpc(MODERATION_RPC.reportMemberSanctions, { p_report_id: report.id });
      setHistory(parseAdminSanctions(sanctionData));
    } catch {
      setError(describeModerationError(null));
    } finally {
      setLoading(false);
    }
  }, [report.id]);

  function toggle() {
    const next = !open;
    setOpen(next);
    setMessage("");
    setConfirming(false);
    if (next) void load();
  }

  function impactText(): string {
    if (action === "warning") return "경고가 기록됩니다. 활동은 제한되지 않으며 경고 누적은 검토 참고용으로만 표시됩니다.";
    if (action === "restriction") return `대상 회원의 쓰기 활동이 제한됩니다. ${RESTRICTION_SCOPE_TEXT} 종료 시각이 지나면 자동으로 풀립니다.`;
    if (action === "hide") return "대상 콘텐츠가 일반 회원에게 보이지 않습니다. 삭제가 아니며 본문·첨부파일은 보존되고, 작성자에게는 조치 사유가 안내됩니다.";
    return "숨김이 해제되어 일반 회원에게 다시 보입니다.";
  }

  function validate(): string | null {
    if (action === "hide" || action === "restore") return validateHideReason(reason);
    return validateSanctionInput(action, duration, reason);
  }

  function requestConfirm() {
    setError("");
    setMessage("");
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setConfirming(true);
  }

  async function execute() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const supabase = createClient();
      const text = reason.trim();
      const { error: rpcError } =
        action === "hide" || action === "restore"
          ? await supabase.rpc(MODERATION_RPC.setContentHidden, { p_report_id: report.id, p_hidden: action === "hide", p_reason: text })
          : await supabase.rpc(MODERATION_RPC.applySanction, {
              p_report_id: report.id,
              p_kind: action,
              p_duration: action === "restriction" ? duration : null,
              p_reason: text,
            });
      if (rpcError) {
        setError(describeModerationError(rpcError));
        setConfirming(false);
        return;
      }
      setMessage("조치를 기록했습니다. 신고 처리 이력에도 남았습니다.");
      setReason("");
      setConfirming(false);
      await load();
      onChanged();
    } catch {
      setError(describeModerationError(null));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  async function lift(row: AdminSanctionRow) {
    if (busy) return;
    const problem = validateHideReason(reason);
    if (problem) {
      setError(`해제 사유를 아래 입력란에 적어 주세요. ${problem}`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: rpcError } = await createClient().rpc(MODERATION_RPC.liftSanction, { p_sanction_id: row.id, p_reason: reason.trim() });
      if (rpcError) {
        setError(describeModerationError(rpcError));
        return;
      }
      setMessage(`제재 #${row.id}을(를) 해제했습니다.`);
      setReason("");
      await load();
      onChanged();
    } catch {
      setError(describeModerationError(null));
    } finally {
      setBusy(false);
    }
  }

  const memberActionsAllowed = context?.can_sanction === true;
  const options = ACTION_OPTIONS.filter((item) => (item.value === "warning" || item.value === "restriction" ? memberActionsAllowed : true));

  return (
    <div className="mt-3 rounded-xl border border-stone-200 bg-[#FBF8F1] p-3">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="min-h-11 rounded-xl border border-stone-300 bg-white px-4 text-sm font-semibold text-stone-800 hover:bg-stone-50"
      >
        {open ? "조치 닫기" : "조치(경고·제한·숨김)"}
      </button>

      {open && (
        <div className="mt-3 space-y-3 text-sm text-stone-700">
          {loading && <p role="status" className="text-stone-500">불러오는 중...</p>}
          {error && <p role="alert" className="text-red-600">{error}</p>}
          {message && <p role="status" className="text-emerald-700">{message}</p>}

          {context && (
            <div data-testid="report-context" className="rounded-lg bg-white p-3">
              <p className="font-semibold text-stone-900">신고 요약 <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-normal text-amber-800">위험도 참고: {RISK_HINT_LABELS[context.risk_hint]}</span></p>
              <ul className="mt-1 space-y-0.5">
                <li>같은 대상 신고 {context.same_target_reports}건 · 현재 {context.target_gone ? "삭제됨" : context.target_hidden ? "숨김 상태" : "공개 상태"}</li>
                <li>
                  대상 회원: 유효 경고 {context.author_active_warnings}건 · 누적 신고 {context.author_report_count}건 ·{" "}
                  {context.author_restricted
                    ? `활동 제한 중${context.author_restriction_ends_at ? ` (${formatDate(context.author_restriction_ends_at)}까지)` : " (영구)"}`
                    : "활동 제한 없음"}
                  {!context.can_sanction && " · 회원 조치 불가(본인·관리자·탈퇴 회원)"}
                </li>
              </ul>
              <p className="mt-1 text-xs text-stone-500">위험도는 단순 규칙 기반 참고값이며 어떤 조치도 자동으로 실행하지 않습니다.</p>
            </div>
          )}

          {history.length > 0 && (
            <ul className="space-y-1 rounded-lg bg-white p-3">
              <li className="font-semibold text-stone-900">대상 회원 제재 이력</li>
              {history.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>
                    #{row.id} {sanctionKindLabel(row.kind)}
                    {row.duration_code ? `(${sanctionDurationLabel(row.duration_code)})` : ""} · {SANCTION_STATUS_LABELS[row.status] ?? row.status} · {sanctionPeriodText(row)} · {row.reason}
                    {row.appeal_status ? ` · 이의신청 ${row.appeal_status === "open" ? "대기" : row.appeal_status === "accepted" ? "인용" : "기각"}` : ""}
                  </span>
                  {row.status === "active" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => lift(row)}
                      className="min-h-9 rounded-lg border border-stone-300 px-3 text-xs hover:bg-stone-50 disabled:opacity-50"
                    >
                      해제
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {context && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <div>
                  <label htmlFor={`mod-action-${report.id}`} className="block text-xs text-stone-500">조치 종류</label>
                  <select
                    id={`mod-action-${report.id}`}
                    value={options.some((item) => item.value === action) ? action : options[0]?.value}
                    onChange={(event) => {
                      setAction(event.target.value as Action);
                      setConfirming(false);
                    }}
                    className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm"
                  >
                    {options.map((item) => (
                      <option key={item.value} value={item.value}>{item.label}</option>
                    ))}
                  </select>
                </div>
                {action === "restriction" && (
                  <div>
                    <label htmlFor={`mod-duration-${report.id}`} className="block text-xs text-stone-500">제한 기간</label>
                    <select
                      id={`mod-duration-${report.id}`}
                      value={duration}
                      onChange={(event) => {
                        setDuration(event.target.value as SanctionDuration);
                        setConfirming(false);
                      }}
                      className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm"
                    >
                      {SANCTION_DURATIONS.map((item) => (
                        <option key={item.value} value={item.value}>{item.label}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <label htmlFor={`mod-reason-${report.id}`} className="block text-xs text-stone-500">
                  조치 사유 (필수 · 작성자 안내에 사용됩니다. 신고자 정보는 적지 마세요)
                </label>
                <textarea
                  id={`mod-reason-${report.id}`}
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(event) => {
                    setReason(event.target.value);
                    setConfirming(false);
                  }}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <p className="rounded-lg bg-white p-3 text-xs text-stone-600">영향 범위: {impactText()}</p>
              {!confirming ? (
                <button
                  type="button"
                  onClick={requestConfirm}
                  className="min-h-11 rounded-xl bg-sky-700 px-4 text-sm font-semibold text-white"
                >
                  조치 내용 확인
                </button>
              ) : (
                <div role="alertdialog" aria-label="조치 확인" className="rounded-lg border border-amber-300 bg-amber-50 p-3">
                  <p className="font-semibold text-stone-900">
                    {ACTION_OPTIONS.find((item) => item.value === action)?.label}
                    {action === "restriction" ? ` · ${sanctionDurationLabel(duration)}` : ""} 을(를) 실행할까요?
                  </p>
                  <p className="mt-1 text-stone-700">사유: {reason.trim()}</p>
                  {action === "restriction" && duration === "permanent" && (
                    <p className="mt-1 font-semibold text-red-700">영구 제한입니다. 관리자 해제 또는 이의신청 인용 전까지 풀리지 않습니다.</p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={execute}
                      className="min-h-11 rounded-xl bg-sky-700 px-4 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {busy ? "처리 중..." : "실행"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirming(false)}
                      className="min-h-11 rounded-xl border border-stone-300 bg-white px-4 text-sm"
                    >
                      취소
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
