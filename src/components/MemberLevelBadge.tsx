"use client";

import { useEffect, useState } from "react";
import { getMemberLevel } from "@/lib/memberLevelClient";
import { MEMBER_LEVEL_NAMES, type MemberLevel } from "@/lib/memberLevels";

// 일반 게시판 닉네임 옆 등급 표시. 확정된 배지 이미지·디자인이 아직 없어 중립적인 텍스트만 쓰는 임시 표시이며,
// 확정 자산이 정해지면 이 컴포넌트 한 곳만 교체한다.
export default function MemberLevelBadge({ userId }: { userId: string }) {
  const [result, setResult] = useState<{ userId: string; level: MemberLevel | null } | null>(null);

  useEffect(() => {
    let active = true;
    getMemberLevel(userId).then((value) => {
      if (active) setResult({ userId, level: value });
    });
    return () => {
      active = false;
    };
  }, [userId]);

  const level = result?.userId === userId ? result.level : null;
  if (!level) return null;
  return (
    <span className="shrink-0 text-[11px] font-medium text-gray-500" aria-label={`회원 등급 ${MEMBER_LEVEL_NAMES[level]}`}>
      {MEMBER_LEVEL_NAMES[level]}
    </span>
  );
}
