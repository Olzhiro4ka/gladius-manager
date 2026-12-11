const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Storage } = require('../app/storage.cjs');

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gladius-storage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('storage writes only the encrypted account payload and reloads it', t => {
  const root = temporaryRoot(t);
  const credentials = { secret: 'example-secret', privateKey: 'example-private-key' };
  const encrypted = Buffer.from([253, 0, 62, 255]);
  const secure = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      assert.deepEqual(JSON.parse(value), credentials);
      return encrypted;
    },
    decryptString(value) {
      assert.deepEqual(value, encrypted);
      return JSON.stringify(credentials);
    }
  };

  const storage = new Storage(root, secure);
  const account = { id: 'a', name: 'Alpha', credentials: storage.protect(credentials) };
  storage.putAccount({ ...account, pending: true });
  storage.putAccount(account);

  const raw = fs.readFileSync(path.join(root, 'manager.json'), 'utf8');
  assert.ok(!raw.includes(credentials.secret));
  assert.ok(!raw.includes(credentials.privateKey));
  const reopened = new Storage(root, secure);
  assert.deepEqual(reopened.data.accounts, [account]);
  assert.deepEqual(reopened.credentials(reopened.data.accounts[0]), {
    id: 'a', name: 'Alpha', ...credentials
  });
});

test('storage refuses to protect credentials with an unavailable or plaintext keyring', t => {
  const root = temporaryRoot(t);
  for (const available of [false, true]) {
    const encryptString = t.mock.fn();
    const storage = new Storage(root, {
      isEncryptionAvailable: () => available,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString
    });
    assert.throws(() => storage.protect({ secret: 'example-secret' }), /хранилище паролей/);
    assert.equal(encryptString.mock.callCount(), 0);
  }
  assert.equal(fs.existsSync(path.join(root, 'manager.json')), false);
});

test('storage replaces duplicate results for one account and keeps other participants', t => {
  const root = temporaryRoot(t);
  const id = '00000000-0000-4000-8000-000000000001';
  const first = { id, accountId: 'a', winner: 'Alpha' };
  const second = { id, accountId: 'b', winner: 'Alpha' };
  const updated = { ...first, placement: 1 };

  const storage = new Storage(root);
  storage.appendMatch(first);
  storage.appendMatch(second);
  storage.appendMatch(updated);
  assert.equal(storage.replay(id), null);
  const frames = [{ state: { turnNumber: 12, status: 'Finished' } }];
  storage.replay(id, frames);

  const reopened = new Storage(root);
  assert.deepEqual(reopened.data.history, [updated, second]);
  assert.deepEqual(reopened.replay(id), frames);
});
