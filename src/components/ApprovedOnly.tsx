import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { AUTH_REDIRECT, resolveMemberAccess } from "@/lib/memberAccess";

// 접근이 허용된 회원만 children 을 렌더링하는 서버 가드. 보호 경로의 layout 에서만 사용한다.
// 로그인·안내 화면은 이 가드 밖에 있어야 리다이렉트 루프가 생기지 않는다.
// 이 가드는 화면 보호용이며, 데이터 보호는 DB RLS·RPC 가 별도로 담당한다.
// 판정 근거(resolveMemberAccess)는 STEP 06~10 에서 신규 회원 권한 모델로 교체한다. 그 전까지 미승인은 모두 차단(fail closed)한다.
// Cache Components 환경에서 cookies() 는 Suspense 안에서만 읽을 수 있어 가드를 경계로 감싼다.
export default function ApprovedOnly({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-gray-50">
          <p role="status" className="text-gray-500">접근 권한을 확인하는 중입니다...</p>
        </main>
      }
    >
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: ReactNode }) {
  const access = await resolveMemberAccess(await createServerSupabase());

  if (access.kind === "approved") return <>{children}</>;
  if (access.kind === "anonymous") redirect(AUTH_REDIRECT);
  const isError = access.kind === "error";
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
      <div role="alert" className="max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-gray-900">
          {isError ? "접근 권한을 확인하지 못했습니다" : "이용 권한이 없습니다"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-gray-600">
          {isError
            ? "일시적인 오류일 수 있습니다. 잠시 후 페이지를 새로고침해 주세요. 문제가 계속되면 다시 로그인해 주세요."
            : "현재 계정은 이 화면을 이용할 수 없습니다. 회원 권한 체계가 정비되면 이용 방법을 안내합니다."}
        </p>
        <Link href="/auth" className="mt-6 inline-flex min-h-11 items-center text-sm font-semibold text-blue-600 hover:underline">
          로그인 화면으로 이동
        </Link>
      </div>
    </main>
  );
}
