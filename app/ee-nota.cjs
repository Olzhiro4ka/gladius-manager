const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { UUID } = require('./knights.cjs');

const run = promisify(execFile);
const seasons = new Map([['current', 'raccoon-data-current'], ['archive', 'raccoon-data']]);
const jobs = new Set();
let game;
let gameState;

function gameActive() {
  return Boolean(game);
}

function projectEnvironment(root) {
  const helper = path.join(root, 'EE_nota.app', 'Contents', 'MacOS', 'HTTPSBridge');
  if (process.platform !== 'darwin' || !existsSync(helper)) return process.env;
  return { ...process.env, KF_MAC_HTTPS_HELPER: helper };
}

async function startGame(root, { mode, count, duelId, adaptive, protectDraw }, secret, saveMatch) {
  if (process.platform === 'win32') throw new Error('Запуск стратегии EE_nota доступен на macOS и Linux.');
  if (game || jobs.size) throw new Error('Дождитесь завершения операции EE_nota.');
  if (!['ranked', '4ffa', 'duel'].includes(mode) ||
      !Number.isSafeInteger(count) || count < 1 || count > 100 ||
      (duelId && (typeof duelId !== 'string' || !UUID.test(duelId)))) {
    throw new Error('Проверьте режим, число боёв и UUID дуэли.');
  }
  gameState = { active: true, canStop: false, lines: [] };
  const reserved = {};
  game = reserved;
  try {
    const { python } = await projectFiles(root);
    const args = ['-B', '-u', path.join(root, 'kf_first_move.py'), '--secret-stdin',
      '--data-dir', dataPath(root, 'current')];
    if (mode === 'duel') args.push(...(duelId ? ['--join-duel', duelId] : ['--open-duel']));
    else args.push('--matches', String(count), '--queue', mode);
    if (adaptive === true) args.push('--adaptive');
    if (protectDraw === true && mode !== '4ffa') args.push('--protect-draw');
    const folder = path.join(dataPath(root, 'current'), 'logs');
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const file = await fs.open(path.join(folder, 'gladius-' + Date.now() + '.log'), 'ax', 0o600);
    const log = file.createWriteStream();
    log.on('error', () => gameState?.lines.push('Ошибка записи журнала.'));
    const child = spawn(python, args, { cwd: root, env: projectEnvironment(root) });
    const matchIds = new Set();
    game = child;
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', line => {
        log.write(line + '\n');
        gameState.lines = [...gameState.lines.slice(-199), line];
        if (line.startsWith('Матч серии ') && !gameState.stopping) gameState.canStop = true;
        const match = /^Матч ([a-f0-9-]+)$/i.exec(line);
        if (match && UUID.test(match[1])) matchIds.add(match[1]);
        const id = line.replace(/^Открыта дуэль /, '');
        if (id !== line && UUID.test(id)) gameState.duelId = id;
      });
    }
    child.on('error', error => gameState.lines.push(error.message));
    child.once('close', async (code, signal) => {
      if (saveMatch) {
        for (const id of matchIds) {
          try {
            const record = await archivedRecord(root, { id, season: 'current' });
            if (record?.frames.at(-1)?.state.status === 'Finished') saveMatch(record);
          } catch (error) {
            gameState.lines.push('История Gladius: ' + error.message);
          }
        }
      }
      game = null;
      gameState = { ...gameState, active: false, canStop: false, code, signal };
      log.end();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(secret, 'utf8');
  } catch (error) {
    game = null;
    gameState = null;
    throw error;
  }
}

function stopGame() {
  if (!gameState?.canStop || !game?.kill) return;
  if (game.kill('SIGUSR1')) {
    gameState.stopping = true;
    gameState.canStop = false;
  }
}


async function projectFiles(root) {
  const interpreter = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  const python = path.join(root, 'work', 'kf-venv', ...interpreter);
  const dashboard = path.join(root, 'kf_dashboard.py');
  try {
    await Promise.all([fs.access(python), fs.access(dashboard)]);
  } catch {
    throw new Error('В папке проекта нужны kf_dashboard.py и окружение work/kf-venv.');
  }
  return { python, dashboard };
}

function dataPath(root, season) {
  const folder = seasons.get(season);
  if (!folder) throw new Error('Выберите сезон.');
  return path.join(root, folder);
}

async function task(root, { command, season, opponent, after }) {
  const reports = ['equipment', 'opponents', 'defeats'];
  const writes = ['recover', 'sync', 'train'];
  if (!['snapshot', 'rating', 'duels', ...reports, ...writes].includes(command)) {
    throw new Error('Неизвестная команда EE_nota.');
  }
  const folder = dataPath(root, season);
  const mutates = writes.includes(command);
  if (mutates && (season !== 'current' || jobs.size || gameActive())) {
    throw new Error('Дождитесь завершения операции и выберите новый сезон.');
  }
  if (mutates) jobs.add(root);
  try {
    const { python, dashboard } = await projectFiles(root);
    const args = ['-B'];
    if (reports.includes(command)) {
      args.push(path.join(root, 'kf_learning.py'), '--data-dir', folder, command);
      if (command === 'opponents') {
        if (typeof after === 'string' && after) args.push('--after', after);
        if (typeof opponent === 'string' && opponent.trim()) args.push('--', opponent.trim());
      }
    } else {
      args.push(dashboard, command, '--data-dir', folder);
    }
    const { stdout } = await run(python, args, {
      cwd: root, env: projectEnvironment(root), maxBuffer: 64 * 1024 * 1024, timeout: mutates ? 60 * 60 * 1000 : 90_000
    }).catch(error => {
      let message;
      try {
        message = JSON.parse(error.stdout).error;
      } catch {
        message = error.stderr?.trim().split('\n').at(-1);
      }
      throw new Error(message || 'Операция EE_nota не завершилась.');
    });
    return JSON.parse(stdout);
  } finally {
    if (mutates) jobs.delete(root);
  }
}

async function archivedRecord(root, { id, season }) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Некорректный UUID матча.');
  const hash = createHash('sha256').update(id).digest('hex');
  try {
    const record = JSON.parse(await fs.readFile(path.join(dataPath(root, season), 'matches', hash + '.json'), 'utf8'));
    return record.match_id === id && Array.isArray(record.frames) && record.frames.every(frame => frame?.state) ? record : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function replay(root, args) {
  return (await archivedRecord(root, args))?.frames ?? null;
}

module.exports = { projectFiles, task, replay, gameActive, startGame, stopGame, gameStatus: () => gameState };
