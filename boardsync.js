'use strict';
// Keeps your own board identical on every device you sign in on (Windows, Mac, ...).
//
// Each block, arrow and timer is one small document under users/{uid}/board in Firestore, so a change
// on one computer reaches the others in about a second. Your board is also kept in board.json on
// each computer, so it works offline; changes made offline are sent when you're back online.
//
// Merging is three-way, per document: for each block we remember the version both sides last agreed
// on (state.sync.base). If only this computer changed it, we send it; if only the cloud changed it,
// we take it; if both changed it, the cloud wins (unless you are typing in that block right now).
// Titles and tasks of shared lists still sync through the list itself (share.js); for those blocks we
// only sync where they sit on your board.

(() => {
  const C = window.Cloud;
  const hooks = (window.blockHooks = window.blockHooks || {});
  if (!C?.available || !C.watchBoard) { window.BoardSync = { start() {}, stop() {}, decorate() {} }; return; }

  let user = null;          // { uid, email }
  let unwatch = null;
  let remote = null;        // Map docId -> data, the cloud as we last heard it
  let live = false;         // heard from the server (not just the local cache) this session
  let timer = null;
  let applying = false;
  let writing = 0;          // writes not yet confirmed by the server
  let status = 'off';

  const S = () => (state.sync ||= { uid: null, base: {}, dismissed: {} });

  // ---------- canonical form of each thing we sync ----------
  const clean = (v) => JSON.parse(JSON.stringify(v ?? null));
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v ?? null);
  }
  function hash(d) {
    const s = stable(d);
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + '.' + s.length.toString(36);
  }

  function blockData(t) {
    const d = { kind: 'block', x: t.x, y: t.y, w: t.w, color: t.color ?? 0, attachments: clean(t.attachments || []) };
    if (t.shared?.id) d.shared = t.shared.id;
    else { d.title = t.title || ''; d.items = (t.items || []).map((i) => ({ id: i.id, text: i.text || '', done: !!i.done })); }
    return d;
  }
  const linkData = (l) => ({ kind: 'link', from: l.from, to: l.to });
  const timerData = (t) => ({ kind: 'timer', ...clean(t) });

  function localDocs() {
    const m = new Map();
    for (const t of state.tasks) m.set('b_' + t.id, blockData(t));
    for (const l of state.links) m.set('l_' + l.id, linkData(l));
    for (const t of state.timers || []) m.set('t_' + t.id, timerData(t));
    return m;
  }

  // ---------- applying cloud changes to this screen ----------
  const isBusy = (t) => {
    const el = cards.get(t.id);
    if (!el) return false;
    const a = document.activeElement;
    return el.classList.contains('dragging') || !!(a && el.contains(a) && (a.isContentEditable || a.tagName === 'INPUT'));
  };

  function fillBlock(t, d) {
    t.x = d.x; t.y = d.y; t.w = d.w ?? t.w ?? 260; t.color = d.color ?? 0;
    t.attachments = clean(d.attachments || []);
    if (d.shared) {
      if (t.shared?.id !== d.shared) t.shared = { id: d.shared, account: user.email };
    } else {
      if (t.shared) t.shared = null;
      t.title = d.title || '';
      t.items = (d.items || []).map((i) => ({ id: i.id, text: i.text || '', done: !!i.done }));
    }
    migrate(t);
  }

  // returns false if the block is busy and the change has to wait
  function applyDoc(id, d) {
    const key = id.slice(2);
    if (d.kind === 'block') {
      let t = taskById(key);
      if (t && isBusy(t)) return false;
      if (!t) {
        // a shared list that this device already put on the board under its standard id
        t = { id: key, x: 0, y: 0, w: 260, title: '', items: [], attachments: [], color: 0 };
        fillBlock(t, d);
        state.tasks.push(t);
        renderTask(t);
      } else {
        fillBlock(t, d);
        const el = cards.get(t.id);
        el.querySelector('.title').textContent = t.title;
        renderItems(t); renderAtts(t); updateCard(t);
      }
      if (d.shared) hooks.fillShared?.(t);
    } else if (d.kind === 'link') {
      const l = state.links.find((x) => x.id === key);
      if (l) { l.from = d.from; l.to = d.to; } else state.links.push({ id: key, from: d.from, to: d.to });
    } else if (d.kind === 'timer') {
      const { kind, ...data } = d;
      state.timers ||= [];
      const i = state.timers.findIndex((x) => x.id === key);
      if (i >= 0) Object.assign(state.timers[i], data); else state.timers.push({ ...data, id: key });
    }
    return true;
  }

  function removeDoc(id) {
    const key = id.slice(2);
    if (id.startsWith('b_')) {
      const t = taskById(key);
      if (!t) return true;
      if (isBusy(t)) return false;
      if (t.shared?.id) S().dismissed[t.shared.id] = Date.now();   // don't let the list pop back up here
      removeTaskLocal(key);
    } else if (id.startsWith('l_')) state.links = state.links.filter((l) => l.id !== key);
    else if (id.startsWith('t_')) state.timers = (state.timers || []).filter((t) => t.id !== key);
    return true;
  }

  // ---------- the merge ----------
  function reconcile() {
    timer = null;
    if (!user || !remote || !live || applying) return;
    applying = true;
    const L = localDocs();
    const B = S().base;
    const puts = {}, dels = [];
    let changed = false, timersChanged = false;
    const ids = new Set([...L.keys(), ...remote.keys(), ...Object.keys(B)]);
    // blocks first, so arrows find both ends
    const order = [...ids].sort((a, b) => (a[0] === 'b' ? 0 : 1) - (b[0] === 'b' ? 0 : 1));
    for (const id of order) {
      const ld = L.get(id), rd = remote.get(id);
      const l = ld && hash(ld), r = rd && hash(rd), b = B[id];
      if (l && r) {
        if (l === r) { B[id] = l; continue; }
        if (l === b || (r !== b && b !== undefined)) {       // only the cloud changed, or both did: take the cloud's
          if (applyDoc(id, rd)) { B[id] = r; changed = true; if (id[0] === 't') timersChanged = true; }
        } else {                                              // only this computer changed it (or first merge): send it
          puts[id] = ld; B[id] = l;
        }
      } else if (l) {
        if (b === undefined || l !== b) { puts[id] = ld; B[id] = l; }     // new here (or edited after a delete elsewhere)
        else if (removeDoc(id)) { delete B[id]; changed = true; if (id[0] === 't') timersChanged = true; }   // deleted on another device
      } else if (r) {
        if (b === undefined || r !== b) {                                 // new on another device
          if (applyDoc(id, rd)) { B[id] = r; changed = true; if (id[0] === 't') timersChanged = true; }
        } else { dels.push(id); delete B[id]; }                           // deleted here
      } else delete B[id];
    }
    applying = false;
    if (changed) {
      drawLinks(); updateEmpty();
      if (timersChanged) window.renderTimers?.();
    }
    if (Object.keys(puts).length || dels.length) send(puts, dels);
    if (changed || Object.keys(puts).length || dels.length) save();
  }

  function send(puts, dels) {
    for (const [id, d] of Object.entries(puts)) remote.set(id, d);
    for (const id of dels) remote.delete(id);
    writing++; setStatus();
    C.writeBoard(puts, dels)
      .catch((e) => { console.warn('board sync write failed', e); window.gbToast?.("Couldn't sync your board. It will retry."); for (const id of [...Object.keys(puts), ...dels]) delete S().base[id]; })
      .finally(() => { writing--; setStatus(); });
  }

  function schedule(ms = 300) { if (!timer) timer = setTimeout(reconcile, ms); }

  // ---------- start / stop ----------
  async function start(u) {
    if (!window.boardReady) { window.addEventListener('board-ready', () => start(u), { once: true }); return; }
    if (user?.uid === u.uid && unwatch) return;
    stop();
    user = u;
    const s = S();
    if (s.uid && s.uid !== u.uid) {
      // this computer's board belonged to another account: keep a copy, then show this account's board
      try { await window.board.backup?.(JSON.stringify(state)); } catch {}
      for (const t of [...state.tasks]) removeTaskLocal(t.id);
      state.links = []; state.timers = [];
      s.base = {}; s.dismissed = {};
      drawLinks(); updateEmpty(); window.renderTimers?.();
      window.gbToast?.('Loaded your board. The previous board on this computer was saved in the backups folder.');
    }
    s.uid = u.uid;
    // shared lists always use the same block id on every device, so they never show up twice
    for (const t of [...state.tasks]) if (t.shared?.id && t.id !== 'sh-' + t.shared.id) renameTask(t.id, 'sh-' + t.shared.id);
    remote = null; live = false;
    setStatus();
    unwatch = C.watchBoard((docs, { fromCache }) => {
      remote = docs;
      if (!fromCache) live = true;
      setStatus();
      clearTimeout(timer); timer = null;
      reconcile();             // apply right away (no timer: background windows delay timers)
    });
  }

  function stop() {
    unwatch?.(); unwatch = null;
    user = null; remote = null; live = false;
    clearTimeout(timer); timer = null;
    setStatus();
  }

  // ---------- status dot on the account button ----------
  function setStatus() {
    status = !user ? 'off' : !live ? 'offline' : writing ? 'busy' : 'ok';
    decorate();
  }
  function decorate() {
    const btn = document.getElementById('btn-account');
    if (!btn) return;
    let dot = btn.querySelector('.sync-dot');
    if (status === 'off' || !btn.classList.contains('signed')) { dot?.remove(); return; }
    if (!dot) { dot = document.createElement('span'); dot.className = 'sync-dot'; btn.appendChild(dot); }
    dot.className = 'sync-dot' + (status === 'busy' ? ' busy' : status === 'offline' ? ' off' : '');
    btn.title = status === 'ok' ? 'Board synced with your other devices' : status === 'busy' ? 'Syncing…' : 'Offline: changes will sync when you are back online';
  }

  // every local save → send what changed (at most every 300 ms while typing or dragging)
  hooks.saved = () => { if (user && !applying) schedule(300); };
  // changes that waited for you to finish typing
  document.addEventListener('focusout', () => setTimeout(() => user && schedule(50), 60));
  window.addEventListener('pointerup', () => setTimeout(() => user && schedule(50), 60));
  window.addEventListener('beforeunload', () => { if (timer) { clearTimeout(timer); reconcile(); } });

  window.BoardSync = { start, stop, decorate, isDismissed: (listId) => !!S().dismissed[listId], _reconcile: reconcile,
    _debug: () => { const L = localDocs(), B = S().base, out = [];
      for (const id of new Set([...L.keys(), ...(remote?.keys() || []), ...Object.keys(B)])) {
        const l = L.get(id) && hash(L.get(id)), r = remote?.get(id) && hash(remote.get(id));
        if (l !== r || l !== B[id]) out.push({ id, l, r, b: B[id], ls: L.get(id) && stable(L.get(id)), rs: remote?.get(id) && stable(remote.get(id)) });
      } return out; } };
})();
