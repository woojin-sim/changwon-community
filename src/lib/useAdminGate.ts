"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { checkIsAdmin } from "@/lib/adminAccess";

export type AdminGate = { status: "loading" | "ok" | "denied"; message: string };

// 관리자 화면 접근 안내용 확인이다. 실제 권한은 is_admin() 기반 서버·DB 검사가 담당한다(관리자 RPC 는 STEP 40 등에서 재구현).
export function useAdminGate(): AdminGate {
  const [gate, setGate] = useState<AdminGate>({ status: "loading", message: "" });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let next: AdminGate;
      try {
        const supabase = createClient();
        const { data: auth } = await supabase.auth.getUser();
        if (!auth.user) {
          next = { status: "denied", message: "로그인이 필요합니다." };
        } else {
          next = (await checkIsAdmin(supabase)) ? { status: "ok", message: "" } : { status: "denied", message: "관리자 권한이 없습니다." };
        }
      } catch {
        next = { status: "denied", message: "권한을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." };
      }
      if (!cancelled) setGate(next);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return gate;
}
