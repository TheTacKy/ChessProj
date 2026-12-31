// Real URLs through the history API. app.js registers what to do when the address changes.

let handler = () => {};

export function startRouter(onChange) {
  handler = onChange;
  window.addEventListener('popstate', () => handler({ pop: true }));
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (a.pathname === location.pathname && a.hash) return;
    e.preventDefault();
    navigate(a.pathname + a.search);
  });
  handler({});
}

export function navigate(path, { replace = false, state = null } = {}) {
  history[replace ? 'replaceState' : 'pushState'](state, '', path);
  handler({});
}

/** Rebuilds the current view, for example after logging in. */
export const reload = () => handler({ force: true });

/** Sets the tab title; null goes back to the plain site name. */
export const setTitle = (text) => document.dispatchEvent(new CustomEvent('app:title', { detail: text }));
export const openSettings = () => document.dispatchEvent(new CustomEvent('app:settings'));
