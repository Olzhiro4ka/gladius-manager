const $ = id => document.getElementById(id);
const api = window.manager;
const modes = { ranked: 'Рейтинг 1×1', '4ffa': '4FFA', duel: 'Дуэль', '1x1': '1×1' };
const stages = { starting: 'Подготовка', queue: 'Ожидание соперников', playing: 'В матче',
  done: 'Завершено', stopped: 'Остановлено', error: 'Ошибка' };
const fighterColors = ['#eab66c', '#75c6ed', '#a8d7a1', '#e4a6cd'];
const date = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
const PAGE_SIZE = 20;
let data = { accounts: [], bots: [], seasons: [], jobs: [] };
let view = 'arena';
let catalog = null;
let loadingCatalog = false;
let catalogPage = 0;
let historyPage = 0;
let archivePage = 0;
let historyRequest = 0;
let recentRequest = 0;
let archiveRequest = 0;
let localStatsRequest = 0;
let ratingsRequest = 0;
let ratingRows = null;
let noticeTimer;
let refreshPending = false;
let refreshAgain = false;
let botEditing;
let replayRequest = 0;
let replayFrames = [];
let frameIndex = 0;
let playback;
let liveAccount;
let liveFrame;

function node(tag, name, className) {
  const element = document.createElement(tag);
  if (name != null) element.textContent = name;
  if (className) element.className = className;
  return element;
}

function button(name, handler) {
  const element = node('button', name);
  element.type = 'button';
  element.addEventListener('click', handler);
  return element;
}

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6500);
}

function notifyError(title, message) {
  const notice = node('div', null, 'notice error-notice');
  const copy = node('div');
  copy.append(node('strong', title), node('p', message));
  const close = button('×', () => notice.remove());
  close.className = 'close';
  close.setAttribute('aria-label', 'Закрыть уведомление');
  notice.append(copy, close);
  $('error-notices').append(notice);
}

function showError(id, message) {
  $(id).textContent = message || '';
  $(id).hidden = !message;
}

async function action(callback, errorTitle) {
  try {
    await callback();
  } catch (error) {
    if (errorTitle) notifyError(errorTitle, error.message);
    else notify(error.message);
  }
}

function optionList(id, entries, blank) {
  const select = $(id);
  const old = select.value;
  const options = entries.map(({ id, name }) => new Option(name, id));
  if (blank) options.unshift(new Option(blank, ''));
  if (!options.length) options.push(new Option('Подключите аккаунт', ''));
  if (Array.from(select.options).some((option, index) =>
    option.value !== options[index]?.value || option.text !== options[index]?.text) ||
    select.options.length !== options.length) {
    select.replaceChildren(...options);
    if (options.some(option => option.value === old)) select.value = old;
  }
}

function empty(container, message) {
  container.replaceChildren(node('p', message, 'empty'));
}

function record(title, detail, actions = []) {
  const row = node('div', null, 'record');
  const copy = node('div', null, 'copy');
  copy.append(node('strong', title), node('small', detail));
  const buttons = node('div', null, 'actions');
  buttons.append(...actions);
  row.append(copy, buttons);
  return row;
}

function formattedDate(value) {
  return Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : '';
}

function selectedSeason() {
  return $('season-filter').value;
}

function visibleInSeason(day) {
  const selected = selectedSeason();
  if (!selected) return true;
  return (data.seasons.findLast(season => day >= season.start)?.id || 'unassigned') === selected;
}

function result(match) {
  if (match.winner) return match.winner.toLowerCase() === match.account.toLowerCase() ? 'Победа' : 'Поражение';
  return match.draw ? 'Ничья' : 'Результат не опубликован';
}

function signed(number) {
  return number > 0 ? '+' + number : String(number);
}

function historyRow(match) {
  return record(match.players.length ? match.players.join(' / ') : match.id,
    [result(match), match.placement && `место ${match.placement}`, modes[match.mode],
      match.imported ? 'Архив Gladius' : match.bot,
      match.elo && `Elo ${match.elo.before} → ${match.elo.after} (${signed(match.elo.delta)})`, formattedDate(match.started || match.ended)].filter(Boolean).join(' • '),
    [button('Повтор', () => openReplay(match.id, match.mode))]);
}

function paginate(id, total, page, change) {
  const count = Math.ceil(total / PAGE_SIZE);
  const wrap = $(id);
  wrap.hidden = count <= 1;
  const back = button('←', () => change(-1));
  back.disabled = page <= 0;
  back.setAttribute('aria-label', 'Предыдущая страница');
  const next = button('→', () => change(1));
  next.disabled = page >= count - 1;
  next.setAttribute('aria-label', 'Следующая страница');
  wrap.replaceChildren(back, node('span', `${page + 1} / ${count}`), next);
}

async function renderHistory() {
  const request = ++historyRequest;
  const list = $('history-list');
  try {
    const { matches, page, total } = await api['history-page']({
      season: selectedSeason(), page: historyPage, account: $('history-account').value,
      mode: $('history-mode').value, query: $('history-search').value
    });
    if (request !== historyRequest) return;
    historyPage = page;
    if (matches.length) list.replaceChildren(...matches.map(historyRow));
    else empty(list, 'Подходящих матчей пока нет.');
    paginate('history-pages', total, page, delta => {
      historyPage = page + delta;
      renderHistory();
    });
  } catch (error) {
    if (request === historyRequest) empty(list, error.message);
  }
}

async function renderRecent() {
  const request = ++recentRequest;
  const recent = $('recent');
  try {
    const matches = await api['history-recent']({ season: selectedSeason() });
    if (request !== recentRequest) return;
    if (matches.length) recent.replaceChildren(...matches.map(historyRow));
    else empty(recent, 'Завершённые игры будут доступны здесь.');
  } catch (error) {
    if (request === recentRequest) empty(recent, error.message);
  }
}

async function renderArchiveMatches() {
  const request = ++archiveRequest;
  const list = $('archive-matches');
  try {
    const { matches, page, total } = await api['archive-page']({
      season: selectedSeason(), page: archivePage, query: $('match-query').value
    });
    if (request !== archiveRequest) return;
    archivePage = page;
    $('archive-match-count').textContent = total.toLocaleString('ru');
    if (matches.length) list.replaceChildren(...matches.map(match => record(match.players.join(' / '),
      [modes[match.mode], formattedDate(match.started), match.winner && `Победитель: ${match.winner}`]
        .filter(Boolean).join(' • '), [button('Повтор', () => openReplay(match.id, match.mode))])));
    else empty(list, 'Подходящих матчей в архиве нет.');
    paginate('archive-pages', total, page, delta => {
      archivePage = page + delta;
      renderArchiveMatches();
    });
  } catch (error) {
    if (request === archiveRequest) empty(list, error.message);
  }
}

function renderCatalog() {
  const wrap = $('catalog');
  if (!catalog) return;
  const query = $('match-query').value.trim().toLowerCase();
  const filtered = catalog.filter(match => visibleInSeason(match.day) && [match.id, ...match.players]
    .some(part => part.toLowerCase().includes(query)));
  catalogPage = Math.min(catalogPage, Math.max(Math.ceil(filtered.length / PAGE_SIZE) - 1, 0));
  if (!filtered.length) empty(wrap, 'Совпадений нет. Повтор также можно открыть по ID.');
  else wrap.replaceChildren(...filtered.slice(catalogPage * PAGE_SIZE, (catalogPage + 1) * PAGE_SIZE).map(match =>
    record(match.players.join(' / ') || match.id, [
      modes[match.mode], formattedDate(match.started), match.status === 'Finished' ? '' : 'Ещё идёт'
    ].filter(Boolean).join(' • '), [button('Повтор', () => openReplay(match.id, match.mode))])));
  paginate('catalog-pages', filtered.length, catalogPage, delta => {
    catalogPage += delta;
    renderCatalog();
  });
}

async function loadCatalog() {
  if (loadingCatalog) return;
  loadingCatalog = true;
  $('refresh-catalog').disabled = true;
  if (!catalog) empty($('catalog'), 'Загружаем матчи…');
  try {
    catalog = (await api.catalog()).sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
    renderCatalog();
  } catch (error) {
    if (!catalog) empty($('catalog'), error.message);
    else notify(error.message);
  } finally {
    loadingCatalog = false;
    $('refresh-catalog').disabled = false;
  }
}

async function refreshNews() {
  const button = $('refresh-news');
  if (button.disabled) return;
  button.disabled = true;
  $('news-status').textContent = 'Загружаем объявления…';
  try {
    const items = await api.news();
    $('news-list').replaceChildren(...items.map(({ date, title, body }) => {
      const row = node('article');
      row.append(node('time', date), node('h2', title), node('p', body));
      return row;
    }));
    $('news-status').textContent = '';
  } catch {
    $('news-status').textContent = 'Не удалось обновить объявления и сезоны. Откройте новости на сайте или повторите попытку.';
  } finally {
    button.disabled = false;
  }
}

function syncFighter() {
  const select = $('launch-account');
  const name = select.value ? select.selectedOptions[0].text : '';
  select.disabled = !name;
  $('fighter-name').parentElement.hidden = !name;
  $('fighter-name').textContent = $('fighter-heading').textContent = name;
}

let fighterRequest = 0;
async function renderFighter() {
  const request = ++fighterRequest;
  const filters = { account: $('launch-account').value, season: selectedSeason() };
  const list = $('fighter-recent');
  $('fighter-metrics').replaceChildren();
  empty(list, 'Загружаем бои…');
  try {
    const [stats, matches] = await Promise.all([api['history-stats'](filters), api['history-recent'](filters)]);
    if (request !== fighterRequest) return;
    renderResults('fighter-metrics', stats);
    if (matches.length) list.replaceChildren(...matches.map(historyRow));
    else empty(list, 'У бойца пока нет боёв за этот период.');
  } catch (error) {
    if (request === fighterRequest) empty(list, error.message);
  }
}

let selectedBotId;

function showBotProfile(bot) {
  selectedBotId = bot.id;
  navigate('bot-profile');
}

function renderBotTabs() {
  const profiles = data.bots;
  $('bot-tabs').replaceChildren(...profiles.map(bot => {
    const item = button(bot.name, () => showBotProfile(bot));
    item.dataset.botTab = bot.id;
    return item;
  }));
  if (view === 'bot-profile' && !profiles.some(bot => bot.id === selectedBotId)) {
    navigate('bots');
  }
  updateBotTabs();
}

function updateBotTabs() {
  for (const item of $('bot-tabs').children) {
    if (view === 'bot-profile' && item.dataset.botTab === selectedBotId) {
      item.setAttribute('aria-current', 'page');
    } else item.removeAttribute('aria-current');
  }
}

let botHistoryRequest = 0;

async function renderBotProfile() {
  const bot = data.bots.find(item => item.id === selectedBotId);
  if (!bot) return;
  $('bot-profile-name').textContent = bot.name;
  const jobs = data.jobs.filter(job => job.botId === bot.id);
  $('bot-profile-jobs').replaceChildren(...(jobs.length ? jobs.map(job => record(job.account,
    [modes[job.mode], stages[job.stage], job.note].filter(Boolean).join(' · '))) : [node('p', 'Запусков пока нет.')]));
  const request = ++botHistoryRequest;
  try {
    const { matches } = await api['history-page']({ season: selectedSeason(), page: 0,
      botId: bot.id, botName: bot.name });
    if (request !== botHistoryRequest || selectedBotId !== bot.id) return;
    if (matches.length) $('bot-profile-history').replaceChildren(...matches.map(historyRow));
    else empty($('bot-profile-history'), 'Боёв пока нет.');
  } catch (error) {
    if (request === botHistoryRequest && selectedBotId === bot.id) empty($('bot-profile-history'), error.message);
  }
}

function renderProfiles() {
  const accounts = $('accounts');
  if (!data.accounts.length) empty(accounts, 'Подключённых аккаунтов пока нет.');
  else accounts.replaceChildren(...data.accounts.map(account =>
    record(account.name, account.pending ? 'Подтвердите вход' : 'Подключён', account.pending ? [
      button('Повторить вход', () => action(async () => {
        await api['account-retry'](account.id);
        notify('Аккаунт подключён.');
      }))
    ] : [])));
  $('bot-list').replaceChildren(...data.bots.map(bot => {
    return record(bot.name, bot.path, [
      button('Изменить', () => showBot(bot)),
      button('Удалить', () => {
        if (window.confirm(`Удалить профиль «${bot.name}»?`)) action(() => api['bot-remove'](bot.id));
      })
    ]);
  }));
  if (!data.bots.length) empty($('bot-list'), 'Подключите код бота для игры на арене.');
}

function renderJobs() {
  const active = job => ['starting', 'queue', 'playing'].includes(job.stage);
  $('running-count').textContent = `Активные · ${data.jobs.filter(active).length}`;
  if (!data.jobs.length) {
    empty($('jobs'), 'Здесь появятся очередь, текущий матч и прогресс серии.');
    return;
  }
  const lastFocus = document.activeElement?.dataset.jobAction;
  $('jobs').replaceChildren(...data.jobs.map(job => {
    const row = node('div', null, 'job');
    const copy = node('div', null, 'copy');
    const details = [modes[job.mode], stages[job.stage]];
    if (job.stage === 'playing') details.push(`ход ${job.turn}`);
    if (active(job) && job.stopping) details.push('остановка запрошена');
    copy.append(node('strong', `${job.account} / ${job.bot}`), node('small', details.join(' • ')));
    const controls = node('div', null, 'actions');
    function control(label, key, handler) {
      const item = button(label, handler);
      item.dataset.jobAction = `${job.accountId}-${key}`;
      controls.append(item);
    }
    if (job.duelId && job.stage === 'queue') control('Скопировать ID', 'duel', () => action(async () => {
      await api['copy-id'](job.duelId);
      notify(`ID дуэли скопирован: ${job.duelId}`);
    }));
    if (job.matchId) control(job.stage === 'playing' ? 'Смотреть' : 'Повтор', 'watch',
      () => job.stage === 'playing' ? openLive(job) : openReplay(job.matchId, job.mode));
    if (active(job) && !job.stopping) control('Стоп', 'stop', () => action(() => api.stop(job.accountId),
      job.games > 1 ? 'Не удалось остановить серию' : 'Не удалось остановить запуск'));
    row.append(copy, controls, node('small', `${job.completed} / ${job.games === Infinity ? '∞' : job.games}`));
    if (job.games !== Infinity) {
      const progress = node('progress');
      progress.max = job.games;
      progress.value = job.completed;
      progress.setAttribute('aria-label', `Завершено ${job.completed} из ${job.games}`);
      row.append(progress);
    }
    const note = [job.error, job.note].filter(Boolean).join('. ');
    if (note) row.append(node('p', note, job.error ? 'job-note error' : 'job-note'));
    return row;
  }));
  if (lastFocus) [...$('jobs').querySelectorAll('button')].find(item =>
    item.dataset.jobAction === lastFocus)?.focus({ preventScroll: true });
}

function renderMetrics(id, entries) {
  $(id).replaceChildren(...entries.map(([label, number]) => {
    const metric = node('div', null, 'metric');
    metric.append(node('small', label), node('strong', number ?? '—'));
    return metric;
  }));
}

function statTable(id, headers, rows) {
  const container = $(id);
  if (!rows.length) return empty(container, 'Нет данных за выбранный период.');
  const table = node('table', null, 'stat-table');
  const head = table.createTHead().insertRow();
  for (const header of headers) {
    const cell = node('th', header);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const item = body.insertRow();
    for (const value of row) item.insertCell().textContent = value ?? '—';
  }
  container.replaceChildren(table);
}

function renderResults(id, { total, wins, losses, draws, unknown }) {
  const known = wins + losses + draws;
  const entries = [['Матчи', total], ['Победы', wins], ['Поражения', losses], ['Ничьи', draws],
    ['Доля побед', known ? `${Math.round(wins * 100 / known)}%` : null]];
  if (unknown) entries.push(['Без результата', unknown]);
  renderMetrics(id, entries);
}

async function localStats() {
  const request = ++localStatsRequest;
  empty($('local-stats'), 'Загрузка статистики…');
  for (const id of ['stats-days', 'stats-opponents', 'stats-loadouts']) $(id).replaceChildren();
  try {
    const results = await api['history-stats']({
      season: selectedSeason(), account: $('local-stats-account').value
    });
    if (request !== localStatsRequest) return;
    renderResults('local-stats', results);
    const { days, opponents, matchups } = results;
    const headers = ['Победы', 'Поражения', 'Ничьи', 'Без результата'];
    const counts = ({ name, wins, losses, draws, unknown }) => [name, wins, losses, draws, unknown];
    statTable('stats-days', ['Дата (UTC)', ...headers, 'Доля побед с начала периода'],
      days.map(row => [...counts(row), row.winRate == null ? null : `${row.winRate}%`]));
    statTable('stats-opponents', ['Соперник', ...headers], opponents.map(counts));
    statTable('stats-loadouts', ['Свой комплект / комплект соперника', ...headers], matchups.map(counts));
  } catch (error) {
    if (request === localStatsRequest) empty($('local-stats'), error.message);
  }
}

function renderRatingRows() {
  if (!ratingRows) return;
  const query = $('archive-rating-query').value.trim().toLowerCase();
  statTable('archive-rating', ['Место', 'Игрок', 'Очки', 'Победы', 'Поражения', 'Ничьи'],
    ratingRows.filter(row => row.name.toLowerCase().includes(query))
      .map(row => [row.rank, row.name, row.score, row.wins, row.losses, row.draws]));
}

async function loadArchiveRating(reloadDays = true) {
  const picker = $('archive-rating-day');
  if (!reloadDays && picker.disabled) return;
  const request = ++ratingsRequest;
  const ladder = $('archive-ladder').value;
  ratingRows = null;
  empty($('archive-rating'), 'Загрузка сохранённых рейтингов…');
  try {
    if (reloadDays) {
      picker.disabled = true;
      const days = await api['archive-rankings']({ ladder, season: selectedSeason() });
      if (request !== ratingsRequest) return;
      const current = picker.value;
      picker.replaceChildren(...days.map(day => new Option(day, day)));
      if (days.includes(current)) picker.value = current;
      picker.disabled = !days.length;
    }
    const rows = picker.value ? await api['archive-rating']({ ladder, day: picker.value }) : [];
    if (request !== ratingsRequest) return;
    ratingRows = rows;
    renderRatingRows();
  } catch (error) {
    if (request === ratingsRequest) {
      if (reloadDays) picker.replaceChildren();
      empty($('archive-rating'), error.message);
    }
  }
}

async function loadReports() {
  const season = selectedSeason();
  const reports = await api['archive-reports']({ season });
  if (season !== selectedSeason()) return;
  const container = $('archive-reports');
  if (!reports.length) return empty(container, 'Нет отчётов за выбранный период.');
  const labels = { forecast: 'Прогноз', tactics: 'Тактика', search: 'Поиск' };
  container.replaceChildren(...reports.map(report => {
    const item = node('details', null, 'stat-details');
    item.append(node('summary', [labels[report.type], `№${report.id}`, formattedDate(report.created)]
      .filter(Boolean).join(' · ')), node('pre', JSON.stringify(report.details, null, 2), 'report-details'));
    return item;
  }));
}

function refreshArchiveStats() {
  localStats();
  loadArchiveRating();
  action(loadReports);
}

function updateSeasonForm() {
  const season = data.seasons.find(item => item.id === $('season-edit').value);
  $('season-name').value = season?.name || '';
  $('season-start').value = season?.start || '';
}

function renderSeasons(preferActive) {
  const selected = selectedSeason();
  const filter = $('season-filter');
  const editor = $('season-edit');
  const edited = editor.value;
  const seasons = data.seasons;
  function option({ id, name, start }, symbol) {
    const item = new Option('', id);
    const crest = node('span', symbol, 'crest');
    crest.setAttribute('aria-hidden', 'true');
    if (start && id === data.activeSeason) crest.classList.add('current');
    item.append(crest, node('span', name));
    if (start) item.title = name + ' · ' + start;
    return item;
  }
  const options = seasons.map((season, index) => {
    const number = season.name.match(/(?:season|сезон)\s*#?(\d{1,2})(?!\d)/i)?.[1];
    return option(season, number || index + 1);
  });
  filter.replaceChildren(filter.firstElementChild, option({ name: 'Все сезоны', id: '' }, '◆'),
    ...options, option({ name: 'Без сезона', id: 'unassigned' }, '–'));
  filter.value = preferActive ?
    (data.activeSeason === 'unassigned' ? '' : data.activeSeason) : selected;
  editor.replaceChildren(editor.firstElementChild, option({ name: 'Добавить сезон', id: '' }, '+'),
    ...options.map(item => item.cloneNode(true)));
  if (seasons.some(season => season.id === edited)) editor.value = edited;
  updateSeasonForm();
}

function syncLaunchBots(preferredId) {
  const { bots } = data;
  $('launch-bot-field').hidden = !bots.length;
  $('launch-add-bot').hidden = bots.length > 0;
  $('start-button').disabled = !bots.length;
  optionList('launch-bot', bots, bots.length ? '' : 'Нет ботов');
  if (bots.some(bot => bot.id === preferredId)) $('launch-bot').value = preferredId;
}

function gameCount() {
  const unlimited = $('game-unlimited');
  if (unlimited.disabled) return 1;
  return unlimited.checked ? Infinity : Number($('game-count').value);
}

function syncLaunch() {
  const duel = document.querySelector('input[name="mode"]:checked').value === 'duel';
  $('duel-field').hidden = !duel;
  const joining = duel && Boolean($('duel-id').value.trim());
  const unlimited = $('game-unlimited');
  unlimited.disabled = joining;
  unlimited.parentElement.hidden = unlimited.disabled;
  $('game-count').disabled = joining || unlimited.checked;
  $('game-count').parentElement.hidden = $('game-count').disabled;
  $('start-button').textContent = joining ? 'Войти в дуэль' :
    gameCount() > 1 ? 'Начать серию' : duel ? 'Создать дуэль' : 'Начать игру';
}

function renderUpdate(update) {
  const { stage, version, progress } = update;
  const message = {
    idle: 'Можно проверить, вышла ли новая версия.',
    checking: 'Проверяем GitHub…',
    current: 'На GitHub нет релиза новее текущей версии.',
    downloading: `Скачиваем версию ${version}${progress == null ? '…' : ` · ${progress}%`}`,
    ready: `Версия ${version} скачана и установится после выхода из приложения.`,
    available: `Версия ${version} вышла. Скачайте DMG с GitHub и замените приложение.`,
    error: 'Не удалось получить обновление. Повторите проверку позже.',
    unavailable: 'Проверка доступна в установленных сборках и при запуске из AppImage.'
  }[stage];
  if ($('update-status').textContent !== message) $('update-status').textContent = message;
  $('update-check').hidden = ['ready', 'available', 'unavailable'].includes(stage);
  $('update-check').disabled = ['checking', 'downloading'].includes(stage);
  $('update-install').hidden = stage !== 'ready';
  $('update-open').hidden = stage !== 'available';
  $('update-shortcut').hidden = !['ready', 'available'].includes(stage);
}

async function refresh() {
  if (refreshPending) {
    refreshAgain = true;
    return;
  }
  refreshPending = true;
  try {
    const next = await api.model();
    const settingsChanged = JSON.stringify([data.accounts, data.bots]) !==
      JSON.stringify([next.accounts, next.bots]);
    const initial = !$('version').textContent;
    const seasonsChanged = next.activeSeason !== data.activeSeason || JSON.stringify(data.seasons) !== JSON.stringify(next.seasons);
    const preferActive = initial || (!data.seasons.length && !selectedSeason()) ||
      (data.activeSeason !== 'unassigned' && selectedSeason() === data.activeSeason);
    const archiveChanged = data.archiveRevision !== next.archiveRevision;
    const historyChanged = data.historyRevision !== next.historyRevision;
    const previousFailures = new Set(data.jobs.filter(job => job.error).map(job => job.id));
    for (const job of next.jobs) {
      if (job.error && !previousFailures.has(job.id)) notifyError(job.error, `${job.account} · ${job.note}`);
    }
    data = next;
    renderUpdate(data.update);
    if (initial || seasonsChanged) renderSeasons(preferActive);
    if (archiveChanged) {
      const { matches, rankings, reports } = data.archive;
      $('archive-summary').textContent = matches ?
        `Матчи: ${matches.toLocaleString('ru')} · Снимки рейтингов: ${rankings} · Отчёты: ${reports}` :
        'Архив пока не подключён.';
    }
    if (settingsChanged || initial) {
      const accounts = data.accounts.filter(account => !account.pending);
      $('arena-accounts').textContent = `Аккаунты · ${accounts.length}`;
      $('onboarding').hidden = accounts.length > 0;
      $('launch-form').hidden = accounts.length === 0;
      optionList('launch-account', accounts);
      syncFighter();
      syncLaunchBots(initial ? data.preferredBotId : undefined);
      syncLaunch();
      optionList('history-account', data.accounts, 'Все аккаунты');
      optionList('local-stats-account', data.accounts, 'Все аккаунты');
      renderProfiles();
      renderBotTabs();
      $('version').textContent = data.version;
    }
    if (initial || seasonsChanged || archiveChanged || historyChanged || settingsChanged) {
      renderRecent();
      if (view === 'fighter') renderFighter();
      if (view === 'history') renderHistory();
      if (view === 'matches') {
        renderCatalog();
        renderArchiveMatches();
        refreshArchiveStats();
      }
      if (view === 'stats' && (initial || settingsChanged)) loadServerRating();
    }
    if (view === 'arena') renderJobs();
    if (view === 'bot-profile') renderBotProfile();
    if (liveAccount) renderLive();
  } catch (error) {
    notify(error.message);
  } finally {
    refreshPending = false;
    if (refreshAgain) {
      refreshAgain = false;
      refresh();
    }
  }
}

function navigate(target) {
  view = target;
  for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== target;
  for (const item of document.querySelectorAll('nav [data-view]:not(#update-shortcut)')) {
    if (item.dataset.view === target) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  if (target === 'arena') renderJobs();
  if (target === 'history') renderHistory();
  if (target === 'matches') {
    if (catalog) renderCatalog();
    else loadCatalog();
    renderArchiveMatches();
    refreshArchiveStats();
  }
  updateBotTabs();
  if (target === 'stats') loadServerRating();
  if (target === 'bot-profile') renderBotProfile();
  if (target === 'fighter') renderFighter();
}

document.querySelectorAll('[data-view]').forEach(item =>
  item.addEventListener('click', () => navigate(item.dataset.view)));
document.querySelectorAll('[data-site]').forEach(item =>
  item.addEventListener('click', () => action(() => api.site(item.dataset.site))));
document.querySelectorAll('[data-close]').forEach(item =>
  item.addEventListener('click', () => item.closest('dialog').close()));

$('launch-account').addEventListener('change', () => {
  syncFighter();
  if (view === 'stats') loadServerRating();
  if (view === 'fighter') renderFighter();
});
$('fighter-history').addEventListener('click', () => {
  $('history-account').value = $('launch-account').value;
  $('history-mode').value = $('history-search').value = '';
  historyPage = 0;
  navigate('history');
});
$('refresh-news').addEventListener('click', refreshNews);
$('launch-form').addEventListener('input', syncLaunch);
$('launch-bot').addEventListener('change', () => action(() => api['bot-prefer']($('launch-bot').value)));
$('season-filter').addEventListener('change', () => {
  historyPage = 0;
  catalogPage = 0;
  archivePage = 0;
  renderRecent();
  if (view === 'fighter') renderFighter();
  if (view === 'history') renderHistory();
  if (view === 'matches') {
    renderCatalog();
    renderArchiveMatches();
    refreshArchiveStats();
  }
  if (view === 'bot-profile') renderBotProfile();
});
$('season-edit').addEventListener('change', updateSeasonForm);
$('season-form').addEventListener('submit', event => {
  event.preventDefault();
  action(async () => {
    await api['season-save']({ id: $('season-edit').value, name: $('season-name').value, start: $('season-start').value });
    notify('Сезон сохранён.');
  }, 'Не удалось сохранить сезон');
});
$('import-archive').addEventListener('click', event => action(async () => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    const imported = await api['archive-import']();
    if (imported) notify(`Импортировано матчей: ${imported.matches.toLocaleString('ru')}.`);
  } finally {
    control.disabled = false;
  }
}, 'Не удалось импортировать архив'));
$('bot-profile-arena').addEventListener('click', () => {
  navigate('arena');
  syncLaunchBots(selectedBotId);
  syncLaunch();
});

$('launch-form').addEventListener('submit', event => {
  event.preventDefault();
  const mode = document.querySelector('input[name="mode"]:checked').value;
  const duelId = mode === 'duel' ? $('duel-id').value.trim() : '';
  const botId = $('launch-bot').value;
  const games = gameCount();
  const errorTitle = duelId ? 'Не удалось войти в дуэль' :
    games > 1 ? 'Не удалось запустить серию' : 'Не удалось запустить игру';
  $('start-button').disabled = true;
  void action(async () => {
    try {
      await api.start({ accountId: $('launch-account').value, botId, games, mode, duelId });
    } finally {
      $('start-button').disabled = !data.bots.length;
    }
  }, errorTitle);
});

function setupMode() {
  const register = document.querySelector('input[name="account-mode"]:checked').value === 'register';
  $('account-help').textContent = register ?
    'Придумайте свободное имя и уникальный секрет. Аккаунт создаётся на сервере Knights Fight.' :
    'Введите имя и секрет, с которыми регистрировались в Knights Fight.';
  $('account-submit').textContent = register ? 'Создать аккаунт' : 'Подключить';
  $('import-account').hidden = register;
  return register;
}

document.querySelectorAll('[data-account]').forEach(button => button.addEventListener('click', () => {
  $('account-form').reset();
  document.querySelector(`input[name="account-mode"][value="${button.dataset.account}"]`).checked = true;
  setupMode();
  showError('account-error', '');
  $('account-dialog').showModal();
}));
document.querySelectorAll('input[name="account-mode"]').forEach(input =>
  input.addEventListener('change', setupMode));
$('account-dialog').addEventListener('close', () => { $('account-secret').value = ''; });
$('import-account').addEventListener('click', () => action(async () => {
  const access = await api['account-file']();
  if (access) {
    $('account-name').value = access.name;
    $('account-secret').value = access.secret;
  }
}));
$('account-form').addEventListener('submit', async event => {
  event.preventDefault();
  const register = setupMode();
  showError('account-error', '');
  $('account-submit').disabled = true;
  try {
    await api['account-add']({ name: $('account-name').value, secret: $('account-secret').value, register });
    $('account-dialog').close();
    notify('Аккаунт подключён.');
  } catch (error) {
    showError('account-error', error.message);
  } finally {
    $('account-submit').disabled = false;
  }
});

function showBot(bot) {
  botEditing = bot?.id;
  $('bot-form').reset();
  $('bot-name').value = bot?.name || '';
  $('bot-type').value = bot?.type || 'script';
  $('bot-path').value = bot?.path || '';
  $('bot-args').value = JSON.stringify(bot?.args || []);
  showError('bot-error', '');
  $('bot-dialog').showModal();
}

$('add-bot').addEventListener('click', () => showBot());
$('launch-add-bot').addEventListener('click', () => showBot());
$('choose-bot').addEventListener('click', () => action(async () => {
  const file = await api['choose-bot']($('bot-type').value);
  if (file) $('bot-path').value = file;
}));
$('save-example').addEventListener('click', () => action(async () => {
  const file = await api['bot-example']();
  if (file) {
    $('bot-type').value = 'script';
    $('bot-path').value = file;
    if (!$('bot-name').value) $('bot-name').value = 'Мой бот';
  }
}));
$('about-example').addEventListener('click', () => action(() => api['bot-example']()));
$('bot-form').addEventListener('submit', async event => {
  event.preventDefault();
  showError('bot-error', '');
  $('bot-submit').disabled = true;
  try {
    let args;
    try {
      args = JSON.parse($('bot-args').value || '[]');
    } catch {
      throw new Error('Аргументы должны быть списком строк JSON.');
    }
    await api['bot-add']({ id: botEditing, name: $('bot-name').value,
      type: $('bot-type').value, path: $('bot-path').value, args });
    $('bot-dialog').close();
    notify('Бот прошёл проверку и сохранён.');
  } catch (error) {
    showError('bot-error', error.message);
  } finally {
    $('bot-submit').disabled = false;
  }
});

for (const id of ['history-account', 'history-mode', 'history-search']) {
  $(id).addEventListener('input', () => { historyPage = 0; renderHistory(); });
}
$('refresh-catalog').addEventListener('click', loadCatalog);
$('match-query').addEventListener('input', () => {
  catalogPage = 0;
  archivePage = 0;
  renderCatalog();
  renderArchiveMatches();
});
$('match-search').addEventListener('submit', event => {
  event.preventDefault();
  openReplay($('match-query').value.trim());
});

function ratingPoints(days) {
  return (days || []).filter(day => Number.isFinite(day.rating) && Number.isFinite(Date.parse(day.date)))
    .map(day => ({ time: Date.parse(day.date), value: day.rating, label: `${day.date} · ${day.rating}` }))
    .sort((a, b) => a.time - b.time);
}

function drawTimeline(canvas, series, { low, high, height, decimals = 0 }) {
  const width = Math.max(300, canvas.clientWidth || 720);
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const chart = canvas.getContext('2d');
  chart.scale(scale, scale);
  const points = series.flatMap(row => row.points);
  if (!points.length) return;
  const times = points.map(point => point.time);
  const first = Math.min(...times);
  const last = Math.max(...times);
  const left = 5, right = width - 49, top = 7, bottom = height - 23;
  const x = time => first === last ? (left + right) / 2 : left + (time - first) / (last - first) * (right - left);
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  chart.font = '10px -apple-system, system-ui';
  chart.fillStyle = '#99abbc';
  chart.strokeStyle = '#263340';
  for (let index = 0; index <= 4; index++) {
    const value = low + (high - low) * index / 4;
    chart.beginPath();
    chart.moveTo(left, y(value));
    chart.lineTo(right, y(value));
    chart.stroke();
    chart.fillText(value.toFixed(decimals), right + 6, y(value) + 3);
  }
  const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });
  const labels = first === last ? [first] : Array.from({ length: 6 }, (_, index) => first + (last - first) * index / 5);
  for (const time of labels) {
    chart.beginPath();
    chart.moveTo(x(time), top);
    chart.lineTo(x(time), bottom);
    chart.stroke();
    chart.fillText(date.format(time), Math.min(right - 18, Math.max(left, x(time) - 13)), height - 5);
  }
  for (const row of series) {
    if (!row.points.length) continue;
    const trace = () => row.points.forEach(({ time, value }, index) => {
      if (index === 0) chart.moveTo(x(time), y(value));
      else chart.lineTo(x(time), y(value));
    });
    if (row.area) {
      const fill = chart.createLinearGradient(0, top, 0, bottom);
      fill.addColorStop(0, 'rgba(97,219,189,.27)');
      fill.addColorStop(1, 'rgba(97,219,189,.02)');
      chart.beginPath();
      trace();
      chart.lineTo(x(row.points.at(-1).time), bottom);
      chart.lineTo(x(row.points[0].time), bottom);
      chart.closePath();
      chart.fillStyle = fill;
      chart.fill();
    }
    chart.strokeStyle = row.color;
    chart.lineWidth = row.dashed ? 1 : 2;
    chart.setLineDash(row.dashed ? [4, 3] : []);
    chart.beginPath();
    trace();
    chart.stroke();
    chart.setLineDash([]);
    if (row.dots || row.points.length === 1) {
      chart.fillStyle = row.color;
      for (const point of row.points) {
        chart.beginPath();
        chart.arc(x(point.time), y(point.value), 2.5, 0, Math.PI * 2);
        chart.fill();
      }
    }
  }
}

function drawEloChart(figure, points) {
  figure.hidden = !points.length;
  if (!points.length) return;
  figure.querySelector('ul').replaceChildren(...points.map(point => node('li', point.label)));
  const values = points.map(point => point.value);
  const canvas = figure.querySelector('canvas');
  drawTimeline(canvas, [{ points, color: '#61dbbd', area: true }],
    { low: Math.min(...values) - 15, high: Math.max(...values) + 15, height: 146 });
}

let ratingRequest = 0;

async function loadServerRating() {
  const request = ++ratingRequest;
  $('server-elo').hidden = true;
  const accountId = $('launch-account').value;
  if (!accountId) {
    $('server-stats').replaceChildren(node('p', 'Подключите аккаунт Knights Fight.'));
    return;
  }
  $('server-stats').replaceChildren(node('p', 'Загружаем рейтинг…'));
  try {
    const rating = await api.stats({ accountId, ladder: $('stats-ladder').value });
    if (request !== ratingRequest) return;
    drawEloChart($('server-elo'), ratingPoints(rating?.days));
    if (!rating) $('server-stats').replaceChildren(node('p', 'Аккаунта пока нет в этом рейтинге.'));
    else renderMetrics('server-stats', [
      ['Место', rating.rank], ['Рейтинг', rating.rating],
      ['За 7 дней', Number.isFinite(rating.change7Days) ? signed(rating.change7Days) : null], ['Очки', rating.score],
      ['Игры', rating.games], ['Победы', rating.wins], ['Поражения', rating.losses],
      ['Ничьи', rating.draws], ['Доля побед', Number.isFinite(rating.winRate) ? `${Math.round(rating.winRate)}%` : null]
    ].filter(([label, value]) => label === 'Место' || value != null));
  } catch (error) {
    if (request === ratingRequest) $('server-stats').replaceChildren(node('p', error.message));
  }
}

$('stats-ladder').addEventListener('change', loadServerRating);
$('local-stats-account').addEventListener('change', localStats);
$('archive-ladder').addEventListener('change', () => loadArchiveRating());
$('archive-rating-day').addEventListener('change', () => loadArchiveRating(false));
$('archive-rating-query').addEventListener('input', renderRatingRows);
$('stats-form').addEventListener('submit', event => {
  event.preventDefault();
  void loadServerRating();
});

function pause() {
  clearInterval(playback);
  playback = undefined;
  $('play-frame').textContent = 'Воспроизвести';
}

function prepareReplay(title) {
  pause();
  liveAccount = undefined;
  liveFrame = undefined;
  replayFrames = [];
  $('replay-title').textContent = title;
  $('replay-status').textContent = 'Загружаем состояние матча…';
  $('replay-body').hidden = true;
  if (!$('replay-dialog').open) $('replay-dialog').showModal();
  return ++replayRequest;
}

async function openReplay(id, mode) {
  const request = prepareReplay('Повтор матча');
  try {
    const frames = await api.replay({ id, mode });
    if (request !== replayRequest) return;
    replayFrames = frames;
    $('replay-status').textContent = id;
    $('replay-body').hidden = false;
    $('playback').hidden = false;
    $('frame-position').max = frames.length - 1;
    showFrame(0);
  } catch (error) {
    if (request === replayRequest) $('replay-status').textContent = error.message;
  }
}

function openLive(job) {
  prepareReplay('Матч в эфире');
  liveAccount = job.accountId;
  $('playback').hidden = true;
  renderLive();
}

function renderLive() {
  const job = data.jobs.find(item => item.accountId === liveAccount);
  if (!job) return;
  const status = [job.matchId, job.error ? `${job.error}. ${job.note}` : stages[job.stage]]
    .filter(Boolean).join(' • ');
  if ($('replay-status').textContent !== status) $('replay-status').textContent = status;
  if (!job.frame) return;
  liveFrame ||= job.frame;
  $('replay-body').hidden = false;
  drawFrame(job.frame, liveFrame.state);
}

function showFrame(index) {
  frameIndex = Math.max(0, Math.min(Number(index), replayFrames.length - 1));
  $('frame-position').value = frameIndex;
  $('prev-frame').disabled = frameIndex === 0;
  $('next-frame').disabled = frameIndex >= replayFrames.length - 1;
  $('play-frame').disabled = replayFrames.length < 2;
  const frame = replayFrames[frameIndex];
  if (frame) drawFrame(frame, replayFrames[0].state);
}

function drawFrame({ state, events = [] }, original) {
  const fighters = state.fighters || [state.fighter1, state.fighter2].filter(Boolean);
  $('frame-name').textContent = Number.isInteger(state.turnNumber) ? `Ход ${state.turnNumber}` : 'Состояние боя';
  $('fighters').replaceChildren(...fighters.map((fighter, index) => {
    const item = node('div');
    const equipment = [fighter.mainWeapon, fighter.offhandItem].filter(value => value && value !== 'None');
    const meter = node('progress');
    meter.max = Math.max(1, fighter.maxHitPoints || fighter.hitPoints || 1);
    meter.value = Math.max(0, fighter.hitPoints || 0);
    meter.setAttribute('aria-label', `Здоровье: ${fighter.name}`);
    item.append(node('strong', `${index + 1}. ${fighter.name}`), meter,
      node('small', [`${fighter.hitPoints ?? '—'}/${fighter.maxHitPoints ?? '—'} HP`, ...equipment].join(' • ')));
    return item;
  }));
  $('events').replaceChildren(...events.map(event =>
    node('li', [event.subjectId, event.description || event.eventType].filter(Boolean).join(' '))));
  drawBoard(state, original, fighters);
}

function drawBoard(state, original, fighters) {
  const canvas = $('board');
  const ctx = canvas.getContext('2d');
  const min = original.boundsMin || state.boundsMin;
  const max = original.boundsMax || state.boundsMax;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#172735';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!min || !max || !Number.isInteger(max.x - min.x) || !Number.isInteger(max.y - min.y)) return;
  const cols = max.x - min.x + 1;
  const rows = max.y - min.y + 1;
  if (cols <= 0 || rows <= 0 || cols > 256 || rows > 256) return;
  const cell = Math.min((canvas.width - 30) / cols, (canvas.height - 30) / rows);
  const x = value => (canvas.width - cols * cell) / 2 + (value - min.x) * cell;
  const y = value => (canvas.height - rows * cell) / 2 + (value - min.y) * cell;
  const lower = state.boundsMin || min;
  const upper = state.boundsMax || max;
  ctx.fillStyle = '#2c4b50';
  ctx.fillRect(x(lower.x), y(lower.y), (upper.x - lower.x + 1) * cell, (upper.y - lower.y + 1) * cell);
  ctx.strokeStyle = '#567079';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= cols; i++) {
    ctx.moveTo(x(min.x + i), y(min.y));
    ctx.lineTo(x(min.x + i), y(max.y + 1));
  }
  for (let i = 0; i <= rows; i++) {
    ctx.moveTo(x(min.x), y(min.y + i));
    ctx.lineTo(x(max.x + 1), y(min.y + i));
  }
  ctx.stroke();
  const vectors = { North: [0, -1], East: [1, 0], South: [0, 1], West: [-1, 0] };
  fighters.forEach(({ position, direction, hitPoints }, index) => {
    if (!position) return;
    const overlapping = fighters.filter(other => other.position?.x === position.x && other.position?.y === position.y);
    const slot = overlapping.findIndex(other => other === fighters[index]);
    const shift = overlapping.length > 1 ? (slot - (overlapping.length - 1) / 2) * cell * .28 : 0;
    const cx = x(position.x) + cell / 2 + shift;
    const cy = y(position.y) + cell / 2;
    const radius = cell * (overlapping.length > 1 ? .17 : .3);
    const [dx, dy] = vectors[direction] || [0, 0];
    ctx.globalAlpha = hitPoints > 0 ? 1 : .45;
    ctx.fillStyle = fighterColors[index % fighterColors.length];
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = Math.max(2, cell * .08);
    ctx.beginPath();
    ctx.moveTo(cx + dx * radius, cy + dy * radius);
    ctx.lineTo(cx + dx * (radius + cell * .15), cy + dy * (radius + cell * .15));
    ctx.stroke();
    ctx.fillStyle = '#172635';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${Math.max(9, radius * 1.3)}px system-ui`;
    ctx.fillText(String(index + 1), cx, cy);
    ctx.globalAlpha = 1;
  });
}

$('replay-dialog').addEventListener('close', () => {
  ++replayRequest;
  liveAccount = undefined;
  pause();
});
$('frame-position').addEventListener('input', event => { pause(); showFrame(event.target.value); });
$('prev-frame').addEventListener('click', () => { pause(); showFrame(frameIndex - 1); });
$('next-frame').addEventListener('click', () => { pause(); showFrame(frameIndex + 1); });
$('play-frame').addEventListener('click', () => {
  if (playback) return pause();
  if (frameIndex >= replayFrames.length - 1) showFrame(0);
  $('play-frame').textContent = 'Пауза';
  playback = setInterval(() => {
    showFrame(frameIndex + 1);
    if (frameIndex >= replayFrames.length - 1) pause();
  }, 450);
});

for (const id of ['update-check', 'update-install', 'update-open']) {
  $(id).addEventListener('click', () => action(() => api[id]()));
}

api.onChange(refresh);
syncLaunch();
refresh();
refreshNews();
