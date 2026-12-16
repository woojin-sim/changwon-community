import type { SupabaseClient } from "@supabase/supabase-js";

// 접근 상태(서버 판정). 이름의 의미:
//  anonymous    : 로그인하지 않았거나 세션을 복구할 수 없음(비회원)
//  needs_profile: 로그인했지만 프로필(닉네임) 설정을 마치지 않음(온보딩 필요)
//  suspended    : 계정 상태가 정상이 아님(제재 중)
//  member       : 닉네임이 설정된 정상 회원(관리자 여부는 isAdmin/isSuperAdmin 으로 구분)
//  error        : 조회 오류. 어떤 경우에도 허용으로 취급하지 않는다(fail closed).
export type MemberAccess =
  | { kind: "anonymous" }
  | { kind: "error" }
  | { kind: "needs_profile"; userId: string }
  | { kind: "suspended"; userId: string }
  | { kind: "member"; userId: string; nickname: string; isAdmin: boolean; isSuperAdmin: boolean };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 서버 가드가 비로그인으로 판단해 보낼 때의 로그인 경로. /auth 는 이 표식이 있으면 브라우저 세션이 있어도
// 홈으로 자동 이동하지 않는다(서버·브라우저 판단이 어긋날 때 / ↔ /auth 재로드가 반복되는 것을 막는다).
export const AUTH_REDIRECT = "/auth?reason=session";
export const PROFILE_SETUP_PATH = "/profile-setup";

// 세션이 없거나 복구할 수 없는 경우만 비로그인으로 본다. 그 외 오류(JWT 검증·네트워크 등)는 비로그인이 아니라 조회 오류다.
const NO_SESSION_CODES = new Set(["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired"]);
function isNoSessionError(error: { name?: string; code?: string }) {
  return error.name === "AuthSessionMissingError" || (typeof error.code === "string" && NO_SESSION_CODES.has(error.code));
}

// 서버에서 회원 상태를 판정한다. 세션은 getClaims() 로 검증하고, 프로필은 RLS 가 적용된 본인 행만 읽는다.
// 관리자 여부는 DB 함수 is_admin()/is_super_admin() 결과만 쓰며, 조회에 실패하면 관리자로 취급하지 않는다.
// 판정 불가·조회 오류는 모두 member 가 아니다. 어떤 경우에도 무조건 허용으로 바꾸지 않는다.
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
      .select("nickname, status")
      .eq("id", userId)
      .maybeSingle();
    if (profileError) return { kind: "error" };
    if (!profile) return { kind: "needs_profile", userId };
    if (profile.status !== "active") return { kind: "suspended", userId };
    const nickname = typeof profile.nickname === "string" ? profile.nickname : "";
    if (nickname.length === 0) return { kind: "needs_profile", userId };

    const [admin, superAdmin] = await Promise.all([supabase.rpc("is_admin"), supabase.rpc("is_super_admin")]);
    return {
      kind: "member",
      userId,
      nickname,
      isAdmin: !admin.error && admin.data === true,
      isSuperAdmin: !superAdmin.error && superAdmin.data === true,
    };
  } catch {
    return { kind: "error" };
  }
}
