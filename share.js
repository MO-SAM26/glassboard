'use strict';
// Accounts, personas, @-mention sharing and live sync of shared blocks.
// Talks to window.Cloud (Firebase, or the test stand-in) and window.Persona (DiceBear avatars).
// Plugs into the board through window.blockHooks (see renderer.js).

(() => {
  const C = window.Cloud;
  const P = window.Persona;
  const isMac = window.board.platform === 'darwin';
  const lower = (s) => String(s || '').trim().toLowerCase();
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hooks = (window.blockHooks = window.blockHooks || {});

  let me = null;            // { uid, email, verified, name }
  let profile = null;       // { name, persona }
  let unwatchLists = null;
  let unwatchProfiles = null;
  let watchedEmails = '';
  const synced = new Map();     // listId -> last state we know the server has
  const pushTimers = new Map(); // listId -> debounce timer

  // ---------------- platform touches ----------------
  if (isMac) {
    document.body.classList.add('mac');
    const lbl = document.querySelector('#btn-auto span');
    if (lbl) lbl.textContent = 'Open at login';
    document.getElementById('btn-auto').title = 'Open GlassBoard when you log in to your Mac';
    const help = document.getElementById('help');
    help.innerHTML = help.innerHTML.replace('Ctrl+V', '&#8984;V');
  }

  // ---------------- people cache (names + personas, kept for offline use) ----------------
  const people = () => (state.people ||= {});
  const contacts = () => (state.contacts ||= []);
  function personOf(email) {
    email = lower(email);
    if (me && email === me.email && profile) return { email, name: profile.name, persona: profile.persona };
    const p = people()[email];
    return p ? { email, ...p } : { email, name: '', persona: null };
  }
  function displayName(email) { const p = personOf(email); return p.name || email.split('@')[0]; }
  function avatarHTML(email, mood = 'neutral', cls = 'av') {
    const p = personOf(email);
    if (p.persona) return `<img class="${cls}" src="${P.dataUri(p.persona, mood)}" alt="">`;
    const initial = (p.name || email || '?').trim()[0]?.toUpperCase() || '?';
    return `<span class="${cls} initial">${esc(initial)}</span>`;
  }
  function rememberContact(email) {
    const c = contacts();
    if (!c.includes(email)) { c.unshift(email); c.length = Math.min(c.length, 50); save(); }
  }

  // ---------------- toast ----------------
  const toastEl = document.getElementById('toast');
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
  }
  window.gbToast = toast;

  // ---------------- account button ----------------
  const accBtn = document.getElementById('btn-account');
  function renderAccountButton() {
    if (!C.available) { accBtn.innerHTML = `<span class="acc-icon"></span><span>Sharing off</span>`; accBtn.className = 'off'; return; }
    if (!me) { accBtn.innerHTML = `<span class="acc-icon"></span><span>Sign in</span>`; accBtn.className = ''; return; }
    if (!me.verified) { accBtn.innerHTML = `<span class="acc-icon"></span><span>Verify email</span>`; accBtn.className = 'warn'; return; }
    accBtn.className = 'signed';
    accBtn.innerHTML = profile?.persona
      ? `<img class="acc-av" src="${P.dataUri(profile.persona, 'happy')}" alt=""><span>${esc(profile.name || me.name || me.email)}</span>`
      : `<span class="acc-icon"></span><span>Set up persona</span>`;
    window.BoardSync?.decorate();
  }
  accBtn.addEventListener('click', () => openSheet());

  // ---------------- account sheet ----------------
  const backdrop = document.getElementById('sheet-backdrop');
  const sheet = document.getElementById('account-sheet');
  let view = null;

  function openSheet(v) {
    view = v || defaultView();
    renderSheet();
    backdrop.hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeSheet() {
    backdrop.hidden = true;
    document.body.classList.remove('modal-open');
    view = null;
  }
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) closeSheet(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !backdrop.hidden) closeSheet(); });

  function defaultView() {
    if (!C.available) return 'notsetup';
    if (!me) return 'signin';
    if (!me.verified) return 'verify';
    if (!profile?.persona) return 'persona';
    return 'profile';
  }

  function renderSheet() {
    const views = { notsetup: viewNotSetup, signin: viewSignIn, signup: viewSignIn, verify: viewVerify, persona: viewPersona, profile: viewProfile };
    sheet.innerHTML = '';
    (views[view] || viewProfile)();
  }

  function viewNotSetup() {
    sheet.innerHTML = `
      <div class="as-head"><div class="as-logo"></div><h2>Sharing isn't switched on yet</h2>
      <p>Shared lists and personas need a free Firebase project. It's a one-time setup: follow <b>SETUP.md</b> in the GlassBoard folder, paste the config into <b>firebase-config.js</b>, and rebuild.</p>
      <p class="muted">Everything else on your board works without it.</p></div>
      <button class="ios-primary" data-act="close">OK</button>`;
    sheet.querySelector('[data-act=close]').onclick = closeSheet;
  }

  function viewSignIn() {
    const signup = view === 'signup';
    sheet.innerHTML = `
      <div class="as-head"><div class="as-logo"></div><h2>${signup ? 'Create your account' : 'Welcome to GlassBoard'}</h2>
      <p>Sign in to share task lists with @mentions and see everyone's progress live.</p></div>
      <div class="seg"><button data-mode="signin" class="${signup ? '' : 'on'}">Sign in</button><button data-mode="signup" class="${signup ? 'on' : ''}">Create account</button></div>
      <form class="as-form" autocomplete="on">
        ${signup ? '<input name="name" placeholder="Your name" autocomplete="name" required>' : ''}
        <input name="email" type="email" placeholder="Email (school or personal)" autocomplete="email" required>
        <input name="password" type="password" placeholder="${signup ? 'Choose a password (6+ characters)' : 'Password'}" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="6">
        <div class="as-error"></div>
        <button class="ios-primary" type="submit">${signup ? 'Create account' : 'Sign in'}</button>
      </form>
      ${signup ? '' : '<button class="link" data-act="forgot">Forgot password?</button>'}
      <button class="link muted" data-act="later">Not now, just use this computer</button>`;
    sheet.querySelectorAll('.seg button').forEach((b) => (b.onclick = () => { view = b.dataset.mode; renderSheet(); }));
    const form = sheet.querySelector('form');
    const err = sheet.querySelector('.as-error');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true; err.textContent = '';
      try {
        if (signup) await C.signUp(f.name.trim(), f.email, f.password);
        else await C.signIn(f.email, f.password);
        try { localStorage.setItem('gb-onboarded', '1'); } catch {}
      } catch (ex) {
        err.textContent = authError(ex);
        btn.disabled = false;
      }
    };
    sheet.querySelector('[data-act=forgot]')?.addEventListener('click', async () => {
      const email = form.email.value.trim();
      if (!EMAIL_RE.test(email)) { err.textContent = 'Type your email above first.'; return; }
      try { await C.resetPassword(email); err.textContent = ''; toast(`Password reset email sent to ${email}`); }
      catch (ex) { err.textContent = authError(ex); }
    });
    sheet.querySelector('[data-act=later]').onclick = () => { try { localStorage.setItem('gb-onboarded', '1'); } catch {} closeSheet(); };
    setTimeout(() => form.querySelector('input')?.focus(), 50);
  }

  function authError(ex) {
    const code = ex?.code || '';
    return ({
      'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
      'auth/invalid-email': "That email address doesn't look right.",
      'auth/weak-password': 'Please use at least 6 characters.',
      'auth/invalid-credential': 'Email or password is incorrect.',
      'auth/wrong-password': 'Email or password is incorrect.',
      'auth/user-not-found': 'No account with that email. Create one instead.',
      'auth/too-many-requests': 'Too many tries. Wait a minute and try again.',
      'auth/network-request-failed': "Can't reach the internet right now.",
      'auth/operation-not-allowed': 'Email sign-in is not enabled in the Firebase project (see SETUP.md).',
    })[code] || (ex?.message || 'Something went wrong.');
  }

  function viewVerify() {
    sheet.innerHTML = `
      <div class="as-head"><div class="as-logo mail"></div><h2>Check your email</h2>
      <p>We sent a confirmation link to <b>${esc(me.email)}</b>. Click it, then come back here.</p>
      <p class="muted">School inboxes sometimes put it in Junk or Quarantine.</p></div>
      <div class="as-error"></div>
      <button class="ios-primary" data-act="done">I've clicked the link</button>
      <button class="link" data-act="resend">Send the email again</button>
      <button class="link muted" data-act="out">Use a different account</button>`;
    const err = sheet.querySelector('.as-error');
    sheet.querySelector('[data-act=done]').onclick = async () => {
      const u = await C.refreshUser();
      if (u?.verified) onUser(u);
      else err.textContent = "Not confirmed yet. Click the link in the email, then try again.";
    };
    sheet.querySelector('[data-act=resend]').onclick = async () => {
      try { await C.resendVerification(); toast('Sent again'); } catch (ex) { err.textContent = authError(ex); }
    };
    sheet.querySelector('[data-act=out]').onclick = () => signOutSafely();
  }

  // persona picker
  let pick = null;
  function viewPersona() {
    if (!pick) pick = { persona: profile?.persona || { style: 'cartoon', seed: P.randomSeed() }, name: profile?.name || me?.name || '', mood: 'happy', grid: null };
    const styleKeys = Object.keys(P.styles);
    if (!pick.grid || pick.grid[0].style !== pick.persona.style) pick.grid = P.candidates(pick.persona.style, 12);
    sheet.innerHTML = `
      <div class="as-head"><h2>Your persona</h2><p>It sits on top of every list you share and reacts to how the list is going.</p></div>
      <div class="pp">
        <div class="pp-stage mood-${pick.mood}"><img class="pp-big" src="${P.dataUri(pick.persona, pick.mood)}" alt=""><span class="badge"></span></div>
        <div class="pp-moods">${P.MOODS.map((m) => `<button data-mood="${m}" class="${m === pick.mood ? 'on' : ''}"><img src="${P.dataUri(pick.persona, m)}" alt=""><span>${m}</span></button>`).join('')}</div>
      </div>
      <div class="seg">${styleKeys.map((k) => `<button data-style="${k}" class="${k === pick.persona.style ? 'on' : ''}">${P.styles[k].label}</button>`).join('')}</div>
      <div class="pp-grid">${pick.grid.map((c, i) => `<button data-i="${i}" class="${c.seed === pick.persona.seed ? 'on' : ''}"><img src="${P.dataUri(c, 'neutral')}" alt=""></button>`).join('')}</div>
      <button class="link" data-act="shuffle">&#x21bb; Show me more</button>
      <input class="pp-name" placeholder="Your name (shown to people you share with)" value="${esc(pick.name)}" maxlength="40">
      <div class="as-error"></div>
      <button class="ios-primary" data-act="save">Save persona</button>
      ${profile?.persona ? '' : '<button class="link muted" data-act="out">Sign out</button>'}
      <p class="credit">${esc(P.styles[pick.persona.style].credit)}, via DiceBear</p>`;
    sheet.querySelector('[data-act=out]')?.addEventListener('click', async () => { await signOutSafely(); closeSheet(); });
    sheet.querySelectorAll('[data-mood]').forEach((b) => (b.onclick = () => { pick.mood = b.dataset.mood; renderSheet(); }));
    sheet.querySelectorAll('[data-style]').forEach((b) => (b.onclick = () => {
      pick.grid = P.candidates(b.dataset.style, 12);
      pick.persona = pick.grid[0];
      renderSheet();
    }));
    sheet.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => { pick.persona = pick.grid[+b.dataset.i]; renderSheet(); }));
    sheet.querySelector('[data-act=shuffle]').onclick = () => { pick.grid = P.candidates(pick.persona.style, 12); renderSheet(); };
    const nameIn = sheet.querySelector('.pp-name');
    nameIn.oninput = () => { pick.name = nameIn.value; };
    sheet.querySelector('[data-act=save]').onclick = async () => {
      const name = pick.name.trim();
      if (!name) { sheet.querySelector('.as-error').textContent = 'Please add your name.'; nameIn.focus(); return; }
      try {
        await C.saveProfile({ name, persona: pick.persona });
        profile = { name, persona: pick.persona };
        window.GBAdmin?.onProfile(profile);
        people()[me.email] = profile;
        pick = null;
        renderAccountButton();
        refreshAllShared();
        startWatching();
        view = 'profile'; renderSheet();
        toast('Persona saved');
      } catch (ex) { sheet.querySelector('.as-error').textContent = authError(ex); }
    };
  }

  function viewProfile() {
    sheet.innerHTML = `
      <div class="pp-stage mood-happy big"><img class="pp-big" src="${P.dataUri(profile.persona, 'happy')}" alt=""><span class="badge"></span></div>
      <h2 class="center">${esc(profile.name)}</h2>
      <p class="center muted">${esc(me.email)}</p>
      <p class="center small">Type <b>@</b> and a name in a block's title to share that list.</p>
      ${window.GBAdmin?.isAdmin ? '<button class="ios-secondary admin" data-act="admin">Admin dashboard</button>' : ''}
      <button class="ios-secondary" data-act="edit">Change persona or name</button>
      <button class="ios-secondary danger" data-act="out">Sign out</button>
      <button class="ios-primary" data-act="close">Done</button>
      <p class="center muted small about">GlassBoard ${esc(window.GBUpdate?.current || '')} · <button class="link inline" data-act="upd">Check for updates</button></p>`;
    sheet.querySelector('[data-act=upd]').onclick = async (e) => {
      e.currentTarget.textContent = 'Checking…';
      const s = await window.GBUpdate?.check();
      e.currentTarget.textContent = !s ? 'Check for updates'
        : s.status === 'current' ? "You're up to date" : s.status === 'idle' ? 'Updates are checked in the installed app' : `Version ${s.latest} is available`;
    };
    sheet.querySelector('[data-act=admin]')?.addEventListener('click', () => { closeSheet(); window.GBAdmin.open(); });
    sheet.querySelector('[data-act=edit]').onclick = () => { pick = null; view = 'persona'; renderSheet(); };
    sheet.querySelector('[data-act=out]').onclick = async (e) => {
      e.currentTarget.disabled = true; e.currentTarget.textContent = 'Saving your board…';
      await signOutSafely(); closeSheet(); toast('Signed out. Your board is saved in your account.');
    };
    sheet.querySelector('[data-act=close]').onclick = closeSheet;
  }

  async function signOutSafely() {
    try { await window.BoardSync?.flush(5000); } catch {}
    try { await window.GBAdmin?.beforeSignOut(); } catch {}
    await C.signOut();
  }

  // one-time question when an account signs in on a computer that already has blocks
  hooks.askImport = (n) => new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'gb-dialog-backdrop';
    d.innerHTML = `<div class="gb-dialog" role="dialog" aria-modal="true">
      <h3>Move this computer's blocks into your account?</h3>
      <p>This computer has <b>${n}</b> block${n === 1 ? '' : 's'} from before you signed in. Move ${n === 1 ? 'it' : 'them'} into your account so ${n === 1 ? 'it shows' : 'they show'} up on all your devices?</p>
      <p class="muted">If you choose "Keep separate", they stay on this computer and appear when nobody is signed in.</p>
      <button class="ios-primary" data-a="yes">Move into my account</button>
      <button class="link" data-a="no">Keep separate</button></div>`;
    document.body.appendChild(d);
    document.body.classList.add('modal-open');
    d.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      d.remove();
      if (backdrop.hidden) document.body.classList.remove('modal-open');
      resolve(a === 'yes');
    });
  });

  // ---------------- auth state ----------------
  async function onUser(u) {
    const changed = (u?.uid || null) !== (me?.uid || null) || (u?.verified !== me?.verified);
    me = u;
    window.GBAdmin?.onUser(u);
    // Board first: nothing may touch the board (people cache, shared lists) until the right
    // account's board is open. Signed out / unconfirmed → this computer's own board.
    if (!u || !u.verified) {
      profile = null;
      stopWatching();
      window.GBCollab?.reset();
      renderAccountButton();
      await window.BoardSync?.enterGuest();
      if (me !== u) return;
      if (!u) { if (view && view !== 'signin' && view !== 'signup' && view !== 'notsetup') { view = 'signin'; renderSheet(); } return; }
      if (!backdrop.hidden || changed) openSheet('verify');
      return;
    }
    await window.BoardSync?.enterAccount(u);   // this account's own board, the same on all its devices
    if (me !== u) return;
    try { profile = await C.getProfile(); } catch { profile = null; }
    if (me !== u) return;
    window.GBAdmin?.onProfile(profile);
    if (profile) people()[u.email] = { name: profile.name, persona: profile.persona };
    renderAccountButton();
    if (!profile?.persona) { openSheet('persona'); return; }
    if (view === 'signin' || view === 'signup' || view === 'verify') closeSheet();
    startWatching();
    refreshAllShared();
  }

  // ---------------- live lists ----------------
  function startWatching() {
    stopWatching();
    unwatchLists = C.watchLists(onLists);
  }
  function stopWatching() {
    unwatchLists?.(); unwatchLists = null;
    unwatchProfiles?.(); unwatchProfiles = null; watchedEmails = '';
  }

  function placeForNew() {
    const n = state.tasks.filter((t) => t.shared).length % 6;
    const p = toWorld(innerWidth / 2, innerHeight / 2);
    return { x: p.x - 140 + n * 26, y: p.y - 60 + n * 26 };
  }

  const goneTimers = new Map();  // block -> timer (see "Lists that disappeared")
  const lastLists = new Map();   // listId -> latest list data (for blocks that board sync adds)
  const seenChange = new Map();  // listId -> lastChange.at already seen (only newer changes notify)
  hooks.fillShared = (t) => { const l = t.shared?.id && lastLists.get(t.shared.id); if (l && me) applyRemote(t, l); };

  function onLists(lists, { fromCache }) {
    if (!me) return;
    const ids = new Set(lists.map((l) => l.id));
    for (const l of lists) lastLists.set(l.id, l);
    for (const l of lists) {
      let t = state.tasks.find((x) => x.shared?.id === l.id);
      if (!t) {
        if (window.BoardSync?.isDismissed(l.id)) continue;   // you removed it on another device
        const p = placeForNew();
        t = createTask(p.x, p.y, []);
        t.shared = { id: l.id, account: me.email };
        renameTask(t.id, 'sh-' + l.id);
        if (l.ownerEmail !== me.email) {
          toast(`${displayName(l.ownerEmail)} shared "${l.title || 'a list'}" with you`);
          if (!fromCache) window.GBCollab?.notify(l.id, `${displayName(l.ownerEmail)} shared a list with you`, l.title || 'A shared list');
        }
      }
      applyRemote(t, l);
    }
    // Lists that disappeared:
    //  - your own list: you deleted it on another of your devices → remove it here too
    //  - someone else's: wait a moment; if you left it on another device, board sync removes the block.
    //    Otherwise (the owner deleted it, or removed you) it becomes an ordinary block of your own.
    if (!fromCache) {
      for (const t of [...state.tasks]) {
        if (!(t.shared?.id && t.shared.account === me.email && !t.shared.pending && !ids.has(t.shared.id))) continue;
        const listId = t.shared.id;
        synced.delete(listId);
        if (t.shared.owner === me.email) { removeTaskLocal(t.id); drawLinks(); updateEmpty(); save(); continue; }
        if (goneTimers.has(t)) continue;
        goneTimers.set(t, setTimeout(() => {
          goneTimers.delete(t);
          if (!state.tasks.includes(t) || t.shared?.id !== listId || lastLists.has(listId)) return;
          toast(`"${t.title || 'A list'}" is no longer shared`);
          t.shared = null;
          updateCard(t); save();
        }, 2500));
      }
    }
    for (const id of [...lastLists.keys()]) if (!ids.has(id)) lastLists.delete(id);
    window.GBCollab?.lists(lists);
    watchPeople();
  }

  function watchPeople() {
    const emails = new Set();
    for (const t of state.tasks) if (t.shared?.members) t.shared.members.forEach((e) => emails.add(e));
    if (me) emails.add(me.email);
    const key = [...emails].sort().join(',');
    if (key === watchedEmails) return;
    watchedEmails = key;
    unwatchProfiles?.();
    unwatchProfiles = C.watchProfiles([...emails], (map) => {
      for (const [email, p] of map) people()[email] = { name: p.name, persona: p.persona };
      refreshAllShared();
      save();
    });
  }

  const isEditing = (t) => {
    const el = cards.get(t.id);
    const a = document.activeElement;
    return !!(el && a && el.contains(a) && (a.isContentEditable || a.tagName === 'INPUT'));
  };

  function itemsFrom(l) {
    return Object.entries(l.items || {})
      .map(([id, v]) => ({ id, text: v.text || '', done: !!v.done, order: v.order ?? 0, doneBy: v.doneBy || null, doneAt: v.doneAt || null }))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map(({ order, ...rest }) => rest);
  }

  function snapshotOf(t) {
    return {
      title: t.title || '',
      when: JSON.stringify(t.when || null),
      poll: JSON.stringify(t.poll || null),
      items: Object.fromEntries(t.items.map((it, i) => [it.id, { text: it.text || '', done: !!it.done, order: i, doneBy: it.doneBy || null, doneAt: it.doneAt || null }])),
    };
  }

  function applyRemote(t, l) {
    // never yank text out from under someone typing, or overwrite edits not yet sent
    if (isEditing(t) || pushTimers.has(l.id)) { t._pendingRemote = l; return; }
    t._pendingRemote = null;
    const prevProgress = t.shared?.lastProgressAt || 0;
    const before = { items: t.items || [], title: t.title, when: JSON.stringify(t.when || null), poll: JSON.stringify(t.poll || null) };
    t.title = l.title || '';
    t.items = itemsFrom(l);
    t.when = l.when || null;
    t.poll = l.poll || null;
    t.shared = {
      id: l.id, account: me.email, owner: l.ownerEmail, members: l.members || [],
      createdAt: l.createdAt || Date.now(), lastProgressAt: l.lastProgressAt || null, lastProgressBy: l.lastProgressBy || null,
      out: l.out || [], votes: l.votes || {},
    };
    syncFiles(t, l.files || {});
    const ch = l.lastChange;
    const seen = seenChange.get(l.id);
    seenChange.set(l.id, ch?.at || 0);
    if (ch && seen !== undefined && ch.at > seen && ch.by && ch.by !== me.email) window.GBCollab?.remoteChange(t, ch, before);
    synced.set(l.id, snapshotOf(t));
    const el = cards.get(t.id);
    if (el) {
      el.querySelector('.title').textContent = t.title;
      renderItems(t);
      updateCard(t);
      drawLinks();
    }
    if (l.lastProgressAt && l.lastProgressAt > prevProgress && l.lastProgressBy && l.lastProgressBy !== me.email && prevProgress) {
      celebrate(t);
    }
    save();
  }

  document.addEventListener('focusout', () => setTimeout(() => {
    for (const t of state.tasks) if (t._pendingRemote && !isEditing(t) && !pushTimers.has(t._pendingRemote.id)) applyRemote(t, t._pendingRemote);
  }, 50));

  // local edit → push only what changed, item by item (so two people can tick different tasks at once)
  hooks.changed = (t) => {
    if (!t.shared?.id || !me?.verified || t.shared.account !== me.email) return;
    const id = t.shared.id;
    clearTimeout(pushTimers.get(id));
    pushTimers.set(id, setTimeout(() => push(t), 350));
    updateCard(t);
    uploadPending(t);   // newly attached files
  };

  async function push(t) {
    const id = t.shared?.id;
    pushTimers.delete(id);
    if (!id) return;
    const prev = synced.get(id) || { title: '', when: 'null', poll: 'null', items: {} };
    const now = Date.now();
    // stamp who ticked what, and when
    for (const it of t.items) {
      const was = prev.items[it.id];
      if (it.done && !was?.done) { it.doneBy = me.email; it.doneAt = now; }
      if (!it.done) { it.doneBy = null; it.doneAt = null; }
    }
    const cur = snapshotOf(t);
    const fields = {};
    let progressed = false;
    let what = null;
    if (cur.title !== prev.title) { fields.title = cur.title; what = 'title'; }
    if (cur.when !== prev.when) { fields.when = t.when || null; what = 'date'; }
    if (cur.poll !== prev.poll) { fields.poll = t.poll || null; what = what || 'poll'; }
    for (const [iid, v] of Object.entries(cur.items)) {
      const p = prev.items[iid];
      if (!p || p.text !== v.text || p.done !== v.done || p.order !== v.order) {
        fields['items.' + iid] = v;
        if (v.done && !p?.done) progressed = true;
        what = !p ? (v.text ? 'add' : what || 'edit') : what || 'edit';
      }
    }
    for (const iid of Object.keys(prev.items)) if (!cur.items[iid]) { fields['items.' + iid] = C.DELETE; what = what || 'edit'; }
    if (progressed) what = 'tick';
    if (progressed) {
      fields.lastProgressAt = now; fields.lastProgressBy = me.email;
      t.shared.lastProgressAt = now; t.shared.lastProgressBy = me.email;
      celebrate(t);
    }
    if (!Object.keys(fields).length) return;
    fields.lastChange = { by: me.email, at: now, what: what || 'edit' };
    seenChange.set(id, now);
    synced.set(id, cur);
    updateCard(t);
    try { await C.patchList(id, fields); }
    catch (ex) { toast("Couldn't sync that change. It will retry when you edit again."); synced.delete(id); console.warn(ex); }
  }

  // ---------------- files on shared lists ----------------
  // A file attached to a shared list is uploaded to the list (in pieces, up to 10 MB a file) and every
  // member's copy downloads it once into its own attachments folder. In t.attachments these have
  // { shared: true, parts }. Files over 10 MB stay on the computer they were attached on.
  const xfer = new Map();       // attachment id -> 'up' | 'down' | 'failed'
  const removing = new Set();   // attachment ids being removed for everyone
  const retryAfter = new Map(); // attachment id -> time an upload may be tried again
  const warnedBig = new Set();
  const checked = new Set();    // stored names already looked for on this computer
  const FILE_MAX = C.FILE_MAX || 10 * 1024 * 1024;
  const tooBig = (a) => (a.size || 0) > FILE_MAX;
  const canSync = (t) => !!(t.shared?.id && me?.verified && t.shared.account === me.email && !t.shared.pending);
  const rerenderAtts = (t) => { if (cards.has(t.id)) { renderAtts(t); drawLinks(); } };

  hooks.attStatus = (t, a) => {
    if (!t.shared?.id) return '';
    const x = xfer.get(a.id);
    if (x === 'up') return 'Uploading…';
    if (x === 'down') return 'Downloading…';
    if (x === 'failed') return "Couldn't download, click to try again";
    if (!a.shared && tooBig(a)) return 'Only you (over 10 MB)';
    return '';
  };

  function syncFiles(t, files) {
    const before = JSON.stringify(t.attachments || []);
    const out = [];
    for (const a of t.attachments || []) {
      if (a.shared && !files[a.id] && xfer.get(a.id) !== 'up') { window.board.deleteAtt(a.stored); checked.delete(a.stored); continue; }   // someone removed it
      out.push(a);
    }
    for (const [id, f] of Object.entries(files)) {
      if (removing.has(id) || !f?.stored) continue;
      const fields = { id, name: f.name || 'file', ext: f.ext || '', size: f.size || 0, image: !!f.image, stored: f.stored, parts: f.parts || 1, shared: true, by: f.by || null, at: f.at || 0 };
      const a = out.find((x) => x.id === id);
      if (a) Object.assign(a, fields); else out.push(fields);
    }
    t.attachments = out;
    if (JSON.stringify(out) !== before) rerenderAtts(t);
    fetchMissing(t);
    uploadPending(t);
  }

  async function fetchAtt(t, a) {
    const listId = t.shared?.id;
    if (!listId || xfer.get(a.id) === 'down') return false;
    xfer.set(a.id, 'down'); rerenderAtts(t);
    try {
      const bytes = await C.downloadFile(listId, a);
      if (!(await window.board.writeAtt(a.stored, bytes))) throw new Error('could not save');
      xfer.delete(a.id); rerenderAtts(t);
      return true;
    } catch (e) {
      console.warn('file download failed', e?.code || e);
      xfer.set(a.id, 'failed'); rerenderAtts(t);
      return false;
    }
  }
  hooks.fetchAtt = (t, a) => { if (xfer.get(a.id) === 'failed') xfer.delete(a.id); return fetchAtt(t, a); };

  async function fetchMissing(t) {
    for (const a of [...t.attachments]) {
      if (!a.shared || xfer.has(a.id) || checked.has(a.stored)) continue;
      checked.add(a.stored);
      if (!(await window.board.attExists(a.stored))) await fetchAtt(t, a);
    }
  }

  async function uploadPending(t) {
    if (!canSync(t)) return;
    const listId = t.shared.id;
    for (const a of [...t.attachments]) {
      if (a.shared || xfer.has(a.id) || (retryAfter.get(a.id) || 0) > Date.now()) continue;
      if (tooBig(a)) {
        if (!warnedBig.has(a.id)) { warnedBig.add(a.id); toast(`"${a.name}" is over 10 MB, so only you can see it`); }
        continue;
      }
      xfer.set(a.id, 'up'); rerenderAtts(t);
      try {
        const bytes = await window.board.readAtt(a.stored);
        if (bytes) {   // not on this computer: the computer that has it will upload it
          const entry = await C.uploadFile(listId, a, new Uint8Array(bytes));
          if (entry) { Object.assign(a, { shared: true, parts: entry.parts, by: entry.by, at: entry.at }); checked.add(a.stored); save(); }
        }
      } catch (e) {
        console.warn('file upload failed', e?.code || e);
        retryAfter.set(a.id, Date.now() + 60e3);
        toast(`Couldn't share "${a.name}". It will try again in a minute.`);
      }
      xfer.delete(a.id); rerenderAtts(t);
    }
  }

  hooks.attRemoved = (t, a) => {
    if (!a.shared || !canSync(t)) return;
    removing.add(a.id);
    C.deleteFile(t.shared.id, a)
      .catch((e) => { console.warn(e); toast(`Couldn't remove "${a.name}" for everyone.`); })
      .finally(() => setTimeout(() => removing.delete(a.id), 3000));
  };

  // ---------------- sharing ----------------
  async function addMember(t, email) {
    email = lower(email);
    if (!EMAIL_RE.test(email)) return;
    if (!C.available) { openSheet('notsetup'); return; }
    if (!me) { toast('Sign in to share lists'); openSheet('signin'); return; }
    if (!me.verified) { openSheet('verify'); return; }
    if (!profile?.persona) { openSheet('persona'); return; }
    if (email === me.email) return;
    rememberContact(email);
    try {
      if (!t.shared?.id) {
        const id = C.newListId();
        t.shared = { id, account: me.email, owner: me.email, members: [me.email, email], createdAt: Date.now(), lastProgressAt: null, pending: true };
        renameTask(t.id, 'sh-' + id);
        updateCard(t);
        const snap = snapshotOf(t);
        await C.createList(id, { title: snap.title, color: t.color, items: snap.items, members: [email], when: t.when || null, poll: t.poll || null });
        delete t.shared.pending;
        synced.set(id, snap);
        save();
        uploadPending(t);   // files already on the block
        toast(`Shared with ${displayName(email)}`);
      } else if (t.shared.owner === me.email) {
        if (t.shared.members.includes(email)) return;
        t.shared.members = [...t.shared.members, email];
        updateCard(t);
        await C.addMembers(t.shared.id, [email]);
        toast(`Shared with ${displayName(email)}`);
      } else {
        toast(`Only ${displayName(t.shared.owner)} (the list's owner) can add people`);
      }
    } catch (ex) {
      console.warn(ex);
      toast("Couldn't share the list. Check your internet connection.");
      if (t.shared?.pending) { t.shared = null; updateCard(t); }
    }
    watchPeople();
  }

  async function removeMember(t, email) {
    if (!t.shared || t.shared.owner !== me?.email) return;
    if (!confirm(`Stop sharing "${t.title || 'this list'}" with ${displayName(email)}?`)) return;
    t.shared.members = t.shared.members.filter((e) => e !== email);
    updateCard(t);
    try { await C.removeMember(t.shared.id, email); } catch { toast("Couldn't update the list."); }
  }

  hooks.beforeDelete = (t) => {
    if (!t.shared?.id || !me || t.shared.account !== me.email) return true;
    const { id, owner } = t.shared;
    // the live update triggered by leaving/deleting may clear t.shared before these calls return
    if (owner === me.email) {
      if (!confirm(`Delete "${t.title || 'this list'}" for everyone it's shared with?`)) return false;
      t.shared = null;
      C.deleteList(id).catch(() => toast("Couldn't delete it online. It's removed from your board."));
    } else {
      if (!confirm(`Leave "${t.title || 'this list'}"? It will disappear from your board.`)) return false;
      t.shared = null;
      C.leaveList(id).catch(() => toast("Couldn't leave the list online."));
    }
    synced.delete(id);
    return true;
  };

  // ---------------- @ mentions in block titles ----------------
  const pop = document.getElementById('mention-pop');
  let popState = null;   // { t, titleEl, rows, sel, start }
  let searchSeq = 0;

  hooks.rendered = (t, el) => {
    el.insertAdjacentHTML('afterbegin', '<div class="persona-top" hidden><img alt=""><span class="badge"></span></div>');
    el.querySelector('.bar').insertAdjacentHTML('afterend', '<div class="members" hidden></div>');
    const titleEl = el.querySelector('.title');
    titleEl.dataset.placeholder = 'Title  (type @ to share)';
    titleEl.addEventListener('input', () => mentionCheck(t, titleEl));
    titleEl.addEventListener('keydown', (e) => onMentionKey(e, t, titleEl), true);
    titleEl.addEventListener('blur', () => setTimeout(() => { hidePop(); commitMentions(t, titleEl); }, 150));
    window.GBCollab?.rendered(t, el);
  };

  function caretOffset(node) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return node.textContent.length;
    const r = sel.getRangeAt(0).cloneRange();
    const all = document.createRange();
    all.selectNodeContents(node);
    all.setEnd(r.endContainer, r.endOffset);
    return all.toString().length;
  }

  async function mentionCheck(t, titleEl) {
    const text = titleEl.textContent;
    const caret = caretOffset(titleEl);
    const m = /(^|\s)@([^\s@]*(?:@[^\s]*)?)$/.exec(text.slice(0, caret));
    if (!m) return hidePop();
    const q = lower(m[2]);
    const start = caret - m[2].length - 1;
    const seq = ++searchSeq;
    const rows = new Map();
    const add = (email, name, persona) => { if (email && email !== me?.email && !rows.has(email)) rows.set(email, { email, name, persona }); };
    // people you've shared with before come first
    for (const email of contacts()) {
      const p = personOf(email);
      if (!q || email.startsWith(q) || lower(p.name).startsWith(q) || lower(p.name).split(' ').some((w) => w.startsWith(q))) add(email, p.name, p.persona);
    }
    showPop(t, titleEl, start, rows, q);
    if (C.available && me?.verified && q) {
      try {
        const found = await C.searchUsers(q);
        if (seq !== searchSeq) return;
        for (const u of found) { add(u.email, u.name, u.persona); people()[u.email] = { name: u.name, persona: u.persona }; }
      } catch {}
      showPop(t, titleEl, start, rows, q);
    }
  }

  function showPop(t, titleEl, start, rowsMap, q) {
    const rows = [...rowsMap.values()].slice(0, 7);
    if (EMAIL_RE.test(q) && !rowsMap.has(q)) rows.push({ email: q, name: '', persona: null, invite: true });
    let html;
    if (!C.available) html = '<div class="mp-note">Sharing isn\'t set up yet. Click to learn more.</div>';
    else if (!me) html = '<div class="mp-note">Sign in to share this list. Click here.</div>';
    else if (!rows.length) html = `<div class="mp-note">${q ? 'No GlassBoard user found. Type their full email to invite them.' : 'Type a name or email'}</div>`;
    else html = rows.map((r, i) => `
      <div class="mp-row${i === 0 ? ' sel' : ''}" data-i="${i}">
        ${r.persona ? `<img class="av" src="${P.dataUri(r.persona, 'happy')}" alt="">` : `<span class="av initial">${esc((r.name || r.email)[0].toUpperCase())}</span>`}
        <span class="mp-text"><b>${esc(r.invite ? 'Share with ' + r.email : r.name || r.email.split('@')[0])}</b><small>${esc(r.invite ? "They'll see it when they sign up with this email" : r.email)}</small></span>
      </div>`).join('');
    pop.innerHTML = html;
    pop.hidden = false;
    const rect = titleEl.getBoundingClientRect();
    pop.style.left = Math.min(rect.left, innerWidth - 330) + 'px';
    pop.style.top = rect.bottom + 6 + 'px';
    popState = { t, titleEl, rows, sel: 0, start };
    pop.querySelectorAll('.mp-row').forEach((row) => row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(+row.dataset.i); }));
    pop.querySelector('.mp-note')?.addEventListener('mousedown', (e) => { e.preventDefault(); if (!C.available || !me) { hidePop(); openSheet(); } });
  }
  function hidePop() { pop.hidden = true; popState = null; }

  function onMentionKey(e, t, titleEl) {
    if (!popState || pop.hidden) {
      if (e.key === 'Enter') commitMentions(t, titleEl);
      return;
    }
    const n = popState.rows.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!n) return;
      popState.sel = (popState.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      pop.querySelectorAll('.mp-row').forEach((r, i) => r.classList.toggle('sel', i === popState.sel));
    } else if ((e.key === 'Enter' || e.key === 'Tab') && n) {
      e.preventDefault(); e.stopImmediatePropagation();
      choose(popState.sel);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      hidePop();
    }
  }

  function choose(i) {
    const { t, titleEl, rows, start } = popState;
    const r = rows[i];
    if (!r) return;
    const text = titleEl.textContent;
    const caret = caretOffset(titleEl);
    const next = (text.slice(0, start) + text.slice(caret)).replace(/\s{2,}/g, ' ');
    titleEl.textContent = next;
    t.title = next.trim();
    const range = document.createRange();
    const node = titleEl.firstChild || titleEl;
    range.setStart(node, Math.min(start, node.textContent?.length ?? 0));
    range.collapse(true);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    hidePop();
    if (r.name || r.persona) people()[r.email] = { name: r.name, persona: r.persona };
    hooks.changed(t);
    addMember(t, r.email);
  }

  // full emails typed without picking a suggestion are shared on Enter / leaving the title
  function commitMentions(t, titleEl) {
    const found = [];
    const next = titleEl.textContent.replace(/(^|\s)@([^\s@]+@[^\s@]+\.[^\s@]+)/g, (all, sp, email) => { found.push(email); return sp; }).replace(/\s{2,}/g, ' ');
    if (!found.length) return;
    titleEl.textContent = next;
    t.title = next.trim();
    hooks.changed(t);
    save();
    found.forEach((e) => addMember(t, e));
  }

  // ---------------- personas on shared blocks ----------------
  const BADGES = { happy: '✨', cool: '🏆', neutral: '', sad: '💧', angry: '💢' };
  const MOOD_TEXT = {
    happy: 'happy: something just got done',
    cool: 'feeling cool: everything is done',
    neutral: 'waiting for the first task to be done',
    sad: 'sad: no progress for a few hours',
    angry: 'angry: no progress for over a day',
  };

  hooks.updated = (t, el) => {
    const top = el.querySelector('.persona-top');
    const mem = el.querySelector('.members');
    if (!top || !mem) return;
    const sh = t.shared;
    el.classList.toggle('shared', !!sh?.id);
    if (!sh?.id) { top.hidden = true; mem.hidden = true; window.GBCollab?.updated(t, el); return; }
    const owner = sh.owner || me?.email;
    const ownerP = personOf(owner);
    const done = t.items.filter((i) => i.done).length;
    const mood = P.moodFor({ total: t.items.length, done, lastProgressAt: sh.lastProgressAt, createdAt: sh.createdAt });
    top.hidden = false;
    const img = top.querySelector('img');
    const src = ownerP.persona ? P.dataUri(ownerP.persona, mood) : '';
    if (img.getAttribute('src') !== src) { if (src) img.src = src; else img.removeAttribute('src'); }
    top.classList.toggle('no-persona', !ownerP.persona);
    for (const m of P.MOODS) top.classList.toggle('mood-' + m, m === mood);
    top.querySelector('.badge').textContent = BADGES[mood];
    top.title = `${owner === me?.email ? 'You' : displayName(owner)} (${MOOD_TEXT[mood]})`;

    const members = sh.members || [];
    const out = sh.out || [];
    const sig = members.join(',') + '|' + members.map((e) => personOf(e).persona?.seed || '').join(',') + '|' + (owner === me?.email) + '|' + out.join(',');
    if (mem.dataset.sig !== sig) {
      mem.dataset.sig = sig;
      mem.innerHTML = members.map((email) => `
        <span class="chip${out.includes(email) ? ' out' : ''}" title="${esc(displayName(email))} (${esc(email)})${email === owner ? ' · owner' : ''}${out.includes(email) ? ' · out: not available' : ''}">
          ${avatarHTML(email, 'neutral')}<span class="chip-name">${esc(email === me?.email ? 'You' : displayName(email))}</span>
          ${owner === me?.email && email !== owner ? `<button class="chip-x" data-email="${esc(email)}" title="Stop sharing with this person">&times;</button>` : ''}
        </span>`).join('') + (me && members.includes(me.email)
          ? `<button class="chip out-btn${out.includes(me.email) ? ' back' : ''}" title="${out.includes(me.email) ? "Tell everyone you're available again" : "Tell everyone you can't take part in this one"}">${out.includes(me.email) ? "I'm back" : "I'm out"}</button>` : '');
      mem.querySelector('.out-btn')?.addEventListener('click', (e) => { e.stopPropagation(); window.GBCollab?.toggleOut(t); });
      mem.querySelectorAll('.chip-x').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); removeMember(t, b.dataset.email); }));
    }
    mem.hidden = false;
    window.GBCollab?.updated(t, el);
  };

  function celebrate(t) {
    const top = cards.get(t.id)?.querySelector('.persona-top');
    if (!top) return;
    top.classList.remove('celebrate');
    void top.offsetWidth;
    top.classList.add('celebrate');
    setTimeout(() => top.classList.remove('celebrate'), 1700);
  }

  function refreshAllShared() { for (const t of state.tasks) if (cards.has(t.id)) updateCard(t); }
  setInterval(refreshAllShared, 60e3);   // moods drift with time (sad after 6 h, angry after a day)

  window.GBShare = {
    me: () => me, personOf, displayName, avatarHTML, toast, celebrate,
    pushNow: (t) => hooks.changed(t),
    seenChange,
  };

  // ---------------- start ----------------
  renderAccountButton();
  const boot = () => {
    refreshAllShared();
    C.onUser(onUser);
    let onboarded = false;
    try { onboarded = localStorage.getItem('gb-onboarded') === '1'; } catch {}
    if (C.available && !onboarded) setTimeout(() => { if (!me && backdrop.hidden) openSheet('signin'); }, 900);
  };
  if (window.boardReady) boot(); else window.addEventListener('board-ready', boot, { once: true });
})();
