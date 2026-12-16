-- MIDHIGH migration: step58_admin_dashboard
-- operator-approval: CONFIRMED woojin-sim 2026-12-02
-- risk-ack: GRANT, PROTECTED
-- rollback: 이 파일은 읽기 전용 집계 함수 3개(admin_dashboard_summary, admin_dashboard_priority, admin_dashboard_stats)만 만들고 테이블·열·정책·데이터를 바꾸지 않는다. 되돌릴 때는 세 함수를 drop function 으로 제거하면 된다(운영 데이터 영향 없음, 운영자 승인 필요).

-- STEP 58: 통합 운영 대시보드용 관리자 전용 집계 RPC.
--   * 세 함수 모두 SECURITY DEFINER·search_path 고정·읽기 전용(stable)이며 호출자가 public.midhigh_admins 에 있을 때만 동작한다(그 외 42501). anon·일반 회원 실행 권한 없음.
--   * 응답은 건수·시각·사유 코드·위험도 같은 집계/메타데이터뿐이다. 신고자·신고 대상 작성자·교사 인증 신청자·증빙파일·콘텐츠 본문은 포함하지 않는다.
--   * 익명라운지는 anon_private 글·댓글 '작성량'만 날짜별로 센다. 작성자 매핑 테이블(post_authors·comment_authors 등)은 읽지 않으므로 어떤 회원과도 연결되지 않는다.
--   * 신고 위험도(risk)는 사유 코드와 대기 시간만 쓰는 규칙 기반 참고값이며 자동 제재·삭제·정지는 없다.
--   * 모든 통계는 기간 상한(일 60·주 26·월 24)을 두고 테이블당 1회 스캔으로 계산한다.
--   * 존재가 보장되지 않는 teacher_storage_cleanup_queue(STEP 53 수동 SQL)는 to_regclass 로 확인하고 없으면 null(미집계)을 돌려준다.

-- ---------------------------------------------------------------------------------------------
-- 1. 핵심 현황 요약
-- ---------------------------------------------------------------------------------------------
create function public.admin_dashboard_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_pending bigint;
  v_failed  bigint;
  v_teacher jsonb := null;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'dashboard_admin_only' using errcode = '42501';
  end if;

  if to_regclass('public.teacher_storage_cleanup_queue') is not null then
    execute 'select count(*) filter (where done_at is null), count(*) filter (where done_at is null and attempts > 0) from public.teacher_storage_cleanup_queue'
      into v_pending, v_failed;
    v_teacher := jsonb_build_object('pending', v_pending, 'failed', v_failed);
  end if;

  return jsonb_build_object(
    'generated_at', now(),
    'members', (
      select jsonb_build_object(
        'total', count(*),
        'joined_7d', count(*) filter (where p.joined_at >= now() - interval '7 days'),
        'joined_30d', count(*) filter (where p.joined_at >= now() - interval '30 days')
      ) from public.profiles p
    ),
    'verifications', (
      select jsonb_build_object(
        'pending', count(*) filter (where v.status = 'pending'),
        'approved', count(*) filter (where v.status = 'approved'),
        'rejected', count(*) filter (where v.status = 'rejected'),
        'oldest_pending_at', min(v.created_at) filter (where v.status = 'pending'),
        'stale_pending', count(*) filter (where v.status = 'pending' and v.created_at < now() - interval '72 hours')
      ) from public.teacher_verification_requests v
    ),
    'reports', (
      select jsonb_build_object(
        'pending', count(*) filter (where r.status = 'pending'),
        'reviewing', count(*) filter (where r.status = 'reviewing'),
        'resolved', count(*) filter (where r.status = 'resolved'),
        'dismissed', count(*) filter (where r.status = 'dismissed'),
        'oldest_pending_at', min(r.created_at) filter (where r.status = 'pending'),
        'privacy_open', count(*) filter (where r.status in ('pending', 'reviewing') and r.reason = 'privacy'),
        'stale_open', count(*) filter (where
          (r.status = 'pending' and r.created_at < now() - interval '48 hours')
          or (r.status = 'reviewing' and coalesce(r.reviewed_at, r.created_at) < now() - interval '168 hours'))
      ) from public.content_reports r
    ),
    'appeals', (
      select jsonb_build_object(
        'open', count(*) filter (where a.status = 'open'),
        'accepted', count(*) filter (where a.status = 'accepted'),
        'rejected', count(*) filter (where a.status = 'rejected'),
        'oldest_open_at', min(a.created_at) filter (where a.status = 'open'),
        'stale_open', count(*) filter (where a.status = 'open' and a.created_at < now() - interval '72 hours')
      ) from public.sanction_appeals a
    ),
    'sanctions', (
      select jsonb_build_object(
        'active_restrictions', count(*) filter (where s.kind = 'restriction' and s.lifted_at is null and s.starts_at <= now() and (s.ends_at is null or s.ends_at > now())),
        'active_permanent', count(*) filter (where s.kind = 'restriction' and s.lifted_at is null and s.starts_at <= now() and s.ends_at is null),
        'warnings_30d', count(*) filter (where s.kind = 'warning' and s.created_at >= now() - interval '30 days')
      ) from public.member_sanctions s
    ),
    'cleanup', jsonb_build_object(
      'general', (
        select jsonb_build_object(
          'pending', count(*),
          'retried', count(*) filter (where q.attempts > 0),
          'stuck', count(*) filter (where q.attempts >= 10)
        ) from public.storage_cleanup_queue q
      ),
      'teacher', v_teacher
    )
  );
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. 운영 우선순위 목록 (신고 위험도는 사유·대기 시간 기반 참고값)
--    priority 1 = 고위험 신고, 2 = 처리 지연(오래 대기), 3 = 일반 대기. 본문·작성자·신청자·신고자 정보는 반환하지 않는다.
-- ---------------------------------------------------------------------------------------------
create function public.admin_dashboard_priority(p_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'dashboard_admin_only' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'kind', i.kind, 'ref', i.ref, 'reason', i.reason, 'status', i.status,
      'risk', i.risk, 'stale', i.stale, 'created_at', i.created_at, 'priority', i.priority
    ) order by i.priority, i.created_at, i.ref)
    from (
      select u.* from (
        select * from (
          select
            'report'::text as kind,
            r.id::text as ref,
            r.reason as reason,
            r.status as status,
            case
              when s.score >= 3 then 'high'
              when s.score = 2 then 'medium'
              else 'low'
            end as risk,
            (r.status = 'pending' and r.created_at < now() - interval '48 hours')
              or (r.status = 'reviewing' and coalesce(r.reviewed_at, r.created_at) < now() - interval '168 hours') as stale,
            r.created_at as created_at,
            case
              when s.score >= 3 then 1
              when (r.status = 'pending' and r.created_at < now() - interval '48 hours')
                or (r.status = 'reviewing' and coalesce(r.reviewed_at, r.created_at) < now() - interval '168 hours') then 2
              else 3
            end as priority
          from public.content_reports r
          cross join lateral (
            select (case r.reason when 'privacy' then 3 when 'abuse' then 2 when 'inappropriate' then 2 else 1 end)
                 + (case when r.created_at < now() - interval '48 hours' then 1 else 0 end) as score
          ) s
          where r.status in ('pending', 'reviewing')
          order by s.score desc, r.created_at asc
          limit 15
        ) reports
        union all
        select * from (
          select
            'verification'::text, v.id::text, null::text, v.status,
            null::text,
            v.created_at < now() - interval '72 hours',
            v.created_at,
            case when v.created_at < now() - interval '72 hours' then 2 else 3 end
          from public.teacher_verification_requests v
          where v.status = 'pending'
          order by v.created_at asc
          limit 10
        ) verifications
        union all
        select * from (
          select
            'appeal'::text, a.id::text, null::text, a.status,
            null::text,
            a.created_at < now() - interval '72 hours',
            a.created_at,
            case when a.created_at < now() - interval '72 hours' then 2 else 3 end
          from public.sanction_appeals a
          where a.status = 'open'
          order by a.created_at asc
          limit 10
        ) appeals
      ) u
      order by u.priority, u.created_at, u.ref
      limit v_limit
    ) i
  ), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. 기간별 운영 통계 (일/주/월, KST 기준 버킷). 건수만 반환한다.
-- ---------------------------------------------------------------------------------------------
create function public.admin_dashboard_stats(p_unit text default 'day', p_periods integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_periods integer := coalesce(p_periods, 14);
  v_max     integer;
  v_step    interval;
  v_cur     date;
  v_start   date;
  v_from    timestamptz;
  v_result  jsonb;
begin
  if v_uid is null or not exists (select 1 from public.midhigh_admins a where a.user_id = v_uid) then
    raise exception 'dashboard_admin_only' using errcode = '42501';
  end if;
  if p_unit is null or p_unit not in ('day', 'week', 'month') then
    raise exception 'dashboard_invalid' using errcode = '22023';
  end if;
  v_max := case p_unit when 'day' then 60 when 'week' then 26 else 24 end;
  if v_periods < 1 or v_periods > v_max then
    raise exception 'dashboard_invalid' using errcode = '22023';
  end if;

  v_step  := ('1 ' || p_unit)::interval;
  v_cur   := date_trunc(p_unit, now() at time zone 'Asia/Seoul')::date;
  v_start := (v_cur - v_step * (v_periods - 1))::date;
  v_from  := v_start::timestamp at time zone 'Asia/Seoul';

  with ev as (
    select 'members' as k, p.joined_at as ts from public.profiles p where p.joined_at >= v_from
    union all select 'posts', x.created_at from public.posts x where x.created_at >= v_from
    union all select 'comments', x.created_at from public.comments x where x.created_at >= v_from
    union all select 'anon_posts', x.created_at from anon_private.posts x where x.created_at >= v_from
    union all select 'anon_comments', x.created_at from anon_private.comments x where x.created_at >= v_from
    union all select 'reports_received', x.created_at from public.content_reports x where x.created_at >= v_from
    union all select 'reports_closed', x.reviewed_at from public.content_reports x where x.status in ('resolved', 'dismissed') and x.reviewed_at >= v_from
    union all select 'verifications_received', x.created_at from public.teacher_verification_requests x where x.created_at >= v_from
    union all select 'warnings', x.created_at from public.member_sanctions x where x.kind = 'warning' and x.created_at >= v_from
    union all select 'restrictions', x.created_at from public.member_sanctions x where x.kind = 'restriction' and x.created_at >= v_from
    union all select 'appeals_received', x.created_at from public.sanction_appeals x where x.created_at >= v_from
    union all select 'appeals_decided', x.decided_at from public.sanction_appeals x where x.decided_at >= v_from
  ),
  agg as (
    select
      date_trunc(p_unit, e.ts at time zone 'Asia/Seoul')::date as b,
      count(*) filter (where e.k = 'members') as members,
      count(*) filter (where e.k = 'posts') as posts,
      count(*) filter (where e.k = 'comments') as comments,
      count(*) filter (where e.k = 'anon_posts') as anon_posts,
      count(*) filter (where e.k = 'anon_comments') as anon_comments,
      count(*) filter (where e.k = 'reports_received') as reports_received,
      count(*) filter (where e.k = 'reports_closed') as reports_closed,
      count(*) filter (where e.k = 'verifications_received') as verifications_received,
      count(*) filter (where e.k = 'warnings') as warnings,
      count(*) filter (where e.k = 'restrictions') as restrictions,
      count(*) filter (where e.k = 'appeals_received') as appeals_received,
      count(*) filter (where e.k = 'appeals_decided') as appeals_decided
    from ev e
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'bucket', g.b::date,
      'members', coalesce(agg.members, 0),
      'posts', coalesce(agg.posts, 0),
      'comments', coalesce(agg.comments, 0),
      'anon_posts', coalesce(agg.anon_posts, 0),
      'anon_comments', coalesce(agg.anon_comments, 0),
      'reports_received', coalesce(agg.reports_received, 0),
      'reports_closed', coalesce(agg.reports_closed, 0),
      'verifications_received', coalesce(agg.verifications_received, 0),
      'warnings', coalesce(agg.warnings, 0),
      'restrictions', coalesce(agg.restrictions, 0),
      'appeals_received', coalesce(agg.appeals_received, 0),
      'appeals_decided', coalesce(agg.appeals_decided, 0)
    ) order by g.b), '[]'::jsonb)
  into v_result
  from generate_series(v_start::timestamp, v_cur::timestamp, v_step) as g(b)
  left join agg on agg.b = g.b::date;

  return jsonb_build_object('unit', p_unit, 'periods', v_periods, 'rows', v_result);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. 권한: 로그인 사용자에게만 실행을 열고 함수 안에서 관리자 여부를 다시 검사한다.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.admin_dashboard_summary() from public, anon, authenticated;
revoke all on function public.admin_dashboard_priority(integer) from public, anon, authenticated;
revoke all on function public.admin_dashboard_stats(text, integer) from public, anon, authenticated;
grant execute on function public.admin_dashboard_summary() to authenticated;
grant execute on function public.admin_dashboard_priority(integer) to authenticated;
grant execute on function public.admin_dashboard_stats(text, integer) to authenticated;
