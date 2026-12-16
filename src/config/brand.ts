// 브랜드 공통 설정. 서비스 이름·설명·로고 등은 이 파일 한 곳에서만 바꾼다.
// 비밀정보(키·토큰·접속 문자열)는 절대 넣지 않는다. 확정되지 않은 값은 null 로 두고 임의로 만들지 않는다.

export type BrandConfig = {
  /** 저장소·패키지 식별명(코드 식별자용, 사용자에게 노출하지 않는다) */
  projectId: string;
  /** 사용자에게 보이는 서비스 이름. 공식 브랜드명은 미확정이며 현재는 가칭이다. */
  displayName: string;
  /** 공식 브랜드명 확정 여부 */
  nameConfirmed: boolean;
  /** 영문 서비스명(미확정) */
  englishName: string | null;
  /** 서비스 한 줄 설명(검색 결과·소개 문구 공통) */
  description: string;
  /** 슬로건(미확정) */
  slogan: string | null;
  /** 이미지 로고 경로(미확정). null 이면 텍스트 로고를 쓴다. */
  logoPath: string | null;
  /** 파비콘 경로(미확정). null 이면 Next.js 기본 처리를 따른다. */
  faviconPath: string | null;
  /** HTML lang 속성값 */
  htmlLang: string;
  /** 기본 로케일 */
  locale: string;
  /** 서비스 기준 시간대 */
  timeZone: string;
  /** 공식 도메인(미확정). 예: "https://example.com" 형식 */
  siteUrl: string | null;
  support: {
    /** 고객지원 이메일(미확정) */
    email: string | null;
    /** 고객지원 안내 페이지 경로. 회원 문의 기능을 사용한다. */
    inquiryPath: string;
  };
  seo: {
    title: string;
    titleTemplate: string;
    description: string;
    keywords: readonly string[];
    /** 공유 이미지 경로(미확정) */
    ogImage: string | null;
  };
};

const displayName = "창부장";
const description = "창원 지역 부동산 정보를 나누는 커뮤니티";

export const BRAND: BrandConfig = {
  projectId: "changwon-community",
  displayName,
  nameConfirmed: false,
  englishName: null,
  description,
  slogan: null,
  logoPath: null,
  faviconPath: null,
  htmlLang: "ko",
  locale: "ko-KR",
  timeZone: "Asia/Seoul",
  siteUrl: null,
  support: {
    email: null,
    inquiryPath: "/feedback",
  },
  seo: {
    title: displayName,
    titleTemplate: `%s | ${displayName}`,
    description,
    keywords: [],
    ogImage: null,
  },
};

/** 화면 문구에서 서비스 이름을 쓸 때 사용한다. */
export const BRAND_NAME = BRAND.displayName;
