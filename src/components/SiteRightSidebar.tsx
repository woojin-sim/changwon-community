"use client";

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import AdSlot from "@/components/AdSlot";
import ProfileAvatar from "@/components/ProfileAvatar";
import { fetchFollowCounts, fetchPublicProfiles, type FollowCounts } from "@/lib/follows";
import { fetchMyLevelSnapshot } from "@/lib/memberLevelClient";
import { MEMBER_LEVEL_NAMES, type MemberLevel } from "@/lib/memberLevels";
import { fetchMyExtras } from "@/lib/profileExtras";
import { createClient } from "@/lib/supabase/client";
import { currentWriteTarget, WRITE_PARAM, WRITE_TARGETS } from "@/lib/writeEntry";
import { usePageParam } from "@/lib/usePageParam";

// 우측 열은 xl(1280px) 이상에서만 보인다. 그 미만에서는 중앙 콘텐츠를 우선하므로 데이터도 요청하지 않는다.
const WIDE_QUERY = "(min-width: 1280px)";

function subscribeWide(listener: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

type Member = {
  userId: string;
  // null = 아직 확인 전이거나 확인하지 못함(작성 가능 여부는 이동한 화면과 서버가 다시 검사한다).
  approved: boolean | null;
  nickname: string | null;
  hasAvatar: boolean;
  avatarVersion: string | null;
  level: MemberLevel | null;
  counts: FollowCounts | null;
};
type State = "checking" | "anonymous" | Member;

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const linkClass = `flex min-h-11 items-center rounded-lg px-2 text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 ${focusRing}`;

// 모든 PC 화면(홈·게시판·피드·프로필 등)이 SiteShell 을 통해 함께 쓰는 우측 사이드바: 나의 공간 + pc_side 광고.
// 표시하는 값은 모두 기존 조회(프로필·회원 등급·구독 수)를 재사용하며, 실패한 항목은 생략한다. 권한은 각 RPC·RLS 가 다시 검사한다.
export default function SiteRightSidebar() {
  const wide = useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false
  );
  if (!wide) return null;
  return (
    <div className="space-y-4 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
      <MySpace />
      <AdSlot placement="pc_side" />
    </div>
  );
}

function MySpace() {
  const supabase = useMemo(() => createClient(), []);
  const pathname = usePathname();
  const { setSearchParams } = usePageParam();
  const [state, setState] = useState<State>("checking");
  const [chooserOpen, setChooserOpen] = useState(false);
  const chooserId = useId();

  useEffect(() => {
    let active = true;

    async function apply(userId: string | null) {
      if (!active) return;
      if (!userId) {
        setState("anonymous");
        return;
      }
      const base: Member = { userId, approved: null, nickname: null, hasAvatar: false, avatarVersion: null, level: null, counts: null };
      setState((current) => (typeof current === "object" && current.userId === userId ? current : base));

      const [profiles, extras, snapshot, counts] = await Promise.all([
        fetchPublicProfiles(supabase, [userId]).catch(() => null),
        fetchMyExtras(supabase).catch(() => null),
        fetchMyLevelSnapshot().catch(() => null),
        fetchFollowCounts(supabase, userId, userId).catch(() => null),
      ]);
      if (!active) return;
      setState((current) =>
        typeof current === "object" && current.userId === userId
          ? {
              userId,
              // 현재 접근 판정은 get_public_profiles 에 본인 행이 있는지로 확인한다(STEP 06~10 에서 신규 권한 모델로 교체). 조회 실패(null)는 미확인으로 둔다.
              approved: profiles === null ? null : profiles.length > 0,
              nickname: profiles?.[0]?.nickname ?? null,
              hasAvatar: extras?.hasAvatar ?? false,
              avatarVersion: extras?.avatarVersion ?? null,
              level: snapshot?.level ?? null,
              counts,
            }
          : current
      );
    }

    supabase.auth
      .getSession()
      .then(({ data }) => apply(data.session?.user.id ?? null))
      .catch(() => apply(null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      void apply(session?.user.id ?? null);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [supabase]);

  function startWrite() {
    // 이미 그 게시판 화면이면 이동 없이 같은 화면에 작성 요청(?write=1)만 전달한다.
    setSearchParams((params) => {
      params.set(WRITE_PARAM, "1");
      return params;
    });
  }

  if (state === "checking") return null;

  if (state === "anonymous") {
    return (
      <section aria-label="나의 공간" className="rounded-xl border border-gray-200 p-4">
        <h2 className="text-sm font-bold text-gray-900">나의 공간</h2>
        <p className="mt-2 text-xs text-gray-500">로그인하면 글쓰기와 나의 활동을 이용할 수 있습니다.</p>
        <Link
          href="/auth"
          className={`mt-3 flex min-h-11 items-center justify-center rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white ${focusRing}`}
        >
          로그인
        </Link>
      </section>
    );
  }

  const target = currentWriteTarget(pathname);
  const levelName = state.level ? MEMBER_LEVEL_NAMES[state.level] : null;

  return (
    <section aria-label="나의 공간" className="rounded-xl border border-gray-200 p-4">
      <h2 className="text-sm font-bold text-gray-900">나의 공간</h2>

      <div className="mt-3 flex items-center gap-3">
        <ProfileAvatar
          supabase={supabase}
          userId={state.userId}
          hasAvatar={state.hasAvatar}
          version={state.avatarVersion}
          label="내 프로필 사진"
          className="h-12 w-12"
        />
        <div className="min-w-0">
          <Link href={`/profile/${state.userId}`} className={`block truncate text-sm font-semibold text-gray-900 hover:text-blue-600 ${focusRing}`}>
            {state.nickname ?? "내 프로필"}
          </Link>
          {levelName && <p className="text-xs text-gray-500">회원 등급 {levelName}</p>}
        </div>
      </div>

      {state.approved === false ? (
        <p className="mt-3 rounded-lg bg-gray-50 p-3 text-xs leading-5 text-gray-600">
          현재 계정은 글쓰기 권한이 없습니다. 이용 권한 안내는 회원 권한 체계 정비 후 제공됩니다.
        </p>
      ) : (
        <div className="mt-3">
          {target ? (
            <button
              type="button"
              onClick={startWrite}
              className={`flex min-h-11 w-full items-center justify-center rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 ${focusRing}`}
            >
              {`${target.label} 글쓰기`}
            </button>
          ) : (
            <>
              <button
                type="button"
                aria-expanded={chooserOpen}
                aria-controls={chooserId}
                onClick={() => setChooserOpen((value) => !value)}
                className={`flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 ${focusRing}`}
              >
                글쓰기
                <span aria-hidden="true" className="text-xs">{chooserOpen ? "▲" : "▼"}</span>
              </button>
              <ul id={chooserId} hidden={!chooserOpen} aria-label="글쓸 게시판 선택" className="mt-2 rounded-lg border border-gray-200 p-1">
                {WRITE_TARGETS.map((item) => (
                  <li key={item.path}>
                    <Link
                      href={`${item.path}?${WRITE_PARAM}=1`}
                      className={`flex min-h-11 flex-col justify-center rounded-lg px-2 text-sm text-gray-800 hover:bg-gray-50 hover:text-blue-600 ${focusRing}`}
                    >
                      <span>{item.label}</span>
                      {item.hint && <span className="text-xs text-gray-500">{item.hint}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <nav aria-label="나의 공간 바로가기" className="mt-3 border-t border-gray-100 pt-2">
        <ul>
          <li>
            <Link href={`/profile/${state.userId}`} className={linkClass}>내 프로필</Link>
          </li>
          <li>
            <Link href="/my-activity?tab=posts" className={linkClass}>내 게시글</Link>
          </li>
          <li>
            <Link href="/my-activity" className={linkClass}>나의 활동</Link>
          </li>
          <li>
            <Link href="/?tab=following" className={linkClass}>구독 중 피드</Link>
          </li>
          {state.counts && (
            <li className="flex min-h-11 items-center gap-3 px-2 text-xs text-gray-500">
              <Link href={`/profile/${state.userId}/connections?tab=following`} className={`hover:text-blue-600 ${focusRing}`}>
                구독 중 {state.counts.following.toLocaleString("ko-KR")}명
              </Link>
              <Link href={`/profile/${state.userId}/connections?tab=followers`} className={`hover:text-blue-600 ${focusRing}`}>
                구독자 {state.counts.followers.toLocaleString("ko-KR")}명
              </Link>
            </li>
          )}
        </ul>
      </nav>
    </section>
  );
}
