const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  addMagnet: (uri) => ipcRenderer.invoke('add-magnet', uri),
  addBuffer: (buf) => ipcRenderer.invoke('add-buffer', buf),
  addFile: () => ipcRenderer.invoke('add-file'),
  pause: (hash) => ipcRenderer.invoke('pause', hash),
  resume: (hash) => ipcRenderer.invoke('resume', hash),
  remove: (hash) => ipcRenderer.invoke('remove', hash),
  setFile: (hash, index, selected) => ipcRenderer.invoke('set-file', { hash, index, selected }),
  stats: () => ipcRenderer.invoke('stats'),
  play: (hash, index) => ipcRenderer.invoke('play', { hash, index }),
  streamUrl: (hash, index) => ipcRenderer.invoke('stream-url', { hash, index }),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  copy: (text) => ipcRenderer.invoke('copy', text),
  seed: (kind) => ipcRenderer.invoke('seed', kind),
  settingsGet: () => ipcRenderer.invoke('settings-get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings-set', patch),
  browseDir: () => ipcRenderer.invoke('browse-dir'),
  about: () => ipcRenderer.invoke('about'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  onTorrents: (cb) => ipcRenderer.on('torrents', (_e, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('log', (_e, msg) => cb(msg)),
});
