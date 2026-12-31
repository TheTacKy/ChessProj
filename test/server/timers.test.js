import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { moveMessage, play, Server, sleep } from './helpers.js';
import { whiteBareKing } from './lines.js';

const FIRST_MOVE = 1500;
let server;
before(async () => (server = await Server.start({ TEST_FIRST_MOVE_MS: FIRST_MOVE, TEST_MIN_BASE: 1 })));
after(() => server?.stop());

const over = (s) => s.status === 'over';
const ending = ({ result, reason }) => `${result} ${reason}`;

test('the game is aborted when White does not start', async () => {
  const { w, b } = await server.game();
  const state = await b.state(over);
  assert.equal(ending(state), '* aborted');
  const wait = state.endedAt - state.startedAt;
  assert.ok(wait >= FIRST_MOVE && wait < FIRST_MOVE + 1000, `after ${wait} ms`);
  await w.state(over);
});

test('the flag falls without anyone sending anything', async () => {
  const { w, b } = await server.game({ base: 2 });
  const start = await play({ w, b }, 'e2e4');
  const state = await w.state(over);
  assert.equal(ending(state), '1-0 timeout');
  assert.equal(state.clocks.b, 0);
  assert.equal(state.clocks.w, 2000);
  const took = state.endedAt - start.serverNow;
  assert.ok(took >= 1950 && took < 3000, `after ${took} ms`);
  assert.equal(await b.refused(moveMessage('e7e5', 1)), 'not_active');
});

test('the increment keeps a clock alive', async () => {
  const { w, b } = await server.game({ base: 1, inc: 1 });
  await play({ w, b }, 'e2e4');
  for (const [i, move] of ['e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3'].entries()) {
    await sleep(500);
    const { moves, clocks } = await play({ w, b }, move);
    assert.equal(moves.length, i + 2);
    assert.ok(clocks[i % 2 ? 'w' : 'b'] > 1000);
  }
});

test('running out of time against a bare king is a draw', async () => {
  const game = await server.game({ base: 3 });
  const state = await play(game, whiteBareKing());
  assert.equal(state.status, 'active');
  assert.equal(state.turn, 'b');
  assert.equal(ending(await game.w.state(over)), '1/2-1/2 timeout-no-mate');
});

test('clocks and games survive a restart', async () => {
  const long = await server.game({ base: 60 });
  const before = await play(long, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1');
  const short = await server.game({ base: 1 });
  await play(short, 'e2e4');
  const pending = await short.white.ok('POST', '/api/lobbies', { base: 60, inc: 0, color: 'w', visibility: 'private' });
  await server.down();
  await sleep(1500);
  await server.up();

  // Nobody was connected and no alarm ran: a late move still loses.
  const b2 = await short.black.socket(short.gameId);
  assert.equal(await b2.refused(moveMessage('e7e5', 1)), 'not_active');
  assert.equal(ending(await b2.state(over)), '1-0 timeout');

  const w = await long.white.socket(long.gameId);
  const b = await long.black.socket(long.gameId);
  const state = await w.state((s) => s.players.b.connected);
  assert.equal(state.moves.length, 7);
  assert.equal(state.running, 'b');
  assert.equal(state.clocks.w, before.clocks.w);
  const expected = before.clocks.b - (state.serverNow - before.serverNow);
  assert.ok(Math.abs(state.clocks.b - expected) <= 5, 'time ran on while the server was down');
  // The engine is rebuilt with the whole history, so the repetition still counts.
  assert.equal((await play({ w, b }, 'f6g8')).claimable, 'threefold');

  assert.equal((await short.white.ok('GET', `/api/games/${pending.gameId}`)).status, 'waiting');
});
