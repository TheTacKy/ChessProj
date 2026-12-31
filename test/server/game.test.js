import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Chess } from '../../public/js/shared/chess.js';
import { moveMessage, play, Server } from './helpers.js';
import { bareKings, quietMoves } from './lines.js';

let server;
before(async () => (server = await Server.start()));
after(() => server?.stop());

const KNIGHTS = 'g1f3 g8f6 f3g1 f6g8';
const over = (s) => s.status === 'over';
const ending = ({ result, reason }) => `${result} ${reason}`;

test('a game from invite link to checkmate', async () => {
  const host = server.player();
  const guest = server.player();
  const { gameId } = await host.ok('POST', '/api/lobbies', { base: 300, inc: 2, color: 'b', visibility: 'private' });
  assert.deepEqual((await server.player().ok('GET', '/api/lobbies')).lobbies, []);

  const b = await host.socket(gameId);
  const waiting = await b.state((s) => s.status === 'waiting');
  assert.equal(waiting.you, 'b');
  assert.equal(waiting.hostColor, 'b');
  assert.equal(waiting.players.w, null);
  assert.equal(waiting.players.b.connected, true);

  assert.deepEqual(await guest.ok('POST', `/api/games/${gameId}/join`, {}), { gameId });
  const w = await guest.socket(gameId);
  const started = await w.state((s) => s.status === 'active');
  assert.equal(started.you, 'w');
  assert.equal(started.running, null);
  assert.deepEqual(started.clocks, { w: 300_000, b: 300_000 });
  assert.ok(started.firstMoveDeadline - started.serverNow > 25_000);
  assert.deepEqual(started.players.w, { ...(await guest.me()), connected: true });

  const first = await play({ w, b }, 'f2f3');
  assert.equal(first.moves[0].clock, 300_000, 'the first move is free and earns no increment');
  assert.equal(first.running, 'b');
  assert.equal(first.firstMoveDeadline, null);
  const second = await play({ w, b }, 'e7e5');
  assert.ok(second.moves[1].clock > 301_000 && second.moves[1].clock <= 302_000, 'increment from move one of Black');
  const last = await play({ w, b }, 'g2g4 d8h4');
  assert.equal(ending(last), '0-1 checkmate');
  assert.equal(last.running, null);
  assert.equal(last.moves.at(-1).san, 'Qh4#');
  assert.equal(last.fen, 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
  assert.equal(await b.refused(moveMessage('a7a6', 4)), 'not_active');
  assert.equal(await server.player().refused('POST', `/api/games/${gameId}/join`, {}), '409 taken');
});

test('refuses bad moves without changing the game', async () => {
  const { w, b } = await server.game();
  assert.equal(await b.refused(moveMessage('e7e5', 0)), 'not_your_turn');
  assert.equal(await w.refused(moveMessage('e2e5', 0)), 'illegal_move');
  assert.equal(await w.refused({ t: 'move', from: 'e2', to: { x: 1 }, ply: 0 }), 'illegal_move');
  assert.equal(await w.refused({ t: 'move', from: 'e2', to: 'e4' }), 'stale');
  assert.equal(await w.refused({ t: 'toString' }), 'bad_message');
  assert.equal(await w.refused('not json'), 'bad_message');
  assert.equal(await w.refused('null'), 'bad_message');
  await play({ w, b }, 'e2e4');
  assert.equal(await w.refused(moveMessage('e2e4', 0)), 'stale');
  assert.equal(w.last.moves.length, 1);
});

test('promotion needs a piece', async () => {
  const { w, b } = await server.game();
  await play({ w, b }, 'a2a4 b7b5 a4b5 a7a6 b5a6 h7h6 a6a7 h6h5');
  assert.equal(await w.refused(moveMessage('a7b8', 8)), 'illegal_move');
  const state = await play({ w, b }, 'a7b8n');
  assert.equal(state.moves[8].promotion, 'n');
  assert.equal(state.moves[8].san, 'axb8=N');
});

test('spectators watch but cannot act', async () => {
  const { gameId, w, b } = await server.game();
  const watcher = await server.player().socket(gameId);
  assert.equal((await watcher.state(() => true)).you, null);
  for (const t of ['resign', 'abort', 'offerDraw', 'rematch']) assert.equal(await watcher.refused({ t }), 'spectator');
  assert.equal(await watcher.refused(moveMessage('e2e4', 0)), 'spectator');
  await play({ w, b }, 'e2e4');
  assert.equal((await watcher.state((s) => s.moves.length === 1)).you, null);
});

test('the public player id does not give access to a seat', async () => {
  const { gameId, white } = await server.game();
  const { id } = await white.me();
  const thief = server.player();
  await thief.me();
  const state = (await thief.fetch('GET', `/api/games/${gameId}`, undefined, { 'X-Player-Id': id })).body;
  assert.equal(state.you, null);
  thief.cookies.set('gid', id);
  assert.equal((await thief.ok('GET', `/api/games/${gameId}`)).you, null);
  assert.ok(!JSON.stringify(state).includes(white.cookies.get('gid')));
});

test('resigning', async () => {
  const { w, b } = await server.game();
  await play({ w, b }, 'e2e4 e7e5');
  assert.equal(ending(await b.ask({ t: 'resign' }, over)), '1-0 resignation');
});

test('aborting is possible until both have moved', async () => {
  const one = await server.game();
  await play(one, 'e2e4');
  assert.equal(ending(await one.b.ask({ t: 'abort' }, over)), '* aborted');
  const two = await server.game();
  await play(two, 'e2e4 e7e5');
  assert.equal(await two.w.refused({ t: 'abort' }), 'too_late');
});

test('draw by agreement, and the limits on offers', async () => {
  const { w, b } = await server.game();
  await play({ w, b }, 'e2e4');
  assert.equal(await b.refused({ t: 'offerDraw' }), 'too_early');
  await play({ w, b }, 'e7e5');
  assert.equal(await b.refused({ t: 'acceptDraw' }), 'no_offer');

  await w.ask({ t: 'offerDraw' }, (s) => s.drawOffer === 'w');
  assert.equal(await w.refused({ t: 'acceptDraw' }), 'no_offer');
  assert.equal(await w.refused({ t: 'offerDraw' }), 'already_offered');
  await b.ask({ t: 'declineDraw' }, (s) => s.drawOffer === null);
  assert.equal(await w.refused({ t: 'offerDraw' }), 'already_offered');

  // White's own move leaves an offer standing; Black's move turns it down.
  await play({ w, b }, 'g1f3');
  await w.ask({ t: 'offerDraw' }, (s) => s.drawOffer === 'w');
  assert.equal((await play({ w, b }, 'b8c6')).drawOffer, null);
  await b.ask({ t: 'offerDraw' }, (s) => s.drawOffer === 'b');
  await play({ w, b }, 'f1c4');
  assert.equal(b.last.drawOffer, null);
  assert.equal(await b.refused({ t: 'offerDraw' }), 'already_offered', 'one offer per own move');
  await play({ w, b }, 'f8c5');
  await b.ask({ t: 'offerDraw' }, (s) => s.drawOffer === 'b');
  assert.equal(ending(await w.ask({ t: 'acceptDraw' }, over)), '1/2-1/2 agreement');
});

test('threefold repetition: claimed on the board, and with the move about to be played', async () => {
  const one = await server.game();
  await play(one, `${KNIGHTS} g1f3 g8f6 f3g1`);
  assert.equal(await one.b.refused({ t: 'claimDraw' }), 'no_claim');
  assert.equal(await one.b.refused(moveMessage('a7a6', 7, { claimDraw: true })), 'no_claim');
  assert.equal(one.b.last.moves.length, 7);
  const claimed = await one.b.ask(moveMessage('f6g8', 7, { claimDraw: true }), over);
  assert.equal(ending(claimed), '1/2-1/2 threefold');

  const two = await server.game();
  assert.equal((await play(two, `${KNIGHTS} ${KNIGHTS}`)).claimable, 'threefold');
  assert.equal(await two.b.refused({ t: 'claimDraw' }), 'not_your_turn');
  assert.equal(ending(await two.w.ask({ t: 'claimDraw' }, over)), '1/2-1/2 threefold');
});

test('fivefold repetition ends the game by itself', async () => {
  const game = await server.game();
  assert.equal(ending(await play(game, `${KNIGHTS} ${KNIGHTS} ${KNIGHTS} ${KNIGHTS}`)), '1/2-1/2 fivefold');
});

test('fifty-move claim', async () => {
  const game = await server.game();
  const line = quietMoves(100);
  const before = await play(game, line.slice(0, -1));
  assert.equal(before.claimable, null);
  const mover = before.turn;
  const state = await play(game, line.slice(-1));
  assert.equal(state.claimable, 'fifty');
  const claimant = game[mover === 'w' ? 'b' : 'w'];
  assert.equal(ending(await claimant.ask({ t: 'claimDraw' }, over)), '1/2-1/2 fifty');
});

test('seventy-five moves end the game by itself', async () => {
  assert.equal(ending(await play(await server.game(), quietMoves(150))), '1/2-1/2 seventy-five');
});

test('stalemate', async () => {
  const line = 'e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6';
  assert.equal(ending(await play(await server.game(), line)), '1/2-1/2 stalemate');
});

test('dead position', async () => {
  assert.equal(ending(await play(await server.game(), bareKings())), '1/2-1/2 dead-position');
});

test('rematch swaps colors and starts when both ask', async () => {
  const { gameId, white, black, w, b } = await server.game({ base: 120, inc: 1 });
  assert.equal(await w.refused({ t: 'rematch' }), 'not_over');
  await play({ w, b }, 'e2e4 e7e5');
  await w.ask({ t: 'resign' }, over);
  const asked = await w.ask({ t: 'rematch' }, (s) => s.rematch.w);
  assert.equal(asked.rematchId, null);
  // Both at once must still make a single game.
  b.send({ t: 'rematch' });
  w.send({ t: 'rematch' });
  const [one, two] = await Promise.all([w, b].map((s) => s.state((state) => state.rematchId)));
  assert.equal(one.rematchId, two.rematchId);
  assert.notEqual(one.rematchId, gameId);

  const next = await white.ok('GET', `/api/games/${one.rematchId}`);
  assert.equal(next.status, 'active');
  assert.equal(next.you, 'b');
  assert.equal(next.base, 120);
  assert.equal(next.inc, 1);
  const again = { w: await black.socket(one.rematchId), b: await white.socket(one.rematchId) };
  assert.equal((await again.w.state(() => true)).you, 'w');
  await play(again, 'd2d4 d7d5');
});

test('a rematch request lapses when that player leaves', async () => {
  const { w, b } = await server.game();
  await w.ask({ t: 'resign' }, over);
  await w.ask({ t: 'rematch' }, (s) => s.rematch.w);
  await w.close();
  await b.state((s) => !s.rematch.w && !s.players.w.connected);
  assert.equal(await b.refused({ t: 'rematch' }), 'opponent_left');
});

test('reconnecting restores the game, and presence is shown', async () => {
  const { gameId, black, w, b } = await server.game();
  await play({ w, b }, 'e2e4');
  const second = await black.socket(gameId);
  await b.close();
  assert.equal(w.last.players.b.connected, true, 'another tab is still open');
  await second.close();
  await w.state((s) => !s.players.b.connected);
  const back = await black.socket(gameId);
  const state = await back.state(() => true);
  assert.equal(state.you, 'b');
  assert.equal(state.moves.length, 1);
  await w.state((s) => s.players.b.connected);
  await play({ w, b: back }, 'e7e5');
});

test('sockets: ping, bad origin, unknown game, size and rate limits', async () => {
  const { gameId, w, b } = await server.game();
  w.send('ping');
  await w.wait((m) => m.t === 'pong');
  const stranger = server.player();
  await assert.rejects(stranger.socket(gameId, { origin: 'https://evil.example' }), /403/);
  await assert.rejects(stranger.socket(gameId, { origin: null }), /403/);
  await assert.rejects(stranger.socket('AAAAAAAAAAAA'), /404/);
  assert.equal(await stranger.refused('GET', `/api/games/${gameId}/ws`), '426 upgrade_required');

  for (let i = 0; i < 30; i++) b.send({ t: 'claimDraw' });
  await b.wait((m) => m.code === 'rate_limited');
  w.send('x'.repeat(5000));
  assert.equal(await w.closed, 1009);
});

test('two seats, many joiners', async () => {
  const host = server.player();
  const { gameId } = await host.ok('POST', '/api/lobbies', { base: 60, inc: 0, color: 'random', visibility: 'public' });
  assert.equal(await host.refused('POST', `/api/games/${gameId}/join`, {}), '409 own_game');
  const joiners = Array.from({ length: 8 }, () => server.player());
  const results = await Promise.all(joiners.map((p) => p.fetch('POST', `/api/games/${gameId}/join`, {})));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.every((r) => r.status === 200 || r.body.error.code === 'taken'));
  const winner = joiners[results.findIndex((r) => r.status === 200)];
  assert.deepEqual(await winner.ok('POST', `/api/games/${gameId}/join`, {}), { gameId }, 'joining twice is harmless');
  const state = await host.ok('GET', `/api/games/${gameId}`);
  assert.equal(state.hostColor, state.you);
  assert.deepEqual([state.players.w.id, state.players.b.id].sort(), [(await host.me()).id, (await winner.me()).id].sort());
});

test('the moves sent to clients replay in the shared engine', async () => {
  const game = await server.game();
  const state = await play(game, 'e2e4 a7a6 e4e5 d7d5 e5d6 g8f6 g1f3 g7g6 f1e2 f8g7 e1g1 e8g8');
  const engine = new Chess();
  for (const { from, to, promotion, san } of state.moves) assert.equal(engine.move({ from, to, promotion }).san, san);
  assert.equal(engine.fen(), state.fen);
});
