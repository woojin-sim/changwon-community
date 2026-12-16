"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { NOTICE_GLOBAL_CACHE_MS, NOTICE_RPC, parseGlobalNotices, type GlobalNotice } from "@/lib/notices";
import { createClient } from "@/lib/supabase/client";

let cached: { at: number; promise: Promise<GlobalNotice[]> } | null = null;

// 같은 화면에서 여러 번 렌더링돼도 약 60초 동안 결과를 공유한다. 게시·해제는 DB 가 판단하며 실패하면 캐시하지 않고 목록만 숨긴다.
function loadGlobalNotices(): Promise<GlobalNotice[]> {
  if (cached && Date.now() - cached.at < NOTICE_GLOBAL_CACHE_MS) return cached.promise;
  let failed = false;
  const promise = (async () => {
    try {
      const { data, error } = await createClient().rpc(NOTICE_RPC.globalList);
      if (error) {
        failed = error.code !== "42501";
        return [];
      }
      return parseGlobalNotices(data);
    } catch {
      failed = true;
      return [];
    }
  })();
  cached = { at: Date.now(), promise };
  promise.then(() => {
    if (failed && cached?.promise === promise) cached = null;
  });
  return promise;
}

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

// 모든 일반 게시판 목록 최상단에 보여 주는 전체 공지(최대 2개). 게시글 수·페이지·모바일 인피드 광고 간격 계산에는 포함하지 않는 별도 영역이다.
export default function GlobalNotices() {
  const [items, setItems] = useState<GlobalNotice[]>([]);

  useEffect(() => {
    let cancelled = false;
    loadGlobalNotices().then((value) => {
      if (!cancelled) setItems(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <ul aria-label="전체 공지" className="divide-y divide-sky-100 border-b border-sky-100 bg-sky-50/70">
      {items.map((item) => (
        <li key={item.id}>
          <Link href={`/notices/${item.id}`} className="flex min-h-11 items-center gap-2 px-3 py-2 text-sm hover:bg-sky-100/70">
            <span className="shrink-0 rounded-full bg-sky-700 px-2 py-0.5 text-xs font-semibold text-white">전체공지</span>
            <span className="min-w-0 flex-1 truncate font-semibold text-stone-900">{item.title}</span>
            <span className="shrink-0 text-xs text-stone-500">{formatDate(item.publishedAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
