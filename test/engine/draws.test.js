import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../public/js/shared/chess.js';
import { START_FEN, applyMove, isKingInCheck, legalMoves, parseFen, positionKey } from '../../public/js/shared/position.js';
import { isMateImpossible } from '../../public/js/shared/mating.js';

const DRAW = '1/2-1/2';
const play = (game, text) => {
  for (const san of text.split(' ')) assert.ok(game.move(san), san);
  return game;
};
const reason = (fen) => new Chess(fen).status().reason;

test('checkmate and stalemate', () => {
  assert.deepEqual(new Chess().status(), { over: false });
  const foolsMate = play(new Chess(), 'f3 e5 g4 Qh4');
  assert.equal(foolsMate.history().at(-1).san, 'Qh4#');
  assert.deepEqual(foolsMate.status(), { over: true, result: '0-1', reason: 'checkmate' });
  assert.equal(foolsMate.claimableDraw(), null);
  assert.deepEqual(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').status(),
    { over: true, result: DRAW, reason: 'stalemate' });
});

test('threefold can be claimed on the board or with the intended move', () => {
  const game = play(new Chess(), 'Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1');
  assert.equal(game.repetitionCount(), 2);
  assert.equal(game.claimableDraw(), null);
  assert.equal(game.claimableDraw({ from: 'f6', to: 'g8' }), 'threefold');
  assert.equal(game.claimableDraw({ from: 'f6', to: 'e4' }), null);
  assert.equal(game.claimableDraw({ from: 'f6', to: 'f1' }), null, 'illegal move');
  assert.equal(game.history().length, 7, 'claiming does not play the move');
  game.move('Ng8');
  assert.equal(game.repetitionCount(), 3);
  assert.equal(game.claimableDraw(), 'threefold');
  assert.deepEqual(game.status(), { over: false });
});

test('fivefold ends the game', () => {
  const game = play(new Chess(), Array(4).fill('Nf3 Nf6 Ng1 Ng8').join(' '));
  assert.deepEqual(game.status(), { over: true, result: DRAW, reason: 'fivefold' });
  game.undo();
  assert.deepEqual(game.status(), { over: false });
});

test('repetition looks at castling rights', () => {
  const game = play(new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'Rb1 Rb8 Ra1 Ra8');
  assert.equal(game.repetitionCount(), 1);
  play(game, 'Rb1 Rb8 Ra1 Ra8');
  assert.equal(game.repetitionCount(), 2);
});

test('repetition counts en passant only if the capture is legal', () => {
  const shuffle = 'Ke7 Ke2 Ke8 Ke1';
  const legal = play(new Chess('4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1'), `e4 ${shuffle}`);
  assert.equal(legal.repetitionCount(), 1);
  const noCapture = play(new Chess('4k3/8/8/8/7p/8/4P3/4K3 w - - 0 1'), `e4 ${shuffle}`);
  assert.equal(noCapture.repetitionCount(), 2);
  const pinned = play(new Chess('8/8/8/8/k2p3Q/8/4P3/4K3 w - - 0 1'), 'e4 Kb4 Ke2 Ka4 Ke1');
  assert.equal(pinned.repetitionCount(), 2);
});

test('fifty and seventy-five moves', () => {
  const claim = (clock, move) => new Chess(`4k3/8/8/8/8/8/4P3/R3K3 w - - ${clock} 90`).claimableDraw(move);
  assert.equal(claim(98, { from: 'a1', to: 'a2' }), null);
  assert.equal(claim(99), null);
  assert.equal(claim(99, { from: 'a1', to: 'a2' }), 'fifty');
  assert.equal(claim(99, { from: 'e2', to: 'e4' }), null);
  assert.equal(claim(100), 'fifty');
  assert.equal(reason('4k3/8/8/8/8/8/4P3/R3K3 w - - 149 90'), undefined);
  assert.equal(reason('4k3/8/8/8/8/8/4P3/R3K3 w - - 150 90'), 'seventy-five');
});

test('checkmate on the 75th move wins', () => {
  const game = new Chess('6k1/5ppp/8/8/8/8/8/R3K3 w - - 149 90');
  game.move('Ra8');
  assert.equal(game.halfmoveClock, 150);
  assert.deepEqual(game.status(), { over: true, result: '1-0', reason: 'checkmate' });
});

test('dead positions by material', () => {
  for (const board of [
    '4k3/8/8/8/8/8/8/4K3', '4k3/8/8/8/8/8/8/4KB2', '4k3/8/8/8/8/8/8/4K1N1',
    '2b1k3/8/8/8/8/8/8/4KB2', '2b1k3/8/b7/8/8/3B4/8/4KB2', // light-squared bishops only
  ]) assert.equal(reason(`${board} w - - 0 1`), 'dead-position', board);
  for (const board of [
    '4kb2/8/8/8/8/8/8/4KB2', '4k1n1/8/8/8/8/8/8/4K1N1', '4k1n1/8/8/8/8/8/8/4KB2',
    '4k3/8/8/8/8/8/8/3NK1N1', '4k3/8/8/8/8/8/4P3/4K3', '4k3/8/8/8/8/8/8/4K2R',
  ]) assert.equal(reason(`${board} w - - 0 1`), undefined, board);
});

test('dead positions by locked pawns', () => {
  const dead = [
    '4k3/8/8/p1p1p1p1/P1P1P1P1/8/8/4K3 w - - 0 1',
    '4k3/8/8/1p1p1p1p/1P1P1P1P/8/8/4K3 b - - 0 1',
    '4k3/8/8/4p1p1/p1p1P1P1/P1P5/8/4K3 w - - 0 1',
  ];
  for (const fen of dead) assert.equal(reason(fen), 'dead-position', fen);
  const alive = [
    '4k3/8/8/p1p1p3/P1P1P3/8/8/4K3 w - - 0 1', // open kingside
    '4k3/8/8/p1p1p1p1/P1P1P1P1/8/8/4KN2 w - - 0 1', // a knight can sacrifice itself
    '4k3/8/8/p1p1p1p1/P1P1P1P1/8/7P/4K3 w - - 0 1', // a spare pawn
  ];
  for (const fen of alive) assert.equal(reason(fen), undefined, fen);
});

test('dead positions by force', () => {
  // The king must take the last piece.
  assert.equal(reason('k7/1Q6/8/8/8/8/8/K7 b - - 0 1'), 'dead-position');
  // Here it can also step away.
  assert.equal(reason('8/8/8/3kQ3/8/8/8/K7 b - - 0 1'), undefined);
});

// Seeded random positions with mostly locked pawns, the kings and sometimes a bishop each.
function* lockedPositions(rounds, withBishops) {
  let seed = 7;
  const random = (limit) => {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  };
  for (let round = 0; round < rounds; round++) {
    const board = new Array(64).fill(' ');
    for (let file = 0; file < 8; file++) {
      if (random(5) === 0) continue;
      const square = (2 + random(3)) * 8 + file;
      board[square] = 'P';
      board[square + 8] = 'p';
    }
    for (const piece of withBishops ? 'KkBb' : 'Kk') {
      const square = random(64);
      if (board[square] === ' ') board[square] = piece;
    }
    const rows = [7, 6, 5, 4, 3, 2, 1, 0].map((rank) =>
      board.slice(rank * 8, rank * 8 + 8).join('').replace(/ +/g, (gap) => gap.length));
    try {
      yield parseFen(`${rows.join('/')} ${'wb'[random(2)]} - -`);
    } catch {
      // Overwritten king or impossible check: try the next one.
    }
  }
}

// Visits every position that can be reached, independently of the engine's own shortcuts.
// Null if there are too many.
function mateReachable(start, color, limit) {
  const queue = [start];
  const seen = new Set([positionKey(start)]);
  for (const position of queue) {
    const moves = legalMoves(position);
    if (!moves.length && position.turn !== color && isKingInCheck(position.board, position.turn)) return true;
    for (const move of moves) {
      const next = applyMove(position, move);
      const key = positionKey(next);
      if (seen.has(key)) continue;
      if (seen.size >= limit) return null;
      seen.add(key);
      queue.push(next);
    }
  }
  return false;
}

test('locked pawns are never called dead when a mate can be reached', () => {
  let proven = 0;
  for (const position of lockedPositions(5000, false)) {
    if (!isMateImpossible(position, ['w'], 0)) continue;
    proven++;
    assert.equal(mateReachable(position, 'w', 6000), false, positionKey(position));
    if (proven === 25) break;
  }
  assert.equal(proven, 25);
});

test('locked pawns with bishops: a proven position has no mate either', () => {
  let proven = 0;
  for (const position of lockedPositions(20000, true)) {
    const hasBishop = position.board.some((piece) => piece?.type === 'b' && piece.color === 'w');
    if (!hasBishop || !isMateImpossible(position, ['w'], 0)) continue;
    proven++;
    assert.notEqual(mateReachable(position, 'w', 3000), true, positionKey(position));
    if (proven === 10) break;
  }
  assert.ok(proven > 0);
});

test('FIDE 6.9: who could still give mate', () => {
  const can = (board, color, turn = 'w') => new Chess(`${board} ${turn} - - 0 1`).canPossiblyMate(color);
  const cases = [
    ['4k3/8/8/8/8/8/8/4K3', false],
    ['4k3/8/8/8/8/8/8/4KQ2', true],
    ['4k3/8/8/8/8/8/8/4KR2', true],
    ['4k3/8/8/8/8/8/4P3/4K3', true],
    ['4k3/8/8/8/8/8/8/3NKN2', true],
    ['4k3/8/8/8/8/8/8/3BKN2', true],
    ['4k3/8/8/8/8/8/8/2B1KB2', true],
    ['4k3/8/8/8/8/8/8/4KN2', false],
    ['3qk3/8/8/8/8/8/8/4KN2', false],
    ['3rk3/8/8/8/8/8/8/4KN2', true],
    ['3bk3/8/8/8/8/8/8/4KN2', true],
    ['3nk3/8/8/8/8/8/8/4KN2', true],
    ['4k3/4p3/8/8/8/8/8/4KN2', true],
    ['4k3/8/8/8/8/8/8/4KB2', false],
    ['3qk3/8/8/8/8/8/8/4KB2', false],
    ['3rk3/8/8/8/8/8/8/4KB2', false],
    ['3nk3/8/8/8/8/8/8/4KB2', true],
    ['4k3/4p3/8/8/8/8/8/4KB2', true],
    ['4kb2/8/8/8/8/8/8/4KB2', true], // opposite shades
    ['2b1k3/8/8/8/8/8/8/4KB2', false], // same shade
  ];
  for (const [board, expected] of cases) assert.equal(can(board, 'w'), expected, board);
  assert.equal(can('3qk3/8/8/8/8/8/8/4K3', 'w'), false);
  assert.equal(can('3qk3/8/8/8/8/8/8/4K3', 'b'), true);
  assert.equal(new Chess().canPossiblyMate('w'), true);
  // Black must take the queen, so White can never mate although the material would do.
  assert.equal(can('k7/1Q6/8/8/8/8/8/K7', 'w', 'b'), false);
  // A finished checkmate counts for the winner only.
  assert.equal(can('R5k1/5ppp/8/8/8/8/8/4K3', 'w', 'b'), true);
  assert.equal(can('R5k1/5ppp/8/8/8/8/8/4K3', 'b', 'b'), false);
  assert.equal(new Chess(START_FEN).isDeadPosition(), false);
});
