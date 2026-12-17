import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decideCallback, failurePath, postLoginPath, type AuthErrorCode } from "@/lib/auth/oauthCallback";
import { assertSafeSupabaseTarget } from "@/lib/supabase/envGuard";

// 소셜 로그인(PKCE) 콜백. 공급자 → Supabase Auth → 이 경로(?code=…&next=…) 순서로 도착한다.
//  - 인증 코드는 이 브라우저가 로그인을 시작할 때 저장한 code verifier 쿠키와 함께만 세션으로 교환된다(다른 곳에서 만든 코드는 실패).
//  - 세션 쿠키는 최종 응답에 직접 실어 보낸다. 모든 응답은 공유 캐시·프록시에 저장되지 않도록 no-store 로 보낸다.
//  - 이동 경로는 항상 같은 사이트의 내부 경로(sanitizeNext)이며, 외부 주소로는 보내지 않는다.
//  - 토큰·인증 코드·공급자 오류 문구·이메일은 로그와 응답에 남기지 않는다(고정 오류 코드만 전달).
//  - 이메일 문자열로 기존 계정을 합치거나 기존 프로필을 덮어쓰지 않는다. 프로필은 ensure_my_profile()(멱등)만 호출한다.
const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
} as const;

type PendingCookie = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };

export async function GET(request: NextRequest) {
  const cookieJar = new Map<string, PendingCookie>();
  const extraHeaders = new Map<string, string>();

  // 상대 경로 Location 으로 보낸다. 프록시·개발 서버가 요청 호스트를 다르게 보고해도(127.0.0.1 ↔ localhost)
  // 세션 쿠키를 받은 바로 그 호스트에서 이어지고, 외부 주소로는 구조적으로 이동할 수 없다.
  function redirect(path: string) {
    const safePath = /^\/(?![/\\])[^\u0000-\u001f\u007f]*$/.test(path) ? path : "/";
    const response = new NextResponse(null, { status: 303, headers: { Location: safePath } });
    for (const [name, value] of Object.entries(NO_STORE_HEADERS)) response.headers.set(name, value);
    cookieJar.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
    extraHeaders.forEach((value, name) => response.headers.set(name, value));
    // 세션 쿠키를 싣는 응답은 반드시 저장 금지여야 하므로 마지막에 한 번 더 고정한다.
    response.headers.set("Cache-Control", NO_STORE_HEADERS["Cache-Control"]);
    return response;
  }

  const decision = decideCallback(request.nextUrl.searchParams);
  if (decision.kind === "failure") return redirect(failurePath(decision.error, decision.next));

  const fail = (error: AuthErrorCode) => redirect(failurePath(error, decision.next));

  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return fail("oauth_failed");
    assertSafeSupabaseTarget(url, process.env.NEXT_PUBLIC_APP_ENV);

    const supabase = createServerClient(url, key, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value, options }) => cookieJar.set(name, { name, value, options }));
          Object.entries(headers ?? {}).forEach(([name, value]) => extraHeaders.set(name, value));
        },
      },
    });

    const { data, error } = await supabase.auth.exchangeCodeForSession(decision.code);
    if (error || !data.session) return fail("oauth_failed");

    const { data: profile, error: profileError } = await supabase.rpc("ensure_my_profile");
    if (profileError || !profile) {
      // 프로필 상태를 확인하지 못해도 접근 판정은 서버 가드가 다시 한다. 프로필 설정 화면이 상태를 재확인하고 오류를 안내한다.
      return redirect(postLoginPath(null, decision.next));
    }

    const { nickname, status } = profile as { nickname: string | null; status: string };
    if (status !== "active") {
      // 정지 회원은 세션을 남기지 않는다.
      await supabase.auth.signOut({ scope: "local" });
      // 라이브러리 내부 쿠키 갱신 순서에 의존하지 않고, 이 응답에 실린 세션 쿠키를 모두 삭제 지시로 덮어쓴다.
      cookieJar.forEach(({ name }) => {
        if (/^sb-.*-auth-token(\.\d+)?$/.test(name)) cookieJar.set(name, { name, value: "", options: { path: "/", maxAge: 0 } });
      });
      return fail("account_suspended");
    }
    return redirect(postLoginPath(nickname, decision.next));
  } catch {
    // 세션 생성 도중 예외가 나면 쿠키를 싣지 않고 종료한다.
    cookieJar.clear();
    return fail("oauth_failed");
  }
}
