import { notFound } from "next/navigation";
import type { SectionTab } from "@/lib/serviceSections";

// 아직 구현되지 않은 탭은 좌측 메뉴와 같은 '준비 중' 상태로만 표시한다.
export default async function SectionTabPanel({
  tabs,
  params,
}: {
  tabs: readonly SectionTab[];
  params: Promise<{ tab: string }>;
}) {
  const { tab } = await params;
  const current = tabs.find((item) => item.slug === tab);
  if (!current) notFound();
  return (
    <section aria-labelledby="section-tab-title" className="rounded-xl bg-gray-50 p-6">
      <h2 id="section-tab-title" className="text-lg font-bold text-gray-900">
        {current.label}
      </h2>
      <p className="mt-3 text-sm text-gray-500">준비 중</p>
    </section>
  );
}
