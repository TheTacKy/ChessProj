// Runs the real worker (wrangler dev) and drives it as several players over HTTP and WebSocket.
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

export class Server {
  /** `vars` are the TEST_* overrides. */
  static async start(vars = {}) {
    const server = new Server();
    server.vars = vars;
    server.dir = mkdtempSync(join(tmpdir(), 'chessproj-test-'));
    server.sockets = new Set();
    // A copy, so that editing the project does not reload the worker in the middle of a test.
    for (const path of ['wrangler.jsonc', 'src', 'public']) cpSync(join(ROOT, path), join(server.dir, path), { recursive: true });
    server.persist = join(server.dir, 'state');
    try {
      await server.up();
    } catch (err) {
      await server.stop();
      throw err;
    }
    return server;
  }

  async up() {
    this.port = await freePort();
    this.origin = `http://localhost:${this.port}`;
    const args = [
      join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--port', this.port, '--inspector-port', '0',
      '--persist-to', this.persist, '--show-interactive-dev-session=false',
      ...Object.entries(this.vars).flatMap(([key, value]) => ['--var', `${key}:${value}`]),
    ].map(String);
    this.log = '';
    this.child = spawn(process.execPath, args, {
      cwd: this.dir,
      detached: true, // its own process group, so that down() also ends workerd
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', CLOUDFLARE_CF_FETCH_ENABLED: 'false' },
    });
    const { pid } = this.child;
    process.once('exit', () => {
      // Only matters if the test run was cut short: down() has normally ended this group already.
      try {
        if (this.child?.pid === pid) process.kill(-pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    });
    this.exited = new Promise((resolve) => this.child.once('exit', resolve));
    this.child.stdout.on('data', (chunk) => (this.log += chunk));
    this.child.stderr.on('data', (chunk) => (this.log += chunk));
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && this.child.exitCode === null) {
      const ok = await fetch(`${this.origin}/api/lobbies`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok) return;
      await sleep(100);
    }
    throw new Error(`wrangler dev did not start:\n${this.log}`);
  }

  async down() {
    for (const socket of this.sockets) socket.ws.terminate();
    this.sockets.clear();
    const signal = (name) => {
      try {
        process.kill(-this.child.pid, name);
      } catch {
        // Already gone.
      }
    };
    if (!this.child) return;
    signal('SIGTERM');
    await Promise.race([this.exited, sleep(5000)]);
    signal('SIGKILL');
    this.child = null;
  }

  async stop() {
    await this.down();
    rmSync(this.dir, { recursive: true, force: true });
  }

  player() {
    return new Player(this);
  }

  /** Two guests in a started private game, both connected. White is the host. */
  async game({ base = 600, inc = 0 } = {}, white = this.player(), black = this.player()) {
    const { gameId } = await white.ok('POST', '/api/lobbies', { base, inc, color: 'w', visibility: 'private' });
    const w = await white.socket(gameId);
    await black.ok('POST', `/api/games/${gameId}/join`, {});
    const b = await black.socket(gameId);
    await w.state((s) => s.status === 'active' && s.players.b.connected);
    return { gameId, white, black, w, b };
  }
}

export class Player {
  constructor(server) {
    this.server = server;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async fetch(method, path, body, headers = {}) {
    const res = await fetch(this.server.origin + path, {
      method,
      headers: {
        Cookie: this.cookieHeader(),
        ...(method === 'GET' ? {} : { Origin: this.server.origin, 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    this.setCookies = res.headers.getSetCookie();
    for (const line of this.setCookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return { status: res.status, body: await res.json(), headers: res.headers };
  }

  /** Body of a call that must succeed. */
  async ok(method, path, body) {
    const res = await this.fetch(method, path, body);
    if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** `409 taken` style summary of a call that must fail. */
  async refused(method, path, body, headers) {
    const res = await this.fetch(method, path, body, headers);
    return `${res.status} ${res.body.error?.code}`;
  }

  me() {
    return this.ok('GET', '/api/me');
  }

  socket(gameId, options) {
    return Socket.open(this, `/api/games/${gameId}/ws`, options);
  }

  lobbySocket() {
    return Socket.open(this, '/api/lobbies/ws');
  }
}

export class Socket {
  static open(player, path, { origin = player.server.origin } = {}) {
    const socket = new Socket();
    socket.messages = [];
    socket.waiters = new Set();
    socket.ws = new WebSocket(player.server.origin.replace('http', 'ws') + path, {
      headers: { Cookie: player.cookieHeader(), ...(origin ? { Origin: origin } : {}) },
    });
    player.server.sockets.add(socket);
    socket.closed = new Promise((resolve) => socket.ws.once('close', (code) => resolve(code)));
    socket.ws.on('message', (data) => {
      const text = String(data);
      const message = text === 'pong' ? { t: 'pong' } : JSON.parse(text);
      socket.messages.push(message);
      if (message.t === 'state') socket.last = message;
      for (const waiter of socket.waiters) waiter();
    });
    return new Promise((resolve, reject) => {
      socket.ws.once('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
      socket.ws.once('error', reject);
      socket.ws.once('open', () => {
        socket.ws.off('error', reject);
        socket.ws.on('error', () => {});
        resolve(socket);
      });
    });
  }

  send(message) {
    this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  /** The first message from `from` on that matches. */
  wait(test, { from = 0, ms = 10_000 } = {}) {
    return new Promise((resolve, reject) => {
      let next = from;
      const check = () => {
        while (next < this.messages.length) {
          const message = this.messages[next++];
          if (test(message)) {
            finish();
            resolve(message);
            return true;
          }
        }
        return false;
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`No matching message; the last was ${JSON.stringify(this.messages.at(-1))?.slice(0, 1500)}`));
      }, ms);
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
      };
      if (!check()) this.waiters.add(check);
    });
  }

  /** A state matching `test`: the latest one if it does, else the next that does. */
  state(test, ms) {
    if (this.last && test(this.last)) return Promise.resolve(this.last);
    return this.wait((m) => m.t === 'state' && test(m), { from: this.messages.length, ms });
  }

  /** Sends something that must be refused; gives the error code. */
  async refused(message) {
    const from = this.messages.length;
    this.send(message);
    return (await this.wait((m) => m.t === 'error', { from })).code;
  }

  async ask(message, test) {
    const from = this.messages.length;
    this.send(message);
    return this.wait((m) => m.t === 'state' && test(m), { from });
  }

  close() {
    this.ws.close();
    return this.closed;
  }
}

/** "e2e4" or "e7e8q" as a move message. */
export function moveMessage(uci, ply, extra = {}) {
  return { t: 'move', from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}), ply, ...extra };
}

/** Plays moves in turn over the two sockets. Gives the last state. */
export async function play({ w, b }, moves) {
  let ply = w.last.moves.length;
  for (const uci of typeof moves === 'string' ? moves.split(/\s+/) : moves) {
    const mover = ply % 2 ? b : w;
    await mover.ask(moveMessage(uci, ply), (s) => s.moves.length === ply + 1);
    ply++;
  }
  await Promise.all([w, b].map((s) => s.state((state) => state.moves.length >= ply)));
  return w.last;
}
