'use strict';
// Usage check-ins + the admin dashboard.
//
// CHECK-INS: every signed-in copy of the app updates stats/{uid} when it signs in, every 5 minutes while
//   open, when the window comes back into focus, and when it quits or signs out:
//   { email, name, verified, createdAt, firstSeen, lastSeen, listsOwned, listsJoined, blocks,
//     devices: { <deviceId>: { version, platform, lastSeen, closed } } }   (one entry per computer)
//   Only admins (and the person themself) can read it (firestore.rules).
//
// DASHBOARD: accounts listed by email in meta/admins see "Admin dashboard" in their account menu:
//   live counts, versions, Windows/Mac, shared lists, sign-ups per week, everyone's last-seen time,
//   and the list of admins (admins can add/remove other admins here).
(() => {
  const C = window.Cloud;
  const P = window.Persona;
  if (!C?.available || !C.reportStats) { window.GBAdmin = { onUser() {}, onProfile() {}, isAdmin: false, open() {} }; return; }

  const EVERY = 5 * 60 * 1000;
  const ONLINE = 6 * 60 * 1000;        // seen within the last check-in window
  const DAY = 864e5;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lower = (s) => String(s || '').trim().toLowerCase();
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  let me = null, myName = '', beat = null, lastBeat = 0, deviceId = null;
  // called just before signing out, while this account can still write its check-in
  const beforeSignOut = () => report(true).catch(() => {});
  const api = { isAdmin: false, onUser, onProfile, open, beforeSignOut };
  window.GBAdmin = api;

  // ---------------- check-ins ----------------
  // closed = this copy is quitting / signing out (so it isn't shown as online for the next few minutes)
  async function report(closed = false) {
    if (!me) return;
    lastBeat = Date.now();
    const onAccountBoard = me.verified && window.BoardSync?.account?.uid === me.uid;
    const shared = onAccountBoard ? state.tasks.filter((t) => t.shared?.id) : [];
    const owned = shared.filter((t) => t.shared.owner === me.email).length;
    if (!deviceId) deviceId = (await window.board.getDevice()).deviceId;
    const fields = {
      name: (myName || me.name || '').slice(0, 60),
      createdAt: me.createdAt || null,
      device: {
        id: deviceId,
        version: String(window.GBUpdate?.current || (await window.board.version()) || '0').slice(0, 20),
        platform: ['win32', 'darwin', 'linux'].includes(window.board.platform) ? window.board.platform : 'linux',
        closed: !!closed,
      },
    };
    if (onAccountBoard) Object.assign(fields, { listsOwned: owned, listsJoined: shared.length - owned, blocks: state.tasks.length });
    try { await C.reportStats(fields); } catch (e) { console.warn('check-in failed', e?.code || e); }
  }
  window.addEventListener('focus', () => { if (me && Date.now() - lastBeat > 2 * 60 * 1000) report(); });
  window.addEventListener('beforeunload', () => { if (me) report(true); });

  async function onUser(u) {
    if (!u || u.uid !== me?.uid) myName = '';   // never carry one account's name over to the next
    me = u || null;
    clearInterval(beat); beat = null;
    api.isAdmin = false;
    if (!me) { close(); return; }
    report();
    beat = setInterval(report, EVERY);
    api.isAdmin = me.verified ? await C.isAdmin() : false;
    if (!api.isAdmin) close();
  }
  function onProfile(p) { myName = p?.name || ''; }

  // ---------------- dashboard ----------------
  let el = null, unsubs = [], stats = null, profiles = null, admins = null, tick = null;
  let query = '', sort = 'seen';

  function open() {
    if (!api.isAdmin || el) return;
    el = document.createElement('div');
    el.id = 'admin';
    el.innerHTML = `<div class="ad-panel" role="dialog" aria-label="Admin dashboard">
      <header><div><h2>GlassBoard admin</h2><span class="ad-live"><i></i> Live</span></div><button class="ad-close" title="Close (Esc)">&times;</button></header>
      <div class="ad-body"><p class="ad-loading">Loading…</p></div></div>`;
    document.body.appendChild(el);
    document.body.classList.add('modal-open');
    el.querySelector('.ad-close').onclick = close;
    el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); });
    unsubs = [
      C.watchStats((s) => { stats = s; render(); }),
      C.watchAllProfiles((p) => { profiles = p; render(); }),
      C.watchAdmins((a) => { admins = a; render(); }),
    ];
    tick = setInterval(render, 30000);
  }
  function close() {
    if (!el) return;
    unsubs.forEach((u) => u?.()); unsubs = [];
    clearInterval(tick);
    el.remove(); el = null;
    stats = profiles = admins = null;
    if (document.getElementById('sheet-backdrop')?.hidden !== false) document.body.classList.remove('modal-open');
  }
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && el) { e.stopImmediatePropagation(); close(); } }, true);

  const cmpV = (a, b) => {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  };
  function ago(t, closed) {
    if (!t) return 'never (before 1.4)';
    const d = Date.now() - t;
    if (d < ONLINE && !closed) return 'online now';
    if (d < 60e3) return 'just now';
    if (d < 3600e3) return `${Math.round(d / 60e3)} min ago`;
    if (d < DAY) return `${Math.round(d / 3600e3)} h ago`;
    if (d < 30 * DAY) return `${Math.round(d / DAY)} days ago`;
    return new Date(t).toLocaleDateString();
  }
  const fmtDate = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
  const platName = (p) => ({ win32: 'Windows', darwin: 'Mac', linux: 'Linux' }[p] || '—');

  const devicesOf = (p) => Object.values(p.stats?.devices || {});
  const newest = (vs) => vs.filter(Boolean).sort(cmpV).pop();
  function people() {
    const map = new Map();
    for (const p of profiles || []) map.set(p.uid, { uid: p.uid, email: p.email, name: p.name, persona: p.persona });
    for (const s of stats || []) {
      const x = map.get(s.uid) || { uid: s.uid };
      Object.assign(x, { email: x.email || s.email, name: x.name || s.name, stats: s });
      map.set(s.uid, x);
    }
    return [...map.values()];
  }

  // a single-series horizontal bar list: label · bar · value (hover shows the exact value)
  function bars(rows, { unit = 'people' } = {}) {
    if (!rows.length) return '<p class="ad-empty">No data yet</p>';
    const max = Math.max(...rows.map((r) => r.n), 1);
    return `<div class="ad-bars">${rows.map((r) => `
      <div class="ad-bar" title="${esc(r.label)}: ${r.n} ${unit}">
        <span class="lbl">${esc(r.label)}</span>
        <span class="track"><span class="fill${r.hl ? ' hl' : ''}" style="width:${Math.max(2, (r.n / max) * 100)}%"></span></span>
        <span class="val">${r.n}</span></div>`).join('')}</div>`;
  }
  // sign-ups per week as columns (oldest → newest), value on hover and under the newest
  function columns(weeks) {
    const max = Math.max(...weeks.map((w) => w.n), 1);
    return `<div class="ad-cols">${weeks.map((w, i) => `
      <div class="ad-col" title="Week of ${esc(w.label)}: ${w.n} sign-up${w.n === 1 ? '' : 's'}">
        <span class="v">${i === weeks.length - 1 || w.n === max ? w.n : ''}</span>
        <span class="c" style="height:${w.n ? Math.max(4, (w.n / max) * 100) : 0}%"></span>
        <span class="l">${esc(w.short)}</span></div>`).join('')}</div>`;
  }

  function render() {
    if (!el) return;
    const body = el.querySelector('.ad-body');
    if (stats === null && profiles === null) { body.innerHTML = '<p class="ad-loading">Loading…</p>'; return; }
    const keepFocus = document.activeElement?.classList.contains('ad-search');
    const all = people();
    const now = Date.now();
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const seen = (p) => p.stats?.lastSeen || 0;
    const devOn = (d) => !d.closed && now - (d.lastSeen || 0) < ONLINE;
    const isOn = (p) => devicesOf(p).some(devOn);
    const allDevices = all.flatMap(devicesOf);
    const online = all.filter(isOn).length;
    const today = all.filter((p) => seen(p) >= midnight.getTime()).length;
    const week = all.filter((p) => now - seen(p) < 7 * DAY).length;
    const setup = all.filter((p) => p.persona).length;
    const latest = newest(allDevices.map((d) => d.version));

    // versions and platforms are counted per computer (one person can have a PC and a Mac)
    const byVersion = {};
    for (const d of allDevices) byVersion[d.version || '?'] = (byVersion[d.version || '?'] || 0) + 1;
    const before = all.filter((p) => !devicesOf(p).length).length;
    if (before) byVersion['before 1.4'] = before;
    const versionRows = Object.entries(byVersion).map(([label, n]) => ({ label, n, hl: label === latest }))
      .sort((a, b) => (a.label === 'before 1.4' ? 1 : b.label === 'before 1.4' ? -1 : cmpV(b.label, a.label)));
    const byPlat = {};
    for (const d of allDevices) { const k = platName(d.platform); byPlat[k] = (byPlat[k] || 0) + 1; }
    if (before) byPlat['—'] = before;
    const platRows = Object.entries(byPlat).map(([label, n]) => ({ label: label === '—' ? 'Unknown (before 1.4)' : label, n })).sort((a, b) => b.n - a.n);
    const listsOwned = all.reduce((s, p) => s + (p.stats?.listsOwned || 0), 0);
    const sharers = all.filter((p) => (p.stats?.listsOwned || 0) > 0).length;
    const weeks = [];
    const start = new Date(midnight); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));   // this Monday
    for (let i = 7; i >= 0; i--) {
      const a = new Date(start); a.setDate(a.getDate() - 7 * i);
      const b = new Date(a); b.setDate(b.getDate() + 7);
      const n = all.filter((p) => { const t = p.stats?.createdAt || p.stats?.firstSeen; return t >= a.getTime() && t < b.getTime(); }).length;
      weeks.push({ n, label: a.toLocaleDateString(), short: a.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }) });
    }

    let list = all.filter((p) => !query || `${p.name || ''} ${p.email || ''}`.toLowerCase().includes(query));
    list.sort(sort === 'name' ? (a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email))
      : sort === 'version' ? (a, b) => cmpV(newest(devicesOf(a).map((d) => d.version)) || '0', newest(devicesOf(b).map((d) => d.version)) || '0') || seen(b) - seen(a)
      : sort === 'joined' ? (a, b) => (b.stats?.createdAt || 0) - (a.stats?.createdAt || 0)
      : (a, b) => seen(b) - seen(a));

    const myEmail = lower(window.Cloud.me()?.email);
    body.innerHTML = `
      <section class="ad-kpis">
        ${[['Accounts', all.length], ['Finished setup', setup], ['Active today', today], ['Active this week', week], ['Online now', online]]
          .map(([k, v], i) => `<div class="ad-kpi${i === 4 ? ' online' : ''}"><b>${v}</b><span>${k}</span></div>`).join('')}
      </section>
      <section class="ad-grid">
        <div class="ad-card"><h4>Versions in use</h4>${bars(versionRows, { unit: 'computers' })}${latest ? `<p class="ad-note">Newest seen: ${esc(latest)}</p>` : ''}</div>
        <div class="ad-card"><h4>Windows vs Mac</h4>${bars(platRows, { unit: 'computers' })}</div>
        <div class="ad-card"><h4>Sign-ups per week</h4>${columns(weeks)}</div>
        <div class="ad-card"><h4>Shared lists</h4><div class="ad-big"><b>${listsOwned}</b><span>lists shared by ${sharers} ${sharers === 1 ? 'person' : 'people'}</span></div></div>
      </section>
      <section class="ad-card ad-people">
        <div class="ad-people-head"><h4>People (${list.length})</h4>
          <input class="ad-search" type="search" placeholder="Search name or email" value="${esc(query)}">
          <select class="ad-sort">${[['seen', 'Last seen'], ['name', 'Name'], ['version', 'Oldest version first'], ['joined', 'Newest account']].map(([v, l]) => `<option value="${v}"${v === sort ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="ad-table" role="table">
          <div class="ad-tr head" role="row"><span>Person</span><span>Last seen</span><span>Version</span><span>Device</span><span>Lists</span><span>Joined</span></div>
          ${list.map((p) => {
            const s = p.stats || {};
            const on = isOn(p);
            const devs = devicesOf(p);
            const ver = newest(devs.map((d) => d.version));
            const plats = [...new Set(devs.map((d) => platName(d.platform)))].join(' + ') || '—';
            const lastClosed = devs.length > 0 && devs.every((d) => d.closed);
            const av = p.persona ? `<img src="${P.dataUri(p.persona, on ? 'happy' : 'neutral')}" alt="">` : `<span class="ini">${esc((p.name || p.email || '?')[0].toUpperCase())}</span>`;
            const flags = [!s.verified && s.email ? 'email not confirmed' : '', !p.persona ? 'no persona yet' : ''].filter(Boolean).join(' · ');
            return `<div class="ad-tr" role="row">
              <span class="who">${av}<span><b>${esc(p.name || (p.email || '').split('@')[0])}</b><small>${esc(p.email || '')}${flags ? ` · <em>${esc(flags)}</em>` : ''}</small></span></span>
              <span class="${on ? 'on' : ''}">${on ? '<i class="dot"></i>' : ''}${esc(ago(s.lastSeen, lastClosed))}</span>
              <span class="${ver && latest && ver !== latest ? 'old' : ''}" title="${esc(devs.map((d) => platName(d.platform) + ' ' + d.version).join(', '))}">${esc(ver || '—')}</span>
              <span>${esc(plats)}</span>
              <span title="shares ${s.listsOwned || 0} · member of ${s.listsJoined || 0}">${s.listsOwned ?? '—'} / ${s.listsJoined ?? '—'}</span>
              <span>${esc(fmtDate(s.createdAt || s.firstSeen))}</span></div>`;
          }).join('') || '<p class="ad-empty">Nobody matches</p>'}
        </div>
        <p class="ad-note">Lists = shared by them / shared with them. People who haven't opened version 1.4 or newer have no last-seen info yet; the complete list of sign-ups is in Firebase → Authentication.</p>
      </section>
      <section class="ad-card ad-admins">
        <h4>Admins</h4>
        <div class="chips">${(admins || []).map((a) => `<span class="chip">${esc(a)}${a === myEmail ? ' <em>(you)</em>' : `<button data-rm="${esc(a)}" title="Remove admin">&times;</button>`}</span>`).join('')}</div>
        <form class="ad-add"><input type="email" placeholder="Add an admin by email" required><button class="ios-primary" type="submit">Add</button></form>
        <p class="ad-note">Admins see this dashboard. They must sign in with that email and confirm it.</p>
      </section>`;

    const search = body.querySelector('.ad-search');
    search.oninput = () => { query = lower(search.value); render(); };
    if (keepFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
    body.querySelector('.ad-sort').onchange = (e) => { sort = e.target.value; render(); };
    body.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = async () => {
      if (!confirm(`Remove ${b.dataset.rm} as an admin?`)) return;
      try { await C.setAdmins((admins || []).filter((a) => a !== b.dataset.rm)); } catch (e) { window.gbToast?.("Couldn't update admins"); console.warn(e); }
    }));
    body.querySelector('.ad-add').onsubmit = async (e) => {
      e.preventDefault();
      const v = lower(e.target.querySelector('input').value);
      if (!EMAIL_RE.test(v)) return;
      try { await C.setAdmins([...(admins || []), v]); window.gbToast?.(`${v} is now an admin`); } catch (ex) { window.gbToast?.("Couldn't update admins"); console.warn(ex); }
    };
  }
})();
