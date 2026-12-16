// STEP 54: 리치 텍스트 본문(Tiptap JSON)의 허용 목록 검증·정리·텍스트 변환.
// 이 모듈은 import 없는 순수 코드여야 한다(테스트가 단독으로 로드한다). DB 검증(midhigh_rich_*)과 한도를 맞춘다.

export type RichMark =
  | { type: "bold" | "italic" | "underline" | "strike" }
  | { type: "link"; attrs: { href: string } }
  | { type: "textColor"; attrs: { color: TextColor } };

// 글자색 팔레트. 기본색(#252525)은 마크 없이 표현하며, 이 목록 밖의 값(임의 CSS·사용자 지정 색)은 저장하지 않는다.
export const DEFAULT_TEXT_COLOR = "#252525";
export const TEXT_COLORS = [
  { name: "빨강", value: "#D94B4B" },
  { name: "주황", value: "#DC8138" },
  { name: "초록", value: "#318663" },
  { name: "파랑", value: "#397BC0" },
  { name: "보라", value: "#8065B3" },
  { name: "회색", value: "#777777" },
] as const;
export type TextColor = (typeof TEXT_COLORS)[number]["value"];

export function asTextColor(value: unknown): TextColor | null {
  return typeof value === "string" ? (TEXT_COLORS.find((color) => color.value === value.toUpperCase())?.value ?? null) : null;
}

export const IMAGE_SIZES = ["small", "medium", "large"] as const;
export const IMAGE_ALIGNS = ["left", "center", "right"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export type ImageAlign = (typeof IMAGE_ALIGNS)[number];
export type VideoProvider = "youtube" | "vimeo";

export type RichNode = {
  type: string;
  text?: string;
  attrs?: {
    level?: number;
    start?: number;
    path?: string;
    pendingId?: string;
    size?: ImageSize;
    align?: ImageAlign;
    provider?: VideoProvider;
    id?: string;
  };
  marks?: RichMark[];
  content?: RichNode[];
};

export type RichDoc = { type: "doc"; content: RichNode[] };

export const RICH_LIMITS = {
  maxBytes: 262144,
  maxNodes: 5000,
  maxDepth: 20,
  maxTextChars: 20000,
  maxLinkChars: 2000,
  maxImages: 10,
  maxVideos: 5,
} as const;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// 본문 이미지는 기존 첨부 시스템의 저장 경로(<작성자>/<게시글>/<파일>.<확장자>)만 가리킬 수 있다. 외부 URL 은 허용하지 않는다.
export const RICH_IMAGE_PATH = new RegExp(`^${UUID}/${UUID}/${UUID}\\.(jpg|jpeg|png|webp)$`);
const PENDING_ID = new RegExp(`^${UUID}$`);
const VIDEO_ID: Record<VideoProvider, RegExp> = { youtube: /^[A-Za-z0-9_-]{11}$/, vimeo: /^[0-9]{6,12}$/ };

export function isValidVideo(provider: unknown, id: unknown): provider is VideoProvider {
  return (provider === "youtube" || provider === "vimeo") && typeof id === "string" && VIDEO_ID[provider].test(id);
}

// 허용된 동영상 서비스(YouTube·Vimeo)의 주소만 받아 서비스와 영상 ID 로 바꾼다. iframe·임의 HTML 은 받지 않는다.
export function parseVideoUrl(input: string): { provider: VideoProvider; id: string } | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  let found: { provider: VideoProvider; id: string } | null = null;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const id = parts[0] === "watch" ? url.searchParams.get("v") : parts[0] === "embed" || parts[0] === "shorts" ? parts[1] : null;
    if (id) found = { provider: "youtube", id };
  } else if (host === "youtu.be" && parts[0]) {
    found = { provider: "youtube", id: parts[0] };
  } else if (host === "vimeo.com" && parts.length === 1) {
    found = { provider: "vimeo", id: parts[0] };
  } else if (host === "player.vimeo.com" && parts[0] === "video" && parts[1]) {
    found = { provider: "vimeo", id: parts[1] };
  }
  return found && isValidVideo(found.provider, found.id) ? found : null;
}

export function videoEmbedUrl(provider: VideoProvider, id: string): string {
  return provider === "youtube"
    ? `https://www.youtube-nocookie.com/embed/${id}`
    : `https://player.vimeo.com/video/${id}?dnt=1`;
}

const SIMPLE_MARKS = new Set(["bold", "italic", "underline", "strike"]);
const BLOCK_CONTAINERS = new Set(["bulletList", "orderedList", "listItem", "blockquote"]);
const TEXT_BLOCKS = new Set(["paragraph", "heading"]);
const LINK_PATTERN = /^(https?:\/\/[^\s<>"']+|mailto:[^\s<>"']+)$/i;

export function isSafeLinkHref(value: unknown): value is string {
  return typeof value === "string" && value.length <= RICH_LIMITS.maxLinkChars && LINK_PATTERN.test(value);
}

export type SanitizeOptions = {
  // 아직 업로드되지 않은 이미지(pendingId)를 남긴다. 편집 화면 전용이며 저장에는 쓰지 않는다.
  keepPending?: boolean;
  // 업로드가 끝난 pendingId → 저장 경로. 여기에 없는 pendingId 이미지는 제거한다.
  resolve?: Record<string, string>;
};

type Budget = { nodes: number; chars: number; images: number; videos: number; options: SanitizeOptions };

function cleanMedia(node: { type: string; attrs?: Record<string, unknown> }, budget: Budget): RichNode | null {
  const attrs = node.attrs ?? {};
  if (node.type === "video") {
    if (!isValidVideo(attrs.provider, attrs.id)) return null;
    budget.videos += 1;
    return { type: "video", attrs: { provider: attrs.provider, id: attrs.id as string } };
  }
  const size = IMAGE_SIZES.find((value) => value === attrs.size) ?? "medium";
  const align = IMAGE_ALIGNS.find((value) => value === attrs.align) ?? "center";
  const pendingId = typeof attrs.pendingId === "string" && PENDING_ID.test(attrs.pendingId) ? attrs.pendingId : null;
  const path = typeof attrs.path === "string" ? attrs.path : pendingId ? budget.options.resolve?.[pendingId] : undefined;
  if (typeof path === "string" && RICH_IMAGE_PATH.test(path)) {
    budget.images += 1;
    return { type: "image", attrs: { path, size, align } };
  }
  if (pendingId && budget.options.keepPending) {
    budget.images += 1;
    return { type: "image", attrs: { pendingId, size, align } };
  }
  return null;
}

function cleanMarks(raw: unknown): RichMark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: RichMark[] = [];
  const seen = new Set<string>();
  for (const mark of raw) {
    if (typeof mark !== "object" || mark === null) continue;
    const type = (mark as { type?: unknown }).type;
    if (typeof type !== "string" || seen.has(type)) continue;
    if (SIMPLE_MARKS.has(type)) {
      seen.add(type);
      out.push({ type } as RichMark);
    } else if (type === "textColor") {
      const color = asTextColor(((mark as { attrs?: { color?: unknown } }).attrs ?? {}).color);
      if (color) {
        seen.add(type);
        out.push({ type: "textColor", attrs: { color } });
      }
    } else if (type === "link") {
      const href = ((mark as { attrs?: { href?: unknown } }).attrs ?? {}).href;
      if (isSafeLinkHref(href)) {
        seen.add(type);
        out.push({ type: "link", attrs: { href } });
      }
    }
  }
  return out.length ? out : undefined;
}

function cleanNode(raw: unknown, depth: number, budget: Budget, parentIsTextBlock: boolean): RichNode | null {
  if (typeof raw !== "object" || raw === null || depth > RICH_LIMITS.maxDepth) return null;
  const node = raw as { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; marks?: unknown; content?: unknown };
  if (typeof node.type !== "string") return null;
  if (++budget.nodes > RICH_LIMITS.maxNodes) return null;
  const children = Array.isArray(node.content) ? node.content : [];

  if (node.type === "text") {
    if (!parentIsTextBlock || typeof node.text !== "string" || node.text === "") return null;
    budget.chars += node.text.length;
    if (budget.chars > RICH_LIMITS.maxTextChars) return null;
    const marks = cleanMarks(node.marks);
    return marks ? { type: "text", text: node.text, marks } : { type: "text", text: node.text };
  }
  if (node.type === "hardBreak") return parentIsTextBlock ? { type: "hardBreak" } : null;
  if (node.type === "image" || node.type === "video") return parentIsTextBlock ? null : cleanMedia({ type: node.type, attrs: node.attrs }, budget);

  if (TEXT_BLOCKS.has(node.type)) {
    const content = children
      .map((child) => cleanNode(child, depth + 1, budget, true))
      .filter((child): child is RichNode => child !== null);
    const result: RichNode = { type: node.type };
    if (node.type === "heading") {
      const level = node.attrs?.level;
      result.attrs = { level: level === 3 ? 3 : 2 };
    }
    if (content.length) result.content = content;
    return result;
  }

  if (BLOCK_CONTAINERS.has(node.type)) {
    const allowed = (child: RichNode) =>
      node.type === "bulletList" || node.type === "orderedList" ? child.type === "listItem" : child.type !== "listItem";
    const content = children
      .map((child) => cleanNode(child, depth + 1, budget, false))
      .filter((child): child is RichNode => child !== null && allowed(child));
    if (!content.length) return null;
    const result: RichNode = { type: node.type, content };
    if (node.type === "orderedList") {
      const start = node.attrs?.start;
      if (typeof start === "number" && Number.isInteger(start) && start > 1 && start < 1000) result.attrs = { start };
    }
    return result;
  }
  return null;
}

// 허용되지 않은 노드·마크·속성은 제거하고, 한도를 넘거나 구조가 잘못되면 null을 돌려준다.
export function sanitizeRichDoc(input: unknown, options: SanitizeOptions = {}): RichDoc | null {
  if (typeof input !== "object" || input === null) return null;
  const doc = input as { type?: unknown; content?: unknown };
  if (doc.type !== "doc" || !Array.isArray(doc.content)) return null;
  const budget: Budget = { nodes: 0, chars: 0, images: 0, videos: 0, options };
  const content: RichNode[] = [];
  for (const child of doc.content) {
    const cleaned = cleanNode(child, 1, budget, false);
    if (cleaned === null || cleaned.type === "listItem") continue;
    content.push(cleaned);
  }
  // 한도를 넘은 내용은 조용히 잘라내지 않고 저장을 거절한다.
  if (budget.nodes > RICH_LIMITS.maxNodes || budget.chars > RICH_LIMITS.maxTextChars) return null;
  if (budget.images > RICH_LIMITS.maxImages || budget.videos > RICH_LIMITS.maxVideos) return null;
  if (!content.length) return null;
  const result: RichDoc = { type: "doc", content };
  if (JSON.stringify(result).length > RICH_LIMITS.maxBytes) return null;
  return result;
}

function inlineText(nodes: RichNode[] | undefined): string {
  if (!nodes) return "";
  return nodes.map((node) => (node.type === "hardBreak" ? "\n" : node.text ?? "")).join("");
}

function blockLines(node: RichNode, prefix: string, out: string[]) {
  if (TEXT_BLOCKS.has(node.type)) {
    const text = inlineText(node.content);
    text.split("\n").forEach((line, index) => out.push(index === 0 ? prefix + line : " ".repeat(prefix.length) + line));
    return;
  }
  const children = node.content ?? [];
  if (node.type === "blockquote") {
    children.forEach((child) => blockLines(child, `${prefix}> `, out));
  } else if (node.type === "bulletList" || node.type === "orderedList") {
    let number = node.attrs?.start ?? 1;
    for (const item of children) {
      const marker = node.type === "bulletList" ? "- " : `${number++}. `;
      const before = out.length;
      (item.content ?? []).forEach((child) => blockLines(child, prefix + marker, out));
      if (out.length === before) out.push(prefix + marker.trimEnd());
    }
  }
}

// DB가 content 열에 저장하는 순수 텍스트 파생본(목록·검색·나의 활동은 이 값을 사용한다).
export function richDocToText(doc: RichDoc): string {
  const out: string[] = [];
  doc.content.forEach((node) => blockLines(node, "", out));
  return out.join("\n").trim();
}

export function richDocIsEmpty(doc: unknown): boolean {
  const clean = sanitizeRichDoc(doc);
  return clean === null || richDocToText(clean) === "";
}

// 기존 일반 텍스트 글을 에디터에 불러올 때 쓰는 문서로 변환한다.
export function plainTextToRichDoc(text: string): RichDoc {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const content: RichNode[] = lines.map((line) => (line === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text: line }] }));
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
