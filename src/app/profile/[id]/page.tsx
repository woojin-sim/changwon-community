
import { Suspense } from "react";
import ProfileClient from "./ProfileClient";

export default function Page() {
  return (
    <Suspense
      fallback={
        <main className="py-6">
                  <div className="w-full rounded-2xl bg-white p-8 text-center text-gray-500">
            회원 프로필을 불러오는 중입니다...
          </div>
        </main>
      }
    >
      <ProfileClient />
    </Suspense>
  );
}
