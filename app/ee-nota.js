(() => {
  const ui = id => document.getElementById('ee-' + id);
  const api = window.manager;
  const tabs = [...document.querySelectorAll('[data-ee-section]')];
  const panels = [...document.querySelectorAll('[data-ee-panel]')];
  const headings = { overview: 'Сводка бойца', fights: 'История боёв', learning: 'Обучение модели', queue: 'Играть' };
  const commands = [...document.querySelectorAll('[data-ee-command]')];
  const names = { Sword: 'Меч', Spear: 'Копьё', Bow: 'Лук', Shield: 'Щит', Hammer: 'Молот', None: '—' };
  const outcomes = { win: 'Победа', loss: 'Поражение', draw: 'Ничья', unknown: 'Без результата' };
  const modes = { ranked: 'Рейтинг 1×1', duel: 'Дуэль', '4ffa': '4FFA' };
  const actions = { move: 'Движение', attack: 'Атака', turn: 'Поворот', wait: 'Ожидание' };
  const statusNames = {
    updated: 'Активная модель обновлена', unchanged: 'Новых данных для обучения нет',
    kept_previous: 'Предыдущая модель показала лучший результат',
    below_baseline: 'Прогноз по частотам показал лучший результат',
    need_more_matches: 'Недостаточно боёв', need_more_actions: 'Недостаточно действий для обучения',
    invalid_candidate: 'Ошибка проверки модели', numpy_missing: 'В окружении Python нужен NumPy',
    training_in_progress: 'Обучение уже запущено', already_running: 'Импорт уже запущен',
    ok: 'Импорт завершён', partial: 'Импорт выполнен частично', rate_limited: 'Сервер ограничил загрузку'
  };
  const statusName = value => statusNames[value] ?? value;
  const mutations = ['train', 'recover', 'sync'];
  const pageSize = 25;
  let busy = false;
  let snapshot;
  let game;
  let gameTimer;
  let ratingRequest = 0;
  let limit = pageSize;

  function element(tag, value) {
    const item = document.createElement(tag);
    if (value != null) item.textContent = value;
    return item;
  }

  function percent(value) {
    return Number.isFinite(value) ? new Intl.NumberFormat('ru', { style: 'percent', maximumFractionDigits: 1 }).format(value) : '—';
  }

  function loadout(...values) {
    return values.filter(Boolean).map(value => names[value] ?? value).join(' · ');
  }

  function totals(count) {
    return `Победы ${count.win || 0} · Поражения ${count.loss || 0} · Ничьи ${count.draw || 0}`;
  }

  function summary(fights) {
    const count = { win: 0, loss: 0, draw: 0 };
    for (const { result } of fights) {
      if (Object.hasOwn(count, result)) count[result]++;
    }
    const known = count.win + count.loss + count.draw;
    return { ...count, rate: known ? percent(count.win / known) : '—' };
  }

  function replayButton(fight) {
    const button = element('button', 'Повтор');
    const season = ui('season').value;
    button.addEventListener('click', () => window.dispatchEvent(new CustomEvent('ee-nota-replay', {
      detail: { id: fight.match_id, mode: fight.mode, season }
    })));
    return button;
  }

  function entry(title, ...lines) {
    const row = element('article');
    row.append(element('h3', title), ...lines.filter(Boolean).map(line => element('p', line)));
    return row;
  }

  function renderFights() {
    const query = ui('opponent').value.trim().toLocaleLowerCase();
    const weapon = ui('weapon').value;
    const mode = ui('mode').value;
    const matches = snapshot?.matches ?? [];
    const fights = matches.filter(fight => (!weapon || fight.weapon === weapon) &&
      (!mode || (fight.mode || 'ranked') === mode) && fight.opponent.toLocaleLowerCase().includes(query));
    const details = fights.slice(0, limit).map(fight => {
      const row = entry(`${fight.opponent} · ${outcomes[fight.result] || outcomes.unknown}`,
        [modes[fight.mode || 'ranked'], loadout(fight.weapon, fight.offhand),
          fight.hp == null ? null : `HP ${fight.hp} : ${fight.enemy_hp ?? '—'}`,
          fight.placement == null ? null : `Место ${fight.placement}`,
          fight.turns == null ? null : `${fight.turns} ходов`].filter(Boolean).join(' · '),
        fight.enemy_weapon && fight.mode !== '4ffa' ? 'Соперник · ' + loadout(fight.enemy_weapon, fight.enemy_offhand) : null,
        fight.rating_before != null && fight.rating_after != null ?
          `Elo ${fight.rating_before} → ${fight.rating_after}` : null, fight.defeat_reason);
      const time = new Date(fight.started_at || fight.played_at || NaN);
      const uuid = element('small', [Number.isFinite(+time) ? time.toLocaleString('ru') : null, fight.match_id]
        .filter(Boolean).join(' · '));
      row.append(uuid, document.createTextNode(' '), replayButton(fight));
      return row;
    });
    ui('fights').replaceChildren(...details);
    ui('fight-count').textContent = `${fights.length} из ${matches.length} боёв` +
      (snapshot?.skipped ? ` · Непрочитанных записей ${snapshot.skipped}` : '');
    ui('more').hidden = limit >= fights.length;
  }

  function renderRating(days) {
    drawEloChart(ui('rating'), ratingPoints(days));
  }

  function drawTrainingTrend(history) {
    const points = history.map(record => ({
      time: Date.parse(record.checked_at), value: record.metrics?.all?.log_loss,
      baseline: record.metrics?.baseline?.log_loss
    })).filter(point => Number.isFinite(point.time) && Number.isFinite(point.value))
      .sort((a, b) => a.time - b.time);
    const figure = ui('training-chart');
    const canvas = figure.querySelector('canvas');
    const show = points.length > 1;
    canvas.hidden = figure.querySelector('.chart-legend').hidden = !show;
    figure.querySelector('p').hidden = show;
    if (!show) return;
    const baseline = points.filter(point => Number.isFinite(point.baseline))
      .map(point => ({ time: point.time, value: point.baseline }));
    const scores = [...points, ...baseline].map(point => point.value);
    const low = Math.min(...scores), high = Math.max(...scores);
    const pad = Math.max(.005, (high - low) * .1);
    drawTimeline(canvas, [{ points, color: '#61dbbd', dots: true },
      { points: baseline, color: '#99abbc', dashed: true }],
    { low: Math.max(0, low - pad), high: high + pad, height: 145, decimals: 2 });
  }

  function weaponRow(weapon) {
    const count = summary(snapshot.matches.filter(fight => fight.weapon === weapon));
    const total = count.win + count.loss + count.draw;
    const row = element('div');
    row.className = 'weapon-row';
    const bar = element('canvas');
    bar.width = 1200;
    bar.height = 18;
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', totals(count));
    const ctx = bar.getContext('2d');
    ctx.fillStyle = '#263340';
    ctx.fillRect(0, 0, bar.width, bar.height);
    let offset = 0;
    for (const [result, color] of [['win', '#61dbbd'], ['loss', '#f57a7a'], ['draw', '#fabc6b']]) {
      const width = bar.width * count[result] / Math.max(1, total);
      ctx.fillStyle = color;
      ctx.fillRect(offset, 0, width, bar.height);
      offset += width;
    }
    row.append(element('span', names[weapon]), bar, element('strong', count.rate), element('small', `${total} боёв`));
    return row;
  }

  function renderTraining() {
    const receipt = snapshot.training || {};
    const metrics = receipt.metrics || {};
    const progress = snapshot.import_progress;
    const models = [['Кандидат', metrics.all], ['По нашим боям', metrics.own],
      ['Частоты действий', metrics.baseline], ['Предыдущая модель', metrics.incumbent]];
    const history = element('details');
    history.append(element('summary', 'История проверок'));
    for (const record of [...snapshot.training_history].reverse()) {
      history.append(element('p', [record.checked_at && new Date(record.checked_at).toLocaleString('ru'),
        statusName(record.status), percent(record.metrics?.all?.accuracy)].filter(Boolean).join(' · ')));
    }
    ui('training').replaceChildren(
      entry('Данные модели',
        snapshot.active_model ? `Активная модель ${snapshot.active_model.dataset_sha256?.slice(0, 10) ?? '—'}` : 'Активной модели пока нет.',
        `Обучающих боёв ${metrics.training_matches ?? '—'} · Проверочных ${metrics.validation_matches ?? '—'}`,
        progress && `Скачано публичных повторов ${progress.archived} из ${progress.total}`,
        snapshot.active_model?.metrics?.uses_rating_features && 'Активная модель учитывает разницу Elo.'),
      ...models.map(([name, data]) => entry(name, `Точность ${percent(data?.accuracy)} · Log loss ${data?.log_loss?.toFixed(3) ?? '—'}`)),
      history
    );
    drawTrainingTrend(snapshot.training_history);
  }

  function task(command, extra = {}) {
    return api['ee-task']({ command, season: ui('season').value, ...extra });
  }

  function renderMetrics(rating, loading) {
    const record = summary(snapshot.matches);
    const fallback = loading ? 'Загрузка…' : '—';
    ui('metrics').replaceChildren(
      ...[['Бои', snapshot.matches.length], ['Винрейт', record.rate],
        ['Elo нового сезона', rating?.player?.rating ?? fallback],
        ['Место', rating?.player?.rank ?? fallback]].map(([label, value]) => entry(value, label))
    );
    renderRating(rating?.days);
  }

  async function load() {
    const request = ++ratingRequest;
    snapshot = await task('snapshot');
    renderMetrics(null, true);
    void task('rating').catch(() => null).then(rating => {
      if (request === ratingRequest) renderMetrics(rating, false);
    });
    ui('weapons').replaceChildren(...['Sword', 'Spear', 'Bow'].map(weaponRow));
    limit = pageSize;
    renderFights();
    renderTraining();
    ui('content').hidden = false;
  }

  function renderDuels(rooms) {
    const rows = rooms.map(room => {
      const row = entry(room.challenger, room.id);
      const choose = element('button', 'Выбрать дуэль');
      choose.addEventListener('click', () => {
        ui('launch-mode').value = 'duel';
        ui('duel-id').value = room.id;
        updateLaunch();
        ui('start').focus();
      });
      row.append(choose);
      return row;
    });
    ui('duels').replaceChildren(...(rows.length ? rows : [element('p', 'Открытых дуэлей нет.')]));
  }

  function updateLaunch() {
    const mode = ui('launch-mode').value;
    ui('count-field').hidden = mode === 'duel';
    ui('count').disabled = mode === 'duel';
    ui('duel-field').hidden = mode !== 'duel';
    ui('protect-field').hidden = mode === '4ffa';
    ui('start').disabled = busy || Boolean(game?.active);
    ui('stop').disabled = !game?.canStop;
  }

  async function refreshGame() {
    clearTimeout(gameTimer);
    const wasActive = game?.active;
    game = await api['ee-status']();
    setDisabled();
    ui('game').hidden = !game;
    if (!game) return;
    ui('game-status').textContent = game.active ?
      (game.stopping ? 'Завершаю серию после текущего боя…' : 'Запуск EE_nota активен') :
      (game.code === 0 ? 'Запуск завершён' : 'Запуск завершился с ошибкой. См. журнал.');
    ui('copy-duel').hidden = !game.duelId;
    const log = ui('log');
    const next = game.lines.join('\n');
    if (log.textContent !== next) {
      const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
      log.textContent = next;
      if (atEnd) log.scrollTop = log.scrollHeight;
    }
    if (game.active) gameTimer = setTimeout(() => refreshGame().catch(showError), 1000);
    else if (wasActive && !busy) await perform('Обновляю архив…', load);
  }

  function showError(error) {
    ui('status').textContent = error.message;
  }

  function report(command, result) {
    let rows;
    if (command === 'equipment') {
      rows = Object.entries(result.by_loadout).map(([kit, count]) => entry(loadout(...kit.split(' + ')), totals(count)));
    } else if (command === 'opponents') {
      rows = result.map(player => entry(player.name,
        `Бои ${player.matches} · Шаги к центру ${player.toward_center} из ${player.moves} · Собрано бонусов ${player.bonuses_collected}`,
        `Шаги к бонусам ${player.toward_bonus} из ${player.bonus_opportunities}`,
        Object.entries(player.actions).map(([action, count]) => `${actions[action] ?? action} ${count}`).join(' · ')));
    } else {
      rows = result.map(fight => {
        const d = fight.defeat;
        const row = entry(fight.opponent, d?.reason || 'Подробный разбор для этого боя отсутствует.',
          d?.observations?.join(' '),
          d?.damage_received?.length ? 'Ход и команда при получении урона · ' +
            d.damage_received.map(({ turn, command }) => `${turn} (${command || '—'})`).join(', ') : null,
          d?.blocked_turns?.length ? `Заблокированные атаки на ходах ${d.blocked_turns.join(', ')}` : null);
        row.append(replayButton(fight));
        return row;
      });
    }
    ui('report').replaceChildren(...(rows.length ? rows : [element('p', 'Нет данных для этого отчёта.')]));
  }

  function setDisabled() {
    for (const button of commands) {
      button.disabled = busy || (mutations.includes(button.dataset.eeCommand) &&
        (ui('season').value === 'archive' || Boolean(game?.active)));
    }
    for (const id of ['project', 'refresh', 'season']) ui(id).disabled = busy;
    ui('project').disabled ||= Boolean(game?.active);
    updateLaunch();
  }

  async function perform(label, operation) {
    if (busy) return;
    busy = true;
    setDisabled();
    ui('status').textContent = label;
    try {
      ui('status').textContent = await operation() || '';
    } catch (error) {
      ui('status').textContent = error.message;
    } finally {
      busy = false;
      setDisabled();
    }
  }

  async function open(choose = false) {
    const root = await api[choose ? 'ee-choose-project' : 'ee-project']();
    if (!root) return 'Укажите папку knight-fight с окружением work/kf-venv.';
    ui('project').title = root;
    ui('content').hidden = false;
    ui('report').replaceChildren();
    snapshot = null;
    await refreshGame();
    await load();
  }

  ui('launch-mode').addEventListener('change', updateLaunch);
  ui('launch').addEventListener('submit', event => {
    event.preventDefault();
    void perform('Запускаю EE_nota…', async () => {
      const mode = ui('launch-mode').value;
      await api['ee-start']({
        mode,
        count: mode === 'duel' ? 1 : Number(ui('count').value),
        duelId: mode === 'duel' ? ui('duel-id').value.trim() : '',
        adaptive: ui('adaptive').checked,
        protectDraw: ui('protect').checked
      });
      await refreshGame();
    });
  });
  ui('stop').addEventListener('click', async () => {
    try {
      await api['ee-stop']();
      await refreshGame();
    } catch (error) {
      showError(error);
    }
  });
  ui('copy-duel').addEventListener('click', () => api['copy-id'](game.duelId).catch(showError));

  function selectSection(section) {
    ui('heading').textContent = headings[section];
    ui('season-tools').hidden = section === 'queue';
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.eeSection === section));
    for (const panel of panels) panel.hidden = panel.dataset.eePanel !== section;
  }

  for (const button of tabs) {
    button.addEventListener('click', () => selectSection(button.dataset.eeSection));
  }

  window.addEventListener('ee-nota-queue', ({ detail }) => {
    ui('launch-mode').value = detail.mode;
    ui('count').value = detail.count;
    ui('duel-id').value = detail.duelId;
    selectSection('queue');
    updateLaunch();
  });
  ui('open-folder').addEventListener('click', () => api['ee-open-project']().catch(showError));

  window.addEventListener('ee-nota-open', () => {
    if (!snapshot) void perform('Загружаю архив…', open);
  });
  ui('project').addEventListener('click', () => perform('Выбор папки проекта…', () => open(true)));
  for (const id of ['refresh', 'season']) {
    ui(id).addEventListener(id === 'season' ? 'change' : 'click', () => perform('Загружаю архив…', open));
  }
  for (const id of ['opponent', 'weapon', 'mode']) {
    ui(id).addEventListener('input', () => {
      limit = pageSize;
      renderFights();
    });
  }
  ui('more').addEventListener('click', () => {
    limit += pageSize;
    renderFights();
  });
  for (const button of commands) {
    button.addEventListener('click', () => perform(`${button.textContent}…`, async () => {
      const command = button.dataset.eeCommand;
      const result = await task(command, { opponent: ui('opponent').value, after: ui('after').value });
      if (command === 'duels') return renderDuels(result);
      if (!mutations.includes(command)) return report(command, result);
      await load();
      if (command === 'recover') {
        return `Догружено боёв ${result.recovered}` + (result.failed.length ? ` · Ошибок ${result.failed.length}. ${result.failed[0]}` : '');
      }
      const status = (command === 'sync' ? result.training : result)?.status;
      const imported = command === 'sync' ? `Импортировано ${result.imported ?? 0} · ${statusName(result.status)}` : '';
      return [imported, statusName(status)].filter(Boolean).join(' · ');
    }));
  }
})();
