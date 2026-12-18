// 소셜 로그인 공급자 등록부. 공급자 추가는 이 목록과 Supabase·공급자 설정으로 끝나도록 둔다.
// 아직 구현하지 않은 공급자는 목록에 넣지 않는다(화면에 버튼이 나타나지 않고 시작 함수도 거부한다).
// 클라이언트 비밀키·토큰은 어떤 경우에도 이 앱 코드에 두지 않는다. 공급자 비밀키는 Supabase Auth 설정에만 있다.
export const SOCIAL_PROVIDERS = {
  google: {
    id: "google",
    label: "Google",
    /** Supabase Auth 가 인식하는 공급자 이름 */
    supabaseProvider: "google",
    /** 공급자 인증 화면으로 전달하는 추가 질의값. 로그인할 때마다 계정을 선택하게 한다. */
    queryParams: { prompt: "select_account" },
  },
  kakao: {
    id: "kakao",
    label: "카카오",
    supabaseProvider: "kakao",
    /** 카카오는 기본 동의항목(이메일·프로필)을 Supabase Auth 가 요청하므로 추가 질의값이 없다. */
    queryParams: {},
  },
  naver: {
    id: "naver",
    label: "네이버",
    /**
     * Supabase 사용자 정의 OAuth 공급자 식별자. 공급자 등록(관리 API·대시보드)은 운영자 작업이며 config.toml 로는 설정하지 않는다.
     * 네이버 회원정보 응답이 중첩 구조({ response: { id, email } })라 Supabase 가 바로 해석하지 못하므로,
     * 등록 전에는 이 공급자가 "이용할 수 없음"으로 안내된다(docs/step09-naver-login.md).
     */
    supabaseProvider: "custom:naver",
    /** 이름·성별·생년월일·전화번호·프로필 사진 등은 요청하지 않는다. 동의항목은 이메일만 쓰도록 개발자센터에서 설정한다. */
    queryParams: {},
  },
} as const;

export type SocialProviderId = keyof typeof SOCIAL_PROVIDERS;

export function isSocialProviderId(value: unknown): value is SocialProviderId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SOCIAL_PROVIDERS, value);
}

export const ENABLED_SOCIAL_PROVIDERS = Object.values(SOCIAL_PROVIDERS);

export const CUSTOM_PROVIDER_PREFIX = "custom:";

export function isCustomSupabaseProvider(supabaseProvider: string): boolean {
  return supabaseProvider.startsWith(CUSTOM_PROVIDER_PREFIX);
}

// 사용자 정의 공급자는 /auth/v1/settings 의 external 목록에 나타나지 않으므로 authorize 요청의 응답으로 등록 여부를 가늠한다.
// 리디렉션(3xx 또는 opaqueredirect)이면 등록·활성, 400/404 면 미등록·비활성, 그 외(네트워크·CORS·5xx)는 서버 검증에 맡긴다.
export function isAuthorizeProbeAvailable(response: { type?: string; status: number }): boolean {
  if (response.type === "opaqueredirect") return true;
  if (response.status === 400 || response.status === 404) return false;
  return true;
}

// Supabase Auth 공개 설정(/auth/v1/settings)에서 해당 공급자가 꺼져 있다고 명시된 경우에만 false.
// 설정을 읽지 못했거나 형식이 다르면 true 로 두어 서버 쪽 검증에 맡긴다(우회가 아니라 사전 안내용이다).
export function isProviderAvailable(settings: unknown, supabaseProvider: string): boolean {
  if (typeof settings !== "object" || settings === null) return true;
  const external = (settings as { external?: unknown }).external;
  if (typeof external !== "object" || external === null) return true;
  return (external as Record<string, unknown>)[supabaseProvider] !== false;
}
