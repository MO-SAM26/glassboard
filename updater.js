'use strict';
// App updates.
//  - Every install checks GitHub Releases at start and every 4 hours.
//  - Windows (installed with GlassBoard-Windows-Setup.exe): the update downloads in the background and
//    installs when you click "Restart to update" (or the next time you quit). Uses electron-updater,
//    which checks the download against the sha512 published with the release.
//  - Mac, and copies not installed with the Setup.exe: you're told a new version exists and the button
//    downloads it (macOS only allows silent self-updates for apps signed with a paid Apple certificate).
// The renderer gets one state object over 'update:state' and can ask to 'update:check' / 'update:install'.
const { app, ipcMain, shell, net } = require('electron');
const fs = require('fs');
const path = require('path');

const REPO = 'MO-SAM26/glassboard';
const PAGE = `https://github.com/${REPO}/releases/latest`;
const ASSET = { darwin: 'GlassBoard-Mac.dmg', win32: 'GlassBoard-Windows-Setup.exe' };
const EVERY = 4 * 60 * 60 * 1000;

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  return 0;
}

function setupUpdates(getWin) {
  const state = { current: require('./package.json').version || app.getVersion(), status: 'idle', latest: null, notes: '', url: PAGE, auto: false, progress: 0, error: null };
  const send = () => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('update:state', state); };
  const set = (patch) => { Object.assign(state, patch); send(); };

  // electron-updater only works for apps installed by the NSIS Setup.exe (it ships app-update.yml)
  let auto = null;
  if (process.platform === 'win32' && app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    try {
      auto = require('electron-updater').autoUpdater;
      auto.autoDownload = true;
      auto.autoInstallOnAppQuit = true;
      auto.on('update-available', (i) => set({ status: 'downloading', latest: i.version, notes: String(i.releaseNotes || ''), auto: true }));
      auto.on('download-progress', (p) => set({ progress: Math.round(p.percent || 0) }));
      auto.on('update-downloaded', (i) => set({ status: 'ready', latest: i.version, auto: true, progress: 100 }));
      auto.on('update-not-available', () => set({ status: 'current' }));
      auto.on('error', (e) => { console.warn('auto update failed', e?.message); auto = null; check(); });  // fall back to "download" link
    } catch (e) { console.warn('electron-updater unavailable', e?.message); auto = null; }
  }

  async function check() {
    if (!app.isPackaged && !process.env.GB_UPDATE_TEST) return;   // no update nagging while developing
    if (auto) { try { await auto.checkForUpdates(); } catch {} return; }
    try {
      const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GlassBoard-App' },
      });
      if (!r.ok) return;
      const j = await r.json();
      const latest = String(j.tag_name || '').replace(/^v/, '');
      if (!latest) return;
      const asset = (j.assets || []).find((a) => a.name === ASSET[process.platform]);
      if (cmpVersion(state.current, latest) < 0) set({ status: 'available', latest, notes: j.body || '', url: asset?.browser_download_url || j.html_url || PAGE, auto: false });
      else set({ status: 'current', latest });
    } catch { /* offline: try again later */ }
  }

  ipcMain.handle('update:get', () => state);
  ipcMain.handle('update:check', async () => { await check(); return state; });
  ipcMain.on('update:install', () => {
    if (auto && state.status === 'ready') { setImmediate(() => auto.quitAndInstall(false, true)); return; }
    shell.openExternal(state.url && /^https:\/\//.test(state.url) ? state.url : PAGE);
  });

  setTimeout(check, 8000);
  setInterval(check, EVERY);
  return { check, state };
}

module.exports = { setupUpdates, cmpVersion };
