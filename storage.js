'use strict';
// Where boards live on this computer. Pure Node (no Electron), so tests can point it at any folder.
//
//   <root>/board.json                    "this computer only" board: used when nobody is signed in
//   <root>/accounts/<uid>/board.json     each account's board (a local copy of what syncs to the cloud)
//   <root>/device.json                   { deviceId, lastUid, offeredImport: { uid: true } }
//   <root>/backups/                      copies kept before anything is moved or replaced
//
// Boards of different accounts never share a file, so signing out / switching accounts can never
// show one person's tasks to another.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROFILE_RE = /^[A-Za-z0-9_-]{1,128}$/;
const EMPTY = () => ({ schema: 2, view: { x: 60, y: 130, z: 1 }, tasks: [], links: [], timers: [] });

function createStorage(root) {
  const p = (...a) => path.join(root, ...a);
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data));
    fs.renameSync(tmp, file);           // atomic: a crash never leaves half a board
  };

  function fileFor(profile) {
    if (!profile || profile === 'guest') return p('board.json');
    if (!PROFILE_RE.test(profile)) throw new Error('invalid profile id');
    return p('accounts', profile, 'board.json');
  }

  function backup(label, data) {
    try {
      const f = p('backups', `board-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      write(f, typeof data === 'string' ? data : JSON.stringify(data));
      return f;
    } catch { return null; }
  }

  function getDevice() {
    const d = read(p('device.json')) || {};
    if (!d.deviceId) { d.deviceId = crypto.randomUUID(); write(p('device.json'), d); }
    return d;
  }
  function setDevice(patch) {
    const d = { ...getDevice(), ...patch };
    write(p('device.json'), d);
    return d;
  }

  // Older versions kept one board.json for everybody.
  //  - 1.2 stamped it with the account it synced with (sync.uid): it belongs to that account.
  //  - 1.1 and earlier: it stays the "this computer only" board; on first sign-in the app offers
  //    to move it into the account.
  function migrate() {
    const b = read(fileFor('guest'));
    const uid = b?.sync?.uid;
    if (!uid || !PROFILE_RE.test(uid)) return null;
    backup('before-accounts', b);
    if (!fs.existsSync(fileFor(uid))) write(fileFor(uid), { ...b, schema: 2 });
    write(fileFor('guest'), { ...EMPTY(), view: b.view || EMPTY().view });
    const d = getDevice();
    if (!d.lastUid) setDevice({ lastUid: uid });
    return uid;
  }

  return {
    load: (profile) => read(fileFor(profile)),
    save: (profile, json) => write(fileFor(profile), json),
    backup,
    getDevice,
    setDevice,
    migrate,
    fileFor,
  };
}

module.exports = { createStorage, PROFILE_RE, EMPTY };
