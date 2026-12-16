// 로컬 Supabase 에 연결한 앱 개발 서버 실행기.
// 실행: npm run dev:local   (사전 조건: Docker Desktop 과 `supabase start` 로 로컬 스택 실행 중)
// 안전장치
//  - .env* 파일을 읽거나 수정하지 않는다. 로컬 URL·공개 키는 `supabase status`(로컬 스택)에서만 얻고 출력하지 않는다.
//  - API 주소가 로컬(127.0.0.1:54321)이 아니면 실행하지 않는다. 서버 전용 키는 자식 프로세스에 전달하지 않는다.
//  - 앱도 NEXT_PUBLIC_APP_ENV=local 에서 원격 주소 연결을 스스로 차단한다(src/lib/supabase/envGuard.ts).
//  - 기본 포트 3100, 빌드 산출물은 .next-local 이라 기본 dev 서버(포트 3000, .next)와 충돌하지 않는다. 로컬 루프백(127.0.0.1)에서만 수신한다.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LocalEnvError, assertLocalApiUrl, buildLocalAppEnv, parseStatusEnv } from './lib/local-env.mjs';

const root = resolve(import.meta.dirname, '..');
const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8'))?.[1];
if (projectId !== 'changwon-community') {
  console.error('BLOCKED: supabase/config.toml 의 project_id 가 changwon-community 가 아닙니다.');
  process.exit(2);
}

const dbContainer = `supabase_db_${projectId}`;
let network;
try {
  network = execFileSync('docker', ['inspect', dbContainer, '--format', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .trim()
    .split(/\s+/)[0];
} catch {
  console.error(`BLOCKED: 로컬 DB 컨테이너(${dbContainer})가 없습니다. Docker Desktop 과 'supabase start' 를 확인하세요.`);
  process.exit(2);
}

let env;
try {
  const status = parseStatusEnv(
    execFileSync(process.execPath, [resolve(root, 'node_modules', 'supabase', 'dist', 'supabase.js'), 'status', '-o', 'env', '--network-id', network], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
  assertLocalApiUrl(status.API_URL);
  env = buildLocalAppEnv(process.env, { apiUrl: status.API_URL, publishableKey: status.PUBLISHABLE_KEY ?? status.ANON_KEY });
} catch (error) {
  console.error(`BLOCKED: ${error instanceof LocalEnvError ? error.message : '로컬 Supabase 상태를 확인할 수 없습니다.'}`);
  process.exit(2);
}

const port = process.argv[2] ?? '3100';
if (!/^\d{2,5}$/.test(port) || port === '3000') {
  console.error('BLOCKED: 포트는 3000 이 아닌 숫자여야 합니다(3000 은 기본 dev 서버 전용).');
  process.exit(2);
}

console.log(`로컬 Supabase 에 연결한 개발 서버를 http://localhost:${port} 에서 시작합니다(운영 .env.local 값은 사용하지 않음).`);
const child = spawn(process.execPath, [resolve(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', port, '-H', '127.0.0.1'], {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
