// 비회원·회원의 게시글 열람 정책 기반(순수 함수). 실제 게시판 DB·RLS 는 STEP 11~14 에서 구현·검증하며,
// 그때 서버 조회와 RLS 정책이 이 규칙과 같은 결과를 내는지 함께 테스트한다. 이 규칙은 화면 판단용이며 데이터 보호는 RLS 가 한다.
//  - 모든 게시글 제목은 비회원에게도 공개한다.
//  - 가입인사 게시판의 본문만 비회원에게 공개한다.
//  - 그 외 게시글 본문·댓글·첨부파일은 닉네임 설정을 마친 정상 회원에게만 보인다.
export type ViewerKind = "anonymous" | "needs_profile" | "suspended" | "member" | "error";
export type BoardKind = "welcome" | "general";

export function canViewPostTitle(): boolean {
  return true;
}

export function canViewPostBody(viewer: ViewerKind, board: BoardKind): boolean {
  if (viewer === "member") return true;
  return board === "welcome";
}

export function canViewComments(viewer: ViewerKind): boolean {
  return viewer === "member";
}

export function canViewAttachments(viewer: ViewerKind): boolean {
  return viewer === "member";
}
