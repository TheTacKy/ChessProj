// Games finished on this device by guests, newest first. Signed-up players' games live on the server.

const KEY = 'chessproj.recentGames';
const LIMIT = 30;

export function recentGames() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list.filter((g) => g && typeof g.id === 'string' && typeof g.pgn === 'string') : [];
  } catch {
    return [];
  }
}

export function saveRecentGame(summary) {
  const list = recentGames().filter((g) => g.id !== summary.id);
  list.unshift(summary);
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, LIMIT))); } catch { /* storage full or blocked */ }
}

export function clearRecentGames() {
  try { localStorage.removeItem(KEY); } catch { /* blocked */ }
}

export function countOutcomes(games) {
  const stats = { win: 0, loss: 0, draw: 0 };
  for (const g of games) if (g.outcome in stats) stats[g.outcome]++;
  return stats;
}
