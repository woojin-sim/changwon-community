import { richDocToText, sanitizeRichDoc, type RichDoc } from "@/lib/richContent";

// 글쓰기 임시저장: 이 브라우저의 localStorage 에만 저장하며 서버로 보내지 않는다. 본문 JSON 외에 개인정보를 넣지 않는다.
const DRAFT_PREFIX = "changwon-community:editor-draft:";

export function readRichDraft(key: string): RichDoc | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_PREFIX + key);
    return raw ? sanitizeRichDoc(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeRichDraft(key: string, doc: RichDoc | null) {
  try {
    if (doc && richDocToText(doc)) window.localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(doc));
    else window.localStorage.removeItem(DRAFT_PREFIX + key);
  } catch {
    // 저장소를 쓸 수 없는 환경에서는 임시저장만 건너뛴다.
  }
}

export function clearRichDraft(key: string) {
  try {
    window.localStorage.removeItem(DRAFT_PREFIX + key);
  } catch {
    // 무시
  }
}
