import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../public/js/shared/chess.js';

const play = (game, text) => {
  for (const san of text.split(' ')) assert.ok(game.move(san), san);
  return game;
};
const read = (text) => {
  const { game, result } = Chess.fromPgn(text);
  return `${game.history().map((move) => move.san).join(' ')} ${result}`;
};

test('writes the seven tag roster in order, then other tags', () => {
  const pgn = play(new Chess(), 'e4 e5 Nf3').pgn({ TimeControl: '600+5', White: 'Ann', Round: null, 'bad name': 'x' });
  assert.equal(pgn, [
    '[Event "?"]', '[Site "?"]', '[Date "????.??.??"]', '[Round "?"]', '[White "Ann"]',
    '[Black "?"]', '[Result "*"]', '[TimeControl "600+5"]', '', '1. e4 e5 2. Nf3 *', '',
  ].join('\n'));
});

test('the result comes from the header, else from the board', () => {
  assert.match(play(new Chess(), 'e4').pgn({ Result: '0-1' }), /\[Result "0-1"\][^]*1\. e4 0-1\n$/);
  assert.match(play(new Chess(), 'f3 e5 g4 Qh4').pgn(), /\[Result "0-1"\][^]*Qh4# 0-1\n$/);
  assert.match(new Chess().pgn({ Result: 'nonsense' }), /\[Result "\*"\]/);
});

test('round trip with awkward tags, wrapping and a custom start', () => {
  const headers = { White: 'A "quoted" \\ name', Black: 'ends with \\', Event: 'two\nlines', Result: '1/2-1/2' };
  const game = play(new Chess(), Array(20).fill('Nf3 Nf6 Ng1 Ng8').join(' '));
  const pgn = game.pgn(headers);
  assert.ok(pgn.split('\n').every((line) => line.length < 80));
  const back = Chess.fromPgn(pgn);
  assert.equal(back.headers.White, headers.White);
  assert.equal(back.headers.Black, headers.Black);
  assert.equal(back.headers.Event, 'two lines');
  assert.equal(back.result, '1/2-1/2');
  assert.deepEqual(back.game.history(), game.history());

  const fen = '4k3/4p3/8/8/8/8/4P3/4K3 b - - 3 17';
  const custom = play(new Chess(fen), 'e5 e4 Ke7').pgn({ FEN: 'ignored' });
  assert.match(custom, /\[SetUp "1"\]\n\[FEN "4k3\/4p3\/8\/8\/8\/8\/4P3\/4K3 b - - 3 17"\]\n\n17\.\.\. e5 18\. e4 Ke7 \*\n$/);
  assert.equal(Chess.fromPgn(custom).game.pgn(), custom);
});

test('reads comments, clocks, variations, NAGs and annotations', () => {
  assert.equal(read(`\uFEFF[Event "x"]\r\n\r\n{before} 1. e4! {[%clk 0:09:58.3] a ( in ) a comment} 1... e5 $1
    (1... c5 {Sicilian ) } 2. Nf3 (2. c3 d5) 2... d6) (1... e6) 2. Nf3 $14 +/- ; rest of line 2. Nc3
%escaped line 2. d4
    Nc6!? ( 2... d6 $6 ) 3. Bb5 = 1-0`), 'e4 e5 Nf3 Nc6 Bb5 1-0');
});

test('reads odd move numbers and move spellings', () => {
  assert.equal(read('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.0-0 Nf6 1/2-1/2'), 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 1/2-1/2');
  assert.equal(read('e4 e5 Nf3'), 'e4 e5 Nf3 *');
  assert.equal(read('1 e4 1... e5 7. Nf3 2...Nc6 3 . Bb5 a6'), 'e4 e5 Nf3 Nc6 Bb5 a6 *');
  assert.equal(read('1. e4 1… d5 2. e5 f5 3. exf6e.p. 1–0'), 'e4 d5 e5 f5 exf6 1-0');
  assert.equal(read('[FEN "7k/4P3/8/8/8/8/8/K7 w - - 0 1"]\n1. e8Q'), 'e8=Q+ *');
});

test('takes the result from the text, then the header, then the board', () => {
  assert.equal(read('[Result "0-1"]\n1. e4'), 'e4 0-1');
  assert.equal(read('1. f3 e5 2. g4 Qh4#'), 'f3 e5 g4 Qh4# 0-1');
  assert.equal(read('[White "Only tags"]'), ' *');
});

test('reads the first of several games', () => {
  assert.equal(read('[Event "1"]\n\n1. e4 1-0\n\n[Event "2"]\n\n1. d4 0-1'), 'e4 1-0');
  const { headers } = Chess.fromPgn('[Event "1"]\n\n1. e4\n\n[Event "2"]\n\n1. d4 0-1');
  assert.deepEqual(headers, { Event: '1' });
});

test('tolerates unescaped quotes in tags', () => {
  assert.equal(Chess.fromPgn('[White "Al "Ace" Smith"]\n1. e4').headers.White, 'Al "Ace" Smith');
});

test('refuses bad input with a readable message', () => {
  const cases = [
    [null, /text/], ['', /no game/], ['   \n', /no game/],
    ['hello world', /1\. hello is not a legal move/],
    ['1. e4 e5 2. Ke3', /2\. Ke3 is not a legal move/],
    ['1. e4 Ke7', /1\.\.\. Ke7 is not/],
    ['1. e4 {open', /comment/], ['1. e4 (1. d4', /not closed/], ['1. e4 )', /without/],
    ['1. e4 }', /unexpected/], ['1. e4 ]', /unexpected/], ['[Event x]', /malformed/],
    ['[Event "x\n1. e4', /not closed/], ['[FEN "nope"]', /FEN/],
    ['[Variant "Atomic"]\n1. e4', /Atomic/], ['1. e4 --', /-- is not/],
  ];
  for (const [text, message] of cases) assert.throws(() => Chess.fromPgn(text), message, String(text));
});

test('hostile input fails quickly', () => {
  const size = 900_000;
  const start = performance.now();
  for (const text of [
    'a'.repeat(5_000_000), 'a'.repeat(size), '('.repeat(size), '+'.repeat(size) + 'x',
    '1'.repeat(size) + 'x', '.'.repeat(size) + 'x', 'Nf3 '.repeat(size / 4), '['.repeat(size),
    '[a "' + '" '.repeat(size / 2), '[a "' + ' '.repeat(size), '1. e4 ' + '{'.repeat(size),
    '[__proto__ "x"]', '$'.repeat(size) + ')',
  ]) assert.throws(() => Chess.fromPgn(text), { name: 'Error' }, text.slice(0, 20));
  assert.ok(performance.now() - start < 5000);
  assert.equal({}.x, undefined);
});
