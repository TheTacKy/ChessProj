// Every sound is synthesized with WebAudio, so there are no files to load.
// A theme supplies two instruments: hit(t, level) is a piece touching the board and
// note(t, freq, level) is a pitched tone. The sounds below are written once in terms of those.
import { getSettings } from './settings.js';

let ctx = null;
let out = null;
let noiseBuffer = null;

function audio() {
  if (ctx) return ctx;
  const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  out = ctx.createGain();
  // Keeps stacked sounds from clipping.
  out.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
  noiseBuffer = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return ctx;
}

function envelope(t, attack, length, level) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(level, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + length);
  g.connect(out);
  return g;
}

function tone(t, freq, length, level, { type = 'sine', to = freq, attack = 0.002 } = {}) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to, t + length);
  osc.connect(envelope(t, attack, length, level));
  osc.start(t);
  osc.stop(t + length + 0.02);
}

function noise(t, length, level, freq, q = 1, type = 'bandpass') {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  src.connect(filter).connect(envelope(t, 0.001, length, level));
  src.start(t, Math.random() * 0.2);
  src.stop(t + length + 0.02);
}

const INSTRUMENTS = {
  wood: {
    hit(t, v) {
      noise(t, 0.045, 0.9 * v, 1700, 1.2);
      tone(t, 340, 0.09, 0.55 * v, { to: 210 });
      tone(t, 890, 0.035, 0.2 * v, { type: 'triangle' });
    },
    note(t, f, v) {
      tone(t, f, 0.28, 0.32 * v, { type: 'triangle' });
      tone(t, f * 4, 0.06, 0.1 * v);
    },
  },
  soft: {
    hit(t, v) {
      noise(t, 0.07, 0.6 * v, 500, 0.7, 'lowpass');
      tone(t, 190, 0.13, 0.55 * v, { to: 120, attack: 0.006 });
    },
    note(t, f, v) { tone(t, f / 2, 0.5, 0.35 * v, { attack: 0.03 }); },
  },
  glass: {
    hit(t, v) {
      tone(t, 1560, 0.22, 0.22 * v);
      tone(t, 2730, 0.12, 0.12 * v);
      noise(t, 0.015, 0.4 * v, 5200, 2);
    },
    note(t, f, v) {
      tone(t, f * 2, 0.7, 0.2 * v);
      tone(t, f * 5.4, 0.3, 0.05 * v);
    },
  },
  arcade: {
    hit(t, v) { tone(t, 420, 0.07, 0.17 * v, { type: 'square', to: 210 }); },
    note(t, f, v) { tone(t, f, 0.11, 0.15 * v, { type: 'square' }); },
  },
  click: {
    hit(t, v) { noise(t, 0.018, 0.9 * v, 2600, 0.8); },
    note(t, f, v) { tone(t, f, 0.07, 0.22 * v); },
  },
};

const C5 = 523.25, E5 = 659.25, G5 = 783.99, A5 = 880, C6 = 1046.5;

const SOUNDS = {
  move: (i, t) => i.hit(t, 1),
  capture: (i, t) => { i.hit(t, 1.3); i.hit(t + 0.055, 0.8); },
  castle: (i, t) => { i.hit(t, 1); i.hit(t + 0.13, 0.9); },
  check: (i, t) => { i.hit(t, 1); i.note(t + 0.03, A5, 1); },
  promote: (i, t) => { i.hit(t, 0.8); [C5, E5, G5].forEach((f, n) => i.note(t + 0.04 + n * 0.07, f, 0.9)); },
  gameStart: (i, t) => { i.note(t, G5, 0.9); i.note(t + 0.13, C6, 1); },
  gameEnd: (i, t) => { [C6, G5, C5].forEach((f, n) => i.note(t + n * 0.16, f, 1)); },
  lowTime: (i, t) => { for (let n = 0; n < 3; n++) i.note(t + n * 0.14, A5, 1); },
  illegal: (i, t) => { i.note(t, 185, 1); i.note(t + 0.09, 147, 1); },
  notify: (i, t) => { i.note(t, E5, 0.9); i.note(t + 0.1, A5, 0.9); },
};

export function playSound(name) {
  const { soundTheme, volume, muted } = getSettings();
  if (muted || volume === 0 || !SOUNDS[name] || !audio()) return;
  const play = () => {
    out.gain.value = volume * volume * 1.6; // squared: closer to how loudness is heard
    SOUNDS[name](INSTRUMENTS[soundTheme], ctx.currentTime + 0.005);
  };
  if (ctx.state === 'running') { play(); return; }
  // Browsers keep audio suspended until the first gesture. A sound that waited too long is dropped,
  // or a whole backlog would play at once on the first click.
  const asked = Date.now();
  ctx.resume().then(() => { if (Date.now() - asked < 300) play(); }, () => {});
}

if (globalThis.document) {
  const events = ['pointerup', 'keydown'];
  const unlock = () => {
    audio()?.resume().catch(() => {});
    for (const e of events) document.removeEventListener(e, unlock, true);
  };
  for (const e of events) document.addEventListener(e, unlock, true);
}
