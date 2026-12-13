const { randomUUID } = require('node:crypto');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function timeOf(timestamp) {
  if (typeof timestamp !== 'string' || !timestamp) return NaN;
  const utc = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) || DAY.test(timestamp)
    ? timestamp : `${timestamp}Z`;
  return Date.parse(utc);
}

function dayOf(timestamp) {
  const time = timeOf(timestamp);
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
  const existing = seasons.find(season => season.id === id);
  if (id && !existing) throw new Error('Сезон не найден.');
  if (seasons.some(season => season.id !== id && season.start === start)) {
    throw new Error('На эту дату уже начинается другой сезон.');
  }
  return [...seasons.filter(season => season.id !== id), { ...existing, id: id || randomUUID(), name, start }]
    .sort((a, b) => a.start.localeCompare(b.start));
}

module.exports = { dayOf, timeOf, seasonFor, inSeason, saveSeason };
