// Renders the app icon with Electron and writes build/icon.png (1024) + build/icon.ico (16–256).
// Run: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const html = `<html><body style="margin:0;background:transparent">
<div style="width:1024px;height:1024px;display:grid;place-items:center">
 <div style="width:880px;height:880px;border-radius:200px;position:relative;overflow:hidden;
   background:linear-gradient(150deg,#ffffff 0%,#e9effb 55%,#d6e1f5 100%);
   box-shadow:inset 0 0 0 3px rgba(255,255,255,.9), 0 30px 60px rgba(30,40,80,.25)">
  <div style="position:absolute;inset:0;background:radial-gradient(circle,#1c1c1e 9px,transparent 10.5px) 22px 22px/88px 88px;opacity:.85"></div>
  <div style="position:absolute;left:150px;top:230px;width:580px;height:430px;border-radius:84px;background:rgba(255,255,255,.96);
     box-shadow:0 30px 60px rgba(20,30,60,.22), inset 0 0 0 2px rgba(255,255,255,1)">
   <div style="position:absolute;left:70px;top:78px;width:96px;height:96px;border-radius:50%;background:#007aff"></div>
   <div style="position:absolute;left:100px;top:96px;width:26px;height:50px;border:solid #fff;border-width:0 15px 15px 0;transform:rotate(45deg)"></div>
   <div style="position:absolute;left:206px;top:104px;width:300px;height:42px;border-radius:21px;background:#c7cdd8"></div>
   <div style="position:absolute;left:70px;top:252px;width:96px;height:96px;border-radius:50%;box-shadow:inset 0 0 0 12px #c7cdd8"></div>
   <div style="position:absolute;left:206px;top:278px;width:240px;height:42px;border-radius:21px;background:#dde1e8"></div>
  </div>
  <div style="position:absolute;right:120px;top:120px;width:150px;height:150px;border-radius:50%;background:#ff9500;
     box-shadow:0 14px 30px rgba(255,149,0,.45), inset 0 0 0 10px rgba(255,255,255,.35)"></div>
 </div>
</div></body></html>`;

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 500));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const big = img.resize({ width: 1024, height: 1024, quality: 'best' });
  const out = path.join(__dirname, '..', 'build');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), big.toPNG());

  // ICO with PNG-compressed entries
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = sizes.map((s) => big.resize({ width: s, height: s, quality: 'best' }).toPNG());
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    header.writeUInt8(s >= 256 ? 0 : s, e); header.writeUInt8(s >= 256 ? 0 : s, e + 1);
    header.writeUInt8(0, e + 2); header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(pngs[i].length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  });
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, ...pngs]));
  console.log('icon written');
  app.exit(0);
});
