import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { AUTH_REDIRECT, PROFILE_SETUP_PATH, resolveMemberAccess } from "@/lib/memberAccess";
import { NEXT_PATH_HEADER } from "@/lib/nextPathHeader";
import { withNext } from "@/lib/safeNext";

// 프로필 설정을 마친 정상 회원만 children 을 렌더링하는 서버 가드. 회원 전용 경로의 layout 에서만 사용한다.
// 비회원은 로그인 화면으로, 닉네임 설정 전 회원은 프로필 설정 화면으로 보내며 원래 경로를 next 로 넘겨 복귀시킨다.
// 로그인·프로필 설정 화면은 이 가드 밖에 있어야 리다이렉트 루프가 생기지 않는다.
// 이 가드는 화면 보호용이며, 데이터 보호는 DB RLS·RPC 가 별도로 담당한다. 판정 불가·오류는 모두 차단(fail closed)한다.
// Cache Components 환경에서 cookies()·headers() 는 Suspense 안에서만 읽을 수 있어 가드를 경계로 감싼다.
export default function MemberOnly({ children }: { children: ReactNode }) {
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
  await connection();
  const requestHeaders = await headers();
  const supabase = await createServerSupabase();
  const access = await resolveMemberAccess(supabase);
  const next = requestHeaders.get(NEXT_PATH_HEADER);

  if (access.kind === "member") return <>{children}</>;
  if (access.kind === "anonymous") redirect(withNext(AUTH_REDIRECT, next));
  if (access.kind === "needs_profile") redirect(withNext(PROFILE_SETUP_PATH, next));

  const isError = access.kind === "error";
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
      <div role="alert" className="max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-gray-900">
          {isError ? "접근 권한을 확인하지 못했습니다" : "이용이 제한된 계정입니다"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-gray-600">
          {isError
            ? "일시적인 오류일 수 있습니다. 잠시 후 페이지를 새로고침해 주세요. 문제가 계속되면 다시 로그인해 주세요."
            : "현재 계정은 이 화면을 이용할 수 없습니다. 제재·이의신청 절차는 운영규칙 정비 후 안내합니다."}
        </p>
        <Link href={isError ? "/auth" : "/"} className="mt-6 inline-flex min-h-11 items-center text-sm font-semibold text-blue-600 hover:underline">
          {isError ? "로그인 화면으로 이동" : "홈으로 이동"}
        </Link>
      </div>
    </main>
  );
}
