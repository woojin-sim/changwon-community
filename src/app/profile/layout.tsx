import type { ReactNode } from "react";
import MemberOnly from "@/components/MemberOnly";
import SiteShell from "@/components/SiteShell";

export default function ProfileLayout({ children }: { children: ReactNode }) {
  return (
    <MemberOnly>
      <SiteShell>{children}</SiteShell>
    </MemberOnly>
  );
}
