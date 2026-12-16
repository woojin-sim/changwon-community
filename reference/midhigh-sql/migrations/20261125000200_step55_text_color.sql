-- MIDHIGH migration: step55_text_color
-- operator-approval: CONFIRMED woojin-sim 2026-11-23
-- risk-ack:
-- rollback: 색이 든 글(content_rich 에 textColor 마크)이 없음을 확인한 뒤(운영자 승인 필요) 20261125000000_step55_media.sql 의 midhigh_rich_node_ok 정의로 create or replace 한다. 색이 든 글이 있으면 되돌린 뒤 해당 글의 수정·저장이 거부될 수 있다.
--
-- STEP 55 추가: 글자색(textColor) 마크 검증.
--   * 이미 적용된 20261125000000_step55_media.sql 은 변경하지 않고, 본문 검증 함수 midhigh_rich_node_ok 만 create or replace 로 교체한다.
--     STEP 55 media 정의와의 차이는 text 마크 분기의 textColor 한 곳뿐이다(고정 팔레트 6색 #D94B4B #DC8138 #318663 #397BC0 #8065B3 #777777 만 허용, 기본색 #252525 는 마크 없음).
--   * 함수 시그니처·immutable·search_path 고정이 그대로라 기존 트리거(midhigh_posts_rich_guard)·권한은 유지된다. 테이블·열·정책·데이터는 건드리지 않는다.
--   * 적용 전에는 색이 든 글을 저장하면 DB 가 rich_content_invalid 로 거부한다(기존 글·일반 글은 영향 없음).

do $$
begin
  if to_regprocedure('public.midhigh_rich_node_ok(jsonb,integer,boolean)') is null
     or to_regprocedure('public.midhigh_rich_is_valid(jsonb)') is null
     or to_regprocedure('public.midhigh_posts_rich_guard()') is null then
    raise exception 'step55 text color abort: rich content functions are missing';
  end if;
  if position('''image''' in pg_catalog.pg_get_functiondef('public.midhigh_rich_node_ok(jsonb,integer,boolean)'::regprocedure)) = 0 then
    raise exception 'step55 text color abort: 20261125000000_step55_media.sql must be applied first';
  end if;
  if position('textColor' in pg_catalog.pg_get_functiondef('public.midhigh_rich_node_ok(jsonb,integer,boolean)'::regprocedure)) > 0 then
    raise exception 'step55 text color abort: textColor rule already exists';
  end if;
end
$$;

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
        elsif mt = 'textColor' then
          -- 글자색. 고정 팔레트 6색(기본색 #252525 는 마크 없음)만 허용하고 임의 CSS·사용자 지정 색은 거부한다.
          if jsonb_typeof(m -> 'attrs') is distinct from 'object'
             or coalesce(m -> 'attrs' ->> 'color', '') not in ('#D94B4B', '#DC8138', '#318663', '#397BC0', '#8065B3', '#777777') then
            return false;
          end if;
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
