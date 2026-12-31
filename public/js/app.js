// App shell: header, routes and the states around them (loading, offline, not found).

import { ApiError } from './api.js';
import { h, icon, fill, openDialog } from './ui/dom.js';
import { startRouter, reload } from './ui/router.js';
import { getMe, isUser, loadSession, onSession } from './ui/session.js';
import { openAccount } from './views/account.js';
import * as home from './views/home.js';
import * as game from './views/game.js';
import * as analysis from './views/analysis.js';
import * as historyView from './views/history.js';
import { renderSettingsPanel } from './settings-panel.js';

const main = document.getElementById('main');

function route(path) {
  if (path === '/') return { name: 'home', view: home, params: { panel: null } };
  if (path === '/lobby') return { name: 'home', view: home, params: { panel: 'lobby' } };
  if (path === '/create') return { name: 'home', view: home, params: { panel: 'create' } };
  if (path === '/analysis') return { name: 'analysis', view: analysis, params: {} };
  if (path === '/history') return { name: 'history', view: historyView, params: {} };
  const m = /^\/game\/([\w-]{1,64})$/.exec(path);
  if (m) return { name: 'game', view: game, params: { id: m[1] } };
  return null;
}

let current = null; // {view, key, instance}
let token = 0;

async function onRoute({ force = false } = {}) {
  const path = location.pathname.replace(/(.)\/+$/, '$1');
  const target = route(path);
  const params = target && { ...target.params, query: new URLSearchParams(location.search), state: history.state };

  // Moving between the panels of the start page keeps its live lobby connection.
  if (!force && current?.instance?.update && current.view === target?.view) {
    current.instance.update(params);
    renderHeader();
    return;
  }

  const mine = ++token;
  const first = !current;
  current?.instance?.destroy?.();
  current = { view: target?.view };
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  document.body.dataset.view = target?.name ?? 'none';
  setTitle(null);
  renderHeader();
  const root = h('div', { class: 'view' });
  fill(root, h('div', { class: 'loading', role: 'status' }, h('span', null, 'Loading…')));
  main.replaceChildren(root);
  window.scrollTo(0, 0);
  try {
    if (!getMe()) await loadSession();
    if (mine !== token) return;
    if (!target) throw new ApiError(404, 'no-page', '');
    const instance = await target.view.mount(root, params);
    if (mine !== token) { instance?.destroy?.(); return; }
    current.instance = instance;
  } catch (err) {
    if (mine !== token) return;
    if (!(err instanceof ApiError)) console.error(err);
    renderProblem(root, err);
  }
  if (!first) (root.querySelector('h1') ?? main).focus({ preventScroll: true });
}

function setTitle(text) {
  document.title = text ? `${text} · ChessProj` : 'ChessProj';
}

function renderProblem(root, err) {
  const homeLink = h('a', { class: 'btn btn-primary', href: '/' }, 'Go to the start page');
  const retry = h('button', { class: 'btn btn-primary', onClick: reload }, 'Try again');
  let title, text, action;
  if (err instanceof ApiError && err.status === 0) {
    [title, text, action] = ["Can't reach ChessProj", 'Check your internet connection. This page will load by itself once you are back online.', retry];
    window.addEventListener('online', () => { if (root.isConnected) reload(); }, { once: true });
  } else if (err.code === 'no-page') {
    [title, text, action] = ['Page not found', 'There is nothing at this address. The link may be mistyped.', homeLink];
  } else if (err.status === 404) {
    [title, text, action] = ['Game not found', "This link doesn't lead to a game. Check that you copied all of it, or ask for a new one.", homeLink];
  } else if (err.status === 410) {
    [title, text, action] = ['This game is gone', 'It was cancelled or it expired before it started. Ask for a new link, or start a game of your own.', homeLink];
  } else {
    [title, text, action] = ['Something went wrong', err instanceof ApiError ? err.message : 'This page could not be shown. Trying again usually helps.', retry];
  }
  setTitle(title);
  fill(root, h('div', { class: 'page message-page' }, h('h1', { tabindex: -1 }, title), h('p', null, text), action));
}

const header = document.getElementById('site-header');

function renderHeader() {
  const here = location.pathname;
  const link = (href, text, active) => h('a', { class: 'nav-link', href, 'aria-current': active ? 'page' : null }, text);
  const me = getMe();
  fill(header,
    h('a', { class: 'brand', href: '/', 'aria-label': 'ChessProj, start page' }, h('img', { src: '/favicon.svg', alt: '' }), h('span', null, 'ChessProj')),
    h('nav', { class: 'nav', 'aria-label': 'Main' },
      link('/', 'Play', ['/', '/lobby', '/create'].includes(here)),
      link('/analysis', 'Analysis', here === '/analysis'),
      link('/history', 'History', here === '/history')),
    h('div', { class: 'header-gap' }),
    h('button', { class: 'icon-btn', 'aria-label': 'Settings', title: 'Settings', onClick: openSettings }, icon('settings')),
    me && h('button', { class: 'btn account-btn', 'aria-label': isUser() ? `Account: ${me.name}` : `Guest: ${me.name}. Change name or sign up`, onClick: () => openAccount() },
      icon('user'), h('span', null, me.name)));
}

function openSettings() {
  const body = h('div');
  let cleanup;
  openDialog({ title: 'Settings', content: body, className: 'dialog-wide', onClose: () => cleanup?.() });
  cleanup = renderSettingsPanel(body);
}
document.addEventListener('app:settings', openSettings);
document.addEventListener('app:title', (e) => setTitle(e.detail));

const offlineBar = document.getElementById('offline-bar');
const showOnline = () => { offlineBar.hidden = navigator.onLine; };
window.addEventListener('online', showOnline);
window.addEventListener('offline', showOnline);
showOnline();

onSession(renderHeader);
startRouter(onRoute);
