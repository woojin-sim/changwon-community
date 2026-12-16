// STEP 61-1: 회원 5단계 등급 조건과 진행률 계산(서버 함수 member_level_for 와 같은 기준). 화면 표시용이며 등급 부여는 서버만 한다.
export type MemberLevel = 1 | 2 | 3 | 4 | 5;

export const MEMBER_LEVEL_NAMES: Record<MemberLevel, string> = {
  1: "새내기",
  2: "이음",
  3: "나눔",
  4: "울림",
  5: "으뜸",
};

export type LevelMetrics = {
  attendance_days: number;
  post_count: number;
  comment_count: number;
  like_count: number;
  follower_count: number;
};

export type MetricKey = keyof LevelMetrics;

export const METRIC_LABELS: Record<MetricKey, string> = {
  attendance_days: "누적 출석(일)",
  post_count: "일반 게시글",
  comment_count: "일반 댓글",
  like_count: "받은 좋아요",
  follower_count: "구독자",
};

// 2등급 이상의 조건. 각 등급은 모든 항목을 만족해야 하며 이전 등급의 항목을 포함한다.
export const LEVEL_REQUIREMENTS: Record<2 | 3 | 4 | 5, Partial<LevelMetrics>> = {
  2: { attendance_days: 7, post_count: 10, comment_count: 30 },
  3: { attendance_days: 7, post_count: 10, comment_count: 30, like_count: 200, follower_count: 10 },
  4: { attendance_days: 30, post_count: 100, comment_count: 300, like_count: 500, follower_count: 20 },
  5: { attendance_days: 100, post_count: 200, comment_count: 500, like_count: 1000, follower_count: 30 },
};

const METRIC_ORDER: MetricKey[] = ["attendance_days", "post_count", "comment_count", "like_count", "follower_count"];

export function isMemberLevel(value: unknown): value is MemberLevel {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}

function meets(level: 2 | 3 | 4 | 5, metrics: LevelMetrics): boolean {
  const required = LEVEL_REQUIREMENTS[level];
  return METRIC_ORDER.every((key) => metrics[key] >= (required[key] ?? 0));
}

// 충족한 최고 등급(조건 일부만 충족하면 올리지 않는다).
export function computeLevel(metrics: LevelMetrics): MemberLevel {
  for (const level of [5, 4, 3, 2] as const) {
    if (meets(level, metrics)) return level;
  }
  return 1;
}

export type ProgressItem = { key: MetricKey; label: string; current: number; required: number; done: boolean };
export type NextLevelProgress = { nextLevel: 2 | 3 | 4 | 5; nextName: string; items: ProgressItem[] };

// 현재 등급의 다음 등급 조건별 진행률. 으뜸이면 null.
export function nextLevelProgress(level: MemberLevel, metrics: LevelMetrics): NextLevelProgress | null {
  if (level >= 5) return null;
  const nextLevel = (level + 1) as 2 | 3 | 4 | 5;
  const required = LEVEL_REQUIREMENTS[nextLevel];
  const items = METRIC_ORDER.filter((key) => required[key] !== undefined).map((key) => {
    const need = required[key] as number;
    const current = Math.max(0, metrics[key]);
    return { key, label: METRIC_LABELS[key], current, required: need, done: current >= need };
  });
  return { nextLevel, nextName: MEMBER_LEVEL_NAMES[nextLevel], items };
}

export type MemberLevelSnapshot = { level: MemberLevel; metrics: LevelMetrics };

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

// RPC 응답(jsonb)을 안전하게 해석한다. 형식이 맞지 않으면 null.
export function parseLevelSnapshot(raw: unknown): MemberLevelSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (!isMemberLevel(row.level)) return null;
  return {
    level: row.level,
    metrics: {
      attendance_days: count(row.attendance_days),
      post_count: count(row.post_count),
      comment_count: count(row.comment_count),
      like_count: count(row.like_count),
      follower_count: count(row.follower_count),
    },
  };
}
