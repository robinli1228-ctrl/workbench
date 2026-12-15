// Shipped execution configuration: Home freezes a minimal turn's configuration when it first sends the launch and ships it
// along, so a Worker that starts straight away skips a round trip over a slow link. A re-sent, deferred or slow start asks
// Home again, which replaces a snapshot no Worker used with the latest; a used one never changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { freezeExecutionConfiguration, launchConfiguration, shippedConfiguration, SHIPPED_CONFIGURATION_BYTES, SHIPPED_CONFIGURATION_MS } from '../src/execution-configuration.mjs';

function fixture() {
  const db = new Store(':memory:');
  db.put('projects', { id: 'p', name: 'Demo' });
  db.put('roles', { id: 'r', projectId: 'p', nodeId: 'w', name: 'Builder', runtime: 'claude', model: 'm', enabled: true, instructions: 'First rules.' });
  db.put('runs', { id: 'run1', projectId: 'p', nodeId: 'w', roleId: 'r', roleSessionId: 's', status: 'queued', minimalInstructions: 1, roleSnapshot: { id: 'r', name: 'Builder', runtime: 'claude' } });
  return db;
}
const edit = (db, instructions) => db.put('roles', { ...db.get('roles', 'r'), instructions });

test('a Worker uses the shipped configuration only for a prompt, undeferred first send of the same run', () => {
  const shipped = { runId: 'run1', roleInstructions: 'x' };
  const prompt = { runId: 'run1', sendAttempts: 1, deferred: false, elapsedMs: 300 };
  assert.equal(shippedConfiguration(shipped, prompt), shipped);
  assert.equal(shippedConfiguration(null, prompt), null, 'an older Home ships nothing');
  assert.equal(shippedConfiguration(shipped, { ...prompt, runId: 'run2' }), null);
  assert.equal(shippedConfiguration(shipped, { ...prompt, sendAttempts: 2 }), null, 'a re-sent launch may carry an old snapshot');
  assert.equal(shippedConfiguration(shipped, { ...prompt, sendAttempts: undefined }), null);
  assert.equal(shippedConfiguration(shipped, { ...prompt, deferred: true }), null, 'compaction or CLI recovery waited');
  assert.equal(shippedConfiguration(shipped, { ...prompt, elapsedMs: SHIPPED_CONFIGURATION_MS }), null, 'a slow start asks again');
});

test('a refresh replaces an unused snapshot with the latest, never a used one', () => {
  const db = fixture();
  const sent = freezeExecutionConfiguration(db, 'run1');
  assert.equal(sent.roleInstructions, 'First rules.');
  assert.equal(db.get('runs', 'run1').configurationState, 'prepared');
  edit(db, 'Second rules.');
  // Without a refresh (an older Worker's query) the frozen snapshot stays.
  assert.equal(freezeExecutionConfiguration(db, 'run1').roleInstructions, 'First rules.');
  // A Worker that did not use the shipped snapshot gets the latest, which is then the frozen record.
  const latest = freezeExecutionConfiguration(db, 'run1', { refresh: true });
  assert.equal(latest.roleInstructions, 'Second rules.');
  assert.deepEqual(db.get('runs', 'run1').executionConfiguration, latest);
  // Once a Worker reported it is starting with a snapshot, that snapshot is the turn's record for good.
  db.put('runs', { ...db.get('runs', 'run1'), configurationState: 'starting' });
  edit(db, 'Third rules.');
  assert.equal(freezeExecutionConfiguration(db, 'run1', { refresh: true }).roleInstructions, 'Second rules.');
  db.close();
});

test('a refresh still refuses a turn that ended or lost its binding', () => {
  const db = fixture();
  freezeExecutionConfiguration(db, 'run1');
  db.put('runs', { ...db.get('runs', 'run1'), status: 'interrupted' });
  assert.throws(() => freezeExecutionConfiguration(db, 'run1', { refresh: true }), /not available/);
  const moved = fixture();
  freezeExecutionConfiguration(moved, 'run1');
  moved.put('roles', { ...moved.get('roles', 'r'), nodeId: 'other' });
  assert.throws(() => freezeExecutionConfiguration(moved, 'run1', { refresh: true }), /binding/);
  db.close(); moved.close();
});

test('Home ships a frozen snapshot only with the first send of a minimal turn to a Worker that can use it', () => {
  const db = fixture();
  const capable = { capabilities: { minimalInstructions: 1, launchConfiguration: 1 } };
  const launch = { type: 'launch', runId: 'run1' };
  const run = () => db.get('runs', 'run1');
  assert.equal(launchConfiguration(db, { command: launch, run: run(), worker: { capabilities: { minimalInstructions: 1 } } }), null, 'an older Worker asks as before');
  assert.equal(run().executionConfiguration, undefined, 'and nothing was frozen early for it');
  assert.equal(launchConfiguration(db, { command: { ...launch, type: 'stop' }, run: run(), worker: capable }), null);
  assert.equal(launchConfiguration(db, { command: launch, run: { ...run(), minimalInstructions: 0 }, worker: capable }), null);
  assert.equal(launchConfiguration(db, { command: { ...launch, firstSentAt: '2026-12-14T00:00:00.000Z' }, run: run(), worker: capable }), null, 'a re-send ships nothing');
  const shipped = launchConfiguration(db, { command: launch, run: run(), worker: capable });
  assert.equal(shipped.roleInstructions, 'First rules.');
  assert.deepEqual(run().executionConfiguration, shipped, 'what is shipped is the frozen record');
  assert.equal(run().configurationState, 'prepared');
  db.close();
});

test('a snapshot that cannot be frozen or is too large stays home', () => {
  const db = fixture(), capable = { capabilities: { launchConfiguration: 1 } }, launch = { type: 'launch', runId: 'run1' };
  db.put('roles', { ...db.get('roles', 'r'), enabled: false });
  const errors = [];
  assert.equal(launchConfiguration(db, { command: launch, run: db.get('runs', 'run1'), worker: capable, report: e => errors.push(e.message) }), null);
  assert.match(errors[0], /binding/, 'the reason is reported; the Worker gets it again when it asks');
  db.put('roles', { ...db.get('roles', 'r'), enabled: true, instructions: 'x'.repeat(SHIPPED_CONFIGURATION_BYTES) });
  assert.equal(launchConfiguration(db, { command: launch, run: db.get('runs', 'run1'), worker: capable }), null);
  assert.equal(db.get('runs', 'run1').configurationState, 'prepared', 'frozen, so the Worker refreshes it when it asks');
  db.close();
});
