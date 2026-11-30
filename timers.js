'use strict';
// iPhone-style multi-timer bar. Timers live in state.timers and are saved with the board,
// stored as an end time so they keep counting while the app is closed.

(() => {
  const barEl = document.getElementById('timerbar');
  const listEl = document.getElementById('timer-list');
  const addBtn = document.getElementById('timer-add');
  const sheet = document.getElementById('timer-sheet');
  const R = 13, CIRC = 2 * Math.PI * R;
  const ITEM_H = 34;

  const ICONS = {
    pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="3.6" height="14" rx="1.2"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.2"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.2-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/></svg>',
    restart: '<svg viewBox="0 0 24 24"><path d="M12 5a7 7 0 1 1-6.6 4.7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M4.2 4.5v5.6h5.6z"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  };

  const timers = () => (state.timers ||= []);
  const remaining = (t) => (t.status === 'running' ? Math.max(0, t.endAt - Date.now()) : t.remaining);
  const pad = (n) => String(n).padStart(2, '0');
  function fmt(ms) {
    let s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60); s %= 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }
  function fmtDur(ms) {
    const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return [h && `${h} hr`, m && `${m} min`, sec && `${sec} sec`].filter(Boolean).join(' ') || '0 sec';
  }

  // ---------- timer pills ----------
  const els = new Map();
  function render() {
    listEl.textContent = '';
    els.clear();
    barEl.classList.toggle('has-timers', timers().length > 0);
    for (const t of timers()) {
      const el = document.createElement('div');
      el.className = 'timer';
      el.innerHTML = `
        <svg class="ring" viewBox="0 0 32 32"><circle class="track" cx="16" cy="16" r="${R}"/><circle class="prog" cx="16" cy="16" r="${R}" stroke-dasharray="${CIRC}"/></svg>
        <div class="tmeta"><span class="tlabel"></span><span class="ttime"></span></div>
        <button class="tbtn toggle"></button>
        <button class="tbtn cancel" title="Remove timer">${ICONS.close}</button>`;
      el.querySelector('.tlabel').textContent = t.label || fmtDur(t.duration);
      el.querySelector('.toggle').addEventListener('click', () => toggle(t));
      el.querySelector('.cancel').addEventListener('click', () => remove(t));
      listEl.appendChild(el);
      els.set(t.id, el);
    }
    tick();
  }

  function tick() {
    for (const t of timers()) {
      if (t.status === 'running' && t.endAt <= Date.now()) finish(t);
      const el = els.get(t.id);
      if (!el) continue;
      const rem = remaining(t);
      el.querySelector('.ttime').textContent = t.status === 'done' ? 'Done' : fmt(rem);
      el.querySelector('.prog').style.strokeDashoffset = String(CIRC * (1 - rem / t.duration));
      el.classList.toggle('paused', t.status === 'paused');
      el.classList.toggle('done', t.status === 'done');
      const btn = el.querySelector('.toggle');
      const want = t.status === 'running' ? 'pause' : t.status === 'paused' ? 'play' : 'restart';
      if (btn.dataset.icon !== want) {
        btn.dataset.icon = want;
        btn.innerHTML = ICONS[want];
        btn.title = { pause: 'Pause', play: 'Resume', restart: 'Restart' }[want];
      }
    }
  }

  function toggle(t) {
    if (t.status === 'running') { t.remaining = remaining(t); t.endAt = null; t.status = 'paused'; }
    else if (t.status === 'paused') { t.endAt = Date.now() + t.remaining; t.status = 'running'; }
    else { t.remaining = t.duration; t.endAt = Date.now() + t.duration; t.status = 'running'; }
    tick(); save();
  }
  function remove(t) {
    state.timers = timers().filter((x) => x !== t);
    render(); save();
  }
  function start(duration, label) {
    if (duration <= 0) return;
    const t = { id: uid(), label: label || '', duration, remaining: duration, endAt: Date.now() + duration, status: 'running' };
    timers().push(t);
    render(); save();
    listEl.scrollLeft = listEl.scrollWidth;
  }

  // ---------- finishing: chime, notification, taskbar flash ----------
  function finish(t) {
    t.status = 'done'; t.remaining = 0; t.endAt = null;
    save();
    chime();
    window.board.win('flash');
    try {
      const n = new Notification('Timer done', { body: t.label || fmtDur(t.duration), silent: true });
      n.onclick = () => window.board.win('focus');
    } catch {}
  }
  let audio;
  function chime() {
    try {
      audio ||= new AudioContext();
      const now = audio.currentTime;
      for (let rep = 0; rep < 3; rep++) {
        [0, 0.16, 0.32].forEach((off, i) => {
          const at = now + rep * 1.1 + off;
          const o = audio.createOscillator(), g = audio.createGain();
          o.type = 'sine';
          o.frequency.value = [1046.5, 1318.5, 1568][i];
          g.gain.setValueAtTime(0, at);
          g.gain.linearRampToValueAtTime(0.22, at + 0.015);
          g.gain.exponentialRampToValueAtTime(0.001, at + 0.45);
          o.connect(g).connect(audio.destination);
          o.start(at); o.stop(at + 0.5);
        });
      }
    } catch {}
  }

  // ---------- "New Timer" sheet with iPhone wheel pickers ----------
  const wheels = [...sheet.querySelectorAll('.wheel')].map((w) => {
    const max = +w.dataset.max;
    const scroll = document.createElement('div');
    scroll.className = 'wscroll';
    for (let i = 0; i <= max; i++) {
      const it = document.createElement('div');
      it.className = 'witem';
      it.textContent = i;
      it.addEventListener('click', () => scroll.scrollTo({ top: i * ITEM_H, behavior: 'smooth' }));
      scroll.appendChild(it);
    }
    const unit = document.createElement('span');
    unit.className = 'wunit';
    unit.textContent = w.dataset.unit;
    w.append(scroll, unit);
    const mark = () => {
      const v = Math.round(scroll.scrollTop / ITEM_H);
      [...scroll.children].forEach((c, i) => c.classList.toggle('sel', i === v));
    };
    scroll.addEventListener('scroll', mark);
    return {
      get: () => Math.min(max, Math.max(0, Math.round(scroll.scrollTop / ITEM_H))),
      set: (v, smooth) => { scroll.scrollTo({ top: v * ITEM_H, behavior: smooth ? 'smooth' : 'instant' }); mark(); },
    };
  });
  const labelInput = sheet.querySelector('.tlabel-input');

  function openSheet() {
    const last = state.timerLast || { h: 0, m: 5, s: 0 };
    sheet.hidden = false;
    addBtn.classList.add('active');
    wheels[0].set(last.h); wheels[1].set(last.m); wheels[2].set(last.s);
    labelInput.value = '';
  }
  function closeSheet() { sheet.hidden = true; addBtn.classList.remove('active'); }

  addBtn.addEventListener('click', (e) => { e.stopPropagation(); sheet.hidden ? openSheet() : closeSheet(); });
  sheet.querySelector('.sheet-cancel').addEventListener('click', closeSheet);
  sheet.querySelector('.sheet-start').addEventListener('click', () => {
    const [h, m, s] = wheels.map((w) => w.get());
    const ms = ((h * 60 + m) * 60 + s) * 1000;
    if (!ms) { wheels[1].set(1, true); return; }
    state.timerLast = { h, m, s };
    start(ms, labelInput.value.trim());
    closeSheet();
  });
  sheet.querySelectorAll('.preset').forEach((b) => b.addEventListener('click', () => {
    start(+b.dataset.min * 60000, labelInput.value.trim());
    closeSheet();
  }));
  labelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sheet.querySelector('.sheet-start').click();
    if (e.key === 'Escape') closeSheet();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!sheet.hidden && !sheet.contains(e.target) && !addBtn.contains(e.target)) closeSheet();
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

  // scroll the timer row sideways with the mouse wheel
  listEl.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { listEl.scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });

  window.renderTimers = () => render();   // board sync calls this after timers change on another device
  let ticking = null;
  window.initTimers = () => {
    render();
    if (!ticking) ticking = setInterval(tick, 250);
  };
  if (window.boardReady) window.initTimers();
})();
