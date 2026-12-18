import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { classifyProviderError, decideCallback } from '../src/lib/auth/oauthCallback.ts';
import { SOCIAL_PROVIDERS, isAuthorizeProbeAvailable, isCustomSupabaseProvider } from '../src/lib/auth/socialProviders.ts';
import {
  NAVER_PROFILE_URL,
  extractBearerToken,
  flattenNaverProfile,
  handleUserInfoRequest,
} from '../supabase/functions/naver-userinfo/userinfo.ts';

const root = resolve(import.meta.dirname, '..');
const TOKEN = 'AAAAAAAAAAAAAAAAAAAA-test_token.value~1';
const NAVER_OK = {
  resultcode: '00',
  message: 'success',
  response: {
    id: 'a1b2c3-naver-unique-id',
    email: 'member@example.com',
    nickname: '별명',
    name: '이름',
    gender: 'M',
    birthday: '01-01',
    birthyear: '1990',
    mobile: '010-0000-0000',
    profile_image: 'https://ssl.pstatic.net/x.png',
    age: '30-39',
  },
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const request = (headers = {}, method = 'GET') => new Request('https://relay.invalid/naver-userinfo', { method, headers });
const bearer = { authorization: `Bearer ${TOKEN}` };

test('네이버 공급자: Supabase 사용자 정의 공급자(custom:naver)를 쓰고 개인정보 추가 요청값이 없다', () => {
  assert.equal(SOCIAL_PROVIDERS.naver.supabaseProvider, 'custom:naver');
  assert.equal(SOCIAL_PROVIDERS.naver.label, '네이버');
  assert.deepEqual(SOCIAL_PROVIDERS.naver.queryParams, {});
  assert.equal(isCustomSupabaseProvider('custom:naver'), true);
  assert.equal(isCustomSupabaseProvider('kakao'), false);
});

test('사용자 정의 공급자 사전 확인: 400/404 는 미등록·비활성, 리디렉션이나 판단 불가는 서버 검증에 맡긴다', () => {
  assert.equal(isAuthorizeProbeAvailable({ type: 'opaqueredirect', status: 0 }), true);
  assert.equal(isAuthorizeProbeAvailable({ status: 302 }), true);
  assert.equal(isAuthorizeProbeAvailable({ status: 400 }), false);
  assert.equal(isAuthorizeProbeAvailable({ status: 404 }), false);
  assert.equal(isAuthorizeProbeAvailable({ status: 500 }), true);
});

test('인증 취소·실패 콜백: 네이버의 access_denied 는 취소로, 공급자 문구는 화면에 싣지 않는다', () => {
  assert.equal(classifyProviderError('access_denied', null, 'Authentication canceled by user'), 'oauth_cancelled');
  const decided = decideCallback(new URLSearchParams('error=access_denied&error_description=user+cancel&next=%2Fboards'));
  assert.deepEqual(decided, { kind: 'failure', error: 'oauth_cancelled', next: '/boards' });
});

test('Bearer 토큰 추출: 형식이 맞는 토큰만 통과한다', () => {
  assert.equal(extractBearerToken(`Bearer ${TOKEN}`), TOKEN);
  assert.equal(extractBearerToken(`bearer ${TOKEN}`), TOKEN);
  assert.equal(extractBearerToken(null), null);
  assert.equal(extractBearerToken(''), null);
  assert.equal(extractBearerToken(TOKEN), null);
  assert.equal(extractBearerToken('Basic abcdefghijklmnop'), null);
  assert.equal(extractBearerToken('Bearer short'), null);
  assert.equal(extractBearerToken('Bearer abc def ghijklmnop'), null);
  assert.equal(extractBearerToken(`Bearer ${'a'.repeat(3000)}`), null);
  assert.equal(extractBearerToken('Bearer abcdefghij"; drop'), null);
});

test('프로필 변환: 중첩 response.id/email 을 sub/email 로 옮기고 email_verified 는 항상 false 이며 다른 개인정보는 버린다', () => {
  const flat = flattenNaverProfile(NAVER_OK);
  assert.deepEqual(flat, { sub: 'a1b2c3-naver-unique-id', email: 'member@example.com', email_verified: false });
  assert.deepEqual(Object.keys(flat).sort(), ['email', 'email_verified', 'sub']);
});

test('프로필 변환: 이메일 누락·형식 오류는 email 을 비우고(로그인 거부는 Supabase 의 email_optional=false 가 맡음) 식별자는 유지한다', () => {
  for (const email of [undefined, '', '   ', 'not-an-email', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@e.com`, 123, null]) {
    const flat = flattenNaverProfile({ resultcode: '00', response: { id: 'id-1', email } });
    assert.deepEqual(flat, { sub: 'id-1', email_verified: false }, String(email));
  }
});

test('프로필 변환: 식별자가 없거나 오류 코드이거나 구조가 다르면 거부한다', () => {
  assert.equal(flattenNaverProfile(null), null);
  assert.equal(flattenNaverProfile('x'), null);
  assert.equal(flattenNaverProfile({ resultcode: '024', message: 'Authentication failed' }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', response: {} }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', response: { id: '' } }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', response: { id: 123 } }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', response: { id: 'a b' } }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', response: { id: 'x'.repeat(201) } }), null);
  assert.equal(flattenNaverProfile({ resultcode: '00', id: 'top-level', email: 'a@b.com' }), null);
});

test('중계: 고정된 네이버 주소로만 토큰을 전달하고 평면 응답을 돌려주며 캐시하지 않는다', async () => {
  const calls = [];
  const res = await handleUserInfoRequest(request({ ...bearer, 'x-forwarded-host': 'evil.example' }), {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse(NAVER_OK);
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { sub: 'a1b2c3-naver-unique-id', email: 'member@example.com', email_verified: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, NAVER_PROFILE_URL);
  assert.equal(NAVER_PROFILE_URL, 'https://openapi.naver.com/v1/nid/me');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal, '시간 제한이 있어야 한다');
});

test('중계: 요청의 쿼리·경로·헤더로 호출 대상을 바꿀 수 없다', async () => {
  const urls = [];
  const fetchImpl = async (url) => (urls.push(String(url)), jsonResponse(NAVER_OK));
  await handleUserInfoRequest(new Request('https://relay.invalid/x?url=https://evil.example/&host=evil.example', { headers: { ...bearer } }), { fetchImpl });
  assert.deepEqual(urls, [NAVER_PROFILE_URL]);
});

test('중계: 토큰이 없거나 형식이 틀리면 네이버를 호출하지 않고 401', async () => {
  let called = 0;
  const fetchImpl = async () => (called++, jsonResponse(NAVER_OK));
  for (const headers of [{}, { authorization: 'Bearer' }, { authorization: 'Bearer a b' }, { authorization: 'Basic xxxxxxxxxxxxxxxx' }]) {
    const res = await handleUserInfoRequest(request(headers), { fetchImpl });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'invalid_token' });
  }
  assert.equal(called, 0);
});

test('중계: GET 이 아니면 405', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await handleUserInfoRequest(new Request('https://relay.invalid/', { method, headers: bearer }), {
      fetchImpl: async () => jsonResponse(NAVER_OK),
    });
    assert.equal(res.status, 405);
  }
});

test('중계: 네이버가 토큰을 거부하면(401·403·HTTP 200 오류 코드·식별자 없음) 401 이며 응답 원문을 싣지 않는다', async () => {
  const cases = [
    jsonResponse({ resultcode: '024', message: 'Authentication failed (인증에 실패했습니다.)' }, 401),
    jsonResponse({ errorCode: '024', errorMessage: 'secret-detail' }, 403),
    jsonResponse({ resultcode: '024', message: 'Authentication failed secret-detail' }, 200),
    jsonResponse({ resultcode: '00', message: 'success', response: {} }, 200),
  ];
  for (const upstream of cases) {
    const res = await handleUserInfoRequest(request(bearer), { fetchImpl: async () => upstream });
    assert.equal(res.status, 401);
    const text = await res.text();
    assert.equal(text, '{"error":"invalid_token"}');
    assert.doesNotMatch(text, /secret-detail|024/);
  }
});

test('중계: 네이버 장애·네트워크 오류·잘못된 본문은 502 이며 토큰·오류 원문을 싣지 않는다', async () => {
  const failures = [
    async () => new Response('boom ' + TOKEN, { status: 500 }),
    async () => {
      throw new TypeError(`fetch failed ${TOKEN}`);
    },
    async () => new Response('<html>not json</html>', { status: 200 }),
  ];
  for (const fetchImpl of failures) {
    const res = await handleUserInfoRequest(request(bearer), { fetchImpl });
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), new RegExp(TOKEN));
  }
});

test('중계: 실제 HTTP 서버를 통해서도 평면 응답을 돌려주고 토큰을 응답 어디에도 싣지 않는다', async () => {
  const server = createServer(async (req, res) => {
    const out = await handleUserInfoRequest(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? '' } }), {
      fetchImpl: async () => jsonResponse(NAVER_OK),
    });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(await out.text());
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address();
    const ok = await fetch(`http://127.0.0.1:${port}/`, { headers: bearer });
    assert.equal(ok.status, 200);
    const text = await ok.text();
    assert.doesNotMatch(text, new RegExp(TOKEN));
    assert.deepEqual(JSON.parse(text), { sub: 'a1b2c3-naver-unique-id', email: 'member@example.com', email_verified: false });
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: bearer, body: '{}' })).status, 405);
  } finally {
    server.close();
  }
});

test('중계 소스: 로그·환경변수·서비스 키·저장소 접근이 없고 외부 주소는 네이버 프로필 API 하나뿐이다', () => {
  const dir = resolve(root, 'supabase', 'functions', 'naver-userinfo');
  for (const name of ['userinfo.ts', 'index.ts']) {
    const source = readFileSync(resolve(dir, name), 'utf8');
    assert.doesNotMatch(source, /console\.|Deno\.env|SERVICE_ROLE|service_role|createClient|localStorage|\.setItem\(/, name);
  }
  const urls = readFileSync(resolve(dir, 'userinfo.ts'), 'utf8').match(/https?:\/\/[^\s"'`)]+/g) ?? [];
  assert.deepEqual([...new Set(urls)], [NAVER_PROFILE_URL]);
});

test('로컬 설정: 중계 함수만 JWT 검증을 끄고, 이메일 확인은 ON·소셜 공급자는 기본 비활성을 유지한다', () => {
  const config = readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8');
  const block = /\[functions\.naver-userinfo\]([^[]*)/.exec(config)?.[1] ?? '';
  assert.match(block, /^verify_jwt = false$/m);
  assert.equal((config.match(/^verify_jwt = false$/gm) ?? []).length, 1);
  assert.match(/^\[auth\.email\]\r?\n([\s\S]*?)(?=^\[)/m.exec(config)?.[1] ?? '', /^enable_confirmations = true$/m);
  for (const provider of ['google', 'kakao']) {
    assert.match(new RegExp(`\\[auth\\.external\\.${provider}\\]([^\\[]*)`).exec(config)?.[1] ?? '', /^enabled = false$/m, provider);
  }
});

test('네이버 공식 N 로고 에셋이 PNG 로 존재한다', () => {
  const png = readFileSync(resolve(root, 'public', 'auth', 'naver-n.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
