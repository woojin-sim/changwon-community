"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import AdminNav from "@/components/AdminNav";
import { AD_IMAGE_FRAME_CLASS, AdImage, adImageClass } from "@/components/AdSlot";
import CheerAdmin from "@/components/CheerAdmin";
import {
  ADS_RPC,
  AD_BUCKET,
  AD_DELETE_CONFIRM,
  AD_HISTORY_LABELS,
  AD_IMAGE_ACCEPT,
  AD_IMAGE_TYPES,
  AD_MOTION_GUIDE,
  AD_MOTION_IMAGE_MAX_BYTES,
  AD_PLACEMENTS,
  AD_STATE_LABELS,
  adImageMaxBytes,
  ctr,
  describeAdError,
  detectAdImageType,
  formatKst,
  isoToKstInput,
  isAdImagePath,
  parseAdHistory,
  parseAdminAds,
  parseAdSlots,
  placementLabel,
  validateAdForm,
  type AdHistoryItem,
  type AdPlacement,
  type AdSlotSettings,
  type AdminAd,
} from "@/lib/ads";
import { createClient } from "@/lib/supabase/client";
import { useAdminGate } from "@/lib/useAdminGate";

const STATE_TONE: Record<string, string> = {
  live: "bg-emerald-100 text-emerald-800",
  scheduled: "bg-sky-100 text-sky-800",
  ended: "bg-stone-200 text-stone-700",
  stopped: "bg-red-100 text-red-800",
  inactive: "bg-stone-200 text-stone-700",
};

type Form = {
  id: number | null;
  title: string;
  advertiserName: string;
  linkUrl: string;
  placement: string;
  startsAt: string;
  endsAt: string;
  imagePath: string | null;
  priority: string;
  sortOrder: string;
  isActive: boolean;
};

function nowKstInput(offsetDays = 0): string {
  return new Date(Date.now() + 9 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 16);
}

function emptyForm(): Form {
  return {
    id: null,
    title: "",
    advertiserName: "",
    linkUrl: "https://",
    placement: "pc_center",
    startsAt: nowKstInput(),
    endsAt: nowKstInput(30),
    imagePath: null,
    priority: "0",
    sortOrder: "0",
    isActive: true,
  };
}

function formFromAd(ad: AdminAd): Form {
  return {
    id: ad.id,
    title: ad.title,
    advertiserName: ad.advertiserName,
    linkUrl: ad.linkUrl,
    placement: ad.placement,
    startsAt: isoToKstInput(ad.startsAt),
    endsAt: isoToKstInput(ad.endsAt),
    imagePath: ad.imagePath,
    priority: String(ad.priority),
    sortOrder: String(ad.sortOrder),
    isActive: ad.isActive,
  };
}

// 광고 등록·수정·중단과 통계. 일정은 한국 시간(KST)으로 입력·표시하며, 노출 여부 판단·권한·이력 기록은 DB RPC 가 한다.
export default function AdminAdsPage() {
  const gate = useAdminGate();
  const [ads, setAds] = useState<AdminAd[]>([]);
  const [ratio, setRatio] = useState("100");
  const [adsEnabled, setAdsEnabled] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [slots, setSlots] = useState<AdSlotSettings>(() => parseAdSlots(null));
  const [slotBusy, setSlotBusy] = useState<AdPlacement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [historyFor, setHistoryFor] = useState<number | null>(null);
  const [history, setHistory] = useState<AdHistoryItem[]>([]);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [orphans, setOrphans] = useState<string[]>([]);
  const [cleaning, setCleaning] = useState(false);
  const supabase = useMemo(() => createClient(), []);

  // 삭제 후 파일 정리에 실패해 남은 이미지(삭제 이력에 경로가 있고 어떤 광고도 쓰지 않는 파일)를 찾는다. 조회 실패는 조용히 무시한다.
  const loadOrphans = useCallback(async () => {
    const { data } = await supabase.rpc(ADS_RPC.adminOrphanImages);
    setOrphans(Array.isArray(data) ? data.filter((item): item is string => typeof item === "string" && isAdImagePath(item)) : []);
  }, [supabase]);

  async function cleanOrphans() {
    if (cleaning || orphans.length === 0) return;
    setCleaning(true);
    setError("");
    const { error: removeError } = await supabase.storage.from(AD_BUCKET).remove(orphans);
    setCleaning(false);
    if (removeError) {
      setError("이미지 파일을 정리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      return;
    }
    setMessage("삭제된 광고의 남은 이미지 파일을 정리했습니다.");
    await loadOrphans();
  }

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error: rpcError } = await supabase.rpc(ADS_RPC.adminList);
    const parsed = rpcError ? null : parseAdminAds(data);
    if (!parsed) {
      setError(rpcError ? describeAdError(rpcError) : "광고 목록 형식을 확인할 수 없습니다.");
    } else {
      setError("");
      setAds(parsed.ads);
      setRatio(String(parsed.topCheerRatio));
      setAdsEnabled(parsed.adsEnabled);
      setSlots(parsed.slots);
    }
    setLoading(false);
    void loadOrphans();
  }, [supabase, loadOrphans]);

  useEffect(() => {
    if (gate.status !== "ok") return;
    void Promise.resolve().then(load);
  }, [gate.status, load]);

  async function upload(file: File | undefined) {
    if (!file || !form) return;
    setError("");
    const type = AD_IMAGE_TYPES[file.type];
    if (!type) {
      setError("JPG·PNG·WebP·GIF 이미지만 올릴 수 있습니다.");
      return;
    }
    if (file.size > AD_MOTION_IMAGE_MAX_BYTES) {
      setError("이미지는 5MB 이하만 올릴 수 있습니다.");
      return;
    }
    const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    if (detectAdImageType(head) !== file.type) {
      setError("파일 내용이 이미지 형식과 일치하지 않습니다.");
      return;
    }
    if (file.size > adImageMaxBytes(file.type, head)) {
      setError("정지 이미지는 2MB 이하만 올릴 수 있습니다. 5MB 까지는 움직이는 GIF·Animated WebP 만 가능합니다.");
      return;
    }
    setUploading(true);
    const path = `${crypto.randomUUID()}.${type}`;
    const { error: uploadError } = await supabase.storage.from(AD_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    setUploading(false);
    if (uploadError) {
      setError("이미지를 업로드하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      return;
    }
    setForm((current) => (current ? { ...current, imagePath: path } : current));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || saving) return;
    const checked = validateAdForm(form);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    const v = checked.value;
    setSaving(true);
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.adminSave, {
      p_id: form.id,
      p_title: v.title,
      p_advertiser_name: v.advertiserName,
      p_image_path: v.imagePath,
      p_link_url: v.linkUrl,
      p_placement: v.placement,
      p_starts_at: v.startsAtIso,
      p_ends_at: v.endsAtIso,
      p_priority: v.priority,
      p_sort_order: v.sortOrder,
      p_is_active: form.isActive,
    });
    setSaving(false);
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setMessage(form.id === null ? "광고를 등록했습니다." : "광고를 수정했습니다.");
    setForm(null);
    await load();
  }

  async function setState(ad: AdminAd, action: "stop" | "resume" | "activate" | "deactivate") {
    if (action === "stop" && !window.confirm(`"${ad.title}" 광고를 즉시 중단합니다. 방문자 화면에서 바로 사라집니다. 계속할까요?`)) return;
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.adminSetState, { p_id: ad.id, p_action: action });
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setMessage("상태를 변경했습니다.");
    await load();
  }

  // 광고 행만 영구 삭제하고 이력·통계는 DB 가 보존한다. 이미지 파일은 다른 광고가 쓰지 않아 DB 가 경로를 돌려준 경우에만 지운다.
  async function deleteAd(ad: AdminAd) {
    if (deletingId !== null) return;
    if (!window.confirm(AD_DELETE_CONFIRM)) return;
    setDeletingId(ad.id);
    setError("");
    setMessage("");
    const { data, error: rpcError } = await supabase.rpc(ADS_RPC.adminDelete, { p_id: ad.id });
    if (rpcError) {
      if (String(rpcError.message ?? "").includes("ad_not_found")) setMessage("이미 삭제된 광고입니다.");
      else setError(describeAdError(rpcError));
      setDeletingId(null);
      await load();
      return;
    }
    let notice = "광고를 삭제했습니다.";
    if (typeof data === "string" && data) {
      const { error: removeError } = await supabase.storage.from(AD_BUCKET).remove([data]);
      if (removeError) notice += " 이미지 파일은 정리하지 못했습니다(방문자에게는 노출되지 않습니다).";
    }
    if (historyFor === ad.id) setHistoryFor(null);
    if (previewId === ad.id) setPreviewId(null);
    if (form?.id === ad.id) setForm(null);
    setMessage(notice);
    setDeletingId(null);
    await load();
  }

  async function toggleEnabled() {
    const next = !adsEnabled;
    const prompt = next
      ? "전체 광고를 켭니다. 광고별로 활성 상태이고 노출 기간에 해당하는 광고만 방문자에게 표시됩니다. 계속할까요?"
      : "전체 광고를 끕니다. 모든 위치의 광고 노출·노출 집계·클릭 집계가 중단되고 응원 문구만 표시됩니다. 광고 데이터·일정·통계는 그대로 보존됩니다. 계속할까요?";
    if (!window.confirm(prompt)) return;
    setToggling(true);
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.adminSetEnabled, { p_enabled: next });
    setToggling(false);
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setMessage(next ? "전체 광고 사용을 켰습니다." : "전체 광고 사용을 껐습니다.");
    await load();
  }

  async function toggleSlot(placement: AdPlacement) {
    const next = !slots[placement];
    const label = placementLabel(placement);
    const prompt = next
      ? `${label} 위치를 켭니다. 전체 광고도 켜져 있고 광고가 활성 상태·노출 기간일 때만 방문자에게 표시됩니다. 계속할까요?`
      : `${label} 위치를 끕니다. 이 위치의 광고 노출·이미지 제공·노출 집계·클릭 집계가 중단되고 빈 여백도 사라집니다. 광고 데이터·일정·통계는 그대로 보존됩니다. 계속할까요?`;
    if (!window.confirm(prompt)) return;
    setSlotBusy(placement);
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.adminSetSlotEnabled, { p_placement: placement, p_enabled: next });
    setSlotBusy(null);
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setMessage(`${label} 위치를 ${next ? "켰습니다" : "껐습니다"}.`);
    await load();
  }

  async function saveRatio() {
    const value = Number(ratio);
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      setError("응원 문구 비율은 0~100 사이 정수로 입력해 주세요.");
      return;
    }
    setError("");
    const { error: rpcError } = await supabase.rpc(ADS_RPC.adminSettingsSave, { p_top_cheer_ratio: value });
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setMessage("상단 슬림 배너 노출 비율을 저장했습니다.");
  }

  async function openHistory(adId: number) {
    if (historyFor === adId) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(adId);
    setHistory([]);
    const { data, error: rpcError } = await supabase.rpc(ADS_RPC.adminHistory, { p_id: adId });
    if (rpcError) {
      setError(describeAdError(rpcError));
      return;
    }
    setHistory(parseAdHistory(data));
  }

  const inputClass = "mt-1 min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm";

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-5xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <h1 className="text-2xl font-bold text-stone-900">광고 관리</h1>
        <p className="mt-2 text-sm text-stone-600">
          직접 계약한 배너 광고를 등록·중단합니다. 모든 일정은 한국 시간(KST) 기준이며 서버 시각으로 노출 여부가 정해집니다. PC는 4곳(상단·중앙·우측·하단), 모바일은 상단 1곳과 게시글 15개마다 들어가는 인피드 광고가 표시되며 모바일 하단 고정 광고는 없습니다. 통계는 광고별 하루 1인 1회 기준(일별 순노출·순클릭)입니다.
        </p>

        {gate.status === "loading" ? <p className="mt-6 text-sm text-stone-500">권한을 확인하는 중...</p> : null}
        {gate.status === "denied" ? (
          <p role="alert" className="mt-6 text-sm text-red-700">
            {gate.message}
          </p>
        ) : null}

        {gate.status === "ok" ? (
          <>
            {error ? (
              <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
                {error}
              </p>
            ) : null}
            {message ? (
              <p role="status" className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                {message}
              </p>
            ) : null}

            <section className="mt-6 rounded-xl border border-stone-200 bg-[#FBF8F1] p-4" aria-labelledby="ads-enabled-title">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="ads-enabled-title" className="text-sm font-bold text-stone-900">
                    전체 광고 사용
                  </h2>
                  <p className="mt-1 text-xs text-stone-600">
                    {adsEnabled
                      ? "ON: 활성 상태이고 노출 기간에 해당하는 광고만 표시됩니다."
                      : "OFF: PC·모바일 모든 위치에서 광고가 노출되지 않고 응원 문구만 표시됩니다."}{" "}
                    광고별 상태·일정·통계는 바뀌지 않으며, 방문자 화면에는 최대 약 1분 안에 반영됩니다. 이미 발급된 이미지 주소는 최대 1시간 동안 열릴 수 있습니다. 전환 내역은 감사 로그에 기록됩니다.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={adsEnabled}
                  aria-label="전체 광고 사용"
                  disabled={toggling || loading}
                  onClick={() => void toggleEnabled()}
                  className={`min-h-11 min-w-24 rounded-full px-4 text-sm font-semibold disabled:opacity-60 ${adsEnabled ? "bg-emerald-700 text-white" : "bg-stone-300 text-stone-800"}`}
                >
                  {adsEnabled ? "ON" : "OFF"}
                </button>
              </div>
            </section>

            <section className="mt-4 rounded-xl border border-stone-200 bg-[#FBF8F1] p-4" aria-labelledby="ad-slots-title">
              <h2 id="ad-slots-title" className="text-sm font-bold text-stone-900">
                위치별 광고 사용
              </h2>
              <p className="mt-1 text-xs text-stone-600">
                실제 노출 조건: 전체 광고 ON · 해당 위치 ON · 광고별 활성 · 노출 기간. 하나라도 OFF 이면 노출되지 않으며 OFF 위치의 영역과 여백은 사라집니다. 전체 광고가 OFF 여도 위치 설정은 미리 저장할 수 있고(실제 노출은 전체 ON 이후), 전체 광고를 다시 켜도 위치 설정은 그대로입니다. 기본값은 모두 OFF 이며 방문자 화면에는 최대 약 1분 안에 반영됩니다. 이미 발급된 이미지 주소는 최대 1시간 동안 열릴 수 있습니다. 변경 내역은 감사 로그에 기록됩니다.
              </p>
              {!adsEnabled ? <p className="mt-2 text-xs font-semibold text-amber-800">현재 전체 광고가 OFF 라서 아래 위치가 ON 이어도 노출되지 않습니다.</p> : null}
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {AD_PLACEMENTS.map((item) => (
                  <li key={item.value} className="flex items-center justify-between gap-3 rounded-lg border border-stone-200 bg-white px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-stone-900">{item.label}</p>
                      <p className="text-xs text-stone-500">{slots[item.value] ? "위치 ON" : "위치 OFF"}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={slots[item.value]}
                      aria-label={`${item.label} 광고 사용`}
                      disabled={slotBusy !== null || loading}
                      onClick={() => void toggleSlot(item.value)}
                      className={`min-h-11 min-w-20 rounded-full px-4 text-sm font-semibold disabled:opacity-60 ${slots[item.value] ? "bg-emerald-700 text-white" : "bg-stone-300 text-stone-800"}`}
                    >
                      {slots[item.value] ? "ON" : "OFF"}
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="mt-4 rounded-xl border border-stone-200 bg-[#FBF8F1] p-4" aria-labelledby="top-ratio-title">
              <h2 id="top-ratio-title" className="text-sm font-bold text-stone-900">
                상단 슬림 배너: 응원 문구 노출 비율
              </h2>
              <p className="mt-1 text-xs text-stone-600">100 이면 응원 문구만, 50 이면 응원 문구와 광고를 50:50 으로 번갈아 보여 줍니다. 노출할 광고가 없으면 응원 문구만 표시됩니다.</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={ratio}
                  onChange={(event) => setRatio(event.target.value)}
                  aria-label="응원 문구 노출 비율(%)"
                  className="min-h-11 w-24 rounded-lg border border-stone-300 bg-white px-3 text-sm"
                />
                <span className="text-sm text-stone-600">%</span>
                <button type="button" onClick={() => void saveRatio()} className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white">
                  저장
                </button>
              </div>
            </section>

            <CheerAdmin />

            {orphans.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                <span className="flex-1">삭제된 광고의 이미지 파일 {orphans.length}개가 아직 남아 있습니다(방문자에게는 보이지 않습니다).</span>
                <button type="button" disabled={cleaning} onClick={() => void cleanOrphans()} className="min-h-11 rounded-full border border-amber-400 px-4 text-xs font-semibold disabled:opacity-50">
                  {cleaning ? "정리 중..." : "남은 이미지 정리"}
                </button>
              </div>
            ) : null}

            <div className="mt-6 flex items-center justify-between">
              <h2 className="text-lg font-bold text-stone-900">광고 목록</h2>
              {form === null ? (
                <button type="button" onClick={() => { setForm(emptyForm()); setError(""); setMessage(""); }} className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white">
                  새 광고 등록
                </button>
              ) : null}
            </div>

            {form ? (
              <form onSubmit={save} className="mt-4 space-y-3 rounded-xl border border-stone-200 p-4" aria-label="광고 등록·수정">
                <h3 className="text-base font-bold text-stone-900">{form.id === null ? "새 광고 등록" : `광고 #${form.id} 수정`}</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm font-medium text-stone-800">
                    광고 제목
                    <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={80} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    광고주 표시명
                    <input value={form.advertiserName} onChange={(e) => setForm({ ...form, advertiserName: e.target.value })} maxLength={40} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800 sm:col-span-2">
                    이동 URL (http/https)
                    <input value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} maxLength={500} inputMode="url" className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800 sm:col-span-2">
                    노출 위치
                    <select value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value })} className={inputClass}>
                      {AD_PLACEMENTS.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <span className="mt-1 block text-xs text-stone-500">{AD_PLACEMENTS.find((item) => item.value === form.placement)?.hint}</span>
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    시작 일시 (KST)
                    <input type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    종료 일시 (KST)
                    <input type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    우선순위 (클수록 먼저)
                    <input type="number" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    노출 순서 (작을수록 먼저)
                    <input type="number" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} className={inputClass} />
                  </label>
                </div>
                <p className="text-xs text-stone-500">같은 위치에 노출 가능한 광고가 여러 개면 우선순위가 높은 것, 같으면 노출 순서가 작은 것 1개만 표시됩니다. 모바일 인피드는 예외로, 노출 중인 광고(최대 10개)를 우선순위 순서대로 게시글 15개마다 돌아가며 보여 줍니다.</p>
                <label className="flex min-h-11 items-center gap-2 text-sm text-stone-800">
                  <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} className="size-4" />
                  활성화 (끄면 기간 안이어도 노출되지 않습니다)
                </label>
                <div>
                  <label className="block text-sm font-medium text-stone-800">
                    광고 이미지 (JPG·PNG·WebP·GIF · 정지 이미지 2MB, 움직이는 GIF·Animated WebP 5MB 이하)
                    <input type="file" accept={AD_IMAGE_ACCEPT} onChange={(e) => void upload(e.target.files?.[0])} disabled={uploading} className="mt-1 block w-full text-sm" />
                  </label>
                  <p className="mt-1 text-xs text-stone-500">{AD_MOTION_GUIDE}</p>
                  {uploading ? <p className="mt-1 text-xs text-stone-500">업로드 중...</p> : null}
                  {form.imagePath ? (
                    <div className="mt-3 max-w-md rounded-xl border border-stone-200 bg-[#FBF8F1] p-1.5">
                      <p className="px-1 pb-1 text-[11px] text-stone-500">
                        <span className="mr-1 rounded bg-stone-200 px-1 py-px font-semibold text-stone-600">광고</span>
                        {form.advertiserName || "광고주"} · 미리보기
                      </p>
                      <div className={AD_IMAGE_FRAME_CLASS}>
                        <AdImage path={form.imagePath} alt="광고 미리보기" className={adImageClass(form.placement)} />
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={saving || uploading} className="min-h-11 rounded-full bg-sky-700 px-5 text-sm font-semibold text-white disabled:opacity-50">
                    {saving ? "저장 중..." : "저장"}
                  </button>
                  <button type="button" onClick={() => setForm(null)} className="min-h-11 rounded-full border border-stone-300 px-5 text-sm text-stone-700">
                    취소
                  </button>
                </div>
              </form>
            ) : null}

            {loading ? <p className="mt-4 text-sm text-stone-500">불러오는 중...</p> : null}
            {!loading && ads.length === 0 ? <p className="mt-4 text-sm text-stone-500">등록된 광고가 없습니다.</p> : null}
            <ul className="mt-4 space-y-3">
              {ads.map((ad) => (
                <li key={ad.id} className="rounded-xl border border-stone-200 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE_TONE[ad.state] ?? "bg-stone-200 text-stone-700"}`}>{AD_STATE_LABELS[ad.state] ?? ad.state}</span>
                    <span className="text-sm font-bold text-stone-900">{ad.title}</span>
                    <span className="text-xs text-stone-500">· {ad.advertiserName}</span>
                  </div>
                  <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs text-stone-600 sm:grid-cols-2">
                    <div>위치: {placementLabel(ad.placement)}</div>
                    <div>우선순위 {ad.priority} · 순서 {ad.sortOrder}</div>
                    <div>시작: {formatKst(ad.startsAt)}</div>
                    <div>종료: {formatKst(ad.endsAt)}</div>
                    <div>누적 일별 순노출 {ad.impressions.toLocaleString()} · 일별 순클릭 {ad.clicks.toLocaleString()} · CTR {ctr(ad.impressions, ad.clicks)}</div>
                    <div>최근 7일 일별 순노출 {ad.impressions7d.toLocaleString()} · 일별 순클릭 {ad.clicks7d.toLocaleString()} · CTR {ctr(ad.impressions7d, ad.clicks7d)}</div>
                    <div className="sm:col-span-2 break-all">이동 URL: {ad.linkUrl}</div>
                  </dl>
                  <div className="mt-3 flex flex-wrap gap-2 text-sm">
                    <button type="button" onClick={() => { setForm(formFromAd(ad)); setError(""); setMessage(""); }} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">수정</button>
                    <button type="button" onClick={() => setPreviewId(previewId === ad.id ? null : ad.id)} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">{previewId === ad.id ? "미리보기 닫기" : "미리보기"}</button>
                    {ad.stoppedAt ? (
                      <button type="button" onClick={() => void setState(ad, "resume")} className="min-h-11 rounded-full border border-emerald-300 px-4 text-emerald-800">중단 해제</button>
                    ) : (
                      <button type="button" onClick={() => void setState(ad, "stop")} className="min-h-11 rounded-full border border-red-300 px-4 text-red-800">즉시 중단</button>
                    )}
                    {!ad.stoppedAt ? (
                      ad.isActive ? (
                        <button type="button" onClick={() => void setState(ad, "deactivate")} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">비활성화</button>
                      ) : (
                        <button type="button" onClick={() => void setState(ad, "activate")} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">활성화</button>
                      )
                    ) : null}
                    <button type="button" onClick={() => void openHistory(ad.id)} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">이력</button>
                    <button type="button" disabled={deletingId !== null} onClick={() => void deleteAd(ad)} className="min-h-11 rounded-full border border-red-300 px-4 text-red-800 disabled:opacity-50">{deletingId === ad.id ? "삭제 중…" : "삭제"}</button>
                  </div>
                  {previewId === ad.id ? (
                    <div className="mt-3 max-w-md rounded-xl border border-stone-200 bg-[#FBF8F1] p-1.5">
                      <p className="px-1 pb-1 text-[11px] text-stone-500">
                        <span className="mr-1 rounded bg-stone-200 px-1 py-px font-semibold text-stone-600">광고</span>
                        {ad.advertiserName}
                      </p>
                      <div className={AD_IMAGE_FRAME_CLASS}>
                        <AdImage path={ad.imagePath} alt={ad.title} className={adImageClass(ad.placement)} />
                      </div>
                    </div>
                  ) : null}
                  {historyFor === ad.id ? (
                    <ul className="mt-3 divide-y divide-stone-100 rounded-lg bg-stone-50 text-xs text-stone-700">
                      {history.length === 0 ? <li className="px-3 py-2">이력이 없습니다.</li> : null}
                      {history.map((item) => (
                        <li key={item.id} className="px-3 py-2">
                          {formatKst(item.createdAt)} · {AD_HISTORY_LABELS[item.action] ?? item.action} · {item.actorNickname ?? "관리자"} · {item.placement ? placementLabel(item.placement) : ""}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}

        <Link href="/admin" className="mt-8 inline-block text-sm font-semibold text-sky-700">
          ← 운영 대시보드
        </Link>
      </div>
    </main>
  );
}
