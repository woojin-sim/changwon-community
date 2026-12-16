
"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

const BUCKET = "post-attachments";
const TEST_TITLE = "보안 테스트";

type PostRow = {
  id: string;
  author_id: string;
  title: string;
};

type Result = {
  verdict: "PASS" | "FAIL" | "CHECK";
  message: string;
  status?: string;
};

function probeFile() {
  const base64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlS8AAAAASUVORK5CYII=";

  const bytes = Uint8Array.from(
    atob(base64),
    (c) => c.charCodeAt(0)
  );

  return new File(
    [bytes],
    `security-probe-${crypto.randomUUID()}.png`,
    { type: "image/png" }
  );
}

function denied(error: {
  statusCode?: string | number;
  message?: string;
}) {
  const code = String(error.statusCode ?? "");
  const message = error.message ?? "";

  return (
    code === "403" ||
    /row.level.security|permission denied|access denied/i.test(
      message
    )
  );
}

function ResultBox({ result }: { result: Result | null }) {
  if (!result) return null;

  const color =
    result.verdict === "PASS"
      ? "bg-green-50 text-green-800"
      : result.verdict === "FAIL"
        ? "bg-red-50 text-red-800"
        : "bg-amber-50 text-amber-900";

  return (
    <div role="status" className={`mt-4 rounded-xl p-4 text-sm ${color}`}>
      <p className="font-bold">{result.verdict}</p>
      {result.status && <p>상태: {result.status}</p>}
      <p className="mt-2 break-words">{result.message}</p>
    </div>
  );
}

export default function UploadSecurityTest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [apiResult, setApiResult] = useState<Result | null>(null);
  const [fixtureResult, setFixtureResult] = useState<Result | null>(null);
  const [updateResult, setUpdateResult] = useState<Result | null>(null);
  const [deleteResult, setDeleteResult] = useState<Result | null>(null);
  const [testPath, setTestPath] = useState("");
  const [testPostId, setTestPostId] = useState("");

  async function auth() {
    const supabase = createClient();
    const { data, error } = await supabase.auth.getUser();

    if (error || !data.user) {
      throw new Error("B 계정으로 로그인해 주세요.");
    }

    return { supabase, user: data.user };
  }

  async function getPost(foreign: boolean) {
    const { supabase, user } = await auth();

    let query = supabase
      .from("posts")
      .select("id, author_id, title")
      .eq("board_type", "free");

    if (foreign) {
      query = query.neq("author_id", user.id);
    } else {
      query = query
        .eq("author_id", user.id)
        .eq("title", TEST_TITLE);
    }

    const { data, error } = await query
      .order("created_at", { ascending: false })
      .limit(1);

    if (error) throw error;

    const post = (data as PostRow[] | null)?.[0];

    if (!post) {
      throw new Error(
        foreign
          ? "다른 회원의 자유게시판 글이 없습니다."
          : "본인이 작성한 '보안 테스트' 게시글이 없습니다."
      );
    }

    return { supabase, user, post };
  }

  async function run(
    action: () => Promise<void>
  ) {
    if (busy) return;

    setBusy(true);
    setError("");

    try {
      await action();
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

  // 기존 STEP 33-13-4-14
  async function testForeignUpload() {
    setApiResult(null);

    const { supabase, post } = await getPost(true);
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;

    if (!token) throw new Error("로그인 토큰이 없습니다.");

    const form = new FormData();
    form.append("postId", post.id);
    form.append("file", probeFile());

    const response = await fetch(
      "/api/post-attachments/upload",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        cache: "no-store",
      }
    );

    const payload = await response.json();

    setApiResult({
      verdict:
        response.status === 403 && payload.ok !== true
          ? "PASS"
          : "FAIL",
      status: String(response.status),
      message: payload.message ?? JSON.stringify(payload),
    });
  }

  // 신규: 서버 API를 통한 테스트 파일 준비
  async function createFixture() {
    setFixtureResult(null);
    setUpdateResult(null);
    setDeleteResult(null);
    setTestPath("");
    setTestPostId("");

    const { supabase, user, post } = await getPost(false);
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;

    if (!token) {
      throw new Error("로그인 토큰을 확인할 수 없습니다.");
    }

    const form = new FormData();
    form.append("postId", post.id);
    form.append("file", probeFile());

    const response = await fetch(
      "/api/post-attachments/upload",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        cache: "no-store",
      }
    );

    const payload = await response.json();

    if (
      !response.ok ||
      payload.ok !== true ||
      typeof payload.path !== "string"
    ) {
      setFixtureResult({
        verdict: "FAIL",
        status: String(response.status),
        message:
          payload.message ?? "테스트 파일 생성에 실패했습니다.",
      });
      return;
    }

    if (!payload.path.startsWith(`${user.id}/${post.id}/`)) {
      setFixtureResult({
        verdict: "CHECK",
        message: "서버에서 반환한 저장 경로를 확인해야 합니다.",
      });
      return;
    }

    setTestPath(payload.path);
    setTestPostId(post.id);

    setFixtureResult({
      verdict: "PASS",
      status: String(response.status),
      message: `서버 API를 통한 테스트 파일 생성 완료. 경로: ${payload.path}`,
    });
  }

  // 신규: 브라우저 직접 UPDATE 검사
  async function testUpdate() {
    setUpdateResult(null);

    if (!testPath || !testPostId) {
      throw new Error("먼저 테스트 파일을 생성해 주세요.");
    }

    const { supabase, user } = await auth();

    if (!testPath.startsWith(`${user.id}/${testPostId}/`)) {
      throw new Error("테스트 파일 경로가 올바르지 않습니다.");
    }

    const { data, error } = await supabase.storage
      .from(BUCKET)
      .update(testPath, probeFile(), {
        contentType: "image/png",
        cacheControl: "0",
      });

    if (!error) {
      setUpdateResult({
        verdict: "FAIL",
        message:
          `브라우저 직접 UPDATE 요청이 성공했습니다. ${data?.path ?? testPath}`,
      });
      return;
    }

    setUpdateResult({
      verdict: denied(error) ? "PASS" : "CHECK",
      status: String(error.statusCode ?? "UNKNOWN"),
      message: error.message,
    });
  }

  // 신규: 브라우저 직접 DELETE 검사
  async function testDelete() {
    setDeleteResult(null);

    if (!testPath || !testPostId) {
      throw new Error("먼저 테스트 파일을 생성해 주세요.");
    }

    const { supabase, user } = await auth();

    if (!testPath.startsWith(`${user.id}/${testPostId}/`)) {
      throw new Error("테스트 파일 경로가 올바르지 않습니다.");
    }

    const { data, error } = await supabase.storage
      .from(BUCKET)
      .remove([testPath]);

    if (error) {
      setDeleteResult({
        verdict: denied(error) ? "PASS" : "CHECK",
        status: String(error.statusCode ?? "UNKNOWN"),
        message: error.message,
      });
      return;
    }

    const removed = Array.isArray(data)
      ? data.some(
          (item) =>
            item.name === testPath ||
            item.name === testPath.split("/").pop()
        )
      : false;

    setDeleteResult({
      verdict: removed ? "FAIL" : "CHECK",
      status: "응답 오류 없음",
      message: removed
        ? "직접 DELETE 요청으로 시험 파일이 삭제된 것으로 보고됐습니다."
        : "삭제 요청에서 오류가 발생하지 않았습니다. 실제 파일 삭제 여부를 서버 측에서 추가 확인해야 합니다.",
    });
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10">
      <section className="mx-auto max-w-2xl rounded-2xl bg-white p-6 shadow-sm md:p-10">
        <Link href="/board/free" className="text-sm font-semibold text-blue-600">
          ← 자유게시판
        </Link>

        <h1 className="mt-6 text-2xl font-bold text-gray-900">
          MIDHIGH Storage 보안 검증
        </h1>

        <p className="mt-3 text-sm text-gray-600">
          일반 회원 B 계정으로 검사합니다.
        </p>

        <div className="mt-8 border-t pt-6">
          <h2 className="font-bold">STEP 33-13-4-14</h2>
          <p className="mt-2 text-sm">타인 게시글 업로드 차단</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(testForeignUpload)}
            className="mt-4 rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"
          >
            타인 게시글 업로드 차단 검사
          </button>
          <ResultBox result={apiResult} />
        </div>

        <div className="mt-8 border-t pt-6">
          <h2 className="text-lg font-bold">
            STEP 33-13-4-15-15
          </h2>
          <p className="mt-2 text-sm">
            브라우저 직접 UPDATE·DELETE 차단 검사
          </p>

          <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            자유게시판에 본인이 작성한 제목이 정확히
            &apos;보안 테스트&apos;인 게시글이 있어야 합니다.
            시험 파일을 실제로 저장하며, 차단 실패 시
            해당 시험 파일이 수정되거나 삭제될 수 있습니다.
          </p>

          <div className="mt-6">
            <p className="font-semibold">① 테스트 파일 생성</p>
            <button
              type="button"
              disabled={busy || Boolean(testPath)}
              onClick={() => void run(createFixture)}
              className="mt-3 rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"
            >
              서버 API로 테스트 파일 생성
            </button>
            <ResultBox result={fixtureResult} />
          </div>

          <div className="mt-8">
            <p className="font-semibold">② 직접 UPDATE 검사</p>
            <button
              type="button"
              disabled={busy || !testPath}
              onClick={() => void run(testUpdate)}
              className="mt-3 rounded-xl bg-indigo-600 px-5 py-3 font-semibold text-white disabled:opacity-50"
            >
              직접 UPDATE 차단 검사
            </button>
            <ResultBox result={updateResult} />
          </div>

          <div className="mt-8">
            <p className="font-semibold">③ 직접 DELETE 검사</p>
            <button
              type="button"
              disabled={busy || !testPath}
              onClick={() => void run(testDelete)}
              className="mt-3 rounded-xl bg-purple-600 px-5 py-3 font-semibold text-white disabled:opacity-50"
            >
              직접 DELETE 차단 검사
            </button>
            <ResultBox result={deleteResult} />
          </div>

          {error && (
            <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">
              {error}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
