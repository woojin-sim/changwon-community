"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { checkIsAdmin } from "@/lib/adminAccess";
import { createClient } from "@/lib/supabase/client";

type Me = { userId: string; nickname: string | null; isAdmin: boolean };
type State = "checking" | "anonymous" | Me;

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const itemClass = `flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 ${focusRing}`;

// 홈 헤더 우측 상단 회원 메뉴. 인증은 브라우저 Supabase 클라이언트(쿠키 세션)를 쓰며, 여기서 읽는 정보는 표시용일 뿐이다.
// 접근 권한은 서버 가드(MemberOnly)와 DB(RLS·RPC)가 auth.uid() 로 다시 확인한다.
// 프로필 보기·나의 활동 등 이전 서비스 DB 에 의존하던 메뉴는 해당 기능이 새 DB 로 구현되는 STEP 에서 복원한다(docs/step06-profile-auth.md).
export default function HeaderProfileMenu() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [state, setState] = useState<State>("checking");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    let active = true;

    async function apply(userId: string | null) {
      if (!active) return;
      if (!userId) {
        setState("anonymous");
        return;
      }
      setState((current) => (typeof current === "object" && current.userId === userId ? current : { userId, nickname: null, isAdmin: false }));
      // 닉네임·관리자 여부 조회는 표시용이다. 실패하면 닉네임 없음·일반 메뉴로 둔다(관리자로 취급하지 않는다).
      const [profile, isAdmin] = await Promise.all([
        supabase.from("profiles").select("nickname").eq("id", userId).maybeSingle(),
        checkIsAdmin(supabase),
      ]);
      if (!active) return;
      const nickname = !profile.error && typeof profile.data?.nickname === "string" ? profile.data.nickname : null;
      setState((current) => (typeof current === "object" && current.userId === userId ? { userId, nickname, isAdmin } : current));
    }

    supabase.auth
      .getSession()
      .then(({ data }) => apply(data.session?.user.id ?? null))
      .catch(() => apply(null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      void apply(session?.user.id ?? null);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      setOpen(false);
      setState("anonymous");
      router.replace("/");
      router.refresh();
    } catch {
      setError("로그아웃하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking") {
    return <span aria-hidden="true" className="inline-block h-11 w-11" />;
  }

  if (state === "anonymous") {
    return (
      <Link
        href="/auth"
        className={`inline-flex min-h-11 items-center rounded-full border border-blue-600 px-4 text-sm font-semibold text-blue-600 hover:bg-blue-50 ${focusRing}`}
      >
        로그인
      </Link>
    );
  }

  const close = () => setOpen(false);
  const initial = state.nickname ? Array.from(state.nickname)[0] : "?";

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label="내 메뉴"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-full ${focusRing}`}
      >
        <span aria-hidden="true" className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-sm font-bold text-blue-700">
          {initial}
        </span>
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute right-0 top-full z-20 mt-2 w-56 max-w-[calc(100vw-2.5rem)] rounded-xl border border-gray-200 bg-white p-2 shadow-lg"
      >
        <p className="truncate px-3 py-2 text-sm font-semibold text-gray-900">{state.nickname ?? "닉네임 설정 전"}</p>
        <Link href="/profile-setup" onClick={close} className={itemClass}>
          {state.nickname ? "프로필 설정" : "닉네임 설정하기"}
        </Link>
        {state.isAdmin && (
          <Link href="/admin" onClick={close} className={itemClass}>
            관리자 센터
          </Link>
        )}
        <button type="button" onClick={handleLogout} disabled={busy} className={`${itemClass} disabled:opacity-50`}>
          {busy ? "로그아웃 중..." : "로그아웃"}
        </button>
        {error && (
          <p role="alert" className="px-3 pb-2 pt-1 text-xs text-red-600">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
