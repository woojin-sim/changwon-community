// 관리자 센터(/admin)에 보여 줄 영역과 기존 관리자 화면 주소. 실제로 구현된 화면만 나열한다(없는 기능은 넣지 않는다).
export type AdminCenterItem = { href: string; label: string; description: string };
export type AdminCenterArea = { key: string; title: string; items: readonly AdminCenterItem[] };

export const ADMIN_CENTER_AREAS: readonly AdminCenterArea[] = [
  {
    key: "members",
    title: "회원 관리",
    items: [
      { href: "/admin/honors", label: "칭호 관리", description: "창립 명예 현황·특별명예 연간 활동 원자료(읽기 전용)" },
    ],
  },
  {
    key: "moderation",
    title: "신고·제재",
    items: [
      { href: "/admin/reports", label: "신고 관리", description: "게시글·댓글 신고 처리와 조치" },
      { href: "/admin/appeals", label: "이의신청", description: "제재 이의신청 검토" },
    ],
  },
  {
    key: "content",
    title: "콘텐츠·소통",
    items: [
      { href: "/admin/notices", label: "공지사항", description: "일반·중요·전체 공지 관리" },
      { href: "/admin/inquiries", label: "회원 문의", description: "문의 확인과 답변" },
    ],
  },
  {
    key: "ads",
    title: "광고·홍보",
    items: [{ href: "/admin/ads", label: "광고·응원 문구", description: "광고 등록·ON/OFF·통계, 응원 배너 문구 관리" }],
  },
];
