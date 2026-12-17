"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import { NICKNAME_MAX, NICKNAME_MIN, describeNicknameSaveError, validateNickname } from "@/lib/nickname";
import { sanitizeNext, withNext } from "@/lib/safeNext";

type View =
  | { step: "loading" }
  | { step: "error" }
  | { step: "suspended" }
  | { step: "onboarding"; userId: string }
  | { step: "done"; nickname: string };

// 프로필 설정(최초 온보딩) 화면. 현재는 닉네임만 정한다. 프로필 이미지·계정 관리·통합 온보딩은 STEP 10 이후에서 구현한다.
// 닉네임 중복·형식·변경 불가 같은 최종 판정은 DB(profiles 제약·트리거)가 하며, 이 화면의 검사는 안내용이다.
export default function ProfileSetupPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [view, setView] = useState<View>({ step: "loading" });
  const [nickname, setNickname] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [nextPath, setNextPath] = useState("/");

  useEffect(() => {
    let active = true;
    const next = sanitizeNext(new URLSearchParams(window.location.search).get("next"));

    (async () => {
      try {
        const { data: auth } = await supabase.auth.getUser();
        if (!active) return;
        setNextPath(next);
        if (!auth.user) {
          router.replace(withNext("/auth", next));
          return;
        }
        // 프로필 행이 없으면 만들고(멱등), 현재 상태를 돌려받는다.
        const { data, error } = await supabase.rpc("ensure_my_profile");
        if (!active) return;
        if (error || !data) {
          setView({ step: "error" });
          return;
        }
        const profile = data as { id: string; nickname: string | null; status: string };
        if (profile.status !== "active") setView({ step: "suspended" });
        else if (profile.nickname) setView({ step: "done", nickname: profile.nickname });
        else setView({ step: "onboarding", userId: profile.id });
      } catch {
        if (active) setView({ step: "error" });
      }
    })();

    return () => {
      active = false;
    };
  }, [supabase, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || view.step !== "onboarding") return;
    setErrorMessage("");
    const invalid = validateNickname(nickname);
    if (invalid) {
      setErrorMessage(invalid);
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase
        .from("profiles")
        .update({ nickname: nickname.trim() })
        .eq("id", view.userId)
        .select("nickname");
      if (error) {
        setErrorMessage(describeNicknameSaveError(error));
        return;
      }
      if (!data || data.length === 0) {
        setErrorMessage(describeNicknameSaveError({ code: "42501" }));
        return;
      }
      router.replace(nextPath);
      router.refresh();
    } catch {
      setErrorMessage(describeNicknameSaveError({}));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-sm">
        <Link href="/" className="text-2xl font-extrabold text-gray-900">
          {BRAND_NAME}
        </Link>

        {view.step === "loading" && <p role="status" className="mt-8 text-gray-500">프로필 상태를 확인하는 중...</p>}

        {view.step === "error" && (
          <div role="alert" className="mt-8">
            <h1 className="text-xl font-bold text-gray-900">프로필 상태를 확인하지 못했습니다</h1>
            <p className="mt-3 text-sm leading-6 text-gray-600">일시적인 오류일 수 있습니다. 잠시 후 새로고침해 주세요.</p>
          </div>
        )}

        {view.step === "suspended" && (
          <div role="alert" className="mt-8">
            <h1 className="text-xl font-bold text-gray-900">이용이 제한된 계정입니다</h1>
            <p className="mt-3 text-sm leading-6 text-gray-600">현재 계정은 프로필을 설정할 수 없습니다.</p>
          </div>
        )}

        {view.step === "done" && (
          <div className="mt-8">
            <h1 className="text-xl font-bold text-gray-900">프로필 설정이 완료되었습니다</h1>
            <p className="mt-3 text-sm text-gray-600">
              닉네임: <span className="font-semibold text-gray-900">{view.nickname}</span>
            </p>
            <p className="mt-2 text-xs text-gray-500">닉네임은 설정 후 60일마다 변경할 수 있도록 제공될 예정입니다. 변경 기능이 열리기 전까지는 바꿀 수 없습니다.</p>
            <Link href={nextPath} className="mt-6 inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-blue-600 font-semibold text-white hover:bg-blue-700">
              계속하기
            </Link>
          </div>
        )}

        {view.step === "onboarding" && (
          <>
            <h1 className="mt-8 text-2xl font-bold text-gray-900">닉네임을 정해 주세요</h1>
            <p className="mt-2 text-sm text-gray-500">
              {BRAND_NAME}에서 사용할 이름입니다. 닉네임은 설정 후 60일마다 변경할 수 있도록 제공될 예정이며, 변경 기능이 열리기 전까지는 바꿀 수 없으니 신중하게 입력해 주세요.
            </p>
            <form onSubmit={handleSubmit} className="mt-7 space-y-5">
              <div>
                <label htmlFor="nickname" className="mb-2 block text-sm font-medium text-gray-700">
                  닉네임
                </label>
                <input
                  id="nickname"
                  value={nickname}
                  onChange={(event) => setNickname(event.target.value)}
                  maxLength={NICKNAME_MAX + 5}
                  autoComplete="nickname"
                  required
                  className="w-full rounded-xl border border-gray-200 px-4 py-3 text-gray-900 outline-none focus:border-blue-500"
                  placeholder={`${NICKNAME_MIN}~${NICKNAME_MAX}자`}
                />
                <p className="mt-2 text-xs text-gray-500">한글·영문·숫자·밑줄(_)만 사용할 수 있습니다. 중복된 닉네임은 쓸 수 없습니다.</p>
              </div>
              {errorMessage && (
                <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
                  {errorMessage}
                </p>
              )}
              <button
                type="submit"
                disabled={saving}
                className="w-full rounded-xl bg-blue-600 py-3.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? "저장 중..." : "닉네임 저장"}
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
