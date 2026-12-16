
"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

export default function StorageSecurityTest() {
  const [path, setPath] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState("");

  async function testDownload() {
    if (checking || !path.trim()) return;

    setChecking(true);
    setResult("");

    try {
      const supabase = createClient();

      const { data: auth, error: authError } =
        await supabase.auth.getUser();

      if (authError || !auth.user) {
        throw new Error("로그인이 필요합니다.");
      }

      const targetPath = path.trim();
      const fileOwnerId = targetPath.split("/")[0];

      // 반드시 다른 회원의 파일만 테스트
      if (fileOwnerId === auth.user.id) {
        throw new Error(
          "본인 파일입니다. 다른 회원 계정으로 로그인하세요."
        );
      }

      if (!fileOwnerId || targetPath.split("/").length !== 3) {
        throw new Error("올바른 Storage 경로를 입력하세요.");
      }

      // 실제 로그인한 회원 권한으로 다운로드 시도
      const { data, error } =
        await supabase.storage
          .from("teacher-documents")
          .download(targetPath);

      if (error) {
        setResult(
          "다운로드 실패\n오류: " + error.message +
          "\n\n접근 차단 또는 파일 조회 실패 여부를 확인해야 합니다."
        );
        return;
      }

      if (data) {
        setResult(
          "보안 점검 필요: 다른 회원의 파일 다운로드가 성공했습니다. " +
          "Storage SELECT 정책을 즉시 확인해야 합니다."
        );
      }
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
          Storage 접근 보안 시험
        </h1>

        <p className="mt-3 text-sm text-gray-600">
          일반 테스트 회원으로 다른 회원의
          가상 PDF 다운로드 차단 여부를 검사합니다.
        </p>

        <label className="mt-7 block text-sm font-semibold">
          다른 회원의 Storage 파일 경로
        </label>

        <textarea
          value={path}
          onChange={(e) => setPath(e.target.value)}
          rows={3}
          placeholder="회원UUID/신청UUID/파일UUID.pdf"
          className="mt-2 w-full rounded-xl border p-3 text-sm"
        />

        <button
          type="button"
          onClick={testDownload}
          disabled={checking || !path.trim()}
          className="mt-5 w-full rounded-xl bg-blue-600 p-4 font-semibold text-white disabled:opacity-50"
        >
          {checking ? "검사 중..." : "다운로드 차단 검사"}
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
