// Routing and identity. Every /api/* request lands here; everything else is a static asset.
import {
  accountsStub, cleanName, gameStub, GAME_ID_RE, lobbyStub, randomToken, setting, sha256Hex, TOKEN_RE,
} from './util.js';

export { LobbyDO } from './lobby.js';
export { GameDO } from './game.js';
export { AccountsDO } from './accounts.js';

const GUEST_MAX_AGE = 365 * 86400;
const SESSION_MAX_AGE = 30 * 86400;
const SMALL_BODY = 2048;
const SETTINGS_BODY = 8192;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export default {
  async fetch(request, env, ctx) {
    const cookies = [];
    let response;
    try {
      response = await route(request, env, ctx, cookies);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error('unhandled', err?.stack ?? err);
      const known = err instanceof HttpError;
      response = json(
        {
          error: {
            code: known ? err.code : 'internal',
            message: known ? err.message : 'Something went wrong. Please try again.',
          },
        },
        known ? err.status : 500,
      );
    }
    for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
    return response;
  },
};

async function route(request, env, ctx, cookies) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const isSocket = path === '/api/lobbies/ws' || /^\/api\/games\/[^/]+\/ws$/.test(path);

  if (isSocket) {
    if (method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      throw new HttpError(426, 'upgrade_required', 'This address only accepts WebSocket connections.');
    }
  }
  if (isSocket || (method !== 'GET' && method !== 'HEAD')) checkOrigin(request, url);

  const session = new Identity(request, env, url, cookies);

  switch (path) {
    case '/api/me':
      allow(method, 'GET', 'PUT');
      if (method === 'PUT') return renameGuest(request, session);
      return json(await session.me({ remember: true }));

    case '/api/auth/signup':
    case '/api/auth/login': {
      allow(method, 'POST');
      const { username, password } = await readJson(request, SMALL_BODY);
      const action = path.endsWith('signup') ? 'signup' : 'login';
      const result = unwrap(
        await accountsStub(env)[action]({ username, password, ip: clientIp(request), oldToken: session.sid }),
      );
      session.setSession(result.token);
      return json(result.me);
    }

    case '/api/auth/logout':
      allow(method, 'POST');
      if (session.sid) await accountsStub(env).logout(session.sid);
      session.clearSession();
      return json(await session.guest({ remember: true }));

    case '/api/settings': {
      allow(method, 'GET', 'PUT');
      const user = await session.user();
      if (method === 'GET') return json(await accountsStub(env).getSettings(user.id));
      const settings = await readJson(request, SETTINGS_BODY);
      return json(unwrap(await accountsStub(env).putSettings(user.id, JSON.stringify(settings))));
    }

    case '/api/games': {
      allow(method, 'GET');
      const user = await session.user();
      const raw = url.searchParams.get('before');
      const before = raw === null ? null : Number(raw);
      if (before !== null && !(Number.isSafeInteger(before) && before > 0)) {
        throw new HttpError(400, 'bad_request', '"before" must be a time in milliseconds.');
      }
      return json(await accountsStub(env).listGames(user.id, before));
    }

    case '/api/lobbies': {
      allow(method, 'GET', 'POST');
      if (method === 'GET') return json({ lobbies: await lobbyStub(env).list() });
      const body = await readJson(request, SMALL_BODY);
      const options = {
        ...timeControl(body, env, true),
        color: oneOf(body.color, ['w', 'b', 'random'], 'color'),
        visibility: oneOf(body.visibility, ['public', 'private'], 'visibility'),
      };
      const me = await session.me({ remember: true });
      return json(unwrap(await lobbyStub(env).create(me, options, clientIp(request))));
    }

    case '/api/lobbies/auto': {
      allow(method, 'POST');
      const wanted = timeControl(await readJson(request, SMALL_BODY), env, false);
      const me = await session.me({ remember: true });
      return json(unwrap(await lobbyStub(env).auto(me, wanted, clientIp(request))));
    }

    case '/api/lobbies/ws':
      return lobbyStub(env).fetch(socketRequest(request, await session.me()));
  }

  const match = /^\/api\/games\/([^/]+)(?:\/(join|cancel|ws))?$/.exec(path);
  if (match) {
    const [, id, action] = match;
    if (!GAME_ID_RE.test(id)) throw new HttpError(404, 'not_found', 'There is no such game.');
    const game = gameStub(env, id);
    if (action === 'ws') return game.fetch(socketRequest(request, await session.me()));
    if (!action) {
      allow(method, 'GET');
      return json(unwrap(await game.getState((await session.me()).id)));
    }
    allow(method, 'POST');
    const me = await session.me({ remember: true });
    const result = await game[action](me);
    // A refused join often means that the lobby list is out of date: have it check that entry.
    if (action === 'join' && result.error) ctx.waitUntil(lobbyStub(env).verify(id).catch(() => {}));
    return json(unwrap(result));
  }

  throw new HttpError(404, 'not_found', 'There is nothing at this address.');
}

// --- identity ----------------------------------------------------------------------------------

class Identity {
  constructor(request, env, url, cookies) {
    const jar = parseCookies(request.headers.get('Cookie'));
    this.env = env;
    this.cookies = cookies;
    this.gid = TOKEN_RE.test(jar.gid ?? '') ? jar.gid : null;
    this.sid = TOKEN_RE.test(jar.sid ?? '') ? jar.sid : null;
    this.guestName = jar.gname;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    this.flags = `; Path=/; HttpOnly; SameSite=Lax${url.protocol === 'http:' && local ? '' : '; Secure'}`;
  }

  /**
   * `remember` sets the cookie for a first-time visitor. Only /api/me and mutating calls do so:
   * if every request did, a page's first parallel requests would overwrite each other's identity.
   */
  async me({ remember = false } = {}) {
    if (this.sid) {
      const user = await accountsStub(this.env).session(this.sid);
      if (user) {
        if (remember) this.setSession(this.sid);
        return user;
      }
      if (remember) this.clearSession();
    }
    return this.guest({ remember });
  }

  async guest({ remember = false } = {}) {
    if (!this.gid) this.gid = randomToken();
    if (remember) this.setCookie('gid', this.gid, GUEST_MAX_AGE);
    const hash = await sha256Hex(`guest:${this.gid}`);
    let name = null;
    try {
      name = this.guestName ? cleanName(decodeURIComponent(this.guestName)) : null;
    } catch {
      // A malformed cookie counts as no name.
    }
    name ??= `Guest ${1000 + (parseInt(hash.slice(32, 40), 16) % 9000)}`;
    return { id: `g_${hash.slice(0, 32)}`, name, kind: 'guest' };
  }

  async user() {
    const me = await this.me();
    if (me.kind !== 'user') throw new HttpError(401, 'login_required', 'Log in to use this.');
    return me;
  }

  setName(name) {
    this.guestName = encodeURIComponent(name);
    this.setCookie('gname', this.guestName, GUEST_MAX_AGE);
  }
  setSession(token) {
    this.setCookie('sid', token, SESSION_MAX_AGE);
  }
  clearSession() {
    this.setCookie('sid', '', 0);
  }
  setCookie(name, value, maxAge) {
    this.cookies.push(`${name}=${value}; Max-Age=${maxAge}${this.flags}`);
  }
}

async function renameGuest(request, session) {
  const { name } = await readJson(request, SMALL_BODY);
  if ((await session.me()).kind === 'user') {
    throw new HttpError(403, 'guests_only', 'Signed-up players keep their username.');
  }
  const clean = cleanName(name);
  if (!clean) throw new HttpError(400, 'bad_name', 'A name needs 1 to 20 visible characters.');
  session.setName(clean);
  return json(await session.guest({ remember: true }));
}

/** The upgrade request for a Durable Object. Built from scratch: no client header but the handshake gets through. */
function socketRequest(request, me) {
  const headers = new Headers({ Upgrade: 'websocket' });
  headers.set('X-Player-Id', me.id);
  headers.set('X-Player-Name', encodeURIComponent(me.name));
  headers.set('X-Player-Kind', me.kind);
  return new Request(request.url, { headers });
}

// --- request helpers ---------------------------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function unwrap(result) {
  if (result?.error) throw new HttpError(result.error.status, result.error.code, result.error.message);
  return result;
}

function allow(method, ...allowed) {
  if (!allowed.includes(method)) throw new HttpError(405, 'method_not_allowed', 'That method is not allowed here.');
}

function checkOrigin(request, url) {
  if (request.headers.get('Origin') !== url.origin) {
    throw new HttpError(403, 'bad_origin', 'Requests from other sites are not accepted.');
  }
}

async function readJson(request, limit) {
  const tooLarge = () => new HttpError(413, 'too_large', 'That request is too large.');
  if (Number(request.headers.get('Content-Length')) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
  }
  if (size === 0) return {};
  let value;
  try {
    value = JSON.parse(await new Blob(chunks).text());
  } catch {
    // Falls through to the check below.
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'bad_json', 'The request body must be a JSON object.');
  }
  return value;
}

function timeControl({ base, inc }, env, required) {
  const check = (value, min, max, name) => {
    if (value === undefined && !required) return undefined;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new HttpError(400, 'bad_time', `"${name}" must be a whole number of seconds from ${min} to ${max}.`);
    }
    return value;
  };
  return {
    base: check(base ?? undefined, setting(env, 'TEST_MIN_BASE', 15), 10800, 'base'),
    inc: check(inc ?? undefined, 0, 180, 'inc'),
  };
}

function oneOf(value, allowed, name) {
  if (!allowed.includes(value)) {
    throw new HttpError(400, 'bad_request', `"${name}" must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function parseCookies(header) {
  const jar = Object.create(null);
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) jar[part.slice(0, at).trim()] ??= part.slice(at + 1).trim();
  }
  return jar;
}

/** The rate-limit key for the caller. One household or server owns a whole IPv6 /64, so that is one key. */
function clientIp(request) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
