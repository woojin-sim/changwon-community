import type { ReactNode } from "react";
import SiteShell from "@/components/SiteShell";
import SectionTabs from "@/components/SectionTabs";
import { FEEDBACK_TABS } from "@/lib/serviceSections";

export default function FeedbackLayout({ children }: { children: ReactNode }) {
  return (
    <SiteShell>
      <SectionTabs title="불편·건의" basePath="/feedback" tabs={FEEDBACK_TABS}>
        {children}
      </SectionTabs>
    </SiteShell>
  );
}
