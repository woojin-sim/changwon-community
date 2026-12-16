"use client";

import { useCallback, useSyncExternalStore } from "react";
import { parsePageParam } from "@/lib/pagination";

const PAGE_CHANGE_EVENT = "changwon-community:pagechange";

function subscribe(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(PAGE_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(PAGE_CHANGE_EVENT, onChange);
  };
}

const subscribeNothing = () => () => {};

// ?page= 값을 페이지 상태로 사용합니다. 다른 쿼리 값(예: post)은 그대로 유지합니다.
export function usePageParam() {
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => ""
  );
  // 서버 렌더링 단계에서는 false이므로 주소를 읽은 뒤에만 데이터를 불러올 수 있습니다.
  const ready = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const page = parsePageParam(new URLSearchParams(search).get("page"));

  const setSearchParams = useCallback((
    update: (params: URLSearchParams) => URLSearchParams,
    mode: "push" | "replace" = "push"
  ) => {
    const url = new URL(window.location.href);
    url.search = update(new URLSearchParams(url.search)).toString();
    const target = `${url.pathname}${url.search}${url.hash}`;
    if (target === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    if (mode === "push") window.history.pushState(null, "", target);
    else window.history.replaceState(null, "", target);
    window.dispatchEvent(new Event(PAGE_CHANGE_EVENT));
  }, []);

  const setPage = useCallback((next: number, mode: "push" | "replace" = "push") => {
    setSearchParams((params) => {
      if (next <= 1) params.delete("page");
      else params.set("page", String(next));
      return params;
    }, mode);
  }, [setSearchParams]);

  return { page, setPage, ready, search, setSearchParams };
}
