// 닉네임 규칙(화면 안내용). DB 제약(profiles_nickname_format·profiles_nickname_not_reserved)과 같은 규칙이며, 최종 판정은 DB 가 한다.
export const NICKNAME_MIN = 2;
export const NICKNAME_MAX = 15;

const NICKNAME_RE = /^[가-힣A-Za-z0-9_]{2,15}$/;
const RESERVED_RE = /(admin|moderator|staff|system|관리자|운영자|운영진|운영팀|관리팀|시스템|창부대로)/i;

export function validateNickname(value: string): string | null {
  const nickname = value.trim();
  const length = Array.from(nickname).length;
  if (length < NICKNAME_MIN || length > NICKNAME_MAX) return `닉네임은 ${NICKNAME_MIN}~${NICKNAME_MAX}자로 입력해 주세요.`;
  if (!NICKNAME_RE.test(nickname)) return "닉네임은 한글·영문·숫자·밑줄(_)만 사용할 수 있습니다.";
  if (RESERVED_RE.test(nickname)) return "운영 사칭으로 오인될 수 있는 닉네임은 사용할 수 없습니다.";
  return null;
}

// Postgres 오류 코드를 사용자 안내 문구로 바꾼다. 23505: 중복, 23514: 형식·예약어 위반, 42501: 권한(이미 설정됨·제재 등).
export function describeNicknameSaveError(error: { code?: string; message?: string } | null): string {
  if (!error) return "";
  if (error.code === "23505") return "이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.";
  if (error.code === "23514") return "사용할 수 없는 닉네임입니다. 규칙을 확인해 주세요.";
  if (error.code === "42501" || error.message?.includes("profile_nickname_locked")) return "닉네임을 설정할 수 없는 상태입니다. 이미 설정했거나 이용이 제한된 계정일 수 있습니다.";
  return "닉네임을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
