"use client";

import { POLL_LIMITS, type PollDraft } from "@/lib/polls";

type Props = {
  value: PollDraft;
  onChange: (next: PollDraft) => void;
  idPrefix: string;
  disabled?: boolean;
};

export default function PollCreateFields({ value, onChange, idPrefix, disabled = false }: Props) {
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  const setOption = (index: number, text: string) =>
    set({ options: value.options.map((option, i) => (i === index ? text : option)) });

  return (
    <fieldset className="mt-4 rounded-lg border border-slate-200 p-3" disabled={disabled}>
      <legend className="px-1 text-sm font-semibold text-slate-800">투표</legend>
      <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
        <input type="checkbox" checked={value.enabled} onChange={(event) => set({ enabled: event.target.checked })} className="h-4 w-4" />
        이 글에 투표 첨부
      </label>
      {value.enabled ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
              <input type="radio" name={`${idPrefix}-mode`} checked={!value.multiple} onChange={() => set({ multiple: false })} />
              단일 선택
            </label>
            <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
              <input type="radio" name={`${idPrefix}-mode`} checked={value.multiple} onChange={() => set({ multiple: true })} />
              복수 선택
            </label>
          </div>
          <ul className="space-y-2">
            {value.options.map((option, index) => (
              <li key={index} className="flex gap-2">
                <input
                  value={option}
                  maxLength={POLL_LIMITS.maxLabelChars}
                  onChange={(event) => setOption(index, event.target.value)}
                  aria-label={`선택지 ${index + 1}`}
                  placeholder={`선택지 ${index + 1}`}
                  className="min-h-11 flex-1 rounded-md border border-slate-300 px-3 text-sm sm:min-h-9"
                />
                {value.options.length > POLL_LIMITS.minOptions ? (
                  <button
                    type="button"
                    aria-label={`선택지 ${index + 1} 삭제`}
                    onClick={() => set({ options: value.options.filter((_, i) => i !== index) })}
                    className="min-h-11 min-w-11 rounded-md border border-slate-300 text-sm sm:min-h-9 sm:min-w-9"
                  >
                    ✕
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {value.options.length < POLL_LIMITS.maxOptions ? (
            <button
              type="button"
              onClick={() => set({ options: [...value.options, ""] })}
              className="min-h-11 rounded-md border border-slate-300 px-3 text-sm sm:min-h-9"
            >
              선택지 추가 ({value.options.length}/{POLL_LIMITS.maxOptions})
            </button>
          ) : null}
          <label className="block text-sm">
            <span className="font-medium text-slate-700">종료 일시 (5분 후 ~ {POLL_LIMITS.maxEndDays}일 이내)</span>
            <input
              type="datetime-local"
              value={value.endsAt}
              onChange={(event) => set({ endsAt: event.target.value })}
              className="mt-1 block min-h-11 w-full rounded-md border border-slate-300 px-3 sm:min-h-9 sm:w-auto"
            />
          </label>
          <p className="text-xs text-slate-500">투표는 글 등록 후 선택지·종료일을 바꿀 수 없고, 참여자는 제출 후 변경할 수 없습니다.</p>
        </div>
      ) : null}
    </fieldset>
  );
}
