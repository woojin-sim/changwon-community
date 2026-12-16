import { NextResponse } from "next/server";

// 이전 서비스(교사 전용 권한 모델)에 묶인 API 를 명시적으로 닫는다.
// DB 객체(열·RPC)가 없어서 우연히 실패하는 것에 의존하지 않도록 인증·본문 처리 전에 모든 요청을 거절한다.
// 새 회원 권한 모델과 Storage 정책으로 라우트를 교체하는 STEP 16~25 에서 이 게이트를 제거한다. 환경 변수 등으로 열 수 없다.
// 반환 타입이 null 을 포함하는 것은 호출부가 `if (gate) return gate` 형태로 쓰게 해 게이트 제거 시 이후 코드를 그대로 살리기 위함이다.
export function legacyApiBlocked(): NextResponse | null {
  return NextResponse.json(
    { ok: false, message: "이 기능은 새 회원 권한 모델 적용 전까지 사용할 수 없습니다." },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}
