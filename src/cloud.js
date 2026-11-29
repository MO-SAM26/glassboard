// Picks the sync backend and exposes it as window.Cloud.
//  - Firebase, when firebase-config.js holds a real project config
//  - the localStorage stand-in, when the app is started with GB_MOCK_CLOUD=1 (tests)
//  - otherwise "not set up": the app works fully, just without sharing
import { createFirebaseCloud } from './cloud-firebase.js';
import { createMockCloud } from './cloud-mock.js';

function pick() {
  if (window.board?.mockCloud) return createMockCloud();
  const cfg = window.FIREBASE_CONFIG;
  if (cfg && cfg.apiKey && !/^PASTE/i.test(cfg.apiKey) && cfg.projectId) {
    try { return createFirebaseCloud(cfg); } catch (e) { console.warn('Firebase failed to start', e); }
  }
  return { kind: 'none', available: false, me: () => null, onUser: (cb) => { setTimeout(() => cb(null)); return () => {}; } };
}

window.Cloud = pick();
