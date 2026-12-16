"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BRAND_NAME } from "@/config/brand";
import type { SectionTab } from "@/lib/serviceSections";

type Props = {
  title: string;
  basePath: string;
  tabs: readonly SectionTab[];
  children: ReactNode;
};

function tabClass(selected: boolean) {
  return "inline-flex min-h-11 items-center rounded-full border px-4 py-2 text-sm font-medium " +
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 " +
    (selected
      ? "border-blue-600 bg-blue-600 text-white"
      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50");
}

// 서비스 안내·불편·건의가 함께 쓰는 중앙 탭 틀. 탭은 링크이므로 새로고침·직접 접속·뒤로 가기가 그대로 동작한다.
export default function SectionTabs({ title, basePath, tabs, children }: Props) {
  const pathname = usePathname();
  return (
    <main className="py-6">
      <div className="w-full rounded-2xl bg-white p-6 shadow-sm md:p-8">
        <p className="text-sm font-medium text-blue-600">{BRAND_NAME} 안내</p>
        <h1 className="mt-2 text-2xl font-bold text-gray-900 md:text-3xl">{title}</h1>
        <nav aria-label={`${title} 탭`} className="mt-6 flex min-w-0 flex-wrap gap-2">
          {tabs.map((tab) => {
            const href = `${basePath}/${tab.slug}`;
            const selected = pathname === href;
            return (
              <Link key={tab.slug} href={href} aria-current={selected ? "page" : undefined} className={tabClass(selected)}>
                {tab.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-6">{children}</div>
      </div>
    </main>
  );
}
