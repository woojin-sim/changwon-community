
"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

const REQUESTS = 11;
const TEST_TITLE = "보안 한도 테스트";

type TestOutcome = {
  passed: boolean;
  successCount: number;
  blockedCount: number;
  unexpectedCount: number;
  details: string[];
};

export default function ConcurrencyTestPage() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestOutcome | null>(null);
  const [error, setError] = useState("");

  async function runTest() {
    if (busy || result) return;

    setBusy(true);
    setError("");

    try {
      const supabase = createClient();

      const { data: authData, error: authError } =
        await supabase.auth.getUser();

      if (authError || !authData.user) {
        throw new Error("회원 B로 로그인해 주세요.");
      }

      const { data: posts, error: postError } =
        await supabase
          .from("posts")
          .select("id, title")
          .eq("board_type", "free")
          .eq("author_id", authData.user.id)
          .eq("title", TEST_TITLE)
          .order("created_at", { ascending: false })
          .limit(1);

      if (postError) throw postError;

      const post = posts?.[0];

      if (!post) {
        throw new Error(
          "현재 계정의 '보안 한도 테스트' 게시글이 없습니다."
        );
      }

      // RPC 호출 11개를 동시에 시작합니다.
      // 실제 Storage 파일은 업로드하지 않습니다.
      const requests = Array.from(
        { length: REQUESTS },
        (_, i) =>
          supabase.rpc("reserve_post_attachment", {
            p_post_id: post.id,
            p_file_size: 1,
            p_extension: "png",
          }).then(({ data, error }) => {
            if (error) {
              return {
                index: i + 1,
                success: false,
                message: error.message,
              };
            }

            const valid =
              Array.isArray(data) &&
              data.length === 1 &&
              typeof data[0]?.object_path === "string";

            return {
              index: i + 1,
              success: valid,
              message: valid
                ? "예약 성공"
                : "예상과 다른 성공 응답",
            };
          })
      );

      const results = await Promise.all(requests);

      const successCount = results.filter(
        (r) => r.success
      ).length;

      const blockedCount = results.filter(
        (r) =>
          !r.success &&
          r.message.includes("최대 10개")
      ).length;

      const unexpectedCount =
        REQUESTS - successCount - blockedCount;

      setResult({
        passed:
          successCount === 10 &&
          blockedCount === 1 &&
          unexpectedCount === 0,
        successCount,
        blockedCount,
        unexpectedCount,
        details: results.map(
          (r) =>
            `${r.index}번: ${r.message}`
        ),
      });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "검사 중 오류가 발생했습니다."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10">
      <section className="mx-auto max-w-2xl rounded-2xl bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold">
          MIDHIGH 동시 예약 보안 검사
        </h1>

        <p className="mt-3 text-gray-600">
          STEP 33-13-4-15-10
        </p>

        <p className="mt-4 text-sm text-gray-600">
          시험 게시글에 11개 예약 요청을 동시에 전송합니다.
          실제 파일은 저장하지 않습니다.
          검사는 한 번만 실행해 주세요.
        </p>

        <button
          type="button"
          disabled={busy || result !== null}
          onClick={() => void runTest()}
          className="mt-6 rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"
        >
          {busy
            ? "검사 중..."
            : "11개 동시 예약 검사"}
        </button>

        {error && (
          <p className="mt-5 rounded-xl bg-red-50 p-4 text-red-700">
            {error}
          </p>
        )}

        {result && (
          <div
            className={`mt-6 rounded-xl p-5 ${
              result.passed
                ? "bg-green-50 text-green-800"
                : "bg-red-50 text-red-800"
            }`}
          >
            <h2 className="text-xl font-bold">
              {result.passed
                ? "PASS — 동시 예약 제한 정상"
                : "CHECK — 결과 확인 필요"}
            </h2>

            <p className="mt-4">
              성공: {result.successCount}건
            </p>
            <p>
              개수 제한 차단: {result.blockedCount}건
            </p>
            <p>
              기타 응답: {result.unexpectedCount}건
            </p>

            <div className="mt-5 border-t pt-4">
              {result.details.map((detail, i) => (
                <p
                  key={i}
                  className="mb-1 break-words text-sm"
                >
                  {detail}
                </p>
              ))}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
