const { spawn } = require('node:child_process');
const { statSync } = require('node:fs');
const { dirname, isAbsolute } = require('node:path');
const { commands } = require('./knights.cjs');

class ProcessBot {
  constructor(config, node = process.execPath) {
    if (!isAbsolute(config.path) || !statSync(config.path).isFile()) {
      throw new Error('Выберите существующий файл бота.');
    }
    const { path, args, type } = config;
    const hosted = type === 'script';
    this.child = spawn(hosted ? node : path, hosted ? [path, ...args] : args, {
      cwd: dirname(path), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...(hosted && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
    });
    this.pending = null;
    this.failure = null;
    this.seq = 0;
    this.buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this.receive(chunk));
    this.child.stdin.on('error', () => this.fail('Бот закрыл поток ввода.'));
    this.child.on('error', error => this.fail(`Не удалось запустить бота (${error.code || 'ошибка запуска'}).`));
    this.child.on('close', (code, signal) =>
      this.fail(`Процесс бота завершился (${signal || code || 'код 0'}).`));
  }

  fail(message) {
    this.failure ||= new Error(message);
    this.pending?.reject(this.failure);
  }

  receive(chunk) {
    this.buffer += chunk;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 16384) {
        this.fail('Ответ бота превышает 16 КБ.');
        this.close();
        return;
      }
      try {
        const response = JSON.parse(line);
        const request = this.pending;
        if (request && response?.id === request.id) {
          if (response.type === 'error' && typeof response.message === 'string' && response.message) {
            request.reject(new Error(response.message));
          } else {
            request.resolve(response);
          }
        }
      } catch {
        this.fail('Бот должен писать в stdout по одной строке JSON на ответ.');
        this.close();
        return;
      }
    }
    if (this.buffer.length > 16384) {
      this.fail('Ответ бота превышает 16 КБ или не оканчивается новой строкой.');
      this.close();
    }
  }

  exchange(message, timeout) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.pending) return Promise.reject(new Error('Бот уже обрабатывает запрос.'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Бот не ответил вовремя.')), timeout);
      this.pending = { id, resolve, reject };
      this.child.stdin.write(JSON.stringify({ ...message, id }) + '\n');
      this.timer = timer;
    }).finally(() => {
      clearTimeout(this.timer);
      this.pending = null;
    });
  }

  async ready() {
    const reply = await this.exchange({ type: 'hello', version: 1 }, 5000);
    if (reply.type !== 'ready') throw new Error('Бот должен ответить ready на сообщение hello.');
  }

  async action(turn) {
    const reply = await this.exchange({ ...turn, type: 'turn' }, 400);
    if (reply.action !== 'Wait' && !commands.has(reply.action)) {
      throw new Error('Бот вернул неизвестную команду.');
    }
    return reply.action;
  }

  close() {
    this.child.stdin.destroy();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.kill();
    const timer = setTimeout(() => {
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
    }, 750);
    timer.unref();
    this.child.once('close', () => clearTimeout(timer));
  }
}

module.exports = { ProcessBot };
