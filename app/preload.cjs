const { contextBridge, ipcRenderer } = require('electron');

const channels = [
  'model', 'site', 'account-file', 'account-add', 'account-retry', 'choose-bot', 'bot-example',
  'bot-add', 'bot-remove', 'start', 'stop', 'catalog', 'replay', 'stats', 'copy-id',
  'ee-project', 'ee-open-project', 'ee-choose-project', 'ee-task', 'ee-replay', 'ee-start', 'ee-stop', 'ee-status',
  'update-check', 'update-open', 'update-install', 'bot-prefer', 'season-save', 'archive-import',
  'history-page', 'history-recent', 'archive-page', 'history-stats', 'archive-rankings',
  'archive-rating', 'archive-reports', 'history-elo'
];

const api = Object.fromEntries(channels.map(channel => [channel, async args => {
  const { value, error } = await ipcRenderer.invoke(`manager:${channel}`, args);
  if (error) throw new Error(error);
  return value;
}]));

api.onChange = callback => ipcRenderer.on('manager:changed', () => callback());
contextBridge.exposeInMainWorld('manager', api);
