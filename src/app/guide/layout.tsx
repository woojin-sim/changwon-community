import type { ReactNode } from "react";
import SiteShell from "@/components/SiteShell";
import SectionTabs from "@/components/SectionTabs";
import { GUIDE_TABS } from "@/lib/serviceSections";

export default function GuideLayout({ children }: { children: ReactNode }) {
  return (
    <SiteShell>
      <SectionTabs title="서비스 안내" basePath="/guide" tabs={GUIDE_TABS}>
        {children}
      </SectionTabs>
    </SiteShell>
  );
}
