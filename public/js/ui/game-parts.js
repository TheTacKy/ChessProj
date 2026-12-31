// Pieces of interface that the game and analysis screens share.

import { h, icon, fill } from './dom.js';
import { Chess } from '../shared/chess.js';
import { colorName, other } from './format.js';
import { formatSan, getSettings, pieceUrl } from '../settings.js';

/** The clickable list of moves with first/previous/next/last buttons. Plies count from 0, the start. */
export function createMoveList({ onSelect }) {
  const list = h('ol', { class: 'moves', 'aria-label': 'Moves', tabindex: 0 });
  const button = (name, label, step) => h('button', { 'aria-label': label, title: label, onClick: () => onSelect(step(shown.ply, shown.moves.length)) }, icon(name));
  const first = button('first', 'First position', () => 0);
  const prev = button('prev', 'Previous move', (ply) => ply - 1);
  const next = button('next', 'Next move', (ply) => ply + 1);
  const last = button('last', 'Latest position', (_ply, count) => count);
  const el = h('div', { class: 'moves-panel' }, list, h('div', { class: 'move-nav' }, first, prev, next, last));
  let shown = { moves: [], ply: 0 };
  // The list shrinks when a notice or menu opens next to it.
  new ResizeObserver(() => keepInView(list.querySelector('[aria-current]'))).observe(list);

  function update(moves, ply, startFen, emptyText = 'No moves yet.') {
    shown = { moves, ply };
    first.disabled = prev.disabled = ply <= 0;
    next.disabled = last.disabled = ply >= moves.length;
    if (!moves.length) { fill(list, h('li', { class: 'moves-empty' }, emptyText)); return; }
    const parts = startFen.split(' ');
    let number = Number(parts[5]) || 1;
    const hadFocus = list.contains(document.activeElement) && document.activeElement !== list;
    const rows = [];
    const blackFirst = parts[1] === 'b';
    for (let i = blackFirst ? -1 : 0; i < moves.length; i += 2, number++) {
      rows.push(h('li', { class: 'move-row' }, h('span', { class: 'move-no' }, `${number}.`),
        i < 0 ? h('span', { class: 'move', 'aria-hidden': 'true' }, '…') : moveButton(moves, i),
        i + 1 < moves.length && moveButton(moves, i + 1)));
    }
    fill(list, rows);
    keepInView(list.querySelector('[aria-current]'));
    if (hadFocus) (list.querySelector('[aria-current]') ?? list).focus({ preventScroll: true });
  }

  function moveButton(moves, i) {
    const color = moves[i].color;
    return h('button', {
      class: 'move', 'aria-current': i + 1 === shown.ply ? 'true' : null, tabindex: i + 1 === shown.ply ? 0 : -1,
      'aria-label': `${colorName(color)} ${moves[i].san}`, onClick: () => onSelect(i + 1),
    }, formatSan(moves[i].san, color));
  }

  // scrollIntoView would also scroll the page on phones, so move only the list itself.
  function keepInView(current) {
    if (!current) { list.scrollTo(0, 0); return; }
    const box = list.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop += item.top - box.top - 8;
    if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom + 8;
    if (item.left < box.left + 30) list.scrollLeft += item.left - box.left - 60;
    if (item.right > box.right) list.scrollLeft += item.right - box.right + 40;
  }

  return { el, update };
}

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const ORDER = ['p', 'n', 'b', 'r', 'q'];
const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };

/** Fills `el` with what `color` has captured in `moves`, and the material lead on the board. */
export function renderCaptured(el, moves, fen, color) {
  if (!getSettings().showCaptured) { fill(el); return; }
  const taken = moves.filter((m) => m.captured && m.color === color).map((m) => m.captured).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  let lead = 0;
  for (const ch of fen.split(' ')[0]) {
    const value = VALUE[ch.toLowerCase()];
    if (value) lead += (ch < 'a') === (color === 'w') ? value : -value;
  }
  const counts = ORDER.map((t) => [t, taken.filter((x) => x === t).length]).filter(([, n]) => n);
  const words = counts.map(([t, n]) => `${n} ${PIECE_NAME[t]}${n > 1 ? 's' : ''}`).join(', ');
  fill(el,
    words && h('span', { class: 'sr-only' }, `Captured: ${words}. `),
    taken.map((t, i) => h('img', { src: pieceUrl(other(color), t), alt: '', class: i && taken[i - 1] !== t ? 'gap' : null })),
    lead > 0 && h('b', null, `+${lead}`));
}

/** Clicking the board must not move keyboard focus there: the arrow keys would stop browsing moves. */
export function boardBox() {
  return h('div', {
    class: 'game-board', dataset: { board: '' },
    onMousedown: (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      document.activeElement?.blur();
    },
  });
}

/** Arrow keys step through the game and "f" flips, except while typing, in a dialog or on the board. */
export function bindKeys({ step, first, last, flip }) {
  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]') || e.target.closest?.('input, textarea, select, [data-board]')) return;
    const action = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: first, ArrowDown: last, Home: first, End: last, f: flip }[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

/** Replays {from,to,promotion}[] or SAN[] from a position. Returns the game; stops at an illegal move. */
export function replay(moves, startFen) {
  const chess = new Chess(startFen);
  for (const m of moves) if (!chess.move(typeof m === 'string' ? m : { from: m.from, to: m.to, promotion: m.promotion })) break;
  return chess;
}
