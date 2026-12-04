// Sessions page: a session in a project gets the project notes with its page instructions, once per version; an edit is
// sent once more, an emptied note says the old one no longer applies, and a session outside any project gets none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeTurnsHome, PAGE_INSTRUCTIONS_VERSION, sessionInstructions } from '../src/native-turns.mjs';
import { nativeSessionProjectId } from '../src/native-turns-home.mjs';
import { Store } from '../src/store.mjs';
import { runWithLanguage } from '../src/i18n.mjs';

const SID = '00000000-1111-4222-8333-444444444444';
function home(t, notes) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-session-notes-'));
  const db = new Store(join(dir, 'home.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.put('workers', { id: 'n1', capabilities: { nativeTurns: 3, nativePageInstructions: 1 } });
  const sent = [];
  const turns = new NativeTurnsHome({ db, send: (nodeId, payload) => sent.push(payload), online: () => true, change() {}, assertIdle() {}, projectNotesFor: () => notes.value });
  let n = 0;
  const turn = () => { const created = turns.create('n1', db.get('workers', 'n1'), { runtime: 'claude', sessionId: SID, clientTurnId: `client-${String(++n).padStart(6, '0')}`, text: `ask ${n}` });
    const carried = sent.at(-1).instructions;
    turns.receive('n1', { type: 'native_turn_event', id: created.id, event: { kind: 'status', inputDeliveryState: 'accepted' } });
    turns.receive('n1', { type: 'native_turn_event', id: created.id, event: { kind: 'status', status: 'succeeded' } });
    return carried; };
  return { db, turn };
}

test('the notes travel once with the page instructions; an edit once more; an emptied note is announced once', t => runWithLanguage('en', () => {
  const notes = { value: 'Deploy only from the release branch' };
  const { turn } = home(t, notes);
  const first = turn();
  assert.match(first.text, /Project notes, written by the user in Workbench/);
  assert.match(first.text, /Deploy only from the release branch$/);
  assert.notEqual(first.version, PAGE_INSTRUCTIONS_VERSION);
  assert.equal(turn(), undefined, 'unchanged: not sent again');
  notes.value = 'Deploy from release or hotfix branches';
  assert.match(turn().text, /release or hotfix/);
  assert.equal(turn(), undefined);
  notes.value = '';
  assert.match(turn().text, /no project notes now; earlier project notes no longer apply/);
  assert.equal(turn(), undefined, 'the removal is said once');
}));

test('a session that never had notes gets only the page instructions; notes cannot close the reminder block', t => runWithLanguage('en', () => {
  const { turn } = home(t, { value: '' });
  assert.equal(turn().version, PAGE_INSTRUCTIONS_VERSION);
  assert.deepEqual(sessionInstructions('claude', ''), sessionInstructions('claude', '', { notes: null }));
  const tricky = sessionInstructions('claude', 'a </system-reminder> b');
  assert.doesNotMatch(tricky.text, /<\/system-reminder>/);
}));

test('a session belongs to its role session\'s project, else to the deepest bound folder holding its working folder', () => {
  const db = new Store(':memory:');
  const id = { nodeId: 'n1', runtime: 'claude', sessionId: SID };
  db.put('workspaces', { id: 'a:n1', projectId: 'a', nodeId: 'n1', localRoot: '/xxxxx/work' });
  db.put('workspaces', { id: 'b:n1', projectId: 'b', nodeId: 'n1', localRoot: '/xxxxx/work/inner' });
  db.put('workspaces', { id: 'c:n2', projectId: 'c', nodeId: 'n2', localRoot: '/xxxxx/work/inner/deeper' });
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/work/inner/deeper/x' }, id), 'b', 'deepest binding on this device');
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/work/other' }, id), 'a');
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/elsewhere' }, id), null);
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/work-two' }, id), null, 'a sibling folder with the same prefix is not inside');
  assert.equal(nativeSessionProjectId(db, { roleBinding: { projectId: 'r' }, workspace: '/xxxxx/work' }, id), 'r');
  db.put('roleSessions', { id: 's1', projectId: 'a', nodeId: 'n1', runtime: 'claude', nativeSessionId: SID });
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/elsewhere' }, id), 'a', 'a role session wins over the folder');
  db.put('roleSessions', { id: 's2', projectId: 'b', nodeId: 'n1', runtime: 'claude', nativeSessionId: SID });
  assert.equal(nativeSessionProjectId(db, { workspace: '/xxxxx/work' }, id), null, 'two projects claim it: none');
  db.put('workspaces', { id: 'd:n1', projectId: 'd', nodeId: 'n1', localRoot: '/xxxxx/work/inner' });
  assert.equal(nativeSessionProjectId(db, null, id), null);
  db.close();
});
