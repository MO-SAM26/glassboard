const { app, BrowserWindow, ipcMain, screen, nativeTheme, shell, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createStorage, PROFILE_RE } = require('./storage');
const { setupUpdates } = require('./updater');
const { keepGlassWhenInactive } = require('./glass');

const isMac = process.platform === 'darwin';
const dataDir = () => app.getPath('userData');
const boundsFile = () => path.join(dataDir(), 'window.json');

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeJSON(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data));
  fs.renameSync(tmp, file);
}

let win;

function createWindow() {
  // Light glass so the black dot grid reads clearly
  nativeTheme.themeSource = 'light';

  const wa = screen.getPrimaryDisplay().workArea;
  const width = Math.round(wa.width / 2);
  const height = wa.height;
  const saved = readJSON(boundsFile());
  const b = saved && saved.width ? saved : { x: wa.x + wa.width - width, y: wa.y, width, height };

  // Frosted glass: acrylic on Windows 11, native vibrancy on macOS
  const glass = isMac
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 15 }, vibrancy: 'under-window', visualEffectState: 'active', transparent: true }
    : { titleBarStyle: 'hidden', backgroundMaterial: 'acrylic' };

  win = new BrowserWindow({
    ...b,
    minWidth: 380,
    minHeight: 300,
    title: 'GlassBoard',
    backgroundColor: '#00000000',
    ...glass,
    alwaysOnTop: false,               // behaves like a normal window: never floats over other apps
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',   // timer chime can play without a click
      backgroundThrottling: false,   // it sits behind other windows: keep syncing and timers on time
    },
  });

  if (!isMac) keepGlassWhenInactive(win);   // stay frosted when another window is in front

  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => win.show());

  // links (e.g. Firebase setup pages) open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  const saveBounds = () => {
    if (!win.isMaximized() && !win.isMinimized()) {
      try { writeJSON(boundsFile(), win.getBounds()); } catch {}
    }
  };
  win.on('moved', saveBounds);
  win.on('resized', saveBounds);
  win.on('close', saveBounds);
  win.on('focus', () => win.flashFrame(false));
  win.on('maximize', () => win.webContents.send('maximized', true));
  win.on('unmaximize', () => win.webContents.send('maximized', false));
  win.on('closed', () => { win = null; });
}

// ---------- boards: one per account, plus the "this computer only" board (see storage.js) ----------
const store = createStorage(dataDir());
const profileOk = (p) => p === 'guest' || PROFILE_RE.test(String(p));
ipcMain.handle('board:load', (_e, profile) => (profileOk(profile) ? store.load(profile) : null));
ipcMain.on('board:save', (_e, profile, json) => { if (profileOk(profile)) try { store.save(profile, json); } catch {} });
ipcMain.on('board:saveSync', (e, profile, json) => {
  if (profileOk(profile)) try { store.save(profile, json); } catch {}
  e.returnValue = true;
});
ipcMain.handle('board:backup', (_e, label, json) => store.backup(String(label).replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'copy', json));
ipcMain.handle('device:get', () => store.getDevice());
ipcMain.handle('device:set', (_e, patch) => {
  const ok = {};
  if (patch && 'lastUid' in patch) ok.lastUid = patch.lastUid && PROFILE_RE.test(patch.lastUid) ? patch.lastUid : null;
  if (patch && patch.offeredImport && typeof patch.offeredImport === 'object') ok.offeredImport = patch.offeredImport;
  return store.setDevice(ok);
});

// ---------- attachments: copied into the app's own folder so they survive moves/deletes of the original ----------
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico', 'jfif', 'heic']);
function attDir() {
  const d = path.join(dataDir(), 'attachments');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const attPath = (stored) => path.join(attDir(), path.basename(String(stored))); // never leave the folder
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const safeName = (n) => String(n).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) || 'file';

function describe(id, name, stored, size) {
  const ext = (path.extname(name).slice(1) || '').toLowerCase();
  return { id, name, stored, ext, size, image: IMAGE_EXT.has(ext) && ext !== 'heic' };
}
function importFile(src) {
  const st = fs.statSync(src);
  if (!st.isFile()) return null;
  const id = newId();
  const name = path.basename(src);
  const stored = `${id}-${safeName(name)}`;
  fs.copyFileSync(src, attPath(stored));
  return describe(id, name, stored, st.size);
}
const importAll = (paths) => (paths || []).map((p) => { try { return importFile(p); } catch { return null; } }).filter(Boolean);

ipcMain.handle('att:base', () => pathToFileURL(attDir()).href + '/');
ipcMain.handle('att:import', (_e, paths) => importAll(paths));
ipcMain.handle('att:importBuffer', (_e, name, bytes) => {
  const id = newId();
  const stored = `${id}-${safeName(name)}`;
  const buf = Buffer.from(bytes);
  fs.writeFileSync(attPath(stored), buf);
  return describe(id, name, stored, buf.length);
});
ipcMain.handle('att:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : importAll(r.filePaths);
});
ipcMain.handle('att:exists', (_e, stored) => fs.existsSync(attPath(stored)));
// shared lists: read a file to upload it, and save a file another member shared (size-capped)
const SHARE_MAX = 10 * 1024 * 1024;
ipcMain.handle('att:read', (_e, stored) => {
  const p = attPath(stored);
  if (!fs.existsSync(p) || fs.statSync(p).size > SHARE_MAX) return null;
  return fs.readFileSync(p);
});
ipcMain.handle('att:write', (_e, stored, bytes) => {
  const buf = Buffer.from(bytes);
  if (buf.length > SHARE_MAX) return false;
  const p = attPath(stored);
  fs.writeFileSync(p + '.part', buf);
  fs.renameSync(p + '.part', p);
  return true;
});
ipcMain.handle('att:open', (_e, stored) => shell.openPath(attPath(stored)));
ipcMain.on('att:reveal', (_e, stored) => shell.showItemInFolder(attPath(stored)));
ipcMain.on('att:delete', (_e, stored) => { try { fs.rmSync(attPath(stored), { force: true }); } catch {} });

ipcMain.on('open:external', (_e, url) => { if (/^https:\/\//i.test(String(url))) shell.openExternal(url); });

ipcMain.on('win', (_e, cmd) => {
  if (!win) return;
  if (cmd === 'min') win.minimize();
  else if (cmd === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (cmd === 'close') win.close();
  else if (cmd === 'flash') {
    if (win.isFocused()) return;
    if (isMac) app.dock?.bounce('informational'); else win.flashFrame(true);
  }
  else if (cmd === 'focus') { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});

ipcMain.handle('app:version', () => require('./package.json').version || app.getVersion());
ipcMain.handle('autostart:get', () => ({
  available: app.isPackaged,
  enabled: app.isPackaged ? app.getLoginItemSettings().openAtLogin : false,
}));
ipcMain.handle('autostart:set', (_e, on) => {
  if (!app.isPackaged) return false;
  app.setLoginItemSettings({ openAtLogin: !!on });
  return app.getLoginItemSettings().openAtLogin;
});

if (process.platform === 'win32') app.setAppUserModelId('GlassBoard');   // lets Windows show timer notifications

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    // macOS needs a menu bar for Cmd+C / Cmd+V / Cmd+Q to work
    if (isMac) Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    try { store.migrate(); } catch (e) { console.warn('storage migration failed', e); }
    createWindow();
    setupUpdates(() => win);
  });
  app.on('activate', () => { if (!win) createWindow(); });          // macOS: click the Dock icon to reopen
  app.on('window-all-closed', () => { if (!isMac) app.quit(); });   // macOS apps stay in the Dock
}
