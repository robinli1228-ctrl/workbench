// Back on a phone closes the top layer (what answers Escape, then the top dialog, then the page's own layers) and answers
// whether it did; with nothing open it answers false so the Android app goes to the background.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackNavigation, createBackStep } from '../public/back-navigation.js';

// The browser's keyboard event, as far as the handlers read it.
globalThis.KeyboardEvent ??= class extends Event { constructor(type, init = {}) { super(type, init); this.key = init.key; } };

class Node extends EventTarget {
  constructor(parent = null, tag = 'div') { super(); this.parent = parent; this.tag = tag; this.open = false; }
  // Bubbles up through the parents, as the page's events do.
  dispatchEvent(event) {
    for (let node = this; node; node = node.parent) { EventTarget.prototype.dispatchEvent.call(node, event); if (event.cancelBubble || !event.bubbles) break; }
    return !event.defaultPrevented;
  }
  closest(selector) {
    assert.equal(selector, 'dialog[open]');
    for (let node = this; node; node = node.parent) if (node.tag === 'dialog' && node.open) return node;
    return null;
  }
  close() { this.open = false; this.closed = (this.closed || 0) + 1; }
  matches(selector) { assert.equal(selector, '[data-back-hold]'); return Boolean(this.hold); }
  getClientRects() { return this.hidden ? [] : [{}]; }
}

function page() {
  const html = new Node(null, 'html'), body = new Node(html, 'body'), dialogs = [];
  const doc = { documentElement: html, body, activeElement: body, querySelectorAll: () => dialogs.filter(dialog => dialog.open) };
  const dialog = () => { const node = new Node(body, 'dialog'); node.open = true; dialogs.push(node); return node; };
  return { doc, html, body, dialog };
}

test('what answers Escape closes first, then the top dialog, then the page layers; nothing open answers false', () => {
  const { doc, html, body, dialog } = page();
  let settings = true, drawer = true;
  // A drawer that closes on Escape, as the phone layout's side drawers do.
  html.addEventListener('keydown', event => { if (event.key === 'Escape' && drawer && !doc.querySelectorAll().length) { event.preventDefault(); drawer = false; } });
  const back = createBackNavigation({ doc, layers: [{ open: () => settings, close: () => { settings = false; } }] }).back;
  const first = dialog(), second = dialog();
  const field = new Node(second, 'input'); doc.activeElement = field;
  assert.equal(back(), true); assert.equal(second.open, false, 'the dialog holding focus closes first'); assert.equal(first.open, true);
  doc.activeElement = body;
  assert.equal(back(), true); assert.equal(first.open, false);
  assert.equal(back(), true); assert.equal(drawer, false, 'then the drawer, which answered Escape');
  assert.equal(back(), true); assert.equal(settings, false, 'then the settings page');
  assert.equal(back(), false, 'the main chat: the app goes to the background');
});

test('a busy dialog may refuse to close; Back still counts as handled', () => {
  const { doc, dialog } = page();
  const busy = dialog();
  busy.addEventListener('cancel', event => event.preventDefault());
  const back = createBackNavigation({ doc }).back;
  assert.equal(back(), true);
  assert.equal(busy.open, true);
  assert.equal(busy.closed, undefined);
});

test('a layer inside a dialog that answers Escape (a file preview) closes before the dialog', () => {
  const { doc, dialog } = page();
  const run = dialog(), button = new Node(run, 'button');
  let preview = true;
  run.addEventListener('keydown', event => { if (event.key === 'Escape' && preview) { event.preventDefault(); preview = false; } });
  doc.activeElement = button;
  const back = createBackNavigation({ doc }).back;
  assert.equal(back(), true); assert.equal(preview, false); assert.equal(run.open, true);
  assert.equal(back(), true); assert.equal(run.open, false);
  assert.equal(back(), false);
});

test('a running handoff ignores Back; the dialog the middle of the screen shows is the top one', () => {
  const { doc, dialog } = page();
  const underneath = dialog(), handoff = dialog();
  handoff.hold = true;
  let cancelled = 0; handoff.addEventListener('cancel', () => cancelled++);
  const back = createBackNavigation({ doc }).back;
  assert.equal(back(), true); assert.equal(handoff.open, true); assert.equal(cancelled, 0, 'Back does not cancel the handoff');
  // A dialog created earlier but opened on top: the hit test finds it even though it is earlier in the page.
  handoff.hold = false; handoff.close();
  const top = dialog(), other = dialog();
  doc.defaultView = { innerWidth: 400, innerHeight: 800 };
  doc.elementFromPoint = () => new Node(underneath, 'p');
  assert.equal(back(), true); assert.equal(underneath.open, false); assert.equal(top.open, true); assert.equal(other.open, true);
  // Without a hit, a hidden open dialog is not taken for the top one.
  doc.elementFromPoint = () => null; other.hidden = true;
  assert.equal(back(), true); assert.equal(top.open, false); assert.equal(other.open, true);
});

// A browser's history as far as the steps use it: going back is announced later, by popstate, and a page in a frame adds
// steps of its own that are undone without a word.
function historyWindow() {
  const win = new EventTarget(), entries = [{ state: null }]; let at = 0;
  win.history = {
    get state() { return entries[at].state; },
    pushState(state) { entries.splice(at + 1); entries.push({ state }); at++; },
    replaceState(state) { entries[at] = { ...entries[at], state }; },
    go(n) { queueMicrotask(() => { const from = entries[at]; if (at + n < 0) return; at += n; if (!(from.frame && n === -1)) win.dispatchEvent(new Event('popstate')); }); },
  };
  return { win, steps: () => at, back: () => win.history.go(-1), frame: () => { entries.splice(at + 1); entries.push({ state: entries[at].state, frame: true }); at++; }, settle: (ms = 0) => new Promise(done => setTimeout(done, ms)) };
}
function layered(options) {
  const page = historyWindow(), open = [], step = createBackStep({ win: page.win, depth: () => open.length, back: () => { open.pop(); }, ...options });
  return { ...page, open, step, set: (...layers) => { open.splice(0, open.length, ...layers); step.sync(); } };
}

test('every layer open on a phone holds a step in the history, so Back closes one at a time and then leaves', async () => {
  const { open, steps, step, set, back, settle } = layered();
  step.sync(); assert.equal(steps(), 0, 'the chat alone holds none');
  set('drawer'); step.sync(); assert.equal(steps(), 1); set('drawer', 'dialog'); assert.equal(steps(), 2);
  back(); await settle(); assert.deepEqual(open, ['drawer']); assert.equal(steps(), 1);
  back(); await settle(); assert.deepEqual(open, []); assert.equal(steps(), 0, 'the next Back leaves the page');
});

test('closed without Back, the steps go too; opened again meanwhile, what is open stays open', async () => {
  const { win, open, steps, set, settle } = layered();
  set('settings', 'dialog'); set(); await settle(); assert.equal(steps(), 0);
  set('drawer'); set(); set('settings'); await settle(); assert.deepEqual(open, ['settings']); assert.equal(steps(), 1);
  // Reloaded with a layer open: the page starts at the chat and lets go of the step it finds.
  createBackStep({ win, depth: () => 0, back: () => assert.fail('nothing to close') }).sync(); await settle(); assert.equal(steps(), 0);
});

test('a dialog that refuses to close keeps its step', async () => {
  const { win, steps, back, settle } = historyWindow(), step = createBackStep({ win, depth: () => 1, back: () => {} });
  step.sync(); back(); await settle(); assert.equal(steps(), 1);
});

test('a link followed inside a preview does not break Back afterwards', async () => {
  const { win, open, set, back, frame, settle } = layered({ patience: 5 });
  set('preview'); frame(); set(); await settle(20); assert.equal(win.history.state.wbLayer, 0, 'the frame answered nothing; the page goes on from here');
  set('drawer'); back(); await settle(); assert.deepEqual(open, []);
});
