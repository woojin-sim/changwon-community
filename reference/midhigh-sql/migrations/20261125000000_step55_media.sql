-- MIDHIGH migration: step55_media
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack: RLS, GRANT, PROTECTED
-- rollback: 본문 이미지·동영상·댓글 사진이 아직 없음을 확인한 뒤(운영자 승인 필요) STEP 54 의 midhigh_rich_node_ok / midhigh_rich_is_valid / midhigh_posts_rich_guard 정의로 되돌리고, 이 파일이 만든 함수·정책·테이블(public.comment_images, anon_private.comment_images)·버킷을 제거한다(삭제 작업은 별도 승인 필요). 버킷의 Storage 객체는 먼저 운영자가 확인한다.
--
-- STEP 55: 본문 이미지·동영상 임베드, 댓글 사진(일반·익명라운지).
--   * 본문(content_rich) 검증 함수에 image(저장 경로만)·video(서비스+영상 ID만) 노드를 추가한다. 외부 URL·임의 HTML 은 허용하지 않는다.
--     이미지 최대 10장, 동영상 최대 5개. 이미지 경로는 "<작성자>/<게시글>/<파일>" 이어야 하고 해당 글 작성자 폴더의 실제 객체여야 한다.
--   * 기존 STEP 54 마이그레이션 파일은 변경하지 않고 create or replace 로 함수 정의만 교체한다(권한·트리거 연결 유지).
--   * public.comment_images(일반 댓글 사진)·anon_private.comment_images(익명 댓글 사진): RLS 활성화, 직접 쓰기 권한 없음.
--     연결·해제는 SECURITY DEFINER RPC 로만 하며 auth.uid() 로 호출자·작성자를 확인한다. 클라이언트가 보낸 사용자 ID 는 쓰지 않는다.
--   * 익명 댓글 사진은 작성자·게시글 ID 가 들어가지 않는 무작위 경로(<32hex>.<확장자>)만 쓰고, 어떤 RPC 도 작성자 식별값을 반환하지 않는다.
--     anon_private 의 기존 테이블·함수·권한은 변경하지 않고 새 테이블·새 public RPC 만 추가한다.
--   * 새 비공개 버킷 comment-images, anon-comment-images: 업로드는 서버(서비스 키)만 하고, 승인 교사만 읽을 수 있다.
--   * 기존 post-attachments 버킷에는 본인 폴더 DELETE 정책이 없어 첨부가 있는 글의 삭제·첨부 삭제가 막히던 문제를 보완한다.

do $$
begin
  if to_regclass('public.posts') is null or to_regclass('public.comments') is null or to_regclass('public.profiles') is null then
    raise exception 'step55 abort: public.posts/comments/profiles are missing';
  end if;
  if to_regclass('anon_private.comments') is null or to_regclass('anon_private.comment_authors') is null
     or to_regclass('anon_private.post_authors') is null then
    raise exception 'step55 abort: anon_private base tables are missing';
  end if;
  if to_regprocedure('anon_private.require_teacher()') is null then
    raise exception 'step55 abort: anon_private.require_teacher() is missing';
  end if;
  if to_regprocedure('public.midhigh_rich_node_ok(jsonb,integer,boolean)') is null
     or to_regprocedure('public.midhigh_rich_is_valid(jsonb)') is null
     or to_regprocedure('public.midhigh_posts_rich_guard()') is null then
    raise exception 'step55 abort: STEP 54 rich content functions are missing';
  end if;
  if to_regclass('public.comment_images') is not null or to_regclass('anon_private.comment_images') is not null then
    raise exception 'step55 abort: comment_images tables already exist';
  end if;
  if exists (select 1 from storage.buckets where id in ('comment-images', 'anon-comment-images')) then
    raise exception 'step55 abort: comment image buckets already exist';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'comment\_image\_%' escape '\' or p.proname like 'anon\_comment\_image%' escape '\')
  ) then
    raise exception 'step55 abort: comment image functions already exist';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname in ('midhigh_comment_images_read', 'midhigh_anon_comment_images_read', 'midhigh_post_attachments_delete_own')
  ) then
    raise exception 'step55 abort: storage policies already exist';
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. 본문 검증: image / video 노드 추가 (STEP 54 정의 + 두 분기)
-- ---------------------------------------------------------------------------------------------
create or replace function public.midhigh_rich_node_ok(n jsonb, depth integer, in_text boolean)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  t    text;
  c    jsonb;
  m    jsonb;
  mt   text;
  seen text[] := '{}';
  kid  text;
begin
  if depth > 20 or jsonb_typeof(n) is distinct from 'object' then
    return false;
  end if;
  t := n ->> 'type';

  if t = 'text' then
    if not in_text or jsonb_typeof(n -> 'text') is distinct from 'string' or length(n ->> 'text') = 0 then
      return false;
    end if;
    if n ? 'marks' then
      if jsonb_typeof(n -> 'marks') is distinct from 'array' then
        return false;
      end if;
      for m in select value from jsonb_array_elements(n -> 'marks') loop
        if jsonb_typeof(m) is distinct from 'object' then
          return false;
        end if;
        mt := m ->> 'type';
        if mt is null or mt = any (seen) then
          return false;
        end if;
        seen := seen || mt;
        if mt in ('bold', 'italic', 'underline', 'strike') then
          null;
        elsif mt = 'link' then
          if jsonb_typeof(m -> 'attrs') is distinct from 'object'
             or length(coalesce(m -> 'attrs' ->> 'href', '')) not between 1 and 2000
             or (m -> 'attrs' ->> 'href') !~* '^(https?://[^\s<>"'']+|mailto:[^\s<>"'']+)$' then
            return false;
          end if;
        else
          return false;
        end if;
      end loop;
    end if;
    return true;
  end if;

  if t = 'hardBreak' then
    return in_text;
  end if;

  -- STEP 55: 본문 이미지. 저장 경로(기존 첨부 시스템)만 가리킬 수 있고 외부 URL·임의 속성은 허용하지 않는다.
  if t = 'image' then
    if in_text or n ? 'content' or jsonb_typeof(n -> 'attrs') is distinct from 'object' then
      return false;
    end if;
    if coalesce(n -> 'attrs' ->> 'path', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then
      return false;
    end if;
    if coalesce(n -> 'attrs' ->> 'size', 'medium') not in ('small', 'medium', 'large')
       or coalesce(n -> 'attrs' ->> 'align', 'center') not in ('left', 'center', 'right') then
      return false;
    end if;
    return true;
  end if;

  -- STEP 55: 동영상 임베드. 허용 서비스(YouTube·Vimeo)와 영상 ID 만 저장하며 주소·iframe 은 저장하지 않는다.
  if t = 'video' then
    if in_text or n ? 'content' or jsonb_typeof(n -> 'attrs') is distinct from 'object' then
      return false;
    end if;
    if n -> 'attrs' ->> 'provider' = 'youtube' then
      return coalesce(n -> 'attrs' ->> 'id', '') ~ '^[A-Za-z0-9_-]{11}$';
    elsif n -> 'attrs' ->> 'provider' = 'vimeo' then
      return coalesce(n -> 'attrs' ->> 'id', '') ~ '^[0-9]{6,12}$';
    end if;
    return false;
  end if;

  if t in ('paragraph', 'heading') then
    if t = 'heading' and coalesce(n -> 'attrs' ->> 'level', '2') not in ('2', '3') then
      return false;
    end if;
    if n ? 'content' then
      if jsonb_typeof(n -> 'content') is distinct from 'array' then
        return false;
      end if;
      for c in select value from jsonb_array_elements(n -> 'content') loop
        if not public.midhigh_rich_node_ok(c, depth + 1, true) then
          return false;
        end if;
      end loop;
    end if;
    return true;
  end if;

  if t in ('bulletList', 'orderedList', 'listItem', 'blockquote') then
    if jsonb_typeof(n -> 'content') is distinct from 'array' or jsonb_array_length(n -> 'content') = 0 then
      return false;
    end if;
    for c in select value from jsonb_array_elements(n -> 'content') loop
      kid := c ->> 'type';
      if t in ('bulletList', 'orderedList') and kid is distinct from 'listItem' then
        return false;
      end if;
      if t in ('listItem', 'blockquote') and kid = 'listItem' then
        return false;
      end if;
      if not public.midhigh_rich_node_ok(c, depth + 1, false) then
        return false;
      end if;
    end loop;
    return true;
  end if;

  return false;
end
$$;

create or replace function public.midhigh_rich_is_valid(doc jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  c jsonb;
begin
  if jsonb_typeof(doc) is distinct from 'object' or doc ->> 'type' is distinct from 'doc'
     or jsonb_typeof(doc -> 'content') is distinct from 'array' or jsonb_array_length(doc -> 'content') = 0 then
    return false;
  end if;
  if octet_length(doc::text) > 262144 then
    return false;
  end if;
  for c in select value from jsonb_array_elements(doc -> 'content') loop
    if c ->> 'type' = 'listItem' or not public.midhigh_rich_node_ok(c, 1, false) then
      return false;
    end if;
  end loop;
  -- lax 모드의 .** 는 배열 안 항목을 중복 계산하므로 strict 를 쓴다.
  if (select count(*) from jsonb_path_query(doc, 'strict $.**.type')) > 5000 then
    return false;
  end if;
  if (select coalesce(sum(length(x #>> '{}')), 0) from jsonb_path_query(doc, 'strict $.**.text') x) > 20000 then
    return false;
  end if;
  if (select count(*) from jsonb_path_query(doc, 'strict $.**.type') t where t #>> '{}' = 'image') > 10 then
    return false;
  end if;
  if (select count(*) from jsonb_path_query(doc, 'strict $.**.type') t where t #>> '{}' = 'video') > 5 then
    return false;
  end if;
  return true;
end
$$;

-- 글에 넣은 이미지는 그 글 작성자의 폴더(<작성자>/<게시글>/)에 실제로 올라간 객체여야 한다(타인·다른 글의 파일 참조 차단).
create or replace function public.midhigh_posts_rich_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  derived text;
  p       jsonb;
  prefix  text;
begin
  if new.content_rich is null then
    return new;
  end if;
  if not public.midhigh_rich_is_valid(new.content_rich) then
    raise exception 'rich_content_invalid' using errcode = '22023';
  end if;
  derived := public.midhigh_rich_to_text(new.content_rich);
  if derived = '' then
    raise exception 'rich_content_empty' using errcode = '22023';
  end if;
  prefix := new.author_id::text || '/' || new.id::text || '/';
  for p in select jsonb_path_query(new.content_rich, 'strict $.**.path') loop
    if not starts_with(p #>> '{}', prefix) or not exists (
      select 1 from storage.objects o where o.bucket_id = 'post-attachments' and o.name = p #>> '{}'
    ) then
      raise exception 'rich_content_invalid_image' using errcode = '22023';
    end if;
  end loop;
  new.content := derived;
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. 일반 게시판 댓글 사진
-- ---------------------------------------------------------------------------------------------
create table public.comment_images (
  comment_id   uuid        primary key references public.comments (id) on delete cascade,
  storage_path text        not null unique,
  created_at   timestamptz not null default now(),
  constraint comment_images_path_check check (
    storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  )
);

alter table public.comment_images enable row level security;

revoke all on public.comment_images from public, anon, authenticated;
grant select (comment_id, storage_path) on public.comment_images to authenticated;

create policy comment_images_read_approved on public.comment_images
  for select to authenticated
  using (exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.verification_status = 'approved'));

create function public.comment_image_attach(p_comment_id uuid, p_path text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'comment_image_forbidden' using errcode = '42501';
  end if;
  -- 본인 댓글을 올린 직후에만 사진을 붙일 수 있다(없는 댓글·타인 댓글은 같은 오류).
  if not exists (
    select 1 from public.comments c
    where c.id = p_comment_id and c.author_id = v_uid and c.created_at > now() - interval '1 hour'
  ) then
    raise exception 'comment_image_forbidden' using errcode = '42501';
  end if;
  if p_path is null or p_path !~ ('^' || v_uid::text || '/' || p_comment_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
    raise exception 'comment_image_invalid' using errcode = '22023';
  end if;
  begin
    insert into public.comment_images (comment_id, storage_path) values (p_comment_id, p_path);
  exception when unique_violation then
    raise exception 'comment_image_exists' using errcode = '23505';
  end;
end
$$;

-- 본인 댓글의 사진 연결을 해제하고 저장 경로를 돌려준다(없으면 NULL). 파일 삭제는 서버가 이 경로로 한다.
create function public.comment_image_detach(p_comment_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_path text;
begin
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'comment_image_forbidden' using errcode = '42501';
  end if;
  delete from public.comment_images ci
  using public.comments c
  where ci.comment_id = c.id and c.id = p_comment_id and c.author_id = v_uid
  returning ci.storage_path into v_path;
  return v_path;
end
$$;

-- 글 작성자가 글을 삭제하기 전에, 그 글 댓글(타인 댓글 포함)의 사진 연결을 해제하고 저장 경로 목록을 돌려준다.
create function public.comment_image_detach_for_post(p_post_id uuid)
returns text[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_paths text[];
begin
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'comment_image_forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.posts p where p.id = p_post_id and p.author_id = v_uid) then
    raise exception 'comment_image_forbidden' using errcode = '42501';
  end if;
  with removed as (
    delete from public.comment_images ci
    using public.comments c
    where ci.comment_id = c.id and c.post_id = p_post_id
    returning ci.storage_path
  )
  select coalesce(array_agg(storage_path), '{}') into v_paths from removed;
  return v_paths;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. 익명라운지 댓글 사진 (작성자·게시글 식별값 없음)
-- ---------------------------------------------------------------------------------------------
create table anon_private.comment_images (
  comment_id   bigint      primary key references anon_private.comments (id) on delete cascade,
  storage_path text        not null unique,
  created_at   timestamptz not null default now(),
  constraint anon_comment_images_path_check check (storage_path ~ '^[0-9a-f]{32}\.(jpg|png|webp)$')
);

alter table anon_private.comment_images enable row level security;

revoke all on anon_private.comment_images from public, anon, authenticated;

create function public.anon_comment_image_attach(p_comment_id bigint, p_path text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  -- 본인이 방금 올린 익명 댓글에만 붙일 수 있다(없는 댓글·타인 댓글은 같은 오류).
  if not exists (
    select 1
    from anon_private.comments c join anon_private.comment_authors ca on ca.comment_id = c.id
    where c.id = p_comment_id and ca.author_id = v_uid and c.created_at > now() - interval '1 hour'
  ) then
    raise exception 'anon_comment_image_forbidden' using errcode = '42501';
  end if;
  if p_path is null or p_path !~ '^[0-9a-f]{32}\.(jpg|png|webp)$' then
    raise exception 'anon_comment_image_invalid' using errcode = '22023';
  end if;
  begin
    insert into anon_private.comment_images (comment_id, storage_path) values (p_comment_id, p_path);
  exception when unique_violation then
    raise exception 'anon_comment_image_exists' using errcode = '23505';
  end;
end
$$;

-- 글에 달린 익명 댓글 사진의 (댓글 번호, 저장 경로)만 돌려준다. 작성자 식별값은 반환하지 않는다.
create function public.anon_comment_images(p_post_id bigint)
returns table (comment_id bigint, image_path text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := anon_private.require_teacher();
begin
  return query
    select ci.comment_id, ci.storage_path
    from anon_private.comment_images ci join anon_private.comments c on c.id = ci.comment_id
    where c.post_id = p_post_id;
end
$$;

create function public.anon_comment_image_detach(p_comment_id bigint)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := anon_private.require_teacher();
  v_path text;
begin
  delete from anon_private.comment_images ci
  using anon_private.comment_authors ca
  where ci.comment_id = ca.comment_id and ca.comment_id = p_comment_id and ca.author_id = v_uid
  returning ci.storage_path into v_path;
  return v_path;
end
$$;

create function public.anon_comment_image_detach_for_post(p_post_id bigint)
returns text[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := anon_private.require_teacher();
  v_paths text[];
begin
  if not exists (select 1 from anon_private.post_authors pa where pa.post_id = p_post_id and pa.author_id = v_uid) then
    raise exception 'anon_comment_image_forbidden' using errcode = '42501';
  end if;
  with removed as (
    delete from anon_private.comment_images ci
    using anon_private.comments c
    where ci.comment_id = c.id and c.post_id = p_post_id
    returning ci.storage_path
  )
  select coalesce(array_agg(storage_path), '{}') into v_paths from removed;
  return v_paths;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. 함수 실행 권한: 비로그인(anon)·PUBLIC 은 호출할 수 없다.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.comment_image_attach(uuid, text) from public, anon;
revoke all on function public.comment_image_detach(uuid) from public, anon;
revoke all on function public.comment_image_detach_for_post(uuid) from public, anon;
revoke all on function public.anon_comment_image_attach(bigint, text) from public, anon;
revoke all on function public.anon_comment_images(bigint) from public, anon;
revoke all on function public.anon_comment_image_detach(bigint) from public, anon;
revoke all on function public.anon_comment_image_detach_for_post(bigint) from public, anon;
grant execute on function public.comment_image_attach(uuid, text) to authenticated;
grant execute on function public.comment_image_detach(uuid) to authenticated;
grant execute on function public.comment_image_detach_for_post(uuid) to authenticated;
grant execute on function public.anon_comment_image_attach(bigint, text) to authenticated;
grant execute on function public.anon_comment_images(bigint) to authenticated;
grant execute on function public.anon_comment_image_detach(bigint) to authenticated;
grant execute on function public.anon_comment_image_detach_for_post(bigint) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Storage: 새 비공개 버킷 2개와 읽기 정책, post-attachments 본인 폴더 삭제 정책
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('comment-images', 'comment-images', false, 8388608, array['image/jpeg', 'image/png', 'image/webp']),
  ('anon-comment-images', 'anon-comment-images', false, 8388608, array['image/jpeg', 'image/png', 'image/webp']);

create policy midhigh_comment_images_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'comment-images'
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.verification_status = 'approved')
  );

create policy midhigh_anon_comment_images_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'anon-comment-images'
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.verification_status = 'approved')
  );

-- 본인 폴더(<내 ID>/...)의 첨부만 삭제할 수 있다. 글 삭제·첨부 삭제 시 브라우저가 호출하는 remove 가 이 정책으로 허용된다.
create policy midhigh_post_attachments_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'post-attachments'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.verification_status = 'approved')
  );
