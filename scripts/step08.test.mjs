import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { AUTH_ERROR_MESSAGES, authErrorMessageFor, classifyProviderError, decideCallback, failurePath } from '../src/lib/auth/oauthCallback.ts';
import { SOCIAL_PROVIDERS, isProviderAvailable } from '../src/lib/auth/socialProviders.ts';

const root = resolve(import.meta.dirname, '..');
const params = (query) => new URLSearchParams(query);

test('비활성 공급자 사전 확인: 꺼져 있다고 명시된 경우만 사용 불가, 읽지 못하면 서버 검증에 맡긴다', () => {
  assert.equal(isProviderAvailable({ external: { kakao: false, google: true } }, 'kakao'), false);
  assert.equal(isProviderAvailable({ external: { kakao: true } }, 'kakao'), true);
  assert.equal(isProviderAvailable({ external: {} }, 'kakao'), true);
  assert.equal(isProviderAvailable(null, 'kakao'), true);
  assert.equal(isProviderAvailable('x', 'kakao'), true);
});

test('카카오 공급자: Supabase kakao 공급자를 쓰고 추가 질의값·비밀값이 없다', () => {
  assert.equal(SOCIAL_PROVIDERS.kakao.supabaseProvider, 'kakao');
  assert.equal(SOCIAL_PROVIDERS.kakao.label, '카카오');
  assert.deepEqual(SOCIAL_PROVIDERS.kakao.queryParams, {});
});

test('미검증 이메일 거부(error_code)는 전용 코드로 바뀌고 취소로 오인되지 않는다', () => {
  // Supabase Auth 는 미검증 이메일을 error=access_denied 와 error_code=provider_email_needs_verification 으로 돌려준다.
  assert.equal(classifyProviderError('access_denied', 'provider_email_needs_verification', 'Unverified email with kakao'), 'oauth_email_unverified');
  assert.equal(classifyProviderError('access_denied'), 'oauth_cancelled');
});

test('이메일 미제공 거부는 전용 코드로 바뀌고 다른 서버 오류는 일반 실패다', () => {
  assert.equal(classifyProviderError('server_error', 'unexpected_failure', 'Error getting user email from external provider'), 'oauth_email_required');
  assert.equal(classifyProviderError('server_error', 'unexpected_failure', 'something else'), 'oauth_failed');
  assert.equal(classifyProviderError('server_error', null, null), 'oauth_failed');
  assert.equal(classifyProviderError('access_denied', null, 'Error getting user email from external provider'), 'oauth_cancelled');
});

test('콜백 판정: 이메일 관련 거부는 고정 코드로 인증 화면에 돌아가며 공급자 문구를 싣지 않는다', () => {
  const unverified = decideCallback(params('error=access_denied&error_code=provider_email_needs_verification&error_description=Unverified+email+with+kakao&next=%2Fboards'));
  assert.deepEqual(unverified, { kind: 'failure', error: 'oauth_email_unverified', next: '/boards' });
  assert.equal(failurePath(unverified.error, unverified.next), '/auth?error=oauth_email_unverified&next=%2Fboards');
  const required = decideCallback(params('error=server_error&error_code=unexpected_failure&error_description=Error+getting+user+email+from+external+provider'));
  assert.equal(required.error, 'oauth_email_required');
  assert.doesNotMatch(failurePath(required.error, required.next), /Error|getting|provider/);
});

test('인증 화면은 이메일 관련 고정 문구만 보여 주고 임의 문자열은 일반 실패로 처리한다', () => {
  assert.equal(authErrorMessageFor(params('error=oauth_email_required')), AUTH_ERROR_MESSAGES.oauth_email_required);
  assert.equal(authErrorMessageFor(params('error=oauth_email_unverified')), AUTH_ERROR_MESSAGES.oauth_email_unverified);
  assert.equal(authErrorMessageFor(params('error=provider_email_needs_verification')), AUTH_ERROR_MESSAGES.oauth_failed);
});

test('로컬 설정: 카카오는 기본 비활성이며 비밀값은 환경변수 치환으로만 참조한다', () => {
  const config = readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8');
  const block = /\[auth\.external\.kakao\]([^[]*)/.exec(config)?.[1] ?? '';
  assert.match(block, /^enabled = false$/m);
  assert.match(block, /^client_id = "env\(SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID\)"$/m);
  assert.match(block, /^secret = "env\(SUPABASE_AUTH_EXTERNAL_KAKAO_SECRET\)"$/m);
  assert.match(block, /^email_optional = false$/m);
  assert.match(block, /^url = ""$/m);
});

test('로컬 설정: 이메일 확인은 ON 이어야 한다(OFF 이면 카카오 미검증 이메일이 기존 계정에 연결됨)', () => {
  const config = readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8');
  const block = /^\[auth\.email\]\r?\n([\s\S]*?)(?=^\[)/m.exec(config)?.[1] ?? '';
  assert.match(block, /^enable_confirmations = true$/m);
});

test('supabase/.env.example 은 Google·카카오 모두 빈 자리표시자만 가진다', () => {
  const lines = readFileSync(resolve(root, 'supabase', '.env.example'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^[A-Z_]+=/.test(line));
  assert.deepEqual(
    lines.map((line) => line.split('=')[0]).sort(),
    [
      'SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID',
      'SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET',
      'SUPABASE_AUTH_EXTERNAL_KAKAO_CLIENT_ID',
      'SUPABASE_AUTH_EXTERNAL_KAKAO_SECRET',
    ].sort(),
  );
  for (const line of lines) assert.equal(line.split('=').slice(1).join('='), '', `${line.split('=')[0]} 는 비어 있어야 합니다`);
});

test('소셜 공급자의 닉네임·프로필 사진 메타데이터를 앱 코드가 읽어 복제하지 않는다', () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(resolve(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [resolve(dir, entry.name)] : [],
    );
  for (const file of walk(resolve(root, 'src'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /raw_user_meta_data|avatar_url|full_name|identity_data/, file);
  }
});
