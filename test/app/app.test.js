// The site as players use it: real worker, real browsers.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaywright, play, startServer } from './helpers.js';

const playwright = loadPlaywright();
const skip = playwright ? false : 'Playwright is not installed';
let server, browser;
const contexts = [];
const problems = [];

before(async () => {
  if (skip) return;
  server = await startServer();
  browser = await playwright.chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.stop();
});
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((c) => c.close()));
  assert.deepEqual(problems.splice(0), [], 'no errors in the browser console');
});

async function visitor(path = '/', options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'], ...options });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
  await page.goto(server.url + path);
  await page.locator('h1').first().waitFor({ state: 'attached' });
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());

async function createGame(host, { color = 'White', visibility = 'Private', time = '5+0' } = {}) {
  await host.goto(`${server.url}/create`);
  await host.locator('label.choice', { hasText: new RegExp(`^${time.replace('+', '\\+')}$`) }).click();
  await host.locator('label.choice', { hasText: color }).click();
  await host.locator('label.choice', { hasText: visibility }).click();
  await button(host, 'Create lobby').click();
  await host.getByRole('heading', { name: 'Waiting for an opponent' }).waitFor();
  return host.getByLabel('Invite link', { exact: true }).inputValue();
}

async function startGame(hostOptions, options) {
  const host = await visitor('/', hostOptions);
  const link = await createGame(host, options);
  const guest = await visitor(new URL(link).pathname);
  await button(guest, 'Join game').click();
  await Promise.all([host, guest].map((p) => p.locator('.clock').first().waitFor()));
  return [host, guest];
}

/** Plays moves such as "e2e4" alternately and waits until both sides have each one. */
async function playMoves(white, black, moves, already = 0) {
  for (const [i, m] of moves.entries()) {
    await play((already + i) % 2 ? black : white, m.slice(0, 2), m.slice(2, 4));
    await Promise.all([white, black].map((p) => p.locator('.move-row button.move').nth(already + i).waitFor()));
  }
}

test('invite link: name, colors, a game to mate, copying, rematch', { skip }, async () => {
  const host = await visitor();
  const link = await createGame(host);
  await button(host, 'Copy link').click();
  assert.equal(await clipboard(host), link);

  const guest = await visitor(new URL(link).pathname);
  await guest.getByText('You play Black').waitFor();
  await guest.getByLabel('Your name').fill('<b>Bob</b>');
  await button(guest, 'Join game').click();
  await host.getByText('<b>Bob</b>', { exact: true }).first().waitFor();
  await host.getByText('Make your first move').waitFor();

  await playMoves(host, guest, ['f2f3', 'e7e5', 'g2g4']);
  // Browsing back is not interrupted by a new move, and there is a way back.
  await host.keyboard.press('ArrowLeft');
  await host.keyboard.press('ArrowLeft');
  assert.equal(await host.locator('.move[aria-current]').textContent(), 'f3');
  await button(host, 'Back to the current position').waitFor();
  await play(guest, 'd8', 'h4');

  await host.getByRole('dialog').getByText('You lost').waitFor();
  await guest.getByRole('dialog').getByText('You won').waitFor();
  await guest.getByRole('dialog').getByText('By checkmate').waitFor();
  await guest.getByRole('dialog').getByRole('button', { name: 'Rematch' }).click();
  await host.getByRole('dialog').getByRole('button', { name: 'Accept rematch' }).click();
  await host.waitForURL((u) => u.href !== link);
  await host.getByText("Waiting for <b>Bob</b>'s first move").waitFor();
  await guest.getByText('Make your first move').waitFor();

  await host.goto(link);
  await host.getByText('You lost').waitFor();
  await button(host, 'Copy the game').click();
  await button(host, 'Copy PGN').click();
  const pgn = await clipboard(host);
  assert.match(pgn, /\[Black "<b>Bob<\/b>"\]/);
  assert.match(pgn, /1\. f3 e5 2\. g4 Qh4# 0-1/);
  await button(host, 'Copy FEN').click();
  assert.match(await clipboard(host), /^rnb1kbnr\/pppp1ppp\/8\/4p3\/6Pq\//);
  await button(host, 'Copy moves').click();
  assert.equal(await clipboard(host), '1. f3 e5 2. g4 Qh4#');

  await host.goto(`${server.url}/history`);
  await host.getByText('Lost', { exact: true }).waitFor();
  await host.getByRole('button', { name: /Analyse the game/ }).click();
  await host.waitForURL('**/analysis?*');
  await host.getByText('Black won. By checkmate').waitFor();
});

test('auto join pairs two players', { skip }, async () => {
  const [a, b] = [await visitor(), await visitor()];
  await a.getByRole('button', { name: /^Auto join/ }).click();
  await a.getByRole('heading', { name: 'Waiting for an opponent' }).waitFor();
  await b.getByRole('button', { name: /^Auto join/ }).click();
  await Promise.all([a, b].map((p) => p.locator('.clock').first().waitFor()));
  assert.equal(a.url(), b.url());
  // Before both have moved the game can be aborted.
  await button(a, 'Abort').click();
  await a.getByRole('dialog').getByRole('button', { name: 'Abort' }).click();
  await b.getByRole('dialog').getByText('Game aborted').waitFor();
});

test('the lobby lists games live; joining, watching, draw offers', { skip }, async () => {
  const guest = await visitor('/lobby');
  await guest.getByText('No open games right now').waitFor();
  const host = await visitor();
  const link = await createGame(host, { visibility: 'Public', time: '3+2' });
  await guest.locator('.lobby-row', { hasText: '3+2' }).getByRole('button', { name: /^Join/ }).click();
  await host.locator('.clock').first().waitFor();

  const watcher = await visitor(new URL(link).pathname);
  await watcher.getByText('Watching. White to move').waitFor();
  assert.equal(await button(watcher, 'Resign').count(), 0);

  await playMoves(host, guest, ['e2e4', 'e7e5']);
  await watcher.locator('.move', { hasText: 'e5' }).waitFor();
  const offer = async (page) => {
    await button(page, 'Draw').click();
    await button(page, 'Offer a draw').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Offer draw' }).click();
  };
  await offer(host);
  await button(guest, 'Decline').click();
  await host.getByText('You offered a draw').waitFor({ state: 'detached' });
  await playMoves(host, guest, ['g1f3', 'b8c6'], 2);
  await offer(host);
  await button(guest, 'Accept').click();
  for (const p of [host, guest, watcher]) await p.getByRole('dialog').getByText('By agreement').waitFor();

  const late = await visitor('/lobby');
  await late.getByText('No open games right now').waitFor();
});

test('threefold repetition is claimed with the next move', { skip }, async () => {
  const [white, black] = await startGame();
  await playMoves(white, black, ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1']);
  await button(black, 'Draw').click();
  await button(black, 'Claim a draw with my next move').click();
  await play(black, 'a7', 'a6'); // does not repeat anything, so it is refused and not played
  await black.getByText('does not complete a draw claim').waitFor();
  assert.equal(await black.locator('.move-row button.move').count(), 7);
  await play(black, 'f6', 'g8');
  await white.getByRole('dialog').getByText('By threefold repetition').waitFor();
});

test('a player who loses the connection can come back and resign', { skip }, async () => {
  const [white, black] = await startGame();
  await playMoves(white, black, ['d2d4', 'd7d5']);
  await black.reload();
  await black.locator('.move', { hasText: 'd5' }).waitFor();
  const url = black.url();
  await black.goto('about:blank');
  await white.getByText('Disconnected').waitFor();
  await black.goto(url);
  await white.getByText('Disconnected').waitFor({ state: 'hidden' });
  await button(black, 'Resign').click();
  await black.getByRole('dialog').getByRole('button', { name: 'Resign' }).click();
  await white.getByRole('dialog').getByText('You won').waitFor();
  await white.getByRole('dialog').getByText('By resignation').waitFor();
});

test('a move made while the connection is down is sent after reconnecting', { skip }, async () => {
  const host = await visitor();
  let down = false;
  const open = new Set();
  await host.routeWebSocket(/\/api\/games\//, (ws) => {
    if (down) { ws.close(); return; }
    ws.connectToServer();
    open.add(ws);
  });
  const link = await createGame(host);
  const guest = await visitor(new URL(link).pathname);
  await button(guest, 'Join game').click();
  await host.locator('.clock').first().waitFor();
  await playMoves(host, guest, ['e2e4', 'e7e5']);
  down = true;
  await Promise.all([...open].map((ws) => ws.close()));
  await host.getByText('Connection lost. Reconnecting').waitFor();
  await play(host, 'g1', 'f3');
  await host.getByText('You are offline').waitFor();
  down = false;
  await guest.locator('.move', { hasText: 'Nf3' }).waitFor();
  await host.locator('.move', { hasText: 'Nf3' }).waitFor();
  await host.getByText('Connection lost. Reconnecting').waitFor({ state: 'hidden' });
});

test('a cancelled invitation says so, and an unknown address is a 404', { skip }, async () => {
  const host = await visitor();
  const link = await createGame(host);
  const guest = await visitor(new URL(link).pathname);
  await button(guest, 'Join game').waitFor();
  await button(host, 'Cancel game').click();
  await host.getByRole('dialog').getByRole('button', { name: 'Cancel game' }).click();
  for (const p of [host, guest]) await p.getByRole('heading', { name: 'This game was closed' }).waitFor();
  await guest.goto(`${server.url}/game/nosuchgame`);
  await guest.getByRole('heading', { name: 'Game not found' }).waitFor();
  await guest.goto(`${server.url}/nowhere`);
  await guest.getByRole('heading', { name: 'Page not found' }).waitFor();
});

test('analysis: paste, errors, navigate, change, undo, reset', { skip }, async () => {
  const page = await visitor('/analysis');
  const load = async (text) => { await page.getByLabel('Load a game or position').fill(text); await button(page, 'Load').click(); };
  await load('1. e4 e5 2. Ke3');
  await page.getByText(/can't be read: .*Ke3/).waitFor();
  await load('hello there');
  await page.locator('.form-error', { hasText: /\w/ }).waitFor();
  await load('[White "Ann"]\n[Black "Ben"]\n\n1. e4 {best} e5 (1... c5) 2. Nf3 Nc6 1/2-1/2');
  await page.getByText('Ann', { exact: true }).waitFor();
  assert.equal(await page.locator('.move-row button.move').count(), 4);
  await page.locator('h1').first().focus();
  await page.keyboard.press('ArrowUp');
  await play(page, 'd2', 'd4');
  await page.getByText('The moves after this one were replaced').waitFor();
  assert.deepEqual(await page.locator('.move-row button.move').allTextContents(), ['d4']);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.locator('.move-row button.move').count(), 4);
  await page.reload();
  await page.getByText('Ann', { exact: true }).waitFor();

  const fen = '4k3/8/8/8/8/8/4P3/4K3 b - - 0 7';
  await load(fen);
  await page.getByText('Black to move').waitFor();
  await button(page, 'Copy FEN').click();
  assert.equal(await clipboard(page), fen);
  await play(page, 'e8', 'e7');
  await play(page, 'e2', 'e4');
  assert.equal(await page.locator('.moves').textContent(), '7.…Ke78.e4');
  await page.locator('.actions').getByRole('button', { name: 'Undo' }).click();
  await button(page, 'Copy PGN').click();
  assert.match(await clipboard(page), /\[FEN "4k3[^\]]+\]\s+7\.\.\. Ke7 \*/);
  await button(page, 'Reset').click();
  await page.getByText('White to move').waitFor();
});

test('sign up, settings follow the account, history, log out', { skip }, async () => {
  const ann = await visitor();
  await ann.getByRole('button', { name: /^Guest:/ }).click();
  await ann.getByText("can't be reset").waitFor();
  await ann.getByLabel('Username').fill('ann_1');
  await ann.getByLabel('Password').fill('short');
  await button(ann, 'Create account').click();
  await ann.locator('.dialog .form-error', { hasText: 'password' }).waitFor();
  await ann.getByLabel('Password').fill('correct horse');
  await button(ann, 'Create account').click();
  await ann.getByRole('button', { name: 'Account: ann_1' }).waitFor();

  const saved = ann.waitForResponse((r) => r.url().endsWith('/api/settings') && r.request().method() === 'PUT' && r.request().postData().includes('"boardTheme":"blue"'));
  await ann.evaluate(async () => (await import('/js/settings.js')).updateSettings({ boardTheme: 'blue' }));
  await saved;

  const link = await createGame(ann, { color: 'Black' });
  const guest = await visitor(new URL(link).pathname);
  await button(guest, 'Join game').click();
  await ann.locator('.clock').first().waitFor();
  await playMoves(guest, ann, ['e2e4', 'e7e5']);
  await button(guest, 'Resign').click();
  await guest.getByRole('dialog').getByRole('button', { name: 'Resign' }).click();
  await ann.getByRole('dialog').getByText('You won').waitFor();
  await ann.goto(`${server.url}/history`);
  await ann.getByText('Won', { exact: true }).waitFor();
  assert.deepEqual(await ann.locator('.stat strong').allTextContents(), ['1', '0', '0']);
  await ann.getByRole('button', { name: /^Copy PGN/ }).click();
  assert.match(await clipboard(ann), /\[Black "ann_1"\]/);

  await ann.getByRole('button', { name: 'Account: ann_1' }).click();
  await button(ann, 'Log out').click();
  await ann.getByText('kept in this browser only').waitFor();

  const elsewhere = await visitor();
  await elsewhere.getByRole('button', { name: /^Guest:/ }).click();
  await elsewhere.locator('label.choice', { hasText: 'Log in' }).click();
  await elsewhere.getByLabel('Username').fill('ann_1');
  await elsewhere.getByLabel('Password').fill('correct horse');
  await button(elsewhere, 'Log in').click();
  await elsewhere.getByRole('button', { name: 'Account: ann_1' }).waitFor();
  assert.equal(await elsewhere.evaluate(async () => (await import('/js/settings.js')).getSettings().boardTheme), 'blue');
});

test('phone: the board, both clocks and the buttons fit on one screen', { skip }, async () => {
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
  const [white] = await startGame(phone);
  const board = await white.locator('.game-board').boundingBox();
  assert.equal(Math.round(board.width), 390);
  for (const el of [...await white.locator('.clock').all(), button(white, 'Abort'), button(white, 'Settings').last()]) {
    const box = await el.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 844, 'visible without scrolling');
  }
  assert.ok(await white.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
});
