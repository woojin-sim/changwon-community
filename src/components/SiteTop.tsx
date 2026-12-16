import AdSlot from "@/components/AdSlot";
import SiteHeader from "@/components/SiteHeader";

// PC 공통 상단 영역: 헤더 + 상단 슬림 배너(응원 문구, 설정에 따라 광고). 홈과 SiteShell 이 같은 컴포넌트를 써서 높이·정렬·여백이 같다.
// pcOnly: 일반 게시판의 모바일은 콘텐츠 중심으로 두기 위해 헤더를 PC(md 이상)에서만 보인다. 응원 문구는 원래 PC 전용 슬롯이다.
export default function SiteTop({ pcOnly = false }: { pcOnly?: boolean }) {
  return (
    <>
      <SiteHeader className={pcOnly ? "hidden md:flex" : "flex"} />
      <AdSlot placement="pc_top" />
    </>
  );
}
