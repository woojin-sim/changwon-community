
"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import SocialLoginButtons from "@/components/SocialLoginButtons";
import { authErrorMessageFor } from "@/lib/auth/oauthCallback";
import { sanitizeNext, withNext } from "@/lib/safeNext";

// 로그인 직후 이동 경로: 닉네임 설정을 마쳤으면 원래 가려던 경로(next), 아니면 프로필 설정 화면(완료 후 next 로 복귀).
// 프로필 조회가 실패해도 프로필 설정 화면이 상태를 다시 확인하므로 권한이 넓어지지 않는다.
async function postLoginPath(supabase: ReturnType<typeof createClient>, userId: string, next: string) {
  const { data, error } = await supabase.from("profiles").select("nickname").eq("id", userId).maybeSingle();
  return !error && data?.nickname ? next : withNext("/profile-setup", next);
}

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "signup" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const supabase = createClient();

    let active = true;

    // 서버 가드가 보낸 경우(?reason=session)에는 자동으로 홈으로 보내지 않는다. 서버가 세션을 인정하지 않았는데
    // 브라우저 세션만 보고 홈으로 되돌리면 / ↔ /auth 재로드가 무한 반복된다.
    const params = new URLSearchParams(window.location.search);
    const sentByGuard = params.get("reason") === "session";
    const next = sanitizeNext(params.get("next"));

    // 소셜 로그인 콜백이 돌려보낸 실패(질의) 또는 공급자가 해시로 돌려준 오류를 고정 문구로만 안내하고, 새로고침 시 반복되지 않도록 주소에서 지운다.
    const urlError = authErrorMessageFor(params) || authErrorMessageFor(new URLSearchParams(window.location.hash.replace(/^#/, "")));
    if (urlError) {
      // 개발 모드(StrictMode)에서 효과가 두 번 실행되어도 첫 실행의 안내가 사라지지 않도록 정리 여부와 무관하게 설정한다.
      queueMicrotask(() => setErrorMessage(urlError));
      window.history.replaceState(null, "", withNext("/auth", next));
    }

    // 서버가 검증한 사용자(getUser)가 있을 때만 이동한다. 확인에 실패하면 로그인 화면에 남는다.
    supabase.auth.getUser().then(async ({ data, error }) => {
      if (!active) return;
      if (!error && data.user) {
        if (sentByGuard) {
          setUserEmail(data.user.email ?? null);
          setChecking(false);
          return;
        }
        const target = await postLoginPath(supabase, data.user.id, next);
        if (active) router.replace(target);
        return;
      }
      setUserEmail(null);
      setChecking(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setUserEmail(session?.user.email ?? null);
      }
    );

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [router]);

  async function enterHome(supabase: ReturnType<typeof createClient>) {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      throw new Error("로그인 세션을 확인하지 못했습니다. 다시 시도해 주세요.");
    }
    router.replace(await postLoginPath(supabase, data.user.id, sanitizeNext(new URLSearchParams(window.location.search).get("next"))));
    router.refresh();
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;

    setErrorMessage("");
    setMessage("");

    if (mode === "signup" && password !== confirmPassword) {
      setErrorMessage("비밀번호가 일치하지 않습니다.");
      return;
    }

    setLoading(true);

    try {
      const supabase = createClient();

      if (mode === "forgot") {
        // 가입 여부가 드러나지 않도록 결과와 상관없이 같은 안내를 보인다. 요청 한도 초과 등 전송 오류만 알린다.
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/auth/reset`,
        });
        if (error && error.status === 429) throw error;
        setMessage("입력한 주소로 가입된 계정이 있으면 비밀번호 재설정 메일을 보냈습니다. 메일함을 확인해 주세요.");
        return;
      }

      if (mode === "signup") {
        if (password.length < 8) {
          setErrorMessage("비밀번호는 8자 이상 입력해 주세요.");
          return;
        }

        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth`,
          },
        });

        if (error) throw error;

        if (data.session) {
          await enterHome(supabase);
        } else {
          setMessage(
            "회원가입 요청이 접수되었습니다. 인증 이메일을 확인해 주세요."
          );
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

        if (error) throw error;
        if (!data.session) {
          throw new Error("로그인 세션을 확인하지 못했습니다. 다시 시도해 주세요.");
        }

        await enterHome(supabase);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "오류가 발생했습니다."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    setErrorMessage("");
    const supabase = createClient();
    const { error } = await supabase.auth.signOut();

    if (error) {
      setErrorMessage(error.message);
    } else {
      setUserEmail(null);
      setPassword("");
      setConfirmPassword("");
      setMessage("로그아웃되었습니다.");
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-sm">
        <Link href="/" className="text-2xl font-extrabold text-gray-900">
          {BRAND_NAME}
        </Link>

        {checking ? (
          <p className="mt-8 text-gray-500">로그인 상태 확인 중...</p>
        ) : userEmail ? (
          <div className="mt-8">
            <h1 className="text-2xl font-bold text-gray-900">
              로그인 완료
            </h1>
            <p className="mt-4 break-all text-gray-600">
              {userEmail}
            </p>
            <p className="mt-3 text-sm text-gray-500">
              현재 계정으로 이 화면에 접근할 수 없어 로그인 화면으로 이동했습니다. 계정을 바꾸려면 로그아웃해 주세요.
            </p>
            <button
              onClick={handleLogout}
              className="mt-7 w-full rounded-xl border border-gray-300 py-3 font-semibold text-gray-700 hover:bg-gray-50"
            >
              로그아웃
            </button>
          </div>
        ) : (
          <>
            <h1 className="mt-8 text-2xl font-bold text-gray-900">
              {mode === "login" ? "로그인" : mode === "signup" ? "회원가입" : "비밀번호 재설정"}
            </h1>
            <p className="mt-2 text-sm text-gray-500">
              {BRAND_NAME} 커뮤니티
            </p>

            <div className="mt-7 flex rounded-xl bg-gray-100 p-1">
              {(["login", "signup"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setMode(value);
                    setMessage("");
                    setErrorMessage("");
                  }}
                  className={`flex-1 rounded-lg py-3 text-sm font-semibold ${
                    mode === value || (value === "login" && mode === "forgot")
                      ? "bg-white text-blue-600 shadow-sm"
                      : "text-gray-500"
                  }`}
                >
                  {value === "login" ? "로그인" : "회원가입"}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="mt-7 space-y-5">
              <div>
                <label className="mb-2 block text-sm font-medium text-gray-700">
                  이메일
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="이메일 주소"
                  className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
                />
              </div>

              {mode !== "forgot" && (
                <div>
                  <label className="mb-2 block text-sm font-medium text-gray-700">
                    비밀번호
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="비밀번호 8자 이상"
                    className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
                  />
                </div>
              )}

              {mode === "signup" && (
                <div>
                  <label className="mb-2 block text-sm font-medium text-gray-700">
                    비밀번호 확인
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="비밀번호 다시 입력"
                    className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
                  />
                </div>
              )}

              {errorMessage && (
                <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
                  {errorMessage}
                </p>
              )}

              {message && (
                <p role="status" className="rounded-xl bg-blue-50 p-3 text-sm text-blue-700">
                  {message}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-blue-600 py-3.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {loading
                  ? "처리 중..."
                  : mode === "login"
                    ? "로그인"
                    : mode === "signup"
                      ? "회원가입"
                      : "재설정 메일 보내기"}
              </button>
            </form>

            {mode !== "forgot" && (
              <div className="mt-6">
                <p className="mb-3 flex items-center gap-3 text-xs text-gray-400 before:h-px before:flex-1 before:bg-gray-200 after:h-px after:flex-1 after:bg-gray-200">
                  또는
                </p>
                <SocialLoginButtons disabled={loading} onError={setErrorMessage} />
              </div>
            )}

            {mode !== "signup" && (
              <button
                type="button"
                onClick={() => {
                  setMode(mode === "login" ? "forgot" : "login");
                  setMessage("");
                  setErrorMessage("");
                }}
                className="mt-4 w-full text-center text-sm font-medium text-blue-600 hover:underline"
              >
                {mode === "login" ? "비밀번호를 잊으셨나요?" : "로그인으로 돌아가기"}
              </button>
            )}

          </>
        )}

        {userEmail && errorMessage && (
          <p role="alert" className="mt-4 text-sm text-red-600">
            {errorMessage}
          </p>
        )}
      </div>
    </main>
  );
}
