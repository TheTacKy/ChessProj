// /game/:id. Keeps the connection to one game and shows the screen that fits its state.

import { api, connect } from '../api.js';
import { h, icon, fill, busy, copyText, toast, confirmDialog } from '../ui/dom.js';
import { colorName, other, timeCategory, timeLabel, timeWords } from '../ui/format.js';
import { getMe, isUser, onSession, rename } from '../ui/session.js';
import { setTitle } from '../ui/router.js';
import { openAccount } from './account.js';
import { createGameScreen } from './game-screen.js';
import { playSound } from '../sound.js';

export async function mount(root, { id }) {
  let state = await api.game(id); // a missing game is reported by the router
  let link = 'connecting';
  let screen = null; // the board, once the game has started
  let shown = null; // which of the other screens is up

  const socket = connect(`/api/games/${encodeURIComponent(id)}/ws`, {
    onStatus(next) {
      link = next;
      screen?.setLink(link);
      root.querySelector('[data-link]')?.toggleAttribute('hidden', link !== 'reconnecting');
    },
    onMessage(m) {
      if (m.t === 'state') { state = m; render(true); }
      else if (m.t === 'error') { if (screen) screen.onError(m); else toast(m.message, { error: true }); }
    },
  });

  function render(isLive) {
    const isHost = state.host.id === getMe().id;
    document.body.dataset.playing = state.status === 'active' && state.you || state.status === 'waiting' && isHost ? 'yes' : 'no';
    if (state.status === 'active' || state.status === 'over') {
      if (!screen) {
        if (shown && state.status === 'active' && state.you) playSound('gameStart');
        document.querySelectorAll('dialog[open]').forEach((d) => d.close());
        screen = createGameScreen(root, state, { send: (m) => socket.send(m), link });
        shown = 'game';
      } else {
        screen.update(state);
      }
      // Times are only comparable when they come straight from the socket.
      if (isLive) screen.syncClock(state);
      return;
    }
    const next = state.status === 'cancelled' ? 'cancelled' : isHost ? 'host' : 'invite';
    if (shown === next) return;
    shown = next;
    ({ cancelled: renderCancelled, host: renderHost, invite: renderInvite })[next](root, state);
    root.querySelector('.reconnect-note')?.toggleAttribute('hidden', link !== 'reconnecting');
  }

  render(false);
  const offSession = onSession((me) => {
    const field = root.querySelector('#join-name');
    if (field) field.value = me.name;
  });
  return {
    destroy() {
      offSession();
      document.body.dataset.playing = 'no';
      socket.close();
      screen?.destroy();
    },
  };
}

const reconnectNote = () => h('p', { class: 'notice notice-bad reconnect-note', role: 'status', dataset: { link: '' }, hidden: true }, 'Connection lost. Reconnecting…');

function facts(state, colorText) {
  return h('dl', { class: 'facts' },
    h('dt', null, 'Time'), h('dd', null, `${timeLabel(state.base, state.inc)} ${timeCategory(state.base, state.inc).toLowerCase()}`, h('span', { class: 'muted small' }, ` (${timeWords(state.base, state.inc)})`)),
    h('dt', null, 'Color'), h('dd', null, colorText));
}

function renderHost(root, state) {
  setTitle('Waiting for an opponent');
  const url = `${location.origin}/game/${state.id}`;
  const field = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Invite link', onFocus: (e) => e.target.select() });
  const cancel = h('button', {
    class: 'btn btn-quiet',
    onClick: () => busy(cancel, async () => {
      if (!await confirmDialog({ title: 'Cancel this game?', text: 'The invite link will stop working.', confirm: 'Cancel game', cancel: 'Keep waiting', danger: true })) return;
      try { await api.cancel(state.id); } catch (err) { toast(err.message, { error: true }); }
    }),
  }, 'Cancel game');
  fill(root, h('div', { class: 'page page-narrow stack' },
    h('h1', { tabindex: -1 }, 'Waiting for an opponent', h('span', { class: 'waiting-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))),
    reconnectNote(),
    h('div', { class: 'panel stack' },
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Invite link'),
        h('div', { class: 'invite-link' }, field,
          h('button', { class: 'btn btn-primary', onClick: () => copyText(url, 'Invite link') }, icon('copy'), 'Copy link'),
          navigator.share && h('button', {
            class: 'btn',
            onClick: () => navigator.share({ title: 'Chess on ChessProj', text: `Play chess with me (${timeLabel(state.base, state.inc)})`, url }).catch(() => {}),
          }, icon('share'), 'Share'))),
      h('p', { class: 'muted' }, 'Send this link to a friend. The game starts as soon as they join.'),
      facts(state, state.hostColor === 'random' ? 'Random' : `You play ${colorName(state.hostColor)}`)),
    h('p', { class: 'muted' }, state.visibility === 'public'
      ? 'Your game is also in the public lobby, so anyone can join. If you leave this page it drops out of the lobby until you come back, but your link keeps working for 24 hours.'
      : 'Only people with the link can join. It works for 24 hours, and you can come back to this page at any time.'),
    h('div', { class: 'row' }, cancel)));
}

function renderInvite(root, state) {
  setTitle(`${state.host.name} invites you`);
  const guest = !isUser();
  const name = guest && h('input', { type: 'text', id: 'join-name', maxlength: 20, required: true, value: getMe().name, autocomplete: 'nickname' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const join = h('button', { class: 'btn btn-primary btn-big btn-block' }, 'Join game');
  fill(root, h('div', { class: 'page page-narrow stack' },
    h('h1', { tabindex: -1 }, `${state.host.name} invites you to a game`),
    reconnectNote(),
    h('form', {
      class: 'panel stack',
      onSubmit: (e) => {
        e.preventDefault();
        error.textContent = '';
        busy(join, async () => {
          try {
            if (guest && name.value.trim() !== getMe().name) await rename(name.value.trim());
            await api.join(state.id); // the new state arrives through the socket
          } catch (err) { error.textContent = err.message; }
        });
      },
    },
    facts(state, state.hostColor === 'random' ? 'Random' : `You play ${colorName(other(state.hostColor))}`),
    guest && h('div', { class: 'field' }, h('label', { for: 'join-name' }, 'Your name'), name),
    error, join,
    guest && h('p', { class: 'muted small' }, 'No account needed. ', h('button', { class: 'link', type: 'button', onClick: () => openAccount('login') }, 'Log in'), ' first if you want this game saved to your account.'))));
}

function renderCancelled(root, state) {
  const host = state.host.id === getMe().id;
  const text = {
    expired: 'Nobody joined within 24 hours.',
  }[state.reason] ?? (host ? 'You cancelled this game. Its link no longer works.' : `${state.host.name} cancelled this game before it started.`);
  setTitle('Game closed');
  fill(root, h('div', { class: 'page message-page' },
    h('h1', { tabindex: -1 }, 'This game was closed'), h('p', null, text),
    h('div', { class: 'row' }, h('a', { class: 'btn btn-primary', href: '/create' }, 'Create a new game'), h('a', { class: 'btn', href: '/lobby' }, 'View lobby'))));
}
