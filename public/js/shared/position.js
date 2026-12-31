// Board geometry, move generation, FEN and SAN, as plain functions over position objects.
//
// A position is never modified once built:
//   { board, turn, castling, enPassant, halfmoveClock, fullmove }
// board      64 entries, a1 = 0, b1 = 1 ... h8 = 63, each a shared piece object or null
// castling   bit mask of the CASTLE values
// enPassant  square index, or -1. Only set when an en passant capture is really legal, so FEN
//            output and repetition keys need no further checks.

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const PIECE_TYPES = 'pnbrqk';
const PROMOTIONS = ['q', 'r', 'b', 'n'];
const MAX_FEN_LENGTH = 200;

const PIECES = { w: {}, b: {} };
for (const color of 'wb') {
  for (const type of PIECE_TYPES) PIECES[color][type] = Object.freeze({ type, color });
}

export const otherColor = (color) => (color === 'w' ? 'b' : 'w');

// ---- Squares ----

export const fileOf = (square) => square & 7;
export const rankOf = (square) => square >> 3;
export const squareName = (square) => 'abcdefgh'[fileOf(square)] + (rankOf(square) + 1);

export function squareIndex(name) {
  if (typeof name !== 'string' || !/^[a-h][1-8]$/.test(name)) return -1;
  return (name.charCodeAt(1) - 49) * 8 + name.charCodeAt(0) - 97;
}

const ROOK_DIRECTIONS = [[0, 1], [0, -1], [1, 0], [-1, 0]];
const BISHOP_DIRECTIONS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ALL_DIRECTIONS = [...ROOK_DIRECTIONS, ...BISHOP_DIRECTIONS];
const KNIGHT_JUMPS = [[-2, 1], [-1, 2], [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1]];

// For every square, one list of squares per direction, nearest first.
function buildRays(directions, maxSteps = 7) {
  return Array.from({ length: 64 }, (_, square) =>
    directions.map(([fileStep, rankStep]) => {
      const ray = [];
      let file = fileOf(square) + fileStep;
      let rank = rankOf(square) + rankStep;
      while (file >= 0 && file <= 7 && rank >= 0 && rank <= 7 && ray.length < maxSteps) {
        ray.push(rank * 8 + file);
        file += fileStep;
        rank += rankStep;
      }
      return ray;
    }));
}

const buildSteps = (directions) => buildRays(directions, 1).map((rays) => rays.flat());

const ROOK_RAYS = buildRays(ROOK_DIRECTIONS);
const BISHOP_RAYS = buildRays(BISHOP_DIRECTIONS);
const KNIGHT_SQUARES = buildSteps(KNIGHT_JUMPS);
const KING_SQUARES = buildSteps(ALL_DIRECTIONS);
// The squares a pawn of that color attacks.
export const PAWN_ATTACKS = {
  w: buildSteps([[-1, 1], [1, 1]]),
  b: buildSteps([[-1, -1], [1, -1]]),
};

export const pawnDirection = (color) => (color === 'w' ? 8 : -8);

// ---- Castling ----

const CASTLE = { K: 1, Q: 2, k: 4, q: 8 };

const CASTLINGS = {
  w: [
    { side: 'k', right: CASTLE.K, king: 4, kingTo: 6, rook: 7, rookTo: 5, empty: [5, 6] },
    { side: 'q', right: CASTLE.Q, king: 4, kingTo: 2, rook: 0, rookTo: 3, empty: [1, 2, 3] },
  ],
  b: [
    { side: 'k', right: CASTLE.k, king: 60, kingTo: 62, rook: 63, rookTo: 61, empty: [61, 62] },
    { side: 'q', right: CASTLE.q, king: 60, kingTo: 58, rook: 56, rookTo: 59, empty: [57, 58, 59] },
  ],
};

// Rights that disappear as soon as anything leaves or lands on a square.
const RIGHTS_LOST = new Array(64).fill(0);
for (const castling of [...CASTLINGS.w, ...CASTLINGS.b]) {
  RIGHTS_LOST[castling.king] |= castling.right;
  RIGHTS_LOST[castling.rook] |= castling.right;
}

// ---- Where pieces can go (own king safety not considered) ----

function getSlidingMoves(rays, square, color, board) {
  const squares = [];
  for (const ray of rays[square]) {
    for (const target of ray) {
      const piece = board[target];
      if (piece?.color === color) break;
      squares.push(target);
      if (piece) break;
    }
  }
  return squares;
}

const getRookMoves = (square, color, board) => getSlidingMoves(ROOK_RAYS, square, color, board);
const getBishopMoves = (square, color, board) => getSlidingMoves(BISHOP_RAYS, square, color, board);
const getQueenMoves = (square, color, board) =>
  [...getBishopMoves(square, color, board), ...getRookMoves(square, color, board)];

const notOwnPiece = (color, board) => (target) => board[target]?.color !== color;
const getKnightMoves = (square, color, board) =>
  KNIGHT_SQUARES[square].filter(notOwnPiece(color, board));
const getKingMoves = (square, color, board) =>
  KING_SQUARES[square].filter(notOwnPiece(color, board));

const PIECE_MOVES = {
  n: getKnightMoves,
  b: getBishopMoves,
  r: getRookMoves,
  q: getQueenMoves,
  k: getKingMoves,
};

/** Squares a knight, bishop, rook, queen or king can move to. Not for pawns, no castling. */
export const getPieceMoves = (type, square, color, board) =>
  PIECE_MOVES[type](square, color, board);

function getPawnMoves(square, color, board, enPassant) {
  const squares = PAWN_ATTACKS[color][square].filter((target) =>
    board[target] ? board[target].color !== color : target === enPassant);
  const direction = pawnDirection(color);
  const startRank = color === 'w' ? 1 : 6;
  if (!board[square + direction]) {
    squares.push(square + direction);
    if (rankOf(square) === startRank && !board[square + 2 * direction]) {
      squares.push(square + 2 * direction);
    }
  }
  return squares;
}

// ---- Check ----

function firstPieceIs(rays, square, color, type, board) {
  for (const ray of rays[square]) {
    for (const target of ray) {
      const piece = board[target];
      if (!piece) continue;
      if (piece.color === color && (piece.type === type || piece.type === 'q')) return true;
      break;
    }
  }
  return false;
}

/** Looks outwards from the square to see whether any piece of that color attacks it. */
export function isSquareAttacked(board, square, byColor) {
  const { n: knight, k: king, p: pawn } = PIECES[byColor];
  for (const from of KNIGHT_SQUARES[square]) if (board[from] === knight) return true;
  for (const from of KING_SQUARES[square]) if (board[from] === king) return true;
  for (const from of PAWN_ATTACKS[otherColor(byColor)][square]) {
    if (board[from] === pawn) return true;
  }
  return firstPieceIs(ROOK_RAYS, square, byColor, 'r', board)
    || firstPieceIs(BISHOP_RAYS, square, byColor, 'b', board);
}

export const findKing = (board, color) => board.indexOf(PIECES[color].k);

export const isKingInCheck = (board, color) =>
  isSquareAttacked(board, findKing(board, color), otherColor(color));

// ---- Moves ----
// Internal move: { from, to, piece, captured, promotion, castle, enPassant, double }

function makeMove(position, from, to, extra) {
  return {
    from,
    to,
    piece: position.board[from].type,
    captured: position.board[to]?.type ?? null,
    promotion: null,
    castle: null,
    enPassant: false,
    double: false,
    ...extra,
  };
}

function addPawnMoves(position, from, moves) {
  for (const to of getPawnMoves(from, position.turn, position.board, position.enPassant)) {
    if (rankOf(to) === 0 || rankOf(to) === 7) {
      for (const promotion of PROMOTIONS) moves.push(makeMove(position, from, to, { promotion }));
    } else if (fileOf(from) !== fileOf(to) && !position.board[to]) {
      moves.push(makeMove(position, from, to, { enPassant: true, captured: 'p' }));
    } else {
      moves.push(makeMove(position, from, to, { double: Math.abs(to - from) === 16 }));
    }
  }
}

// The king may not castle out of, through or into check (the last is checked with all other moves).
function addCastlingMoves(position, moves) {
  const { board, turn, castling } = position;
  const enemy = otherColor(turn);
  for (const option of CASTLINGS[turn]) {
    if (!(castling & option.right)) continue;
    if (option.empty.some((square) => board[square])) continue;
    if (isSquareAttacked(board, option.king, enemy)) continue;
    if (isSquareAttacked(board, option.rookTo, enemy)) continue;
    moves.push(makeMove(position, option.king, option.kingTo, { castle: option.side }));
  }
}

function boardAfter(board, move, color) {
  const next = board.slice();
  next[move.from] = null;
  next[move.to] = PIECES[color][move.promotion ?? move.piece];
  if (move.enPassant) next[move.to - pawnDirection(color)] = null;
  if (move.castle) {
    const { rook, rookTo } = CASTLINGS[color].find(({ side }) => side === move.castle);
    next[rook] = null;
    next[rookTo] = PIECES[color].r;
  }
  return next;
}

/** All legal moves, in the internal format. */
export function legalMoves(position) {
  const { board, turn } = position;
  const moves = [];
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (piece?.color !== turn) continue;
    if (piece.type === 'p') {
      addPawnMoves(position, from, moves);
    } else {
      for (const to of getPieceMoves(piece.type, from, turn, board)) {
        moves.push(makeMove(position, from, to));
      }
    }
  }
  addCastlingMoves(position, moves);

  const kingSquare = findKing(board, turn);
  return moves.filter((move) => !isSquareAttacked(
    boardAfter(board, move, turn),
    move.piece === 'k' ? move.to : kingSquare,
    otherColor(turn),
  ));
}

// Keeps the en passant square only if the side to move has a legal capture on it.
function legalEnPassant(board, turn, square) {
  const pawn = PIECES[turn].p;
  const possible = PAWN_ATTACKS[otherColor(turn)][square].some((from) => {
    if (board[from] !== pawn) return false;
    const capture = { from, to: square, piece: 'p', enPassant: true };
    return !isKingInCheck(boardAfter(board, capture, turn), turn);
  });
  return possible ? square : -1;
}

/** The position after a legal move. */
export function applyMove(position, move) {
  const { turn } = position;
  const board = boardAfter(position.board, move, turn);
  const next = otherColor(turn);
  return {
    board,
    turn: next,
    castling: position.castling & ~(RIGHTS_LOST[move.from] | RIGHTS_LOST[move.to]),
    enPassant: move.double ? legalEnPassant(board, next, (move.from + move.to) / 2) : -1,
    halfmoveClock: move.piece === 'p' || move.captured ? 0 : position.halfmoveClock + 1,
    fullmove: position.fullmove + (turn === 'b' ? 1 : 0),
  };
}

// ---- FEN ----

function parsePlacement(placement) {
  const rows = placement.split('/');
  if (rows.length !== 8) throw new Error('Invalid FEN: the board needs 8 ranks');
  const board = new Array(64).fill(null);
  rows.forEach((row, index) => {
    const rank = 7 - index;
    if (/\d\d/.test(row)) throw new Error(`Invalid FEN: two numbers in a row on rank ${rank + 1}`);
    let file = 0;
    for (const symbol of row) {
      if (/[1-8]/.test(symbol)) {
        file += Number(symbol);
        continue;
      }
      const type = symbol.toLowerCase();
      if (!PIECE_TYPES.includes(type)) throw new Error(`Invalid FEN: unknown piece "${symbol}"`);
      if (file < 8) board[rank * 8 + file] = PIECES[symbol === type ? 'b' : 'w'][type];
      file++;
    }
    if (file !== 8) throw new Error(`Invalid FEN: rank ${rank + 1} does not have 8 squares`);
  });
  return board;
}

function checkPieces(board) {
  for (const [color, name] of [['w', 'White'], ['b', 'Black']]) {
    const own = board.filter((piece) => piece?.color === color);
    const count = (type) => own.filter((piece) => piece.type === type).length;
    if (count('k') !== 1) throw new Error(`Invalid FEN: ${name} needs exactly one king`);
    if (count('p') > 8) throw new Error(`Invalid FEN: ${name} has more than 8 pawns`);
    if (own.length > 16) throw new Error(`Invalid FEN: ${name} has more than 16 pieces`);
  }
  const isPawn = (piece) => piece?.type === 'p';
  if (board.slice(0, 8).some(isPawn) || board.slice(56).some(isPawn)) {
    throw new Error('Invalid FEN: pawns cannot stand on the first or last rank');
  }
}

function parseCastling(text, board) {
  if (text === '-') return 0;
  if (!/^[KQkq]{1,4}$/.test(text) || new Set(text).size !== text.length) {
    throw new Error('Invalid FEN: castling rights must be "-" or letters from KQkq');
  }
  let castling = 0;
  for (const letter of text) {
    const color = letter === letter.toUpperCase() ? 'w' : 'b';
    const { king, rook, right } = CASTLINGS[color].find((c) => c.right === CASTLE[letter]);
    if (board[king] !== PIECES[color].k || board[rook] !== PIECES[color].r) {
      throw new Error(`Invalid FEN: castling right "${letter}" needs the king and rook at home`);
    }
    castling |= right;
  }
  return castling;
}

function parseEnPassant(text, board, turn) {
  if (text === '-') return -1;
  const square = squareIndex(text);
  const enemy = otherColor(turn);
  const direction = pawnDirection(enemy);
  const possible = square >= 0
    && rankOf(square) === (enemy === 'w' ? 2 : 5)
    && board[square + direction] === PIECES[enemy].p
    && !board[square]
    && !board[square - direction];
  if (!possible) throw new Error(`Invalid FEN: "${text}" cannot be the en passant square`);
  return legalEnPassant(board, turn, square);
}

function parseCounter(text, name) {
  if (!/^\d{1,5}$/.test(text)) throw new Error(`Invalid FEN: the ${name} must be a whole number`);
  return Number(text);
}

/** Position from a FEN; the two counters at the end may be missing. Throws if it is invalid. */
export function parseFen(fen) {
  if (typeof fen !== 'string') throw new Error('Invalid FEN: it must be text');
  if (fen.length > MAX_FEN_LENGTH) throw new Error('Invalid FEN: it is too long');
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 4 || fields.length > 6) {
    throw new Error('Invalid FEN: it needs the board, side to move, castling rights and en passant square');
  }
  const [placement, turn, castlingText, enPassantText, halfmoveText = '0', fullmoveText = '1'] = fields;
  const board = parsePlacement(placement);
  checkPieces(board);
  if (turn !== 'w' && turn !== 'b') throw new Error('Invalid FEN: the side to move must be w or b');
  if (isKingInCheck(board, otherColor(turn))) {
    throw new Error('Invalid FEN: the side that is not to move is in check');
  }
  return {
    board,
    turn,
    castling: parseCastling(castlingText, board),
    enPassant: parseEnPassant(enPassantText, board, turn),
    halfmoveClock: parseCounter(halfmoveText, 'halfmove clock'),
    // Some programs write 0 here.
    fullmove: Math.max(1, parseCounter(fullmoveText, 'move number')),
  };
}

/**
 * The first four FEN fields. Two positions are the same for the repetition rules
 * (FIDE 9.2.3) exactly when their keys are equal.
 */
export function positionKey({ board, turn, castling, enPassant }) {
  let placement = '';
  for (let rank = 7; rank >= 0; rank--) {
    let empty = 0;
    for (let square = rank * 8; square < rank * 8 + 8; square++) {
      const piece = board[square];
      if (!piece) {
        empty++;
        continue;
      }
      if (empty) placement += empty;
      empty = 0;
      placement += piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
    }
    if (empty) placement += empty;
    if (rank) placement += '/';
  }
  const rights = Object.keys(CASTLE).filter((letter) => castling & CASTLE[letter]).join('') || '-';
  return `${placement} ${turn} ${rights} ${enPassant < 0 ? '-' : squareName(enPassant)}`;
}

export const toFen = (position) =>
  `${positionKey(position)} ${position.halfmoveClock} ${position.fullmove}`;

// ---- SAN ----

/** SAN of a legal move. `legal` is every legal move here, `after` the position it leads to. */
export function toSan(move, legal, after) {
  let san;
  if (move.castle) {
    san = move.castle === 'k' ? 'O-O' : 'O-O-O';
  } else if (move.piece === 'p') {
    san = move.captured ? `${squareName(move.from)[0]}x` : '';
    san += squareName(move.to);
    if (move.promotion) san += `=${move.promotion.toUpperCase()}`;
  } else {
    san = move.piece.toUpperCase() + disambiguation(move, legal);
    san += (move.captured ? 'x' : '') + squareName(move.to);
  }
  if (!isKingInCheck(after.board, after.turn)) return san;
  return san + (legalMoves(after).length ? '+' : '#');
}

function disambiguation(move, legal) {
  const rivals = legal.filter((other) =>
    other.piece === move.piece && other.to === move.to && other.from !== move.from);
  if (!rivals.length) return '';
  const [file, rank] = squareName(move.from);
  if (rivals.every((other) => fileOf(other.from) !== fileOf(move.from))) return file;
  if (rivals.every((other) => rankOf(other.from) !== rankOf(move.from))) return rank;
  return file + rank;
}

const SAN_PATTERN = /^([PNBRQK])?([a-h])?([1-8])?[x:-]?([a-h][1-8])(?:=?([NBRQ])|=?([nbrq]))?$/;

/**
 * The legal move a SAN text means, or null if there is none or more than one. Also reads common
 * variants: 0-0, e8Q, too much disambiguation, missing or extra + # x ! ?, and e2e4 / e7e8q.
 */
export function findSan(text, legal) {
  if (typeof text !== 'string' || text.length > 20) return null;
  const san = text.trim().replace(/(?:e\.p\.)?[+#!?]*$/, '');
  if (/^[O0]-[O0](-[O0])?$/.test(san)) {
    const side = san.length === 3 ? 'k' : 'q';
    return legal.find((move) => move.castle === side) ?? null;
  }
  const match = SAN_PATTERN.exec(san);
  if (!match) return null;
  const [, letter, file, rank, target, upperPromotion, lowerPromotion] = match;
  const coordinates = !letter && file && rank; // e2e4: any piece
  const piece = letter ? letter.toLowerCase() : 'p';
  const promotion = (upperPromotion ?? lowerPromotion)?.toLowerCase() ?? null;
  const found = legal.filter((move) => {
    const from = squareName(move.from);
    return squareName(move.to) === target
      && move.promotion === promotion
      && (coordinates || (move.piece === piece && !move.castle))
      && (!file || from[0] === file)
      && (!rank || from[1] === rank);
  });
  return found.length === 1 ? found[0] : null;
}
