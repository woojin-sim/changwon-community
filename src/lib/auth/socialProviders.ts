// 소셜 로그인 공급자 등록부. 공급자 추가(STEP 08 카카오, STEP 09 네이버)는 이 목록과 Supabase·공급자 설정으로 끝나도록 둔다.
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
} as const;

export type SocialProviderId = keyof typeof SOCIAL_PROVIDERS;

export function isSocialProviderId(value: unknown): value is SocialProviderId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SOCIAL_PROVIDERS, value);
}

export const ENABLED_SOCIAL_PROVIDERS = Object.values(SOCIAL_PROVIDERS);
