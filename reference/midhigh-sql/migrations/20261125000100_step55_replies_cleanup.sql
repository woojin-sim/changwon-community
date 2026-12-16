-- MIDHIGH migration: step55_replies_cleanup
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack: RLS, GRANT, PROTECTED
-- rollback: 대댓글·정리 큐를 쓰기 전(운영자 확인 후)에만 되돌린다. 이 파일이 만든 함수·트리거·정책·테이블·열(comments.parent_id, comments.edited_at, anon_private.comments.parent_id)을 제거하며, 열 제거는 대댓글 데이터가 사라지므로 별도 승인이 필요하다. 20261125000000_step55_media.sql 이 먼저 적용돼 있어야 한다.
--
-- STEP 55 보완: 질문·가입인사 본문 이미지, 일반·익명 대댓글, 일반 댓글 수정, Storage 정리 큐.
--   * 본문 이미지: 기존 reserve_post_attachment 는 자유게시판 전용이라 변경하지 않고, 질문·가입인사용 reserve_post_image 를 새로 추가한다.
--     이미지 확장자(jpg/jpeg/png/webp)만, 본인 글만, 글당 총 10개·100MiB(기존 첨부와 합산) 로 제한한다. 읽기 정책은 기존 정책을 바꾸지 않고 추가 정책으로만 연다.
--   * 대댓글: 1단계만 허용한다(대댓글의 대댓글 금지). 부모는 같은 글의 최상위 댓글이어야 한다. 기존 댓글은 parent_id 가 NULL 이라 그대로 보존된다.
--     일반 댓글의 UPDATE 권한은 열지 않고 comment_update RPC(본인 댓글만)로 수정한다.
--     익명 대댓글은 기존 anon_create_comment 를 그대로 호출(익명 번호 규칙 재사용)한 뒤 parent_id 만 기록한다. 반환 값에 작성자 식별값이 없다.
--   * 정리 큐: 사진 연결 행이나 글이 어떤 경로(사용자 삭제·관리자 삭제·연쇄 삭제)로 지워져도 트리거가 삭제 대상 Storage 경로를 큐에 남긴다.
--     서버(서비스 키)만 큐를 읽고 처리하며 실패하면 큐에 남아 다시 시도한다. 큐는 RLS 활성화, 일반 역할 권한 없음.
--   * 기존 STEP 41/54 SQL, anon_private 기존 테이블·함수, STEP 53 증빙서류 구조는 변경하지 않는다.

do $$
begin
  if to_regclass('public.comment_images') is null or to_regclass('anon_private.comment_images') is null then
    raise exception 'step55 replies abort: 20261125000000_step55_media.sql must be applied first';
  end if;
  if to_regclass('public.post_attachment_upload_reservations') is null then
    raise exception 'step55 replies abort: post_attachment_upload_reservations is missing';
  end if;
  if to_regprocedure('public.anon_create_comment(bigint,text)') is null
     or to_regprocedure('anon_private.require_teacher()') is null then
    raise exception 'step55 replies abort: anonymous board functions are missing';
  end if;
  if exists (
    select 1 from information_schema.columns
    where (table_schema = 'public' and table_name = 'comments' and column_name in ('parent_id', 'edited_at'))
       or (table_schema = 'anon_private' and table_name = 'comments' and column_name = 'parent_id')
  ) then
    raise exception 'step55 replies abort: reply columns already exist';
  end if;
  if to_regclass('public.storage_cleanup_queue') is not null then
    raise exception 'step55 replies abort: storage_cleanup_queue already exists';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and policyname = 'midhigh_post_images_read_boards'
  ) then
    raise exception 'step55 replies abort: storage policy already exists';
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. 질문·가입인사 본문 이미지
-- ---------------------------------------------------------------------------------------------
create function public.reserve_post_image(p_post_id uuid, p_file_size bigint, p_extension text)
returns table (reservation_id uuid, object_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid           uuid := auth.uid();
  v_extension     text := lower(coalesce(p_extension, ''));
  v_prefix        text;
  v_count         bigint;
  v_bytes         numeric;
  v_pending_count bigint;
  v_pending_bytes numeric;
  v_path          text;
  v_id            uuid;
begin
  if v_uid is null or not coalesce(public.midhigh_is_approved_peer(v_uid), false) then
    raise exception 'teacher approval required' using errcode = '42501';
  end if;
  if p_post_id is null or not exists (
    select 1 from public.posts p
    where p.id = p_post_id and p.author_id = v_uid and p.board_type in ('question', 'welcome')
  ) then
    raise exception 'post_image_forbidden' using errcode = '42501';
  end if;
  if p_file_size is null or p_file_size < 1 or p_file_size > 20971520 then
    raise exception 'post_image_size' using errcode = '22023';
  end if;
  if v_extension not in ('jpg', 'jpeg', 'png', 'webp') then
    raise exception 'post_image_type' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_post_id::text, 0));

  v_prefix := v_uid::text || '/' || p_post_id::text || '/';

  select count(*), coalesce(sum((o.metadata ->> 'size')::numeric), 0)
    into v_count, v_bytes
  from storage.objects o
  where o.bucket_id = 'post-attachments' and left(o.name, length(v_prefix)) = v_prefix;

  select count(*), coalesce(sum(r.file_size), 0)
    into v_pending_count, v_pending_bytes
  from public.post_attachment_upload_reservations r
  where r.post_id = p_post_id
    and r.expires_at > now()
    and not exists (select 1 from storage.objects o where o.bucket_id = 'post-attachments' and o.name = r.object_path);

  if v_count + v_pending_count + 1 > 10 then
    raise exception 'post_image_count' using errcode = '22023';
  end if;
  if v_bytes + v_pending_bytes + p_file_size > 104857600 then
    raise exception 'post_image_bytes' using errcode = '22023';
  end if;

  v_path := v_prefix || gen_random_uuid()::text || '.' || v_extension;

  insert into public.post_attachment_upload_reservations (post_id, user_id, object_path, file_size)
  values (p_post_id, v_uid, v_path, p_file_size)
  returning id into v_id;

  reservation_id := v_id;
  object_path := v_path;
  return next;
end
$$;

revoke all on function public.reserve_post_image(uuid, bigint, text) from public, anon;
grant execute on function public.reserve_post_image(uuid, bigint, text) to authenticated;

-- 질문·가입인사 글의 본문 이미지(이미지 확장자 파일)를 승인 교사가 읽을 수 있게 하는 추가 정책. 기존 정책은 변경하지 않는다.
create policy midhigh_post_images_read_boards on storage.objects
  for select to authenticated
  using (
    bucket_id = 'post-attachments'
    and lower(storage.extension(name)) in ('jpg', 'jpeg', 'png', 'webp')
    and exists (
      select 1 from public.posts p
      where p.id::text = (storage.foldername(name))[2]
        and p.author_id::text = (storage.foldername(name))[1]
        and p.board_type in ('question', 'welcome')
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 2. 일반 게시판 대댓글·댓글 수정
-- ---------------------------------------------------------------------------------------------
alter table public.comments add column parent_id uuid references public.comments (id) on delete cascade;
alter table public.comments add column edited_at timestamptz;

create index comments_parent_id_idx on public.comments (parent_id) where parent_id is not null;

grant insert (parent_id) on public.comments to authenticated;
grant select (parent_id, edited_at) on public.comments to authenticated;

create function public.midhigh_comment_parent_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_parent_post uuid;
  v_parent_parent uuid;
begin
  if new.parent_id is null then
    return new;
  end if;
  select c.post_id, c.parent_id into v_parent_post, v_parent_parent
  from public.comments c where c.id = new.parent_id;
  -- 부모가 없거나, 다른 글의 댓글이거나, 이미 대댓글이면 거부(1단계만 허용). 존재 여부를 구분해 알리지 않는다.
  if v_parent_post is null or v_parent_post <> new.post_id or v_parent_parent is not null then
    raise exception 'comment_reply_invalid' using errcode = '22023';
  end if;
  return new;
end
$$;

revoke all on function public.midhigh_comment_parent_guard() from public, anon, authenticated;

create trigger midhigh_comment_parent_guard
  before insert on public.comments
  for each row execute function public.midhigh_comment_parent_guard();

create function public.comment_update(p_comment_id uuid, p_content text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_rows integer;
begin
  if v_uid is null or not coalesce(public.midhigh_is_approved_peer(v_uid), false) then
    raise exception 'comment_forbidden' using errcode = '42501';
  end if;
  if p_content is null or char_length(btrim(p_content)) not between 1 and 2000 then
    raise exception 'comment_invalid' using errcode = '22023';
  end if;
  update public.comments c
     set content = btrim(p_content), edited_at = now()
   where c.id = p_comment_id and c.author_id = v_uid;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'comment_forbidden' using errcode = '42501';
  end if;
end
$$;

revoke all on function public.comment_update(uuid, text) from public, anon;
grant execute on function public.comment_update(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. 익명라운지 대댓글 (작성자 식별값 반환 없음)
-- ---------------------------------------------------------------------------------------------
alter table anon_private.comments add column parent_id bigint references anon_private.comments (id) on delete cascade;

create index anon_comments_parent_id_idx on anon_private.comments (parent_id) where parent_id is not null;

create function anon_private.comment_parent_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_parent_post bigint;
  v_parent_parent bigint;
begin
  if new.parent_id is null then
    return new;
  end if;
  select c.post_id, c.parent_id into v_parent_post, v_parent_parent
  from anon_private.comments c where c.id = new.parent_id;
  if v_parent_post is null or v_parent_post <> new.post_id or v_parent_parent is not null then
    raise exception 'anon_reply_invalid' using errcode = '22023';
  end if;
  return new;
end
$$;

create trigger anon_comment_parent_guard
  before insert or update of parent_id on anon_private.comments
  for each row execute function anon_private.comment_parent_guard();

-- 기존 anon_create_comment(익명 번호 부여·길이 검증 포함)를 그대로 호출한 뒤 부모만 기록한다. 호출자 본인이 만든 댓글에만 기록된다.
create function public.anon_create_reply(p_parent_id bigint, p_content text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := anon_private.require_teacher();
  v_post bigint;
  v_id   bigint;
begin
  select c.post_id into v_post
  from anon_private.comments c
  where c.id = p_parent_id and c.parent_id is null;
  if v_post is null then
    raise exception 'anon_not_found_or_forbidden' using errcode = '42501';
  end if;
  v_id := public.anon_create_comment(v_post, p_content);
  update anon_private.comments c set parent_id = p_parent_id
   where c.id = v_id
     and exists (select 1 from anon_private.comment_authors ca where ca.comment_id = c.id and ca.author_id = v_uid);
  return v_id;
end
$$;

-- 글의 대댓글 관계((댓글 번호, 부모 댓글 번호))만 돌려준다. 작성자·사용자 식별값은 없다.
create function public.anon_comment_parents(p_post_id bigint)
returns table (comment_id bigint, parent_comment_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
    select c.id, c.parent_id
    from anon_private.comments c
    where c.post_id = p_post_id and c.parent_id is not null;
end
$$;

revoke all on function public.anon_create_reply(bigint, text) from public, anon;
revoke all on function public.anon_comment_parents(bigint) from public, anon;
revoke all on function anon_private.comment_parent_guard() from public, anon, authenticated;
grant execute on function public.anon_create_reply(bigint, text) to authenticated;
grant execute on function public.anon_comment_parents(bigint) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Storage 정리 큐 (사용자 삭제·관리자 삭제·연쇄 삭제 공통)
-- ---------------------------------------------------------------------------------------------
create table public.storage_cleanup_queue (
  id          bigint generated always as identity primary key,
  bucket      text        not null,
  object_path text        not null,
  is_prefix   boolean     not null default false,
  attempts    integer     not null default 0,
  created_at  timestamptz not null default now(),
  constraint storage_cleanup_queue_bucket_check check (bucket in ('comment-images', 'anon-comment-images', 'post-attachments')),
  constraint storage_cleanup_queue_unique unique (bucket, object_path)
);

alter table public.storage_cleanup_queue enable row level security;

revoke all on public.storage_cleanup_queue from public, anon, authenticated;

create function public.midhigh_enqueue_comment_image_cleanup()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.storage_cleanup_queue (bucket, object_path)
  values (tg_argv[0], old.storage_path)
  on conflict (bucket, object_path) do nothing;
  return old;
end
$$;

create function public.midhigh_enqueue_post_files_cleanup()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if old.author_id is not null then
    insert into public.storage_cleanup_queue (bucket, object_path, is_prefix)
    values ('post-attachments', old.author_id::text || '/' || old.id::text || '/', true)
    on conflict (bucket, object_path) do nothing;
  end if;
  return old;
end
$$;

revoke all on function public.midhigh_enqueue_comment_image_cleanup() from public, anon, authenticated;
revoke all on function public.midhigh_enqueue_post_files_cleanup() from public, anon, authenticated;

create trigger midhigh_comment_images_cleanup
  after delete on public.comment_images
  for each row execute function public.midhigh_enqueue_comment_image_cleanup('comment-images');

create trigger midhigh_anon_comment_images_cleanup
  after delete on anon_private.comment_images
  for each row execute function public.midhigh_enqueue_comment_image_cleanup('anon-comment-images');

create trigger midhigh_posts_files_cleanup
  after delete on public.posts
  for each row execute function public.midhigh_enqueue_post_files_cleanup();

-- 서버(service_role) 전용: 처리할 항목을 가져오고, 끝난 항목은 지우고 실패한 항목은 시도 횟수만 올려 큐에 남긴다.
create function public.storage_cleanup_claim(p_limit integer)
returns table (id bigint, bucket text, object_path text, is_prefix boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select q.id, q.bucket, q.object_path, q.is_prefix
  from public.storage_cleanup_queue q
  where q.attempts < 10
  order by q.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

create function public.storage_cleanup_finish(p_done bigint[], p_failed bigint[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.storage_cleanup_queue q where q.id = any (coalesce(p_done, '{}'));
  update public.storage_cleanup_queue q set attempts = q.attempts + 1 where q.id = any (coalesce(p_failed, '{}'));
end
$$;

revoke all on function public.storage_cleanup_claim(integer) from public, anon, authenticated;
revoke all on function public.storage_cleanup_finish(bigint[], bigint[]) from public, anon, authenticated;
grant execute on function public.storage_cleanup_claim(integer) to service_role;
grant execute on function public.storage_cleanup_finish(bigint[], bigint[]) to service_role;
