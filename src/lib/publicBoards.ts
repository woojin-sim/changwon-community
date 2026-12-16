import { BOARD_CONFIGS } from "@/lib/boardConfig";

// Public discovery only; this does not replace Supabase authorization or RLS.
// Each surface has its own allowlist so a new board is never exposed everywhere by accident.
export const INTEGRATED_FEED_BOARD_TYPES = ["free"] as const;
export const POPULAR_FEED_BOARD_TYPES = ["free"] as const;
export const FOLLOWING_FEED_BOARD_TYPES = ["free", "welcome"] as const;
export const PROFILE_BOARD_TYPES = ["free", "welcome"] as const;

export type FeedSurface = "all" | "following" | "popular";

export function feedBoardTypes(surface: FeedSurface) {
  if (surface === "following") return FOLLOWING_FEED_BOARD_TYPES;
  if (surface === "popular") return POPULAR_FEED_BOARD_TYPES;
  return INTEGRATED_FEED_BOARD_TYPES;
}

function configFor(type: string) {
  return Object.hasOwn(BOARD_CONFIGS, type)
    ? BOARD_CONFIGS[type as keyof typeof BOARD_CONFIGS]
    : null;
}

export function boardLabel(type: string): string {
  return configFor(type)?.name ?? type;
}

// Link to the post in its own board; unknown board types get no link.
export function boardPostHref(type: string, postId: string): string | null {
  const config = configFor(type);
  return config ? `${config.path}?post=${postId}` : null;
}
