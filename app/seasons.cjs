const { randomUUID } = require('node:crypto');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayOf(timestamp) {
  if (typeof timestamp !== 'string' || !timestamp) return '';
  const utc = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) || DAY.test(timestamp)
    ? timestamp : `${timestamp}Z`;
  const time = Date.parse(utc);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
}

function seasonFor(seasons, timestamp) {
  const day = dayOf(timestamp);
  return seasons.findLast(season => day >= season.start)?.id || 'unassigned';
}

function inSeason(seasons, selected, timestamp) {
  return !selected || selected === seasonFor(seasons, timestamp);
}

function saveSeason(seasons, { id, name, start }) {
  name = typeof name === 'string' ? name.trim() : '';
  if (!name || name.length > 80 || typeof start !== 'string' || !DAY.test(start) || dayOf(start) !== start) {
    throw new Error('Укажите название и действительную дату начала сезона.');
  }
  if (id && !seasons.some(season => season.id === id)) throw new Error('Сезон не найден.');
  if (seasons.some(season => season.id !== id && season.start === start)) {
    throw new Error('На эту дату уже начинается другой сезон.');
  }
  return [...seasons.filter(season => season.id !== id), { id: id || randomUUID(), name, start }]
    .sort((a, b) => a.start.localeCompare(b.start));
}

module.exports = { dayOf, seasonFor, inSeason, saveSeason };
