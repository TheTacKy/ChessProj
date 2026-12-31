import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess, START_FEN } from '../../public/js/shared/chess.js';

test('valid FENs come back unchanged', () => {
  for (const fen of [
    START_FEN,
    'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 5 31',
    '8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1',
    '4k2r/8/8/8/8/8/8/R3K3 b Qk - 99 120',
  ]) assert.equal(new Chess(fen).fen(), fen);
});

test('missing counters, odd spacing and castling order are tolerated', () => {
  const [board] = START_FEN.split(' ');
  assert.equal(new Chess(`  ${board}  w kqKQ - `).fen(), START_FEN);
  assert.equal(new Chess(`${board} w KQkq - 4`).fen(), `${board} w KQkq - 4 1`);
  assert.equal(new Chess(`${board} w KQkq - 0 0`).fen(), START_FEN);
});

test('the en passant square is dropped unless it can be used', () => {
  const field = (fen) => new Chess(fen).fen().split(' ')[3];
  assert.equal(field('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1'), '-');
  assert.equal(field('8/8/8/8/k2pP2Q/8/8/4K3 b - e3 0 1'), '-');
  assert.equal(field('4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1'), 'e3');
});

test('invalid FENs are refused with a readable message', () => {
  const cases = [
    [null, /text/],
    ['', /needs the board/],
    ['8/8/8/8/8/8/8/8 w - - 0 1', /king/],
    ['kk6/8/8/8/8/8/8/K7 w - - 0 1', /Black needs exactly one king/],
    ['k7/8/8/8/8/8/8/K6P w - - 0 1', /pawns/],
    ['k6p/8/8/8/8/8/8/K7 w - - 0 1', /pawns/],
    ['k7/pppppppp/p7/8/8/8/8/K7 w - - 0 1', /8 pawns/],
    ['k7/8/8/8/8/8/K7 w - - 0 1', /8 ranks/],
    ['k8/8/8/8/8/8/8/K7 w - - 0 1', /rank 8/],
    ['k6/8/8/8/8/8/8/K7 w - - 0 1', /rank 8/],
    ['k43/8/8/8/8/8/8/K7 w - - 0 1', /two numbers/],
    ['kx6/8/8/8/8/8/8/K7 w - - 0 1', /unknown piece/],
    ['k7/8/8/8/8/8/8/K7 x - - 0 1', /side to move/],
    ['k7/8/8/8/8/8/8/K6r b - - 0 1', /not to move is in check/],
    ['kK6/8/8/8/8/8/8/8 w - - 0 1', /in check/],
    ['4k3/8/8/8/8/8/8/4K3 w K - 0 1', /castling right "K"/],
    ['r3k3/8/8/8/8/8/8/4K3 w qq - 0 1', /castling/],
    ['4k3/8/8/8/8/8/8/4K3 w HAha - 0 1', /castling/],
    ['4k3/8/8/8/8/8/8/4K3 b - e3 0 1', /en passant/],
    ['4k3/8/8/8/4P3/8/4P3/4K3 b - e3 0 1', /en passant/],
    ['4k3/8/8/8/4P3/8/8/4K3 w - e3 0 1', /en passant/],
    ['4k3/8/8/8/8/8/8/4K3 w - - -1 1', /halfmove clock/],
    ['4k3/8/8/8/8/8/8/4K3 w - - 0 1.5', /move number/],
    ['4k3/8/8/8/8/8/8/4K3 w - - 0 1 extra', /needs the board/],
    [' '.repeat(1e6), /too long/],
  ];
  for (const [fen, message] of cases) assert.throws(() => new Chess(fen), message, String(fen).slice(0, 80));
});
