const { gt, valid } = require('semver');

const REPOSITORY = 'Olzhiro4ka/gladius-manager';
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

class Updates {
  constructor({ version, platform, arch, packaged, native, fetcher = fetch }, changed) {
    this.version = version;
    this.arch = arch;
    this.native = native;
    this.fetch = fetcher;
    this.changed = changed;
    this.manual = packaged && platform === 'darwin' && ['arm64', 'x64'].includes(arch);
    this.state = { stage: this.native || this.manual ? 'idle' : 'unavailable' };
    if (this.native) {
      this.native.autoDownload = true;
      this.native.autoInstallOnAppQuit = true;
      this.native.allowPrerelease = false;
      this.native.allowDowngrade = false;
      this.native.on('update-available', info => this.set('downloading', info.version));
      this.native.on('download-progress', ({ percent }) => {
        const progress = Math.min(100, Math.round(percent));
        if (this.state.stage === 'downloading' && Number.isFinite(progress) && progress !== this.state.progress) {
          this.set('downloading', this.state.version, progress);
        }
      });
      this.native.on('update-downloaded', info => this.set('ready', info.version));
      this.native.on('error', () => this.set('error'));
    }
  }

  set(stage, version, progress) {
    this.state = { stage, version, progress };
    this.changed();
  }

  start() {
    if (this.state.stage === 'unavailable') return;
    this.check();
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.request?.abort();
  }

  async check() {
    if (this.checking || ['unavailable', 'ready'].includes(this.state.stage)) return;
    this.checking = true;
    this.set('checking');
    try {
      if (this.native) {
        const result = await this.native.checkForUpdates();
        if (result?.isUpdateAvailable) {
          await result.downloadPromise;
        } else {
          this.set(result ? 'current' : 'unavailable');
        }
      } else {
        await this.checkMac();
      }
    } catch {
      if (!this.request?.signal.aborted) this.set('error');
    } finally {
      this.checking = false;
      this.request = undefined;
    }
  }

  async checkMac() {
    this.request = new AbortController();
    const response = await this.fetch(LATEST, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.any([this.request.signal, AbortSignal.timeout(10000)])
    });
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
    const release = await response.json();
    const version = typeof release.tag_name === 'string' && valid(release.tag_name);
    const newer = version && !release.draft && !release.prerelease && gt(version, this.version);
    if (!newer) {
      this.set('current');
      return;
    }
    const name = `gladius-manager-${version}-mac-${this.arch}.dmg`;
    if (!release.assets?.some(asset => asset.name === name && asset.state === 'uploaded' && asset.size > 0)) {
      throw new Error('GitHub has not published the Mac package yet');
    }
    this.set('available', version);
  }

  releaseUrl() {
    if (this.state.stage !== 'available') return RELEASES;
    return `${RELEASES}/tag/v${this.state.version}`;
  }

  install() {
    if (this.state.stage === 'ready') this.native.quitAndInstall();
  }
}

module.exports = { Updates };
