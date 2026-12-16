"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { getPendingImage } from "@/lib/richImages";
import type { ImageAlign, ImageSize } from "@/lib/richContent";

// 비공개 버킷의 이미지는 로그인 회원 권한(Storage RLS)으로 짧게 유효한 주소를 받아 표시한다. 공개 URL 은 만들지 않는다.
const SIGNED_URL_SECONDS = 3600;
const urlCache = new Map<string, { url: string; expiresAt: number }>();

function useSignedUrl(bucket: string, path: string | null | undefined) {
  const key = path ? `${bucket}/${path}` : null;
  const [state, setState] = useState<{ key: string | null; url: string | null; failed: boolean }>({ key: null, url: null, failed: false });

  useEffect(() => {
    if (!key || !path) return;
    const cacheKey = key;
    const objectPath = path;
    let cancelled = false;
    async function resolveUrl(): Promise<string | null> {
      const cached = urlCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() + 60_000) return cached.url;
      const { data, error } = await createClient()
        .storage.from(bucket)
        .createSignedUrl(objectPath, SIGNED_URL_SECONDS);
      if (error || !data?.signedUrl) return null;
      urlCache.set(cacheKey, { url: data.signedUrl, expiresAt: Date.now() + SIGNED_URL_SECONDS * 1000 });
      return data.signedUrl;
    }
    void resolveUrl().then((url) => {
      if (!cancelled) setState({ key: cacheKey, url, failed: url === null });
    });
    return () => {
      cancelled = true;
    };
  }, [bucket, path, key]);

  const settled = state.key === key;
  return { url: settled ? state.url : null, failed: settled && state.failed };
}

const WIDTH: Record<ImageSize, string> = { small: "30%", medium: "60%", large: "100%" };
const JUSTIFY: Record<ImageAlign, string> = { left: "justify-start", center: "justify-center", right: "justify-end" };

type Props = {
  bucket: string;
  path?: string | null;
  pendingId?: string | null;
  alt?: string;
  size?: ImageSize;
  align?: ImageAlign;
  // 댓글 사진처럼 크기를 직접 정하는 곳에서 쓴다.
  className?: string;
};

export default function StoredImage({ bucket, path, pendingId, alt = "첨부 이미지", size = "medium", align = "center", className }: Props) {
  const pendingUrl = getPendingImage(pendingId)?.url ?? null;
  const signed = useSignedUrl(bucket, pendingUrl ? null : path);
  const [open, setOpen] = useState(false);
  const url = pendingUrl ?? signed.url;

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  return (
    <div className={`flex ${JUSTIFY[align]}`} data-stored-image>
      <div className={className} style={className ? undefined : { width: WIDTH[size], minWidth: "min(100%, 140px)" }}>
        {url ? (
          <button type="button" onClick={() => setOpen(true)} aria-label={`${alt} 크게 보기`} className="block w-full cursor-zoom-in rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            {/* 서명 주소·미리보기(blob) 이미지는 next/image 최적화 대상이 아니다. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="h-auto w-full rounded-md border border-stone-200 object-contain" />
          </button>
        ) : (
          <div className="flex aspect-video w-full items-center justify-center rounded-md border border-stone-200 bg-stone-50 text-xs text-stone-500" role="status">
            {signed.failed ? "이미지를 불러오지 못했습니다." : "이미지를 불러오는 중..."}
          </div>
        )}
      </div>
      {open && url ? (
        <div role="dialog" aria-modal="true" aria-label={`${alt} 확대`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(false)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={alt} referrerPolicy="no-referrer" className="max-h-full max-w-full rounded-md object-contain" />
          <button type="button" onClick={() => setOpen(false)} className="absolute right-3 top-3 min-h-11 min-w-11 rounded-full bg-white px-3 text-sm font-semibold text-stone-800">
            닫기
          </button>
        </div>
      ) : null}
    </div>
  );
}
