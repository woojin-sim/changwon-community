
import { createBrowserClient } from "@supabase/ssr";

import { assertSafeSupabaseTarget } from "@/lib/supabase/envGuard";

export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  // 로컬 실행에서 운영 DB 로 향하면 클라이언트 생성 단계에서 즉시 차단한다.
  assertSafeSupabaseTarget(url, process.env.NEXT_PUBLIC_APP_ENV);
  return createBrowserClient(url!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);
}
