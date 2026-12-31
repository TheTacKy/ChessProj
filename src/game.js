// GameDO: one per game. The only authority on seats, moves, clocks and the result.
//
// The whole game is one stored value, written before anything is sent out. All state changes are
// synchronous between load() and commit(), so no other event can interleave with them.
import { DurableObject } from 'cloudflare:workers';
import { Chess, START_FEN } from '../public/js/shared/chess.js';
import { accountsStub, Bucket, fail, gameStub, lobbyStub, randomId, setting } from './util.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WAITING_MS = DAY; // how long an invite link works
const KEEP_FINISHED_MS = 7 * DAY;
const KEEP_CANCELLED_MS = DAY;
const STALE_CHECK_MS = 3 * 60_000; // how often an open public lobby checks that its host is really there
const STALE_SOCKET_MS = 150_000; // browsers slow a background tab's pings to one a minute
const FIRST_RETRY_MS = 5_000;
const MAX_MESSAGE = 1024;
const MAX_SOCKETS = 500;
const MAX_SOCKETS_PER_PLAYER = 8;

const SQUARE_RE = /^[a-h][1-8]$/;
const other = (color) => (color === 'w' ? 'b' : 'w');
const winFor = (color) => (color === 'w' ? '1-0' : '0-1');

/** A refusal to report to the player who sent the message. */
class Refusal extends Error {
  constructor(code, message, resync = false) {
    super(message);
    this.code = code;
    this.resync = resync;
  }
}

export class GameDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.firstMoveMs = setting(env, 'TEST_FIRST_MOVE_MS', 30_000);
    this.hostAbsentMs = setting(env, 'TEST_HOST_ABSENT_MS', 30_000);
    this.game = undefined; // undefined = not loaded, null = no such game
    this.engine = null;
    this.buckets = new WeakMap();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm();
    });
  }

  // --- called by LobbyDO, other GameDOs and the worker --------------------------------------------

  /** A new game waiting for an opponent. */
  create({ id, host, base, inc, color, visibility, createdAt }) {
    if (this.load()) return;
    this.start({
      id, status: 'waiting', visibility, base, inc, host, hostColor: color, createdAt,
      players: { w: color === 'w' ? host : null, b: color === 'b' ? host : null },
      absentSince: createdAt,
    });
    this.commit();
  }

  /** A new game with both seats filled. Safe to call again with the same id. */
  createRematch({ id, players, host, base, inc, visibility }) {
    if (this.load()) return;
    const now = Date.now();
    this.start({
      id, status: 'waiting', visibility, base, inc, host, createdAt: now, players,
      hostColor: players.w.id === host.id ? 'w' : 'b', absentSince: null,
    });
    this.begin(now);
    this.commit();
  }

  peek() {
    this.tick();
    return this.load()?.status ?? null;
  }

  getState(playerId) {
    this.tick();
    if (!this.load()) return notFound();
    return this.view(playerId);
  }

  join(player) {
    this.tick();
    const g = this.load();
    if (!g || g.status === 'cancelled') return fail(410, 'gone', 'This game is no longer available.');
    if (g.status !== 'waiting') {
      return this.colorOf(player.id) ? { gameId: g.id } : fail(409, 'taken', 'Someone else has already joined this game.');
    }
    if (g.host.id === player.id) return fail(409, 'own_game', 'This is your own game. Send the link to a friend.');

    if (g.hostColor === 'random') g.hostColor = crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'w' : 'b';
    g.players = { [g.hostColor]: g.host, [other(g.hostColor)]: player };
    this.begin(Date.now());
    this.addTask('delist');
    this.commit();
    return { gameId: g.id };
  }

  cancel(player) {
    this.tick();
    const g = this.load();
    if (!g) return notFound();
    if (g.host.id !== player.id) return fail(403, 'not_host', 'Only the host can cancel this game.');
    if (g.status === 'cancelled') return { ok: true };
    if (g.status !== 'waiting') return fail(409, 'started', 'The game has already started.');
    this.cancelGame('cancelled', Date.now());
    this.commit();
    return { ok: true };
  }

  // --- state ---------------------------------------------------------------------------------------

  start(fields) {
    this.engine = null;
    this.game = {
      moves: [], fen: START_FEN, clocks: { w: fields.base * 1000, b: fields.base * 1000 },
      turnStartedAt: null, firstMoveDeadline: null,
      unlisted: false, drawOffer: null, offeredAt: { w: -1, b: -1 }, claimable: null,
      result: null, reason: null, rematch: { w: false, b: false }, rematchId: null, nextId: null,
      startedAt: null, endedAt: null, tasks: {},
      ...fields,
    };
  }

  begin(now) {
    const g = this.game;
    g.status = 'active';
    g.startedAt = now;
    g.firstMoveDeadline = now + this.firstMoveMs;
    g.absentSince = null;
  }

  load() {
    if (this.game === undefined) this.game = this.ctx.storage.kv.get('game') ?? null;
    return this.game;
  }

  /** The rules engine at the current position. Rebuilt from the moves after hibernation. */
  chess() {
    if (!this.engine) {
      const engine = new Chess();
      for (const { from, to, promotion } of this.game.moves) {
        if (!engine.move({ from, to, promotion })) throw new Error('Stored game does not replay');
      }
      this.engine = engine;
    }
    return this.engine;
  }

  commit({ broadcast = true } = {}) {
    this.ctx.storage.kv.put('game', this.game);
    this.schedule();
    if (broadcast) this.broadcast();
    if (Object.values(this.game.tasks).some((task) => task.tries === 0)) this.ctx.waitUntil(this.runTasks());
  }

  /** Forget what is in memory after an unexpected error, so that storage stays the truth. */
  discard() {
    this.game = undefined;
    this.engine = null;
  }

  colorOf(playerId) {
    const { w, b } = this.game.players;
    return w?.id === playerId ? 'w' : b?.id === playerId ? 'b' : null;
  }

  turn() {
    return this.game.moves.length % 2 ? 'b' : 'w';
  }

  /** Whose clock is running. White's first move is untimed. */
  running() {
    const g = this.game;
    return g.status === 'active' && g.moves.length > 0 ? this.turn() : null;
  }

  clocksAt(now) {
    const clocks = { ...this.game.clocks };
    const color = this.running();
    if (color) clocks[color] = Math.max(0, clocks[color] - Math.max(0, now - this.game.turnStartedAt));
    return clocks;
  }

  view(playerId, exclude) {
    const g = this.game;
    const now = Date.now();
    const seat = (p) => p && { id: p.id, name: p.name, kind: p.kind, connected: this.connected(p.id, exclude) };
    return {
      t: 'state', id: g.id, status: g.status, visibility: g.visibility, base: g.base, inc: g.inc,
      host: { id: g.host.id, name: g.host.name }, hostColor: g.hostColor,
      players: { w: seat(g.players.w), b: seat(g.players.b) }, you: this.colorOf(playerId),
      moves: g.moves, fen: g.fen, turn: this.turn(), clocks: this.clocksAt(now), running: this.running(),
      serverNow: now, firstMoveDeadline: g.status === 'active' ? g.firstMoveDeadline : null,
      drawOffer: g.drawOffer, claimable: g.status === 'active' ? g.claimable : null,
      result: g.result, reason: g.reason, rematch: g.rematch, rematchId: g.rematchId,
      createdAt: g.createdAt, startedAt: g.startedAt, endedAt: g.endedAt,
    };
  }

  // --- endings -------------------------------------------------------------------------------------

  finish(result, reason, now) {
    const g = this.game;
    g.clocks = this.clocksAt(now);
    g.status = 'over';
    Object.assign(g, { result, reason, endedAt: now, drawOffer: null, claimable: null, firstMoveDeadline: null });
    if (result !== '*' && [g.players.w, g.players.b].some((p) => p.kind === 'user')) this.addTask('save');
  }

  cancelGame(reason, now) {
    Object.assign(this.game, { status: 'cancelled', reason, endedAt: now, absentSince: null });
    this.addTask('delist');
  }

  /**
   * A public game leaves the lobby while its host is away, so nobody is paired with an empty chair.
   * Its invite link keeps working: the host may just have switched apps to send it.
   */
  setUnlisted(unlisted) {
    this.game.unlisted = unlisted;
    this.addTask('listing');
  }

  /** Applies whatever the passage of time has decided. Runs before every message, not only on the alarm. */
  tick() {
    const g = this.load();
    if (!g) return;
    const now = Date.now();
    if (g.status === 'waiting') {
      if (now >= g.createdAt + WAITING_MS) {
        this.cancelGame('expired', now);
      } else {
        if (g.visibility === 'private' || g.unlisted) return;
        if (g.absentSince === null || now < g.absentSince + this.hostAbsentMs) return;
        // A sleeping phone's socket can come back to life without a new connection.
        if (this.connected(g.host.id)) g.absentSince = null;
        else this.setUnlisted(true);
      }
    } else if (g.status === 'active' && g.moves.length === 0) {
      if (now < g.firstMoveDeadline) return;
      this.finish('*', 'aborted', now);
    } else if (g.status === 'active') {
      const loser = this.turn();
      const flagAt = g.turnStartedAt + g.clocks[loser];
      if (now < flagAt) return;
      const canWin = this.chess().canPossiblyMate(other(loser));
      this.finish(canWin ? winFor(other(loser)) : '1/2-1/2', canWin ? 'timeout' : 'timeout-no-mate', now);
    } else {
      return;
    }
    this.commit();
  }

  // --- the one alarm -------------------------------------------------------------------------------

  nextDeadline(now) {
    const g = this.game;
    const times = Object.values(g.tasks).map((task) => task.at);
    if (g.status === 'waiting') {
      times.push(g.createdAt + WAITING_MS);
      if (g.visibility === 'public' && !g.unlisted) {
        times.push(g.absentSince === null ? now + STALE_CHECK_MS : g.absentSince + this.hostAbsentMs);
      }
    } else if (g.status === 'active') {
      times.push(g.moves.length === 0 ? g.firstMoveDeadline : g.turnStartedAt + g.clocks[this.turn()]);
    } else if (!times.length) {
      times.push(this.purgeAt());
    }
    return Math.min(...times);
  }

  purgeAt() {
    const g = this.game;
    const keep = g.status === 'cancelled' || g.result === '*' ? KEEP_CANCELLED_MS : KEEP_FINISHED_MS;
    return g.endedAt + setting(this.env, 'TEST_KEEP_MS', keep);
  }

  /**
   * An alarm that is already set for earlier is left alone: it finds nothing due and sets the next
   * one. Each setAlarm is a billed row write, and this saves almost one per move.
   */
  schedule() {
    const now = Date.now();
    const at = Math.max(this.nextDeadline(now), now + 1);
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    this.alarmAt = at;
    this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    this.alarmAt = null;
    try {
      this.tick();
      const g = this.load();
      if (!g) return;
      const now = Date.now();
      if (g.status === 'waiting' && g.visibility === 'public' && g.absentSince === null && !this.connected(g.host.id)) {
        g.absentSince = now; // the host's connection died without a close event
        this.commit();
      }
      await this.runTasks();
      if (this.load() && !this.playing() && !Object.keys(this.game.tasks).length && Date.now() >= this.purgeAt()) {
        return await this.purge();
      }
      this.schedule();
    } catch (err) {
      console.error('alarm failed', err);
      this.discard();
      // Rather than the runtime's own retries, which stop after a few attempts.
      this.alarmAt = Date.now() + 30_000;
      await this.ctx.storage.setAlarm(this.alarmAt);
    }
  }

  playing() {
    return this.game.status === 'waiting' || this.game.status === 'active';
  }

  async purge() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4410, 'This game has been removed');
    this.game = null;
    this.engine = null;
    this.alarmAt = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // --- work for other objects, retried until it succeeds ---

  addTask(name) {
    this.game.tasks[name] = { tries: 0, at: Date.now() + FIRST_RETRY_MS };
  }

  async runTasks() {
    if (this.tasksRunning) return;
    this.tasksRunning = true;
    try {
      for (const name of ['listing', 'delist', 'save']) {
        const task = this.load()?.tasks[name];
        if (!task || (task.tries > 0 && Date.now() < task.at)) continue;
        let done = true;
        try {
          if (name === 'listing') await lobbyStub(this.env).setListed(this.game.id, !this.game.unlisted);
          else if (name === 'delist') await lobbyStub(this.env).remove(this.game.id);
          else await accountsStub(this.env).saveGame(this.record());
        } catch (err) {
          console.error(`${name} failed`, err);
          done = false;
        }
        const g = this.load();
        if (!g) return;
        if (g.tasks[name] !== task) continue; // asked for again meanwhile: leave the new request alone
        if (done) {
          delete g.tasks[name];
        } else {
          const tries = task.tries + 1;
          g.tasks[name] = { tries, at: Date.now() + Math.min(HOUR, FIRST_RETRY_MS * 2 ** tries) };
        }
        this.commit({ broadcast: false });
      }
    } finally {
      this.tasksRunning = false;
    }
  }

  record() {
    const g = this.game;
    const { w, b } = g.players;
    const pgn = this.chess().pgn({
      Event: 'Casual game',
      Site: '?',
      Date: new Date(g.startedAt).toISOString().slice(0, 10).replaceAll('-', '.'),
      Round: '-',
      White: w.name,
      Black: b.name,
      Result: g.result,
      TimeControl: g.inc ? `${g.base}+${g.inc}` : `${g.base}`,
      Termination: g.reason.startsWith('timeout') ? 'time forfeit' : 'normal',
    });
    return { id: g.id, w, b, result: g.result, reason: g.reason, base: g.base, inc: g.inc, endedAt: g.endedAt, pgn };
  }

  // --- sockets -------------------------------------------------------------------------------------

  fetch(request) {
    this.tick();
    const g = this.load();
    if (!g) return Response.json({ error: { code: 'not_found', message: 'There is no such game.' } }, { status: 404 });
    // These headers were written by the worker, never by the client.
    const playerId = request.headers.get('X-Player-Id');
    const seated = this.colorOf(playerId) !== null || g.host.id === playerId;
    if (!seated && this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return Response.json({ error: { code: 'busy', message: 'Too many people are watching.' } }, { status: 503 });
    }
    const wasConnected = this.connected(playerId);
    const mine = this.ctx.getWebSockets(playerId);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_SOCKETS_PER_PLAYER + 1))) {
      old.close(4409, 'Opened in too many tabs');
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [playerId]);
    server.serializeAttachment({ id: playerId });

    if (g.status === 'waiting' && g.host.id === playerId && g.absentSince !== null) {
      g.absentSince = null;
      if (g.unlisted) this.setUnlisted(false);
      this.commit({ broadcast: false });
    }
    if (seated && !wasConnected) this.broadcast();
    else this.send(server, this.view(playerId));
    return new Response(null, { status: 101, webSocket: client });
  }

  connected(playerId, exclude) {
    const now = Date.now();
    return this.ctx.getWebSockets(playerId).some((ws) => {
      if (ws === exclude || ws.readyState !== WebSocket.OPEN) return false;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws);
      return !lastPing || now - lastPing.getTime() < STALE_SOCKET_MS;
    });
  }

  send(ws, message) {
    try {
      ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    } catch {
      // Closing; its close event follows.
    }
  }

  broadcast(exclude) {
    const texts = new Map(); // one per seat, one for all spectators
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const { id } = ws.deserializeAttachment();
      const seat = this.colorOf(id);
      if (!texts.has(seat)) texts.set(seat, JSON.stringify(this.view(id, exclude)));
      this.send(ws, texts.get(seat));
    }
  }

  webSocketClose(ws, code) {
    this.left(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
  }

  webSocketError(ws) {
    this.left(ws);
  }

  left(ws) {
    this.tick();
    const g = this.load();
    if (!g) return;
    const { id } = ws.deserializeAttachment() ?? {};
    const color = this.colorOf(id);
    const isWaitingHost = g.status === 'waiting' && g.host.id === id;
    if ((!color && !isWaitingHost) || this.connected(id, ws)) return;
    let changed = false;
    if (isWaitingHost && g.absentSince === null) {
      g.absentSince = Date.now();
      changed = true;
    }
    // Nobody should be dropped into a rematch with someone who has left.
    if (color && g.rematch[color] && !g.rematchId) {
      g.rematch[color] = false;
      changed = true;
    }
    if (changed) this.commit({ broadcast: false });
    this.broadcast(ws);
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string') return ws.close(1003, 'Text only');
    if (data.length > MAX_MESSAGE) return ws.close(1009, 'Message too large');
    let bucket = this.buckets.get(ws);
    if (!bucket) this.buckets.set(ws, (bucket = new Bucket(20, 4)));
    if (!bucket.take()) {
      if (bucket.refused > 50) return ws.close(1008, 'Too many messages');
      return this.send(ws, { t: 'error', code: 'rate_limited', message: 'Too many messages. Slow down.' });
    }

    const { id } = ws.deserializeAttachment();
    try {
      let message = null;
      try {
        message = JSON.parse(data);
      } catch {
        // Refused below.
      }
      const handler = Object.hasOwn(HANDLERS, message?.t) ? HANDLERS[message.t] : null;
      if (!handler) throw new Refusal('bad_message', 'That message was not understood.');
      this.tick();
      if (!this.load()) throw new Refusal('not_found', 'There is no such game.');
      const color = this.colorOf(id);
      if (!color) throw new Refusal('spectator', 'You are not playing in this game.');
      handler.call(this, color, message);
      this.commit();
      if (message.t === 'move') bucket.refund(); // legal moves are limited by the game itself
      if (message.t === 'rematch') await this.startRematch();
    } catch (err) {
      if (err instanceof Refusal) {
        this.send(ws, { t: 'error', code: err.code, message: err.message });
        if (err.resync && this.game) this.send(ws, this.view(id));
        return;
      }
      console.error('message failed', err);
      this.discard();
      this.send(ws, { t: 'error', code: 'internal', message: 'Something went wrong. Please try again.' });
    }
  }

  async startRematch() {
    const g = this.load();
    if (g.rematchId || !g.rematch.w || !g.rematch.b) return;
    const id = g.nextId;
    await gameStub(this.env, id).createRematch({
      id, base: g.base, inc: g.inc, visibility: g.visibility, host: g.host,
      players: { w: g.players.b, b: g.players.w },
    });
    if (!this.load() || this.game.rematchId) return;
    this.game.rematchId = id;
    this.commit();
  }
}

const notFound = () => fail(404, 'not_found', 'There is no such game.');

function needActive(g) {
  if (g.status !== 'active') throw new Refusal('not_active', 'The game is not in progress.', true);
}

// Each handler changes this.game or throws a Refusal having changed nothing. The clock has been checked.
const HANDLERS = {
  move(color, { from, to, promotion, ply, claimDraw }) {
    const g = this.game;
    needActive(g);
    if (ply !== g.moves.length) throw new Refusal('stale', 'The position has changed since that move.', true);
    if (color !== this.turn()) throw new Refusal('not_your_turn', 'It is not your turn.', true);
    const illegal = () => new Refusal('illegal_move', 'That move is not legal.', true);
    if (!SQUARE_RE.test(from) || !SQUARE_RE.test(to) || !(promotion == null || /^[qrbn]$/.test(promotion))) throw illegal();

    const chess = this.chess();
    const wanted = { from, to, promotion: promotion ?? undefined };
    if (!chess.moves({ square: from }).some((m) => m.to === to && (m.promotion ?? undefined) === wanted.promotion)) {
      throw illegal();
    }
    const claim = claimDraw === true ? chess.claimableDraw(wanted) : null;
    if (claimDraw === true && !claim) throw new Refusal('no_claim', 'That move does not allow a draw claim.', true);

    const now = Date.now();
    if (g.moves.length > 0) g.clocks[color] = this.clocksAt(now)[color] + g.inc * 1000;
    const played = chess.move(wanted);
    g.moves.push({
      from, to, ...(played.promotion ? { promotion: played.promotion } : {}), san: played.san, clock: g.clocks[color],
    });
    g.fen = chess.fen();
    g.turnStartedAt = now;
    g.firstMoveDeadline = null;
    if (g.drawOffer === other(color)) g.drawOffer = null; // moving declines the opponent's offer
    const status = chess.status();
    g.claimable = status.over ? null : chess.claimableDraw();
    if (status.over) this.finish(status.result, status.reason, now);
    else if (claim) this.finish('1/2-1/2', claim, now);
  },

  resign(color) {
    needActive(this.game);
    this.finish(winFor(other(color)), 'resignation', Date.now());
  },

  abort() {
    needActive(this.game);
    if (this.game.moves.length >= 2) throw new Refusal('too_late', 'Both players have moved. You can resign instead.');
    this.finish('*', 'aborted', Date.now());
  },

  offerDraw(color) {
    const g = this.game;
    needActive(g);
    if (g.moves.length < 2) throw new Refusal('too_early', 'Both players must move before a draw can be agreed.');
    if (g.drawOffer === color) throw new Refusal('already_offered', 'Your draw offer still stands.');
    if (g.drawOffer) return this.finish('1/2-1/2', 'agreement', Date.now()); // both want it
    const ownMoves = g.moves.filter((_, i) => (i % 2 === 0) === (color === 'w')).length;
    if (g.offeredAt[color] === ownMoves) {
      throw new Refusal('already_offered', 'You can offer a draw once per move. Play a move first.');
    }
    g.offeredAt[color] = ownMoves;
    g.drawOffer = color;
  },

  acceptDraw(color) {
    needActive(this.game);
    if (this.game.drawOffer !== other(color)) throw new Refusal('no_offer', 'There is no draw offer to accept.');
    this.finish('1/2-1/2', 'agreement', Date.now());
  },

  declineDraw(color) {
    needActive(this.game);
    if (this.game.drawOffer !== other(color)) throw new Refusal('no_offer', 'There is no draw offer to decline.');
    this.game.drawOffer = null;
  },

  claimDraw(color) {
    needActive(this.game);
    if (color !== this.turn()) throw new Refusal('not_your_turn', 'You can claim a draw only on your own turn.');
    const claim = this.chess().claimableDraw();
    if (!claim) throw new Refusal('no_claim', 'Neither threefold repetition nor the fifty-move rule applies.');
    this.finish('1/2-1/2', claim, Date.now());
  },

  rematch(color) {
    const g = this.game;
    if (g.status !== 'over') throw new Refusal('not_over', 'The game is not over.');
    if (g.rematchId) return;
    if (!this.connected(g.players[other(color)].id)) throw new Refusal('opponent_left', 'Your opponent has left.');
    g.rematch[color] = true;
    // Chosen and stored before the new game exists, so that a retry finds the same game.
    g.nextId ??= randomId();
  },
};
