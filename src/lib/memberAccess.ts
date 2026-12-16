import type { SupabaseClient } from "@supabase/supabase-js";

export type MemberAccess =
  | { kind: "anonymous" }
  | { kind: "error" }
  | { kind: "approved"; userId: string }
  | { kind: "denied" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 서버 가드가 비로그인으로 판단해 보낼 때의 로그인 경로. /auth 는 이 표식이 있으면 브라우저 세션이 있어도
// 홈으로 자동 이동하지 않는다(서버·브라우저 판단이 어긋날 때 / ↔ /auth 재로드가 반복되는 것을 막는다).
export const AUTH_REDIRECT = "/auth?reason=session";

// 세션이 없거나 복구할 수 없는 경우만 비로그인으로 본다. 그 외 오류(JWT 검증·네트워크 등)는 비로그인이 아니라 조회 오류다.
const NO_SESSION_CODES = new Set(["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired"]);
function isNoSessionError(error: { name?: string; code?: string }) {
  return error.name === "AuthSessionMissingError" || (typeof error.code === "string" && NO_SESSION_CODES.has(error.code));
}

// 서버에서 로그인 회원의 접근 가능 여부를 판정한다. approved 가 아닌 모든 경우(null, 행 없음, 알 수 없는 값, 조회 오류)는
// 승인으로 취급하지 않는다(fail closed).
// 후속 작업(STEP 06~10): 현재는 기존 profiles.verification_status === "approved" 에 의존한다. 신규 회원 권한 모델이
// 정해지면 이 함수의 판정 근거만 교체하고, 어떤 경우에도 무조건 허용으로 바꾸지 않는다.
export async function resolveMemberAccess(supabase: SupabaseClient | null): Promise<MemberAccess> {
  if (!supabase) return { kind: "error" };
  try {
    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
    if (claimsError) return isNoSessionError(claimsError) ? { kind: "anonymous" } : { kind: "error" };
    if (!claimsData) return { kind: "anonymous" };
    const userId = claimsData.claims.sub;
    if (typeof userId !== "string" || !UUID_RE.test(userId)) return { kind: "anonymous" };

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("verification_status")
      .eq("id", userId)
      .maybeSingle();
    if (profileError) return { kind: "error" };
    return profile?.verification_status === "approved" ? { kind: "approved", userId } : { kind: "denied" };
  } catch {
    return { kind: "error" };
  }
}
