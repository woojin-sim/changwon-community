import SectionTabPanel from "@/components/SectionTabPanel";
import { GUIDE_TABS } from "@/lib/serviceSections";

export function generateStaticParams() {
  return GUIDE_TABS.map((tab) => ({ tab: tab.slug }));
}

export default function GuideTab({ params }: { params: Promise<{ tab: string }> }) {
  return <SectionTabPanel tabs={GUIDE_TABS} params={params} />;
}
