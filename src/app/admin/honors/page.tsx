"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AdminNav from "@/components/AdminNav";
import { formatKst } from "@/lib/ads";
import { createClient } from "@/lib/supabase/client";
import { useAdminGate } from "@/lib/useAdminGate";

type Founder = {
  seq: number;
  nickname: string | null;
  qualifiedAt: string;
  postCount: number;
  commentCount: number;
  posts24h: number;
  comments24h: number;
  currentPostCount: number | null;
  currentCommentCount: number | null;
};
type SpecialAward = { year: number; nickname: string | null; note: string | null; createdAt: string };
type Overview = { founderLimit: number; founderCount: number; founders: Founder[]; specialLimit: number; special: SpecialAward[] };
type ActivityRow = { userId: string; nickname: string; postCount: number; commentCount: number; likeCount: number };
type Activity = { year: number; periodFrom: string; periodTo: string; sort: string; totalActive: number; rows: ActivityRow[]; awardLimit: number; awardCount: number };

const SORTS = [
  { value: "posts", label: "게시글 수" },
  { value: "comments", label: "댓글 수" },
  { value: "likes", label: "받은 좋아요 수" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const num = (value: unknown) => (typeof value === "number" ? value : Number(value ?? 0) || 0);
const str = (value: unknown) => (typeof value === "string" ? value : null);

function parseOverview(data: unknown): Overview | null {
  if (!isRecord(data) || !Array.isArray(data.founders) || !Array.isArray(data.special)) return null;
  return {
    founderLimit: num(data.founder_limit),
    founderCount: num(data.founder_count),
    specialLimit: num(data.special_limit),
    founders: data.founders.filter(isRecord).map((f) => ({
      seq: num(f.seq),
      nickname: str(f.nickname),
      qualifiedAt: str(f.qualified_at) ?? "",
      postCount: num(f.post_count),
      commentCount: num(f.comment_count),
      posts24h: num(f.posts_24h),
      comments24h: num(f.comments_24h),
      currentPostCount: f.current_post_count == null ? null : num(f.current_post_count),
      currentCommentCount: f.current_comment_count == null ? null : num(f.current_comment_count),
    })),
    special: data.special.filter(isRecord).map((s) => ({ year: num(s.award_year), nickname: str(s.nickname), note: str(s.note), createdAt: str(s.created_at) ?? "" })),
  };
}

function parseActivity(data: unknown): Activity | null {
  if (!isRecord(data) || !Array.isArray(data.rows)) return null;
  return {
    year: num(data.year),
    periodFrom: str(data.period_from) ?? "",
    periodTo: str(data.period_to) ?? "",
    sort: str(data.sort) ?? "posts",
    totalActive: num(data.total_active),
    awardLimit: num(data.award_limit),
    awardCount: num(data.award_count),
    rows: data.rows.filter(isRecord).map((r) => ({
      userId: str(r.user_id) ?? "",
      nickname: str(r.nickname) ?? "-",
      postCount: num(r.post_count),
      commentCount: num(r.comment_count),
      likeCount: num(r.like_count),
    })),
  };
}

function describeError(error: { message?: string; code?: string }): string {
  if (error.code === "42501" || /honor_admin_only/.test(error.message ?? "")) return "관리자 권한이 필요합니다.";
  if (/honor_invalid_year/.test(error.message ?? "")) return "연도를 확인해 주세요.";
  if (error.code === "PGRST202" || error.code === "42883") return "칭호 기능의 DB 설정(STEP 61-2 SQL)이 아직 적용되지 않았습니다.";
  return "조회하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

// 칭호 현황(읽기 전용). 특별명예는 선정 규칙(가중치·동점·표시 기간·회수)이 확정되지 않아 순위·점수·수여 기능을 제공하지 않는다.
export default function AdminHonorsPage() {
  const gate = useAdminGate();
  const supabase = useMemo(() => createClient(), []);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState("");
  // 현재 연도는 prerender 시점이 아니라 조회 시점에 정한다.
  const [year, setYear] = useState<number | null>(null);
  const [sort, setSort] = useState("posts");
  const [activity, setActivity] = useState<Activity | null>(null);
  const [activityError, setActivityError] = useState("");
  const [loadingActivity, setLoadingActivity] = useState(false);

  useEffect(() => {
    if (gate.status !== "ok") return;
    let active = true;
    void (async () => {
      const { data, error } = await supabase.rpc("admin_honor_overview");
      if (!active) return;
      const parsed = error ? null : parseOverview(data);
      if (!parsed) {
        setOverviewError(error ? describeError(error) : "칭호 현황 형식을 확인할 수 없습니다.");
        return;
      }
      setOverviewError("");
      setOverview(parsed);
    })();
    return () => {
      active = false;
    };
  }, [gate.status, supabase]);

  const loadActivity = useCallback(async () => {
    setLoadingActivity(true);
    setActivityError("");
    const targetYear = year ?? new Date(Date.now() + 9 * 3_600_000).getUTCFullYear();
    const { data, error } = await supabase.rpc("admin_honor_annual_activity", { p_year: targetYear, p_sort: sort });
    setLoadingActivity(false);
    const parsed = error ? null : parseActivity(data);
    if (!parsed) {
      setActivity(null);
      setActivityError(error ? describeError(error) : "연간 활동 형식을 확인할 수 없습니다.");
      return;
    }
    setActivity(parsed);
  }, [supabase, year, sort]);

  const selectClass = "min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-sm";
  const th = "px-3 py-2 text-left text-xs font-semibold text-stone-600";
  const td = "px-3 py-2 text-sm text-stone-800";

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <h1 className="text-2xl font-bold text-stone-900">칭호 관리</h1>
        <p className="mt-2 text-sm text-stone-600">창립 명예 선정 현황과 특별명예 후보 검토용 연간 활동 원자료를 확인합니다. 이 화면은 조회 전용이며, 일반 회원 등급과는 별개입니다.</p>

        {gate.status === "loading" ? <p className="mt-6 text-sm text-stone-500">권한을 확인하는 중...</p> : null}
        {gate.status === "denied" ? (
          <p role="alert" className="mt-6 text-sm text-red-700">
            {gate.message}
          </p>
        ) : null}

        {gate.status === "ok" ? (
          <>
            <section className="mt-8">
              <h2 className="text-lg font-semibold text-stone-900">창립 명예</h2>
              <p className="mt-1 text-sm text-stone-600">일반 게시글 20개 이상 + 일반 댓글 100개 이상을 먼저 달성한 승인 회원 최초 30명에게 서버가 자동 부여합니다. 부여 후 회수하지 않습니다.</p>
              {overviewError ? (
                <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
                  {overviewError}
                </p>
              ) : null}
              {!overview && !overviewError ? <p className="mt-3 text-sm text-stone-500">불러오는 중...</p> : null}
              {overview ? (
                <>
                  <p className="mt-3 text-sm font-semibold text-stone-900">
                    현재 {overview.founderCount}명 / {overview.founderLimit}명
                  </p>
                  {overview.founders.length === 0 ? (
                    <p className="mt-2 text-sm text-stone-500">아직 선정된 회원이 없습니다. (SQL 적용 이전 활동은 소급 선정하지 않습니다.)</p>
                  ) : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="min-w-full divide-y divide-stone-200">
                        <thead>
                          <tr>
                            <th className={th}>순번</th>
                            <th className={th}>닉네임</th>
                            <th className={th}>달성 시각</th>
                            <th className={th}>달성 시 글·댓글</th>
                            <th className={th}>직전 24시간 글·댓글</th>
                            <th className={th}>현재 글·댓글</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {overview.founders.map((f) => (
                            <tr key={f.seq}>
                              <td className={td}>{f.seq}</td>
                              <td className={td}>{f.nickname ?? "탈퇴 회원"}</td>
                              <td className={td}>{formatKst(f.qualifiedAt)}</td>
                              <td className={td}>
                                {f.postCount} · {f.commentCount}
                              </td>
                              <td className={td}>
                                {f.posts24h} · {f.comments24h}
                              </td>
                              <td className={td}>{f.currentPostCount === null ? "-" : `${f.currentPostCount} · ${f.currentCommentCount ?? 0}`}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : null}
            </section>

            <section className="mt-10">
              <h2 className="text-lg font-semibold text-stone-900">특별명예 — 연간 활동 원자료</h2>
              <p className="mt-1 text-sm text-stone-600">
                KST 기준 해당 연도 1월 1일 00:00 ~ 12월 31일 23:59:59의 승인 회원 일반 게시판 활동 수치입니다. 점수·순위를 계산하지 않으며, 정렬은 보기 편의일 뿐 수상 순위가 아닙니다.
              </p>
              <p role="note" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                수상자 확정 기능은 제공하지 않습니다. 점수 가중치·동점 처리·표시 기간·회수 정책이 확정되면 추가합니다.
              </p>
              <form
                className="mt-3 flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void loadActivity();
                }}
              >
                <input type="number" aria-label="연도" min={2000} max={2100} value={year ?? activity?.year ?? ""} onChange={(e) => setYear(Number(e.target.value))} className={`${selectClass} w-28`} />
                <select aria-label="정렬 기준" value={sort} onChange={(e) => setSort(e.target.value)} className={selectClass}>
                  {SORTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <button type="submit" disabled={loadingActivity} className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white disabled:opacity-50">
                  {loadingActivity ? "조회 중..." : "조회"}
                </button>
              </form>
              {activityError ? (
                <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
                  {activityError}
                </p>
              ) : null}
              {activity ? (
                <>
                  <p className="mt-3 text-sm text-stone-700">
                    {activity.year}년 활동 회원 {activity.totalActive}명 (상위 {activity.rows.length}명 표시) · 특별명예 수상 기록 {activity.awardCount}/{activity.awardLimit}명
                  </p>
                  {activity.rows.length === 0 ? (
                    <p className="mt-2 text-sm text-stone-500">해당 연도의 유효 활동이 없습니다.</p>
                  ) : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="min-w-full divide-y divide-stone-200">
                        <thead>
                          <tr>
                            <th className={th}>닉네임</th>
                            <th className={th}>게시글</th>
                            <th className={th}>댓글</th>
                            <th className={th}>받은 좋아요</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {activity.rows.map((r) => (
                            <tr key={r.userId}>
                              <td className={td}>{r.nickname}</td>
                              <td className={td}>{r.postCount}</td>
                              <td className={td}>{r.commentCount}</td>
                              <td className={td}>{r.likeCount}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="mt-2 text-xs text-stone-500">받은 좋아요는 해당 연도에 눌린, 본인 외 승인 회원의 일반 게시글 좋아요이며 지표 정의가 확정되기 전까지 수상 확정에 사용하지 않습니다.</p>
                </>
              ) : null}
            </section>

            <section className="mt-10">
              <h2 className="text-lg font-semibold text-stone-900">특별명예 수상 기록</h2>
              {overview && overview.special.length === 0 ? <p className="mt-2 text-sm text-stone-500">기록된 수상 이력이 없습니다.</p> : null}
              {overview && overview.special.length > 0 ? (
                <ul className="mt-2 divide-y divide-stone-100 text-sm text-stone-800">
                  {overview.special.map((s, index) => (
                    <li key={`${s.year}-${index}`} className="py-2">
                      {s.year}년 · {s.nickname ?? "탈퇴 회원"} {s.note ? `· ${s.note}` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
