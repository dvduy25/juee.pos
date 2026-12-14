import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { localAdminApi } from '../admin/local-api.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const backend = join(root, 'backend');
const frontend = join(root, 'admin');
const backendEnvFile = join(backend, '.env');
const backendEnv = existsSync(backendEnvFile) ? parseEnv(readFileSync(backendEnvFile, 'utf8')) : {};
const readinessPath = '/api/v1/admin-auth/ready';
const children = new Set();
let stopping = false;

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}

function launch(name, args, cwd, env) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit' });
  children.add(child);
  child.once('error', error => {
    console.error(`Không khởi động được ${name}. ${error.message}`);
    shutdown(1);
  });
  child.once('exit', code => {
    children.delete(child);
    if (stopping) return;
    if (code !== 0) console.error(`${name} đã dừng trước khi hoàn tất.`);
    shutdown(code ?? 1);
  });
}

async function probe(url) {
  try {
    const response = await fetch(url + readinessPath, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    if (!response.ok) return 'other';
    return (await response.json().catch(() => null))?.service === 'juee-local-admin' ? 'ready' : 'other';
  } catch {
    return 'unavailable';
  }
}

async function waitUntilReady(url, name) {
  const deadline = Date.now() + 20000;
  while (!stopping && Date.now() < deadline) {
    if (await probe(url) === 'ready') return true;
    await delay(250);
  }
  if (!stopping) throw new Error(`${name} chưa sẵn sàng. Kiểm tra thông báo lỗi ở trên.`);
  return false;
}

function apiAddress(command) {
  if (command === 'dev') {
    return localAdminApi(`http://127.0.0.1:${process.env.ADMIN_API_PORT ?? backendEnv.ADMIN_API_PORT ?? 5001}`);
  }
  const path = join(frontend, '.next', 'routes-manifest.json');
  if (!existsSync(path) || !existsSync(join(backend, 'dist', 'main.js'))) {
    throw new Error('Hãy dựng Super Admin bằng npm run build:api và npm run build:admin trước khi chạy bản production.');
  }
  const { rewrites = [] } = JSON.parse(readFileSync(path, 'utf8'));
  const rules = Array.isArray(rewrites) ? rewrites : Object.values(rewrites).flat();
  const route = rules.find(rule => rule.source === '/api/v1/admin-auth/:path*');
  if (!route) throw new Error('Bản dựng Super Admin thiếu cấu hình API. Hãy chạy lại npm run build:admin.');
  return localAdminApi(new URL(route.destination).origin);
}

async function main() {
  const command = process.argv[2];
  if (command !== 'dev' && command !== 'start') throw new Error('Chọn lệnh npm run dev:admin hoặc npm run start:admin.');
  const admin = localAdminApi(process.env.ADMIN_WEB_ORIGIN || backendEnv.ADMIN_WEB_ORIGIN || 'http://127.0.0.1:3002');
  const api = apiAddress(command);
  if (admin.port === api.port) throw new Error('Trang Super Admin và API cần hai cổng localhost riêng.');
  const readiness = await probe(api.origin);
  if (readiness === 'other') throw new Error(`Cổng ${api.port} đang phục vụ ứng dụng khác. Super Admin cần cổng riêng.`);
  if (readiness === 'unavailable') {
    const entry = command === 'dev' ? ['--import', 'tsx', 'src/main.ts'] : ['dist/main.js'];
    launch('API Admin', ['--env-file-if-exists=.env', ...entry, '--local-admin'], backend,
      { ...process.env, ADMIN_API_PORT: api.port, ADMIN_WEB_ORIGIN: admin.origin });
    if (!await waitUntilReady(api.origin, 'API Admin')) return;
  }

  const web = await probe(admin.origin);
  if (web === 'other') throw new Error(`Tiến trình ở cổng ${admin.port} chưa kết nối đúng API Admin. Hãy mở lại giao diện bằng lệnh npm run dev:admin.`);
  if (web === 'unavailable') {
    const require = createRequire(join(frontend, 'package.json'));
    const next = require.resolve('next/dist/bin/next');
    launch('Trang Admin', [next, command, '--hostname', '127.0.0.1', '--port', admin.port], frontend,
      { ...process.env, API_ORIGIN: api.origin });
    if (!await waitUntilReady(admin.origin, 'Trang Admin')) return;
  }
  console.log(`Super Admin sẵn sàng tại ${admin.origin}/login`);
}

process.once('SIGINT', () => shutdown(130));
process.once('SIGTERM', () => shutdown(143));
void main().catch(error => {
  console.error(error.message);
  shutdown(1);
});
