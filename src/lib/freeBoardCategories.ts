export const FREE_BOARD_CATEGORIES = [
  { value: "information", label: "정보 공유" },
  { value: "daily", label: "일상 이야기" },
  { value: "empathy", label: "공감·위로" },
  { value: "concerns", label: "고민 나누기" },
  { value: "hobbies", label: "취미·여가" },
  { value: "thoughts", label: "생각 나누기" },
  { value: "small_wins", label: "소소한 자랑" },
] as const;

export const INFORMATION_TOPICS = [
  { value: "teaching", label: "수업" },
  { value: "assessment", label: "평가" },
  { value: "student_records", label: "생활기록부" },
  { value: "administration", label: "공문·행정" },
  { value: "employment", label: "복무·겸직" },
  { value: "class_management", label: "학급 운영" },
  { value: "other", label: "기타" },
] as const;

export type FreeBoardCategory = (typeof FREE_BOARD_CATEGORIES)[number]["value"];
export type InformationTopic = (typeof INFORMATION_TOPICS)[number]["value"];
type OtherCategory = Exclude<FreeBoardCategory, "information">;

export type FreeBoardClassification =
  | { category: "information"; topic: InformationTopic }
  | { category: OtherCategory; topic: null };

export type FreeBoardCategoryColumns =
  | { category: "information"; subcategory: InformationTopic }
  | { category: OtherCategory; subcategory: null };

export type FreeBoardFilters =
  | { category: "information"; topic: InformationTopic | null }
  | { category: OtherCategory | null; topic: null };

export type FreeBoardCategoryDraft = {
  category: string;
  topic: string;
};

type CategoryError = {
  field: "category" | "topic";
  message: string;
};

type CategoryResult<T> =
  | { value: T; error: null }
  | { value: null; error: CategoryError };

export function isFreeBoardCategory(value: unknown): value is FreeBoardCategory {
  return FREE_BOARD_CATEGORIES.some((item) => item.value === value);
}

export function isInformationTopic(value: unknown): value is InformationTopic {
  return INFORMATION_TOPICS.some((item) => item.value === value);
}

export function validateFreeBoardDraft(input: {
  category: unknown;
  topic: unknown;
}): CategoryResult<FreeBoardClassification> {
  if (!isFreeBoardCategory(input.category)) {
    return {
      value: null,
      error: { field: "category", message: "실제 게시글 주제를 선택해 주세요. 전체는 조회용입니다." },
    };
  }
  if (input.category === "information") {
    if (!isInformationTopic(input.topic)) {
      return {
        value: null,
        error: { field: "topic", message: "정보 공유의 세부 주제를 선택해 주세요." },
      };
    }
    return { value: { category: input.category, topic: input.topic }, error: null };
  }
  if (input.topic !== "" && input.topic !== null && input.topic !== undefined) {
    return {
      value: null,
      error: { field: "topic", message: "정보 공유 이외의 주제에는 세부 분류를 지정할 수 없습니다." },
    };
  }
  return { value: { category: input.category, topic: null }, error: null };
}

// Phase A stores the UI's topic in subcategory; NULL/NULL remains unclassified.
export function toFreeBoardCategoryColumns(input: {
  category: unknown;
  topic: unknown;
}): CategoryResult<FreeBoardCategoryColumns> {
  const result = validateFreeBoardDraft(input);
  if (result.error !== null) return result;
  const value = result.value;
  if (value.category === "information") {
    return { value: { category: value.category, subcategory: value.topic }, error: null };
  }
  return { value: { category: value.category, subcategory: null }, error: null };
}

export function fromFreeBoardCategoryColumns(row: {
  category: unknown;
  subcategory: unknown;
}): CategoryResult<FreeBoardClassification | null> {
  if (row.category === undefined || row.subcategory === undefined) {
    return {
      value: null,
      error: { field: "category", message: "게시글 분류 컬럼을 확인할 수 없습니다." },
    };
  }
  if (row.category === null && row.subcategory === null) {
    return { value: null, error: null };
  }
  if (row.subcategory !== null && !isInformationTopic(row.subcategory)) {
    return {
      value: null,
      error: { field: "topic", message: "저장된 세부 분류 값이 올바르지 않습니다." },
    };
  }
  return validateFreeBoardDraft({ category: row.category, topic: row.subcategory });
}

// URL/domain values are kept separate from storage column names.
export function readFreeBoardFilters(search: URLSearchParams): CategoryResult<FreeBoardFilters> {
  if (search.getAll("category").length > 1 || search.getAll("topic").length > 1) {
    return {
      value: null,
      error: { field: "category", message: "주소에 중복된 분류 조건이 있습니다." },
    };
  }
  const category = search.get("category");
  const topic = search.get("topic");
  if (category === null || category === "all") {
    if (topic !== null) {
      return {
        value: null,
        error: { field: "topic", message: "세부 주제 조회는 정보 공유에서만 사용할 수 있습니다." },
      };
    }
    return { value: { category: null, topic: null }, error: null };
  }
  if (!isFreeBoardCategory(category)) {
    return {
      value: null,
      error: { field: "category", message: "주소의 게시글 주제가 올바르지 않습니다." },
    };
  }
  if (category === "information") {
    if (topic === null || topic === "all") {
      return { value: { category, topic: null }, error: null };
    }
    if (!isInformationTopic(topic)) {
      return {
        value: null,
        error: { field: "topic", message: "주소의 정보 공유 세부 주제가 올바르지 않습니다." },
      };
    }
    return { value: { category, topic }, error: null };
  }
  if (topic !== null) {
    return {
      value: null,
      error: { field: "topic", message: "세부 주제 조회는 정보 공유에서만 사용할 수 있습니다." },
    };
  }
  return { value: { category, topic: null }, error: null };
}

export function buildFreeBoardFilterSearch(
  current: URLSearchParams,
  filters: FreeBoardFilters
): URLSearchParams {
  const next = new URLSearchParams(current);
  if (filters.category === null) next.delete("category");
  else next.set("category", filters.category);

  if (filters.category === "information" && filters.topic !== null) {
    next.set("topic", filters.topic);
  } else {
    next.delete("topic");
  }
  next.delete("page");
  return next;
}

export function freeBoardCategoryLabel(row: { category: unknown; subcategory: unknown }): string {
  const result = fromFreeBoardCategoryColumns(row);
  if (result.error) throw new Error(result.error.message);
  if (result.value === null) return "미분류";
  const { category, topic } = result.value;
  return [...FREE_BOARD_CATEGORIES, ...INFORMATION_TOPICS]
    .filter((item) => item.value === category || item.value === topic)
    .map((item) => item.label)
    .join(" · ");
}

type FreeBoardQueryResult =
  | { value: { filters: FreeBoardFilters; term: string }; error: null }
  | { value: null; error: string };

export function readFreeBoardQuery(search: URLSearchParams): FreeBoardQueryResult {
  const filters = readFreeBoardFilters(search);
  if (filters.error) return { value: null, error: filters.error.message };
  if (search.getAll("q").length > 1) {
    return { value: null, error: "주소에 중복된 검색어가 있습니다." };
  }
  const term = (search.get("q") ?? "").trim();
  if (term.length > 100) {
    return { value: null, error: "검색어는 100자 이내로 입력해 주세요." };
  }
  return { value: { filters: filters.value, term }, error: null };
}

export function buildFreeBoardSearchParams(current: URLSearchParams, term: string): URLSearchParams {
  const next = new URLSearchParams(current);
  const keyword = term.trim();
  if (keyword) next.set("q", keyword);
  else next.delete("q");
  next.delete("page");
  return next;
}

export function buildFreeBoardSearchOr(term: string): string {
  // PostgREST treats * as a LIKE wildcard, even inside a quoted value.
  const operator = term.includes("*") ? "imatch" : "ilike";
  const pattern = operator === "imatch"
    ? term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  // Quote the PostgREST value separately from SQL pattern escaping.
  const quoted = `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `title.${operator}.${quoted},content.${operator}.${quoted}`;
}
