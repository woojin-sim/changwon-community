import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTH_ERROR_MESSAGES,
  authErrorMessageFor,
  classifyProviderError,
  decideCallback,
  failurePath,
  isAuthErrorCode,
  postLoginPath,
} from '../src/lib/auth/oauthCallback.ts';
import { ENABLED_SOCIAL_PROVIDERS, SOCIAL_PROVIDERS, isSocialProviderId } from '../src/lib/auth/socialProviders.ts';

const params = (query) => new URLSearchParams(query);

test('소셜 공급자 목록은 Google·카카오·네이버뿐이다(Apple 등 선행 활성화 금지)', () => {
  assert.deepEqual(Object.keys(SOCIAL_PROVIDERS), ['google', 'kakao', 'naver']);
  assert.equal(ENABLED_SOCIAL_PROVIDERS.length, 3);
  assert.equal(isSocialProviderId('google'), true);
  assert.equal(isSocialProviderId('kakao'), true);
  assert.equal(isSocialProviderId('naver'), true);
  for (const other of ['apple', 'custom:naver', '', null, undefined, 'constructor', '__proto__']) assert.equal(isSocialProviderId(other), false);
});

test('공급자 오류는 고정 코드로만 바뀐다(취소와 일반 실패 구분)', () => {
  assert.equal(classifyProviderError('access_denied'), 'oauth_cancelled');
  assert.equal(classifyProviderError('server_error'), 'oauth_failed');
  assert.equal(classifyProviderError(null), 'oauth_failed');
  assert.equal(isAuthErrorCode('oauth_cancelled'), true);
  assert.equal(isAuthErrorCode('toString'), false);
  assert.equal(isAuthErrorCode('<script>'), false);
});

test('인증 화면 안내 문구는 고정 문구만 사용하고 임의 문자열을 반사하지 않는다', () => {
  assert.equal(authErrorMessageFor(params('')), '');
  assert.equal(authErrorMessageFor(params('error=oauth_cancelled')), AUTH_ERROR_MESSAGES.oauth_cancelled);
  assert.equal(authErrorMessageFor(params('error=account_suspended')), AUTH_ERROR_MESSAGES.account_suspended);
  const unknown = authErrorMessageFor(params('error=%3Cscript%3Ealert(1)%3C%2Fscript%3E'));
  assert.equal(unknown, AUTH_ERROR_MESSAGES.oauth_failed);
  assert.doesNotMatch(unknown, /script/);
});

test('콜백 판정: 정상 코드는 교환, 코드 누락·비정상 코드·공급자 오류는 실패', () => {
  assert.deepEqual(decideCallback(params('code=abc-123&next=%2Ffeed')), { kind: 'exchange', code: 'abc-123', next: '/feed' });
  assert.deepEqual(decideCallback(params('')), { kind: 'failure', error: 'oauth_failed', next: '/' });
  assert.equal(decideCallback(params(`code=${'a'.repeat(513)}`)).kind, 'failure');
  assert.equal(decideCallback(params(`code=${'a'.repeat(512)}`)).kind, 'exchange');
  assert.equal(decideCallback(params('code=abc%0d%0aSet-Cookie:x=1')).kind, 'failure');
  assert.equal(decideCallback(params('code=a%20b')).kind, 'failure');
  // 공급자 오류가 있으면 코드가 함께 와도 교환하지 않는다.
  assert.deepEqual(decideCallback(params('error=access_denied&code=abc')), { kind: 'failure', error: 'oauth_cancelled', next: '/' });
});

test('콜백 판정: 외부·변형 next 는 항상 "/" 로 정리된다', () => {
  for (const value of ['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', 'evil.example', '/auth', '/profile-setup', '/ok\r\nSet-Cookie:y=1']) {
    const decision = decideCallback(new URLSearchParams({ code: 'abc', next: value }));
    assert.equal(decision.next, '/', `차단되지 않음: ${JSON.stringify(value)}`);
  }
});

test('이동 경로: 닉네임이 없으면 프로필 설정(next 보존), 있으면 next, 실패는 인증 화면', () => {
  assert.equal(postLoginPath(null, '/feed'), '/profile-setup?next=%2Ffeed');
  assert.equal(postLoginPath('', '/'), '/profile-setup');
  assert.equal(postLoginPath('창부테스트', '/feed'), '/feed');
  assert.equal(postLoginPath(null, '//evil.example'), '/profile-setup');
  assert.equal(failurePath('oauth_failed', '/'), '/auth?error=oauth_failed');
  assert.equal(failurePath('oauth_cancelled', '/feed'), '/auth?error=oauth_cancelled&next=%2Ffeed');
});
