"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import MessagesFrame from "@/components/MessagesFrame";
import {
  DM_BODY_MAX,
  DM_NICKNAME_MAX,
  DM_RPC,
  describeDmError,
  dmBoxHref,
  dmLength,
  isDmRecipient,
  isUuid,
  validateDmBody,
  validateDmNickname,
  type DmRecipient,
} from "@/lib/directMessages";
import { createClient } from "@/lib/supabase/client";
import { useDmAccess } from "@/lib/useDmAccess";
import { usePageParam } from "@/lib/usePageParam";

type Preset = { to: string; recipient: DmRecipient | null; error: string };

export default function MessageComposePage() {
  const supabase = useMemo(() => createClient(), []);
  const access = useDmAccess(supabase);
  const { search, ready } = usePageParam();
  const toParam = ready ? (new URLSearchParams(search).get("to") ?? "") : "";
  const approved = access.status === "member" && access.approved;

  const [preset, setPreset] = useState<Preset | null>(null);
  const [picked, setPicked] = useState<DmRecipient | null>(null);
  const [nickname, setNickname] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [sentNotice, setSentNotice] = useState(false);

  // 공개 프로필에서 넘어온 ?to= 값은 화면 표시용입니다. 수신자 유효성은 dm_send 가 DB 에서 다시 확인합니다.
  useEffect(() => {
    if (!approved || !toParam) return;
    let cancelled = false;
    (async () => {
      let next: Preset;
      if (!isUuid(toParam)) {
        next = { to: toParam, recipient: null, error: "올바르지 않은 수신자 주소입니다." };
      } else {
        try {
          const { data: auth } = await supabase.auth.getUser();
          if (auth.user?.id === toParam) {
            next = { to: toParam, recipient: null, error: "본인에게는 쪽지를 보낼 수 없습니다." };
          } else {
            const { data, error } = await supabase.rpc("get_public_profiles", { p_user_ids: [toParam] });
            const row = !error && Array.isArray(data) ? data[0] : null;
            next =
              row && row.id === toParam && typeof row.nickname === "string"
                ? {
                    to: toParam,
                    recipient: {
                      id: row.id,
                      nickname: row.nickname,
                      school_level: typeof row.school_level === "string" ? row.school_level : null,
                      subject: typeof row.subject === "string" ? row.subject : null,
                    },
                    error: "",
                  }
                : { to: toParam, recipient: null, error: "수신자를 찾을 수 없습니다. 닉네임으로 다시 찾아 주세요." };
          }
        } catch {
          next = { to: toParam, recipient: null, error: "수신자 정보를 불러오지 못했습니다. 닉네임으로 찾아 주세요." };
        }
      }
      if (!cancelled) setPreset(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, approved, toParam]);

  const presetResult = preset && preset.to === toParam ? preset : null;
  const recipient = picked ?? presetResult?.recipient ?? null;
  const bodyError = body ? validateDmBody(body) : "";

  async function findRecipient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = validateDmNickname(nickname);
    if (invalid || searching) {
      setSearchError(invalid);
      return;
    }
    setSearching(true);
    setSearchError("");
    setSentNotice(false);
    try {
      const { data, error } = await supabase.rpc(DM_RPC.findRecipient, { p_nickname: nickname.trim() });
      if (error) setSearchError(describeDmError(error));
      else if (Array.isArray(data) && data.length === 1 && isDmRecipient(data[0])) setPicked(data[0]);
      else setSearchError("해당 닉네임의 쪽지를 받을 수 있는 회원을 찾을 수 없습니다.");
    } catch {
      setSearchError(describeDmError(null));
    } finally {
      setSearching(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recipient || busy) return;
    const invalid = validateDmBody(body);
    if (invalid) {
      setErrorMessage(invalid);
      return;
    }
    setBusy(true);
    setErrorMessage("");
    setSentNotice(false);
    try {
      // 발신자는 DB 가 auth.uid() 로 정하므로 사용자 ID 는 보내지 않습니다.
      const { error } = await supabase.rpc(DM_RPC.send, { p_recipient_id: recipient.id, p_body: body });
      if (error) {
        setErrorMessage(describeDmError(error));
      } else {
        setBody("");
        setSentNotice(true);
      }
    } catch {
      setErrorMessage(describeDmError(null));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MessagesFrame title="쪽지 쓰기" active="new" access={access}>
      <div className="mt-6 rounded-xl border border-gray-200 p-4">
        <p className="text-sm font-medium text-gray-700">받는 사람</p>
        {recipient ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Link
              href={`/profile/${recipient.id}`}
              className="inline-flex min-h-11 items-center font-semibold text-gray-900 hover:text-blue-600 hover:underline"
            >
              {recipient.nickname}
            </Link>
            <span className="text-sm text-gray-500">쪽지 받는 회원</span>
            <button
              type="button"
              onClick={() => {
                setPicked(null);
                setPreset({ to: toParam, recipient: null, error: "" });
                setSentNotice(false);
              }}
              className="min-h-11 rounded-full border border-gray-200 px-4 text-sm text-gray-600 hover:bg-gray-50"
            >
              수신자 변경
            </button>
          </div>
        ) : (
          <form onSubmit={findRecipient} className="mt-2">
            <label htmlFor="dm-nickname" className="text-sm text-gray-600">닉네임으로 찾기</label>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                id="dm-nickname"
                type="text"
                value={nickname}
                maxLength={DM_NICKNAME_MAX}
                onChange={(event) => setNickname(event.target.value)}
                disabled={searching}
                placeholder="받는 사람의 닉네임"
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-gray-300 px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              />
              <button
                type="submit"
                disabled={searching || !nickname.trim()}
                className="min-h-11 rounded-xl bg-blue-600 px-5 font-semibold text-white disabled:opacity-50"
              >
                찾기
              </button>
            </div>
            {(searchError || presetResult?.error) && (
              <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                {searchError || presetResult?.error}
              </p>
            )}
          </form>
        )}
      </div>

      <form onSubmit={send} className="mt-4 rounded-xl border border-gray-200 p-4">
        <label htmlFor="dm-body" className="text-sm font-medium text-gray-700">내용</label>
        <textarea
          id="dm-body"
          value={body}
          rows={8}
          onChange={(event) => setBody(event.target.value)}
          disabled={busy || !recipient}
          placeholder={recipient ? "쪽지 내용을 입력해 주세요." : "먼저 받는 사람을 선택해 주세요."}
          className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span className={`text-xs ${bodyError ? "text-red-600" : "text-gray-500"}`}>
            {bodyError || `${dmLength(body.trim())} / ${DM_BODY_MAX}자`}
          </span>
          <button
            type="submit"
            disabled={busy || !recipient || !body.trim() || Boolean(bodyError)}
            className="min-h-11 rounded-xl bg-blue-600 px-5 font-semibold text-white disabled:opacity-50"
          >
            보내기
          </button>
        </div>
      </form>

      {sentNotice && (
        <p role="status" className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-700">
          쪽지를 보냈습니다.
          <Link href={dmBoxHref("sent")} className="ml-2 inline-flex min-h-11 items-center font-semibold underline">
            보낸 쪽지함 보기
          </Link>
        </p>
      )}
      {errorMessage && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{errorMessage}</p>
      )}
    </MessagesFrame>
  );
}
