'use strict';
// Working together on a shared list: chat, dates, "when are you free?" poll, "I'm out", and
// notifications (sound + desktop notification) when someone else changes a list you're in.
//
// Data (see firestore.rules and ARCHITECTURE.md):
//   lists/{id}.when    { mode: 'due', date, time } | { mode: 'range', start, end, time } | { mode: 'days', days: [] }
//   lists/{id}.poll    { on: true, parts: bool }    slots = the dates in `when` (x morning/afternoon/evening)
//   lists/{id}.votes   { <emailKey>: [slotId] }      each person writes only their own answer
//   lists/{id}.out     [emails]                      people who said "I'm out"
//   lists/{id}/messages/{id}  { by, text, at, kind, edited }
// Private blocks can have a date too (t.when, synced by boardsync.js); polls and chat need a shared list.
// Dates are local calendar days 'YYYY-MM-DD'; times 'HH:MM'.

(() => {
  const C = window.Cloud;
  const S = () => window.GBShare;
  const hooks = (window.blockHooks = window.blockHooks || {});
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const myEmail = () => S()?.me()?.email || null;
  const keyOf = (e) => (C.emailKey ? C.emailKey(e) : String(e).toLowerCase().replace(/\./g, ','));
  const isShared = (t) => !!(t?.shared?.id && t.shared.account === myEmail());
  const taskOfList = (id) => state.tasks.find((t) => t.shared?.id === id);

  // ================= dates =================
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const today = () => ymd(new Date());
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const fmtDay = (s, opt = { weekday: 'short', month: 'short', day: 'numeric' }) => parse(s).toLocaleDateString(undefined, opt);
  const wd = (s) => fmtDay(s, { weekday: 'short' }) + ' ' + parse(s).getDate();   // "Wed 3"
  const fmtTime = (hm) => { if (!hm) return ''; const [h, m] = hm.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  const PARTS = { am: { label: 'Morning', time: '09:00' }, pm: { label: 'Afternoon', time: '13:00' }, eve: { label: 'Evening', time: '18:00' } };

  function daysOf(w) {
    if (!w) return [];
    if (w.mode === 'due') return w.date ? [w.date] : [];
    if (w.mode === 'days') return [...(w.days || [])].sort();
    if (w.mode === 'range' && w.start) {
      const out = [];
      for (let d = w.start; d <= (w.end || w.start) && out.length < 31; d = addDays(d, 1)) out.push(d);
      return out;
    }
    return [];
  }
  function whenText(w) {
    if (!w) return '';
    if (w.mode === 'due') return `Due ${fmtDay(w.date)}${w.time ? ' · ' + fmtTime(w.time) : ''}`;
    if (w.mode === 'range') return `${fmtDay(w.start)} – ${fmtDay(w.end || w.start)}${w.time ? ' · ' + fmtTime(w.time) : ''}`;
    const ds = daysOf(w);
    if (!ds.length) return '';
    const sameMonth = ds.every((d) => d.slice(0, 7) === ds[0].slice(0, 7));
    return sameMonth
      ? ds.map(wd).join(' · ') + ' ' + fmtDay(ds[0], { month: 'short' })
      : ds.map((d) => fmtDay(d, { weekday: 'short', month: 'short', day: 'numeric' })).join(' · ');
  }
  // 'late' | 'soon' | '' and a short "today / tomorrow / in 3 days" note
  function whenStatus(w, allDone) {
    const ds = daysOf(w);
    if (!ds.length || allDone) return { cls: allDone && ds.length ? 'done' : '', note: '' };
    const first = ds[0], last = ds[ds.length - 1], now = today();
    if (last < now) return { cls: 'late', note: 'overdue' };
    if (first <= now) return { cls: 'soon', note: 'today' };
    if (first === addDays(now, 1)) return { cls: 'soon', note: 'tomorrow' };
    const n = Math.round((parse(first) - parse(now)) / 864e5);
    return { cls: n <= 3 ? 'near' : '', note: `in ${n} days` };
  }

  // ================= poll =================
  function slotsOf(t) {
    if (!t.poll?.on) return [];
    const parts = t.poll.parts ? Object.keys(PARTS) : ['day'];
    return daysOf(t.when).flatMap((d) => parts.map((p) => ({ id: d + '|' + p, day: d, part: p })));
  }
  function tally(t) {
    const votes = t.shared?.votes || {};
    const out = new Set(t.shared?.out || []);
    const members = (t.shared?.members || []).filter((e) => !out.has(e));
    const by = {};
    for (const e of members) for (const s of votes[keyOf(e)] || []) (by[s] ||= []).push(e);
    const answered = members.filter((e) => (votes[keyOf(e)] || []).length);
    const waiting = members.filter((e) => !(votes[keyOf(e)] || []).length);
    const max = Math.max(0, ...slotsOf(t).map((s) => (by[s.id] || []).length));
    return { by, answered, waiting, max };
  }

  // ================= drawing on the block =================
  const BELL = '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z M10 20.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  const CHAT = '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M4 5.5h16v10H10l-4.5 3.5v-3.5H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  const CAL = '<svg viewBox="0 0 24 24" width="13" height="13"><rect x="3.5" y="5" width="17" height="15" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function rendered(t, el) {
    el.querySelector('.clip').insertAdjacentHTML('beforebegin', `<button class="chat-btn" title="Chat with everyone on this list" hidden>${CHAT}<span class="badge" hidden></span></button>`);
    el.querySelector('.members').insertAdjacentHTML('afterend', '<div class="when-row"><button class="when-chip"></button></div><div class="poll" hidden></div>');
    el.querySelector('.chat-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleChat(t); });
    el.querySelector('.when-chip').addEventListener('click', (e) => { e.stopPropagation(); openPicker(t, e.currentTarget); });
  }

  function updated(t, el) {
    const shared = isShared(t);
    // date chip
    const chip = el.querySelector('.when-chip');
    if (!chip) return;
    const allDone = t.items.length > 0 && t.items.every((i) => i.done);
    const st = whenStatus(t.when, allDone);
    const text = whenText(t.when);
    const html = text ? `${CAL}<span>${esc(text)}</span>${st.note ? `<em>${st.note}</em>` : ''}` : `${CAL}<span>Add date</span>`;
    if (chip.dataset.html !== html) { chip.innerHTML = html; chip.dataset.html = html; }
    chip.className = 'when-chip' + (text ? ' set ' + st.cls : ' empty');
    chip.title = text ? 'Change the date' : 'Add a due date, a date range, or pick days';
    // chat button + unread count
    const cb = el.querySelector('.chat-btn');
    cb.hidden = !shared;
    if (shared) {
      const n = unread(t.shared.id);
      const b = cb.querySelector('.badge');
      b.hidden = !n; b.textContent = n > 9 ? '9+' : n;
      cb.classList.toggle('on', openChatId === t.shared.id);
    }
    renderPoll(t, el);
    if (openChatId && t.shared?.id === openChatId) placeChat();
  }

  function renderPoll(t, el) {
    const box = el.querySelector('.poll');
    const slots = isShared(t) ? slotsOf(t) : [];
    if (!slots.length) { if (!box.hidden) { box.hidden = true; box.innerHTML = ''; box.dataset.sig = ''; } return; }
    const me = myEmail();
    const mine = new Set(t.shared.votes?.[keyOf(me)] || []);
    const amOut = (t.shared.out || []).includes(me);
    const { by, waiting, max } = tally(t);
    const days = daysOf(t.when);
    const parts = t.poll.parts ? Object.keys(PARTS) : ['day'];
    const sig = JSON.stringify([days, parts, t.shared.votes, t.shared.out, t.shared.members, amOut, t.shared.owner]);
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    const P = S();
    const cell = (d, p) => {
      const id = d + '|' + p;
      const who = by[id] || [];
      const best = max > 0 && who.length === max;
      return `<button class="pc${mine.has(id) ? ' mine' : ''}${best ? ' best' : ''}" data-slot="${esc(id)}" title="${esc(who.length ? 'Free: ' + who.map((e) => (e === me ? 'You' : P.displayName(e))).join(', ') : 'Nobody yet')}">
        <span class="n">${who.length || ''}</span><span class="avs">${who.slice(0, 3).map((e) => P.avatarHTML(e, 'happy', 'pav')).join('')}</span></button>`;
    };
    const head = `<div class="ph">${t.poll.parts ? '<span></span>' : ''}${days.map((d) => `<span>${esc(fmtDay(d, { weekday: 'short' }))}<b>${esc(fmtDay(d, { day: 'numeric' }))}</b></span>`).join('')}</div>`;
    const rows = parts.map((p) => `<div class="pr">${t.poll.parts ? `<span class="pl">${PARTS[p].label}</span>` : ''}${days.map((d) => cell(d, p)).join('')}</div>`).join('');
    let bestSlot = null;
    if (max > 0) for (const s of slotsOf(t)) if ((by[s.id] || []).length === max) { bestSlot = s; break; }
    const note = amOut ? "You're out of this one. Click \"I'm back\" to answer."
      : !mine.size ? 'Tap the times you are free.'
      : waiting.length ? 'Waiting for ' + waiting.map((e) => (e === me ? 'you' : P.displayName(e))).join(', ')
      : 'Everyone answered.';
    const canLock = bestSlot && (t.shared.owner === me);
    box.innerHTML = `<div class="ptitle">When are you free?</div>
      <div class="pgrid" style="--cols:${days.length}${t.poll.parts ? ';--lab:1' : ''}">${head}${rows}</div>
      <div class="pfoot"><span>${esc(note)}</span>${canLock ? `<button class="lock" title="Set this as the date for everyone">Lock in ${esc(wd(bestSlot.day))}${bestSlot.part !== 'day' ? ' ' + PARTS[bestSlot.part].label.toLowerCase() : ''}</button>` : ''}</div>`;
    box.hidden = false;
    box.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); vote(t, b.dataset.slot); }));
    box.querySelector('.lock')?.addEventListener('click', (e) => {
      e.stopPropagation();
      t.when = { mode: 'due', date: bestSlot.day, time: bestSlot.part === 'day' ? '' : PARTS[bestSlot.part].time };
      t.poll = null;
      changedBlock(t);
      postSystem(t, 'locked', `Locked in ${whenText(t.when).replace(/^Due /, '')}`);
    });
    drawLinks();
  }

  const voteTimers = new Map();
  function vote(t, slot) {
    const me = myEmail();
    if ((t.shared.out || []).includes(me)) { S().toast("You said you're out. Click \"I'm back\" first."); return; }
    const k = keyOf(me);
    const v = new Set(t.shared.votes?.[k] || []);
    if (v.has(slot)) v.delete(slot); else v.add(slot);
    const slots = [...v].sort();
    t.shared.votes = { ...(t.shared.votes || {}), [k]: slots };
    updateCard(t); save();
    const id = t.shared.id;
    clearTimeout(voteTimers.get(id)?.timer);
    voteTimers.set(id, { slots, timer: setTimeout(() => {
      const p = voteTimers.get(id);
      voteTimers.delete(id);
      S().seenChange.set(id, Date.now());
      C.setMyVotes(id, p.slots).catch(() => S().toast("Couldn't save your answer. Check your internet connection."));
    }, 400) });
  }

  function changedBlock(t) { updateCard(t); drawLinks(); save(); hooks.changed?.(t); }

  // ================= I'm out =================
  async function toggleOut(t) {
    if (!isShared(t)) return;
    const me = myEmail();
    const out = new Set(t.shared.out || []);
    const nowOut = !out.has(me);
    if (nowOut) { out.add(me); if (t.shared.votes) { t.shared.votes = { ...t.shared.votes }; delete t.shared.votes[keyOf(me)]; } } else out.delete(me);
    t.shared.out = [...out];
    updateCard(t); save();
    S().seenChange.set(t.shared.id, Date.now());
    try {
      await C.setOut(t.shared.id, nowOut);
      await C.sendMessage(t.shared.id, '', nowOut ? 'out' : 'back');
      S().toast(nowOut ? "Everyone on the list can see you're out" : "You're back on this list");
    } catch (ex) { console.warn(ex); S().toast("Couldn't update the list. Check your internet connection."); }
  }

  // ================= date picker =================
  const pop = document.createElement('div');
  pop.id = 'when-pop';
  pop.hidden = true;
  document.body.appendChild(pop);
  let pk = null;   // { t, mode, month, date, start, end, days:Set, time, pollOn, parts }

  function openPicker(t, anchor) {
    const w = t.when || {};
    const first = daysOf(w)[0] || today();
    pk = {
      t, anchor, mode: w.mode || 'due', month: first.slice(0, 7),
      date: w.mode === 'due' ? w.date : null, start: w.mode === 'range' ? w.start : null, end: w.mode === 'range' ? w.end : null,
      days: new Set(w.mode === 'days' ? w.days : []), time: w.time || '',
      pollOn: !!t.poll?.on, parts: t.poll ? !!t.poll.parts : true,
    };
    renderPicker();
    pop.hidden = false;
    placePicker();
  }
  function closePicker() { pop.hidden = true; pk = null; }
  function placePicker() {
    const r = pk.anchor.getBoundingClientRect();
    const h = pop.offsetHeight, w = pop.offsetWidth;
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    pop.style.top = (r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
  }

  function renderPicker() {
    const shared = isShared(pk.t);
    const [y, m] = pk.month.split('-').map(Number);
    const firstDay = new Date(y, m - 1, 1);
    const startPad = firstDay.getDay();
    const nDays = new Date(y, m, 0).getDate();
    const now = today();
    const cells = [];
    for (let i = 0; i < startPad; i++) cells.push('<span></span>');
    for (let d = 1; d <= nDays; d++) {
      const s = `${y}-${pad(m)}-${pad(d)}`;
      let cls = s === now ? ' today' : '';
      if (s < now) cls += ' past';
      if (pk.mode === 'due' && pk.date === s) cls += ' on';
      if (pk.mode === 'range' && pk.start) {
        const e = pk.end || pk.start;
        if (s === pk.start || s === e) cls += ' on';
        else if (s > pk.start && s < e) cls += ' in';
      }
      if (pk.mode === 'days' && pk.days.has(s)) cls += ' on';
      cells.push(`<button class="d${cls}" data-d="${s}">${d}</button>`);
    }
    const quick = pk.mode === 'due' ? `<div class="wp-quick">
        <button data-q="0">Today</button><button data-q="1">Tomorrow</button><button data-q="fri">Friday</button><button data-q="mon">Next Monday</button></div>` : '';
    const hint = pk.mode === 'range' ? (pk.start && !pk.end ? 'Now click the last day' : 'Click the first day, then the last day')
      : pk.mode === 'days' ? 'Click every day that might work' : 'Click a day';
    const pollable = shared && pk.mode !== 'due';
    pop.innerHTML = `
      <div class="wp-seg">
        <button data-m="due" class="${pk.mode === 'due' ? 'on' : ''}">Due date</button>
        <button data-m="range" class="${pk.mode === 'range' ? 'on' : ''}">Date range</button>
        <button data-m="days" class="${pk.mode === 'days' ? 'on' : ''}">Pick days</button>
      </div>
      ${quick}
      <div class="wp-cal">
        <div class="wp-mh"><button data-nav="-1" title="Previous month">&#8249;</button><b>${esc(firstDay.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</b><button data-nav="1" title="Next month">&#8250;</button></div>
        <div class="wp-wk">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x) => `<span>${x}</span>`).join('')}</div>
        <div class="wp-grid">${cells.join('')}</div>
        <div class="wp-hint">${hint}</div>
      </div>
      ${pk.mode !== 'days' ? `<label class="wp-row"><span>Time</span><input type="time" value="${esc(pk.time)}"><button class="link" data-a="notime"${pk.time ? '' : ' hidden'}>No time</button></label>` : ''}
      ${pollable ? `<div class="wp-poll">
        <label class="wp-check"><input type="checkbox" data-a="poll"${pk.pollOn ? ' checked' : ''}><span><b>Ask everyone when they're free</b><small>Each person taps the days that work. You'll see the best one.</small></span></label>
        ${pk.pollOn ? `<div class="seg small"><button data-parts="0" class="${pk.parts ? '' : 'on'}">Whole days</button><button data-parts="1" class="${pk.parts ? 'on' : ''}">By time of day</button></div>` : ''}
      </div>` : ''}
      <div class="wp-foot">
        ${pk.t.when ? '<button class="link danger" data-a="clear">Remove date</button>' : '<span></span>'}
        <span class="sp"></span>
        <button class="link" data-a="cancel">Cancel</button>
        <button class="ios-primary small" data-a="done">Done</button>
      </div>`;
  }

  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  pop.addEventListener('click', (e) => {
    if (!pk) return;
    const b = e.target.closest('button, input');
    if (!b) return;
    if (b.dataset.m) { pk.mode = b.dataset.m; renderPicker(); return; }
    if (b.dataset.nav) {
      const [y, m] = pk.month.split('-').map(Number);
      const d = new Date(y, m - 1 + Number(b.dataset.nav), 1);
      pk.month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      renderPicker(); return;
    }
    if (b.dataset.q) {
      const q = b.dataset.q, now = new Date();
      let d = today();
      if (q === '1') d = addDays(d, 1);
      if (q === 'fri') d = addDays(d, ((5 - now.getDay() + 7) % 7) || 7);
      if (q === 'mon') d = addDays(d, ((1 - now.getDay() + 7) % 7) || 7);
      pk.date = d; pk.month = d.slice(0, 7); renderPicker(); return;
    }
    if (b.dataset.d) {
      const s = b.dataset.d;
      if (pk.mode === 'due') pk.date = s;
      else if (pk.mode === 'range') {
        if (!pk.start || pk.end) { pk.start = s; pk.end = null; }
        else if (s < pk.start) { pk.end = pk.start; pk.start = s; }
        else pk.end = s;
        if (pk.end && daysOf({ mode: 'range', start: pk.start, end: pk.end }).length >= 31) { pk.end = addDays(pk.start, 30); S()?.toast('A range can be up to a month'); }
      } else {
        if (pk.days.has(s)) pk.days.delete(s);
        else if (pk.days.size >= 14) S()?.toast('Up to 14 days');
        else pk.days.add(s);
      }
      renderPicker(); return;
    }
    if (b.dataset.parts) { pk.parts = b.dataset.parts === '1'; renderPicker(); return; }
    const a = b.dataset.a;
    if (a === 'poll') { pk.pollOn = b.checked; renderPicker(); placePicker(); return; }
    if (a === 'notime') { e.preventDefault(); pk.time = ''; renderPicker(); return; }
    if (a === 'cancel') { closePicker(); return; }
    if (a === 'clear') { const t = pk.t; closePicker(); t.when = null; t.poll = null; changedBlock(t); return; }
    if (a === 'done') {
      const t = pk.t;
      let w = null;
      if (pk.mode === 'due' && pk.date) w = { mode: 'due', date: pk.date, time: pk.time || '' };
      if (pk.mode === 'range' && pk.start) w = { mode: 'range', start: pk.start, end: pk.end || pk.start, time: pk.time || '' };
      if (pk.mode === 'days' && pk.days.size) w = { mode: 'days', days: [...pk.days].sort() };
      if (!w) { S()?.toast('Pick a day first'); return; }
      const pollOn = isShared(t) && pk.mode !== 'due' && pk.pollOn;
      t.when = w;
      t.poll = pollOn ? { on: true, parts: !!pk.parts } : null;
      closePicker();
      changedBlock(t);
    }
  });
  pop.addEventListener('input', (e) => { if (pk && e.target.type === 'time') { pk.time = e.target.value; const n = pop.querySelector('[data-a=notime]'); if (n) n.hidden = !pk.time; } });
  window.addEventListener('pointerdown', (e) => { if (pk && !pop.contains(e.target)) closePicker(); });
  window.addEventListener('keydown', (e) => { if (pk && e.key === 'Escape') { e.stopImmediatePropagation(); closePicker(); } }, true);
  window.addEventListener('resize', () => { if (pk) placePicker(); });

  // ================= chat =================
  const chats = new Map();   // listId -> { msgs, unsub, loaded, seen:Set }
  let openChatId = null;
  const readAt = () => (state.chatRead ||= {});

  function lists(ls) {
    const ids = new Set(ls.map((l) => l.id));
    for (const [id, c] of chats) if (!ids.has(id)) { c.unsub?.(); chats.delete(id); if (openChatId === id) closeChat(); }
    for (const l of ls) {
      if (chats.has(l.id)) continue;
      const c = { msgs: [], loaded: false, seen: new Set() };
      chats.set(l.id, c);
      c.unsub = C.watchMessages(l.id, (msgs) => onMessages(l.id, msgs));
    }
  }
  function reset() {
    for (const c of chats.values()) c.unsub?.();
    chats.clear();
    closeChat();
    closePicker();
    S()?.seenChange?.clear();
  }

  function onMessages(id, msgs) {
    const c = chats.get(id);
    if (!c) return;
    const me = myEmail();
    const fresh = msgs.filter((m) => !c.seen.has(m.id));
    for (const m of msgs) c.seen.add(m.id);
    c.msgs = msgs;
    if (c.loaded) {
      const t = taskOfList(id);
      for (const m of fresh) {
        if (m.by === me || m.kind !== 'msg') continue;
        const watching = openChatId === id && document.hasFocus();
        if (watching) continue;
        notify(id, `${S().displayName(m.by)} in "${t?.title || 'a shared list'}"`, m.text, { chat: true });
      }
    }
    c.loaded = true;
    if (openChatId === id) { renderChat(); markRead(id); }
    const t = taskOfList(id);
    if (t && cards.has(t.id)) updateCard(t);
  }

  function unread(id) {
    const c = chats.get(id);
    if (!c) return 0;
    const me = myEmail(), since = readAt()[id] || 0;
    return c.msgs.filter((m) => m.kind === 'msg' && m.by !== me && m.at > since).length;
  }
  function markRead(id) {
    const c = chats.get(id);
    const last = Math.max(0, ...(c?.msgs || []).map((m) => m.at));
    if (last > (readAt()[id] || 0)) { readAt()[id] = last; save(); }
  }

  const panel = document.createElement('div');
  panel.className = 'chat';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="ch-head"><div class="ch-t"><b>Chat</b><small></small></div>
      <button class="ch-mute" title="Mute this list">${BELL}</button><button class="ch-x" title="Close (Esc)">&times;</button></div>
    <div class="ch-body"></div>
    <form class="ch-form"><textarea rows="1" placeholder="Message everyone on this list…" maxlength="2000"></textarea><button type="submit" title="Send (Enter)">&#x2191;</button></form>`;
  const body = panel.querySelector('.ch-body');
  const input = panel.querySelector('textarea');
  ['pointerdown', 'dblclick', 'wheel'].forEach((ev) => panel.addEventListener(ev, (e) => e.stopPropagation()));
  panel.querySelector('.ch-x').addEventListener('click', () => closeChat());
  panel.querySelector('.ch-mute').addEventListener('click', () => {
    const m = (state.mutedLists ||= {});
    if (m[openChatId]) delete m[openChatId]; else m[openChatId] = true;
    save(); renderChatHead();
    S().toast(m[openChatId] ? 'No sounds or notifications from this list' : 'Notifications for this list are on');
  });
  panel.querySelector('.ch-form').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeChat(); }
  });
  input.addEventListener('input', growInput);
  function growInput() { input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; }

  function toggleChat(t) { if (openChatId === t.shared?.id) closeChat(); else openChat(t); }
  function openChat(t) {
    if (!isShared(t)) return;
    openChatId = t.shared.id;
    if (!panel.parentNode) world.appendChild(panel);
    panel.hidden = false;
    renderChatHead();
    renderChat();
    placeChat();
    markRead(openChatId);
    updateCard(t);
    body.scrollTop = body.scrollHeight;
    setTimeout(() => input.focus(), 30);
  }
  function closeChat() {
    const t = openChatId && taskOfList(openChatId);
    openChatId = null;
    panel.hidden = true;
    if (t && cards.has(t.id)) updateCard(t);
  }
  function placeChat() {
    const t = taskOfList(openChatId);
    const el = t && cards.get(t.id);
    if (!el) { closeChat(); return; }
    panel.style.left = t.x + el.offsetWidth + 14 + 'px';
    panel.style.top = t.y + 'px';
    panel.style.zIndex = (parseInt(el.style.zIndex, 10) || 1) + 1;
  }
  function renderChatHead() {
    const t = taskOfList(openChatId);
    if (!t) return;
    const n = (t.shared.members || []).length;
    panel.querySelector('.ch-t small').textContent = `${t.title || 'Shared list'} · ${n} ${n === 1 ? 'person' : 'people'}`;
    const muted = !!state.mutedLists?.[openChatId];
    const mb = panel.querySelector('.ch-mute');
    mb.classList.toggle('muted', muted);
    mb.title = muted ? 'Unmute this list' : 'Mute this list (no sounds or notifications from it)';
  }

  function dayLabel(ms) {
    const d = ymd(new Date(ms));
    if (d === today()) return 'Today';
    if (d === addDays(today(), -1)) return 'Yesterday';
    return fmtDay(d, { weekday: 'long', month: 'short', day: 'numeric' });
  }
  const timeOf = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  function fmtText(s) {
    return esc(s).replace(/(^|\s)@([\w.-]+)/g, '$1<span class="ch-at">@$2</span>').replace(/\n/g, '<br>');
  }

  let editing = null;   // message id being edited
  function renderChat() {
    if (!openChatId) return;
    const c = chats.get(openChatId);
    const me = myEmail();
    const P = S();
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    let html = '', lastDay = '', lastBy = '', lastAt = 0;
    for (const m of c?.msgs || []) {
      const day = dayLabel(m.at);
      if (day !== lastDay) { html += `<div class="ch-day">${esc(day)}</div>`; lastDay = day; lastBy = ''; }
      if (m.kind !== 'msg') {
        const who = m.by === me ? 'You' : P.displayName(m.by);
        const txt = m.kind === 'out' ? `${who} ${m.by === me ? 'are' : 'is'} out` : m.kind === 'back' ? `${who} ${m.by === me ? 'are' : 'is'} back` : m.text;
        html += `<div class="ch-sys${m.kind === 'out' ? ' out' : ''}">${esc(txt)} · ${timeOf(m.at)}</div>`;
        lastBy = ''; continue;
      }
      const mine = m.by === me;
      const cont = m.by === lastBy && m.at - lastAt < 5 * 60e3;
      lastBy = m.by; lastAt = m.at;
      const bubble = editing === m.id
        ? `<textarea class="ch-edit" maxlength="2000">${esc(m.text)}</textarea><div class="ch-edhint">Enter to save · Esc to cancel</div>`
        : `<div class="ch-text">${fmtText(m.text)}</div>`;
      html += `<div class="ch-msg${mine ? ' mine' : ''}${cont ? ' cont' : ''}${m.pending ? ' pending' : ''}" data-id="${esc(m.id)}">
        ${mine ? '' : `<span class="ch-av">${cont ? '' : P.avatarHTML(m.by, 'neutral', 'av')}</span>`}
        <div class="ch-b">${cont || mine ? '' : `<div class="ch-name">${esc(P.displayName(m.by))}</div>`}${bubble}
          <div class="ch-meta">${timeOf(m.at)}${m.edited ? ' · edited' : ''}</div></div>
        <div class="ch-acts">
          <button data-a="task" title="Turn into a task on this list">+ Task</button>
          ${mine ? '<button data-a="edit" title="Edit">Edit</button><button data-a="del" title="Delete">Delete</button>' : ''}
        </div></div>`;
    }
    if (!html) html = '<div class="ch-empty">No messages yet.<br>Plan things here instead of in the tasks.</div>';
    body.innerHTML = html;
    if (atBottom || !editing) body.scrollTop = body.scrollHeight;
    const ed = body.querySelector('.ch-edit');
    if (ed) {
      ed.focus(); ed.setSelectionRange(ed.value.length, ed.value.length);
      ed.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(ed.value); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = null; renderChat(); }
      });
    }
  }

  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = b.closest('.ch-msg')?.dataset.id;
    const m = chats.get(openChatId)?.msgs.find((x) => x.id === id);
    if (!m) return;
    if (b.dataset.a === 'task') {
      const t = taskOfList(openChatId);
      if (!t) return;
      const text = m.text.replace(/\s+/g, ' ').trim().slice(0, 300);
      const last = t.items[t.items.length - 1];
      if (last && !last.text.trim()) last.text = text; else t.items.push(newItem(text));
      refresh(t);
      S().toast('Added as a task');
    } else if (b.dataset.a === 'edit') { editing = id; renderChat(); }
    else if (b.dataset.a === 'del') {
      if (!confirm('Delete this message for everyone?')) return;
      try { await C.deleteMessage(openChatId, id); } catch { S().toast("Couldn't delete it. Check your internet connection."); }
    }
  });

  async function saveEdit(text) {
    const id = editing, listId = openChatId;
    editing = null;
    text = text.trim();
    const m = chats.get(listId)?.msgs.find((x) => x.id === id);
    if (!m || text === m.text) { renderChat(); return; }
    if (!text) { renderChat(); return; }
    m.text = text; m.edited = Date.now();
    renderChat();
    try { await C.editMessage(listId, id, text); } catch { S().toast("Couldn't save the edit."); }
  }

  async function send() {
    const text = input.value.trim();
    if (!text || !openChatId) return;
    input.value = ''; growInput();
    try { await C.sendMessage(openChatId, text); }
    catch (ex) { console.warn(ex); input.value = text; S().toast("Couldn't send. Check your internet connection."); }
  }
  function postSystem(t, kind, text) { C.sendMessage(t.shared.id, text, kind).catch(() => {}); }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openChatId && panel.contains(document.activeElement)) { e.stopImmediatePropagation(); closeChat(); }
  }, true);

  // ================= notifications =================
  let muted = false;
  try { muted = localStorage.getItem('gb-muted') === '1'; } catch {}
  const bell = document.createElement('button');
  bell.id = 'btn-bell';
  document.getElementById('btn-account').before(bell);
  function renderBell() {
    bell.innerHTML = BELL;
    bell.classList.toggle('muted', muted);
    bell.title = muted ? 'Sounds and notifications are off. Click to turn them on' : 'Sounds and notifications are on. Click to mute';
  }
  bell.addEventListener('click', () => {
    muted = !muted;
    try { localStorage.setItem('gb-muted', muted ? '1' : '0'); } catch {}
    renderBell();
    if (!muted) chime();
    S()?.toast(muted ? 'Muted: no sounds or notifications' : 'Sounds and notifications are on');
  });
  renderBell();

  let actx = null, lastSound = 0;
  function chime() {
    try {
      actx ||= new AudioContext();
      if (actx.state === 'suspended') actx.resume();
      const t0 = actx.currentTime;
      for (const [f, at] of [[880, 0], [1318.5, 0.11]]) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.exponentialRampToValueAtTime(0.16, t0 + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
        o.connect(g).connect(actx.destination);
        o.start(t0 + at); o.stop(t0 + at + 0.5);
      }
    } catch {}
  }

  const stats = { notified: 0, sounds: 0, desktop: 0, last: null };
  function notify(listId, title, text, opts = {}) {
    const me = myEmail();
    const t = listId && taskOfList(listId);
    if (muted || (listId && state.mutedLists?.[listId])) return false;
    if (t && (t.shared?.out || []).includes(me) && !opts.chat) return false;   // you're out: only chat reaches you
    stats.notified++; stats.last = { title, text };
    const now = Date.now();
    if (now - lastSound > 1500) { lastSound = now; stats.sounds++; chime(); }
    if (!document.hasFocus() && 'Notification' in window && !window.board.mockCloud) {
      try {
        const n = new Notification(title, { body: String(text || '').slice(0, 180), silent: true, tag: listId || undefined });
        stats.desktop++;
        n.onclick = () => {
          window.board.win('focus');
          const tt = listId && taskOfList(listId);
          if (tt) { select('task', tt.id); if (opts.chat) openChat(tt); }
        };
      } catch {}
    }
    return true;
  }

  const WHAT = {
    tick: (n, t, b) => { const it = t.items.find((i) => i.done && !b.items.find((x) => x.id === i.id)?.done); return [`${n} finished a task`, it?.text]; },
    add: (n, t, b) => { const it = t.items.find((i) => !b.items.some((x) => x.id === i.id)); return [`${n} added a task`, it?.text]; },
    date: (n, t) => [t.when ? `${n} set the date` : `${n} removed the date`, whenText(t.when)],
    poll: (n, t) => [t.poll?.on ? `${n} asked when everyone is free` : `${n} closed the poll`, whenText(t.when)],
    vote: (n) => [`${n} answered when they're free`],
    out: (n) => [`${n} is out`, "They can't take part in this one"],
    back: (n) => [`${n} is back`],
    title: (n, t) => [`${n} renamed the list`, t.title],
    file: (n, t) => { const f = (t.attachments || []).filter((a) => a.shared).sort((a, b) => (b.at || 0) - (a.at || 0))[0]; return [`${n} shared a file`, f?.name]; },
    edit: (n) => [`${n} edited the list`],
  };
  function remoteChange(t, ch, before) {
    const P = S();
    const name = P.displayName(ch.by);
    const [head, detail] = (WHAT[ch.what] || WHAT.edit)(name, t, before);
    const where = t.title || 'a shared list';
    P.toast(`${head} in "${where}"`);
    notify(t.shared.id, `${head} in "${where}"`, detail || '');
  }

  // ================= hooks =================
  window.GBCollab = {
    rendered, updated, lists, reset, notify, remoteChange, toggleOut,
    openChat: (t) => openChat(t), closeChat, get openChatId() { return openChatId; },
    whenText, daysOf, slotsOf, tally,
    get muted() { return muted; },
    _stats: stats,
  };
})();
