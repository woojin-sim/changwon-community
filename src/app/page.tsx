import ApprovedOnly from "@/components/ApprovedOnly";
import AdSlot from "@/components/AdSlot";
import IntegratedFeed from "@/components/IntegratedFeed";
import SiteShell from "@/components/SiteShell";
import SiteTop from "@/components/SiteTop";
import { BRAND } from "@/config/brand";

export default function Home() {
  return (
    <ApprovedOnly>
    <main className="min-h-screen bg-[#f8fafc] text-[#111827]">
      <div className="mx-auto min-h-screen max-w-[1560px] bg-white px-5 shadow-sm sm:px-10 xl:px-6 2xl:px-10">
        <SiteTop />

        <SiteShell inline>
            <AdSlot placement="m_top" />
            <AdSlot placement="pc_center" />
            <h1 className="sr-only">{BRAND.displayName}</h1>

            <IntegratedFeed embedded />
        </SiteShell>

        <AdSlot placement="pc_bottom" />

        <footer className="py-8 text-center text-xs text-gray-400">
          © {BRAND.displayName}
        </footer>
      </div>
    </main>
    </ApprovedOnly>
  );
}
