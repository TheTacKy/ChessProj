import test from 'node:test';
import assert from 'node:assert/strict';
import { START_FEN, applyMove, legalMoves, parseFen } from '../../public/js/shared/position.js';

function perft(position, depth) {
  const moves = legalMoves(position);
  if (depth === 1) return moves.length;
  return moves.reduce((sum, move) => sum + perft(applyMove(position, move), depth - 1), 0);
}

// https://www.chessprogramming.org/Perft_Results, plus known traps for en passant, castling
// and promotion.
const CASES = [
  ['start', START_FEN, [20, 400, 8902, 197281]],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
  ['position 3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238, 674624]],
  ['position 4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467, 422333]],
  ['position 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
  ['position 6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
  ['en passant would expose the king', '3k4/3p4/8/K1P4r/8/8/8/8 b - - 0 1', [18, 92, 1670, 10138]],
  ['en passant gives check', '8/8/1k6/2b5/2pP4/8/5K2/8 b - d3 0 1', [15, 126, 1928, 13931]],
  ['castling gives check', '5k2/8/8/8/8/8/8/4K2R w K - 0 1', [15, 66, 1198, 6399]],
  ['castling rights end with a captured rook', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', [26, 568, 13744]],
  ['castling prevented', 'r3k2r/8/3Q4/8/8/5q2/8/R3K2R b KQkq - 0 1', [44, 1494, 50509]],
  ['promote out of check', '2K2r2/4P3/8/8/8/8/8/3k4 w - - 0 1', [11, 133, 1442, 19174]],
  ['promotions', 'n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1', [24, 496, 9483, 182838]],
];

for (const [name, fen, counts] of CASES) {
  test(`perft: ${name}`, () => {
    const position = parseFen(fen);
    counts.forEach((count, index) => assert.equal(perft(position, index + 1), count));
  });
}
