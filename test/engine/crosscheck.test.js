import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess as Reference } from 'chess.js';
import { Chess, START_FEN } from '../../public/js/shared/chess.js';

// Plays seeded random games side by side with the chess.js package.
const STARTS = [
  START_FEN,
  'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
  '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
  'n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1',
  '4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1',
];
const GAMES = 30;
const MAX_PLIES = 160;

const byUci = (a, b) => (a.uci < b.uci ? -1 : 1);

test('random games agree with chess.js', () => {
  let seed = 20240;
  const random = (limit) => {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  };
  for (let round = 0; round < GAMES; round++) {
    const start = STARTS[round % STARTS.length];
    const game = new Chess(start);
    const reference = new Reference(start);
    for (let ply = 0; ply < MAX_PLIES; ply++) {
      const moves = game.moves().sort(byUci);
      const expected = reference.moves({ verbose: true })
        .map((move) => ({ uci: move.lan, san: move.san, fenAfter: move.after, captured: move.captured }))
        .sort(byUci);
      assert.deepEqual(
        moves.map(({ uci, san, fenAfter, captured }) => ({ uci, san, fenAfter, captured })),
        expected,
        game.fen(),
      );
      assert.equal(game.inCheck(), reference.inCheck());
      assert.equal(game.isCheckmate(), reference.isCheckmate());
      assert.equal(game.isStalemate(), reference.isStalemate());
      // Ours also finds locked and forced positions, so it may be dead without theirs being so.
      if (reference.isInsufficientMaterial()) assert.ok(game.isDeadPosition(), game.fen());
      assert.equal(game.repetitionCount() >= 3, reference.isThreefoldRepetition(), game.fen());
      if (!moves.length) break;
      const move = moves[random(moves.length)];
      assert.equal(game.move(ply % 2 ? move.san : move).fenAfter, move.fenAfter);
      reference.move(move.san);
      assert.equal(game.fen(), move.fenAfter);
    }
    const back = Chess.fromPgn(game.pgn({ White: 'x' })).game;
    assert.deepEqual(back.history(), game.history());
    const theirs = new Reference();
    theirs.loadPgn(game.pgn());
    assert.equal(theirs.fen(), game.fen());
  }
});
