import { sanitizeNext, withNext } from "../safeNext.ts";

// 소셜 로그인 콜백 처리의 순수 규칙(서버·브라우저·테스트 공용). 네트워크·쿠키·로그가 없다.
// 공급자가 돌려준 error_description 등 외부 문자열은 화면·URL·로그로 다시 내보내지 않고, 아래의 고정 코드로만 바꿔 전달한다.

export type AuthErrorCode =
  | "oauth_cancelled"
  | "oauth_failed"
  | "account_suspended"
  | "oauth_start_failed"
  | "oauth_email_required"
  | "oauth_email_unverified";

export const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  oauth_cancelled: "로그인이 취소되었습니다. 다시 시도하거나 다른 방법으로 로그인해 주세요.",
  oauth_failed: "로그인을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.",
  account_suspended: "이용이 제한된 계정입니다. 로그인할 수 없습니다.",
  oauth_start_failed: "로그인을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.",
  oauth_email_required: "이메일 제공에 동의하지 않았거나 이메일이 없는 계정은 이용할 수 없습니다. 계정에서 이메일 제공에 동의한 뒤 다시 시도하거나 다른 방법으로 로그인해 주세요.",
  oauth_email_unverified: "이메일이 인증되지 않은 계정은 이용할 수 없습니다. 계정에서 이메일을 인증한 뒤 다시 시도하거나 다른 방법으로 로그인해 주세요.",
};

export function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(AUTH_ERROR_MESSAGES, value);
}

// 공급자 오류 질의값을 고정 코드로 줄인다. 사용자가 동의 화면에서 취소한 경우만 '취소'로 구분한다.
// 이메일 관련 거부는 Supabase Auth 가 돌려주는 error_code(미검증 이메일) 또는 알려진 오류 문구(이메일 미제공)로만 판별하며, 문구 자체는 어디에도 내보내지 않는다.
export function classifyProviderError(
  error: string | null | undefined,
  errorCode?: string | null,
  errorDescription?: string | null,
): AuthErrorCode {
  if (errorCode === "provider_email_needs_verification") return "oauth_email_unverified";
  if (error === "server_error" && typeof errorDescription === "string" && /getting user email from external provider/i.test(errorDescription)) {
    return "oauth_email_required";
  }
  return error === "access_denied" ? "oauth_cancelled" : "oauth_failed";
}


// 인증 화면 주소의 error 값(질의 또는 해시)을 안내 문구로 바꾼다. 알 수 없는 값은 일반 실패 문구로 처리해 임의 문자열이 노출되지 않는다.
export function authErrorMessageFor(params: URLSearchParams): string {
  const raw = params.get("error");
  if (raw === null) return "";
  return AUTH_ERROR_MESSAGES[isAuthErrorCode(raw) ? raw : classifyProviderError(raw)];
}

export type CallbackDecision = { kind: "exchange"; code: string; next: string } | { kind: "failure"; error: AuthErrorCode; next: string };

// 인증 코드 길이 상한은 비정상 요청을 교환 호출 전에 걸러내기 위한 값이다(정상 코드는 훨씬 짧다).
const MAX_CODE_LENGTH = 512;

export function decideCallback(searchParams: URLSearchParams): CallbackDecision {
  const next = sanitizeNext(searchParams.get("next"));
  const providerError = searchParams.get("error");
  if (providerError !== null) {
    const error = classifyProviderError(providerError, searchParams.get("error_code"), searchParams.get("error_description"));
    return { kind: "failure", error, next };
  }
  const code = searchParams.get("code");
  if (!code || code.length > MAX_CODE_LENGTH || /[\s\u0000-\u001f\u007f]/.test(code)) return { kind: "failure", error: "oauth_failed", next };
  return { kind: "exchange", code, next };
}

export function failurePath(error: AuthErrorCode, next: string): string {
  return withNext(`/auth?error=${error}`, next);
}

// 교환이 끝난 회원의 이동 경로. 닉네임이 없으면 프로필 설정(완료 후 next 로 복귀), 있으면 next.
export function postLoginPath(nickname: string | null | undefined, next: string): string {
  const safe = sanitizeNext(next);
  return nickname ? safe : withNext("/profile-setup", safe);
}
