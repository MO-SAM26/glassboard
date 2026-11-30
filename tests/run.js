// GlassBoard end-to-end tests:  npm test   (runs the real app pages in Electron)
//
// Each "device" is an app window with its own storage folder (like a separate computer). All windows
// share the localStorage stand-in for Firebase (src/cloud-mock.js), so they sync with each other the
// way real devices sync through Firestore. Nothing touches your real board or the real cloud.
process.env.GB_MOCK_CLOUD = '1';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorage } = require('../storage');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'glassboard-test-'));
app.setPath('userData', path.join(TMP, 'electron'));

// ---------- the main-process side, one storage folder per device ----------
const devices = new Map();   // webContents id -> { name, store }
const dev = (e) => devices.get(e.sender.id);
ipcMain.handle('board:load', (e, p) => dev(e).store.load(p));
ipcMain.on('board:save', (e, p, j) => dev(e).store.save(p, j));
ipcMain.on('board:saveSync', (e, p, j) => { dev(e).store.save(p, j); e.returnValue = true; });
ipcMain.handle('board:backup', (e, label, j) => dev(e).store.backup(label, j));
ipcMain.handle('device:get', (e) => dev(e).store.getDevice());
ipcMain.handle('device:set', (e, patch) => dev(e).store.setDevice(patch));
ipcMain.handle('app:version', () => '1.3.0');
ipcMain.handle('update:get', () => ({ current: '1.3.0', status: 'idle' }));
ipcMain.handle('update:check', () => ({ current: '1.3.0', status: 'current' }));
ipcMain.on('update:install', () => {});
ipcMain.on('win', () => {});
ipcMain.on('open:external', () => {});
ipcMain.handle('autostart:get', () => ({ available: false, enabled: false }));
ipcMain.handle('att:base', () => 'file:///nowhere/');
// each device has its own attachments folder (like a separate computer)
const attDirOf = (e) => { const d = path.join(TMP, dev(e).name, 'attachments'); fs.mkdirSync(d, { recursive: true }); return d; };
const attFile = (e, stored) => path.join(attDirOf(e), path.basename(String(stored)));
ipcMain.handle('att:exists', (e, s) => fs.existsSync(attFile(e, s)));
ipcMain.handle('att:read', (e, s) => (fs.existsSync(attFile(e, s)) ? fs.readFileSync(attFile(e, s)) : null));
ipcMain.handle('att:write', (e, s, bytes) => { fs.writeFileSync(attFile(e, s), Buffer.from(bytes)); return true; });
ipcMain.on('att:delete', (e, s) => { try { fs.rmSync(attFile(e, s), { force: true }); } catch {} });
ipcMain.handle('att:importBuffer', (e, name, bytes) => {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const stored = id + '-' + name;
  fs.writeFileSync(attFile(e, stored), Buffer.from(bytes));
  const ext = path.extname(name).slice(1).toLowerCase();
  return { id, name, stored, ext, size: bytes.length, image: ext === 'png' };
});
const attBytes = (D, stored) => { const p = path.join(TMP, D.name, 'attachments', path.basename(stored)); return fs.existsSync(p) ? fs.readFileSync(p) : null; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, info) => { results.push({ name, ok: !!ok, info }); console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok || info === undefined ? '' : '\n       ' + JSON.stringify(info))); };
const section = (s) => console.log('\n' + s);

async function device(name, x, seed) {
  const store = createStorage(path.join(TMP, name));
  if (seed) seed(store);
  store.migrate();
  const w = new BrowserWindow({ x, y: 20, width: 900, height: 700, show: !process.env.CI_HIDE,
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, backgroundThrottling: false } });
  devices.set(w.webContents.id, { name, store });
  const errs = [];
  w.webContents.on('console-message', (_e, lvl, msg, line, src) => { if (lvl >= 3) errs.push(msg + ' @' + (src || '').split('/').pop() + ':' + line); });
  const D = {
    name, w, store, errs,
    js: (c) => w.webContents.executeJavaScript(c),
    load: async () => { await w.loadFile(path.join(ROOT, 'index.html')); await sleep(1500); },
    titles: async () => JSON.parse(await w.webContents.executeJavaScript(`JSON.stringify(state.tasks.map(t=>t.title).sort())`)),
    cards: () => w.webContents.executeJavaScript(`document.querySelectorAll('.card').length`),
    signIn: async (email) => { await D.js(`Cloud.signIn(${JSON.stringify(email)}, 'secret1')`); await sleep(1500); },
    signOutViaUI: async () => {
      await D.js(`document.getElementById('btn-account').click()`); await sleep(300);
      await D.js(`document.querySelector('#account-sheet [data-act=out]').click()`); await sleep(1500);
    },
    addBlock: async (title, items) => { await D.js(`(()=>{ const t=createTask(80+Math.random()*300, 80+Math.random()*200, ${JSON.stringify(items)}.map(x=>newItem(x))); t.title=${JSON.stringify(title)}; cards.get(t.id).querySelector('.title').textContent=t.title; refresh(t); return t.id; })()`); },
  };
  await D.load();
  return D;
}

function seedAccounts(D) {
  return D.js(`(()=>{ localStorage.clear();
    const acc = {}, users = {};
    for (const [uid, email, name, persona] of [['u_alice','alice@school.edu','Alice',{style:'emoji',seed:'a'}], ['u_jordan','jlee@school.edu','Jordan Lee',{style:'pixel',seed:'j'}]]) {
      acc[email] = { uid, password: 'secret1', name }; users[uid] = { email, name, nameLower: name.toLowerCase(), persona };
    }
    localStorage.setItem('mock:accounts', JSON.stringify(acc)); localStorage.setItem('mock:users', JSON.stringify(users));
    localStorage.setItem('mock:meta:admins', JSON.stringify({ emails: ['alice@school.edu'] }));
    sessionStorage.clear(); })()`);
}

app.whenReady().then(async () => {
  try {
    // ======================================================================================
    section('Storage (storage.js)');
    {
      const s = createStorage(path.join(TMP, 'migr'));
      s.save('guest', JSON.stringify({ tasks: [{ id: 'x', title: 'from 1.2' }], links: [], sync: { uid: 'u_abc', base: {} } }));
      const moved = s.migrate();
      check('1.2 board stamped with an account moves into that account', moved === 'u_abc' && s.load('u_abc').tasks[0].title === 'from 1.2');
      check('...and the "this computer" board is emptied', s.load('guest').tasks.length === 0);
      check('...and a backup was kept', fs.readdirSync(path.join(TMP, 'migr', 'backups')).length === 1);
      check('...and it opens for that account next start', s.getDevice().lastUid === 'u_abc');
      const s2 = createStorage(path.join(TMP, 'migr2'));
      s2.save('guest', JSON.stringify({ tasks: [{ id: 'y', title: 'from 1.1' }], links: [] }));
      check('1.1 board (no account) stays the "this computer" board', s2.migrate() === null && s2.load('guest').tasks.length === 1);
      let threw = false; try { s.save('../evil', '{}'); } catch { threw = true; }
      check('bad profile ids are refused (no writing outside the folder)', threw);
    }

    // ======================================================================================
    section('Accounts never see each other\'s boards');
    const mac = await device('mac', 920, (st) => st.save('guest', JSON.stringify({ tasks: [
      { id: 'g1', x: 40, y: 40, w: 260, title: 'Old note 1', items: [{ id: 'i1', text: 'a', done: false }], attachments: [], color: 0 },
      { id: 'g2', x: 340, y: 40, w: 260, title: 'Old note 2', items: [{ id: 'i2', text: 'b', done: false }], attachments: [], color: 1 },
    ], links: [{ id: 'k', from: 'g1', to: 'g2' }], timers: [] })));
    await seedAccounts(mac);
    check('signed out: this computer\'s board is shown', JSON.stringify(await mac.titles()) === '["Old note 1","Old note 2"]');

    await mac.js(`window.__asked = 0; blockHooks.askImport = async (n) => { window.__asked = n; return true; }; 0`);
    await mac.signIn('alice@school.edu');
    check('first sign-in asks to move this computer\'s blocks into the account', (await mac.js('window.__asked')) === 2);
    check('...and moves them (with their arrow)', JSON.stringify(await mac.titles()) === '["Old note 1","Old note 2"]' && (await mac.js('state.links.length')) === 1);
    check('...leaving the "this computer" board empty', (mac.store.load('guest').tasks || []).length === 0);
    await mac.addBlock('Alice private', ['secret task']);
    await sleep(800);

    await mac.signOutViaUI();
    check('after sign-out, none of Alice\'s blocks are visible', (await mac.titles()).length === 0 && (await mac.cards()) === 0, await mac.titles());

    await mac.js(`window.__asked = 0; Cloud.signUp('Test User', 'test@school.edu', 'secret1')`); await sleep(1600);
    check('a brand-new account starts with an empty board', (await mac.titles()).length === 0, await mac.titles());
    check('...and is not asked to import anything', (await mac.js('window.__asked')) === 0);
    await mac.addBlock('Test user block', ['x']);
    await sleep(800);

    await mac.signOutViaUI();
    await mac.signIn('alice@school.edu');
    check('Alice signs back in: exactly her blocks', JSON.stringify(await mac.titles()) === '["Alice private","Old note 1","Old note 2"]', await mac.titles());

    const win = await device('win', 0);
    await win.js(`sessionStorage.clear(); 0`);
    await win.signIn('alice@school.edu');
    await sleep(800);
    check('Alice on a second device gets her board (and not the test account\'s)', JSON.stringify(await win.titles()) === '["Alice private","Old note 1","Old note 2"]', await win.titles());
    check('...including the arrow', (await win.js('state.links.length')) === 1);

    // ======================================================================================
    section('Live sync between two devices of the same account');
    const t0 = Date.now();
    await win.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Old note 1'); t.title='Renamed on Windows'; cards.get(t.id).querySelector('.title').textContent=t.title; refresh(t); })()`);
    let ms = null;
    for (let i = 0; i < 60; i++) { await sleep(50); if ((await mac.titles()).includes('Renamed on Windows')) { ms = Date.now() - t0; break; } }
    check(`title edit reaches the other device (${ms} ms)`, ms !== null && ms < 2000);

    await mac.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Old note 2'); t.items[0].done=true; t.x=123; refresh(t); updateCard(t); })()`);
    await sleep(900);
    check('tick + move reach the other device', await win.js(`(()=>{const t=state.tasks.find(t=>t.title==='Old note 2'); return t.items[0].done===true && t.x===123 && cards.get(t.id).style.left==='123px';})()`));

    await win.js(`(()=>{ const el=cards.get(state.tasks.find(t=>t.title==='Alice private').id).querySelector('.title'); el.focus(); })()`);
    await mac.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Alice private'); t.items[0].text='changed while you type'; refresh(t); })()`);
    await sleep(800);
    const during = await win.js(`state.tasks.find(t=>t.title==='Alice private').items[0].text`);
    await win.js(`document.activeElement.blur(); 0`); await sleep(700);
    const after = await win.js(`state.tasks.find(t=>t.title==='Alice private').items[0].text`);
    check('a change waits while you are typing in that block, then applies', during === 'secret task' && after === 'changed while you type', { during, after });

    await win.js(`(()=>{ const t=createTask(500,300,[newItem('Timer test')]); t.title='Made on Windows'; refresh(t); state.timers.push({id:'tm1',label:'Focus',duration:600000,remaining:600000,endAt:Date.now()+600000,status:'running'}); window.renderTimers(); save(); })()`);
    await sleep(900);
    check('new block and timer reach the other device', (await mac.titles()).includes('Made on Windows') && (await mac.js(`state.timers.some(t=>t.label==='Focus')`)));

    await mac.js(`window.confirm=()=>true; deleteTask(state.tasks.find(t=>t.title==='Made on Windows').id); state.timers=[]; window.renderTimers(); save();`);
    await sleep(900);
    check('delete (block + timer) reaches the other device', !(await win.titles()).includes('Made on Windows') && (await win.js('state.timers.length')) === 0);

    // ======================================================================================
    section('Shared lists across your devices');
    await win.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Alice private'); const ti=cards.get(t.id).querySelector('.title'); ti.focus(); const r=document.createRange(); r.selectNodeContents(ti); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
    win.w.webContents.insertText(' @jo'); await sleep(500);
    for (const type of ['keyDown', 'char', 'keyUp']) win.w.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' });
    await sleep(1200);
    await win.js(`document.activeElement.blur(); 0`); await sleep(1000);
    const sw = JSON.parse(await win.js(`JSON.stringify(state.tasks.filter(t=>t.shared).map(t=>t.id))`));
    const sm = JSON.parse(await mac.js(`JSON.stringify(state.tasks.filter(t=>t.shared).map(t=>({id:t.id, n:t.items.length})))`));
    check('sharing a block keeps one block, with the standard id', sw.length === 1 && sw[0].startsWith('sh-'), sw);
    check('...and it shows exactly once on your other device, with its tasks', sm.length === 1 && sm[0].id === sw[0] && sm[0].n === 1, sm);

    const jordan = await device('jordan', 460);
    await jordan.js(`sessionStorage.clear(); 0`);
    await jordan.signIn('jlee@school.edu');
    await sleep(800);
    const jl = JSON.parse(await jordan.js(`JSON.stringify(state.tasks.filter(t=>t.shared).map(t=>({id:t.id, owner:t.shared.owner})))`));
    check('the classmate sees the shared list once', jl.length === 1 && jl[0].id === sw[0] && jl[0].owner === 'alice@school.edu', jl);
    check('...but none of Alice\'s private blocks', (await jordan.titles()).length === 1, await jordan.titles());
    check('a non-admin has no admin dashboard', (await jordan.js('GBAdmin.isAdmin')) === false);
    await sleep(2600);   // let Jordan's copy check in once
    await jordan.js(`(()=>{ const t=state.tasks.find(t=>t.shared); t.items[0].done=true; refresh(t); })()`);
    await sleep(1000);
    check('the classmate\'s tick shows on both of Alice\'s devices', await win.js(`state.tasks.find(t=>t.shared).items[0].doneBy==='jlee@school.edu'`) && await mac.js(`state.tasks.find(t=>t.shared).items[0].done===true`));

    // ======================================================================================
    section('Working together: chat, dates, poll, I\'m out, notifications');
    const SH = `state.tasks.find(t=>t.shared)`;
    const notified = () => win.js(`GBCollab._stats.notified`);
    let n0 = await notified();
    await jordan.js(`(()=>{ cards.get(${SH}.id).querySelector('.chat-btn').click(); const i=document.querySelector('.chat textarea'); i.value='I can do Thursday'; document.querySelector('.chat .ch-form').requestSubmit(); })()`);
    await sleep(900);
    check('a chat message reaches the other members, with who sent it', await win.js(`(()=>{ const t=${SH}; return cards.get(t.id).querySelector('.chat-btn .badge').textContent==='1'; })()`) && (await mac.js(`[...document.querySelectorAll('.chat-btn .badge')].some(b=>!b.hidden && b.textContent==='1')`)));
    check('...and plays the notification for them', (await notified()) === n0 + 1, { n0, now: await notified(), last: await win.js('GBCollab._stats.last') });
    await win.js(`cards.get(${SH}.id).querySelector('.chat-btn').click(); 0`); await sleep(300);
    check('opening the chat shows the message with the sender\'s name and clears the badge', await win.js(`(()=>{ const m=document.querySelector('.chat .ch-msg:not(.mine)'); return !!m && m.querySelector('.ch-name').textContent==='Jordan Lee' && m.querySelector('.ch-text').textContent==='I can do Thursday' && cards.get(${SH}.id).querySelector('.chat-btn .badge').hidden; })()`));
    await win.js(`(()=>{ const i=document.querySelector('.chat textarea'); i.value='Great, see you then'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`);
    await sleep(900);
    check('a reply sent with Enter reaches the classmate', await jordan.js(`[...document.querySelectorAll('.chat .ch-msg:not(.mine) .ch-text')].some(e=>e.textContent==='Great, see you then')`));
    await jordan.js(`(()=>{ const m=[...document.querySelectorAll('.chat .ch-msg.mine')].pop(); m.querySelector('[data-a=edit]').click(); const e=document.querySelector('.chat .ch-edit'); e.value='I can do Thursday after 1'; e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`);
    await sleep(900);
    check('editing your own message updates it for everyone (marked edited)', await win.js(`(()=>{ const m=document.querySelector('.chat .ch-msg:not(.mine)'); return m.querySelector('.ch-text').textContent==='I can do Thursday after 1' && m.querySelector('.ch-meta').textContent.includes('edited'); })()`));
    await jordan.js(`(()=>{ const i=document.querySelector('.chat textarea'); i.value='Bring the gel'; document.querySelector('.chat .ch-form').requestSubmit(); })()`);
    await sleep(900);
    await win.js(`(()=>{ const m=[...document.querySelectorAll('.chat .ch-msg:not(.mine)')].find(m=>m.querySelector('.ch-text').textContent==='Bring the gel'); m.querySelector('[data-a=task]').click(); })()`);
    await sleep(900);
    check('"+ Task" turns a message into a task on the list, for everyone', await jordan.js(`${SH}.items.some(i=>i.text==='Bring the gel')`));
    await jordan.js(`(()=>{ window.confirm=()=>true; const m=[...document.querySelectorAll('.chat .ch-msg.mine')].find(m=>m.querySelector('.ch-text').textContent==='Bring the gel'); m.querySelector('[data-a=del]').click(); })()`);
    await sleep(900);
    check('deleting your own message removes it for everyone', !(await win.js(`[...document.querySelectorAll('.chat .ch-text')].some(e=>e.textContent==='Bring the gel')`)));
    check('only your own messages can be edited or deleted', await win.js(`!document.querySelector('.chat .ch-msg:not(.mine) [data-a=edit]') && !!document.querySelector('.chat .ch-msg.mine [data-a=edit]')`));

    // dates + poll, picked with the date picker
    await win.js(`(()=>{ cards.get(${SH}.id).querySelector('.when-chip').click(); document.querySelector('#when-pop [data-m=days]').click(); const ds=[...document.querySelectorAll('#when-pop .wp-grid .d')].slice(-3); ds.forEach(d=>document.querySelector('#when-pop [data-d="'+d.dataset.d+'"]').click()); document.querySelector('#when-pop [data-a=poll]').click(); })()`); await sleep(300);
    fs.writeFileSync(path.join(__dirname, 'collab-picker.png'), (await win.w.webContents.capturePage()).toPNG());
    await win.js(`document.querySelector('#when-pop [data-a=cancel]').click(); 0`);
    await win.js(`(()=>{ cards.get(${SH}.id).querySelector('.when-chip').click(); })()`); await sleep(150);
    await win.js(`(()=>{ const p=document.getElementById('when-pop'); p.querySelector('[data-m=days]').click(); const ds=[...p.querySelectorAll('.wp-grid .d')].slice(-2); ds.forEach(d=>document.getElementById('when-pop').querySelector('[data-d="'+d.dataset.d+'"]').click()); document.getElementById('when-pop').querySelector('[data-a=poll]').click(); document.getElementById('when-pop').querySelector('[data-a=done]').click(); })()`);
    await sleep(1000);
    const jw = JSON.parse(await jordan.js(`JSON.stringify({when:${SH}.when, poll:${SH}.poll, cells:document.querySelectorAll('.poll .pc').length, chip:cards.get(${SH}.id).querySelector('.when-chip').textContent})`));
    check('picking days with "ask everyone" shows the dates and a poll on the classmate\'s block', jw.when?.mode === 'days' && jw.when.days.length === 2 && jw.poll?.on && jw.cells === 6 && jw.chip.length > 4, jw);
    n0 = await notified();
    await jordan.js(`document.querySelector('.poll .pc').click(); 0`);
    await sleep(1200);
    const votes = JSON.parse(await win.js(`JSON.stringify(${SH}.shared.votes)`));
    check('the classmate\'s answer shows up, and the best time is marked', (votes['jlee@school,edu'] || []).length === 1 && await win.js(`!!document.querySelector('.poll .pc.best')`), votes);
    check('...and notifies the owner', (await notified()) > n0);
    fs.writeFileSync(path.join(__dirname, 'collab-poll.png'), (await jordan.w.webContents.capturePage()).toPNG());
    await win.js(`document.querySelector('.poll .lock').click(); 0`);
    await sleep(1000);
    check('the owner locks in the best time: it becomes the date for everyone', await jordan.js(`${SH}.when?.mode==='due' && !${SH}.poll && !document.querySelector('.poll .pc')`));

    // I'm out
    n0 = await notified();
    await jordan.js(`document.querySelector('.members .out-btn').click(); 0`);
    await sleep(1000);
    check('"I\'m out" shows on everyone\'s copy (faded chip) and in the chat', await win.js(`${SH}.shared.out.includes('jlee@school.edu') && !!document.querySelector('.members .chip.out') && !!document.querySelector('.chat .ch-sys.out')`));
    check('...and notifies the others', (await notified()) > n0);
    await jordan.js(`document.querySelector('.members .out-btn.back').click(); 0`);
    await sleep(1000);
    check('"I\'m back" undoes it', await win.js(`!${SH}.shared.out.includes('jlee@school.edu') && !document.querySelector('.members .chip.out')`));

    // mute
    await win.js(`document.getElementById('btn-bell').click(); 0`);
    n0 = await notified();
    await jordan.js(`(()=>{ const t=${SH}; t.items[0].done=!t.items[0].done; refresh(t); })()`);
    await sleep(1000);
    check('muted: no sound or notification', (await notified()) === n0 && (await win.js('GBCollab.muted')) === true);
    await win.js(`document.getElementById('btn-bell').click(); 0`);
    check('...and the setting is remembered', (await win.js(`localStorage.getItem('gb-muted')`)) === '0');

    // files on a shared list
    const pdf = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 256));
    n0 = await notified();
    const up = JSON.parse(await win.js(`(async()=>{ const t=${SH}; const a=await window.board.importBuffer('Western-Blotting.pdf', new Uint8Array(${JSON.stringify([...pdf])})); addAtts(t,[a]); return JSON.stringify(a); })()`));
    await sleep(1500);
    const jf = JSON.parse(await jordan.js(`JSON.stringify(${SH}.attachments)`));
    const jbytes = attBytes(jordan, up.stored);
    check('a PDF attached to a shared list reaches the classmate', jf.length === 1 && jf[0].name === 'Western-Blotting.pdf' && jf[0].shared && jf[0].parts === 3, jf);
    check('...and is downloaded to their computer, byte for byte', !!jbytes && jbytes.equals(pdf), jbytes && jbytes.length);
    check('...and to your other device', !!attBytes(mac, up.stored) && attBytes(mac, up.stored).equals(pdf));
    check('...and shows as a normal file card (not "on your other computer")', await jordan.js(`(()=>{ const r=cards.get(${SH}.id).querySelector('.att-file'); return !!r && !r.classList.contains('missing') && r.querySelector('.fname').textContent==='Western-Blotting.pdf'; })()`));
    await jordan.js(`(async()=>{ const t=${SH}; const a=await window.board.importBuffer('gel.png', new Uint8Array([137,80,78,71,1,2,3])); addAtts(t,[a]); })()`);
    await sleep(1500);
    check('a file the classmate adds reaches the owner, with a notification', (await win.js(`${SH}.attachments.filter(a=>a.shared).length`)) === 2 && (await notified()) > n0 && /shared a file/.test(await win.js('GBCollab._stats.last?.title || ""')), await win.js('JSON.stringify(GBCollab._stats.last)'));
    await jordan.js(`(()=>{ const t=${SH}; removeAtt(t, t.attachments.find(a=>a.name==='Western-Blotting.pdf')); })()`);
    await sleep(1500);
    check('removing a file removes it for everyone, and its downloaded copy', !(await win.js(`${SH}.attachments.some(a=>a.name==='Western-Blotting.pdf')`)) && !attBytes(mac, up.stored) && !(await win.js(`Object.keys(localStorage).some(k=>k.includes('${up.id}'))`)));
    await win.js(`(()=>{ addAtts(${SH}, [{ id:'big1', name:'huge.zip', stored:'big1-huge.zip', ext:'zip', size: 11*1024*1024 }]); })()`);
    await sleep(1200);
    check('a file over 10 MB stays on your computer, and says so', await win.js(`cards.get(${SH}.id).querySelector('.att-file[data-id=big1] .fsize').textContent.includes('Only you')`) && !(await jordan.js(`${SH}.attachments.some(a=>a.id==='big1')`)));
    await win.js(`(()=>{ const t=${SH}; t.attachments=t.attachments.filter(a=>a.id!=='big1'); refresh(t); })()`);

    // a private block's date syncs between your own devices
    await win.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Old note 1' || t.title==='Renamed on Windows'); t.when={mode:'range',start:'2026-12-03',end:'2026-12-05',time:''}; updateCard(t); save(); })()`);
    await sleep(900);
    check('a private block\'s date syncs to your other device', await mac.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Renamed on Windows'); return t?.when?.end==='2026-12-05' && cards.get(t.id).querySelector('.when-chip').classList.contains('set'); })()`));
    fs.writeFileSync(path.join(__dirname, 'collab.png'), (await win.w.webContents.capturePage()).toPNG());
    win.errs.push(...jordan.errs);
    jordan.w.close();
    await win.js(`GBCollab.closeChat(); 0`);

    await mac.js(`window.confirm=()=>true; deleteTask(state.tasks.find(t=>t.shared).id)`);
    await sleep(3500);
    check('deleting a shared list deletes its files from the cloud', !(await win.js(`Object.keys(localStorage).some(k=>k.startsWith('mock:chunk:'))`)));
    check('deleting your shared list on one device removes it everywhere (no ghost copy)', !(await win.js(`state.tasks.some(t=>t.id.startsWith('sh-'))`)) && JSON.stringify(await win.titles()) === JSON.stringify(await mac.titles()), { win: await win.titles(), mac: await mac.titles() });

    // ======================================================================================
    section('Restarts, offline edits and sign-out');
    await mac.w.close(); await sleep(300);
    await win.js(`(()=>{ const t=state.tasks.find(t=>t.title==='Old note 2'); t.title='Edited while Mac was closed'; refresh(t); })()`);
    await sleep(800);
    const mac2 = await device('mac', 920);       // same storage folder: "reopening the app"
    await mac2.js(`sessionStorage.setItem('mock:me', JSON.stringify({uid:'u_alice',email:'alice@school.edu',verified:true,name:'Alice'})); 0`);
    await mac2.load(); await sleep(800);
    check('reopening shows the account\'s board immediately and catches up', (await mac2.titles()).includes('Edited while Mac was closed'), await mac2.titles());

    await mac2.addBlock('Last-second edit', ['x']);
    await mac2.signOutViaUI();                  // sign out right away: the edit must still reach the cloud
    await sleep(600);
    check('an edit made right before sign-out still syncs', (await win.titles()).includes('Last-second edit'), await win.titles());

    // ======================================================================================
    section('Admin dashboard');
    await sleep(3200);
    const st = JSON.parse(await win.js(`localStorage.getItem('mock:stats')`));
    const a = Object.values(st).find((x) => x.email === 'alice@school.edu');
    check('each signed-in copy checks in (version, device, last seen)', a && Object.values(a.devices || {}).some((d) => d.version === '1.3.0' && d.platform === process.platform) && a.lastSeen > Date.now() - 60000, a);
    check('...including how many lists they share', a && typeof a.listsOwned === 'number' && typeof a.blocks === 'number', a);
    check('the admin sees "Admin dashboard" in their account menu', await win.js(`(async()=>{ document.getElementById('btn-account').click(); await new Promise(r=>setTimeout(r,300)); const b=document.querySelector('#account-sheet [data-act=admin]'); b?.click(); return !!b; })()`));
    await sleep(800);
    const kp = JSON.parse(await win.js(`JSON.stringify([...document.querySelectorAll('#admin .ad-kpi')].map(k=>k.querySelector('span').textContent+'='+k.querySelector('b').textContent))`));
    check('dashboard shows the counts', kp.length === 5 && kp[0] === 'Accounts=3' && kp.includes('Online now=1'), { kp, st: Object.values(JSON.parse(await win.js(`localStorage.getItem('mock:stats')`))).map((x) => x.email + ':' + Object.values(x.devices || {}).map((d) => d.platform + (d.closed ? '-closed' : '-open')).join(',')) });
    const rows = JSON.parse(await win.js(`JSON.stringify([...document.querySelectorAll('#admin .ad-tr:not(.head) .who b')].map(b=>b.textContent))`));
    check('...and everyone in the people list, each with their own name', rows.length === 3 && rows.includes('Jordan Lee') && rows.includes('Alice') && rows.includes('Test User'), rows);
    await win.js(`(()=>{ const i=document.querySelector('#admin .ad-add input'); i.value='ta@school.edu'; document.querySelector('#admin .ad-add').requestSubmit(); })()`);
    await sleep(600);
    check('an admin can add another admin', (await win.js(`JSON.parse(localStorage.getItem('mock:meta:admins')).emails.join()`)) === 'alice@school.edu,ta@school.edu');
    check('...and the dashboard lists them', (await win.js(`document.querySelectorAll('#admin .ad-admins .chip').length`)) === 2);
    fs.writeFileSync(path.join(__dirname, 'admin-dashboard.png'), (await win.w.webContents.capturePage()).toPNG());
    await win.js(`document.querySelector('#admin .ad-body').scrollTop = 99999; 0`); await sleep(200);
    fs.writeFileSync(path.join(__dirname, 'admin-dashboard-2.png'), (await win.w.webContents.capturePage()).toPNG());
    await win.js(`document.querySelector('#admin .ad-close').click(); 0`);

    // ======================================================================================
    section('Required updates');
    await win.js(`localStorage.setItem('mock:meta', JSON.stringify({ minVersion: '9.9.9', message: 'Test' })); window.dispatchEvent(new StorageEvent('storage', { key: 'mock:meta' })); 0`);
    await sleep(500);
    check('a minimum version above this one blocks the app', await win.js(`document.body.classList.contains('update-required') && !!document.querySelector('.gate .gb-dialog')`));
    await sleep(500);
    check('...and stops syncing its board', (await win.js(`BoardSync.account`)) === null);
    await win.js(`localStorage.setItem('mock:meta', JSON.stringify({ minVersion: '1.0.0' })); window.dispatchEvent(new StorageEvent('storage', { key: 'mock:meta' })); 0`);
    await sleep(500);
    check('...and unblocks when this version is new enough', !(await win.js(`document.body.classList.contains('update-required')`)));
    await sleep(500);
    check('...and syncing resumes', (await win.js(`BoardSync.account?.uid`)) === 'u_alice');

    const errs = [...win.errs, ...mac.errs, ...mac2.errs];
    check('no errors in the app console', errs.length === 0, errs);
  } catch (e) {
    console.error('TEST CRASHED', e);
    results.push({ name: 'crash', ok: false });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  app.exit(failed.length ? 1 : 0);
});
