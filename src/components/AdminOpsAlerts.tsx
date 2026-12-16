"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { WorkTask } from "@/lib/adminWorkQueue";
import { ALERT_SEEN_KEY, buildOpsAlerts, parseSeenSnapshot, snapshotFromTasks, type SeenSnapshot } from "@/lib/adminOpsAlerts";

// 관리자 센터 '운영 알림': 장기 미처리(기존 참고 기준)와 마지막 확인 이후 증가한 대기 건수. 서버에 저장하지 않는 읽기 전용 표시다.
export default function AdminOpsAlerts({ tasks, ready }: { tasks: WorkTask[]; ready: boolean }) {
  const [seen, setSeen] = useState<SeenSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(ALERT_SEEN_KEY);
    } catch {
      stored = null;
    }
    const parsed = parseSeenSnapshot(stored);
    void Promise.resolve().then(() => {
      setSeen(parsed);
      setLoaded(true);
    });
  }, []);

  if (!ready || !loaded) return null;

  const alerts = buildOpsAlerts(tasks, seen);

  function markSeen() {
    const next = snapshotFromTasks(tasks);
    try {
      localStorage.setItem(ALERT_SEEN_KEY, JSON.stringify(next));
    } catch {
      // 저장소를 쓸 수 없으면 이 브라우저에서는 '확인함' 기준을 유지하지 못할 뿐 다른 기능에는 영향이 없다.
    }
    setSeen(next);
  }

  return (
    <section aria-label="운영 알림" className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold text-gray-900">운영 알림</h2>
        <button type="button" onClick={markSeen} className="min-h-11 rounded-lg border border-amber-300 bg-white px-3 text-sm font-medium text-gray-800 hover:bg-amber-100">
          확인함으로 표시
        </button>
      </div>
      <p className="mt-1 text-xs text-gray-600">
        {seen ? `마지막 확인 ${new Date(seen.at).toLocaleString("ko-KR")}(이 브라우저 기준)` : "아직 '확인함'을 표시한 적이 없어 신규 증가 알림은 표시되지 않습니다."} · 이메일·문자·푸시는 보내지 않습니다.
      </p>
      {alerts.length === 0 ? (
        <p className="mt-2 text-sm text-gray-700">새 알림이 없습니다.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <Link href={alert.href} className="flex min-h-11 flex-wrap items-center gap-x-2 rounded-lg px-2 py-2 hover:bg-amber-100">
                <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${alert.kind === "overdue" ? "bg-red-100 text-red-700" : "bg-sky-100 text-sky-800"}`}>
                  {alert.kind === "overdue" ? "장기 미처리" : "신규"}
                </span>
                <span className="text-sm font-semibold text-gray-900">{alert.label}</span>
                <span className="text-sm text-gray-700">{alert.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
