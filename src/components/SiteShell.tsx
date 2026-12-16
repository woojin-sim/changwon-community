import { Suspense, type ReactNode } from "react";
import AdSlot from "@/components/AdSlot";
import SiteRightSidebar from "@/components/SiteRightSidebar";
import SiteSidebar from "@/components/SiteSidebar";
import SiteTop from "@/components/SiteTop";

// One left-menu shell for the whole site. `inline` is the home page's variant, placed inside the
// home page's own white container; the default fills the page for boards, feeds and profiles.
// The sidebar reads usePathname(), which needs a Suspense boundary on dynamic routes.
export default function SiteShell({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  if (inline) {
    // 홈 PC 3열: 좌측 메뉴(240px) / 중앙(나머지) / 우측 열(18%, 192~240px). 우측 열(나의 공간 + pc_side 광고)은 모든 화면이 SiteRightSidebar 를 공유하며 xl(1280px) 미만에서는 접어 중앙을 우선한다.
    return (
      <div className="flex flex-col md:flex-row">
        <Suspense fallback={null}>
          <SiteSidebar inline />
        </Suspense>
        <div className="order-1 min-w-0 flex-1 md:order-2">{children}</div>
        <div className="order-3 hidden xl:ml-6 xl:block xl:w-[18%] xl:max-w-60 xl:min-w-48 xl:shrink-0">
          <div className="mt-6">
            <SiteRightSidebar />
          </div>
        </div>
      </div>
    );
  }
  // 게시판·피드·프로필 등 공통: 홈과 같은 1560px 프레임과 좌(메뉴)·중앙·우(광고 슬롯) 3열. 메뉴 접힘 상태는 SiteSidebar 가 sessionStorage 로 유지한다.
  // 광고 정책(PC 상단·우측·하단, 모바일 상단)을 공통 적용한다. 상단은 헤더+응원 문구 배너(SiteTop)이고 광고 전체 OFF 여도 응원 문구는 유지된다. 중앙 광고는 홈 상단 콘텐츠 위 전용이다.
  return (
    <div className="min-h-screen bg-[#f8fafc]">
      <div className="mx-auto min-h-screen max-w-[1560px] bg-white px-5 shadow-sm sm:px-10 xl:px-6 2xl:px-10">
        <SiteTop pcOnly />
        <div className="flex flex-col md:flex-row">
          <Suspense fallback={null}>
            <SiteSidebar />
          </Suspense>
          <div className="min-w-0 flex-1">
            <AdSlot placement="m_top" />
            {children}
          </div>
          <div className="order-3 hidden xl:ml-6 xl:block xl:w-[18%] xl:max-w-60 xl:min-w-48 xl:shrink-0">
            <div className="mt-6">
              <SiteRightSidebar />
            </div>
          </div>
        </div>
        <AdSlot placement="pc_bottom" />
      </div>
    </div>
  );
}
