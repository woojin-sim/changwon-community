# 창부대로 DB 구조 설계 (STEP 05-1)

신규 DB(Supabase 프로젝트 ref `fqhhxqvqmuzysexvolpg`)의 전체 구조 설계 문서다. **이 문서는 설계일 뿐 전체 테이블을 한 번에 만들지 않는다.** 이번 STEP 에서 마이그레이션으로 작성한 것은 관리자 권한 기반(영역 B)뿐이며, 각 영역은 아래 구현 STEP 에서 마이그레이션을 순차 작성한다.
이전 서비스(MIDHIGH)의 SQL(`reference/midhigh-sql/`)과 DB 분석은 참고만 하고 복사·적용하지 않으며, 교사 인증·익명 구조는 제외한다. 운영 데이터는 이전하지 않는다.

> 구현 STEP 번호는 `docs/requirements.md` 의 **50단계 로드맵(확정)** 을 따른다. 한 STEP 범위 안에서 테이블을 어느 하위 STEP 에 나눌지는 해당 STEP 시작 시 정한다. 테이블 이름은 설계 시점의 후보다.

## 1. 공통 설계 원칙

| 항목 | 원칙 |
| --- | --- |
| 변경 방식 | 모든 스키마 변경은 `supabase/migrations/` 마이그레이션으로만 한다(`docs/sql-migration-workflow.md`). 적용된 파일은 수정하지 않고 새 파일로 보정한다. |
| 회원 식별 | Supabase Auth 의 `auth.users.id`(uuid)를 회원 키로 쓴다. 비밀번호·소셜 토큰은 Auth 가 관리하며 앱 테이블에 복제하지 않는다. 로그인 제공자(네이버·카카오·구글)는 Auth 설정과 `auth.identities` 로 관리한다. |
| 개인정보 | 최소 수집. 이메일·실명·전화번호·서류를 앱 테이블에 저장하지 않는 것을 기본으로 하고, 필요해지면 목적·보존 기간을 정한 뒤 해당 STEP 에서 추가한다. |
| 시각 | 모든 시각은 `timestamptz`(UTC 저장). 표시 시간대 Asia/Seoul 은 앱에서 적용한다. 요일 기준 처리(실거래 게시 일정 등)는 `Asia/Seoul` 날짜로 계산한다. |
| 무결성 | PK·FK·UNIQUE·CHECK 와 조회 경로의 인덱스를 마이그레이션에 명시한다. FK 컬럼에는 인덱스를 둔다. |
| RLS | 모든 `public` 테이블은 생성과 같은 파일에서 `enable row level security`. 쓰기 정책은 필요한 역할·조건만 만든다. 정책에서 호출하는 `auth.uid()` 는 `(select auth.uid())` 형태로 쓴다. |
| 권한(GRANT) | 기본 권한을 회수해 둔 상태(`step05_foundation`)이므로 모든 테이블·시퀀스·함수는 필요한 역할에만 **명시적으로** GRANT 한다. `anon` 은 공개 콘텐츠 열람에 필요한 `select` 만 받는다. 가능하면 열 단위로 부여한다. |
| 함수 | 기본은 `SECURITY INVOKER`. `SECURITY DEFINER` 는 RLS 로 표현할 수 없을 때만 쓰고 `set search_path = ''`, `auth.uid()` 검증, EXECUTE 권한 명시를 필수로 한다. |
| 관리자 | 일반 회원과 권한을 분리한다(`public.admin_roles`). 사용자 세션은 관리자 권한을 부여·변경할 수 없고 서버 키·승인된 운영자 절차로만 등록한다. |
| 탈퇴·보존 | 회원 탈퇴 시 개인정보(프로필 등)는 삭제하고, 게시글·댓글 같은 공개 콘텐츠는 작성자 FK 를 `on delete set null` 로 비워 "탈퇴 회원"으로 표시하는 것을 기본안으로 한다. 신고·제재 기록은 운영 목적 보존 기간을 따로 정한다(STEP 46~47 에서 확정). |
| 삭제 | 사용자 노출 콘텐츠는 가능하면 `deleted_at`(soft delete)로 처리하고 물리 삭제는 보존 기간 이후 운영 절차로 한다. |
| 자동화 | 규칙 기반 처리 결과·실패 원인은 작업 이력 테이블에 남긴다(영역 N). 회원 제재·개인정보 노출·데이터 삭제는 자동 집행하지 않는다. AI 는 의심 사례에만 쓴다. |
| 미확인 정보 | 외부 자료에서 확인되지 않은 값은 NULL 로 두고 임의 값을 생성하지 않는다(정비사업·아파트 정보). |

## 2. 영역별 예정 테이블과 의존성

### A. 회원·프로필·인증 — STEP 06~10
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `profiles` | 회원 1명당 1행(`id` = `auth.users.id`), 닉네임(고유), 소개, 프로필 이미지 경로, 상태(정상·정지·탈퇴 대기) | `auth.users` |
| `profile_settings` | 알림·공개 범위 등 개인 설정 | `profiles` |
| `consents` | 약관·개인정보 처리방침 동의 버전과 동의 시각 | `profiles` |
- 로그인 연동은 Supabase Auth(네이버·카카오·구글, STEP 07~09). 프로필 확장·팔로우 연계는 STEP 16~17.
- **STEP 06 구현(로컬, `NOT_CONFIRMED`)**: `profiles`(`id`, `nickname` NULL=온보딩, `avatar_path`, `status` active/suspended, `created_at`, `updated_at`, 서버 기록 `nickname_set_at`·`nickname_changed_at`)와 `ensure_my_profile()`(INVOKER), 본인 전용 뷰 `my_profile_nickname_state`(다음 변경 가능일). 자세한 내용은 `docs/step06-profile-auth.md`. 닉네임 시각 열은 회원에게 열 SELECT 권한이 없으므로 앱은 `select *` 를 쓰지 않고 열을 명시한다.
- **닉네임 정책(확정)**: 최초 설정 후 60일마다 변경(횟수 제한·관리자 승인 없음), 변경 이력은 관리자만 열람. STEP 10 에서 `profiles_guard()` 의 잠금 분기를 60일 조건으로 교체하고 `profile_nickname_history`(추가 전용, 관리자만 조회, 회원 FK 대신 uuid 보관 여부는 탈퇴 정책과 함께 결정)를 만든다. 글·댓글은 닉네임을 복사하지 않고 `profiles.id` 로 연결해 변경이 즉시 반영되게 한다.
- 계정 상태 변경(제재·탈퇴 대기 추가)은 STEP 42~45 / STEP 10 에서 `status` CHECK 를 확장하고, 관리자 전용 서버 절차(`is_admin()` 확인 + `admin_audit_logs` 기록)가 `profiles_guard()` 의 상태 변경 차단을 통과하도록 가드를 함께 교체한다. 그 전에는 소유자·서비스 키 모두 상태를 바꿀 수 없다. `profile_settings`·`consents`·소개 등은 이후 STEP 에서 추가한다. 탈퇴 대기 상태는 STEP 10 에서 `status` 확장 여부를 정한다.
- 신규 DB 에는 `verification_status`, `school_level`, `subject`(교사 전용)를 만들지 않는다.

### B. 관리자 권한 — 기반 STEP 05(원격 적용 완료), 등록 절차 STEP 06 이후, 관리 화면 STEP 40
| 테이블·함수 | 내용 | 의존 |
| --- | --- | --- |
| `admin_roles` (05-1) | 관리자 권한 부여·해제 기록(`admin`, `super_admin`), RLS·쓰기 차단 | `auth.users` |
| `admin_audit_logs` (05-1) | 관리자 권한 변경 감사 기록. 추가 전용, 회원 FK 없음, `admin_roles` 변경 트리거가 같은 트랜잭션에서 기록 | 없음(uuid 만 보관) |
| `is_admin()`, `is_super_admin()` (05-1) | 호출자 권한으로 자기 행만 읽는 `SECURITY INVOKER` 함수 | `admin_roles` |
| `set_updated_at()` (05-1) | 공통 `updated_at` 트리거 함수 | 없음 |
| `admin_roles_guard()`, `admin_roles_audit()`, `admin_reject_change()` (05-1) | 변경 방어·감사 기록·추가 전용 강제 트리거 함수(직접 호출 권한 없음). 앞의 둘만 `SECURITY DEFINER` | `admin_roles`, `admin_audit_logs` |
- 최초 관리자는 STEP 06 이후 운영자가 승인된 절차(서비스 키 서버 스크립트 또는 SQL Editor)로 등록한다. 가짜 관리자·시드 데이터는 만들지 않는다.
- 상세 보안 구조와 재검토 결과는 4절.

### C. 게시판·게시글·댓글 — STEP 11~15
커뮤니티 구조는 `docs/requirements.md`(확정): 메뉴 = **정확히 4개**(전체게시판·자유게시판·광고게시판·가입인사), **독립 질문게시판 없음**, 광고게시판은 별도 상위 카테고리가 아니라 4개 메뉴 중 하나(내부 분류 5종, 영역 L `ad_boards`).

| 예정 테이블·열 | 내용 | 의존 |
| --- | --- | --- |
| `boards` | 저장 게시판은 `free`(자유게시판)·`ad`(광고게시판, 내부 분류는 영역 L `ad_boards`)·`welcome`(가입인사). 전체게시판은 저장 게시판이 아니라 자유·광고·가입인사를 모은 열람용 모음이며 필터는 전체/자유/질문/광고/가입인사(저장값 아님). 광고글은 전체게시판·메인 피드에 비율 제한으로만 포함하고 자유게시판·인기글에서는 제외(STEP 11 확인) | 없음 |
| `posts` | 작성자, 제목, 게시판, 상태, 조회수, `deleted_at` | `boards`, `profiles` |
| `posts.post_type` | `free`(자유) / `question`(질문) 두 값만 CHECK. **'전체'는 저장하지 않는다**(열람 필터). 정보·분석·토론은 `free` | `posts` |
| `posts.region_code` | `community_regions` 참조. 값: 창원 공통·의창구·성산구·마산합포구·마산회원구·진해구·기타. **'전체'는 저장하지 않는다** | `community_regions` |
| `community_regions` | 지역 코드·표시명·정렬(7행 기준 데이터). 추가 말머리·읍면동 분류는 없다 | 없음 |
| `comments` | 댓글·대댓글(`parent_id`, 깊이 제한). 질문 글에서는 "답변"으로 표시 | `posts`, `profiles` |
| `posts.accepted_comment_id`, `posts.resolved_at` | 답변 채택·해결 표시. `post_type = 'question'` 일 때만 값이 있도록 CHECK, 채택 댓글은 같은 글의 댓글이어야 함(트리거 또는 복합 FK) | `comments` |
- 인덱스 후보: `(board, post_type, region_code, created_at desc)` 로 유형·지역 탭 조회를 지원한다. 비회원은 공개 게시판 `select` 만 가능(`to anon, authenticated`).
- 가입인사 글의 유형·지역 적용 여부는 STEP 11 에서 확정한다(미적용이면 두 열을 NULL 허용 + 게시판별 CHECK).

### D. 리치 콘텐츠·미디어·첨부파일 — STEP 18~25
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `post_contents` | Tiptap 문서(JSON)와 정제된 렌더 본문, 스키마 버전 | `posts` |
| `media_assets` | 업로드 이미지·파일 메타(스토리지 경로, MIME, 크기, 검증 상태, 소유자) | `profiles` |
| `post_attachments` | 게시글–파일 연결 | `posts`, `media_assets` |
| `post_drafts` | 임시저장(본인만 읽기·쓰기, 보존 기간) | `profiles` |
| 스토리지 버킷 | 게시글 이미지·첨부·프로필 이미지(공개/비공개 결정 필요) | Storage 정책 |
- Storage 정책 변경은 위험 범주 PROTECTED 라 해당 STEP 에서 별도 승인을 받는다.

### E. 공감·팔로우·투표 — STEP 16~17
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `post_reactions`, `comment_reactions` | 공감(회원·대상당 1건 UNIQUE) | `posts`, `comments` |
| `follows` | 팔로우(자기 자신 CHECK) | `profiles` |
| `polls`, `poll_options`, `poll_votes` | 일반 게시글 투표(1인 1표 UNIQUE, 마감 시각) | `posts` |
- 공감 조작 방지 지표는 영역 K(STEP 42~45)와 연계한다. 주간 시장 전망 투표는 영역 I 의 별도 테이블(STEP 38).

### F. 알림·쪽지 — STEP 33
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `notifications`, `notification_preferences` | 수신자별 알림(종류, 대상 참조, 읽음 시각)과 수신 설정 | `profiles` |
| `direct_message_threads`, `direct_messages` | 쪽지(참여자 2인) | `profiles` |
| `user_blocks` | 회원 차단 | `profiles` |
- 실거래 관심 단지·조건 알림(STEP 34~37)과 키워드 알림(STEP 32)이 이 구조를 사용한다.

### G. 스크랩·구독·임시저장 — 스크랩 STEP 30~31, 키워드·구독 STEP 32, 임시저장 STEP 18~25
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `post_bookmarks` | 스크랩(회원·게시글 UNIQUE) | `posts` |
| `board_subscriptions`, `keyword_subscriptions` | 게시판·관심 키워드 구독 | `boards` |
| `post_drafts` | 영역 D 참조 | `profiles` |

### H. 검색·읽기 상태·개인화 — STEP 30~32
| 예정 테이블·객체 | 내용 | 의존 |
| --- | --- | --- |
| 검색 인덱스(`tsvector`/trgm) | 한글 검색 방식 결정 필요(확장 사용은 별도 승인) | `posts`, `comments` |
| `post_reads` | 읽음 상태(회원별 마지막 읽은 시각) | `posts` |

공유 기능(STEP 30, 요구사항: `docs/requirements.md` 공유 기능)은 **새 테이블 없이** 시작하는 것을 기본안으로 한다. 공유 이미지는 공개 데이터만으로 서버에서 요청 시 생성(캐시 가능)하고, 검색·공유 메타데이터는 페이지별 서버 메타데이터로 만든다. 생성 대상은 공개(비회원 열람 가능) 콘텐츠뿐이며 비공개 글·개인정보는 이미지 생성 경로가 읽지 않도록 한다. 공유 횟수 집계가 필요해지면 그때 `share_events`(콘텐츠 종류·ID·채널·시각, 개인 식별 없음)를 추가한다.

### I. 실거래가·아파트·정비사업·시장 전망 — STEP 34~37, 38
각 하위 테이블의 STEP 34~37 내 배분은 해당 STEP 시작 시 정한다. **이번 STEP 에서는 설계만 하며 테이블을 만들지 않는다.**

**지역·아파트·실거래가**
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `regions` | 창원시와 5개 구 및 법정동(읍면동은 부동산 데이터 전용, 커뮤니티 지역과 별개) | 없음 |
| `apartment_complexes` | 단지 기본 정보(공공데이터 자동 등록·갱신), 출처·갱신일, 관리자 수정 여부 | `regions` |
| `apartment_field_overrides` | 관리자가 수정한 값. 자동 갱신은 이 값을 덮어쓰지 않는다. 충돌 시 `data_conflicts` 로 | `apartment_complexes` |
| `real_estate_transactions` | 신규 공개 거래(유형, 가격, 전용면적, 층, 계약일, 공개일, 정정·해제 상태) | `apartment_complexes` |
| `transaction_ingestion_runs` | 수집 실행 이력(휴무일에도 수집, 성공·실패 원인, 건수) | 영역 N |
| `transaction_publications` | 자동 게시 이력(화~토 신규, 일요일 주간 종합, 월요일 휴무, 미게시 거래는 다음 게시에 반영) | `posts`, 거래 |
| `watched_complexes`, `watch_conditions` | 관심 단지·조건별 알림(가격대·면적·층수·기간·거래유형) | `profiles`, `notifications` |
| 집계 뷰·함수 | 상승/하락 금액·률 정렬, 신고가, 거래량 순위, 구·기간 필터 | 거래 테이블 |

**재건축·재개발(정비사업)**
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `redevelopment_zones` | 구역(창원시 전체). 확인된 값만 저장하고 모르는 값은 NULL(`verification_status`로 구분) | `regions` |
| `redevelopment_zone_events` | 인허가·사업계획 변경 이력(단계, 고시일, 변경 내용) | `redevelopment_zones` |
| `redevelopment_source_documents` | 자료 출처(URL·문서명), 고시일, 수집일, 원문 해시 | `redevelopment_zones` |
| `redevelopment_zone_revisions` | 수정 이력(수정 전·후 값, 수정자, 시각)과 복원 기준. 승인·반려 상태 | `redevelopment_zones`, `admin_roles` |
| `data_conflicts` | 신규 공식자료와 관리자 수정값이 다를 때 비교·검토 대기 항목 | `*_field_overrides`, 위 테이블 |
| `ai_document_analyses` | 필요 시 AI 문서 분석 결과(영역 K 와 공유). 검토 전에는 구역 데이터에 반영하지 않음 | 영역 K |

**시장 동향·전망 (STEP 38)**
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `market_outlook_weeks` | 주차별 전망 투표(`Asia/Seoul` 기준 주 시작·마감) | 없음 |
| `market_outlook_votes` | 회원 1인 주 1표 UNIQUE | `profiles`, 위 테이블 |
| `market_sentiment_snapshots` | 주차별 집계 결과(과거 결과·시장 심리 그래프용) | `market_outlook_weeks` |
| `market_trend_reports` | 실거래가 기반 자동 보고서. 수치는 통계에서만 가져오고, AI 해설은 선택·검증된 통계에 한정(`is_ai_commentary` 표시) | 거래 집계 |
- 관리자 직접 전망 작성은 필수 업무가 아니므로 필수 테이블에 포함하지 않는다.

### J. 신고·제재·이의신청 — STEP 42~45
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `content_reports`, `report_events` | 신고(대상 종류·ID, 사유, 처리 상태, 중복 묶음 키)와 처리 이력 | `profiles` |
| `sanctions` | 운영규칙에 따른 제재(경고·활동 제한·정지). 중대 제재는 관리자 승인 필요 | `profiles` |
| `sanction_appeals` | 이의신청과 결과 | `sanctions` |
- 자동 분류·우선순위는 규칙 기반. 신고 접수 UI 가 더 일찍 필요하면 STEP 11~15 에서 최소 접수 테이블만 앞당길 수 있다(결정 필요).

### K. 작업 세력 탐지·운영 자동화 — STEP 42~45
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `abuse_signals`, `abuse_cases` | 도배·공감 조작 등 규칙 기반 신호와 의심 사례(관리자 검토 상태) | `profiles` |
| `ai_review_requests` | 의심 사례에 한해 AI 분석 요청·결과(원문 최소화) | `abuse_cases` |
- 모든 업무에 AI 를 호출하지 않는다. 자동 제재·삭제는 하지 않고 관리자 검토 큐로 보낸다.

### L. 광고·공지·문의 — 광고 STEP 41, 공지·문의 STEP 40
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `notices`, `notice_reads` | 공지사항 | `admin_roles` |
| `member_inquiries`, `inquiry_replies` | 회원 문의와 답변 | `profiles` |
| `ad_slots`, `ads`, `ad_stats`, `ad_settings` | 기존 배너·슬롯형 광고 관리 — 기능은 보존. 이전 정책('1년 무노출'·'6개월 무료'·'출시일부터 유료')은 확정 사항이 아니며 무료·유료 전환과 단가는 `ad_settings` 설정값으로 관리 | `admin_roles` |
| `ad_boards` | **광고게시판 내부 분류 5종**(`interior_cleaning`, `exclusive_listing`, `exclusive_presale`, `furniture_appliance`, `other`) 정의. 광고게시판은 별도 상위 카테고리가 아니라 커뮤니티 4개 메뉴 중 하나이며, 전체게시판·메인 피드에는 비율 제한으로만 포함되고 자유게시판·인기글 쿼리에서는 제외된다 | 없음 |
| `advertiser_entitlements` | **이용권을 종류로 분리**: `kind` = `banner`(배너) / `ad_board`(광고 게시판). 열: `user_id`(또는 업체 식별), `starts_at`, `expires_at`, 상태, 가격 구분(`free`/`paid`), **체결 시점 가격 스냅샷**(소급 변경 금지), 부여·해제 기록(감사). 판정은 `now() between starts_at and expires_at` 로 하여 만료가 즉시 반영된다 | `profiles`, `admin_roles` |
| 공식 광고주 칭호 | 별도 저장 없이 **유효한 `banner` 이용권에서 파생**해 표시(만료 시 자동 해제). `ad_board` 이용권만으로는 칭호 없음. 일반 등급·기념회원과 독립 | `advertiser_entitlements` |
| `ad_posts` 상태 | 광고 게시글 상태: `published` / `hidden_expired`(이용권 만료로 즉시 비공개, `hidden_at` 기록) / `restored` / `purged`. 공개 조회는 이용권 유효성과 상태를 함께 검사해 만료 즉시 숨긴다(RLS·뷰) | `ad_boards`, `advertiser_entitlements` |
| 광고 보관·삭제 작업 | `hidden_at + 90일` 경과 글과 **첨부파일(Storage 포함)** 을 자동 삭제하는 예약 작업. 실행·실패 이력은 `job_runs`(영역 N)에 기록하고 수동 재시도 경로를 둔다. 보관 중 재결제 시 **업체가 선택한 글만 복구**(`restore_ad_posts` 서버 함수, 90일 경과분 복구 불가) | `job_runs` |
| 광고 설정·가격·허가 (`ad_settings` 확장) | **하드코딩 금지, 관리자센터에서 변경**: 무료/유료 전환, 광고게시판 이용료, 배너 위치별 단가, 최소·최대 계약 기간, 무료 운영 기간, 광고주 모집 기간, 가격 변경 예약(`effective_from`), 할인·무료 이용권, 작성·노출 제한, **광고글 최대 노출 비율(초기 추천값 20%, 확정값 아님)**. 값은 시점별 버전 행으로 두고 **체결된 계약은 체결 시점 가격을 보존(소급 변경 금지)**. 모든 변경은 이력(변경자·시각·전후 값, `admin_audit_logs` 확장 또는 별도 이력)에 기록 | `ad_settings`, `admin_audit_logs` |
| 겸직허가 연동 | 수익화 기본 OFF 플래그, 허가 `starts_on`·`ends_on`(관리자 설정, 변경 이력 기록). 유료 계약은 `계약 종료일 ≤ 허가 종료일` 일 때만 체결(서버 함수·CHECK 로 차단), 허가 만료 시 유료 판매·갱신 중단, 추가 허가 승인 후 재개. 서류 등 개인정보는 저장하지 않는다. 광고 중단 시 광고주 보호 정책은 STEP 41 에서 별도 확정 | `ad_settings`, `advertiser_entitlements` |
| 광고글 노출 | 전체게시판·메인 피드 조회에서 광고글을 **연속 배치하지 않고 설정 비율 이하로만** 섞는다(서버 쿼리/함수). 제목 앞 '광고' 표시는 뷰·앱에서 부여. 회원 개인 설정 `hide_ads`(회원별 설정 테이블, STEP 10·마이페이지)로 숨김. 자유게시판·실시간 인기글 쿼리는 광고 종류를 제외 | `posts`, `ad_boards`, `ad_settings` |
- **광고 정책 설계 원칙**(`docs/requirements.md` 광고 정책): 광고 게시글은 게시판 종류로 구분해 **자유게시판·실시간 인기글 집계에서 제외**하고 **전체게시판·메인 피드에는 제한적으로만 포함**하며, **승급·기념회원 실적 집계(영역 M) 에서는 제외**한다. 상업적 홍보 금지 위반은 신고·제재(영역 J)로 처리한다. 결제·이용권 상품 테이블은 가격과 결제 방식 확정 후 STEP 41 에서 설계한다.

### M. 회원 등급·승급·활동 기록 — STEP 39
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `member_levels` | 5단계(오솔길·골목길·소로·중로·대로) 정의 | 없음 |
| `member_level_states`, `member_level_history` | 회원별 현재 등급·승급 이력 | `profiles` |
| `member_activity_daily` | 일별 활동 집계(승급 계산용, 도배·조작 신호 반영) | `profiles` |
- 신규 회원은 오솔길에서 시작하며 자동 승급한다. 승급 조건·배지 디자인은 추후 확정한다.

**기념회원(STEP 39, 요구사항: `docs/requirements.md` 기념회원 제도).** 일반 등급과 별개로 관리하며 승급해도 유지된다.
| 예정 테이블·함수 | 내용 | 의존 |
| --- | --- | --- |
| `commemorative_kinds` | 자격 3종(`founding` 창립 / `early` 초기 / `pioneer` 개척)과 한도(`quota`, 창립 100·나머지 NULL=추후 확정), 테두리 색 | 없음 |
| `member_commemorations` | 지급 기록: `user_id`, `kind`, `granted_at`, `status`(`active`/`revoked`), `revoked_at`·`revoked_by`·사유. **UNIQUE (user_id, kind)** 로 중복 지급 차단 | `profiles`, `commemorative_kinds` |
| `member_attendance_days` | 출석일: `(user_id, attend_date)` UNIQUE. `attend_date` 는 **Asia/Seoul 기준 date** 라서 하루 1회만 인정 | `profiles` |
| `member_commemoration_progress` (뷰 또는 집계 테이블) | 조건 5종 달성 현황: 출석일 수, 유효 게시글·댓글 수, 받은 좋아요 수(본인·댓글 좋아요 제외), 유효 팔로워 수. 어뷰징 판정 실적 제외 | `posts`, `comments`, 공감·팔로우, 영역 K |
| `member_display_settings` | 기념 테두리 ON/OFF(`show_commemorative_border`). **서버에 1개 값**으로 저장해 PC·모바일이 연동. 자격·승급과 무관 | `profiles` |
- **원자적 지급.** 지급 함수(서버 전용 RPC, `SECURITY DEFINER` 최소화·`search_path` 고정)가 한 트랜잭션에서 `commemorative_kinds` 해당 행을 `FOR UPDATE` 로 잠그고 → 현재 `active` 지급 수가 `quota` 미만인지 확인 → `member_commemorations` 에 INSERT 한다. 동시 요청은 잠금으로 직렬화되어 한도를 넘지 않고, `UNIQUE (user_id, kind)` 가 같은 회원의 중복 지급을 막는다. 창립회원은 추가로 `seat_no` (1~100, UNIQUE) 를 두는 안을 STEP 39 에서 검토한다. **회수된 자리의 재지급 여부는 미확정이다**(확정 전에는 회수해도 자리를 되돌리지 않는 쪽이 안전하다).
- **선정 기준 시각.** 가입 순서가 아니라 다섯 조건을 모두 충족한 시각(`qualified_at`)을 기준으로 하되 동시 충족 시 순서 규칙은 STEP 39 에서 확정한다.
- 회원별 달성 현황과 자격별 선정 인원(지급 수 / 한도)을 화면에 표시한다. 회수는 관리자 검토(영역 N 감사 기록) 후 `status = 'revoked'` 로만 하며 자동 회수는 없다. 어뷰징 실적 제외는 영역 K(STEP 42~45) 신호와 연계한다.

### N. 운영 감사 및 작업 이력 — STEP 40(관리자 센터)에서 도입, 자동화 STEP(34~37, 42~45)이 사용
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `admin_audit_logs` | **관리자 권한 변경 기록은 STEP 05-1 에서 먼저 생성**한다(`admin_roles` 트리거 자동 기록). STEP 40 은 이 테이블을 읽는 조회 화면과, 권한 외 관리자 조치(공지·제재·설정 변경 등)를 담는 확장(별도 테이블 또는 열 추가)을 만든다. 개인정보 제외 | 회원 FK 없이 uuid 보관 |
| `job_runs`, `job_failures` | 자동화 작업(수집·게시·집계)의 실행·실패·재시도 기록과 수동 처리 경로 | 없음 |
- 감사 로그는 추가 전용으로 설계한다(앱·서버 키는 조회만, 소유자의 수정·삭제·비우기도 트리거로 거부). 보존기간·가명처리·만료 삭제 절차는 STEP 46 에서 확정한다. 수집 작업의 이력(`transaction_ingestion_runs`)이 STEP 34 에서 먼저 필요하면 `job_runs` 를 그 STEP 에서 앞당겨 만든다.

### O. 홍보·유입 분석 — 구현 STEP 미정(STEP 40 통계와 연계 후보), 개인정보 기준은 STEP 46
홍보 경로: **당근 지역 광고, 네이버 검색광고, 운영자 기존 블로그**(외부 홍보) + **SEO, 회원 자발적 공유**(자연 유입). 사이트 내부 광고는 영역 L 의 광고 정책(이용권 종류 분리, 무료·유료·가격·기간은 관리자 설정으로 확정 전)을 따르며 외부 홍보와 별개다. 분석 지표: 경로별 방문, 가입 전환, 회원 확보 비용(CAC), 재방문율.
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `marketing_channels` | 홍보 경로 정의: 코드(`daangn`, `naver_sa`, `blog`, `seo`, `member_share`), 표시명, 유료 여부 | 없음 |
| `marketing_campaigns` | 캠페인(경로·기간·UTM 값). 링크 출처 표식(`utm_source/medium/campaign`)과 매핑 | `marketing_channels` |
| `marketing_costs` | 경로·캠페인별 일자 비용(관리자 수기 입력, 광고 플랫폼 API 연동은 후속 검토) | `marketing_campaigns` |
| `marketing_visit_daily` | **일 단위 집계**(경로·일자별 방문 수·재방문 수). 개별 방문 로그나 IP 는 저장하지 않는 것을 기본안으로 함 | `marketing_channels` |
| `member_acquisition` | 회원 1명당 1행: 가입 경로(첫 방문 출처 표식 기준)·가입일. 가입 전환·CAC 계산용 | `profiles`, `marketing_channels` |
- 지표 계산: 가입 전환율 = 경로별 가입자 / 경로별 방문, CAC = 경로 비용 / 경로 신규 가입자, 재방문율 = 기간 내 2회 이상 방문한 방문자 비율(방문자 식별 방식은 쿠키 동의·개인정보 기준과 함께 STEP 46 에서 확정).
- 개인정보 최소화: 방문자 개인 식별 정보·IP·광고 플랫폼 계정 정보를 저장하지 않는다. 출처 표식은 링크 값만 쓴다.

**커뮤니티 현황판(요구사항: `docs/requirements.md` 커뮤니티 현황판).** 화면은 STEP 26~29, 집계는 STEP 40 통계와 연계(구현 STEP 미확정).
| 예정 테이블 | 내용 | 의존 |
| --- | --- | --- |
| `site_stats_daily` | 일자(Asia/Seoul)별 집계: 회원 수, 누적 게시글·댓글 수, 방문자 수. 꺾은선 그래프와 오늘·누적 값의 원천. 실제 집계만 저장 | `profiles`, 게시글·댓글 |
| `site_presence` (또는 외부 카운터) | 현재 접속자 근사: 최근 N분 활동 익명 카운트. 개인 식별 정보 미저장 | 없음 |
- 비회원에게 공개하는 값은 집계 숫자뿐이며 읽기 전용 RPC 또는 집계 테이블의 anon 조회 정책으로 노출한다(개인 식별 열 없음).

## 3. 의존 관계 요약

```
auth.users ─┬─ admin_roles ──(트리거)──▶ admin_audit_logs (STEP 05-1, 감사 기록은 회원 FK 없음)
            └─ profiles (A) ─┬─ posts/comments (C) ─┬─ 콘텐츠·미디어·임시저장 (D)
                             │                      ├─ 공감·팔로우·투표 (E)
                             │                      ├─ 스크랩·구독·검색 (G, H)
                             │                      └─ 실거래 자동 게시 (I)
                             ├─ 알림·쪽지 (F) ← 관심 단지 알림 (I)
                             ├─ 시장 전망 투표 (I, STEP 38)
                             ├─ 신고·제재 (J) ↔ 작업 세력 탐지·AI (K) → 회원 등급 (M)
                             └─ 문의·공지·광고 (L)
감사·작업 이력 (N): 모든 자동화(I, J, K, M)와 관리자 조치가 사용
```

## 4. 관리자 권한 보안 구조 (STEP 05-1 재검토 결과)

`supabase/migrations/20261216000000_step05_foundation.sql` 기준.

| 점검 항목 | 결과 |
| --- | --- |
| authenticated 의 자기 부여 | 불가. ① 쓰기 GRANT 없음 ② 쓰기 RLS 정책 없음 ③ 트리거가 `auth.uid()` 가 있는 세션의 변경을 거부(42501) — 3중 방어. `granted_by = user_id` 는 CHECK 로도 차단 |
| service_role 최소화 | 기본 권한도 회수. `select` + 열 단위 `insert(user_id, role, granted_by, note)` + `update(revoked_at, revoked_by, note)` 만 부여. `delete`·`role`/`granted_at` 변경 불가 |
| 해제 이력 보존 | 해제는 `revoked_at`/`revoked_by` 기록. 해제된 행은 트리거로 고정. 재부여·역할 변경은 새 행 |
| 유효 역할 중복 방지 | `unique (user_id) where revoked_at is null` — 회원당 유효한 행 최대 1개 |
| 일반/최고 관리자 | `role` CHECK(`admin`, `super_admin`), `is_admin()` 은 둘 다, `is_super_admin()` 은 최고 관리자만. 역할 변경은 해제 후 신규 부여만 가능. 최고 관리자 전용 작업 범위는 STEP 40 에서 정의 |
| 함수·트리거 실행 권한 | 함수 6개 모두 `public/anon/authenticated/service_role` 에서 회수. `is_admin`·`is_super_admin` 만 `authenticated`·`service_role` 에 부여(anon 제외). 트리거 함수(`admin_roles_guard`, `admin_roles_audit`, `admin_reject_change`, `set_updated_at`)는 직접 호출 권한 없음(트리거 실행에는 EXECUTE 불필요). **`SECURITY DEFINER` 는 `admin_roles_guard`·`admin_roles_audit` 2개뿐**이며 둘 다 `search_path = ''`. 사유: 서버 키에 `auth.users` 읽기와 감사 테이블 쓰기 권한을 주지 않기 위해 소유자 권한으로 최소 작업만 수행 |
| 회원 탈퇴 FK | 대상 회원 삭제 → 해당 행 `cascade` 삭제(감사 기록은 회원 FK 가 없어 남음). 부여자·해제자 삭제 → `set null` UPDATE. **FK 정리 예외는 "그 회원이 `auth.users` 에서 이미 사라졌을 때, 그 회원을 가리키던 값만 NULL 로 바꾸는 경우"로 한정**한다. 살아 있는 회원의 `granted_by`/`revoked_by` 를 NULL 로 지우거나 다른 열을 함께 바꾸는 UPDATE 는 예외가 아니므로 일반 UPDATE 로 해제자·부여자 이력을 지울 수 없다(이전 안의 "무조건 NULL 허용"을 수정) |
| `granted_by`/`revoked_by` 제한 | 적을 때는 **유효한(해제되지 않은) 최고 관리자 uuid** 여야 한다(아니면 23514). NULL 은 "수행 주체 미상"(임의 uuid 불가, 최초 관리자는 NULL). `granted_by` 는 등록 후 변경 불가, `revoked_by` 는 해제 때 한 번만 기록되고 해제 행은 고정. `granted_by = user_id` 는 CHECK 로 차단 |
| 해제 기록 무단 변경 | 해제된 행은 `admin_roles_guard` 가 모든 열의 변경을 거부(FK 정리 예외만 제외). 서버 키로 `revoked_by`/`revoked_at`/`note` 를 고치는 시도도 거부 |
| 기본 권한 범위 | `alter default privileges in schema public` 는 마이그레이션 실행 역할(postgres)이 **public 에 새로 만드는** 객체에만 적용된다. 기존 객체, `auth`·`storage` 등 Supabase 관리 스키마, 다른 역할이 만드는 객체, 함수의 PUBLIC 기본 EXECUTE 는 바뀌지 않으므로 객체별 명시적 revoke/grant 를 계속 쓴다. 적용 후 `pg_default_acl`·객체별 권한을 읽기 전용으로 확인한다(`docs/database-test-plan.md`) |
| 변경 감사 이력 | **`admin_audit_logs` 를 STEP 05-1 에 포함.** 아래 4-1 참고 |

### 4-1. 관리자 감사 기록 `admin_audit_logs` (STEP 05-1)
| 항목 | 내용 |
| --- | --- |
| 기록 시점 | `admin_roles` 의 `AFTER INSERT/UPDATE/DELETE` 트리거(`admin_roles_audit`)가 **권한 변경과 같은 트랜잭션**에서 INSERT. 기록 실패 시 권한 변경도 취소 |
| 사건 종류(`action`) | `grant_first`(최초 부여), `grant_additional`(추가·재부여), `revoke`(해제), `role_change`(역할 변경: 직전 해제와 같은 시각·다른 역할의 신규 부여로 판별. 해제 `revoke` 기록과 함께 2건. 서로 다른 요청·트랜잭션으로 처리하면 `revoke` + `grant_additional` 로 남는다), `note_change`(사유 수정, 내용은 복사하지 않음), `record_delete`(탈퇴 이외의 기록 삭제, 소유자 세션), `member_withdrawal`(회원 탈퇴 연쇄 삭제) |
| 컬럼 | 사건 ID `id`, 순번 `seq`, `occurred_at`(timestamptz, `clock_timestamp()`), `target_user_id`, `actor_user_id`(NULL 가능), `actor_kind`, `admin_role_id`, `old_role`/`new_role`, `old_status`/`new_status`(`none`/`active`/`revoked`), `reason`(≤200자, `admin_roles.note` 에서 복사) |
| 수행 주체 | `actor_kind`: `admin_member`(검증된 최고 관리자 uuid 기록), `system`(회원 탈퇴 연쇄), `unspecified`(알 수 없음 → `actor_user_id` NULL, 임의 uuid 를 만들지 않음). CHECK 로 일관성 강제 |
| 탈퇴 시 보존 | 회원 FK 없음 → `auth.users` 삭제에도 기록이 지워지거나 바뀌지 않는다 |
| 개인정보 | 이메일·전화번호·이름·키 미저장. uuid 와 짧은 사유만. 사유에 개인정보를 적지 않도록 UI(STEP 40)에서 안내. 보존기간·가명처리는 STEP 46 |
| 접근 | RLS 활성·정책 없음. `anon`/`authenticated` 권한 전부 없음. `service_role` 은 **조회만**(`INSERT`·`UPDATE`·`DELETE` 권한 없음). 소유자 세션의 수정·삭제·비우기도 `admin_reject_change` 트리거가 거부 |
| 한계 | 테이블 소유자(마이그레이션 역할)는 트리거를 끌 수 있다. 이 역할은 운영자 전용이며, 트리거 비활성화·`ALTER` 는 마이그레이션 승인 절차(위험 `RLS`/`GRANT`/`TRUNCATE` 표시)로만 한다. 만료 삭제는 STEP 46 에서 승인된 절차로 설계 |
| 조회 UI | STEP 40 |

### 4-2. 향후 구현 계획 (이번 STEP 에서는 구현하지 않음)
- **최고 관리자 관리(STEP 40).** 최고 관리자만 관리자를 임명·해제한다(DB 가 `granted_by`·`revoked_by` 를 유효한 최고 관리자로 제한). 관리자 센터에서 임명·해제 화면과 감사 기록 조회를 제공한다. 최고 관리자는 항상 2명 이상 유지하고 **마지막 최고 관리자의 해제·탈퇴는 서버 로직(필요 시 DB 제약)으로 막는 방안**을 STEP 40 에서 확정한다.
- **최초 관리자 등록(STEP 06 이후).** 운영자가 승인된 절차(서버 키 스크립트 또는 SQL Editor)로 `granted_by` NULL 의 최고 관리자 1명을 등록하고, 그 사실이 `grant_first`/`unspecified` 감사 기록으로 남는지 확인한다. 가짜 계정·시드는 만들지 않는다.
- **비상 복구.** 최고 관리자 전원이 권한을 잃은 경우에만 사용한다: 운영자가 SQL Editor(소유자 세션)에서 승인된 SQL 로 새 최고 관리자를 `granted_by` NULL 로 등록하고, 사유(`note`)에 사건 번호를 남기며, 이후 감사 기록을 검토한다. 절차 문서와 승인자 2인 확인은 STEP 46~47(운영규칙·보안)에서 확정한다. 비상 복구 때문에 트리거나 RLS 를 끄지 않는다.
- **감사 기록 보존·삭제(STEP 46).** 보존기간, uuid 의 가명처리, 만료 삭제를 위한 승인된 절차(트리거를 끄지 않고 전용 함수 또는 승인된 마이그레이션)를 정한다.

## 5. 적용 순서와 승인
1. `20261216000000_step05_foundation.sql` — **원격 적용 완료**(승인 `CONFIRMED 심우진 2026-12-16`, 신규 프로젝트 1건, 읽기 전용 검증 결과는 `docs/database-test-plan.md` 6절). 적용된 파일은 수정하지 않는다.
2. 이후 STEP 마다 영역별 마이그레이션을 새 파일로 추가한다. 각 파일은 `db:lint` 통과 후 사용자 승인을 받는다.
3. 테스트 방법은 `docs/database-test-plan.md`.
