// Settings store: one flat, validated object kept in localStorage and (for signed-up users)
// synced by the app through GET|PUT /api/settings.
//
// WHO APPLIES WHAT
//
// Applied here, on import and on every change, to <html>:
//   pageTheme  -> data-page-theme="..."  (board.css overrides --bg, --panel, ... for each)
//   boardSize  -> --board-scale: 0.6..1  (THE APP uses it: multiply the board column's width by it,
//                 so the player bars stay aligned with the board)
//   zenMode    -> data-zen="on|off"      (THE APP hides header, side panel extras etc. for "on")
//
// Applied by board.js: boardTheme customLight customDark pieceSet coordinates highlightLastMove
//   showLegalMoves highlightStyle checkGlow animation inputMethod premoves autoQueen confirmMove
//   arrows arrowColor blindfold
// Applied by sound.js: soundTheme volume muted
//
// THE GAME SCREEN MUST APPLY:
//   notation         'letters' | 'figurines'   move list text: use formatSan(san, color)
//   whiteOnBottom    true: always setOrientation('w'); false: the player's own color at the bottom
//   showCaptured     show captured pieces and the material difference; images from pieceUrl()
//   clockPosition    'players': clocks in the player bars; 'panel': both clocks in the side panel
//   clockTenths      'never' | 'low' (only under 20 s, see showTenths()) | 'always'
//   lowTimeWarning   true: playSound('lowTime') once and turn the clock red ...
//   lowTimeSeconds   ... when the user's own clock drops below this many seconds (5..60)
//   confirmResign    ask before sending resign
//   confirmDraw      ask before sending offerDraw / claimDraw (not when accepting)
//
// subscribe(fn) calls fn(settings, {source, changed}) after a change. source is 'update' or 'reset'
// (the user did it: PUT it to the server), 'replace' (it came from the server: do NOT send it back)
// or 'storage' (another tab did it, and that tab syncs it).

export const BOARD_THEMES = [
  { id: 'classic', label: 'Classic brown' },
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
  { id: 'ice', label: 'Ice' },
  { id: 'purple', label: 'Purple' },
  { id: 'rose', label: 'Rose' },
  { id: 'sand', label: 'Sand' },
  { id: 'slate', label: 'Slate' },
  { id: 'dark', label: 'Dark' },
  { id: 'walnut', label: 'Walnut' },
  { id: 'maple', label: 'Maple' },
  { id: 'marble', label: 'Marble' },
  { id: 'felt', label: 'Felt' },
  { id: 'newspaper', label: 'Newspaper' },
  { id: 'contrast', label: 'High contrast' },
  { id: 'custom', label: 'Custom colors' },
];

export const PIECE_SETS = [
  { id: 'classic', label: 'Classic' },
  { id: 'tournament', label: 'Tournament' },
  { id: 'glass', label: 'Glass' },
  { id: 'carved', label: 'Carved wood' },
  { id: 'outline', label: 'Outline' },
  { id: 'geometric', label: 'Geometric' },
  { id: 'pixel', label: 'Pixel' },
  { id: 'letters', label: 'Letters' },
];

export const PAGE_THEMES = [
  { id: 'default', label: 'Site default' }, // no overrides: whatever app.css defines
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'forest', label: 'Forest' },
  { id: 'coffee', label: 'Coffee' },
  { id: 'ocean', label: 'Ocean' },
  { id: 'paper', label: 'Paper' },
];

export const SOUND_THEMES = [
  { id: 'wood', label: 'Wood' },
  { id: 'soft', label: 'Soft' },
  { id: 'glass', label: 'Glass' },
  { id: 'arcade', label: 'Arcade' },
  { id: 'click', label: 'Minimal click' },
];

export const ARROW_COLORS = [
  { id: 'orange', label: 'Orange', value: '#f08c00' },
  { id: 'green', label: 'Green', value: '#2b9348' },
  { id: 'blue', label: 'Blue', value: '#1c7ed6' },
  { id: 'red', label: 'Red', value: '#e03131' },
  { id: 'purple', label: 'Purple', value: '#9c36b5' },
];

const bool = (def) => ({ def, valid: (v) => typeof v === 'boolean' });
const oneOf = (def, list) => {
  const ids = list.map((o) => (typeof o === 'string' ? o : o.id));
  return { def, valid: (v) => typeof v === 'string' && ids.includes(v) };
};
const number = (def, min, max) => ({
  def,
  valid: (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max,
});
const color = (def) => ({ def, valid: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) });

const SCHEMA = {
  // Looks
  boardTheme: oneOf('classic', BOARD_THEMES),
  customLight: color('#e8dcc4'), // used by boardTheme 'custom'
  customDark: color('#7a8f6a'),
  pieceSet: oneOf('classic', PIECE_SETS),
  pageTheme: oneOf('default', PAGE_THEMES),
  boardSize: number(100, 60, 100), // percent of the space available
  coordinates: oneOf('inside', ['inside', 'outside', 'off']),
  notation: oneOf('letters', ['letters', 'figurines']),
  highlightLastMove: bool(true),
  showLegalMoves: bool(true),
  highlightStyle: oneOf('fill', ['fill', 'border', 'corners']),
  checkGlow: bool(true),
  animation: oneOf('normal', ['off', 'fast', 'normal', 'slow']),
  // Play
  inputMethod: oneOf('both', ['both', 'click', 'drag']),
  premoves: bool(true),
  autoQueen: bool(false),
  confirmMove: bool(false),
  arrows: bool(true),
  arrowColor: oneOf('orange', ARROW_COLORS),
  blindfold: bool(false),
  confirmResign: bool(true),
  confirmDraw: bool(true),
  // Game screen
  whiteOnBottom: bool(false),
  showCaptured: bool(true),
  zenMode: bool(false),
  clockPosition: oneOf('players', ['players', 'panel']),
  clockTenths: oneOf('low', ['never', 'low', 'always']),
  lowTimeWarning: bool(true),
  lowTimeSeconds: number(20, 5, 60),
  // Sound
  soundTheme: oneOf('wood', SOUND_THEMES),
  volume: number(0.7, 0, 1),
  muted: bool(false),
};

const KEYS = Object.keys(SCHEMA);
const STORAGE_KEY = 'chess.settings';

export const DEFAULTS = Object.freeze(Object.fromEntries(KEYS.map((k) => [k, SCHEMA[k].def])));

// A full settings object from anything at all; bad or missing values come from `fallback`.
function clean(raw, fallback) {
  const src = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const k of KEYS) {
    out[k] = Object.hasOwn(src, k) && SCHEMA[k].valid(src[k]) ? src[k] : fallback[k];
  }
  return Object.freeze(out);
}

function parse(text) {
  try { return clean(JSON.parse(text), DEFAULTS); } catch { return DEFAULTS; }
}

function load() {
  try { return parse(globalThis.localStorage.getItem(STORAGE_KEY)); } catch { return DEFAULTS; }
}

function save() {
  // Private mode or a full disk: the settings still work until the page closes.
  try { globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* ignore */ }
}

const listeners = new Set();
let current = globalThis.document ? load() : DEFAULTS;

function applyToPage() {
  const html = globalThis.document?.documentElement;
  if (!html) return;
  html.dataset.pageTheme = current.pageTheme;
  html.dataset.zen = current.zenMode ? 'on' : 'off';
  html.style.setProperty('--board-scale', String(current.boardSize / 100));
}

function commit(next, source) {
  const changed = KEYS.filter((k) => next[k] !== current[k]);
  if (!changed.length) return current;
  current = next;
  if (source !== 'storage') save();
  applyToPage();
  for (const fn of [...listeners]) {
    try { fn(current, { source, changed }); } catch (err) { console.error(err); }
  }
  return current;
}

/** The current settings: a frozen object with every key present and valid. */
export function getSettings() { return current; }

/** Change some settings. Unknown keys and invalid values are ignored. */
export function updateSettings(patch) { return commit(clean(patch, current), 'update'); }

/** Take over a whole object, such as the server's copy. Anything missing or invalid becomes default. */
export function replaceSettings(all) { return commit(clean(all, DEFAULTS), 'replace'); }

export function resetSettings() { return commit(DEFAULTS, 'reset'); }

export function subscribe(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

if (globalThis.document) {
  applyToPage();
  globalThis.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) commit(parse(e.newValue), 'storage');
  });
}

// ---- Helpers shared by the board and the app screens ----

const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

/** Image URL of a piece: pieceUrl('w', 'n'), in the chosen set unless one is given. */
export function pieceUrl(color, type, set = current.pieceSet) {
  return set === 'classic'
    ? `/pieces/classic/${color === 'w' ? 'white' : 'black'}-${NAMES[type]}.png`
    : `/pieces/${set}/${color}${type.toUpperCase()}.svg`;
}

const FIGURINES = { w: { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' }, b: { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞' } };

/** SAN as the user wants to read it. For display only: copy and PGN export keep letters. */
export function formatSan(san, color = 'w', notation = current.notation) {
  // U+FE0E asks for the text glyph, so no platform swaps in an emoji.
  return notation === 'figurines' ? san.replace(/[KQRBN]/g, (c) => `${FIGURINES[color][c]}\uFE0E`) : san;
}

/** Whether a clock showing `ms` should include tenths of a second. */
export function showTenths(ms, mode = current.clockTenths) {
  return mode === 'always' || (mode === 'low' && ms < 20_000);
}
