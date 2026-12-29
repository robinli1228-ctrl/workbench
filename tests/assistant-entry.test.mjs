// The assistant's entry beside the workbench's name, and the Android app's address, which left that place for Settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = name => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');

test('the assistant is a button beside the name on phone and desktop, not a row above the lists', async () => {
  const [page, script, css] = await Promise.all(['index.html', 'assistant.js', 'styles.css'].map(read));
  const brand = page.slice(page.indexOf('<div class="brand">'), page.indexOf('<div class="sidebar-heading">'));
  assert.match(brand, /<button type="button" class="assistant-entry" id="assistant-entry" hidden>/); assert.equal(page.split('id="assistant-entry"').length, 2);
  assert.match(script, /entry\.setAttribute\('aria-label',entry\.title\)/, 'an icon alone needs its name');
  for (const state of ['is-running', 'is-asking', 'is-unread']) assert.match(css, new RegExp(`\\.${state} > \\.assistant-state`));
});

test('the address of the Android app is changed in Settings; its gear shows only where there are no settings', async () => {
  const [page, app, css] = await Promise.all(['index.html', 'app.js', 'styles.css'].map(read));
  const general = page.slice(page.indexOf('data-settings-panel="general"')); assert.match(general, /id="app-address-row" hidden/);
  assert.match(app, /typeof window\.WorkbenchApp\?\.changeAddress === 'function'/); assert.match(app, /window\.WorkbenchApp\.changeAddress\(\)/);
  assert.match(css, /html:not\(\[data-share\]\) \.brand > \.wb-app-address \{ display: none !important; \}/);
});
