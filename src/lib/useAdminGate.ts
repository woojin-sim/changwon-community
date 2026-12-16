"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export type AdminGate = { status: "loading" | "ok" | "denied"; message: string };

// 관리자 화면 접근 안내용 확인이다. 실제 권한은 모든 관리자 RPC 가 public.midhigh_admins 로 다시 검사한다.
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
          const { data: admin, error } = await supabase.from("midhigh_admins").select("user_id").eq("user_id", auth.user.id).maybeSingle();
          next = error || !admin ? { status: "denied", message: "관리자 권한이 없습니다." } : { status: "ok", message: "" };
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
