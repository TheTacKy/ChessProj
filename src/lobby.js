// LobbyDO: one instance. Knows every game that is waiting for an opponent, lists the public ones,
// and pairs players. It never gives out a seat itself: GameDO.join() does, exactly once.
import { DurableObject } from 'cloudflare:workers';
import { Bucket, fail, gameStub, randomId, setting } from './util.js';

const MAX_WAITING_PER_PLAYER = 5;
const MAX_PUBLIC = 1000;
const MAX_LISTED = 200;
const MAX_CREATES_PER_MINUTE = 60;
const MAX_MESSAGE = 1024;
const VERIFY_BATCH = 50;

export class LobbyDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lobbies (
      id TEXT PRIMARY KEY, host_id TEXT NOT NULL, host_name TEXT NOT NULL, host_kind TEXT NOT NULL,
      base INTEGER NOT NULL, inc INTEGER NOT NULL, color TEXT NOT NULL, visibility TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) WITHOUT ROWID`);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.verifyEvery = setting(env, 'TEST_LOBBY_VERIFY_MS', 5 * 60_000);
    this.queue = Promise.resolve();
    this.buckets = new Map();
  }

  // --- called by the worker ---

  list() {
    return this.sql
      .exec(`SELECT * FROM lobbies WHERE visibility = 'public' ORDER BY created_at DESC, id LIMIT ?`, MAX_LISTED)
      .toArray()
      .map((row) => ({
        gameId: row.id,
        host: { name: row.host_name, kind: row.host_kind },
        base: row.base,
        inc: row.inc,
        color: row.color,
        createdAt: row.created_at,
      }));
  }

  create(host, options, ip) {
    return this.exclusive(() => this.createNow(host, options, ip));
  }

  auto(player, { base, inc }, ip) {
    return this.exclusive(async () => {
      const rows = this.sql
        .exec(
          `SELECT * FROM lobbies WHERE visibility = 'public' OR (visibility = 'away' AND host_id = ?) ORDER BY created_at, id`,
          player.id,
        )
        .toArray()
        .filter((row) => (base === undefined || row.base === base) && (inc === undefined || row.inc === inc));

      for (const row of rows.filter((r) => r.host_id !== player.id)) {
        let joined;
        try {
          joined = await gameStub(this.env, row.id).join(player);
        } catch (err) {
          console.error('auto join: game unreachable', err);
          continue;
        }
        // Joined, taken or gone: in every case the seat is no longer open.
        this.remove(row.id);
        if (!joined.error) return { gameId: row.id, created: false };
      }
      for (const row of rows.filter((r) => r.host_id === player.id)) {
        if (await this.verify(row.id)) return { gameId: row.id, created: false };
      }
      const made = await this.createNow(
        player, { base: base ?? 600, inc: inc ?? 0, color: 'random', visibility: 'public' }, ip,
      );
      return made.error ? made : { ...made, created: true };
    });
  }

  /** Drops the entry if its game is no longer waiting. True if the lobby is really open. */
  async verify(id) {
    if (this.sql.exec('SELECT 1 FROM lobbies WHERE id = ?', id).toArray().length === 0) return false;
    if ((await gameStub(this.env, id).peek()) === 'waiting') return true;
    this.remove(id);
    return false;
  }

  // --- called by GameDO when a game stops waiting ---

  remove(id) {
    const gone = this.sql.exec('DELETE FROM lobbies WHERE id = ? RETURNING visibility', id).toArray();
    if (gone[0]?.visibility === 'public') this.broadcast();
  }

  /** 'away' hides a public game while its host is gone. Its invite link still works. */
  setListed(id, listed) {
    const [from, to] = listed ? ['away', 'public'] : ['public', 'away'];
    const changed = this.sql
      .exec('UPDATE lobbies SET visibility = ? WHERE id = ? AND visibility = ? RETURNING id', to, id, from)
      .toArray();
    if (changed.length) this.broadcast();
  }

  // --- internals ---

  /** Creating and pairing run one at a time, so two simultaneous auto joins meet in one game. */
  exclusive(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  async createNow(host, options, ip) {
    if (!this.bucket(ip).take()) {
      return fail(429, 'rate_limited', 'You are creating games too quickly. Wait a moment and try again.');
    }
    const count = (where, ...args) => this.sql.exec(`SELECT COUNT(*) AS n FROM lobbies WHERE ${where}`, ...args).one().n;
    if (count('host_id = ?', host.id) >= MAX_WAITING_PER_PLAYER) {
      return fail(429, 'too_many_lobbies', `You already have ${MAX_WAITING_PER_PLAYER} games waiting for an opponent.`);
    }
    if (options.visibility === 'public' && count(`visibility = 'public'`) >= MAX_PUBLIC) {
      return fail(503, 'busy', 'The lobby is full right now. Join a game or try again soon.');
    }
    const id = randomId();
    const createdAt = Date.now();
    await gameStub(this.env, id).create({ id, host, createdAt, ...options });
    this.sql.exec(
      'INSERT INTO lobbies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, host.id, host.name, host.kind, options.base, options.inc, options.color, options.visibility, createdAt,
    );
    if (options.visibility === 'public') this.broadcast();
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + this.verifyEvery);
    return { gameId: id };
  }

  bucket(key) {
    if (this.buckets.size > 5000) this.buckets.clear();
    let bucket = this.buckets.get(key);
    if (!bucket) this.buckets.set(key, (bucket = new Bucket(MAX_CREATES_PER_MINUTE, MAX_CREATES_PER_MINUTE / 60)));
    return bucket;
  }

  /** Safety net: games report their own end, but an entry must not outlive a game that could not. */
  async alarm() {
    const { n } = this.sql.exec('SELECT COUNT(*) AS n FROM lobbies').one();
    const offset = n > VERIFY_BATCH ? Math.floor(Math.random() * (n - VERIFY_BATCH + 1)) : 0;
    const rows = this.sql.exec('SELECT id FROM lobbies ORDER BY id LIMIT ? OFFSET ?', VERIFY_BATCH, offset).toArray();
    await Promise.allSettled(rows.map((row) => this.verify(row.id)));
    if (this.sql.exec('SELECT 1 FROM lobbies LIMIT 1').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + this.verifyEvery);
    }
  }

  // --- sockets ---

  fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.send(this.message());
    return new Response(null, { status: 101, webSocket: client });
  }

  message() {
    return JSON.stringify({ t: 'lobbies', lobbies: this.list() });
  }

  broadcast() {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const text = this.message();
    for (const ws of sockets) {
      try {
        ws.send(text);
      } catch {
        // Closing; its close event follows.
      }
    }
  }

  webSocketMessage(ws, data) {
    // Clients have nothing to say here but "ping", which the runtime answers itself.
    if ((data.length ?? data.byteLength) > MAX_MESSAGE) return ws.close(1009, 'Message too large');
    ws.refused = (ws.refused ?? 0) + 1;
    if (ws.refused > 20) ws.close(1008, 'Unexpected messages');
  }
}
