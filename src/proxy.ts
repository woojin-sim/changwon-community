import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// 세션 쿠키 갱신 전용이다. 접근을 막거나 리다이렉트하지 않으며, 접근 판정은 서버 layout(ApprovedOnly)이 한다.
// 서버 컴포넌트는 쿠키를 쓸 수 없어, 만료된 토큰을 서버에서 갱신하면 브라우저 세션이 깨질 수 있어 여기서 먼저 갱신한다.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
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
    "/board/:path*",
    "/feed/:path*",
    "/messages/:path*",
    "/notifications/:path*",
    "/my-activity/:path*",
    "/profile/:path*",
  ],
};
