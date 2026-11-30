'use strict';
// Your board, per account, on every device.
//
// WHICH BOARD IS OPEN
//   Signed out (or email not confirmed yet) → the "this computer only" board (profile 'guest').
//   Signed in → that account's own board (profile = uid). Different accounts never share a board,
//   on disk or in the cloud. share.js tells us about sign-in changes via enterAccount / enterGuest.
//
// HOW IT SYNCS
//   Each block, arrow and timer is one document in users/{uid}/board/{docId} (private to that user):
//     { kind: 'block'|'link'|'timer', data: {...}, v: 1, at: <ms>, dev: <deviceId> }
//   docId = 'b_<blockId>' | 'l_<linkId>' | 't_<timerId>'. Only kind+data count as content.
//   Per document we keep a three-way merge base (state.sync.base[docId] = hash of the version this
//   device and the cloud last agreed on). Then for every document:
//       only this device changed it  → send it
//       only the cloud changed it    → take it
//       both changed it              → the cloud wins (unless you're typing in that block: it waits)
//   The base only moves forward when the cloud confirms a write (or both sides are equal), so a write
//   lost to a crash or sign-out is simply sent again next time.
//   Titles and tasks of shared lists sync through the list (share.js); here we only sync where that
//   list sits on your board. A shared list always has the block id 'sh-<listId>' on every device.

(() => {
  const C = window.Cloud;
  const hooks = (window.blockHooks = window.blockHooks || {});
  const enabled = !!(C?.available && C.watchBoard);
  const DOC_VERSION = 1;

  let user = null;          // account whose board is open and syncing: { uid, email }
  let unwatch = null;
  let remote = null;        // Map docId -> { kind, data }: the cloud as we last heard it
  let live = false;         // heard from the server (not only the local cache) since start
  let timer = null;
  let applying = false;
  const inflight = new Map(); // docId -> hash (or 'DEL') of writes sent but not yet confirmed
  const writes = new Set();   // promises of unconfirmed writes (for flush before sign-out)
  let status = 'off';
  let deviceId = 'unknown';
  let switching = Promise.resolve();
  let suspended = false;    // this copy is too old (meta/app.minVersion): don't sync until updated
  let account = null;       // signed-in account whose board is open (even while suspended)

  const S = () => (state.sync ||= { uid: null, base: {}, dismissed: {} });

  // ---------- content of each document ----------
  const clean = (v) => JSON.parse(JSON.stringify(v ?? null));
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v ?? null);
  }
  function hash(doc) {
    const s = stable({ kind: doc.kind, data: doc.data });
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + '.' + s.length.toString(36);
  }
  // documents written by 1.2 were flat ({kind, x, y, ...}); read them as {kind, data}
  function normalizeDoc(d) {
    if (!d || typeof d !== 'object') return null;
    if (d.data && typeof d.data === 'object') return { kind: d.kind, data: d.data };
    const { kind, ...rest } = d;
    return kind ? { kind, data: rest } : null;
  }

  function blockData(t) {
    const d = { x: t.x, y: t.y, w: t.w, color: t.color ?? 0, attachments: clean(t.attachments || []) };
    if (t.shared?.id) d.shared = t.shared.id;
    else { d.title = t.title || ''; d.items = (t.items || []).map((i) => ({ id: i.id, text: i.text || '', done: !!i.done })); if (t.when) d.when = clean(t.when); }
    return d;
  }
  function localDocs() {
    const m = new Map();
    for (const t of state.tasks) m.set('b_' + t.id, { kind: 'block', data: blockData(t) });
    for (const l of state.links) m.set('l_' + l.id, { kind: 'link', data: { from: l.from, to: l.to } });
    for (const t of state.timers || []) m.set('t_' + t.id, { kind: 'timer', data: clean(t) });
    return m;
  }

  // ---------- applying cloud changes to the screen ----------
  const isBusy = (t) => {
    const el = cards.get(t.id);
    if (!el) return false;
    const a = document.activeElement;
    return el.classList.contains('dragging') || !!(a && el.contains(a) && (a.isContentEditable || a.tagName === 'INPUT'));
  };

  function fillBlock(t, d) {
    t.x = Number(d.x) || 0; t.y = Number(d.y) || 0; t.w = Number(d.w) || t.w || 260; t.color = d.color ?? 0;
    t.attachments = clean(d.attachments || []);
    if (d.shared) {
      if (t.shared?.id !== d.shared) t.shared = { id: d.shared, account: user.email };
    } else {
      if (t.shared) t.shared = null;
      t.title = d.title || '';
      t.items = (d.items || []).map((i) => ({ id: i.id, text: i.text || '', done: !!i.done }));
      t.when = d.when || null;
    }
    migrate(t);
  }

  // false = that block is being edited/dragged right now; try again when you're done
  function applyDoc(id, doc) {
    const key = id.slice(2);
    const d = doc.data || {};
    if (doc.kind === 'block') {
      let t = taskById(key);
      if (t && isBusy(t)) return false;
      if (!t) {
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
    } else if (doc.kind === 'link') {
      const l = state.links.find((x) => x.id === key);
      if (l) { l.from = d.from; l.to = d.to; } else state.links.push({ id: key, from: d.from, to: d.to });
    } else if (doc.kind === 'timer') {
      state.timers ||= [];
      const i = state.timers.findIndex((x) => x.id === key);
      if (i >= 0) Object.assign(state.timers[i], d, { id: key }); else state.timers.push({ ...d, id: key });
    }
    return true;
  }

  function removeDoc(id) {
    const key = id.slice(2);
    if (id.startsWith('b_')) {
      const t = taskById(key);
      if (!t) return true;
      if (isBusy(t)) return false;
      if (t.shared?.id) S().dismissed[t.shared.id] = Date.now();   // removed on another device: don't re-add it here
      removeTaskLocal(key);
    } else if (id.startsWith('l_')) state.links = state.links.filter((l) => l.id !== key);
    else if (id.startsWith('t_')) state.timers = (state.timers || []).filter((t) => t.id !== key);
    return true;
  }

  // ---------- the merge ----------
  function reconcile() {
    clearTimeout(timer); timer = null;
    if (!user || !remote || !live || applying) return;
    applying = true;
    const L = localDocs();
    const B = S().base;
    const puts = {}, dels = [];
    let changed = false, timersChanged = false;
    const touched = (id) => { changed = true; if (id[0] === 't') timersChanged = true; };
    const ids = [...new Set([...L.keys(), ...remote.keys(), ...Object.keys(B)])]
      .sort((a, b) => (a[0] === 'b' ? 0 : 1) - (b[0] === 'b' ? 0 : 1));    // blocks before the arrows that join them
    for (const id of ids) {
      const ld = L.get(id), rd = remote.get(id);
      const l = ld && hash(ld), r = rd && hash(rd), b = B[id];
      if (l && r) {
        if (l === r) { B[id] = l; inflight.delete(id); continue; }
        if (inflight.get(id) === l) continue;                       // our write of this exact version is on its way
        if (l === b || (b !== undefined && r !== b)) {              // cloud changed it (or both did: cloud wins)
          if (applyDoc(id, rd)) { B[id] = r; touched(id); }
        } else puts[id] = ld;                                       // only this device changed it
      } else if (l) {
        if (inflight.get(id) === l) continue;
        if (b === undefined || l !== b) puts[id] = ld;              // new here, or edited here after a delete elsewhere
        else if (removeDoc(id)) { delete B[id]; touched(id); }      // deleted on another device
      } else if (r) {
        if (inflight.get(id) === 'DEL') continue;
        if (b === undefined || r !== b) { if (applyDoc(id, rd)) { B[id] = r; touched(id); } }   // new (or changed) elsewhere
        else dels.push(id);                                         // deleted here
      } else { delete B[id]; inflight.delete(id); }
    }
    applying = false;
    if (changed) {
      drawLinks(); updateEmpty();
      if (timersChanged) window.renderTimers?.();
    }
    if (Object.keys(puts).length || dels.length) send(puts, dels);
    if (changed) save();
  }

  function send(puts, dels) {
    const B = S().base;
    const forUid = user.uid;
    const out = {};
    for (const [id, doc] of Object.entries(puts)) {
      inflight.set(id, hash(doc));
      out[id] = { kind: doc.kind, data: doc.data, v: DOC_VERSION, at: Date.now(), dev: deviceId };
    }
    for (const id of dels) inflight.set(id, 'DEL');
    const p = C.writeBoard(out, dels)
      .then(() => {
        if (user?.uid !== forUid) return;
        for (const [id, doc] of Object.entries(puts)) if (inflight.get(id) === hash(doc)) { B[id] = hash(doc); inflight.delete(id); }
        for (const id of dels) if (inflight.get(id) === 'DEL') { delete B[id]; inflight.delete(id); }
        save();
      })
      .catch((e) => {
        console.warn('board sync write failed', e);
        for (const id of [...Object.keys(puts), ...dels]) inflight.delete(id);
        if (user?.uid === forUid) { window.gbToast?.("Couldn't sync your board. It will retry."); schedule(5000); }
      })
      .finally(() => { writes.delete(p); setStatus(); });
    writes.add(p);
    setStatus();
  }

  function schedule(ms = 300) { if (!timer) timer = setTimeout(reconcile, ms); }

  // ---------- sync on / off for the open account ----------
  function startSync(u) {
    stopSync();
    user = { uid: u.uid, email: u.email };
    const s = S();
    if (s.uid && s.uid !== u.uid) { s.base = {}; s.dismissed = {}; }   // safety net: never reuse another account's merge state
    s.uid = u.uid;
    for (const t of [...state.tasks]) if (t.shared?.id && t.id !== 'sh-' + t.shared.id) renameTask(t.id, 'sh-' + t.shared.id);
    remote = null; live = false;
    setStatus();
    unwatch = C.watchBoard((docs, { fromCache }) => {
      if (user?.uid !== u.uid) return;
      const m = new Map();
      for (const [id, d] of docs) { const n = normalizeDoc(d); if (n) m.set(id, n); }
      remote = m;
      if (!fromCache) live = true;
      setStatus();
      reconcile();           // straight away: timers are slowed down in background windows
    });
  }
  function stopSync() {
    unwatch?.(); unwatch = null;
    clearTimeout(timer); timer = null;
    user = null; remote = null; live = false;
    inflight.clear();
    setStatus();
  }

  // send everything not yet sent and wait (up to `ms`) for the cloud to confirm. Used before sign-out.
  async function flush(ms = 5000) {
    if (!user) return;
    reconcile();
    await Promise.race([Promise.allSettled([...writes]), new Promise((r) => setTimeout(r, ms))]);
  }

  // ---------- switching boards on sign-in / sign-out ----------
  const ready = () => (window.boardReady ? Promise.resolve() : new Promise((r) => window.addEventListener('board-ready', r, { once: true })));
  const queue = (fn) => (switching = switching.then(fn, fn));

  function enterAccount(u) {
    return queue(async () => {
      await ready();
      if (!enabled) return;
      if (user?.uid === u.uid && unwatch) return;
      stopSync();
      account = u;
      await switchProfile(u.uid);
      await window.board.setDevice({ lastUid: u.uid });
      await offerGuestImport(u);
      if (!suspended) startSync(u);
    });
  }

  function enterGuest() {
    return queue(async () => {
      await ready();
      stopSync();
      account = null;
      await switchProfile('guest');
      await window.board.setDevice({ lastUid: null });
    });
  }

  // The first time an account signs in on this computer and the "this computer only" board has
  // blocks, ask once whether to move them into the account.
  async function offerGuestImport(u) {
    const dev = await window.board.getDevice();
    if (dev.offeredImport?.[u.uid]) return;
    const guest = await window.board.load('guest');
    const n = guest?.tasks?.length || 0;
    if (!n) return;
    const yes = await (hooks.askImport ? hooks.askImport(n) : Promise.resolve(false));
    await window.board.setDevice({ offeredImport: { ...(dev.offeredImport || {}), [u.uid]: true } });
    if (!yes) return;
    await window.board.backup('moved-into-account', JSON.stringify(guest));
    const taken = new Set(state.tasks.map((t) => t.id));
    const rename = new Map();
    for (const t of guest.tasks) {
      const nt = migrate(clean(t));
      if (taken.has(nt.id)) { const id = uid(); rename.set(nt.id, id); nt.id = id; }
      // shared lists of another account don't belong here: keep their content as an ordinary block
      if (nt.shared && nt.shared.account !== u.email) nt.shared = null;
      if (nt.shared?.id) { rename.set(t.id, 'sh-' + nt.shared.id); nt.id = 'sh-' + nt.shared.id; }
      if (taskById(nt.id)) continue;
      state.tasks.push(nt);
      renderTask(nt);
    }
    for (const l of guest.links || []) {
      const from = rename.get(l.from) || l.from, to = rename.get(l.to) || l.to;
      if (taskById(from) && taskById(to)) state.links.push({ id: uid(), from, to });
    }
    for (const t of guest.timers || []) if (!state.timers.some((x) => x.id === t.id)) state.timers.push(clean(t));
    drawLinks(); updateEmpty(); window.renderTimers?.();
    saveNow();
    await window.board.save('guest', JSON.stringify({ ...emptyBoard(), view: guest.view || emptyBoard().view }));
    window.gbToast?.(`Moved ${n} block${n === 1 ? '' : 's'} into your account`);
  }

  // ---------- status dot on the account button ----------
  function setStatus() {
    status = !user ? 'off' : !live ? 'offline' : writes.size ? 'busy' : 'ok';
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
  // changes that waited for you to finish typing / dragging
  document.addEventListener('focusout', () => setTimeout(() => user && schedule(50), 60));
  window.addEventListener('pointerup', () => setTimeout(() => user && schedule(50), 60));
  window.addEventListener('beforeunload', () => { if (user) reconcile(); });
  window.board.getDevice?.().then((d) => { deviceId = d.deviceId || deviceId; });

  window.BoardSync = {
    enterAccount, enterGuest, flush, decorate,
    // required update: send what's pending, then stop syncing until this copy is updated
    async suspend() { if (suspended) return; suspended = true; await flush(3000); stopSync(); },
    resume() { if (!suspended) return; suspended = false; if (account && !user) startSync(account); },
    isDismissed: (listId) => !!S().dismissed?.[listId],
    get account() { return user; },
    _debug: () => {
      const L = localDocs(), B = S().base, out = [];
      for (const id of new Set([...L.keys(), ...(remote?.keys() || []), ...Object.keys(B)])) {
        const l = L.get(id) && hash(L.get(id)), r = remote?.get(id) && hash(remote.get(id));
        if (l !== r || l !== B[id]) out.push({ id, l, r, b: B[id], inflight: inflight.get(id) });
      }
      return out;
    },
  };
})();
