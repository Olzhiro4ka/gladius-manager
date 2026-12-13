const test = require('node:test');
const assert = require('node:assert/strict');
const { loadNews, importSeasons } = require('../app/news.cjs');
const { saveSeason } = require('../app/seasons.cjs');

test('news reads dated text from the official site without running the script', async () => {
  const script = 'throw Error(); const feed = `2026-03-01 | Update\nUse \\`SDK\\``';
  const pages = new Map([
    ['https://knights-fight.ru/news', '<script type="module" src="/assets/index-Ab_1.js"></script>'],
    ['https://knights-fight.ru/assets/index-Ab_1.js', script]
  ]);
  assert.deepEqual(await loadNews(url => new Response(pages.get(url))),
    [{ date: '2026-03-01', title: 'Update', body: 'Use `SDK`' }]);
  await assert.rejects(loadNews(() => new Response('<script src="https://other.invalid/app.js"></script>')), /ленту/);
  await assert.rejects(loadNews(() => new Response('', { status: 503 })), /недоступны/);
});

test('season announcements respect manual dates and edits on subsequent refreshes', () => {
  const news = [
    { date: '2026-05-01', title: 'New season starts', body: 'Play on 2026-05-02.' },
    { date: '2026-04-15', title: 'Rating reset postponed', body: '' },
    { date: '2026-04-02', title: 'Season results', body: '' },
    { date: '2026-04-01', title: 'Сброс рейтинга', body: '' },
    { date: '2026-03-01', title: 'Старт сезона', body: '' },
    { date: '2026-02-01', title: 'Season 1 begins', body: '2026-02-31' }
  ];
  const manual = saveSeason([], { name: 'Март', start: '2026-03-01' });
  const seasons = importSeasons(manual, news);
  assert.deepEqual(seasons.map(s => s.start), ['2026-03-01', '2026-04-01', '2026-05-02']);
  assert.deepEqual(seasons[0], manual[0]);
  const edited = saveSeason(seasons, { id: seasons[2].id, name: 'Май', start: '2026-05-03' });
  assert.equal(importSeasons(edited, news), edited);
});
