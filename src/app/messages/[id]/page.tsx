import { Suspense } from "react";
import MessageDetailPage from "@/components/MessageDetailPage";

export default function MessageDetailRoute() {
  return (
    <Suspense
      fallback={<p role="status" className="py-12 text-center text-gray-400">불러오는 중입니다.</p>}
    >
      <MessageDetailPage />
    </Suspense>
  );
}
