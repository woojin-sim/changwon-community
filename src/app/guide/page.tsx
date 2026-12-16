import { redirect } from "next/navigation";
import { GUIDE_TABS } from "@/lib/serviceSections";

export default function GuideIndex() {
  redirect(`/guide/${GUIDE_TABS[0].slug}`);
}
