import { redirect } from "next/navigation";

// STEP 52-5: 구독피드는 홈 통합피드의 '구독 중' 탭이 유일한 구현입니다. 기존 /feed/following 주소는 호환을 위해 그 탭으로 보냅니다.
export default function FollowingFeedRedirectPage() {
  redirect("/?tab=following");
}
