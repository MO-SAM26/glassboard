// Security-rules tests for firestore.rules, run against the Firestore emulator:
//   npx firebase emulators:exec --only firestore --project demo-glassboard "node tests/rules.test.js"
// (needs Java 11+; GitHub Actions runs this on every push.)
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, arrayRemove, arrayUnion, addDoc, deleteField, Bytes } = require('firebase/firestore');

let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  PASS ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e?.message || e).split('\n')[0]); }
}

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-glassboard',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8') },
  });
  const as = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
  const anon = env.unauthenticatedContext().firestore();
  const admin = as('u_admin', 'boss@school.edu');
  const alice = as('u_alice', 'alice@school.edu');
  const bob = as('u_bob', 'bob@school.edu');
  const fakeAdmin = as('u_fake', 'boss@school.edu', false);   // signed up with the admin's address, never confirmed

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'meta/admins'), { emails: ['boss@school.edu', 'ta@school.edu'] });
    await setDoc(doc(db, 'meta/app'), { minVersion: '1.0.0' });
    await setDoc(doc(db, 'users/u_alice/board/b_1'), { kind: 'block', data: { title: 'secret' } });
    await setDoc(doc(db, 'stats/u_bob'), { email: 'bob@school.edu', verified: true });
    await setDoc(doc(db, 'lists/L2'), { ownerUid: 'u_alice', ownerEmail: 'alice@school.edu', members: ['alice@school.edu', 'bob@school.edu'], title: 'Western blot', items: {}, votes: {}, out: [] });
    await setDoc(doc(db, 'lists/L2/messages/m_alice'), { by: 'alice@school.edu', text: 'hi', kind: 'msg', at: new Date() });
    await setDoc(doc(db, 'lists/L2/messages/m_bob'), { by: 'bob@school.edu', text: 'hey', kind: 'msg', at: new Date() });
    await setDoc(doc(db, 'lists/L1'), { ownerUid: 'u_alice', ownerEmail: 'alice@school.edu', members: ['alice@school.edu', 'bob@school.edu'], title: 'Lab', items: {} });
  });

  console.log('\nYour board is private');
  await t('owner reads own board', () => assertSucceeds(getDoc(doc(alice, 'users/u_alice/board/b_1'))));
  await t('owner writes own board', () => assertSucceeds(setDoc(doc(alice, 'users/u_alice/board/b_2'), { kind: 'block', data: {} })));
  await t('another user cannot read it', () => assertFails(getDoc(doc(bob, 'users/u_alice/board/b_1'))));
  await t('another user cannot write it', () => assertFails(setDoc(doc(bob, 'users/u_alice/board/b_3'), { kind: 'block', data: {} })));
  await t('admins cannot read it either', () => assertFails(getDoc(doc(admin, 'users/u_alice/board/b_1'))));
  await t('signed out cannot read it', () => assertFails(getDoc(doc(anon, 'users/u_alice/board/b_1'))));
  await t('unconfirmed email cannot sync', () => assertFails(getDoc(doc(as('u_alice', 'alice@school.edu', false), 'users/u_alice/board/b_1'))));

  console.log('\nApp settings (required updates)');
  await t('anyone can read meta/app', () => assertSucceeds(getDoc(doc(anon, 'meta/app'))));
  await t('nobody can change meta/app from the app', () => assertFails(setDoc(doc(admin, 'meta/app'), { minVersion: '9.9.9' })));

  console.log('\nAdmins');
  await t('an admin can read the admin list', () => assertSucceeds(getDoc(doc(admin, 'meta/admins'))));
  await t('a normal user cannot', () => assertFails(getDoc(doc(alice, 'meta/admins'))));
  await t('signed out cannot', () => assertFails(getDoc(doc(anon, 'meta/admins'))));
  await t('an unconfirmed account using an admin\'s email cannot', () => assertFails(getDoc(doc(fakeAdmin, 'meta/admins'))));
  await t('an admin can add an admin', () => assertSucceeds(updateDoc(doc(admin, 'meta/admins'), { emails: ['boss@school.edu', 'ta@school.edu', 'new@school.edu'], updatedAt: serverTimestamp(), updatedBy: 'boss@school.edu' })));
  await t('an admin can remove another admin', () => assertSucceeds(updateDoc(doc(admin, 'meta/admins'), { emails: ['boss@school.edu', 'ta@school.edu'] })));
  await t('an admin cannot remove themself', () => assertFails(updateDoc(doc(admin, 'meta/admins'), { emails: ['ta@school.edu'] })));
  await t('the list can never be emptied', () => assertFails(updateDoc(doc(admin, 'meta/admins'), { emails: [] })));
  await t('a normal user cannot make themself admin', () => assertFails(updateDoc(doc(alice, 'meta/admins'), { emails: ['boss@school.edu', 'alice@school.edu'] })));
  await t('the admin list cannot be deleted', () => assertFails(deleteDoc(doc(admin, 'meta/admins'))));

  console.log('\nUsage check-ins (stats)');
  const good = { email: 'alice@school.edu', name: 'Alice', verified: true, lastSeen: serverTimestamp(), createdAt: 1, listsOwned: 1, listsJoined: 0, blocks: 3,
    devices: { d1: { version: '1.4.0', platform: 'win32', closed: false, lastSeen: serverTimestamp() } } };
  await t('a user writes their own check-in', () => assertSucceeds(setDoc(doc(alice, 'stats/u_alice'), good, { merge: true })));
  await t('an unconfirmed user can check in (counted as not confirmed)', () => assertSucceeds(setDoc(doc(as('u_new', 'new@school.edu', false), 'stats/u_new'), { ...good, email: 'new@school.edu', verified: false })));
  await t('...but cannot claim to be confirmed', () => assertFails(setDoc(doc(as('u_new2', 'n2@school.edu', false), 'stats/u_new2'), { ...good, email: 'n2@school.edu', verified: true })));
  await t('cannot write someone else\'s check-in', () => assertFails(setDoc(doc(alice, 'stats/u_bob'), { ...good, email: 'bob@school.edu' })));
  await t('cannot use someone else\'s email', () => assertFails(setDoc(doc(alice, 'stats/u_alice'), { ...good, email: 'bob@school.edu' })));
  await t('unknown fields are refused', () => assertFails(setDoc(doc(alice, 'stats/u_alice'), { ...good, isAdmin: true })));
  await t('a user can read their own check-in', () => assertSucceeds(getDoc(doc(alice, 'stats/u_alice'))));
  await t('a user cannot read others\' check-ins', () => assertFails(getDoc(doc(alice, 'stats/u_bob'))));
  await t('a user cannot list everyone', () => assertFails(getDocs(collection(alice, 'stats'))));
  await t('an admin can list everyone', () => assertSucceeds(getDocs(collection(admin, 'stats'))));

  console.log('\nShared lists');
  await t('a member reads the list', () => assertSucceeds(getDoc(doc(bob, 'lists/L1'))));
  await t('a non-member cannot', () => assertFails(getDoc(doc(as('u_eve', 'eve@school.edu'), 'lists/L1'))));
  await t('a member ticks a task', () => assertSucceeds(updateDoc(doc(bob, 'lists/L1'), { 'items.i1': { text: 'x', done: true, order: 0 }, lastProgressAt: 1, lastProgressBy: 'bob@school.edu' })));
  await t('a member cannot add people', () => assertFails(updateDoc(doc(bob, 'lists/L1'), { members: ['alice@school.edu', 'bob@school.edu', 'eve@school.edu'] })));
  await t('a member can leave', () => assertSucceeds(updateDoc(doc(bob, 'lists/L1'), { members: arrayRemove('bob@school.edu') })));
  await t('a non-owner cannot delete it', () => assertFails(deleteDoc(doc(as('u_bob', 'bob@school.edu'), 'lists/L1'))));
  await t('the owner can delete it', () => assertSucceeds(deleteDoc(doc(alice, 'lists/L1'))));

  console.log("\nWorking together (dates, poll, I'm out, chat)");
  const L2 = (db) => doc(db, 'lists/L2');
  const ch = (by, what) => ({ by, at: 1, what });
  const eve = as('u_eve', 'eve@school.edu');
  await t('a member sets the date and starts a poll', () => assertSucceeds(updateDoc(L2(bob), { when: { mode: 'days', days: ['2026-12-02', '2026-12-03'] }, poll: { on: true, parts: true }, lastChange: ch('bob@school.edu', 'date') })));
  await t('a member answers the poll for themself', () => assertSucceeds(updateDoc(L2(bob), { 'votes.bob@school,edu': ['2026-12-02|am'], lastChange: ch('bob@school.edu', 'vote') })));
  await t('...but cannot answer for someone else', () => assertFails(updateDoc(L2(bob), { 'votes.alice@school,edu': ['2026-12-02|am'] })));
  await t("a member says \"I'm out\" (and their answers are cleared)", () => assertSucceeds(updateDoc(L2(bob), { out: arrayUnion('bob@school.edu'), 'votes.bob@school,edu': deleteField(), lastChange: ch('bob@school.edu', 'out') })));
  await t("...and \"I'm back\"", () => assertSucceeds(updateDoc(L2(bob), { out: arrayRemove('bob@school.edu'), lastChange: ch('bob@school.edu', 'back') })));
  await t('nobody can mark someone else as out', () => assertFails(updateDoc(L2(bob), { out: arrayUnion('alice@school.edu') })));
  await t('not even the owner', () => assertFails(updateDoc(L2(alice), { out: arrayUnion('bob@school.edu') })));
  await t('a change cannot claim to be from someone else', () => assertFails(updateDoc(L2(bob), { title: 'x', lastChange: ch('alice@school.edu', 'title') })));
  await t('a non-member cannot change the date', () => assertFails(updateDoc(L2(eve), { when: null })));
  const msgs = (db) => collection(db, 'lists/L2/messages');
  await t('a member reads the chat', () => assertSucceeds(getDocs(msgs(bob))));
  await t('a non-member cannot read the chat', () => assertFails(getDocs(msgs(eve))));
  await t('a member sends a message', () => assertSucceeds(addDoc(msgs(bob), { by: 'bob@school.edu', text: 'Thursday works', kind: 'msg', at: serverTimestamp() })));
  await t('...but not as someone else', () => assertFails(addDoc(msgs(bob), { by: 'alice@school.edu', text: 'x', kind: 'msg', at: serverTimestamp() })));
  await t('...nor with a made-up time', () => assertFails(addDoc(msgs(bob), { by: 'bob@school.edu', text: 'x', kind: 'msg', at: new Date(0) })));
  await t('...nor empty', () => assertFails(addDoc(msgs(bob), { by: 'bob@school.edu', text: '', kind: 'msg', at: serverTimestamp() })));
  await t('a non-member cannot send', () => assertFails(addDoc(msgs(eve), { by: 'eve@school.edu', text: 'x', kind: 'msg', at: serverTimestamp() })));
  await t('you can edit your own message', () => assertSucceeds(updateDoc(doc(bob, 'lists/L2/messages/m_bob'), { text: 'hey!', edited: 5 })));
  await t("...but not someone else's", () => assertFails(updateDoc(doc(bob, 'lists/L2/messages/m_alice'), { text: 'changed', edited: 5 })));
  await t("a member cannot delete someone else's message", () => assertFails(deleteDoc(doc(bob, 'lists/L2/messages/m_alice'))));
  await t('you can delete your own message', () => assertSucceeds(deleteDoc(doc(bob, 'lists/L2/messages/m_bob'))));
  await t('the owner can delete any message (when deleting the list)', () => assertSucceeds(deleteDoc(doc(alice, 'lists/L2/messages/m_alice'))));

  console.log('\nFiles on shared lists');
  const piece = (by, file, n, size = 1000) => ({ file, n, by, data: Bytes.fromUint8Array(new Uint8Array(size)) });
  const chunk = (db, id) => doc(db, 'lists/L2/chunks/' + id);
  const fileEntry = { name: 'blot.pdf', ext: 'pdf', size: 1000, image: false, stored: 'f1-blot.pdf', parts: 1, by: 'bob@school.edu', at: 1 };
  await t('a member uploads a piece of a file', () => assertSucceeds(setDoc(chunk(bob, 'f1_0'), piece('bob@school.edu', 'f1', 0))));
  await t('...and lists the file on the list', () => assertSucceeds(updateDoc(L2(bob), { 'files.f1': fileEntry, lastChange: ch('bob@school.edu', 'file') })));
  await t('another member downloads it', () => assertSucceeds(getDoc(chunk(alice, 'f1_0'))));
  await t('a non-member cannot download it', () => assertFails(getDoc(chunk(eve, 'f1_0'))));
  await t('a non-member cannot upload', () => assertFails(setDoc(chunk(eve, 'f9_0'), piece('eve@school.edu', 'f9', 0))));
  await t('a piece cannot claim someone else uploaded it', () => assertFails(setDoc(chunk(bob, 'f2_0'), piece('alice@school.edu', 'f2', 0))));
  await t('a piece must be named after its file and number', () => assertFails(setDoc(chunk(bob, 'other_0'), piece('bob@school.edu', 'f2', 0))));
  await t('a piece over 700 KB is refused', () => assertFails(setDoc(chunk(bob, 'f3_0'), piece('bob@school.edu', 'f3', 0, 716801))));
  await t('a file of more than 15 pieces (10 MB) is refused', () => assertFails(setDoc(chunk(bob, 'f4_15'), piece('bob@school.edu', 'f4', 15))));
  await t('a piece cannot be changed once uploaded', () => assertFails(setDoc(chunk(bob, 'f1_0'), piece('bob@school.edu', 'f1', 0, 5))));
  await t('a member removes a file', () => assertSucceeds(deleteDoc(chunk(alice, 'f1_0'))));
  await t('a non-member cannot remove files', async () => { await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'lists/L2/chunks/f5_0'), piece('bob@school.edu', 'f5', 0))); return assertFails(deleteDoc(chunk(eve, 'f5_0'))); });

  console.log('\nProfiles');
  await t('a user saves their profile', () => assertSucceeds(setDoc(doc(alice, 'users/u_alice'), { email: 'alice@school.edu', name: 'Alice', nameLower: 'alice', persona: { style: 'emoji', seed: 'a' } })));
  await t('a confirmed user can look people up', () => assertSucceeds(getDoc(doc(bob, 'users/u_alice'))));
  await t('signed out cannot', () => assertFails(getDoc(doc(anon, 'users/u_alice'))));

  await env.cleanup();
  console.log(`\n${passed}/${passed + failed} rules tests passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
