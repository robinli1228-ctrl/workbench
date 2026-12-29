/**
 * Back on a phone. The Android app asks the page first (`window.workbenchBack()`): the page closes its top layer the way
 * Escape or that layer's close button would, and answers true. In order: whatever already answers Escape (an open menu or
 * tooltip, the mention list, a file sheet, a side drawer), then the top dialog (its cancel handler may keep a busy dialog
 * open; one marked `data-back-hold`, such as a running handoff, is left alone), then the page's own layers in the order
 * given (e.g. the settings page). With nothing open, at the main chat, it answers false and the app goes to the background.
 * An Escape handler that closes something must call preventDefault, or Back closes it and the next layer together.
 */
export function createBackNavigation({ doc = globalThis.document, layers = [] } = {}) {
  function topDialog() {
    // The top modal dialog (or its backdrop) is what the middle of the screen shows; then the one holding focus; then the
    // last shown one in page order.
    const view = doc.defaultView;
    const hit = view && doc.elementFromPoint?.(view.innerWidth / 2, view.innerHeight / 2)?.closest?.('dialog[open]');
    return hit || doc.activeElement?.closest?.('dialog[open]') || [...doc.querySelectorAll('dialog[open]')].filter(dialog => dialog.getClientRects().length).at(-1) || null;
  }
  function back() {
    const focused = doc.activeElement;
    const target = focused && focused !== doc.documentElement ? focused : doc.body;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true, composed: true });
    if (!target.dispatchEvent(escape)) return true;
    const dialog = topDialog();
    if (dialog) {
      if (dialog.matches('[data-back-hold]')) return true;
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      return true;
    }
    for (const layer of layers) if (layer.open()) { layer.close(); return true; }
    return false;
  }
  return { back };
}
/**
 * Back where it means the browser's history: a phone browser, and the Android app before 1.4, which does not ask the page.
 * Everything open on a phone holds a step of its own, so Back returns to the chat instead of leaving; closed another way,
 * the step is taken back. `depth` says how many layers are open: a side page, the settings, dialogs, a file sheet. The steps
 * are added as the layers open, by the user's touch: a browser may pass over one that a page adds while going back.
 */
export function createBackStep({ win = globalThis.window, depth, back, patience = 1500 }) {
  let leaving = 0;
  const held = () => Number(win.history.state?.wbLayer) || 0, state = wbLayer => ({ ...win.history.state, wbLayer });
  function sync() {
    if (leaving) return;
    const open = depth();
    for (let n = held() + 1; n <= open; n++) win.history.pushState(state(n), '');
    if (held() > open) {
      win.history.go(open - held());
      // A page in a preview has steps in the same history; going back may undo one of those, and nothing is announced here.
      leaving = setTimeout(() => { leaving = 0; win.history.replaceState(state(0), ''); sync(); }, patience);
    }
  }
  win.addEventListener('popstate', () => {
    if (leaving) { clearTimeout(leaving); leaving = 0; } else if (depth() && held() <= depth()) back();
    // A menu may have closed instead of the layer, or a busy dialog stays: it holds its step again.
    sync();
  });
  return { sync };
}
