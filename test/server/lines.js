// Finds long legal games for the tests, with the chess.js package so that the site's own engine is not
// checked against itself. Seeded, so every run plays the same games.
import { Chess } from 'chess.js';

function random(seed) {
  let x = seed + 0x9e3779b9;
  return () => {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x1234567;
    return ((x ^ (x >>> 13)) >>> 0) / 2 ** 32;
  };
}

// Not isGameOver(): that also ends a game at fifty moves, which here is only a possible claim.
const ended = (game) =>
  game.isCheckmate() || game.isStalemate() || game.isInsufficientMaterial() || game.isThreefoldRepetition();

function search({ done, prefer, start = [], maxPlies }) {
  for (let seed = 1; seed < 500; seed++) {
    const next = random(seed);
    const game = new Chess();
    const line = [];
    for (const move of start) line.push(game.move(move).lan);
    while (line.length <= maxPlies) {
      if (done(game)) return line;
      const candidates = game.moves({ verbose: true }).map((move) => ({ move, rank: prefer(move, game) + next() }));
      candidates.sort((a, b) => b.rank - a.rank);
      let played = false;
      for (const { move } of candidates) {
        game.move(move);
        if (done(game) || !ended(game)) {
          line.push(move.lan);
          played = true;
          break;
        }
        game.undo();
      }
      if (!played) break;
    }
  }
  throw new Error('No line found');
}

const count = (game, color) => game.board().flat().filter((p) => p && (!color || p.color === color)).length;

/** Ends with only the two kings left. */
export const bareKings = () =>
  search({ done: (game) => count(game) === 2, prefer: (move) => (move.captured ? 10 : 0), maxPlies: 300 });

/** Black to move, with material, against a bare white king. */
export const whiteBareKing = () =>
  search({
    done: (game) => count(game, 'w') === 1 && game.turn() === 'b' && !game.isInsufficientMaterial() && !game.isGameOver(),
    prefer: (move) => (move.captured ? (move.color === 'b' ? 10 : -10) : 0),
    maxPlies: 200,
  });

/** 1.e4 e5, then `plies` moves without a pawn move, a capture or a third repetition. */
export const quietMoves = (plies) =>
  search({
    start: ['e4', 'e5'],
    done: (game) => Number(game.fen().split(' ')[4]) >= plies,
    prefer: (move) => (move.captured || move.piece === 'p' ? -10 : 0),
    maxPlies: plies + 2,
  });
