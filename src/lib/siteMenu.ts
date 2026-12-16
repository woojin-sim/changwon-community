import { BRAND_NAME } from "@/config/brand";

type MenuItem = {
  label: string;
  href?: string;
};

type MenuSection = {
  number: string;
  title: string;
  items: readonly MenuItem[];
};

export const MENU_SECTIONS: readonly MenuSection[] = [
  {
    number: "01",
    title: "커뮤니티",
    items: [
      { label: "가입인사", href: "/board/welcome" },
      { label: "자유게시판", href: "/board/free" },
    ],
  },
  {
    number: "02",
    title: `${BRAND_NAME} 안내`,
    items: [
      { label: "공지사항", href: "/notices" },
      { label: "서비스 안내", href: "/guide" },
      { label: "불편·건의", href: "/feedback" },
    ],
  },
];
