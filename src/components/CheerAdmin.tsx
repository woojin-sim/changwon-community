"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CheerLine } from "@/components/AdSlot";
import { ADS_RPC, AD_HISTORY_LABELS, CHEER_MAX_COUNT, CHEER_MAX_LENGTH, describeAdError, formatKst, parseAdminCheers, validateCheerInput, type AdminCheer, type AdminCheerHistory } from "@/lib/ads";
import { createClient } from "@/lib/supabase/client";

const CHEER_DELETE_CONFIRM = "이 응원 문구를 삭제하시겠습니까? 삭제하면 복구할 수 없으며 변경 이력에만 남습니다.";

type Draft = { id: number | null; message: string; sortOrder: string; isActive: boolean };

function emptyDraft(sortOrder = 0): Draft {
  return { id: null, message: "", sortOrder: String(sortOrder), isActive: true };
}

// PC 상단 응원 배너 문구 관리. 권한 검사·개수 제한·이력 기록은 DB RPC(관리자 전용)가 하고, 여기서는 입력 편의만 돕는다.
export default function CheerAdmin() {
  const supabase = useMemo(() => createClient(), []);
  const [items, setItems] = useState<AdminCheer[]>([]);
  const [history, setHistory] = useState<AdminCheerHistory[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc(ADS_RPC.cheerList);
    const parsed = rpcError ? null : parseAdminCheers(data);
    if (!parsed) {
      setError(rpcError ? describeAdError(rpcError) : "응원 문구 목록 형식을 확인할 수 없습니다.");
      return;
    }
    setError("");
    setItems(parsed.items);
    setHistory(parsed.history);
  }, [supabase]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const activeMessages = items.filter((item) => item.isActive).map((item) => item.message);
  const previewMessages = draft && draft.message.trim().length >= 2 ? [draft.message.trim(), ...activeMessages.filter((m) => m !== draft.message.trim())] : activeMessages;

  async function persist(next: { id: number | null; message: string; sortOrder: number; isActive: boolean }, done: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.cheerSave, {
      p_id: next.id,
      p_message: next.message,
      p_sort_order: next.sortOrder,
      p_is_active: next.isActive,
    });
    setBusy(false);
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setNotice(done);
    setDraft(null);
    await load();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const checked = validateCheerInput(draft.message, draft.sortOrder);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    await persist({ id: draft.id, message: checked.message, sortOrder: checked.sortOrder, isActive: draft.isActive }, draft.id === null ? "응원 문구를 등록했습니다." : "응원 문구를 수정했습니다.");
  }

  async function toggle(item: AdminCheer) {
    await persist({ id: item.id, message: item.message, sortOrder: item.sortOrder, isActive: !item.isActive }, item.isActive ? "응원 문구를 비활성화했습니다." : "응원 문구를 활성화했습니다.");
  }

  async function remove(item: AdminCheer) {
    if (busy || !window.confirm(CHEER_DELETE_CONFIRM)) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.cheerDelete, { p_id: item.id });
    setBusy(false);
    if (rpcError) {
      setError(describeAdError(rpcError));
      await load();
      return;
    }
    if (draft?.id === item.id) setDraft(null);
    setNotice("응원 문구를 삭제했습니다.");
    await load();
  }

  const nextOrder = items.length ? Math.min(Math.max(...items.map((item) => item.sortOrder)) + 10, 1000) : 10;

  return (
    <section className="mt-4 rounded-xl border border-stone-200 bg-[#FBF8F1] p-4" aria-labelledby="cheer-admin-title">
      <h2 id="cheer-admin-title" className="text-sm font-bold text-stone-900">
        응원 배너 관리
      </h2>
      <p className="mt-1 text-xs text-stone-600">
        PC 공통 상단 배너에 표시되는 문구입니다(홈·일반 게시판 동일, 모바일 제외). 전체 광고가 꺼져 있어도 표시됩니다. 활성 문구가 여러 개면 표시 순서대로 약 6초마다 부드럽게 바뀌고, 활성 문구가 없고 광고도 없으면 배너 영역이 나타나지 않습니다. 방문자 화면에는 최대 1분 뒤 반영됩니다.
      </p>
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
      {notice ? <p role="status" className="mt-2 text-sm text-emerald-700">{notice}</p> : null}

      <div className="mt-3">
        <p className="text-xs font-semibold text-stone-700">미리보기{draft ? " (입력 중인 문구 포함)" : ""}</p>
        {previewMessages.length > 0 ? (
          <CheerLine key={previewMessages.join("|")} messages={previewMessages} className="mt-1" />
        ) : (
          <p className="mt-1 text-xs text-stone-500">표시할 활성 문구가 없습니다.</p>
        )}
      </div>

      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-white p-2 text-sm">
            <span className="w-12 text-xs text-stone-500">순서 {item.sortOrder}</span>
            <span className={`min-w-0 flex-1 break-words ${item.isActive ? "text-stone-900" : "text-stone-400 line-through"}`}>{item.message}</span>
            <span className={`rounded px-1.5 py-px text-xs font-semibold ${item.isActive ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-700"}`}>{item.isActive ? "활성" : "비활성"}</span>
            <button type="button" disabled={busy} onClick={() => setDraft({ id: item.id, message: item.message, sortOrder: String(item.sortOrder), isActive: item.isActive })} className="min-h-11 rounded-full border border-stone-300 px-3 text-xs font-semibold text-stone-800">
              수정
            </button>
            <button type="button" disabled={busy} onClick={() => void toggle(item)} className="min-h-11 rounded-full border border-stone-300 px-3 text-xs font-semibold text-stone-800">
              {item.isActive ? "비활성화" : "활성화"}
            </button>
            <button type="button" disabled={busy} onClick={() => void remove(item)} className="min-h-11 rounded-full border border-red-300 px-3 text-xs font-semibold text-red-700">
              삭제
            </button>
          </li>
        ))}
        {items.length === 0 ? <li className="text-xs text-stone-500">등록된 응원 문구가 없습니다.</li> : null}
      </ul>

      {draft === null ? (
        <button type="button" disabled={items.length >= CHEER_MAX_COUNT} onClick={() => { setDraft(emptyDraft(nextOrder)); setError(""); setNotice(""); }} className="mt-3 min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
          {items.length >= CHEER_MAX_COUNT ? `최대 ${CHEER_MAX_COUNT}개까지 등록할 수 있습니다` : "응원 문구 추가"}
        </button>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="mt-3 space-y-3 rounded-lg border border-stone-200 bg-white p-3">
          <label className="block text-sm font-medium text-stone-800">
            응원 문구 ({draft.message.trim().length}/{CHEER_MAX_LENGTH}자)
            <input value={draft.message} maxLength={CHEER_MAX_LENGTH} onChange={(e) => setDraft({ ...draft, message: e.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-stone-300 px-3 text-sm" />
          </label>
          <label className="block text-sm font-medium text-stone-800">
            표시 순서 (작을수록 먼저)
            <input type="number" value={draft.sortOrder} onChange={(e) => setDraft({ ...draft, sortOrder: e.target.value })} className="mt-1 min-h-11 w-32 rounded-lg border border-stone-300 px-3 text-sm" />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm text-stone-800">
            <input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} className="size-4" />
            활성화
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
              {draft.id === null ? "등록" : "수정 저장"}
            </button>
            <button type="button" onClick={() => setDraft(null)} className="min-h-11 rounded-full border border-stone-300 px-4 text-sm font-semibold text-stone-800">
              취소
            </button>
          </div>
        </form>
      )}

      {history.length > 0 ? (
        <details className="mt-3 text-xs text-stone-600">
          <summary className="cursor-pointer font-semibold">변경 이력 (최근 {history.length}건)</summary>
          <ul className="mt-2 space-y-1">
            {history.map((entry) => (
              <li key={entry.id}>
                {formatKst(entry.createdAt)} · {entry.actorNickname} · {AD_HISTORY_LABELS[entry.action] ?? entry.action} · {entry.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
