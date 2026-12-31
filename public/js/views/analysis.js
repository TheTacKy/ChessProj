// Free board for both colors, with PGN and FEN in and out.

import { api, ApiError } from '../api.js';
import { h, icon, fill, copyText, toast, announce } from '../ui/dom.js';
import { colorName, movesText, pgnHeaders, resultText } from '../ui/format.js';
import { bindKeys, boardBox, createMoveList, renderCaptured, replay } from '../ui/game-parts.js';
import { recentGames } from '../ui/recent.js';
import { openSettings, setTitle } from '../ui/router.js';
import { START_FEN, Chess } from '../shared/chess.js';
import { Board } from '../board.js';
import { subscribe } from '../settings.js';

const looksLikeFen = (text) => /^\s*[pnbrqk1-8]+(\/[pnbrqk1-8]+){7}(\s|$)/i.test(text);

export async function mount(root, { query, state: saved }) {
  setTitle('Analysis');

  let game = new Chess(); // the whole line; `ply` is the position on screen
  let headers = {};
  let result = null;
  let ply = 0;
  let flipped = !!saved?.flipped;
  let startFen = START_FEN;

  let problem = null;
  if (saved?.pgn) loadText(saved.pgn, { quiet: true, at: saved.ply });
  else if (query.get('fen')) loadText(query.get('fen'), { quiet: true });
  else if (query.get('game')) await loadGame(query.get('game'));

  const boardEl = boardBox();
  const title = { w: h('span'), b: h('span') };
  const captured = { w: h('div', { class: 'captured' }), b: h('div', { class: 'captured' }) };
  const bars = {};
  for (const c of ['w', 'b']) bars[c] = h('div', { class: 'player' }, h('div', { class: 'player-id' }, h('div', { class: 'player-name' }, h('span', { hidden: true }), title[c]), captured[c]));
  const boardCol = h('div', { class: 'game-board-col' });
  const status = h('strong');
  const moves = createMoveList({ onSelect: goTo });
  const input = h('textarea', { id: 'paste', class: 'code-area', rows: 4, spellcheck: 'false', placeholder: '1. e4 e5 2. Nf3 …' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const undoBtn = h('button', { class: 'btn', onClick: undo }, icon('undo'), 'Undo');

  fill(root,
    h('h1', { class: 'sr-only', tabindex: -1 }, 'Analysis board'),
    h('div', { class: 'game' },
      boardCol,
      h('div', { class: 'game-side' },
        h('div', { class: 'panel game-status' }, status),
        moves.el,
        h('div', { class: 'actions' },
          undoBtn,
          h('button', { class: 'btn', onClick: reset }, icon('reset'), 'Reset'),
          h('button', { class: 'btn', onClick: flip }, icon('flip'), 'Flip'),
          h('button', { class: 'btn', 'aria-label': 'Settings', onClick: openSettings }, icon('settings'))),
        h('div', { class: 'copy-menu' },
          h('button', { class: 'btn', onClick: () => copyText(pgn(), 'PGN') }, 'Copy PGN'),
          h('button', { class: 'btn', onClick: () => copyText(at(ply).fen(), 'FEN') }, 'Copy FEN'),
          h('button', { class: 'btn', onClick: () => copyText(movesText(game.history(), startFen), 'Moves') }, 'Copy moves')),
        h('form', { class: 'panel analysis-tools', onSubmit: (e) => { e.preventDefault(); loadText(input.value); } },
          h('div', { class: 'field' }, h('label', { for: 'paste' }, 'Load a game or position'), input),
          h('p', { class: 'muted small' }, 'Paste PGN, a list of moves, or a FEN position.'),
          error,
          h('button', { class: 'btn btn-primary' }, 'Load')))));

  const board = new Board(boardEl, { onMove });
  const at = (n) => replay(game.history().slice(0, n), startFen);

  function onMove(move) {
    const following = game.history()[ply];
    if (following && following.from === move.from && following.to === move.to && (following.promotion ?? null) === (move.promotion ?? null)) { goTo(ply + 1, true); return; }
    const before = snapshot();
    const cut = game.history().length > ply;
    if (cut) game = at(ply);
    if (!game.move(move)) { game = before.game; show(); return; }
    result = null;
    goTo(ply + 1, true);
    if (cut) toast('The moves after this one were replaced', { action: 'Undo', onAction: () => restore(before) });
  }

  function snapshot() { return { game, headers, result, ply, startFen }; }
  function restore(s) { ({ game, headers, result, ply, startFen } = s); show(); }

  function goTo(n, sound = false) {
    const target = Math.max(0, Math.min(game.history().length, n));
    if (target === ply && !sound) return;
    ply = target;
    show({ sound: true });
  }

  function undo() {
    if (!ply) return;
    game = at(ply - 1);
    result = null;
    ply--;
    show();
  }

  function reset() {
    const before = snapshot();
    game = new Chess();
    startFen = START_FEN;
    headers = {};
    result = null;
    ply = 0;
    show();
    if (before.game.history().length) toast('Board reset', { action: 'Undo', onAction: () => restore(before) });
  }

  function flip() { flipped = !flipped; layout(); }

  function layout() {
    const bottom = flipped ? 'b' : 'w';
    fill(boardCol, bars[flipped ? 'w' : 'b'], boardEl, bars[bottom]);
    board.setOrientation(bottom);
  }

  function show({ sound = false, animate = true } = {}) {
    const history = game.history();
    const now = at(ply);
    const last = history[ply - 1];
    board.setPosition(now.fen(), { lastMove: last && { from: last.from, to: last.to }, sound, animate });
    moves.update(history, ply, startFen, 'Move the pieces for both sides, or load a game below.');
    for (const c of ['w', 'b']) {
      title[c].textContent = headers[c === 'w' ? 'White' : 'Black']?.replace(/^\?$/, '') || colorName(c);
      renderCaptured(captured[c], history.slice(0, ply), now.fen(), c);
    }
    undoBtn.disabled = ply === 0;
    const s = now.status();
    status.textContent = s.over
      ? Object.values(resultText(s)).join('. ')
      : ply === history.length && result && result !== '*'
        ? `Game over: ${result.replace('1/2-1/2', '½–½').replace('-', '–')}`
        : `${colorName(now.turn)} to move${now.inCheck() ? ', in check' : ''}${now.claimableDraw() ? '. A draw can be claimed' : ''}`;
    if (s.over) announce(status.textContent);
    // Survives a refresh and the back button.
    window.history.replaceState({ pgn: pgn(), ply, flipped }, '');
  }

  function pgn() {
    const s = game.status();
    return game.pgn({ ...pgnHeaders({ result: s.over ? s.result : result ?? '*', reason: null, base: 0, inc: 0 }), Event: 'Analysis', TimeControl: '?', Termination: undefined, ...headers, Result: s.over ? s.result : result ?? '*' });
  }

  function loadText(text, { quiet = false, at: position } = {}) {
    text = text.trim();
    const fail = (message) => { if (quiet) problem = message; else { error.textContent = message; input.focus(); } };
    if (!text) { fail('Paste a PGN or a FEN first.'); return; }
    try {
      if (looksLikeFen(text)) {
        game = new Chess(text);
        headers = {};
        result = null;
        startFen = game.fen();
      } else {
        const loaded = Chess.fromPgn(text);
        if (!loaded.game.history().length && !loaded.headers.FEN) throw new Error('There are no chess moves in this text.');
        ({ game, headers, result } = loaded);
        startFen = loaded.headers.FEN ? new Chess(loaded.headers.FEN).fen() : START_FEN;
      }
    } catch (err) {
      fail(`${err.message.replace(/^Invalid (PGN|FEN): /, (_, kind) => `This ${kind} can't be read: `).replace(/\.?$/, '.')}`);
      return;
    }
    ply = Math.min(position ?? game.history().length, game.history().length);
    if (quiet) return;
    error.textContent = '';
    input.value = '';
    show({ animate: false });
    toast(game.history().length ? 'Game loaded' : 'Position loaded');
    if (window.matchMedia('(max-width: 860px)').matches) window.scrollTo(0, 0);
  }

  async function loadGame(id) {
    try {
      const s = await api.game(id);
      const names = { white: s.players.w?.name, black: s.players.b?.name };
      if (s.status === 'active') { problem = 'That game is still being played. You can analyse it when it is over.'; return; }
      game = replay(s.moves, START_FEN);
      result = s.result;
      headers = pgnHeaders({ ...names, result: s.result, reason: s.reason, base: s.base, inc: s.inc, date: s.endedAt });
      ply = game.history().length;
      flipped = s.you === 'b';
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      const kept = recentGames().find((g) => g.id === id);
      if (kept) { loadText(kept.pgn, { quiet: true }); return; }
      problem = err.status === 404 || err.status === 410 ? 'That game is no longer available.' : err.message;
    }
  }

  // Pasting anywhere on the page loads the game, unless the text is going into a field.
  const onPaste = (e) => {
    if (e.target.closest?.('input, textarea') || document.querySelector('dialog[open]')) return;
    const text = e.clipboardData?.getData('text');
    if (text?.trim()) { e.preventDefault(); input.value = text; loadText(text); }
  };
  document.addEventListener('paste', onPaste);
  const offKeys = bindKeys({ step: (d) => goTo(ply + d), first: () => goTo(0), last: () => goTo(game.history().length), flip });
  const offSettings = subscribe(() => show({ animate: false }));

  layout();
  board.setPlayable('both');
  show({ animate: false });
  if (problem) toast(problem, { error: true });

  return { destroy() { offKeys(); offSettings(); document.removeEventListener('paste', onPaste); board.destroy(); } };
}
