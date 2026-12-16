"use client";

 

import { useEffect, useState, type FormEvent } from "react";

import Link from "next/link";

import { createClient } from "@/lib/supabase/client";

 

type Post = { id: string; title: string; author_id: string };

type UploadResult = {

  ok?: boolean;

  message?: string;

  path?: string;

  originalName?: string;

  size?: number;

};

 

export default function PostAttachmentUploadTest() {

  const [posts, setPosts] = useState<Post[]>([]);

  const [postId, setPostId] = useState("");

  const [file, setFile] = useState<File | null>(null);

  const [loading, setLoading] = useState(true);

  const [busy, setBusy] = useState(false);

  const [message, setMessage] = useState("");

  const [success, setSuccess] = useState(false);

  const [savedPath, setSavedPath] = useState("");

 

  useEffect(() => {

    let mounted = true;

    async function load() {

      try {

        const supabase = createClient();

        const { data: userData, error: userError } = await supabase.auth.getUser();

        if (userError || !userData.user) throw new Error("먼저 회원 A로 로그인해 주세요.");

        const { data, error } = await supabase

          .from("posts")

          .select("id, title, author_id")

          .eq("board_type", "free")

          .eq("author_id", userData.user.id)

          .order("created_at", { ascending: false })

          .limit(100);

        if (error) throw error;

        if (!mounted) return;

        const ownPosts: Post[] = data ?? [];

        setPosts(ownPosts);

        const testPost = ownPosts.find((p) => p.title === "STEP33_RLS_삭제시험용");

        setPostId(testPost?.id ?? ownPosts[0]?.id ?? "");

        if (!ownPosts.length) setMessage("본인 게시글이 없습니다. 자유게시판에 시험용 글을 작성해 주세요.");

      } catch (error) {

        if (mounted) setMessage(error instanceof Error ? error.message : "게시글 조회 실패");

      } finally {

        if (mounted) setLoading(false);

      }

    }

    void load();

    return () => { mounted = false; };

  }, []);

 

  async function upload(e: FormEvent<HTMLFormElement>) {

    e.preventDefault();

    if (busy || !file || !postId) return;

    if (file.size < 1 || file.size > 20 * 1024 * 1024) {

      setSuccess(false);

      setMessage("파일 크기는 1바이트 이상, 20MiB 이하여야 합니다.");

      return;

    }

    const allowed = /\.(jpg|jpeg|png|webp|pdf|hwp|hwpx|docx|pptx|xlsx|zip)$/i;

    if (!allowed.test(file.name)) {

      setSuccess(false);

      setMessage("지원하지 않는 파일 확장자입니다.");

      return;

    }

    setBusy(true);

    setMessage("서버 API를 통해 파일을 업로드하고 있습니다...");

    setSuccess(false);

    setSavedPath("");

    try {

      const supabase = createClient();

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();

      const token = sessionData.session?.access_token;

      if (sessionError || !token) throw new Error("로그인 세션이 없습니다. /auth에서 로그인해 주세요.");

      const body = new FormData();

      body.set("postId", postId);

      body.set("file", file);

      const response = await fetch("/api/post-attachments/upload", {

        method: "POST",

        headers: { Authorization: `Bearer ${token}` },

        body,

        cache: "no-store",

      });

      const result = (await response.json()) as UploadResult;

      if (!response.ok || !result.ok) {

        throw new Error(`HTTP ${response.status}: ${result.message ?? "서버 업로드 실패"}`);

      }

      setSuccess(true);

      setSavedPath(result.path ?? "");

      setMessage(`서버 업로드 성공! 파일: ${result.originalName ?? file.name} (${result.size ?? file.size}바이트)`);

      setFile(null);

      const input = document.getElementById("midhigh-upload-test-file") as HTMLInputElement | null;

      if (input) input.value = "";

    } catch (error) {

      setMessage(error instanceof Error ? error.message : "업로드 요청 실패");

    } finally {

      setBusy(false);

    }

  }

 

  return (

    <main className="min-h-screen bg-gray-50 px-4 py-10">

      <section className="mx-auto max-w-2xl rounded-2xl bg-white p-6 shadow-sm md:p-10">

        <Link href="/board/free" className="text-sm font-semibold text-blue-600">← 자유게시판</Link>

        <h1 className="mt-6 text-2xl font-bold text-gray-900">STEP 33-13-4-12 서버 업로드 테스트</h1>

        <p className="mt-3 text-sm leading-7 text-gray-600">

          본인 시험 게시글에 실제 파일 한 개를 서버 API로 업로드합니다.

          테스트에 사용한 파일은 Storage에 실제 저장되므로 삭제 가능한 시험 파일만 사용해 주세요.

        </p>

        {loading ? (

          <p className="mt-6 text-gray-600">본인 게시글 조회 중...</p>

        ) : (

          <form onSubmit={upload} className="mt-6 space-y-5">

            <label className="block text-sm font-semibold text-gray-800">

              본인 게시글 선택

              <select

                value={postId}

                onChange={(e) => { setPostId(e.target.value); setSuccess(false); setMessage(""); }}

                disabled={busy || posts.length === 0}

                className="mt-2 block w-full rounded-lg border border-gray-300 bg-white p-3 font-normal"

              >

                {posts.length === 0 && <option value="">게시글 없음</option>}

                {posts.map((post) => <option key={post.id} value={post.id}>{post.title}</option>)}

              </select>

            </label>

            <label className="block text-sm font-semibold text-gray-800">

              첨부할 시험 파일 1개

              <input

                id="midhigh-upload-test-file"

                type="file"

                accept=".jpg,.jpeg,.png,.webp,.pdf,.hwp,.hwpx,.docx,.pptx,.xlsx,.zip"

                onChange={(e) => { setFile(e.target.files?.[0] ?? null); setSuccess(false); setMessage(""); }}

                disabled={busy}

                className="mt-2 block w-full text-sm font-normal"

              />

            </label>

            <button

              type="submit"

              disabled={busy || !file || !postId}

              className="rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"

            >

              {busy ? "업로드 중..." : "서버 API로 시험 파일 업로드"}

            </button>

          </form>

        )}

        {message && <p role="status" className={`mt-6 rounded-xl p-4 text-sm break-all ${success ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900"}`}>{message}</p>}

        {success && (

          <div className="mt-4 space-y-2 text-sm">

            <p className="break-all text-gray-600">저장 경로: {savedPath}</p>

            <Link href={`/board/free?post=${postId}`} className="font-semibold text-blue-600 hover:underline">

              게시글에서 첨부파일 확인하기

            </Link>

          </div>

        )}

      </section>

    </main>

  );

}