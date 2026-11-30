// A stand-in for Firebase used only for automated testing (enabled with GB_MOCK_CLOUD=1).
// It keeps accounts and lists in localStorage, so two app windows on one PC can "share" lists
// with each other and see changes live through `storage` events. Same API as cloud-firebase.js.
export const DELETE = { __delete: true };
const lower = (s) => String(s || '').trim().toLowerCase();
export const emailKey = (e) => lower(e).split('.').join(',');
export const FILE_CHUNK = 1024;   // tiny pieces, so tests cover files in several pieces
export const FILE_MAX = 10 * 1024 * 1024;
const b64 = (u8) => { let s = ''; for (const c of u8) s += String.fromCharCode(c); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const K = { users: 'mock:users', lists: 'mock:lists', accounts: 'mock:accounts' };
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const write = (k, v) => { localStorage.setItem(k, JSON.stringify(v)); bus.dispatchEvent(new Event(k)); };
const bus = new EventTarget();
window.addEventListener('storage', (e) => { if (e.key) bus.dispatchEvent(new Event(e.key)); });
const uid = () => 'u' + Math.random().toString(36).slice(2, 10);

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ||= {};
  if (value === DELETE) delete o[parts.at(-1)]; else o[parts.at(-1)] = value;
}

export function createMockCloud() {
  let current = JSON.parse(sessionStorage.getItem('mock:me') || 'null');
  const userCbs = new Set();
  const setMe = (u) => { current = u; sessionStorage.setItem('mock:me', JSON.stringify(u)); userCbs.forEach((cb) => cb(u)); };
  const me = () => current;

  return {
    kind: 'mock',
    available: true,
    DELETE,
    emailKey, FILE_MAX,
    me,
    onUser(cb) { userCbs.add(cb); setTimeout(() => cb(current)); return () => userCbs.delete(cb); },
    async signUp(name, email, password) {
      const acc = read(K.accounts);
      const e = lower(email);
      if (acc[e]) throw Object.assign(new Error('exists'), { code: 'auth/email-already-in-use' });
      acc[e] = { uid: uid(), password, name, createdAt: Date.now() };
      write(K.accounts, acc);
      setMe({ uid: acc[e].uid, email: e, verified: true, name, createdAt: acc[e].createdAt });
      return current;
    },
    async signIn(email, password) {
      const a = read(K.accounts)[lower(email)];
      if (!a || a.password !== password) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
      setMe({ uid: a.uid, email: lower(email), verified: true, name: a.name, createdAt: a.createdAt || null });
      return current;
    },
    async signOut() { setMe(null); },
    async resetPassword() {},
    async resendVerification() {},
    async refreshUser() { return current; },
    async getProfile() { return current ? read(K.users)[current.uid] || null : null; },
    async saveProfile({ name, persona }) {
      const users = read(K.users);
      users[current.uid] = { email: current.email, name, nameLower: lower(name), persona };
      write(K.users, users);
    },
    async searchUsers(text) {
      const q = lower(text);
      return Object.values(read(K.users)).filter((u) => u.email !== current?.email && (u.email.startsWith(q) || u.nameLower.startsWith(q))).slice(0, 8);
    },
    watchProfiles(emails, cb) {
      const want = new Set(emails.map(lower));
      const fire = () => cb(new Map(Object.values(read(K.users)).filter((u) => want.has(u.email)).map((u) => [u.email, u])));
      bus.addEventListener(K.users, fire); setTimeout(fire);
      return () => bus.removeEventListener(K.users, fire);
    },
    watchLists(cb) {
      const fire = () => {
        const mine = Object.entries(read(K.lists)).filter(([, l]) => current && l.members.includes(current.email)).map(([id, l]) => ({ id, ...l }));
        cb(mine, { fromCache: false });
      };
      bus.addEventListener(K.lists, fire); setTimeout(fire);
      return () => bus.removeEventListener(K.lists, fire);
    },
    newListId() { return 'l' + Math.random().toString(36).slice(2, 10); },
    async createList(id, { title, color, items, members, when = null, poll = null }) {
      const lists = read(K.lists);
      lists[id] = { ownerUid: current.uid, ownerEmail: current.email, members: [...new Set([current.email, ...members.map(lower)])],
        title, color, items: items || {}, when, poll, createdAt: Date.now(), lastProgressAt: null, lastProgressBy: null };
      write(K.lists, lists);
      return id;
    },
    async patchList(id, fields) {
      const lists = read(K.lists);
      if (!lists[id]) return;
      for (const [k, v] of Object.entries(fields)) setPath(lists[id], k, v);
      write(K.lists, lists);
    },
    async addMembers(id, emails) { const l = read(K.lists); l[id].members = [...new Set([...l[id].members, ...emails.map(lower)])]; write(K.lists, l); },
    async removeMember(id, email) { const l = read(K.lists); l[id].members = l[id].members.filter((e) => e !== lower(email)); write(K.lists, l); },
    async leaveList(id) { return this.removeMember(id, current.email); },
    async uploadFile(id, meta, bytes) {
      const parts = Math.max(1, Math.ceil(bytes.length / FILE_CHUNK));
      for (let n = 0; n < parts; n++) localStorage.setItem('mock:chunk:' + id + ':' + meta.id + '_' + n, b64(bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK)));
      const l = read(K.lists); const x = l[id]; if (!x) return null;
      const at = Date.now();
      const entry = { name: meta.name, ext: meta.ext || '', size: bytes.length, image: !!meta.image, stored: meta.stored, parts, by: current.email, at };
      (x.files ||= {})[meta.id] = entry;
      x.lastChange = { by: current.email, at, what: 'file' };
      write(K.lists, l);
      return entry;
    },
    async downloadFile(id, f) {
      const pieces = Array.from({ length: f.parts }, (_, n) => {
        const s = localStorage.getItem('mock:chunk:' + id + ':' + f.id + '_' + n);
        if (s == null) throw new Error('missing piece');
        return unb64(s);
      });
      const out = new Uint8Array(pieces.reduce((a, p) => a + p.length, 0));
      let o = 0; for (const p of pieces) { out.set(p, o); o += p.length; }
      return out;
    },
    async deleteChunks(id, f) { for (let n = 0; n < (f.parts || 1); n++) localStorage.removeItem('mock:chunk:' + id + ':' + f.id + '_' + n); },
    async deleteFile(id, f) {
      const l = read(K.lists); if (l[id]?.files) { delete l[id].files[f.id]; write(K.lists, l); }
      await this.deleteChunks(id, f);
    },
    async deleteList(id) { for (const f of Object.entries(read(K.lists)[id]?.files || {})) await this.deleteChunks(id, { id: f[0], ...f[1] }); localStorage.removeItem('mock:msgs:' + id); const l = read(K.lists); delete l[id]; write(K.lists, l); },
    async setOut(id, out) {
      const l = read(K.lists); const x = l[id]; if (!x) return;
      const set = new Set(x.out || []);
      if (out) { set.add(current.email); if (x.votes) delete x.votes[emailKey(current.email)]; } else set.delete(current.email);
      x.out = [...set]; x.lastChange = { by: current.email, at: Date.now(), what: out ? 'out' : 'back' };
      write(K.lists, l);
    },
    async setMyVotes(id, slots) {
      const l = read(K.lists); const x = l[id]; if (!x) return;
      (x.votes ||= {})[emailKey(current.email)] = slots;
      x.lastChange = { by: current.email, at: Date.now(), what: 'vote' };
      write(K.lists, l);
    },
    watchMessages(id, cb) {
      const key = 'mock:msgs:' + id;
      const fire = () => cb(Object.entries(read(key)).map(([mid, m]) => ({ id: mid, ...m })).sort((a, b) => a.at - b.at));
      bus.addEventListener(key, fire); setTimeout(fire);
      return () => bus.removeEventListener(key, fire);
    },
    async sendMessage(id, text, kind = 'msg') {
      const key = 'mock:msgs:' + id; const m = read(key);
      m['m' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)] = { by: current.email, text: String(text).slice(0, 2000), kind, at: Date.now() };
      write(key, m);
    },
    async editMessage(id, mid, text) { const key = 'mock:msgs:' + id; const m = read(key); if (m[mid]) { m[mid].text = text; m[mid].edited = Date.now(); write(key, m); } },
    async deleteMessage(id, mid) { const key = 'mock:msgs:' + id; const m = read(key); delete m[mid]; write(key, m); },

    async reportStats(fields) {
      if (!current) return;
      const s = read('mock:stats');
      const prev = s[current.uid] || {};
      const { device, ...rest } = fields;
      const devices = { ...(prev.devices || {}) };
      if (device?.id) devices[device.id] = { version: device.version, platform: device.platform, closed: !!device.closed, lastSeen: Date.now() };
      s[current.uid] = { ...prev, ...rest, devices, email: current.email, verified: !!current.verified, lastSeen: Date.now(), firstSeen: prev.firstSeen || Date.now() };
      write('mock:stats', s);
    },
    async isAdmin() { return !!current?.verified && (read('mock:meta:admins').emails || []).includes(current.email); },
    watchAdmins(cb) {
      const fire = () => cb((read('mock:meta:admins').emails) || []);
      bus.addEventListener('mock:meta:admins', fire); setTimeout(fire);
      return () => bus.removeEventListener('mock:meta:admins', fire);
    },
    async setAdmins(emails) { write('mock:meta:admins', { emails: [...new Set(emails.map(lower))], updatedBy: current.email }); },
    watchStats(cb) {
      const fire = () => cb(Object.entries(read('mock:stats')).map(([uid, x]) => ({ uid, ...x })));
      bus.addEventListener('mock:stats', fire); setTimeout(fire);
      return () => bus.removeEventListener('mock:stats', fire);
    },
    watchAllProfiles(cb) {
      const fire = () => cb(Object.entries(read(K.users)).map(([uid, x]) => ({ uid, ...x })));
      bus.addEventListener(K.users, fire); setTimeout(fire);
      return () => bus.removeEventListener(K.users, fire);
    },
    watchAppConfig(cb) {
      const fire = () => cb(read('mock:meta'));
      bus.addEventListener('mock:meta', fire); setTimeout(fire);
      return () => bus.removeEventListener('mock:meta', fire);
    },
    watchBoard(cb) {
      const key = 'mock:board:' + current.uid;
      const fire = () => cb(new Map(Object.entries(read(key))), { fromCache: false });
      bus.addEventListener(key, fire); setTimeout(fire);
      return () => bus.removeEventListener(key, fire);
    },
    async writeBoard(puts, dels) {
      const key = 'mock:board:' + current.uid;
      const b = read(key);
      Object.assign(b, JSON.parse(JSON.stringify(puts)));
      for (const id of dels) delete b[id];
      write(key, b);
    },
  };
}
