// Small DOM helpers. Everything that ends up on screen goes through text nodes, never innerHTML.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (['value', 'checked', 'disabled', 'hidden', 'selected'].includes(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

const ICONS = {
  flip: 'M7 4v14M7 4 3.500 7.500M7 4l3.500 3.500M17 20V6M17 20l-3.500-3.500M17 20l3.500-3.500',
  flag: 'M5 21V4M5 4h13l-3 4.500 3 4.500H5',
  handshake: 'M8 8h8M8 16h8M4 12h16',
  settings: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5M8 14.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  share: 'M12 15V3M12 3 8 7M12 3l4 4M5 12v8h14v-8',
  first: 'M18 6l-6 6 6 6M7 6v12',
  prev: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  last: 'M6 6l6 6-6 6M17 6v12',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4.500 20c.8-3.500 3.800-5 7.500-5s6.700 1.500 7.500 5',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M19 12H5M11 6l-6 6 6 6',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  plus: 'M12 5v14M5 12h14',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  clock: 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17M12 8v4.500l3 2',
  board: 'M4 4h16v16H4zM12 4v16M4 12h16',
  history: 'M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.500l3 1.500',
  undo: 'M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6',
  reset: 'M20 12a8 8 0 1 1-2.500-5.800L20 8.500M20 4v4.500h-4.500',
};

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** Shows a short message at the bottom of the screen, with an optional action button. */
export function toast(message, { error = false, action, onAction } = {}) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: `toast${error ? ' toast-error' : ''}` }, h('span', null, message));
  const close = () => el.remove();
  if (action) el.append(h('button', { class: 'link', onClick: () => { close(); onAction(); } }, action));
  while (box.children.length > 2) box.firstChild.remove();
  // A modal dialog makes the rest of the page inert, so messages have to live inside it.
  const modal = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (modal) modal.append(h('div', { class: 'toasts', role: 'status' }, el));
  else box.append(el);
  setTimeout(close, action ? 8000 : 4500);
}

/** Speaks a message to screen readers without showing it. */
export function announce(message) {
  const el = document.getElementById('announcer');
  el.textContent = '';
  setTimeout(() => { el.textContent = message; }, 50);
}

/** Opens a modal dialog. Returns {el, close}. Escape and the backdrop close it. */
export function openDialog({ title, content, className = '', onClose }) {
  const id = `dlg-${Math.random().toString(36).slice(2)}`;
  const el = h('dialog', { class: `dialog ${className}`, 'aria-labelledby': id },
    h('div', { class: 'dialog-head' },
      h('h2', { id }, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onClick: () => el.close() }, icon('close'))),
    h('div', { class: 'dialog-body' }, content));
  let downOnBackdrop = false;
  el.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === el; });
  el.addEventListener('click', (e) => { if (e.target === el && downOnBackdrop) el.close(); });
  el.addEventListener('close', () => { el.remove(); onClose?.(); });
  document.body.append(el);
  el.showModal();
  el.querySelector('[data-autofocus]')?.focus();
  return { el, close: () => { if (el.open) el.close(); } };
}

/** Asks a yes/no question. Resolves to true only when confirmed. */
export function confirmDialog({ title, text, confirm, cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const dlg = openDialog({
      title,
      className: 'dialog-small',
      onClose: () => resolve(answer),
      content: [
        h('p', null, text),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', 'data-autofocus': true, onClick: () => dlg.close() }, cancel),
          h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onClick: () => { answer = true; dlg.close(); } }, confirm)),
      ],
    });
  });
}

/** Copies text and says so. Falls back to a selectable text box when the browser refuses. */
export async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
    return true;
  } catch {
    const area = h('textarea', { class: 'code-area', rows: 8, readonly: true, 'aria-label': what }, text);
    openDialog({ title: `Copy the ${what}`, content: [h('p', { class: 'muted' }, 'Your browser blocked automatic copying. Select the text and copy it yourself.'), area] });
    area.select();
    return false;
  }
}

/** Disables a button while an async action runs, so it can't be pressed twice. */
export async function busy(button, action) {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.disabled = true;
  try {
    return await action();
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}
