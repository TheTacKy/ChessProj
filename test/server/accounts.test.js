import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Chess } from '../../public/js/shared/chess.js';
import { play, Server, sleep } from './helpers.js';

let server;
before(async () => (server = await Server.start()));
after(() => server?.stop());

const password = 'correct horse';
async function signedUp(username) {
  const player = server.player();
  await player.me();
  await player.ok('POST', '/api/auth/signup', { username, password });
  return player;
}

test('guests: identity, name and cookie flags', async () => {
  const guest = server.player();
  const me = await guest.me();
  assert.match(me.id, /^g_[0-9a-f]{32}$/);
  assert.match(me.name, /^Guest \d{4}$/);
  assert.match(guest.setCookies[0], /^gid=.{43}; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.deepEqual(await guest.me(), me);

  assert.equal((await guest.ok('PUT', '/api/me', { name: '  Zoë \u202E\u200B  the\u0000 Great ' })).name, 'Zoë the Great');
  assert.deepEqual(await guest.me(), { ...me, name: 'Zoë the Great' });
  for (const name of ['', '   ', '\u202E', 'x'.repeat(21), 5, undefined]) {
    assert.equal(await guest.refused('PUT', '/api/me', { name }), '400 bad_name');
  }
  // The name cookie is the player's own to forge, so it is cleaned when read too.
  guest.cookies.set('gname', encodeURIComponent('a\u202Eb'));
  assert.equal((await guest.me()).name, 'ab');
  guest.cookies.set('gname', '%E0%A4%A');
  assert.equal((await guest.me()).name, me.name);
});

test('sign up, log out, log in', async () => {
  const player = server.player();
  const guest = await player.me();
  const me = await player.ok('POST', '/api/auth/signup', { username: 'Magnus_1', password });
  assert.equal(me.kind, 'user');
  assert.equal(me.name, 'Magnus_1');
  assert.match(player.setCookies[0], /^sid=.{43}; .*HttpOnly; SameSite=Lax/);
  assert.deepEqual(await player.me(), me);
  assert.equal(await player.refused('PUT', '/api/me', { name: 'x' }), '403 guests_only');

  const stolen = server.player();
  stolen.cookies.set('sid', player.cookies.get('sid'));
  assert.equal((await stolen.me()).kind, 'user');
  assert.deepEqual(await player.ok('POST', '/api/auth/logout', {}), guest);
  assert.deepEqual(await player.me(), guest);
  assert.equal((await stolen.me()).kind, 'guest', 'the session is gone on the server too');

  assert.deepEqual(await player.ok('POST', '/api/auth/login', { username: 'mAGNUS_1', password }), me);
  const first = player.cookies.get('sid');
  await player.ok('POST', '/api/auth/login', { username: 'Magnus_1', password });
  assert.notEqual(player.cookies.get('sid'), first);
  stolen.cookies.set('sid', first);
  assert.equal((await stolen.me()).kind, 'guest', 'logging in replaces the old session');
});

test('sign-up rules and login errors', async () => {
  const p = server.player();
  for (const username of ['ab', 'x'.repeat(21), 'a b c', 'zoë', 5, undefined]) {
    assert.equal(await p.refused('POST', '/api/auth/signup', { username, password }), '400 bad_username');
  }
  for (const bad of ['short', 'x'.repeat(129), 12345678, undefined]) {
    assert.equal(await p.refused('POST', '/api/auth/signup', { username: 'someone', password: bad }), '400 bad_password');
  }
  const race = await Promise.all(
    ['Racer', 'racer', 'RACER'].map((username) => server.player().fetch('POST', '/api/auth/signup', { username, password })),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409, 409]);
  const wrong = await p.fetch('POST', '/api/auth/login', { username: 'racer', password: 'wrong password' });
  const unknown = await p.fetch('POST', '/api/auth/login', { username: 'nobody', password: 'wrong password' });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
  assert.equal(await p.refused('POST', '/api/auth/login', { username: 'racer', password }, { Origin: 'https://evil.example' }), '403 bad_origin');
});

test('settings belong to the account', async () => {
  assert.equal(await server.player().refused('GET', '/api/settings'), '401 login_required');
  const player = await signedUp('settler');
  assert.deepEqual(await player.ok('GET', '/api/settings'), {});
  const settings = { board: 'green', sound: false };
  await player.ok('PUT', '/api/settings', settings);
  assert.deepEqual(await player.ok('GET', '/api/settings'), settings);
  assert.equal(await player.refused('PUT', '/api/settings', { x: 'y'.repeat(8192) }), '413 too_large');
  assert.equal(await player.refused('PUT', '/api/settings', '"text"'), '400 bad_json');
  assert.deepEqual(await player.ok('GET', '/api/settings'), settings);
});

test('finished games are saved for signed-up players', async () => {
  assert.equal(await server.player().refused('GET', '/api/games'), '401 login_required');
  const [ann, ben] = [await signedUp('Ann'), await signedUp('Ben')];
  const saved = async (player, n) => {
    for (let i = 0; i < 50; i++) {
      const page = await player.ok('GET', '/api/games');
      if (page.games.length >= n) return page;
      await sleep(50);
    }
    throw new Error('Not saved');
  };

  const aborted = await server.game({}, ann, ben);
  await aborted.w.ask({ t: 'abort' }, (s) => s.status === 'over');
  const lost = await server.game({ base: 300, inc: 3 }, ann, ben);
  const final = await play(lost, 'f2f3 e7e5 g2g4 d8h4');

  const { games, stats, next } = await saved(ben, 1);
  assert.equal(next, null);
  assert.deepEqual(stats, { win: 1, loss: 0, draw: 0 });
  const { pgn, ...summary } = games[0];
  assert.deepEqual(summary, {
    id: lost.gameId, white: 'Ann', black: 'Ben', color: 'b', result: '0-1', outcome: 'win', reason: 'checkmate',
    base: 300, inc: 3, endedAt: final.endedAt,
  });
  const { game, headers, result } = Chess.fromPgn(pgn);
  assert.equal(game.fen(), final.fen);
  assert.equal(headers.White, 'Ann');
  assert.equal(headers.TimeControl, '300+3');
  assert.equal(result, '0-1');

  // Against a guest only the signed-up player gets it; a resignation has its result in the PGN.
  const second = await server.game({}, ann);
  await play(second, 'e2e4 e7e5');
  await second.b.ask({ t: 'resign' }, (s) => s.status === 'over');
  const mine = await saved(ann, 2);
  assert.deepEqual(mine.stats, { win: 1, loss: 1, draw: 0 });
  assert.deepEqual(mine.games.map((g) => g.outcome), ['win', 'loss'], 'newest first');
  assert.match(mine.games[0].pgn, /1-0\s*$/);
  const older = await ann.ok('GET', `/api/games?before=${mine.games[0].endedAt}`);
  assert.deepEqual(older.games.map((g) => g.id), [lost.gameId]);
  assert.equal(await ann.refused('GET', '/api/games?before=x'), '400 bad_request');
});

test('repeated login attempts are cut off', async () => {
  const p = server.player();
  const statuses = new Set();
  for (let i = 0; i < 40; i++) statuses.add(await p.refused('POST', '/api/auth/login', { username: 'nobody', password: 'wrong password' }));
  assert.deepEqual([...statuses], ['401 bad_login', '429 rate_limited']);
});

test('static files: app shell for client routes, security headers', async () => {
  const page = await fetch(`${server.origin}/game/AAAAAAAAAAAA`, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Type'), /text\/html/);
  assert.match(page.headers.get('Content-Security-Policy'), /default-src 'self'/);
  assert.equal(page.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(page.headers.get('X-Frame-Options'), 'DENY');
});
