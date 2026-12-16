"use client";

import { useEffect, useState } from "react";
import { NOTIFICATION_RPC, parseUnreadCount, unreadBadgeText } from "@/lib/notifications";
import { createClient } from "@/lib/supabase/client";

// 홈 상단 알림 아이콘의 미확인 배지. 로그인 세션이 있을 때만 notification_unread_count() 를 호출하며,
// 개수는 DB 가 auth.uid() 기준으로 센다. 비로그인·오류·0건이면 아무것도 표시하지 않는다.
export default function NotificationBadge() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data: sessionData } = await supabase.auth.getSession();
        if (cancelled || !sessionData.session) return;
        const { data, error } = await supabase.rpc(NOTIFICATION_RPC.unreadCount);
        const parsed = error ? null : parseUnreadCount(data);
        if (!cancelled && parsed !== null) setCount(parsed);
      } catch {
        // 배지는 보조 표시이므로 실패해도 알림 아이콘과 페이지 이동에는 영향이 없다.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const text = unreadBadgeText(count);
  if (!text) return null;
  return (
    <span
      role="status"
      aria-label={`읽지 않은 알림 ${count}개`}
      className="absolute right-0 top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-4 text-white"
    >
      {text}
    </span>
  );
}
