import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const PUBLIC = new URL('../../public', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function playwright() {
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    return createRequire(path.join(root, 'x.js'))('playwright');
  } catch { return null; }
}
const pw = playwright();

let server, browser, page, errors;

test.describe('board in a browser', { skip: !pw && 'Playwright is not installed globally' }, () => {
  test.before(async () => {
    server = http.createServer(async (req, res) => {
      const { pathname } = new URL(req.url, 'http://x');
      try {
        const body = await fs.readFile(path.join(PUBLIC, path.normalize(pathname)));
        res.writeHead(200, { 'content-type': TYPES[path.extname(pathname)] ?? 'text/plain' }).end(body);
      } catch { res.writeHead(404).end(); }
    });
    await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
    browser = await pw.chromium.launch({ headless: true });
  });
  test.after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  });
  test.beforeEach(() => open());
  test.afterEach(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });

  async function open({ query = '', ...options } = {}) {
    await page?.context().close().catch(() => {});
    const context = await browser.newContext({ viewport: { width: 800, height: 700 }, ...options });
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() === 404 && !r.url().includes('favicon')) errors.push(r.url()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/dev/board.html${query}`);
    await page.waitForFunction(() => window.ready);
  }

  const center = async (sq) => {
    const box = await page.locator(`.cb-sq[data-sq="${sq}"]`).first().boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const click = async (sq, options) => page.mouse.click(...await center(sq), options);
  const pick = async (sq) => { await page.mouse.move(...await center(sq)); await page.mouse.down(); };
  const moveTo = async (sq) => page.mouse.move(...await center(sq), { steps: 4 });
  const drag = async (from, to) => { await pick(from); await moveTo(to); await page.mouse.up(); };
  const moves = () => page.evaluate(() => window.moves);
  const pieceOn = (sq) => page.evaluate((s) => document.querySelector(`.cb-piece[data-sq="${s}"]`)?.dataset.piece ?? null, sq);
  const count = (selector) => page.locator(selector).count();
  const set = (patch) => page.evaluate((p) => { window.settings.updateSettings(p); }, patch);
  const position = (fen, options) => page.evaluate(([f, o]) => window.board.setPosition(f, o), [fen, options]);
  /** Play a move from the shown position the way the server would and send the result to the board. */
  const serve = (...sans) => page.evaluate((list) => {
    window.game ??= new window.Chess();
    let m;
    for (const san of list) m = window.game.move(san);
    window.board.setPosition(window.game.fen(), { lastMove: { from: m.from, to: m.to } });
  }, sans);

  test('drag moves a piece, shown at once; an illegal drop returns it', async () => {
    await drag('e2', 'e4');
    assert.deepEqual(await moves(), [{ from: 'e2', to: 'e4' }]);
    assert.equal(await pieceOn('e4'), 'wp');
    await page.evaluate(() => window.board.cancelPending());
    assert.equal(await pieceOn('e2'), 'wp');
    await drag('e2', 'e5');
    assert.equal((await moves()).length, 1);
    assert.deepEqual(await page.evaluate(() => window.illegal), [{ from: 'e2', to: 'e5' }]);
    assert.equal(await pieceOn('e2'), 'wp');
  });

  test('click-click moves, shows dots, reselects and deselects', async () => {
    await click('g1');
    assert.equal(await count('.cb-dot'), 2);
    await click('b1');
    assert.equal(await count('.cb-selected[data-sq="b1"]'), 1);
    await click('b1');
    assert.equal(await count('.cb-selected'), 0);
    await click('b1');
    await click('c3');
    assert.deepEqual(await moves(), [{ from: 'b1', to: 'c3' }]);
  });

  test('input method limits clicking and dragging', async () => {
    await set({ inputMethod: 'click' });
    await drag('e2', 'e4');
    assert.deepEqual(await moves(), []);
    await page.keyboard.press('Escape');
    await set({ inputMethod: 'drag' });
    await click('e2');
    await click('e4');
    assert.deepEqual(await moves(), []);
    await drag('e2', 'e4');
    assert.equal((await moves()).length, 1);
  });

  test('promotion picker, its cancel, and auto-queen', async () => {
    const fen = '1n5k/P7/8/8/8/8/8/K7 w - - 0 1';
    await position(fen);
    await drag('a7', 'b8');
    assert.equal(await count('.cb-promo'), 1);
    const [picker, square] = [await page.locator('.cb-promo').boundingBox(), await page.locator('[data-sq="b8"].cb-sq').boundingBox()];
    assert.ok(Math.abs(picker.x - square.x) < 1 && Math.abs(picker.y - square.y) < 1);
    await position(fen); // an unrelated server message must not close it
    await page.keyboard.press('Escape');
    assert.equal(await count('.cb-promo'), 0);
    assert.equal(await pieceOn('a7'), 'wp');
    await click('a7');
    await click('a8');
    await page.locator('.cb-promo [data-type="n"]').click();
    assert.deepEqual(await moves(), [{ from: 'a7', to: 'a8', promotion: 'n' }]);
    assert.equal(await pieceOn('a8'), 'wn');
    await set({ autoQueen: true });
    await position('8/P6k/8/8/8/8/8/K7 w - - 0 1');
    await drag('a7', 'a8');
    assert.deepEqual((await moves())[1], { from: 'a7', to: 'a8', promotion: 'q' });
  });

  test('castling by two squares and onto the rook', async () => {
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    await position(fen);
    await drag('e1', 'g1');
    assert.equal(await pieceOn('f1'), 'wr');
    await page.evaluate(() => window.board.cancelPending());
    await drag('e1', 'a1');
    assert.equal(await pieceOn('d1'), 'wr');
    await page.evaluate(() => window.board.cancelPending());
    await click('e1');
    await click('h1'); // a click selects the rook instead
    assert.equal(await count('.cb-selected[data-sq="h1"]'), 1);
    assert.deepEqual(await moves(), [{ from: 'e1', to: 'g1' }, { from: 'e1', to: 'c1' }]);
  });

  test('premove queue plays one at a time and shows ahead', async () => {
    await drag('e2', 'e4');
    await serve('e4');
    await drag('f1', 'c4');
    await drag('d1', 'h5');
    await click('h5');
    await click('f7'); // a queued piece can be queued again
    assert.equal(await pieceOn('f7'), 'wq');
    assert.equal((await moves()).length, 1);
    await serve('e5');
    assert.deepEqual((await moves())[1], { from: 'f1', to: 'c4' });
    await serve('Bc4');
    assert.equal(await pieceOn('f7'), 'wq');
    await serve('Nc6');
    await serve('Qh5');
    await serve('Nf6');
    assert.deepEqual((await moves()).slice(2), [{ from: 'd1', to: 'h5' }, { from: 'h5', to: 'f7' }]);
    assert.equal(await count('.cb-premove'), 0);
  });

  test('an illegal premove clears the queue; right-click and Escape cancel it', async () => {
    await serve('e4');
    await drag('e4', 'd5');
    await drag('d5', 'd6');
    await serve('e5');
    assert.deepEqual(await moves(), []);
    assert.equal(await count('.cb-premove'), 0);
    assert.equal(await pieceOn('e4'), 'wp');
    await serve('Nf3');
    await drag('f3', 'e5');
    await click('a5', { button: 'right' });
    assert.equal(await count('.cb-premove'), 0);
    await drag('f3', 'e5');
    await page.keyboard.press('Escape');
    assert.equal(await count('.cb-premove'), 0);
    await set({ premoves: false });
    await drag('f3', 'e5');
    assert.equal(await count('.cb-premove'), 0);
  });

  test('a new position mid-drag keeps the drag, and the drop is judged by it', async () => {
    await serve('e4');
    await pick('g1');
    await moveTo('f4');
    await serve('e5');
    assert.equal(await count('.cb-dragging'), 1);
    await moveTo('f3');
    await page.mouse.up();
    assert.deepEqual(await moves(), [{ from: 'g1', to: 'f3' }]);
    await serve('Nf3');
    await pick('e4');
    await moveTo('d5');
    await position('rnbqkbnr/pppp1ppp/8/8/4p3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3'); // the piece is gone
    assert.equal(await count('.cb-dragging'), 0);
    await page.mouse.up();
    assert.equal((await moves()).length, 1);
  });

  test('flipped board', async () => {
    await page.evaluate(() => { window.board.setOrientation('b'); window.board.setPlayable('b'); });
    await serve('e4');
    const [h1, a8] = [await center('h1'), await center('a8')];
    assert.ok(h1[0] < a8[0] && h1[1] < a8[1]);
    await drag('e7', 'e5');
    assert.deepEqual(await moves(), [{ from: 'e7', to: 'e5' }]);
  });

  test('confirm mode sends only after confirmation', async () => {
    await set({ confirmMove: true });
    await drag('e2', 'e4');
    assert.deepEqual(await moves(), []);
    assert.equal(await pieceOn('e4'), 'wp');
    await page.locator('.cb-confirm-no').click();
    assert.equal(await pieceOn('e2'), 'wp');
    await click('e2');
    await click('e4');
    await page.keyboard.press('Enter');
    assert.deepEqual(await moves(), [{ from: 'e2', to: 'e4' }]);
  });

  test('keyboard play, labels and announcements', async () => {
    await page.locator('.cb-sq[data-sq="e2"]').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'e4, empty, can move here');
    await page.keyboard.press(' ');
    assert.deepEqual(await moves(), [{ from: 'e2', to: 'e4' }]);
    await serve('e4');
    await serve('d5');
    assert.equal(await page.locator('.cb-live').textContent(), 'Black pawn d7 to d5');
    assert.equal(await count('.cb-sq[tabindex="0"]'), 1);
  });

  test('right-drag draws arrows, a left click clears them, view-only accepts no moves', async () => {
    await page.mouse.move(...await center('g1'));
    await page.mouse.down({ button: 'right' });
    await moveTo('f3');
    await page.mouse.up({ button: 'right' });
    await click('e5', { button: 'right' });
    assert.equal(await count('.cb-arrows > *'), 2);
    await page.evaluate(() => window.board.setPlayable(null));
    await click('e5');
    assert.equal(await count('.cb-arrows > *'), 0);
    await drag('e2', 'e4');
    assert.deepEqual(await moves(), []);
  });

  test('right-click during a drag cancels it', async () => {
    await pick('e2');
    await moveTo('e4');
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    await page.mouse.up();
    assert.deepEqual(await moves(), []);
    assert.equal(await pieceOn('e2'), 'wp');
  });

  test('touch drag at phone width neither scrolls nor widens the page', async () => {
    await open({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });
    const cdp = await page.context().newCDPSession(page);
    const touch = async (type, sq) => {
      const [x, y] = sq ? await center(sq) : [];
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: sq ? [{ x, y }] : [] });
    };
    await touch('touchStart', 'h2');
    await touch('touchMove', 'h3');
    await touch('touchMove', 'h4');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    await touch('touchEnd');
    assert.deepEqual(await moves(), [{ from: 'h2', to: 'h4' }]);
  });

  test('settings change the board without moving it; destroy removes everything', async () => {
    const before = await page.locator('.cb-root').boundingBox();
    await set({ boardTheme: 'walnut', pieceSet: 'pixel', coordinates: 'outside', pageTheme: 'paper' });
    assert.deepEqual(await page.locator('.cb-root').boundingBox(), before);
    assert.match(await page.locator('.cb-piece').first().getAttribute('style'), /pixel/);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), '#f3ead9');
    await page.evaluate(() => window.board.destroy());
    await set({ boardTheme: 'green' });
    await page.keyboard.press('Escape');
    assert.equal(await count('.cb-root'), 0);
  });

  test('settings panel changes, persists and syncs settings', async () => {
    await open({ query: '?panel' });
    await page.getByRole('radio', { name: 'Marble' }).check();
    await page.getByRole('switch', { name: 'Confirm every move' }).check();
    assert.equal(await page.locator('.cb-root').getAttribute('data-board-theme'), 'marble');
    await page.reload();
    await page.waitForFunction(() => window.ready);
    assert.ok(await page.getByRole('radio', { name: 'Marble' }).isChecked());
    await page.evaluate(() => window.settings.replaceSettings({ boardTheme: 'ice' }));
    assert.ok(await page.getByRole('radio', { name: 'Ice' }).isChecked());
    assert.ok(!await page.getByRole('switch', { name: 'Confirm every move' }).isChecked());
    await page.evaluate(() => window.cleanup());
    assert.equal(await page.evaluate(() => document.querySelector('#panel').childElementCount), 0);
  });

  test('every sound theme plays every sound without error', async () => {
    await page.mouse.click(5, 5);
    await page.evaluate(() => {
      for (const { id } of window.settings.SOUND_THEMES) {
        window.settings.updateSettings({ soundTheme: id });
        for (const s of ['move', 'capture', 'castle', 'check', 'promote', 'gameStart', 'gameEnd', 'lowTime', 'illegal', 'notify']) window.playSound(s);
      }
    });
  });
});
