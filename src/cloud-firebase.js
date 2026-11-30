// Accounts + shared task lists on Firebase (Auth + Cloud Firestore).
// Data model (see firestore.rules):
//   users/{uid}  { email, name, nameLower, persona, updatedAt }
//   lists/{id}   { ownerUid, ownerEmail, members: [emails], title, color,
//                  items: { [itemId]: { text, done, order, doneBy, doneAt } },
//                  createdAt, lastProgressAt, lastProgressBy, updatedAt }
//                  when, poll, votes: { <emailKey>: [slotIds] }, out: [emails], lastChange: { by, at, what } }
//   lists/{id}/messages/{msgId}  { by, text, at, kind ('msg'|'out'|'back'), edited }   the list's chat
//   users/{uid}/board/{docId}  your own board, one doc per block / arrow / timer (private to you)
import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, sendEmailVerification, sendPasswordResetEmail, updateProfile,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager,
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, orderBy,
  startAt, endAt, limit, limitToLast, addDoc, getDocs, onSnapshot, serverTimestamp, deleteField, arrayRemove, arrayUnion, writeBatch,
} from 'firebase/firestore';

export const DELETE = { __delete: true };
const lower = (s) => String(s || '').trim().toLowerCase();
// an email as a map key (Firestore field paths can't contain dots)
export const emailKey = (e) => lower(e).split('.').join(',');

export function createFirebaseCloud(config) {
  let reportedOnce = false;
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }) });

  const toUser = (u) => u && { uid: u.uid, email: lower(u.email), verified: !!u.emailVerified, name: u.displayName || '', createdAt: Date.parse(u.metadata?.creationTime || '') || null };
  const ms = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : typeof v === 'number' ? v : null);
  const me = () => toUser(auth.currentUser);
  const fix = (fields) => {
    const out = {};
    for (const [k, v] of Object.entries(fields)) out[k] = v === DELETE ? deleteField() : v;
    return out;
  };

  return {
    kind: 'firebase',
    available: true,
    DELETE,
    emailKey,
    me,
    onUser(cb) { return onAuthStateChanged(auth, (u) => cb(toUser(u))); },

    async signUp(name, email, password) {
      const { user } = await createUserWithEmailAndPassword(auth, lower(email), password);
      if (name) await updateProfile(user, { displayName: name });
      await sendEmailVerification(user);
      return me();
    },
    async signIn(email, password) { await signInWithEmailAndPassword(auth, lower(email), password); return me(); },
    signOut() { return signOut(auth); },
    resetPassword(email) { return sendPasswordResetEmail(auth, lower(email)); },
    resendVerification() { return auth.currentUser && sendEmailVerification(auth.currentUser); },
    async refreshUser() {
      if (!auth.currentUser) return null;
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);   // new token carries email_verified for the security rules
      return me();
    },

    async getProfile() {
      const u = auth.currentUser;
      if (!u) return null;
      const s = await getDoc(doc(db, 'users', u.uid));
      return s.exists() ? s.data() : null;
    },
    async saveProfile({ name, persona }) {
      const u = auth.currentUser;
      if (!u) throw new Error('Not signed in');
      if (name && name !== u.displayName) await updateProfile(u, { displayName: name });
      await setDoc(doc(db, 'users', u.uid), {
        email: lower(u.email), name: name || '', nameLower: lower(name), persona, updatedAt: serverTimestamp(),
      }, { merge: true });
    },

    /** people whose email or name starts with `text` */
    async searchUsers(text) {
      const q = lower(text);
      if (!q) return [];
      const col = collection(db, 'users');
      const runs = [
        getDocs(query(col, orderBy('email'), startAt(q), endAt(q + ''), limit(8))),
        getDocs(query(col, orderBy('nameLower'), startAt(q), endAt(q + ''), limit(8))),
      ];
      const seen = new Map();
      for (const snap of await Promise.all(runs.map((p) => p.catch(() => null)))) {
        snap?.forEach((d) => { const v = d.data(); if (v.email !== me()?.email) seen.set(v.email, v); });
      }
      return [...seen.values()].slice(0, 8);
    },

    /** live profiles (name + persona) for a set of emails */
    watchProfiles(emails, cb) {
      const list = [...new Set(emails.map(lower))].filter(Boolean);
      const unsubs = [];
      const found = new Map();
      for (let i = 0; i < list.length; i += 30) {
        const chunk = list.slice(i, i + 30);
        unsubs.push(onSnapshot(query(collection(db, 'users'), where('email', 'in', chunk)), (snap) => {
          snap.forEach((d) => found.set(d.data().email, d.data()));
          cb(new Map(found));
        }, () => {}));
      }
      return () => unsubs.forEach((u) => u());
    },

    /** every list I'm a member of, live. cb(lists, { fromCache }) */
    watchLists(cb) {
      const m = me();
      if (!m) return () => {};
      return onSnapshot(
        query(collection(db, 'lists'), where('members', 'array-contains', m.email)),
        { includeMetadataChanges: true },
        (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() })), { fromCache: snap.metadata.fromCache }),
        (err) => console.warn('lists watch failed', err.code || err),
      );
    },

    newListId() { return doc(collection(db, 'lists')).id; },
    async createList(id, { title, color, items, members, when = null, poll = null }) {
      const m = me();
      const ref = doc(db, 'lists', id);
      await setDoc(ref, {
        ownerUid: auth.currentUser.uid, ownerEmail: m.email,
        members: [...new Set([m.email, ...members.map(lower)])],
        title: title || '', color: color ?? 0, items: items || {}, when, poll,
        createdAt: Date.now(), lastProgressAt: null, lastProgressBy: null, updatedAt: serverTimestamp(),
      });
      return ref.id;
    },
    patchList(id, fields) { return updateDoc(doc(db, 'lists', id), { ...fix(fields), updatedAt: serverTimestamp() }); },
    addMembers(id, emails) { return updateDoc(doc(db, 'lists', id), { members: arrayUnion(...emails.map(lower)), updatedAt: serverTimestamp() }); },
    removeMember(id, email) { return updateDoc(doc(db, 'lists', id), { members: arrayRemove(lower(email)), updatedAt: serverTimestamp() }); },
    leaveList(id) { return updateDoc(doc(db, 'lists', id), { members: arrayRemove(me().email), updatedAt: serverTimestamp() }); },
    async deleteList(id) {
      // the chat goes with the list (Firestore doesn't delete sub-collections by itself)
      try {
        const snap = await getDocs(collection(db, 'lists', id, 'messages'));
        for (let i = 0; i < snap.docs.length; i += 400) {
          const b = writeBatch(db);
          snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
          await b.commit();
        }
      } catch (e) { console.warn('chat cleanup failed', e.code || e); }
      return deleteDoc(doc(db, 'lists', id));
    },
    // "I'm out" / "I'm back": only your own email, and your poll answers are cleared when you're out
    setOut(id, out) {
      const m = me();
      const f = { out: out ? arrayUnion(m.email) : arrayRemove(m.email), lastChange: { by: m.email, at: Date.now(), what: out ? 'out' : 'back' }, updatedAt: serverTimestamp() };
      if (out) f['votes.' + emailKey(m.email)] = deleteField();
      return updateDoc(doc(db, 'lists', id), f);
    },
    setMyVotes(id, slots) {
      const m = me();
      return updateDoc(doc(db, 'lists', id), { ['votes.' + emailKey(m.email)]: slots, lastChange: { by: m.email, at: Date.now(), what: 'vote' }, updatedAt: serverTimestamp() });
    },

    // ---- a shared list's chat ----
    watchMessages(id, cb) {
      return onSnapshot(
        query(collection(db, 'lists', id, 'messages'), orderBy('at'), limitToLast(300)),
        { includeMetadataChanges: true },
        (snap) => cb(snap.docs.map((d) => {
          const x = d.data({ serverTimestamps: 'estimate' });
          return { id: d.id, by: x.by, text: x.text || '', kind: x.kind || 'msg', at: ms(x.at) || Date.now(), edited: x.edited || null, pending: d.metadata.hasPendingWrites };
        })),
        (err) => console.warn('chat watch failed', err.code || err),
      );
    },
    sendMessage(id, text, kind = 'msg') {
      return addDoc(collection(db, 'lists', id, 'messages'), { by: me().email, text: String(text).slice(0, 2000), kind, at: serverTimestamp() });
    },
    editMessage(id, msgId, text) { return updateDoc(doc(db, 'lists', id, 'messages', msgId), { text: String(text).slice(0, 2000), edited: Date.now() }); },
    deleteMessage(id, msgId) { return deleteDoc(doc(db, 'lists', id, 'messages', msgId)); },

    // ---- app settings everyone reads (meta/app: { minVersion, message }); set in the Firebase console ----
    watchAppConfig(cb) {
      return onSnapshot(doc(db, 'meta', 'app'), (s) => cb(s.exists() ? s.data() : {}), () => cb({}));
    },

    // ---- usage info + admin dashboard ----
    // this copy of the app checks in for its signed-in user: { name, verified, version, platform, ... }
    async reportStats(fields) {
      const u = auth.currentUser;
      if (!u) return;
      const ref = doc(db, 'stats', u.uid);
      const { device, ...rest } = fields;
      const data = { ...rest, email: lower(u.email), verified: !!u.emailVerified, lastSeen: serverTimestamp() };
      if (device?.id) data.devices = { [device.id]: { version: device.version, platform: device.platform, closed: !!device.closed, lastSeen: serverTimestamp() } };
      if (!reportedOnce) {
        reportedOnce = true;
        try { const s = await getDoc(ref); if (!s.exists() || !s.data().firstSeen) data.firstSeen = serverTimestamp(); } catch { data.firstSeen = serverTimestamp(); }
      }
      await setDoc(ref, data, { merge: true });
    },
    async isAdmin() {
      try { return (await getDoc(doc(db, 'meta', 'admins'))).exists(); } catch { return false; }
    },
    watchAdmins(cb) {
      return onSnapshot(doc(db, 'meta', 'admins'), (s) => cb(s.exists() ? (s.data().emails || []) : []), () => cb(null));
    },
    setAdmins(emails) {
      return updateDoc(doc(db, 'meta', 'admins'), { emails: [...new Set(emails.map(lower))], updatedAt: serverTimestamp(), updatedBy: me().email });
    },
    watchStats(cb) {
      return onSnapshot(collection(db, 'stats'),
        (snap) => cb(snap.docs.map((d) => {
          const x = d.data();
          const devices = Object.fromEntries(Object.entries(x.devices || {}).map(([k, v]) => [k, { ...v, lastSeen: ms(v.lastSeen) }]));
          return { uid: d.id, ...x, devices, lastSeen: ms(x.lastSeen), firstSeen: ms(x.firstSeen) };
        })),
        (err) => { console.warn('stats watch failed', err.code || err); cb(null); });
    },
    watchAllProfiles(cb) {
      return onSnapshot(collection(db, 'users'), (snap) => cb(snap.docs.map((d) => ({ uid: d.id, ...d.data() }))), () => cb(null));
    },

    // ---- your own board, synced between your devices ----
    watchBoard(cb) {
      const u = auth.currentUser;
      if (!u) return () => {};
      return onSnapshot(
        collection(db, 'users', u.uid, 'board'),
        { includeMetadataChanges: true },
        (snap) => cb(new Map(snap.docs.map((d) => [d.id, d.data()])), { fromCache: snap.metadata.fromCache }),
        (err) => console.warn('board watch failed', err.code || err),
      );
    },
    // puts: { docId: data }, dels: [docId]. Written in batches; resolves when the server has them
    // (offline, they are kept in the local cache and sent later).
    async writeBoard(puts, dels) {
      const u = auth.currentUser;
      if (!u) return;
      const ops = [...Object.entries(puts).map(([id, d]) => ['put', id, d]), ...dels.map((id) => ['del', id])];
      const jobs = [];
      for (let i = 0; i < ops.length; i += 400) {
        const b = writeBatch(db);
        for (const [op, id, d] of ops.slice(i, i + 400)) {
          const ref = doc(db, 'users', u.uid, 'board', id);
          if (op === 'put') b.set(ref, d); else b.delete(ref);
        }
        jobs.push(b.commit());
      }
      await Promise.all(jobs);
    },
  };
}
