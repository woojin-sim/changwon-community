"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ADMIN_LINKS = [
  { href: "/admin", label: "관리자 센터" },
  { href: "/admin/honors", label: "칭호 관리" },
  { href: "/admin/reports", label: "신고" },
  { href: "/admin/appeals", label: "이의신청" },
  { href: "/admin/inquiries", label: "문의" },
  { href: "/admin/notices", label: "공지" },
  { href: "/admin/ads", label: "광고" },
] as const;

export default function AdminNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="관리자 메뉴" className="mb-4 flex gap-2 overflow-x-auto pb-1">
      {ADMIN_LINKS.map((link) => {
        const active = link.href === "/admin" ? pathname === "/admin" : pathname.startsWith(link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm font-semibold ${
              active ? "bg-sky-700 text-white" : "bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-sky-50"
            }`}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
