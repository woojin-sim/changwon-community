import { createClient } from "@/lib/supabase/client";
import { fetchAvatarObjectUrl, fetchAvatarVersions } from "@/lib/profileExtras";

// 공개 게시글·댓글 작성자 사진. 게시글·댓글 테이블에는 사진 정보를 저장하지 않고, 같은 화면의 작성자 ID 를 모아
// 한 번의 요청으로 버전을 조회한 뒤 사진이 있는 회원만 비공개 Storage(서버 라우트 경유)에서 한 번씩 가져온다.
// 결과는 탭(세션) 메모리에만 두며, 일정 시간이 지나면 다시 확인해 교체·삭제가 과거 글에도 반영된다.
const BATCH_DELAY_MS = 30;
const MAX_BATCH = 50;
const REFRESH_MS = 60_000;

type Entry = { checkedAt: number; version: string | null; url: string | null };

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<string | null>>();
const queued = new Map<string, (url: string | null) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  timer = null;
  const batch = Array.from(queued.entries()).slice(0, MAX_BATCH);
  for (const [id] of batch) queued.delete(id);
  if (queued.size > 0) timer = setTimeout(flush, BATCH_DELAY_MS);

  const supabase = createClient();
  const versions = await fetchAvatarVersions(
    supabase,
    batch.map(([id]) => id)
  );

  await Promise.all(
    batch.map(async ([id, resolve]) => {
      try {
        if (!versions) {
          resolve(null);
          return;
        }
        const version = versions[id] ?? null;
        const previous = entries.get(id);
        let url: string | null = null;
        if (version) {
          url =
            previous?.version === version && previous.url
              ? previous.url
              : await fetchAvatarObjectUrl(supabase, id, version);
        }
        entries.set(id, { checkedAt: Date.now(), version: url ? version : null, url });
        resolve(url);
      } catch {
        resolve(null);
      }
    })
  );
}

export function getAuthorAvatarUrl(userId: string): Promise<string | null> {
  const cached = entries.get(userId);
  if (cached && Date.now() - cached.checkedAt < REFRESH_MS) return Promise.resolve(cached.url);
  const pending = inflight.get(userId);
  if (pending) return pending;

  const promise = new Promise<string | null>((resolve) => {
    queued.set(userId, resolve);
    if (!timer) timer = setTimeout(flush, BATCH_DELAY_MS);
  }).finally(() => inflight.delete(userId));
  inflight.set(userId, promise);
  return promise;
}

// 본인이 사진을 올리거나 지운 직후 같은 탭의 목록이 바로 최신 상태를 보도록 한다.
export function invalidateAuthorAvatar(userId?: string) {
  if (userId) entries.delete(userId);
  else entries.clear();
}
