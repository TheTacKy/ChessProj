// AccountsDO: one instance. Users, sessions, settings, finished games.
import { DurableObject } from 'cloudflare:workers';
import { fail, randomId, randomToken, sha256Hex } from './util.js';

const PBKDF2_ITERATIONS = 100_000; // the most that Workers' WebCrypto accepts
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
const DAY = 86_400_000;
const SESSION_MS = 30 * DAY;
const SESSION_RENEW_BELOW_MS = 23 * DAY; // so an active session costs one write a week
const MAX_SESSIONS_PER_USER = 20;
const PAGE = 20;
const MAX_LIMIT_ROWS = 20_000;

const LIMITS = {
  loginIp: { max: 30, ms: 15 * 60_000 },
  loginUser: { max: 50, ms: 15 * 60_000 }, // failures only; high enough that locking someone out takes effort
  signupIp: { max: 10, ms: 60 * 60_000 },
};

export class AccountsDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
        salt BLOB NOT NULL, hash BLOB NOT NULL, iterations INTEGER NOT NULL,
        settings TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
        win INTEGER NOT NULL DEFAULT 0, loss INTEGER NOT NULL DEFAULT 0, draw INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
      CREATE TABLE IF NOT EXISTS games (
        user_id TEXT NOT NULL, ended_at INTEGER NOT NULL, game_id TEXT NOT NULL,
        white TEXT NOT NULL, black TEXT NOT NULL, color TEXT NOT NULL, result TEXT NOT NULL,
        outcome TEXT NOT NULL, reason TEXT NOT NULL, base INTEGER NOT NULL, inc INTEGER NOT NULL, pgn TEXT NOT NULL,
        PRIMARY KEY (user_id, ended_at, game_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS limits (
        key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL
      ) WITHOUT ROWID;`);
  }

  // --- sign up, log in, log out ---

  async signup({ username, password, ip, oldToken }) {
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
      return fail(400, 'bad_username', 'A username needs 3 to 20 letters, digits, "_" or "-".');
    }
    if (!validPassword(password)) return fail(400, 'bad_password', 'A password needs 8 to 128 characters.');
    const key = username.toLowerCase();
    const taken = () => fail(409, 'username_taken', 'That username is taken.');
    if (this.userByKey(key)) return taken();
    if (!this.reserve(`signup:${ip}`, LIMITS.signupIp)) return tooMany();

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await derive(password, salt, PBKDF2_ITERATIONS);
    // Someone else may have taken the name while this one was hashing.
    if (this.userByKey(key)) return taken();
    const id = randomId(16);
    this.sql.exec(
      'INSERT INTO users (id, name, name_key, salt, hash, iterations, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, username, key, salt, hash, PBKDF2_ITERATIONS, Date.now(),
    );
    return this.startSession({ id, name: username }, oldToken);
  }

  async login({ username, password, ip, oldToken }) {
    const wrong = () => fail(401, 'bad_login', 'Wrong username or password.');
    if (!this.reserve(`login:${ip}`, LIMITS.loginIp)) return tooMany();
    if (typeof username !== 'string' || !USERNAME_RE.test(username) || !validPassword(password)) return wrong();

    const key = username.toLowerCase();
    // Counted before the slow hash so that parallel guesses cannot slip past; given back on success.
    if (!this.reserve(`user:${key}`, LIMITS.loginUser)) return tooMany();
    const user = this.userByKey(key);
    // An unknown user costs the same time as a wrong password.
    const salt = user ? user.salt : new Uint8Array(16);
    const hash = await derive(password, salt, user?.iterations ?? PBKDF2_ITERATIONS);
    const matches = crypto.subtle.timingSafeEqual(hash, user ? user.hash : new Uint8Array(32));
    if (!user || !matches) return wrong();
    this.sql.exec('UPDATE limits SET count = count - 1 WHERE key = ? AND count > 0', `user:${key}`);
    return this.startSession(user, oldToken);
  }

  async logout(token) {
    this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
  }

  /** Who this session token belongs to, or null. */
  async session(token) {
    const tokenHash = await sha256Hex(token);
    const row = this.sql
      .exec(
        `SELECT u.id, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        tokenHash,
      )
      .toArray()[0];
    const now = Date.now();
    if (!row || row.expires_at <= now) return null;
    if (row.expires_at - now < SESSION_RENEW_BELOW_MS) {
      this.sql.exec('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', now + SESSION_MS, tokenHash);
    }
    return player(row);
  }

  async startSession(user, oldToken) {
    const token = randomToken();
    const [tokenHash, oldHash] = await Promise.all([sha256Hex(token), oldToken ? sha256Hex(oldToken) : null]);
    const now = Date.now();
    if (oldHash) this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', oldHash);
    this.sql.exec('INSERT INTO sessions VALUES (?, ?, ?, ?)', tokenHash, user.id, now, now + SESSION_MS);
    this.sql.exec(
      `DELETE FROM sessions WHERE token_hash IN (
         SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, token_hash LIMIT -1 OFFSET ?)`,
      user.id, MAX_SESSIONS_PER_USER,
    );
    await this.scheduleCleanup();
    return { me: player(user), token };
  }

  userByKey(key) {
    return this.sql.exec('SELECT id, name, salt, hash, iterations FROM users WHERE name_key = ?', key).toArray()[0];
  }

  // --- rate limits ---

  /** Counts one attempt. False when the limit is reached; a refused attempt writes nothing. */
  reserve(key, { max, ms }) {
    const now = Date.now();
    const row = this.sql.exec('SELECT count, reset_at FROM limits WHERE key = ?', key).toArray()[0];
    if (row && row.reset_at > now) {
      if (row.count >= max) return false;
      this.sql.exec('UPDATE limits SET count = count + 1 WHERE key = ?', key);
      return true;
    }
    if (!row && this.sql.exec('SELECT COUNT(*) AS n FROM limits').one().n >= MAX_LIMIT_ROWS) {
      this.sql.exec('DELETE FROM limits WHERE reset_at <= ?', now);
      if (this.sql.exec('SELECT COUNT(*) AS n FROM limits').one().n >= MAX_LIMIT_ROWS) return false;
    }
    this.sql.exec('INSERT OR REPLACE INTO limits VALUES (?, 1, ?)', key, now + ms);
    this.ctx.waitUntil(this.scheduleCleanup());
    return true;
  }

  // --- clean-up ---

  async scheduleCleanup() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  async alarm() {
    const now = Date.now();
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM limits WHERE reset_at <= ?', now);
    const left = this.sql.exec('SELECT (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM limits) AS n').one().n;
    if (left > 0) await this.scheduleCleanup();
  }

  // --- settings and games. Player ids are "u_" + users.id ---

  getSettings(playerId) {
    const row = this.sql.exec('SELECT settings FROM users WHERE id = ?', playerId.slice(2)).toArray()[0];
    return JSON.parse(row?.settings ?? '{}');
  }

  putSettings(playerId, text) {
    if (new TextEncoder().encode(text).byteLength > 8192) return fail(413, 'too_large', 'Those settings are too large.');
    this.sql.exec('UPDATE users SET settings = ? WHERE id = ?', text, playerId.slice(2));
    return this.getSettings(playerId);
  }

  /** Called by GameDO, perhaps more than once for the same game: only the first call counts. */
  saveGame(game) {
    this.ctx.storage.transactionSync(() => {
      for (const color of ['w', 'b']) {
        const seat = game[color];
        if (seat.kind !== 'user') continue;
        const userId = seat.id.slice(2);
        const outcome = game.result === '1/2-1/2' ? 'draw' : (game.result === '1-0') === (color === 'w') ? 'win' : 'loss';
        const key = [userId, game.endedAt, game.id];
        if (this.sql.exec('SELECT 1 FROM games WHERE user_id = ? AND ended_at = ? AND game_id = ?', ...key).toArray().length) {
          continue;
        }
        this.sql.exec(
          'INSERT INTO games VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ...key, game.w.name, game.b.name, color, game.result, outcome, game.reason, game.base, game.inc, game.pgn,
        );
        this.sql.exec(`UPDATE users SET ${outcome} = ${outcome} + 1 WHERE id = ?`, userId);
      }
    });
  }

  listGames(playerId, before) {
    const userId = playerId.slice(2);
    const rows = this.sql
      .exec(
        'SELECT * FROM games WHERE user_id = ? AND ended_at < ? ORDER BY ended_at DESC, game_id DESC LIMIT ?',
        userId, before ?? Number.MAX_SAFE_INTEGER, PAGE + 1,
      )
      .toArray();
    const games = rows.slice(0, PAGE).map((row) => ({
      id: row.game_id, white: row.white, black: row.black, color: row.color, result: row.result,
      outcome: row.outcome, reason: row.reason, base: row.base, inc: row.inc, endedAt: row.ended_at, pgn: row.pgn,
    }));
    const stats = this.sql.exec('SELECT win, loss, draw FROM users WHERE id = ?', userId).toArray()[0];
    return {
      games,
      stats: stats ?? { win: 0, loss: 0, draw: 0 },
      next: rows.length > PAGE ? games.at(-1).endedAt : null,
    };
  }
}

const player = (user) => ({ id: `u_${user.id}`, name: user.name, kind: 'user' });
const tooMany = () => fail(429, 'rate_limited', 'Too many attempts. Wait a while and try again.');
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits'],
  );
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
