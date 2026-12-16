"use client";

import { useEffect } from "react";
import { BOARD_CONFIGS } from "@/lib/boardConfig";
import { usePageParam } from "@/lib/usePageParam";

// 우측 사이드바 '글쓰기' 버튼과 각 게시판 화면이 공유하는 진입 규칙.
// 게시판 주소에 ?write=1 을 붙이면 해당 게시판이 기존 작성 화면을 열고 곧바로 이 값을 지운다. 작성기·임시저장·업로드는 각 게시판 화면의 기존 코드를 그대로 쓴다.
export const WRITE_PARAM = "write";

export type WriteTarget = {
  label: string;
  path: string;
  kind: "board";
  hint?: string;
};

export const WRITE_TARGETS: readonly WriteTarget[] = [
  { label: BOARD_CONFIGS.free.name, path: BOARD_CONFIGS.free.path, kind: "board" },
  { label: BOARD_CONFIGS.welcome.name, path: BOARD_CONFIGS.welcome.path, kind: "board" },
];

export function currentWriteTarget(pathname: string | null): WriteTarget | null {
  return WRITE_TARGETS.find((target) => target.path === pathname) ?? null;
}

// canWrite 가 true 가 된 뒤에만 요청을 소비한다(로그인·승인 확인 전에는 주소를 그대로 둔다). open 은 '열기'이며 토글이 아니어야 한다.
export function useWriteRequest(canWrite: boolean, open: () => void) {
  const { ready, search, setSearchParams } = usePageParam();
  const requested = ready && new URLSearchParams(search).get(WRITE_PARAM) === "1";

  useEffect(() => {
    if (!requested || !canWrite) return;
    open();
    setSearchParams((params) => {
      params.delete(WRITE_PARAM);
      return params;
    }, "replace");
  }, [requested, canWrite, open, setSearchParams]);
}
