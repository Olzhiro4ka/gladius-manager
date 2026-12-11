const crypto = require('node:crypto');
const dgram = require('node:dgram');

const SITE = 'https://knights-fight.ru';
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const commands = new Map([
  ['Move', 'move'], ['TurnLeft', 'turn left'], ['TurnRight', 'turn right'],
  ['HitMain', 'hit_main'], ['HitOff', 'hit_off']
]);

class HttpError extends Error {
  constructor(status, path) {
    super(`Knights Fight ответил HTTP ${status} (${path.split('?')[0]}).`);
    this.status = status;
  }
}

function matchPath(id, suffix = '', mode = '') {
  if (!UUID.test(id)) throw new Error('Вводите ID матча или дуэли в формате UUID.');
  return `match/${id}${suffix}${mode === '4ffa' ? '?roster=1' : ''}`;
}

function fighters(state) {
  return state.fighters || [state.fighter1, state.fighter2].filter(Boolean);
}

function keyPair() {
  return new Promise((resolve, reject) => {
    crypto.generateKeyPair('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    }, (error, publicKey, privateKey) => {
      if (error) reject(error);
      else resolve({ publicKey, privateKey });
    });
  });
}

class Knights {
  constructor(fetcher = fetch) {
    this.fetch = fetcher;
  }

  async response(path, { body, token, signal, timeout = 12000, stream = false } = {}) {
    const headers = { Accept: stream ? 'text/event-stream' : 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const signals = [signal, timeout && AbortSignal.timeout(timeout)].filter(Boolean);
    let response;
    try {
      response = await this.fetch(`${SITE}/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        body: JSON.stringify(body), headers, signal: AbortSignal.any(signals), redirect: 'error'
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new Error('Не удалось связаться с Knights Fight.', { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(response.status, path);
    }
    return response;
  }

  async request(path, options) {
    const response = await this.response(path, options);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async *events(path, signal) {
    const response = await this.response(path, { signal, timeout: 0, stream: true });
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true });
      let delimiter;
      while ((delimiter = /\r?\n\r?\n/.exec(pending))) {
        const data = pending.slice(0, delimiter.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        pending = pending.slice(delimiter.index + delimiter[0].length);
        if (data) yield JSON.parse(data);
      }
    }
  }

  async envelope({ name, secret }, signal) {
    const { result } = await this.request('auth/public-key', { signal });
    const plaintext = Buffer.from(JSON.stringify({ ChallengerName: name, Secret: secret }));
    const maxLength = Math.ceil(crypto.createPublicKey(result).asymmetricKeyDetails.modulusLength / 8) - 66;
    if (plaintext.length > maxLength) throw new Error('Имя или секрет слишком длинные для сервера.');
    return {
      algorithm: 'RSA-OAEP-SHA256', version: '1.0',
      payload: crypto.publicEncrypt({ key: result, oaepHash: 'sha256' }, plaintext).toString('base64')
    };
  }

  async register(account, signal) {
    const body = await this.envelope(account, signal);
    const response = await this.response('challenger', { body, signal });
    const text = await response.text();
    if (response.status !== 201) throw new Error('Сервер не подтвердил регистрацию.');
    return text;
  }

  async login(account, signal) {
    const envelope = await this.envelope(account, signal);
    const reply = await this.request('auth/login', {
      body: { ...envelope, OpenPayload: account.publicKey }, signal
    });
    const result = reply?.resultValue ?? reply?.result;
    if (reply?.isSuccess === false || reply?.resultState === 'Error' || !result) {
      throw new Error('Вход отклонён. Проверьте имя и секрет.');
    }
    const { encryptedKey, nonce, tag, ciphertext } = result;
    const fields = Object.fromEntries([...Object.entries(reply), ...Object.entries(result)]
      .map(([name, value]) => [name.toLowerCase().replaceAll('_', ''), value]));
    const host = fields.udphost;
    const port = Number(fields.udpport);
    let plain;
    try {
      const bytes = value => Buffer.from(value, 'base64');
      const key = crypto.privateDecrypt({ key: account.privateKey, oaepHash: 'sha256' }, bytes(encryptedKey));
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes(nonce));
      cipher.setAuthTag(bytes(tag));
      plain = Buffer.concat([cipher.update(bytes(ciphertext)), cipher.final()]).toString('utf8');
    } catch {
      throw new Error('Не удалось расшифровать сессию Knights Fight.');
    }
    const match = /^JWT:(.+?)__OTP:(.+)$/.exec(plain.trim());
    if (!match || typeof host !== 'string' || !host) throw new Error('Сервер вернул неполные данные игровой сессии.');
    return { token: match[1], seed: match[2], host,
      ...(Number.isInteger(port) && port > 0 && port <= 65535 ? { port } : {}) };
  }
}

function otp(seed, time) {
  if (/^\d{6}$/.test(seed)) return seed;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const base32 = seed.toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]+$/.test(base32)) throw new Error('Некорректный OTP от сервера.');
  const bits = Array.from(base32, char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const digest = crypto.createHmac('sha1', key).update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function udp(session, name) {
  const socket = dgram.createSocket('udp4');
  let sequence = 0;
  return {
    send(action) {
      if (action === 'Wait') return Promise.resolve();
      const host = process.env.GLADIUS_UDP_HOST || session.host;
      const port = Number(process.env.GLADIUS_UDP_PORT || session.port || 5050);
      const ts = Date.now();
      const packet = JSON.stringify({ v: 1, seq: ++sequence, ts, n: name,
        otp: otp(session.seed, ts), cmd: commands.get(action) });
      return new Promise((resolve, reject) => {
        socket.send(packet, port, host, error => error ? reject(error) : resolve());
      });
    },
    close() { socket.close(); }
  };
}

module.exports = { Knights, HttpError, SITE, UUID, commands, fighters, keyPair, matchPath, otp, udp };
