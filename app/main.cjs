const { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Knights, SITE, UUID, keyPair, matchPath } = require('./knights.cjs');
const { MatchManager, MODES, summary } = require('./matches.cjs');
const { ProcessBot } = require('./bots.cjs');
const { Storage } = require('./storage.cjs');
const { playerRating } = require('./rating.cjs');
const { Updates } = require('./updates.cjs');
const { Archive } = require('./archive.cjs');
const { archivedResult, history, pageOf, stats } = require('./library.cjs');
const { loadNews, importSeasons } = require('./news.cjs');
const { dayOf, inSeason, saveSeason, seasonFor } = require('./seasons.cjs');

const EXAMPLE_FILE = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'),
  'examples', 'bot.cjs');
const PROJECT_ICON = path.join(__dirname, 'brand.png');
// The game API can stall when Node races IPv6 and IPv4 connections.
require('node:net').setDefaultAutoSelectFamily(false);
require('node:dns').setDefaultResultOrder('ipv4first');
const api = new Knights();
let storage;
let archive;
let archiveRevision = 0;
let historyRevision = 0;
let matches;
let updates;
let window;
let exiting = false;
let shuttingDown = false;
let accountWriting = false;

function model() {
  const { accounts, bots, preferredBotId, seasons = [] } = storage.data;
  return { accounts: accounts.map(({ id, name, pending }) => ({ id, name, pending })),
    bots, preferredBotId, jobs: matches.list(),
    seasons, activeSeason: seasonFor(seasons, new Date().toISOString()),
    historyRevision, archive: archive.summary(), archiveRevision,
    version: app.getVersion(), update: updates.state };
}

function changed() {
  if (window && !window.isDestroyed()) window.webContents.send('manager:changed');
}

function accountById(id) {
  const item = storage.data.accounts.find(account => account.id === id);
  if (!item) throw new Error('Аккаунт не найден.');
  return item;
}

function botById(id) {
  const bot = storage.data.bots.find(item => item.id === id);
  if (!bot) throw new Error('Бот не найден.');
  return bot;
}

function createWindow() {
  window = new BrowserWindow({
    width: 1340, height: 900, minWidth: 850, minHeight: 640,
    title: 'Gladius Manager', icon: PROJECT_ICON, backgroundColor: '#11161d',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(path.join(__dirname, 'index.html'));
}

function handle(name, handler) {
  ipcMain.handle(`manager:${name}`, async (event, arg) => {
    if (!window || event.sender !== window.webContents ||
        !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) {
      return { error: 'Действие доступно только в окне приложения.' };
    }
    try {
      return { value: await handler(arg) };
    } catch (error) {
      return { error: error.message };
    }
  });
}

function installHandlers() {
  handle('model', model);
  handle('bot-prefer', id => {
    botById(id);
    storage.update({ preferredBotId: id });
  });
  handle('news', async () => {
    const news = await loadNews();
    const previous = storage.data.seasons || [];
    const seasons = importSeasons(previous, news);
    if (previous !== seasons) {
      storage.update({ seasons });
      changed();
    }
    return news;
  });
  handle('season-save', season => {
    storage.update({ seasons: saveSeason(storage.data.seasons || [], season) });
    changed();
  });
  handle('archive-import', async () => {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Выбрать архив Gladius', properties: ['openFile'],
      filters: [{ name: 'База Gladius', extensions: ['sqlite', 'db'] }]
    });
    if (picked.canceled) return null;
    const summary = await archive.import(picked.filePaths[0]);
    archiveRevision++;
    changed();
    return summary;
  });
  handle('history-page', filters => historyPage(filters, filters.page));
  handle('history-recent', filters => historyPage(filters, 0, 5).matches);
  handle('archive-page', ({ season, query = '', page }) => {
    const wanted = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const filtered = archive.matches.filter(match =>
      inSeason(storage.data.seasons || [], season, match.started) &&
      [match.id, ...match.players].some(part => part.toLowerCase().includes(wanted)));
    return pageOf(filtered, page);
  });
  handle('history-stats', filters => stats(archive, storage.data, filters));
  handle('history-elo', filters => history(archive, storage.data, filters)
    .filter(match => match.elo).slice(0, 100).reverse());
  handle('archive-rankings', ({ season, ladder }) => archive.rankings
    .filter(row => row.ladder === ladder && inSeason(storage.data.seasons || [], season, row.day))
    .map(row => row.day));
  handle('archive-rating', ({ ladder, day }) => archive.ranking(ladder, day));
  handle('archive-reports', ({ season }) => archive.reports
    .filter(report => inSeason(storage.data.seasons || [], season, report.created)));
  handle('update-check', () => { void updates.check(); });
  handle('update-open', () => shell.openExternal(updates.releaseUrl()));
  handle('update-install', () => {
    if (updates.state.stage !== 'ready') return;
    if (accountWriting || matches.list().some(job => matches.busy(job.accountId))) {
      throw new Error('Завершите текущие запуски и подключение аккаунта перед выходом.');
    }
    app.quit();
  });
  handle('site', kind => shell.openExternal(kind === 'help' ? `${SITE}/build-a-bot` :
    kind === 'news' ? `${SITE}/news` : SITE));
  handle('copy-id', id => {
    if (!UUID.test(id)) throw new Error('Некорректный ID.');
    clipboard.writeText(id);
  });
  handle('account-file', async () => {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Импорт доступа к Knights Fight', properties: ['openFile'],
      filters: [{ name: 'Файл регистрации', extensions: ['json'] }]
    });
    if (picked.canceled) return null;
    const file = picked.filePaths[0];
    if (fs.statSync(file).size > 16384) throw new Error('Выберите небольшой JSON-файл с именем и секретом.');
    const { ChallengerName: name, Secret: secret } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof name !== 'string' || typeof secret !== 'string' || !name || !secret) {
      throw new Error('В файле нужны текстовые поля ChallengerName и Secret.');
    }
    return { name, secret };
  });
  handle('account-add', async ({ name, secret, register }) => {
    if (accountWriting) throw new Error('Подождите завершения текущего подключения.');
    if (typeof name !== 'string' || typeof secret !== 'string') throw new Error('Введите имя и секрет.');
    name = name.trim();
    if (!name || !secret || name.length > 50 || secret.length > 100) {
      throw new Error('Введите имя до 50 и секрет до 100 символов.');
    }
    accountWriting = true;
    try {
      const existing = storage.data.accounts.find(account => account.name.toLowerCase() === name.toLowerCase());
      if (existing && !existing.pending) throw new Error('Этот аккаунт уже подключён.');
      const access = { id: existing?.id || randomUUID(), name, secret, ...await keyPair() };
      const entry = { id: access.id, name, credentials: storage.protect(access) };
      if (register) {
        try {
          await api.register(access);
        } catch (error) {
          if (error.status === 409) throw new Error('Имя уже зарегистрировано. Выберите «Войти» для входа.');
          throw error;
        }
        storage.putAccount({ ...entry, pending: true });
        changed();
      }
      await api.login(access);
      storage.putAccount(entry);
      changed();
    } finally {
      accountWriting = false;
    }
  });
  handle('account-retry', async id => {
    if (accountWriting) throw new Error('Подождите завершения текущего подключения.');
    const account = accountById(id);
    accountWriting = true;
    try {
      await api.login(storage.credentials(account));
      storage.putAccount({ ...account, pending: false });
      changed();
    } finally {
      accountWriting = false;
    }
  });
  handle('choose-bot', async type => {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Выбрать файл бота', properties: ['openFile'],
      filters: type === 'script' ? [{ name: 'JavaScript', extensions: ['js', 'cjs', 'mjs'] }] :
        [{ name: 'Исполняемые файлы', extensions: ['*'] }]
    });
    return picked.filePaths[0] || '';
  });
  handle('bot-example', async () => {
    const picked = await dialog.showSaveDialog(window, {
      title: 'Сохранить пример бота', defaultPath: 'bot.cjs',
      filters: [{ name: 'JavaScript', extensions: ['cjs'] }]
    });
    if (picked.canceled) return '';
    await fs.promises.copyFile(EXAMPLE_FILE, picked.filePath);
    return picked.filePath;
  });
  handle('bot-add', async ({ name, type, path: file, args, id }) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 60 ||
        !['script', 'program'].includes(type) || typeof file !== 'string' || !path.isAbsolute(file) ||
        !Array.isArray(args) || args.length > 32 || args.some(arg => typeof arg !== 'string' || arg.length > 4000)) {
      throw new Error('Укажите имя, путь и аргументы в виде списка строк JSON.');
    }
    if (id && !storage.data.bots.some(bot => bot.id === id)) throw new Error('Бот не найден.');
    const bot = { id: id || randomUUID(), name: name.trim(), type, path: file, args };
    const actor = new ProcessBot(bot);
    try {
      await actor.ready();
    } finally {
      actor.close();
    }
    storage.update({ bots: [...storage.data.bots.filter(item => item.id !== bot.id), bot] });
    changed();
  });
  handle('bot-remove', id => {
    if (matches.list().some(job => job.botId === id && matches.busy(job.accountId))) {
      throw new Error('Остановите запуски этого бота перед удалением.');
    }
    storage.update({ bots: storage.data.bots.filter(bot => bot.id !== id) });
    changed();
  });
  handle('start', ({ accountId, botId, ...config }) => {
    const account = accountById(accountId);
    if (account.pending) throw new Error('Завершите подключение аккаунта.');
    matches.start(storage.credentials(account), botById(botId), config);
  });
  handle('stop', id => matches.stop(id));
  handle('catalog', async () => {
    const data = await api.request('match?roster=1');
    return data.filter(item => UUID.test(item.id)).map(item => ({ ...summary(item), day: dayOf(item.startedAt) }));
  });
  handle('replay', async ({ id, mode }) => {
    if (!UUID.test(id)) throw new Error('Введите ID матча в формате UUID.');
    id = id.toLowerCase();
    try {
      const archived = storage.replay(id);
      if (Array.isArray(archived) && archived.length && archived.every(frame => frame?.state)) return archived;
    } catch (error) {
      console.warn('Replay cache read failed:', error.code || error.name);
    }
    const imported = archive.replay(id, mode);
    if (imported?.length) return imported;
    const options = MODES.includes(mode) ? [mode] : ['4ffa', 'ranked'];
    let lastError;
    for (const candidate of options) {
      try {
        const payload = await api.request(matchPath(id, '/history', candidate));
        const frames = Array.isArray(payload) ? payload.filter(frame => frame?.state) : [];
        if (!frames.length) continue;
        if (frames.at(-1).state.status === 'Finished') {
          try {
            storage.replay(id, frames);
          } catch (error) {
            console.warn('Replay cache write failed:', error.code || error.name);
          }
        }
        return frames;
      } catch (error) {
        if (error.status !== 404) lastError = error;
      }
    }
    throw lastError || new Error('Для этого матча сервер пока не опубликовал повтор.');
  });
  handle('stats', async ({ accountId, ladder }) => {
    const { name } = accountById(accountId);
    if (!['ranked', 'duels', '4ffa'].includes(ladder)) throw new Error('Выберите режим.');
    const match = await playerRating(api, name, ladder);
    if (!match) return null;
    const ratingHistory = ladder === 'ranked' && Number.isSafeInteger(match.id) ?
      await api.request(`challenger/${match.id}/rating?Days=30`).catch(() => null) : null;
    return { rank: match.rank, score: match.score, rating: match.rating, wins: match.wins,
      losses: match.losses, draws: match.draws, games: match.games, winRate: match.winRate,
      change7Days: match.change7Days, days: ratingHistory?.days };
  });
}

function historyPage(filters, page, size) {
  const result = pageOf(history(archive, storage.data, filters), page, size);
  const resolved = result.matches.map(match => {
    if (!match.imported) return match;
    const outcome = archivedResult(archive, match);
    return { ...match, winner: outcome.winner || match.winner, draw: outcome.draw || match.draw,
      placement: outcome.placement };
  });
  return { ...result, matches: resolved };
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    storage = new Storage(app.getPath('userData'), safeStorage);
    archive = new Archive(app.getPath('userData'));
    matches = new MatchManager(api, match => {
      storage.appendMatch(match);
      historyRevision++;
    }, changed);
    const canInstall = app.isPackaged &&
      (process.platform === 'win32' || (process.platform === 'linux' && process.env.APPIMAGE));
    const native = canInstall ? require('electron-updater').autoUpdater : undefined;
    updates = new Updates({ version: app.getVersion(), platform: process.platform,
      arch: process.arch, native }, changed);
    installHandlers();
    if (app.dock) app.dock.setIcon(PROJECT_ICON);
    createWindow();
    updates.start();
  }).catch(error => {
    dialog.showErrorBox('Gladius Manager', error.message);
    app.quit();
  });

  app.on('before-quit', event => {
    if (exiting || !matches) return;
    event.preventDefault();
    if (shuttingDown) return;
    shuttingDown = true;
    updates?.stop();
    matches.shutdown().finally(() => {
      exiting = true;
      app.quit();
    });
  });
  app.on('window-all-closed', () => app.quit());
}
