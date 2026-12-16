"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { recordCheckin } from "@/lib/memberLevelClient";

// 로그인한 회원이 공통 상단을 열면 하루 1회만 출석을 기록한다(날짜 기준은 서버). 화면에는 아무것도 그리지 않는다.
// localStorage 는 불필요한 반복 호출을 줄이기 위한 것일 뿐이며, 중복 방지는 서버의 (회원, 날짜) 기본키가 맡는다.
function todayKst(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export default function MemberLevelCheckin() {
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data } = await createClient().auth.getSession();
        const userId = data.session?.user.id;
        if (!active || !userId) return;
        const key = `changwon-community:checkin:${userId}`;
        const today = todayKst();
        if (window.localStorage.getItem(key) === today) return;
        const result = await recordCheckin();
        if (result) window.localStorage.setItem(key, today);
      } catch {
        // 출석 실패는 화면 이용을 막지 않는다. 다음 방문 때 다시 시도한다.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return null;
}
