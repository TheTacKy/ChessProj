// The game itself: board, clocks, moves, offers and the result.

import { h, icon, fill, copyText, toast, announce, openDialog, confirmDialog } from '../ui/dom.js';
import { clockText, colorName, movesText, other, pgnHeaders, resultText, timeCategory, timeLabel } from '../ui/format.js';
import { bindKeys, boardBox, createMoveList, renderCaptured, replay } from '../ui/game-parts.js';
import { saveRecentGame } from '../ui/recent.js';
import { isUser } from '../ui/session.js';
import { navigate, openSettings, setTitle } from '../ui/router.js';
import { START_FEN } from '../shared/chess.js';
import { Board } from '../board.js';
import { getSettings, showTenths, subscribe } from '../settings.js';
import { playSound } from '../sound.js';

export function createGameScreen(root, initial, { send, link }) {
  let state = initial;
  const you = state.you; // seats never change once a game has started
  let chess = replay([], START_FEN);
  let fens = [START_FEN];
  let viewPly = null; // null follows the live position
  let flipped = false;
  let pending = null; // a move sent to the server and not confirmed yet
  let claimNext = false;
  let menu = null; // 'draw' | 'copy' | null
  let resultDialog = null;
  let warnedLow = false;
  let clockOffset = null; // server time minus ours
  let offsetSamples = 0;

  // ---- Elements ----
  const boardEl = boardBox();
  const boardCol = h('div', { class: 'game-board-col' });
  const seat = {};
  for (const c of ['w', 'b']) {
    seat[c] = {
      dot: h('span', { class: 'dot' }), name: h('span'), away: h('span', { class: 'away-text' }), captured: h('div', { class: 'captured' }),
      clock: h('div', { class: 'clock', role: 'timer', dataset: { color: c } }), panelName: h('small'),
    };
    seat[c].bar = h('div', { class: 'player', dataset: { color: c } },
      h('div', { class: 'player-id' }, h('div', { class: 'player-name' }, seat[c].dot, seat[c].name, seat[c].away), seat[c].captured));
    seat[c].panel = h('div', null, seat[c].panelName);
  }
  const sideClocks = h('div', { class: 'side-clocks' });
  const statusTitle = h('strong');
  const statusInfo = h('span', { class: 'muted small' });
  const moveList = createMoveList({ onSelect: goTo });
  const backToLive = h('button', { class: 'back-to-live', hidden: true, onClick: () => goTo(state.moves.length) }, 'Back to the current position');
  moveList.el.append(backToLive);
  const notices = h('div', { class: 'notices', 'aria-live': 'polite' });
  const actions = h('div', { class: 'actions' });
  const menuBox = h('div');
  const linkNotice = h('p', { class: 'notice notice-bad', role: 'status', hidden: true }, 'Connection lost. Reconnecting…');
  const heading = h('h1', { class: 'sr-only', tabindex: -1 });

  fill(root, heading, h('div', { class: 'game' }, boardCol,
    h('div', { class: 'game-side' },
      sideClocks,
      h('div', { class: 'panel game-status' }, statusTitle, statusInfo),
      moveList.el, linkNotice, notices, actions, menuBox)));
  menuBox.className = 'draw-menu';
  menuBox.hidden = true;

  const board = new Board(boardEl, { onMove });

  // ---- Moves ----
  const live = () => viewPly === null;
  const myTurn = () => state.status === 'active' && you && state.turn === you;

  function onMove(move) {
    if (state.status !== 'active' || state.turn !== you || pending) { drawBoard({ animate: false }); return; }
    if (claimNext && !chess.claimableDraw(move)) {
      toast('That move does not complete a draw claim, so it was not played. Pick another move or turn the claim off.', { error: true });
      drawBoard();
      return;
    }
    const message = { t: 'move', from: move.from, to: move.to, promotion: move.promotion, ply: state.moves.length, ...(claimNext ? { claimDraw: true } : {}) };
    pending = message;
    claimNext = false;
    // If the connection is down the move goes out as soon as it is back; see update().
    if (!send(message)) toast('You are offline. Your move will be sent when the connection is back.', { error: true });
    renderNotices();
  }

  function applyMoves(moves) {
    const same = chess.history().every((m, i) => moves[i] && m.san === moves[i].san);
    if (!same) { chess = replay([], START_FEN); fens = [START_FEN]; }
    for (const m of moves.slice(chess.history().length)) {
      if (!chess.move({ from: m.from, to: m.to, promotion: m.promotion })) break;
      fens.push(chess.fen());
    }
  }

  function drawBoard({ sound = false, animate = true } = {}) {
    const ply = viewPly ?? state.moves.length;
    const last = state.moves[ply - 1];
    // Playable before setPosition, which may play a queued premove right away.
    board.setPlayable(state.status === 'active' && live() ? you : null);
    board.setPosition(fens[ply], { lastMove: last && { from: last.from, to: last.to }, sound, animate });
  }

  function goTo(n) {
    const count = state.moves.length;
    const target = Math.max(0, Math.min(count, n));
    if (target === (viewPly ?? count)) return;
    if (live()) board.clearPremoves();
    viewPly = target === count ? null : target;
    drawBoard({ sound: true });
    renderPosition();
  }

  // ---- State from the server ----
  function update(next) {
    const before = state;
    state = next;
    applyMoves(state.moves);
    const newMoves = state.moves.length !== before.moves.length;
    if (viewPly !== null && viewPly >= state.moves.length) viewPly = null;

    if (pending && (state.moves.length > pending.ply || state.status !== 'active')) pending = null;
    const settled = newMoves || state.status !== before.status;
    render();
    if (settled && live()) drawBoard({ sound: newMoves });
    else if (newMoves) playSound(state.moves.at(-1).san.includes('x') ? 'capture' : 'move');

    if (newMoves && myTurn() && document.hidden) playSound('notify'); // the board announces the move itself
    if (state.drawOffer && state.drawOffer !== before.drawOffer && state.drawOffer === other(you ?? 'x')) playSound('notify');
    if (before.status === 'active' && state.status === 'over') onFinished();
    if (resultDialog) renderResultDialog();
    if (state.rematchId && !before.rematchId && you) navigate(`/game/${state.rematchId}`);
  }

  function onError(error) {
    toast(error.message, { error: true });
    if (!pending) return;
    pending = null;
    if (live()) drawBoard();
    render();
  }

  function setLink(next) {
    link = next;
    linkNotice.hidden = link !== 'reconnecting';
    if (link === 'open') { clockOffset = null; offsetSamples = 0; }
    renderActions();
  }

  // The least delayed message gives the best estimate of the server's clock.
  function syncClock(s) {
    const sample = s.serverNow - Date.now();
    clockOffset = clockOffset === null ? sample : Math.max(clockOffset, sample);
    offsetSamples++;
    // First state of a fresh connection: resend a move that never arrived.
    if (offsetSamples === 1 && pending && pending.ply === s.moves.length && s.turn === you && s.status === 'active') send(pending);
    tick();
  }

  // ---- Clocks ----
  function remaining(color) {
    let ms = state.clocks[color];
    if (state.running === color && !(pending && color === you && link === 'open')) ms -= Math.max(0, Date.now() + (clockOffset ?? 0) - state.serverNow);
    else if (state.running === color) ms = frozen;
    return Math.max(0, ms);
  }
  let frozen = 0; // own clock at the moment a move was sent

  function tick() {
    if (you && state.running === you && (!pending || link !== 'open')) frozen = remaining(you);
    const { lowTimeSeconds, lowTimeWarning } = getSettings();
    for (const c of ['w', 'b']) {
      const ms = remaining(c);
      const el = seat[c].clock;
      const text = clockText(ms, showTenths(ms));
      if (el.textContent !== text) el.textContent = text;
      const low = lowTimeWarning && state.status === 'active' && ms < lowTimeSeconds * 1000 && ms < state.base * 1000;
      el.classList.toggle('low', low);
      el.classList.toggle('running', state.running === c);
      if (c === you && low && state.running === c && !warnedLow) { warnedLow = true; playSound('lowTime'); announce(`${Math.ceil(ms / 1000)} seconds left`); }
      if (c === you && ms > lowTimeSeconds * 1000 + 5000) warnedLow = false;
    }
    const countdown = notices.querySelector('[data-countdown]');
    if (countdown) countdown.textContent = String(secondsToFirstMove());
  }
  const secondsToFirstMove = () => Math.max(0, Math.ceil((state.firstMoveDeadline - Date.now() - (clockOffset ?? 0)) / 1000));

  // ---- Rendering ----
  const nameOf = (c) => state.players[c]?.name ?? colorName(c);

  function layout() {
    const { whiteOnBottom, clockPosition } = getSettings();
    const natural = whiteOnBottom ? 'w' : you ?? 'w';
    const bottom = flipped ? other(natural) : natural;
    const top = other(bottom);
    for (const c of ['w', 'b']) (clockPosition === 'panel' ? seat[c].panel : seat[c].bar).append(seat[c].clock);
    fill(sideClocks, seat.w.panel, seat.b.panel);
    sideClocks.hidden = clockPosition !== 'panel';
    fill(boardCol, seat[top].bar, boardEl, seat[bottom].bar);
    board.setOrientation(bottom);
  }

  function render() {
    for (const c of ['w', 'b']) {
      const p = state.players[c];
      const away = state.status === 'active' && !p.connected && c !== you;
      seat[c].name.textContent = nameOf(c);
      seat[c].panelName.textContent = nameOf(c);
      seat[c].dot.classList.toggle('away', !p.connected);
      seat[c].dot.title = p.connected ? 'Connected' : 'Not connected';
      seat[c].away.textContent = away ? 'Disconnected' : '';
      seat[c].clock.setAttribute('aria-label', `${nameOf(c)}'s clock`);
    }
    heading.textContent = `${nameOf('w')} against ${nameOf('b')}`;
    statusInfo.textContent = `${timeLabel(state.base, state.inc)} ${timeCategory(state.base, state.inc).toLowerCase()}`;
    if (state.status === 'over') {
      const { title, detail } = resultText({ ...state, you });
      statusTitle.textContent = title;
      setTitle(`${title}: ${nameOf('w')} vs ${nameOf('b')}`);
      if (detail) statusInfo.textContent = detail;
    } else {
      statusTitle.textContent = myTurn() ? 'Your turn' : you ? `${nameOf(state.turn)}'s turn` : `Watching. ${colorName(state.turn)} to move`;
      setTitle(myTurn() ? `● Your turn against ${nameOf(other(you))}` : `${nameOf('w')} vs ${nameOf('b')}`);
    }
    renderPosition();
    renderNotices();
    renderActions();
    tick();
  }

  function renderPosition() {
    const ply = viewPly ?? state.moves.length;
    const history = chess.history();
    moveList.update(history, ply, START_FEN);
    backToLive.hidden = live() || state.status === 'over';
    for (const c of ['w', 'b']) renderCaptured(seat[c].captured, history.slice(0, ply), fens[ply], c);
  }

  function renderNotices() {
    const items = [];
    const notice = (text, ...buttons) => items.push(h('div', { class: 'notice' }, h('span', null, text), buttons));
    const act = (label, message, primary) => h('button', { class: `btn ${primary ? 'btn-primary' : ''}`, onClick: () => tell(message) }, label);
    if (state.status === 'active') {
      if (state.firstMoveDeadline && state.moves.length === 0) {
        const who = myTurn() ? 'Make your first move' : `Waiting for ${nameOf('w')}'s first move`;
        // The number changes every second; screen readers hear the sentence only once.
        notice([`${who}. The game is called off in `, h('b', { dataset: { countdown: '' }, 'aria-live': 'off' }, String(secondsToFirstMove())), ' s.']);
      }
      if (you && state.drawOffer === other(you)) notice(`${nameOf(other(you))} offers a draw.`, act('Accept', { t: 'acceptDraw' }, true), act('Decline', { t: 'declineDraw' }));
      if (you && state.drawOffer === you) notice('You offered a draw. It stands until your opponent answers or moves.');
      if (state.claimable && myTurn()) {
        notice(state.claimable === 'threefold' ? 'This position has occurred three times. You can claim a draw.' : 'Fifty moves without a capture or pawn move. You can claim a draw.',
          h('button', { class: 'btn btn-primary', onClick: claimNow }, 'Claim draw'));
      }
      if (claimNext) notice('Your next move will claim a draw. It is only played if the claim is right.', h('button', { class: 'btn', onClick: () => { claimNext = false; renderNotices(); renderActions(); } }, 'Turn off'));
    } else {
      const asked = you && state.rematch[other(you)] && !state.rematchId;
      if (asked) notice(`${nameOf(other(you))} wants a rematch.`, act('Play again', { t: 'rematch' }, true));
      if (state.rematchId) notice('A rematch has started.', h('a', { class: 'btn btn-primary', href: `/game/${state.rematchId}` }, you ? 'Go to the game' : 'Watch it'));
    }
    // Leave untouched notices in place, so focus stays and screen readers do not repeat them.
    const key = items.map((el) => el.textContent.replace(/in \d+ s/, '')).join('|');
    if (notices.dataset.key === key) return;
    notices.dataset.key = key;
    fill(notices, items);
  }

  function renderActions() {
    const focused = actions.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    const btn = (act, name, label, onClick, extra = {}) => h('button', { class: 'btn', dataset: { act }, onClick, ...extra }, icon(name), label);
    const small = (act, name, label, onClick, extra = {}) => h('button', { class: 'btn', dataset: { act }, 'aria-label': label, title: label, onClick, ...extra }, icon(name));
    const items = [];
    if (state.status === 'active' && you) {
      items.push(state.moves.length < 2
        ? btn('abort', 'close', 'Abort', abort)
        : btn('resign', 'flag', 'Resign', resign));
      items.push(btn('draw', 'handshake', 'Draw', () => toggleMenu('draw'), { 'aria-expanded': String(menu === 'draw'), disabled: state.moves.length < 2 }));
    } else if (state.status === 'over') {
      if (you) items.push(btn('rematch', 'reset', state.rematch[you] ? 'Asked' : 'Rematch', () => tell({ t: 'rematch' }), rematchBlocked()));
      items.push(btn('analyse', 'board', 'Analyse', analyse));
    }
    items.push(
      small('flip', 'flip', 'Flip board', flip),
      small('copy', 'copy', 'Copy the game', () => toggleMenu('copy'), { 'aria-expanded': String(menu === 'copy') }),
      small('settings', 'settings', 'Settings', openSettings));
    fill(actions, items);
    if (focused) actions.querySelector(`[data-act="${focused}"]`)?.focus();
    renderMenu();
  }

  const rematchBlocked = () => ({ disabled: state.rematch[you] || !!state.rematchId || !state.players[other(you)].connected });

  function toggleMenu(name) {
    menu = menu === name ? null : name;
    renderActions();
    if (menu) menuBox.querySelector('button:not(:disabled)')?.focus();
  }

  function renderMenu() {
    if (menu === 'draw' && (state.status !== 'active' || !you)) menu = null;
    menuBox.hidden = !menu;
    menuBox.className = menu === 'copy' ? 'copy-menu' : 'draw-menu';
    const key = `${menu}${state.drawOffer}${state.claimable}${myTurn()}${claimNext}`;
    if (menuBox.dataset.key === key) return;
    menuBox.dataset.key = key;
    if (menu === 'draw') {
      const offered = state.drawOffer === you;
      fill(menuBox,
        h('button', { class: 'btn', disabled: offered, onClick: offerDraw }, offered ? 'Draw offered' : 'Offer a draw'),
        h('button', { class: 'btn', disabled: !(state.claimable && myTurn()), onClick: claimNow }, 'Claim a draw now'),
        h('button', { class: 'btn', 'aria-pressed': String(claimNext), onClick: () => { claimNext = !claimNext; menu = null; renderNotices(); renderActions(); } }, 'Claim a draw with my next move'),
        h('p', { class: 'muted small' }, 'You can claim after the same position occurs three times, or after fifty moves each without a capture or pawn move. Use the last option if the move you are about to make completes it.'));
    } else if (menu === 'copy') {
      fill(menuBox,
        h('button', { class: 'btn', onClick: () => copyText(pgn(), 'PGN') }, 'Copy PGN'),
        h('button', { class: 'btn', onClick: () => copyText(fens[viewPly ?? state.moves.length], 'FEN') }, 'Copy FEN'),
        h('button', { class: 'btn', onClick: () => copyText(movesText(chess.history(), START_FEN), 'Moves') }, 'Copy moves'));
    }
  }

  // ---- What the player can do ----
  function tell(message) {
    if (!send(message)) toast('You are offline. Try again once you are reconnected.', { error: true });
  }

  async function resign() {
    if (getSettings().confirmResign && !await confirmDialog({ title: 'Resign this game?', text: `${nameOf(other(you))} wins.`, confirm: 'Resign', cancel: 'Keep playing', danger: true })) return;
    if (state.status === 'active') tell({ t: 'resign' });
  }

  async function abort() {
    if (!await confirmDialog({ title: 'Abort this game?', text: 'It ends without a result, for both players.', confirm: 'Abort', cancel: 'Keep playing', danger: true })) return;
    if (state.status === 'active') tell({ t: 'abort' });
  }

  async function offerDraw() {
    if (getSettings().confirmDraw && !await confirmDialog({ title: 'Offer a draw?', text: `${nameOf(other(you))} can accept until their next move. You can offer once per move.`, confirm: 'Offer draw' })) return;
    menu = null;
    renderActions();
    tell({ t: 'offerDraw' });
  }

  async function claimNow() {
    if (getSettings().confirmDraw && !await confirmDialog({ title: 'Claim a draw?', text: 'The game ends at once as a draw.', confirm: 'Claim draw' })) return;
    menu = null;
    renderActions();
    tell({ t: 'claimDraw' });
  }

  function flip() { flipped = !flipped; layout(); }

  function pgn() {
    return chess.pgn(pgnHeaders({ white: nameOf('w'), black: nameOf('b'), result: state.result, reason: state.reason, base: state.base, inc: state.inc, date: state.startedAt }));
  }

  function analyse() {
    navigate(`/analysis?game=${encodeURIComponent(state.id)}`, { state: { pgn: pgn(), flipped: you === 'b' } });
  }

  // ---- The end ----
  function onFinished() {
    playSound('gameEnd');
    board.clearPremoves();
    menu = null;
    renderActions();
    saveForGuest();
    const { title, detail } = resultText({ ...state, you });
    announce(`${title}. ${detail}`);
    document.querySelectorAll('dialog[open]').forEach((d) => d.close()); // a resign question that no longer applies
    const body = h('div', { class: 'stack' });
    resultDialog = { body, ...openDialog({ title: 'Game over', content: body, className: 'dialog-small', onClose: () => { resultDialog = null; } }) };
    renderResultDialog();
  }

  function renderResultDialog() {
    const { title, detail } = resultText({ ...state, you });
    const theyAsked = you && state.rematch[other(you)];
    const gone = you && !state.players[other(you)].connected;
    const label = state.rematch[you] ? `Waiting for ${nameOf(other(you ?? 'w'))}…` : theyAsked ? 'Accept rematch' : gone ? 'Opponent has left' : 'Rematch';
    const key = `${label}${state.rematchId}`;
    if (resultDialog.key === key) return;
    resultDialog.key = key;
    fill(resultDialog.body,
      h('div', null, h('p', { class: 'result-title' }, title), h('p', null, detail)),
      h('p', { class: 'result-names' }, `${nameOf('w')} (White) against ${nameOf('b')} (Black), ${timeLabel(state.base, state.inc)}`),
      h('div', { class: 'dialog-actions' },
        you && h('button', { class: 'btn btn-primary btn-big', onClick: () => tell({ t: 'rematch' }), ...rematchBlocked() }, label),
        state.result !== '*' && h('button', { class: 'btn', onClick: analyse }, 'Analyse the game'),
        h('a', { class: 'btn', href: '/' }, 'New game')));
  }

  function saveForGuest() {
    if (!you || isUser() || state.result === '*' || state.status !== 'over') return;
    const outcome = state.result === '1/2-1/2' ? 'draw' : (state.result === '1-0') === (you === 'w') ? 'win' : 'loss';
    saveRecentGame({
      id: state.id, white: nameOf('w'), black: nameOf('b'), color: you, result: state.result, outcome, reason: state.reason,
      base: state.base, inc: state.inc, endedAt: state.endedAt, pgn: pgn(),
    });
  }

  // ---- Start ----
  const offKeys = bindKeys({
    step: (d) => goTo((viewPly ?? state.moves.length) + d), first: () => goTo(0), last: () => goTo(state.moves.length), flip,
  });
  const offSettings = subscribe(() => { layout(); render(); });
  const timer = setInterval(tick, 50);
  applyMoves(state.moves);
  layout();
  render();
  setLink(link);
  drawBoard({ animate: false });
  saveForGuest(); // finished while this page was closed
  if (you && state.status === 'active' && state.moves.length === 0) announce(`The game has started. You play ${colorName(you)}.`);

  return {
    update, onError, setLink, syncClock,
    destroy() {
      clearInterval(timer);
      offKeys();
      offSettings();
      resultDialog?.close();
      board.destroy();
    },
  };
}
