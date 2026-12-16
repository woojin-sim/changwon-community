"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { parsePollView, pollCanVote, pollErrorMessage, pollPercent, type PollView } from "@/lib/polls";

type Props = {
  kind: "public";
  postId: string | number;
  reloadKey?: number;
};

function formatEnds(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
}

export default function PollPanel({ kind, postId, reloadKey = 0 }: Props) {
  const [result, setResult] = useState<{ key: string; poll: PollView | null; error: string; at: number } | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [voteError, setVoteError] = useState("");

  const loadKey = `${kind}:${postId}:${reloadKey}`;

  const load = useCallback(async () => {
    const supabase = createClient();
    const { data, error: rpcError } = await supabase.rpc("poll_get", { p_post_id: postId } as never);
    if (rpcError) throw rpcError;
    return parsePollView(data);
  }, [postId]);

  useEffect(() => {
    let active = true;
    load()
      .then((view) => {
        if (active) setResult({ key: loadKey, poll: view, error: "", at: Date.now() });
      })
      .catch(() => {
        if (active) setResult({ key: loadKey, poll: null, error: "투표 정보를 불러오지 못했습니다.", at: Date.now() });
      });
    return () => {
      active = false;
    };
  }, [load, loadKey]);

  const loading = result?.key !== loadKey;
  const poll = result?.poll ?? null;
  const error = voteError || result?.error || "";

  if (loading) return <p className="mt-4 text-sm text-slate-500" aria-busy="true">투표를 불러오는 중입니다…</p>;
  if (!poll) return error ? <p className="mt-4 text-sm text-red-600" role="alert">{error}</p> : null;

  const canVote = pollCanVote(poll, result?.at ?? 0);
  const voted = poll.my_option_ids.length > 0;

  function toggle(optionId: number) {
    if (!poll) return;
    setSelected((current) => {
      if (!poll.multiple) return [optionId];
      return current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId];
    });
  }

  async function refresh() {
    const view = await load();
    setResult({ key: loadKey, poll: view, error: "", at: Date.now() });
  }

  async function submit() {
    if (busy || !selected.length) return;
    setBusy(true);
    setVoteError("");
    try {
      const supabase = createClient();
      const { error: rpcError } = await supabase.rpc("poll_vote", {
        p_post_id: postId,
        p_option_ids: selected,
      } as never);
      if (rpcError) throw rpcError;
      await refresh();
      setSelected([]);
    } catch (voteFailure) {
      setVoteError(pollErrorMessage(voteFailure));
      try {
        await refresh();
      } catch {
        // 새로고침 실패는 무시하고 기존 화면을 유지한다.
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="투표" className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900">투표 {poll.multiple ? "(복수 선택)" : "(단일 선택)"}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${poll.closed ? "bg-slate-200 text-slate-700" : "bg-green-100 text-green-800"}`}>
          {poll.closed ? "마감됨" : "진행 중"}
        </span>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        종료 {formatEnds(poll.ends_at)} · 참여 {poll.total_voters}명 · 투표는 제출 후 바꿀 수 없습니다.
      </p>
      <ul className="mt-3 space-y-2">
        {poll.options.map((option) => {
          const percent = pollPercent(option.votes, poll.total_voters);
          const mine = poll.my_option_ids.includes(option.id);
          return (
            <li key={option.id}>
              <label className={`flex items-start gap-2 text-sm ${canVote ? "min-h-11 cursor-pointer sm:min-h-0" : ""}`}>
                {canVote ? (
                  <input
                    type={poll.multiple ? "checkbox" : "radio"}
                    name={`poll-${kind}-${postId}`}
                    checked={selected.includes(option.id)}
                    onChange={() => toggle(option.id)}
                    className="mt-1 h-4 w-4"
                  />
                ) : null}
                <span className="flex-1 break-words">
                  {option.label}
                  {mine ? <span className="ml-1 text-xs font-semibold text-blue-700">(내 선택)</span> : null}
                </span>
                <span className="shrink-0 tabular-nums text-xs text-slate-600">
                  {option.votes}표 · {percent}%
                </span>
              </label>
              <div
                role="progressbar"
                aria-label={`${option.label} 득표율`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="mt-1 h-2 overflow-hidden rounded bg-slate-200"
              >
                <div className={`h-full ${mine ? "bg-blue-600" : "bg-slate-500"}`} style={{ width: `${percent}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      {canVote ? (
        <button
          type="button"
          onClick={submit}
          disabled={busy || !selected.length}
          className="mt-3 min-h-11 rounded-md bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:min-h-9"
        >
          {busy ? "제출 중…" : "투표하기"}
        </button>
      ) : voted ? (
        <p className="mt-3 text-xs text-slate-600">투표했습니다.</p>
      ) : poll.closed ? (
        <p className="mt-3 text-xs text-slate-600">마감된 투표입니다. 결과만 볼 수 있습니다.</p>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-sm text-red-600">{error}</p> : null}
    </section>
  );
}
