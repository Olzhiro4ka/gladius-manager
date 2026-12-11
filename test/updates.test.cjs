const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { Updates } = require('../app/updates.cjs');

const MAC = { version: '0.1.1', platform: 'darwin', arch: 'arm64' };
const dmg = { name: 'gladius-manager-0.1.2-mac-arm64.dmg', state: 'uploaded', size: 10 };

test('Mac checks releases without a native updater and links to the matching installer', async () => {
  const stages = [];
  const updates = new Updates({
    ...MAC,
    fetcher: async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/Olzhiro4ka/gladius-manager/releases/latest');
      assert.equal(options.headers.Accept, 'application/vnd.github+json');
      return Response.json({ tag_name: 'v0.1.2', assets: [dmg] });
    }
  }, () => stages.push(updates.state.stage));

  await updates.check();
  assert.deepEqual(stages, ['checking', 'available']);
  assert.equal(updates.state.version, '0.1.2');
  assert.equal(updates.releaseUrl(), 'https://github.com/Olzhiro4ka/gladius-manager/releases/tag/v0.1.2');
});

test('Windows and Linux without a native updater cannot check for updates', async () => {
  for (const platform of ['win32', 'linux']) {
    const updates = new Updates({
      ...MAC, platform, fetcher: () => assert.fail('Unexpected release request')
    }, () => {});

    await updates.check();
    assert.equal(updates.state.stage, 'unavailable');
  }
});

test('Mac waits for the matching installer and ignores older versions and prereleases', async () => {
  let release;
  const updates = new Updates({ ...MAC, fetcher: async () => Response.json(release) }, () => {});
  release = { tag_name: 'v0.1.0', assets: [] };
  await updates.check();
  assert.equal(updates.state.stage, 'current');
  release = { tag_name: 'v0.2.0-beta.1', prerelease: true, assets: [] };
  await updates.check();
  assert.equal(updates.state.stage, 'current');
  release = { tag_name: 'v0.1.2', assets: [{ ...dmg, name: dmg.name.replace('arm64', 'x64') }] };
  await updates.check();
  assert.equal(updates.state.stage, 'error');
  release.assets.push(dmg);
  await updates.check();
  assert.equal(updates.state.stage, 'available');
});

test('packaged native update downloads once and is ready to install on quit', async t => {
  const native = new EventEmitter();
  let done;
  const downloadPromise = new Promise(resolve => { done = resolve; });
  native.checkForUpdates = t.mock.fn(async () => {
    native.emit('update-available', { version: '0.1.2' });
    return { isUpdateAvailable: true, downloadPromise };
  });
  const updates = new Updates({ ...MAC, platform: 'win32', native }, () => {});

  const pending = updates.check();
  await updates.check();
  assert.equal(native.checkForUpdates.mock.callCount(), 1);
  assert.equal(native.autoDownload, true);
  assert.equal(native.autoInstallOnAppQuit, true);
  assert.equal(native.allowDowngrade, false);
  assert.equal(updates.state.stage, 'downloading');
  native.emit('download-progress', { percent: 44.7 });
  assert.equal(updates.state.progress, 45);
  native.emit('update-downloaded', { version: '0.1.2' });
  done();
  await pending;
  assert.equal(updates.state.stage, 'ready');
});

test('retry handles a rejected background download', async () => {
  const native = new EventEmitter();
  let fail = true;
  native.checkForUpdates = async () => {
    if (!fail) return { isUpdateAvailable: false };
    return { isUpdateAvailable: true, downloadPromise: Promise.reject(new Error('network')) };
  };
  const updates = new Updates({ ...MAC, platform: 'linux', native }, () => {});
  await updates.check();
  assert.equal(updates.state.stage, 'error');
  fail = false;
  await updates.check();
  assert.equal(updates.state.stage, 'current');
});
