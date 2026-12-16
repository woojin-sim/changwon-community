"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import MessagesFrame from "@/components/MessagesFrame";
import MessageReportForm from "@/components/MessageReportForm";
import {
  DM_RPC,
  describeDmError,
  dmBoxHref,
  dmComposeHref,
  fetchDmNicknames,
  isDmMessage,
  parseDmId,
  type DmMessage,
} from "@/lib/directMessages";
import { createClient } from "@/lib/supabase/client";
import { useDmAccess } from "@/lib/useDmAccess";

type DetailState = {
  id: number;
  message: DmMessage | null;
  names: Record<string, string>;
  error: string;
  blocked: boolean | null;
};

function formatDate(date: string) {
  return new Date(date).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function MessageDetailPage() {
  const params = useParams();
  const rawId = typeof params.id === "string" ? params.id : "";
  const id = parseDmId(rawId);
  const supabase = useMemo(() => createClient(), []);
  const access = useDmAccess(supabase);
  const approved = access.status === "member" && access.approved;
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockMessage, setBlockMessage] = useState("");

  useEffect(() => {
    if (!approved || id === null) return;
    let cancelled = false;
    (async () => {
      try {
        // 열람 권한(발신자·수신자 본인)은 DB 가 auth.uid() 로 판단합니다. 남의 쪽지는 없는 쪽지와 같은 오류가 돌아옵니다.
        const { data, error } = await supabase.rpc(DM_RPC.get, { p_id: id });
        if (cancelled) return;
        if (error || !Array.isArray(data) || data.length !== 1 || !isDmMessage(data[0])) {
          setDetail({ id, message: null, names: {}, error: describeDmError(error), blocked: null });
          return;
        }
        const message = data[0];
        const peer = message.is_mine ? message.recipient_id : message.sender_id;
        // 읽음 처리는 부가 동작입니다. 수신자 본인만 바뀌며(DB 검증) 실패해도 쪽지 열람은 막지 않습니다.
        const markRead = message.is_mine
          ? Promise.resolve()
          : Promise.resolve(supabase.rpc(DM_RPC.markRead, { p_id: id })).then(
              () => undefined,
              () => undefined,
            );
        const [names, blocked] = await Promise.all([
          fetchDmNicknames(supabase, [message.sender_id, message.recipient_id]).catch(() => ({})),
          Promise.resolve(supabase.rpc(DM_RPC.isBlocked, { p_member_id: peer })).then(
            ({ data: flag, error: blockError }) => (blockError || typeof flag !== "boolean" ? null : flag),
            () => null,
          ),
          markRead,
        ]);
        if (!cancelled) setDetail({ id, message, names, error: "", blocked });
      } catch {
        if (!cancelled) setDetail({ id, message: null, names: {}, error: describeDmError(null), blocked: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, approved, id]);

  async function toggleBlock(peerId: string, blocked: boolean) {
    setBlockMessage("");
    setBlockBusy(true);
    try {
      const { error } = await supabase.rpc(blocked ? DM_RPC.unblock : DM_RPC.block, { p_member_id: peerId });
      if (error) {
        setBlockMessage(describeDmError(error));
        return;
      }
      setDetail((prev) => (prev ? { ...prev, blocked: !blocked } : prev));
      setBlockMessage(
        blocked
          ? "차단을 해제했습니다."
          : "차단했습니다. 이 회원과 서로 새 쪽지를 보낼 수 없으며(상대에게 차단 사실은 알려지지 않습니다), 기존 쪽지는 그대로 유지됩니다.",
      );
    } catch {
      setBlockMessage(describeDmError(null));
    } finally {
      setBlockBusy(false);
    }
  }

  const current = detail && detail.id === id ? detail : null;
  const message = current?.message ?? null;
  const peerId = message ? (message.is_mine ? message.recipient_id : message.sender_id) : "";
  const peerName = current?.names[peerId] ?? "회원";
  const myName = message ? (current?.names[message.is_mine ? message.sender_id : message.recipient_id] ?? "회원") : "";

  return (
    <MessagesFrame title="쪽지 보기" active={message ? (message.is_mine ? "sent" : "inbox") : null} access={access}>
      {id === null ? (
        <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">올바르지 않은 쪽지 주소입니다.</p>
      ) : current === null ? (
        <p role="status" className="py-12 text-center text-gray-400">불러오는 중입니다.</p>
      ) : current.error || !message ? (
        <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">{current.error}</p>
      ) : (
        <article className="mt-6 rounded-xl border border-gray-200 p-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-gray-500">보낸 사람</dt>
            <dd className="min-w-0 break-words font-semibold text-gray-900">
              <Link
                href={`/profile/${message.sender_id}`}
                className="inline-flex min-h-11 items-center hover:text-blue-600 hover:underline"
              >
                {message.is_mine ? myName : peerName}
              </Link>
            </dd>
            <dt className="text-gray-500">받는 사람</dt>
            <dd className="min-w-0 break-words font-semibold text-gray-900">
              <Link
                href={`/profile/${message.recipient_id}`}
                className="inline-flex min-h-11 items-center hover:text-blue-600 hover:underline"
              >
                {message.is_mine ? peerName : myName}
              </Link>
            </dd>
            <dt className="text-gray-500">보낸 시각</dt>
            <dd className="text-gray-700">{formatDate(message.created_at)}</dd>
          </dl>
          <p className="mt-5 whitespace-pre-wrap break-words border-t border-gray-100 pt-5 text-base text-gray-900">
            {message.body}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            {!message.is_mine && current.blocked !== true && (
              <Link
                href={dmComposeHref(message.sender_id)}
                className="inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-5 font-semibold text-white"
              >
                답장하기
              </Link>
            )}
            <Link
              href={dmBoxHref(message.is_mine ? "sent" : "inbox")}
              className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-5 font-medium text-gray-700 hover:bg-gray-50"
            >
              목록으로
            </Link>
          </div>

          <div className="mt-6 border-t border-gray-100 pt-5">
            <div className="flex flex-wrap gap-2">
              {current.blocked !== null && (
                <button
                  type="button"
                  onClick={() => toggleBlock(peerId, current.blocked === true)}
                  disabled={blockBusy}
                  className="inline-flex min-h-11 items-center rounded-xl border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  {blockBusy ? "처리 중..." : current.blocked ? "차단 해제" : "이 회원 차단"}
                </button>
              )}
            </div>
            {blockMessage && (
              <p role="status" className="mt-3 rounded-lg bg-gray-50 p-3 text-sm text-gray-700">{blockMessage}</p>
            )}
            {/* 신고는 수신자만 가능하다(DB 의 dm_report 가 다시 확인). 발신자에게는 신고 진입점을 보이지 않는다. */}
            {!message.is_mine && <MessageReportForm supabase={supabase} messageId={message.id} />}
          </div>
        </article>
      )}
    </MessagesFrame>
  );
}
