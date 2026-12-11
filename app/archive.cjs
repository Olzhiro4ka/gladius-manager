const fs = require('node:fs/promises');
const { existsSync, renameSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { UUID, fighters } = require('./knights.cjs');
const { matchResult } = require('./matches.cjs');
const { timeOf } = require('./seasons.cjs');

const LEGACY_TABLES = {
  matches: 'id, started, p1, p2, winner, replay',
  matches_ffa: 'id, started, fighters, winner, replay',
  leaderboard_history: 'day, fighters',
  leaderboard_ladders: 'ladder, day, fighters',
  models: 'id, report',
  tactical_runs: 'id, report',
  search_runs: 'id, kind, created, report',
  search_model: 'report'
};

function decodeReplay(blob) {
  if (!blob) return null;
  try {
    const frames = JSON.parse(gunzipSync(blob).toString('utf8'));
    if (Array.isArray(frames) && frames.every(frame => frame?.state)) return frames;
    console.warn('Invalid Gladius replay: expected an array of frames.');
  } catch (error) {
    console.warn('Invalid Gladius replay:', error.code || error.name);
  }
  return null;
}

function matchFromRow(row, ffa) {
  const players = ffa ? JSON.parse(row.fighters) : [row.p1, row.p2];
  const winner = ffa ? row.winner :
    row.winner === 'Fighter1' ? row.p1 : row.winner === 'Fighter2' ? row.p2 : null;
  return {
    id: row.id, started: row.started, players, winner, draw: !ffa && row.winner === 'Draw',
    mode: ffa ? '4ffa' : '1x1', status: 'Finished'
  };
}

class Archive {
  constructor(root, file = path.join(root, 'gladius-archive.sqlite')) {
    this.file = file;
    try {
      this.reload();
    } catch (error) {
      this.db?.close();
      throw error;
    }
  }

  reload() {
    this.db?.close();
    this.db = undefined;
    this.matches = [];
    this.matchesById = new Map();
    this.rankings = [];
    this.reports = [];
    this.tables = new Set();
    this.details = new Map();
    if (!existsSync(this.file)) return;
    const { DatabaseSync } = require('node:sqlite');
    this.db = new DatabaseSync(this.file, { readOnly: true });

    this.tables = new Set(this.db.prepare("select name from sqlite_master where type='table'").all().map(row => row.name));
    const list = (table, sql) => this.tables.has(table) ? this.db.prepare(sql).all() : [];
    this.matches = [
      ...list('matches', 'select id, started, p1, p2, winner from matches').map(row => matchFromRow(row, false)),
      ...list('matches_ffa', 'select id, started, fighters, winner from matches_ffa').map(row => matchFromRow(row, true))
    ].filter(match => UUID.test(match.id)).sort((a, b) => timeOf(b.started) - timeOf(a.started));
    this.matchesById = new Map(this.matches.map(match => [match.id, match]));
    this.rankings = [
      ...list('leaderboard_history', "select 'ranked' as ladder, day from leaderboard_history"),
      ...list('leaderboard_ladders', "select ladder, day from leaderboard_ladders where ladder <> 'ranked'")
    ].sort((a, b) => b.day.localeCompare(a.day));
    this.reports = [
      ...list('models', "select 'forecast' as type, id, null as created, report from models"),
      ...list('tactical_runs', "select 'tactics' as type, id, null as created, report from tactical_runs"),
      ...list('search_runs', "select 'search' as type, id, kind, created, report from search_runs")
    ];
    if (!this.reports.some(row => row.type === 'search')) {
      this.reports.push(...list('search_model',
        "select 'search' as type, 1 as id, 'train' as kind, null as created, report from search_model"));
    }
    this.reports = this.reports.map(({ report, ...row }) => {
      const details = JSON.parse(report);
      return { ...row, created: row.created || details.created || null, details };
    }).sort((a, b) => (b.created || '').localeCompare(a.created || '') || b.id - a.id);
  }

  async import(file) {
    if (this.importing) throw new Error('Импорт уже идёт.');
    if (path.resolve(file) === path.resolve(this.file)) return this.summary();
    this.importing = true;
    const temp = `${this.file}.${randomUUID()}.tmp`;
    let source;
    try {
      const { DatabaseSync, backup } = require('node:sqlite');
      source = new DatabaseSync(file, { readOnly: true });
      const tables = new Set(source.prepare("select name from sqlite_master where type='table'").all().map(row => row.name));
      if (!tables.has('matches')) throw new Error('Выберите базу arena.sqlite из Gladius.');
      for (const [table, columns] of Object.entries(LEGACY_TABLES)) {
        if (tables.has(table)) source.prepare(`select ${columns} from ${table} limit 0`).all();
      }
      await fs.writeFile(temp, '', { mode: 0o600, flag: 'wx' });
      await backup(source, temp);
      const imported = new Archive(path.dirname(temp), temp);
      imported.db.close();
      this.db?.close();
      this.db = undefined;
      try {
        renameSync(temp, this.file);
      } finally {
        this.reload();
      }
      return this.summary();
    } finally {
      source?.close();
      this.importing = false;
      await fs.rm(temp, { force: true });
    }
  }

  summary() {
    return { matches: this.matches.length, rankings: this.rankings.length, reports: this.reports.length };
  }

  replay(id, mode) {
    const tables = mode === '4ffa' ? ['matches_ffa'] : ['matches', 'matches_ffa'];
    for (const table of tables) {
      if (!this.tables.has(table)) continue;
      const row = this.db.prepare(`select replay from ${table} where id=?`).get(id);
      if (row?.replay) return decodeReplay(row.replay);
    }
    return null;
  }

  matchDetails(match) {
    if (!this.details.has(match.id)) {
      const frames = this.replay(match.id, match.mode);
      const first = frames?.[0]?.state;
      const last = frames?.at(-1)?.state;
      const loadouts = first ? fighters(first).map(({ name, mainWeapon, offhandItem }) => ({
        name, mainWeapon, offhandItem
      })) : [];
      const results = last ? match.players.map(account => matchResult(last, account)) : [];
      this.details.set(match.id, { loadouts, results });
    }
    return this.details.get(match.id);
  }

  ranking(ladder, day) {
    const table = ladder === 'ranked' ? 'leaderboard_history' : 'leaderboard_ladders';
    if (!this.tables.has(table)) return [];
    const row = ladder === 'ranked'
      ? this.db.prepare('select fighters from leaderboard_history where day=?').get(day)
      : this.db.prepare('select fighters from leaderboard_ladders where ladder=? and day=?').get(ladder, day);
    return row ? JSON.parse(row.fighters) : [];
  }
}

module.exports = { Archive };
