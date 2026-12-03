/**
 * Back on a phone. The Android app asks the page first (`window.workbenchBack()`): the page closes its top layer the way
 * Escape or that layer's close button would, and answers true. In order: whatever already answers Escape (an open menu or
 * tooltip, the mention list, a file sheet, a side drawer), then the top dialog (its cancel handler may keep a busy dialog
 * open), then the page's own layers in the order given (e.g. the settings page). With nothing open, at the main chat, it
 * answers false and the app goes to the background.
 */
export function createBackNavigation({ doc = globalThis.document, layers = [] } = {}) {
  function topDialog() {
    // Focus stays inside the top modal dialog; otherwise the last one opened is last in the page.
    return doc.activeElement?.closest?.('dialog[open]') || [...doc.querySelectorAll('dialog[open]')].at(-1) || null;
  }
  function back() {
    const focused = doc.activeElement;
    const target = focused && focused !== doc.documentElement ? focused : doc.body;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true, composed: true });
    if (!target.dispatchEvent(escape)) return true;
    const dialog = topDialog();
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      return true;
    }
    for (const layer of layers) if (layer.open()) { layer.close(); return true; }
    return false;
  }
  return { back };
}
