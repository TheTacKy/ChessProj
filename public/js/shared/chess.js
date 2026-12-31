// The rules engine: one game with its history. Used by the browser and the server.
// docs/ARCHITECTURE.md describes the public interface.

import {
  START_FEN, applyMove, findKing, findSan, isKingInCheck, legalMoves, parseFen, positionKey,
  squareIndex, squareName, toFen, toSan,
} from './position.js';
import { isMateImpossible } from './mating.js';
import { formatPgn, isResult, parsePgn } from './pgn.js';

export { START_FEN };

const DRAW = '1/2-1/2';
// How many positions to play out when looking for a dead position. status() runs on every move, so
// it only looks for short forced lines. canPossiblyMate() runs once, when a player's time is up.
const DEAD_POSITION_SEARCH = 48;
const TIMEOUT_SEARCH = 400;
// The 75-move rule ends every game before 5,900 moves.
const MAX_PGN_PLIES = 11_800;
const STANDARD_VARIANTS = /^(standard|chess|normal|from position)$/i;

export class Chess {
  // One entry per position since the start: { position, key, legal }. legal is filled on demand.
  #entries = [];
  #moves = [];

  constructor(fen = START_FEN) {
    this.#push(parseFen(fen));
  }

  // ---- Position ----

  get turn() {
    return this.#position.turn;
  }

  get halfmoveClock() {
    return this.#position.halfmoveClock;
  }

  fen() {
    return toFen(this.#position);
  }

  get(square) {
    const piece = this.#position.board[squareIndex(square)];
    return piece ? { ...piece } : null;
  }

  kingSquare(color) {
    return squareName(findKing(this.#position.board, color));
  }

  // ---- Moves ----

  moves({ square } = {}) {
    const legal = this.#legal;
    const from = square === undefined ? null : squareIndex(square);
    return legal
      .filter((move) => from === null || move.from === from)
      .map((move) => this.#describe(move, applyMove(this.#position, move)));
  }

  /** Still allowed after an automatic draw such as fivefold repetition; check status() for that. */
  move(input) {
    const move = this.#find(input);
    if (!move) return null;
    const after = applyMove(this.#position, move);
    const described = this.#describe(move, after);
    this.#push(after);
    this.#moves.push(described);
    return described;
  }

  undo() {
    if (!this.#moves.length) return null;
    this.#entries.pop();
    return this.#moves.pop();
  }

  history() {
    return this.#moves.slice();
  }

  // ---- Endings ----

  inCheck() {
    return isKingInCheck(this.#position.board, this.turn);
  }

  isCheckmate() {
    return !this.#legal.length && this.inCheck();
  }

  isStalemate() {
    return !this.#legal.length && !this.inCheck();
  }

  isDeadPosition() {
    return isMateImpossible(this.#position, ['w', 'b'], DEAD_POSITION_SEARCH);
  }

  repetitionCount() {
    return this.#countRepetitions(this.#entries.at(-1).key, this.halfmoveClock);
  }

  status() {
    // Checkmate comes first: it stands even on the move that completes 75 moves (FIDE 9.6.2).
    if (this.isCheckmate()) {
      return { over: true, result: this.turn === 'w' ? '0-1' : '1-0', reason: 'checkmate' };
    }
    const draw = (reason) => ({ over: true, result: DRAW, reason });
    if (this.isStalemate()) return draw('stalemate');
    if (this.isDeadPosition()) return draw('dead-position');
    if (this.repetitionCount() >= 5) return draw('fivefold');
    if (this.halfmoveClock >= 150) return draw('seventy-five');
    return { over: false };
  }

  claimableDraw(intendedMove) {
    if (!this.#legal.length) return null; // the game is already over
    let repetitions;
    let { halfmoveClock } = this;
    if (intendedMove) {
      const move = this.#find(intendedMove);
      if (!move) return null;
      const after = applyMove(this.#position, move);
      halfmoveClock = after.halfmoveClock;
      repetitions = 1 + this.#countRepetitions(positionKey(after), halfmoveClock);
    } else {
      repetitions = this.repetitionCount();
    }
    if (repetitions >= 3) return 'threefold';
    return halfmoveClock >= 100 ? 'fifty' : null;
  }

  canPossiblyMate(color) {
    return !isMateImpossible(this.#position, [color], TIMEOUT_SEARCH);
  }

  // ---- PGN ----

  pgn(headers = {}) {
    const { FEN: _fen, SetUp: _setUp, ...tags } = headers;
    if (!isResult(tags.Result)) tags.Result = this.status().result ?? '*';
    const start = this.#entries[0].position;
    const startFen = toFen(start);
    if (startFen !== START_FEN) Object.assign(tags, { SetUp: '1', FEN: startFen });
    return formatPgn({
      headers: tags,
      sans: this.#moves.map((move) => move.san),
      turn: start.turn,
      fullmove: start.fullmove,
    });
  }

  /** Reads the first game in the text. */
  static fromPgn(text) {
    const { headers, sans, result } = parsePgn(text);
    if (headers.Variant && !STANDARD_VARIANTS.test(headers.Variant)) {
      throw new Error(`Invalid PGN: the variant ${headers.Variant.slice(0, 30)} is not supported`);
    }
    if (sans.length > MAX_PGN_PLIES) throw new Error('Invalid PGN: the game has too many moves');
    const game = new Chess(headers.FEN || START_FEN);
    for (const san of sans) {
      if (game.move(san)) continue;
      const number = `${game.#position.fullmove}${game.turn === 'w' ? '.' : '...'}`;
      throw new Error(`Invalid PGN: ${number} ${san.slice(0, 20)} is not a legal move`);
    }
    const isDecided = (candidate) => candidate !== '*' && isResult(candidate);
    const finalResult = [result, headers.Result, game.status().result].find(isDecided) ?? '*';
    return { game, headers, result: finalResult };
  }

  // ---- Internals ----

  get #position() {
    return this.#entries.at(-1).position;
  }

  get #legal() {
    const entry = this.#entries.at(-1);
    entry.legal ??= legalMoves(entry.position);
    return entry.legal;
  }

  #push(position) {
    this.#entries.push({ position, key: positionKey(position), legal: null });
  }

  // How often the key occurs among the last `reversible` moves. Nothing before a capture or pawn
  // move can come back.
  #countRepetitions(key, reversible) {
    let count = 0;
    const first = Math.max(0, this.#entries.length - 1 - reversible);
    for (let index = this.#entries.length - 1; index >= first; index--) {
      if (this.#entries[index].key === key) count++;
    }
    return count;
  }

  #find(input) {
    if (typeof input === 'string') return findSan(input, this.#legal);
    if (!input) return null;
    const from = squareIndex(input.from);
    const to = squareIndex(input.to);
    return this.#legal.find((move) => move.from === from && move.to === to
      && (!move.promotion || move.promotion === input.promotion)) ?? null;
  }

  #describe(move, after) {
    const from = squareName(move.from);
    const to = squareName(move.to);
    const flags = {};
    if (move.castle) flags.castle = move.castle;
    if (move.enPassant) flags.enPassant = true;
    if (move.double) flags.double = true;
    return {
      from,
      to,
      color: this.turn,
      piece: move.piece,
      ...(move.captured && { captured: move.captured }),
      ...(move.promotion && { promotion: move.promotion }),
      san: toSan(move, this.#legal, after),
      uci: from + to + (move.promotion ?? ''),
      flags,
      fenAfter: toFen(after),
    };
  }
}
