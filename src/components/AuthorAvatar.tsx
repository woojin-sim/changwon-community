"use client";

import { useEffect, useState } from "react";
import { DefaultAvatar } from "@/components/ProfileAvatar";
import { getAuthorAvatarUrl } from "@/lib/authorAvatars";

// 공개 게시판 작성자 사진. 사진이 없거나 불러오지 못하면 기본 아바타를 보여 주고 글·댓글은 그대로 표시한다.
export default function AuthorAvatar({ userId, className = "h-8 w-8" }: { userId: string; className?: string }) {
  const [loaded, setLoaded] = useState<{ userId: string; url: string | null } | null>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getAuthorAvatarUrl(userId).then((url) => {
      if (active) setLoaded({ userId, url });
    });
    return () => {
      active = false;
    };
  }, [userId]);

  const url = loaded?.userId === userId && loaded.url !== brokenUrl ? loaded.url : null;

  return (
    <span aria-hidden="true" className={`${className} inline-block shrink-0 overflow-hidden rounded-full border border-gray-200 bg-blue-50`}>
      {url ? (
        // 로그인 토큰으로 가져온 비공개 이미지(object URL)라 next/image 를 쓰지 않는다.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="h-full w-full object-cover" onError={() => setBrokenUrl(url)} />
      ) : (
        <DefaultAvatar />
      )}
    </span>
  );
}
