"use client";

import { Mark, mergeAttributes, Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import StoredImage from "@/components/StoredImage";
import VideoEmbed from "@/components/VideoEmbed";
import { asTextColor, IMAGE_ALIGNS, IMAGE_SIZES, isValidVideo, type ImageAlign, type ImageSize } from "@/lib/richContent";

const SIZE_LABEL: Record<ImageSize, string> = { small: "작게", medium: "보통", large: "크게" };
const ALIGN_LABEL: Record<ImageAlign, string> = { left: "왼쪽", center: "가운데", right: "오른쪽" };

const controlClass = (active: boolean) =>
  `min-h-11 rounded border px-2 text-xs font-semibold sm:min-h-8 ${active ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-300 bg-white text-slate-700"}`;

function ImageView({ node, selected, updateAttributes, deleteNode, editor }: NodeViewProps) {
  const { path, pendingId, size, align } = node.attrs as { path: string | null; pendingId: string | null; size: ImageSize; align: ImageAlign };
  return (
    <NodeViewWrapper className={`my-2 rounded-md ${selected ? "ring-2 ring-blue-500" : ""}`} data-drag-handle>
      <StoredImage bucket="post-attachments" path={path} pendingId={pendingId} size={size} align={align} alt="본문 이미지" />
      {editor.isEditable ? (
        <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-label="이미지 설정" contentEditable={false}>
          {IMAGE_SIZES.map((value) => (
            <button key={value} type="button" aria-pressed={size === value} className={controlClass(size === value)} onClick={() => updateAttributes({ size: value })}>
              {SIZE_LABEL[value]}
            </button>
          ))}
          <span className="mx-1 h-4 border-l border-slate-300" aria-hidden="true" />
          {IMAGE_ALIGNS.map((value) => (
            <button key={value} type="button" aria-pressed={align === value} className={controlClass(align === value)} onClick={() => updateAttributes({ align: value })}>
              {ALIGN_LABEL[value]}
            </button>
          ))}
          <button type="button" className={`${controlClass(false)} ml-auto text-red-700`} onClick={() => deleteNode()}>
            삭제
          </button>
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

function VideoView({ node, selected, deleteNode, editor }: NodeViewProps) {
  const { provider, id } = node.attrs as { provider: string; id: string };
  return (
    <NodeViewWrapper className={`my-2 rounded-md ${selected ? "ring-2 ring-blue-500" : ""}`} data-drag-handle>
      {isValidVideo(provider, id) ? <VideoEmbed provider={provider} id={id} /> : null}
      {editor.isEditable ? (
        <div className="mt-1" contentEditable={false}>
          <button type="button" className={`${controlClass(false)} text-red-700`} onClick={() => deleteNode()}>
            동영상 삭제
          </button>
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

// 위 노드는 붙여넣기 HTML 에서 해석되지 않으므로(규칙 없음) 외부 <img>·<iframe> 은 버려진다.
export const RichImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return { path: { default: null }, pendingId: { default: null }, size: { default: "medium" }, align: { default: "center" } };
  },
  parseHTML() {
    return [];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-rich-image": "" }, { "data-size": HTMLAttributes.size, "data-align": HTMLAttributes.align })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});

export const RichVideo = Node.create({
  name: "video",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return { provider: { default: "youtube" }, id: { default: "" } };
  },
  parseHTML() {
    return [];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-rich-video": "" }, { "data-provider": HTMLAttributes.provider })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(VideoView);
  },
});

// 글자색 마크. 고정 팔레트 값(asTextColor)만 받으며, 붙여넣은 HTML 의 임의 색·style 은 읽지 않는다.
export const RichTextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) => asTextColor(element.getAttribute("data-text-color")),
        renderHTML: (attributes) => {
          const color = asTextColor(attributes.color);
          return color ? { "data-text-color": color, style: `color: ${color}` } : {};
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-text-color]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});