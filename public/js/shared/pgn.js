// Reading and writing PGN text. Knows nothing about the rules of chess.

const SEVEN_TAG_ROSTER = {
  Event: '?', Site: '?', Date: '????.??.??', Round: '?', White: '?', Black: '?', Result: '*',
};
const LINE_LENGTH = 80;
const MAX_PGN_LENGTH = 1_000_000;
const RESULTS = new Set(['1-0', '0-1', '1/2-1/2', '*']);

export const isResult = (text) => RESULTS.has(text);

// ---- Writing ----

function formatTag(name, value) {
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\"]/g, '\\$&');
  return `[${name} "${text}"]`;
}

function wrap(words) {
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + 1 + word.length >= LINE_LENGTH) {
      lines.push(line);
      line = word;
    } else {
      line += (line ? ' ' : '') + word;
    }
  }
  return [...lines, line].join('\n');
}

/** `headers.Result` is the result. Unset roster tags get their "unknown" value. */
export function formatPgn({ headers, sans, turn, fullmove }) {
  const tags = { ...SEVEN_TAG_ROSTER };
  for (const [name, value] of Object.entries(headers)) {
    if (/^\w+$/.test(name) && value !== undefined && value !== null) tags[name] = value;
  }
  const words = [];
  let number = fullmove;
  sans.forEach((san, index) => {
    const isWhite = (turn === 'w') === (index % 2 === 0);
    if (isWhite) words.push(`${number}.`);
    else if (index === 0) words.push(`${number}...`);
    if (!isWhite) number++;
    words.push(san);
  });
  words.push(tags.Result);
  const tagLines = Object.entries(tags).map(([name, value]) => formatTag(name, value));
  return `${tagLines.join('\n')}\n\n${wrap(words)}\n`;
}

// ---- Reading ----

// Marks that comment on a move without being one: "!?", "+-", "=", "e.p." and so on.
const ANNOTATION = /^(?:[!?]+|=|\+[-/]?[-=]|[-=]\/?\+|[±∓⩲⩱∞□]|e\.p\.)$/;

/** Splits one PGN game into tags, SAN texts and the result marker (or null if it has none). */
export function parsePgn(input) {
  if (typeof input !== 'string') throw new Error('Invalid PGN: it must be text');
  if (input.length > MAX_PGN_LENGTH) throw new Error('Invalid PGN: it is too long');
  const text = input.replace(/^\uFEFF/, '');
  const headers = {};
  const sans = [];
  let result = null;
  let variationDepth = 0;
  let index = 0;

  const skipPast = (end, missing) => {
    const found = text.indexOf(end, index);
    if (found < 0 && missing) throw new Error(`Invalid PGN: ${missing}`);
    index = found < 0 ? text.length : found + end.length;
  };

  while (index < text.length && result === null) {
    const symbol = text[index];
    if (/\s/.test(symbol)) {
      index++;
    } else if (symbol === '{') {
      skipPast('}', 'a { comment is not closed');
    } else if (symbol === ';' || (symbol === '%' && (index === 0 || text[index - 1] === '\n'))) {
      skipPast('\n');
    } else if (symbol === '(') {
      variationDepth++;
      index++;
    } else if (symbol === ')') {
      if (!variationDepth) throw new Error('Invalid PGN: there is a ) without a (');
      variationDepth--;
      index++;
    } else if (symbol === '[' && !variationDepth) {
      if (sans.length) break; // the next game of a collection
      index = readTag(text, index, headers);
    } else {
      const word = readWord(text, index);
      index += word.length;
      if (variationDepth || word[0] === '$') continue;
      const token = word
        .replaceAll('…', '...')
        .replace(/[‐‑–—]/g, '-')
        .replace(/^\d*\.+/, '');
      if (token === '1/2' || token === '½-½') result = '1/2-1/2';
      else if (isResult(token)) result = token;
      else if (token && !/^\d+$/.test(token) && !ANNOTATION.test(token)) sans.push(token);
    }
  }
  if (variationDepth) throw new Error('Invalid PGN: a ( variation is not closed');
  if (!sans.length && result === null && !Object.keys(headers).length) {
    throw new Error('Invalid PGN: there is no game in it');
  }
  return { headers, sans, result };
}

function readWord(text, start) {
  const pattern = /[^\s{}()[\];$]+|\$\d*/y;
  pattern.lastIndex = start;
  const match = pattern.exec(text);
  if (!match) throw new Error(`Invalid PGN: unexpected "${text[start]}"`);
  return match[0];
}

// Reads [Name "value"] into headers and returns the index after it. A quote that is not followed by
// the closing bracket counts as part of the value, because some programs forget to escape them.
function readTag(text, start, headers) {
  const opening = /\[\s*(\w+)\s*"/y;
  opening.lastIndex = start;
  const match = opening.exec(text);
  if (!match) throw new Error('Invalid PGN: a [tag] is malformed');
  const name = match[1];
  const closing = /"\s*\]/y;
  let value = '';
  for (let index = opening.lastIndex; index < text.length && text[index] !== '\n'; index++) {
    if (text[index] === '"') {
      closing.lastIndex = index;
      if (closing.test(text)) {
        if (name !== '__proto__') headers[name] = value;
        return closing.lastIndex;
      }
    } else if (text[index] === '\\' && /["\\]/.test(text[index + 1] ?? '')) {
      index++;
    }
    value += text[index];
  }
  throw new Error(`Invalid PGN: the ${name.slice(0, 30)} tag is not closed`);
}
