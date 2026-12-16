// STEP 55: 댓글 사진 공통 상수(서버 라우트와 클라이언트가 함께 쓰는 순수 모듈).
export type CommentImageKind = "public";

export const COMMENT_IMAGE_BUCKETS: Record<CommentImageKind, string> = {
  public: "comment-images",
};
export const COMMENT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const COMMENT_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
