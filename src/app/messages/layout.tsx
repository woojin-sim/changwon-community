import type { ReactNode } from "react";
import ApprovedOnly from "@/components/ApprovedOnly";
import SiteShell from "@/components/SiteShell";

export default function MessagesLayout({ children }: { children: ReactNode }) {
  return (
    <ApprovedOnly>
      <SiteShell>{children}</SiteShell>
    </ApprovedOnly>
  );
}
