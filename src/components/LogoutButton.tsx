"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// 인증 안내 화면용 로그아웃 버튼. HeaderProfileMenu 와 같은 처리(브라우저 Supabase 클라이언트 signOut → /auth 이동 → refresh)를 쓴다.
// signOut 이 실패하면 이동하지 않고 오류만 보여 준다(로그아웃된 것처럼 처리하지 않음).
export default function LogoutButton({ className }: { className: string }) {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      router.replace("/auth");
      router.refresh();
    } catch {
      setError("로그아웃하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={handleLogout} disabled={busy} className={`${className} disabled:cursor-not-allowed disabled:opacity-50`}>
        {busy ? "로그아웃 중..." : "로그아웃"}
      </button>
      {error && (
        <p role="alert" className="w-full text-sm text-red-600">
          {error}
        </p>
      )}
    </>
  );
}
