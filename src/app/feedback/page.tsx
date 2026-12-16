import { redirect } from "next/navigation";
import { FEEDBACK_TABS } from "@/lib/serviceSections";

export default function FeedbackIndex() {
  redirect(`/feedback/${FEEDBACK_TABS[0].slug}`);
}
