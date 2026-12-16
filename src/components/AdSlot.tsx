"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ADS_RPC, AD_BUCKET, AD_CACHE_MS, CHEER_MESSAGES, CHEER_ROTATE_MS, parseActiveAds, parseCheerMessages, pickInfeedAd, pickTopSlot, type ActiveAd, type ActiveAds, type AdPlacement } from "@/lib/ads";
import { createClient } from "@/lib/supabase/client";

// 광고 이미지는 비공개 버킷이므로 로그인 회원 권한(Storage RLS)으로 받은 짧은 서명 주소로만 표시한다.
const SIGNED_URL_SECONDS = 3600;
const urlCache = new Map<string, { url: string; expiresAt: number }>();

export function AdImage({
  path,
  alt,
  className,
  onLoaded,
  onFailed,
}: {
  path: string;
  alt: string;
  className?: string;
  onLoaded?: () => void;
  onFailed?: () => void;
}) {
  const [state, setState] = useState<{ path: string; url: string | null }>({ path: "", url: null });
  const [frozen, setFrozen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 움직이는 이미지(GIF·Animated WebP)는 화면 움직임 줄이기 설정에서 첫 장면 정지 이미지로 바꿔 보여 준다. 원본 파일은 그대로(변환 없음) 쓴다.
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canMove = /\.(gif|webp)$/.test(path);

  useEffect(() => {
    const hit = urlCache.get(path);
    let cancelled = false;
    const request =
      hit && hit.expiresAt > Date.now() + 60_000
        ? Promise.resolve({ data: { signedUrl: hit.url }, error: null })
        : createClient().storage.from(AD_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
    request.then(({ data, error }) => {
      if (cancelled) return;
      setFrozen(false);
      if (error || !data?.signedUrl) {
        setState({ path, url: null });
        onFailed?.();
        return;
      }
      if (data.signedUrl !== hit?.url) {
        urlCache.set(path, { url: data.signedUrl, expiresAt: Date.now() + SIGNED_URL_SECONDS * 1000 });
      }
      setState({ path, url: data.signedUrl });
    });
    return () => {
      cancelled = true;
    };
    // onFailed 는 호출 쪽에서 매 렌더 새로 만들어도 다시 요청하지 않도록 의존성에서 뺀다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  if (state.path !== path || !state.url) return null;
  const freeze = reduceMotion && canMove;
  const showCanvas = freeze && frozen;
  return (
    <>
      {/* 서명 주소 이미지는 next/image 최적화 대상이 아니며, 이미지 변환 없이 원본을 그대로 보여 주어 애니메이션이 유지된다. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={state.url}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        className={showCanvas ? "hidden" : className}
        onLoad={(event) => {
          if (freeze) {
            const img = event.currentTarget;
            const canvas = canvasRef.current;
            const context = canvas?.getContext("2d");
            if (canvas && context && img.naturalWidth > 0) {
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              context.drawImage(img, 0, 0);
              setFrozen(true);
            }
          }
          onLoaded?.();
        }}
        onError={onFailed}
      />
      {freeze ? <canvas ref={canvasRef} role="img" aria-label={alt} className={showCanvas ? className : "hidden"} /> : null}
    </>
  );
}

type LoadedAds = ActiveAds & { cheerMessages: string[] | null };
let cached: { at: number; promise: Promise<LoadedAds | null> } | null = null;

// 같은 화면의 여러 슬롯이 광고 목록을 한 번만 요청하도록 약 60초 동안 결과를 공유한다. 실패하면 캐시하지 않는다.
// 응원 문구는 같은 응답의 cheer_messages 를 쓰므로 전체 광고 OFF 여도 함께 내려온다.
function loadActiveAds(): Promise<LoadedAds | null> {
  if (cached && Date.now() - cached.at < AD_CACHE_MS) return cached.promise;
  let denied = false;
  const promise = (async () => {
    try {
      const { data, error } = await createClient().rpc(ADS_RPC.active);
      if (error) {
        denied = error.code === "42501";
        return null;
      }
      const parsed = parseActiveAds(data);
      return parsed ? { ...parsed, cheerMessages: parseCheerMessages(data) } : null;
    } catch {
      return null;
    }
  })();
  cached = { at: Date.now(), promise };
  // 권한 거부(비로그인·미승인)는 재시도해도 같으므로 TTL 동안 결과를 유지해 반복 호출을 막는다.
  promise.then((value) => {
    if (value === null && !denied && cached?.promise === promise) cached = null;
  });
  return promise;
}

function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  );
}

// 슬롯이 실제로 보이는 화면 폭에서만 렌더링하고 광고를 요청·집계한다(숨겨진 슬롯의 노출을 세지 않는다).
const SLOT_QUERY: Record<AdPlacement, string> = {
  pc_top: "(min-width: 768px)",
  pc_center: "(min-width: 768px)",
  pc_side: "(min-width: 1280px)",
  pc_bottom: "(min-width: 768px)",
  m_top: "(max-width: 767px)",
  mobile_infeed: "(max-width: 767px)",
};

const SLOT_CLASS: Record<AdPlacement, string> = {
  pc_top: "mt-3",
  pc_center: "mt-6",
  pc_side: "",
  pc_bottom: "mt-6",
  m_top: "mt-4",
  mobile_infeed: "",
};

// 원본 비율 그대로 전체가 보이도록 contain 으로 표시하고(잘림·왜곡 없음), 원본보다 크게 늘리지 않는다(w-auto·max-w-full). 높이 상한을 넘는 세로로 긴 이미지는 축소되며 남는 좌우는 액자 배경이 채운다.
const IMAGE_BASE = "mx-auto block h-auto w-auto max-w-full object-contain";
const IMAGE_CLASS: Record<AdPlacement, string> = {
  pc_top: `${IMAGE_BASE} max-h-24`,
  pc_center: `${IMAGE_BASE} max-h-56`,
  pc_side: IMAGE_BASE,
  pc_bottom: `${IMAGE_BASE} max-h-40`,
  m_top: `${IMAGE_BASE} max-h-40`,
  mobile_infeed: `${IMAGE_BASE} max-h-44`,
};
// 이미지와 슬롯 비율이 달라 생기는 여백은 중립 배경으로 채운다.
export const AD_IMAGE_FRAME_CLASS = "block overflow-hidden rounded-lg bg-stone-100";

// 관리자 미리보기도 실제 방문자 배너와 같은 이미지 클래스를 쓴다.
export function adImageClass(placement: string): string {
  return IMAGE_CLASS[(placement in IMAGE_CLASS ? placement : "pc_center") as AdPlacement];
}

// 인피드 노출은 같은 광고가 여러 칸에 있어도 한 번만 요청한다(서버도 하루 1회만 센다).
const infeedImpressionSent = new Set<number>();

function AdBox({ ad, observe = false, wrapperClass }: { ad: ActiveAd; observe?: boolean; wrapperClass?: string }) {
  const [failed, setFailed] = useState(false);
  const counted = useRef(false);
  const loaded = useRef(false);
  const visible = useRef(false);
  const boxRef = useRef<HTMLElement | null>(null);

  const record = useCallback(
    (kind: "impression" | "click") => {
      void createClient().rpc(ADS_RPC.recordEvent, { p_ad_id: ad.id, p_kind: kind }).then(() => undefined, () => undefined);
    },
    [ad.id]
  );

  // observe: 이미지가 불러와졌고 광고가 실제로 화면에 보일 때에만 노출을 기록한다(미리 불러온 것만으로는 기록하지 않는다).
  const countIfSeen = useCallback(() => {
    if (counted.current || !loaded.current || !visible.current) return;
    counted.current = true;
    if (infeedImpressionSent.has(ad.id)) return;
    infeedImpressionSent.add(ad.id);
    record("impression");
  }, [ad.id, record]);

  useEffect(() => {
    if (!observe || failed) return;
    const node = boxRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        visible.current = entries.some((entry) => entry.isIntersecting);
        countIfSeen();
      },
      { threshold: 0.5 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [observe, failed, countIfSeen]);

  if (failed) return null;
  const box = (
    <aside
      ref={boxRef}
      aria-label="광고"
      className={`${SLOT_CLASS[ad.placement]} min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-[#FBF8F1] p-1.5`}
    >
      <p className="px-1 pb-1 text-[11px] text-stone-500">
        <span className="mr-1 rounded bg-stone-200 px-1 py-px font-semibold text-stone-600">광고</span>
        {ad.advertiserName}
      </p>
      <a
        href={ad.linkUrl}
        target="_blank"
        rel="noopener noreferrer sponsored"
        onClick={() => record("click")}
        className={`${AD_IMAGE_FRAME_CLASS} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600`}
      >
        <AdImage
          path={ad.imagePath}
          alt={ad.title}
          className={IMAGE_CLASS[ad.placement]}
          onLoaded={() => {
            loaded.current = true;
            if (observe) {
              countIfSeen();
              return;
            }
            if (counted.current) return;
            counted.current = true;
            record("impression");
          }}
          onFailed={() => setFailed(true)}
        />
      </a>
    </aside>
  );
  return wrapperClass ? <div className={wrapperClass}>{box}</div> : box;
}

// 모바일 피드의 인피드 광고 한 칸. 모바일이 아니거나 노출할 광고가 없거나 조회에 실패하면 아무것도(여백 포함) 렌더링하지 않는다.
export function InfeedAdRow({ slot, className = "py-4" }: { slot: number; className?: string }) {
  const visible = useMediaQuery(SLOT_QUERY.mobile_infeed);
  const [ads, setAds] = useState<ActiveAd[] | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    loadActiveAds().then((data) => {
      if (!cancelled) setAds(data?.ads ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  if (!visible || !ads) return null;
  const ad = pickInfeedAd(ads, slot);
  return ad ? <AdBox ad={ad} observe wrapperClass={className} /> : null;
}

// 상단 슬림 배너(pc_top)는 홈과 일반 게시판 공통이다. 응답 전에는 같은 높이의 빈 자리만 잡아 화면이 밀리지 않게 한다.
export default function AdSlot({ placement }: { placement: AdPlacement }) {
  const visible = useMediaQuery(SLOT_QUERY[placement]);
  // 난수는 렌더 중이 아니라 응답 콜백에서 정해 정적 프리렌더 결과가 흔들리지 않게 한다.
  const [result, setResult] = useState<{ done: boolean; data: LoadedAds | null; random: number }>({ done: false, data: null, random: 0 });

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    loadActiveAds().then((data) => {
      if (!cancelled) setResult({ done: true, data, random: Math.random() });
    });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  if (!visible) return null;
  if (!result.done) return placement === "pc_top" ? <div aria-hidden="true" className="mt-3 h-14" /> : null;
  const { random } = result;
  // 전체 광고 OFF 이면 서버가 광고 목록을 비워 주지만, 클라이언트도 adsEnabled 가 아니면 광고를 쓰지 않는다.
  const ad = result.data?.adsEnabled ? (result.data.ads.find((item) => item.placement === placement) ?? null) : null;

  if (placement === "pc_top") {
    // 상단 슬림 배너: 응원 문구 비율(기본 100%)에 따라 응원 문구와 광고 중 하나만 보인다. 광고가 없거나 전체 OFF·조회 실패면 정적 응원 문구만 보인다.
    const choice = pickTopSlot(result.data?.topCheerRatio ?? 100, ad !== null, random);
    if (choice === "ad" && ad) return <AdBox ad={ad} />;
    // 서버 응답에 문구 목록이 없을 때(조회 실패·이전 응답)만 기본 문구를 쓰고, 문구가 0개로 내려오면 빈 배너 대신 슬롯을 만들지 않는다.
    const messages = result.data?.cheerMessages ?? [...CHEER_MESSAGES];
    if (messages.length === 0) return null;
    return <CheerLine messages={messages} start={Math.floor(random * messages.length) % messages.length} />;
  }
  return ad ? <AdBox ad={ad} /> : null;
}

// 응원 문구 한 줄(PC 상단 56px). 문구가 여러 개면 6초마다 페이드로 바꾸고, 화면 움직임 줄이기 설정에서는 전환 없이 한 문구만 보인다.
export function CheerLine({ messages, start = 0, className = "mt-3" }: { messages: readonly string[]; start?: number; className?: string }) {
  const [index, setIndex] = useState(start);
  const [shown, setShown] = useState(true);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const count = messages.length;

  useEffect(() => {
    if (count < 2 || reduceMotion) return;
    let swap: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      setShown(false);
      swap = setTimeout(() => {
        setIndex((current) => (current + 1) % count);
        setShown(true);
      }, 500);
    }, CHEER_ROTATE_MS);
    return () => {
      clearInterval(timer);
      if (swap) clearTimeout(swap);
    };
  }, [count, reduceMotion]);

  if (count === 0) return null;
  return (
    <p className={`${className} flex h-14 items-center justify-center rounded-lg bg-[#FBF8F1] px-4 text-center text-sm text-stone-600`} aria-label="응원 문구">
      <span className={`transition-opacity duration-500 motion-reduce:transition-none ${shown ? "opacity-100" : "opacity-0"}`}>{messages[index % count]}</span>
    </p>
  );
}
