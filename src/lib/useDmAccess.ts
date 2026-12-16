"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type DmAccess =
  | { status: "loading" }
  | { status: "login_required" }
  | { status: "error" }
  | { status: "member"; approved: boolean };

// 로그인·이용 권한 여부는 화면 안내용입니다. 실제 권한은 dm_* RPC 가 DB 에서 다시 검사합니다.
export function useDmAccess(supabase: SupabaseClient): DmAccess {
  const [access, setAccess] = useState<DmAccess>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: auth } = await supabase.auth.getUser();
        if (cancelled) return;
        if (!auth.user) {
          setAccess({ status: "login_required" });
          return;
        }
        const { data, error } = await supabase
          .from("profiles")
          .select("nickname, status")
          .eq("id", auth.user.id)
          .maybeSingle();
        if (cancelled) return;
        if (error) setAccess({ status: "error" });
        else setAccess({ status: "member", approved: data?.status === "active" && Boolean(data?.nickname) });
      } catch {
        if (!cancelled) setAccess({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  return access;
}
