const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function read(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function write(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

class Storage {
  constructor(root, secure) {
    this.secure = secure;
    this.file = path.join(root, 'manager.json');
    this.replays = path.join(root, 'replays');
    fs.mkdirSync(this.replays, { recursive: true, mode: 0o700 });
    this.data = read(this.file, { accounts: [], bots: [], history: [] });
  }

  update(patch) {
    const next = { ...this.data, ...patch };
    write(this.file, next);
    this.data = next;
  }

  protect(credentials) {
    if (!this.secure.isEncryptionAvailable() || this.secure.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('Включите системное хранилище паролей, чтобы сохранить доступ к аккаунту.');
    }
    return this.secure.encryptString(JSON.stringify(credentials)).toString('base64');
  }

  credentials(account) {
    return { id: account.id, name: account.name, ...JSON.parse(
      this.secure.decryptString(Buffer.from(account.credentials, 'base64'))
    ) };
  }

  putAccount(account) {
    this.update({ accounts: [...this.data.accounts.filter(item => item.id !== account.id), account] });
  }

  appendMatch(match) {
    const history = this.data.history.filter(item => !(item.id === match.id && item.accountId === match.accountId));
    this.update({ history: [match, ...history] });
  }

  replay(id, frames) {
    const file = path.join(this.replays, `${id}.json`);
    if (frames) write(file, frames);
    else return read(file, null);
  }
}

module.exports = { Storage };
