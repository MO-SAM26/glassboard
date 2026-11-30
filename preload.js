const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('board', {
  platform: process.platform,           // 'win32' | 'darwin' | 'linux'
  mockCloud: process.env.GB_MOCK_CLOUD === '1',   // automated tests only
  // boards: profile is 'guest' (signed out) or an account uid
  load: (profile) => ipcRenderer.invoke('board:load', profile),
  save: (profile, json) => ipcRenderer.send('board:save', profile, json),
  saveSync: (profile, json) => ipcRenderer.sendSync('board:saveSync', profile, json),
  backup: (label, json) => ipcRenderer.invoke('board:backup', label, json),
  getDevice: () => ipcRenderer.invoke('device:get'),
  setDevice: (patch) => ipcRenderer.invoke('device:set', patch),
  // updates
  version: () => ipcRenderer.invoke('app:version'),
  getUpdate: () => ipcRenderer.invoke('update:get'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdate: (fn) => ipcRenderer.on('update:state', (_e, s) => fn(s)),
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
  readAtt: (stored) => ipcRenderer.invoke('att:read', stored),
  writeAtt: (stored, bytes) => ipcRenderer.invoke('att:write', stored, bytes),
  revealAtt: (stored) => ipcRenderer.send('att:reveal', stored),
  deleteAtt: (stored) => ipcRenderer.send('att:delete', stored),
});
