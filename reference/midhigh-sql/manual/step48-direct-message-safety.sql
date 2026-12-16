-- =====================================================================
-- MIDHIGH STEP 48 — 쪽지 알림·읽음 관리·회원 차단·쪽지 신고 (적용용 마이그레이션 SQL, 자동 실행되지 않음)
--
-- 이 파일은 저장소에 보관만 하며 어떤 스크립트도 실행하지 않습니다.
-- STEP 44~46(알림) 과 STEP 47(step47-direct-messages.sql)이 이미 적용된 DB 위에서 사용자가 Supabase SQL Editor 에서
-- Part 0 -> Part A -> Part B 순서로 직접 수행합니다. 이전 STEP SQL 은 다시 실행하지 않습니다.
--
-- 적용 순서 권장: 클라이언트(STEP 48 알림 화면)를 먼저 배포한 뒤 이 SQL 을 적용하십시오.
--   적용 후에는 notification_list() 가 kind='message' 행을 돌려주는데, 이전 버전의 알림 화면은 이 종류를 모르는 값으로
--   보고 목록 전체를 오류로 처리합니다(쪽지를 받은 회원에 한함).
--
-- 정책
--   * 알림: 새 쪽지가 저장되면(direct_messages AFTER INSERT 트리거) 수신자에게 기존 public.notifications 에
--     kind='message' 알림 1건을 만듭니다. 알림에는 쪽지 본문·미리보기가 없고 (발신자, 쪽지 ID) 참조만 저장됩니다.
--     알림 목록·개수·읽음 처리는 기존 notification_list / notification_unread_count / notification_mark_read /
--     notification_mark_all_read 를 그대로 쓰며(같은 이름·같은 인자), 'message' 종류를 포함하도록 확장했습니다.
--     notification_list() 의 반환 컬럼 끝에 dm_id 가 추가됩니다(반환 타입이 바뀌므로 DROP 후 다시 만들고 권한을 다시 부여).
--     알림 생성이 실패해도 쪽지 전송은 취소되지 않습니다(STEP 44/45 와 같은 내부 예외 처리 + WARNING 로그, ID 만 기록).
--     같은 쪽지에 알림 2건이 생기지 않도록 notifications_message_unique(dm_id) 부분 고유 인덱스를 둡니다.
--     쪽지에는 게시글·댓글·익명 작성자 ID 가 없으므로 익명게시판 정보가 알림으로 들어올 경로가 없습니다.
--   * 읽음: direct_messages.read_at (NULL = 미열람). dm_mark_read(p_id) 는 수신자 본인의 쪽지만 바꾸며 남의 쪽지·없는 쪽지·
--     이미 읽은 쪽지는 모두 false 를 돌려줍니다. 같은 호출로 해당 쪽지의 알림도 읽음 처리합니다. 발신자에게 수신자의
--     열람 여부는 보여주지 않습니다(dm_list 의 is_unread 는 받은 쪽지함에서만 true 가 될 수 있음).
--     dm_unread_count() 는 호출자의 미열람 받은 쪽지 수를 서버에서 계산합니다. dm_get 은 STEP 47 정의 그대로입니다.
--   * 차단: direct_message_blocks(blocker_id, blocked_id). dm_block / dm_unblock / dm_block_list / dm_is_blocked 는
--     모두 auth.uid() 의 차단 관계만 다룹니다. 차단은 양방향 신규 전송 제한입니다: A 가 B 를 차단하면 A→B, B→A 모두
--     dm_send 가 '없는 회원·미승인 회원'과 완전히 같은 오류(dm_recipient_invalid)로 거절하므로 차단 사실을 알 수 없고,
--     dm_find_recipient 에서도 양방향으로 검색되지 않습니다. 이미 주고받은 쪽지는 삭제되지 않고 서로의 쪽지함에 남으며,
--     열람(dm_get)·읽음 처리·신고도 그대로 가능합니다. 본인 차단 금지, 중복 차단은 false 반환(오류 아님).
--     차단은 쪽지 기능에만 적용됩니다. 한 회원이 걸 수 있는 차단은 200명까지입니다. dm_is_blocked / dm_block_list 는
--     내가 건 차단만 알려주며 상대가 나를 차단했는지는 알려주지 않습니다.
--     동시성: dm_send 는 (발신자 잠금 -> 두 회원 쌍 잠금) 을 잡은 뒤 차단을 읽고, dm_block 도 같은 쌍 잠금을 잡고 기록하므로
--     차단 커밋 이후에 시작된·대기 중이던 전송은 반드시 차단을 보고 거절됩니다(READ COMMITTED 가정, Supabase 기본).
--     쌍 잠금은 항상 마지막에 잡아 교착이 없습니다. 기존 10분당 20건 전송 제한도 같은 발신자 잠금 아래에서 그대로 적용됩니다.
--   * 신고: direct_message_reports. dm_report(p_message_id, p_reason, p_detail) 은 그 쪽지의 수신자만 발신자를 신고할 수 있고
--     (발신자 본인·제3자·없는 쪽지는 모두 같은 dm_not_found), 같은 사람이 같은 쪽지를 두 번 신고하면 false(중복 저장 없음).
--     신고자는 1시간에 10건까지. 신고 내용은 비공개이며 회원이 읽는 RPC 는 없습니다(본인 신고도 조회 불가).
--     신고 시점의 본문을 스냅샷(message_body)으로 함께 저장합니다.
--   * 운영자 검토(STEP 57~59 에서 화면·RPC 구현): 이 SQL 은 운영자에게 어떤 권한도 부여하지 않으며 direct_messages 전체
--     열람 경로를 만들지 않습니다. 검토에 필요한 데이터(신고 사유·설명·스냅샷·상태 컬럼)는 모두 direct_message_reports
--     안에 있으므로, 이후 운영자 RPC 는 이 테이블만 읽으면 되고 쪽지함 전체를 볼 필요가 없습니다.
--   * 보존·탈퇴 정책(확인 필요): 쪽지가 지워져도 신고 스냅샷이 남도록 reports.message_id / reporter_id / reported_id 는
--     ON DELETE SET NULL 입니다. 따라서 회원이 탈퇴하면 쪽지(direct_messages)와 차단 관계는 삭제(CASCADE)되지만 접수된
--     신고의 본문 스냅샷은 자동 삭제되지 않고 남습니다(작성자 연결은 NULL 로 끊김). 보존 기간이나 삭제 시점은 법적 근거를
--     확인해 운영 정책으로 정해야 하며, 이 SQL 은 보존 기간을 정하지 않고 자동 삭제(파기) 작업도 만들지 않습니다.
--     보존기간·자동 파기 정책은 STEP 60 의 미결 과제입니다. 이후에도 운영자에게 direct_messages 전체 열람 권한을 부여하지 않습니다.
--   * 모든 새 테이블: RLS 사용, 정책 없음, anon/authenticated 권한 전면 회수, Realtime 미게시. 모든 RPC 는 SECURITY DEFINER +
--     search_path 고정 + auth.uid() 로만 호출자 판정 + 교사 인증(approved) 확인 후 authenticated 에게만 EXECUTE.
--   * 변경하지 않는 것: anon_private(익명게시판), STEP 42 보안 코드, profiles / posts / comments / post_likes / follows 와
--     그 정책·트리거, 알림 트리거 5개, 기존 알림 행(모두 보존).
--
-- 확인되지 않은 전제(게이트가 검사하며, 어긋나면 적용이 중단됩니다)
--   * STEP 44~47 객체가 모두 존재하고, 현재 역할이 notifications / direct_messages / 관련 함수의 소유자일 것.
--   * notifications_kind_check / notifications_shape_check 제약 이름이 STEP 45 와 같을 것.
-- =====================================================================


-- =====================================================================
-- Part 0. 읽기 전용 사전 점검 (적용 전에 실행, 쓰기 없음)
-- =====================================================================

-- 0-1. STEP 44~47 객체는 있어야 하고 STEP 48 객체는 없어야 함 (기대: present 행들만, STEP48-already-exists 행 없음)
select 'present' as state, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('notifications', 'direct_messages', 'notifications_follow_unique')
union all
select 'present', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('notification_list', 'notification_unread_count', 'notification_mark_read', 'notification_mark_all_read',
                    'dm_find_recipient', 'dm_send', 'dm_list', 'dm_get')
union all
select 'STEP48-already-exists', c.relname
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('direct_message_blocks', 'direct_message_reports', 'notifications_message_unique', 'direct_messages_unread_idx')
union all
select 'STEP48-already-exists', p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('dm_mark_read', 'dm_unread_count', 'dm_block', 'dm_unblock', 'dm_block_list', 'dm_is_blocked', 'dm_report',
                    'notify_on_dm_insert')
union all
select 'STEP48-already-exists', 'direct_messages.read_at'
where exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'direct_messages' and column_name = 'read_at')
union all
select 'STEP48-already-exists', 'notifications.dm_id'
where exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'notifications' and column_name = 'dm_id');

-- 0-2. 기존 데이터 건수 (기록용: 적용 후 notifications 의 기존 종류별 건수와 direct_messages 건수가 동일해야 함)
select 'direct_messages' as name, count(*) as rows from public.direct_messages
union all
select 'notifications:' || kind, count(*) from public.notifications group by kind
order by 1;

-- 0-3. notifications 제약 (기대: notifications_kind_check 는 comment/answer/like/follow 만, notifications_shape_check 는 3종 형태)
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.notifications'::regclass order by 1;

-- 0-3b. 기존 notification_* 함수의 반환 타입·권한 (기대: notification_list 는 8개 컬럼(read_at 까지, dm_id 없음), anon_exec=false, auth_exec=true;
--       적용 후에는 notification_list 에 dm_id 만 추가되어야 하고 나머지 3개는 동일해야 함)
select p.proname, pg_get_function_result(p.oid) as result, p.prosecdef as secdef,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'notification\_%' escape '\' order by 1;

-- 0-4. 교체·확장 대상 객체의 소유자 (기대: 모두 현재 적용 역할 또는 그 소속 역할)
select 'table' as kind, c.relname as name, pg_get_userbyid(c.relowner) as owner
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('notifications', 'direct_messages')
union all
select 'function', p.proname, pg_get_userbyid(p.proowner)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and (p.proname like 'dm\_%' escape '\' or p.proname like 'notification\_%' escape '\')
order by 1, 2;

-- 0-5. direct_messages 의 기존 트리거 (기대: 0행)
select tgname from pg_trigger where tgrelid = 'public.direct_messages'::regclass and not tgisinternal;

-- 0-6. FOR ALL TABLES 게시 없음 (기대: 0행)
select pubname from pg_publication where puballtables;


-- =====================================================================
-- Part A. 적용 (단일 트랜잭션, 게이트 실패 시 전체 중단)
-- =====================================================================
begin;

do $$
declare
  v_missing text;
begin
  if to_regclass('public.notifications') is null
     or to_regprocedure('public.notification_list()') is null
     or to_regprocedure('public.notification_unread_count()') is null
     or to_regprocedure('public.notification_mark_read(bigint)') is null
     or to_regprocedure('public.notification_mark_all_read()') is null then
    raise exception 'step48 abort: STEP 44-46 notification objects not found';
  end if;
  if to_regclass('public.direct_messages') is null
     or to_regprocedure('public.dm_find_recipient(text)') is null
     or to_regprocedure('public.dm_send(uuid, text)') is null
     or to_regprocedure('public.dm_list(text, integer)') is null
     or to_regprocedure('public.dm_get(bigint)') is null then
    raise exception 'step48 abort: STEP 47 objects (direct_messages / dm_*) not found';
  end if;

  select string_agg(want.t || '.' || want.c || ' (' || want.ty || ')', ', ') into v_missing
  from (values
    ('direct_messages', 'id', 'bigint'), ('direct_messages', 'sender_id', 'uuid'), ('direct_messages', 'recipient_id', 'uuid'),
    ('direct_messages', 'body', 'text'), ('direct_messages', 'created_at', 'timestamp with time zone'),
    ('notifications', 'id', 'bigint'), ('notifications', 'recipient_id', 'uuid'), ('notifications', 'actor_id', 'uuid'),
    ('notifications', 'kind', 'text'), ('notifications', 'post_id', 'uuid'), ('notifications', 'comment_id', 'uuid'),
    ('notifications', 'read_at', 'timestamp with time zone'),
    ('posts', 'id', 'uuid'), ('posts', 'board_type', 'text'),
    ('profiles', 'id', 'uuid'), ('profiles', 'verification_status', 'text')
  ) as want (t, c, ty)
  where not exists (
    select 1 from information_schema.columns ic
    where ic.table_schema = 'public' and ic.table_name = want.t and ic.column_name = want.c
      and (ic.data_type = want.ty or (want.ty = 'text' and ic.data_type in ('text', 'character varying')))
  );
  if v_missing is not null then
    raise exception 'step48 abort: unexpected or missing columns: %', v_missing;
  end if;

  if not exists (select 1 from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_kind_check')
     or not exists (select 1 from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_shape_check') then
    raise exception 'step48 abort: notifications_kind_check / notifications_shape_check not found (STEP 45 schema differs)';
  end if;
  if to_regclass('public.notifications_follow_unique') is null then
    raise exception 'step48 abort: STEP 45 objects not found';
  end if;

  -- STEP 45/46 의 기존 알림 정의가 예상과 같은지 확인한다. 다르면 아래에서 제약·함수를 교체하면 기존 동작을 바꿀 수 있으므로 중단한다.
  if not exists (
       select 1 from pg_constraint
       where conrelid = 'public.notifications'::regclass and conname = 'notifications_kind_check'
         and pg_get_constraintdef(oid) ~ '''comment''' and pg_get_constraintdef(oid) ~ '''answer'''
         and pg_get_constraintdef(oid) ~ '''like''' and pg_get_constraintdef(oid) ~ '''follow'''
         and pg_get_constraintdef(oid) !~ '''message''')
     or not exists (
       select 1 from pg_constraint
       where conrelid = 'public.notifications'::regclass and conname = 'notifications_shape_check'
         and pg_get_constraintdef(oid) ~ 'comment' and pg_get_constraintdef(oid) ~ 'like' and pg_get_constraintdef(oid) ~ 'follow'
         and pg_get_constraintdef(oid) !~ 'dm_id') then
    raise exception 'step48 abort: notifications_kind_check / notifications_shape_check differ from STEP 45 (comment, answer, like, follow)';
  end if;
  if pg_get_function_result('public.notification_list()'::regprocedure)
       <> 'TABLE(id bigint, kind text, actor_id uuid, post_id uuid, board_type text, post_title text, created_at timestamp with time zone, read_at timestamp with time zone)'
     or pg_get_function_result('public.notification_unread_count()'::regprocedure) <> 'integer'
     or pg_get_function_result('public.notification_mark_read(bigint)'::regprocedure) <> 'boolean'
     or pg_get_function_result('public.notification_mark_all_read()'::regprocedure) <> 'integer' then
    raise exception 'step48 abort: notification_* return types differ from STEP 46';
  end if;
  if exists (
    select 1 from pg_proc p
    where p.oid in ('public.notification_list()'::regprocedure, 'public.notification_unread_count()'::regprocedure,
                    'public.notification_mark_read(bigint)'::regprocedure, 'public.notification_mark_all_read()'::regprocedure)
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or not has_function_privilege('authenticated', p.oid, 'EXECUTE') or not p.prosecdef)
  ) then
    raise exception 'step48 abort: notification_* privileges / security mode differ from STEP 46';
  end if;

  -- 같은 알림 함수·쪽지 함수·테이블을 바꿀 수 있는 소유자여야 한다(그렇지 않으면 중간에 실패하므로 미리 중단).
  if exists (
    select 1 from pg_class c
    where c.oid in ('public.notifications'::regclass, 'public.direct_messages'::regclass)
      and not pg_has_role(current_user, c.relowner, 'USAGE')
  ) then
    raise exception 'step48 abort: current role does not own public.notifications / public.direct_messages';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname like 'dm\_%' escape '\' or p.proname like 'notification\_%' escape '\')
      and not pg_has_role(current_user, p.proowner, 'USAGE')
  ) then
    raise exception 'step48 abort: current role does not own the dm_* / notification_* functions';
  end if;

  if to_regprocedure('auth.uid()') is null then
    raise exception 'step48 abort: auth.uid() not found';
  end if;
  if not has_table_privilege(current_user, 'auth.users', 'REFERENCES') then
    raise exception 'step48 abort: current role cannot REFERENCE auth.users';
  end if;
  if exists (select 1 from pg_publication where puballtables) then
    raise exception 'step48 abort: a FOR ALL TABLES publication exists';
  end if;
  if exists (select 1 from pg_trigger where tgrelid = 'public.direct_messages'::regclass and not tgisinternal) then
    raise exception 'step48 abort: public.direct_messages already has triggers';
  end if;

  if to_regclass('public.direct_message_blocks') is not null
     or to_regclass('public.direct_message_reports') is not null
     or to_regclass('public.notifications_message_unique') is not null
     or to_regclass('public.direct_messages_unread_idx') is not null
     or exists (
       select 1 from information_schema.columns
       where table_schema = 'public'
         and ((table_name = 'direct_messages' and column_name = 'read_at') or (table_name = 'notifications' and column_name = 'dm_id'))
     )
     or exists (
       select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname in ('dm_mark_read', 'dm_unread_count', 'dm_block', 'dm_unblock', 'dm_block_list', 'dm_is_blocked', 'dm_report',
                           'notify_on_dm_insert')
     ) then
    raise exception 'step48 abort: STEP 48 objects already exist';
  end if;
end
$$;

-- A-1. 쪽지 읽음 컬럼 (NULL = 미열람). 기존 쪽지는 모두 미열람으로 보존된다.
alter table public.direct_messages add column read_at timestamptz;
create index direct_messages_unread_idx on public.direct_messages (recipient_id) where read_at is null;

-- A-2. 차단 (차단한 사람이 PK 의 앞쪽). 두 회원 중 한 쪽이 탈퇴하면 관계도 삭제된다.
create table public.direct_message_blocks (
  blocker_id uuid        not null references auth.users (id) on delete cascade,
  blocked_id uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint direct_message_blocks_no_self check (blocker_id <> blocked_id)
);
create index direct_message_blocks_blocked_idx on public.direct_message_blocks (blocked_id, blocker_id);

-- A-3. 쪽지 신고 (비공개). 신고 시점 본문 스냅샷을 함께 저장하며, 원본 쪽지·회원이 삭제되어도 신고는 남는다(SET NULL).
create table public.direct_message_reports (
  id              bigint      generated always as identity primary key,
  message_id      bigint      references public.direct_messages (id) on delete set null,
  reporter_id     uuid        references auth.users (id) on delete set null,
  reported_id     uuid        references auth.users (id) on delete set null,
  reason          text        not null,
  detail          text,
  message_body    text        not null,
  message_sent_at timestamptz not null,
  status          text        not null default 'open',
  created_at      timestamptz not null default now(),
  reviewed_at     timestamptz,
  reviewed_by     uuid        references auth.users (id) on delete set null,
  review_note     text,
  constraint direct_message_reports_once unique (reporter_id, message_id),
  constraint direct_message_reports_reason_check check (reason in ('spam', 'harassment', 'inappropriate', 'privacy', 'other')),
  constraint direct_message_reports_status_check check (status in ('open', 'reviewing', 'resolved', 'dismissed')),
  constraint direct_message_reports_detail_check check (
    detail is null
    or (detail = btrim(detail, E' \t\r\n')
        and char_length(detail) between 1 and 500
        and detail !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]')
  ),
  constraint direct_message_reports_other_needs_detail check (reason <> 'other' or detail is not null),
  constraint direct_message_reports_body_check check (char_length(message_body) between 1 and 1000),
  constraint direct_message_reports_note_check check (review_note is null or char_length(review_note) <= 1000)
);
create index direct_message_reports_queue_idx    on public.direct_message_reports (status, created_at desc, id desc);
create index direct_message_reports_reporter_idx on public.direct_message_reports (reporter_id, created_at desc);
create index direct_message_reports_message_idx  on public.direct_message_reports (message_id);

-- A-4. RLS 활성화(정책 없음 = 일반 역할 전면 거부) + 기본 부여 권한 명시 회수
alter table public.direct_message_blocks  enable row level security;
alter table public.direct_message_reports enable row level security;
revoke all on table public.direct_message_blocks  from public, anon, authenticated;
revoke all on table public.direct_message_reports from public, anon, authenticated;
revoke all on sequence public.direct_message_reports_id_seq from public, anon, authenticated;

-- A-5. notifications 확장: 쪽지 알림(kind='message')은 dm_id 만 참조한다. 기존 행은 새 제약을 그대로 만족한다.
alter table public.notifications add column dm_id bigint references public.direct_messages (id) on delete cascade;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('comment', 'answer', 'like', 'follow', 'message'));

alter table public.notifications drop constraint notifications_shape_check;
alter table public.notifications add constraint notifications_shape_check check (
     (kind in ('comment', 'answer') and post_id is not null and comment_id is not null and dm_id is null)
  or (kind = 'like'                 and post_id is not null and comment_id is null     and dm_id is null)
  or (kind = 'follow'               and post_id is null     and comment_id is null     and dm_id is null)
  or (kind = 'message'              and post_id is null     and comment_id is null     and dm_id is not null)
);

-- 같은 쪽지에 알림이 두 번 생기지 않도록 한다.
create unique index notifications_message_unique on public.notifications (dm_id) where kind = 'message';

-- A-6. 새 쪽지 알림 트리거. 수신자·발신자는 저장된 쪽지 행에서만 가져온다. 본문은 읽지도 저장하지도 않는다.
create function public.notify_on_dm_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- 알림은 부가 기능이므로 실패해도 쪽지 INSERT 는 취소하지 않는다. 원인은 WARNING 으로 로그에 남기며 ID 만 기록한다
  -- (Supabase Dashboard > Logs > Postgres 에서 'step48 notify failed' 로 검색).
  begin
    if new.sender_id = new.recipient_id then
      return new;
    end if;
    insert into public.notifications (recipient_id, actor_id, kind, dm_id)
    values (new.recipient_id, new.sender_id, 'message', new.id)
    on conflict (dm_id) where kind = 'message' do nothing;
  exception when others then
    raise warning 'step48 notify failed: trigger=dm_insert sqlstate=% message=% dm_id=%', sqlstate, sqlerrm, new.id;
  end;
  return new;
end
$$;

revoke all on function public.notify_on_dm_insert() from public, anon, authenticated;

create trigger notify_on_dm_insert
  after insert on public.direct_messages
  for each row execute function public.notify_on_dm_insert();

-- A-7. 기존 알림 RPC 확장 ('message' 종류 포함). 이름·인자는 그대로이며 notification_list 만 반환 컬럼 끝에 dm_id 가 추가된다.
drop function public.notification_list();

create function public.notification_list()
returns table (
  id          bigint,
  kind        text,
  actor_id    uuid,
  post_id     uuid,
  board_type  text,
  post_title  text,
  created_at  timestamptz,
  read_at     timestamptz,
  dm_id       bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  return query
  select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at, n.read_at, n.dm_id
  from public.notifications n
  left join public.posts p on p.id = n.post_id
  where n.recipient_id = v_uid
    and (n.kind in ('follow', 'message') or p.board_type in ('free', 'welcome', 'question'))
  order by n.created_at desc, n.id desc
  limit 30;
end
$$;

create or replace function public.notification_unread_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  select count(*)::integer into v_count
  from public.notifications n
  left join public.posts p on p.id = n.post_id
  where n.recipient_id = v_uid
    and n.read_at is null
    and (n.kind in ('follow', 'message') or p.board_type in ('free', 'welcome', 'question'));
  return v_count;
end
$$;

create or replace function public.notification_mark_read(p_id bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  update public.notifications n
  set read_at = now()
  where n.id = p_id and n.recipient_id = v_uid and n.read_at is null
    and (n.kind in ('follow', 'message') or exists (
      select 1 from public.posts p where p.id = n.post_id and p.board_type in ('free', 'welcome', 'question')
    ));
  return found;
end
$$;

create or replace function public.notification_mark_all_read()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'notification_login_required' using errcode = '28000';
  end if;
  update public.notifications n
  set read_at = now()
  where n.recipient_id = v_uid and n.read_at is null
    and (n.kind in ('follow', 'message') or exists (
      select 1 from public.posts p where p.id = n.post_id and p.board_type in ('free', 'welcome', 'question')
    ));
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke all on function public.notification_list()           from public, anon, authenticated;
revoke all on function public.notification_unread_count()   from public, anon, authenticated;
revoke all on function public.notification_mark_read(bigint) from public, anon, authenticated;
revoke all on function public.notification_mark_all_read()  from public, anon, authenticated;
grant execute on function public.notification_list()            to authenticated;
grant execute on function public.notification_unread_count()    to authenticated;
grant execute on function public.notification_mark_read(bigint) to authenticated;
grant execute on function public.notification_mark_all_read()   to authenticated;

-- A-8. 수신자 검색: STEP 47 정의에 '나를 차단한 회원 제외'만 추가 (차단당했다는 사실을 검색 결과로도 알 수 없다)
create or replace function public.dm_find_recipient(p_nickname text)
returns table (
  id           uuid,
  nickname     text,
  school_level text,
  subject      text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_nick text;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  v_nick := btrim(p_nickname);
  if v_nick is null or char_length(v_nick) not between 1 and 30 or v_nick ~ '[[:cntrl:]]' then
    raise exception 'dm_invalid_nickname' using errcode = '22023';
  end if;
  return query
  select m.id, m.nickname::text, m.school_level::text, m.subject::text
  from (
    select pr.id, pr.nickname, pr.school_level, pr.subject, pr.verification_status,
           count(*) over () as same_nickname
    from public.profiles pr
    where pr.nickname = v_nick
  ) m
  where m.same_nickname = 1
    and m.verification_status = 'approved'
    and m.id <> v_uid
    and not exists (
      select 1 from public.direct_message_blocks b
      where (b.blocker_id = m.id and b.blocked_id = v_uid) or (b.blocker_id = v_uid and b.blocked_id = m.id)
    );
end
$$;

-- A-9. 전송: STEP 47 정의에 '수신자가 나를 차단했는가' 검사만 추가. 차단은 없는 회원·미승인 회원과 같은 오류로 응답한다.
create or replace function public.dm_send(p_recipient_id uuid, p_body text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_body text;
  v_id   bigint;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_recipient_id is not null and p_recipient_id = v_uid then
    raise exception 'dm_self_message' using errcode = '22023';
  end if;
  v_body := btrim(p_body, E' \t\r\n');
  if v_body is null
     or char_length(v_body) not between 1 and 1000
     or v_body !~ '[^[:space:]]'
     or v_body ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' then
    raise exception 'dm_invalid_body' using errcode = '22023';
  end if;
  -- 없는 회원, 미승인 회원, NULL 은 구분하지 않고 같은 오류로 응답한다.
  if p_recipient_id is null
     or not exists (
       select 1 from public.profiles pr where pr.id = p_recipient_id and pr.verification_status = 'approved'
     ) then
    raise exception 'dm_recipient_invalid' using errcode = 'P0002';
  end if;
  -- 같은 발신자의 동시 전송이 한도를 우회하지 못하도록 직렬화
  perform pg_advisory_xact_lock(hashtextextended('dm_send:' || v_uid::text, 0));
  -- 두 회원 사이의 차단과 전송을 직렬화한다(dm_block 과 같은 잠금). 잠금을 잡은 뒤에 차단 여부를 읽으므로
  -- 동시에 실행된 dm_block 이 커밋된 뒤라면 반드시 차단이 보이고, 먼저 커밋된 쪽지는 차단 이전에 보낸 것으로 취급된다.
  -- 잠금은 항상 마지막에 잡으므로(발신자 잠금 -> 쌍 잠금) 교착이 생기지 않는다.
  perform pg_advisory_xact_lock(hashtextextended(
    'dm_pair:' || least(v_uid, p_recipient_id)::text || ':' || greatest(v_uid, p_recipient_id)::text, 0));
  -- 양방향 차단(내가 차단했거나 상대가 나를 차단)은 없는 회원과 같은 오류로 응답해 차단 여부를 드러내지 않는다.
  if exists (
    select 1 from public.direct_message_blocks b
    where (b.blocker_id = p_recipient_id and b.blocked_id = v_uid) or (b.blocker_id = v_uid and b.blocked_id = p_recipient_id)
  ) then
    raise exception 'dm_recipient_invalid' using errcode = 'P0002';
  end if;
  if (select count(*) from public.direct_messages dm
      where dm.sender_id = v_uid and dm.created_at > now() - interval '10 minutes') >= 20 then
    raise exception 'dm_rate_limited' using errcode = '54000';
  end if;
  insert into public.direct_messages (sender_id, recipient_id, body)
  values (v_uid, p_recipient_id, v_body)
  returning public.direct_messages.id into v_id;
  return v_id;
end
$$;

-- A-10. 쪽지함 목록: STEP 47 과 같고 is_unread 가 추가된다(받은 쪽지함에서만 true 가 될 수 있음). 반환 타입이 바뀌므로 DROP 후 다시 만든다.
drop function public.dm_list(text, integer);

create function public.dm_list(p_box text, p_page integer)
returns table (
  id          bigint,
  other_id    uuid,
  preview     text,
  created_at  timestamptz,
  total_count bigint,
  is_unread   boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := coalesce(p_page, 1);
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_box is null or p_box not in ('inbox', 'sent') then
    raise exception 'dm_invalid_box' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 10000 then
    raise exception 'dm_invalid_page' using errcode = '22023';
  end if;
  return query
  select dm.id,
         case when p_box = 'inbox' then dm.sender_id else dm.recipient_id end,
         regexp_replace(left(dm.body, 80), '\s+', ' ', 'g'),
         dm.created_at,
         count(*) over (),
         (p_box = 'inbox' and dm.read_at is null)
  from public.direct_messages dm
  where (p_box = 'inbox' and dm.recipient_id = v_uid)
     or (p_box = 'sent' and dm.sender_id = v_uid)
  order by dm.created_at desc, dm.id desc
  limit 10 offset (v_page - 1) * 10;
end
$$;

-- A-11. 읽음 처리: 수신자 본인의 쪽지만 바꾼다. 남의 쪽지·없는 쪽지·이미 읽은 쪽지는 모두 false (차이를 알려주지 않음).
--       같은 호출에서 이 쪽지의 내 알림도 읽음 처리한다(수신자 조건이 같으므로 남의 알림은 바뀌지 않는다).
create function public.dm_mark_read(p_id bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_changed boolean;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  update public.direct_messages dm
  set read_at = now()
  where dm.id = p_id and dm.recipient_id = v_uid and dm.read_at is null;
  v_changed := found;
  update public.notifications n
  set read_at = now()
  where n.kind = 'message' and n.dm_id = p_id and n.recipient_id = v_uid and n.read_at is null;
  return v_changed;
end
$$;

-- A-12. 내 미열람 받은 쪽지 수 (서버에서 auth.uid() 기준으로 계산)
create function public.dm_unread_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  select count(*)::integer into v_count
  from public.direct_messages dm
  where dm.recipient_id = v_uid and dm.read_at is null;
  return v_count;
end
$$;

-- A-13. 차단. 새로 차단했으면 true, 이미 차단 중이면 false. 본인 차단·없는 회원·한도(200명) 초과는 오류.
create function public.dm_block(p_member_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_new integer;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_member_id is not null and p_member_id = v_uid then
    raise exception 'dm_self_block' using errcode = '22023';
  end if;
  if p_member_id is null or not exists (select 1 from public.profiles pr where pr.id = p_member_id) then
    raise exception 'dm_member_invalid' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dm_block:' || v_uid::text, 0));
  -- dm_send 와 같은 쌍 잠금(항상 마지막에 잡음): 진행 중인 전송이 끝난 뒤에 차단이 기록되고, 차단 커밋 이후의 전송은 차단을 본다.
  perform pg_advisory_xact_lock(hashtextextended(
    'dm_pair:' || least(v_uid, p_member_id)::text || ':' || greatest(v_uid, p_member_id)::text, 0));
  if exists (select 1 from public.direct_message_blocks b where b.blocker_id = v_uid and b.blocked_id = p_member_id) then
    return false;
  end if;
  if (select count(*) from public.direct_message_blocks b where b.blocker_id = v_uid) >= 200 then
    raise exception 'dm_block_limit' using errcode = '54000';
  end if;
  insert into public.direct_message_blocks (blocker_id, blocked_id)
  values (v_uid, p_member_id)
  on conflict (blocker_id, blocked_id) do nothing;
  get diagnostics v_new = row_count;
  return v_new = 1;
end
$$;

-- A-14. 차단 해제. 해제했으면 true, 차단 중이 아니었으면 false.
create function public.dm_unblock(p_member_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  delete from public.direct_message_blocks b
  where b.blocker_id = v_uid and b.blocked_id = p_member_id;
  return found;
end
$$;

-- A-15. 내 차단 목록 (본인이 건 차단만, 최신순 최대 200명). 나를 차단한 회원을 알려주는 경로는 없다.
create function public.dm_block_list()
returns table (
  member_id  uuid,
  blocked_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  return query
  select b.blocked_id, b.created_at
  from public.direct_message_blocks b
  where b.blocker_id = v_uid
  order by b.created_at desc, b.blocked_id
  limit 200;
end
$$;

-- A-16. 내가 이 회원을 차단 중인지 (상대가 나를 차단했는지는 알 수 없다)
create function public.dm_is_blocked(p_member_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  return exists (
    select 1 from public.direct_message_blocks b where b.blocker_id = v_uid and b.blocked_id = p_member_id
  );
end
$$;

-- A-17. 쪽지 신고. 그 쪽지의 수신자만 발신자를 신고할 수 있다(발신자·제3자·없는 쪽지는 모두 같은 dm_not_found).
--       접수했으면 true, 이미 신고했으면 false. 신고는 회원이 읽을 수 있는 경로가 없는 비공개 테이블에만 저장된다.
create function public.dm_report(p_message_id bigint, p_reason text, p_detail text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_detail    text;
  v_sender    uuid;
  v_body      text;
  v_sent_at   timestamptz;
  v_new       integer;
begin
  if v_uid is null then
    raise exception 'dm_login_required' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved'
  ) then
    raise exception 'dm_teacher_required' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('spam', 'harassment', 'inappropriate', 'privacy', 'other') then
    raise exception 'dm_invalid_report' using errcode = '22023';
  end if;
  v_detail := nullif(btrim(p_detail, E' \t\r\n'), '');
  if v_detail is not null and (char_length(v_detail) > 500 or v_detail ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]') then
    raise exception 'dm_invalid_report' using errcode = '22023';
  end if;
  if p_reason = 'other' and v_detail is null then
    raise exception 'dm_invalid_report' using errcode = '22023';
  end if;

  select dm.sender_id, dm.body, dm.created_at
  into v_sender, v_body, v_sent_at
  from public.direct_messages dm
  where dm.id = p_message_id and dm.recipient_id = v_uid;
  if not found then
    raise exception 'dm_not_found' using errcode = 'P0002';
  end if;

  -- 같은 신고자의 동시 요청이 중복 저장이나 한도 우회를 만들지 못하도록 직렬화
  perform pg_advisory_xact_lock(hashtextextended('dm_report:' || v_uid::text, 0));
  if exists (select 1 from public.direct_message_reports r where r.reporter_id = v_uid and r.message_id = p_message_id) then
    return false;
  end if;
  if (select count(*) from public.direct_message_reports r
      where r.reporter_id = v_uid and r.created_at > now() - interval '1 hour') >= 10 then
    raise exception 'dm_rate_limited' using errcode = '54000';
  end if;
  insert into public.direct_message_reports
    (message_id, reporter_id, reported_id, reason, detail, message_body, message_sent_at)
  values
    (p_message_id, v_uid, v_sender, p_reason, v_detail, v_body, v_sent_at)
  on conflict (reporter_id, message_id) do nothing;
  get diagnostics v_new = row_count;
  return v_new = 1;
end
$$;

-- A-18. EXECUTE 권한: PUBLIC/anon 제거, authenticated 만 허용 (함수 내부에서 로그인·교사 인증을 다시 검사)
revoke all on function public.dm_find_recipient(text)       from public, anon, authenticated;
revoke all on function public.dm_send(uuid, text)           from public, anon, authenticated;
revoke all on function public.dm_list(text, integer)        from public, anon, authenticated;
revoke all on function public.dm_mark_read(bigint)          from public, anon, authenticated;
revoke all on function public.dm_unread_count()             from public, anon, authenticated;
revoke all on function public.dm_block(uuid)                from public, anon, authenticated;
revoke all on function public.dm_unblock(uuid)              from public, anon, authenticated;
revoke all on function public.dm_block_list()               from public, anon, authenticated;
revoke all on function public.dm_is_blocked(uuid)           from public, anon, authenticated;
revoke all on function public.dm_report(bigint, text, text) from public, anon, authenticated;

grant execute on function public.dm_find_recipient(text)       to authenticated;
grant execute on function public.dm_send(uuid, text)           to authenticated;
grant execute on function public.dm_list(text, integer)        to authenticated;
grant execute on function public.dm_mark_read(bigint)          to authenticated;
grant execute on function public.dm_unread_count()             to authenticated;
grant execute on function public.dm_block(uuid)                to authenticated;
grant execute on function public.dm_unblock(uuid)              to authenticated;
grant execute on function public.dm_block_list()               to authenticated;
grant execute on function public.dm_is_blocked(uuid)           to authenticated;
grant execute on function public.dm_report(bigint, text, text) to authenticated;

commit;


-- =====================================================================
-- Part B. 읽기 전용 사후 검증 (모두 기대값과 일치해야 함)
-- =====================================================================

-- B-1. 새 테이블은 일반 역할이 직접 접근할 수 없고 RLS 가 켜져 있음
--      (기대: 2행, anon_access=false, auth_access=false, rls_enabled=true) 와 정책 0행, Realtime 0행
select c.relname,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          as anon_access,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_access,
       c.relrowsecurity                                                           as rls_enabled
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('direct_message_blocks', 'direct_message_reports', 'direct_messages', 'notifications')
order by 1;
select * from pg_policies
where schemaname = 'public' and tablename in ('direct_message_blocks', 'direct_message_reports', 'direct_messages', 'notifications');
select * from pg_publication_tables
where schemaname = 'public' and tablename in ('direct_message_blocks', 'direct_message_reports', 'direct_messages', 'notifications');

-- B-2. 함수 (기대: dm_* 11개 + notification_* 4개 모두 secdef=true, search_path_fixed=true, anon_exec=false, auth_exec=true;
--      notify_on_dm_insert 는 anon/auth 모두 false)
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       p.prosecdef as secdef,
       exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg = 'search_path=""') as search_path_fixed,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
       pg_get_userbyid(p.proowner)                               as owner
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and (p.proname like 'dm\_%' escape '\' or p.proname like 'notification\_%' escape '\' or p.proname = 'notify_on_dm_insert')
order by 1;

-- B-3. 제약·인덱스 (기대: notifications_kind_check 에 comment/answer/like/follow/message 모두, notifications_shape_check 4종,
--      notifications_not_self_check·notifications_comment_unique 등 기존 제약 유지, notifications_message_unique 존재,
--      direct_message_reports 에 reporter_role 컬럼 없음)
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in ('public.notifications'::regclass, 'public.direct_message_blocks'::regclass, 'public.direct_message_reports'::regclass)
order by conrelid::regclass::text, conname;
select tablename, indexname from pg_indexes
where schemaname = 'public' and tablename in ('notifications', 'direct_messages', 'direct_message_blocks', 'direct_message_reports')
order by 1, 2;

-- B-4. 트리거 (기대: direct_messages 에 notify_on_dm_insert 1개 enabled='O', 기존 알림 트리거 5개는 그대로)
select tgrelid::regclass as table_name, tgname, tgenabled, tgfoid::regproc as function_name
from pg_trigger
where tgrelid in ('public.direct_messages'::regclass, 'public.comments'::regclass, 'public.post_likes'::regclass, 'public.follows'::regclass)
  and not tgisinternal
order by 1, 2;

-- B-5. 기존 데이터 보존 (기대: Part 0-2 와 동일. 'notifications:message' 행은 새 쪽지를 보내기 전까지 없음)
select 'direct_messages' as name, count(*) as rows, count(*) filter (where read_at is null) as unread from public.direct_messages
union all
select 'notifications:' || kind, count(*), count(*) filter (where read_at is null) from public.notifications group by kind
order by 1;

-- B-6. 신고·차단 테이블은 비어 있음 (기대: 0, 0)
select (select count(*) from public.direct_message_blocks) as blocks, (select count(*) from public.direct_message_reports) as reports;

-- B-7. 기존 공개 게시판 정책 무변경 (Part 적용 전과 동일해야 함)
select tablename, policyname, cmd from pg_policies
where schemaname = 'public' and tablename in ('posts', 'comments', 'post_likes', 'follows') order by 1, 2;


-- =====================================================================
-- Part C. 롤백 (필요 시에만 수동 실행, 기본 주석 처리)
--
-- 경고: 아래를 실행하면 차단 목록, 신고(스냅샷 포함), 쪽지 읽음 기록, 'message' 알림 행이 영구 삭제됩니다.
--       운영 데이터가 생긴 뒤에는 백업 후 수동으로 판단하십시오. STEP 48 클라이언트 코드를 먼저 되돌리세요.
--       STEP 47 쪽지(direct_messages 행)와 STEP 44~46 알림 행은 삭제되지 않습니다.
--       notification_unread_count / mark_read / mark_all_read 는 'message' 행이 없어지면 STEP 46 정의와 동작이 같으므로
--       그대로 둡니다(원문이 필요하면 step46-notification-read.sql 의 A-3 ~ A-5 를 다시 실행).
-- =====================================================================
-- begin;
-- drop trigger if exists notify_on_dm_insert on public.direct_messages;
-- drop function if exists public.notify_on_dm_insert();
-- delete from public.notifications where kind = 'message';
-- drop function if exists public.notification_list();
-- drop index if exists public.notifications_message_unique;
-- alter table public.notifications drop constraint notifications_shape_check;
-- alter table public.notifications drop constraint notifications_kind_check;
-- alter table public.notifications drop column dm_id;
-- alter table public.notifications add constraint notifications_kind_check check (kind in ('comment', 'answer', 'like', 'follow'));
-- alter table public.notifications add constraint notifications_shape_check check (
--      (kind in ('comment', 'answer') and post_id is not null and comment_id is not null)
--   or (kind = 'like'                 and post_id is not null and comment_id is null)
--   or (kind = 'follow'               and post_id is null     and comment_id is null)
-- );
-- create function public.notification_list()
-- returns table (id bigint, kind text, actor_id uuid, post_id uuid, board_type text, post_title text, created_at timestamptz, read_at timestamptz)
-- language plpgsql stable security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid();
-- begin
--   if v_uid is null then raise exception 'notification_login_required' using errcode = '28000'; end if;
--   return query
--   select n.id, n.kind, n.actor_id, n.post_id, p.board_type, p.title, n.created_at, n.read_at
--   from public.notifications n left join public.posts p on p.id = n.post_id
--   where n.recipient_id = v_uid and (n.kind = 'follow' or p.board_type in ('free', 'welcome', 'question'))
--   order by n.created_at desc, n.id desc limit 30;
-- end
-- $f$;
-- revoke all on function public.notification_list() from public, anon, authenticated;
-- grant execute on function public.notification_list() to authenticated;
-- drop function if exists public.dm_report(bigint, text, text);
-- drop function if exists public.dm_is_blocked(uuid);
-- drop function if exists public.dm_block_list();
-- drop function if exists public.dm_unblock(uuid);
-- drop function if exists public.dm_block(uuid);
-- drop function if exists public.dm_unread_count();
-- drop function if exists public.dm_mark_read(bigint);
-- drop function if exists public.dm_list(text, integer);
-- create function public.dm_list(p_box text, p_page integer)
-- returns table (id bigint, other_id uuid, preview text, created_at timestamptz, total_count bigint)
-- language plpgsql stable security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid(); v_page integer := coalesce(p_page, 1);
-- begin
--   if v_uid is null then raise exception 'dm_login_required' using errcode = '28000'; end if;
--   if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
--     raise exception 'dm_teacher_required' using errcode = '42501';
--   end if;
--   if p_box is null or p_box not in ('inbox', 'sent') then raise exception 'dm_invalid_box' using errcode = '22023'; end if;
--   if v_page < 1 or v_page > 10000 then raise exception 'dm_invalid_page' using errcode = '22023'; end if;
--   return query
--   select dm.id, case when p_box = 'inbox' then dm.sender_id else dm.recipient_id end,
--          regexp_replace(left(dm.body, 80), '\s+', ' ', 'g'), dm.created_at, count(*) over ()
--   from public.direct_messages dm
--   where (p_box = 'inbox' and dm.recipient_id = v_uid) or (p_box = 'sent' and dm.sender_id = v_uid)
--   order by dm.created_at desc, dm.id desc limit 10 offset (v_page - 1) * 10;
-- end
-- $f$;
-- revoke all on function public.dm_list(text, integer) from public, anon, authenticated;
-- grant execute on function public.dm_list(text, integer) to authenticated;
-- create or replace function public.dm_send(p_recipient_id uuid, p_body text)
-- returns bigint language plpgsql volatile security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid(); v_body text; v_id bigint;
-- begin
--   if v_uid is null then raise exception 'dm_login_required' using errcode = '28000'; end if;
--   if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
--     raise exception 'dm_teacher_required' using errcode = '42501';
--   end if;
--   if p_recipient_id is not null and p_recipient_id = v_uid then raise exception 'dm_self_message' using errcode = '22023'; end if;
--   v_body := btrim(p_body, E' \t\r\n');
--   if v_body is null or char_length(v_body) not between 1 and 1000 or v_body !~ '[^[:space:]]'
--      or v_body ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' then
--     raise exception 'dm_invalid_body' using errcode = '22023';
--   end if;
--   if p_recipient_id is null or not exists (
--     select 1 from public.profiles pr where pr.id = p_recipient_id and pr.verification_status = 'approved'
--   ) then
--     raise exception 'dm_recipient_invalid' using errcode = 'P0002';
--   end if;
--   perform pg_advisory_xact_lock(hashtextextended('dm_send:' || v_uid::text, 0));
--   if (select count(*) from public.direct_messages dm
--       where dm.sender_id = v_uid and dm.created_at > now() - interval '10 minutes') >= 20 then
--     raise exception 'dm_rate_limited' using errcode = '54000';
--   end if;
--   insert into public.direct_messages (sender_id, recipient_id, body) values (v_uid, p_recipient_id, v_body)
--   returning public.direct_messages.id into v_id;
--   return v_id;
-- end
-- $f$;
-- create or replace function public.dm_find_recipient(p_nickname text)
-- returns table (id uuid, nickname text, school_level text, subject text)
-- language plpgsql stable security definer set search_path = ''
-- as $f$
-- declare v_uid uuid := auth.uid(); v_nick text;
-- begin
--   if v_uid is null then raise exception 'dm_login_required' using errcode = '28000'; end if;
--   if not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
--     raise exception 'dm_teacher_required' using errcode = '42501';
--   end if;
--   v_nick := btrim(p_nickname);
--   if v_nick is null or char_length(v_nick) not between 1 and 30 or v_nick ~ '[[:cntrl:]]' then
--     raise exception 'dm_invalid_nickname' using errcode = '22023';
--   end if;
--   return query
--   select m.id, m.nickname::text, m.school_level::text, m.subject::text
--   from (select pr.id, pr.nickname, pr.school_level, pr.subject, pr.verification_status, count(*) over () as same_nickname
--         from public.profiles pr where pr.nickname = v_nick) m
--   where m.same_nickname = 1 and m.verification_status = 'approved' and m.id <> v_uid;
-- end
-- $f$;
-- drop index if exists public.direct_messages_unread_idx;
-- alter table public.direct_messages drop column read_at;
-- drop table if exists public.direct_message_reports;
-- drop table if exists public.direct_message_blocks;
-- commit;
