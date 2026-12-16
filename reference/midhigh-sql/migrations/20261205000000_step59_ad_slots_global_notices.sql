-- MIDHIGH migration: step59_ad_slots_global_notices
-- operator-approval: CONFIRMED woojin-sim 2026-12-03
-- risk-ack: DROP, GRANT
-- rollback: 새 테이블 ad_slot_settings·ad_slot_settings_history 와 새 함수 admin_ad_set_slot_enabled·notice_global_list·admin_notice_set_global 을 drop 하고, notices 의 is_global·global_order 열과 제약·인덱스를 제거한 뒤, 이 파일이 교체한 함수(ad_image_readable, ad_get_active, ad_record_event, admin_ad_list, notice_list, notice_get, admin_notice_list, admin_notice_get, admin_notice_save, admin_notice_set_published)를 20261204000000_step59_ads_notices_inquiries.sql 의 정의로 되돌린다(운영자 승인 필요. 위치별 설정·전체 공지 지정 정보와 감사 로그가 사라지므로 사전 백업 필요). 기존 광고·공지·문의 데이터는 삭제하지 않는다.

-- STEP 59 보완: 광고 위치별 ON/OFF + 전체 공지.
--   * 이미 운영 DB 에 적용된 STEP 59 마이그레이션은 수정하지 않고, 이 파일에서 함수를 create or replace 로 교체한다.
--   * 광고 노출 조건 = 전체 광고 ON AND 해당 위치 ON AND 광고별 활성 AND 노출 기간(서버 now()). 위치 6개는 모두 기본 OFF 로 만들며 기존 광고별 상태·일정·통계·이력은 바꾸지 않는다.
--   * 위치 OFF 이면 ad_get_active 가 해당 광고를 돌려주지 않고, ad_record_event 가 집계하지 않으며, ad-banners Storage 읽기 정책(ad_image_readable)이 회원에게 새 서명 URL 을 주지 않는다(관리자 예외).
--   * 전체 공지(is_global)는 공지 원본 1건을 참조해 일반 게시판 목록 상단에 보여 주며 복제 저장하지 않는다. 게시 중·예정 상태 전체 공지는 최대 2개이고 RPC 에서 advisory lock 으로 강제한다. 중요 공지(is_pinned)와는 동시에 지정할 수 없다.
--   * 새 테이블은 RLS 를 켜고 직접 권한을 모두 회수하며, 접근은 SECURITY DEFINER RPC(search_path 고정, auth.uid() 검증)로만 한다.

-- ---------------------------------------------------------------------------------------------
-- 1. 광고 위치별 ON/OFF 설정과 감사 로그
-- ---------------------------------------------------------------------------------------------
create table public.ad_slot_settings (
  placement  text primary key,
  enabled    boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint ad_slot_settings_placement_check check (placement in ('pc_top', 'pc_center', 'pc_side', 'pc_bottom', 'm_top', 'mobile_infeed'))
);

insert into public.ad_slot_settings (placement, enabled)
values ('pc_top', false), ('pc_center', false), ('pc_side', false), ('pc_bottom', false), ('m_top', false), ('mobile_infeed', false);

create table public.ad_slot_settings_history (
  id         bigint generated always as identity primary key,
  placement  text not null,
  action     text not null,
  actor_id   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint ad_slot_settings_history_placement_check check (placement in ('pc_top', 'pc_center', 'pc_side', 'pc_bottom', 'm_top', 'mobile_infeed')),
  constraint ad_slot_settings_history_action_check check (action in ('slot_enabled', 'slot_disabled'))
);

alter table public.ad_slot_settings enable row level security;
alter table public.ad_slot_settings_history enable row level security;
revoke all on public.ad_slot_settings from public, anon, authenticated;
revoke all on public.ad_slot_settings_history from public, anon, authenticated;

-- 광고 이미지 읽기: 전체 ON + 위치 ON + 노출 중인 광고일 때만 회원에게 허용한다.
create or replace function public.ad_image_readable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.verification_status = 'approved')
     and coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false)
     and exists (
       select 1 from public.ad_banners b
       join public.ad_slot_settings ss on ss.placement = b.placement and ss.enabled
       where b.image_path = p_name and b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()
     )
$$;

create or replace function public.ad_get_active()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null
     or not (exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved')
             or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid)) then
    raise exception 'ads_member_only' using errcode = '42501';
  end if;
  -- 전체 광고 OFF 이면 목록을 비운다. 위치별 OFF 인 위치의 광고도 내려가지 않는다. 방문자에게는 켜짐 여부와 응원 문구 비율만 내려간다.
  return jsonb_build_object(
    'top_cheer_ratio', (select s.top_cheer_ratio from public.ad_settings s where s.id = 1),
    'ads_enabled', coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false),
    'ads', case when not coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false) then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'advertiser_name', t.advertiser_name,
        'image_path', t.image_path, 'link_url', t.link_url, 'placement', t.placement
      ) order by t.placement, t.rn)
      from (
        -- 위치마다 1건만 고르되, 모바일 인피드는 순환 노출을 위해 우선순위 순으로 최대 10건까지 돌려준다.
        select r.id, r.title, r.advertiser_name, r.image_path, r.link_url, r.placement, r.rn
        from (
          select b.id, b.title, b.advertiser_name, b.image_path, b.link_url, b.placement,
                 row_number() over (partition by b.placement order by b.priority desc, b.sort_order, b.id) as rn
          from public.ad_banners b
          join public.ad_slot_settings ss on ss.placement = b.placement and ss.enabled
          where b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()
        ) r
        where r.rn = 1 or (r.placement = 'mobile_infeed' and r.rn <= 10)
      ) t
    ), '[]'::jsonb) end
  );
end
$$;

create or replace function public.ad_record_event(p_ad_id bigint, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_day  date := (now() at time zone 'Asia/Seoul')::date;
  v_salt bytea;
  v_hash bytea;
  v_rows integer;
begin
  if v_uid is null
     or not (exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved')
             or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid)) then
    raise exception 'ads_member_only' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('impression', 'click') or p_ad_id is null then
    raise exception 'ad_invalid' using errcode = '22023';
  end if;
  -- 전체 광고 OFF·위치 OFF 이거나 노출 중이 아닌 광고(없는 번호 포함)는 조용히 무시한다. 응답으로 광고 상태를 추측할 수 없다.
  if not coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false) or not exists (
    select 1 from public.ad_banners b
    join public.ad_slot_settings ss on ss.placement = b.placement and ss.enabled
    where b.id = p_ad_id and b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()
  ) then
    return;
  end if;

  insert into public.ad_daily_salt (day, salt)
  values (v_day, pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, 'UTF8'))
  on conflict (day) do nothing;
  select s.salt into v_salt from public.ad_daily_salt s where s.day = v_day;

  v_hash := pg_catalog.sha256(v_salt || pg_catalog.convert_to(v_uid::text || ':' || p_ad_id::text || ':' || p_kind, 'UTF8'));
  insert into public.ad_event_dedup (h, day) values (v_hash, v_day) on conflict (h) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return;
  end if;

  insert into public.ad_banner_daily_stats (ad_id, day, impressions, clicks)
  values (p_ad_id, v_day, case when p_kind = 'impression' then 1 else 0 end, case when p_kind = 'click' then 1 else 0 end)
  on conflict (ad_id, day) do update
    set impressions = public.ad_banner_daily_stats.impressions + excluded.impressions,
        clicks = public.ad_banner_daily_stats.clicks + excluded.clicks;

  if pg_catalog.random() < 0.02 then
    delete from public.ad_event_dedup where day < v_day - 2;
    delete from public.ad_daily_salt where day < v_day - 2;
  end if;
end
$$;

create or replace function public.admin_ad_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'top_cheer_ratio', (select s.top_cheer_ratio from public.ad_settings s where s.id = 1),
    'ads_enabled', coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false),
    'slots', (select coalesce(jsonb_object_agg(ss.placement, ss.enabled), '{}'::jsonb) from public.ad_slot_settings ss),
    'now', now(),
    'ads', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'title', b.title, 'advertiser_name', b.advertiser_name, 'image_path', b.image_path,
        'link_url', b.link_url, 'placement', b.placement, 'starts_at', b.starts_at, 'ends_at', b.ends_at,
        'is_active', b.is_active, 'stopped_at', b.stopped_at, 'priority', b.priority, 'sort_order', b.sort_order,
        'state', case
          when b.stopped_at is not null then 'stopped'
          when not b.is_active then 'inactive'
          when b.starts_at > now() then 'scheduled'
          when b.ends_at <= now() then 'ended'
          else 'live'
        end,
        'impressions', coalesce(st.impressions, 0), 'clicks', coalesce(st.clicks, 0),
        'impressions_7d', coalesce(st.impressions_7d, 0), 'clicks_7d', coalesce(st.clicks_7d, 0)
      ) order by b.id desc)
      from (select * from public.ad_banners order by id desc limit 200) b
      left join lateral (
        select sum(d.impressions)::bigint as impressions, sum(d.clicks)::bigint as clicks,
               (sum(d.impressions) filter (where d.day >= (now() at time zone 'Asia/Seoul')::date - 6))::bigint as impressions_7d,
               (sum(d.clicks) filter (where d.day >= (now() at time zone 'Asia/Seoul')::date - 6))::bigint as clicks_7d
        from public.ad_banner_daily_stats d where d.ad_id = b.id
      ) st on true
    ), '[]'::jsonb)
  );
end
$$;

-- 위치별 ON/OFF. 전체 광고 스위치·광고별 상태·일정·통계는 바꾸지 않고, 실제로 값이 바뀔 때만 감사 로그를 남긴다.
create function public.admin_ad_set_slot_enabled(p_placement text, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_current boolean;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'ad_invalid' using errcode = '22023';
  end if;
  select s.enabled into v_current from public.ad_slot_settings s where s.placement = p_placement for update;
  if not found then
    raise exception 'ad_placement_invalid' using errcode = '22023';
  end if;
  if v_current is distinct from p_enabled then
    update public.ad_slot_settings set enabled = p_enabled, updated_by = v_uid, updated_at = now() where placement = p_placement;
    insert into public.ad_slot_settings_history (placement, action, actor_id)
    values (p_placement, case when p_enabled then 'slot_enabled' else 'slot_disabled' end, v_uid);
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. 전체 공지: notices 원본에 유형 열을 추가한다(기존 행은 모두 is_global = false 로 보존)
-- ---------------------------------------------------------------------------------------------
alter table public.notices
  add column is_global boolean not null default false,
  add column global_order smallint not null default 1;

alter table public.notices add constraint notices_global_order_check check (global_order between 1 and 9);
alter table public.notices add constraint notices_type_exclusive_check check (not (is_global and is_pinned));

create index notices_global_idx on public.notices (global_order, published_at desc, id desc) where is_published and is_global;

create or replace function public.notice_list(p_page integer default 1)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := greatest(coalesce(p_page, 1), 1);
begin
  if v_uid is null
     or not (exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved')
             or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid)) then
    raise exception 'notice_member_only' using errcode = '42501';
  end if;
  if v_page > 10000 then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (
      select count(*) from public.notices n
      where n.is_published and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now())
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'is_pinned', t.is_pinned, 'is_global', t.is_global, 'published_at', t.published_at) order by t.is_pinned desc, t.published_at desc, t.id desc)
      from (
        select n.id, n.title, n.is_pinned, n.is_global, n.published_at
        from public.notices n
        where n.is_published and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now())
        order by n.is_pinned desc, n.published_at desc, n.id desc
        limit 20 offset (v_page - 1) * 20
      ) t
    ), '[]'::jsonb)
  );
end
$$;

-- 일반 게시판 목록 상단에 보여 줄 전체 공지(최대 2개). 제목·게시일만 돌려주며 본문·관리자 정보는 포함하지 않는다.
create function public.notice_global_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null
     or not (exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved')
             or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid)) then
    raise exception 'notice_member_only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'published_at', t.published_at) order by t.global_order, t.published_at desc, t.id desc)
      from (
        select n.id, n.title, n.published_at, n.global_order
        from public.notices n
        where n.is_published and n.is_global
          and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now())
        order by n.global_order, n.published_at desc, n.id desc
        limit 2
      ) t
    ), '[]'::jsonb)
  );
end
$$;

create or replace function public.notice_get(p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.notices%rowtype;
begin
  if v_uid is null
     or not (exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved')
             or exists (select 1 from public.midhigh_admins a where a.user_id = v_uid)) then
    raise exception 'notice_member_only' using errcode = '42501';
  end if;
  select * into v_row from public.notices n
   where n.id = p_id and n.is_published and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now());
  if not found then
    raise exception 'notice_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'title', v_row.title, 'content_rich', v_row.content_rich, 'is_pinned', v_row.is_pinned, 'is_global', v_row.is_global, 'published_at', v_row.published_at);
end
$$;

create or replace function public.admin_notice_list(p_page integer default 1)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_page integer := greatest(coalesce(p_page, 1), 1);
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'notice_admin_only' using errcode = '42501';
  end if;
  if v_page > 10000 then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from public.notices),
    'global_active', (
      select count(*) from public.notices n
      where n.is_global and n.is_published and (n.visible_until is null or n.visible_until > now())
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'is_pinned', t.is_pinned, 'is_global', t.is_global, 'global_order', t.global_order, 'is_published', t.is_published,
        'visible_from', t.visible_from, 'visible_until', t.visible_until, 'published_at', t.published_at, 'updated_at', t.updated_at,
        'state', case
          when not t.is_published then 'draft'
          when t.visible_from is not null and t.visible_from > now() then 'scheduled'
          when t.visible_until is not null and t.visible_until <= now() then 'expired'
          else 'live'
        end
      ) order by t.id desc)
      from (select * from public.notices x order by x.id desc limit 20 offset (v_page - 1) * 20) t
    ), '[]'::jsonb)
  );
end
$$;

create or replace function public.admin_notice_get(p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.notices%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'notice_admin_only' using errcode = '42501';
  end if;
  select * into v_row from public.notices n where n.id = p_id;
  if not found then
    raise exception 'notice_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', v_row.id, 'title', v_row.title, 'content_rich', v_row.content_rich, 'is_pinned', v_row.is_pinned,
    'is_global', v_row.is_global, 'global_order', v_row.global_order,
    'is_published', v_row.is_published, 'visible_from', v_row.visible_from, 'visible_until', v_row.visible_until
  );
end
$$;

-- 인자가 늘어나므로 기존 6개 인자 함수를 교체한다. 새 인자는 기본값 null(= 새 글은 일반, 수정은 기존 값 유지)이라 이전 클라이언트 호출도 그대로 동작한다.
drop function public.admin_notice_save(bigint, text, jsonb, boolean, timestamptz, timestamptz);

create function public.admin_notice_save(
  p_id bigint,
  p_title text,
  p_content_rich jsonb,
  p_is_pinned boolean,
  p_visible_from timestamptz,
  p_visible_until timestamptz,
  p_is_global boolean default null,
  p_global_order integer default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_title   text := btrim(coalesce(p_title, ''));
  v_content text;
  v_id      bigint;
  v_row     public.notices%rowtype;
  v_old     public.notices%rowtype;
  v_pinned  boolean := coalesce(p_is_pinned, false);
  v_global  boolean;
  v_order   integer;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'notice_admin_only' using errcode = '42501';
  end if;
  if char_length(v_title) not between 2 and 100 then
    raise exception 'notice_title_invalid' using errcode = '22023';
  end if;
  if p_visible_from is not null and p_visible_until is not null and p_visible_until <= p_visible_from then
    raise exception 'notice_period_invalid' using errcode = '22023';
  end if;
  if p_content_rich is null or not public.midhigh_rich_is_valid(p_content_rich)
     or jsonb_path_exists(p_content_rich, '$.** ? (@.type == "image" || @.type == "video")') then
    raise exception 'notice_content_invalid' using errcode = '22023';
  end if;
  v_content := public.midhigh_rich_to_text(p_content_rich);
  if v_content = '' then
    raise exception 'notice_content_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('notice_pin', 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('notice_global', 0));

  if p_id is not null then
    select * into v_old from public.notices n where n.id = p_id for update;
    if not found then
      raise exception 'notice_not_found' using errcode = 'P0002';
    end if;
  end if;
  v_global := coalesce(p_is_global, case when p_id is null then false else v_old.is_global end);
  v_order := coalesce(p_global_order, case when p_id is null then 1 else v_old.global_order end);
  if v_order not between 1 and 9 then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  if v_pinned and v_global then
    raise exception 'notice_type_invalid' using errcode = '22023';
  end if;
  if v_pinned and (select count(*) from public.notices n where n.is_pinned and n.id is distinct from p_id) >= 3 then
    raise exception 'notice_pin_limit' using errcode = '54000';
  end if;
  -- 게시 중이거나 예정인 전체 공지는 최대 2개. 비게시(임시저장)는 게시할 때 검사한다.
  if v_global and p_id is not null and v_old.is_published and (p_visible_until is null or p_visible_until > now())
     and (select count(*) from public.notices n
          where n.is_global and n.is_published and (n.visible_until is null or n.visible_until > now()) and n.id is distinct from p_id) >= 2 then
    raise exception 'notice_global_limit' using errcode = '54000';
  end if;

  if p_id is null then
    insert into public.notices (title, content, content_rich, is_pinned, is_global, global_order, visible_from, visible_until, created_by, updated_by)
    values (v_title, v_content, p_content_rich, v_pinned, v_global, v_order, p_visible_from, p_visible_until, v_uid, v_uid)
    returning * into v_row;
    v_id := v_row.id;
    insert into public.notice_history (notice_id, action, actor_id, snapshot)
    values (v_id, 'create', v_uid, jsonb_build_object('title', v_title, 'is_pinned', v_row.is_pinned, 'is_global', v_row.is_global, 'is_published', false));
  else
    update public.notices
       set title = v_title, content = v_content, content_rich = p_content_rich, is_pinned = v_pinned,
           is_global = v_global, global_order = v_order,
           visible_from = p_visible_from, visible_until = p_visible_until, updated_by = v_uid, updated_at = now()
     where id = p_id
     returning * into v_row;
    v_id := p_id;
    insert into public.notice_history (notice_id, action, actor_id, snapshot)
    values (v_id, 'update', v_uid, jsonb_build_object('title', v_title, 'is_pinned', v_row.is_pinned, 'is_global', v_row.is_global, 'is_published', v_row.is_published));
  end if;
  return v_id;
end
$$;

create or replace function public.admin_notice_set_published(p_id bigint, p_published boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.notices%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'notice_admin_only' using errcode = '42501';
  end if;
  if p_published is null then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('notice_global', 0));
  select * into v_row from public.notices n where n.id = p_id for update;
  if not found then
    raise exception 'notice_not_found' using errcode = 'P0002';
  end if;
  if v_row.is_published = p_published then
    return;
  end if;
  if p_published and v_row.is_global and (v_row.visible_until is null or v_row.visible_until > now())
     and (select count(*) from public.notices n
          where n.is_global and n.is_published and (n.visible_until is null or n.visible_until > now()) and n.id <> p_id) >= 2 then
    raise exception 'notice_global_limit' using errcode = '54000';
  end if;
  update public.notices
     set is_published = p_published,
         published_at = case when p_published then now() else published_at end,
         updated_by = v_uid, updated_at = now()
   where id = p_id
   returning * into v_row;
  insert into public.notice_history (notice_id, action, actor_id, snapshot)
  values (p_id, case when p_published then 'publish' else 'unpublish' end, v_uid,
          jsonb_build_object('title', v_row.title, 'is_pinned', v_row.is_pinned, 'is_global', v_row.is_global, 'is_published', v_row.is_published));
end
$$;

-- 전체 공지 지정·해제·순서 변경(본문·게시 여부는 바꾸지 않는다). 해제하면 일반 공지로 돌아가 공지사항 게시판에만 남는다.
create function public.admin_notice_set_global(p_id bigint, p_is_global boolean, p_order integer default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_row   public.notices%rowtype;
  v_order integer;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'notice_admin_only' using errcode = '42501';
  end if;
  if p_is_global is null then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('notice_global', 0));
  select * into v_row from public.notices n where n.id = p_id for update;
  if not found then
    raise exception 'notice_not_found' using errcode = 'P0002';
  end if;
  v_order := coalesce(p_order, v_row.global_order);
  if v_order not between 1 and 9 then
    raise exception 'notice_invalid' using errcode = '22023';
  end if;
  if p_is_global and v_row.is_pinned then
    raise exception 'notice_type_invalid' using errcode = '22023';
  end if;
  if p_is_global and v_row.is_published and (v_row.visible_until is null or v_row.visible_until > now())
     and (select count(*) from public.notices n
          where n.is_global and n.is_published and (n.visible_until is null or n.visible_until > now()) and n.id <> p_id) >= 2 then
    raise exception 'notice_global_limit' using errcode = '54000';
  end if;
  update public.notices
     set is_global = p_is_global, global_order = v_order, updated_by = v_uid, updated_at = now()
   where id = p_id
   returning * into v_row;
  insert into public.notice_history (notice_id, action, actor_id, snapshot)
  values (p_id, 'update', v_uid,
          jsonb_build_object('title', v_row.title, 'is_pinned', v_row.is_pinned, 'is_global', v_row.is_global, 'is_published', v_row.is_published));
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. 권한: 새 함수는 로그인(authenticated)만 실행할 수 있고 실제 권한은 함수 안에서 다시 검사한다
-- ---------------------------------------------------------------------------------------------
revoke all on function public.admin_ad_set_slot_enabled(text, boolean) from public, anon, authenticated;
revoke all on function public.notice_global_list() from public, anon, authenticated;
revoke all on function public.admin_notice_save(bigint, text, jsonb, boolean, timestamptz, timestamptz, boolean, integer) from public, anon, authenticated;
revoke all on function public.admin_notice_set_global(bigint, boolean, integer) from public, anon, authenticated;

grant execute on function public.admin_ad_set_slot_enabled(text, boolean) to authenticated;
grant execute on function public.notice_global_list() to authenticated;
grant execute on function public.admin_notice_save(bigint, text, jsonb, boolean, timestamptz, timestamptz, boolean, integer) to authenticated;
grant execute on function public.admin_notice_set_global(bigint, boolean, integer) to authenticated;
