// Start page: view lobby, create lobby, auto join.

import { api, connect } from '../api.js';
import { h, icon, fill, busy, toast } from '../ui/dom.js';
import { PRESETS, colorName, other, timeCategory, timeLabel, timeWords } from '../ui/format.js';
import { getMe, isUser, onSession } from '../ui/session.js';
import { navigate, setTitle } from '../ui/router.js';
import { openAccount } from './account.js';
import { Board } from '../board.js';

const SHOWCASE_FEN = '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16';

export async function mount(root, params) {
  let lobbies = null;
  let live = 'connecting';
  let panel;
  let showcase = null;

  const count = h('span', { class: 'count', 'aria-hidden': 'true' }, '…');
  const lobbyNote = h('small', null, 'See who is waiting for a game');
  const viewTile = h('a', { class: 'way', href: '/lobby' }, icon('list'), h('span', null, h('strong', null, 'View lobby'), lobbyNote), count);
  const createTile = h('a', { class: 'way', href: '/create' }, icon('plus'), h('span', null, h('strong', null, 'Create lobby'), h('small', null, 'Pick the rules and invite someone with a link')));

  const anyTime = h('select', { id: 'auto-time' },
    h('option', { value: '' }, 'Any time control'),
    PRESETS.map(({ group, items }) => h('optgroup', { label: group }, items.map(([b, i]) => h('option', { value: `${b},${i}` }, `${timeLabel(b, i)} ${group.toLowerCase()}`)))));
  const autoTile = h('button', {
    class: 'way way-main',
    onClick: (e) => busy(e.currentTarget, async () => {
      const [base, inc] = anyTime.value ? anyTime.value.split(',').map(Number) : [];
      try {
        const { gameId } = await api.autoJoin(base ? { base, inc } : {});
        navigate(`/game/${gameId}`);
      } catch (err) { toast(err.message, { error: true }); }
    }),
  }, icon('bolt'), h('span', null, h('strong', null, 'Auto join'), h('small', null, 'Get paired with the next free player')));

  const nameLine = h('p', { class: 'guest-line' });
  const panelBox = h('section', { class: 'home-panel' });
  const page = h('div', { class: 'page home' },
    h('div', { class: 'home-ways' },
      h('div', { class: 'home-intro' }, h('h1', { tabindex: -1 }, 'Play chess, no account needed'), h('p', null, 'Send a friend a link, or play whoever is around.')),
      h('div', { class: 'ways' },
        h('div', null, autoTile, h('div', { class: 'way-auto-time' }, h('label', { for: 'auto-time' }, 'Time'), anyTime)),
        createTile, viewTile),
      nameLine),
    panelBox);

  function renderName() {
    fill(nameLine, 'Playing as ', h('strong', null, getMe().name), ' ',
      !isUser() && h('button', { class: 'link', onClick: () => openAccount() }, 'Change name or sign up'));
  }

  const list = h('div');
  function renderLobbies() {
    count.textContent = lobbies ? String(lobbies.length) : '…';
    lobbyNote.textContent = !lobbies ? 'See who is waiting for a game'
      : lobbies.length === 0 ? 'Nobody is waiting right now'
        : lobbies.length === 1 ? '1 player is waiting for a game' : `${lobbies.length} players are waiting for a game`;
    if (panel !== 'lobby') return;
    if (!lobbies) { fill(list, h('p', { class: 'empty' }, live === 'reconnecting' ? 'Trying to reach the lobby…' : 'Loading open games…')); return; }
    if (!lobbies.length) {
      fill(list, h('div', { class: 'empty' }, h('p', null, 'No open games right now. Create one and it shows up here for everyone.'), h('a', { class: 'btn btn-primary', href: '/create' }, 'Create lobby')));
      return;
    }
    // Keep keyboard focus on the same game while the list refreshes around it.
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    fill(list,
      live === 'reconnecting' && h('p', { class: 'muted', role: 'status' }, 'Reconnecting. This list may be out of date.'),
      h('ul', { class: 'lobby-list' }, lobbies.map((l) => {
        const mine = myLobbies().includes(l.gameId);
        return h('li', { class: 'lobby-row' },
          h('div', { class: 'lobby-time' }, h('strong', null, timeLabel(l.base, l.inc)), h('small', null, timeCategory(l.base, l.inc))),
          h('div', { class: 'lobby-who' }, h('strong', null, mine ? `${l.host.name} (you)` : l.host.name), h('small', null, l.color === 'random' ? 'Random colors' : `You play ${colorName(other(l.color))}`)),
          mine
            ? h('a', { class: 'btn', href: `/game/${l.gameId}`, dataset: { id: l.gameId } }, 'Open')
            : h('button', { class: 'btn btn-primary', 'aria-label': `Join ${l.host.name}, ${timeWords(l.base, l.inc)}`, dataset: { id: l.gameId }, onClick: (e) => busy(e.currentTarget, () => join(l)) }, 'Join'));
      })));
    if (focused) [...list.querySelectorAll('[data-id]')].find((b) => b.dataset.id === focused)?.focus();
  }

  async function join(lobby) {
    try {
      await api.join(lobby.gameId);
      navigate(`/game/${lobby.gameId}`);
    } catch (err) {
      toast(err.code === 'taken' ? `Someone else just joined ${lobby.host.name}'s game` : err.status === 410 ? 'That game was just closed' : err.message, { error: true });
    }
  }

  function showPanel(next) {
    panel = next;
    page.toggleAttribute('data-panel', !!panel);
    for (const [tile, name] of [[viewTile, 'lobby'], [createTile, 'create']]) {
      if (panel === name) tile.setAttribute('aria-current', 'true'); else tile.removeAttribute('aria-current');
    }
    showcase?.destroy();
    showcase = null;
    setTitle({ lobby: 'Lobby', create: 'Create lobby' }[panel] ?? null);
    const back = h('a', { class: 'back-link', href: '/' }, icon('back'), 'Back');
    if (panel === 'lobby') {
      fill(panelBox, back, h('div', { class: 'panel stack' }, h('div', { class: 'panel-head' }, h('h2', { tabindex: -1 }, 'Lobby'), h('span', { class: 'muted small' }, 'Updates live')), list));
      renderLobbies();
    } else if (panel === 'create') {
      fill(panelBox, back, createForm());
    } else {
      const el = h('div', { class: 'showcase-board' });
      fill(panelBox, h('figure', { class: 'showcase' }, el,
        h('figcaption', { class: 'muted' }, "Morphy's Opera Game, Paris 1858. White mates in two. ", h('a', { href: `/analysis?fen=${encodeURIComponent(SHOWCASE_FEN)}` }, 'Try it on the analysis board'))));
      showcase = new Board(el, { onMove() {} });
      showcase.setPlayable(null);
      showcase.setPosition(SHOWCASE_FEN, { animate: false });
    }
  }

  fill(root, page);
  renderName();
  showPanel(params.panel);
  const offSession = onSession(renderName);
  const socket = connect('/api/lobbies/ws', {
    onStatus: (s) => { live = s; renderLobbies(); },
    onMessage: (m) => { if (m.t === 'lobbies') { lobbies = m.lobbies; renderLobbies(); } },
  });

  return {
    update: (p) => {
      if (p.panel === panel) return;
      showPanel(p.panel);
      panelBox.querySelector('h2')?.focus({ preventScroll: true });
      if (window.matchMedia('(max-width: 860px)').matches) window.scrollTo(0, 0);
    },
    destroy: () => { socket.close(); offSession(); showcase?.destroy(); },
  };
}

const MINE = 'chessproj.myLobbies';
function myLobbies() {
  try { return JSON.parse(sessionStorage.getItem(MINE)) ?? []; } catch { return []; }
}
function rememberLobby(id) {
  try { sessionStorage.setItem(MINE, JSON.stringify([id, ...myLobbies()].slice(0, 20))); } catch { /* only used for a label */ }
}

const LAST = 'chessproj.lastLobby';

function createForm() {
  let last = {};
  try { last = JSON.parse(localStorage.getItem(LAST)) ?? {}; } catch { /* use the defaults */ }
  const base = Number(last.base) || 600;
  const inc = Number(last.inc) || 0;
  const known = PRESETS.some((g) => g.items.some(([b, i]) => b === base && i === inc));

  const radio = (name, value, checked, ...label) => h('label', { class: 'choice' }, h('input', { type: 'radio', name, value, checked }), h('span', null, label));
  const minutes = h('input', { type: 'number', id: 'c-min', min: 0.25, max: 180, step: 0.25, value: String(base / 60), inputmode: 'decimal' });
  const seconds = h('input', { type: 'number', id: 'c-inc', min: 0, max: 180, step: 1, value: String(inc), inputmode: 'numeric' });
  const custom = h('div', { class: 'custom-time', hidden: known },
    h('div', { class: 'field' }, h('label', { for: 'c-min' }, 'Minutes each'), minutes),
    h('div', { class: 'field' }, h('label', { for: 'c-inc' }, 'Seconds added per move'), seconds));
  const words = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { class: 'btn btn-primary btn-big btn-block' }, 'Create lobby');

  const time = () => {
    const v = form.elements.time.value;
    return v === 'custom' ? [Math.round(Number(minutes.value) * 60), Math.round(Number(seconds.value))] : v.split(',').map(Number);
  };
  const problem = ([b, i]) => (!(b >= 15 && b <= 10800) ? 'Choose between 0.25 and 180 minutes.' : !(i >= 0 && i <= 180) ? 'Choose between 0 and 180 seconds per move.' : null);
  const refresh = () => {
    custom.hidden = form.elements.time.value !== 'custom';
    minutes.disabled = seconds.disabled = custom.hidden; // hidden fields must not block the form
    error.textContent = '';
    const t = time();
    words.textContent = problem(t) ?? `${timeCategory(...t)}: ${timeWords(...t)}`;
  };

  const form = h('form', {
    class: 'panel stack', novalidate: true,
    onChange: refresh,
    onInput: refresh,
    onSubmit: (e) => {
      e.preventDefault();
      const t = time();
      const bad = problem(t);
      if (bad) { error.textContent = bad; return; }
      const lobby = { base: t[0], inc: t[1], color: form.elements.color.value, visibility: form.elements.visibility.value };
      busy(submit, async () => {
        try {
          const { gameId } = await api.createLobby(lobby);
          try { localStorage.setItem(LAST, JSON.stringify(lobby)); } catch { /* not remembered */ }
          rememberLobby(gameId);
          navigate(`/game/${gameId}`);
        } catch (err) { error.textContent = err.message; }
      });
    },
  },
  h('h2', { tabindex: -1 }, 'Create lobby'),
  h('fieldset', null, h('legend', null, 'Time per player'),
    h('div', { class: 'preset-groups' },
      PRESETS.map(({ group, items }) => h('div', { class: 'preset-row' }, h('span', null, group),
        h('div', { class: 'choices' }, items.map(([b, i]) => radio('time', `${b},${i}`, known && b === base && i === inc, timeLabel(b, i)))))),
      h('div', { class: 'preset-row' }, h('span', null, 'Custom'), h('div', { class: 'choices choices-one' }, radio('time', 'custom', !known, 'Set your own'))),
      custom, words)),
  h('fieldset', null, h('legend', null, 'Your color'),
    h('div', { class: 'choices' },
      radio('color', 'w', last.color === 'w', 'White'),
      radio('color', 'random', !['w', 'b'].includes(last.color), 'Random'),
      radio('color', 'b', last.color === 'b', 'Black'))),
  h('fieldset', null, h('legend', null, 'Who can join'),
    h('div', { class: 'choices choices-two' },
      radio('visibility', 'public', last.visibility !== 'private', 'Public', h('small', null, 'Listed in the lobby')),
      radio('visibility', 'private', last.visibility === 'private', 'Private', h('small', null, 'Only with your link')))),
  error, submit);
  refresh();
  return form;
}
