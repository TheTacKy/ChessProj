// Wording and number formats shared by the views.

export const PRESETS = [
  { group: 'Bullet', items: [[60, 0], [60, 1], [120, 1]] },
  { group: 'Blitz', items: [[180, 0], [180, 2], [300, 0], [300, 3]] },
  { group: 'Rapid', items: [[600, 0], [600, 5], [900, 10], [1800, 0]] },
];

export function timeLabel(base, inc) {
  const minutes = { 15: '¼', 30: '½', 45: '¾' }[base] ?? String(Math.round((base / 60) * 100) / 100);
  return `${minutes}+${inc}`;
}

export function timeCategory(base, inc) {
  const estimate = base + 40 * inc;
  if (estimate < 180) return 'Bullet';
  if (estimate < 600) return 'Blitz';
  if (estimate < 3600) return 'Rapid';
  return 'Classical';
}

/** "10 minutes each, plus 5 seconds a move" */
export function timeWords(base, inc) {
  const m = Math.round((base / 60) * 100) / 100;
  const time = base < 60 ? `${base} seconds` : `${m} minute${m === 1 ? '' : 's'}`;
  return `${time} each${inc ? `, plus ${inc} second${inc === 1 ? '' : 's'} a move` : ', no extra time'}`;
}

const pad = (n) => String(n).padStart(2, '0');

export function clockText(ms, tenths = true) {
  ms = Math.max(0, ms);
  if (tenths && ms < 20000) {
    const t = Math.ceil(ms / 100);
    return `0:${pad(Math.floor(t / 10))}.${t % 10}`;
  }
  const s = Math.ceil(ms / 1000);
  const hours = Math.floor(s / 3600);
  const min = Math.floor(s / 60) % 60;
  return hours ? `${hours}:${pad(min)}:${pad(s % 60)}` : `${min}:${pad(s % 60)}`;
}

export const colorName = (c) => (c === 'w' ? 'White' : 'Black');
export const other = (c) => (c === 'w' ? 'b' : 'w');

const REASONS = {
  checkmate: 'by checkmate',
  resignation: 'by resignation',
  timeout: 'on time',
  'timeout-no-mate': 'time ran out, but the other side has no way to checkmate',
  stalemate: 'by stalemate',
  'dead-position': 'checkmate is no longer possible for either side',
  threefold: 'by threefold repetition',
  fivefold: 'by fivefold repetition',
  fifty: 'by the fifty-move rule',
  'seventy-five': 'by the seventy-five-move rule',
  agreement: 'by agreement',
};
export const reasonText = (reason) => REASONS[reason] ?? reason ?? '';

/** Headline and detail line for a finished game, from the viewer's side when they played. */
export function resultText({ result, reason, you }) {
  if (result === '*' || reason === 'aborted') return { title: 'Game aborted', detail: 'It was called off before it got going, so it does not count.' };
  const detail = reasonText(reason).replace(/^./, (c) => c.toUpperCase());
  if (result === '1/2-1/2') return { title: 'Draw', detail };
  const winner = result === '1-0' ? 'w' : 'b';
  if (!you) return { title: `${colorName(winner)} won`, detail };
  return { title: winner === you ? 'You won' : 'You lost', detail };
}

/** Standard headers for a PGN export. `game` has white, black, result, reason, base, inc, endedAt. */
export function pgnHeaders({ white, black, result, reason, base, inc, date }) {
  const d = new Date(date ?? Date.now());
  const termination = { timeout: 'time forfeit', 'timeout-no-mate': 'time forfeit', aborted: 'abandoned' }[reason] ?? (reason ? 'normal' : 'unterminated');
  return {
    Event: 'ChessProj game',
    Site: location.origin,
    Date: `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`,
    Round: '-',
    White: white || 'White',
    Black: black || 'Black',
    Result: result || '*',
    TimeControl: inc ? `${base}+${inc}` : String(base),
    Termination: termination,
  };
}

/** "1. e4 e5 2. Nf3", from Move objects; copes with positions where Black moves first. */
export function movesText(moves, startFen) {
  const parts = startFen?.split(' ') ?? [];
  let number = Number(parts[5]) || 1;
  let black = parts[1] === 'b';
  const out = [];
  moves.forEach((m, i) => {
    if (!black) out.push(`${number}. ${m.san}`);
    else out.push(i === 0 ? `${number}... ${m.san}` : m.san);
    if (black) number++;
    black = !black;
  });
  return out.join(' ');
}

export function when(ms) {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
}
