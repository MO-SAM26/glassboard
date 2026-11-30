'use strict';
// Update notices in the app.
//  - "Update" button in the top bar when GitHub has a newer release (from updater.js in the main process).
//    Windows installs it with one click ("Restart to update"); on Mac the click downloads the new .dmg.
//  - Required updates: if the Firestore doc meta/app has { minVersion: "x.y.z" } and this copy is older,
//    a full-screen notice blocks the board (and syncing) until the user updates. You can add a
//    { message: "..." } field to say why. Set both in the Firebase console, no new build needed.
(() => {
  const btn = document.getElementById('btn-update');
  const isMac = window.board.platform === 'darwin';
  let current = '0.0.0';
  let upd = null;          // latest state from the main process
  let minVersion = null;
  let gate = null;

  const cmp = (a, b) => {
    const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
    return 0;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function label() {
    if (!upd) return null;
    if (upd.status === 'ready') return 'Restart to update';
    if (upd.status === 'downloading') return `Updating… ${upd.progress || 0}%`;
    if (upd.status === 'available') return isMac ? `Download ${upd.latest}` : `Update to ${upd.latest}`;
    return null;
  }

  function render() {
    const l = label();
    btn.hidden = !l;
    if (l) {
      btn.textContent = l;
      btn.className = upd.status === 'downloading' ? 'busy' : '';
      btn.title = upd.status === 'ready' ? `GlassBoard ${upd.latest} is ready. Click to restart and finish updating.`
        : upd.status === 'available' ? `GlassBoard ${upd.latest} is available (you have ${current}).` : 'Downloading the update in the background';
    }
    renderGate();
  }

  btn.addEventListener('click', () => {
    if (!upd) return;
    if (upd.status === 'available' && isMac) window.gbToast?.('Downloading… Open the .dmg and drag GlassBoard into Applications (replace the old one).');
    if (upd.status === 'ready' || upd.status === 'available') window.board.installUpdate();
  });

  // ---------- required update ----------
  function renderGate() {
    const required = minVersion && cmp(current, minVersion) < 0;
    document.body.classList.toggle('update-required', !!required);
    if (!required) { if (gate) { gate.remove(); gate = null; window.BoardSync?.resume?.(); } return; }
    if (!gate) {
      gate = document.createElement('div');
      gate.className = 'gb-dialog-backdrop gate';
      document.body.appendChild(gate);
      window.BoardSync?.suspend?.();
    }
    const ready = upd?.status === 'ready';
    const busy = upd?.status === 'downloading';
    gate.innerHTML = `<div class="gb-dialog" role="alertdialog" aria-modal="true">
      <div class="as-logo"></div>
      <h3>Please update GlassBoard</h3>
      <p>${esc(minConfig.message || 'This version is too old to keep your board in sync. The update takes about a minute and keeps all your blocks.')}</p>
      <p class="muted">You have ${esc(current)}. Needed: ${esc(minVersion)} or newer.</p>
      <button class="ios-primary" data-a="go" ${busy ? 'disabled' : ''}>${ready ? 'Restart to update' : busy ? `Downloading… ${upd.progress || 0}%` : isMac ? 'Download the update' : 'Update now'}</button>
      ${isMac ? '<p class="muted small">Open the downloaded file and drag GlassBoard into Applications, replacing the old one.</p>' : ''}
    </div>`;
    gate.querySelector('[data-a=go]').onclick = () => window.board.installUpdate();
  }

  let minConfig = {};
  async function init() {
    current = await window.board.version();
    window.board.onUpdate((s) => { upd = s; render(); });
    upd = await window.board.getUpdate();
    render();
    window.Cloud?.watchAppConfig?.((cfg) => {
      minConfig = cfg || {};
      minVersion = typeof minConfig.minVersion === 'string' ? minConfig.minVersion : null;
      if (minVersion && cmp(current, minVersion) < 0 && (!upd || upd.status === 'idle' || upd.status === 'current')) window.board.checkUpdate();
      render();
    });
  }
  window.GBUpdate = { get current() { return current; }, check: () => window.board.checkUpdate() };
  init();
})();
