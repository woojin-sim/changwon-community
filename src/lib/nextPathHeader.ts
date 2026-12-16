// proxy 가 요청 경로를 서버 컴포넌트(가드)에 넘기는 내부 요청 헤더 이름. 클라이언트 응답에는 노출되지 않는다.
// 값은 신뢰하지 않고 사용 전에 sanitizeNext 로 검증한다.
export const NEXT_PATH_HEADER = "x-changwon-next-path";
