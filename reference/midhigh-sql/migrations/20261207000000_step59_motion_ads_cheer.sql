-- MIDHIGH migration: step59_motion_ads_cheer
-- operator-approval: CONFIRMED woojin-sim 2026-12-03
-- risk-ack: DATA, DROP, GRANT, PROTECTED, RLS
-- rollback: 함수 admin_cheer_list·admin_cheer_save·admin_cheer_delete 를 drop 하고 테이블 cheer_messages·cheer_message_history 를 삭제한다(응원 문구·이력이 사라지므로 사전 백업 필요). ad_get_active·admin_ad_save 는 20261205000000·20261204000000 정의로, ad_banners_image_check 와 Storage insert 정책 midhigh_ad_banners_insert 는 (jpg|png|webp) 만 허용하는 원래 정의로, ad-banners 버킷은 2MB·jpeg/png/webp 로 되돌린다. 이미 .gif 로 올라간 광고가 있으면 되돌리기 전에 정리해야 한다. 기존 광고·공지·문의 데이터는 삭제하지 않는다.

-- STEP 59 보완: ① 움직이는 이미지(GIF·Animated WebP) 광고 허용, ② PC 상단 응원 문구 관리.
--   * 이미 적용된 STEP 53~59(20261204·20261205) 파일은 수정하지 않고 이 파일에서 함수·제약·정책을 교체한다.
--   * 이미지: 파일 이름 확장자에 gif 를 추가하고(.jpg·.png·.webp·.gif), 버킷 한도를 5MB 로 올린다. DB 는 광고 저장 시 실제 파일 크기를 다시 확인한다
--     (jpg·png 는 2MB 이하, webp·gif 는 5MB 이하 — 정지 WebP 의 2MB 제한은 화면에서 한다). 서명 URL·접근 정책은 그대로다.
--   * 응원 문구: 테이블 cheer_messages + 변경 이력 cheer_message_history. 방문자에게는 ad_get_active 응답의 cheer_messages(활성 문구, 순서대로)만 준다.
--     기존 4개 기본 문구를 그대로 넣어 적용 직후에도 화면이 같다. 전체 광고 OFF·위치 OFF 와 무관하게 내려간다.

-- ---------------------------------------------------------------------------------------------
-- 1. 움직이는 이미지: 경로 형식·버킷·Storage insert 정책·광고 저장 검증
-- ---------------------------------------------------------------------------------------------
alter table public.ad_banners drop constraint ad_banners_image_check;
alter table public.ad_banners
  add constraint ad_banners_image_check check (image_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$');

update storage.buckets
   set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'ad-banners';

drop policy midhigh_ad_banners_insert on storage.objects;
create policy midhigh_ad_banners_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'ad-banners'
    and public.moderation_viewer_is_admin()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$'
  );

create or replace function public.admin_ad_save(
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
  -- 파일이 실제로 있어야 하고, 실제 크기가 형식별 한도(jpg·png 2MB, webp·gif 5MB) 이하여야 한다.
  if p_image_path is null or p_image_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$'
     or not exists (
       select 1 from storage.objects o
       where o.bucket_id = 'ad-banners' and o.name = p_image_path
         and coalesce(nullif(o.metadata ->> 'size', '')::bigint, 0) <= case when p_image_path ~ '\.(webp|gif)$' then 5242880 else 2097152 end
     ) then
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

-- ---------------------------------------------------------------------------------------------
-- 2. 응원 문구 테이블(RLS·직접 권한 회수)과 변경 이력(문구 삭제 후에도 남도록 외래키 없음)
-- ---------------------------------------------------------------------------------------------
create table public.cheer_messages (
  id         bigint generated always as identity primary key,
  message    text not null,
  sort_order integer not null default 0,
  is_active  boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cheer_messages_message_check check (char_length(btrim(message)) between 2 and 60 and message !~ '[[:cntrl:]]'),
  constraint cheer_messages_order_check check (sort_order between -1000 and 1000)
);

create index cheer_messages_live_idx on public.cheer_messages (sort_order, id) where is_active;
-- 같은 문구의 중복 등록(시드 재삽입 포함)을 막는다.
create unique index cheer_messages_message_uniq on public.cheer_messages ((btrim(message)));

create table public.cheer_message_history (
  id         bigint generated always as identity primary key,
  cheer_id   bigint not null,
  action     text not null,
  actor_id   uuid references auth.users (id) on delete set null,
  snapshot   jsonb not null,
  created_at timestamptz not null default now(),
  constraint cheer_message_history_action_check check (action in ('create', 'update', 'activate', 'deactivate', 'delete'))
);

alter table public.cheer_messages enable row level security;
alter table public.cheer_message_history enable row level security;
revoke all on public.cheer_messages from public, anon, authenticated;
revoke all on public.cheer_message_history from public, anon, authenticated;

-- 기존에 코드에 들어 있던 기본 문구. 적용 직후에도 방문자 화면이 달라지지 않는다.
insert into public.cheer_messages (message, sort_order) values
  ('오늘도 교실을 지켜 주셔서 감사합니다.', 10),
  ('선생님의 하루가 조금 더 가벼워지길 응원합니다.', 20),
  ('작은 나눔이 동료 선생님께 큰 힘이 됩니다.', 30),
  ('수고 많으셨습니다. 잠깐 쉬어 가세요.', 40)
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- 3. 방문자 응답: 기존 ad_get_active 에 활성 응원 문구(최대 20개, 표시 순서)만 추가한다. 광고 노출 조건은 그대로다.
-- ---------------------------------------------------------------------------------------------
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
  return jsonb_build_object(
    'top_cheer_ratio', (select s.top_cheer_ratio from public.ad_settings s where s.id = 1),
    'ads_enabled', coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false),
    'cheer_messages', coalesce((
      select jsonb_agg(c.message order by c.sort_order, c.id)
      from (select x.message, x.sort_order, x.id from public.cheer_messages x where x.is_active order by x.sort_order, x.id limit 20) c
    ), '[]'::jsonb),
    'ads', case when not coalesce((select s.ads_enabled from public.ad_settings s where s.id = 1), false) then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'advertiser_name', t.advertiser_name,
        'image_path', t.image_path, 'link_url', t.link_url, 'placement', t.placement
      ) order by t.placement, t.rn)
      from (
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

-- ---------------------------------------------------------------------------------------------
-- 4. 관리자 RPC: 조회(+최근 이력 30건), 저장(등록·수정·활성 전환), 삭제
-- ---------------------------------------------------------------------------------------------
create function public.admin_cheer_list()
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
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'message', c.message, 'sort_order', c.sort_order, 'is_active', c.is_active, 'updated_at', c.updated_at)
                       order by c.sort_order, c.id)
      from public.cheer_messages c
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', h.id, 'cheer_id', h.cheer_id, 'action', h.action, 'message', h.snapshot ->> 'message',
        'actor_nickname', pr.nickname, 'created_at', h.created_at
      ) order by h.id desc)
      from (select * from public.cheer_message_history x order by x.id desc limit 30) h
      left join public.profiles pr on pr.id = h.actor_id
    ), '[]'::jsonb)
  );
end
$$;

create function public.admin_cheer_save(p_id bigint, p_message text, p_sort_order integer, p_is_active boolean)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_msg    text := btrim(coalesce(p_message, ''));
  v_order  integer := coalesce(p_sort_order, 0);
  v_active boolean := coalesce(p_is_active, true);
  v_old    public.cheer_messages%rowtype;
  v_row    public.cheer_messages%rowtype;
  v_action text;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if char_length(v_msg) not between 2 and 60 or v_msg ~ '[[:cntrl:]]' then
    raise exception 'cheer_invalid' using errcode = '22023';
  end if;
  if v_order not between -1000 and 1000 then
    raise exception 'cheer_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cheer_messages', 0));
  if p_id is null then
    if (select count(*) from public.cheer_messages) >= 20 then
      raise exception 'cheer_limit' using errcode = '54000';
    end if;
    insert into public.cheer_messages (message, sort_order, is_active, created_by, updated_by)
    values (v_msg, v_order, v_active, v_uid, v_uid)
    returning * into v_row;
    v_action := 'create';
  else
    select * into v_old from public.cheer_messages c where c.id = p_id for update;
    if not found then
      raise exception 'cheer_not_found' using errcode = 'P0002';
    end if;
    update public.cheer_messages
       set message = v_msg, sort_order = v_order, is_active = v_active, updated_by = v_uid, updated_at = now()
     where id = p_id
     returning * into v_row;
    v_action := case
      when v_old.message = v_msg and v_old.sort_order = v_order and v_old.is_active is distinct from v_active then
        case when v_active then 'activate' else 'deactivate' end
      else 'update'
    end;
  end if;
  insert into public.cheer_message_history (cheer_id, action, actor_id, snapshot)
  values (v_row.id, v_action, v_uid, jsonb_build_object('message', v_row.message, 'sort_order', v_row.sort_order, 'is_active', v_row.is_active));
  return v_row.id;
end
$$;

create function public.admin_cheer_delete(p_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.cheer_messages%rowtype;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'ads_admin_only' using errcode = '42501';
  end if;
  if p_id is null then
    raise exception 'cheer_invalid' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cheer_messages', 0));
  select * into v_row from public.cheer_messages c where c.id = p_id for update;
  if not found then
    raise exception 'cheer_not_found' using errcode = 'P0002';
  end if;
  insert into public.cheer_message_history (cheer_id, action, actor_id, snapshot)
  values (p_id, 'delete', v_uid, jsonb_build_object('message', v_row.message, 'sort_order', v_row.sort_order, 'is_active', v_row.is_active));
  delete from public.cheer_messages where id = p_id;
end
$$;

revoke all on function public.admin_cheer_list() from public, anon, authenticated;
revoke all on function public.admin_cheer_save(bigint, text, integer, boolean) from public, anon, authenticated;
revoke all on function public.admin_cheer_delete(bigint) from public, anon, authenticated;

grant execute on function public.admin_cheer_list() to authenticated;
grant execute on function public.admin_cheer_save(bigint, text, integer, boolean) to authenticated;
grant execute on function public.admin_cheer_delete(bigint) to authenticated;
