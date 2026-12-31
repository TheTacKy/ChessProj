// Settings panel with a live preview board. The controls are built once and then kept in step
// with the store, so a change made elsewhere (another tab, the server) shows up here too.
import { Chess } from './shared/chess.js';
import { Board } from './board.js';
import { playSound } from './sound.js';
import {
  ARROW_COLORS, BOARD_THEMES, PAGE_THEMES, PIECE_SETS, SOUND_THEMES,
  getSettings, pieceUrl, resetSettings, subscribe, updateSettings,
} from './settings.js';

// A few moves in, White to move, with captures, castling and recaptures to try.
const PREVIEW_FEN = 'r1bqk2r/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 0 6';

let nextId = 0;

/** h('label', {class:'x', onclick:fn}, child, ...): text children are never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v !== undefined) node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function boardThumb(props, count) {
  const cells = Array.from({ length: count }, (_, i) => {
    const cell = h('span', { class: `cb-sq ${i % 2 ? 'cb-dark' : 'cb-light'}` });
    cell.style.setProperty('--c', (i % 3) * 2);
    cell.style.setProperty('--r', Math.floor(i / 3) * 3);
    return cell;
  });
  return [h('span', { class: `sp-thumb sp-board${count === 6 ? ' sp-four' : ''}`, 'aria-hidden': 'true', ...props }, ...cells), cells];
}

export function renderSettingsPanel(container) {
  const uid = `sp${++nextId}`;
  const syncs = []; // each puts the stored value into its control
  const set = (key, value) => updateSettings({ [key]: value });

  // ---- Controls ----

  function radios(key, options, draw, onPick) {
    return options.map((o) => {
      const input = h('input', { type: 'radio', name: `${uid}-${key}`, value: o.id, onchange: () => { set(key, o.id); onPick?.(); } });
      syncs.push((s) => { input.checked = s[key] === o.id; });
      return draw(o, input);
    });
  }

  const group = (label, body, attrs = {}) => h('fieldset', { class: 'sp-group', ...attrs }, h('legend', {}, label), body);

  const gallery = (label, key, options, thumb) => group(label, h('div', { class: 'sp-grid' },
    ...radios(key, options, (o, input) => h('label', { class: 'sp-option' }, input, thumb(o), h('span', { class: 'sp-name' }, o.label)))));

  const segments = (label, key, options, onPick) => group(label, h('div', { class: 'sp-segments' },
    ...radios(key, options, (o, input) => {
      const text = h('span', { class: o.value ? 'sp-with-dot' : undefined });
      if (o.value) text.append(h('i', { class: 'sp-dot', style: `background:${o.value}` }));
      text.append(o.label);
      return h('label', {}, input, text);
    }, onPick)));

  function toggle(key, label, hint) {
    const input = h('input', { type: 'checkbox', role: 'switch', class: 'sp-switch', onchange: (e) => set(key, e.target.checked) });
    syncs.push((s) => { input.checked = s[key]; });
    const text = h('span', {}, label);
    if (hint) text.append(h('span', { class: 'sp-hint' }, hint));
    return h('label', { class: 'sp-row' }, text, input);
  }
  const toggles = (...rows) => h('div', { class: 'sp-toggles' }, ...rows);

  function range(key, label, { min, max, step, scale = 1, unit, onPick }) {
    const id = `${uid}-${key}`;
    const input = h('input', {
      type: 'range', id, min, max, step,
      oninput: (e) => set(key, Number(e.target.value) / scale),
      onchange: () => onPick?.(),
    });
    const out = h('output', { for: id });
    syncs.push((s) => {
      const shown = Math.round(s[key] * scale);
      if (Number(input.value) !== shown) input.value = shown;
      out.textContent = `${shown}${unit}`;
      input.setAttribute('aria-valuetext', out.textContent);
    });
    return h('div', { class: 'sp-group' }, h('label', { for: id }, h('strong', {}, label)), h('div', { class: 'sp-range' }, input, out));
  }

  function colorInput(key, label) {
    const input = h('input', { type: 'color', oninput: (e) => set(key, e.target.value) });
    syncs.push((s) => { input.value = s[key]; });
    return h('label', {}, input, label);
  }

  const opts = (...pairs) => pairs.map(([id, label]) => ({ id, label }));
  const section = (title, ...children) => h('section', { class: 'sp-section' }, h('h3', {}, title), ...children);

  // ---- Thumbnails ----

  const boardSwatch = (o) => {
    const [thumb] = boardThumb({ 'data-board-theme': o.id }, 6);
    if (o.id === 'custom') {
      syncs.push((s) => {
        thumb.style.setProperty('--cb-light', s.customLight);
        thumb.style.setProperty('--cb-dark', s.customDark);
      });
    }
    return thumb;
  };

  const pieceSwatch = (o) => {
    const [thumb, cells] = boardThumb({}, 2);
    cells[0].append(h('img', { src: pieceUrl('b', 'n', o.id), alt: '', loading: 'lazy', draggable: 'false' }));
    cells[1].append(h('img', { src: pieceUrl('w', 'q', o.id), alt: '', loading: 'lazy', draggable: 'false' }));
    syncs.push((s) => {
      thumb.dataset.boardTheme = s.boardTheme;
      thumb.style.cssText = s.boardTheme === 'custom' ? `--cb-light:${s.customLight};--cb-dark:${s.customDark}` : '';
    });
    return thumb;
  };

  const pageSwatch = (o) => {
    const c = PAGE_COLORS[o.id];
    return h('span', { class: 'sp-thumb sp-page', 'aria-hidden': 'true', style: `--bg:${c[0]};--panel:${c[1]};--text:${c[2]};--accent:${c[3]}` },
      h('span', {}, h('i'), h('i')));
  };

  // ---- Layout ----

  const customColors = h('div', { class: 'sp-colors' }, colorInput('customLight', 'Light squares'), colorInput('customDark', 'Dark squares'));
  syncs.push((s) => { customColors.hidden = s.boardTheme !== 'custom'; });
  const arrowColor = segments('Arrow color', 'arrowColor', ARROW_COLORS);
  syncs.push((s) => { arrowColor.disabled = !s.arrows; arrowColor.hidden = !s.arrows; });
  const lowTime = range('lowTimeSeconds', 'Warn when below', { min: 5, max: 60, step: 5, unit: ' s' });
  syncs.push((s) => { lowTime.hidden = !s.lowTimeWarning; });
  const hear = () => playSound('move');

  const previewBox = h('div');
  const resetButton = h('button', { type: 'button', class: 'sp-button', onclick: () => { resetSettings(); status.textContent = 'All settings are back to their defaults.'; } }, 'Reset all to defaults');
  const status = h('span', { class: 'sp-hint', role: 'status' });

  const root = h('div', { class: 'sp-root' }, h('div', { class: 'sp-layout' },
    h('div', { class: 'sp-preview' }, previewBox, h('p', {}, 'Try it: play White against random replies. Right-drag draws arrows.')),
    h('div', { class: 'sp-sections' },
      section('Board and pieces',
        gallery('Board', 'boardTheme', BOARD_THEMES, boardSwatch),
        customColors,
        gallery('Pieces', 'pieceSet', PIECE_SETS, pieceSwatch),
        range('boardSize', 'Board size', { min: 60, max: 100, step: 5, unit: '%' }),
        segments('Coordinates', 'coordinates', opts(['inside', 'Inside'], ['outside', 'Outside'], ['off', 'Off'])),
        segments('Piece movement', 'animation', opts(['off', 'Instant'], ['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow'])),
        segments('Highlight style', 'highlightStyle', opts(['fill', 'Fill'], ['border', 'Border'], ['corners', 'Corners'])),
        toggles(
          toggle('highlightLastMove', 'Highlight the last move'),
          toggle('showLegalMoves', 'Show legal moves'),
          toggle('checkGlow', 'Red glow on a king in check'),
          toggle('whiteOnBottom', 'White always at the bottom', 'Otherwise your own color is.'),
        )),
      section('Page', gallery('Background', 'pageTheme', PAGE_THEMES, pageSwatch)),
      section('Playing',
        segments('Move pieces by', 'inputMethod', opts(['both', 'Click or drag'], ['drag', 'Drag only'], ['click', 'Click only'])),
        toggles(
          toggle('premoves', 'Premoves', 'Line up moves on your opponent\'s time. Right-click or Escape cancels them.'),
          toggle('autoQueen', 'Always promote to a queen'),
          toggle('confirmMove', 'Confirm every move'),
          toggle('confirmResign', 'Confirm before resigning'),
          toggle('confirmDraw', 'Confirm before offering or claiming a draw'),
          toggle('blindfold', 'Blindfold', 'Hides the pieces.'),
          toggle('arrows', 'Draw arrows and circles with right-click'),
        ),
        arrowColor),
      section('Game screen',
        segments('Notation', 'notation', opts(['letters', 'Letters (Nf3)'], ['figurines', 'Figurines (♘\uFE0Ef3)'])),
        segments('Clocks', 'clockPosition', opts(['players', 'Next to players'], ['panel', 'In the side panel'])),
        segments('Tenths of a second', 'clockTenths', opts(['never', 'Never'], ['low', 'Under 20 s'], ['always', 'Always'])),
        toggles(
          toggle('showCaptured', 'Show captured pieces'),
          toggle('zenMode', 'Focus mode', 'Only the board, names and clocks during a game.'),
          toggle('lowTimeWarning', 'Low-time warning'),
        ),
        lowTime),
      section('Sound',
        toggles(toggle('muted', 'Mute all sounds')),
        range('volume', 'Volume', { min: 0, max: 100, step: 5, scale: 100, unit: '%', onPick: hear }),
        segments('Sound set', 'soundTheme', SOUND_THEMES, hear),
        h('div', { class: 'sp-footer' }, ...[['move', 'Move'], ['capture', 'Capture'], ['check', 'Check'], ['gameEnd', 'Game end']].map(([name, label]) => h('button', {
          type: 'button', class: 'sp-button', 'aria-label': `Play the ${label.toLowerCase()} sound`, onclick: () => playSound(name),
        }, label)))),
      h('div', { class: 'sp-footer' }, resetButton, status),
    )));

  // ---- Preview game ----

  let game = new Chess(PREVIEW_FEN);
  let timer;
  const board = new Board(previewBox, {
    onMove(move) {
      game.move(move);
      show(move);
      timer = setTimeout(reply, 900);
    },
  });
  const show = (lastMove) => board.setPosition(game.fen(), { lastMove, sound: true });
  function reply() {
    const moves = game.moves();
    if (moves.length) {
      const move = moves[Math.floor(Math.random() * moves.length)];
      game.move(move);
      show(move);
    }
    if (!game.moves().length) timer = setTimeout(restart, 1500);
  }
  function restart() {
    game = new Chess(PREVIEW_FEN);
    board.clearPremoves();
    show({ from: 'd7', to: 'd6' });
  }
  board.setPosition(PREVIEW_FEN, { lastMove: { from: 'd7', to: 'd6' }, animate: false });
  board.setPlayable('w');

  const sync = (s) => { for (const fn of syncs) fn(s); };
  const unsubscribe = subscribe((s) => { status.textContent = ''; sync(s); });
  sync(getSettings());
  container.append(root);

  return () => {
    clearTimeout(timer);
    unsubscribe();
    board.destroy();
    root.remove();
  };
}

// Miniatures only: [background, panel, text, accent] of the page themes in board.css.
const PAGE_COLORS = {
  default: ['#12151d', '#272d3b', '#eff1f7', '#f5b942'],
  light: ['#eef0f4', '#ffffff', '#1b2130', '#1f6f50'],
  dark: ['#161616', '#303030', '#f0f0f0', '#8fc45f'],
  midnight: ['#000000', '#1c2038', '#e9ecff', '#9aa8ff'],
  forest: ['#13201a', '#2a4034', '#eef5ef', '#e2c35c'],
  coffee: ['#221814', '#45342b', '#f7ece2', '#f0d9b5'],
  ocean: ['#0b1f2c', '#1d4457', '#eaf6fb', '#5fd3d6'],
  paper: ['#f3ead9', '#fdf8ee', '#33291c', '#92431c'],
};
