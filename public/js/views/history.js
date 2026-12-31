// Finished games: from the account for signed-up players, from this device for guests.

import { api } from '../api.js';
import { h, fill, busy, copyText, toast, confirmDialog } from '../ui/dom.js';
import { colorName, resultText, timeCategory, timeLabel, when } from '../ui/format.js';
import { clearRecentGames, countOutcomes, recentGames } from '../ui/recent.js';
import { isUser } from '../ui/session.js';
import { navigate, reload, setTitle } from '../ui/router.js';
import { openAccount } from './account.js';

export async function mount(root) {
  setTitle('Your games');
  const user = isUser();
  const local = user ? null : recentGames();
  const first = user ? await api.games() : { games: local, stats: countOutcomes(local), next: null };

  const list = h('ul', { class: 'games' });
  list.append(...first.games.map(gameRow));
  let next = first.next;
  const more = h('button', {
    class: 'btn', hidden: !next,
    onClick: () => busy(more, async () => {
      try {
        const page = await api.games(next);
        list.append(...page.games.map(gameRow));
        next = page.next;
        more.hidden = !next;
      } catch (err) { toast(err.message, { error: true }); }
    }),
  }, 'Show older games');

  const stat = (n, one, many) => h('div', { class: 'stat' }, h('strong', null, String(n)), h('span', { class: 'muted' }, n === 1 ? one : many));
  fill(root, h('div', { class: 'page stack' },
    h('h1', { tabindex: -1 }, 'Your games'),
    !user && h('p', { class: 'muted' }, 'These are kept in this browser only. ',
      h('button', { class: 'link', onClick: () => openAccount('signup') }, 'Sign up'), ' to save future games to an account.'),
    first.games.length
      ? [
        h('div', { class: 'stats' }, stat(first.stats.win, 'win', 'wins'), stat(first.stats.draw, 'draw', 'draws'), stat(first.stats.loss, 'loss', 'losses')),
        list,
        h('div', { class: 'row' }, more, !user && h('button', {
          class: 'btn btn-quiet',
          onClick: async () => {
            const ok = await confirmDialog({ title: 'Clear these games?', text: 'They are only stored in this browser, so they will be gone for good.', confirm: 'Clear games', danger: true });
            if (ok) { clearRecentGames(); reload(); }
          },
        }, 'Clear games from this browser')),
      ]
      : h('div', { class: 'panel empty' }, h('p', null, 'No finished games yet. Play one and it will show up here.'), h('a', { class: 'btn btn-primary', href: '/' }, 'Play a game'))));
  return {};
}

function gameRow(g) {
  const opponent = g.color === 'w' ? g.black : g.white;
  const { detail } = resultText({ ...g, you: g.color });
  return h('li', { class: 'game-row' },
    h('span', { class: `outcome outcome-${g.outcome}` }, { win: 'Won', loss: 'Lost', draw: 'Draw' }[g.outcome] ?? ''),
    h('div', null,
      h('strong', null, `vs ${opponent}`),
      h('small', null, `${detail}. Played ${colorName(g.color)}, ${timeLabel(g.base, g.inc)} ${timeCategory(g.base, g.inc).toLowerCase()}, ${when(g.endedAt)}`)),
    h('div', { class: 'row' },
      h('button', { class: 'btn', 'aria-label': `Copy PGN of the game against ${opponent}`, onClick: () => copyText(g.pgn, 'PGN') }, 'Copy PGN'),
      h('button', { class: 'btn', 'aria-label': `Analyse the game against ${opponent}`, onClick: () => navigate(`/analysis?game=${encodeURIComponent(g.id)}`, { state: { pgn: g.pgn, flipped: g.color === 'b' } }) }, 'Analyse')));
}
