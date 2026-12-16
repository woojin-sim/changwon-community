import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { assertSafeSupabaseTarget } from "@/lib/supabase/envGuard";

// 서버 컴포넌트용 Supabase 클라이언트. 브라우저 클라이언트와 같은 쿠키 세션을 읽으며 service_role 을 쓰지 않는다.
// 서버 컴포넌트에서는 쿠키를 쓸 수 없으므로 토큰 갱신은 src/proxy.ts 가 담당한다.
export async function createServerSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  assertSafeSupabaseTarget(url, process.env.NEXT_PUBLIC_APP_ENV);

  const cookieStore = await cookies();
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // 서버 컴포넌트에서는 쓰기가 불가능하다. 갱신은 proxy 에서 처리한다.
        }
      },
    },
  });
}
