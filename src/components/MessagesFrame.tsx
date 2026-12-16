"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { DM_RPC, dmBlockedHref, dmBoxHref, dmComposeHref, dmUnreadBadgeText, parseDmUnread } from "@/lib/directMessages";
import { BRAND_NAME } from "@/config/brand";
import { createClient } from "@/lib/supabase/client";
import type { DmAccess } from "@/lib/useDmAccess";

type Tab = "inbox" | "sent" | "new" | "blocked" | null;

const TABS: readonly { key: Exclude<Tab, null>; label: string; href: string }[] = [
  { key: "inbox", label: "받은 쪽지함", href: dmBoxHref("inbox") },
  { key: "sent", label: "보낸 쪽지함", href: dmBoxHref("sent") },
  { key: "new", label: "쪽지 쓰기", href: dmComposeHref() },
  { key: "blocked", label: "차단 목록", href: dmBlockedHref() },
];

// 쪽지 화면 공통 틀: 제목, 탭, 로그인·이용 권한 안내. children 은 이용 권한이 있는 회원에게만 렌더링됩니다.
// 받은 쪽지함 탭의 미열람 개수는 dm_unread_count() 가 서버에서 본인 기준으로 계산한 값만 표시합니다(실패하면 숨김).
export default function MessagesFrame({
  title,
  active,
  access,
  children,
}: {
  title: string;
  active: Tab;
  access: DmAccess;
  children: ReactNode;
}) {
  const supabase = useMemo(() => createClient(), []);
  const approved = access.status === "member" && access.approved;
  const [unread, setUnread] = useState<number | null>(null);

  useEffect(() => {
    if (!approved) return;
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase.rpc(DM_RPC.unreadCount);
        if (!cancelled) setUnread(error ? null : parseDmUnread(data));
      } catch {
        if (!cancelled) setUnread(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, approved]);

  const unreadText = unread === null ? "" : dmUnreadBadgeText(unread);

  return (
    <section className="w-full py-6">
      <p className="text-sm font-medium text-blue-600">{BRAND_NAME} / 쪽지</p>
      <h1 className="mt-2 text-2xl font-bold text-gray-900 md:text-3xl">{title}</h1>
      <p className="mt-2 text-xs text-gray-500">
        회원끼리 닉네임으로 주고받는 1:1 쪽지입니다. 쪽지는 보낸 사람과 받은 사람만 볼 수 있습니다.
      </p>

      <nav aria-label="쪽지 메뉴" className="mt-5 flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active === tab.key ? "page" : undefined}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              active === tab.key
                ? "border-blue-600 bg-blue-50 text-blue-700"
                : "border-gray-200 text-gray-600 hover:bg-gray-50"
            }`}
          >
            {tab.label}
            {tab.key === "inbox" && unreadText && (
              <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white">
                <span className="sr-only">읽지 않은 쪽지 </span>
                {unreadText}
              </span>
            )}
          </Link>
        ))}
      </nav>

      {access.status === "loading" && (
        <p role="status" className="py-12 text-center text-gray-400">회원 정보를 확인하는 중입니다.</p>
      )}
      {access.status === "error" && (
        <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">
          회원 정보를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.
        </p>
      )}
      {access.status === "login_required" && (
        <div className="mt-6 rounded-xl border border-gray-200 p-6 text-center">
          <p className="text-gray-700">쪽지는 로그인한 회원이 이용할 수 있습니다.</p>
          <Link
            href="/auth"
            className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-5 font-semibold text-white"
          >
            로그인하기
          </Link>
        </div>
      )}
      {access.status === "member" && !access.approved && (
        <div className="mt-6 rounded-xl border border-gray-200 p-4 text-sm text-gray-700">
          쪽지는 이용 권한이 있는 회원만 보내고 받을 수 있습니다. 회원 권한 체계 정비 후 이용 방법을 안내합니다.
        </div>
      )}
      {access.status === "member" && access.approved && children}
    </section>
  );
}
