const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const root = join(__dirname, '..');
for (const directory of ['app', 'examples', 'scripts', 'test']) {
  for (const file of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (!file.isFile() || !/\.(?:[cm]?js)$/.test(file.name)) continue;
    const result = spawnSync(process.execPath, ['--check', join(root, directory, file.name)], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = 1;
  }
}
