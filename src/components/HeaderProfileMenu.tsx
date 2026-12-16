"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ProfileAvatar from "@/components/ProfileAvatar";
import { fetchMyExtras } from "@/lib/profileExtras";
import { createClient } from "@/lib/supabase/client";

type Me = { userId: string; hasAvatar: boolean; avatarVersion: string | null; isAdmin: boolean };
type State = "checking" | "anonymous" | Me;

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const itemClass = `flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 ${focusRing}`;

// 홈 헤더 우측 상단 프로필 메뉴. 인증은 기존과 같은 브라우저 Supabase 클라이언트(쿠키 세션)를 쓰며,
// 여기서 읽는 사용자 ID 는 링크 표시용일 뿐이다. 데이터 접근 권한은 서버(RPC·RLS)가 auth.uid() 로 다시 확인한다.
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
      setState((current) =>
        typeof current === "object" && current.userId === userId
          ? current
          : { userId, hasAvatar: false, avatarVersion: null, isAdmin: false }
      );
      // 사진·관리자 여부 조회는 보조 기능이다. 실패(SQL 미적용 포함)하면 기본 아바타·일반 메뉴를 유지한다.
      // 관리자 여부는 메뉴 표시에만 쓰며, 각 admin 화면과 RPC 는 접근 시 서버(RLS·RPC)가 다시 검사한다.
      const [extras, isAdmin] = await Promise.all([fetchMyExtras(supabase), checkAdmin(userId)]);
      if (!active) return;
      setState((current) =>
        typeof current === "object" && current.userId === userId
          ? {
              userId,
              hasAvatar: extras ? extras.hasAvatar : current.hasAvatar,
              avatarVersion: extras ? extras.avatarVersion : current.avatarVersion,
              isAdmin,
            }
          : current
      );
    }

    async function checkAdmin(userId: string) {
      try {
        const { data, error: adminError } = await supabase
          .from("midhigh_admins")
          .select("user_id")
          .eq("user_id", userId)
          .maybeSingle();
        return !adminError && Boolean(data);
      } catch {
        return false;
      }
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
      router.replace("/auth");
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

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label="내 프로필 메뉴"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-full ${focusRing}`}
      >
        <ProfileAvatar
          supabase={supabase}
          userId={state.userId}
          hasAvatar={state.hasAvatar}
          version={state.avatarVersion}
          label="내 프로필 사진"
          className="h-9 w-9"
        />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute right-0 top-full z-20 mt-2 w-56 max-w-[calc(100vw-2.5rem)] rounded-xl border border-gray-200 bg-white p-2 shadow-lg"
      >
        <Link href={`/profile/${state.userId}`} onClick={close} className={itemClass}>
          내 프로필 보기
        </Link>
        <Link href="/profile-setup" onClick={close} className={itemClass}>
          프로필 편집
        </Link>
        <Link href="/my-activity" onClick={close} className={itemClass}>
          나의 활동
        </Link>
        <Link href="/my-activity/sanctions" onClick={close} className={itemClass}>
          제재·조치 안내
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
