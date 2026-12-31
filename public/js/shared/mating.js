// Can a player still be checkmated by some series of legal moves? This decides dead positions
// (FIDE 5.2.2) and whether running out of time loses (FIDE 6.9).
//
// Every answer of "cannot" is a proof. When nothing is proven, mate is taken to be possible.

import {
  PAWN_ATTACKS, applyMove, getPieceMoves, isKingInCheck, legalMoves, otherColor,
  pawnDirection, positionKey, rankOf, fileOf,
} from './position.js';

const isLightSquare = (square) => (fileOf(square) + rankOf(square)) % 2 === 1;

/** True if no arrangement of the material left on the board lets `color` give checkmate. */
function lacksMaterial({ board }, color) {
  const own = [];
  const enemy = [];
  const bishopShades = new Set();
  board.forEach((piece, square) => {
    if (!piece || piece.type === 'k') return;
    (piece.color === color ? own : enemy).push(piece.type);
    if (piece.type === 'b') bishopShades.add(isLightSquare(square));
  });
  if (!own.length) return true;
  // A single knight needs an enemy piece that blocks its own king's escape without being able to
  // take the knight. Queens always can.
  if (own.length === 1 && own[0] === 'n') return enemy.every((type) => type === 'q');
  // Bishops of one shade need an enemy piece that blocks a square of the other shade and cannot
  // take the bishop or step in between. Rooks and queens always can.
  if (own.every((type) => type === 'b')) {
    return bishopShades.size === 1 && !enemy.includes('p') && !enemy.includes('n');
  }
  return false;
}

/**
 * Proves for positions with locked pawns that they stay locked forever and that `color` can never
 * give check. Each piece gets the set of squares it could ever reach if all other pieces except
 * pawns were out of its way, which is never less than it can really reach.
 */
function isLockedOut({ board, turn, enPassant }, color) {
  if (enPassant >= 0 || isKingInCheck(board, turn)) return false;

  const pawnAttacks = { w: new Set(), b: new Set() };
  const pawnsOnly = board.map((piece) => (piece?.type === 'p' ? piece : null));
  for (let square = 0; square < 64; square++) {
    const pawn = pawnsOnly[square];
    if (!pawn) continue;
    if (!pawnsOnly[square + pawnDirection(pawn.color)]) return false; // could advance
    for (const target of PAWN_ATTACKS[pawn.color][square]) {
      if (pawnsOnly[target] && pawnsOnly[target].color !== pawn.color) return false; // could capture
      pawnAttacks[pawn.color].add(target);
    }
  }

  const reach = { w: new Set(), b: new Set() }; // squares the pieces other than the king can reach
  const kingReach = {};
  for (let start = 0; start < 64; start++) {
    const piece = board[start];
    if (!piece || piece.type === 'p') continue;
    const isKing = piece.type === 'k';
    const guarded = pawnAttacks[otherColor(piece.color)];
    if (!isKing && guarded.has(start)) return false; // a pawn could take it
    const seen = new Set([start]);
    for (const from of seen) {
      for (const to of getPieceMoves(piece.type, from, piece.color, pawnsOnly)) {
        if (guarded.has(to)) {
          if (isKing) continue; // never legal
          return false; // a pawn could take it
        }
        if (pawnsOnly[to]) return false; // it could take a pawn
        seen.add(to);
      }
    }
    if (isKing) kingReach[piece.color] = seen;
    else for (const square of seen) reach[piece.color].add(square);
  }
  // The pawns never move and no king steps next to them into check, so only pieces could give check.
  const target = kingReach[otherColor(color)];
  return [...reach[color]].every((square) => !target.has(square));
}

const cannotMate = (position, color) =>
  lacksMaterial(position, color) || isLockedOut(position, color);

/**
 * True if it is proven that none of `colors` can ever give checkmate. Where the pieces alone do not
 * settle it, all continuations are played out, giving up at `limit` different positions. That
 * finds forced lines, such as a king that must take the last piece.
 */
export function isMateImpossible(position, colors, limit) {
  const settled = (candidate) => colors.every((color) => cannotMate(candidate, color));
  if (settled(position)) return true;

  const queue = [position];
  const seen = new Set([positionKey(position)]);
  for (const current of queue) {
    const moves = legalMoves(current);
    if (!moves.length) {
      const isMate = isKingInCheck(current.board, current.turn);
      if (isMate && colors.includes(otherColor(current.turn))) return false;
    }
    for (const move of moves) {
      const next = applyMove(current, move);
      const key = positionKey(next);
      if (seen.has(key) || settled(next)) continue;
      if (seen.size >= limit) return false;
      seen.add(key);
      queue.push(next);
    }
  }
  return true;
}
