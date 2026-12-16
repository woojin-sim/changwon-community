-- MIDHIGH migration: step54_rich_content
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack: GRANT
-- rollback: 데이터 손실 없이 되돌리려면 먼저 content_rich 를 쓴 글의 본문은 content 열에 이미 파생 텍스트로 남아 있음을 확인한 뒤(운영자 승인 필요) trigger midhigh_zz_posts_rich_guard, 함수 midhigh_rich_*, 열 posts.content_rich 순서로 삭제한다(DROP 은 별도 승인 필요).
--
-- STEP 54-B: 게시글 리치 텍스트 본문.
--   * public.posts 에 content_rich jsonb(NULL 허용) 열 하나만 추가한다. 기존 행은 변경하지 않는다(NULL = 기존 일반 텍스트 글).
--   * content_rich 가 있으면 BEFORE 트리거가 허용 목록(문단·제목 2/3·목록·인용·줄바꿈, 굵게·기울임·밑줄·취소선·링크)을
--     검증하고, 순수 텍스트 파생본으로 content 를 덮어쓴다. 목록·검색·나의 활동·알림은 content 만 쓰므로 영향이 없다.
--   * 이미지·표·글꼴·색·스크립트 등은 허용하지 않으며 링크는 http/https/mailto 만 허용한다(본문 이미지는 STEP 55).
--   * 한도: 256KiB, 노드 5000개, 깊이 20, 텍스트 20000자.
--   * 기존 RLS 정책·테이블 단위 권한·다른 트리거는 변경하지 않는다. 새 열에 대해서만 열 단위 GRANT 를 추가한다.
--   * 기존 scripts/sql/step54-1-rich-content*.sql(미적용)은 이 마이그레이션이 범위를 줄여 대체한다. 둘을 함께 적용하지 않는다.

do $$
begin
  if to_regclass('public.posts') is null then
    raise exception 'step54 abort: public.posts does not exist';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'posts' and column_name = 'content_rich'
  ) then
    raise exception 'step54 abort: posts.content_rich already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'midhigh\_rich\_%' escape '\'
  ) then
    raise exception 'step54 abort: public.midhigh_rich_* functions already exist';
  end if;
end
$$;

alter table public.posts add column content_rich jsonb;

create function public.midhigh_rich_node_ok(n jsonb, depth integer, in_text boolean)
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

create function public.midhigh_rich_is_valid(doc jsonb)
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
  return true;
end
$$;

create function public.midhigh_rich_inline_text(n jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(string_agg(
    case when c ->> 'type' = 'hardBreak' then E'\n' else coalesce(c ->> 'text', '') end, ''), '')
  from jsonb_array_elements(coalesce(n -> 'content', '[]'::jsonb)) c
$$;

create function public.midhigh_rich_lines(n jsonb, prefix text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  t      text := n ->> 'type';
  res    text[] := '{}';
  parts  text[];
  i      integer;
  num    integer;
  item   jsonb;
  child  jsonb;
  marker text;
  before_n integer;
begin
  if t in ('paragraph', 'heading') then
    parts := string_to_array(public.midhigh_rich_inline_text(n), E'\n');
    for i in 1 .. coalesce(array_length(parts, 1), 0) loop
      res := res || (case when i = 1 then prefix else repeat(' ', length(prefix)) end || parts[i]);
    end loop;
    if coalesce(array_length(res, 1), 0) = 0 then
      res := array[prefix];
    end if;
  elsif t = 'blockquote' then
    for child in select value from jsonb_array_elements(n -> 'content') loop
      res := res || public.midhigh_rich_lines(child, prefix || '> ');
    end loop;
  elsif t in ('bulletList', 'orderedList') then
    num := coalesce((n -> 'attrs' ->> 'start')::integer, 1);
    for item in select value from jsonb_array_elements(n -> 'content') loop
      marker := case when t = 'bulletList' then '- ' else num::text || '. ' end;
      num := num + 1;
      before_n := coalesce(array_length(res, 1), 0);
      for child in select value from jsonb_array_elements(coalesce(item -> 'content', '[]'::jsonb)) loop
        res := res || public.midhigh_rich_lines(child, prefix || marker);
      end loop;
      if coalesce(array_length(res, 1), 0) = before_n then
        res := res || rtrim(prefix || marker);
      end if;
    end loop;
  end if;
  return res;
end
$$;

create function public.midhigh_rich_to_text(doc jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  c   jsonb;
  res text[] := '{}';
begin
  for c in select value from jsonb_array_elements(doc -> 'content') loop
    res := res || public.midhigh_rich_lines(c, '');
  end loop;
  return btrim(array_to_string(res, E'\n'));
end
$$;

create function public.midhigh_posts_rich_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  derived text;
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
  new.content := derived;
  return new;
end
$$;

create trigger midhigh_zz_posts_rich_guard
  before insert or update of content, content_rich on public.posts
  for each row execute function public.midhigh_posts_rich_guard();

-- 검증·변환 함수는 트리거 전용이므로 일반 역할이 직접 호출하지 못하게 한다.
revoke all on function public.midhigh_rich_node_ok(jsonb, integer, boolean) from public, anon, authenticated;
revoke all on function public.midhigh_rich_is_valid(jsonb) from public, anon, authenticated;
revoke all on function public.midhigh_rich_inline_text(jsonb) from public, anon, authenticated;
revoke all on function public.midhigh_rich_lines(jsonb, text) from public, anon, authenticated;
revoke all on function public.midhigh_rich_to_text(jsonb) from public, anon, authenticated;
revoke all on function public.midhigh_posts_rich_guard() from public, anon, authenticated;

-- 새 열만 열 단위로 허용한다(기존 열·정책·테이블 권한은 그대로).
grant select (content_rich) on public.posts to authenticated;
grant insert (content_rich) on public.posts to authenticated;
grant update (content_rich) on public.posts to authenticated;
