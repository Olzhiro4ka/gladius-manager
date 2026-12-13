const { SITE } = require('./knights.cjs');
const { dayOf, saveSeason } = require('./seasons.cjs');

// shortcut: сайт встраивает текст новостей в JS. Перейти на API, когда там появятся объявления.
function parseNews(script) {
  const feed = script.match(/`(\d{4}-\d{2}-\d{2} \| (?:[^`\\]|\\.)*)`/s)?.[1];
  const items = [];
  for (const block of (feed || '').replaceAll('\\`', '`').split(/\n\s*\n/)) {
    const [, date, title, body] = block.trim().match(/^(\d{4}-\d{2}-\d{2}) \| ([^\n]+)\n?(.*)$/s) || [];
    if (date && dayOf(date) === date) items.push({ date, title: title.trim(), body: body.trim() });
  }
  if (!items.length) throw new Error('Не удалось прочитать объявления Knights Fight.');
  return items.sort((a, b) => b.date.localeCompare(a.date));
}

async function loadNews(fetcher = fetch) {
  const signal = AbortSignal.timeout(15000);
  async function read(path) {
    const response = await fetcher(SITE + path, { signal, redirect: 'error' });
    if (!response.ok) throw new Error('Новости Knights Fight временно недоступны.');
    return response.text();
  }
  const html = await read('/news');
  const path = html.match(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  if (!path) throw new Error('Не удалось найти ленту Knights Fight.');
  return parseNews(await read(path));
}

const seasonHeadlines = [
  /^(?:new |ranked )?season(?: \d+)? (?:starts|begins|has started|is live|launch|reset)\b/i,
  /^(?:ranked |ratings? |leaderboard |server |full )(?:reset|wipe)\b/i,
  /^(?:старт|начало) (?:нового )?сезона(?!\p{L})/iu,
  /^(?:(?:новый )?сезон(?: \d+)? (?:начался|стартовал)|сброс рейтинг(?:а|ов)|вайп)(?!\p{L})/iu
];

function importSeasons(seasons, news) {
  for (const { date, title, body } of news) {
    if (!seasonHeadlines.some(pattern => pattern.test(title))) continue;
    if (/\b(?:cancelled|canceled|postponed)\b|отмен[её]н|перенес[её]н/iu.test(title)) continue;
    const start = (title + '\n' + body).match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] || date;
    if (dayOf(start) !== start || seasons.some(item => item.start === start || item.announcement === date)) continue;
    seasons = saveSeason(seasons, { name: title.slice(0, 80), start });
    seasons.find(item => item.start === start).announcement = date;
  }
  return seasons;
}

module.exports = { loadNews, importSeasons };
