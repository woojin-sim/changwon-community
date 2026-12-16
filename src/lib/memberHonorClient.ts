import { createClient } from "@/lib/supabase/client";

// 일반 게시판 작성자의 창립 명예 칭호 조회. 등급 조회(memberLevelClient)와 같은 방식으로 ID 를 모아 한 번에 묻고 60초 캐시한다.
// 서버는 승인 회원의 보유 여부(founder)만 돌려주며 순번·달성 시각·활동량은 내려주지 않는다.
const BATCH_DELAY_MS = 30;
const MAX_BATCH = 100;
const REFRESH_MS = 60_000;

type Entry = { checkedAt: number; founder: boolean };

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<boolean>>();
const queued = new Map<string, (founder: boolean) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  timer = null;
  const batch = Array.from(queued.entries()).slice(0, MAX_BATCH);
  for (const [id] of batch) queued.delete(id);
  if (queued.size > 0) timer = setTimeout(flush, BATCH_DELAY_MS);

  const found = new Set<string>();
  let ok = false;
  try {
    const { data, error } = await createClient().rpc("member_honors_get", { p_user_ids: batch.map(([id]) => id) });
    if (!error && Array.isArray(data)) {
      ok = true;
      for (const row of data as { user_id?: unknown; honor?: unknown }[]) {
        if (typeof row.user_id === "string" && row.honor === "founder") found.add(row.user_id);
      }
    }
  } catch {
    ok = false;
  }

  for (const [id, resolve] of batch) {
    const founder = ok && found.has(id);
    if (ok) entries.set(id, { checkedAt: Date.now(), founder });
    resolve(founder);
  }
}

export function getFounderHonor(userId: string): Promise<boolean> {
  const cached = entries.get(userId);
  if (cached && Date.now() - cached.checkedAt < REFRESH_MS) return Promise.resolve(cached.founder);
  const pending = inflight.get(userId);
  if (pending) return pending;

  const promise = new Promise<boolean>((resolve) => {
    queued.set(userId, resolve);
    if (!timer) timer = setTimeout(flush, BATCH_DELAY_MS);
  }).finally(() => inflight.delete(userId));
  inflight.set(userId, promise);
  return promise;
}
