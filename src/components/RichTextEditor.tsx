"use client";

import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Check,
  ChevronDown,
  Heading,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Palette,
  Quote,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
  Video as VideoIcon,
  type LucideIcon,
} from "lucide-react";
import { RichImage, RichTextColor, RichVideo } from "@/components/richMediaExtensions";
import { asTextColor, DEFAULT_TEXT_COLOR, isSafeLinkHref, parseVideoUrl, RICH_LIMITS, richDocToText, sanitizeRichDoc, TEXT_COLORS, type RichDoc } from "@/lib/richContent";
import { clearRichDraft, readRichDraft, writeRichDraft } from "@/lib/richDraft";
import { BODY_IMAGE_ACCEPT, registerPendingImage, validateBodyImage } from "@/lib/richImages";

const DRAFT_DELAY_MS = 800;

type Props = {
  id: string;
  label: string;
  initialDoc: RichDoc;
  draftKey: string;
  disabled?: boolean;
  // 본문 이미지(기존 첨부 시스템 사용 게시판 전용)와 동영상 임베드 사용 여부.
  allowImages?: boolean;
  allowVideo?: boolean;
  // fullDoc 은 아직 업로드되지 않은 이미지(pendingId)를 포함한다. 저장 시 업로드 후 경로로 치환해야 한다.
  onChange: (doc: RichDoc | null, text: string, fullDoc?: RichDoc | null) => void;
};

const NO_STATE = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  h2: false,
  h3: false,
  bullet: false,
  ordered: false,
  quote: false,
  link: false,
  color: null as string | null,
  canUndo: false,
  canRedo: false,
};

// 따뜻한 아이보리 바탕 + 절제된 블루 강조. 선택된 서식은 은은한 배경으로, 비활성은 흐리게 표시한다.
const buttonClass = (active: boolean) =>
  `inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-0.5 rounded-lg px-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:text-stone-300 sm:h-9 sm:min-w-9 ${
    active ? "bg-sky-100 text-sky-800" : "text-stone-600 hover:bg-stone-200/70 enabled:active:bg-stone-200"
  }`;

const menuClass = "absolute left-1 top-full z-20 mt-1 max-w-[calc(100%-0.5rem)] rounded-xl border border-stone-200 bg-white p-1 shadow-sm";
const dividerClass = "mx-1 hidden h-5 w-px bg-stone-200 sm:block";
const ICON = { size: 18, strokeWidth: 2, "aria-hidden": true } as const;

export default function RichTextEditor({ id, label, initialDoc, draftKey, disabled = false, allowImages = false, allowVideo = false, onChange }: Props) {
  const onChangeRef = useRef(onChange);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<"heading" | "color" | null>(null);
  const [pendingDraft, setPendingDraft] = useState<RichDoc | null>(() => {
    if (typeof window === "undefined") return null;
    const saved = readRichDraft(draftKey);
    return saved && richDocToText(saved) !== richDocToText(initialDoc) ? saved : null;
  });

  useEffect(() => {
    onChangeRef.current = onChange;
  });

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    content: initialDoc,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: false,
          linkOnPaste: false,
          isAllowedUri: (url) => isSafeLinkHref(url),
          HTMLAttributes: { rel: "noopener noreferrer nofollow ugc", target: "_blank" },
        },
      }),
      ...(allowImages ? [RichImage] : []),
      ...(allowVideo ? [RichVideo] : []),
      RichTextColor,
    ],
    editorProps: {
      attributes: {
        id,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        class:
          "min-h-56 w-full rounded-b-xl border border-stone-200 bg-white px-4 py-3 text-base leading-7 text-[#252525] outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:text-sm [&_blockquote]:border-l-4 [&_blockquote]:border-stone-300 [&_blockquote]:pl-3 [&_h2]:text-lg [&_h2]:font-bold [&_h3]:text-base [&_h3]:font-bold [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_a]:text-blue-700 [&_a]:underline",
      },
      // 붙여넣기는 스키마에 없는 서식(글꼴·색·이미지 등)이 자동으로 제거되며, 파일 붙여넣기는 막는다.
      handlePaste: (_view, event) => (event.clipboardData?.files.length ? true : false),
      handleDrop: () => true,
    },
    onUpdate: ({ editor: current }) => {
      const json = current.getJSON();
      const doc = sanitizeRichDoc(json);
      const fullDoc = sanitizeRichDoc(json, { keepPending: true });
      const text = doc ? richDocToText(doc) : "";
      // 본문 텍스트가 없는 글은 저장하지 않으므로(기존 규칙) 이미지·동영상만 있는 본문도 비어 있는 것으로 취급한다.
      onChangeRef.current(text ? doc : null, text, text ? fullDoc : null);
      if (draftTimer.current) clearTimeout(draftTimer.current);
      draftTimer.current = setTimeout(() => writeRichDraft(draftKey, text ? doc : null), DRAFT_DELAY_MS);
    },
  });

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(
    () => () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
    },
    []
  );

  // 드롭다운은 바깥 클릭·Esc 로 닫는다.
  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !toolbarRef.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  const editorState = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current?.isActive("bold") ?? false,
      italic: current?.isActive("italic") ?? false,
      underline: current?.isActive("underline") ?? false,
      strike: current?.isActive("strike") ?? false,
      h2: current?.isActive("heading", { level: 2 }) ?? false,
      h3: current?.isActive("heading", { level: 3 }) ?? false,
      bullet: current?.isActive("bulletList") ?? false,
      ordered: current?.isActive("orderedList") ?? false,
      quote: current?.isActive("blockquote") ?? false,
      link: current?.isActive("link") ?? false,
      color: asTextColor(current?.getAttributes("textColor").color),
      canUndo: current?.can().undo() ?? false,
      canRedo: current?.can().redo() ?? false,
    }),
  });

  if (!editor) {
    return <div className="min-h-56 rounded-xl border border-stone-200 bg-stone-50" aria-busy="true" />;
  }

  const state = editorState ?? NO_STATE;

  function toggleLink() {
    if (!editor) return;
    if (editor.isActive("link")) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const href = window.prompt("링크 주소(http://, https://, mailto: 만 가능)")?.trim();
    if (!href) return;
    if (!isSafeLinkHref(href)) {
      window.alert("http://, https:// 또는 mailto: 로 시작하는 주소만 넣을 수 있습니다.");
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }

  type Chain = ReturnType<typeof editor.chain>;
  type Tool = { key: string; label: string; Icon: LucideIcon; active: boolean; disabled?: boolean; action: (chain: Chain) => void };
  const tool = (t: Tool) => t;
  const inlineTools: Tool[] = [
    tool({ key: "bold", label: "굵게 (Ctrl+B)", Icon: Bold, active: state.bold, action: (c) => c.toggleBold().run() }),
    tool({ key: "italic", label: "기울임 (Ctrl+I)", Icon: Italic, active: state.italic, action: (c) => c.toggleItalic().run() }),
    tool({ key: "underline", label: "밑줄 (Ctrl+U)", Icon: UnderlineIcon, active: state.underline, action: (c) => c.toggleUnderline().run() }),
    tool({ key: "strike", label: "취소선 (Ctrl+Shift+S)", Icon: Strikethrough, active: state.strike, action: (c) => c.toggleStrike().run() }),
  ];
  const blockTools: Tool[] = [
    tool({ key: "bullet", label: "글머리표 목록", Icon: List, active: state.bullet, action: (c) => c.toggleBulletList().run() }),
    tool({ key: "ordered", label: "번호 목록", Icon: ListOrdered, active: state.ordered, action: (c) => c.toggleOrderedList().run() }),
    tool({ key: "quote", label: "인용문", Icon: Quote, active: state.quote, action: (c) => c.toggleBlockquote().run() }),
    tool({ key: "link", label: "링크", Icon: LinkIcon, active: state.link, action: () => toggleLink() }),
  ];
  const historyTools: Tool[] = [
    tool({ key: "undo", label: "실행 취소 (Ctrl+Z)", Icon: Undo2, active: false, disabled: !state.canUndo, action: (c) => c.undo().run() }),
    tool({ key: "redo", label: "다시 실행 (Ctrl+Shift+Z)", Icon: Redo2, active: false, disabled: !state.canRedo, action: (c) => c.redo().run() }),
  ];
  const apply = (item: Tool) => {
    setMenu(null);
    item.action(editor.chain().focus());
  };
  const keepSelection = (event: { preventDefault: () => void }) => event.preventDefault();
  const renderTool = (item: Tool) => (
    <button
      key={item.key}
      type="button"
      title={item.label}
      aria-label={item.label}
      aria-pressed={["undo", "redo"].includes(item.key) ? undefined : item.active}
      disabled={disabled || item.disabled}
      className={buttonClass(item.active)}
      onMouseDown={keepSelection}
      onClick={() => apply(item)}
    >
      <item.Icon {...ICON} />
    </button>
  );

  const headingActive = state.h2 || state.h3;
  const headingItems = [
    { label: "본문", active: !headingActive, run: (c: Chain) => c.setParagraph().run() },
    { label: "제목 2", active: state.h2, run: (c: Chain) => c.setHeading({ level: 2 }).run() },
    { label: "제목 3", active: state.h3, run: (c: Chain) => c.setHeading({ level: 3 }).run() },
  ];
  const colorItems = [{ name: "기본색", value: DEFAULT_TEXT_COLOR }, ...TEXT_COLORS];
  function applyColor(value: string) {
    if (!editor) return;
    setMenu(null);
    const chain = editor.chain().focus();
    if (value === DEFAULT_TEXT_COLOR) chain.unsetMark("textColor").run();
    else chain.setMark("textColor", { color: value }).run();
  }

  function countMedia(type: "image" | "video") {
    let count = 0;
    editor?.state.doc.descendants((node) => {
      if (node.type.name === type) count += 1;
    });
    return count;
  }

  function insertImages(files: FileList | null) {
    if (!editor || !files?.length) return;
    let count = countMedia("image");
    let notice: string | null = null;
    for (const file of Array.from(files)) {
      if (count >= RICH_LIMITS.maxImages) {
        notice = `본문 이미지는 최대 ${RICH_LIMITS.maxImages}장까지 넣을 수 있습니다.`;
        break;
      }
      const problem = validateBodyImage(file);
      if (problem) {
        notice = problem;
        continue;
      }
      editor.chain().focus().insertContent({ type: "image", attrs: { pendingId: registerPendingImage(file) } }).run();
      count += 1;
    }
    setMediaNotice(notice);
  }

  function insertVideo() {
    if (!editor) return;
    if (countMedia("video") >= RICH_LIMITS.maxVideos) {
      setMediaNotice(`동영상은 최대 ${RICH_LIMITS.maxVideos}개까지 넣을 수 있습니다.`);
      return;
    }
    const input = window.prompt("YouTube 또는 Vimeo 동영상 주소");
    if (!input) return;
    const video = parseVideoUrl(input);
    if (!video) {
      setMediaNotice("YouTube 또는 Vimeo 동영상 주소만 넣을 수 있습니다.");
      return;
    }
    setMediaNotice(null);
    editor.chain().focus().insertContent({ type: "video", attrs: video }).run();
  }

  return (
    <div className="rounded-md" data-rich-editor>
      {pendingDraft ? (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>이 브라우저에 임시 저장된 본문이 있습니다.</span>
          <button
            type="button"
            className="min-h-11 rounded border border-amber-400 bg-white px-3 sm:min-h-8"
            onClick={() => {
              editor.commands.setContent(pendingDraft);
              setPendingDraft(null);
            }}
          >
            복구
          </button>
          <button
            type="button"
            className="min-h-11 rounded border border-slate-300 bg-white px-3 sm:min-h-8"
            onClick={() => {
              clearRichDraft(draftKey);
              setPendingDraft(null);
            }}
          >
            버리기
          </button>
        </div>
      ) : null}
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="글 서식"
        className="relative flex flex-wrap items-center gap-0.5 rounded-t-xl border border-b-0 border-stone-200 bg-[#FBF8F3] p-1.5"
      >
        {inlineTools.map(renderTool)}
        <span className={dividerClass} aria-hidden="true" />
        <div className="contents">
          <button
            type="button"
            title="제목"
            aria-label="제목"
            aria-haspopup="menu"
            aria-expanded={menu === "heading"}
            aria-pressed={headingActive}
            disabled={disabled}
            className={buttonClass(headingActive)}
            onMouseDown={keepSelection}
            onClick={() => setMenu(menu === "heading" ? null : "heading")}
          >
            <Heading {...ICON} />
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="글자색"
            aria-label="글자색"
            aria-haspopup="menu"
            aria-expanded={menu === "color"}
            aria-pressed={state.color !== null}
            disabled={disabled}
            className={buttonClass(state.color !== null)}
            onMouseDown={keepSelection}
            onClick={() => setMenu(menu === "color" ? null : "color")}
          >
            <Palette {...ICON} style={state.color ? { color: state.color } : undefined} />
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
        <span className={dividerClass} aria-hidden="true" />
        {blockTools.map(renderTool)}
        <span className={dividerClass} aria-hidden="true" />
        {historyTools.map(renderTool)}
        {allowImages || allowVideo ? <span className={dividerClass} aria-hidden="true" /> : null}
        {allowImages ? (
          <>
            <button type="button" title="이미지 넣기" aria-label="본문에 이미지 넣기" disabled={disabled} className={buttonClass(false)} onMouseDown={keepSelection} onClick={() => fileInput.current?.click()}>
              <ImageIcon {...ICON} />
            </button>
            <input
              ref={fileInput}
              type="file"
              accept={BODY_IMAGE_ACCEPT}
              multiple
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => {
                insertImages(event.target.files);
                event.target.value = "";
              }}
            />
          </>
        ) : null}
        {allowVideo ? (
          <button type="button" title="동영상 넣기 (YouTube·Vimeo)" aria-label="동영상 넣기" disabled={disabled} className={buttonClass(false)} onMouseDown={keepSelection} onClick={insertVideo}>
            <VideoIcon {...ICON} />
          </button>
        ) : null}
        {menu === "heading" ? (
          <div role="menu" aria-label="제목" className={menuClass}>
            {headingItems.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitemradio"
                aria-checked={item.active}
                className={`flex min-h-11 w-full items-center justify-between gap-6 rounded-lg px-3 text-left text-sm sm:min-h-9 ${item.active ? "bg-sky-100 text-sky-800" : "text-stone-700 hover:bg-stone-100"}`}
                onMouseDown={keepSelection}
                onClick={() => {
                  setMenu(null);
                  item.run(editor.chain().focus());
                }}
              >
                {item.label}
                {item.active ? <Check size={16} aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        ) : null}
        {menu === "color" ? (
          <div role="menu" aria-label="글자색" className={`${menuClass} grid grid-cols-4 gap-1`}>
            {colorItems.map((item) => {
              const active = item.value === DEFAULT_TEXT_COLOR ? state.color === null : state.color === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  title={item.name}
                  aria-label={`글자색 ${item.name}`}
                  className={`flex h-11 w-11 items-center justify-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:h-9 sm:w-9 ${active ? "bg-sky-100" : "hover:bg-stone-100"}`}
                  onMouseDown={keepSelection}
                  onClick={() => applyColor(item.value)}
                >
                  <span className="flex h-6 w-6 items-center justify-center rounded-full text-white" style={{ backgroundColor: item.value }}>
                    {active ? <Check size={14} strokeWidth={3} aria-hidden="true" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {mediaNotice ? (
        <p role="alert" className="border-x border-stone-200 bg-amber-50 px-3 py-1 text-xs text-amber-900">
          {mediaNotice}
        </p>
      ) : null}
      <BubbleMenu editor={editor} options={{ placement: "top" }} className="flex gap-0.5 rounded-xl border border-stone-200 bg-white p-1 shadow-sm">
        {inlineTools.map(renderTool)}
        {renderTool(blockTools[3])}
      </BubbleMenu>      <EditorContent editor={editor} />
    </div>
  );
}
