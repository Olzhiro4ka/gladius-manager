const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { test } = require('node:test');
const { Knights, keyPair, otp, udp } = require('../app/knights.cjs');

test('registration and login use the Knights Fight encrypted envelope', async () => {
  const keys = await keyPair();
  const server = await keyPair();
  const secret = { ChallengerName: 'Копьё', Secret: 'private value' };
  const publish = { ...keys, name: secret.ChallengerName, secret: secret.Secret };
  const calls = [];
  let currentProtocol = false;
  const api = new Knights(async (url, options) => {
    const endpoint = new URL(url).pathname;
    calls.push(endpoint);
    if (endpoint.endsWith('public-key')) return Response.json({ result: server.publicKey });
    const envelope = JSON.parse(options.body);
    assert.equal(envelope.algorithm, 'RSA-OAEP-SHA256');
    assert.equal(envelope.version, '1.0');
    const decoded = crypto.privateDecrypt({ key: server.privateKey, oaepHash: 'sha256' },
      Buffer.from(envelope.payload, 'base64'));
    assert.deepEqual(JSON.parse(decoded), secret);
    if (endpoint.endsWith('challenger')) return new Response('', { status: 201 });
    assert.equal(envelope.OpenPayload, keys.publicKey);
    const key = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update('JWT:game-token__OTP:123456'), cipher.final()]);
    const encryptedKey = crypto.publicEncrypt({ key: envelope.OpenPayload, oaepHash: 'sha256' }, key);
    const result = Object.fromEntries(Object.entries({ nonce, ciphertext, encryptedKey, tag: cipher.getAuthTag() })
      .map(([name, value]) => [name, value.toString('base64')]));
    if (currentProtocol) return Response.json({ isSuccess: true, resultValue: result, udpHost: '127.0.0.1', udpPort: 5051 });
    return Response.json({ isSuccess: true, result: { ...result, udp_host: '127.0.0.1' } });
  });

  await api.register(publish);
  assert.deepEqual(await api.login(publish), { token: 'game-token', seed: '123456', host: '127.0.0.1' });
  assert.deepEqual(calls, ['/api/auth/public-key', '/api/challenger', '/api/auth/public-key', '/api/auth/login']);
  currentProtocol = true;
  assert.deepEqual(await api.login(publish), { token: 'game-token', seed: '123456', host: '127.0.0.1', port: 5051 });
});

test('SSE handles Unicode and CRLF split across network chunks', async () => {
  const bytes = Buffer.from('data: {"name":"Бот"}\r\n\r\n: heartbeat\n\ndata: {\ndata: "turn":2\ndata: }\n\n');
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    }
  });
  const api = new Knights(async () => new Response(stream));
  const events = [];
  for await (const event of api.events('match/stream', new AbortController().signal)) events.push(event);
  assert.deepEqual(events, [{ name: 'Бот' }, { turn: 2 }]);
});

test('UDP sends supported commands and uses the same TOTP as RFC 6238', async t => {
  assert.equal(otp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');
  const listener = dgram.createSocket('udp4');
  t.after(() => listener.close());
  listener.bind(0, '127.0.0.1');
  await once(listener, 'listening');
  const oldPort = process.env.GLADIUS_UDP_PORT;
  process.env.GLADIUS_UDP_PORT = String(listener.address().port);
  t.after(() => {
    if (oldPort === undefined) delete process.env.GLADIUS_UDP_PORT;
    else process.env.GLADIUS_UDP_PORT = oldPort;
  });
  const client = udp({ seed: '123456', host: '127.0.0.1' }, 'Runner');
  t.after(() => client.close());
  const message = once(listener, 'message');
  await client.send('Wait');
  await client.send('HitOff');
  const [raw] = await message;
  const { ts, ...packet } = JSON.parse(raw);
  assert.ok(Math.abs(Date.now() - ts) < 5000);
  assert.deepEqual(packet, { v: 1, seq: 1, n: 'Runner', otp: '123456', cmd: 'hit_off' });
});
