"use client";

import { useEffect, useState } from "react";
import { fetchMyLevelSnapshot } from "@/lib/memberLevelClient";
import { MEMBER_LEVEL_NAMES, nextLevelProgress, type MemberLevelSnapshot } from "@/lib/memberLevels";

// 본인 프로필 전용: 현재 등급과 다음 등급 조건별 진행률. 활동 수치는 본인에게만 내려오며 공개 프로필에는 표시하지 않는다.
export default function MemberLevelProgress() {
  const [snapshot, setSnapshot] = useState<MemberLevelSnapshot | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetchMyLevelSnapshot().then((value) => {
      if (!active) return;
      setSnapshot(value);
      setFailed(value === null);
    });
    return () => {
      active = false;
    };
  }, []);

  if (failed) return <p className="mt-4 text-xs text-gray-500">회원 등급 정보를 불러오지 못했습니다.</p>;
  if (!snapshot) return null;

  const progress = nextLevelProgress(snapshot.level, snapshot.metrics);
  return (
    <section className="mt-4 rounded-xl border border-gray-200 p-4" aria-label="나의 회원 등급">
      <p className="text-sm font-semibold text-gray-900">
        현재 등급 <span className="text-blue-600">{MEMBER_LEVEL_NAMES[snapshot.level]}</span>
      </p>
      {progress ? (
        <>
          <p className="mt-1 text-xs text-gray-500">다음 등급 {progress.nextName} 조건(모두 충족 시 자동 승급)</p>
          <ul className="mt-3 space-y-2">
            {progress.items.map((item) => (
              <li key={item.key}>
                <div className="flex items-center justify-between text-xs text-gray-700">
                  <span>{item.label}</span>
                  <span className={item.done ? "font-semibold text-blue-600" : ""}>
                    {Math.min(item.current, item.required).toLocaleString("ko-KR")} / {item.required.toLocaleString("ko-KR")}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100">
                  <div
                    className="h-full rounded-full bg-blue-500"
                    style={{ width: `${Math.min(100, Math.round((item.current / item.required) * 100))}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-1 text-xs text-gray-500">가장 높은 등급입니다.</p>
      )}
    </section>
  );
}
