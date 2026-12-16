"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAvatarObjectUrl } from "@/lib/profileExtras";

type Props = {
  supabase: SupabaseClient;
  userId: string;
  hasAvatar: boolean;
  version: string | null;
  label: string;
  className?: string;
};

// 사진이 없거나 불러오지 못하면 차분한 기본 아바타를 보여준다.
export function DefaultAvatar() {
  return (
    <svg viewBox="0 0 64 64" className="h-full w-full" role="img" aria-hidden="true">
      <rect width="64" height="64" fill="#eff4fb" />
      <circle cx="32" cy="25" r="11" fill="#b8c7de" />
      <path d="M10 64c1-14 10-22 22-22s21 8 22 22z" fill="#b8c7de" />
    </svg>
  );
}

export default function ProfileAvatar({ supabase, userId, hasAvatar, version, label, className = "h-16 w-16" }: Props) {
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null);
  const key = `${userId}|${version ?? ""}`;

  useEffect(() => {
    if (!hasAvatar) return;
    let active = true;
    let created: string | null = null;
    void fetchAvatarObjectUrl(supabase, userId, version).then((url) => {
      if (!url) return;
      if (!active) {
        URL.revokeObjectURL(url);
        return;
      }
      created = url;
      setLoaded({ key, url });
    });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [supabase, userId, version, hasAvatar, key]);

  const url = hasAvatar && loaded?.key === key ? loaded.url : null;

  return (
    <div className={`${className} shrink-0 overflow-hidden rounded-full border border-gray-200 bg-blue-50`}>
      {url ? (
        // 로그인 토큰으로 가져온 비공개 이미지(object URL)라 next/image 를 쓰지 않는다.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={label} className="h-full w-full object-cover" />
      ) : (
        <DefaultAvatar />
      )}
    </div>
  );
}
