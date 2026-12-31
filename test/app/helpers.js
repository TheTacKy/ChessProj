// Runs the real worker with a throwaway database, and browsers against it.
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch { /* not in this project */ }
  try {
    return createRequire(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'x.js'))('playwright');
  } catch {
    return null;
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

export async function startServer() {
  const port = await freePort();
  const dir = await mkdtemp(join(tmpdir(), 'chessproj-app-'));
  const child = spawn(process.execPath, [
    join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0', '--persist-to', dir,
  ], { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log = (log + d).slice(-20000); });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const kill = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
  const onExit = () => kill('SIGKILL');
  process.once('exit', onExit);

  const stop = async () => {
    kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
    kill('SIGKILL');
    process.removeListener('exit', onExit);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  };

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      if ((await fetch(`${url}/api/me`)).ok) return { url, stop, log: () => log };
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  await stop();
  throw new Error(`The worker did not start:\n${log}`);
}

/** Plays a move by clicking its squares. */
export async function play(page, from, to) {
  await page.locator('.game-board [data-sq][role=gridcell][data-sq="' + from + '"]').waitFor();
  for (const sq of [from, to]) {
    const box = await page.locator(`.game-board .cb-sq[data-sq="${sq}"]`).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}
