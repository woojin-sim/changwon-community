// STEP 06 오프라인 단위 테스트: 외부 연결·DB 없이 실행한다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { canViewAttachments, canViewComments, canViewPostBody, canViewPostTitle } from '../src/lib/accessPolicy.ts';
import { describeNicknameSaveError, validateNickname } from '../src/lib/nickname.ts';
import { sanitizeNext, withNext } from '../src/lib/safeNext.ts';
import { SupabaseTargetError, assertSafeSupabaseTarget } from '../src/lib/supabase/envGuard.ts';
import { LocalEnvError, assertLocalApiUrl, buildLocalAppEnv, parseStatusEnv } from './lib/local-env.mjs';

test('sanitizeNext: 내부 경로만 허용하고 외부·위험 값은 홈으로 되돌린다', () => {
  assert.equal(sanitizeNext('/board?page=2'), '/board?page=2');
  for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)', '/a\nb', '', null, undefined, '/auth', '/profile-setup', '/x'.repeat(400)]) {
    assert.equal(sanitizeNext(bad), '/', String(bad).slice(0, 20));
  }
  assert.equal(withNext('/profile-setup', '/board'), '/profile-setup?next=%2Fboard');
  assert.equal(withNext('/auth', '/'), '/auth');
});

test('validateNickname: 형식·길이·예약어 검사', () => {
  assert.equal(validateNickname('창원시민_1'), null);
  assert.ok(validateNickname('a'));
  assert.ok(validateNickname('가'.repeat(16)));
  assert.ok(validateNickname('공백 포함'));
  assert.ok(validateNickname('admin01'));
  assert.ok(validateNickname('운영자님'));
  assert.ok(validateNickname('창부대로공식'));
});

test('describeNicknameSaveError: 코드별 안내 문구', () => {
  assert.match(describeNicknameSaveError({ code: '23505' }), /이미 사용 중/);
  assert.match(describeNicknameSaveError({ code: '23514' }), /사용할 수 없는/);
  assert.match(describeNicknameSaveError({ code: '42501' }), /설정할 수 없는/);
  assert.match(describeNicknameSaveError({}), /저장하지 못했습니다/);
});

test('accessPolicy: 제목은 공개, 가입인사 본문만 비회원 공개, 나머지는 회원 전용', () => {
  assert.equal(canViewPostTitle(), true);
  for (const viewer of ['anonymous', 'needs_profile', 'suspended', 'error']) {
    assert.equal(canViewPostBody(viewer, 'welcome'), true);
    assert.equal(canViewPostBody(viewer, 'general'), false);
    assert.equal(canViewComments(viewer), false);
    assert.equal(canViewAttachments(viewer), false);
  }
  assert.equal(canViewPostBody('member', 'general'), true);
  assert.equal(canViewComments('member'), true);
  assert.equal(canViewAttachments('member'), true);
});

test('assertSafeSupabaseTarget: 로컬 실행에서 원격 주소와 이전 서비스 주소를 차단한다', () => {
  assertSafeSupabaseTarget('http://127.0.0.1:54321', 'local');
  assertSafeSupabaseTarget('https://example-ref.supabase.co', undefined);
  assert.throws(() => assertSafeSupabaseTarget('https://example-ref.supabase.co', 'local'), SupabaseTargetError);
  assert.throws(() => assertSafeSupabaseTarget('https://zzxnrqoubpkgdmkmzndi.supabase.co', undefined), SupabaseTargetError);
  assert.throws(() => assertSafeSupabaseTarget('http://127.0.0.1.evil.com', 'local'), SupabaseTargetError);
  assert.throws(() => assertSafeSupabaseTarget(undefined, 'local'), SupabaseTargetError);
  assert.throws(() => assertSafeSupabaseTarget('not a url', undefined), SupabaseTargetError);
});

test('dev:local 환경 검증: 로컬 API 만 허용하고 서버 전용 키는 자식 환경에서 제거한다', () => {
  assert.equal(assertLocalApiUrl('http://127.0.0.1:54321'), 'http://127.0.0.1:54321');
  for (const bad of ['https://example-ref.supabase.co', 'http://127.0.0.1:3000', 'https://127.0.0.1:54321', 'http://zzxnrqoubpkgdmkmzndi.supabase.co:54321', '', undefined]) {
    assert.throws(() => assertLocalApiUrl(bad), LocalEnvError);
  }
  const env = buildLocalAppEnv(
    { PATH: 'x', SERVICE_ROLE_KEY: 's', SUPABASE_SERVICE_ROLE_KEY: 's', SECRET_KEY: 's', NEXT_PUBLIC_SUPABASE_URL: 'https://remote.invalid' },
    { apiUrl: 'http://127.0.0.1:54321', publishableKey: 'pk' },
  );
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, 'http://127.0.0.1:54321');
  assert.equal(env.NEXT_PUBLIC_APP_ENV, 'local');
  assert.equal(env.PATH, 'x');
  assert.equal('SERVICE_ROLE_KEY' in env, false);
  assert.equal('SUPABASE_SERVICE_ROLE_KEY' in env, false);
  assert.equal('SECRET_KEY' in env, false);
  assert.throws(() => buildLocalAppEnv({}, { apiUrl: 'http://127.0.0.1:54321', publishableKey: '' }), LocalEnvError);
  assert.deepEqual(parseStatusEnv('API_URL="http://127.0.0.1:54321"\nOTHER=1'), { API_URL: 'http://127.0.0.1:54321', OTHER: '1' });
});
