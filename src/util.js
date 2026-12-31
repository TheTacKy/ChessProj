// Small helpers shared by the worker and the Durable Objects.

const ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function randomId(length = 12) {
  let out = '';
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // 248 = 4 * 62: larger bytes are dropped so every character is equally likely.
      if (byte < 248 && out.length < length) out += ID_ALPHABET[byte % 62];
    }
  }
  return out;
}

export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const GAME_ID_RE = /^[A-Za-z0-9]{12}$/;

export const toHex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** The shape DO methods return for an expected failure. The worker turns it into an HTTP error. */
export const fail = (status, code, message) => ({ error: { status, code, message } });

/** Guest name, safe to show to other people, or null if nothing usable is left or it is too long. */
export function cleanName(raw) {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const name = raw
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    // \p{C}: control, bidi and zero-width characters, lone surrogates. Then letters that render blank.
    .replace(/[\p{C}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/ +/g, ' ')
    .trim();
  const length = [...name].length;
  return length >= 1 && length <= 20 ? name : null;
}

/** Test-only override of a timer or limit, through a wrangler var. Never set in wrangler.jsonc. */
export function setting(env, name, fallback) {
  const value = Number(env[name]);
  return env[name] !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** In-memory token bucket. `take` is false when empty. */
export class Bucket {
  constructor(capacity, perSecond) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.tokens = capacity;
    this.at = Date.now();
    this.refused = 0;
  }
  take() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < 1) {
      this.refused++;
      return false;
    }
    this.refused = 0;
    this.tokens--;
    return true;
  }
  refund() {
    this.tokens = Math.min(this.capacity, this.tokens + 1);
  }
}

export const lobbyStub = (env) => env.LOBBY.get(env.LOBBY.idFromName('main'));
export const accountsStub = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('main'));
export const gameStub = (env, id) => env.GAMES.get(env.GAMES.idFromName(id));
