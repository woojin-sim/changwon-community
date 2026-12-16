-- migration: step05_foundation
-- operator-approval: CONFIRMED 심우진 2026-12-16
-- (운영자 검토 후 'CONFIRMED <승인자> <YYYY-MM-DD>' 로 바꾼다. 그 전에는 db:apply 가 거절한다.)
-- risk-ack: RLS, GRANT, TRUNCATE
-- rollback: 신규 DB 에 한해 수동 롤백 - admin_roles·admin_audit_logs 의 트리거·정책·테이블과 함수 6개(is_admin, is_super_admin, admin_roles_guard, admin_roles_audit, admin_reject_change, set_updated_at)를 삭제하고 기본 권한(default privileges)을 원복한다. 감사 로그는 추가 전용이므로 롤백 전에 반드시 백업한다.
--
-- STEP 05-1: 창부대로 신규 DB 공통 기반.
--  1) public 스키마 기본 권한을 '명시적 GRANT 만 허용'으로 고정(새 객체가 anon/authenticated/service_role 에 자동 노출되지 않게 함)
--  2) 공통 updated_at 트리거 함수
--  3) 관리자 권한 테이블 admin_roles (RLS, 최소 권한, 사용자 세션에서의 변경 차단, 부여·해제 이력 보존)
--  4) 관리자 감사 기록 admin_audit_logs (추가 전용, 회원 FK 없음, 권한 변경과 같은 트랜잭션에서 자동 기록)
--  5) 관리자 여부 확인 함수 is_admin(), is_super_admin()
--
-- 이 파일은 이전 서비스(MIDHIGH)의 SQL·데이터·회원 ID 를 사용하지 않는다. 관리자 계정을 만들지 않는다.
-- 최초 관리자 등록은 STEP 06 이후 운영자가 승인된 절차(서버 키 또는 SQL Editor)로 별도 수행한다.
-- Supabase 관리 스키마(auth, storage, ...)의 객체는 변경하지 않고 auth.users 를 참조(FK)만 한다.
-- 모든 시각은 timestamptz 로 저장하며 화면 표시 시간대(Asia/Seoul)는 앱에서 적용한다.

-- 1) 기본 권한: 이 마이그레이션을 실행하는 역할(postgres)이 이후 public 에 만드는 테이블·시퀀스·함수는
--    anon/authenticated/service_role 에 자동으로 권한이 부여되지 않는다. 적용 범위의 한계:
--    - 대시보드·supabase_admin 등 다른 역할이 만드는 객체에는 적용되지 않는다(그런 객체는 만들지 않는다).
--    - 'in schema public' 범위만 바꾸며 auth·storage 등 Supabase 관리 스키마의 기본 권한과 기존 객체의 권한은 건드리지 않는다.
--      public 에 이미 있는 객체(Supabase 가 만든 것 포함)의 권한도 이 문장으로는 바뀌지 않는다.
--    - 함수의 PUBLIC 기본 EXECUTE 는 스키마 한정 설정으로 회수할 수 없으므로, 모든 함수는 만든 파일에서 명시적으로 revoke/grant 한다.
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges in schema public revoke execute on functions from anon, authenticated, service_role;

-- 2) 공통 updated_at 트리거 함수(트리거로만 쓰이므로 직접 호출 권한을 주지 않는다).
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated, service_role;

-- 2-1) 추가 전용 테이블용 거부 트리거 함수(수정·삭제·비우기 시도를 모두 거부한다). 직접 호출 권한은 없다.
create function public.admin_reject_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% 는 추가 전용이므로 수정·삭제·비우기를 할 수 없습니다.', tg_table_name using errcode = '42501';
end;
$$;

revoke all on function public.admin_reject_change() from public, anon, authenticated, service_role;

-- 3) 관리자 권한 테이블.
--    행 1개 = 권한 부여 1건. 해제는 행 삭제가 아니라 revoked_at 기록으로 남기고, 다시 부여하거나 역할을 바꿀 때는 새 행을 만든다.
--    같은 회원의 유효한(해제되지 않은) 행은 최대 1개다. 회원 탈퇴(auth.users 삭제) 시 그 회원의 행은 함께 삭제된다.
--    영구 감사 이력은 운영 감사 로그(STEP 40 이후, 회원 FK 없이 보관)가 담당한다.
create table public.admin_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'admin',
  granted_by uuid references auth.users (id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  note text,
  constraint admin_roles_role_check check (role in ('admin', 'super_admin')),
  constraint admin_roles_no_self_grant check (granted_by is null or granted_by <> user_id),
  constraint admin_roles_revoked_after_granted check (revoked_at is null or revoked_at >= granted_at),
  constraint admin_roles_revoked_by_needs_revoked_at check (revoked_by is null or revoked_at is not null),
  constraint admin_roles_note_length check (note is null or char_length(note) <= 200)
);

comment on table public.admin_roles is '관리자 권한 부여·해제 기록. 로그인 사용자 세션에서는 변경할 수 없고, 운영자 승인 절차(서버 키·SQL Editor)로만 등록한다.';
comment on column public.admin_roles.role is 'admin: 일반 관리자, super_admin: 최고 관리자(관리자 임명·해제 등 최상위 작업용).';

create unique index admin_roles_one_active_per_user_idx on public.admin_roles (user_id) where revoked_at is null;
create index admin_roles_user_history_idx on public.admin_roles (user_id, granted_at desc);
create index admin_roles_active_role_idx on public.admin_roles (role) where revoked_at is null;
create index admin_roles_granted_by_idx on public.admin_roles (granted_by);
create index admin_roles_revoked_by_idx on public.admin_roles (revoked_by);

alter table public.admin_roles enable row level security;

-- 테이블 권한: 기본 전부 회수 후 필요한 것만 부여한다.
revoke all on table public.admin_roles from public, anon, authenticated, service_role;
-- 로그인한 회원은 자기 행의 일부 열만 읽는다(누가 부여했는지·메모는 숨김). 쓰기 권한은 주지 않는다.
grant select (user_id, role, granted_at, revoked_at) on public.admin_roles to authenticated;
-- 신뢰된 서버(service_role)는 열 단위로만 쓴다: 등록은 대상·역할·부여자·메모, 해제는 해제 시각·해제자·메모. 삭제와 그 밖의 열 변경은 불가.
grant select on public.admin_roles to service_role;
grant insert (user_id, role, granted_by, note) on public.admin_roles to service_role;
grant update (revoked_at, revoked_by, note) on public.admin_roles to service_role;

-- 읽기 정책: 자기 자신의 유효한 권한 행만. 쓰기 정책은 만들지 않으므로 사용자 세션의 INSERT/UPDATE/DELETE 는 모두 거부된다.
create policy admin_roles_select_own
  on public.admin_roles
  for select
  to authenticated
  using (user_id = (select auth.uid()) and revoked_at is null);

-- 4) 관리자 감사 기록. 추가 전용(append-only)이며 회원 FK 를 두지 않는다.
--    target_user_id·actor_user_id 에 auth.users 참조(FK)를 걸지 않으므로 회원 탈퇴(삭제)로 기록이 사라지거나 바뀌지 않는다.
--    저장하는 것은 uuid·역할·상태·시각·짧은 사유(admin_roles.note, 200자 이하)뿐이다. 이메일·전화번호·이름·키는 저장하지 않는다.
--    사유(note)에는 개인정보를 적지 않는다. uuid 도 개인정보가 될 수 있으므로 보존기간·가명처리 기준은 STEP 46 에서 확정한다.
--    기록은 아래 admin_roles_audit() 트리거가 권한 변경과 같은 트랜잭션에서 만든다(기록 실패 시 권한 변경도 취소).
--    조회 화면은 STEP 40 에서 만든다.
create table public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  occurred_at timestamptz not null default clock_timestamp(),
  target_user_id uuid not null,
  actor_user_id uuid,
  actor_kind text not null,
  action text not null,
  admin_role_id uuid,
  old_role text,
  new_role text,
  old_status text not null,
  new_status text not null,
  reason text,
  constraint admin_audit_logs_seq_key unique (seq),
  constraint admin_audit_logs_action_check check (action in (
    'grant_first', 'grant_additional', 'revoke', 'role_change', 'note_change', 'record_delete', 'member_withdrawal'
  )),
  -- admin_member: 부여·해제를 지시한 유효한 최고 관리자 uuid 가 기록됨 / system: 회원 탈퇴 연쇄 처리 / unspecified: 수행 주체를 알 수 없음(uuid 를 만들어 넣지 않음)
  constraint admin_audit_logs_actor_kind_check check (actor_kind in ('admin_member', 'system', 'unspecified')),
  constraint admin_audit_logs_actor_consistency check ((actor_kind = 'admin_member') = (actor_user_id is not null)),
  constraint admin_audit_logs_old_role_check check (old_role is null or old_role in ('admin', 'super_admin')),
  constraint admin_audit_logs_new_role_check check (new_role is null or new_role in ('admin', 'super_admin')),
  constraint admin_audit_logs_old_status_check check (old_status in ('none', 'active', 'revoked')),
  constraint admin_audit_logs_new_status_check check (new_status in ('none', 'active', 'revoked')),
  constraint admin_audit_logs_reason_length check (reason is null or char_length(reason) <= 200)
);

comment on table public.admin_audit_logs is '관리자 권한 변경 감사 기록(추가 전용). 회원 FK 없음. 앱·서버 키로는 추가·수정·삭제할 수 없고 admin_roles 변경 트리거만 기록한다.';
comment on column public.admin_audit_logs.actor_user_id is '부여·해제를 지시한 최고 관리자 uuid. 알 수 없으면 NULL(임의 값 금지).';

create index admin_audit_logs_target_idx on public.admin_audit_logs (target_user_id, occurred_at desc);
create index admin_audit_logs_occurred_idx on public.admin_audit_logs (occurred_at desc);
create index admin_audit_logs_actor_idx on public.admin_audit_logs (actor_user_id) where actor_user_id is not null;

alter table public.admin_audit_logs enable row level security;

-- 정책을 만들지 않으므로 RLS 를 적용받는 역할은 아무 행도 읽거나 쓸 수 없다. 권한도 전부 회수한다.
-- 서버 키(service_role)에는 조회만 부여한다. 추가·수정·삭제 권한은 없다.
revoke all on table public.admin_audit_logs from public, anon, authenticated, service_role;
grant select on public.admin_audit_logs to service_role;

-- 소유자(마이그레이션 실행 역할)의 수정·삭제·비우기도 거부한다. 보존기간 만료 삭제는 STEP 46 에서 승인된 절차로 별도 설계한다.
create trigger admin_audit_logs_reject_row_change
  before update or delete on public.admin_audit_logs
  for each row
  execute function public.admin_reject_change();

create trigger admin_audit_logs_reject_clear
  before truncate on public.admin_audit_logs
  for each statement
  execute function public.admin_reject_change();

-- admin_roles 를 통째로 비우는 것도 막는다(감사 기록을 남기지 못하는 경로).
create trigger admin_roles_reject_clear
  before truncate on public.admin_roles
  for each statement
  execute function public.admin_reject_change();

-- 5) admin_roles 변경 방어선: 이후 정책·함수 실수로 쓰기 경로가 열려도 로그인 사용자 세션(auth.uid() 존재)에서는 변경할 수 없다.
-- service_role 키·SQL Editor 세션은 auth.uid() 가 비어 있어 통과한다.
-- FK 정리 예외: 회원 삭제 때 FK(on delete set null)가 부여자·해제자 열을 비우는 UPDATE 와 FK(on delete cascade)의 행 삭제는 세션과 무관하게 허용한다
--   (로그인 세션이 호출한 탈퇴 처리가 이 트리거 때문에 실패하지 않도록 함). 악용을 막기 위해 '그 회원이 auth.users 에서 이미 사라진 경우'에만 인정한다.
--   살아 있는 회원을 가리키는 값을 NULL 로 바꾸거나 다른 열을 함께 바꾸는 UPDATE 는 예외가 아니다.
-- 그 밖에는 기록을 고칠 수 없다: 해제된 행은 고정, 대상·역할·부여 시각·부여자 변경 불가, 해제는 한 번만.
-- 부여자·해제자(granted_by/revoked_by)를 적는다면 반드시 유효한 최고 관리자여야 한다(NULL = 수행 주체 미상, 임의 uuid 불가).
-- SECURITY DEFINER 사용 사유: 서버 키(service_role)에는 auth.users 읽기 권한을 주지 않으므로, '회원이 사라졌는지' 확인을 소유자 권한으로 한다.
--   읽기만 하고 값을 바꾸지 않으며 search_path 를 비우고 직접 호출 권한은 아무에게도 주지 않는다.
create function public.admin_roles_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reference_cleanup_only boolean;
begin
  if tg_op = 'DELETE' then
    if (select auth.uid()) is not null
      and exists (select 1 from auth.users u where u.id = old.user_id) then
      raise exception 'admin_roles 는 로그인 사용자 세션에서 변경할 수 없습니다.' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if (select auth.uid()) is not null then
      raise exception 'admin_roles 는 로그인 사용자 세션에서 변경할 수 없습니다.' using errcode = '42501';
    end if;
    if new.revoked_at is not null or new.revoked_by is not null then
      raise exception '새 관리자 권한은 유효한 상태로만 등록할 수 있습니다.' using errcode = '23514';
    end if;
    if new.granted_by is not null and not exists (
      select 1 from public.admin_roles r
      where r.user_id = new.granted_by and r.role = 'super_admin' and r.revoked_at is null
    ) then
      raise exception '부여자는 유효한 최고 관리자여야 합니다(수행 주체를 알 수 없으면 NULL).' using errcode = '23514';
    end if;
    return new;
  end if;

  v_reference_cleanup_only :=
    new.id = old.id
    and new.user_id = old.user_id
    and new.role = old.role
    and new.granted_at = old.granted_at
    and new.revoked_at is not distinct from old.revoked_at
    and new.note is not distinct from old.note
    and (
      new.granted_by is not distinct from old.granted_by
      or (new.granted_by is null and not exists (select 1 from auth.users u where u.id = old.granted_by))
    )
    and (
      new.revoked_by is not distinct from old.revoked_by
      or (new.revoked_by is null and not exists (select 1 from auth.users u where u.id = old.revoked_by))
    );
  if v_reference_cleanup_only then
    return new;
  end if;

  if (select auth.uid()) is not null then
    raise exception 'admin_roles 는 로그인 사용자 세션에서 변경할 수 없습니다.' using errcode = '42501';
  end if;
  if old.revoked_at is not null then
    raise exception '해제된 관리자 권한 기록은 변경할 수 없습니다.' using errcode = '23514';
  end if;
  if new.id <> old.id
    or new.user_id <> old.user_id
    or new.role <> old.role
    or new.granted_at <> old.granted_at
    or new.granted_by is distinct from old.granted_by then
    raise exception 'admin_roles 의 대상 회원·역할·부여 시각·부여자는 변경할 수 없습니다. 역할을 바꾸려면 해제 후 새로 부여하세요.' using errcode = '23514';
  end if;
  if new.revoked_by is not null and new.revoked_by is distinct from old.revoked_by and not exists (
    select 1 from public.admin_roles r
    where r.user_id = new.revoked_by and r.role = 'super_admin' and r.revoked_at is null
  ) then
    raise exception '해제자는 유효한 최고 관리자여야 합니다(수행 주체를 알 수 없으면 NULL).' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.admin_roles_guard() from public, anon, authenticated, service_role;

create trigger admin_roles_guard
  before insert or update or delete on public.admin_roles
  for each row
  execute function public.admin_roles_guard();

-- 6) 감사 기록 자동 생성. 위 guard 와 함께 이 파일의 SECURITY DEFINER 함수는 이 둘뿐이다(is_admin 등 조회 함수는 쓰지 않는다).
--    사용자·서버 키에는 audit 테이블 쓰기 권한이 없으므로, 트리거가 소유자 권한으로만 추가하도록 최소 범위로 사용한다.
--    search_path 를 비우고 모든 객체를 스키마 한정으로 쓰며, 직접 호출 권한은 아무에게도 주지 않는다(트리거 실행에는 EXECUTE 가 필요 없다).
--    AFTER 트리거이므로 권한 변경과 같은 트랜잭션에서 실행되고, 기록에 실패하면 권한 변경도 함께 취소된다.
--    수행 주체: 부여=granted_by, 해제=revoked_by(둘 다 최고 관리자 검증을 통과한 값). 값이 없으면 NULL·'unspecified' 로 남기고 uuid 를 만들지 않는다.
--    역할 변경은 '기존 권한 해제(revoke)'와 '새 권한 부여(role_change)' 두 건으로 남는다. 부여 시각이 직전 해제 시각과 같고 역할이 다르면 role_change 로 분류한다.
create function public.admin_roles_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
  v_actor uuid;
  v_kind text;
  v_old_role text;
  v_new_role text;
  v_old_status text;
  v_new_status text;
  v_target uuid;
  v_row uuid;
  v_reason text;
  v_prev_role text;
  v_prev_revoked_at timestamptz;
begin
  if tg_op = 'INSERT' then
    select r.role, r.revoked_at into v_prev_role, v_prev_revoked_at
    from public.admin_roles r
    where r.user_id = new.user_id and r.id <> new.id
    order by r.granted_at desc, r.id desc
    limit 1;

    if not found then
      v_action := 'grant_first';
      v_old_status := 'none';
    elsif v_prev_revoked_at = new.granted_at and v_prev_role <> new.role then
      v_action := 'role_change';
      v_old_role := v_prev_role;
      v_old_status := 'active';
    else
      v_action := 'grant_additional';
      v_old_role := v_prev_role;
      v_old_status := 'revoked';
    end if;
    v_new_role := new.role;
    v_new_status := 'active';
    v_actor := new.granted_by;
    v_target := new.user_id;
    v_row := new.id;
    v_reason := new.note;
  elsif tg_op = 'UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null then
      v_action := 'revoke';
      v_old_status := 'active';
      v_new_status := 'revoked';
      v_actor := new.revoked_by;
      v_reason := new.note;
    elsif new.revoked_at is not distinct from old.revoked_at and new.note is distinct from old.note then
      v_action := 'note_change';
      v_old_status := case when old.revoked_at is null then 'active' else 'revoked' end;
      v_new_status := v_old_status;
    else
      return null;
    end if;
    v_old_role := old.role;
    v_new_role := new.role;
    v_target := new.user_id;
    v_row := new.id;
  else
    v_old_role := old.role;
    v_old_status := case when old.revoked_at is null then 'active' else 'revoked' end;
    v_new_status := 'none';
    v_target := old.user_id;
    v_row := old.id;
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
      v_action := 'member_withdrawal';
      v_kind := 'system';
    else
      v_action := 'record_delete';
    end if;
  end if;

  v_kind := coalesce(v_kind, case when v_actor is not null then 'admin_member' else 'unspecified' end);

  insert into public.admin_audit_logs (
    target_user_id, actor_user_id, actor_kind, action, admin_role_id,
    old_role, new_role, old_status, new_status, reason
  ) values (
    v_target, v_actor, v_kind, v_action, v_row,
    v_old_role, v_new_role, v_old_status, v_new_status, v_reason
  );
  return null;
end;
$$;

revoke all on function public.admin_roles_audit() from public, anon, authenticated, service_role;

create trigger admin_roles_audit
  after insert or update or delete on public.admin_roles
  for each row
  execute function public.admin_roles_audit();

-- 7) 관리자 여부 확인 함수. SECURITY DEFINER 를 쓰지 않는다.
--    호출자 권한(RLS)으로 자기 행만 읽으므로 다른 회원의 권한은 조회할 수 없다.
--    비회원(anon)에는 실행 권한을 주지 않는다. 관리자 판단이 필요한 정책은 'to authenticated' 로 작성한다.
--    is_admin(): 일반 관리자와 최고 관리자 모두 true. is_super_admin(): 최고 관리자만 true.
create function public.is_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.admin_roles r
    where r.user_id = (select auth.uid())
      and r.revoked_at is null
  );
$$;

create function public.is_super_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.admin_roles r
    where r.user_id = (select auth.uid())
      and r.role = 'super_admin'
      and r.revoked_at is null
  );
$$;

revoke all on function public.is_admin() from public, anon, authenticated, service_role;
revoke all on function public.is_super_admin() from public, anon, authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_super_admin() to authenticated, service_role;
