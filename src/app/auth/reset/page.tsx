"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

// 비밀번호 재설정 메일의 링크로 들어오는 화면이다. 링크의 코드가 브라우저 세션으로 교환된 경우에만 새 비밀번호를 받는다.
export default function ResetPasswordPage() {
  const [ready, setReady] = useState<"checking" | "ok" | "invalid">("checking");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const supabase = createClient();
    let active = true;

    const check = async () => {
      const { data, error } = await supabase.auth.getUser();
      if (!active) return;
      setReady(!error && data.user ? "ok" : "invalid");
    };

    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") void check();
    });
    // 코드 교환이 끝나기를 잠시 기다린 뒤 확인한다. 만료·재사용된 링크는 세션이 없어 invalid 가 된다.
    const timer = window.setTimeout(() => void check(), 1500);

    return () => {
      active = false;
      window.clearTimeout(timer);
      listener.subscription.unsubscribe();
    };
  }, []);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setErrorMessage("");

    if (password.length < 8) {
      setErrorMessage("비밀번호는 8자 이상 입력해 주세요.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("비밀번호가 일치하지 않습니다.");
      return;
    }

    setLoading(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setDone(true);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "비밀번호를 변경하지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-sm">
        <Link href="/" className="text-2xl font-extrabold">
          <span className="text-blue-600">MID</span>
          <span className="text-gray-900">HIGH</span>
        </Link>
        <h1 className="mt-8 text-2xl font-bold text-gray-900">새 비밀번호 설정</h1>

        {ready === "checking" ? (
          <p className="mt-6 text-gray-500">재설정 링크를 확인하는 중...</p>
        ) : ready === "invalid" ? (
          <div className="mt-6">
            <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
              재설정 링크가 만료되었거나 이미 사용되었습니다. 로그인 화면에서 재설정 메일을 다시 요청해 주세요.
            </p>
            <Link href="/auth" className="mt-5 inline-flex min-h-11 items-center text-sm font-semibold text-blue-600 hover:underline">
              로그인 화면으로
            </Link>
          </div>
        ) : done ? (
          <div className="mt-6">
            <p role="status" className="rounded-xl bg-blue-50 p-3 text-sm text-blue-700">
              비밀번호를 변경했습니다. 새 비밀번호로 이용해 주세요.
            </p>
            <Link href="/" className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-5 font-semibold text-white hover:bg-blue-700">
              홈으로 이동
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-5">
            <div>
              <label className="mb-2 block text-sm font-medium text-gray-700">새 비밀번호</label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="비밀번호 8자 이상"
                className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-gray-700">새 비밀번호 확인</label>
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
            {errorMessage && (
              <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
                {errorMessage}
              </p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-blue-600 py-3.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "처리 중..." : "비밀번호 변경"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
