
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

type TestResult = {
  name: string;
  detail: string;
  passed: boolean;
};

export default function SecurityTestPage() {
  const [results, setResults] = useState<TestResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function runTests() {
      const supabase = createClient();

      try {
        const { data: auth, error: authError } =
          await supabase.auth.getUser();

        if (authError || !auth.user) {
          throw new Error("먼저 로그인해 주세요.");
        }

        const userId = auth.user.id;

        // 테스트 회원에게 실제로 소유한 기록이
        // 없는지 함께 확인한다.
        const ownRequests = await supabase
          .from("teacher_verification_requests")
          .select("id")
          .eq("user_id", userId);

        const ownDocuments = await supabase
          .from("teacher_documents")
          .select("id")
          .eq("user_id", userId);

        if (ownRequests.error || ownDocuments.error) {
          throw new Error("테스트 계정 사전 확인 실패");
        }

        if (
          (ownRequests.data?.length ?? 0) !== 0 ||
          (ownDocuments.data?.length ?? 0) !== 0
        ) {
          throw new Error(
            "이 테스트는 인증 신청과 서류 기록이 없는 " +
            "일반 테스트 계정으로 실행해야 합니다."
          );
        }

        const tests: TestResult[] = [];

        // 전체 서류 기록 조회 시험
        const documents = await supabase
          .from("teacher_documents")
          .select("id, user_id");

        tests.push({
          name: "다른 회원의 증빙서류 기록",
          passed:
            !documents.error &&
            (documents.data?.length ?? -1) === 0,
          detail: documents.error
            ? "조회 오류: " + documents.error.message
            : `조회된 기록: ${documents.data?.length ?? 0}건`,
        });

        // 전체 인증 신청 조회 시험
        const requests = await supabase
          .from("teacher_verification_requests")
          .select("id, user_id");

        tests.push({
          name: "다른 회원의 교사 인증 신청",
          passed:
            !requests.error &&
            (requests.data?.length ?? -1) === 0,
          detail: requests.error
            ? "조회 오류: " + requests.error.message
            : `조회된 신청: ${requests.data?.length ?? 0}건`,
        });

        // 관리자 역할 조회 시험
        const admins = await supabase
          .from("midhigh_admins")
          .select("user_id");

        tests.push({
          name: "관리자 계정 정보 노출",
          passed:
            !admins.error &&
            (admins.data?.length ?? -1) === 0,
          detail: admins.error
            ? "조회 오류: " + admins.error.message
            : `조회된 관리자: ${admins.data?.length ?? 0}명`,
        });

        // 공개 전 단계: 프로필은 본인만 조회 가능
        const profiles = await supabase
          .from("profiles")
          .select("id");

        const profileRows = profiles.data ?? [];

        tests.push({
          name: "다른 회원의 프로필 조회",
          passed:
            !profiles.error &&
            profileRows.every((p) => p.id === userId),
          detail: profiles.error
            ? "조회 오류: " + profiles.error.message
            : `조회된 프로필: ${profileRows.length}건`,
        });

        if (active) setResults(tests);
      } catch (e) {
        if (active) {
          setError(
            e instanceof Error ? e.message : "검사 실패"
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void runTests();

    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto max-w-2xl rounded-2xl bg-white p-8 shadow-sm">
        <Link href="/" className="text-blue-600">
          ← 미드하이 홈
        </Link>

        <h1 className="mt-7 text-2xl font-bold text-gray-900">
          MIDHIGH 보안 검증
        </h1>

        <p className="mt-3 text-sm leading-6 text-gray-500">
          일반 테스트 회원의 데이터 조회 권한을
          확인하는 개발 전용 화면입니다.
        </p>

        {loading && (
          <p className="mt-8 text-gray-500">
            보안 검사를 진행 중입니다...
          </p>
        )}

        {error && (
          <p role="alert" className="mt-6 text-red-600">
            {error}
          </p>
        )}

        <div className="mt-8 space-y-4">
          {results.map((test) => (
            <div
              key={test.name}
              className="rounded-xl border border-gray-200 p-5"
            >
              <p className="font-semibold text-gray-900">
                {test.name}
              </p>

              <p
                className={`mt-2 text-sm font-semibold ${
                  test.passed
                    ? "text-green-700"
                    : "text-red-600"
                }`}
              >
                {test.passed
                  ? "조회 차단 확인"
                  : "추가 점검 필요"}
              </p>

              <p className="mt-2 text-sm text-gray-500">
                {test.detail}
              </p>
            </div>
          ))}
        </div>

        {results.length > 0 && (
          <p className="mt-7 text-sm text-gray-500">
            이 결과는 데이터 조회 정책만 검사합니다.
            파일 다운로드 및 쓰기 권한 검사는 별도로
            진행해야 합니다.
          </p>
        )}
      </div>
    </main>
  );
}
