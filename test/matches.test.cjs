const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { test } = require('node:test');
const { ProcessBot } = require('../app/bots.cjs');
const { HttpError } = require('../app/knights.cjs');
const { MatchManager, matchResult } = require('../app/matches.cjs');

function fighter(name, id) {
  return { name, id, hitPoints: 10, position: { x: 0, y: 0 }, direction: 'East' };
}

test('the JavaScript bot example handshakes and returns correlated commands', async t => {
  const bot = new ProcessBot({
    type: 'script', path: path.resolve(__dirname, '../examples/bot.cjs'), args: []
  });
  t.after(() => bot.close());
  await bot.ready();
  const state = { fighter1: fighter('A', 1), fighter2: fighter('B', 2), turnNumber: 1 };
  assert.equal(await bot.action({ self: 'A', state }), 'TurnRight');
  assert.equal(await bot.action({ self: 'B', state: { ...state, turnNumber: 2 } }), 'Move');
});

test('a process bot reports a structured error and can answer later turns', async t => {
  const bot = new ProcessBot({
    type: 'program', path: process.execPath,
    args: ['-e', `
      const { createInterface } = require('node:readline');
      createInterface({ input: process.stdin }).on('line', line => {
        const { id, type, self } = JSON.parse(line);
        const reply = type === 'hello' ? { type: 'ready' } :
          self === 'A' ? { type: 'error', message: 'Strategy unavailable' } : { action: 'Wait' };
        console.log(JSON.stringify({ id, ...reply }));
      });
    `]
  });
  t.after(() => bot.close());
  await bot.ready();
  await assert.rejects(bot.action({ self: 'A' }), { message: 'Strategy unavailable' });
  assert.equal(await bot.action({ self: 'B' }), 'Wait');
});

test('two accounts run in parallel, support 4FFA and persist only completed matches', { timeout: 7000 }, async t => {
  const saved = [];
  const played = [];
  const queued = new Map();
  const states = new Map();
  const api = {
    login: async account => ({ token: account.name }),
    async request(path, { body, token, signal }) {
      if (path === 'lobby/status') return { players: [] };
      if (path.includes('/state')) return states.get(path.split('/')[1]);
      if (path === 'lobby' && body.isReady) {
        const matchId = randomUUID();
        queued.set(token, body.mode || 'ranked');
        await sleep(20, null, { signal });
        assert.equal(queued.size, 2);
        const first = fighter(token, 1);
        const second = fighter('Opponent', 2);
        const roster = body.mode === '4ffa' ? { fighters: [
          first, second, fighter('Third', 3), fighter('Fourth', 4)
        ] } : { fighter1: first, fighter2: second };
        states.set(matchId, { ...roster, turnNumber: 0, status: 'InProgress' });
        return { success: true, matchId };
      }
      throw new Error(`Unexpected ${path}`);
    },
    async *events(path, signal) {
      if (path.startsWith('match/stream')) return sleep(3000, null, { signal });
      const state = states.get(path.split('/')[1]);
      yield { state };
      await sleep(35, null, { signal });
      const own = state.fighter1 || state.fighters[0];
      yield { state: { ...state, status: 'Finished', winnerId: 1 },
        events: [{ eventType: 'ActionPopped', subjectId: own.name, description: 'Move' }] };
    }
  };
  let resolve;
  const complete = new Promise(done => { resolve = done; });
  const manager = new MatchManager(api, match => saved.push(match), () => {
    if (manager.list().length === 2 && manager.list().every(job => job.stage === 'done')) resolve();
  }, {
    createBot: () => ({ action: () => 'Move', close() {} }),
    udp: (_, name) => ({ send: async command => played.push([name, command]), close() {} })
  });
  t.after(() => manager.shutdown());
  const bot = { id: 'my-bot', name: 'Shared code' };
  const first = { id: 'a', name: 'Alpha' };
  manager.start(first, bot, { mode: 'ranked', games: 2 });
  assert.throws(() => manager.start(first, bot, { mode: 'ranked', games: 1 }), /уже запущена/);
  manager.start({ id: 'b', name: 'Beta' }, bot, { mode: '4ffa', games: 1 });
  await complete;
  assert.equal(saved.length, 3);
  assert.equal(saved.find(match => match.account === 'Beta').players.length, 4);
  assert.deepEqual(saved.filter(match => match.account === 'Alpha').map(match => match.winner), ['Alpha', 'Alpha']);
  assert.deepEqual(played.sort(), [['Alpha', 'Move'], ['Alpha', 'Move'], ['Beta', 'Move']]);
});

test('stopping a queued 4FFA run cancels the lobby request', { timeout: 3000 }, async t => {
  let began;
  const joined = new Promise(resolve => { began = resolve; });
  let answer;
  const stopped = new Promise(resolve => { answer = resolve; });
  const requests = [];
  const api = {
    login: async () => ({ token: 'token' }),
    async request(path, { body, signal }) {
      if (path.startsWith('leaderboard?')) return [];
      if (path === 'lobby/status') return { players: [] };
      requests.push(body);
      if (body.isReady) {
        began();
        await sleep(60000, null, { signal });
      }
      return { success: true };
    },
    async *events(_path, signal) { await sleep(60000, null, { signal }); }
  };
  const manager = new MatchManager(api, () => assert.fail('No match played'), () => {
    if (manager.list().some(job => job.stage === 'stopped')) answer();
  }, {
    createBot: () => ({ close() {} }),
    udp: () => ({ close() {} })
  });
  t.after(() => manager.shutdown());
  manager.start({ id: 'a', name: 'A' }, { name: 'Bot' }, { mode: '4ffa', games: 1 });
  await joined;
  manager.stop('a');
  await stopped;
  assert.deepEqual(requests, [{ isReady: true, mode: '4ffa' }, { isReady: false, mode: '4ffa' }]);
  assert.equal(manager.list()[0].error, undefined);
});

test('a refused duel invitation reports a connection error', { timeout: 3000 }, async t => {
  const duelId = randomUUID();
  const joinPath = `duel/${duelId}/join`;
  const api = {
    login: async () => ({ token: 'token' }),
    async request(path) {
      assert.equal(path, joinPath);
      throw new HttpError(404, path);
    }
  };
  const { promise: failed, resolve } = Promise.withResolvers();
  const manager = new MatchManager(api, () => assert.fail('No match played'), () => {
    const [job] = manager.list();
    if (job.stage === 'error') resolve(job);
  }, {
    createBot: () => ({ close() {} }),
    udp: () => ({ close() {} })
  });
  t.after(() => manager.shutdown());
  manager.start({ id: 'a', name: 'A' }, { name: 'Bot' }, { mode: 'duel', games: 1, duelId });
  const job = await failed;
  assert.equal(job.error, 'Не удалось подключиться к матчу');
  assert.match(job.note, /HTTP 404/);
});

test('stopping a series reports a refused lobby cancellation', { timeout: 3000 }, async t => {
  const { promise: queued, resolve: joined } = Promise.withResolvers();
  const { promise: stopped, resolve } = Promise.withResolvers();
  const api = {
    login: async () => ({ token: 'token' }),
    async request(path, { body, signal }) {
      if (path === 'lobby/status') return { players: [] };
      if (body.isReady) {
        joined();
        await sleep(60000, null, { signal });
      }
      return { success: false };
    },
    async *events(_path, signal) { await sleep(60000, null, { signal }); }
  };
  const manager = new MatchManager(api, () => assert.fail('No match played'), () => {
    const [job] = manager.list();
    if (job.stage === 'stopped') resolve(job);
  }, {
    createBot: () => ({ close() {} }),
    udp: () => ({ close() {} })
  });
  t.after(() => manager.shutdown());
  manager.start({ id: 'a', name: 'A' }, { name: 'Bot' }, { mode: 'ranked', games: 3 });
  await queued;
  manager.stop('a');
  const job = await stopped;
  assert.equal(job.error, 'Сервер не подтвердил снятие с очереди');
  assert.match(job.note, /отклонил запрос/);
  assert.equal(job.completed, 0);
});

test('match results resolve winner slots, draws and 4FFA placements', () => {
  const fighter1 = fighter('Ada', 'Ada');
  const fighter2 = fighter('Lin', 'Lin');
  assert.equal(matchResult({ fighter1, fighter2, winner: 'Fighter2' }, 'Ada').winner, 'Lin');
  assert.equal(matchResult({ fighter1, fighter2, winner: 'Draw' }, 'Ada').draw, true);
  assert.deepEqual(matchResult({
    fighters: [fighter1, fighter2, fighter('Noa', 'Noa')],
    winner: 'Fighter2', winnerId: 'Noa', placements: [{ fighterId: 'Ada', place: 2 }]
  }, 'Ada'), { players: ['Ada', 'Lin', 'Noa'], winner: 'Noa', placement: 2, draw: false });
});

test('stopping an unlimited duel series finishes the current match without creating another', { timeout: 5000 }, async t => {
  const duelId = randomUUID();
  const matchId = randomUUID();
  const firstState = {
    fighter1: fighter('Host', 'Host'), fighter2: fighter('Guest', 'Guest'),
    turnNumber: 0, status: 'InProgress'
  };
  const requests = [];
  const saved = [];
  let finishMatch;
  const finish = new Promise(resolve => { finishMatch = resolve; });
  let showMatch;
  const playing = new Promise(resolve => { showMatch = resolve; });
  let stopSeries;
  const stopped = new Promise(resolve => { stopSeries = resolve; });
  const api = {
    login: async () => ({ token: 'host-token' }),
    async request(path, { token }) {
      requests.push(path);
      if (path === 'duel') {
        assert.equal(token, 'host-token');
        return { id: duelId };
      }
      if (path === `duel/${duelId}/wait`) return { matchId };
      if (path === `match/${matchId}`) return { startedAt: '2026-02-01T23:59:59Z' };
      if (path === `match/${matchId}/state`) return firstState;
      assert.fail(`Unexpected ${path}`);
    },
    async *events(_path, signal) {
      yield { state: firstState };
      await Promise.race([finish, sleep(60000, null, { signal, ref: false })]);
      yield { state: { ...firstState, status: 'Finished', winner: 'Fighter1' } };
    }
  };
  const manager = new MatchManager(api, match => saved.push(match), () => {
    const [job] = manager.list();
    if (job.stage === 'playing') showMatch();
    if (job.stage === 'stopped') stopSeries();
  }, {
    createBot: () => ({ action: () => 'Wait', close() {} }),
    udp: () => ({ close() {} })
  });
  t.after(() => manager.shutdown());
  const host = { id: 'host', name: 'Host' };
  const bot = { name: 'Bot' };
  assert.throws(() => manager.start(host, bot, { mode: 'duel', games: Infinity, duelId }), /число игр/);
  assert.throws(() => manager.start(host, bot, { mode: 'duel', games: 101 }), /число игр/);
  manager.start(host, bot, { mode: 'duel', games: Infinity });

  await playing;
  assert.equal(manager.list()[0].duelId, duelId);
  manager.stop('host');
  assert.equal(manager.list()[0].stage, 'playing');
  finishMatch();
  await stopped;

  assert.equal(manager.list()[0].completed, 1);
  assert.deepEqual(saved.map(({ id, winner }) => [id, winner]), [[matchId, 'Host']]);
  assert.equal(saved[0].started, '2026-02-01T23:59:59Z');
  assert.equal(requests.filter(path => path === 'duel').length, 1);
});
