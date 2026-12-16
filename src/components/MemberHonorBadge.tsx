"use client";

import { useEffect, useState } from "react";
import { getFounderHonor } from "@/lib/memberHonorClient";

// 일반 게시판 닉네임 옆 '창립 명예' 칭호(텍스트만). 일반 등급 배지와 데이터·컴포넌트를 분리했고,
// 배지 디자인은 STEP 62 에서 정한다.
export default function MemberHonorBadge({ userId }: { userId: string }) {
  const [result, setResult] = useState<{ userId: string; founder: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    getFounderHonor(userId).then((founder) => {
      if (active) setResult({ userId, founder });
    });
    return () => {
      active = false;
    };
  }, [userId]);

  if (!(result?.userId === userId && result.founder)) return null;
  return (
    <span className="shrink-0 text-[11px] font-medium text-gray-500" aria-label="칭호 창립 명예">
      창립 명예
    </span>
  );
}
