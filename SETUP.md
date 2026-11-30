# GlassBoard: setting up sharing and the Mac version

GlassBoard works on its own right away. Two things need a one-time setup:

1. **Sharing** (accounts, @-mentions, live sync, personas) needs a free **Firebase** project.
2. **The Mac version** is built by **GitHub** on Apple Silicon Macs.

---

## 1. Firebase (about 10 minutes, free)

1. Go to <https://console.firebase.google.com> and sign in with a Google account.
2. **Create a project** → name it `glassboard` → you can turn Google Analytics **off** → Create.
3. **Turn on email sign-in:** left menu **Build → Authentication → Get started → Sign-in method → Email/Password → Enable → Save**.
4. **Create the database:** **Build → Firestore Database → Create database** → pick a location near you (e.g. `nam5 (United States)`) → **Start in production mode** → Create.
5. **Add the security rules:** in Firestore, open the **Rules** tab, delete what's there, paste everything from [`firestore.rules`](firestore.rules), and click **Publish**.
6. **Get the app config:** click the gear ⚙ → **Project settings** → scroll to **Your apps** → click the **`</>`** (Web) icon → name it `GlassBoard` → **Register app** (no hosting). Firebase shows a `firebaseConfig = { apiKey: ..., authDomain: ..., ... }` block.
7. Open [`firebase-config.js`](firebase-config.js) and replace the placeholder values with those six values. These values are not secret (every Firebase web app ships them); the rules from step 5 are what protect the data.
8. Rebuild: in this folder run `npm run build` (Windows), and push to GitHub for the Mac version (below).

*Optional:* **Authentication → Templates** lets you change the sender name of the "confirm your email" message. School mail filters sometimes quarantine it; tell people to check Junk/Quarantine.

**Free tier:** Firebase's free "Spark" plan allows 50,000 reads and 20,000 writes a day, which is plenty for a lab or class.

---

## 2. Mac (Apple Silicon) version via GitHub

1. Create a free account at <https://github.com> if you don't have one, and create a **new private repository** called `glassboard` (no README).
2. Upload this folder to it. With Git installed, run these in this folder (replace `YOUR-NAME`):
   ```
   git init
   git add .
   git commit -m "GlassBoard"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/glassboard.git
   git push -u origin main
   ```
   `.gitignore` keeps `node_modules`, builds, and your `backups/` folder (your personal tasks) out of GitHub.
3. On GitHub open the **Actions** tab. The **Build GlassBoard** job starts by itself. After about 10 minutes, open the finished run and download **GlassBoard-mac-apple-silicon** (a `.dmg`) and **GlassBoard-windows** (an installer `.exe`) under *Artifacts*.
   - Private repositories get 2,000 free build minutes a month; Mac minutes count ×10, so each Mac build uses about 100 of them.

### Opening it on the Mac the first time

The app isn't registered with Apple (that needs a $99/year Apple Developer account), so macOS blocks it the first time:

1. Open the `.dmg` and drag **GlassBoard** into **Applications**.
2. Double-click it. macOS says it can't verify the app → click **Done** (or **Cancel**).
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to GlassBoard. Confirm with your password.

If macOS instead says the app "is damaged", open **Terminal** and run:
```
xattr -dr com.apple.quarantine /Applications/GlassBoard.app
```
then open it again. This only removes the "downloaded from the internet" flag.

---

## Your board on all your devices

Every account has its **own** board. When you're signed in, your board (blocks, tasks, arrows, colours, positions, timers) is saved to your account and is the same on every computer you sign in on, usually within a second. The dot on your name (top right) is green when synced, orange while sending, grey when offline (changes are kept and sent when you're back online).

- **Signed out**, GlassBoard shows a separate "this computer only" board. Signing out never leaves your tasks on screen, and another account never sees them.
- The first time an account signs in on a computer that already has blocks, GlassBoard asks once: **Move into my account** or **Keep separate**.
- **Files on your private blocks are not copied between computers.** Blocks show "On your other computer" for files that live elsewhere. Files on *shared* lists are copied to everyone (see How sharing works).
- Before anything is moved or replaced, a copy is saved in the `backups` folder of GlassBoard's data folder.

## Updates

- GlassBoard checks for a new version at start and every 4 hours.
- **Windows** (installed with `GlassBoard-Windows-Setup.exe`): the update downloads by itself; click **Restart to update** in the top bar (or it installs the next time you quit).
- **Mac**: the top bar shows **Download x.y.z**; open the downloaded `.dmg` and drag GlassBoard into Applications, replacing the old one.
- **Forcing everyone to update** (e.g. after a change that old versions can't handle): Firebase console → Firestore Database → Data → **Start collection** `meta` → document ID `app` → field `minVersion` (string), e.g. `1.4.0`; optional field `message` (string) to explain why. Every older copy immediately shows a full-screen "Please update GlassBoard" notice and stops syncing until it's updated. Delete the field to lift it.
- Copies older than 1.3.0 have no update check: people on those need to download the new version once by hand.

To publish a new version: bump `version` in `package.json`, run `npm test`, commit, then `git tag vX.Y.Z` and `git push origin main vX.Y.Z`. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Admin dashboard

Accounts listed as admins see **Admin dashboard** in their account menu (click your name, top right): how many accounts there are, who finished setup, who's active today / this week / online now, which versions and Windows/Mac computers are in use, shared lists, sign-ups per week, and a searchable list of everyone with their last-seen time and version.

- Admins are listed in Firestore under `meta/admins` → `emails`. Add or remove admins from the dashboard (an admin can't remove themself). An admin must sign in with that exact email and confirm it.
- Admins can't see anyone's board or private lists, only these usage numbers and names/personas.
- Everyone's copy reports: name, email, when it was last open, its version, and Windows/Mac. Tell your students (the setup guide does).

## How sharing works

- On first launch GlassBoard asks you to **sign in or create an account** with your email (school or personal), then sends a confirmation link. After confirming, you **pick a persona** (Cartoon, Pixel or Emoji).
- In any block's **title**, type `@` and a name or email. People who use GlassBoard are suggested; pick one (or type a full email and press Enter) to share the list. You can share with someone who hasn't signed up yet: they'll see it once they join with that email.
- Everyone on the list sees the same title and tasks, live. Ticking a task shows up for everyone, marked with who did it.
- The **owner's persona** sits on top of the list and reacts:
  - **happy** (hops, ✨): something was ticked off in the last 2 hours
  - **cool** (sunglasses, 🏆): everything is done
  - **neutral**: nothing done yet, list is fresh
  - **sad** (💧): no progress for 6–24 hours
  - **angry** (stomps, 💢): no progress for more than a day
- Only the owner can add or remove people (hover a name chip → ×) or delete the list for everyone. Others can **leave** a list by deleting its block.
- Block position, size and colour are personal to each person's board. **Timers are not shared** (they stay on your computer).
- **Files on a shared list are shared** (1.5.1): drop a PDF, photo or other file on a shared list and everyone on it gets a copy, downloaded once to their computer. Files up to 10 MB are shared; bigger ones stay on your computer and say "Only you". Anyone on the list can remove a file, which removes it for everyone. Files are stored in the same Firebase database (free plan: about 1 GB in total).
- Everyone who signs up can find each other by name or email in the @ suggestions.

### Planning together (1.5)

- **Chat**: a shared list has a chat button in its header (with a red count of unread messages). The chat opens next to the block. Messages show who wrote them, so nobody types their name. Hover a message to **+ Task** (copy it into the list), or to **Edit** / **Delete** your own.
- **Dates**: hover a block and click **Add date**. Choose a **due date** (with quick picks like Tomorrow or Friday, and an optional time), a **date range**, or **pick days**. The chip turns orange when the date is close and red when it's overdue. On a shared list everyone sees the same date.
- **"When are you free?" poll**: when picking a range or days on a shared list, tick **Ask everyone when they're free**, with whole days or morning/afternoon/evening. Everyone taps the times that work for them. The best slot gets a ★, and the owner can **Lock in** that slot as the date.
- **I'm out**: hover a shared list and click **I'm out** if you can't take part. Your chip fades for everyone and the chat says so. Click **I'm back** to undo it.
- **Notifications**: when someone else changes a list you're on (ticks or adds a task, sets a date, answers the poll, says they're out, sends a message), you get a chime. If GlassBoard isn't in front, you also get a desktop notification. Mute everything with the **bell** in the top bar, or one list with the bell in its chat.

To use these on a Firebase project you set up yourself, publish the latest `firestore.rules` first.

---

## Later: a phone app

All of GlassBoard's screens are web code (HTML/CSS/JavaScript), and Firebase has iPhone and Android support, so a mobile app can reuse the same accounts and shared lists, for example by wrapping the board with Capacitor and adding a touch-friendly layout.

---

## Developer notes

- `npm start` runs the app from source; `npm run build` makes `dist/GlassBoard-win32-x64/GlassBoard.exe`.
- `npm run dist:mac` / `npm run dist:win` make installers (the Mac one must run on a Mac).
- `src/` holds the Firebase and persona code; `npm run bundle` turns it into `vendor/*.bundle.js`.
- Personas: [DiceBear](https://www.dicebear.com) styles *Avataaars* (Pablo Stanley, free for personal & commercial use), *Pixel Art* (CC0) and *Fun Emoji* (Davis Uche, CC BY 4.0).
