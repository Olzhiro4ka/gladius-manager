const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { gzipSync } = require('node:zlib');
const { Archive } = require('../app/archive.cjs');
const { archivedResult, history, pageOf, stats } = require('../app/library.cjs');
const { saveSeason, seasonFor, timeOf } = require('../app/seasons.cjs');

test('seasons use UTC midnight and keep undated and earlier records unassigned', () => {
  const first = saveSeason([], { name: 'First', start: '2026-11-28' });
  const seasons = saveSeason(first, { name: 'Second', start: '2026-12-11' });
  assert.equal(seasonFor(seasons, '2026-12-11T00:30:00+03:00'), first[0].id);
  assert.equal(seasonFor(seasons, '2026-12-11T00:00:00Z'), seasons[1].id);
  assert.equal(seasonFor(seasons, '2026-11-27'), 'unassigned');
  assert.equal(seasonFor(seasons, null), 'unassigned');
  assert.equal(timeOf('2026-12-11T00:00:00'), Date.parse('2026-12-11T00:00:00Z'));
  assert.throws(() => saveSeason(seasons, { name: 'Duplicate', start: '2026-12-11' }), /уже начинается/);
  assert.throws(() => saveSeason(seasons, { name: 'Invalid', start: '2026-02-31' }), /дату/);
});

test('Gladius import preserves replays and statistics without duplicating Manager games', async t => {
  let sqlite;
  try {
    sqlite = require('node:sqlite');
  } catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
  }
  if (!sqlite?.backup) return t.skip('Requires SQLite backup support in Node or Electron');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gladius-archive-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'arena.sqlite');
  const db = new sqlite.DatabaseSync(file);
  const duelId = randomUUID();
  const ffaId = randomUUID();
  const start = '2026-12-11T00:00:00Z';
  const date = '2026-12-10T23:59:50Z';
  const fighters = [
    { name: 'Ada', id: 1, mainWeapon: 'Sword', offhandItem: 'Shield' },
    { name: 'Lin', id: 2, mainWeapon: 'Spear', offhandItem: 'Shield' }
  ];
  const duel = [{ state: { status: 'Finished', fighter1: fighters[0], fighter2: fighters[1], winner: 'Fighter1' } }];
  const ffa = [{ state: { status: 'Finished', fighters: [...fighters, { name: 'Noa', id: 3 }, { name: 'Bo', id: 4 }],
    winnerId: 2, placements: [{ fighterId: 1, place: 2 }] } }];
  try {
    db.exec(`
      create table matches(id text primary key, started, p1, p2, winner, replay);
      create table matches_ffa(id text primary key, started, fighters, winner, replay);
      create table leaderboard_history(day text primary key, fighters);
      create table leaderboard_ladders(ladder, day, fighters);
      create table models(id, report);
    `);
    db.prepare('insert into matches values(?,?,?,?,?,?)')
      .run(duelId, date, 'Ada', 'Lin', 'Fighter1', gzipSync(JSON.stringify(duel)));
    db.prepare('insert into matches_ffa values(?,?,?,?,?)')
      .run(ffaId, start, '["Ada","Lin","Noa","Bo"]', 'Lin', gzipSync(JSON.stringify(ffa)));
    db.prepare('insert into leaderboard_history values(?,?)').run('2026-12-10', '[{"name":"Ada","score":19}]');
    db.prepare('insert into leaderboard_ladders values(?,?,?)').run('4ffa', '2026-12-11', '[{"name":"Lin","score":34}]');
    db.prepare('insert into models values(?,?)').run(1, '{"kind":"contextual","created":"2026-12-11"}');
  } finally {
    db.close();
  }

  const archive = new Archive(root);
  try {
    assert.deepEqual(await archive.import(file), { matches: 2, rankings: 2, reports: 1 });
    const before = saveSeason([], { name: 'First', start: '2026-11-28' });
    const seasons = saveSeason(before, { name: 'Second', start: '2026-12-11' });
    const data = {
      seasons, accounts: [{ id: 'ada', name: 'ada' }],
      history: [{ id: duelId, accountId: 'ada', account: 'ada', players: ['Ada', 'Lin'],
        mode: 'duel', winner: 'Ada', ended: '2026-12-11T00:03:00Z' }]
    };
    const first = history(archive, data, { season: before[0].id });
    assert.deepEqual(first.map(match => [match.id, match.mode]), [[duelId, 'duel']]);
    const second = history(archive, data, { season: seasons[1].id });
    assert.equal(second[0].id, ffaId);
    assert.equal(archivedResult(archive, second[0]).placement, 2);
    assert.deepEqual(archive.replay(duelId), duel);
    assert.equal(pageOf(history(archive, data), 500).total, 2);
    const overall = stats(archive, data);
    assert.deepEqual([overall.total, overall.wins, overall.losses], [2, 1, 1]);
    assert.equal(overall.matchups[0].wins, 1);
    assert.equal(overall.days[1].winRate, 50);
    assert.equal(archive.ranking('ranked', '2026-12-10')[0].score, 19);
    assert.equal(archive.ranking('4ffa', '2026-12-11')[0].score, 34);
    assert.equal(archive.reports[0].details.kind, 'contextual');
    const bad = path.join(root, 'invalid.sqlite');
    new sqlite.DatabaseSync(bad).close();
    await assert.rejects(archive.import(bad), /базу arena/);
    assert.equal(archive.summary().matches, 2);
    const damaged = new sqlite.DatabaseSync(file);
    try {
      damaged.prepare('update matches_ffa set replay=? where id=?').run(Buffer.from('not gzip'), ffaId);
    } finally {
      damaged.close();
    }
    assert.deepEqual(await archive.import(file), { matches: 2, rankings: 2, reports: 1 });
    assert.equal(archive.replay(ffaId, '4ffa'), null);
    assert.equal(stats(archive, data).losses, 1);
  } finally {
    archive.db?.close();
  }
});
