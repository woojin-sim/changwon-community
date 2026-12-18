// 카카오 로그인(Supabase Auth 의 kakao 공급자) 흐름과 이메일 안전성을 실제 로컬 Auth 에서 검증한다. 가짜 카카오 서버(모의)를 사용하므로 실제 카카오 계정·네트워크는 쓰지 않는다.
// 실행: npm run db:test:kakao
// 사전 조건(로컬 전용, 시험 후 반드시 원복)
//  - supabase/config.toml 의 [auth.external.kakao] 를 enabled = true, url = "http://host.docker.internal:<MOCK_PORT>" 로 임시 변경
//  - 셸 환경변수 SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID / _SECRET 에 더미 값을 넣고 로컬 스택을 다시 시작 (실제 값은 쓰지 않는다)
//  - 로컬 DB 의 회원이 0명
// 안전장치: 로컬 주소가 아니면 실행하지 않는다. .env* 는 읽지 않는다. 키·토큰·인증 코드는 출력하지 않는다. 가상 회원(example.invalid)만 만들고 끝나면 지운다.
import { execFileSync, execSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
const apiUrl = new URL(status.API_URL ?? '');
if (!['127.0.0.1', 'localhost'].includes(apiUrl.hostname)) {
  console.error('BLOCKED: Supabase 주소가 로컬이 아닙니다. 실행하지 않습니다.');
  process.exit(2);
}
const anonKey = status.ANON_KEY;
const serviceKey = status.SERVICE_ROLE_KEY;
if (!anonKey || !serviceKey) {
  console.error('BLOCKED: 로컬 키를 확인할 수 없습니다.');
  process.exit(2);
}
if (psql('select count(*) from auth.users') !== '0') {
  console.error('BLOCKED: 로컬 DB 에 기존 회원이 있습니다. 중단합니다.');
  process.exit(2);
}
const configText = readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8');
const mockPort = Number(/\[auth\.external\.kakao\][^[]*?\nurl\s*=\s*"http:\/\/host\.docker\.internal:(\d+)"/s.exec(configText)?.[1]);
if (!mockPort) {
  console.error('BLOCKED: config.toml 의 [auth.external.kakao] url 이 http://host.docker.internal:<포트> 로 설정되어 있지 않습니다.');
  process.exit(2);
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` -- ${detail}`}`);
}

// ── 가짜 카카오 서버 ─────────────────────────────────────────
let kakaoAccount = null;
const mock = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${mockPort}`);
  if (url.pathname === '/oauth/authorize') {
    const target = new URL(url.searchParams.get('redirect_uri'));
    target.searchParams.set('code', 'mock-code');
    target.searchParams.set('state', url.searchParams.get('state') ?? '');
    res.writeHead(302, { Location: target.toString() }).end();
  } else if (url.pathname === '/oauth/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'mock-access', token_type: 'bearer', expires_in: 3600 }));
  } else if (url.pathname === '/v2/user/me') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(kakaoAccount));
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((done) => mock.listen(mockPort, '0.0.0.0', done));

const createdIds = new Set();
const base64url = (buffer) => buffer.toString('base64url');

// 카카오 로그인 한 번을 처음부터 끝까지 수행한다. 앱 콜백 주소(redirect_to)로 돌아온 Location 과, 코드가 있으면 PKCE 교환 결과를 돌려준다.
async function kakaoLogin(account) {
  kakaoAccount = account;
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const redirectTo = 'http://127.0.0.1:3100/auth/callback?next=%2F';
  const authorize = new URL(`${apiUrl.origin}/auth/v1/authorize`);
  authorize.search = new URLSearchParams({ provider: 'kakao', redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: 's256' }).toString();
  const first = await fetch(authorize, { redirect: 'manual', headers: { apikey: anonKey } });
  const providerUrl = first.headers.get('location') ?? '';
  const second = await fetch(providerUrl.replace('host.docker.internal', '127.0.0.1'), { redirect: 'manual' });
  const callbackUrl = second.headers.get('location') ?? '';
  const third = await fetch(callbackUrl, { redirect: 'manual' });
  const location = third.headers.get('location') ?? '';
  const target = new URL(location, 'http://127.0.0.1:3100');
  const code = target.searchParams.get('code');
  let session = null;
  if (code) {
    const res = await fetch(`${apiUrl.origin}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
    const body = await res.json();
    session = res.ok && body.user ? { userId: body.user.id } : null;
    if (session) createdIds.add(session.userId);
  }
  return { authorizeStatus: first.status, providerHost: providerUrl ? new URL(providerUrl).host : '', redirectUri: new URL(providerUrl || 'http://x').searchParams.get('redirect_uri'), scope: new URL(providerUrl || 'http://x').searchParams.get('scope'), target, code, session, error: target.searchParams.get('error'), errorCode: target.searchParams.get('error_code'), errorDescription: target.searchParams.get('error_description') };
}

async function adminCreateUser(email) {
  const res = await fetch(`${apiUrl.origin}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: randomBytes(18).toString('base64url'), email_confirm: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`가상 회원 생성 실패(${res.status})`);
  createdIds.add(body.id);
  return body.id;
}

const account = (id, email, flags = {}) => ({
  id,
  kakao_account: { profile: { nickname: 'mock-nick' }, ...(email ? { email, is_email_valid: flags.valid ?? true, is_email_verified: flags.verified ?? true } : {}) },
});
const countUsers = (email) => Number(psql(`select count(*) from auth.users where email = '${email}'`));
const identities = (userId) => psql(`select string_agg(provider, ',' order by provider) from auth.identities where user_id = '${userId}'`);

try {
  // 1. 인증 요청
  const s1 = await kakaoLogin(account(910001, 'kakao-new@example.invalid'));
  check('1-1 authorize 가 카카오(모의) 인증 주소로 이동한다', s1.authorizeStatus === 302 && s1.providerHost.startsWith('host.docker.internal'), `${s1.authorizeStatus} ${s1.providerHost}`);
  check('1-2 redirect_uri 가 로컬 Supabase 콜백이다', s1.redirectUri === 'http://127.0.0.1:54321/auth/v1/callback', String(s1.redirectUri));
  check('1-3 요청 scope 가 기본 3종(account_email, profile_image, profile_nickname)이다', ['account_email', 'profile_image', 'profile_nickname'].every((scope) => (s1.scope ?? '').includes(scope)), String(s1.scope));

  // 2. 검증된 이메일 신규 회원
  check('2-1 검증된 이메일의 신규 카카오 로그인이 인증 코드와 세션을 만든다', Boolean(s1.code) && Boolean(s1.session), `${s1.error} ${s1.errorCode}`);
  check('2-2 인증 후 앱 콜백(같은 사이트)으로 돌아온다', s1.target.origin === 'http://127.0.0.1:3100' && s1.target.pathname === '/auth/callback');
  check('2-3 kakao 아이덴티티가 연결되고 이메일이 검증됨으로 저장된다', s1.session && identities(s1.session.userId) === 'kakao' && psql(`select email_confirmed_at is not null from auth.users where id = '${s1.session.userId}'`) === 't');

  // 3. 같은 카카오 계정 재로그인 → 같은 회원
  const s3 = await kakaoLogin(account(910001, 'kakao-new@example.invalid'));
  check('3-1 같은 카카오 계정의 재로그인은 같은 회원이다(중복 생성 없음)', s3.session?.userId === s1.session?.userId && countUsers('kakao-new@example.invalid') === 1);

  // 4. 이메일 미제공 → 거부
  const before4 = psql('select count(*) from auth.users');
  const s4 = await kakaoLogin(account(910002, null));
  check('4-1 이메일을 받지 못한 로그인은 세션을 만들지 않고 오류로 돌아온다', !s4.code && !s4.session && Boolean(s4.error), `${s4.error} ${s4.errorCode}`);
  check('4-2 이메일 없는 회원이 만들어지지 않는다', psql('select count(*) from auth.users') === before4);
  console.log(`INFO  4 이메일 미제공 오류: error=${s4.error} error_code=${s4.errorCode} description=${s4.errorDescription}`);

  // 5. 미검증 이메일(신규)
  const before5 = psql('select count(*) from auth.users');
  const s5 = await kakaoLogin(account(910003, 'kakao-unverified@example.invalid', { verified: false }));
  console.log(`INFO  5 미검증 이메일(신규): code=${Boolean(s5.code)} session=${Boolean(s5.session)} error=${s5.error} error_code=${s5.errorCode} description=${s5.errorDescription} users=+${Number(psql('select count(*) from auth.users')) - Number(before5)}`);
  check('5-1 미검증 이메일의 신규 로그인은 세션을 만들지 않는다', !s5.session, `error=${s5.error}`);

  // 6. 기존 이메일 회원 + 검증된 같은 이메일(다른 카카오 계정)
  const existingA = await adminCreateUser('existing-a@example.invalid');
  const s6 = await kakaoLogin(account(910004, 'existing-a@example.invalid', { verified: true }));
  console.log(`INFO  6 검증된 같은 이메일: session=${Boolean(s6.session)} sameUser=${s6.session?.userId === existingA} identities=${identities(existingA)} users=${countUsers('existing-a@example.invalid')}`);
  check('6-1 같은 이메일로 회원이 둘 생기지 않는다', countUsers('existing-a@example.invalid') === 1);

  // 7. 기존 이메일 회원 + 미검증 같은 이메일(탈취 시도)
  const existingB = await adminCreateUser('existing-b@example.invalid');
  const s7 = await kakaoLogin(account(910005, 'existing-b@example.invalid', { verified: false }));
  console.log(`INFO  7 미검증 같은 이메일: code=${Boolean(s7.code)} session=${Boolean(s7.session)} sameUser=${s7.session?.userId === existingB} error=${s7.error} error_code=${s7.errorCode} identities=${identities(existingB)}`);
  check('7-1 미검증 이메일로 기존 회원 계정에 로그인할 수 없다', s7.session?.userId !== existingB);
  check('7-2 미검증 이메일이 기존 회원 계정에 연결(아이덴티티 추가)되지 않는다', !(identities(existingB) ?? '').includes('kakao'), `identities=${identities(existingB)}`);
  check('7-3 같은 이메일로 회원이 둘 생기지 않는다', countUsers('existing-b@example.invalid') === 1);

  // 8. 이메일 대소문자만 다른 경우
  const existingC = await adminCreateUser('existing-c@example.invalid');
  const s8 = await kakaoLogin(account(910006, 'EXISTING-C@example.invalid', { verified: false }));
  check('8-1 대소문자만 다른 미검증 이메일로 기존 회원에 로그인할 수 없다', s8.session?.userId !== existingC && !(identities(existingC) ?? '').includes('kakao'));

  // 9. 발급 정보 점검(출력 없이 구조만)
  check('9-1 시험 중 만들어진 회원은 모두 가상 회원(example.invalid)이다', psql("select count(*) from auth.users where email not like '%@example.invalid'") === '0');
} finally {
  mock.close();
  for (const id of createdIds) psql(`delete from auth.users where id = '${id}'`);
  psql("delete from auth.users where email like '%@example.invalid'");
  psql("delete from auth.users where id in (select user_id from auth.identities where provider = 'kakao')");
  const left = psql('select (select count(*) from auth.users)||\'/\'||(select count(*) from public.profiles)||\'/\'||(select count(*) from auth.identities)');
  check('99 시험 종료 후 회원·프로필·아이덴티티가 0건이다', left === '0/0/0', left);
}

console.log(failures === 0 ? '\n결과: 모든 검증 통과' : `\n결과: 실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
