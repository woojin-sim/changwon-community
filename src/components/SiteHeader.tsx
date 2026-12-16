import Link from "next/link";
import { BRAND } from "@/config/brand";
import HeaderProfileMenu from "@/components/HeaderProfileMenu";
import NotificationBadge from "@/components/NotificationBadge";
import MemberLevelCheckin from "@/components/MemberLevelCheckin";

// 홈과 일반 게시판이 함께 쓰는 상단 헤더(로고·쪽지·알림·프로필). display 클래스는 호출 쪽이 정한다.
export default function SiteHeader({ className = "flex" }: { className?: string }) {
  return (
    <header className={`h-20 items-center justify-between border-b border-gray-100 ${className}`}>
      <div className="flex items-center">
        {/* 임시 텍스트 로고: 최종 로고는 별도 디자인 STEP 에서 BRAND.logoPath 로 교체한다. */}
        <Link href="/" className="text-2xl font-extrabold tracking-tight text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
          {BRAND.displayName}
        </Link>
      </div>
      <div className="flex items-center gap-5 text-sm text-gray-600">
        <span title="검색">⌕</span>
        <Link
          href="/messages"
          title="쪽지"
          aria-label="쪽지"
          className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          ✉
        </Link>
        <Link
          href="/notifications"
          title="알림"
          aria-label="알림"
          className="relative inline-flex min-h-11 min-w-11 items-center justify-center hover:text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          ♧
          <NotificationBadge />
        </Link>
        <HeaderProfileMenu />
        <MemberLevelCheckin />
      </div>
    </header>
  );
}
