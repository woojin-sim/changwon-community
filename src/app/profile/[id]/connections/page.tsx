
import { Suspense } from "react";
import ConnectionsClient from "./ConnectionsClient";

export default function Page() {
  return (
    <Suspense
      fallback={
        <main className="py-6">
                  <div className="w-full rounded-2xl bg-white p-8 text-center text-gray-500">
            구독자·구독 중 목록을 불러오는 중입니다...
          </div>
        </main>
      }
    >
      <ConnectionsClient />
    </Suspense>
  );
}
