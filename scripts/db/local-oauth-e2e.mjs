// 소셜 로그인 콜백(/auth/callback)과 Google 설정을 실제 HTTP 로 검증한다. 로컬 앱(npm run dev:local, 기본 3100)과 로컬 Supabase 스택 대상.
// 실행: npm run db:test:oauth   (사전 조건: 로컬 스택·로컬 앱 실행 중, 로컬 Google 설정 enabled=true 와 더미 환경변수, 로컬 DB 의 회원이 0명)
// 실제 Google 계정 인증은 하지 않는다. 대신 같은 PKCE 코드 교환 경로(exchangeCodeForSession)를 쓰는 이메일 PKCE 로그인으로 정상 콜백을 재현한다.
// 안전장치
//  - 앱·Supabase 주소가 127.0.0.1/localhost 가 아니면 실행하지 않는다. .env* 파일은 읽지 않으며 키·토큰·인증 코드는 출력하지 않는다.
//  - 가상 회원(example.invalid)만 만들고 끝나면 회원·프로필·메일함 항목을 지운다.
import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServerClient } from '@supabase/ssr';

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
const mailUrl = new URL(status.MAILPIT_URL ?? 'http://127.0.0.1:54324');
if (![apiUrl, appUrl, mailUrl].every((url) => isLocalHost(url.origin))) {
  console.error('BLOCKED: 앱·Supabase·메일함 주소가 로컬이 아닙니다. 실행하지 않습니다.');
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

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` -- ${detail}`}`);
}

const created = [];
const mailIds = [];

async function callback(query, jar) {
  const headers = {};
  if (jar && jar.size > 0) headers.Cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  // 서버가 유휴 연결을 먼저 닫은 직후 재사용된 연결은 요청이 전달되기 전에 끊어질 수 있다(코드는 소비되지 않음). 한 번만 다시 시도한다.
  const send = () => fetch(`${appUrl.origin}/auth/callback${query}`, { redirect: 'manual', headers });
  const res = await send()
    .catch((e) => (e.cause?.code === 'ECONNRESET' ? send() : Promise.reject(e)))
    .catch((e) => {
      throw new Error(`콜백 호출 실패: ${e.cause?.code ?? e.message} (${query.slice(0, 12)})`);
    });
  await res.arrayBuffer();
  const location = res.headers.get('location') ?? '';
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, location, setCookies, cacheControl: res.headers.get('cache-control') ?? '', referrer: res.headers.get('referrer-policy') ?? '' };
}

// 세션을 실은(값이 있고 만료되지 않은) 인증 쿠키가 있는지. 삭제 지시(값 비움·Max-Age=0)는 세션이 아니다.
function hasLiveSessionCookie(setCookies) {
  return setCookies.some((cookie) => {
    const [pair, ...attrs] = cookie.split(';').map((part) => part.trim());
    const [name, ...rest] = pair.split('=');
    if (!/^sb-.*-auth-token(\.\d+)?$/.test(name)) return false;
    if (rest.join('=') === '') return false;
    return !attrs.some((attr) => /^max-age=0$/i.test(attr));
  });
}

function sameSiteLocation(location) {
  try {
    return new URL(location, appUrl.origin).origin === appUrl.origin;
  } catch {
    return false;
  }
}

async function sleep(ms) {
  await new Promise((done) => setTimeout(done, ms));
}

// 이메일 PKCE 로그인으로 (인증 코드, 해당 브라우저의 쿠키 상자)를 만든다. 코드 형태는 소셜 로그인 콜백과 같다.
async function pkceLogin(email, next) {
  const jar = new Map();
  const client = createServerClient(apiUrl.origin, anonKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => {
        for (const { name, value, options } of list) {
          if (!value || options?.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const redirect = `${appUrl.origin}/auth/callback?next=${encodeURIComponent(next)}`;
  const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } });
  if (error) throw new Error(`PKCE 로그인 요청 실패: ${error.status ?? ''}`);

  let link = null;
  for (let attempt = 0; attempt < 20 && !link; attempt += 1) {
    await sleep(500);
    const list = await (await fetch(`${mailUrl.origin}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    const message = list.messages?.[0];
    if (!message) continue;
    mailIds.push(message.ID);
    const detail = await (await fetch(`${mailUrl.origin}/api/v1/message/${message.ID}`)).json();
    const body = `${detail.HTML ?? ''}\n${detail.Text ?? ''}`.replaceAll('&amp;', '&');
    link = /https?:\/\/[^\s"'<>]*\/auth\/v1\/verify\?[^\s"'<>]+/.exec(body)?.[0] ?? null;
  }
  if (!link) throw new Error('메일함에서 로그인 링크를 찾지 못했습니다.');
  const verify = await fetch(link, { redirect: 'manual' }).catch((e) => { throw new Error('verify 호출 실패: ' + (e.cause?.code ?? e.message)); });
  await verify.arrayBuffer();
  const target = new URL(verify.headers.get('location') ?? '', appUrl.origin);
  const code = target.searchParams.get('code');
  if (!code) throw new Error(`인증 코드를 받지 못했습니다(HTTP ${verify.status}).`);
  const userId = psql(`select id from auth.users where email = '${email}'`);
  if (userId && !created.includes(userId)) created.push(userId);
  return { code, jar, redirectedTo: target.origin + target.pathname, userId };
}

const newEmail = (label) => `oauth-${label}-${randomBytes(4).toString('hex')}@example.invalid`;

try {
  // 1) 코드 없이·잘못된 입력으로 호출되는 콜백
  let res = await callback('');
  check('콜백: 인증 코드 없음 → 로그인 화면으로 안전 종료', res.status === 303 && res.location.endsWith('/auth?error=oauth_failed'), `${res.status} ${res.location}`);
  check('콜백: 실패 응답은 no-store, 세션 쿠키 없음', /no-store/.test(res.cacheControl) && !hasLiveSessionCookie(res.setCookies), res.cacheControl);
  check('콜백: Referrer-Policy no-referrer', res.referrer === 'no-referrer', res.referrer);

  res = await callback('?error=access_denied&error_description=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
  check('콜백: 사용자가 취소(access_denied) → 취소 안내 코드', /\/auth\?error=oauth_cancelled$/.test(res.location), res.location);
  check('콜백: 공급자 오류 문구가 주소에 반사되지 않음', !/script|alert/i.test(res.location), res.location);

  res = await callback('?error=server_error&error_code=unexpected_failure');
  check('콜백: 공급자 일반 오류 → 실패 안내 코드', /\/auth\?error=oauth_failed$/.test(res.location), res.location);

  res = await callback('?error=access_denied&error_code=provider_email_needs_verification&error_description=Unverified+email+with+kakao&next=%2Fboard');
  check('콜백: 미검증 이메일 거부 → 전용 안내 코드, 공급자 문구 미반사, 세션 없음', /^\/auth\?error=oauth_email_unverified&next=%2Fboard$/.test(res.location) && !/kakao|Unverified\+/i.test(res.location) && !hasLiveSessionCookie(res.setCookies), res.location);

  res = await callback('?error=server_error&error_code=unexpected_failure&error_description=Error+getting+user+email+from+external+provider');
  check('콜백: 이메일 미제공 거부 → 전용 안내 코드, 공급자 문구 미반사', /\/auth\?error=oauth_email_required$/.test(res.location) && !/getting|external/i.test(res.location), res.location);

  res = await callback('?code=this-is-not-a-valid-code');
  check('콜백: 잘못된 인증 코드 → 교환 실패, 세션 없음', /\/auth\?error=oauth_failed$/.test(res.location) && !hasLiveSessionCookie(res.setCookies), res.location);

  res = await callback(`?code=${'a'.repeat(600)}`);
  check('콜백: 비정상적으로 긴 코드 → 교환 호출 없이 실패', /\/auth\?error=oauth_failed$/.test(res.location), res.location.slice(0, 80));

  res = await callback('?code=abc%0d%0aSet-Cookie:%20x=1');
  check('콜백: 제어문자가 섞인 코드 → 실패, 헤더 주입 없음', /\/auth\?error=oauth_failed$/.test(res.location) && !res.setCookies.some((cookie) => cookie.startsWith('x=')), res.location);

  const post = await fetch(`${appUrl.origin}/auth/callback?code=x`, { method: 'POST', redirect: 'manual' });
  await post.arrayBuffer();
  check('콜백: GET 이외 메서드 거절(405)', post.status === 405, `HTTP ${post.status}`);

  // 2) 외부·변형 next
  const evilNext = ['//evil.example', 'https://evil.example', '/\\evil.example', '%2F%2Fevil.example', 'javascript:alert(1)', '/%5Cevil.example', '/auth', '/profile-setup', '/ok%0d%0aSet-Cookie:y=1', 'evil.example', '//%2Fevil.example'];
  // next 가 남더라도 같은 사이트의 단일 슬래시 내부 경로여야 한다(리터럴 %5C 같은 값은 그냥 내부 경로 문자열이다).
  const safeNextParam = (location) => {
    const value = new URL(location, appUrl.origin).searchParams.get('next');
    return value === null || /^\/(?![/\\])[^\u0000-\u001f\u007f]*$/.test(value);
  };
  let leaked = false;
  for (const value of evilNext) {
    res = await callback(`?error=access_denied&next=${encodeURIComponent(value)}`);
    const raw = await callback(`?error=access_denied&next=${value}`);
    for (const r of [res, raw]) {
      if (!sameSiteLocation(r.location) || !r.location.startsWith('/') || !safeNextParam(r.location) || r.setCookies.some((cookie) => /^y=/.test(cookie))) leaked = true;
    }
  }
  check(`콜백: 외부·변형 next ${evilNext.length}종(인코딩 포함 2형태) 모두 무시하고 내부 경로만 사용`, !leaked);
  res = await callback(`?error=access_denied&next=${encodeURIComponent('/board/free?page=2')}`);
  check('콜백: 정상 내부 next 는 실패 화면에서도 보존', res.location.endsWith('/auth?error=oauth_cancelled&next=%2Fboard%2Ffree%3Fpage%3D2'), res.location);

  // 3) 정상 PKCE 교환(신규 회원)
  const emailA = newEmail('a');
  const flow1 = await pkceLogin(emailA, '/board');
  check('PKCE: 로컬 인증 서버가 허용 목록의 콜백 주소로 코드를 돌려줌', flow1.redirectedTo === `${appUrl.origin}/auth/callback`, flow1.redirectedTo);
  res = await callback(`?code=${flow1.code}&next=${encodeURIComponent('/board')}`, flow1.jar);
  check('정상 콜백(신규 회원): 닉네임 설정 화면으로 이동하고 next 보존', /\/profile-setup\?next=%2Fboard$/.test(res.location), res.location);
  check('정상 콜백: 세션 쿠키 발급 + 응답 no-store', hasLiveSessionCookie(res.setCookies) && /no-store/.test(res.cacheControl), res.cacheControl);
  check('정상 콜백: 이동 주소에 코드·토큰 없음', !/code=|token|access_/i.test(res.location), res.location);
  check('정상 콜백: 프로필 1행 생성(상태 active, 닉네임 없음)', psql(`select count(*) || '/' || min(status) || '/' || coalesce(min(nickname),'-') from public.profiles where id = '${flow1.userId}'`) === '1/active/-');

  const replay = await callback(`?code=${flow1.code}&next=%2Fboard`, flow1.jar);
  check('재사용된 인증 코드(재생) 거절', /\/auth\?error=oauth_failed/.test(replay.location) && !hasLiveSessionCookie(replay.setCookies), replay.location);

  const sessionCookies = new Map(
    res.setCookies
      .map((cookie) => cookie.split(';')[0])
      .filter((pair) => !pair.endsWith('='))
      .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]),
  );
  const guarded = async (path, jar) => {
    const r = await fetch(`${appUrl.origin}${path}`, { redirect: 'manual', headers: jar ? { Cookie: [...jar].map(([n, v]) => `${n}=${v}`).join('; ') } : {} });
    const body = await r.text();
    const target = /http-equiv="refresh" content="\d+;url=([^"]+)"/.exec(body)?.[1]?.replaceAll('&amp;', '&') ?? '';
    return { status: r.status, location: target || r.headers.get('location') || '' };
  };
  const anon = await guarded('/feed', null);
  const withSession = await guarded('/feed', sessionCookies);
  check('발급된 세션 쿠키를 서버 가드가 인정(비회원은 /auth, 닉네임 미설정 회원은 /profile-setup)', /^\/auth/.test(anon.location) && /^\/profile-setup/.test(withSession.location), `anon=${anon.location} member=${withSession.location}`);

  // 4) 기존 회원(닉네임 보유): 같은 계정으로 다시 로그인해도 프로필이 중복되거나 덮어써지지 않음
  psql(`update public.profiles set nickname = '창부테스트' where id = '${flow1.userId}'`);
  const before = psql(`select nickname || '/' || created_at from public.profiles where id = '${flow1.userId}'`);
  const flow2 = await pkceLogin(emailA, '/board');
  res = await callback(`?code=${flow2.code}&next=${encodeURIComponent('/board')}`, flow2.jar);
  check('정상 콜백(기존 회원): 원래 페이지(next)로 복귀', /\/board$/.test(res.location) && !/profile-setup/.test(res.location), res.location);
  check('기존 회원: 프로필 1행 유지, 닉네임·가입 시각 변경 없음', psql(`select count(*) from public.profiles where id = '${flow1.userId}'`) === '1' && psql(`select nickname || '/' || created_at from public.profiles where id = '${flow1.userId}'`) === before);
  check('기존 회원: 같은 계정 재로그인으로 회원 행이 늘지 않음', psql(`select count(*) from auth.users where email = '${emailA}'`) === '1');

  // 5) 정지 회원: 세션을 남기지 않음
  psql(`begin; alter table public.profiles disable trigger user; update public.profiles set status = 'suspended' where id = '${flow1.userId}'; alter table public.profiles enable trigger user; commit;`);
  const flow3 = await pkceLogin(emailA, '/board');
  res = await callback(`?code=${flow3.code}&next=${encodeURIComponent('/board')}`, flow3.jar);
  check('정지 회원: 로그인 화면으로 돌려보내고 정지 안내 코드 전달', /\/auth\?error=account_suspended/.test(res.location), res.location);
  check('정지 회원: 유효한 세션 쿠키를 남기지 않음', !hasLiveSessionCookie(res.setCookies), res.setCookies.map((c) => c.slice(0, 12) + '…' + c.split(';').slice(1).join(';').slice(0, 60)).join(' || '));

  // 6) 다른 브라우저의 코드(검증값 쿠키 없음)
  const emailB = newEmail('b');
  const flow4 = await pkceLogin(emailB, '/board');
  res = await callback(`?code=${flow4.code}&next=%2Fboard`, new Map());
  check('code verifier 쿠키 없는 코드(다른 브라우저·탈취 코드) 거절', /\/auth\?error=oauth_failed/.test(res.location) && !hasLiveSessionCookie(res.setCookies), res.location);

  // 7) Google 설정(로컬 인증 서버)
  const google = await fetch(`${apiUrl.origin}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(`${appUrl.origin}/auth/callback?next=%2Fboard`)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=s256`, { redirect: 'manual' });
  await google.arrayBuffer();
  const googleLocation = new URL(google.headers.get('location') ?? 'http://invalid.invalid/');
  check('Google: 로컬 인증 서버가 Google 인증 화면으로 보냄', google.status === 302 && googleLocation.hostname === 'accounts.google.com', `HTTP ${google.status} ${googleLocation.hostname}`);
  check('Google: 공급자에 전달되는 콜백 주소가 로컬 인증 서버 /auth/v1/callback', googleLocation.searchParams.get('redirect_uri') === `${apiUrl.origin}/auth/v1/callback`, googleLocation.searchParams.get('redirect_uri') ?? '');
  check('Google: 인증 주소에 클라이언트 비밀키가 포함되지 않음', !googleLocation.search.includes('secret'), '');
  for (const provider of ['kakao', 'naver', 'apple']) {
    const other = await fetch(`${apiUrl.origin}/auth/v1/authorize?provider=${provider}&code_challenge=${'a'.repeat(43)}&code_challenge_method=s256`, { redirect: 'manual' });
    await other.arrayBuffer();
    check(`${provider}: 미구현·미설정 공급자는 인증 서버가 거절(400)`, other.status === 400, `HTTP ${other.status}`);
  }
} catch (error) {
  check('시험 진행 중 예외 없음', false, `${error?.message ?? error} / ${error?.cause?.code ?? ''} / ${String(error?.stack ?? '').split('\n').slice(1, 6).join(' | ')}`);
} finally {
  for (const id of created) {
    await fetch(`${apiUrl.origin}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  }
  if (mailIds.length > 0) {
    await fetch(`${mailUrl.origin}/api/v1/messages`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ IDs: mailIds }) });
  }
  // 아직 id 를 모르는 가상 회원(메일 확인 실패 등)도 남지 않게 한다.
  const leftovers = psql("select id from auth.users where email like 'oauth-%@example.invalid'").split(/\s+/).filter(Boolean);
  for (const id of leftovers) {
    await fetch(`${apiUrl.origin}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  }
  const remaining = psql("select (select count(*) from auth.users) || '/' || (select count(*) from public.profiles) || '/' || (select count(*) from public.admin_roles) || '/' || (select count(*) from public.admin_audit_logs)");
  check('정리 후 회원·프로필·관리자·감사 기록 0/0/0/0', remaining === '0/0/0/0', remaining);
}

console.log(failures === 0 ? '\n모든 검사 통과' : `\n실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
