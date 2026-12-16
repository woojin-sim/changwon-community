import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { NEXT_PATH_HEADER } from "@/lib/nextPathHeader";
import { assertSafeSupabaseTarget } from "@/lib/supabase/envGuard";

// 세션 쿠키 갱신 전용이다. 접근을 막거나 리다이렉트하지 않으며, 접근 판정은 서버 layout(MemberOnly)이 한다.
// 서버 컴포넌트는 쿠키를 쓸 수 없어, 만료된 토큰을 서버에서 갱신하면 브라우저 세션이 깨질 수 있어 여기서 먼저 갱신한다.
// 가드가 로그인 후 복귀 경로를 알 수 있도록 요청 경로를 내부 요청 헤더로 넘긴다(클라이언트에는 노출되지 않는다).
export async function proxy(request: NextRequest) {
  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.set(NEXT_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  let response = NextResponse.next({ request: { headers: upstreamHeaders } });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;
  // 로컬 실행에서 운영 DB 로 향하면 요청을 즉시 실패시킨다.
  assertSafeSupabaseTarget(url, process.env.NEXT_PUBLIC_APP_ENV);

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers: upstreamHeaders } });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });

  try {
    await supabase.auth.getClaims();
  } catch {
    // 갱신 실패는 접근 판정 단계에서 fail closed 로 처리된다.
  }
  return response;
}

export const config = {
  matcher: [
    "/",
    "/auth",
    "/profile-setup",
    "/board/:path*",
    "/feed/:path*",
    "/messages/:path*",
    "/notices/:path*",
    "/notifications/:path*",
    "/my-activity/:path*",
    "/profile/:path*",
  ],
};
