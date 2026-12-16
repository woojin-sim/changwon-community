// 로컬 Supabase DB 테스트 실행기: pgTAP(supabase/tests/database/*.test.sql) 을 로컬 스택에서만 실행한다.
// 실행: npm run db:test   (사전 조건: Docker Desktop 과 `supabase start` 로 로컬 스택 실행 중)
// 안전장치: 원격 연결(--linked/--db-url)을 쓰지 않고, 로컬 스택의 DB 컨테이너가 실행 중인지 확인한 뒤
//           그 컨테이너가 붙은 Docker 네트워크를 그대로 사용한다. .env* 파일은 읽지 않는다.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const config = readFileSync(resolve(root, 'supabase', 'config.toml'), 'utf8');
const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(config)?.[1];
if (projectId !== 'changwon-community') {
  console.error(`BLOCKED: supabase/config.toml 의 project_id 가 changwon-community 가 아닙니다. 실행하지 않습니다.`);
  process.exit(2);
}

const container = `supabase_db_${projectId}`;
let networks;
try {
  networks = execFileSync('docker', ['inspect', container, '--format', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
} catch {
  console.error(`BLOCKED: 로컬 DB 컨테이너(${container})를 찾을 수 없습니다. Docker Desktop 과 'supabase start' 를 확인하세요. 원격 DB 로는 실행하지 않습니다.`);
  process.exit(2);
}
const network = networks.split(/\s+/)[0];
if (!network) {
  console.error('BLOCKED: 로컬 DB 컨테이너의 Docker 네트워크를 확인할 수 없습니다.');
  process.exit(2);
}

const result = spawnSync('npx supabase test db --network-id ' + network, {
  cwd: root,
  stdio: 'inherit',
  shell: true,
});
process.exit(result.status ?? 1);
