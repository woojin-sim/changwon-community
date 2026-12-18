import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SOCIAL_PROVIDERS,
  isAuthorizeProbeAvailable,
  isCustomSupabaseProvider,
  isProviderAvailable,
  isSocialProviderId,
  type SocialProviderId,
} from "@/lib/auth/socialProviders";
import { withNext } from "@/lib/safeNext";

// 브라우저에서 소셜 로그인을 시작한다(PKCE: code verifier 는 @supabase/ssr 브라우저 클라이언트가 쿠키에 보관).
// 성공하면 브라우저가 공급자 화면으로 이동하므로 이 함수는 돌아오지 않는다.
// 실패하면 "failed", Supabase Auth 에서 공급자가 꺼져 있으면 "unavailable"(Auth 의 JSON 오류 화면으로 이동하지 않게 사전 확인).
// 공급자는 등록부(SOCIAL_PROVIDERS)에 있는 것만 허용하고, 콜백 주소는 항상 현재 사이트의 /auth/callback 이다.
export type SocialLoginStart = "started" | "unavailable" | "failed";

export async function startSocialLogin(supabase: SupabaseClient, providerId: SocialProviderId, next: string): Promise<SocialLoginStart> {
  if (!isSocialProviderId(providerId)) return "failed";
  const provider = SOCIAL_PROVIDERS[providerId];
  if (!(await isProviderEnabledOnServer(provider.supabaseProvider))) return "unavailable";
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: provider.supabaseProvider,
      options: {
        redirectTo: `${window.location.origin}${withNext("/auth/callback", next)}`,
        queryParams: { ...provider.queryParams },
      },
    });
    return error ? "failed" : "started";
  } catch {
    return "failed";
  }
}

async function isCustomProviderConfigured(url: string, key: string, supabaseProvider: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/auth/v1/authorize?provider=${encodeURIComponent(supabaseProvider)}`, {
      headers: { apikey: key },
      redirect: "manual",
      cache: "no-store",
    });
    return isAuthorizeProbeAvailable(res);
  } catch {
    return true;
  }
}

async function isProviderEnabledOnServer(supabaseProvider: string): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return true;
  if (isCustomSupabaseProvider(supabaseProvider)) return isCustomProviderConfigured(url, key, supabaseProvider);
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key }, cache: "no-store" });
    if (!res.ok) return true;
    return isProviderAvailable(await res.json(), supabaseProvider);
  } catch {
    return true;
  }
}
