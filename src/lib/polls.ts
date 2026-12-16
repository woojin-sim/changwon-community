// STEP 54: 게시글 투표 공통 정책·검증·표시 계산. import 없는 순수 코드(테스트가 단독으로 로드한다).
// DB(poll_create/poll_vote/poll_get)가 같은 규칙을 다시 강제한다.

// 가입인사만 제외한다. 이후 추가되는 게시판은 이 목록에 없으면 자동으로 투표를 지원한다.
export const POLL_EXCLUDED_BOARDS: readonly string[] = ["welcome"];

export const POLL_LIMITS = {
  minOptions: 2,
  maxOptions: 10,
  maxLabelChars: 100,
  minEndMinutes: 5,
  maxEndDays: 30,
} as const;

export function pollsAllowedForBoard(boardType: string): boolean {
  return boardType.length > 0 && !POLL_EXCLUDED_BOARDS.includes(boardType);
}

export type PollDraft = {
  enabled: boolean;
  multiple: boolean;
  options: string[];
  endsAt: string; // <input type="datetime-local"> 값(브라우저 현지 시각)
};

export const EMPTY_POLL_DRAFT: PollDraft = { enabled: false, multiple: false, options: ["", ""], endsAt: "" };

export type PollCreateArgs = { multiple: boolean; endsAtIso: string; options: string[] };

export type PollRpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ error: unknown }>;

// 글 등록 직후 투표를 만든다. 실패해도 글은 유지하므로 오류 대신 안내 문구(없으면 "")를 돌려준다.
export async function createPollForPost(
  client: { rpc: (...args: never[]) => PromiseLike<{ error: unknown }> },
  kind: "public",
  postId: string | number,
  poll: PollCreateArgs
): Promise<string> {
  const rpc = client.rpc as unknown as PollRpc;
  const { error } = await rpc.call(client, "poll_create", {
    p_post_id: postId,
    p_multiple: poll.multiple,
    p_ends_at: poll.endsAtIso,
    p_options: poll.options,
  });
  return error ? pollErrorMessage(error) : "";
}

export function validatePollDraft(draft: PollDraft, nowMs: number): { value: PollCreateArgs | null; error: string | null } {
  if (!draft.enabled) return { value: null, error: null };
  const options = draft.options.map((option) => option.trim()).filter((option) => option !== "");
  if (options.length < POLL_LIMITS.minOptions) return { value: null, error: `투표 선택지는 ${POLL_LIMITS.minOptions}개 이상 입력해 주세요.` };
  if (options.length > POLL_LIMITS.maxOptions) return { value: null, error: `투표 선택지는 ${POLL_LIMITS.maxOptions}개까지 입력할 수 있습니다.` };
  if (options.some((option) => option.length > POLL_LIMITS.maxLabelChars)) {
    return { value: null, error: `선택지는 ${POLL_LIMITS.maxLabelChars}자 이내로 입력해 주세요.` };
  }
  if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
    return { value: null, error: "같은 선택지를 중복해서 입력할 수 없습니다." };
  }
  const endsMs = Date.parse(draft.endsAt);
  if (!draft.endsAt || Number.isNaN(endsMs)) return { value: null, error: "투표 종료일을 지정해 주세요." };
  if (endsMs < nowMs + POLL_LIMITS.minEndMinutes * 60_000) {
    return { value: null, error: `투표 종료일은 지금부터 ${POLL_LIMITS.minEndMinutes}분 이후로 지정해 주세요.` };
  }
  if (endsMs > nowMs + POLL_LIMITS.maxEndDays * 86_400_000) {
    return { value: null, error: `투표 종료일은 ${POLL_LIMITS.maxEndDays}일 이내로 지정해 주세요.` };
  }
  return { value: { multiple: draft.multiple, endsAtIso: new Date(endsMs).toISOString(), options }, error: null };
}

export type PollOption = { id: number; label: string; votes: number };
export type PollView = {
  multiple: boolean;
  ends_at: string;
  closed: boolean;
  total_voters: number;
  options: PollOption[];
  my_option_ids: number[];
};

// 응답이 약속된 모양이 아니면 null. 식별값처럼 보이는 여분 키는 복사하지 않는다.
export function parsePollView(raw: unknown): PollView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.multiple !== "boolean" || typeof row.ends_at !== "string" || typeof row.closed !== "boolean") return null;
  if (typeof row.total_voters !== "number" || !Array.isArray(row.options) || !Array.isArray(row.my_option_ids)) return null;
  const options: PollOption[] = [];
  for (const option of row.options) {
    if (typeof option !== "object" || option === null) return null;
    const { id, label, votes } = option as Record<string, unknown>;
    if (typeof id !== "number" || typeof label !== "string" || typeof votes !== "number") return null;
    options.push({ id, label, votes });
  }
  const mine = row.my_option_ids.filter((id): id is number => typeof id === "number");
  return { multiple: row.multiple, ends_at: row.ends_at, closed: row.closed, total_voters: row.total_voters, options, my_option_ids: mine };
}

// 비율은 득표수 / 투표 참여자 수이다(복수 선택이면 합이 100%를 넘을 수 있다).
export function pollPercent(votes: number, totalVoters: number): number {
  if (!Number.isFinite(votes) || !Number.isFinite(totalVoters) || totalVoters <= 0 || votes <= 0) return 0;
  return Math.min(100, Math.round((votes / totalVoters) * 1000) / 10);
}

export function pollCanVote(poll: PollView, nowMs: number): boolean {
  return !poll.closed && Date.parse(poll.ends_at) > nowMs && poll.my_option_ids.length === 0;
}

export function pollErrorMessage(error: unknown): string {
  const text = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
  if (/poll_already_voted/.test(text)) return "이미 투표했습니다.";
  if (/poll_closed/.test(text)) return "투표가 마감되었습니다.";
  if (/poll_invalid_choice/.test(text)) return "선택지를 확인해 주세요.";
  if (/poll_(post_)?not_found/.test(text)) return "투표를 찾을 수 없습니다.";
  if (/poll_board_not_allowed/.test(text)) return "이 게시판에서는 투표를 만들 수 없습니다.";
  if (/poll_invalid_(options|end|input)/.test(text)) return "투표 선택지와 종료일을 확인해 주세요.";
  if (/poll_already_exists/.test(text)) return "이미 투표가 있습니다.";
  if (/poll_(teacher|login)_required/.test(text)) return "이용 권한이 있는 회원만 투표할 수 있습니다.";
  return "투표 처리 중 문제가 발생했습니다.";
}
