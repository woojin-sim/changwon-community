// 로컬 Supabase 에 연결한 앱 개발 서버(dev:local)용 환경 검증과 자식 프로세스 환경 구성. 파일·네트워크·비밀값 출력이 없는 순수 함수만 둔다.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const LOCAL_API_PORT = '54321';
const BLOCKED_PROJECT_REFS = ['zzxnrqoubpkgdmkmzndi'];
// 서버 전용·원격 연결용 값은 앱 자식 프로세스에 전달하지 않는다.
const STRIPPED_ENV_PATTERNS = [/SERVICE_ROLE/i, /SECRET_KEY/i, /JWT_SECRET/i, /^SUPABASE_ACCESS_TOKEN$/i, /^SUPABASE_DB_PASSWORD$/i, /^DATABASE_URL$/i, /^POSTGRES_/i];

export class LocalEnvError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LocalEnvError';
  }
}

export function assertLocalApiUrl(url) {
  let parsed;
  try {
    parsed = new URL(url ?? '');
  } catch {
    throw new LocalEnvError('로컬 Supabase API 주소를 확인할 수 없습니다.');
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_PROJECT_REFS.some((ref) => host.includes(ref))) throw new LocalEnvError('이전 서비스 프로젝트 주소는 사용할 수 없습니다.');
  if (!LOCAL_HOSTS.has(host) || parsed.protocol !== 'http:') throw new LocalEnvError('로컬 Supabase(http://127.0.0.1)가 아닌 주소입니다. 실행하지 않습니다.');
  if (parsed.port !== LOCAL_API_PORT) throw new LocalEnvError(`로컬 API 포트(${LOCAL_API_PORT})가 아닙니다. 실행하지 않습니다.`);
  return parsed.origin;
}

export function parseStatusEnv(text) {
  const values = {};
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (match) values[match[1]] = match[2];
  }
  return values;
}

// 자식 프로세스 환경: 부모 환경에서 서버 전용 값을 제거하고, 공개 값 3개만 로컬 값으로 덮어쓴다.
export function buildLocalAppEnv(parentEnv, { apiUrl, publishableKey }) {
  const origin = assertLocalApiUrl(apiUrl);
  if (!publishableKey) throw new LocalEnvError('로컬 공개 키를 확인할 수 없습니다.');
  const env = {};
  for (const [name, value] of Object.entries(parentEnv)) {
    if (STRIPPED_ENV_PATTERNS.some((pattern) => pattern.test(name))) continue;
    env[name] = value;
  }
  env.NEXT_PUBLIC_SUPABASE_URL = origin;
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = publishableKey;
  env.NEXT_PUBLIC_APP_ENV = 'local';
  return env;
}
