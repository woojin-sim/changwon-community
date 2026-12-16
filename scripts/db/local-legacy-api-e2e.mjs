// 이전 서비스(교사 전용) API 의 접근 차단을 실제 HTTP 로 검증한다. 로컬 앱(npm run dev:local, 기본 3100)과 로컬 Supabase 스택 대상.
// 실행: npm run db:test:legacy-api   (사전 조건: 로컬 스택·로컬 앱 실행 중, 로컬 DB 의 users/storage.objects 가 비어 있음)
// 안전장치
//  - 앱 주소와 Supabase API 주소가 모두 127.0.0.1/localhost 가 아니면 실행하지 않는다. .env* 파일은 읽지 않으며 키는 출력하지 않는다.
//  - 가상 회원(example.invalid)만 만들고 끝나면 지운다. 요청은 모두 차단되어야 하며, 파일·프로필 변경이 없는지 DB 로 다시 확인한다.
import { execFileSync, execSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8'))?.[1];
if (projectId !== 'changwon-community') {
  console.error('BLOCKED: project_id 가 changwon-community 가 아닙니다.');
  process.exit(2);
}
const dbContainer = `supabase_db_${projectId}`;

const psql = (sql) =>
  execFileSync('docker', ['exec', dbContainer, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-A', '-t', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const network = execFileSync('docker', ['inspect', dbContainer, '--format', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'], { encoding: 'utf8' })
  .trim()
  .split(/\s+/)[0];
const status = {};
for (const line of execSync(`npx supabase status -o env --network-id ${network}`, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split(/\r?\n/)) {
  const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
  if (match) status[match[1]] = match[2];
}
const isLocalHost = (value) => ['127.0.0.1', 'localhost'].includes(new URL(value).hostname);
const apiUrl = new URL(status.API_URL ?? '');
const appUrl = new URL(process.env.LOCAL_APP_URL ?? 'http://127.0.0.1:3100');
if (!isLocalHost(apiUrl.origin) || !isLocalHost(appUrl.origin)) {
  console.error('BLOCKED: 앱 또는 Supabase 주소가 로컬이 아닙니다. 실행하지 않습니다.');
  process.exit(2);
}
const anonKey = status.ANON_KEY;
const serviceKey = status.SERVICE_ROLE_KEY;
if (!anonKey || !serviceKey) {
  console.error('BLOCKED: 로컬 키를 확인할 수 없습니다.');
  process.exit(2);
}

const countState = () => psql("select (select count(*) from auth.users) || '/' || (select count(*) from storage.objects) || '/' || (select count(*) from public.profiles where avatar_path is not null)");
if (!countState().startsWith('0/0/')) {
  console.error('BLOCKED: 로컬 DB 에 기존 회원 또는 Storage 객체가 있습니다. 중단합니다.');
  process.exit(2);
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` -- ${detail}`}`);
}

async function supa(method, path, { key = anonKey, token, body } = {}) {
  const response = await fetch(apiUrl.origin + path, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token ?? key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  try {
    return { status: response.status, json: text ? JSON.parse(text) : null };
  } catch {
    return { status: response.status, json: null };
  }
}

const created = [];
const password = randomBytes(24).toString('base64url');
async function createUser(label) {
  const email = `legacy-${label}-${randomBytes(4).toString('hex')}@example.invalid`;
  const res = await supa('POST', '/auth/v1/admin/users', { key: serviceKey, body: { email, password, email_confirm: true } });
  if (res.status !== 200 || !res.json?.id) throw new Error(`가상 회원 생성 실패(${label}): HTTP ${res.status}`);
  created.push(res.json.id);
  return { id: res.json.id, email };
}
async function signIn(user) {
  const res = await supa('POST', '/auth/v1/token?grant_type=password', { body: { email: user.email, password } });
  if (res.status !== 200 || !res.json?.access_token) throw new Error(`로그인 실패: HTTP ${res.status}`);
  return res.json.access_token;
}

// 4개 라우트의 모든 메서드를 호출하는 요청 목록. 본문은 형식상 유효하게 만들어 본문 검사 이전 단계에서 막히는지가 아니라 접근 자체가 막히는지를 본다.
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const someId = randomUUID();
function multipart(fields) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
  return form;
}
const requests = [
  ['POST /api/comment-images', 'POST', '/api/comment-images', () => ({ body: multipart({ kind: 'public', commentId: someId }) })],
  ['DELETE /api/comment-images(comment)', 'DELETE', '/api/comment-images', () => ({ json: { kind: 'public', commentId: someId } })],
  ['DELETE /api/comment-images(post)', 'DELETE', '/api/comment-images', () => ({ json: { kind: 'public', postId: someId } })],
  ['PATCH /api/comment-images', 'PATCH', '/api/comment-images', () => ({ json: {} })],
  ['POST /api/post-attachments/upload', 'POST', '/api/post-attachments/upload', () => ({ body: multipart({ postId: someId }) })],
  ['GET /api/post-attachments/upload', 'GET', '/api/post-attachments/upload', () => ({})],
  ['POST /api/post-attachments/validate', 'POST', '/api/post-attachments/validate', () => ({ json: { postId: someId, paths: [`${someId}/${someId}/a.png`] } })],
  ['GET /api/post-attachments/validate', 'GET', '/api/post-attachments/validate', () => ({})],
  ['POST /api/profile-avatar', 'POST', '/api/profile-avatar', () => ({ body: multipart({}) })],
  ['DELETE /api/profile-avatar', 'DELETE', '/api/profile-avatar', () => ({})],
  ['GET /api/profile-avatar', 'GET', '/api/profile-avatar', () => ({})],
  ['GET /api/profile-avatar?userId', 'GET', `/api/profile-avatar?userId=${someId}&ids=${someId}`, () => ({})],
];

async function hit(method, path, token, build) {
  const { body, json } = build();
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(appUrl.origin + path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body, redirect: 'manual' });
  const text = await response.text();
  return { status: response.status, text };
}

try {
  const probe = await fetch(appUrl.origin + '/api/profile-avatar', { method: 'GET' }).catch(() => null);
  if (!probe) {
    console.error('BLOCKED: 로컬 앱에 연결할 수 없습니다. npm run dev:local 로 먼저 실행하세요.');
    process.exit(2);
  }

  const member = await createUser('member');
  const admin = await createUser('admin');
  const memberToken = await signIn(member);
  const adminToken = await signIn(admin);
  // 정상 회원 상태(프로필·닉네임 설정 완료)로 만들어, 회원이라는 이유만으로는 열리지 않음을 확인한다.
  await supa('POST', '/rest/v1/rpc/ensure_my_profile', { token: memberToken, body: {} });
  await supa('PATCH', `/rest/v1/profiles?id=eq.${member.id}`, { token: memberToken, body: { nickname: '레거시검증' } });
  const roleRes = await supa('POST', '/rest/v1/admin_roles', { key: serviceKey, body: { user_id: admin.id, role: 'super_admin' } });
  check('사전 준비: 정상 회원(닉네임 설정)·최고 관리자 가상 계정', roleRes.status === 201 || roleRes.status === 200, `HTTP ${roleRes.status}`);

  const actors = [
    ['비회원(토큰 없음)', null],
    ['형식이 틀린 토큰', 'not-a-jwt'],
    ['공개 키(anon)를 토큰으로 사용', anonKey],
    ['정상 로그인 회원', memberToken],
    ['최고 관리자 회원', adminToken],
  ];
  for (const [actor, token] of actors) {
    for (const [label, method, path, build] of requests) {
      const res = await hit(method, path, token, build);
      const blocked = [401, 403].includes(res.status);
      check(`${actor}: ${label} 차단`, blocked, `HTTP ${res.status} ${res.text.slice(0, 80)}`);
    }
  }

  const post = countState();
  check('요청 후 Storage 객체·프로필 이미지 변경 없음', /^2\/0\/0$/.test(post), post);
} catch (error) {
  failures += 1;
  console.log(`FAIL  예외: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  for (const id of created) {
    try {
      await supa('DELETE', `/auth/v1/admin/users/${id}`, { key: serviceKey });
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
  const post = psql("select (select count(*) from auth.users) || '/' || (select count(*) from public.admin_roles) || '/' || (select count(*) from public.admin_audit_logs) || '/' || (select count(*) from public.profiles) || '/' || (select count(*) from storage.objects)");
  const triggerState = psql("select count(*) from pg_trigger where tgrelid = 'public.admin_audit_logs'::regclass and not tgisinternal and tgenabled <> 'O'");
  check('정리 후 users/roles/audit/profiles/storage 가 0/0/0/0/0 이다', post === '0/0/0/0/0', post);
  check('정리 후 감사 기록 보호 트리거가 모두 활성 상태다', triggerState === '0', triggerState);
  console.log(failures === 0 ? '\n전체 통과' : `\n실패 ${failures}건`);
  process.exit(failures === 0 ? 0 : 1);
}
