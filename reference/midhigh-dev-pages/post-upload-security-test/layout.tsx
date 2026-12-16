
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

export default function SecurityTestLayout({
  children,
}: {
  children: ReactNode;
}) {
  // 운영 환경에서는 보안 테스트 페이지 접근 차단
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return <>{children}</>;
}
