import type { SupabaseClient } from "@supabase/supabase-js";

// STEP 52-4: 구독(public.follows) 조회·오류 처리 공용 로직.
// 쓰기(구독·구독 취소)는 기존처럼 RLS(STEP 52-3)가 최종 판단하며, 이 파일은 읽기와 안내 문구만 다룬다.
// get_public_profiles 는 입력 200개·결과 100행 제한이 있으므로 항상 100개 이하로 나눠 호출한다.

export const FOLLOW_PAGE_SIZE = 20;
const PROFILE_CHUNK = 100;
const COUNT_SCAN_LIMIT = 1000;
const BATCH_DELAY_MS = 20;
const VIEWER_TTL_MS = 60_000;
const COUNT_TTL_MS = 30_000;
const FOLLOWING_SCAN_LIMIT = 1000;
const FEED_AUTHOR_CHUNK = 100;

export type FollowTab = "followers" | "following";

export type FollowProfile = {
  id: string;
  nickname: string | null;
  school_level: string | null;
  subject: string | null;
};

type ErrorLike = { code?: unknown; message?: unknown };

export const FOLLOW_MESSAGES = {
  loginRequired: "로그인 후 구독할 수 있습니다.",
  approvalRequired: "이용 권한이 확인된 회원만 구독할 수 있습니다.",
  selfFollow: "자기 자신은 구독할 수 없습니다.",
  sessionChanged: "로그인 정보가 변경되었습니다. 페이지를 새로고침해 주세요.",
  loadFailed: "구독 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
  saveFailed: "구독 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.",
  verifyFailed: "처리 결과를 확인하지 못했습니다. 페이지를 새로고침해 주세요.",
  network: "네트워크 연결을 확인한 뒤 다시 시도해 주세요.",
} as const;

// 원문 오류(Supabase·PostgREST 메시지)는 화면에 내보내지 않고 알기 쉬운 한국어 안내로만 바꾼다.
export function describeFollowError(error: unknown, fallback: string = FOLLOW_MESSAGES.saveFailed): string {
  const { code, message } = (error && typeof error === "object" ? error : {}) as ErrorLike;
  const text = typeof message === "string" ? message : "";
  const codeText = typeof code === "string" ? code : "";

  if (codeText === "42501" || /row-level security|permission denied/i.test(text)) return FOLLOW_MESSAGES.approvalRequired;
  if (codeText === "23505") return "이미 구독 중인 회원입니다.";
  if (codeText === "23514") return FOLLOW_MESSAGES.selfFollow;
  if (codeText === "23503") return "구독할 수 없는 회원입니다.";
  if (codeText === "28000" || codeText === "PGRST301" || /\bJWT\b|not authenticated/i.test(text)) {
    return "로그인이 필요합니다. 다시 로그인해 주세요.";
  }
  if (error instanceof TypeError || /failed to fetch|network|timeout|load failed/i.test(text)) return FOLLOW_MESSAGES.network;
  return fallback;
}

export function followerLabel(count: number): string {
  return `구독자 ${count}명`;
}

function chunk<T>(items: T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size));
  return parts;
}

// 이용 권한이 확인된 회원의 공개 프로필만 돌아온다(미승인·없는 회원은 구분 없이 빠진다). 반환 순서는 입력 순서를 따른다.
export async function fetchPublicProfiles(supabase: SupabaseClient, ids: string[]): Promise<FollowProfile[]> {
  const unique = Array.from(new Set(ids));
  const byId = new Map<string, FollowProfile>();
  const responses = await Promise.all(
    chunk(unique, PROFILE_CHUNK).map((part) => supabase.rpc("get_public_profiles", { p_user_ids: part }))
  );
  for (const { data, error } of responses) {
    if (error) throw error;
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      if (typeof row.id !== "string") continue;
      byId.set(row.id, {
        id: row.id,
        nickname: typeof row.nickname === "string" ? row.nickname : null,
        school_level: typeof row.school_level === "string" ? row.school_level : null,
        subject: typeof row.subject === "string" ? row.subject : null,
      });
    }
  }
  return unique.flatMap((id) => {
    const profile = byId.get(id);
    return profile ? [profile] : [];
  });
}

// 내가 구독 중인 회원 집합(본인이 follower 인 행은 RLS 에서 항상 보인다).
export async function fetchFollowingSet(supabase: SupabaseClient, viewerId: string, targetIds: string[]): Promise<Set<string>> {
  const result = new Set<string>();
  for (const part of chunk(Array.from(new Set(targetIds)), PROFILE_CHUNK)) {
    const { data, error } = await supabase
      .from("follows")
      .select("following_id")
      .eq("follower_id", viewerId)
      .in("following_id", part);
    if (error) throw error;
    for (const row of (data ?? []) as Array<{ following_id: string }>) result.add(row.following_id);
  }
  return result;
}

type Waiter = { viewerId: string; targetId: string; resolve: (value: boolean) => void; reject: (reason: unknown) => void };
let waiters: Waiter[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

async function flushWaiters(supabase: SupabaseClient) {
  flushTimer = null;
  const batch = waiters;
  waiters = [];
  const byViewer = new Map<string, Waiter[]>();
  for (const waiter of batch) byViewer.set(waiter.viewerId, [...(byViewer.get(waiter.viewerId) ?? []), waiter]);
  await Promise.all(
    Array.from(byViewer.entries()).map(async ([viewerId, group]) => {
      try {
        const set = await fetchFollowingSet(supabase, viewerId, group.map((waiter) => waiter.targetId));
        for (const waiter of group) waiter.resolve(set.has(waiter.targetId));
      } catch (error) {
        for (const waiter of group) waiter.reject(error);
      }
    })
  );
}

// 같은 화면의 구독 버튼들이 보내는 상태 조회를 한 번의 쿼리로 묶는다(카드마다 조회하지 않는다).
export function checkFollowing(supabase: SupabaseClient, viewerId: string, targetId: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    waiters.push({ viewerId, targetId, resolve, reject });
    if (!flushTimer) flushTimer = setTimeout(() => void flushWaiters(supabase), BATCH_DELAY_MS);
  });
}

export async function fetchFollowerCount(supabase: SupabaseClient, targetId: string): Promise<number> {
  const { count, error } = await supabase
    .from("follows")
    .select("*", { count: "exact", head: true })
    .eq("following_id", targetId);
  if (error) throw error;
  return count ?? 0;
}

// 같은 작성자의 글이 한 화면에 여러 개여도 구독자 수는 한 번만 조회한다(짧은 시간 재사용).
// RLS 에 따라 보이는 행이 조회자마다 다르므로 조회자 ID 를 키에 포함한다. 구독 변경 시 invalidateFollowCaches 로 비운다.
const countCache = new Map<string, { at: number; promise: Promise<number> }>();

export function fetchSharedFollowerCount(supabase: SupabaseClient, viewerId: string, targetId: string): Promise<number> {
  const key = `${viewerId}:${targetId}`;
  const hit = countCache.get(key);
  if (hit && Date.now() - hit.at < COUNT_TTL_MS) return hit.promise;
  const promise = fetchFollowerCount(supabase, targetId);
  const entry = { at: Date.now(), promise };
  countCache.set(key, entry);
  // 실패한 조회는 다시 쓰지 않도록 만료 처리한다.
  promise.catch(() => {
    entry.at = 0;
  });
  return promise;
}

export function invalidateFollowCaches() {
  countCache.clear();
}

// 구독 중인 회원 중 공개 가능한(승인된) 회원 ID. 구독피드는 이 목록만 대상으로 삼아 목록·숫자와 같은 기준을 쓴다.
// 본인이 구독한 행은 상대가 미승인이어도 RLS 상 보이지만 get_public_profiles 가 걸러 낸다.
export async function fetchFollowingAuthorIds(supabase: SupabaseClient, viewerId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("follows")
    .select("following_id")
    .eq("follower_id", viewerId)
    .order("following_id", { ascending: true })
    .limit(FOLLOWING_SCAN_LIMIT);
  if (error) throw error;
  const ids = ((data ?? []) as Array<{ following_id: string }>).map((row) => row.following_id);
  return (await fetchPublicProfiles(supabase, ids)).map((profile) => profile.id);
}

// PostgREST 는 .in() 값이 URL 에 들어가므로(UUID 100개 ≈ 3.7KB) 작성자 ID 는 이 크기로 나눠 조회한다.
export function splitAuthorIds(ids: string[]): string[][] {
  return chunk(ids, FEED_AUTHOR_CHUNK);
}

export type FeedChunk<T> = { data: T[] | null; count: number | null; error: unknown };

// 작성자 묶음별로 읽은 "앞쪽 to+1 행"을 최신순(created_at desc, id desc)으로 합쳐 [from, to] 범위만 돌려준다.
// 각 묶음은 range(0, to)로 조회해야 전체 순서가 DB 의 단일 쿼리와 같아진다.
export function mergeFeedChunks<T extends { id: string; created_at: string }>(
  chunks: Array<FeedChunk<T>>,
  from: number,
  to: number
): { data: T[]; count: number } {
  let count = 0;
  const rows: T[] = [];
  for (const part of chunks) {
    if (part.error) throw part.error;
    count += part.count ?? 0;
    rows.push(...(part.data ?? []));
  }
  rows.sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? 1 : -1;
  });
  return { data: rows.slice(from, to + 1), count };
}

export type FollowViewer = { userId: string; approved: boolean };

let viewerCache: { viewer: FollowViewer; at: number } | null = null;
let viewerPending: { userId: string; promise: Promise<FollowViewer> } | null = null;

// 현재 로그인 회원과 승인 여부. 세션은 로컬에서 읽고(네트워크 없음), 승인 여부는 본인 1명을 get_public_profiles 로 확인해 잠시 재사용한다.
// 승인 회원은 항상 본인 행이 돌아오므로 0행이면 미승인(승인 대기 등)이다. 최종 권한은 항상 DB(RLS)가 판단한다.
export async function getFollowViewer(supabase: SupabaseClient): Promise<FollowViewer | null> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const userId = data.session?.user?.id ?? "";
  if (!userId) return null;

  if (viewerCache && viewerCache.viewer.userId === userId && Date.now() - viewerCache.at < VIEWER_TTL_MS) {
    return viewerCache.viewer;
  }
  if (viewerPending && viewerPending.userId === userId) return viewerPending.promise;

  const promise = fetchPublicProfiles(supabase, [userId])
    .then((rows) => {
      const viewer = { userId, approved: rows.some((row) => row.id === userId) };
      viewerCache = { viewer, at: Date.now() };
      return viewer;
    })
    .finally(() => {
      viewerPending = null;
    });
  viewerPending = { userId, promise };
  return promise;
}

export type FollowCounts = { followers: number; following: number };

// 구독자·구독 중 숫자. RLS 상 본인이 구독한 행은 상대가 미승인이어도 보이지만 목록(get_public_profiles)에서는 빠지므로,
// 본인 프로필의 '구독 중'은 목록과 같은 기준(승인 회원만)으로 다시 센다. 다른 회원의 숫자는 RLS 가 이미 같은 기준이다.
export async function fetchFollowCounts(supabase: SupabaseClient, profileId: string, viewerId: string): Promise<FollowCounts> {
  const [followers, following] = await Promise.all([
    supabase.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", profileId),
    supabase.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", profileId),
  ]);
  if (followers.error) throw followers.error;
  if (following.error) throw following.error;

  let followingCount = following.count ?? 0;
  if (viewerId === profileId && followingCount > 0 && followingCount <= COUNT_SCAN_LIMIT) {
    let visible = 0;
    for (let offset = 0; offset < followingCount; offset += PROFILE_CHUNK) {
      const { data, error } = await supabase
        .from("follows")
        .select("following_id")
        .eq("follower_id", profileId)
        .order("following_id", { ascending: true })
        .range(offset, offset + PROFILE_CHUNK - 1);
      if (error) throw error;
      const ids = ((data ?? []) as Array<{ following_id: string }>).map((row) => row.following_id);
      visible += (await fetchPublicProfiles(supabase, ids)).length;
    }
    followingCount = visible;
  }
  return { followers: followers.count ?? 0, following: followingCount };
}

export type FollowPage = { members: FollowProfile[]; hasMore: boolean; nextOffset: number };

// 구독자/구독 중 목록 한 페이지(최신순). limit+1 개를 읽어 다음 페이지 유무를 알고, 공개할 수 없는 프로필은 건너뛴다.
export async function fetchFollowPage(
  supabase: SupabaseClient,
  profileId: string,
  tab: FollowTab,
  offset: number,
  limit: number = FOLLOW_PAGE_SIZE
): Promise<FollowPage> {
  const ownerColumn = tab === "followers" ? "following_id" : "follower_id";
  const memberColumn = tab === "followers" ? "follower_id" : "following_id";

  const run = (withCreatedAt: boolean) => {
    let query = supabase.from("follows").select(memberColumn).eq(ownerColumn, profileId);
    if (withCreatedAt) query = query.order("created_at", { ascending: false });
    return query.order(memberColumn, { ascending: false }).range(offset, offset + limit);
  };
  let result = await run(true);
  // created_at 컬럼이 없는 환경에서는 정렬 없이 id 순으로 계속 동작한다.
  if (result.error && (result.error as ErrorLike).code === "42703") result = await run(false);
  if (result.error) throw result.error;

  const rows = (result.data ?? []) as unknown as Array<Record<string, string>>;
  const ids = rows.slice(0, limit).map((row) => row[memberColumn]);
  return {
    members: await fetchPublicProfiles(supabase, ids),
    hasMore: rows.length > limit,
    nextOffset: offset + ids.length,
  };
}
