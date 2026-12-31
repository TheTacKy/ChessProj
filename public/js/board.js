// Board component. See docs/ARCHITECTURE.md for the contract.
//
// Notes for callers:
//  - setPosition with the position already shown keeps a drag, selection, open promotion picker or
//    move confirmation alive, so it is fine to call it for every server message.
//  - While a move sent through onMove is unanswered, any setPosition replaces it, even one with the
//    old position. If a server message can arrive in between, skip it when the ply has not advanced,
//    and call cancelPending() when the server refuses the move.
//  - The user's own move sounds at once; setPosition(..., {sound:true}) won't repeat it.
import { Chess, START_FEN } from './shared/chess.js';
import { ARROW_COLORS, getSettings, pieceUrl, subscribe } from './settings.js';
import { playSound } from './sound.js';

const FILES = 'abcdefgh';
const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
const COLORS = { w: 'White', b: 'Black' };
const SPEED = { off: 0, fast: 100, normal: 200, slow: 420 };
const DRAG_THRESHOLD = 4; // px

const xy = (sq) => [FILES.indexOf(sq[0]), Number(sq[1]) - 1];
const at = (x, y) => (x >= 0 && x < 8 && y >= 0 && y < 8 ? FILES[x] + (y + 1) : null);
const isLastRank = (sq) => sq[1] === '1' || sq[1] === '8';

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function fenToMap(fen) {
  const map = new Map();
  fen.split(' ')[0].split('/').forEach((row, i) => {
    let x = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') { x += Number(ch); continue; }
      map.set(at(x++, 7 - i), { type: ch.toLowerCase(), color: ch === ch.toLowerCase() ? 'b' : 'w' });
    }
  });
  return map;
}

/** Where a piece could go by its geometry alone, since the position will have changed by then. */
function premoveTargets(map, from) {
  const { type, color } = map.get(from);
  const [x, y] = xy(from);
  const out = new Map();
  const add = (sq) => { if (sq && sq !== from) out.set(sq, sq); };
  if (type === 'p') {
    const d = color === 'w' ? 1 : -1;
    for (const dx of [-1, 0, 1]) add(at(x + dx, y + d));
    if (y === (color === 'w' ? 1 : 6)) add(at(x, y + 2 * d));
    return out;
  }
  for (let tx = 0; tx < 8; tx++) {
    for (let ty = 0; ty < 8; ty++) {
      const dx = Math.abs(tx - x), dy = Math.abs(ty - y);
      const line = dx === 0 || dy === 0, diagonal = dx === dy;
      if (type === 'n' ? dx * dy === 2
        : type === 'k' ? dx <= 1 && dy <= 1
          : (type !== 'b' && line) || (type !== 'r' && diagonal)) add(at(tx, ty));
    }
  }
  if (type === 'k' && from === (color === 'w' ? 'e1' : 'e8')) {
    for (const [rook, to] of [['h', 'g'], ['a', 'c']]) {
      const p = map.get(rook + from[1]);
      if (p?.type === 'r' && p.color === color) add(to + from[1]);
    }
  }
  return out;
}

function applyPremove(map, { from, to, promotion }) {
  const piece = map.get(from);
  map.delete(from);
  map.set(to, promotion ? { type: promotion, color: piece.color } : piece);
  if (piece.type === 'k' && Math.abs(xy(from)[0] - xy(to)[0]) === 2) {
    const [rook, dest] = to[0] === 'g' ? ['h', 'f'] : ['a', 'd'];
    const p = map.get(rook + to[1]);
    if (p) { map.delete(rook + to[1]); map.set(dest + to[1], p); }
  }
}

function soundFor(move) {
  if (/[+#]/.test(move.san)) return 'check';
  if (move.promotion) return 'promote';
  if (move.flags.castle) return 'castle';
  return move.captured ? 'capture' : 'move';
}

function describe(move) {
  const who = COLORS[move.color];
  let text = move.flags.castle ? `${who} castles ${move.flags.castle === 'k' ? 'kingside' : 'queenside'}`
    : `${who} ${NAMES[move.piece]} ${move.from} ${move.captured ? `takes ${NAMES[move.captured]} on` : 'to'} ${move.to}`;
  if (move.promotion) text += `, promotes to ${NAMES[move.promotion]}`;
  if (move.san.endsWith('#')) text += ', checkmate';
  else if (move.san.endsWith('+')) text += ', check';
  return text;
}

export class Board {
  #abort = new AbortController();
  #timers = new Set();
  #settings = getSettings();
  #game = new Chess(START_FEN); // the last position given to setPosition
  #fen = this.#game.fen();
  #lastMove = null;
  #orientation = 'w';
  #playable = null;
  #selected = null;
  #premoves = [];
  #promo = null; // {from,to,premove}: picker open
  #confirm = null; // Move waiting for the user's confirmation
  #sent = null; // Move given to onMove, not answered by setPosition yet
  #drag = null; // {id,from,piece,x,y,moved,wasSelected,touch}
  #arrow = null; // {id,from,to,color}: right button held
  #marks = new Map(); // "e4" or "e2e4" -> color, drawn by the user
  #focus = 'e2';
  #cells = new Map();
  #pieces = []; // {el,sq,type,color}
  #display = new Map(); // what is drawn: position + own move + premoves

  constructor(container, { onMove, onIllegal } = {}) {
    this.onMove = onMove;
    this.onIllegal = onIllegal;
    this.#build(container);
    this.#listen();
    this.#applySettings();
    this.#render({ animate: false });
  }

  // ---- Public API ----

  setPosition(fen, { lastMove = null, animate = true, sound = false } = {}) {
    const next = new Chess(fen);
    const nextFen = next.fen();
    const sent = this.#sent;
    this.#lastMove = lastMove;
    if (nextFen === this.#fen && !sent) { this.#render({ animate }); return; }

    const previous = this.#game;
    const answered = sent?.fenAfter === nextFen;
    this.#game = next;
    this.#fen = nextFen;
    this.#sent = null;
    this.#confirm = null;
    // The move these were built on did not happen.
    if (sent && !answered) this.#premoves = [];
    if (!answered) {
      this.#marks.clear();
      this.#announceChange(previous, nextFen, lastMove, sound);
    }
    this.#dropStaleInput();
    this.#render({ animate });
    this.#schedulePremove();
  }

  setOrientation(color) {
    if (color === this.#orientation) return;
    this.#orientation = color;
    this.#drag = null;
    this.#arrow = null;
    this.#layoutCells();
    this.#render({ animate: false });
  }

  setPlayable(who) {
    if (who === this.#playable) return;
    this.#playable = who;
    this.#premoves = [];
    this.#promo = this.#confirm = this.#selected = this.#drag = null;
    this.#render();
  }

  clearPremoves() {
    if (!this.#premoves.length && !this.#promo?.premove) return;
    this.#premoves = [];
    if (this.#promo?.premove) this.#promo = null;
    this.#dropStaleInput();
    this.#render();
  }

  /** Forget anything unfinished: selection, drag, picker, confirmation, or a move not yet answered. */
  cancelPending() {
    if (this.#sent) this.#premoves = [];
    this.#sent = this.#confirm = this.#promo = this.#selected = this.#drag = null;
    this.#render();
  }

  destroy() {
    this.#abort.abort();
    for (const t of this.#timers) clearTimeout(t);
    this.#root.remove();
  }

  // ---- DOM ----

  #root; #board; #grid; #ranks; #files; #layer; #svg; #overlay; #live;

  #build(container) {
    this.#root = el('div', 'cb-root');
    this.#board = el('div', 'cb-board');
    this.#grid = el('div', 'cb-grid', { role: 'grid', 'aria-label': 'Chessboard' });
    this.#ranks = el('div', 'cb-ranks', { 'aria-hidden': 'true' });
    this.#files = el('div', 'cb-files', { 'aria-hidden': 'true' });
    this.#layer = el('div', 'cb-pieces', { 'aria-hidden': 'true' });
    this.#svg = svgEl('svg', { class: 'cb-arrows', viewBox: '0 0 8 8', 'aria-hidden': 'true' });
    this.#overlay = el('div', 'cb-overlay');
    this.#live = el('div', 'cb-live', { 'aria-live': 'polite', 'aria-atomic': 'true' });
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const cell = el('div', `cb-sq ${(x + y) % 2 ? 'cb-light' : 'cb-dark'}`, { role: 'gridcell', tabindex: '-1' });
        cell.dataset.sq = at(x, y);
        this.#cells.set(at(x, y), cell);
      }
    }
    this.#board.append(this.#grid, this.#ranks, this.#files, this.#layer, this.#svg, this.#overlay);
    this.#root.append(this.#board, this.#live);
    this.#layoutCells();
    container.append(this.#root);
  }

  #layoutCells() {
    const focused = this.#grid.contains(document.activeElement);
    const rows = [];
    this.#ranks.replaceChildren();
    this.#files.replaceChildren();
    for (let r = 0; r < 8; r++) {
      const row = el('div', 'cb-row', { role: 'row' });
      for (let c = 0; c < 8; c++) {
        const cell = this.#cells.get(this.#squareAt(c, r));
        cell.style.setProperty('--c', c);
        cell.style.setProperty('--r', r);
        row.append(cell);
      }
      rows.push(row);
      const rank = el('span', r % 2 ? 'cb-on-dark' : 'cb-on-light');
      rank.textContent = this.#squareAt(0, r)[1];
      this.#ranks.append(rank);
      const file = el('span', r % 2 ? 'cb-on-light' : 'cb-on-dark');
      file.textContent = this.#squareAt(r, 7)[0];
      this.#files.append(file);
    }
    this.#grid.replaceChildren(...rows);
    if (focused) this.#cells.get(this.#focus).focus({ preventScroll: true });
  }

  /** Square at a column and row counted from the top left as seen, or null outside the board. */
  #squareAt(c, r) {
    return this.#orientation === 'w' ? at(c, 7 - r) : at(7 - c, r);
  }

  #columnRow(sq) {
    const [x, y] = xy(sq);
    return this.#orientation === 'w' ? [x, 7 - y] : [7 - x, y];
  }

  #squareUnder(e) {
    const box = this.#board.getBoundingClientRect();
    return this.#squareAt(Math.floor(((e.clientX - box.left) / box.width) * 8), Math.floor(((e.clientY - box.top) / box.height) * 8));
  }

  #listen() {
    const { signal } = this.#abort;
    const on = (target, type, fn) => target.addEventListener(type, fn, { signal });
    on(this.#board, 'pointerdown', (e) => this.#pointerDown(e));
    on(this.#board, 'pointermove', (e) => this.#pointerMove(e));
    on(this.#board, 'pointerup', (e) => this.#pointerUp(e));
    on(this.#board, 'pointercancel', () => this.#cancelDrag());
    // A right press while the left button is held sends no pointerdown, only this.
    on(this.#board, 'mousedown', (e) => {
      if (e.button === 2 && this.#drag) this.#cancelDrag();
      // pointerdown just opened the picker or confirmation and focused it: keep the focus there.
      if ((this.#promo || this.#confirm) && !this.#overlay.contains(e.target)) e.preventDefault();
    });
    on(this.#board, 'contextmenu', (e) => e.preventDefault());
    on(this.#grid, 'keydown', (e) => this.#gridKey(e));
    on(document, 'keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) this.#escape(e); });
    signal.addEventListener('abort', subscribe((s) => {
      this.#settings = s;
      this.#applySettings();
      this.#render({ animate: false });
    }), { once: true });
  }

  #applySettings() {
    const s = this.#settings;
    const { dataset, style } = this.#root;
    dataset.boardTheme = s.boardTheme;
    dataset.coords = s.coordinates;
    dataset.highlight = s.highlightStyle;
    dataset.blindfold = s.blindfold ? 'on' : 'off';
    if (s.boardTheme === 'custom') {
      style.setProperty('--cb-light', s.customLight);
      style.setProperty('--cb-dark', s.customDark);
    } else {
      style.removeProperty('--cb-light');
      style.removeProperty('--cb-dark');
    }
    if (!s.premoves) this.#premoves = [];
    if (!s.arrows) this.#marks.clear();
    // Loaded ahead so the promotion picker and a changed set show without a flash.
    for (const c of 'wb') for (const t of 'kqrbnp') new Image().src = pieceUrl(c, t, s.pieceSet);
  }

  // ---- What can move where ----

  /** The user's own move, unanswered or awaiting confirmation, is drawn as if played. */
  get #ownMove() { return this.#sent ?? this.#confirm; }

  get #isUsersTurn() {
    return !this.#sent && (this.#playable === 'both' || this.#playable === this.#game.turn);
  }

  #isMovable(sq) {
    const piece = this.#display.get(sq);
    if (!piece || !this.#playable) return false;
    if (this.#isUsersTurn) return piece.color === this.#game.turn;
    return this.#settings.premoves && this.#playable !== 'both' && piece.color === this.#playable;
  }

  /** Map of square -> actual destination. Dropping the king on its rook also means castling. */
  #targets(from, { rookSquares = false } = {}) {
    if (!from || !this.#isMovable(from)) return new Map();
    const king = this.#display.get(from).type === 'k';
    const out = this.#isUsersTurn
      ? new Map(this.#game.moves({ square: from }).map((m) => [m.to, m.to]))
      : premoveTargets(this.#display, from);
    if (rookSquares && king && from[0] === 'e') {
      const rank = from[1];
      for (const [rook, to] of [['h', 'g'], ['a', 'c']]) {
        const p = this.#display.get(rook + rank);
        if (out.has(to + rank) && p?.type === 'r' && p.color === this.#display.get(from).color) out.set(rook + rank, to + rank);
      }
    }
    return out;
  }

  /** The user asked for this move; `to` is a real destination from #targets. */
  #request(from, to, { dropped = false } = {}) {
    const premove = !this.#isUsersTurn;
    const promotes = this.#display.get(from).type === 'p' && isLastRank(to);
    this.#selected = null;
    if (promotes && !this.#settings.autoQueen) {
      this.#promo = { from, to, premove };
      this.#render({ dropped: dropped ? to : null });
      this.#overlay.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
    this.#choose({ from, to, ...(promotes && { promotion: 'q' }) }, dropped);
  }

  #choose(move, dropped = false) {
    this.#focus = move.to;
    if (!this.#isUsersTurn) {
      this.#premoves.push(move);
      this.#render({ dropped: dropped ? move.to : null });
      this.#say(`Premove ${move.from} to ${move.to}`);
      return;
    }
    const legal = this.#findLegal(move);
    if (!legal) { this.#render(); return; }
    if (this.#settings.confirmMove) {
      this.#confirm = legal;
      this.#render({ dropped: dropped ? move.to : null });
      this.#overlay.querySelector('button')?.focus({ preventScroll: true });
    } else {
      this.#send(legal, dropped);
    }
  }

  #findLegal({ from, to, promotion }) {
    return this.#game.moves({ square: from }).find((m) => m.to === to && (m.promotion ?? null) === (promotion ?? null));
  }

  #send(move, dropped = false) {
    this.#confirm = null;
    this.#sent = move;
    this.#marks.clear();
    this.#render({ dropped: dropped ? move.to : null });
    playSound(soundFor(move));
    this.#say(describe(move));
    const { from, to, promotion } = move;
    this.onMove?.(promotion ? { from, to, promotion } : { from, to });
  }

  // Deferred, so onMove never runs inside the caller's setPosition.
  #schedulePremove() {
    if (!this.#premoves.length || !this.#isUsersTurn) return;
    const fen = this.#fen;
    queueMicrotask(() => {
      if (this.#abort.signal.aborted || fen !== this.#fen || !this.#premoves.length || !this.#isUsersTurn) return;
      const legal = this.#findLegal(this.#premoves.shift());
      if (legal) { this.#send(legal); return; }
      this.#premoves = [];
      this.#dropStaleInput();
      this.#render();
      this.#say('Premove cancelled');
    });
  }

  /** After the position changed, drop a drag, selection or picker whose piece is no longer there. */
  #dropStaleInput() {
    const before = this.#drag?.piece;
    this.#display = this.#computeDisplay({ withPromo: false });
    const movable = (sq) => this.#isMovable(sq);
    if (this.#drag) {
      const now = this.#display.get(this.#drag.from);
      if (!movable(this.#drag.from) || now.type !== before.type || now.color !== before.color) this.#drag = null;
    }
    if (this.#selected && !movable(this.#selected)) this.#selected = null;
    if (this.#promo) {
      this.#promo.premove = !this.#isUsersTurn;
      const { from, to } = this.#promo;
      if (this.#display.get(from)?.type !== 'p' || !this.#targets(from).has(to)) this.#promo = null;
    }
  }

  // ---- Pointer ----

  #pointerDown(e) {
    if (e.target.closest('.cb-overlay > *')) return; // picker and confirmation buttons
    const sq = this.#squareUnder(e);
    if (!sq || this.#drag || this.#arrow) return;
    if (e.button === 2) { this.#rightDown(e, sq); return; }
    if (e.button !== 0 || !e.isPrimary) return;
    if (this.#promo || this.#confirm) {
      this.#promo = this.#confirm = null;
      this.#render();
      return;
    }
    this.#marks.clear();
    this.#focus = sq;

    const method = this.#settings.inputMethod;
    const target = method === 'drag' ? undefined : this.#targets(this.#selected).get(sq);
    // A premove may land on one's own piece, but a click there more likely means "select that one".
    if (target && !(this.#isMovable(sq) && !this.#isUsersTurn)) {
      this.#request(this.#selected, target);
      return;
    }
    if (!this.#isMovable(sq)) {
      this.#selected = null;
      this.#render();
      return;
    }
    const wasSelected = this.#selected === sq;
    this.#selected = sq;
    this.#drag = { id: e.pointerId, from: sq, piece: this.#display.get(sq), x: e.clientX, y: e.clientY, moved: false, wasSelected, touch: e.pointerType === 'touch' };
    this.#board.setPointerCapture(e.pointerId);
    this.#render();
  }

  #pointerMove(e) {
    if (this.#arrow?.id === e.pointerId) {
      const to = this.#squareUnder(e);
      if (to !== this.#arrow.to) { this.#arrow.to = to; this.#renderMarks(); }
      return;
    }
    const drag = this.#drag;
    if (drag?.id !== e.pointerId || this.#settings.inputMethod === 'click') return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_THRESHOLD) return;
    drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    this.#placeDragged();
    const over = this.#squareUnder(e);
    if (over !== drag.over) {
      this.#cells.get(drag.over)?.classList.remove('cb-over');
      drag.over = over;
      this.#cells.get(over)?.classList.add('cb-over');
    }
  }

  #placeDragged() {
    const { from, x, y, touch } = this.#drag;
    const node = this.#pieces.find((p) => p.sq === from)?.el;
    if (!node) return;
    const box = this.#board.getBoundingClientRect();
    const size = box.width / 8;
    node.classList.add('cb-dragging');
    node.style.transitionDuration = '0ms';
    // Under a finger the piece is drawn larger and higher, to stay visible.
    node.style.transform = `translate(${x - box.left - size / 2}px, ${y - box.top - size / 2 - (touch ? size * 0.5 : 0)}px)${touch ? ' scale(1.6)' : ''}`;
  }

  #pointerUp(e) {
    if (this.#arrow?.id === e.pointerId) { this.#finishArrow(); return; }
    const drag = this.#drag;
    if (drag?.id !== e.pointerId || e.button !== 0) return;
    this.#drag = null;
    const clicks = this.#settings.inputMethod !== 'drag';
    if (!drag.moved) {
      if (drag.wasSelected || !clicks) this.#selected = null;
      this.#render();
      return;
    }
    const sq = this.#squareUnder(e);
    const target = this.#targets(drag.from, { rookSquares: true }).get(sq);
    if (target) { this.#request(drag.from, target, { dropped: true }); return; }
    if (sq !== drag.from || !clicks) this.#selected = null;
    this.#render();
    if (sq && sq !== drag.from) {
      if (this.#isUsersTurn) playSound('illegal');
      this.onIllegal?.({ from: drag.from, to: sq });
    }
  }

  #cancelDrag() {
    if (!this.#drag && !this.#arrow) return;
    this.#drag = this.#arrow = this.#selected = null;
    this.#render();
  }

  #rightDown(e, sq) {
    if (this.#premoves.length) { this.clearPremoves(); return; }
    if (this.#selected || this.#promo || this.#confirm) {
      this.#selected = this.#promo = this.#confirm = null;
      this.#render();
    }
    if (!this.#settings.arrows) return;
    const color = e.shiftKey ? 'red' : e.altKey ? 'blue' : this.#settings.arrowColor;
    this.#arrow = { id: e.pointerId, from: sq, to: sq, color };
    this.#board.setPointerCapture(e.pointerId);
    this.#renderMarks();
  }

  #finishArrow() {
    const { from, to, color } = this.#arrow;
    this.#arrow = null;
    if (to) {
      const key = from === to ? from : from + to;
      if (this.#marks.get(key) === color) this.#marks.delete(key);
      else this.#marks.set(key, color);
    }
    this.#renderMarks();
  }

  // ---- Keyboard ----

  #gridKey(e) {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation(); // the app may use the arrow keys to step through the game
      const [c, r] = this.#columnRow(this.#focus);
      const next = this.#squareAt(c + step[0], r + step[1]);
      if (!next) return;
      this.#cells.get(this.#focus).tabIndex = -1;
      this.#focus = next;
      this.#cells.get(next).tabIndex = 0;
      this.#cells.get(next).focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) this.#activate(this.#focus);
    }
  }

  // The keyboard always works by selecting, whatever the pointer input method is.
  #activate(sq) {
    if (this.#drag || this.#promo || this.#confirm) return;
    const target = this.#targets(this.#selected).get(sq);
    if (target) {
      this.#request(this.#selected, target);
      if (!this.#promo && !this.#confirm) this.#cells.get(this.#focus).focus({ preventScroll: true });
      return;
    }
    const wasSelected = this.#selected === sq;
    const had = this.#selected;
    this.#selected = !wasSelected && this.#isMovable(sq) ? sq : null;
    this.#render();
    if (this.#selected) this.#say(`${this.#label(sq)}, ${this.#targets(sq).size} moves`);
    else if (had && !wasSelected) { this.#say('Not a legal move'); this.onIllegal?.({ from: had, to: sq }); }
  }

  #escape(e) {
    if (this.#promo || this.#confirm || this.#drag || this.#selected) {
      const refocus = this.#overlay.contains(document.activeElement);
      this.#promo = this.#confirm = this.#drag = this.#selected = null;
      this.#render();
      if (refocus) this.#cells.get(this.#focus).focus({ preventScroll: true });
    } else if (this.#premoves.length) {
      this.clearPremoves();
      this.#say('Premoves cancelled');
    } else {
      return;
    }
    e.preventDefault(); // so an enclosing dialog does not close as well
  }

  // ---- Rendering ----

  #computeDisplay({ withPromo = true } = {}) {
    const map = fenToMap(this.#ownMove?.fenAfter ?? this.#fen);
    for (const m of this.#premoves) {
      if (!map.has(m.from)) break;
      applyPremove(map, m);
    }
    if (withPromo && this.#promo && map.has(this.#promo.from)) applyPremove(map, this.#promo);
    return map;
  }

  /** `dropped`: a square whose piece was just let go there, so it must not glide into place. */
  #render({ animate = true, dropped = null } = {}) {
    // Input handlers ask about squares, so the picker's pawn is only moved in what is drawn.
    this.#display = this.#computeDisplay({ withPromo: false });
    this.#renderPieces(this.#promo ? this.#computeDisplay() : this.#display, animate, dropped);
    this.#renderCells();
    this.#renderMarks();
    this.#renderOverlay();
    this.#root.dataset.interactive = this.#playable ? 'on' : 'off';
  }

  #duration() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : SPEED[this.#settings.animation];
  }

  #renderPieces(target, animate, dropped) {
    const ms = animate ? this.#duration() : 0;
    const wanted = new Map(target);
    const free = [];
    const kept = [];
    for (const p of this.#pieces) {
      const w = wanted.get(p.sq);
      if (w && w.type === p.type && w.color === p.color) { wanted.delete(p.sq); kept.push(p); } else free.push(p);
    }
    const hint = this.#ownMove ?? this.#lastMove;
    for (const [sq, piece] of wanted) {
      const cost = (p) => {
        if (p.color !== piece.color) return Infinity;
        const lead = hint?.to === sq && hint.from === p.sq;
        // A pawn may turn into the piece it promoted to (and back, when a move is taken back).
        const morph = p.type !== piece.type;
        if (morph && !lead && !(hint && p.type === 'p' && isLastRank(sq))) return Infinity;
        const [ax, ay] = xy(p.sq), [bx, by] = xy(sq);
        return (lead ? -100 : 0) + (morph ? 50 : 0) + Math.hypot(ax - bx, ay - by);
      };
      let best = null;
      for (const p of free) if (cost(p) < (best ? cost(best) : Infinity)) best = p;
      if (best) {
        free.splice(free.indexOf(best), 1);
        best.sq = sq;
        best.type = piece.type;
        kept.push(best);
      } else {
        const node = el('div', 'cb-piece');
        this.#layer.append(node);
        kept.push({ el: node, sq, ...piece });
      }
    }
    for (const p of free) this.#removePiece(p, ms);
    this.#pieces = kept;
    for (const p of kept) {
      const image = `url("${pieceUrl(p.color, p.type, this.#settings.pieceSet)}")`;
      if (p.image !== image) { p.image = image; p.el.style.backgroundImage = image; }
      p.el.dataset.piece = p.color + p.type;
      p.el.dataset.sq = p.sq;
      if (this.#drag?.moved && this.#drag.from === p.sq) { this.#placeDragged(); continue; }
      const [c, r] = this.#columnRow(p.sq);
      const transform = `translate(${c * 100}%, ${r * 100}%)`;
      p.el.classList.remove('cb-dragging');
      if (p.transform === transform && p.el.style.transform === transform) continue;
      const glide = p.transform !== undefined && p.sq !== dropped;
      p.el.style.transitionDuration = `${glide ? ms : 0}ms`;
      p.el.style.transform = p.transform = transform;
      if (glide && ms) {
        p.el.classList.add('cb-moving');
        this.#later(ms, () => p.el.classList.remove('cb-moving'));
      }
    }
  }

  #removePiece(p, ms) {
    if (!ms) { p.el.remove(); return; }
    p.el.classList.remove('cb-dragging');
    p.el.classList.add('cb-gone');
    p.el.removeAttribute('data-sq');
    p.el.style.transitionDuration = `${ms}ms`;
    this.#later(ms, () => p.el.remove());
  }

  #later(ms, fn) {
    const t = setTimeout(() => { this.#timers.delete(t); fn(); }, ms);
    this.#timers.add(t);
  }

  #label(sq) {
    const p = this.#display.get(sq);
    return p ? `${sq}, ${COLORS[p.color].toLowerCase()} ${NAMES[p.type]}` : `${sq}, empty`;
  }

  #renderCells() {
    const s = this.#settings;
    const last = this.#ownMove ?? this.#lastMove;
    const view = this.#ownMove ? new Chess(this.#ownMove.fenAfter) : this.#game;
    const check = view.inCheck() ? view.kingSquare(view.turn) : null;
    const targets = this.#targets(this.#selected);
    const pre = new Set(this.#premoves.flatMap((m) => [m.from, m.to]));
    if (this.#promo?.premove) pre.add(this.#promo.from).add(this.#promo.to);
    for (const [sq, cell] of this.#cells) {
      const isTarget = targets.has(sq);
      const capture = isTarget && this.#display.has(sq);
      const isLast = last?.from === sq || last?.to === sq;
      const toggle = (name, on) => cell.classList.toggle(name, Boolean(on));
      toggle('cb-selected', this.#selected === sq);
      toggle('cb-last', s.highlightLastMove && isLast);
      toggle('cb-premove', pre.has(sq));
      toggle('cb-check', s.checkGlow && check === sq);
      toggle('cb-dot', s.showLegalMoves && isTarget && !capture);
      toggle('cb-ring', s.showLegalMoves && capture);
      toggle('cb-target', isTarget);
      toggle('cb-movable', this.#isMovable(sq));
      toggle('cb-over', this.#drag?.moved && this.#drag.over === sq);
      cell.tabIndex = sq === this.#focus ? 0 : -1;
      cell.setAttribute('aria-selected', String(this.#selected === sq));
      cell.setAttribute('aria-label', this.#label(sq)
        + (check === sq ? ', in check' : '')
        + (pre.has(sq) ? ', premove' : isLast ? ', last move' : '')
        + (isTarget ? (capture ? ', can capture' : ', can move here') : ''));
    }
  }

  #renderMarks() {
    const all = [...this.#marks];
    if (this.#arrow?.to) all.push([this.#arrow.from === this.#arrow.to ? this.#arrow.from : this.#arrow.from + this.#arrow.to, this.#arrow.color]);
    this.#svg.replaceChildren(...all.map(([key, id]) => {
      const color = ARROW_COLORS.find((c) => c.id === id).value;
      const [x1, y1] = this.#columnRow(key.slice(0, 2)).map((n) => n + 0.5);
      if (key.length === 2) {
        return svgEl('circle', { cx: x1, cy: y1, r: 0.45, fill: 'none', stroke: color, 'stroke-width': 0.08 });
      }
      const [x2, y2] = this.#columnRow(key.slice(2)).map((n) => n + 0.5);
      const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
      // Knight moves turn the corner, long side first.
      const corner = dx * dy === 2 ? (dx > dy ? [x2, y1] : [x1, y2]) : [x1, y1];
      const length = Math.hypot(x2 - corner[0], y2 - corner[1]);
      const ux = (x2 - corner[0]) / length, uy = (y2 - corner[1]) / length;
      const bx = x2 - ux * 0.42, by = y2 - uy * 0.42; // where the head begins
      const g = svgEl('g', { fill: color });
      const start = corner[0] === x1 && corner[1] === y1
        ? [x1 + ux * 0.3, y1 + uy * 0.3]
        : [x1 + Math.sign(corner[0] - x1) * 0.3, y1 + Math.sign(corner[1] - y1) * 0.3];
      g.append(
        svgEl('polyline', { points: `${start} ${corner[0] === x1 && corner[1] === y1 ? '' : corner} ${bx + ux * 0.02},${by + uy * 0.02}`, fill: 'none', stroke: color, 'stroke-width': 0.19 }),
        svgEl('polygon', { points: `${x2},${y2} ${bx - uy * 0.27},${by + ux * 0.27} ${bx + uy * 0.27},${by - ux * 0.27}` }),
      );
      return g;
    }));
  }

  #renderOverlay() {
    const key = this.#promo ? `p${this.#promo.from}${this.#promo.to}${this.#orientation}${this.#settings.pieceSet}`
      : this.#confirm ? `c${this.#confirm.uci}${this.#orientation}` : '';
    if (this.#overlay.dataset.key === key) return; // rebuilding would lose the focus
    this.#overlay.dataset.key = key;
    this.#overlay.replaceChildren();
    if (this.#promo) this.#overlay.append(this.#buildPicker());
    else if (this.#confirm) this.#overlay.append(this.#buildConfirm());
  }

  #button(className, label, fn) {
    const b = el('button', className, { type: 'button', 'aria-label': label });
    b.addEventListener('click', fn);
    return b;
  }

  #buildPicker() {
    const { from, to } = this.#promo;
    const [c, r] = this.#columnRow(to);
    const { color } = this.#display.get(from);
    const box = el('div', `cb-promo ${r === 0 ? 'cb-promo-top' : 'cb-promo-bottom'}`, { role: 'dialog', 'aria-label': 'Promote pawn to' });
    box.style.left = `${c * 12.5}%`;
    for (const type of 'qnrb') {
      const b = this.#button('cb-promo-piece', NAMES[type], () => {
        this.#promo = null;
        this.#choose({ from, to, promotion: type }, true);
        if (!this.#confirm) this.#cells.get(to).focus({ preventScroll: true });
      });
      b.dataset.type = type;
      b.style.backgroundImage = `url("${pieceUrl(color, type, this.#settings.pieceSet)}")`;
      box.append(b);
    }
    const cancel = this.#button('cb-promo-cancel', 'Cancel promotion', () => { this.#promo = null; this.#render(); });
    cancel.textContent = '✕';
    box.append(cancel);
    box.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const all = [...box.children];
      const dir = r === 0 ? step : -step;
      all[(all.indexOf(document.activeElement) + dir + all.length) % all.length].focus();
    });
    return box;
  }

  #buildConfirm() {
    const move = this.#confirm;
    const [c, r] = this.#columnRow(move.to);
    const box = el('div', `cb-confirm${r < 6 ? '' : ' cb-confirm-above'}`, { role: 'dialog', 'aria-label': `Confirm ${move.san}?` });
    box.style.setProperty('--x', c);
    box.style.setProperty('--y', r < 6 ? r + 1 : r - 1); // next to the piece, never on it
    const yes = this.#button('cb-confirm-yes', 'Confirm move', () => {
      this.#send(move);
      this.#cells.get(this.#focus).focus({ preventScroll: true });
    });
    yes.textContent = '✓';
    const no = this.#button('cb-confirm-no', 'Cancel move', () => {
      this.#confirm = null;
      this.#render();
      this.#cells.get(this.#focus).focus({ preventScroll: true });
    });
    no.textContent = '✕';
    box.append(yes, no);
    return box;
  }

  // ---- Sound and announcements ----

  #announceChange(previous, nextFen, lastMove, sound) {
    if (!lastMove) return;
    const candidates = previous.moves({ square: lastMove.from }).filter((m) => m.to === lastMove.to);
    const move = candidates.find((m) => m.fenAfter === nextFen);
    if (move) {
      this.#say(describe(move));
      if (sound) playSound(soundFor(move));
    } else {
      // A jump in the move list, not a move played from the position that was shown.
      this.#say(`Last move ${lastMove.from} to ${lastMove.to}`);
      if (sound) playSound(this.#game.inCheck() ? 'check' : 'move');
    }
  }

  #say(text) { this.#live.textContent = text; }
}
