import type { ReactNode } from "react";
import StoredImage from "@/components/StoredImage";
import VideoEmbed from "@/components/VideoEmbed";
import { asTextColor, isSafeLinkHref, sanitizeRichDoc, type RichNode } from "@/lib/richContent";

function renderInline(node: RichNode, key: number): ReactNode {
  if (node.type === "hardBreak") return <br key={key} />;
  let out: ReactNode = node.text ?? "";
  // 색은 고정 팔레트 값일 때만 적용한다(asTextColor). 링크는 자체 파란색 클래스가 있어 색을 직접 지정한다.
  const colorMark = (node.marks ?? []).find((mark) => mark.type === "textColor");
  const color = colorMark && colorMark.type === "textColor" ? asTextColor(colorMark.attrs.color) : null;
  for (const mark of node.marks ?? []) {
    if (mark.type === "bold") out = <strong>{out}</strong>;
    else if (mark.type === "italic") out = <em>{out}</em>;
    else if (mark.type === "underline") out = <u>{out}</u>;
    else if (mark.type === "strike") out = <s>{out}</s>;
    else if (mark.type === "link" && isSafeLinkHref(mark.attrs.href)) {
      out = (
        <a href={mark.attrs.href} target="_blank" rel="noopener noreferrer nofollow ugc" style={color ? { color } : undefined} className="text-blue-700 underline break-all">
          {out}
        </a>
      );
    }
  }
  return <span key={key} style={color ? { color } : undefined}>{out}</span>;
}

function renderNode(node: RichNode, key: number): ReactNode {
  const children = node.content ?? [];
  switch (node.type) {
    case "paragraph":
      return <p key={key} className="min-h-[1.5em]">{children.map(renderInline)}</p>;
    case "heading":
      return node.attrs?.level === 3
        ? <h3 key={key} className="mt-3 text-base font-bold">{children.map(renderInline)}</h3>
        : <h2 key={key} className="mt-4 text-lg font-bold">{children.map(renderInline)}</h2>;
    case "bulletList":
      return <ul key={key} className="list-disc space-y-1 pl-6">{children.map(renderNode)}</ul>;
    case "orderedList":
      return <ol key={key} start={node.attrs?.start} className="list-decimal space-y-1 pl-6">{children.map(renderNode)}</ol>;
    case "listItem":
      return <li key={key}>{children.map(renderNode)}</li>;
    case "blockquote":
      return <blockquote key={key} className="border-l-4 border-slate-300 pl-3 text-slate-600">{children.map(renderNode)}</blockquote>;
    case "image":
      return node.attrs?.path ? (
        <StoredImage key={key} bucket="post-attachments" path={node.attrs.path} size={node.attrs.size} align={node.attrs.align} alt="본문 이미지" />
      ) : null;
    case "video":
      return node.attrs?.provider && node.attrs.id ? <VideoEmbed key={key} provider={node.attrs.provider} id={node.attrs.id} /> : null;
    default:
      return null;
  }
}

// 저장된 JSON도 표시 직전에 다시 허용 목록으로 정리하며, HTML 문자열은 만들지 않는다.
export default function RichContentView({ doc, className = "" }: { doc: unknown; className?: string }) {
  const clean = sanitizeRichDoc(doc);
  if (!clean) return null;
  return <div className={`space-y-2 break-words text-sm leading-7 ${className}`}>{clean.content.map(renderNode)}</div>;
}
