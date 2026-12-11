const { setTimeout: delay } = require('node:timers/promises');

async function playerRating(api, name, mode, signal) {
  const ladder = mode === 'duel' ? 'duels' : mode;
  const query = new URLSearchParams({ search: name });
  if (ladder !== 'ranked') query.set('ladder', ladder);
  const rows = await api.request(`leaderboard?${query}`, { signal, timeout: 3500 });
  return Array.isArray(rows) ? rows.find(row => row?.name?.toLowerCase() === name.toLowerCase()) : null;
}

async function matchElo(api, name, mode, id, before, signal) {
  if (!Number.isInteger(before?.rating) || !Number.isInteger(before.ratedGames)) return null;
  for (const wait of [0, 350, 700]) {
    if (wait) await delay(wait, undefined, { signal });
    const after = await playerRating(api, name, mode, signal);
    if (!after || after.ratedGames > before.ratedGames + 1) return null;
    if (after.ratedGames === before.ratedGames + 1 && Number.isInteger(after.rating) &&
        after.recentResults?.some(result => result.matchId?.toLowerCase() === id.toLowerCase())) {
      return { before: before.rating, after: after.rating, delta: after.rating - before.rating };
    }
  }
  return null;
}

module.exports = { playerRating, matchElo };
