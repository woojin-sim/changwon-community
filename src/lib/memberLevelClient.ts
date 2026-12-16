import { createClient } from "@/lib/supabase/client";
import { isMemberLevel, parseLevelSnapshot, type MemberLevel, type MemberLevelSnapshot } from "@/lib/memberLevels";

// 일반 게시판 작성자 등급 배지용 조회. 같은 화면의 작성자 ID 를 모아 한 번에 묻고(최대 100개) 탭 메모리에 60초 캐시한다.
// 서버는 승인 회원의 등급 숫자만 돌려준다.
const BATCH_DELAY_MS = 30;
const MAX_BATCH = 100;
const REFRESH_MS = 60_000;

type Entry = { checkedAt: number; level: MemberLevel | null };

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<MemberLevel | null>>();
const queued = new Map<string, (level: MemberLevel | null) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  timer = null;
  const batch = Array.from(queued.entries()).slice(0, MAX_BATCH);
  for (const [id] of batch) queued.delete(id);
  if (queued.size > 0) timer = setTimeout(flush, BATCH_DELAY_MS);

  const found = new Map<string, MemberLevel>();
  let ok = false;
  try {
    const { data, error } = await createClient().rpc("member_levels_get", { p_user_ids: batch.map(([id]) => id) });
    if (!error && Array.isArray(data)) {
      ok = true;
      for (const row of data as { user_id?: unknown; level?: unknown }[]) {
        if (typeof row.user_id === "string" && isMemberLevel(row.level)) found.set(row.user_id, row.level);
      }
    }
  } catch {
    ok = false;
  }

  for (const [id, resolve] of batch) {
    const level = ok ? (found.get(id) ?? null) : null;
    if (ok) entries.set(id, { checkedAt: Date.now(), level });
    resolve(level);
  }
}

export function getMemberLevel(userId: string): Promise<MemberLevel | null> {
  const cached = entries.get(userId);
  if (cached && Date.now() - cached.checkedAt < REFRESH_MS) return Promise.resolve(cached.level);
  const pending = inflight.get(userId);
  if (pending) return pending;

  const promise = new Promise<MemberLevel | null>((resolve) => {
    queued.set(userId, resolve);
    if (!timer) timer = setTimeout(flush, BATCH_DELAY_MS);
  }).finally(() => inflight.delete(userId));
  inflight.set(userId, promise);
  return promise;
}

export async function fetchMyLevelSnapshot(): Promise<MemberLevelSnapshot | null> {
  const { data, error } = await createClient().rpc("member_level_get_mine");
  if (error) return null;
  return parseLevelSnapshot(data);
}

// 하루 1회 출석 기록. 날짜 기준은 서버(KST)이며, 같은 날 반복 호출은 서버가 무시한다.
export async function recordCheckin(): Promise<MemberLevelSnapshot | null> {
  const { data, error } = await createClient().rpc("member_level_checkin");
  if (error) return null;
  return parseLevelSnapshot(data);
}
