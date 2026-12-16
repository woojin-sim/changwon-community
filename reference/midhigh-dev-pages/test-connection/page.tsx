
"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export default function TestConnection() {
  const [message, setMessage] = useState("연결 확인 중...");

  useEffect(() => {
    async function checkConnection() {
      try {
        const supabase = createClient();

        const { error } = await supabase
          .from("posts")
          .select("id")
          .limit(1);

        if (error) {
          setMessage("연결 오류: " + error.message);
        } else {
          setMessage("✅ 미드하이 데이터베이스 연결 성공!");
        }
      } catch (error) {
        setMessage(
          "연결 실패: " +
            (error instanceof Error
              ? error.message
              : "알 수 없는 오류")
        );
      }
    }

    checkConnection();
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div className="rounded-2xl bg-white p-10 text-center shadow-sm">
        <h1 className="mb-5 text-2xl font-bold text-blue-600">
          MIDHIGH
        </h1>
        <p className="text-lg text-gray-800">{message}</p>
      </div>
    </main>
  );
}
