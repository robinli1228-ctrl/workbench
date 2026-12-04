// The daily memory organizing also keeps the project notes: it sees what roles already get (platform prompt, role
// instructions) so the notes do not repeat it, a person's edit meanwhile wins, too long is dropped, the switch turns it
// off, and the last automatic change can be undone until a person edits the notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { PlatformMemory } from '../src/platform-memory.mjs';

const P = 'p1';
function setup(project = {}) {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', description: 'Deploy from release.', ...project });
  db.put('settings', { id: 'main', platformPrompt: 'Reply in Chinese.' });
  db.put('roles', { id: 'r1', projectId: P, name: 'Dev', runtime: 'claude', nodeId: 'n', enabled: true, instructions: 'Write tests first.' });
  db.put('roomMessages', { id: 'm1', projectId: P, sender: 'human', text: 'From now on the API returns JSON only', taskIds: [], createdAt: '2026-12-04T01:00:00.000Z' });
  const memory = new PlatformMemory(db, { clock: () => new Date('2026-12-04T03:00:00.000Z') });
  const batch = memory.batch(P), prompt = memory.prompt(batch, [], null);
  return { db, memory, batch, input: JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1)) };
}

test('with the switch on the organizer sees what roles already get; the new notes replace the old and can be undone', () => {
  const { db, memory, batch, input } = setup();
  assert.equal(input.notesAuto, true);
  assert.equal(input.platformPrompt, 'Reply in Chinese.');
  assert.deepEqual(input.roles, [{ name: 'Dev', instructions: 'Write tests first.' }]);
  const result = memory.accept(batch, { add: [], update: [], supersede: [], notes: 'Deploy from release.\nThe API returns JSON only.' });
  assert.equal(result.notesUpdated, true);
  const project = db.get('projects', P);
  assert.equal(project.description, 'Deploy from release.\nThe API returns JSON only.');
  assert.equal(project.notesAutoAt, '2026-12-04T03:00:00.000Z');
  assert.deepEqual(db.get('projectNotesRevisions', P).items.map(item => item.text), ['Deploy from release.']);
  assert.equal(memory.undoNotes(P).description, 'Deploy from release.');
  assert.equal(db.get('projects', P).notesAutoAt, null);
  assert.throws(() => memory.undoNotes(P), /cannot be undone|无法撤销/, 'one step only');
});

test('a person\'s edit wins: during organizing it drops the answer, afterwards it ends the undo', () => {
  const first = setup();
  first.db.updateProject(P, { name: 'demo', description: 'Edited by hand' });
  assert.equal(first.memory.accept(first.batch, { notes: 'Model text' })?.notesUpdated ?? false, false);
  assert.equal(first.db.get('projects', P).description, 'Edited by hand');
  const second = setup();
  second.memory.accept(second.batch, { notes: 'Model text' });
  second.db.updateProject(P, { name: 'demo', description: 'Model text, then edited' });
  assert.equal(second.db.get('projects', P).notesAutoAt, null);
  assert.throws(() => second.memory.undoNotes(P), /cannot be undone|无法撤销/);
  // A save that leaves the notes as they are (a rename) keeps the undo.
  const third = setup();
  third.memory.accept(third.batch, { notes: 'Model text' });
  third.db.updateProject(P, { name: 'renamed', description: 'Model text' });
  assert.equal(third.memory.undoNotes(P).description, 'Deploy from release.');
});

test('too long, empty, unchanged or a switched-off project leaves the notes alone', () => {
  for (const notes of ['x'.repeat(4001), '   ', 'Deploy from release.', null, 42]) {
    const { db, memory, batch } = setup();
    assert.equal(memory.accept(batch, { notes })?.notesUpdated ?? false, false, String(notes).slice(0, 20));
    assert.equal(db.get('projects', P).description, 'Deploy from release.');
  }
  const off = setup({ autoNotes: false });
  assert.equal(off.input.notesAuto, false);
  assert.equal(off.input.platformPrompt, null);
  assert.equal(off.input.roles, null);
  assert.equal(off.memory.accept(off.batch, { notes: 'Model text' })?.notesUpdated ?? false, false);
  // Turning the switch on or off is saved with the project; other saves keep it.
  off.db.updateProject(P, { name: 'demo', description: 'Deploy from release.', autoNotes: true });
  assert.equal(off.db.get('projects', P).autoNotes, true);
  off.db.updateProject(P, { name: 'demo', description: 'Deploy from release.' });
  assert.equal(off.db.get('projects', P).autoNotes, true);
});

test('undo goes back step by step while each restored text was the organizer\'s; an answer dropping most lines is refused', () => {
  const { db, memory, batch } = setup({ description: 'Rule one.\nRule two.\nRule three.' });
  memory.accept(batch, { notes: 'Rule one.\nRule two.\nRule three.\nRule four.' });
  db.put('roomMessages', { id: 'm2', projectId: P, sender: 'human', text: 'And rule five', taskIds: [], createdAt: '2026-12-04T02:00:00.000Z' });
  const next = memory.batch(P); memory.prompt(next, [], null);
  memory.accept(next, { notes: 'Rule one.\nRule two.\nRule three.\nRule four.\nRule five.' });
  assert.equal(memory.undoNotes(P).description, 'Rule one.\nRule two.\nRule three.\nRule four.');
  assert.ok(db.get('projects', P).notesAutoAt, 'the restored text was written by the organizer: undo stays');
  assert.equal(memory.undoNotes(P).description, 'Rule one.\nRule two.\nRule three.');
  assert.throws(() => memory.undoNotes(P), /cannot be undone|无法撤销/);
  // A rewrite that keeps less than half of the lines is not taken.
  db.put('roomMessages', { id: 'm3', projectId: P, sender: 'human', text: 'Simplify', taskIds: [], createdAt: '2026-12-04T02:30:00.000Z' });
  const third = memory.batch(P); memory.prompt(third, [], null);
  assert.equal(memory.accept(third, { notes: 'Everything is fine.' }).notesUpdated ?? false, false);
  assert.equal(db.get('projects', P).description, 'Rule one.\nRule two.\nRule three.');
});

test('notes already over the limit are left to the person; disabled roles are not shown; the switch and a rename keep the notes', () => {
  const long = setup({ description: 'x'.repeat(4100) });
  assert.equal(long.input.notesAuto, false);
  const { db, input } = setup();
  db.put('roles', { id: 'r2', projectId: P, name: 'Off', runtime: 'claude', nodeId: 'n', enabled: false, instructions: 'Hidden.' });
  assert.deepEqual(input.roles.map(role => role.name), ['Dev']);
  db.updateProject(P, { autoNotes: false });
  assert.equal(db.get('projects', P).autoNotes, false);
  assert.equal(db.get('projects', P).description, 'Deploy from release.');
  db.updateProject(P, { name: 'renamed' });
  assert.equal(db.get('projects', P).description, 'Deploy from release.', 'a save without the notes keeps them');
});
