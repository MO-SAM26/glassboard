'use strict';

const $ = (s) => document.querySelector(s);
const canvas = $('#canvas');
const pan = $('#pan');
const world = $('#world');
const linkLayer = $('#link-layer');
const tempLink = $('#temp-link');
const SVGNS = 'http://www.w3.org/2000/svg';

// iOS system colours (same order as before, so existing blocks keep their colour family)
const COLORS = ['#007aff', '#ff3b30', '#ff9500', '#34c759', '#af52de', '#32ade6', '#8e8e93'];
const GRID = 24;
const MIN_Z = 0.2, MAX_Z = 3;

let state = { view: { x: 60, y: 130, z: 1 }, tasks: [], links: [], timers: [] };
let selected = null;            // { type: 'task' | 'link', id }
let topZ = 1;
const cards = new Map();        // id -> element

// follow a drag on the whole window so release is never missed
function track(move, up) {
  const end = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    up(ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const taskById = (id) => state.tasks.find((t) => t.id === id);

// ---------------- persistence ----------------
// Each account has its own board file; 'guest' is the board used when nobody is signed in.
// Only boardsync.js switches profiles (on sign-in / sign-out), through switchProfile().
let profile = 'guest';
let saveTimer = null;
function save() {
  window.blockHooks?.saved?.();
  clearTimeout(saveTimer);
  const p = profile;
  saveTimer = setTimeout(() => window.board.save(p, JSON.stringify(state)), 250);
}
function saveNow() {
  clearTimeout(saveTimer);
  window.board.saveSync(profile, JSON.stringify(state));
}
window.addEventListener('beforeunload', saveNow);

function emptyBoard() { return { schema: 2, view: { x: 60, y: 130, z: 1 }, tasks: [], links: [], timers: [] }; }
function normalizeBoard(data) {
  const base = emptyBoard();
  if (!data || !Array.isArray(data.tasks)) return base;
  return { ...data, schema: 2, view: data.view || base.view, tasks: data.tasks.map(migrate), links: Array.isArray(data.links) ? data.links : [], timers: Array.isArray(data.timers) ? data.timers : [] };
}
// replace everything on screen with another board
function showBoard(data) {
  for (const el of cards.values()) el.remove();
  cards.clear();
  selected = null;
  state = normalizeBoard(data);
  state.tasks.forEach(renderTask);
  applyView();
  updateEmpty();
  drawLinks();
  window.renderTimers?.();
}
// save the current board, then open another one ('guest' or an account uid)
async function switchProfile(next) {
  if (next === profile) return false;
  saveNow();
  const data = await window.board.load(next);
  profile = next;
  showBoard(data);
  return true;
}

// ---------------- view ----------------
function applyView() {
  const { x, y, z } = state.view;
  // Pan with a whole-pixel translate and zoom with CSS `zoom` (not transform: scale),
  // so text is laid out and rendered at its real size: it stays sharp at every zoom level.
  pan.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  world.style.zoom = z;
  let s = GRID * z;
  while (s < 12) s *= 2;                 // keep dots from turning into noise when zoomed out
  canvas.style.backgroundSize = `${s}px ${s}px`;
  canvas.style.backgroundPosition = `${x - s / 2}px ${y - s / 2}px`;
  $('#zoom').textContent = Math.round(z * 100) + '%';
}

function toWorld(cx, cy) {
  const { x, y, z } = state.view;
  return { x: (cx - Math.round(x)) / z, y: (cy - Math.round(y)) / z };
}

function zoomAt(cx, cy, nz) {
  const v = state.view;
  nz = Math.min(MAX_Z, Math.max(MIN_Z, nz));
  v.x = cx - (cx - v.x) * (nz / v.z);
  v.y = cy - (cy - v.y) * (nz / v.z);
  v.z = nz;
  applyView();
  save();
}

function fitAll() {
  if (!state.tasks.length) {
    state.view = { x: 60, y: 130, z: 1 };
    applyView(); save(); return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const t of state.tasks) {
    const el = cards.get(t.id);
    minX = Math.min(minX, t.x); minY = Math.min(minY, t.y);
    maxX = Math.max(maxX, t.x + el.offsetWidth); maxY = Math.max(maxY, t.y + el.offsetHeight);
  }
  const pad = 60, top = 104, bottom = 28;
  const W = innerWidth - pad * 2, H = innerHeight - top - bottom - pad * 2;
  const z = Math.min(MAX_Z, Math.max(MIN_Z, Math.min(W / (maxX - minX), H / (maxY - minY), 1.4)));
  state.view = {
    z,
    x: innerWidth / 2 - ((minX + maxX) / 2) * z,
    y: top + (innerHeight - top - bottom) / 2 - ((minY + maxY) / 2) * z,
  };
  applyView(); save();
}

// ---------------- selection ----------------
function select(type, id) {
  selected = type ? { type, id } : null;
  for (const [tid, el] of cards) el.classList.toggle('selected', type === 'task' && tid === id);
  for (const g of linkLayer.children) g.classList.toggle('selected', type === 'link' && g.dataset.id === id);
}

// ---------------- blocks (each block holds a title + a checklist of tasks) ----------------
function newItem(text = '') { return { id: uid(), text, done: false }; }

// older boards stored one task per block: convert them to the checklist shape
function migrate(t) {
  if (!Array.isArray(t.items)) {
    t.items = [{ id: uid(), text: t.text || '', done: !!t.done }];
    t.title = '';
    delete t.text; delete t.done;
  }
  if (typeof t.title !== 'string') t.title = '';
  if (!Array.isArray(t.attachments)) t.attachments = [];
  if (!t.items.length && !t.attachments.length) t.items.push(newItem());
  return t;
}

function createTask(x, y, items = [newItem()]) {
  const t = { id: uid(), x: Math.round(x), y: Math.round(y), w: 260, title: '', items, attachments: [], color: state.tasks.length % COLORS.length };
  state.tasks.push(t);
  renderTask(t);
  updateEmpty();
  save();
  return t;
}

// share.js plugs into these to sync shared blocks and draw personas
const hooks = (window.blockHooks = window.blockHooks || {});

function deleteTask(id) {
  const t = taskById(id);
  if (t && hooks.beforeDelete && hooks.beforeDelete(t) === false) return;
  for (const a of t?.attachments || []) window.board.deleteAtt(a.stored);
  state.tasks = state.tasks.filter((t) => t.id !== id);
  state.links = state.links.filter((l) => l.from !== id && l.to !== id);
  cards.get(id)?.remove();
  cards.delete(id);
  if (selected?.id === id) selected = null;
  drawLinks();
  updateEmpty();
  save();
}

// used by board sync: give a block a new id (links follow it)
function renameTask(oldId, newId) {
  const t = taskById(oldId);
  if (!t || oldId === newId || taskById(newId)) return t;
  t.id = newId;
  const el = cards.get(oldId);
  if (el) { cards.delete(oldId); cards.set(newId, el); el.dataset.id = newId; }
  for (const l of state.links) { if (l.from === oldId) l.from = newId; if (l.to === oldId) l.to = newId; }
  if (selected?.id === oldId) selected.id = newId;
  return t;
}
// used by board sync: take a block off this screen because it was deleted on another device
function removeTaskLocal(id) {
  state.tasks = state.tasks.filter((t) => t.id !== id);
  cards.get(id)?.remove();
  cards.delete(id);
  if (selected?.id === id) selected = null;
}

function updateCard(t) {
  const el = cards.get(t.id);
  el.style.left = t.x + 'px';
  el.style.top = t.y + 'px';
  el.style.width = t.w + 'px';
  el.style.setProperty('--accent', COLORS[t.color % COLORS.length]);
  const done = t.items.filter((i) => i.done).length;
  el.querySelector('.progress').textContent = t.items.length > 1 ? `${done}/${t.items.length}` : '';
  el.classList.toggle('all-done', t.items.length > 0 && done === t.items.length);
  hooks.updated?.(t, el);
}

function caretToEnd(node) {
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node); range.collapse(false);
  const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
}

function focusItem(t, itemId) {
  const node = cards.get(t.id)?.querySelector(`.item[data-id="${itemId}"] .text`);
  if (node) caretToEnd(node);
}

function caretAtEdge(node, edge) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const r = sel.getRangeAt(0);
  const part = document.createRange(); part.selectNodeContents(node);
  if (edge === 'start') part.setEnd(r.startContainer, r.startOffset);
  else part.setStart(r.endContainer, r.endOffset);
  return part.toString().length === 0;
}

function refresh(t) { renderItems(t); renderAtts(t); updateCard(t); drawLinks(); save(); hooks.changed?.(t); }

function removeItem(t, item, focusPrev) {
  const idx = t.items.indexOf(item);
  t.items.splice(idx, 1);
  if (!t.items.length && !t.attachments.length) t.items.push(newItem());
  refresh(t);
  if (focusPrev && t.items.length) focusItem(t, t.items[Math.max(0, idx - 1)].id);
}

// ---------------- attachments ----------------
let attBase = '';
const attUrl = (a) => attBase + encodeURIComponent(a.stored);
const FILE_COLORS = {
  pdf: '#e5484d', doc: '#2b6cdf', docx: '#2b6cdf', rtf: '#2b6cdf', odt: '#2b6cdf',
  xls: '#1f9d55', xlsx: '#1f9d55', csv: '#1f9d55', ods: '#1f9d55',
  ppt: '#e8710a', pptx: '#e8710a', odp: '#e8710a',
  zip: '#8a6d3b', rar: '#8a6d3b', '7z': '#8a6d3b',
  mp4: '#b04fd6', mov: '#b04fd6', mkv: '#b04fd6', mp3: '#d6439b', wav: '#d6439b',
};
function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderAtts(t) {
  const box = cards.get(t.id).querySelector('.atts');
  box.textContent = '';
  const imgs = t.attachments.filter((a) => a.image);
  const files = t.attachments.filter((a) => !a.image);
  box.hidden = !t.attachments.length;

  if (imgs.length) {
    const grid = document.createElement('div');
    grid.className = 'att-grid' + (imgs.length === 1 ? ' single' : '');
    for (const a of imgs) {
      const cell = document.createElement('div');
      const st = hooks.attStatus?.(t, a) || '';
      cell.className = 'att-img' + (st.startsWith('Uploading') ? ' uploading' : st.startsWith('Only you') ? ' localonly' : '');
      cell.dataset.id = a.id;
      cell.title = a.name + ' — click to preview';
      cell.innerHTML = `<img draggable="false" alt=""><button class="x" title="Remove">&times;</button>`;
      const img = cell.querySelector('img');
      img.addEventListener('load', drawLinks);
      img.addEventListener('error', () => {
        if (a.shared) { cell.classList.add('loading'); cell.title = a.name + ' (downloading…)'; return; }   // shows once it's downloaded
        cell.classList.add('missing'); cell.title = a.name + ' (on your other computer: files are not synced)';
      });
      img.src = attUrl(a);
      cell.querySelector('.x').addEventListener('click', () => removeAtt(t, a));
      grid.appendChild(cell);
    }
    box.appendChild(grid);
  }
  for (const a of files) {
    const row = document.createElement('div');
    row.className = 'att-file';
    row.dataset.id = a.id;
    row.title = 'Click to open ' + a.name;
    const label = (a.ext || 'file').slice(0, 4).toUpperCase();
    const status = hooks.attStatus?.(t, a) || '';   // shared lists: Uploading… / Downloading… / Only you
    row.innerHTML = `
      <span class="ficon" style="--fc:${FILE_COLORS[a.ext] || '#6b7280'}">${esc(label)}</span>
      <span class="fmeta"><span class="fname">${esc(a.name)}</span><span class="fsize">${fmtSize(a.size || 0)}${status ? ' · ' + esc(status) : ''}</span></span>
      <button class="x" title="Remove">&times;</button>`;
    row.querySelector('.x').addEventListener('click', () => removeAtt(t, a));
    if (!a.shared) window.board.attExists?.(a.stored).then((ok) => { if (!ok) { row.classList.add('missing'); row.title = a.name + ' is on your other computer (files are not synced)'; } });
    box.appendChild(row);
  }
}

function addAtts(t, atts) {
  if (!atts.length) return;
  t.attachments.push(...atts);
  // a block made only for attachments shouldn't keep a blank task row
  if (t.items.length === 1 && !t.items[0].text.trim() && !t.title) t.items = [];
  refresh(t);
  select('task', t.id);
}

function removeAtt(t, a) {
  hooks.attRemoved?.(t, a);   // shared lists: removes it for everyone
  t.attachments = t.attachments.filter((x) => x.id !== a.id);
  window.board.deleteAtt(a.stored);
  if (!t.items.length && !t.attachments.length) t.items.push(newItem());
  refresh(t);
}

async function attachToSelectedOrNew(atts, cx, cy) {
  if (!atts.length) return;
  let t = selected?.type === 'task' ? taskById(selected.id) : null;
  if (cx != null) {
    const id = cardUnder(cx, cy);
    t = id ? taskById(id) : null;
  }
  if (!t) {
    const p = cx != null ? toWorld(cx, cy) : toWorld(innerWidth / 2, innerHeight / 2);
    t = createTask(p.x - 40, p.y - 30, []);
  }
  addAtts(t, atts);
}

// a file shared on a list may not be on this computer yet: download it first
async function openAtt(t, a) {
  if (a.shared && hooks.fetchAtt && !(await window.board.attExists(a.stored))) {
    if (!(await hooks.fetchAtt(t, a))) return;
  }
  if (a.image) openPreview(a); else window.board.openAtt(a.stored);
}

// full-size image preview
const lightbox = document.getElementById('lightbox');
let lbAtt = null;
function openPreview(a) {
  lbAtt = a;
  lightbox.querySelector('img').src = attUrl(a);
  lightbox.querySelector('.lb-name').textContent = a.name;
  lightbox.hidden = false;
  document.body.classList.add('lightbox-open');
}
function closePreview() {
  lightbox.hidden = true;
  lightbox.querySelector('img').removeAttribute('src');
  document.body.classList.remove('lightbox-open');
  lbAtt = null;
}
lightbox.addEventListener('click', (e) => {
  if (e.target.closest('.lb-open')) return window.board.openAtt(lbAtt.stored);
  if (e.target.closest('.lb-folder')) return window.board.revealAtt(lbAtt.stored);
  if (!e.target.closest('img')) closePreview();
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !lightbox.hidden) { e.stopImmediatePropagation(); closePreview(); } }, true);

function renderItems(t) {
  const list = cards.get(t.id).querySelector('.items');
  list.textContent = '';
  for (const item of t.items) {
    const row = document.createElement('div');
    row.className = 'item' + (item.done ? ' done' : '');
    row.dataset.id = item.id;
    row.innerHTML = `
      <button class="check" title="Mark done"></button>
      <div class="text" contenteditable="plaintext-only" spellcheck="false" data-placeholder="Task…"></div>
      <button class="x" title="Remove task">&times;</button>`;
    const text = row.querySelector('.text');
    text.textContent = item.text;

    row.querySelector('.check').addEventListener('click', () => {
      item.done = !item.done; row.classList.toggle('done', item.done); updateCard(t); save(); hooks.changed?.(t);
    });
    row.querySelector('.x').addEventListener('click', () => removeItem(t, item, false));

    text.addEventListener('input', () => { item.text = text.innerText.replace(/\n$/, ''); drawLinks(); save(); hooks.changed?.(t); });
    text.addEventListener('keydown', (e) => {
      const idx = t.items.indexOf(item);
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const n = newItem();
        t.items.splice(idx + 1, 0, n);
        refresh(t);
        focusItem(t, n.id);
      } else if (e.key === 'Backspace' && text.innerText.trim() === '' && t.items.length > 1) {
        e.preventDefault();
        removeItem(t, item, true);
      } else if (e.key === 'ArrowUp' && idx > 0 && caretAtEdge(text, 'start')) {
        e.preventDefault(); focusItem(t, t.items[idx - 1].id);
      } else if (e.key === 'ArrowDown' && idx < t.items.length - 1 && caretAtEdge(text, 'end')) {
        e.preventDefault(); focusItem(t, t.items[idx + 1].id);
      } else if (e.key === 'Escape') {
        e.preventDefault(); text.blur();
      }
    });
    // pasting several lines turns each line into its own task
    text.addEventListener('paste', (e) => {
      const lines = (e.clipboardData.getData('text/plain') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (lines.length < 2) return;
      e.preventDefault();
      document.execCommand('insertText', false, lines[0]);
      const added = lines.slice(1).map((s) => newItem(s));
      t.items.splice(t.items.indexOf(item) + 1, 0, ...added);
      refresh(t);
      focusItem(t, added[added.length - 1].id);
    });
    text.addEventListener('blur', () => window.getSelection().removeAllRanges());
    list.appendChild(row);
  }
}

function renderTask(t) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.id = t.id;
  el.style.zIndex = ++topZ;
  el.innerHTML = `
    <div class="bar">
      <div class="title" contenteditable="plaintext-only" spellcheck="false" data-placeholder="Title"></div>
      <span class="progress"></span>
      <button class="clip" title="Attach files"><svg viewBox="0 0 24 24" width="15" height="15"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <button class="swatch" title="Change color"></button>
      <button class="del" title="Delete block">&times;</button>
    </div>
    <div class="items"></div>
    <div class="atts" hidden></div>
    <button class="add-item" title="Add a task to this block">+ Add task</button>
    <div class="port" title="Drag to another block to connect"></div>
    <div class="resize" title="Drag to resize"></div>`;
  cards.set(t.id, el);
  world.appendChild(el);

  const title = el.querySelector('.title');
  title.textContent = t.title;
  title.addEventListener('input', () => { t.title = title.innerText.replace(/\n$/, ''); drawLinks(); save(); hooks.changed?.(t); });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); focusItem(t, t.items[0].id); }
    else if (e.key === 'Escape') { e.preventDefault(); title.blur(); }
  });
  title.addEventListener('blur', () => window.getSelection().removeAllRanges());

  el.querySelector('.swatch').addEventListener('click', () => { t.color = (t.color + 1) % COLORS.length; updateCard(t); save(); });
  el.querySelector('.del').addEventListener('click', () => deleteTask(t.id));
  el.querySelector('.clip').addEventListener('click', async () => addAtts(t, await window.board.pickFiles()));
  el.querySelector('.add-item').addEventListener('click', () => {
    const last = t.items[t.items.length - 1];
    let target = last;
    if (last.text.trim() !== '') { target = newItem(); t.items.push(target); }
    refresh(t);
    focusItem(t, target.id);
  });

  renderItems(t);
  renderAtts(t);
  updateCard(t);

  el.addEventListener('pointerdown', (e) => onCardPointerDown(e, t, el));
  el.addEventListener('dblclick', (e) => e.stopPropagation());
  hooks.rendered?.(t, el);
  updateCard(t);
}

function startEdit(node, cx, cy) {
  node.focus();
  const sel = window.getSelection();
  const r = cx != null && document.caretRangeFromPoint(cx, cy);
  if (r && node.contains(r.startContainer)) {
    sel.removeAllRanges(); sel.addRange(r);
  } else {
    caretToEnd(node);
  }
}

function onCardPointerDown(e, t, el) {
  if (e.button !== 0) return;
  const target = e.target;
  e.stopPropagation();
  if (target.closest('button')) return;
  if (target.closest('.port')) return startLinkDrag(e, t);
  if (target.closest('.resize')) return startResize(e, t, el);
  const editable = target.closest('[contenteditable]');
  if (editable && document.activeElement === editable) return; // already editing: allow text selection

  e.preventDefault();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  select('task', t.id);
  el.style.zIndex = ++topZ;

  const start = { cx: e.clientX, cy: e.clientY, x: t.x, y: t.y };
  let moved = false;

  const move = (ev) => {
    const dx = ev.clientX - start.cx, dy = ev.clientY - start.cy;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; el.classList.add('dragging'); }
    t.x = Math.round(start.x + dx / state.view.z);
    t.y = Math.round(start.y + dy / state.view.z);
    updateCard(t);
    drawLinks();
  };
  const up = (ev) => {
    el.classList.remove('dragging');
    if (moved) { save(); return; }
    const att = target.closest('.att-img, .att-file');
    const a = att && t.attachments.find((x) => x.id === att.dataset.id);
    if (a) openAtt(t, a);
    else if (editable) startEdit(editable, ev.clientX, ev.clientY);
  };
  track(move, up);
}

function startResize(e, t, el) {
  e.preventDefault();
  const start = { cx: e.clientX, w: t.w };
  const move = (ev) => {
    t.w = Math.round(Math.min(640, Math.max(140, start.w + (ev.clientX - start.cx) / state.view.z)));
    updateCard(t); drawLinks();
  };
  track(move, save);
}

// ---------------- links / arrows ----------------
function rectOf(t, pad = 0) {
  const el = cards.get(t.id);
  return { x: t.x - pad, y: t.y - pad, w: el.offsetWidth + pad * 2, h: el.offsetHeight + pad * 2 };
}

// point where the ray from the rect's centre toward (tx, ty) leaves the rect
function edgePoint(r, tx, ty) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const s = Math.min((r.w / 2) / Math.abs(dx || 1e-9), (r.h / 2) / Math.abs(dy || 1e-9));
  return { x: cx + dx * s, y: cy + dy * s };
}

function linkPath(a, b) {
  const ra = rectOf(a, 4), rb = rectOf(b, 7);
  const ca = { x: ra.x + ra.w / 2, y: ra.y + ra.h / 2 };
  const cb = { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 };
  const p1 = edgePoint(ra, cb.x, cb.y);
  const p2 = edgePoint(rb, ca.x, ca.y);
  return `M${p1.x},${p1.y} L${p2.x},${p2.y}`;
}

function drawLinks() {
  linkLayer.textContent = '';
  for (const l of state.links) {
    const a = taskById(l.from), b = taskById(l.to);
    if (!a || !b) continue;
    const d = linkPath(a, b);
    const g = document.createElementNS(SVGNS, 'g');
    g.dataset.id = l.id;
    if (selected?.type === 'link' && selected.id === l.id) g.classList.add('selected');
    const hit = document.createElementNS(SVGNS, 'path');
    hit.setAttribute('class', 'link-hit'); hit.setAttribute('d', d);
    const line = document.createElementNS(SVGNS, 'path');
    line.setAttribute('class', 'link'); line.setAttribute('d', d);
    line.setAttribute('marker-end', g.classList.contains('selected') ? 'url(#arrow-sel)' : 'url(#arrow)');
    g.append(hit, line);
    hit.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      select('link', l.id); drawLinks();
    });
    hit.addEventListener('dblclick', (e) => { e.stopPropagation(); deleteLink(l.id); });
    linkLayer.appendChild(g);
  }
}

function deleteLink(id) {
  state.links = state.links.filter((l) => l.id !== id);
  if (selected?.id === id) selected = null;
  drawLinks(); save();
}

function cardUnder(cx, cy) {
  const el = document.elementFromPoint(cx, cy)?.closest('.card');
  return el ? el.dataset.id : null;
}

function startLinkDrag(e, from) {
  e.preventDefault();
  let hover = null;

  const setHover = (id) => {
    if (hover === id) return;
    if (hover) cards.get(hover)?.classList.remove('link-target');
    hover = id;
    if (hover) cards.get(hover)?.classList.add('link-target');
  };
  const move = (ev) => {
    const p = toWorld(ev.clientX, ev.clientY);
    const id = cardUnder(ev.clientX, ev.clientY);
    setHover(id && id !== from.id ? id : null);
    const a = rectOf(from, 4);
    const s = edgePoint(a, p.x, p.y);
    tempLink.setAttribute('d', `M${s.x},${s.y} L${p.x},${p.y}`);
  };
  const up = () => {
    tempLink.setAttribute('d', '');
    const to = hover;
    setHover(null);
    if (to && !state.links.some((l) => l.from === from.id && l.to === to)) {
      state.links.push({ id: uid(), from: from.id, to });
      drawLinks(); save();
    }
  };
  track(move, up);
  move(e);
}

// ---------------- canvas interactions ----------------
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 1) return;
  if (e.target.closest('.card')) return;
  e.preventDefault();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  select(null); drawLinks();
  const start = { cx: e.clientX, cy: e.clientY, x: state.view.x, y: state.view.y };
  canvas.classList.add('panning');
  const move = (ev) => {
    state.view.x = start.x + ev.clientX - start.cx;
    state.view.y = start.y + ev.clientY - start.cy;
    applyView();
  };
  const up = () => {
    canvas.classList.remove('panning');
    save();
  };
  track(move, up);
});

canvas.addEventListener('dblclick', (e) => {
  if (e.target.closest('.card')) return;
  const p = toWorld(e.clientX, e.clientY);
  const t = createTask(p.x - 30, p.y - 20);
  select('task', t.id);
  startEdit(cards.get(t.id).querySelector('.item .text'));
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
    zoomAt(e.clientX, e.clientY, state.view.z * Math.exp(-e.deltaY * 0.0015));
  } else {
    state.view.x -= e.deltaX; applyView(); save();
  }
}, { passive: false });

window.addEventListener('keydown', (e) => {
  const a = document.activeElement;
  const editing = a?.isContentEditable || a?.tagName === 'INPUT' || a?.tagName === 'TEXTAREA';
  if (editing || !lightbox.hidden || document.body.classList.contains('modal-open')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    if (selected.type === 'task') deleteTask(selected.id); else deleteLink(selected.id);
  } else if (e.key === 'n' || e.key === 'N') {
    e.preventDefault(); addCentered();
  } else if (e.key === 'f' || e.key === 'F') {
    fitAll();
  } else if (e.key === '0') {
    zoomAt(innerWidth / 2, innerHeight / 2, 1);
  } else if (e.key === 'Escape') {
    select(null); drawLinks();
  }
});

function addCentered() {
  const p = toWorld(innerWidth / 2, innerHeight / 2);
  const n = state.tasks.length % 6;
  const t = createTask(p.x - 130 + n * 18, p.y - 30 + n * 18);
  select('task', t.id);
  startEdit(cards.get(t.id).querySelector('.item .text'));
}

function updateEmpty() { document.body.classList.toggle('empty', state.tasks.length === 0); }

// ---------------- drop files / paste images ----------------
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let dropHover = null;
function setDropHover(id) {
  if (dropHover === id) return;
  if (dropHover) cards.get(dropHover)?.classList.remove('drop-target');
  dropHover = id;
  if (dropHover) cards.get(dropHover)?.classList.add('drop-target');
}
function endDrop() { setDropHover(null); document.body.classList.remove('dropping'); }

window.addEventListener('dragover', (e) => {
  e.preventDefault();                       // stops Electron from navigating to the dropped file
  if (!hasFiles(e)) return;
  e.dataTransfer.dropEffect = 'copy';
  document.body.classList.add('dropping');
  setDropHover(cardUnder(e.clientX, e.clientY));
});
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) endDrop(); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  endDrop();
  const paths = [...(e.dataTransfer?.files || [])].map((f) => window.board.pathFor(f)).filter(Boolean);
  if (!paths.length) return;
  attachToSelectedOrNew(await window.board.importFiles(paths), e.clientX, e.clientY);
});

window.addEventListener('paste', async (e) => {
  if (document.activeElement?.isContentEditable) return;   // normal text paste while typing
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  const atts = [];
  for (const f of files) {
    const p = window.board.pathFor(f);
    if (p) atts.push(...(await window.board.importFiles([p])));
    else {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const name = f.name && f.name !== 'image.png' ? f.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
      atts.push(await window.board.importBuffer(name, new Uint8Array(await f.arrayBuffer())));
    }
  }
  attachToSelectedOrNew(atts);
});

// ---------------- top bar ----------------
$('#btn-add').addEventListener('click', addCentered);
$('#btn-fit').addEventListener('click', fitAll);
$('#zoom').addEventListener('click', () => zoomAt(innerWidth / 2, innerHeight / 2, 1));
$('#btn-min').addEventListener('click', () => window.board.win('min'));
$('#btn-max').addEventListener('click', () => window.board.win('max'));
$('#btn-close').addEventListener('click', () => window.board.win('close'));
window.board.onMaximized((m) => { $('#btn-max').innerHTML = m ? '&#xE923;' : '&#xE922;'; });

const autoBtn = $('#btn-auto');
window.board.getAutostart().then(({ available, enabled }) => {
  autoBtn.classList.toggle('on', enabled);
  if (!available) { autoBtn.disabled = true; autoBtn.title = 'Available in the built GlassBoard.exe'; }
});
autoBtn.addEventListener('click', async () => {
  const on = await window.board.setAutostart(!autoBtn.classList.contains('on'));
  autoBtn.classList.toggle('on', on);
});

// ---------------- boot ----------------
(async function init() {
  // open the board of whoever was signed in last time right away (sign-in is confirmed a moment later)
  const dev = await window.board.getDevice();
  profile = dev.lastUid || 'guest';
  const data = await window.board.load(profile);
  state = normalizeBoard(data);
  attBase = await window.board.attBase();
  state.tasks.forEach(renderTask);
  applyView();
  updateEmpty();
  requestAnimationFrame(drawLinks);
  // timers.js may load before or after this point: whichever runs second starts the timers
  window.boardReady = true;
  window.dispatchEvent(new Event('board-ready'));
  window.initTimers?.();
})();
