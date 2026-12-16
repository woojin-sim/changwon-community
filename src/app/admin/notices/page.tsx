"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import AdminNav from "@/components/AdminNav";
import { formatKst, isoToKstInput, kstInputToIso } from "@/lib/ads";
import {
  NOTICE_GLOBAL_LIMIT,
  NOTICE_PAGE_SIZE,
  NOTICE_PIN_LIMIT,
  NOTICE_RPC,
  NOTICE_STATE_LABELS,
  NOTICE_TITLE_MAX,
  NOTICE_TITLE_MIN,
  describeNoticeError,
  parseAdminNoticeDetail,
  parseAdminNoticeList,
  type AdminNoticeList,
} from "@/lib/notices";
import { plainTextToRichDoc, sanitizeRichDoc, type RichDoc } from "@/lib/richContent";
import { clearRichDraft } from "@/lib/richDraft";
import { createClient } from "@/lib/supabase/client";
import { useAdminGate } from "@/lib/useAdminGate";

const RichTextEditor = dynamic(() => import("@/components/RichTextEditor"), {
  ssr: false,
  loading: () => <div className="min-h-56 rounded-md border border-stone-300 bg-stone-50" aria-busy="true" />,
});

const STATE_TONE: Record<string, string> = {
  live: "bg-emerald-100 text-emerald-800",
  scheduled: "bg-sky-100 text-sky-800",
  draft: "bg-stone-200 text-stone-700",
  expired: "bg-amber-100 text-amber-800",
};

type NoticeType = "normal" | "pinned" | "global";

type Form = {
  id: number | null;
  title: string;
  initialDoc: RichDoc;
  doc: RichDoc | null;
  noticeType: NoticeType;
  globalOrder: string;
  visibleFrom: string;
  visibleUntil: string;
  editorKey: number;
};

function newForm(key: number): Form {
  return { id: null, title: "", initialDoc: plainTextToRichDoc(""), doc: null, noticeType: "normal", globalOrder: "1", visibleFrom: "", visibleUntil: "", editorKey: key };
}

// 공지 작성·게시. 기존 에디터를 재사용하되 이미지·동영상은 끄고, 게시 여부·기간·고정 한도·권한은 DB RPC 가 검사한다.
export default function AdminNoticesPage() {
  const gate = useAdminGate();
  const supabase = useMemo(() => createClient(), []);
  const [list, setList] = useState<AdminNoticeList | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [counter, setCounter] = useState(0);

  const load = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc(NOTICE_RPC.adminList, { p_page: page });
    const parsed = rpcError ? null : parseAdminNoticeList(data);
    if (!parsed) {
      setError(rpcError ? describeNoticeError(rpcError) : "공지 목록 형식을 확인할 수 없습니다.");
      return;
    }
    setError("");
    setList(parsed);
  }, [supabase, page]);

  useEffect(() => {
    if (gate.status !== "ok") return;
    void Promise.resolve().then(load);
  }, [gate.status, load]);

  async function edit(id: number) {
    setError("");
    setMessage("");
    const { data, error: rpcError } = await supabase.rpc(NOTICE_RPC.adminGet, { p_id: id });
    const parsed = rpcError ? null : parseAdminNoticeDetail(data);
    if (!parsed) {
      setError(rpcError ? describeNoticeError(rpcError) : "공지 형식을 확인할 수 없습니다.");
      return;
    }
    const doc = sanitizeRichDoc(parsed.contentRich) ?? plainTextToRichDoc("");
    setCounter((value) => value + 1);
    setForm({
      id: parsed.id,
      title: parsed.title,
      initialDoc: doc,
      doc,
      noticeType: parsed.isGlobal ? "global" : parsed.isPinned ? "pinned" : "normal",
      globalOrder: String(parsed.globalOrder),
      visibleFrom: parsed.visibleFrom ? isoToKstInput(parsed.visibleFrom) : "",
      visibleUntil: parsed.visibleUntil ? isoToKstInput(parsed.visibleUntil) : "",
      editorKey: counter + 1,
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || saving) return;
    const title = form.title.trim();
    if (title.length < NOTICE_TITLE_MIN || title.length > NOTICE_TITLE_MAX) {
      setError(`제목은 ${NOTICE_TITLE_MIN}~${NOTICE_TITLE_MAX}자로 입력해 주세요.`);
      return;
    }
    if (!form.doc) {
      setError("본문을 입력해 주세요.");
      return;
    }
    const from = form.visibleFrom ? kstInputToIso(form.visibleFrom) : null;
    const until = form.visibleUntil ? kstInputToIso(form.visibleUntil) : null;
    if ((form.visibleFrom && !from) || (form.visibleUntil && !until)) {
      setError("게시 기간을 한국 시간으로 올바르게 입력해 주세요.");
      return;
    }
    const order = Number(form.globalOrder);
    if (form.noticeType === "global" && (!Number.isInteger(order) || order < 1 || order > 9)) {
      setError("전체 공지 표시 순서는 1~9 사이 정수로 입력해 주세요.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(NOTICE_RPC.adminSave, {
      p_id: form.id,
      p_title: title,
      p_content_rich: form.doc,
      p_is_pinned: form.noticeType === "pinned",
      p_visible_from: from,
      p_visible_until: until,
      p_is_global: form.noticeType === "global",
      p_global_order: form.noticeType === "global" ? order : null,
    });
    setSaving(false);
    if (rpcError) {
      setError(describeNoticeError(rpcError));
      return;
    }
    clearRichDraft(`notice:${form.id ?? "new"}`);
    setMessage("저장했습니다. 게시하려면 목록에서 '게시'를 눌러 주세요.");
    setForm(null);
    await load();
  }

  async function setPublished(id: number, published: boolean) {
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(NOTICE_RPC.adminSetPublished, { p_id: id, p_published: published });
    if (rpcError) {
      setError(describeNoticeError(rpcError));
      return;
    }
    setMessage(published ? "공지를 게시했습니다." : "공지를 비게시로 전환했습니다.");
    await load();
  }

  async function releaseGlobal(id: number) {
    if (!window.confirm("전체 공지를 해제합니다. 일반 공지로 바뀌어 모든 게시판 목록 상단에서는 사라지고 공지사항 게시판에는 남습니다. 계속할까요?")) return;
    setError("");
    setMessage("");
    const { error: rpcError } = await supabase.rpc(NOTICE_RPC.adminSetGlobal, { p_id: id, p_is_global: false, p_order: null });
    if (rpcError) {
      setError(describeNoticeError(rpcError));
      return;
    }
    setMessage("전체 공지를 해제했습니다. 게시판 목록에는 최대 약 1분 안에 반영됩니다.");
    await load();
  }

  const pages = list ? Math.max(1, Math.ceil(list.total / NOTICE_PAGE_SIZE)) : 1;
  const inputClass = "mt-1 min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm";

  return (
    <main className="min-h-screen bg-[#FBF8F1] px-4 py-10">
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow-sm sm:p-8">
        <AdminNav />
        <h1 className="text-2xl font-bold text-stone-900">공지사항 관리</h1>
        <p className="mt-2 text-sm text-stone-600">
          공지는 승인된 회원에게만 보이며 이미지·동영상은 넣을 수 없습니다. 상단 고정은 최대 {NOTICE_PIN_LIMIT}개, 전체 공지(모든 일반 게시판 목록 상단)는 게시 중·예정 최대 {NOTICE_GLOBAL_LIMIT}개이며 중요 공지와 동시에 지정할 수 없습니다. 게시 기간은 한국 시간(KST) 기준입니다. 비게시로 바꿔도 내용은 삭제되지 않습니다.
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

            {form ? (
              <form onSubmit={save} className="mt-6 space-y-3 rounded-xl border border-stone-200 p-4" aria-label="공지 작성·수정">
                <h2 className="text-base font-bold text-stone-900">{form.id === null ? "새 공지 작성" : `공지 #${form.id} 수정`}</h2>
                <label className="block text-sm font-medium text-stone-800">
                  제목
                  <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={NOTICE_TITLE_MAX} className={inputClass} />
                </label>
                <RichTextEditor
                  key={form.editorKey}
                  id="notice-content"
                  label="내용"
                  initialDoc={form.initialDoc}
                  draftKey={`notice:${form.id ?? "new"}`}
                  disabled={saving}
                  allowImages={false}
                  allowVideo={false}
                  onChange={(doc) => setForm((current) => (current ? { ...current, doc } : current))}
                />
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-stone-800">공지 유형</legend>
                  {(
                    [
                      ["normal", "일반 공지 — 공지사항 게시판에만 표시"],
                      ["pinned", `중요 공지 — 공지사항 게시판 상단 고정 (최대 ${NOTICE_PIN_LIMIT}개)`],
                      ["global", `전체 공지 — 모든 일반 게시판 목록 최상단 (게시 중·예정 최대 ${NOTICE_GLOBAL_LIMIT}개)`],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="flex min-h-11 items-center gap-2 text-sm text-stone-800">
                      <input type="radio" name="notice-type" checked={form.noticeType === value} onChange={() => setForm({ ...form, noticeType: value })} className="size-4" />
                      {label}
                    </label>
                  ))}
                  {form.noticeType === "global" ? (
                    <label className="block text-sm font-medium text-stone-800">
                      전체 공지 표시 순서 (1~9, 작을수록 위)
                      <input type="number" min={1} max={9} value={form.globalOrder} onChange={(e) => setForm({ ...form, globalOrder: e.target.value })} className={`${inputClass} sm:w-32`} />
                    </label>
                  ) : null}
                </fieldset>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm font-medium text-stone-800">
                    게시 시작 (KST, 비우면 게시 즉시)
                    <input type="datetime-local" value={form.visibleFrom} onChange={(e) => setForm({ ...form, visibleFrom: e.target.value })} className={inputClass} />
                  </label>
                  <label className="block text-sm font-medium text-stone-800">
                    게시 종료 (KST, 비우면 계속 게시)
                    <input type="datetime-local" value={form.visibleUntil} onChange={(e) => setForm({ ...form, visibleUntil: e.target.value })} className={inputClass} />
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={saving} className="min-h-11 rounded-full bg-sky-700 px-5 text-sm font-semibold text-white disabled:opacity-50">
                    {saving ? "저장 중..." : "저장"}
                  </button>
                  <button type="button" onClick={() => setForm(null)} className="min-h-11 rounded-full border border-stone-300 px-5 text-sm text-stone-700">
                    취소
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setCounter((value) => value + 1);
                    setForm(newForm(counter + 1));
                    setError("");
                    setMessage("");
                  }}
                  className="min-h-11 rounded-full bg-sky-700 px-4 text-sm font-semibold text-white"
                >
                  새 공지 작성
                </button>
              </div>
            )}

            <h2 className="mt-6 text-lg font-bold text-stone-900">공지 목록</h2>
            {!list ? <p className="mt-3 text-sm text-stone-500">불러오는 중...</p> : null}
            {list && list.items.length === 0 ? <p className="mt-3 text-sm text-stone-500">등록된 공지가 없습니다.</p> : null}
            <ul className="mt-3 space-y-3">
              {list?.items.map((item) => (
                <li key={item.id} className="rounded-xl border border-stone-200 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE_TONE[item.state] ?? "bg-stone-200 text-stone-700"}`}>{NOTICE_STATE_LABELS[item.state] ?? item.state}</span>
                    {item.isPinned ? <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">상단 고정</span> : null}
                    {item.isGlobal ? <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800">전체 공지 {item.globalOrder}</span> : null}
                    <span className="text-sm font-bold text-stone-900">{item.title}</span>
                  </div>
                  <p className="mt-1 text-xs text-stone-500">
                    게시 {item.visibleFrom ? formatKst(item.visibleFrom) : "즉시"} ~ {item.visibleUntil ? formatKst(item.visibleUntil) : "계속"} · 수정 {formatKst(item.updatedAt)}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2 text-sm">
                    <button type="button" onClick={() => void edit(item.id)} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">
                      수정
                    </button>
                    {item.isPublished ? (
                      <button type="button" onClick={() => void setPublished(item.id, false)} className="min-h-11 rounded-full border border-stone-300 px-4 text-stone-700">
                        비게시
                      </button>
                    ) : (
                      <button type="button" onClick={() => void setPublished(item.id, true)} className="min-h-11 rounded-full border border-emerald-300 px-4 text-emerald-800">
                        게시
                      </button>
                    )}
                    {item.isGlobal ? (
                      <button type="button" onClick={() => void releaseGlobal(item.id)} className="min-h-11 rounded-full border border-sky-300 px-4 text-sky-800">
                        전체 공지 해제
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            {list && pages > 1 ? (
              <div className="mt-4 flex items-center justify-center gap-3 text-sm">
                <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="min-h-11 rounded-full border border-stone-300 px-4 disabled:opacity-40">
                  이전
                </button>
                <span>
                  {page} / {pages}
                </span>
                <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="min-h-11 rounded-full border border-stone-300 px-4 disabled:opacity-40">
                  다음
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        <Link href="/admin" className="mt-8 inline-block text-sm font-semibold text-sky-700">
          ← 운영 대시보드
        </Link>
      </div>
    </main>
  );
}
