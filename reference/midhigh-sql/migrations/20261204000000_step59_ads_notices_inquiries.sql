-- MIDHIGH migration: step59_ads_notices_inquiries
-- operator-approval: CONFIRMED woojin-sim 2026-12-03
-- risk-ack: GRANT, PROTECTED, RLS
-- rollback: 새 테이블(ad_banners, ad_banner_history, ad_banner_daily_stats, ad_event_dedup, ad_daily_salt, ad_settings, ad_settings_history, notices, notice_history, member_inquiries, member_inquiry_events)과 이 파일의 함수·ad-banners 버킷 정책만 추가하며 기존 테이블·함수·데이터는 바꾸지 않는다. 되돌릴 때는 ad-banners 정책 3개와 이 파일의 함수·테이블을 drop 하고 버킷의 파일을 먼저 비운 뒤 버킷을 삭제한다(운영자 승인 필요, 광고·공지·문의 데이터가 사라지므로 사전 백업 필요).

-- STEP 59: 광고 배너 관리·공지사항·회원 문의.
--   * 모든 새 테이블은 RLS 를 켜고 일반 역할의 직접 권한을 모두 회수한다. 접근은 SECURITY DEFINER RPC(search_path 고정, auth.uid() 검증)로만 한다.
--   * 관리자 판정은 기존 public.midhigh_admins, 회원 판정은 기존 profiles.verification_status = 'approved' 를 재사용한다.
--   * 광고 노출 여부는 서버 시각(now())로만 판단한다. 시작 전·종료 후·중단·비활성 광고는 어떤 경로로도 회원에게 내려가지 않는다.
--   * 광고 통계는 개인정보 없이 (광고, 한국 날짜)별 건수만 저장한다. 중복 방지용 해시는 매일 바뀌는 무작위 salt 로 만들어 회원을 되돌릴 수 없고 2일 뒤 정리된다.
--   * 문의의 관리자 내부 메모(admin_memo)는 회원용 RPC 어디서도 반환하지 않는다.
--   * 익명라운지(anon_private)와 작성자 매핑 테이블은 전혀 읽지 않는다.

-- ---------------------------------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------------------------------
create table public.ad_banners (
  id              bigint generated always as identity primary key,
  title           text not null,
  advertiser_name text not null,
  image_path      text not null,
  link_url        text not null,
  placement       text not null,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  is_active       boolean not null default true,
  stopped_at      timestamptz,
  priority        integer not null default 0,
  sort_order      integer not null default 0,
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint ad_banners_title_check check (char_length(btrim(title)) between 1 and 80),
  constraint ad_banners_advertiser_check check (char_length(btrim(advertiser_name)) between 1 and 40),
  constraint ad_banners_placement_check check (placement in ('pc_top', 'pc_center', 'pc_side', 'pc_bottom', 'm_top', 'mobile_infeed')),
  constraint ad_banners_link_check check (link_url ~ '^https?://[^[:space:]<>"]+$' and char_length(link_url) <= 500),
  constraint ad_banners_image_check check (image_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  constraint ad_banners_period_check check (ends_at > starts_at),
  constraint ad_banners_order_check check (priority between -1000 and 1000 and sort_order between -1000 and 1000)
);

create index ad_banners_live_idx on public.ad_banners (placement, priority desc, sort_order, id) where is_active and stopped_at is null;

create table public.ad_banner_history (
  id         bigint generated always as identity primary key,
  ad_id      bigint not null references public.ad_banners (id),
  action     text not null,
  actor_id   uuid references auth.users (id) on delete set null,
  snapshot   jsonb not null,
  created_at timestamptz not null default now(),
  constraint ad_banner_history_action_check check (action in ('create', 'update', 'stop', 'resume', 'activate', 'deactivate'))
);

create index ad_banner_history_ad_idx on public.ad_banner_history (ad_id, id desc);

create table public.ad_banner_daily_stats (
  ad_id       bigint not null references public.ad_banners (id),
  day         date not null,
  impressions integer not null default 0,
  clicks      integer not null default 0,
  primary key (ad_id, day)
);

create table public.ad_event_dedup (
  h   bytea primary key,
  day date not null
);

create index ad_event_dedup_day_idx on public.ad_event_dedup (day);

create table public.ad_daily_salt (
  day  date primary key,
  salt bytea not null
);

-- ads_enabled: 전체 광고 사용 스위치. 기본값 OFF(적용 직후 광고는 어디에도 노출되지 않는다). 광고별 상태·일정·통계는 건드리지 않는다.
create table public.ad_settings (
  id              smallint primary key,
  top_cheer_ratio integer not null default 100,
  ads_enabled     boolean not null default false,
  updated_by      uuid references auth.users (id) on delete set null,
  updated_at      timestamptz not null default now(),
  constraint ad_settings_single_check check (id = 1),
  constraint ad_settings_ratio_check check (top_cheer_ratio between 0 and 100)
);

insert into public.ad_settings (id, top_cheer_ratio, ads_enabled) values (1, 100, false);

-- 전체 광고 사용 전환 감사 로그. 광고별 이력(ad_banner_history)과 분리한다.
create table public.ad_settings_history (
  id         bigint generated always as identity primary key,
  action     text not null,
  actor_id   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint ad_settings_history_action_check check (action in ('ads_enabled', 'ads_disabled'))
);

create table public.notices (
  id            bigint generated always as identity primary key,
  title         text not null,
  content       text not null,
  content_rich  jsonb not null,
  is_pinned     boolean not null default false,
  is_published  boolean not null default false,
  visible_from  timestamptz,
  visible_until timestamptz,
  published_at  timestamptz,
  created_by    uuid references auth.users (id) on delete set null,
  updated_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint notices_title_check check (char_length(btrim(title)) between 2 and 100),
  constraint notices_period_check check (visible_from is null or visible_until is null or visible_until > visible_from)
);

create index notices_list_idx on public.notices (is_pinned desc, published_at desc, id desc) where is_published;

create table public.notice_history (
  id         bigint generated always as identity primary key,
  notice_id  bigint not null references public.notices (id),
  action     text not null,
  actor_id   uuid references auth.users (id) on delete set null,
  snapshot   jsonb not null,
  created_at timestamptz not null default now(),
  constraint notice_history_action_check check (action in ('create', 'update', 'publish', 'unpublish'))
);

create index notice_history_notice_idx on public.notice_history (notice_id, id desc);

create table public.member_inquiries (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  category    text not null,
  title       text not null,
  body        text not null,
  status      text not null default 'open',
  answer      text,
  admin_memo  text,
  answered_at timestamptz,
  answered_by uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint member_inquiries_category_check check (category in ('bug', 'feature', 'opinion')),
  constraint member_inquiries_status_check check (status in ('open', 'in_progress', 'answered')),
  constraint member_inquiries_title_check check (char_length(btrim(title)) between 2 and 100),
  constraint member_inquiries_body_check check (char_length(btrim(body)) between 5 and 2000),
  constraint member_inquiries_answer_check check (answer is null or char_length(answer) <= 2000),
  constraint member_inquiries_memo_check check (admin_memo is null or char_length(admin_memo) <= 1000),
  constraint member_inquiries_answered_check check (status <> 'answered' or (answer is not null and answered_at is not null))
);

create index member_inquiries_user_idx on public.member_inquiries (user_id, id desc);
create index member_inquiries_status_idx on public.member_inquiries (status, created_at);

create table public.member_inquiry_events (
  id         bigint generated always as identity primary key,
  inquiry_id bigint not null references public.member_inquiries (id) on delete cascade,
  actor_id   uuid references auth.users (id) on delete set null,
  action     text not null,
  note       text,
  created_at timestamptz not null default now(),
  constraint member_inquiry_events_action_check check (action in ('create', 'status', 'answer', 'memo')),
  constraint member_inquiry_events_note_check check (note is null or char_length(note) <= 200)
);

create index member_inquiry_events_inquiry_idx on public.member_inquiry_events (inquiry_id, id);

alter table public.ad_banners enable row level security;
alter table public.ad_banner_history enable row level security;
alter table public.ad_banner_daily_stats enable row level security;
alter table public.ad_event_dedup enable row level security;
alter table public.ad_daily_salt enable row level security;
alter table public.ad_settings enable row level security;
alter table public.ad_settings_history enable row level security;
alter table public.notices enable row level security;
alter table public.notice_history enable row level security;
alter table public.member_inquiries enable row level security;
alter table public.member_inquiry_events enable row level security;

revoke all on public.ad_banners from public, anon, authenticated;
revoke all on public.ad_banner_history from public, anon, authenticated;
revoke all on public.ad_banner_daily_stats from public, anon, authenticated;
revoke all on public.ad_event_dedup from public, anon, authenticated;
revoke all on public.ad_daily_salt from public, anon, authenticated;
revoke all on public.ad_settings from public, anon, authenticated;
revoke all on public.ad_settings_history from public, anon, authenticated;
revoke all on public.notices from public, anon, authenticated;
revoke all on public.notice_history from public, anon, authenticated;
revoke all on public.member_inquiries from public, anon, authenticated;
revoke all on public.member_inquiry_events from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. 광고 이미지 Storage: 비공개 버킷, 관리자만 업로드, 읽기는 현재 노출 중인 광고 또는 관리자만
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ad-banners', 'ad-banners', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']);

-- 정책 안에서 ad_banners 를 직접 읽을 수 없으므로(직접 권한 없음) 판정 함수를 거친다. 경로는 무작위 UUID 라 추측할 수 없다.
create function public.ad_image_readable(p_name text)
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
       where b.image_path = p_name and b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()
     )
$$;

create function public.ad_image_unreferenced(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.ad_banners b where b.image_path = p_name)
$$;

create policy midhigh_ad_banners_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'ad-banners'
    and public.moderation_viewer_is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

create policy midhigh_ad_banners_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'ad-banners'
    and (public.moderation_viewer_is_admin() or public.ad_image_readable(name))
  );

-- 아직 어떤 광고에도 연결되지 않은 파일(업로드만 하고 저장하지 않은 것)만 지울 수 있다. 광고에 연결된 이미지는 이력 보존을 위해 지울 수 없다.
create policy midhigh_ad_banners_delete_orphan on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'ad-banners'
    and public.moderation_viewer_is_admin()
    and public.ad_image_unreferenced(name)
  );

-- ---------------------------------------------------------------------------------------------
-- 3. 광고: 회원용 RPC (노출 대상 조회, 노출·클릭 집계)
-- ---------------------------------------------------------------------------------------------
create function public.ad_get_active()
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
  -- 전체 광고 OFF 이면 광고 목록을 비워 돌려준다. 방문자에게는 켜짐 여부와 응원 문구 비율만 내려간다.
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
          where b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()
        ) r
        where r.rn = 1 or (r.placement = 'mobile_infeed' and r.rn <= 10)
      ) t
    ), '[]'::jsonb) end
  );
end
$$;

-- 회원·광고·한국 날짜·종류당 1회만 센다. 해시는 날짜별 무작위 salt 로 만들며 회원 식별 정보는 저장하지 않는다.
create function public.ad_record_event(p_ad_id bigint, p_kind text)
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
  -- 전체 광고 OFF 이거나 노출 중이 아닌 광고(없는 번호 포함)는 조용히 무시한다. 응답으로 광고 상태를 추측할 수 없다.
  if not coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false) or not exists (
    select 1 from public.ad_banners b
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

  -- 오래된 중복 방지 해시·salt 는 가끔 함께 정리한다(별도 크론 없음).
  if pg_catalog.random() < 0.02 then
    delete from public.ad_event_dedup where day < v_day - 2;
    delete from public.ad_daily_salt where day < v_day - 2;
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. 광고: 관리자 RPC
-- ---------------------------------------------------------------------------------------------
create function public.admin_ad_list()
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

create function public.admin_ad_save(
  p_id bigint,
  p_title text,
  p_advertiser_name text,
  p_image_path text,
  p_link_url text,
  p_placement text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_priority integer,
  p_sort_order integer,
  p_is_active boolean
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_adv   text := btrim(coalesce(p_advertiser_name, ''));
  v_link  text := btrim(coalesce(p_link_url, ''));
  v_id    bigint;
  v_row   public.ad_banners%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if char_length(v_title) not between 1 and 80 or char_length(v_adv) not between 1 and 40 then
    raise exception 'ad_text_invalid' using errcode = '22023';
  end if;
  if p_placement is null or p_placement not in ('pc_top', 'pc_center', 'pc_side', 'pc_bottom', 'm_top', 'mobile_infeed') then
    raise exception 'ad_placement_invalid' using errcode = '22023';
  end if;
  if v_link !~ '^https?://[^[:space:]<>"]+$' or char_length(v_link) > 500 then
    raise exception 'ad_link_invalid' using errcode = '22023';
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'ad_period_invalid' using errcode = '22023';
  end if;
  if coalesce(p_priority, 0) not between -1000 and 1000 or coalesce(p_sort_order, 0) not between -1000 and 1000 then
    raise exception 'ad_order_invalid' using errcode = '22023';
  end if;
  if p_image_path is null or p_image_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'ad-banners' and o.name = p_image_path) then
    raise exception 'ad_image_invalid' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.ad_banners (title, advertiser_name, image_path, link_url, placement, starts_at, ends_at, is_active, priority, sort_order, created_by, updated_by)
    values (v_title, v_adv, p_image_path, v_link, p_placement, p_starts_at, p_ends_at, coalesce(p_is_active, true), coalesce(p_priority, 0), coalesce(p_sort_order, 0), v_uid, v_uid)
    returning * into v_row;
    v_id := v_row.id;
    insert into public.ad_banner_history (ad_id, action, actor_id, snapshot) values (v_id, 'create', v_uid, to_jsonb(v_row));
  else
    select * into v_row from public.ad_banners b where b.id = p_id for update;
    if not found then
      raise exception 'ad_not_found' using errcode = 'P0002';
    end if;
    update public.ad_banners
       set title = v_title, advertiser_name = v_adv, image_path = p_image_path, link_url = v_link, placement = p_placement,
           starts_at = p_starts_at, ends_at = p_ends_at, is_active = coalesce(p_is_active, is_active),
           priority = coalesce(p_priority, 0), sort_order = coalesce(p_sort_order, 0), updated_by = v_uid, updated_at = now()
     where id = p_id
     returning * into v_row;
    v_id := p_id;
    insert into public.ad_banner_history (ad_id, action, actor_id, snapshot) values (v_id, 'update', v_uid, to_jsonb(v_row));
  end if;
  return v_id;
end
$$;

create function public.admin_ad_set_state(p_id bigint, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.ad_banners%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('stop', 'resume', 'activate', 'deactivate') then
    raise exception 'ad_invalid' using errcode = '22023';
  end if;
  select * into v_row from public.ad_banners b where b.id = p_id for update;
  if not found then
    raise exception 'ad_not_found' using errcode = 'P0002';
  end if;
  if p_action = 'stop' then
    update public.ad_banners set stopped_at = coalesce(stopped_at, now()), updated_by = v_uid, updated_at = now() where id = p_id returning * into v_row;
  elsif p_action = 'resume' then
    update public.ad_banners set stopped_at = null, is_active = true, updated_by = v_uid, updated_at = now() where id = p_id returning * into v_row;
  elsif p_action = 'activate' then
    update public.ad_banners set is_active = true, updated_by = v_uid, updated_at = now() where id = p_id returning * into v_row;
  else
    update public.ad_banners set is_active = false, updated_by = v_uid, updated_at = now() where id = p_id returning * into v_row;
  end if;
  insert into public.ad_banner_history (ad_id, action, actor_id, snapshot) values (p_id, p_action, v_uid, to_jsonb(v_row));
end
$$;

create function public.admin_ad_history(p_id bigint)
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
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', h.id, 'action', h.action, 'actor_nickname', pr.nickname, 'created_at', h.created_at,
      'title', h.snapshot ->> 'title', 'placement', h.snapshot ->> 'placement',
      'starts_at', h.snapshot ->> 'starts_at', 'ends_at', h.snapshot ->> 'ends_at'
    ) order by h.id desc)
    from (select * from public.ad_banner_history x where x.ad_id = p_id order by x.id desc limit 50) h
    left join public.profiles pr on pr.id = h.actor_id
  ), '[]'::jsonb);
end
$$;

create function public.admin_ad_settings_save(p_top_cheer_ratio integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if p_top_cheer_ratio is null or p_top_cheer_ratio not between 0 and 100 then
    raise exception 'ad_invalid' using errcode = '22023';
  end if;
  update public.ad_settings set top_cheer_ratio = p_top_cheer_ratio, updated_by = v_uid, updated_at = now() where id = 1;
end
$$;

-- 전체 광고 사용 ON/OFF. 광고별 활성화·일정·통계는 바꾸지 않고, 실제로 값이 바뀔 때만 감사 로그를 남긴다.
create function public.admin_ad_set_enabled(p_enabled boolean)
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
  select s.ads_enabled into v_current from public.ad_settings s where s.id = 1 for update;
  if v_current is distinct from p_enabled then
    update public.ad_settings set ads_enabled = p_enabled, updated_by = v_uid, updated_at = now() where id = 1;
    insert into public.ad_settings_history (action, actor_id)
    values (case when p_enabled then 'ads_enabled' else 'ads_disabled' end, v_uid);
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. 공지사항
-- ---------------------------------------------------------------------------------------------
create function public.notice_list(p_page integer default 1)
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
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'is_pinned', t.is_pinned, 'published_at', t.published_at) order by t.is_pinned desc, t.published_at desc, t.id desc)
      from (
        select n.id, n.title, n.is_pinned, n.published_at
        from public.notices n
        where n.is_published and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now())
        order by n.is_pinned desc, n.published_at desc, n.id desc
        limit 20 offset (v_page - 1) * 20
      ) t
    ), '[]'::jsonb)
  );
end
$$;

create function public.notice_get(p_id bigint)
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
  return jsonb_build_object('id', v_row.id, 'title', v_row.title, 'content_rich', v_row.content_rich, 'is_pinned', v_row.is_pinned, 'published_at', v_row.published_at);
end
$$;

create function public.admin_notice_list(p_page integer default 1)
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
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'is_pinned', t.is_pinned, 'is_published', t.is_published,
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

create function public.admin_notice_get(p_id bigint)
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
    'is_published', v_row.is_published, 'visible_from', v_row.visible_from, 'visible_until', v_row.visible_until
  );
end
$$;

create function public.admin_notice_save(
  p_id bigint,
  p_title text,
  p_content_rich jsonb,
  p_is_pinned boolean,
  p_visible_from timestamptz,
  p_visible_until timestamptz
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
  -- 공지 본문은 기존 리치 본문 검증을 그대로 쓰며, 공지에서는 이미지·동영상을 허용하지 않는다.
  if p_content_rich is null or not public.midhigh_rich_is_valid(p_content_rich)
     or jsonb_path_exists(p_content_rich, '$.** ? (@.type == "image" || @.type == "video")') then
    raise exception 'notice_content_invalid' using errcode = '22023';
  end if;
  v_content := public.midhigh_rich_to_text(p_content_rich);
  if v_content = '' then
    raise exception 'notice_content_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('notice_pin', 0));
  if coalesce(p_is_pinned, false)
     and (select count(*) from public.notices n where n.is_pinned and n.id is distinct from p_id) >= 3 then
    raise exception 'notice_pin_limit' using errcode = '54000';
  end if;

  if p_id is null then
    insert into public.notices (title, content, content_rich, is_pinned, visible_from, visible_until, created_by, updated_by)
    values (v_title, v_content, p_content_rich, coalesce(p_is_pinned, false), p_visible_from, p_visible_until, v_uid, v_uid)
    returning * into v_row;
    v_id := v_row.id;
    insert into public.notice_history (notice_id, action, actor_id, snapshot) values (v_id, 'create', v_uid, jsonb_build_object('title', v_title, 'is_pinned', v_row.is_pinned, 'is_published', false));
  else
    update public.notices
       set title = v_title, content = v_content, content_rich = p_content_rich, is_pinned = coalesce(p_is_pinned, false),
           visible_from = p_visible_from, visible_until = p_visible_until, updated_by = v_uid, updated_at = now()
     where id = p_id
     returning * into v_row;
    if not found then
      raise exception 'notice_not_found' using errcode = 'P0002';
    end if;
    v_id := p_id;
    insert into public.notice_history (notice_id, action, actor_id, snapshot) values (v_id, 'update', v_uid, jsonb_build_object('title', v_title, 'is_pinned', v_row.is_pinned, 'is_published', v_row.is_published));
  end if;
  return v_id;
end
$$;

create function public.admin_notice_set_published(p_id bigint, p_published boolean)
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
  select * into v_row from public.notices n where n.id = p_id for update;
  if not found then
    raise exception 'notice_not_found' using errcode = 'P0002';
  end if;
  if v_row.is_published = p_published then
    return;
  end if;
  update public.notices
     set is_published = p_published,
         published_at = case when p_published then now() else published_at end,
         updated_by = v_uid, updated_at = now()
   where id = p_id
   returning * into v_row;
  insert into public.notice_history (notice_id, action, actor_id, snapshot)
  values (p_id, case when p_published then 'publish' else 'unpublish' end, v_uid,
          jsonb_build_object('title', v_row.title, 'is_pinned', v_row.is_pinned, 'is_published', v_row.is_published));
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. 회원 문의: 회원용 RPC (본인 문의만, admin_memo 는 절대 반환하지 않는다)
-- ---------------------------------------------------------------------------------------------
create function public.inquiry_create(p_category text, p_title text, p_body text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_body  text := btrim(coalesce(p_body, ''));
  v_id    bigint;
begin
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'inquiry_member_only' using errcode = '42501';
  end if;
  if p_category is null or p_category not in ('bug', 'feature', 'opinion')
     or char_length(v_title) not between 2 and 100 or char_length(v_body) not between 5 and 2000 then
    raise exception 'inquiry_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inquiry:' || v_uid::text, 0));
  if (select count(*) from public.member_inquiries q where q.user_id = v_uid and q.status <> 'answered') >= 5
     or (select count(*) from public.member_inquiries q where q.user_id = v_uid and q.created_at > now() - interval '24 hours') >= 20 then
    raise exception 'inquiry_rate_limited' using errcode = '54000';
  end if;
  insert into public.member_inquiries (user_id, category, title, body) values (v_uid, p_category, v_title, v_body) returning id into v_id;
  insert into public.member_inquiry_events (inquiry_id, actor_id, action) values (v_id, v_uid, 'create');
  return v_id;
end
$$;

create function public.inquiry_list_mine(p_page integer default 1)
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
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'inquiry_member_only' using errcode = '42501';
  end if;
  if v_page > 10000 then
    raise exception 'inquiry_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from public.member_inquiries q where q.user_id = v_uid),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'category', t.category, 'title', t.title, 'status', t.status,
        'created_at', t.created_at, 'answered_at', t.answered_at
      ) order by t.id desc)
      from (select * from public.member_inquiries q where q.user_id = v_uid order by q.id desc limit 10 offset (v_page - 1) * 10) t
    ), '[]'::jsonb)
  );
end
$$;

create function public.inquiry_get_mine(p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.member_inquiries%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.profiles pr where pr.id = v_uid and pr.verification_status = 'approved') then
    raise exception 'inquiry_member_only' using errcode = '42501';
  end if;
  -- 남의 문의 번호와 없는 번호는 같은 오류로 응답한다.
  select * into v_row from public.member_inquiries q where q.id = p_id and q.user_id = v_uid;
  if not found then
    raise exception 'inquiry_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', v_row.id, 'category', v_row.category, 'title', v_row.title, 'body', v_row.body, 'status', v_row.status,
    'answer', case when v_row.status = 'answered' then v_row.answer else null end,
    'created_at', v_row.created_at, 'answered_at', v_row.answered_at
  );
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. 회원 문의: 관리자 RPC
-- ---------------------------------------------------------------------------------------------
create function public.admin_inquiry_list(p_status text default null, p_category text default null, p_search text default null, p_page integer default 1)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_page   integer := greatest(coalesce(p_page, 1), 1);
  v_search text := nullif(pg_catalog.lower(btrim(coalesce(p_search, ''))), '');
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'inquiry_admin_only' using errcode = '42501';
  end if;
  if (p_status is not null and p_status not in ('open', 'in_progress', 'answered'))
     or (p_category is not null and p_category not in ('bug', 'feature', 'opinion'))
     or char_length(coalesce(v_search, '')) > 50 or v_page > 10000 then
    raise exception 'inquiry_invalid' using errcode = '22023';
  end if;
  return (
    with f as (
      select q.id, q.category, q.title, q.status, q.user_id, q.created_at, q.updated_at, q.answered_at, (q.admin_memo is not null and q.admin_memo <> '') as has_memo
      from public.member_inquiries q
      where (p_status is null or q.status = p_status)
        and (p_category is null or q.category = p_category)
        and (v_search is null or position(v_search in pg_catalog.lower(q.title)) > 0 or position(v_search in pg_catalog.lower(q.body)) > 0)
    ), pg as (
      select * from f
      order by (f.status = 'answered'),
               case when f.status = 'answered' then -extract(epoch from f.created_at) else extract(epoch from f.created_at) end
      limit 20 offset (v_page - 1) * 20
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', pg.id, 'category', pg.category, 'title', pg.title, 'status', pg.status, 'member_nickname', pr.nickname,
          'created_at', pg.created_at, 'updated_at', pg.updated_at, 'answered_at', pg.answered_at, 'has_memo', pg.has_memo
        ) order by (pg.status = 'answered'),
                   case when pg.status = 'answered' then -extract(epoch from pg.created_at) else extract(epoch from pg.created_at) end)
        from pg left join public.profiles pr on pr.id = pg.user_id
      ), '[]'::jsonb)
    )
  );
end
$$;

create function public.admin_inquiry_get(p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.member_inquiries%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'inquiry_admin_only' using errcode = '42501';
  end if;
  select * into v_row from public.member_inquiries q where q.id = p_id;
  if not found then
    raise exception 'inquiry_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', v_row.id, 'category', v_row.category, 'title', v_row.title, 'body', v_row.body, 'status', v_row.status,
    'answer', v_row.answer, 'admin_memo', v_row.admin_memo, 'created_at', v_row.created_at, 'answered_at', v_row.answered_at,
    'member_nickname', (select pr.nickname from public.profiles pr where pr.id = v_row.user_id),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('action', e.action, 'note', e.note, 'created_at', e.created_at) order by e.id)
      from public.member_inquiry_events e where e.inquiry_id = p_id
    ), '[]'::jsonb)
  );
end
$$;

create function public.admin_inquiry_update(p_id bigint, p_status text, p_answer text, p_memo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_answer text := nullif(btrim(coalesce(p_answer, '')), '');
  v_memo   text := nullif(btrim(coalesce(p_memo, '')), '');
  v_row    public.member_inquiries%rowtype;
  v_now_answered boolean;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'inquiry_admin_only' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('open', 'in_progress', 'answered')
     or char_length(coalesce(v_answer, '')) > 2000 or char_length(coalesce(v_memo, '')) > 1000 then
    raise exception 'inquiry_invalid' using errcode = '22023';
  end if;
  if p_status = 'answered' and (v_answer is null or char_length(v_answer) < 2) then
    raise exception 'inquiry_answer_required' using errcode = '22023';
  end if;
  select * into v_row from public.member_inquiries q where q.id = p_id for update;
  if not found then
    raise exception 'inquiry_not_found' using errcode = 'P0002';
  end if;
  v_now_answered := p_status = 'answered' and (v_row.status <> 'answered' or v_row.answer is distinct from v_answer);

  update public.member_inquiries
     set status = p_status, answer = v_answer, admin_memo = v_memo, updated_at = now(),
         answered_at = case when p_status = 'answered' then (case when v_now_answered then now() else answered_at end) else null end,
         answered_by = case when p_status = 'answered' then (case when v_now_answered then v_uid else answered_by end) else null end
   where id = p_id;

  if v_row.status <> p_status then
    insert into public.member_inquiry_events (inquiry_id, actor_id, action, note) values (p_id, v_uid, 'status', v_row.status || ' -> ' || p_status);
  end if;
  if v_now_answered then
    insert into public.member_inquiry_events (inquiry_id, actor_id, action) values (p_id, v_uid, 'answer');
  end if;
  if v_row.admin_memo is distinct from v_memo then
    insert into public.member_inquiry_events (inquiry_id, actor_id, action) values (p_id, v_uid, 'memo');
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. 통합 대시보드 연동: 문의·광고·공지 현황만 따로 돌려주는 읽기 전용 집계(기존 STEP 58 함수는 바꾸지 않는다)
-- ---------------------------------------------------------------------------------------------
create function public.admin_ops_overview()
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
    raise exception 'dashboard_admin_only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'generated_at', now(),
    'inquiries', (
      select jsonb_build_object(
        'open', count(*) filter (where q.status = 'open'),
        'in_progress', count(*) filter (where q.status = 'in_progress'),
        'stale_open', count(*) filter (where q.status <> 'answered' and q.created_at < now() - interval '72 hours'),
        'oldest_open_at', min(q.created_at) filter (where q.status = 'open')
      ) from public.member_inquiries q
    ),
    'ads', (
      select jsonb_build_object(
        'live', count(*) filter (where b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now()),
        'ending_soon', count(*) filter (where b.is_active and b.stopped_at is null and b.starts_at <= now() and b.ends_at > now() and b.ends_at <= now() + interval '7 days'),
        'scheduled', count(*) filter (where b.is_active and b.stopped_at is null and b.starts_at > now())
      ) from public.ad_banners b
    ),
    'notices', (
      select jsonb_build_object(
        'live', count(*) filter (where n.is_published and (n.visible_from is null or n.visible_from <= now()) and (n.visible_until is null or n.visible_until > now())),
        'drafts', count(*) filter (where not n.is_published)
      ) from public.notices n
    ),
    'priority', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', 'inquiry', 'ref', t.id::text, 'reason', t.category, 'status', t.status,
        'stale', t.created_at < now() - interval '72 hours', 'created_at', t.created_at,
        'priority', case when t.created_at < now() - interval '72 hours' then 2 else 3 end
      ) order by t.created_at, t.id)
      from (select q.id, q.category, q.status, q.created_at from public.member_inquiries q where q.status <> 'answered' order by q.created_at, q.id limit 10) t
    ), '[]'::jsonb)
  );
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. 권한: 모든 함수는 로그인(authenticated)만 실행할 수 있고 실제 권한은 함수 안에서 다시 검사한다
-- ---------------------------------------------------------------------------------------------
revoke all on function public.ad_image_readable(text) from public, anon, authenticated;
revoke all on function public.ad_image_unreferenced(text) from public, anon, authenticated;
revoke all on function public.ad_get_active() from public, anon, authenticated;
revoke all on function public.ad_record_event(bigint, text) from public, anon, authenticated;
revoke all on function public.admin_ad_list() from public, anon, authenticated;
revoke all on function public.admin_ad_save(bigint, text, text, text, text, text, timestamptz, timestamptz, integer, integer, boolean) from public, anon, authenticated;
revoke all on function public.admin_ad_set_state(bigint, text) from public, anon, authenticated;
revoke all on function public.admin_ad_history(bigint) from public, anon, authenticated;
revoke all on function public.admin_ad_settings_save(integer) from public, anon, authenticated;
revoke all on function public.admin_ad_set_enabled(boolean) from public, anon, authenticated;
revoke all on function public.notice_list(integer) from public, anon, authenticated;
revoke all on function public.notice_get(bigint) from public, anon, authenticated;
revoke all on function public.admin_notice_list(integer) from public, anon, authenticated;
revoke all on function public.admin_notice_get(bigint) from public, anon, authenticated;
revoke all on function public.admin_notice_save(bigint, text, jsonb, boolean, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.admin_notice_set_published(bigint, boolean) from public, anon, authenticated;
revoke all on function public.inquiry_create(text, text, text) from public, anon, authenticated;
revoke all on function public.inquiry_list_mine(integer) from public, anon, authenticated;
revoke all on function public.inquiry_get_mine(bigint) from public, anon, authenticated;
revoke all on function public.admin_inquiry_list(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_inquiry_get(bigint) from public, anon, authenticated;
revoke all on function public.admin_inquiry_update(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_ops_overview() from public, anon, authenticated;

-- Storage 정책이 호출하는 두 판정 함수는 boolean 만 돌려주며 경로를 알아야 의미가 있다.
grant execute on function public.ad_image_readable(text) to authenticated;
grant execute on function public.ad_image_unreferenced(text) to authenticated;
grant execute on function public.ad_get_active() to authenticated;
grant execute on function public.ad_record_event(bigint, text) to authenticated;
grant execute on function public.admin_ad_list() to authenticated;
grant execute on function public.admin_ad_save(bigint, text, text, text, text, text, timestamptz, timestamptz, integer, integer, boolean) to authenticated;
grant execute on function public.admin_ad_set_state(bigint, text) to authenticated;
grant execute on function public.admin_ad_history(bigint) to authenticated;
grant execute on function public.admin_ad_settings_save(integer) to authenticated;
grant execute on function public.admin_ad_set_enabled(boolean) to authenticated;
grant execute on function public.notice_list(integer) to authenticated;
grant execute on function public.notice_get(bigint) to authenticated;
grant execute on function public.admin_notice_list(integer) to authenticated;
grant execute on function public.admin_notice_get(bigint) to authenticated;
grant execute on function public.admin_notice_save(bigint, text, jsonb, boolean, timestamptz, timestamptz) to authenticated;
grant execute on function public.admin_notice_set_published(bigint, boolean) to authenticated;
grant execute on function public.inquiry_create(text, text, text) to authenticated;
grant execute on function public.inquiry_list_mine(integer) to authenticated;
grant execute on function public.inquiry_get_mine(bigint) to authenticated;
grant execute on function public.admin_inquiry_list(text, text, text, integer) to authenticated;
grant execute on function public.admin_inquiry_get(bigint) to authenticated;
grant execute on function public.admin_inquiry_update(bigint, text, text, text) to authenticated;
grant execute on function public.admin_ops_overview() to authenticated;
