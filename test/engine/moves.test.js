import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START_FEN } from '../../public/js/shared/chess.js';

const sans = (game, square) => game.moves(square && { square }).map((move) => move.san).sort();

test('describes a move completely', () => {
  const game = new Chess();
  assert.deepEqual(game.move({ from: 'e2', to: 'e4' }), {
    from: 'e2',
    to: 'e4',
    color: 'w',
    piece: 'p',
    san: 'e4',
    uci: 'e2e4',
    flags: { double: true },
    fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  });
  assert.equal(game.turn, 'b');
  assert.deepEqual(game.get('e4'), { type: 'p', color: 'w' });
  assert.equal(game.get('e2'), null);
  assert.equal(game.get('z9'), null);
  assert.equal(game.kingSquare('b'), 'e8');
});

test('rejects illegal and malformed moves without changing the game', () => {
  const game = new Chess();
  const inputs = [
    { from: 'e2', to: 'e5' }, { from: 'e7', to: 'e5' }, { from: 'e4', to: 'e5' }, {}, null,
    undefined, 7, '', 'e5', 'Ke2', 'Qxh7', { from: ['e2'], to: 'e4' }, 'x'.repeat(100000),
  ];
  for (const input of inputs) assert.equal(game.move(input), null);
  assert.equal(game.fen(), START_FEN);
});

test('undo restores everything', () => {
  const game = new Chess();
  assert.equal(game.undo(), null);
  for (const san of ['e4', 'e5', 'Ke2']) game.move(san);
  assert.equal(game.undo().san, 'Ke2');
  assert.equal(game.fen(), 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
  game.undo();
  game.undo();
  assert.equal(game.fen(), START_FEN);
  assert.deepEqual(game.history(), []);
});

test('en passant removes the pawn and is only possible at once', () => {
  const game = new Chess();
  for (const san of ['e4', 'a6', 'e5', 'd5']) game.move(san);
  assert.equal(game.fen().split(' ')[3], 'd6');
  const move = game.move({ from: 'e5', to: 'd6' });
  assert.equal(move.captured, 'p');
  assert.equal(move.san, 'exd6');
  assert.deepEqual(move.flags, { enPassant: true });
  assert.equal(game.get('d5'), null);
  game.undo();
  game.move('h3');
  game.move('h6');
  assert.equal(game.move('exd6'), null);
});

test('en passant is refused when it would expose the king along the rank', () => {
  const game = new Chess('8/8/8/8/k2p3Q/8/4P3/4K3 w - - 0 1');
  game.move('e4');
  assert.equal(game.fen().split(' ')[3], '-');
  assert.equal(game.move({ from: 'd4', to: 'e3' }), null);
});

test('castling', () => {
  const start = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  const game = new Chess(start);
  const move = game.move('O-O');
  assert.deepEqual(move.flags, { castle: 'k' });
  assert.equal(move.uci, 'e1g1');
  assert.equal(game.fen(), 'r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1');
  assert.equal(game.move('O-O'), null, 'through check on f8');
  assert.equal(game.move('0-0-0').to, 'c8');

  const castles = (fen) => sans(new Chess(fen), 'e1').filter((san) => san.startsWith('O'));
  assert.deepEqual(castles(start), ['O-O', 'O-O-O']);
  assert.deepEqual(castles('4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1'), [], 'out of check');
  assert.deepEqual(castles('3rk3/8/8/8/8/8/8/R3K2R w KQ - 0 1'), ['O-O'], 'through check');
  assert.deepEqual(castles('1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1'), ['O-O', 'O-O-O'], 'b1 may be attacked');
  assert.deepEqual(castles('4k3/8/8/8/8/8/8/R3K2R w - - 0 1'), []);
  assert.deepEqual(castles('4k3/8/8/8/8/8/8/RN2K1NR w KQ - 0 1'), []);
});

test('promotion gives four moves and needs a choice', () => {
  const game = new Chess('3r3k/4P3/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(game.moves({ square: 'e7' }).length, 8);
  assert.equal(game.move({ from: 'e7', to: 'e8' }), null);
  assert.equal(game.move({ from: 'e7', to: 'e8', promotion: 'k' }), null);
  assert.equal(game.move('e8'), null);
  const move = game.move({ from: 'e7', to: 'd8', promotion: 'n' });
  assert.equal(move.san, 'exd8=N');
  assert.equal(move.uci, 'e7d8n');
  assert.equal(move.captured, 'r');
});

test('SAN disambiguation', () => {
  assert.deepEqual(sans(new Chess('7k/8/8/8/8/8/8/R4RK1 w - - 0 1')).filter((san) => san.endsWith('d1')),
    ['Rad1', 'Rfd1']);
  assert.deepEqual(sans(new Chess('R7/8/8/8/8/7k/8/R3K3 w - - 0 1')).filter((san) => san.endsWith('a4')),
    ['R1a4', 'R8a4']);
  const queens = sans(new Chess('8/k7/8/8/4Q2Q/8/8/K6Q w - - 0 1'));
  assert.ok(queens.includes('Qh4e1') && queens.includes('Qee1') && queens.includes('Q1e1'));
  // The knight on e2 is pinned, so the other one needs no file.
  assert.ok(sans(new Chess('4r2k/8/8/8/8/8/4N3/N3K3 w - - 0 1')).includes('Nc2'));
  assert.ok(sans(new Chess('4r2k/8/8/8/1N6/8/4N3/4K3 w - - 0 1')).includes('Nc6'));
});

test('reads loosely written SAN', () => {
  const reads = (fen, text, san) => assert.equal(new Chess(fen).move(text)?.san, san, text);
  for (const text of ['Nf3', 'Ngf3', 'Ng1f3', 'N1f3', 'Nf3!?', 'Nxf3', 'g1f3', 'g1-f3', 'Nf3+']) {
    reads(START_FEN, text, 'Nf3');
  }
  const promotion = '7k/4P3/8/8/8/8/8/K7 w - - 0 1';
  for (const text of ['e8=Q+', 'e8Q', 'e8=Q', 'e7e8q', 'e7-e8=Q']) reads(promotion, text, 'e8=Q+');
  reads('4k3/8/8/8/8/8/8/R3K3 w Q - 0 1', 'e1c1', 'O-O-O');
  const twoRooks = '7k/8/8/8/8/8/8/R4RK1 w - - 0 1';
  assert.equal(new Chess(twoRooks).move('Rd1'), null, 'ambiguous');
});

test('moves() is fast enough', () => {
  const game = new Chess('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  for (let i = 0; i < 50; i++) game.moves();
  const start = performance.now();
  for (let i = 0; i < 100; i++) game.moves();
  assert.ok((performance.now() - start) / 100 < 5);
});
