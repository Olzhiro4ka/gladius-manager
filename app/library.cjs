const { dayOf, inSeason, timeOf } = require('./seasons.cjs');

const PAGE_SIZE = 20;

function dated(match) {
  return match.started || match.ended;
}

function history(archive, data, { account, season, mode, botId, botName, query = '' } = {}) {
  const wanted = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const seasons = data.seasons || [];
  const known = new Set(data.history.map(match => `${match.id}:${match.account.toLowerCase()}`));
  const accounts = new Map(data.accounts.map(profile => [profile.name.toLowerCase(), profile]));
  const matches = data.history.filter(match => !account || match.accountId === account).map(match => ({
    ...match, started: match.started || archive.matchesById.get(match.id)?.started
  }));
  for (const match of archive.matches) {
    for (const name of match.players) {
      const profile = accounts.get(name.toLowerCase());
      if (!profile || (account && profile.id !== account) || known.has(`${match.id}:${name.toLowerCase()}`)) continue;
      matches.push({ ...match, account: name, accountId: profile.id, imported: true });
    }
  }
  return matches.filter(match => inSeason(seasons, season, dated(match)) &&
    (!mode || mode === match.mode) &&
    (!botId || (match.botId ? match.botId === botId : match.bot === botName)) &&
    [match.id, match.account, match.bot, ...match.players].some(part => part?.toLowerCase().includes(wanted)))
    .sort((a, b) => timeOf(dated(b)) - timeOf(dated(a)));
}

function pageOf(matches, page, size = PAGE_SIZE) {
  const last = Math.max(0, Math.ceil(matches.length / size) - 1);
  const index = Number.isSafeInteger(page) ? Math.min(last, Math.max(0, page)) : 0;
  return { page: index, total: matches.length, matches: matches.slice(index * size, (index + 1) * size) };
}

function archivedResult(archive, match) {
  const index = match.players.findIndex(name => name.toLowerCase() === match.account.toLowerCase());
  return archive.matchDetails(match).results[index] || {};
}

function stats(archive, data, filters) {
  const matches = history(archive, data, filters);
  const byDay = new Map();
  const opponents = new Map();
  const matchups = new Map();
  const totals = { wins: 0, losses: 0, draws: 0, unknown: 0 };
  function tally(groups, label, result) {
    if (!groups.has(label)) groups.set(label, { name: label, wins: 0, losses: 0, draws: 0, unknown: 0 });
    groups.get(label)[result]++;
  }
  for (const match of matches) {
    const archived = archive.matchesById.get(match.id);
    const details = archived ? archive.matchDetails(archived) : null;
    const ownIndex = match.players.findIndex(name => name.toLowerCase() === match.account.toLowerCase());
    const result = archived ? archivedResult(archive, { ...archived, account: match.account }) : null;
    const winner = match.winner || result?.winner || archived?.winner;
    const outcome = winner ? (winner.toLowerCase() === match.account.toLowerCase() ? 'wins' : 'losses') :
      match.draw || result?.draw || archived?.draw ? 'draws' : 'unknown';
    totals[outcome]++;
    const day = dayOf(dated(match));
    if (day) tally(byDay, day, outcome);
    const loadouts = match.loadouts || details?.loadouts;
    const ownLoadout = loadouts?.find(fighter => fighter.name.toLowerCase() === match.account.toLowerCase());
    match.players.forEach((opponent, index) => {
      if (index === ownIndex) return;
      tally(opponents, opponent, outcome);
      if (match.players.length !== 2 || !ownLoadout) return;
      const enemy = loadouts.find(fighter => fighter.name.toLowerCase() === opponent.toLowerCase());
      if (enemy) {
        const label = fighter => [fighter.mainWeapon, fighter.offhandItem].filter(Boolean).join(' + ');
        tally(matchups, `${label(ownLoadout)} / ${label(enemy)}`, outcome);
      }
    });
  }
  const sorted = rows => [...rows.values()].sort((a, b) =>
    (b.wins + b.losses + b.draws + b.unknown) - (a.wins + a.losses + a.draws + a.unknown));
  const days = [...byDay.values()].sort((a, b) => a.name.localeCompare(b.name));
  let total = 0;
  let wins = 0;
  for (const day of days) {
    total += day.wins + day.losses + day.draws;
    wins += day.wins;
    day.winRate = total ? Math.round(wins * 1000 / total) / 10 : null;
  }
  return { total: matches.length, ...totals, days, opponents: sorted(opponents), matchups: sorted(matchups) };
}

module.exports = { archivedResult, history, pageOf, stats };
