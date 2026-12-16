"use client";

import { useState } from "react";
import { videoEmbedUrl, type VideoProvider } from "@/lib/richContent";

const NAMES: Record<VideoProvider, string> = { youtube: "YouTube", vimeo: "Vimeo" };

// 외부 동영상은 재생을 눌러야 불러온다(누르기 전에는 외부 서비스로 접속 정보가 전달되지 않는다). 주소는 허용된 서비스·영상 ID 로만 만든다.
export default function VideoEmbed({ provider, id }: { provider: VideoProvider; id: string }) {
  const [loaded, setLoaded] = useState(false);
  const name = NAMES[provider];
  return (
    <figure className="my-2 w-full max-w-2xl" data-video-embed>
      <div className="aspect-video w-full overflow-hidden rounded-md border border-stone-200 bg-stone-100">
        {loaded ? (
          <iframe
            src={videoEmbedUrl(provider, id)}
            title={`${name} 동영상`}
            loading="lazy"
            allow="fullscreen; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
            className="h-full w-full"
          />
        ) : (
          <button type="button" onClick={() => setLoaded(true)} className="flex h-full w-full flex-col items-center justify-center gap-1 px-4 text-center text-sm text-stone-700">
            <span className="text-base font-semibold">▶ {name} 동영상 재생</span>
            <span className="text-xs text-stone-500">재생하면 {name}에 접속 정보가 전달될 수 있습니다.</span>
          </button>
        )}
      </div>
    </figure>
  );
}
