// 네이버 회원정보(UserInfo) 중계의 핵심 로직. Deno·Node 어디서나 동작하도록 런타임 전용 API 를 쓰지 않는다.
//
// 배경: Supabase Auth 의 사용자 정의 OAuth 공급자(custom:naver)는 UserInfo 응답을 평면 구조(sub, email, email_verified)로만 읽는데,
// 네이버는 { resultcode, message, response: { id, email, ... } } 중첩 구조로 응답한다. 이 함수는 그 응답을 평면 구조로 바꾸어 준다.
//
// 보안 원칙
// - 호출 대상은 NAVER_PROFILE_URL 하나로 고정한다(요청 값으로 대상을 바꿀 수 없다. 열린 중계가 아니다).
// - 받은 액세스 토큰은 네이버로 전달하는 데만 쓰고 저장·기록하지 않는다. 오류 응답에도 토큰·네이버 응답 원문을 싣지 않는다.
// - 이메일은 네이버가 검증 여부를 알려 주지 않으므로 항상 email_verified=false 로 돌려준다(검증된 것으로 간주하지 않는다).
// - 고유 식별자(id)와 이메일 외의 개인정보(이름·별명·성별·생일·전화·프로필 사진 등)는 응답에 싣지 않는다.

export const NAVER_PROFILE_URL = "https://openapi.naver.com/v1/nid/me";
export const UPSTREAM_TIMEOUT_MS = 8000;

const TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]{10,2048}={0,2}$/;
const MAX_ID_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@<>"',;()[\]\\]+@[^\s@<>"',;()[\]\\]+\.[^\s@<>"',;()[\]\\]+$/;

export type FlatUserInfo = { sub: string; email?: string; email_verified: false };

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function invalidToken(): Response {
  return json(401, { error: "invalid_token" }, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
}

/** Authorization 헤더에서 Bearer 토큰만 꺼낸다. 형식이 다르면 null. */
export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header.trim());
  if (!match) return null;
  return TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

/** 네이버 프로필 응답을 평면 구조로 바꾼다. 유효하지 않으면 null(식별자가 없으면 로그인 근거가 될 수 없다). */
export function flattenNaverProfile(payload: unknown): FlatUserInfo | null {
  if (typeof payload !== "object" || payload === null) return null;
  const root = payload as { resultcode?: unknown; response?: unknown };
  if (root.resultcode !== "00") return null;
  if (typeof root.response !== "object" || root.response === null) return null;
  const profile = root.response as { id?: unknown; email?: unknown };
  if (typeof profile.id !== "string") return null;
  const id = profile.id.trim();
  if (id.length === 0 || id.length > MAX_ID_LENGTH || /\s/.test(id)) return null;

  const result: FlatUserInfo = { sub: id, email_verified: false };
  if (typeof profile.email === "string") {
    const email = profile.email.trim();
    if (email.length > 0 && email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email)) result.email = email;
  }
  return result;
}

export type RelayOptions = {
  /** 시험에서 네이버 서버를 대신하는 fetch. 운영에서는 기본 fetch 를 쓴다. */
  fetchImpl?: typeof fetch;
};

export async function handleUserInfoRequest(request: Request, options: RelayOptions = {}): Promise<Response> {
  if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { Allow: "GET" });

  const token = extractBearerToken(request.headers.get("authorization"));
  if (!token) return invalidToken();

  const doFetch = options.fetchImpl ?? fetch;
  let upstream: Response;
  try {
    upstream = await doFetch(NAVER_PROFILE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return json(502, { error: "upstream_unavailable" });
  }

  if (upstream.status === 401 || upstream.status === 403) return invalidToken();
  if (!upstream.ok) return json(502, { error: "upstream_error" });

  let payload: unknown;
  try {
    payload = await upstream.json();
  } catch {
    return json(502, { error: "upstream_invalid_response" });
  }

  // 네이버는 오류도 HTTP 200 + resultcode 로 돌려줄 수 있으므로 resultcode 와 식별자를 함께 확인한다.
  const flat = flattenNaverProfile(payload);
  if (!flat) return invalidToken();
  return json(200, flat);
}
