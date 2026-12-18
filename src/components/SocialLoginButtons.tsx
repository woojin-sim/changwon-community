"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { ENABLED_SOCIAL_PROVIDERS, type SocialProviderId } from "@/lib/auth/socialProviders";
import { startSocialLogin } from "@/lib/auth/socialLogin";
import { sanitizeNext } from "@/lib/safeNext";

// Google 브랜드 가이드의 4색 G 로고(장식용이라 스크린리더에서는 숨긴다).
function GoogleLogo() {
  return (
    <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 48 48">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

// 카카오 로그인 심볼(말풍선). 카카오 디자인 가이드: 컨테이너 #FEE500(radius 12px), 심볼 #000000, 레이블 #000000 85%.
// 이 SVG 는 공식 리소스(카카오디벨로퍼스 [도구] > [리소스 다운로드])가 아니라 직접 그린 임시 형상이므로 출시 전 공식 심볼로 교체해야 한다(docs/step08-kakao-login.md).
function KakaoLogo() {
  return (
    <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 18 18">
      <path
        fill="#000"
        d="M9 1C4.03 1 0 4.13 0 7.99c0 2.5 1.65 4.69 4.13 5.93l-.84 3.07c-.07.27.23.48.46.33l3.65-2.42c.52.07 1.06.11 1.6.11 4.97 0 9-3.13 9-6.99S13.97 1 9 1z"
      />
    </svg>
  );
}

// 네이버 공식 N 로고(네이버 로그인 BI 아이콘형 H56 이미지에서 N 영역만 비율 변경 없이 잘라 낸 것). 가이드: N 은 18px 이상, 형태 변경·다른 도형과 조합 금지.
function NaverLogo() {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- 20px 고정 크기 정적 로고라 next/image 최적화가 필요 없다.
    <img src="/auth/naver-n.png" alt="" aria-hidden="true" width={20} height={20} />
  );
}

const BUTTON_BASE = "flex w-full items-center justify-center gap-3 rounded-xl border py-3.5 font-semibold disabled:opacity-50";
const BUTTON_STYLE: Record<SocialProviderId, string> = {
  google: "border-gray-300 bg-white text-gray-800 hover:bg-gray-50",
  kakao: "border-[#FEE500] bg-[#FEE500] text-black/85 hover:brightness-95",
  // 네이버 지정 녹색 #03A94D(변경 금지), 흰색 레이블.
  naver: "border-[#03A94D] bg-[#03A94D] text-white hover:brightness-95",
};

// 소셜 로그인 버튼 묶음. 등록부에 있는(구현 완료된) 공급자만 보여 준다.
// 한 번 누르면 공급자 화면으로 이동할 때까지 모든 버튼을 잠가 중복 요청을 막는다. 뒤로 가기로 돌아오면(bfcache) 다시 풀어 준다.
export default function SocialLoginButtons({
  disabled = false,
  onError,
}: {
  disabled?: boolean;
  onError: (message: string) => void;
}) {
  const [starting, setStarting] = useState<SocialProviderId | null>(null);
  const lock = useRef(false);

  useEffect(() => {
    function release(event: PageTransitionEvent) {
      if (event.persisted) {
        lock.current = false;
        setStarting(null);
      }
    }
    window.addEventListener("pageshow", release);
    return () => window.removeEventListener("pageshow", release);
  }, []);

  async function handleClick(providerId: SocialProviderId) {
    if (lock.current || disabled) return;
    lock.current = true;
    setStarting(providerId);
    onError("");
    // 복귀 경로는 클릭 시점의 주소에서 읽고 sanitizeNext 로 정리한다(외부 주소는 "/" 로 대체).
    const next = sanitizeNext(new URLSearchParams(window.location.search).get("next"));
    const started = await startSocialLogin(createClient(), providerId, next);
    if (started !== "started") {
      lock.current = false;
      setStarting(null);
      onError(
        started === "unavailable"
          ? "현재 이용할 수 없는 로그인 방식입니다. 다른 방법으로 로그인해 주세요."
          : "로그인을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      );
    }
  }

  return (
    <div className="space-y-3">
      {ENABLED_SOCIAL_PROVIDERS.map((provider) => (
        <button
          key={provider.id}
          type="button"
          onClick={() => handleClick(provider.id)}
          disabled={disabled || starting !== null}
          aria-busy={starting === provider.id}
          className={`${BUTTON_BASE} ${BUTTON_STYLE[provider.id]}`}
        >
          {provider.id === "google" && <GoogleLogo />}
          {provider.id === "kakao" && <KakaoLogo />}
          {provider.id === "naver" && <NaverLogo />}
          {starting === provider.id ? "이동 중..." : `${provider.label}로 시작하기`}
        </button>
      ))}
    </div>
  );
}
