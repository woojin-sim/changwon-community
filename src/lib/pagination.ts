import type { SupabaseClient } from "@supabase/supabase-js";

// 모든 게시글 목록이 공유하는 페이지당 게시글 수입니다.
export const POSTS_PER_PAGE = 10;
// 인기 탭은 최근 7일 글 중 최신 이 개수만 점수 순위 대상으로 삼습니다.
export const POPULAR_CANDIDATE_LIMIT = 200;
const MAX_PAGE = 100000;
const COUNT_GROUP_SIZE = 25;
const COUNT_ROW_LIMIT = 1000;

export type PageItem = number | "ellipsis-start" | "ellipsis-end";

export function parsePageParam(value: string | null | undefined): number {
  if (!value || !/^\d{1,6}$/.test(value)) return 1;
  const page = Number(value);
  return page >= 1 && page <= MAX_PAGE ? page : 1;
}

export function getTotalPages(total: number, pageSize = POSTS_PER_PAGE): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.ceil(total / pageSize);
}

export function clampPage(page: number, total: number, pageSize = POSTS_PER_PAGE): number {
  return Math.min(Math.max(1, page), getTotalPages(total, pageSize));
}

export function getPageRange(page: number, pageSize = POSTS_PER_PAGE) {
  const from = (Math.max(1, page) - 1) * pageSize;
  return { from, to: from + pageSize - 1 };
}

export function paginate<T>(items: T[], page: number, pageSize = POSTS_PER_PAGE): T[] {
  const { from } = getPageRange(page, pageSize);
  return items.slice(from, from + pageSize);
}

// 현재 페이지 주변과 처음/마지막 페이지만 표시하도록 번호 목록을 만듭니다.
export function buildPageItems(current: number, total: number, siblings = 1): PageItem[] {
  if (total <= 1) return [1];
  const start = Math.max(2, current - siblings);
  const end = Math.min(total - 1, current + siblings);
  const items: PageItem[] = [1];
  if (start > 2) items.push("ellipsis-start");
  for (let page = start; page <= end; page += 1) items.push(page);
  if (end < total - 1) items.push("ellipsis-end");
  items.push(total);
  return items;
}

type Sortable = { id: string; created_at: string };

// 같은 작성 시각이어도 id로 순서를 고정합니다. DB 쿼리의 order(created_at desc, id desc)와 같은 기준입니다.
export function compareNewest(a: Sortable, b: Sortable): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export function popularityScore(likeCount: number, commentCount: number): number {
  return likeCount * 2 + commentCount * 3;
}

export function comparePopularity(
  a: Sortable & { popularityScore: number },
  b: Sortable & { popularityScore: number }
): number {
  return b.popularityScore - a.popularityScore || compareNewest(a, b);
}

type RowsResult = { rows: { post_id: string }[] | null; total: number | null; error: unknown };
type ExactResult = { count: number | null; error: unknown };

function chunk<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}

// 게시글 묶음별로 행을 한 번 조회하고, 서버 행 제한으로 잘린 묶음만 게시글별 정확한 count로 다시 계산합니다.
export async function fetchCountsByPostId(
  postIds: string[],
  fetchRows: (ids: string[]) => Promise<RowsResult>,
  fetchExact: (id: string) => Promise<ExactResult>
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const ids = Array.from(new Set(postIds));

  await Promise.all(
    chunk(ids, COUNT_GROUP_SIZE).map(async (group) => {
      const result = await fetchRows(group);
      if (result.error) throw result.error;
      const rows = result.rows ?? [];
      const truncated = result.total === null || result.total > rows.length;

      if (!truncated) {
        for (const row of rows) counts[row.post_id] = (counts[row.post_id] ?? 0) + 1;
        return;
      }

      await Promise.all(
        group.map(async (id) => {
          const exact = await fetchExact(id);
          if (exact.error) throw exact.error;
          counts[id] = exact.count ?? 0;
        })
      );
    })
  );

  return counts;
}

export function countPostRows(
  supabase: SupabaseClient,
  table: "comments",
  postIds: string[]
): Promise<Record<string, number>> {
  return fetchCountsByPostId(
    postIds,
    async (ids) => {
      const { data, count, error } = await supabase
        .from(table)
        .select("post_id", { count: "exact" })
        .in("post_id", ids)
        .limit(COUNT_ROW_LIMIT);
      return { rows: (data as { post_id: string }[] | null) ?? null, total: count, error };
    },
    async (id) => {
      const { count, error } = await supabase
        .from(table)
        .select("post_id", { count: "exact", head: true })
        .eq("post_id", id);
      return { count, error };
    }
  );
}
