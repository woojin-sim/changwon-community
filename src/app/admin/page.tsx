"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import AdminNav from "@/components/AdminNav";
import AdminOpsAlerts from "@/components/AdminOpsAlerts";
import { ADMIN_CENTER_AREAS } from "@/lib/adminCenter";
import {
  DASHBOARD_RPC,
  PRIORITY_GROUP_LABELS,
  PRIORITY_KIND_HREF,
  PRIORITY_KIND_LABELS,
  REPORT_REASON_LABELS,
  RISK_LABELS,
  STATS_UNITS,
  SUMMARY_CACHE_MS,
  bucketLabel,
  buildOpsCards,
  buildSummaryCards,
  describeDashboardError,
  parseOpsOverview,
  parsePriorityItems,
  parseDashboardSummary,
  parseStats,
  waitingText,
  type DashboardSummary,
  type OpsOverview,
  type PriorityItem,
  type StatsRow,
  type StatsUnit,
} from "@/lib/adminDashboard";
import { categoryLabel } from "@/lib/inquiries";
import {
  WORK_TASK_CARD_KEYS,
  buildWorkTasks,
  describeWorkTask,
  mergePriorityItems,
} from "@/lib/adminWorkQueue";

const CACHE_KEY = "changwon-community:admin-dashboard-v2";

type Cached = { at: number; summary: unknown; priority: unknown; ops: unknown };

function show(value: number | null): string {
  return value === null ? "미집계" : value.toLocaleString("ko-KR");
}

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR");
}

function readCache(): Cached | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Cached;
    return typeof parsed.at === "number" && Date.now() - parsed.at < SUMMARY_CACHE_MS ? parsed : null;
  } catch {
    return null;
  }
}

function MiniBars({ rows, field, unit, color }: { rows: StatsRow[]; field: (row: StatsRow) => number; unit: StatsUnit; color: string }) {
  const max = Math.max(1, ...rows.map(field));
  return (
    <div className="flex h-24 items-end gap-1" role="img" aria-label="기간별 추이 막대 차트">
      {rows.map((row) => {
        const value = field(row);
        return (
          <div key={row.bucket} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${bucketLabel(row.bucket, unit)}: ${value}건`}>
            <div className={`${color} rounded-t`} style={{ height: `${Math.round((value / max) * 100)}%`, minHeight: value > 0 ? 3 : 0 }} />
          </div>
        );
      })}
    </div>
  );
}

// 관리자 확인은 안내용이다. 세 집계 RPC 가 midhigh_admins 로 다시 검사하므로 비관리자는 데이터를 받지 못한다.
export default function AdminDashboardPage() {
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [priority, setPriority] = useState<PriorityItem[]>([]);
  const [ops, setOps] = useState<OpsOverview | null>(null);
  const [unit, setUnit] = useState<StatsUnit>("day");
  const [stats, setStats] = useState<StatsRow[] | null>(null);
  const [statsError, setStatsError] = useState("");
  const [statsLoading, setStatsLoading] = useState(false);

  const loadCore = useCallback(async (force: boolean) => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        setAuthorized(false);
        setError("로그인이 필요합니다.");
        return;
      }
      const { data: admin, error: adminError } = await supabase.from("midhigh_admins").select("user_id").eq("user_id", auth.user.id).maybeSingle();
      if (adminError || !admin) {
        setAuthorized(false);
        setError("관리자 권한이 없습니다.");
        return;
      }
      setAuthorized(true);
      const cached = force ? null : readCache();
      if (cached) {
        setSummary(parseDashboardSummary(cached.summary));
        setPriority(parsePriorityItems(cached.priority));
        setOps(parseOpsOverview(cached.ops));
        return;
      }
      const [summaryRes, priorityRes, opsRes] = await Promise.all([
        supabase.rpc(DASHBOARD_RPC.summary),
        supabase.rpc(DASHBOARD_RPC.priority, { p_limit: 20 }),
        supabase.rpc(DASHBOARD_RPC.ops),
      ]);
      if (summaryRes.error) setError(describeDashboardError(summaryRes.error));
      setSummary(summaryRes.error ? null : parseDashboardSummary(summaryRes.data));
      setPriority(priorityRes.error ? [] : parsePriorityItems(priorityRes.data));
      // 문의·광고·공지 현황이 실패해도 기존 현황은 그대로 보여 주고 해당 카드만 '미집계'로 둔다.
      setOps(opsRes.error ? null : parseOpsOverview(opsRes.data));
      if (priorityRes.error && !summaryRes.error) setError(describeDashboardError(priorityRes.error));
      if (!summaryRes.error && !priorityRes.error) {
        try {
          sessionStorage.setItem(
            CACHE_KEY,
            JSON.stringify({ at: Date.now(), summary: summaryRes.data, priority: priorityRes.data, ops: opsRes.error ? null : opsRes.data } satisfies Cached)
          );
        } catch {
          // 캐시는 선택 사항이다.
        }
      }
    } catch {
      setError(describeDashboardError(null));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadStats = useCallback(async (next: StatsUnit) => {
    setStatsLoading(true);
    setStatsError("");
    try {
      const periods = STATS_UNITS.find((u) => u.value === next)?.periods ?? 14;
      const { data, error: rpcError } = await createClient().rpc(DASHBOARD_RPC.stats, { p_unit: next, p_periods: periods });
      const rows = rpcError ? null : parseStats(data);
      if (!rows) {
        setStats(null);
        setStatsError(rpcError ? describeDashboardError(rpcError) : "통계 형식을 확인할 수 없습니다.");
        return;
      }
      setStats(rows);
    } catch {
      setStats(null);
      setStatsError(describeDashboardError(null));
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => loadCore(false));
  }, [loadCore]);

  useEffect(() => {
    if (authorized) void Promise.resolve().then(() => loadStats(unit));
  }, [authorized, unit, loadStats]);

  function refresh() {
    void loadCore(true);
    if (authorized) void loadStats(unit);
  }

  const cards = buildSummaryCards(summary).filter((card) => !WORK_TASK_CARD_KEYS.includes(card.key));
  const opsCards = buildOpsCards(ops).filter((card) => !WORK_TASK_CARD_KEYS.includes(card.key));
  const tasks = buildWorkTasks(summary, ops);
  const merged = mergePriorityItems(priority, ops?.priority ?? []);
  const groups = ([1, 2, 3] as const).map((level) => ({ level, items: merged.filter((item) => item.priority === level) })).filter((g) => g.items.length > 0);

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-5xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">관리자 센터</h1>
            <p className="mt-1 text-xs text-gray-500">
              {summary?.generatedAt ? `집계 시각 ${formatDate(summary.generatedAt)} · ` : ""}자동 갱신 없음, 필요할 때 새로고침하세요.
            </p>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={loading || statsLoading}
            className="min-h-11 rounded-lg bg-sky-700 px-4 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
          >
            {loading ? "불러오는 중..." : "새로고침"}
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}

        {!authorized && !loading ? (
          <p className="mt-6 text-sm text-gray-600">관리자만 볼 수 있는 화면입니다.</p>
        ) : (
          <>
            <section aria-label="처리할 업무" className="mt-6">
              <h2 className="text-lg font-bold text-gray-900">처리할 업무</h2>
              <p className="mt-1 text-xs text-gray-500">
                미처리 건수와 가장 오래된 대기 시간입니다. 신고 내용·신청자 정보는 표시하지 않으며, &apos;참고 기준&apos;은 기존 대시보드의 대기 시간 기준(신고 48시간·검토 중 168시간·그 외 72시간)으로 확정된 처리 기한(SLA)이 아닙니다.
              </p>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {tasks.map((task) => {
                  const busy = loading && !summary && !ops;
                  const view = describeWorkTask(task);
                  return (
                    <li key={task.key} className="min-w-0">
                      <Link
                        href={task.href}
                        className="flex h-full min-h-11 flex-col rounded-xl border border-gray-200 bg-[#FBF8F1] p-4 hover:border-sky-300 hover:bg-sky-50"
                      >
                        <span className="text-xs font-semibold text-gray-600">{task.label}</span>
                        <span
                          className={`mt-2 text-xl font-bold ${busy ? "text-gray-400" : view.state === "failed" ? "text-gray-500" : view.state === "clear" ? "text-green-700" : "text-red-600"}`}
                        >
                          {busy ? "…" : view.countText}
                        </span>
                        {!busy && view.waitText && <span className="mt-1 text-xs text-gray-700">{view.waitText}</span>}
                        {!busy && view.overdueText && <span className="text-xs font-semibold text-amber-700">{view.overdueText}</span>}
                        {!busy && view.state === "failed" && <span className="mt-1 text-[11px] text-gray-500">실제 0건이 아니라 조회에 실패했습니다. 새로고침해 주세요.</span>}
                        {!busy && task.note && <span className="mt-1 break-words text-[11px] text-gray-500">{task.note}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>

            <AdminOpsAlerts tasks={tasks} ready={authorized && !loading && (summary !== null || ops !== null)} />

            <section aria-label="관리 메뉴" className="mt-8 grid gap-4 sm:grid-cols-2">
              {ADMIN_CENTER_AREAS.map((area) => (
                <div key={area.key} className="min-w-0 rounded-xl border border-gray-200 p-4">
                  <h2 className="text-sm font-bold text-gray-900">{area.title}</h2>
                  <ul className="mt-2 space-y-1">
                    {area.items.map((item) => (
                      <li key={item.href}>
                        <Link href={item.href} className="block min-h-11 rounded-lg px-2 py-2 hover:bg-sky-50">
                          <span className="text-sm font-semibold text-sky-800">{item.label}</span>
                          <span className="block break-words text-xs text-gray-500">{item.description}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>

            <h2 className="mt-8 text-lg font-bold text-gray-900">운영 현황</h2>
            <section aria-label="핵심 현황" className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {cards.map((card) => (
                <Link
                  key={card.key}
                  href={card.href}
                  className="flex min-h-11 flex-col justify-between rounded-xl border border-gray-200 bg-[#FBF8F1] p-4 hover:border-sky-300 hover:bg-sky-50"
                >
                  <span className="text-xs font-semibold text-gray-600">{card.label}</span>
                  <span className={`mt-2 text-2xl font-bold ${card.value === null ? "text-gray-400" : card.tone === "alert" && card.value > 0 ? "text-red-600" : "text-gray-900"}`}>
                    {loading && !summary ? "…" : show(card.value)}
                  </span>
                  {card.note && <span className="mt-1 text-[11px] text-gray-500">{card.note}</span>}
                </Link>
              ))}
            </section>

            <section aria-label="문의·광고·공지 현황" className="mt-4">
              <h2 className="text-sm font-semibold text-gray-800">문의·광고·공지</h2>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {opsCards.map((card) => (
                  <Link
                    key={card.key}
                    href={card.href}
                    className="flex min-h-11 flex-col justify-between rounded-xl border border-gray-200 bg-[#FBF8F1] p-4 hover:border-sky-300 hover:bg-sky-50"
                  >
                    <span className="text-xs font-semibold text-gray-600">{card.label}</span>
                    <span className={`mt-2 text-2xl font-bold ${card.value === null ? "text-gray-400" : card.tone === "alert" && card.value > 0 ? "text-red-600" : "text-gray-900"}`}>
                      {loading && !ops ? "…" : show(card.value)}
                    </span>
                    {card.note && <span className="mt-1 text-[11px] text-gray-500">{card.note}</span>}
                  </Link>
                ))}
              </div>
            </section>

            <section aria-label="운영 우선순위" className="mt-8">
              <h2 className="text-lg font-bold text-gray-900">우선 확인</h2>
              <p className="mt-1 text-xs text-gray-500">같은 건은 한 번만 표시하며, 개인정보 등 고위험 신고 → 오래 대기 → 일반 대기 순이고 각 단계에서 오래된 건이 먼저 나옵니다. 신고 위험도는 사유와 대기 시간만 쓰는 참고값입니다. 제재·삭제는 자동으로 집행되지 않으며 관리자가 직접 검토합니다.</p>
              {groups.length === 0 ? (
                <p className="mt-3 text-sm text-gray-600">{loading ? "불러오는 중..." : error ? "확인 불가" : "대기 중인 업무가 없습니다."}</p>
              ) : (
                groups.map((group) => (
                  <div key={group.level} className="mt-4">
                    <h3 className="text-sm font-semibold text-gray-800">{PRIORITY_GROUP_LABELS[group.level]}</h3>
                    <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
                      {group.items.map((item) => (
                        <li key={`${item.kind}-${item.ref}`}>
                          <Link href={PRIORITY_KIND_HREF[item.kind]} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-sky-50">
                            <span className="font-semibold text-gray-900">{PRIORITY_KIND_LABELS[item.kind]}</span>
                            {item.reason && <span className="text-gray-700">{item.kind === "inquiry" ? categoryLabel(item.reason) : (REPORT_REASON_LABELS[item.reason] ?? item.reason)}</span>}
                            {item.risk && (
                              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${item.risk === "high" ? "bg-red-50 text-red-700" : item.risk === "medium" ? "bg-amber-50 text-amber-700" : "bg-gray-100 text-gray-600"}`}>
                                위험도 {RISK_LABELS[item.risk]}
                              </span>
                            )}
                            <span className="ml-auto text-xs text-gray-500">{waitingText(item.createdAt)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </section>

            <section aria-label="운영 통계" className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-gray-900">운영 통계</h2>
                <div role="group" aria-label="집계 단위" className="flex gap-1">
                  {STATS_UNITS.map((u) => (
                    <button
                      key={u.value}
                      type="button"
                      onClick={() => setUnit(u.value)}
                      aria-pressed={unit === u.value}
                      className={`min-h-11 rounded-full px-4 text-sm font-semibold ${unit === u.value ? "bg-sky-700 text-white" : "bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-sky-50"}`}
                    >
                      {u.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-1 text-xs text-gray-500">한국 시간 기준 건수 집계입니다.</p>

              <ul className="mt-3 grid grid-cols-3 gap-3 text-center">
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  <p className="text-xs text-gray-600">전체 회원</p>
                  <p className="text-lg font-bold">{show(summary?.members.total ?? null)}</p>
                </li>
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  <p className="text-xs text-gray-600">최근 7일 가입</p>
                  <p className="text-lg font-bold">{show(summary?.members.joined7d ?? null)}</p>
                </li>
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  <p className="text-xs text-gray-600">최근 30일 가입</p>
                  <p className="text-lg font-bold">{show(summary?.members.joined30d ?? null)}</p>
                </li>
              </ul>

              {statsError && (
                <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                  통계 확인 불가: {statsError}
                </p>
              )}
              {!statsError && !stats && <p className="mt-3 text-sm text-gray-600">{statsLoading ? "불러오는 중..." : "미집계"}</p>}
              {stats && (
                <>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-semibold text-gray-700">게시글</p>
                      <MiniBars rows={stats} unit={unit} color="bg-sky-600" field={(r) => r.posts} />
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-semibold text-gray-700">댓글</p>
                      <MiniBars rows={stats} unit={unit} color="bg-teal-600" field={(r) => r.comments} />
                    </div>
                  </div>
                  <div className="mt-4 overflow-x-auto">
                    <table className="min-w-full text-right text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 text-gray-600">
                          <th className="px-2 py-2 text-left font-semibold">{unit === "day" ? "일자" : unit === "week" ? "주 시작" : "월"}</th>
                          <th className="px-2 py-2 font-semibold">가입</th>
                          <th className="px-2 py-2 font-semibold">게시글</th>
                          <th className="px-2 py-2 font-semibold">댓글</th>
                          <th className="px-2 py-2 font-semibold">신고 접수</th>
                          <th className="px-2 py-2 font-semibold">신고 종결</th>
                          <th className="px-2 py-2 font-semibold">경고</th>
                          <th className="px-2 py-2 font-semibold">활동 제한</th>
                          <th className="px-2 py-2 font-semibold">이의 접수</th>
                          <th className="px-2 py-2 font-semibold">이의 결정</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...stats].reverse().map((r) => (
                          <tr key={r.bucket} className="border-b border-gray-100">
                            <td className="px-2 py-2 text-left text-gray-700">{bucketLabel(r.bucket, unit)}</td>
                            <td className="px-2 py-2">{r.members}</td>
                            <td className="px-2 py-2">{r.posts}</td>
                            <td className="px-2 py-2">{r.comments}</td>
                            <td className="px-2 py-2">{r.reports_received}</td>
                            <td className="px-2 py-2">{r.reports_closed}</td>
                            <td className="px-2 py-2">{r.warnings}</td>
                            <td className="px-2 py-2">{r.restrictions}</td>
                            <td className="px-2 py-2">{r.appeals_received}</td>
                            <td className="px-2 py-2">{r.appeals_decided}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <ul className="mt-4 grid grid-cols-2 gap-3 text-xs text-gray-700 sm:grid-cols-3">
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  신고 처리 누계
                  <br />
                  완료 {show(summary?.reports.resolved ?? null)} · 기각 {show(summary?.reports.dismissed ?? null)}
                </li>
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  이의신청 누계
                  <br />
                  인용 {show(summary?.appeals.accepted ?? null)} · 기각 {show(summary?.appeals.rejected ?? null)}
                </li>
                <li className="rounded-xl bg-[#FBF8F1] p-3">
                  제재 현황
                  <br />
                  영구 {show(summary?.sanctions.activePermanent ?? null)} · 최근 30일 경고 {show(summary?.sanctions.warnings30d ?? null)}
                </li>
              </ul>
            </section>
          </>
        )}
        <Link href="/" className="mt-8 inline-block text-sm font-semibold text-sky-700">
          ← {BRAND_NAME} 홈
        </Link>
      </div>
    </main>
  );
}
