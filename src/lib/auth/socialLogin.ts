import type { SupabaseClient } from "@supabase/supabase-js";
import { SOCIAL_PROVIDERS, isSocialProviderId, type SocialProviderId } from "@/lib/auth/socialProviders";
import { withNext } from "@/lib/safeNext";

// 브라우저에서 소셜 로그인을 시작한다(PKCE: code verifier 는 @supabase/ssr 브라우저 클라이언트가 쿠키에 보관).
// 성공하면 브라우저가 공급자 화면으로 이동하므로 이 함수는 돌아오지 않는다. 실패하면 false.
// 공급자는 등록부(SOCIAL_PROVIDERS)에 있는 것만 허용하고, 콜백 주소는 항상 현재 사이트의 /auth/callback 이다.
export async function startSocialLogin(supabase: SupabaseClient, providerId: SocialProviderId, next: string): Promise<boolean> {
  if (!isSocialProviderId(providerId)) return false;
  const provider = SOCIAL_PROVIDERS[providerId];
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: provider.supabaseProvider,
      options: {
        redirectTo: `${window.location.origin}${withNext("/auth/callback", next)}`,
        queryParams: { ...provider.queryParams },
      },
    });
    return !error;
  } catch {
    return false;
  }
}
