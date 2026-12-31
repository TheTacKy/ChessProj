// REST and WebSocket client.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status; // 0 when the server could not be reached
    this.code = code;
  }
}

export async function request(method, path, body, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
    });
  } catch {
    throw new ApiError(0, 'offline', "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data !== null) return data;
  if (res.ok) return {};
  throw new ApiError(res.status, data?.error?.code ?? 'server', data?.error?.message ?? 'Something went wrong on the server. Please try again.');
}

const game = (id) => `/api/games/${encodeURIComponent(id)}`;

export const api = {
  me: () => request('GET', '/api/me'),
  rename: (name) => request('PUT', '/api/me', { name }),
  signup: (username, password) => request('POST', '/api/auth/signup', { username, password }),
  login: (username, password) => request('POST', '/api/auth/login', { username, password }),
  logout: () => request('POST', '/api/auth/logout', {}),
  getSettings: () => request('GET', '/api/settings'),
  putSettings: (settings, options) => request('PUT', '/api/settings', settings, options),
  games: (before) => request('GET', `/api/games${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  createLobby: (lobby) => request('POST', '/api/lobbies', lobby),
  autoJoin: (time) => request('POST', '/api/lobbies/auto', time ?? {}),
  game: (id) => request('GET', game(id)),
  join: (id) => request('POST', `${game(id)}/join`, {}),
  cancel: (id) => request('POST', `${game(id)}/cancel`, {}),
};

const PING_EVERY = 15000;
const PONG_WITHIN = 8000;

/**
 * A WebSocket that keeps itself connected: exponential backoff with jitter, a heartbeat that notices
 * dead connections, and an immediate retry when the network or the tab comes back.
 * Handlers: onMessage(data), onStatus('connecting'|'open'|'reconnecting').
 */
export function connect(path, { onMessage, onStatus = () => {} }) {
  let ws = null;
  let closed = false;
  let attempt = 0;
  let retryTimer, pingTimer, pongTimer;

  function open() {
    clearTimeout(retryTimer);
    if (closed) return;
    const url = new URL(path, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    ws = socket;
    pongTimer = setTimeout(() => drop(socket), PONG_WITHIN); // also covers a connect that hangs
    socket.onopen = () => {
      if (ws !== socket) return;
      clearTimeout(pongTimer);
      attempt = 0;
      onStatus('open');
      pingTimer = setInterval(() => ping(socket), PING_EVERY);
    };
    socket.onmessage = (e) => {
      if (ws !== socket) return;
      clearTimeout(pongTimer);
      if (e.data === 'pong') return;
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      onMessage(data);
    };
    socket.onclose = () => drop(socket);
  }

  function ping(socket) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send('ping');
    clearTimeout(pongTimer);
    pongTimer = setTimeout(() => drop(socket), PONG_WITHIN);
  }

  function drop(socket) {
    if (ws !== socket) return;
    ws = null;
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    try { socket.close(); } catch { /* already closed */ }
    if (closed) return;
    onStatus('reconnecting');
    const delay = Math.min(10000, 400 * 2 ** attempt++) * (0.7 + Math.random() * 0.6);
    retryTimer = setTimeout(open, delay);
  }

  const wake = () => {
    if (closed || document.visibilityState === 'hidden') return;
    if (!ws) { attempt = 0; open(); } else ping(ws);
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  onStatus('connecting');
  open();

  return {
    /** Returns false when there is no open connection, so the caller can tell the player. */
    send(message) {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(message));
      return true;
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      const socket = ws;
      ws = null;
      socket?.close();
    },
  };
}
