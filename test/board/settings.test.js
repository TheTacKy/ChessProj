import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BOARD_THEMES, DEFAULTS, PAGE_THEMES, PIECE_SETS, formatSan, getSettings, pieceUrl,
  replaceSettings, resetSettings, showTenths, subscribe, updateSettings,
} from '../../public/js/settings.js';

const publicDir = new URL('../../public', import.meta.url).pathname;

test.beforeEach(() => resetSettings());

test('replaceSettings turns anything into a complete valid object', () => {
  for (const junk of [null, undefined, 7, 'x', [], [1], {}, { nope: 1 }, JSON.parse('{"__proto__":{"muted":true}}')]) {
    assert.deepEqual(replaceSettings(junk), DEFAULTS);
  }
  const bad = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, { evil: true }]));
  assert.deepEqual(replaceSettings(bad), DEFAULTS);
  const s = replaceSettings({
    boardTheme: 'green', pieceSet: '../../x', volume: 4, lowTimeSeconds: NaN, muted: 'yes', zenMode: true,
    customLight: 'red;background:url(x)', customDark: '#ABCDEF', animation: ['fast'], extra: 1,
  });
  assert.deepEqual(s, { ...DEFAULTS, boardTheme: 'green', zenMode: true, customDark: '#ABCDEF' });
});

test('updateSettings keeps the current value when the new one is invalid', () => {
  updateSettings({ boardTheme: 'ice' });
  updateSettings({ boardTheme: 'nope', volume: 0, unknown: 1 });
  assert.equal(getSettings().boardTheme, 'ice');
  assert.equal(getSettings().volume, 0);
  assert.equal('unknown' in getSettings(), false);
  assert.throws(() => { 'use strict'; getSettings().volume = 1; });
});

test('subscribers learn what changed and from where, and only on real changes', () => {
  const seen = [];
  const off = subscribe((s, info) => seen.push([s.boardTheme, info]));
  updateSettings({ boardTheme: 'blue' });
  updateSettings({ boardTheme: 'blue' });
  replaceSettings({ boardTheme: 'rose' });
  resetSettings();
  off();
  updateSettings({ boardTheme: 'blue' });
  const info = (source) => ({ source, changed: ['boardTheme'] });
  assert.deepEqual(seen, [['blue', info('update')], ['rose', info('replace')], ['classic', info('reset')]]);
});

test('every piece set has all twelve images and every theme has its CSS', () => {
  for (const { id } of PIECE_SETS) {
    for (const c of 'wb') for (const t of 'kqrbnp') assert.ok(fs.existsSync(publicDir + pieceUrl(c, t, id)), `${id} ${c}${t}`);
  }
  const css = fs.readFileSync(`${publicDir}/css/board.css`, 'utf8');
  for (const { id } of BOARD_THEMES) if (id !== 'classic' && id !== 'custom') assert.ok(css.includes(`[data-board-theme="${id}"] {`), id);
  for (const { id } of PAGE_THEMES) if (id !== 'default') assert.ok(css.includes(`html[data-page-theme="${id}"]`), id);
});

test('helpers', () => {
  assert.equal(formatSan('Nxe8=Q+', 'b', 'figurines'), '♞\uFE0Exe8=♛\uFE0E+');
  assert.equal(formatSan('O-O', 'w', 'figurines'), 'O-O');
  assert.equal(formatSan('Nf3', 'w', 'letters'), 'Nf3');
  assert.deepEqual([showTenths(19_999, 'low'), showTenths(20_000, 'low'), showTenths(1, 'never'), showTenths(1e6, 'always')], [true, false, false, true]);
});
