import { notFound } from "next/navigation";
import InquiryPanel from "@/components/InquiryPanel";
import { isInquiryCategory } from "@/lib/inquiries";
import { FEEDBACK_TABS } from "@/lib/serviceSections";

export function generateStaticParams() {
  return FEEDBACK_TABS.map((tab) => ({ tab: tab.slug }));
}

// STEP 59: 불편·건의 탭은 문의 접수와 내 문의·답변 확인 화면이다. 탭 슬러그(bug·feature·opinion)가 문의 유형이다.
export default async function FeedbackTab({ params }: { params: Promise<{ tab: string }> }) {
  const { tab } = await params;
  const current = FEEDBACK_TABS.find((item) => item.slug === tab);
  if (!current || !isInquiryCategory(current.slug)) notFound();
  return <InquiryPanel category={current.slug} label={current.label} />;
}
