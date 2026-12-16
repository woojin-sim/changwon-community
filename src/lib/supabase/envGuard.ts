// 앱이 연결하려는 Supabase 대상이 실행 환경과 맞는지 확인한다(의존성 없는 순수 함수).
//  - NEXT_PUBLIC_APP_ENV=local 이면 로컬 Supabase(127.0.0.1·localhost·::1)만 허용한다. 원격(운영) 주소면 즉시 차단한다.
//  - 어떤 환경에서도 이전 서비스(MIDHIGH) 프로젝트 ref 가 들어간 주소는 차단한다.
// 환경변수 값(URL·키)은 오류 메시지에 포함하지 않는다.
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const BLOCKED_PROJECT_REFS = ["zzxnrqoubpkgdmkmzndi"];

export class SupabaseTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupabaseTargetError";
  }
}

export function assertSafeSupabaseTarget(url: string | undefined, appEnv: string | undefined): void {
  if (!url) throw new SupabaseTargetError("Supabase URL 이 설정되지 않았습니다.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SupabaseTargetError("Supabase URL 형식이 올바르지 않습니다.");
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_PROJECT_REFS.some((ref) => host.includes(ref))) {
    throw new SupabaseTargetError("이전 서비스(MIDHIGH) 프로젝트로는 연결할 수 없습니다.");
  }
  if (appEnv === "local" && !LOCAL_HOSTS.has(host)) {
    throw new SupabaseTargetError("로컬 실행(NEXT_PUBLIC_APP_ENV=local)에서는 로컬 Supabase 에만 연결할 수 있습니다. 운영 DB 접근을 차단했습니다.");
  }
}
