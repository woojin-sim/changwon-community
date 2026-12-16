import type { SupabaseClient } from "@supabase/supabase-js";
import { AVATAR_MAX_BYTES, avatarTypeFromFilename, avatarTypeFromMime } from "@/lib/profileAvatar";

// STEP 51-2: 프로필 사진·관심 항목(복수)·한 줄 자기소개. 모두 공개 프로필 정보이며 비공개 테이블 + RPC 로만 접근한다.
// 기존 필드(profiles.subject·profiles.school_level)와는 별개이며, INTEREST_SUBJECTS 목록은 이전 서비스 기준이라 후속 STEP 에서 교체한다.
export const INTEREST_SUBJECTS = [
  "국어", "수학", "영어", "사회", "역사", "도덕", "과학", "기술·가정",
  "정보", "체육", "음악", "미술", "제2외국어", "한문", "진로·상담", "기타",
] as const;

export type InterestSubject = (typeof INTEREST_SUBJECTS)[number];

export const MAX_INTEREST_SUBJECTS = 5;
export const BIO_MAX_LENGTH = 80;

export const EXTRAS_RPC = {
  getMine: "profile_extras_get_mine",
  save: "profile_extras_save",
  getPublic: "profile_extras_get_public",
} as const;

export const AVATAR_API = "/api/profile-avatar";

export type ProfileExtras = {
  bio: string | null;
  interestSubjects: InterestSubject[];
  hasAvatar: boolean;
  avatarVersion: string | null;
};

export function isInterestSubject(value: unknown): value is InterestSubject {
  return typeof value === "string" && (INTEREST_SUBJECTS as readonly string[]).includes(value);
}

// 한 줄 소개: 줄바꿈·탭을 공백으로 바꾸고 앞뒤 공백을 제거한다. 빈 값은 null(삭제).
export function normalizeBio(input: string): string | null {
  const cleaned = input.replace(/\s*[\r\n\t]+\s*/g, " ").trim();
  return cleaned === "" ? null : cleaned;
}

export function validateBio(bio: string | null): string | null {
  if (bio === null) return null;
  if (Array.from(bio).length > BIO_MAX_LENGTH) return `한 줄 자기소개는 ${BIO_MAX_LENGTH}자 이하로 입력해 주세요.`;
  if (/[\u0000-\u001f\u007f]/.test(bio)) return "한 줄 자기소개에 사용할 수 없는 문자가 있습니다.";
  return null;
}

function firstRow<T>(data: unknown): T | null {
  return Array.isArray(data) ? ((data[0] ?? null) as T | null) : ((data ?? null) as T | null);
}

type ExtrasRow = {
  bio: string | null;
  interest_subjects: string[] | null;
  has_avatar: boolean | null;
  avatar_version: string | null;
};

function toExtras(row: ExtrasRow): ProfileExtras {
  return {
    bio: typeof row.bio === "string" && row.bio !== "" ? row.bio : null,
    interestSubjects: (row.interest_subjects ?? []).filter(isInterestSubject),
    hasAvatar: row.has_avatar === true,
    avatarVersion: row.avatar_version ?? null,
  };
}

// 실패하면 null (SQL 미적용 환경에서도 편집 화면이 동작하도록 호출자가 새 항목만 생략한다).
export async function fetchMyExtras(supabase: SupabaseClient): Promise<ProfileExtras | null> {
  const { data, error } = await supabase.rpc(EXTRAS_RPC.getMine);
  if (error) return null;
  const row = firstRow<ExtrasRow>(data);
  return row ? toExtras(row) : null;
}

export async function saveMyExtras(supabase: SupabaseClient, bio: string | null, interests: InterestSubject[]) {
  const { error } = await supabase.rpc(EXTRAS_RPC.save, { p_bio: bio, p_interests: interests });
  if (error) throw error;
}

// 회원 상세 프로필 전용(1명). 미승인·정보 없음·권한 없음은 null 이라 화면에서 항목을 생략한다.
export async function fetchPublicExtras(supabase: SupabaseClient, userId: string): Promise<ProfileExtras | null> {
  const { data, error } = await supabase.rpc(EXTRAS_RPC.getPublic, { p_user_id: userId });
  if (error) return null;
  const row = firstRow<ExtrasRow>(data);
  return row ? toExtras(row) : null;
}

export function describeExtrasError(error: { message?: string } | null | undefined): string | null {
  const message = error?.message ?? "";
  if (message.includes("profile_bio_invalid")) return `한 줄 자기소개는 ${BIO_MAX_LENGTH}자 이하 한 줄로 입력해 주세요.`;
  if (message.includes("profile_interest_invalid")) return `관심 항목은 목록에서 최대 ${MAX_INTEREST_SUBJECTS}개까지 선택할 수 있습니다.`;
  return null;
}

// 브라우저에서 미리 확인하는 간단한 검사(서버가 확장자·MIME·실제 구조·용량을 다시 검증한다).
export function checkAvatarFile(file: File): string | null {
  const byName = avatarTypeFromFilename(file.name);
  const byMime = avatarTypeFromMime(file.type);
  if (!byName || !byMime || byName !== byMime) return "JPG, PNG, WEBP 이미지 파일만 올릴 수 있습니다.";
  if (file.size < 1 || file.size > AVATAR_MAX_BYTES) return "프로필 사진은 2MB 이하여야 합니다.";
  return null;
}

async function accessToken(supabase: SupabaseClient): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("로그인이 필요합니다.");
  return token;
}

async function expectOk(response: Response, fallback: string) {
  const result: { ok?: boolean; message?: string } = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error(result.message || fallback);
}

export async function uploadMyAvatar(supabase: SupabaseClient, file: File) {
  const invalid = checkAvatarFile(file);
  if (invalid) throw new Error(invalid);
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(AVATAR_API, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(supabase)}` },
    body: form,
    cache: "no-store",
  });
  await expectOk(response, "프로필 사진을 올리지 못했습니다.");
}

export async function fetchAvatarVersions(supabase: SupabaseClient, userIds: string[]): Promise<Record<string, string> | null> {
  try {
    const query = new URLSearchParams({ users: userIds.join(",") });
    const response = await fetch(`${AVATAR_API}?${query.toString()}`, {
      headers: { Authorization: `Bearer ${await accessToken(supabase)}` },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const result: { ok?: boolean; avatars?: Record<string, unknown> } = await response.json().catch(() => ({}));
    if (result.ok !== true || !result.avatars) return null;
    const versions: Record<string, string> = {};
    for (const [id, version] of Object.entries(result.avatars)) {
      if (typeof version === "string") versions[id] = version;
    }
    return versions;
  } catch {
    return null;
  }
}

export async function deleteMyAvatar(supabase: SupabaseClient) {
  const response = await fetch(AVATAR_API, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${await accessToken(supabase)}` },
    cache: "no-store",
  });
  await expectOk(response, "프로필 사진을 삭제하지 못했습니다.");
}

// 사진은 공개 URL 이 없으므로 로그인 토큰으로 가져와 object URL 로 표시한다. 실패하면 null(기본 아바타 표시).
export async function fetchAvatarObjectUrl(
  supabase: SupabaseClient,
  userId: string,
  version: string | null
): Promise<string | null> {
  try {
    const query = new URLSearchParams({ user: userId });
    if (version) query.set("v", version);
    const response = await fetch(`${AVATAR_API}?${query.toString()}`, {
      headers: { Authorization: `Bearer ${await accessToken(supabase)}` },
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    return blob.type.startsWith("image/") ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  }
}
