import type { SupabaseClient } from "@supabase/supabase-js";

// STEP 51: 닉네임 변경 정책과 선택적 공개 지역. 지역은 비공개 테이블이며 아래 RPC 로만 접근한다.
export const PROFILE_REGIONS = [
  "서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종",
  "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주",
] as const;

export type ProfileRegion = (typeof PROFILE_REGIONS)[number];

export function isProfileRegion(value: unknown): value is ProfileRegion {
  return typeof value === "string" && (PROFILE_REGIONS as readonly string[]).includes(value);
}

export const PROFILE_RPC = {
  nicknameStatus: "profile_nickname_status",
  regionGetMine: "profile_region_get_mine",
  regionSet: "profile_region_set",
  regionGetPublic: "profile_region_get_public",
} as const;

export type NicknameStatus = { canChange: boolean; nextChangeAt: string | null };
export type MyRegion = { region: ProfileRegion | null; isPublic: boolean };

function firstRow<T>(data: unknown): T | null {
  return Array.isArray(data) ? ((data[0] ?? null) as T | null) : ((data ?? null) as T | null);
}

// 변경 가능일을 "2025년 1월 2일" 형태로 표시한다.
export function formatKoreanDate(value: string): string {
  return new Date(value).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
}

// 실패하면 null 을 돌려준다(SQL 미적용 환경에서도 편집 화면이 동작하도록 호출자가 제한 표시를 생략한다).
export async function fetchNicknameStatus(supabase: SupabaseClient): Promise<NicknameStatus | null> {
  const { data, error } = await supabase.rpc(PROFILE_RPC.nicknameStatus);
  if (error) return null;
  const row = firstRow<{ can_change: boolean; next_change_at: string | null }>(data);
  if (!row) return null;
  return { canChange: row.can_change === true, nextChangeAt: row.next_change_at ?? null };
}

export async function fetchMyRegion(supabase: SupabaseClient): Promise<MyRegion | null> {
  const { data, error } = await supabase.rpc(PROFILE_RPC.regionGetMine);
  if (error) return null;
  const row = firstRow<{ region: string | null; is_public: boolean }>(data);
  if (!row) return null;
  return { region: isProfileRegion(row.region) ? row.region : null, isPublic: row.is_public === true };
}

// region 이 null 이면 지역을 삭제한다(DB 가 공개 여부도 함께 제거).
export async function saveMyRegion(supabase: SupabaseClient, region: ProfileRegion | null, isPublic: boolean) {
  const { error } = await supabase.rpc(PROFILE_RPC.regionSet, {
    p_region: region,
    p_is_public: region === null ? false : isPublic,
  });
  if (error) throw error;
}

// 다른 회원 프로필 상세 전용. 비공개·미설정·권한 없음은 모두 null 이라 화면에서는 항목을 생략한다.
export async function fetchPublicRegion(supabase: SupabaseClient, userId: string): Promise<ProfileRegion | null> {
  const { data, error } = await supabase.rpc(PROFILE_RPC.regionGetPublic, { p_user_id: userId });
  if (error) return null;
  const row = firstRow<{ region: string }>(data);
  return row && isProfileRegion(row.region) ? row.region : null;
}

export function describeNicknameError(error: { code?: string; message?: string } | null | undefined): string | null {
  if (!error) return null;
  if (error.code === "23505") return "이미 사용 중인 닉네임입니다.";
  const message = error.message ?? "";
  if (message.includes("nickname_change_too_soon")) return "닉네임은 마지막 변경 후 60일이 지나야 다시 바꿀 수 있습니다.";
  if (message.includes("nickname_invalid")) return "닉네임은 앞뒤 공백 없이 2~15자로 입력해 주세요.";
  return null;
}
