// 로컬 Supabase 스택 대상 e2e 검증: 실제 PostgREST(역할 전환)·GoTrue(JWT 세션·회원 삭제) 경로로 관리자 권한/감사 기록을 확인한다.
// 실행: npm run db:test:e2e   (사전 조건: 로컬 스택 실행 중, 앱 테이블이 비어 있음)
// 안전장치
//  - 대상은 127.0.0.1/localhost 의 로컬 API 로 고정한다. .env* 파일은 읽지 않는다(키는 `supabase status` 에서만 얻고 출력하지 않는다).
//  - 시작 시 auth.users·admin_roles·admin_audit_logs 가 모두 비어 있지 않으면 중단한다(기존 데이터를 건드리지 않음).
//  - 가상 회원(example.invalid)만 만들고, 끝나면 만든 회원과 그 감사 기록만 정리한다.
import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8'))?.[1];
if (projectId !== 'changwon-community') {
  console.error('BLOCKED: project_id 가 changwon-community 가 아닙니다.');
  process.exit(2);
}
const dbContainer = `supabase_db_${projectId}`;

function sh(command) {
  return execSync(command, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function psql(sql) {
  return execFileSync('docker', ['exec', dbContainer, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-A', '-t', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

let network;
try {
  network = execFileSync('docker', ['inspect', dbContainer, '--format', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/)[0];
} catch {
  console.error(`BLOCKED: 로컬 DB 컨테이너(${dbContainer})가 없습니다.`);
  process.exit(2);
}

const status = {};
for (const line of sh(`npx supabase status -o env --network-id ${network}`).split(/\r?\n/)) {
  const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
  if (match) status[match[1]] = match[2];
}
const apiUrl = new URL(status.API_URL ?? '');
if (!['127.0.0.1', 'localhost'].includes(apiUrl.hostname)) {
  console.error('BLOCKED: 로컬 API 주소가 아닙니다. 실행하지 않습니다.');
  process.exit(2);
}
const anonKey = status.ANON_KEY;
const serviceKey = status.SERVICE_ROLE_KEY;
if (!anonKey || !serviceKey) {
  console.error('BLOCKED: 로컬 키를 확인할 수 없습니다.');
  process.exit(2);
}
const base = apiUrl.origin;

const preState = psql('select (select count(*) from auth.users) || \'/\' || (select count(*) from public.admin_roles) || \'/\' || (select count(*) from public.admin_audit_logs) || \'/\' || (select count(*) from public.profiles)');
if (preState !== '0/0/0/0') {
  console.error(`BLOCKED: 로컬 DB 에 기존 데이터가 있습니다(users/roles/audit/profiles=${preState}). 기존 데이터를 건드리지 않기 위해 중단합니다.`);
  process.exit(2);
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` -- ${detail}`}`);
}

async function call(method, path, { key = anonKey, token, body, prefer } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token ?? key}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

const created = [];
const password = randomBytes(24).toString('base64url');

async function createUser(label) {
  const email = `e2e-${label}-${randomBytes(4).toString('hex')}@example.invalid`;
  const res = await call('POST', '/auth/v1/admin/users', { key: serviceKey, body: { email, password, email_confirm: true } });
  if (res.status !== 200 || !res.json?.id) throw new Error(`가상 회원 생성 실패(${label}): HTTP ${res.status}`);
  created.push(res.json.id);
  return { id: res.json.id, email };
}

async function signIn(user) {
  const res = await call('POST', '/auth/v1/token?grant_type=password', { body: { email: user.email, password } });
  if (res.status !== 200 || !res.json?.access_token) throw new Error(`로그인 실패: HTTP ${res.status}`);
  return res.json.access_token;
}

const denied = (res) => [401, 403].includes(res.status) && res.json?.code === '42501';
// 트리거 함수는 PostgREST 스키마 캐시에 노출되지 않아 404(PGRST202)가 정상이다. EXECUTE 권한 자체는 pgTAP(000)에서 검증한다.
const unreachable = (res) => denied(res) || (res.status === 404 && res.json?.code === 'PGRST202');

try {
  const superUser = await createUser('super');
  const member = await createUser('member');
  const target = await createUser('target');
  const superToken = await signIn(superUser);
  const memberToken = await signIn(member);
  check('가상 회원 3명 생성·로그인(실제 GoTrue JWT)', true);

  // 서버 키(service_role) 세션: auth.uid() 가 NULL 이어야 가드를 통과해 등록된다.
  let res = await call('POST', '/rest/v1/admin_roles', { key: serviceKey, body: { user_id: superUser.id, role: 'super_admin' }, prefer: 'return=minimal' });
  check('service_role 키로 최초 최고 관리자 등록(부여자 NULL)', res.status === 201, `HTTP ${res.status} ${res.text.slice(0, 120)}`);
  res = await call('POST', '/rest/v1/admin_roles', { key: serviceKey, body: { user_id: target.id, role: 'admin', granted_by: superUser.id }, prefer: 'return=minimal' });
  check('service_role 키로 일반 관리자 등록(유효 최고 관리자가 부여자)', res.status === 201, `HTTP ${res.status} ${res.text.slice(0, 120)}`);
  res = await call('POST', '/rest/v1/rpc/is_admin', { key: serviceKey, body: {} });
  check('service_role 요청의 is_admin() 은 false(회원 아님)', res.status === 200 && res.json === false, `HTTP ${res.status}`);

  // 일반 회원(실제 JWT)
  res = await call('POST', '/rest/v1/admin_roles', { token: memberToken, body: { user_id: member.id, role: 'super_admin' } });
  check('일반 회원 JWT: 자기 자신에게 관리자 권한 부여 차단', denied(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('POST', '/rest/v1/admin_roles', { token: memberToken, body: { user_id: member.id, role: 'admin', granted_by: superUser.id } });
  check('일반 회원 JWT: 부여자를 위조한 등록 차단', denied(res), `HTTP ${res.status}`);
  res = await call('PATCH', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { token: memberToken, body: { role: 'super_admin' } });
  check('일반 회원 JWT: 다른 관리자 역할 변경 차단', denied(res), `HTTP ${res.status}`);
  res = await call('DELETE', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { token: memberToken });
  check('일반 회원 JWT: 관리자 기록 삭제 차단', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/admin_roles?select=user_id,role', { token: memberToken });
  check('일반 회원 JWT: 다른 회원의 관리자 정보가 보이지 않는다(RLS)', res.status === 200 && Array.isArray(res.json) && res.json.length === 0, `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('GET', '/rest/v1/admin_roles?select=granted_by', { token: memberToken });
  check('일반 회원 JWT: granted_by 열 조회 차단', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/admin_audit_logs?select=id', { token: memberToken });
  check('일반 회원 JWT: 감사 기록 조회 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/is_admin', { token: memberToken, body: {} });
  check('일반 회원 JWT: is_admin() = false', res.status === 200 && res.json === false, `HTTP ${res.status}`);

  // 최고 관리자(실제 JWT)도 앱 세션으로는 쓸 수 없다.
  res = await call('POST', '/rest/v1/rpc/is_super_admin', { token: superToken, body: {} });
  check('최고 관리자 JWT: is_super_admin() = true', res.status === 200 && res.json === true, `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/admin_roles', { token: superToken, body: { user_id: member.id, role: 'admin', granted_by: superUser.id } });
  check('최고 관리자 JWT 로도 앱 세션에서 직접 부여 불가(서버 절차만)', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/admin_roles?select=user_id', { token: superToken });
  check('최고 관리자 JWT: 앱 세션에서는 본인 행만 보인다', res.status === 200 && res.json?.length === 1 && res.json[0].user_id === superUser.id, `HTTP ${res.status}`);

  // 비회원(anon 키)
  res = await call('GET', '/rest/v1/admin_roles?select=user_id');
  check('비회원(anon): admin_roles 조회 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/is_admin', { body: {} });
  check('비회원(anon): is_admin() 호출 차단', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/admin_audit_logs?select=id');
  check('비회원(anon): 감사 기록 조회 차단', denied(res), `HTTP ${res.status}`);

  // 서버 키로도 해제 기록 변조·삭제·감사 기록 변조는 불가
  res = await call('PATCH', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { key: serviceKey, body: { revoked_at: new Date().toISOString(), revoked_by: member.id } });
  check('service_role: 일반 회원을 해제자로 기록할 수 없다', res.status === 400 && res.json?.code === '23514', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { key: serviceKey, body: { revoked_at: new Date().toISOString(), revoked_by: superUser.id } });
  check('service_role: 유효한 최고 관리자를 해제자로 권한 해제', res.status === 204, `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { key: serviceKey, body: { revoked_at: null } });
  check('service_role: 해제된 권한 재활성화 차단', res.status === 400 && res.json?.code === '23514', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('DELETE', `/rest/v1/admin_roles?user_id=eq.${target.id}`, { key: serviceKey });
  check('service_role: 관리자 기록 삭제 차단', denied(res), `HTTP ${res.status}`);
  res = await call('DELETE', '/rest/v1/admin_audit_logs?seq=gt.0', { key: serviceKey });
  check('service_role: 감사 기록 삭제 차단', denied(res), `HTTP ${res.status}`);
  res = await call('PATCH', '/rest/v1/admin_audit_logs?seq=gt.0', { key: serviceKey, body: { reason: 'x' } });
  check('service_role: 감사 기록 수정 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/admin_audit_logs', { key: serviceKey, body: { target_user_id: member.id, actor_kind: 'system', action: 'revoke', old_status: 'active', new_status: 'revoked' } });
  check('service_role: 감사 기록 임의 추가 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/admin_roles_audit', { key: serviceKey, body: {} });
  check('service_role: SECURITY DEFINER 함수 admin_roles_audit() API 직접 호출 불가', unreachable(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('POST', '/rest/v1/rpc/admin_roles_guard', { token: memberToken, body: {} });
  check('일반 회원 JWT: SECURITY DEFINER 함수 admin_roles_guard() API 직접 호출 불가', unreachable(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);

  res = await call('GET', '/rest/v1/admin_audit_logs?select=action,actor_kind,target_user_id&order=seq', { key: serviceKey });
  const actions = Array.isArray(res.json) ? res.json.map((row) => row.action).join(',') : '';
  check('service_role: 감사 기록 조회 및 자동 생성 확인(grant_first,grant_first,revoke)', res.status === 200 && actions === 'grant_first,grant_first,revoke', `HTTP ${res.status} actions=${actions}`);

  // 실제 GoTrue 회원 삭제(탈퇴 연쇄): 대상은 해제됐으므로 새로 유효 권한을 하나 더 만들어 삭제한다.
  const leaver = await createUser('leaver');
  res = await call('POST', '/rest/v1/admin_roles', { key: serviceKey, body: { user_id: leaver.id, role: 'admin', granted_by: superUser.id }, prefer: 'return=minimal' });
  check('탈퇴 시험용 관리자 등록', res.status === 201, `HTTP ${res.status}`);
  res = await call('DELETE', `/auth/v1/admin/users/${leaver.id}`, { key: serviceKey });
  check('GoTrue 회원 삭제(관리자 권한 보유 회원) 성공: FK 연쇄와 트리거 충돌 없음', res.status === 200, `HTTP ${res.status} ${res.text.slice(0, 120)}`);
  res = await call('GET', `/rest/v1/admin_roles?user_id=eq.${leaver.id}&select=id`, { key: serviceKey });
  check('탈퇴한 회원의 admin_roles 행이 삭제됨', res.status === 200 && res.json?.length === 0, `HTTP ${res.status}`);
  res = await call('GET', `/rest/v1/admin_audit_logs?target_user_id=eq.${leaver.id}&select=action,actor_kind,actor_user_id&order=seq`, { key: serviceKey });
  const trail = Array.isArray(res.json) ? res.json.map((row) => `${row.action}/${row.actor_kind}`).join(',') : '';
  check('탈퇴 후 감사 기록 보존 + member_withdrawal/system 기록', trail === 'grant_first/admin_member,member_withdrawal/system', `trail=${trail}`);
  check('탈퇴 기록의 수행 주체 uuid 는 NULL', Array.isArray(res.json) && res.json.at(-1)?.actor_user_id === null);

  // 부여자(최고 관리자) 탈퇴: 피부여자(남은 유효 권한) 가 없으므로 해제된 행의 revoked_by 정리를 확인한다.
  res = await call('DELETE', `/auth/v1/admin/users/${superUser.id}`, { key: serviceKey });
  check('GoTrue 회원 삭제(부여자·해제자였던 최고 관리자) 성공', res.status === 200, `HTTP ${res.status} ${res.text.slice(0, 120)}`);
  res = await call('GET', `/rest/v1/admin_roles?user_id=eq.${target.id}&select=granted_by,revoked_by,revoked_at`, { key: serviceKey });
  const row = Array.isArray(res.json) ? res.json[0] : null;
  check('해제된 행 유지 + granted_by/revoked_by 만 NULL 로 정리', Boolean(row) && row.granted_by === null && row.revoked_by === null && row.revoked_at !== null, JSON.stringify(row));

  // STEP 06: 회원 프로필 — 실제 로컬 JWT 로 PostgREST 경로를 검증한다.
  const alice = await createUser('alice');
  const bob = await createUser('bob');
  const aliceToken = await signIn(alice);
  const bobToken = await signIn(bob);
  res = await call('GET', '/rest/v1/profiles?select=id');
  check('프로필: 비회원(anon 키) 조회 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/ensure_my_profile', { body: {} });
  check('프로필: 비회원 ensure_my_profile 호출 차단', unreachable(res) || res.status === 401, `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/ensure_my_profile', { token: aliceToken, body: {} });
  check('프로필: 회원 ensure_my_profile 로 행 생성(닉네임 NULL·active)', res.status === 200 && res.json?.id === alice.id && res.json?.nickname === null && res.json?.status === 'active', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('POST', '/rest/v1/rpc/ensure_my_profile', { token: aliceToken, body: {} });
  check('프로필: ensure_my_profile 반복 호출은 멱등', res.status === 200 && res.json?.id === alice.id);
  res = await call('POST', '/rest/v1/rpc/ensure_my_profile', { token: bobToken, body: {} });
  check('프로필: 두 번째 회원 프로필 생성', res.status === 200 && res.json?.id === bob.id);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}&select=id,nickname`, { token: aliceToken, body: { nickname: '앨리스_창원' }, prefer: 'return=representation' });
  check('프로필: 본인 닉네임 최초 설정 성공', res.status === 200 && res.json?.[0]?.nickname === '앨리스_창원', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${bob.id}`, { token: bobToken, body: { nickname: '앨리스_창원' } });
  check('프로필: 중복 닉네임 거부(23505/409)', res.status === 409 && res.json?.code === '23505', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${bob.id}`, { token: bobToken, body: { nickname: 'admin_bob' } });
  check('프로필: 예약어 닉네임 거부(23514)', res.json?.code === '23514', `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}`, { token: aliceToken, body: { nickname: '다른이름' } });
  check('프로필: 설정된 닉네임 임의 변경 차단(42501)', denied(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}`, { token: aliceToken, body: { nickname_changed_at: null } });
  check('프로필: 닉네임 변경 시각 자기 초기화 차단', denied(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('GET', '/rest/v1/profiles?select=nickname_set_at', { token: bobToken });
  check('프로필: 닉네임 시각 열은 직접 조회 불가', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id,next_nickname_change_at', { token: aliceToken });
  check('프로필: 다음 닉네임 변경 가능일 뷰는 본인 행만 반환', res.status === 200 && res.json?.length === 1 && res.json[0].id === alice.id && Boolean(res.json[0].next_nickname_change_at), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id', { token: bobToken });
  check('프로필: 닉네임 미설정 회원은 뷰 행이 없다', res.status === 200 && res.json?.length === 0, `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id');
  check('프로필: 비회원은 닉네임 시각 뷰 조회 차단', denied(res), `HTTP ${res.status}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${bob.id}&select=id`, { token: bobToken, body: { nickname: '밥_창원' }, prefer: 'return=representation' });
  check('프로필: 두 번째 회원 닉네임 설정(뷰 격리 검증용)', res.status === 200 && res.json?.[0]?.id === bob.id, `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id,nickname_set_at,nickname_changed_at,next_nickname_change_at', { token: bobToken });
  check('뷰: 닉네임을 설정한 두 회원이 있어도 각자 본인 행 1건만 반환', res.status === 200 && res.json?.length === 1 && res.json[0].id === bob.id, `HTTP ${res.status} ${res.text.slice(0, 80)}`);
  const days = res.json?.[0] ? (Date.parse(res.json[0].next_nickname_change_at) - Date.now()) / 86_400_000 : NaN;
  check('뷰: 다음 변경 가능일이 최초 설정 후 약 60일(59.9~60.1일 뒤)', days > 59.9 && days < 60.1 && res.json[0].nickname_changed_at === null, `days=${days}`);
  res = await call('GET', `/rest/v1/my_profile_nickname_state?select=id&id=eq.${alice.id}`, { token: bobToken });
  check('뷰: 다른 회원 ID 로 필터해도 타 회원 행은 반환되지 않는다', res.status === 200 && res.json?.length === 0, `HTTP ${res.status} ${res.text.slice(0, 80)}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id&or=(id.eq.' + alice.id + ',id.neq.' + alice.id + ')', { token: bobToken });
  check('뷰: OR 조건으로 필터를 우회해도 본인 행만 반환', res.status === 200 && res.json?.length === 1 && res.json[0].id === bob.id, `HTTP ${res.status} ${res.text.slice(0, 80)}`);
  res = await call('GET', '/rest/v1/profiles?select=nickname_set_at,nickname_changed_at', { token: bobToken });
  check('원본 시각 열: 본인 행이어도 profiles 에서 직접 조회 불가', denied(res), `HTTP ${res.status}`);
  res = await call('GET', `/rest/v1/profiles?select=*&id=eq.${bob.id}`, { token: bobToken });
  check('원본 시각 열: select=* 로도 노출되지 않는다(열 권한 오류)', denied(res), `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/my_profile_nickname_state?select=id', { key: serviceKey });
  check('뷰: service_role 키로도 조회 차단(회원 세션 없음)', denied(res), `HTTP ${res.status}`);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    res = await call(method, '/rest/v1/my_profile_nickname_state' + (method === 'POST' ? '' : `?id=eq.${bob.id}`), { token: bobToken, body: method === 'DELETE' ? undefined : { id: bob.id } });
    check(`뷰: 회원의 ${method} 쓰기 시도 차단`, res.status >= 400 && res.status < 500, `HTTP ${res.status}`);
  }
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}`, { token: aliceToken, body: { status: 'suspended' } });
  check('프로필: 계정 상태 자기 변경 차단', denied(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}`, { token: aliceToken, body: { created_at: '2000-01-01T00:00:00Z' } });
  check('프로필: 가입 시각 자기 변경 차단', denied(res), `HTTP ${res.status} ${res.text.slice(0, 100)}`);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}&select=id`, { token: bobToken, body: { avatar_path: `${alice.id}/x.png` }, prefer: 'return=representation' });
  check('프로필: 다른 회원의 프로필 수정 불가(영향 행 0)', res.status === 200 && Array.isArray(res.json) && res.json.length === 0, `HTTP ${res.status}`);
  res = await call('GET', '/rest/v1/profiles?select=id,nickname', { token: bobToken });
  check('프로필: 닉네임 미설정 타 회원은 목록에 노출되지 않고 설정된 회원만 보인다', res.status === 200 && res.json?.some((p) => p.id === alice.id) && res.json?.every((p) => p.nickname !== null || p.id === bob.id), res.text.slice(0, 120));
  res = await call('GET', '/rest/v1/profiles?select=email', { token: bobToken });
  check('프로필: email 열이 존재하지 않는다', res.status >= 400 && res.status < 500, `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/profiles', { token: bobToken, body: { id: alice.id } });
  check('프로필: 타 회원 ID 로 행 삽입 차단', res.status >= 400 && res.status < 500, `HTTP ${res.status}`);
  res = await call('DELETE', `/rest/v1/profiles?id=eq.${alice.id}`, { token: aliceToken });
  check('프로필: 본인 행도 직접 삭제 차단', denied(res), `HTTP ${res.status}`);
  res = await call('POST', '/rest/v1/rpc/is_admin', { token: aliceToken, body: {} });
  check('프로필: 일반 회원 is_admin() = false', res.status === 200 && res.json === false);
  res = await call('PATCH', `/rest/v1/profiles?id=eq.${alice.id}`, { key: serviceKey, body: { nickname: 'x1' } });
  check('프로필: service_role 쓰기 차단', denied(res), `HTTP ${res.status}`);
} catch (error) {
  failures += 1;
  console.log(`FAIL  예외: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  // 정리: 만든 가상 회원(GoTrue)과 그 감사 기록만 지운다. 감사 기록은 소유자 권한으로 보호 트리거를 잠시 끄고 해당 uuid 만 삭제한다(트랜잭션).
  for (const id of created) {
    try {
      await call('DELETE', `/auth/v1/admin/users/${id}`, { key: serviceKey });
    } catch {
      // 이미 삭제된 회원이면 무시
    }
  }
  if (created.length > 0) {
    const ids = created.map((id) => `'${id}'`).join(',');
    try {
      psql(
        `begin; alter table public.admin_audit_logs disable trigger admin_audit_logs_reject_row_change; ` +
          `delete from public.admin_audit_logs where target_user_id in (${ids}) or actor_user_id in (${ids}); ` +
          `alter table public.admin_audit_logs enable trigger admin_audit_logs_reject_row_change; commit;`,
      );
    } catch (error) {
      failures += 1;
      console.log(`FAIL  정리 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const post = psql("select (select count(*) from auth.users) || '/' || (select count(*) from public.admin_roles) || '/' || (select count(*) from public.admin_audit_logs) || '/' || (select count(*) from public.profiles)");
  const triggerState = psql("select count(*) from pg_trigger where tgrelid = 'public.admin_audit_logs'::regclass and not tgisinternal and tgenabled <> 'O'");
  check('정리 후 users/roles/audit/profiles 가 0/0/0/0 이다(데이터 잔존 없음)', post === '0/0/0/0', post);
  check('정리 후 감사 기록 보호 트리거가 모두 활성 상태다', triggerState === '0', triggerState);
}

console.log(failures === 0 ? '\n결과: 전체 통과' : `\n결과: 실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
