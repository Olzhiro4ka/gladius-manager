const { randomUUID } = require('node:crypto');
const { playerRating, matchElo } = require('./rating.cjs');
const { setTimeout: sleep } = require('node:timers/promises');
const { ProcessBot } = require('./bots.cjs');
const { HttpError, UUID, fighters, matchPath, udp } = require('./knights.cjs');

const MODES = ['ranked', '4ffa', 'duel'];
const failureTitles = {
  starting: 'Не удалось запустить бота',
  queue: 'Не удалось подключиться к матчу',
  playing: 'Ошибка во время матча'
};

function names(match) {
  return match.fighters?.map(fighter => fighter.name) ||
    [match.challenger1, match.challenger2].filter(Boolean);
}

function sameName(a, b) {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
}

function modeOf(match) {
  return match.fighters?.length > 2 ? '4ffa' : match.isUnranked ? 'duel' : 'ranked';
}

function summary(match) {
  return { id: match.id, players: names(match), mode: modeOf(match),
    started: match.startedAt, status: match.status };
}

function matchResult(state, account) {
  const roster = fighters(state);
  const own = roster.find(fighter => sameName(fighter.name, account));
  const winnerById = state.winnerId == null ? null : roster.find(fighter =>
    String(fighter.id) === String(state.winnerId) || sameName(fighter.name, String(state.winnerId)));
  const winnerSlot = { Fighter1: state.fighter1, Fighter2: state.fighter2 }[state.winner];
  const winner = (winnerById || (roster.length <= 2 && winnerSlot))?.name ?? null;
  const placement = state.placements?.find(item =>
    own && String(item.fighterId) === String(own.id))?.place;
  return { players: roster.map(fighter => fighter.name), winner, placement,
    draw: winner === null && (state.winner === 'Draw' || state.winner === 'None' || state.winner === null) };
}

function statusCode(error, ...codes) {
  return error instanceof HttpError && codes.includes(error.status);
}

function transient(error) {
  return !(error instanceof HttpError) || statusCode(error, 408, 429, 500, 502, 503, 504);
}

async function duel(api, token, duelId, signal, report) {
  let id = duelId;
  if (id) {
    await api.request(`duel/${id}/join`, { body: {}, token, signal });
  } else {
    ({ id } = await api.request('duel', { body: {}, token, signal }));
  }
  if (!UUID.test(id)) throw new Error('Сервер вернул неверный ID дуэли.');
  report({ duelId: id });
  while (!signal.aborted) {
    try {
      const match = await api.request(`duel/${id}/wait`, { body: {}, token, signal });
      if (UUID.test(match?.matchId)) return match.matchId;
    } catch (error) {
      if (!transient(error)) throw error;
    }
    await sleep(350, null, { signal });
  }
  signal.throwIfAborted();
}

async function publicMatch(api, name, token, mode, previous, parentSignal) {
  const local = new AbortController();
  const signal = AbortSignal.any([parentSignal, local.signal]);
  const roster = mode === '4ffa' ? '?roster=1' : '';
  const usable = match => match?.id !== previous && UUID.test(match?.id) &&
    match.status === 'InProgress' && modeOf(match) === mode &&
    names(match).some(player => sameName(player, name));

  async function fromJoin() {
    const body = { isReady: true, ...(roster ? { mode } : {}) };
    while (!signal.aborted) {
      try {
        const joined = await api.request('lobby', { body, token, signal, timeout: 70000 });
        if (UUID.test(joined?.matchId) && joined.matchId !== previous) return joined.matchId;
        if (joined?.success === false) throw new HttpError(422, 'lobby');
      } catch (error) {
        if (!statusCode(error, 409) && !transient(error)) throw error;
      }
      await sleep(500, null, { signal });
    }
    signal.throwIfAborted();
  }

  async function fromStatus() {
    while (!signal.aborted) {
      try {
        const status = await api.request('lobby/status', { signal, timeout: 4000 });
        const candidate = status?.players?.find(player => sameName(player.name, name))?.matchId;
        if (UUID.test(candidate) && candidate !== previous) {
          const match = await api.request(matchPath(candidate, '', mode), { signal, timeout: 3500 });
          if (usable(match)) return candidate;
        }
      } catch (error) {
        if (!transient(error) && !statusCode(error, 404)) throw error;
      }
      await sleep(750, null, { signal });
    }
    signal.throwIfAborted();
  }

  async function fromStream() {
    const path = `match/stream${roster}`;
    while (!signal.aborted) {
      try {
        for await (const match of api.events(path, signal)) {
          if (usable(match)) return match.id;
        }
      } catch (error) {
        if (!transient(error)) throw error;
      }
      await sleep(500, null, { signal });
    }
    signal.throwIfAborted();
  }

  // Optional discovery channels must not hide a definitive error from joining the lobby.
  const optional = async probe => {
    try {
      return await probe();
    } catch {
      return sleep(2 ** 31 - 1, null, { signal });
    }
  };
  try {
    return await Promise.race([fromJoin(), optional(fromStatus), optional(fromStream)]);
  } finally {
    local.abort();
  }
}

async function play(api, id, job, actor, connection, quit, report) {
  const controller = new AbortController();
  const signal = AbortSignal.any([quit, controller.signal]);
  const path = suffix => matchPath(id, suffix, job.mode);
  let latest = -1;
  let changed = Date.now();
  let sent = 0;
  let executed = false;
  let botError;
  let loadouts;
  let finish;
  let fail;
  const result = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const abort = () => fail(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  function frame(state, events = []) {
    if (signal.aborted || !state) return;
    loadouts ||= fighters(state).map(({ name, mainWeapon, offhandItem }) => ({ name, mainWeapon, offhandItem }));
    if (events.some(event => event.eventType === 'ActionPopped' &&
        sameName(event.subjectId, job.account) && /\b(Move|TurnLeft|TurnRight|HitMain|HitOffhand|HitOff)$/.test(event.description))) {
      executed = true;
    }
    if (state.status === 'Finished') {
      report({ frame: { state, events } });
      finish({ state, sent, executed, botError, loadouts });
      controller.abort();
      return;
    }
    if (!Number.isInteger(state.turnNumber) || state.turnNumber <= latest) return;
    latest = state.turnNumber;
    changed = Date.now();
    report({ turn: latest, frame: { state, events } });
    const me = fighters(state).find(fighter => sameName(fighter.name, job.account));
    if (!me || me.hitPoints <= 0) return;
    const turn = latest;
    Promise.resolve().then(() => actor.action({
      self: me.name, matchId: id, mode: job.mode, state, events
    })).then(async action => {
      if (signal.aborted || turn !== latest || action === 'Wait') return;
      await connection.send(action);
      sent++;
    }).catch(error => {
      if (signal.aborted) return;
      botError ??= error.message;
      report({ note: `Ход ${turn}: ${error.message}` });
    });
  }

  async function stream() {
    while (!signal.aborted) {
      try {
        for await (const message of api.events(path('/stream'), signal)) {
          frame(message.state, message.events);
        }
      } catch (error) {
        if (!transient(error) && !statusCode(error, 404)) throw error;
      }
      await sleep(250, null, { signal });
    }
  }

  async function poll() {
    while (!signal.aborted) {
      if (Date.now() - changed >= 60000) throw new Error('Сервер не присылал новые ходы 60 секунд.');
      if (Date.now() - changed > 850 || latest < 0) {
        try {
          frame(await api.request(path('/state'), { signal, timeout: 3500 }));
        } catch (error) {
          if (!transient(error) && !statusCode(error, 404)) throw error;
        }
      }
      await sleep(500, null, { signal });
    }
  }

  stream().catch(fail);
  poll().catch(fail);
  try {
    return await result;
  } finally {
    controller.abort();
  }
}

class MatchManager {
  constructor(api, save, changed, dependencies = {}) {
    this.api = api;
    this.save = save;
    this.changed = changed;
    this.createBot = dependencies.createBot || (config => new ProcessBot(config));
    this.udp = dependencies.udp || udp;
    this.jobs = new Map();
    this.quit = new AbortController();
  }

  list() {
    return [...this.jobs.values()].map(({ view }) => view);
  }

  busy(accountId) {
    return this.jobs.get(accountId)?.active === true;
  }

  start(account, bot, config) {
    this.quit.signal.throwIfAborted();
    if (this.busy(account.id)) throw new Error('Для этого аккаунта уже запущена игра.');
    const { mode, games, duelId } = config;
    if (!MODES.includes(mode) || (games !== Infinity && (!Number.isInteger(games) || games < 1 || games > 100)) ||
        (duelId && (mode !== 'duel' || !UUID.test(duelId) || games !== 1))) {
      throw new Error('Проверьте режим, число игр (1–100 или ∞) и ID дуэли.');
    }
    const job = {
      active: true, stop: new AbortController(),
      view: { id: randomUUID(), accountId: account.id, account: account.name, bot: bot.name, botId: bot.id,
        mode, games, completed: 0, stage: 'starting', duelId: duelId || '', matchId: '', turn: 0 }
    };
    this.jobs.set(account.id, job);
    job.task = this.run(job, account, bot, duelId);
    this.changed();
  }

  stop(accountId) {
    const job = this.jobs.get(accountId);
    if (!job?.active) return;
    job.view.stopping = true;
    job.stop.abort();
    this.changed();
  }

  async shutdown() {
    this.quit.abort();
    await Promise.all([...this.jobs.values()].map(job => job.task));
  }

  async run(job, account, bot, duelId) {
    const { view } = job;
    const quit = this.quit.signal;
    const waiting = AbortSignal.any([job.stop.signal, quit]);
    const report = patch => {
      Object.assign(view, patch);
      this.changed();
    };
    let actor;
    let previous;
    try {
      actor = this.createBot(bot);
      await actor.ready?.();
      while (view.completed < view.games && !waiting.aborted) {
        report({ stage: 'queue', matchId: '', duelId: duelId || '', note: '', frame: null });
        const before = await playerRating(this.api, account.name, view.mode, waiting).catch(() => null);
        const session = await this.api.login(account, waiting);
        waiting.throwIfAborted();
        const connection = this.udp(session, account.name);
        let id;
        try {
          id = view.mode === 'duel' ?
            await duel(this.api, session.token, duelId, waiting, report) :
            await publicMatch(this.api, account.name, session.token, view.mode, previous, waiting);
          previous = id;
          report({ stage: 'playing', matchId: id, turn: 0 });
          const metadata = this.api.request(matchPath(id, '', view.mode), {
            signal: quit, timeout: 3500
          }).catch(() => null);
          const outcome = await play(this.api, id, view, actor, connection, quit, report);
          const ended = new Date().toISOString();
          const started = (await metadata)?.startedAt;
          const { state, sent, executed, botError, loadouts } = outcome;
          const match = { id, accountId: account.id, account: account.name, bot: bot.name, botId: bot.id,
            mode: view.mode, started, loadouts, ...matchResult(state, account.name), ended };
          this.save(match);
          const elo = await matchElo(this.api, account.name, view.mode, id, before, quit).catch(() => null);
          if (elo) this.save({ ...match, elo });
          report({ completed: view.completed + 1 });
          if (botError) throw new Error(`Матч сохранён. Бот сообщил об ошибке: ${botError}`);
          if (sent && !executed) {
            let history;
            try {
              history = await this.api.request(matchPath(id, '/history', view.mode), {
                signal: quit, timeout: 5000
              });
            } catch {
              report({ note: 'Сервер пока не отдал повтор для проверки UDP.' });
            }
            if (Array.isArray(history) && history.at(-1)?.state?.status === 'Finished' &&
                !history.some(item => item.events?.some(event => event.eventType === 'ActionPopped' &&
                  sameName(event.subjectId, account.name) && /\b(Move|TurnLeft|TurnRight|HitMain|HitOffhand|HitOff)$/.test(event.description)))) {
              throw new Error('Матч сохранён. Сервер не подтвердил ни одной UDP-команды.');
            }
          }
        } finally {
          connection.close();
          if (!id && view.mode !== 'duel') {
            try {
              const left = await this.api.request('lobby', { token: session.token, timeout: 3500,
                body: { isReady: false, ...(view.mode === '4ffa' ? { mode: view.mode } : {}) } });
              if (left?.success === false) throw new Error('Knights Fight отклонил запрос.');
            } catch (error) {
              if (view.stopping && !quit.aborted) {
                report({ error: 'Сервер не подтвердил снятие с очереди', note: error.message });
              }
            }
          }
        }
      }
      report({ stage: waiting.aborted ? 'stopped' : 'done' });
    } catch (error) {
      if (quit.aborted || (waiting.aborted && view.stage !== 'playing')) {
        report({ stage: 'stopped' });
      } else {
        report({ stage: 'error', error: failureTitles[view.stage], note: error.message });
      }
    } finally {
      actor?.close();
      job.active = false;
      this.changed();
    }
  }
}

module.exports = { MatchManager, MODES, matchResult, summary };
