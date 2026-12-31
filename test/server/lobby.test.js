import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { Server, sleep } from './helpers.js';

const ABSENT = 1500;
const KEEP = 3000;
let server;
before(async () => (server = await Server.start({ TEST_HOST_ABSENT_MS: ABSENT, TEST_LOBBY_VERIFY_MS: 1000, TEST_KEEP_MS: KEEP })));
after(() => server?.stop());

const open = { base: 600, inc: 0, color: 'random', visibility: 'public' };
const listed = async () => (await server.player().ok('GET', '/api/lobbies')).lobbies;

beforeEach(async () => {
  for (let i = 0; i < 100 && (await listed()).length; i++) await sleep(100);
  assert.deepEqual(await listed(), []);
});

test('the list follows creating, joining and cancelling', async () => {
  const watcher = await server.player().lobbySocket();
  assert.deepEqual(await watcher.wait((m) => m.t === 'lobbies'), { t: 'lobbies', lobbies: [] });
  const host = server.player();
  await host.ok('PUT', '/api/me', { name: 'Ada' });
  const { gameId } = await host.ok('POST', '/api/lobbies', { ...open, base: 180, inc: 2, color: 'w' });
  const { lobbies } = await watcher.wait((m) => m.lobbies?.length === 1);
  const { createdAt, ...lobby } = lobbies[0];
  assert.deepEqual(lobby, { gameId, host: { name: 'Ada', kind: 'guest' }, base: 180, inc: 2, color: 'w' });
  assert.ok(Math.abs(createdAt - Date.now()) < 5000);

  let from = watcher.messages.length;
  await server.player().ok('POST', `/api/games/${gameId}/join`, {});
  await watcher.wait((m) => m.lobbies?.length === 0, { from });

  const other = await host.ok('POST', '/api/lobbies', open);
  await watcher.wait((m) => m.lobbies?.length === 1, { from });
  assert.equal(await server.player().refused('POST', `/api/games/${other.gameId}/cancel`, {}), '403 not_host');
  from = watcher.messages.length;
  await host.ok('POST', `/api/games/${other.gameId}/cancel`, {});
  await watcher.wait((m) => m.lobbies?.length === 0, { from });
  assert.equal(await server.player().refused('POST', `/api/games/${other.gameId}/join`, {}), '410 gone');
  assert.equal(await host.refused('POST', `/api/games/${gameId}/cancel`, {}), '409 started');
});

test('cancel and join at the same moment: exactly one wins', async () => {
  for (let i = 0; i < 6; i++) {
    const host = server.player();
    const guest = server.player();
    const { gameId } = await host.ok('POST', '/api/lobbies', open);
    const calls = [host.fetch('POST', `/api/games/${gameId}/cancel`, {}), guest.fetch('POST', `/api/games/${gameId}/join`, {})];
    const [cancel, joined] = await Promise.all(i % 2 ? calls : calls.reverse()).then((r) => (i % 2 ? r : r.reverse()));
    assert.notEqual(cancel.status === 200, joined.status === 200);
    const state = await host.ok('GET', `/api/games/${gameId}`);
    assert.equal(state.status, joined.status === 200 ? 'active' : 'cancelled');
  }
});

test('auto join: takes the oldest match, reuses your own, else creates', async () => {
  const [ann, ben, cat, dan] = Array.from({ length: 4 }, () => server.player());
  const made = await ann.ok('POST', '/api/lobbies/auto', {});
  assert.equal(made.created, true);
  assert.deepEqual((await listed()).map(({ base, inc }) => [base, inc]), [[600, 0]]);
  assert.deepEqual(await ann.ok('POST', '/api/lobbies/auto', {}), { gameId: made.gameId, created: false });

  const blitz = await ben.ok('POST', '/api/lobbies/auto', { base: 180, inc: 2 });
  assert.equal(blitz.created, true, 'a different time control does not match');
  assert.deepEqual(await cat.ok('POST', '/api/lobbies/auto', {}), { gameId: made.gameId, created: false });
  assert.deepEqual(await dan.ok('POST', '/api/lobbies/auto', { base: 180, inc: 2 }), { gameId: blitz.gameId, created: false });
  assert.deepEqual(await listed(), []);
});

test('simultaneous auto joins pair up, and no seat is given twice', async () => {
  const players = Array.from({ length: 10 }, () => server.player());
  const results = await Promise.all(players.map((p) => p.ok('POST', '/api/lobbies/auto', {})));
  const games = Map.groupBy(results, (r) => r.gameId);
  assert.equal(games.size, 5);
  for (const pair of games.values()) assert.deepEqual(pair.map((r) => r.created).sort(), [false, true]);
});

test('a public game leaves the lobby while its host is away, but its link keeps working', async () => {
  const host = server.player();
  const { gameId } = await host.ok('POST', '/api/lobbies', open);
  const socket = await host.socket(gameId);
  await sleep(ABSENT + 700);
  assert.equal((await listed()).length, 1, 'listed while the host is connected');
  await socket.close();
  await sleep(ABSENT / 3);
  const again = await host.socket(gameId);
  await sleep(ABSENT + 500);
  assert.equal((await listed()).length, 1, 'a quick reconnect keeps it listed');

  const watcher = await server.player().lobbySocket();
  await again.close();
  await watcher.wait((m) => m.lobbies?.length === 0, { from: 1, ms: ABSENT + 5000 });
  assert.equal((await host.ok('GET', `/api/games/${gameId}`)).status, 'waiting');
  const other = await server.player().ok('POST', '/api/lobbies/auto', { base: open.base, inc: open.inc });
  assert.notEqual(other.gameId, gameId, 'auto join does not pair anyone with an absent host');

  await host.socket(gameId);
  await watcher.wait((m) => m.lobbies?.some((l) => l.gameId === gameId), { from: 2 });
  await host.ok('POST', `/api/games/${gameId}/cancel`, {});

  const quiet = server.player();
  const away = await quiet.ok('POST', '/api/lobbies', open);
  await sleep(ABSENT + 700);
  assert.ok(!(await listed()).some((l) => l.gameId === away.gameId));
  await server.player().ok('POST', `/api/games/${away.gameId}/join`, {});
  assert.equal((await quiet.ok('GET', `/api/games/${away.gameId}`)).status, 'active', 'a friend with the link can join');
});

test('limits and validation', async () => {
  const host = server.player();
  for (const bad of [{ base: 14 }, { base: 10801 }, { base: 60.5 }, { base: '60' }, { inc: 181 }, { inc: -1 }, { inc: null }]) {
    assert.equal(await host.refused('POST', '/api/lobbies', { ...open, ...bad }), '400 bad_time', JSON.stringify(bad));
  }
  assert.equal(await host.refused('POST', '/api/lobbies', { ...open, color: 'x' }), '400 bad_request');
  assert.equal(await host.refused('POST', '/api/lobbies', { ...open, visibility: 'x' }), '400 bad_request');
  assert.equal(await host.refused('POST', '/api/lobbies', '[1]'), '400 bad_json');
  assert.equal(await host.refused('POST', '/api/lobbies', JSON.stringify({ x: 'y'.repeat(9000) })), '413 too_large');
  const results = await Promise.all(Array.from({ length: 8 }, () => host.fetch('POST', '/api/lobbies', open)));
  // The first calls carry no cookie, so give the same guest a second round.
  assert.ok(results.every((r) => r.status === 200 || r.status === 429));
  const again = await Promise.all(Array.from({ length: 8 }, () => host.fetch('POST', '/api/lobbies', open)));
  assert.ok(again.filter((r) => r.status === 200).length <= 5);
  assert.ok(again.some((r) => r.body.error?.code === 'too_many_lobbies'));
});

test('bad origin and unknown addresses', async () => {
  const p = server.player();
  assert.equal(await p.refused('POST', '/api/lobbies', open, { Origin: 'https://evil.example' }), '403 bad_origin');
  assert.equal(await p.refused('PUT', '/api/me', { name: 'x' }, { Origin: 'null' }), '403 bad_origin');
  assert.equal(await p.refused('GET', '/api/nothing'), '404 not_found');
  assert.equal(await p.refused('GET', '/api/games/AAAAAAAAAAAA'), '404 not_found');
  assert.equal(await p.refused('GET', '/api/games/short'), '404 not_found');
  assert.equal(await p.refused('POST', '/api/games/AAAAAAAAAAAA/join', {}), '410 gone');
  assert.equal(await p.refused('DELETE', '/api/lobbies'), '405 method_not_allowed');
});

test('a closed game is deleted after a while', async () => {
  const host = server.player();
  const { gameId } = await host.ok('POST', '/api/lobbies', { ...open, visibility: 'private' });
  const socket = await host.socket(gameId);
  await host.ok('POST', `/api/games/${gameId}/cancel`, {});
  await socket.state((s) => s.status === 'cancelled' && s.reason === 'cancelled');
  await sleep(500);
  assert.equal(await socket.closed, 4410);
  assert.equal(await host.refused('GET', `/api/games/${gameId}`), '404 not_found');
  assert.equal(await server.player().refused('POST', `/api/games/${gameId}/join`, {}), '410 gone');
});

test('the lobby heals itself when a game it lists is gone', async () => {
  const lose = async () => {
    const host = server.player();
    await host.socket((await host.ok('POST', '/api/lobbies', open)).gameId);
    await server.down();
    const objects = join(server.persist, 'v3/do/chessproj-GameDO');
    for (const file of readdirSync(objects)) if (!file.startsWith('metadata')) rmSync(join(objects, file));
    await server.up();
  };
  await lose();
  const made = await server.player().ok('POST', '/api/lobbies/auto', {});
  assert.equal(made.created, true, 'auto join skips the lost game');
  assert.deepEqual((await listed()).map((l) => l.gameId), [made.gameId]);
  await lose();
  for (let i = 0; i < 50 && (await listed()).length; i++) await sleep(100);
  assert.deepEqual(await listed(), [], 'the periodic check removes it');
});
