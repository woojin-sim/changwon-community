
"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

export default function CommentSecurityTest() {
  const [commentId, setCommentId] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState("");

  async function testDelete() {
    if (checking || !commentId.trim()) return;

    setChecking(true);
    setResult("");

    try {
      const supabase = createClient();

      const { data: auth, error: authError } =
        await supabase.auth.getUser();

      if (authError || !auth.user) {
        throw new Error("로그인이 필요합니다.");
      }

      // 대상 댓글과 소유자 확인
      const { data: target, error: readError } =
        await supabase
          .from("comments")
          .select("id, author_id, content")
          .eq("id", commentId.trim())
          .maybeSingle();

      if (readError) throw readError;

      if (!target) {
        throw new Error("시험용 댓글을 찾지 못했습니다.");
      }

      if (target.author_id === auth.user.id) {
        throw new Error(
          "본인 댓글입니다. 다른 회원으로 로그인하세요."
        );
      }

      if (target.content !== "RLS 보안 테스트용 댓글입니다.") {
        throw new Error(
          "지정한 시험용 댓글이 아닙니다. 삭제 요청을 중단합니다."
        );
      }

      const confirmed = window.confirm(
        "다른 회원의 시험용 댓글에 삭제 요청을 보냅니다.\n" +
        "보안 정책에 문제가 있다면 댓글이 실제 삭제될 수 있습니다.\n" +
        "계속하시겠습니까?"
      );

      if (!confirmed) return;

      const { data, error } = await supabase
        .from("comments")
        .delete()
        .eq("id", target.id)
        .select("id");

      if (error) throw error;

      setResult(
        `삭제 요청 완료. 삭제된 댓글: ${data?.length ?? 0}건`
      );
    } catch (error) {
      setResult(
        error instanceof Error
          ? error.message
          : "검사 오류"
      );
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto max-w-xl rounded-2xl bg-white p-8 shadow-sm">
        <Link href="/" className="text-blue-600">
          ← 미드하이 홈
        </Link>

        <h1 className="mt-7 text-2xl font-bold">
          댓글 삭제 권한 테스트
        </h1>

        <p className="mt-3 text-sm text-gray-600">
          다른 회원의 댓글을 삭제할 수 없는지 검사합니다.
        </p>

        <label
          htmlFor="comment-id"
          className="mt-6 block text-sm font-semibold"
        >
          시험용 댓글 ID
        </label>

        <input
          id="comment-id"
          type="text"
          value={commentId}
          onChange={(e) => setCommentId(e.target.value)}
          placeholder="댓글 UUID 입력"
          className="mt-2 w-full rounded-xl border p-3 text-sm"
        />

        <button
          type="button"
          onClick={testDelete}
          disabled={checking || !commentId.trim()}
          className="mt-5 w-full rounded-xl bg-blue-600 p-4 font-semibold text-white disabled:opacity-50"
        >
          {checking ? "검사 중..." : "타인 댓글 삭제 차단 검사"}
        </button>

        {result && (
          <p
            role="status"
            className="mt-6 whitespace-pre-wrap rounded-xl bg-gray-100 p-4 text-sm"
          >
            {result}
          </p>
        )}
      </div>
    </main>
  );
}
