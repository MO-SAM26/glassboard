const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('board', {
  platform: process.platform,           // 'win32' | 'darwin' | 'linux'
  mockCloud: process.env.GB_MOCK_CLOUD === '1',   // automated tests only
  load: () => ipcRenderer.invoke('board:load'),
  save: (json) => ipcRenderer.send('board:save', json),
  saveSync: (json) => ipcRenderer.sendSync('board:saveSync', json),
  backup: (json) => ipcRenderer.invoke('board:backup', json),
  win: (cmd) => ipcRenderer.send('win', cmd),
  onMaximized: (fn) => ipcRenderer.on('maximized', (_e, v) => fn(v)),
  getAutostart: () => ipcRenderer.invoke('autostart:get'),
  setAutostart: (on) => ipcRenderer.invoke('autostart:set', on),
  openExternal: (url) => ipcRenderer.send('open:external', url),

  // attachments
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  attBase: () => ipcRenderer.invoke('att:base'),
  importFiles: (paths) => ipcRenderer.invoke('att:import', paths),
  importBuffer: (name, bytes) => ipcRenderer.invoke('att:importBuffer', name, bytes),
  pickFiles: () => ipcRenderer.invoke('att:pick'),
  openAtt: (stored) => ipcRenderer.invoke('att:open', stored),
  attExists: (stored) => ipcRenderer.invoke('att:exists', stored),
  revealAtt: (stored) => ipcRenderer.send('att:reveal', stored),
  deleteAtt: (stored) => ipcRenderer.send('att:delete', stored),
});
