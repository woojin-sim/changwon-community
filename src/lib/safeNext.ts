// 로그인·온보딩 이후 돌아갈 경로(next)를 검증한다. 같은 사이트의 내부 경로만 허용해 오픈 리다이렉트를 막는다.
// 외부 의존성이 없는 순수 함수라 서버·브라우저·테스트에서 모두 쓴다.
const MAX_LENGTH = 500;
// 로그인·온보딩 화면 자체로 돌아가면 루프가 생기므로 복귀 대상에서 제외한다.
const EXCLUDED_PREFIXES = ["/auth", "/profile-setup"];

export function sanitizeNext(value: string | null | undefined): string {
  if (typeof value !== "string") return "/";
  if (value.length === 0 || value.length > MAX_LENGTH) return "/";
  // 내부 절대 경로(/x)만 허용한다. //host, /\host, 제어문자, 스킴이 있는 값은 모두 거부한다.
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  const path = value.split(/[?#]/, 1)[0];
  if (EXCLUDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return "/";
  return value;
}

export function withNext(path: string, next: string | null | undefined): string {
  const safe = sanitizeNext(next);
  return safe === "/" ? path : `${path}${path.includes("?") ? "&" : "?"}next=${encodeURIComponent(safe)}`;
}
