export const BOARD_KEYS = ["free", "welcome"] as const;

export type BoardKey = (typeof BOARD_KEYS)[number];

export type BoardConfig = {
  boardType: BoardKey;
  path: string;
  name: string;
  description: string;
  // Free-board category columns apply to the free board only.
  categories: boolean;
  // The attachment API accepts free-board posts only.
  attachments: boolean;
  // Body images (Tiptap) are allowed on free and welcome posts; files stay free-only.
  bodyImages: boolean;
  writeTitle: string;
  titlePlaceholder: string;
  contentPlaceholder: string;
  writeNotice: string | null;
  // Noun for comments in the UI.
  commentLabel: string;
  searchLabel: string;
  emptyMessage: string;
  createdMessage: string;
};

export const BOARD_CONFIGS: Record<BoardKey, BoardConfig> = {
  free: {
    boardType: "free",
    path: "/board/free",
    name: "자유게시판",
    description: "회원들이 자유롭게 이야기를 나누는 공간입니다.",
    categories: true,
    attachments: true,
    bodyImages: true,
    writeTitle: "새 게시글 작성",
    titlePlaceholder: "제목을 입력하세요.",
    contentPlaceholder: "나누고 싶은 이야기를 작성해 주세요.",
    writeNotice: null,
    commentLabel: "댓글",
    searchLabel: "게시글 제목 또는 내용 검색",
    emptyMessage: "아직 게시글이 없습니다. 첫 번째 이야기를 남겨보세요.",
    createdMessage: "게시글과 첨부파일이 등록되었습니다.",
  },
  welcome: {
    boardType: "welcome",
    path: "/board/welcome",
    name: "가입인사",
    description: "새로 오신 회원들이 닉네임으로 가볍게 인사를 나누고 서로 구독하는 공간입니다.",
    categories: false,
    attachments: false,
    bodyImages: true,
    writeTitle: "가입인사 작성",
    titlePlaceholder: "예: 안녕하세요, 새로 왔어요!",
    contentPlaceholder: "닉네임으로 간단히 인사해 주세요. 관심 있는 이야기나 바라는 점을 적어도 좋아요.",
    writeNotice: "실명, 연락처 등 개인을 특정할 수 있는 정보는 적지 않도록 주의해 주세요.",
    commentLabel: "댓글",
    searchLabel: "가입인사 제목 또는 내용 검색",
    emptyMessage: "아직 가입인사가 없습니다. 첫 번째 인사를 남겨보세요.",
    createdMessage: "가입인사가 등록되었습니다.",
  },
};
