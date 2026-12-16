"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { BRAND_NAME } from "@/config/brand";
import {
  NOTIFICATION_RPC,
  describeNotificationError,
  describeNotificationReadError,
  isAppNotification,
  isUnreadNotification,
  notificationHref,
  notificationKindLabel,
  notificationText,
  parseUnreadCount,
  type AppNotification,
} from "@/lib/notifications";
import { createClient } from "@/lib/supabase/client";

type State =
  | { status: "loading" }
  | { status: "login_required" }
  | { status: "error"; message: string }
  | { status: "ok"; rows: AppNotification[]; names: Record<string, string>; unread: number };

// 읽음 처리 응답을 기다리는 최대 시간. 느리거나 실패해도 이동은 이 시간 이후 막지 않는다.
const READ_WAIT_MS = 1500;

function formatDate(date: string) {
  return new Date(date).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 내 글에 달린 댓글·답변·좋아요와 나를 구독한 회원 알림 목록. 수신자는 DB 가 auth.uid() 로 정하므로 클라이언트는 아무 ID 도 보내지 않는다.
// 읽음 처리(개별·모두)도 RPC 로만 하며, DB 가 내 알림만 바꾼다. 읽음 처리 실패는 이동을 막지 않는다.
export default function NotificationsPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const opening = useRef(false);
  const [state, setState] = useState<State>({ status: "loading" });
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: auth } = await supabase.auth.getUser();
        if (cancelled) return;
        if (!auth.user) {
          setState({ status: "login_required" });
          return;
        }
        const [{ data, error }, countResult] = await Promise.all([
          supabase.rpc(NOTIFICATION_RPC.list),
          supabase.rpc(NOTIFICATION_RPC.unreadCount),
        ]);
        if (cancelled) return;
        if (error || !Array.isArray(data) || !data.every(isAppNotification)) {
          setState({ status: "error", message: describeNotificationError(error) });
          return;
        }
        const names: Record<string, string> = {};
        const ids = Array.from(new Set(data.map((row) => row.actor_id)));
        if (ids.length > 0) {
          const { data: profiles } = await supabase.rpc("get_public_profiles", { p_user_ids: ids });
          for (const profile of profiles ?? []) {
            if (typeof profile.id === "string" && typeof profile.nickname === "string") {
              names[profile.id] = profile.nickname;
            }
          }
        }
        // 개수 RPC 가 실패하면 화면에 보이는 목록 기준으로 센다.
        const unread = (countResult.error ? null : parseUnreadCount(countResult.data)) ?? data.filter(isUnreadNotification).length;
        if (!cancelled) setState({ status: "ok", rows: data, names, unread });
      } catch {
        if (!cancelled) setState({ status: "error", message: describeNotificationError(null) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  function applyRead(id: number) {
    setState((prev) => {
      if (prev.status !== "ok") return prev;
      const target = prev.rows.find((row) => row.id === id);
      if (!target || !isUnreadNotification(target)) return prev;
      const readAt = new Date().toISOString();
      return {
        ...prev,
        rows: prev.rows.map((row) => (row.id === id ? { ...row, read_at: readAt } : row)),
        unread: Math.max(0, prev.unread - 1),
      };
    });
  }

  // 실패해도 예외를 던지지 않는다(이동을 막지 않기 위해). 성공했을 때만 화면 상태를 읽음으로 바꾼다.
  async function markRead(id: number): Promise<void> {
    try {
      const { data, error } = await supabase.rpc(NOTIFICATION_RPC.markRead, { p_id: id });
      if (!error && data === true) applyRead(id);
    } catch {
      // 읽음 처리 실패는 조용히 넘어가고 다음 방문 때 다시 읽지 않음으로 표시된다.
    }
  }

  async function markAllRead() {
    setActionError("");
    setMarkingAll(true);
    try {
      const { error } = await supabase.rpc(NOTIFICATION_RPC.markAllRead);
      if (error) {
        setActionError(describeNotificationReadError(error));
        return;
      }
      const readAt = new Date().toISOString();
      setState((prev) =>
        prev.status === "ok"
          ? { ...prev, unread: 0, rows: prev.rows.map((row) => (isUnreadNotification(row) ? { ...row, read_at: readAt } : row)) }
          : prev,
      );
    } catch {
      setActionError(describeNotificationReadError(null));
    } finally {
      setMarkingAll(false);
    }
  }

  // 일반 클릭: 읽음 처리를 잠깐 기다린 뒤 이동한다(실패·지연이어도 이동). 새 탭 열기 등은 기본 동작을 유지하고 읽음 처리만 한다.
  async function openNotification(event: MouseEvent<HTMLAnchorElement>, row: AppNotification, href: string) {
    if (!isUnreadNotification(row)) return;
    const plainClick = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (!plainClick) {
      void markRead(row.id);
      return;
    }
    event.preventDefault();
    if (opening.current) return;
    opening.current = true;
    try {
      await Promise.race([markRead(row.id), new Promise<void>((resolve) => setTimeout(resolve, READ_WAIT_MS))]);
    } finally {
      opening.current = false;
      router.push(href);
    }
  }

  return (
    <main className="py-6">
          <div className="w-full rounded-2xl bg-white p-6 shadow-sm md:p-10">
        <Link href="/" className="inline-flex min-h-11 items-center text-sm font-medium text-blue-600">
          ← {BRAND_NAME} 홈
        </Link>
        <h1 className="mt-4 text-2xl font-bold text-gray-900 md:text-3xl">알림</h1>
        <p className="mt-2 text-sm text-gray-500">내 글에 달린 댓글·답변·좋아요, 나를 구독한 회원, 새 쪽지가 최신순으로 표시됩니다.</p>

        {state.status === "loading" && (
          <p role="status" className="py-12 text-center text-gray-400">알림을 불러오는 중입니다.</p>
        )}
        {state.status === "login_required" && (
          <div className="mt-6 rounded-xl border border-gray-200 p-6 text-center">
            <p className="text-gray-700">알림은 로그인 후 확인할 수 있습니다.</p>
            <Link
              href="/auth"
              className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-5 font-semibold text-white"
            >
              로그인하기
            </Link>
          </div>
        )}
        {state.status === "error" && (
          <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">{state.message}</p>
        )}
        {state.status === "ok" &&
          (state.rows.length === 0 ? (
            <p className="py-12 text-center text-gray-500">아직 받은 알림이 없습니다.</p>
          ) : (
            <>
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <p role="status" className="text-sm font-medium text-gray-700">
                  {state.unread > 0 ? `읽지 않은 알림 ${state.unread}개` : "모든 알림을 읽었습니다."}
                </p>
                <button
                  type="button"
                  onClick={markAllRead}
                  disabled={state.unread === 0 || markingAll}
                  className="inline-flex min-h-11 items-center rounded-xl border border-gray-300 px-4 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  {markingAll ? "처리 중..." : "모두 읽음"}
                </button>
              </div>
              {actionError && (
                <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{actionError}</p>
              )}
              <ul className="mt-4 space-y-3">
                {state.rows.map((row) => {
                  const href = notificationHref(row);
                  const unread = isUnreadNotification(row);
                  const body = (
                    <>
                      <span className="inline-block rounded-full bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">
                        {notificationKindLabel(row.kind)}
                      </span>
                      {unread && <span className="ml-2 text-xs font-semibold text-red-600">새 알림</span>}
                      <p className={`mt-2 break-words text-base text-gray-900 ${unread ? "font-semibold" : ""}`}>
                        {notificationText(state.names[row.actor_id], row.kind)}
                      </p>
                      {row.post_title !== null && (
                        <p className="mt-1 break-words text-sm text-gray-600">글: {row.post_title}</p>
                      )}
                      <p className="mt-1 text-xs text-gray-400">{formatDate(row.created_at)}</p>
                    </>
                  );
                  const tone = unread ? "border-blue-200 bg-blue-50/40" : "border-gray-200";
                  return (
                    <li key={row.id}>
                      {href ? (
                        <Link
                          href={href}
                          onClick={(event) => openNotification(event, row, href)}
                          className={`block min-h-11 rounded-xl border p-4 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${tone}`}
                        >
                          {body}
                        </Link>
                      ) : (
                        <div className={`rounded-xl border p-4 ${tone}`}>{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ))}
      </div>
    </main>
  );
}
