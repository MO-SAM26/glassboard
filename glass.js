// Windows 11 draws the acrylic (frosted glass) backdrop only while a window is the active one; as soon as
// you click another window it swaps it for a flat grey. GlassBoard usually sits beside other windows,
// so when it loses focus we tell Windows to keep drawing its frame as active (WM_NCACTIVATE = TRUE).
// This only changes how the backdrop is drawn: focus, keyboard input and the 'blur' event are unchanged.
// Needs the koffi library (calls user32.dll); if it's missing, the app simply behaves as before.

const WM_NCACTIVATE = 0x0086;

function keepGlassWhenInactive(win) {
  if (process.platform !== 'win32') return false;   // macOS: vibrancy with visualEffectState 'active' already stays
  let send;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const SendMessageW = user32.func('intptr __stdcall SendMessageW(void *hwnd, uint32 msg, uintptr wParam, intptr lParam)');
    const hwnd = koffi.decode(win.getNativeWindowHandle(), 'void *');
    send = () => SendMessageW(hwnd, WM_NCACTIVATE, 1, 0);
  } catch (e) {
    console.warn('glass: cannot keep the backdrop when inactive', e && e.message);
    return false;
  }
  // after Windows' own deactivate message has been handled, so ours wins
  win.on('blur', () => setImmediate(() => { if (!win.isDestroyed()) try { send(); } catch {} }));
  return true;
}

module.exports = { keepGlassWhenInactive };
