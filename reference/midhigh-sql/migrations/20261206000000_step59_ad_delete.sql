-- MIDHIGH migration: step59_ad_delete
-- operator-approval: CONFIRMED woojin-sim 2026-12-03
-- risk-ack: DROP, GRANT
-- rollback: 함수 admin_ad_delete·admin_ad_orphan_images 를 drop 하고, ad_banner_history_action_check 를 'delete' 없는 원래 목록으로 되돌린다. 광고 행과 Storage 이미지는 삭제 후 복구할 수 없다(삭제 전 사전 백업 필요). 삭제된 광고의 이력·통계 행이 남아 있으면 ad_id 외래키(ad_banner_history_ad_id_fkey, ad_banner_daily_stats_ad_id_fkey)는 그 행을 먼저 지우기 전에는 다시 만들 수 없다.

-- STEP 59 보완: 광고 배너 개별 삭제.
--   * 광고 행(ad_banners)은 영구 삭제하지만, 광고별 이력(ad_banner_history)과 일별 통계(ad_banner_daily_stats)는 보존한다.
--     그러기 위해 두 테이블의 ad_id 외래키만 제거한다(ad_banners.id 는 identity always 라 번호가 재사용되지 않는다).
--   * 삭제 사실은 ad_banner_history 에 action = 'delete' 로 기록하고 snapshot 에 삭제 직전 행 전체(식별자·제목·위치·일정·이미지 경로)를 남긴다.
--   * 삭제된 광고는 행이 없으므로 ad_get_active·ad_image_readable·ad_record_event 에서 자연스럽게 제외된다(기존 RPC 는 바꾸지 않는다).
--   * 이미지 파일은 다른 광고가 같은 경로를 쓰지 않을 때만 경로를 돌려주고, 파일 삭제는 기존 Storage 정책(관리자 + ad_image_unreferenced)으로 한다.
--   * 전체·위치별 ON/OFF 설정과 다른 광고는 건드리지 않는다.

alter table public.ad_banner_history drop constraint ad_banner_history_ad_id_fkey;
alter table public.ad_banner_daily_stats drop constraint ad_banner_daily_stats_ad_id_fkey;

alter table public.ad_banner_history drop constraint ad_banner_history_action_check;
alter table public.ad_banner_history
  add constraint ad_banner_history_action_check check (action in ('create', 'update', 'stop', 'resume', 'activate', 'deactivate', 'delete'));

-- 삭제한 광고의 이미지 경로가 더 이상 어떤 광고에서도 쓰이지 않을 때만 그 경로를 돌려준다(그 외에는 null). 없는 광고는 ad_not_found.
create function public.admin_ad_delete(p_id bigint)
returns text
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
  if p_id is null then
    raise exception 'ad_invalid' using errcode = '22023';
  end if;
  select * into v_row from public.ad_banners b where b.id = p_id for update;
  if not found then
    raise exception 'ad_not_found' using errcode = 'P0002';
  end if;
  insert into public.ad_banner_history (ad_id, action, actor_id, snapshot) values (p_id, 'delete', v_uid, to_jsonb(v_row));
  delete from public.ad_banners where id = p_id;
  if exists (select 1 from public.ad_banners b where b.image_path = v_row.image_path) then
    return null;
  end if;
  return v_row.image_path;
end
$$;

-- Storage 정리에 실패해 남은 이미지 재처리용: 삭제 이력에 경로가 남아 있고 파일이 아직 있으며 어떤 광고도 쓰지 않는 경로만 돌려준다(업로드 중인 파일은 대상이 아니다).
-- 실제 파일 삭제는 기존 Storage 정책(관리자 + 미참조)으로 클라이언트가 한다.
create function public.admin_ad_orphan_images()
returns text[]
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
    select array_agg(p.path order by p.path)
    from (
      select distinct h.snapshot ->> 'image_path' as path
      from public.ad_banner_history h
      where h.action = 'delete' and h.snapshot ->> 'image_path' is not null
    ) p
    where exists (select 1 from storage.objects o where o.bucket_id = 'ad-banners' and o.name = p.path)
      and not exists (select 1 from public.ad_banners b where b.image_path = p.path)
  ), '{}'::text[]);
end
$$;

revoke all on function public.admin_ad_delete(bigint) from public, anon, authenticated;
revoke all on function public.admin_ad_orphan_images() from public, anon, authenticated;
grant execute on function public.admin_ad_delete(bigint) to authenticated;
grant execute on function public.admin_ad_orphan_images() to authenticated;
