export type SectionTab = { slug: string; label: string };

// 좌측 메뉴 '서비스 안내' / '불편·건의'의 중앙 탭 정의. 탭 상태는 /guide/<slug>, /feedback/<slug> 경로에 반영한다.
export const GUIDE_TABS: readonly SectionTab[] = [
  { slug: "usage", label: "이용 안내" },
  { slug: "principles", label: "커뮤니티 운영원칙" },
  { slug: "faq", label: "자주 묻는 질문" },
];

export const FEEDBACK_TABS: readonly SectionTab[] = [
  { slug: "bug", label: "서비스 오류 신고" },
  { slug: "feature", label: "기능 개선 제안" },
  { slug: "opinion", label: "운영 관련 의견" },
];
