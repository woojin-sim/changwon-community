"use client";

import {

  useCallback,

  useEffect,

  useMemo,

  useRef,

  useState,

  type FormEvent,

  type ChangeEvent,

} from "react";

import Link from "next/link";

import { createClient } from "@/lib/supabase/client";
import { BRAND_NAME } from "@/config/brand";
import { useWriteRequest } from "@/lib/writeEntry";

import PostLikeButton from "@/components/PostLikeButton";

import FollowButton from "@/components/FollowButton";
import AuthorChip from "@/components/AuthorChip";

import Pagination from "@/components/Pagination";
import { InfeedAdRow } from "@/components/AdSlot";
import GlobalNotices from "@/components/GlobalNotices";
import { buildInfeedRows } from "@/lib/ads";

import FreeBoardCategoryFields from "@/components/FreeBoardCategoryFields";
import FreeBoardCategoryTabs from "@/components/FreeBoardCategoryTabs";
import {
  buildFreeBoardFilterSearch,
  buildFreeBoardSearchOr,
  buildFreeBoardSearchParams,
  freeBoardCategoryLabel,
  fromFreeBoardCategoryColumns,
  readFreeBoardQuery,
  toFreeBoardCategoryColumns,
  type FreeBoardCategoryDraft,
  type FreeBoardFilters,
} from "@/lib/freeBoardCategories";

import {
  POSTS_PER_PAGE,
  clampPage,
  countPostRows,
  getPageRange,
  getTotalPages,
  parsePageParam,
} from "@/lib/pagination";

import { usePageParam } from "@/lib/usePageParam";

import dynamic from "next/dynamic";
import RichContentView from "@/components/RichContentView";
import PollPanel from "@/components/PollPanel";
import PollCreateFields from "@/components/PollCreateFields";
import { clearRichDraft } from "@/lib/richDraft";
import { plainTextToRichDoc, sanitizeRichDoc, type RichDoc } from "@/lib/richContent";
import { collectImagePaths, releasePendingImages, pendingImageIds, uploadPendingImages, uploadPostAttachment } from "@/lib/richImages";
import StoredImage from "@/components/StoredImage";
import { COMMENT_IMAGE_ACCEPT, COMMENT_IMAGE_BUCKETS, removeCommentImage, removeCommentImagesForPost, requestFileCleanup, uploadCommentImage, validateCommentImage } from "@/lib/commentImages";
import { EMPTY_POLL_DRAFT, pollErrorMessage, pollsAllowedForBoard, validatePollDraft, type PollDraft } from "@/lib/polls";

const RichTextEditor = dynamic(() => import("@/components/RichTextEditor"), {
  ssr: false,
  loading: () => <div className="min-h-56 rounded-md border border-gray-300 bg-gray-50" aria-busy="true" />,
});

import ReportMenu from "@/components/ReportMenu";
import { BOARD_CONFIGS, type BoardConfig, type BoardKey } from "@/lib/boardConfig";

type Post = {

  id: string;

  author_id: string;

  board_type: string;

  title: string;

  content: string;

  created_at: string;

  category: string | null;

  subcategory: string | null;

};

const BASE_POST_COLUMNS = "id, author_id, board_type, title, content, created_at, category, subcategory" as const;

function postColumns(): typeof BASE_POST_COLUMNS {
  return BASE_POST_COLUMNS;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

type Comment = {

  id: string;

  post_id: string;

  author_id: string;

  content: string;

  created_at: string;

  parent_id?: string | null;

  edited_at?: string | null;

};

// STEP 33: 첨부파일 기본 설정. 서버 측 개수·총량 검증은 후속 단계에서 보강합니다.

const ATTACHMENT_BUCKET = "post-attachments";

const MAX_FILES = 10;

const MAX_FILE_BYTES = 20 * 1024 * 1024;

const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([

  "jpg", "jpeg", "png", "webp", "pdf", "hwp", "hwpx",

  "docx", "pptx", "xlsx", "zip",

]);

type Attachment = {

  name: string;

  path: string;

  size: number;

  previewUrl: string | null;

};

function getExtension(filename: string) {

  return filename.split(".").pop()?.toLowerCase() ?? "";

}

function isImage(filename: string) {

  return ["jpg", "jpeg", "png", "webp"].includes(getExtension(filename));

}

function prettyFileName(storageName: string) {

  // UUID 접두어를 제외한 원래 파일명 표시

  return storageName.replace(/^[0-9a-f]{8}-[0-9a-f-]{27,}_/i, "");

}

function fileSizeText(bytes: number) {

  return bytes >= 1024 * 1024

    ? `${(bytes / (1024 * 1024)).toFixed(1)}MB`

    : `${Math.max(1, Math.ceil(bytes / 1024))}KB`;

}

function validateFileSelection(files: File[], existing: Attachment[] = []) {

  if (files.length + existing.length > MAX_FILES) {

    throw new Error(`첨부파일은 게시글당 최대 ${MAX_FILES}개까지 가능합니다.`);

  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)

    + existing.reduce((sum, file) => sum + file.size, 0);

  if (totalBytes > MAX_TOTAL_BYTES) {

    throw new Error("게시글 첨부파일 총용량은 100MB를 초과할 수 없습니다.");

  }

  for (const file of files) {

    if (!ALLOWED_EXTENSIONS.has(getExtension(file.name))) {

      throw new Error(`${file.name}: 지원하지 않는 파일 형식입니다.`);

    }

    if (file.size <= 0 || file.size > MAX_FILE_BYTES) {

      throw new Error(`${file.name}: 파일당 용량은 20MB 이하여야 합니다.`);

    }

  }

}

function attachmentPrefix(post: Post) {

  return `${post.author_id}/${post.id}`;

}

function formatDate(date: string) {

  return new Date(date).toLocaleString("ko-KR", {

    year: "numeric",

    month: "2-digit",

    day: "2-digit",

    hour: "2-digit",

    minute: "2-digit",

  });

}

type PublicAuthors = {
  names: Record<string, string>;
};

// 공개 가능한 닉네임만 조회합니다. 기존 profiles RLS는 변경하지 않습니다.

async function fetchPublicNicknames(ids: string[]): Promise<PublicAuthors> {

  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));

  const names: Record<string, string> = {};

  if (uniqueIds.length === 0) return { names };

  const supabase = createClient();

  // RPC는 최대 100개를 반환하므로 80명씩 나누어 조회합니다.

  for (let i = 0; i < uniqueIds.length; i += 80) {

    const { data, error } = await supabase.rpc("get_public_profiles", {

      p_user_ids: uniqueIds.slice(i, i + 80),

    });

    if (error) throw error;

    for (const row of data ?? []) {

      if (typeof row.id === "string" && typeof row.nickname === "string") {

        names[row.id] = row.nickname;

      }

    }

  }

  return { names };

}

// Free-board category label; boards without categories have none.
function categoryLabel(config: BoardConfig, post: Post): string | null {
  return config.categories ? freeBoardCategoryLabel(post) : null;
}

const NO_FILTERS: FreeBoardFilters = { category: null, topic: null };

type BoardQuery =
  | { value: { filters: FreeBoardFilters; term: string }; error: null }
  | { value: null; error: string };

// Each board reads only its own URL grammar: free = category/topic, welcome = search only.
function readBoardQuery(config: BoardConfig, params: URLSearchParams): BoardQuery {
  let result;
  if (config.categories) {
    result = readFreeBoardQuery(params);
  } else {
    const searchOnly = new URLSearchParams();
    for (const term of params.getAll("q")) searchOnly.append("q", term);
    result = readFreeBoardQuery(searchOnly);
  }
  if (result.error !== null) return { value: null, error: result.error };
  return { value: result.value, error: null };
}

async function fetchFreeBoardPage(
  config: BoardConfig,
  page: number,
  filters: FreeBoardFilters,
  term: string,
  signal: AbortSignal
) {
  const supabase = createClient();
  const { from, to } = getPageRange(page);
  function makeRequest(head = false) {
    let request = supabase.from("posts")
      .select(postColumns(), { count: "exact", head })
      .eq("board_type", config.boardType);
    if (filters.category !== null) request = request.eq("category", filters.category);
    if (filters.topic !== null) request = request.eq("subcategory", filters.topic);
    if (term) request = request.or(buildFreeBoardSearchOr(term));
    return request;
  }
  const { data, count, error } = await makeRequest()
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to)
    .abortSignal(signal);
  signal.throwIfAborted();
  // PostgREST can return 416 instead of an empty page after deletion or a stale URL.
  if (error?.code === "PGRST103" && page > 1) {
    const exact = await makeRequest(true).abortSignal(signal);
    signal.throwIfAborted();
    if (exact.error) throw exact.error;
    if (exact.count === null || !Number.isSafeInteger(exact.count) || exact.count < 0) {
      throw new Error("게시글 전체 건수를 확인할 수 없습니다.");
    }
    const lastPage = clampPage(page, exact.count);
    if (lastPage === page) throw error;
    return { kind: "redirect" as const, page: lastPage };
  }
  if (error) throw error;
  if (data === null || count === null || !Number.isSafeInteger(count) || count < 0) {
    throw new Error("게시글 목록 또는 전체 건수를 확인할 수 없습니다.");
  }
  const lastPage = clampPage(page, count);
  if (lastPage !== page) return { kind: "redirect" as const, page: lastPage };
  const rows: Post[] = data;
  for (const post of rows) {
    categoryLabel(config, post);
  }
  const counts = await countPostRows(supabase, "comments", rows.map((post) => post.id));
  signal.throwIfAborted();
  let names: Record<string, string> = {};
  try {
    ({ names } = await fetchPublicNicknames(rows.map((post) => post.author_id)));
  } catch (profileError) {
    console.warn("게시글 작성자 닉네임 조회 실패:", profileError);
  }
  signal.throwIfAborted();
  return { kind: "page" as const, rows, total: count, counts, names };
}

export default function BoardPage({ board = "free" }: { board?: BoardKey } = {}) {

  const config = BOARD_CONFIGS[board];

  const [posts, setPosts] = useState<Post[]>([]);

  const [comments, setComments] = useState<Comment[]>([]);

  const [commentCounts, setCommentCounts] =

    useState<Record<string, number>>({});

  const [userId, setUserId] = useState("");

  const [nickname, setNickname] = useState("");

  const [publicNicknames, setPublicNicknames] = useState<Record<string, string>>({});

  const [loaded, setLoaded] = useState(false);

  const { page: listPage, setPage: setListPage, ready: pageReady, search, setSearchParams } = usePageParam();

  const query = useMemo(() => readBoardQuery(config, new URLSearchParams(search)), [config, search]);

  const listQueryKey = JSON.stringify([listPage, query]);

  const searchedTerm = query.value?.term ?? "";

  const [totalPosts, setTotalPosts] = useState(0);

  const [listLoading, setListLoading] = useState(true);

  const [listFailed, setListFailed] = useState(false);

  const [listError, setListError] = useState("");

  const [loadedListKey, setLoadedListKey] = useState("");

  const [refreshVersion, setRefreshVersion] = useState(0);

  const loadSeqRef = useRef(0);

  const listPending = !loaded || !pageReady ||
    (query.error === null && (listLoading || loadedListKey !== listQueryKey));

  const [writing, setWriting] = useState(false);

  const [saving, setSaving] = useState(false);

  const [selectedPost, setSelectedPost] =

    useState<Post | null>(null);

  // STEP 31: 게시글 작성자 전용 수정·삭제 상태

  const [editingPost, setEditingPost] = useState(false);

  const [editTitle, setEditTitle] = useState("");

  const [editContent, setEditContent] = useState("");

  const [newDoc, setNewDoc] = useState<RichDoc | null>(null);

  const [editDoc, setEditDoc] = useState<RichDoc | null>(null);

  // 아직 업로드되지 않은 본문 이미지(pendingId)를 포함한 편집 중 본문.
  const [newDocFull, setNewDocFull] = useState<RichDoc | null>(null);

  const [editDocFull, setEditDocFull] = useState<RichDoc | null>(null);

  const [editInitialDoc, setEditInitialDoc] = useState<RichDoc>(() => plainTextToRichDoc(""));

  const [newEditorKey, setNewEditorKey] = useState(0);

  const [newPoll, setNewPoll] = useState<PollDraft>(EMPTY_POLL_DRAFT);

  const [pollReload, setPollReload] = useState(0);

  const [selectedRich, setSelectedRich] = useState<{ id: string; doc: unknown } | null>(null);

  const [editCategory, setEditCategory] = useState<FreeBoardCategoryDraft>({ category: "", topic: "" });

  const [editCategoryErrors, setEditCategoryErrors] = useState(false);

  const [editSaving, setEditSaving] = useState(false);

  const [postDeleting, setPostDeleting] = useState(false);

  const [title, setTitle] = useState("");

  const [content, setContent] = useState("");

  const [newCategory, setNewCategory] = useState<FreeBoardCategoryDraft>({ category: "", topic: "" });

  const [newCategoryErrors, setNewCategoryErrors] = useState(false);

  // 신규 글 작성/기존 글 수정 때 선택한 파일은 확정 전까지 업로드하지 않습니다.

  const [newFiles, setNewFiles] = useState<File[]>([]);

  const [editFiles, setEditFiles] = useState<File[]>([]);

  const [attachments, setAttachments] = useState<Attachment[]>([]);

  const [attachmentsLoading, setAttachmentsLoading] = useState(false);

  const [attachmentSaving, setAttachmentSaving] = useState(false);

  const [removingAttachment, setRemovingAttachment] = useState<string | null>(null);

  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  // 본문 이미지 업로드는 성공했지만 content_rich 반영이 실패한 경우, 이미 올린 파일을 재사용해 다시 연결하기 위한 보관값.
  const [bodyRetry, setBodyRetry] = useState<{ postId: string; doc: RichDoc } | null>(null);
  const [bodyRetrying, setBodyRetrying] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [editSavingId, setEditSavingId] = useState<string | null>(null);
  const [commentImages, setCommentImages] = useState<Record<string, string>>({});
  const [commentFile, setCommentFile] = useState<File | null>(null);
  const [commentPreview, setCommentPreview] = useState<string | null>(null);
  const commentFileInput = useRef<HTMLInputElement>(null);

  function pickCommentImage(file: File | null) {
    if (commentPreview) URL.revokeObjectURL(commentPreview);
    if (commentFileInput.current) commentFileInput.current.value = "";
    if (!file) {
      setCommentFile(null);
      setCommentPreview(null);
      return;
    }
    const problem = validateCommentImage(file);
    if (problem) {
      setErrorMessage(problem);
      setCommentFile(null);
      setCommentPreview(null);
      return;
    }
    setErrorMessage("");
    setCommentFile(file);
    setCommentPreview(URL.createObjectURL(file));
  }

  const [commentLoading, setCommentLoading] =

    useState(false);

  const [commentSaving, setCommentSaving] =

    useState(false);

  const [deletingId, setDeletingId] =

    useState<string | null>(null);

  const [errorMessage, setErrorMessage] = useState("");

  const [message, setMessage] = useState("");

  const refreshPosts = useCallback(() => {
    setListLoading(true);
    setRefreshVersion((version) => version + 1);
  }, []);

  const selectedPostId = selectedPost?.id ?? null;

  // 상세를 열 때 리치 본문을 따로 읽는다. 열이 없거나 NULL 이면 기존 일반 텍스트 표시를 그대로 쓴다.
  useEffect(() => {
    if (!selectedPostId) return;
    let active = true;
    void createClient()
      .from("posts")
      .select("content_rich")
      .eq("id", selectedPostId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        setSelectedRich({ id: selectedPostId, doc: !error && data ? ((data as { content_rich?: unknown }).content_rich ?? null) : null });
      });
    return () => {
      active = false;
    };
  }, [selectedPostId]);

  const loadCommentImages = useCallback(async (ids: string[]) => {
    if (ids.length === 0) {
      setCommentImages({});
      return;
    }
    // 사진 조회 실패는 댓글 표시를 막지 않는다. 마이그레이션 적용 전에는 테이블이 없어 비어 있는 것으로 처리한다.
    const { data, error } = await createClient()
      .from("comment_images")
      .select("comment_id, storage_path")
      .in("comment_id", ids);
    if (error) {
      setCommentImages({});
      return;
    }
    const next: Record<string, string> = {};
    for (const row of data ?? []) next[row.comment_id] = row.storage_path;
    setCommentImages(next);
  }, []);

  const loadComments = useCallback(

    async (postId: string) => {

      const supabase = createClient();

      // 대댓글 열(parent_id, edited_at)은 STEP 55 마이그레이션 적용 후에 생긴다. 적용 전에는 기존 열만 읽어 댓글이 그대로 보이게 한다.
      let rows: Comment[] = [];
      {
        const withReplies = await supabase
          .from("comments")
          .select("id, post_id, author_id, content, created_at, parent_id, edited_at")
          .eq("post_id", postId)
          .order("created_at", { ascending: true })
          .limit(200);
        if (!withReplies.error) {
          rows = (withReplies.data ?? []) as Comment[];
        } else {
          const legacy = await supabase
            .from("comments")
            .select("id, post_id, author_id, content, created_at")
            .eq("post_id", postId)
            .order("created_at", { ascending: true })
            .limit(200);
          if (legacy.error) throw legacy.error;
          rows = (legacy.data ?? []) as Comment[];
        }
      }

      const data = rows;

      setComments(data);
      void loadCommentImages(data.map((comment) => comment.id));

      try {

        const { names } = await fetchPublicNicknames(

          data.map((comment) => comment.author_id)

        );

        setPublicNicknames((prev) => ({ ...prev, ...names }));

      } catch (profileError) {

        console.warn("댓글 작성자 닉네임 조회 실패:", profileError);

      }

    },

    [loadCommentImages]

  );

  useEffect(() => {

    let active = true;

    async function initialize() {

      try {

        const supabase = createClient();

        const { data: auth, error: authError } =

          await supabase.auth.getUser();

        if (authError) throw authError;

        if (!active) return;

        if (auth.user) {

          setUserId(auth.user.id);

          const { data: profile, error: profileError } =

            await supabase

              .from("profiles")

              .select("nickname")

              .eq("id", auth.user.id)

              .maybeSingle();

          if (profileError) throw profileError;

          if (!active) return;

          setNickname(

            profile?.nickname ?? "회원"

          );

        }

        if (!active) return;

        // 게시글 목록은 아래의 페이지 effect가 불러옵니다.

        if (!active) return;

        // 통합피드에서 게시글 ID를 전달한 경우에만 상세 화면을 엽니다.

        const postId = new URLSearchParams(

          window.location.search

        ).get("post");

        if (postId) {

          // 잘못된 주소 때문에 정상적인 게시판 목록이 고장 나지 않게 합니다.

          const isUuid =

            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(

              postId

            );

          if (!isUuid) {

            setErrorMessage("게시글 주소가 올바르지 않습니다.");

          } else {

            const { data: targetPost, error: postError } =

              await supabase

                .from("posts")

                .select(postColumns())

                .eq("id", postId)

                .eq("board_type", config.boardType)

                .maybeSingle();

            if (!active) return;

            if (postError) {

              setErrorMessage(

                `게시글 상세 조회 실패: ${postError.message}`

              );

            } else if (!targetPost) {

              setErrorMessage(

                "해당 게시글을 찾을 수 없거나 열람 권한이 없습니다."

              );

            } else {

              categoryLabel(config, targetPost);

              setSelectedPost(targetPost);

              setEditingPost(false);

              setAttachments([]);

              void loadAttachments(targetPost).catch((error) => {

                if (active) setErrorMessage(error instanceof Error ? error.message : "첨부파일 조회 실패");

              });

              try {

                const { names } = await fetchPublicNicknames([targetPost.author_id]);

                if (active) {
                  setPublicNicknames((prev) => ({ ...prev, ...names }));
                }

              } catch (profileError) {

                console.warn("게시글 작성자 닉네임 조회 실패:", profileError);

              }

              setWriting(false);

              setComments([]);

              setCommentText("");

              setCommentLoading(true);

              try {

                await loadComments(targetPost.id);

              } catch (commentError) {

                if (active) {

                  setErrorMessage(

                    commentError instanceof Error

                      ? commentError.message

                      : `${config.commentLabel}을 불러오지 못했습니다.`

                  );

                }

              } finally {

                if (active) setCommentLoading(false);

              }

            }

          }

        }

      } catch (error) {

        if (active) {

          setErrorMessage(

            error instanceof Error

              ? error.message

              : "게시글을 불러오지 못했습니다."

          );

        }

      } finally {

        if (active) setLoaded(true);

      }

    }

    void initialize();

    return () => {

      active = false;

    };

  }, [config, loadComments]);

  useEffect(() => {

    if (!pageReady || !loaded) return;

    const params = new URLSearchParams(window.location.search);
    const currentPage = parsePageParam(params.get("page"));
    const currentQuery = readBoardQuery(config, params);
    if (currentQuery.error !== null) return;
    const seq = ++loadSeqRef.current;
    const controller = new AbortController();
    const { filters, term } = currentQuery.value;

    void fetchFreeBoardPage(config, currentPage, filters, term, controller.signal).then((result) => {
      if (seq !== loadSeqRef.current) return;
      if (result.kind === "redirect") {
        setListPage(result.page, "replace");
        return;
      }
      setPosts(result.rows);
      setTotalPosts(result.total);
      setCommentCounts(result.counts);
      setPublicNicknames((previous) => ({ ...previous, ...result.names }));
      setListFailed(false);
      setListError("");
      setLoadedListKey(listQueryKey);
    }).catch((error: unknown) => {
      if (seq !== loadSeqRef.current) return;
      setListFailed(true);
      setListError(errorText(error, "게시글을 불러오지 못했습니다."));
      setLoadedListKey(listQueryKey);
    }).finally(() => {
      if (seq === loadSeqRef.current) setListLoading(false);
    });

    return () => {

      loadSeqRef.current += 1;
      controller.abort();

    };

  }, [config, pageReady, loaded, listQueryKey, refreshVersion, setListPage]);

  function authorName(authorId: string) {

    if (userId && authorId === userId) {

      return nickname || "회원";

    }

    return publicNicknames[authorId] || "회원";

  }

  function submitSearch(e: FormEvent<HTMLFormElement>) {

    e.preventDefault();

    const term = new FormData(e.currentTarget).get("q");
    if (typeof term !== "string") {
      setErrorMessage("검색어를 확인할 수 없습니다.");
      return;
    }
    setSearchParams((params) => buildFreeBoardSearchParams(params, term));
    refreshPosts();

  }

  function clearSearch() {

    setSearchParams((params) => buildFreeBoardSearchParams(params, ""));
    setErrorMessage("");

  }

  function changeFilters(filters: FreeBoardFilters) {
    setSearchParams((params) => buildFreeBoardFilterSearch(params, filters));
    setErrorMessage("");
  }

  function resetQuery() {
    setSearchParams((params) => buildFreeBoardSearchParams(
      buildFreeBoardFilterSearch(params, { category: null, topic: null }), ""
    ));
    setErrorMessage("");
  }

  const listTotalPages = getTotalPages(totalPosts, POSTS_PER_PAGE);

  function changeListPage(next: number) {

    setListPage(next);

    window.scrollTo({ top: 0 });

  }

  async function loadAttachments(post: Post) {

    if (!config.attachments) return;

    setAttachmentsLoading(true);

    try {

      const supabase = createClient();

      const folder = attachmentPrefix(post);

      const { data: objects, error } = await supabase.storage

        .from(ATTACHMENT_BUCKET)

        .list(folder, { limit: 100, sortBy: { column: "name", order: "asc" } });

      if (error) throw error;

      const next: Attachment[] = [];

      for (const object of objects ?? []) {

        if (!object.name || object.name === ".emptyFolderPlaceholder" || !object.id) continue;

        const path = `${folder}/${object.name}`;

        let previewUrl: string | null = null;

        if (isImage(object.name)) {

          const signed = await supabase.storage.from(ATTACHMENT_BUCKET)

            .createSignedUrl(path, 3600);

          if (signed.error) throw signed.error;

          previewUrl = signed.data.signedUrl;

        }

        // 저장 경로는 영문 고유명, 사용자에게는 업로드 당시 원본 파일명 표시

        const fileMetadata = object as typeof object & {

          user_metadata?: { originalName?: unknown } | null;

        };

        const originalName = fileMetadata.user_metadata?.originalName;

        next.push({

          name: typeof originalName === "string" && originalName.trim()

            ? originalName

            : prettyFileName(object.name),

          path,

          size: Number(object.metadata?.size ?? 0),

          previewUrl,

        });

      }

      setAttachments(next);

    } finally {

      setAttachmentsLoading(false);

    }

  }

  function chooseFiles(event: ChangeEvent<HTMLInputElement>, mode: "new" | "edit") {

    const selected = Array.from(event.target.files ?? []);

    event.target.value = "";

    if (!selected.length) return;

    try {

      const current = mode === "new" ? newFiles : editFiles;

      const existing = mode === "new" ? [] : attachments;

      const combined = [...current, ...selected];

      validateFileSelection(combined, existing);

      if (mode === "new") setNewFiles(combined);

      else setEditFiles(combined);

      setErrorMessage("");

    } catch (error) {

      setErrorMessage(error instanceof Error ? error.message : "파일 선택 실패");

    }

  }

  async function uploadFiles(post: Post, files: File[]) {
    if (!files.length) return;
    validateFileSelection(files);

    const supabase = createClient();
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const session = sessionData.session;

    if (sessionError || !session?.access_token || session.user.id !== post.author_id) {
      throw new Error("본인 계정으로 로그인한 후 파일을 첨부해 주세요.");
    }

    // 실제 파일 저장은 서버 API에서만 수행합니다.
    // 브라우저에서는 Supabase Storage에 직접 업로드하지 않습니다.
    for (const file of files) {
      await uploadPostAttachment(post.id, file, session.access_token);
    }
  }

  // 본문에 넣은 이미지를 기존 첨부 업로드 API 로 올리고, 저장 가능한 본문(경로 기준)과 실패 메시지를 돌려준다.
  async function uploadBodyImages(post: Post, fullDoc: RichDoc | null): Promise<{ doc: RichDoc | null; warning: string }> {
    const ids = pendingImageIds(fullDoc);
    if (!ids.length) return { doc: fullDoc ? sanitizeRichDoc(fullDoc) : null, warning: "" };
    try {
      const { data: sessionData } = await createClient().auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token || sessionData.session?.user.id !== post.author_id) throw new Error("본인 계정으로 다시 로그인해 주세요.");
      const result = await uploadPendingImages(fullDoc, (file) => uploadPostAttachment(post.id, file, token));
      releasePendingImages(ids);
      return { doc: result.doc, warning: result.failures.join(" / ") };
    } catch (error) {
      return { doc: fullDoc ? sanitizeRichDoc(fullDoc) : null, warning: error instanceof Error ? error.message : "본문 이미지 업로드 실패" };
    }
  }

  // 실제 DB 오류 코드·메시지를 그대로 보여 주고, 본문 형식 검증 거부(rich_content_*)는 원인 힌트를 덧붙인다.
  function describeBodyError(error: { code?: string; message?: string }): string {
    const detail = [error.code, error.message].filter(Boolean).join(" ");
    const hint = /rich_content_(invalid|empty)/.test(error.message ?? "")
      ? " (DB 본문 검증이 이미지 노드를 거부했습니다. STEP 55 마이그레이션 적용 여부를 확인하세요.)"
      : "";
    return `본문 이미지를 글에 반영하지 못했습니다 [${detail || "알 수 없는 오류"}]${hint} 업로드한 이미지는 첨부파일로 남아 있으며 '본문 이미지 다시 연결'로 재시도할 수 있습니다.`;
  }

  // 이미 업로드된 파일 경로가 든 본문만 다시 저장한다(재업로드·중복 파일 없음).
  async function retryBodyImages() {
    if (!bodyRetry || bodyRetrying) return;
    setBodyRetrying(true);
    setErrorMessage("");
    try {
      const supabase = createClient();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) throw new Error("로그인이 필요합니다.");
      const { data: rows, error } = await supabase
        .from("posts")
        .update({ content_rich: bodyRetry.doc })
        .eq("id", bodyRetry.postId)
        .eq("author_id", auth.user.id)
        .select("id");
      if (error) throw new Error(describeBodyError(error));
      if (!rows || rows.length !== 1) throw new Error("본문을 수정할 권한이 없거나 글을 찾을 수 없습니다.");
      setSelectedRich({ id: bodyRetry.postId, doc: bodyRetry.doc });
      setBodyRetry(null);
      setMessage("본문 이미지를 글에 다시 연결했습니다.");
    } catch (retryError) {
      setErrorMessage(retryError instanceof Error ? retryError.message : "본문 이미지 재연결 실패");
    } finally {
      setBodyRetrying(false);
    }
  }

  async function openAttachmentFile(item: Attachment) {

    try {

      const supabase = createClient();

      const { data, error } = await supabase.storage.from(ATTACHMENT_BUCKET)

        .createSignedUrl(item.path, 120, { download: prettyFileName(item.name) });

      if (error) throw error;

      // 실제 파일 다운로드는 발급된 짧은 유효기간의 서명 URL로 진행합니다.

      window.open(data.signedUrl, "_blank", "noopener,noreferrer");

    } catch (error) {

      setErrorMessage(error instanceof Error ? error.message : "파일 다운로드 실패");

    }

  }

  async function removeAttachment(item: Attachment) {

    if (!selectedPost || removingAttachment) return;

    if (!userId || selectedPost.author_id !== userId) return;

    if (!window.confirm(`${prettyFileName(item.name)} 파일을 삭제하시겠습니까?`)) return;

    setRemovingAttachment(item.path);

    setErrorMessage("");

    try {

      const supabase = createClient();

      const { data: auth } = await supabase.auth.getUser();

      if (!auth.user || auth.user.id !== selectedPost.author_id) {

        throw new Error("본인 계정으로 로그인해 주세요.");

      }

      const { data, error } = await supabase.storage.from(ATTACHMENT_BUCKET)

        .remove([item.path]);

      if (error) throw error;

      if (!data || data.length !== 1) throw new Error("파일을 삭제하지 못했습니다.");

      await loadAttachments(selectedPost);

      setMessage("첨부파일이 삭제되었습니다.");

    } catch (error) {

      setErrorMessage(error instanceof Error ? error.message : "첨부파일 삭제 실패");

    } finally {

      setRemovingAttachment(null);

    }

  }

  function attachmentPicker(mode: "new" | "edit") {

    if (!config.attachments) return null;

    const selected = mode === "new" ? newFiles : editFiles;

    const setSelected = mode === "new" ? setNewFiles : setEditFiles;

    return (

      <div className="mt-4 rounded-xl border border-dashed border-gray-300 bg-gray-50 p-4">

        <label className="block text-sm font-semibold text-gray-800">

          <span>📎 파일 첨부 (최대 10개, 파일당 20MB, 전체 100MB)</span>

          <input

            type="file"

            multiple

            accept=".jpg,.jpeg,.png,.webp,.pdf,.hwp,.hwpx,.docx,.pptx,.xlsx,.zip"

            onChange={(event) => chooseFiles(event, mode)}

            className="mt-3 block w-full text-sm text-gray-700"

          />

        </label>

        {selected.length > 0 && (

          <ul className="mt-3 space-y-2 text-sm">

            {selected.map((file, index) => (

              <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2">

                <span className="min-w-0 truncate">{file.name} ({fileSizeText(file.size)})</span>

                <button type="button" className="shrink-0 text-red-600"

                  onClick={() => setSelected((before) => before.filter((_, i) => i !== index))}>

                  선택 취소

                </button>

              </li>

            ))}

          </ul>

        )}

      </div>

    );

  }

  function attachmentList(post: Post) {

    if (!config.attachments) return null;

    if (attachmentsLoading) return <p className="mt-4 text-sm text-gray-500">첨부파일을 불러오는 중...</p>;

    if (!attachments.length) return null;

    // 본문에 삽입된 이미지는 본문에서 보이므로 첨부파일 목록에서는 중복 표시하지 않는다.
    const bodyImagePaths = new Set(
      selectedPost && selectedRich?.id === selectedPost.id ? collectImagePaths(sanitizeRichDoc(selectedRich.doc)) : []
    );
    const listedAttachments = attachments.filter((item) => !bodyImagePaths.has(item.path));

    if (!listedAttachments.length) return null;

    return (

      <section className="mt-6 border-t border-gray-200 pt-5">

        <h3 className="font-semibold text-gray-900">📎 첨부파일 ({listedAttachments.length}개)</h3>

        <div className="mt-3 space-y-3">

          {listedAttachments.map((item) => (

            <div key={item.path} className="rounded-lg border border-gray-200 p-3">

              {item.previewUrl && (

                // eslint-disable-next-line @next/next/no-img-element

                <img src={item.previewUrl} alt={prettyFileName(item.name)}

                  className="mb-3 max-h-80 max-w-full rounded-lg object-contain" />

              )}

              <div className="flex flex-wrap items-center justify-between gap-3">

                <button type="button" onClick={() => void openAttachmentFile(item)}

                  className="min-w-0 break-all text-left text-sm font-medium text-blue-600 hover:underline">

                  {prettyFileName(item.name)} ({fileSizeText(item.size)}) 다운로드

                </button>

                {userId === post.author_id && (

                  <button type="button" disabled={removingAttachment !== null || postDeleting}

                    onClick={() => void removeAttachment(item)}

                    className="text-sm text-red-600 disabled:opacity-50">

                    {removingAttachment === item.path ? "삭제 중..." : "파일 삭제"}

                  </button>

                )}

              </div>

            </div>

          ))}

        </div>

      </section>

    );

  }

  async function openPost(post: Post) {

    setEditingPost(false);

    setSelectedPost(post);

    setWriting(false);

    setComments([]);

    setCommentText("");

    setMessage("");

    setErrorMessage("");

    setCommentLoading(true);

    setAttachments([]);

    void loadAttachments(post).catch((error) => {

      setErrorMessage(error instanceof Error ? error.message : "첨부파일 조회 실패");

    });

    try {

      await loadComments(post.id);

    } catch (error) {

      setErrorMessage(

        error instanceof Error

          ? error.message

          : `${config.commentLabel}을 불러오지 못했습니다.`

      );

    } finally {

      setCommentLoading(false);

    }

  }

  async function createPost(

    e: FormEvent<HTMLFormElement>

  ) {

    e.preventDefault();

    if (saving) return;

    setNewCategoryErrors(true);
    const classification = config.categories
      ? toFreeBoardCategoryColumns(newCategory)
      : { value: null, error: null };
    if (classification.error) {
      setErrorMessage(classification.error.message);
      return;
    }

    const pollCheck = pollsAllowedForBoard(config.boardType)
      ? validatePollDraft(newPoll, Date.now())
      : { value: null, error: null };
    if (pollCheck.error) {
      setErrorMessage(pollCheck.error);
      return;
    }

    if (!title.trim() || !content.trim() || !newDoc) {

      setErrorMessage(

        "제목과 내용을 모두 입력해 주세요."

      );

      return;

    }

    try {

      validateFileSelection(newFiles);

    } catch (error) {

      setErrorMessage(error instanceof Error ? error.message : "첨부파일 확인 실패");

      return;

    }

    setSaving(true);

    setErrorMessage("");

    setMessage("");

    try {

      const supabase = createClient();

      const { data: auth, error: authError } =

        await supabase.auth.getUser();

      if (authError || !auth.user) {

        throw new Error(

          "로그인 후 게시글을 작성할 수 있습니다."

        );

      }

      if (auth.user.id !== userId) {

        throw new Error(

          "로그인 정보가 변경되었습니다. 새로고침해 주세요."

        );

      }

      const { data: created, error } = await supabase

        .from("posts")

        .insert({

          author_id: auth.user.id,

          board_type: config.boardType,

          title: title.trim(),

          content: content.trim(),

          content_rich: newDoc,

          ...classification.value,

        })

        .select(postColumns())

        .single();

      if (error) throw error;

      if (!created) throw new Error("게시글 ID를 확인할 수 없습니다.");

      categoryLabel(config, created);

      // 투표는 글 등록 직후 서버 RPC 가 작성자·승인 상태·게시판을 다시 확인하고 만든다. 실패해도 글은 보존한다.
      let pollWarning = "";

      if (pollCheck.value) {

        const { error: pollError } = await supabase.rpc("poll_create", {

          p_post_id: created.id,

          p_multiple: pollCheck.value.multiple,

          p_ends_at: pollCheck.value.endsAtIso,

          p_options: pollCheck.value.options,

        });

        if (pollError) pollWarning = pollErrorMessage(pollError);

      }

      // 글 등록이 성공한 이후에만 실제 파일을 업로드합니다.

      // 업로드 실패 시 기존 글은 보존하고 상세 화면에서 재첨부할 수 있습니다.

      let uploadWarning = "";

      if (newFiles.length) {

        try {

          await uploadFiles(created, newFiles);

        } catch (uploadError) {

          uploadWarning = uploadError instanceof Error ? uploadError.message : "일부 파일 업로드 실패";

        }

      }

      // 본문 이미지는 글이 만들어진 뒤 업로드하고, 경로가 확정된 본문으로 한 번 더 저장한다. 실패해도 글은 보존한다.
      if (pendingImageIds(newDocFull).length) {

        const body = await uploadBodyImages(created, newDocFull);

        let bodyWarning = body.warning;

        if (body.doc && collectImagePaths(body.doc).length) {

          const { error: bodyError } = await supabase

            .from("posts")

            .update({ content_rich: body.doc })

            .eq("id", created.id)

            .eq("author_id", auth.user.id);

          if (bodyError) {
            setBodyRetry({ postId: created.id, doc: body.doc });
            bodyWarning = [bodyWarning, describeBodyError(bodyError)].filter(Boolean).join(" / ");
          }

        }

        if (bodyWarning) uploadWarning = uploadWarning ? `${uploadWarning} / ${bodyWarning}` : bodyWarning;

      }

      setTitle("");

      setContent("");

      clearRichDraft(`new:${config.boardType}:${userId}`);

      setNewDoc(null);

      setNewDocFull(null);

      setNewEditorKey((key) => key + 1);

      setNewPoll(EMPTY_POLL_DRAFT);

      setPollReload((count) => count + 1);

      setNewCategory({ category: "", topic: "" });

      setNewFiles([]);

      setNewCategoryErrors(false);

      setSearchParams((params) => {
        params.delete("post");
        return params;
      }, "replace");

      setWriting(false);

      setEditingPost(false);

      setSelectedPost(created);

      setComments([]);

      setAttachments([]);

      setMessage(uploadWarning

        ? `게시글은 등록됐지만 일부 첨부파일에 문제가 있습니다: ${uploadWarning}`

        : pollWarning

          ? `게시글은 등록됐지만 투표를 만들지 못했습니다: ${pollWarning}`

          : config.createdMessage);

      try { await loadAttachments(created); } catch (loadError) {

        console.warn("첨부파일 목록 새로고침 실패:", loadError);

      }

      setSearchParams((params) => {
        const next = buildFreeBoardSearchParams(
          buildFreeBoardFilterSearch(params, { category: null, topic: null }), ""
        );
        next.delete("post");
        return next;
      }, "replace");
      refreshPosts();

    } catch (error) {

      setErrorMessage(errorText(error, "게시글 등록 실패"));

    } finally {

      setSaving(false);

    }

  }

  function beginEditPost(post: Post) {

    if (!userId || post.author_id !== userId) {

      setErrorMessage("본인 게시글만 수정할 수 있습니다.");

      return;

    }

    const classification = config.categories
      ? fromFreeBoardCategoryColumns(post)
      : { value: null, error: null };
    if (classification.error) {
      setErrorMessage(classification.error.message);
      return;
    }
    setEditCategory({
      category: classification.value?.category ?? "",
      topic: classification.value?.topic ?? "",
    });
    setEditCategoryErrors(false);

    if (selectedRich?.id !== post.id) {

      setErrorMessage("본문을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.");

      return;

    }

    const initialDoc = sanitizeRichDoc(selectedRich.doc) ?? plainTextToRichDoc(post.content);

    setEditInitialDoc(initialDoc);

    setEditDoc(initialDoc);

    setEditDocFull(initialDoc);

    setEditTitle(post.title);

    setEditContent(post.content);

    setEditFiles([]);

    setEditingPost(true);

    setErrorMessage("");

    setMessage("");

  }

  async function saveEditedPost(e: FormEvent<HTMLFormElement>) {

    e.preventDefault();

    if (editSaving || postDeleting || !selectedPost) return;

    setEditCategoryErrors(true);
    const classification = config.categories
      ? toFreeBoardCategoryColumns(editCategory)
      : { value: null, error: null };
    if (classification.error) {
      setErrorMessage(classification.error.message);
      return;
    }

    const nextTitle = editTitle.trim();

    const nextContent = editContent.trim();

    if (!nextTitle || !nextContent || !editDoc) {

      setErrorMessage("제목과 내용을 모두 입력해 주세요.");

      return;

    }

    if (nextTitle.length > 100) {

      setErrorMessage("제목은 100자 이내로 입력해 주세요.");

      return;

    }

    try {

      validateFileSelection(editFiles, attachments);

    } catch (error) {

      setErrorMessage(error instanceof Error ? error.message : "첨부파일 확인 실패");

      return;

    }

    setEditSaving(true);

    setErrorMessage("");

    setMessage("");

    try {

      const supabase = createClient();

      const { data: auth, error: authError } =

        await supabase.auth.getUser();

      if (

        authError ||

        !auth.user ||

        auth.user.id !== userId ||

        auth.user.id !== selectedPost.author_id

      ) {

        throw new Error("본인 계정으로 다시 로그인해 주세요.");

      }

      // 본문 이미지는 이미 만들어진 글에 업로드한 뒤 경로가 확정된 본문으로 저장한다. 업로드에 실패한 이미지는 본문에서 빠진다.
      const body = await uploadBodyImages(selectedPost, editDocFull ?? editDoc);

      const nextDoc = body.doc ?? editDoc;

      const bodyImageWarning = body.warning ? `본문 이미지: ${body.warning}` : "";

      // 화면에서의 작성자 검사와 별도로 DB의 RLS가 소유권을 확인함

      const { data: updatedRows, error } = await supabase

        .from("posts")

        .update({ title: nextTitle, content: nextContent, content_rich: nextDoc, ...classification.value })

        .eq("id", selectedPost.id)

        .eq("author_id", auth.user.id)

        .eq("board_type", config.boardType)

        .select(postColumns());

      if (error) {
        if (body.doc && collectImagePaths(body.doc).length) setBodyRetry({ postId: selectedPost.id, doc: body.doc });
        throw error;
      }

      if (!updatedRows || updatedRows.length !== 1) {

        throw new Error("게시글이 수정되지 않았습니다. 권한 또는 글 상태를 확인해 주세요.");

      }

      const updatedPost: Post = updatedRows[0];

      categoryLabel(config, updatedPost);

      setSelectedPost(updatedPost);

      setSelectedRich({ id: updatedPost.id, doc: nextDoc });

      clearRichDraft(`edit:${updatedPost.id}`);

      let warning = bodyImageWarning;

      if (editFiles.length) {

        setAttachmentSaving(true);

        try { await uploadFiles(updatedPost, editFiles); }

        catch (uploadError) {

          warning = uploadError instanceof Error ? uploadError.message : "첨부파일 업로드 실패";

        } finally {

          setAttachmentSaving(false);

        }

      }

      setEditFiles([]);

      try { await loadAttachments(updatedPost); } catch (loadError) {

        console.warn("수정 후 첨부파일 새로고침 실패:", loadError);

      }

      setEditingPost(false);

      refreshPosts();

      setMessage(warning ? `본문은 수정됐지만 첨부파일에 문제가 있습니다: ${warning}` : "게시글이 수정되었습니다.");

    } catch (error) {

      setErrorMessage(errorText(error, "게시글 수정 실패"));

    } finally {

      setEditSaving(false);

    }

  }

  async function deleteOwnPost() {

    if (!selectedPost || postDeleting || editSaving) return;

    if (!userId || selectedPost.author_id !== userId) {

      setErrorMessage("본인 게시글만 삭제할 수 있습니다.");

      return;

    }

    if (!window.confirm(

      `이 게시글을 삭제하시겠습니까? 관련 ${config.commentLabel}과 좋아요도 함께 삭제되며 복구할 수 없습니다.`

    )) {

      return;

    }

    setPostDeleting(true);

    setErrorMessage("");

    setMessage("");

    try {

      const supabase = createClient();

      const { data: auth, error: authError } =

        await supabase.auth.getUser();

      if (

        authError ||

        !auth.user ||

        auth.user.id !== userId ||

        auth.user.id !== selectedPost.author_id

      ) {

        throw new Error("본인 계정으로 다시 로그인해 주세요.");

      }

      const postId = selectedPost.id;

      // 댓글 사진 정리는 최선 노력이다. 실패해도 글 삭제는 계속한다.
      await removeCommentImagesForPost("public", postId).catch((cleanupError) => {
        console.warn("댓글 사진 정리 실패:", cleanupError);
      });

      const folder = attachmentPrefix(selectedPost);

      // DB에서 게시글을 먼저 삭제하면 Storage RLS의 소유권 검증이 실패합니다.

      const { data: storedObjects, error: listError } = config.bodyImages

        ? await supabase.storage.from(ATTACHMENT_BUCKET).list(folder, { limit: 1000 })

        : { data: [], error: null };

      if (listError) throw listError;

      const paths = (storedObjects ?? []).filter((object) => Boolean(object.id))

        .map((object) => `${folder}/${object.name}`);

      if (paths.length > 0) {

        const { data: removed, error: removeError } = await supabase.storage

          .from(ATTACHMENT_BUCKET).remove(paths);

        if (removeError) throw removeError;

        if (!removed || removed.length !== paths.length) {

          throw new Error("첨부파일 정리가 완료되지 않아 게시글 삭제를 중단했습니다.");

        }

      }

      const { data: deletedRows, error } = await supabase

        .from("posts")

        .delete()

        .eq("id", postId)

        .eq("author_id", auth.user.id)

        .select("id");

      if (error) throw error;

      if (!deletedRows || deletedRows.length !== 1) {

        throw new Error("게시글이 삭제되지 않았습니다. 권한 또는 글 상태를 확인해 주세요.");

      }

      // 삭제한 글의 직접 연결 주소가 남지 않도록 주소만 정리

      setSearchParams((params) => {
        params.delete("post");
        return params;
      }, "replace");

      setSelectedPost(null);

      setEditingPost(false);

      setComments([]);

      setCommentText("");

      setAttachments([]);

      setPosts((previous) => previous.filter((post) => post.id !== postId));

      setCommentCounts((previous) => {

        const next = { ...previous };

        delete next[postId];

        return next;

      });

      setMessage("게시글이 삭제되었습니다.");

      refreshPosts();

      void requestFileCleanup();

    } catch (error) {

      setErrorMessage(

        error instanceof Error ? error.message : "게시글 삭제 실패"

      );

    } finally {

      setPostDeleting(false);

    }

  }

  async function saveCommentEdit(comment: Comment) {
    const text = editingText.trim();
    if (editSavingId || !selectedPost || !text) return;
    if (comment.author_id !== userId) {
      setErrorMessage(`본인이 작성한 ${config.commentLabel}만 수정할 수 있습니다.`);
      return;
    }
    setEditSavingId(comment.id);
    setErrorMessage("");
    setMessage("");
    try {
      const { error } = await createClient().rpc("comment_update", { p_comment_id: comment.id, p_content: text });
      if (error) throw error;
      setEditingCommentId(null);
      setEditingText("");
      await loadComments(selectedPost.id);
      setMessage(`${config.commentLabel}이 수정되었습니다.`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : `${config.commentLabel} 수정 실패`);
    } finally {
      setEditSavingId(null);
    }
  }

  function startReply(comment: Comment) {
    setReplyTo(comment.id);
    document.getElementById("comment")?.focus();
  }

  // 최상위 댓글 바로 아래에 그 대댓글을 묶어 보여 준다(1단계만 지원). 부모를 찾지 못한 항목은 최상위처럼 표시한다.
  const orderedComments: Comment[] = (() => {
    const ids = new Set(comments.map((comment) => comment.id));
    const top = comments.filter((comment) => !comment.parent_id || !ids.has(comment.parent_id));
    return top.flatMap((parent) => [parent, ...comments.filter((comment) => comment.parent_id === parent.id)]);
  })();
  const replyTarget = replyTo ? comments.find((comment) => comment.id === replyTo) ?? null : null;

  async function createComment(

    e: FormEvent<HTMLFormElement>

  ) {

    e.preventDefault();

    if (

      commentSaving ||

      !selectedPost ||

      !commentText.trim()

    ) {

      return;

    }

    setCommentSaving(true);

    setErrorMessage("");

    setMessage("");

    try {

      const supabase = createClient();

      const { data: auth, error: authError } =

        await supabase.auth.getUser();

      if (authError || !auth.user) {

        throw new Error(

          `로그인 후 ${config.commentLabel}을 작성할 수 있습니다.`

        );

      }

      if (auth.user.id !== userId) {

        throw new Error(

          "로그인 정보가 변경되었습니다."

        );

      }

      const { data: created, error } = await supabase

        .from("comments")

        .insert({

          post_id: selectedPost.id,

          author_id: auth.user.id,

          content: commentText.trim(),

          ...(replyTarget ? { parent_id: replyTarget.parent_id ? replyTarget.parent_id : replyTarget.id } : {}),

        })

        .select("id")

        .single();

      if (error) throw error;

      let photoWarning = "";

      if (commentFile && created?.id) {

        try {

          await uploadCommentImage("public", created.id, commentFile);

        } catch (photoError) {

          photoWarning = ` 다만 사진은 첨부하지 못했습니다: ${photoError instanceof Error ? photoError.message : "알 수 없는 오류"}`;

        }

      }

      setCommentText("");

      setReplyTo(null);

      pickCommentImage(null);

      await loadComments(selectedPost.id);

      refreshPosts();

      setMessage(`${config.commentLabel}이 등록되었습니다.${photoWarning}`);

    } catch (error) {

      setErrorMessage(

        error instanceof Error

          ? error.message

          : `${config.commentLabel} 등록 실패`

      );

    } finally {

      setCommentSaving(false);

    }

  }

  async function deleteComment(comment: Comment) {

    if (deletingId || !selectedPost) return;

    if (comment.author_id !== userId) {

      setErrorMessage(

        `본인이 작성한 ${config.commentLabel}만 삭제할 수 있습니다.`

      );

      return;

    }

    if (!window.confirm(

      comments.some((item) => item.parent_id === comment.id)

        ? `${config.commentLabel}을 삭제하시겠습니까? 달린 대댓글도 함께 삭제됩니다.`

        : `${config.commentLabel}을 삭제하시겠습니까?`

    )) {

      return;

    }

    setDeletingId(comment.id);

    setErrorMessage("");

    setMessage("");

    try {

      const supabase = createClient();

      const { data: auth, error: authError } =

        await supabase.auth.getUser();

      if (

        authError ||

        !auth.user ||

        auth.user.id !== comment.author_id

      ) {

        throw new Error(

          "본인 계정으로 다시 로그인해 주세요."

        );

      }

      if (commentImages[comment.id]) {

        // 사진 연결을 먼저 해제해야 Storage 파일을 함께 정리할 수 있다.
        await removeCommentImage("public", comment.id);

      }

      const { data, error } = await supabase

        .from("comments")

        .delete()

        .eq("id", comment.id)

        .eq("author_id", auth.user.id)

        .select("id");

      if (error) throw error;

      if (!data || data.length !== 1) {

        throw new Error(

          `삭제된 ${config.commentLabel}이 없습니다. 권한 또는 ${config.commentLabel} 상태를 확인해 주세요.`

        );

      }

      await loadComments(selectedPost.id);

      refreshPosts();

      void requestFileCleanup();

      setMessage(`${config.commentLabel}이 삭제되었습니다.`);

    } catch (error) {

      setErrorMessage(

        error instanceof Error

          ? error.message

          : `${config.commentLabel} 삭제 실패`

      );

    } finally {

      setDeletingId(null);

    }

  }

  // 우측 사이드바 글쓰기 버튼(?write=1)이 이 게시판의 기존 작성 화면을 열게 한다. 위 '+ 글쓰기' 버튼과 같은 초기화를 하되 토글하지 않는다.
  const openWriteForm = useCallback(() => {
    setSelectedPost(null);
    setEditingPost(false);
    setAttachments([]);
    setNewFiles([]);
    setWriting(true);
    setErrorMessage("");
    setMessage("");
  }, []);
  useWriteRequest(Boolean(userId), openWriteForm);

  return (

    <main className="py-6">

      <div className="w-full rounded-2xl bg-white p-6 shadow-sm md:p-10">

        <Link

          href="/"

          className="text-sm font-medium text-blue-600"

        >

          ← {BRAND_NAME} 홈

        </Link>

        <p className="mt-6 text-sm font-medium text-blue-600">

          {BRAND_NAME} / 커뮤니티

        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">

          <div>

            <h1 className="text-3xl font-bold text-gray-900">

              {config.name}

            </h1>

            <p className="mt-3 text-gray-500">

              {config.description}

            </p>

          </div>

          {userId ? (

            <button

              type="button"

              onClick={() => {

                setSelectedPost(null);

                setEditingPost(false);

                setAttachments([]);

                setNewFiles([]);

                setWriting(!writing);

                setErrorMessage("");

                setMessage("");

              }}

              className="rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white"

            >

              {writing ? "글쓰기 취소" : "+ 글쓰기"}

            </button>

          ) : (

            <Link

              href="/auth"

              className="rounded-xl bg-blue-600 px-5 py-3 font-semibold text-white"

            >

              로그인하고 글쓰기

            </Link>

          )}

        </div>

        {message && (

          <p

            role="status"

            className="mt-6 rounded-xl bg-green-50 p-4 text-sm text-green-700"

          >

            {message}

          </p>

        )}

        {bodyRetry && selectedPost?.id === bodyRetry.postId && (
          <button
            type="button"
            onClick={() => void retryBodyImages()}
            disabled={bodyRetrying}
            className="mt-3 min-h-11 rounded-xl border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-800 disabled:opacity-50"
          >
            {bodyRetrying ? "연결 중..." : "본문 이미지 다시 연결"}
          </button>
        )}

        {errorMessage && (

          <p

            role="alert"

            className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700"

          >

            {errorMessage}

          </p>

        )}

        {query.error && (
          <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">{query.error}</p>
        )}

        {listError && !listPending && loadedListKey === listQueryKey && (
          <p role="alert" className="mt-6 rounded-xl bg-red-50 p-4 text-sm text-red-700">
            목록 조회 실패: {listError}
          </p>
        )}

        {/* 글쓰기 */}

        {writing && (

          <form

            onSubmit={createPost}

            className="mt-8 rounded-xl border border-gray-200 p-5"

          >

            <h2 className="mb-5 text-xl font-bold">

              {config.writeTitle}

            </h2>

            {config.writeNotice && (
              <p className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-800">{config.writeNotice}</p>
            )}

            {config.categories && (
              <div className="mb-4">
                <FreeBoardCategoryFields
                  value={newCategory}
                  onChange={setNewCategory}
                  disabled={saving}
                  showErrors={newCategoryErrors}
                />
              </div>
            )}

            <input

              type="text"

              maxLength={100}

              required

              placeholder={config.titlePlaceholder}

              value={title}

              onChange={(e) => setTitle(e.target.value)}

              className="mb-4 w-full rounded-lg border border-gray-300 p-3"

            />

            <RichTextEditor

              key={newEditorKey}

              id="new-post-content"

              label="내용"

              initialDoc={plainTextToRichDoc("")}

              draftKey={`new:${config.boardType}:${userId}`}

              disabled={saving}

                            allowImages={config.bodyImages}

              allowVideo

              onChange={(doc, text, fullDoc) => {

                setNewDoc(doc);

                setNewDocFull(fullDoc ?? doc);

                setContent(text);

              }}

            />

            {pollsAllowedForBoard(config.boardType) ? (

              <PollCreateFields value={newPoll} onChange={setNewPoll} idPrefix="new-poll" disabled={saving} />

            ) : null}

            {attachmentPicker("new")}

            <div className="mt-4 flex justify-end">

              <button

                type="submit"

                disabled={saving}

                className="rounded-lg bg-blue-600 px-6 py-3 font-semibold text-white disabled:opacity-50"

              >

                {saving ? "등록 중..." : "등록하기"}

              </button>

            </div>

          </form>

        )}

        {/* 게시글 상세보기 */}

        {!writing && selectedPost && (

          <section className="mt-8">

            <button

              type="button"

              onClick={() => {

                setSelectedPost(null);

                setEditingPost(false);

                setAttachments([]);

                setComments([]);

                setMessage("");

                setErrorMessage("");

                setSearchParams((params) => {
                  params.delete("post");
                  return params;
                }, "replace");

              }}

              className="mb-5 text-sm font-medium text-blue-600"

            >

              ← 목록으로

            </button>

            <div className="rounded-xl border border-gray-200 p-6">

              {config.categories && (
                <p className="mb-3 text-sm font-medium text-blue-600">
                  {categoryLabel(config, selectedPost)}
                </p>
              )}

              <div className="flex flex-wrap items-start justify-between gap-3">

                <h2 className="text-2xl font-bold text-gray-900">

                  {selectedPost.title}

                </h2>

                {userId && selectedPost.author_id !== userId && (
                  <ReportMenu targetType="post" targetId={selectedPost.id} />
                )}

                {userId && selectedPost.author_id === userId && (

                  <div className="flex gap-2">

                    <button

                      type="button"

                      onClick={() =>

                        editingPost

                          ? setEditingPost(false)

                          : beginEditPost(selectedPost)

                      }

                      disabled={editSaving || postDeleting}

                      className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 disabled:opacity-50"

                    >

                      {editingPost ? "수정 취소" : "수정"}

                    </button>

                    <button

                      type="button"

                      onClick={deleteOwnPost}

                      disabled={editSaving || postDeleting}

                      className="rounded-lg border border-red-200 px-3 py-2 text-sm text-red-600 disabled:opacity-50"

                    >

                      {postDeleting ? "삭제 중..." : "삭제"}

                    </button>

                  </div>

                )}

              </div>

              <div className="mt-3 flex flex-wrap gap-3 text-sm text-gray-500">

                <Link

                  href={`/profile/${selectedPost.author_id}`}

                  className="hover:text-blue-600 hover:underline"

                >

                  <AuthorChip userId={selectedPost.author_id} name={authorName(selectedPost.author_id)} />

                </Link>

                <span>

                  {formatDate(selectedPost.created_at)}

                </span>

              </div>

<FollowButton targetUserId={selectedPost.author_id} />

              {editingPost ? (

                <form

                  onSubmit={saveEditedPost}

                  className="mt-6 space-y-4 border-t border-gray-200 pt-6"

                >

                  {config.categories && selectedPost.category === null && selectedPost.subcategory === null && (
                    <p className="text-sm text-gray-600">
                      기존 무분류 글입니다. 수정 저장 시 주제를 직접 선택해 주세요.
                    </p>
                  )}
                  {config.categories && (
                    <FreeBoardCategoryFields
                      value={editCategory}
                      onChange={setEditCategory}
                      disabled={editSaving || postDeleting}
                      showErrors={editCategoryErrors}
                    />
                  )}

                  <label className="block text-sm font-semibold text-gray-800">

                    제목

                    <input

                      type="text"

                      value={editTitle}

                      onChange={(e) => setEditTitle(e.target.value)}

                      maxLength={100}

                      required

                      className="mt-2 w-full rounded-lg border border-gray-300 p-3 font-normal"

                    />

                  </label>

                  <label className="block text-sm font-semibold text-gray-800">

                    내용

                    <RichTextEditor

                      id={`edit-post-content-${selectedPost.id}`}

                      label="내용"

                      initialDoc={editInitialDoc}

                      draftKey={`edit:${selectedPost.id}`}

                      disabled={editSaving}

                                            allowImages={config.bodyImages}

                      allowVideo

                      onChange={(doc, text, fullDoc) => {

                        setEditDoc(doc);

                        setEditDocFull(fullDoc ?? doc);

                        setEditContent(text);

                      }}

                    />

                  </label>

                  {attachmentPicker("edit")}

                  <div className="flex justify-end">

                    <button

                      type="submit"

                      disabled={editSaving || postDeleting || attachmentSaving || !editTitle.trim() || !editContent.trim()}

                      className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"

                    >

                      {editSaving ? "저장 중..." : "수정 저장"}

                    </button>

                  </div>

                </form>

              ) : selectedRich?.id === selectedPost.id && sanitizeRichDoc(selectedRich.doc) ? (

                <div className="mt-6 min-h-40 border-t border-gray-200 pt-6 text-gray-800">

                  <RichContentView doc={selectedRich.doc} />

                </div>

              ) : (

                <div className="mt-6 min-h-40 whitespace-pre-wrap border-t border-gray-200 pt-6 leading-8 text-gray-800">

                  {selectedPost.content}

                </div>

              )}

              {pollsAllowedForBoard(config.boardType) ? (

                <PollPanel key={selectedPost.id} kind="public" postId={selectedPost.id} reloadKey={pollReload} />

              ) : null}

              <PostLikeButton postId={selectedPost.id} />

              {attachmentList(selectedPost)}

            </div>

            {/* 댓글 영역 */}

            <div className="mt-8">

              <div className="flex items-center justify-between border-b border-gray-200 pb-4">

                <h3 className="text-xl font-bold text-gray-900">

                  {config.commentLabel}

                </h3>

                <span className="text-sm text-gray-500">

                  {comments.length}개 표시

                </span>

              </div>

              {commentLoading ? (

                <p className="py-8 text-center text-gray-400">

                  {config.commentLabel}을 불러오는 중...

                </p>

              ) : comments.length === 0 ? (

                <p className="py-8 text-center text-gray-400">

                  아직 {config.commentLabel}이 없습니다.

                </p>

              ) : (

                <div className="divide-y divide-gray-100">

                  {orderedComments.map((comment) => (

                    <div

                      key={comment.id}

                                        className={comment.parent_id ? "ml-5 border-l-2 border-gray-100 py-4 pl-4 sm:ml-10" : "py-5"}

                    >

                      <div className="flex items-center justify-between gap-3">

                        <div className="flex flex-wrap items-center gap-2">

                          <Link

                            href={`/profile/${comment.author_id}`}

                            className="font-semibold text-gray-900 hover:text-blue-600 hover:underline"

                          >

                            <AuthorChip userId={comment.author_id} name={authorName(comment.author_id)} />

                          </Link>

                          <span className="text-xs text-gray-400">

                            {formatDate(comment.created_at)}

                          </span>

                        </div>

                        {userId && comment.author_id !== userId && (
                          <ReportMenu targetType="comment" targetId={comment.id} />
                        )}

                        {comment.author_id === userId && (

                          <button

                            type="button"

                            disabled={deletingId !== null}

                            onClick={() =>

                              deleteComment(comment)

                            }

                            className="text-xs text-red-500 disabled:opacity-50"

                          >

                            {deletingId === comment.id

                              ? "삭제 중..."

                              : "삭제"}

                          </button>

                        )}

                      </div>

                      {editingCommentId === comment.id ? (

                        <div className="mt-3">

                          <textarea

                            value={editingText}

                            onChange={(e) => setEditingText(e.target.value)}

                            maxLength={2000}

                            rows={3}

                            aria-label={`${config.commentLabel} 수정`}

                            className="w-full rounded-lg border border-gray-300 bg-white p-3"

                          />

                          <div className="mt-2 flex gap-2">

                            <button

                              type="button"

                              disabled={editSavingId !== null || !editingText.trim()}

                              onClick={() => void saveCommentEdit(comment)}

                              className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50"

                            >

                              {editSavingId === comment.id ? "저장 중..." : "수정 저장"}

                            </button>

                            <button

                              type="button"

                              onClick={() => {
                                setEditingCommentId(null);
                                setEditingText("");
                              }}

                              className="min-h-11 rounded-lg px-3 text-sm text-gray-600"

                            >

                              취소

                            </button>

                          </div>

                        </div>

                      ) : (

                      <p className="mt-3 whitespace-pre-wrap break-words leading-7 text-gray-700">

                        {comment.content}

                        {comment.edited_at ? <span className="ml-2 text-xs text-gray-400">(수정됨)</span> : null}

                      </p>

                      )}

                      {commentImages[comment.id] && (

                        <div className="mt-3">

                          <StoredImage bucket={COMMENT_IMAGE_BUCKETS.public} path={commentImages[comment.id]} alt="댓글 사진" align="left" className="w-full max-w-xs" />

                        </div>

                      )}

                                                {userId && editingCommentId !== comment.id && (

                                                  <div className="mt-2 flex flex-wrap gap-1 text-sm">

                                                    {!comment.parent_id && (

                                                      <button

                                                        type="button"

                                                        onClick={() => startReply(comment)}

                                                        className="min-h-11 rounded-lg px-3 font-semibold text-blue-600"

                                                      >

                                                        답글

                                                      </button>

                                                    )}

                                                    {comment.author_id === userId && (

                                                      <button

                                                        type="button"

                                                        onClick={() => {
                                                          setEditingCommentId(comment.id);
                                                          setEditingText(comment.content);
                                                        }}

                                                        className="min-h-11 rounded-lg px-3 text-gray-600"

                                                      >

                                                        수정

                                                      </button>

                                                    )}

                                                  </div>

                                                )}

                    </div>

                  ))}

                </div>

              )}

              {/* 댓글 작성 */}

              {userId ? (

                <form

                  onSubmit={createComment}

                  className="mt-6 rounded-xl bg-gray-50 p-5"

                >

                  <label

                    htmlFor="comment"

                    className="font-semibold text-gray-800"

                  >

                    {config.commentLabel} 작성

                  </label>

                  {replyTarget && (

                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-sm text-gray-700">

                      <span className="truncate">

                        {authorName(replyTarget.author_id)}님의 {config.commentLabel}에 답글을 작성합니다.

                      </span>

                      <button

                        type="button"

                        onClick={() => setReplyTo(null)}

                        className="min-h-11 shrink-0 px-2 text-red-600"

                      >

                        답글 취소

                      </button>

                    </div>

                  )}

                  <textarea

                    id="comment"

                    value={commentText}

                    onChange={(e) =>

                      setCommentText(e.target.value)

                    }

                    maxLength={2000}

                    rows={4}

                    required

                    placeholder="의견을 남겨주세요."

                    className="mt-3 w-full rounded-lg border border-gray-300 bg-white p-3"

                  />

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">

                    <div className="flex flex-wrap items-center gap-3">

                      <input

                        ref={commentFileInput}

                        type="file"

                        accept={COMMENT_IMAGE_ACCEPT}

                        className="sr-only"

                        aria-label="댓글 사진 선택"

                        onChange={(e) => pickCommentImage(e.target.files?.[0] ?? null)}

                      />

                      <button

                        type="button"

                        onClick={() => commentFileInput.current?.click()}

                        disabled={commentSaving}

                        className="min-h-11 rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 disabled:opacity-50"

                      >

                        사진 첨부

                      </button>

                      {commentPreview && (

                        <div className="flex items-center gap-2">

                          {/* eslint-disable-next-line @next/next/no-img-element */}

                          <img src={commentPreview} alt="첨부할 사진 미리보기" className="h-16 w-16 rounded-md border border-gray-200 object-cover" />

                          <button

                            type="button"

                            onClick={() => pickCommentImage(null)}

                            className="min-h-11 rounded-lg px-3 text-sm text-red-600"

                          >

                            첨부 취소

                          </button>

                        </div>

                      )}

                    </div>

                    <button

                      type="submit"

                      disabled={

                        commentSaving ||

                        !commentText.trim()

                      }

                      className="rounded-lg bg-blue-600 px-5 py-3 font-semibold text-white disabled:opacity-50"

                    >

                      {commentSaving

                        ? "등록 중..."

                        : `${config.commentLabel} 등록`}

                    </button>

                  </div>

                </form>

              ) : (

                <Link

                  href="/auth"

                  className="mt-6 block rounded-xl bg-gray-50 p-5 text-center text-blue-600"

                >

                  로그인 후 {config.commentLabel} 작성하기

                </Link>

              )}

            </div>

          </section>

        )}

        {/* 게시글 목록 */}

        {!writing && !selectedPost && (

          <section className="mt-8">

            <div className="mb-6">
              {query.value ? (
                <>
                  {config.categories && (
                    <FreeBoardCategoryTabs
                      value={query.value.filters}
                      onChange={changeFilters}
                      disabled={listPending}
                    />
                  )}
                </>
              ) : (
                <button type="button" onClick={resetQuery} className="min-h-11 text-sm font-medium text-blue-600">
                  조회 조건 초기화
                </button>
              )}
            </div>

            <form onSubmit={submitSearch} className="mb-6 flex flex-wrap gap-2" role="search">

              <input

                type="search"

                aria-label={config.searchLabel}

                placeholder="제목 또는 내용으로 검색"

                key={searchedTerm}

                name="q"

                defaultValue={searchedTerm}

                maxLength={100}

                className="min-w-48 flex-1 rounded-lg border border-gray-300 px-4 py-3 text-sm"

              />

              <button

                type="submit"

                disabled={listPending}

                className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"

              >

                {listPending && searchedTerm ? "검색 중..." : "검색"}

              </button>

              {searchedTerm && (

                <button

                  type="button"

                  onClick={clearSearch}

                  className="rounded-lg border border-gray-300 px-4 py-3 text-sm text-gray-700"

                >

                  검색 해제

                </button>

              )}

            </form>

            <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-gray-900 pb-4">

              <h2 className="min-w-0 break-words font-bold text-gray-900">

                {searchedTerm ? `검색 결과: ${searchedTerm}` : "게시글 목록"}

              </h2>

              <span className="text-sm text-gray-500">

                {listPending ? "조회 중..." : listFailed || query.error ? "조회 실패" : `총 ${totalPosts}개 · ${listPage}/${listTotalPages}페이지`}

              </span>

            </div>

            <GlobalNotices />

            {listPending ? (

              <p role="status" className="py-16 text-center text-gray-400">

                게시글을 불러오는 중입니다.

              </p>

            ) : listFailed || query.error ? (

              <div role="alert" className="py-16 text-center text-red-600">

                <p>

                  {query.error
                    ? "조회 조건을 확인하거나 초기화해 주세요."
                    : "게시글을 불러오지 못했습니다."}

                </p>

                {!query.error && (

                  <button

                    type="button"

                    onClick={refreshPosts}

                    className="mt-4 min-h-11 rounded-lg border border-red-200 bg-white px-4 text-sm font-semibold text-red-600"

                  >

                    다시 시도

                  </button>

                )}

              </div>

            ) : posts.length === 0 ? (

              <p className="py-16 text-center text-gray-400">

                {searchedTerm

                  ? "검색 결과가 없습니다. 다른 검색어를 입력해 보세요."

                  : query.value?.filters.category
                    ? "선택한 분류의 게시글이 없습니다."
                    : config.emptyMessage}

              </p>

            ) : (

              <div className="divide-y divide-gray-100">

{buildInfeedRows(posts, (listPage - 1) * POSTS_PER_PAGE).map((row) => {
  if (row.type === "ad") return <InfeedAdRow key={`infeed-ad-${row.slot}`} slot={row.slot} className="border-b border-gray-100 py-4" />;
  const post = row.post;
  return (

  <div

    key={post.id}

    className="border-b border-gray-100 py-5"

  >

    <button

      type="button"

      onClick={() => openPost(post)}

      className="w-full text-left hover:opacity-75"

    >

      {config.categories && (
        <p className="mb-2 text-xs font-medium text-blue-600">{categoryLabel(config, post)}</p>
      )}

      <h3 className="font-semibold text-gray-900">

        {post.title}

      </h3>

      <p className="mt-2 line-clamp-2 whitespace-pre-wrap break-words text-sm text-gray-600">

        {post.content}

      </p>

    </button>

    <div className="mt-3 flex flex-wrap gap-3 text-sm text-gray-500">

      <Link

        href={`/profile/${post.author_id}`}

        className="hover:text-blue-600 hover:underline"

      >

        <AuthorChip userId={post.author_id} name={authorName(post.author_id)} />

      </Link>

      <span>{formatDate(post.created_at)}</span>

    </div>

    <div className="mt-2 flex items-center gap-5">

      <button

        type="button"

        onClick={() => openPost(post)}

        className="inline-flex items-center gap-2 text-sm text-gray-500 hover:text-blue-600"

      >

        <span>💬</span>

        <span>

          {commentCounts[post.id] ?? 0}

        </span>

      </button>

      <PostLikeButton postId={post.id} />

    </div>

  </div>

);})}

              </div>

            )}

            {!listPending && !listFailed && !query.error && (

              <Pagination

                page={listPage}

                totalPages={listTotalPages}

                onPageChange={changeListPage}

              />

            )}

          </section>

        )}

      </div>

    </main>

  );

}
