# midhigh-sql — 이전 서비스 SQL 참고 자료 (실행 금지)

이전 서비스(MIDHIGH) DB 용 SQL 입니다. **신규 DB 에 적용하지 않습니다.** 실행·수정 후 적용 모두 금지입니다.
신규 마이그레이션은 STEP 05 이후 창원 부동산 커뮤니티 전용으로 `supabase/migrations/` 에 새로 작성합니다.

- 이 폴더는 `scripts/db` 도구가 스캔하는 `supabase/migrations/` 가 아니므로 자동 실행되지 않습니다.
- 실제 레코드 ID 가 포함되어 있던 2개 파일은 신규 프로젝트에 가져오지 않고 삭제했습니다(아래 참조).
- 구분의 "전용"은 신규 서비스에 도입하지 않기로 한 기능(교사 인증·익명·교사 전용)에 속한다는 뜻이며, "재사용 후보"는 설계만 참고할 수 있다는 뜻입니다.

## migrations (16개)

| 파일 | 내용 | 구분 |
| --- | --- | --- |
| 20261123000000_step53_baseline_noop.sql | 기준선 no-op | 참고 |
| 20261124000000_step54_rich_content.sql | 리치 콘텐츠 | 재사용 후보 |
| 20261124000100_step54_post_polls.sql | 게시글 투표 | 재사용 후보 |
| 20261124000200_step54_anon_polls.sql | 익명 투표 | 전용(익명) |
| 20261125000000_step55_media.sql | 미디어/이미지 | 재사용 후보 |
| 20261125000100_step55_replies_cleanup.sql | 대댓글 정리 | 재사용 후보 |
| 20261125000200_step55_text_color.sql | 글자색 | 재사용 후보 |
| 20261201000000_step56_content_reports.sql | 신고 | 재사용 후보(익명 대상 포함) |
| 20261202000000_step57_moderation.sql | 제재 | 재사용 후보(익명 대상 포함) |
| 20261203000000_step58_admin_dashboard.sql | 관리자 대시보드 | 재사용 후보(교사 인증 지표 포함) |
| 20261204000000_step59_ads_notices_inquiries.sql | 광고·공지·문의 | 재사용 후보 |
| 20261205000000_step59_ad_slots_global_notices.sql | 광고 슬롯·전역 공지 | 재사용 후보 |
| 20261206000000_step59_ad_delete.sql | 광고 삭제 | 재사용 후보 |
| 20261207000000_step59_motion_ads_cheer.sql | 모션 광고·응원 문구 | 재사용 후보 |
| 20261208000000_step61_member_levels.sql | 회원 등급 | 재사용 후보 |
| 20261209000000_step61_honor_titles.sql | 명예 칭호 | 재사용 후보 |

## manual (28개)

| 파일 | 내용 | 구분 |
| --- | --- | --- |
| step40-question-classification.sql | 질문 분류 | 전용(교사 게시판) |
| step41-anonymous-board.sql | 익명게시판 | 전용(익명) |
| step41a-teacher-review-grant.sql | 교사 심사 권한 | 전용(교사 인증) |
| step42-1-teacher-review-audit.sql | 교사 심사 감사 | 전용(교사 인증) |
| step42-2-readonly-check.sql | 교사 심사 점검 | 전용(교사 인증) |
| step42-2-self-review-guard.sql | 교사 심사 자기심사 방지 | 전용(교사 인증) |
| step42-3-operator-bootstrap.sql | 운영자 초기 등록 | 전용(교사 인증 운영) |
| step42-3-review-activation-tests.sql | 심사 활성화 시험 | 전용(교사 인증) |
| step43-oneline.sql | 오늘의 한 줄 | 전용(교사 전용) |
| step44-comment-notifications.sql | 댓글 알림 | 재사용 후보 |
| step45-like-follow-notifications.sql | 좋아요·팔로우 알림 | 재사용 후보 |
| step46-notification-read.sql | 알림 읽음 | 재사용 후보 |
| step47-direct-messages.sql | 쪽지 | 재사용 후보 |
| step48-direct-message-safety.sql | 쪽지 안전장치 | 재사용 후보 |
| step49-my-activity.sql | 내 활동 | 재사용 후보 |
| step50-feed-like-privacy.sql | 피드 좋아요 비공개 | 재사용 후보 |
| step51-2-profile-extras.sql | 프로필 추가 정보 | 재사용 후보(관심 교과 포함) |
| step51-profile.sql | 프로필 | 재사용 후보(학교급·교과 포함) |
| step52-2-follows-audit.sql | 팔로우 점검 | 재사용 후보 |
| step52-3-follows-security.sql | 팔로우 보안 | 재사용 후보 |
| step53-2-access-audit.sql | 접근 점검 | 참고(교사 승인 기준) |
| step53-2a-review-rpc-grant.sql | 심사 RPC 권한 | 전용(교사 인증) |
| step53-3-approved-access.sql | 승인 회원 접근 | 참고(교사 승인 기준) |
| step53-admin-applicant-nicknames.sql | 신청자 닉네임 | 전용(교사 인증) |
| step53-rejection-reapply.sql | 반려 후 재신청 | 전용(교사 인증) |
| step53-teacher-document-retention-fix-consumed-uploads.sql | 교사 서류 보존 보정 | 전용(교사 인증) |
| step53-teacher-document-retention.sql | 교사 서류 보존 | 전용(교사 인증) |
| step53-teacher-required-documents.sql | 교사 필수 서류 | 전용(교사 인증) |

## 삭제한 파일 (2개)

실제 레코드 UUID 가 포함되어 신규 프로젝트에 보존하지 않았습니다(원본은 MIDHIGH 원본 저장소에 그대로 있습니다).
