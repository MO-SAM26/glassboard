# GlassBoard architecture

How the app is put together, where data lives, and the rules every new feature should follow.
Run `npm test` after any change to sync, accounts or storage.

## Processes and files

| File | Runs in | Job |
|---|---|---|
| `main.js` | main (Node) | window, glass effect, IPC, attachments, autostart |
| `storage.js` | main | where boards live on disk; one file per account; migration from older versions |
| `updater.js` | main | checks GitHub Releases; installs updates on Windows, links the download on Mac |
| `preload.js` | bridge | the only API the page gets (`window.board`) |
| `renderer.js` | page | the board: blocks, tasks, arrows, attachments, pan/zoom, `switchProfile()` |
| `timers.js` | page | the timer bar |
| `share.js` | page | accounts UI, personas, `@` sharing, live shared lists |
| `boardsync.js` | page | which board is open (per account) and syncing it across your devices |
| `update.js` | page | update button and the required-update screen |
| `admin.js` | page | usage check-ins, and the admin dashboard (admins only) |
| `collab.js` | page | chat on shared lists, dates and the date picker, the "when are you free?" poll, "I'm out", notifications (sound + desktop) and mute |
| `src/cloud-*.js` | page (bundled) | Firebase (and a localStorage stand-in for tests) behind one API: `window.Cloud` |
| `src/persona.js` | page (bundled) | DiceBear avatars and moods |

The page never touches the disk or the network directly except through `window.board` (IPC) and `window.Cloud` (Firebase).

## Where data lives

### On each computer (`%APPDATA%\GlassBoard` on Windows, `~/Library/Application Support/GlassBoard` on Mac)

```
board.json                    "this computer only" board, used when nobody is signed in
accounts/<uid>/board.json     each account's board: a local copy of what syncs
device.json                   { deviceId, lastUid, offeredImport }
attachments/                  copies of attached files (random names, shared by all boards)
backups/                      copies kept before anything is moved or replaced
window.json                   window position
```

**Rule:** a board file belongs to exactly one account (or to nobody: `board.json`). Signing out switches to `board.json`; signing in switches to that account's file. Nothing is ever copied between accounts, except when a user explicitly agrees to move this computer's blocks into their account (asked once per account per computer).

A board file is `{ schema: 2, view, tasks, links, timers, people, contacts, sync }`. `sync` holds the merge base (see below) and is only meaningful for that account.

### In Firestore

```
users/{uid}                     public profile: { email, name, nameLower, persona }   (any verified user can read)
users/{uid}/board/{docId}       your own board, private to you
    docId  = b_<blockId> | l_<linkId> | t_<timerId>
    doc    = { kind: 'block'|'link'|'timer', data: {...}, v: 1, at: <ms>, dev: <deviceId> }
lists/{listId}                  a shared list: { ownerUid, ownerEmail, members[], title,
                                  items: { <itemId>: { text, done, order, doneBy, doneAt } },
                                  createdAt, lastProgressAt, lastProgressBy,
                                  when: { mode: 'due', date, time } | { mode: 'range', start, end, time }
                                        | { mode: 'days', days: [] },      dates are 'YYYY-MM-DD'
                                  poll: { on, parts },                    slots = when's days (x am/pm/eve)
                                  votes: { <emailKey>: [slotId] },        emailKey = email with . → ,
                                  out: [emails],                          "I'm out"
                                  lastChange: { by, at, what },           who changed it last (notifications)
                                  files: { <fileId>: { name, ext, size, image, stored, parts, by, at } } }
                                  (members only)
lists/{listId}/chunks/{fileId}_{n}  a shared file's contents in pieces: { file, n, by, data (bytes, ≤ 700 KB) }
lists/{listId}/messages/{id}    the list's chat: { by, text, at (server time), kind: msg|out|back|locked, edited }
meta/app                        { minVersion, message }  (anyone can read; edit in the console)
meta/admins                     { emails: [...] }  admins only; admins add/remove others in the dashboard
stats/{uid}                     usage check-ins (admins and the person only):
                                  { email, name, verified, createdAt, firstSeen, lastSeen, listsOwned,
                                    listsJoined, blocks, devices: { <deviceId>: { version, platform,
                                    lastSeen, closed } } }
```

Rules are in `firestore.rules`; paste them into Firebase console → Firestore → Rules → Publish after any change.

## Sync, in one page

**Your board across your devices** (`boardsync.js`). Each block/arrow/timer is one document. For every document the app keeps `base` = the hash of the version this device and the cloud last agreed on, and compares three hashes:

| this device | cloud | result |
|---|---|---|
| = base | ≠ base | take the cloud's version |
| ≠ base | = base | send this device's version |
| ≠ base | ≠ base | cloud wins (a block you are typing in or dragging waits until you stop) |
| missing | = base | deleted here: delete in the cloud |
| = base | missing | deleted elsewhere: delete here |
| new (no base) | anything | keep both sides' new things (this is how a first sign-in merges) |

`base` only moves when the cloud confirms a write, or both sides are already equal. A write lost to a crash, quitting, or going offline is sent again next time. Before sign-out the app waits (up to 5 s) for pending writes.

Changes go out at most every 300 ms and are applied the moment the cloud reports them (typical round trip ≈ 0.3–1 s). The window has `backgroundThrottling: false` so this also holds when GlassBoard is behind other windows.

**Shared lists** (`share.js`). Title and tasks of a shared list live in `lists/{id}` and sync **per task** (field paths `items.<id>`), so two people can tick different tasks at the same moment. Everyone's board stores only where the list sits (`b_sh-<listId>`). A shared list's block id is always `sh-<listId>` on every device, so it can never appear twice.

| event | what happens |
|---|---|
| you type `@name` in a title | list doc created, block renamed to `sh-<listId>` |
| someone shares with you | your lists query sees it; a block appears (and is synced to your other devices) |
| owner deletes the list | it disappears everywhere for the owner; others keep it as an ordinary block |
| a member leaves (deletes the block) | removed from `members`; gone from all their devices |
| removed from a list on one of your devices | remembered in `sync.dismissed` so another device's late snapshot can't add it back |

**Working together** (`collab.js`).

- **Chat**: one per shared list, in `lists/{id}/messages`. The app watches the chat of every list you're in (last 300 messages) for unread counts and notifications. What you've read is remembered per computer (`state.chatRead`). You can edit or delete only your own messages; "+ Task" copies a message into the list. Deleting a list deletes its chat.
- **Files**: attaching a file to a shared list uploads it (`share.js`, `uploadPending`) as pieces of up to 700 KB to `lists/{id}/chunks`, then adds it to `files` (pieces first, so nobody sees a file that isn't complete). Every member's copy downloads files it doesn't have into its own attachments folder (`fetchMissing`), using the uploader's stored file name. Max 10 MB a file (15 pieces, enforced by the rules); bigger files stay on the computer they were attached on. Pieces can't be changed, only deleted; removing a file or deleting the list deletes its pieces. Files on private blocks still stay on each computer.
- **Dates**: `when` on the list (shared) or on the block (private, synced by `boardsync.js`).
- **Poll**: when `poll.on`, each member taps slots; each person writes only `votes.<their emailKey>` (enforced by the rules). The owner can "Lock in" the best slot, which turns it into the due date.
- **I'm out**: adds you to `out` (only yourself, enforced by the rules), clears your poll answers, and posts an "is out" line in the chat. Your chip fades for everyone; "I'm back" undoes it.
- **Notifications**: every list write by the app sets `lastChange: { by, at, what }`. Other members' copies compare it with what they last saw. If it's someone else's newer change, they show a toast, play a chime, and show a desktop notification when GlassBoard isn't in front. New chat messages do the same. The bell in the top bar mutes everything on that computer (`localStorage gb-muted`); the bell in a chat mutes that list (`state.mutedLists`). Someone who is out gets only chat messages from that list.

## Updates

- `updater.js` checks `github.com/MO-SAM26/glassboard/releases/latest` at start and every 4 h.
- **Windows** (installed with `GlassBoard-Windows-Setup.exe`): electron-updater downloads in the background and verifies it against the checksum in `latest.yml`. The top bar shows **Restart to update**, or it installs when you quit.
- **Mac**: the top bar shows **Download x.y.z**, which downloads the new `.dmg`. Silent self-updates on macOS need a paid Apple Developer ID.
- **Forcing an update:** in Firebase console → Firestore → Data, create collection `meta`, document `app`, with field `minVersion` (string, e.g. `"1.4.0"`) and optionally `message` (string). Every running copy older than that immediately shows a full-screen "Please update" notice and stops syncing until updated. Remove the field (or lower it) to lift it.

## Admin dashboard

- Each signed-in copy checks in (`stats/{uid}`, one entry per computer) when it signs in, every 5 minutes, when its window gets focus again, and right before it quits or signs out (`closed: true`, so it stops showing as online).
- "Online now" = a computer that checked in within 6 minutes and hasn't closed. "Active today / this week" use the latest check-in. Versions and Windows/Mac are counted per computer.
- Admins are the confirmed emails in `meta/admins`. An admin can add or remove other admins in the dashboard, never themself, so the list can't end up empty. To recover if every admin loses access, edit `meta/admins` in the Firebase console.
- Admins can't read anyone's board or private lists: the dashboard only shows check-ins and public profiles.
- Accounts that never opened 1.4+ have no check-in; the complete sign-up list is in Firebase → Authentication.

## Releasing a version

1. Bump `version` in `package.json`.
2. `npm test` must pass (GitHub runs it and the security-rules tests, `tests/rules.test.js`, and won't publish a release if either fails).
3. Commit, then `git tag vX.Y.Z` and `git push origin main vX.Y.Z`.
4. GitHub Actions builds both installers and publishes the Release with `latest.yml`, which existing copies pick up automatically.
5. If old copies must not keep running (data format change), set `meta/app.minVersion`.

## Rules for new features

1. **New things on the board** = new `kind` in `boardsync.js` (`localDocs`, `applyDoc`, `removeDoc`), stored per account. Never put account data in `device.json` or in a shared location.
2. **Changing the shape of a document**: bump `DOC_VERSION`, keep reading the old shape (see `normalizeDoc`), and if old copies would misbehave, raise `meta/app.minVersion` when releasing.
3. **Changing the local file shape**: bump `schema` and migrate in `normalizeBoard` (renderer) / `storage.migrate` (main). Always write a backup before moving or replacing a board.
4. Anything other people see goes through `lists` (shared, per-item fields) and needs a `firestore.rules` change, with a case in `tests/rules.test.js`; publish the rules before releasing the app that needs them.
5. Add a case to `tests/run.js` for every new sync path.
