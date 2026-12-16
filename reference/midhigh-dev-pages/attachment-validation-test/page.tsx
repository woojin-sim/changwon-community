"use client";

 

import { useState } from "react";

import Link from "next/link";

import { createClient } from "@/lib/supabase/client";

 

type TestRow = {

  name: string;

  expected: string;

  actual: string;

  passed: boolean | null;

};

 

type PostRow = { id: string; title: string; author_id: string };

 

const API = "/api/post-attachments/validate";

const MIB = 1024 * 1024;

 

export default function AttachmentValidationTestPage() {

  const [busy, setBusy] = useState(false);

  const [status, setStatus] = useState("");

  const [rows, setRows] = useState<TestRow[]>([]);

 

  async function run() {

    if (busy) return;

    setBusy(true);

    setRows([]);

    setStatus("계정과 시험 게시글을 확인하고 있습니다...");

 

    try {

      const supabase = createClient();

      const { data: userData, error: userError } = await supabase.auth.getUser();

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();

      const user = userData.user;

      const token = sessionData.session?.access_token;

      if (userError || sessionError || !user || !token) {

        throw new Error("로그인 세션이 없습니다. /auth에서 다시 로그인해 주세요.");

      }

 

      const { data: postData, error: postError } = await supabase

        .from("posts")

        .select("id, title, author_id")

        .eq("board_type", "free")

        .order("created_at", { ascending: false })

        .limit(100);

      if (postError) throw postError;

 

      const posts = (postData ?? []) as PostRow[];

      const own = posts.find((post) => post.author_id === user.id);

      const other = posts.find((post) => post.author_id !== user.id);

      if (!own) {

        throw new Error("본인이 작성한 자유게시판 게시글이 없습니다. 시험용 글 1개를 작성해 주세요.");

      }

      setStatus(`로그인 확인 완료. 본인 게시글: ${own.title} (실제 업로드는 하지 않습니다)`);

 

      async function requestValidation(

        postId: string,

        files: { name: string; size: number }[],

        useToken = true,

      ): Promise<{ statusCode: number; ok: boolean; message: string }> {

        const response = await fetch(API, {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            ...(useToken ? { Authorization: `Bearer ${token}` } : {}),

          },

          body: JSON.stringify({ postId, files }),

          cache: "no-store",

        });

        const payload: unknown = await response.json();

        const body = payload && typeof payload === "object"

          ? payload as Record<string, unknown>

          : {};

        return {

          statusCode: response.status,

          ok: body.ok === true,

          message: typeof body.message === "string" ? body.message : JSON.stringify(body),

        };

      }

 

      const results: TestRow[] = [];

      async function check(

        name: string,

        postId: string,

        files: { name: string; size: number }[],

        expectedCode: number,

        useToken = true,

      ) {

        try {

          const response = await requestValidation(postId, files, useToken);

          const passed = response.statusCode === expectedCode &&

            response.ok === (expectedCode === 200);

          results.push({

            name,

            expected: `${expectedCode}`,

            actual: `${response.statusCode} / ${response.message}`,

            passed,

          });

        } catch (err) {

          results.push({

            name,

            expected: `${expectedCode}`,

            actual: err instanceof Error ? err.message : "요청 실패",

            passed: false,

          });

        }

        setRows([...results]);

      }

 

      await check("본인 게시글에 정상 파일 1개", own.id, [

        { name: "sample.pdf", size: 1024 },

      ], 200);

      await check("선택 파일이 11개이면 거부", own.id,

        Array.from({ length: 11 }, (_, i) => ({ name: `test-${i}.pdf`, size: 1024 })),

        400);

      await check("파일 하나가 20MiB를 초과하면 거부", own.id, [

        { name: "large.pdf", size: 21 * MIB },

      ], 400);

      await check("6개 파일 합계가 100MiB를 넘으면 거부", own.id,

        Array.from({ length: 6 }, (_, i) => ({ name: `large-${i}.pdf`, size: 18 * MIB })),

        400);

      await check("로그인 토큰 없이 요청하면 거부", own.id, [

        { name: "sample.pdf", size: 1024 },

      ], 401, false);

 

      if (other) {

        await check("타인 게시글에 첨부하려 하면 거부", other.id, [

          { name: "sample.pdf", size: 1024 },

        ], 403);

      } else {

        results.push({

          name: "타인 게시글 권한 검사",

          expected: "403",

          actual: "다른 회원의 글이 현재 조회되지 않아 검사를 생략함",

          passed: null,

        });

        setRows([...results]);

      }

      setStatus("검사가 끝났습니다. 아래 결과를 확인해 주세요. 실제 파일 업로드·삭제는 하지 않았습니다.");

    } catch (error) {

      setStatus(error instanceof Error ? error.message : "검사 중 오류가 발생했습니다.");

    } finally {

      setBusy(false);

    }

  }

 

  return (

    <main className="min-h-screen bg-gray-50 px-4 py-10">

      <section className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-sm md:p-10">

        <Link href="/board/free" className="text-sm font-semibold text-blue-600">

          ← 자유게시판

        </Link>

        <h1 className="mt-6 text-2xl font-bold text-gray-900">

          STEP 33-13-3 서버 첨부파일 검증 시험

        </h1>

        <p className="mt-3 text-sm leading-7 text-gray-600">

          본인 게시글과 타인 게시글을 이용해 인증·소유권·개수·용량 제한을 확인합니다.

          이 페이지는 가상의 파일 이름과 크기만 서버에 전달하며,

          실제 파일은 업로드하거나 삭제하지 않습니다.

        </p>

        <button

          type="button"

          onClick={() => void run()}

          disabled={busy}

          className="mt-6 rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"

        >

          {busy ? "검사 중..." : "회원 계정으로 6가지 검사 실행"}

        </button>

        {status && (

          <p className="mt-5 rounded-xl bg-gray-100 p-4 text-sm text-gray-800" role="status">

            {status}

          </p>

        )}

        <div className="mt-6 space-y-3">

          {rows.map((row) => (

            <div key={row.name} className="rounded-xl border border-gray-200 p-4">

              <div className="flex flex-wrap items-center justify-between gap-2">

                <h2 className="font-semibold text-gray-900">{row.name}</h2>

                <span className={row.passed === true ? "text-green-700" : row.passed === false ? "text-red-600" : "text-gray-500"}>

                  {row.passed === true ? "통과" : row.passed === false ? "확인 필요" : "미실행"}

                </span>

              </div>

              <p className="mt-2 text-sm text-gray-600">예상 HTTP 상태: {row.expected}</p>

              <p className="mt-1 break-all text-sm text-gray-600">실제 결과: {row.actual}</p>

            </div>

          ))}

        </div>

      </section>

    </main>

  );

}