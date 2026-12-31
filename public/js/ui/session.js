// Who is visiting, and keeping their settings in step with their account.

import { api } from '../api.js';
import { getSettings, replaceSettings, subscribe } from '../settings.js';

let me = null;
const listeners = new Set();

export const getMe = () => me;
export const isUser = () => me?.kind === 'user';
export function onSession(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function setMe(next) {
  await flushSettings();
  const switched = next.id !== me?.id;
  me = next;
  if (switched && isUser()) await pullSettings();
  listeners.forEach((fn) => fn(me));
}

export const loadSession = async () => setMe(await api.me());
export const rename = async (name) => setMe(await api.rename(name));
export const signup = async (username, password) => setMe(await api.signup(username, password));
export const login = async (username, password) => setMe(await api.login(username, password));
export const logout = async () => { await flushSettings(); await setMe(await api.logout()); };

let saveTimer = null;

// The account's copy wins on login; an account with no saved settings takes this device's.
async function pullSettings() {
  try {
    const saved = await api.getSettings();
    if (saved && Object.keys(saved).length) {
      replaceSettings(saved);
    } else {
      await api.putSettings(getSettings());
    }
  } catch { /* the settings on this device still work; the next change is saved again */ }
}

async function flushSettings(options) {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  if (isUser()) await api.putSettings(getSettings(), options).catch(() => {});
}

subscribe((_settings, { source }) => {
  // 'replace' came from the server, and 'storage' is another tab that saves it itself.
  if (source === 'replace' || source === 'storage' || !isUser()) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flushSettings(), 800);
});
window.addEventListener('pagehide', () => flushSettings({ keepalive: true }));
