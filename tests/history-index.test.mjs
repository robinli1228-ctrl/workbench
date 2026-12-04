// wb history search reads candidates from a full-text index (its own file) instead of scanning every record, with the same
// results; --steps also searches what roles said and did during their turns (one line per step, never tool output, keys
// masked, never a run hidden by review or a private discussion), and wb history read RUN --at STEP shows a step in context.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { History } from '../src/history.mjs';
import { HistoryIndex, maskSecrets } from '../src/history-index.mjs';
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextIndex } from '../src/text-index.mjs';
import { historySearchInput } from '../src/wb-tools.mjs';

const P = 'p1';
function env() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', supervisorRoleId: 'sup' });
  db.put('groupConversations', { id: 'c2', projectId: P, title: 'Other' });
  for (const [id, name] of [['sup', 'Supervisor'], ['b', 'Builder']]) db.put('roles', { id, projectId: P, name });
  const at = n => `2026-12-02T10:${String(n).padStart(2, '0')}:00.000Z`;
  db.put('roomMessages', { id: 'm1', projectId: P, sender: 'human', text: '請修復會話頁分頁讀取', taskIds: [], createdAt: at(1) });
  db.put('roomMessages', { id: 'm2', projectId: P, sender: 'agent', senderName: 'Builder', roleId: 'b', runId: 'r1', text: 'Fixed the paging in src/native-sessions.mjs', taskIds: [], createdAt: at(2) });
  db.put('roomMessages', { id: 'm3', projectId: P, conversationId: 'c2', sender: 'human', text: '分页读取 in another chat', taskIds: [], createdAt: at(3) });
  db.put('runs', { id: 'r1', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'succeeded', result: 'Paging fixed; npm TEST passes', createdAt: at(1), updatedAt: at(4) });
  db.put('coordinationRequests', { id: 'q1', projectId: P, conversationId: P, targetRoleId: 'b', summary: 'Review the 分页 change', status: 'succeeded', createdAt: at(5), updatedAt: at(5) });
  return { db, at };
}
const ids = result => result.items.map(item => `${item.source}:${item.id}`);
const drain = index => { while (index.step()); index.step(); };

test('the text index folds scripts, matches short words and case, and stays within one chat', () => {
  const index = new TextIndex();
  index.put('a', { scope: 's', kind: 'message', at: '1', text: '修復會話頁分頁讀取' });
  index.put('b', { scope: 's', kind: 'step', at: '2', run: 'r', text: 'Edit: src/HOME.mjs "quoted"' });
  index.put('c', { scope: 't', kind: 'message', at: '3', text: '分页读取' });
  const refs = (query, options = {}) => index.search({ query, scope: 's', ...options }).hits.map(hit => hit.ref).join(',');
  assert.equal(refs('分页读取'), 'a');
  assert.equal(refs('分頁'), 'a');
  assert.equal(refs('修'), 'a');
  assert.equal(refs('home.mjs'), 'b');
  assert.equal(refs('"quoted"'), 'b');
  assert.equal(refs('home', { kinds: ['message'] }), '');
  index.put('a', { scope: 's', kind: 'message', at: '1', text: 'changed' });
  assert.equal(refs('分页'), '');
  index.removeRun('r');
  assert.equal(refs('home'), '');
  assert.equal(index.search({ query: 'x', scope: 's', limit: 1 }).full, false);
});

test('keys are masked in indexed steps; paths and words are kept', () => {
  const masked = maskSecrets('curl -H "Authorization: Bearer abcDEF123456" https://x/api; export API_KEY=zz9yy8xx7; tk_' + 'a'.repeat(29) + ' sk-proj-abcdef123456 ghp_abcdefghij1234 a1B2c3D4e5F6g7H8i9J0k1L2m3 src/native-sessions.mjs /srv/agent-projects/workbench/src/home.mjs');
  assert.doesNotMatch(masked, /abcDEF123456|zz9yy8xx7|tk_a|sk-proj|ghp_|a1B2c3D4e5F6/);
  assert.match(masked, /src\/native-sessions\.mjs/);
  assert.match(masked, /\/srv\/agent-projects\/workbench\/src\/home\.mjs/);
});

test('search through the index gives the same results as the full scan, and follows later writes', () => {
  const { db, at } = env();
  const plain = new History(db), index = new HistoryIndex({ store: db, schedule: () => null }), indexed = new History(db, { index });
  drain(index);
  assert.equal(index.ready(), true);
  for (const [query, options] of [['分页读取', {}], ['分頁', {}], ['npm test', {}], ['paging', { role: 'Builder' }], ['paging', { file: 'src/native-sessions.mjs' }], ['change', {}], ['nothing-like-this', {}]]) {
    assert.deepEqual(ids(indexed.search(P, { query, ...options })), ids(plain.search(P, { query, ...options })), query);
  }
  assert.deepEqual(ids(indexed.search(P, { query: '分页读取' })), ['message:m1']);
  // A result written later, an edited message and a removed record are followed after the next pass.
  db.put('runs', { ...db.get('runs', 'r1'), result: 'Rewrote the cursor logic', updatedAt: at(9) });
  db.put('roomMessages', { ...db.get('roomMessages', 'm1'), text: 'Please look at the cursor' });
  db.put('roomMessages', { id: 'm4', projectId: P, sender: 'human', text: 'cursor again', taskIds: [], createdAt: at(10) });
  drain(index);
  assert.deepEqual(ids(indexed.search(P, { query: 'cursor' })), ids(plain.search(P, { query: 'cursor' })));
  assert.deepEqual(ids(indexed.search(P, { query: '分页读取' })), []);
  db.remove('roomMessages', 'm4'); drain(index);
  assert.deepEqual(ids(indexed.search(P, { query: 'cursor again' })), []);
  // Before the first build finished, search scans as before.
  const { db: fresh } = env(), cold = new HistoryIndex({ store: fresh, schedule: () => null });
  assert.equal(cold.ready(), false);
  assert.deepEqual(ids(new History(fresh, { index: cold }).search(P, { query: '分页读取' })), ['message:m1']);
});

function withSteps() {
  const e = env(), { db, at } = e;
  db.put('runs', { id: 'r2', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', createdAt: at(20) });
  const events = [
    { seq: 1, type: 'tool', payload: { item: { type: 'commandExecution', command: 'npm install left-pad@1.2', aggregatedOutput: 'SECRET OUTPUT TEXT' } } },
    { seq: 2, type: 'message', payload: { text: 'Downgrading did not help; going back to 1.3' } },
    { seq: 3, type: 'tool', payload: { item: { type: 'tool_result', output: 'SECRET OUTPUT TEXT' } } },
    { seq: 4, type: 'tool', payload: { item: { name: 'Edit', input: { file_path: 'src/home.mjs' } } } },
    { seq: 5, type: 'tool', payload: { item: { type: 'commandExecution', command: 'curl -H "Authorization: Bearer abcDEF123456" https://x' } } },
    { seq: 6, type: 'message', payload: { phase: 'final_answer', text: 'Final answer about left-pad' } }
  ];
  for (const event of events) db.event({ id: `r2-${event.seq}`, runId: 'r2', createdAt: at(20 + event.seq), ...event });
  // Hidden turns: a private discussion, and one in another chat.
  db.put('runs', { id: 'r3', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', discussionDeliveryId: 'd1', createdAt: at(30) });
  db.event({ id: 'r3-1', runId: 'r3', seq: 1, type: 'message', payload: { text: 'private left-pad opinion' }, createdAt: at(31) });
  db.put('runs', { id: 'r4', projectId: P, conversationId: 'c2', roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', createdAt: at(32) });
  db.event({ id: 'r4-1', runId: 'r4', seq: 1, type: 'message', payload: { text: 'left-pad in chat two' }, createdAt: at(33) });
  const index = new HistoryIndex({ store: db, schedule: () => null });
  drain(index);
  return { ...e, index, history: new History(db, { index }) };
}

test('--steps finds what a role said and did during its turn: no tool output, no final answer, keys masked, hidden turns left out', t => {
  // Store.event uses the local wall clock for run.updatedAt. Pin it for this fixed-date ordering fixture.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-02T10:20:00Z') });
  const { history, index } = withSteps();
  assert.equal(index.stepsProgress(), 1);
  const stepsOf = result => result.items.filter(item => item.source === 'step');
  const found = history.search(P, { query: 'left-pad', steps: true });
  // The final answer is the run's result (found as before); the turn's own step is found as a step.
  assert.deepEqual(found.items.map(item => [item.source, item.runId, item.at, item.step]), [['step', 'r2', 1, 'tool'], ['run', 'r2', undefined, undefined]]);
  assert.match(stepsOf(found)[0].line, /npm install left-pad@1\.2/);
  assert.equal(stepsOf(found)[0].author, 'Builder');
  assert.deepEqual(stepsOf(history.search(P, { query: 'going back', steps: true })).map(item => item.at), [2]);
  assert.deepEqual(history.search(P, { query: 'SECRET OUTPUT', steps: true }).items, []);
  assert.deepEqual(stepsOf(history.search(P, { query: 'Final answer', steps: true })), []);
  assert.deepEqual(history.search(P, { query: 'abcDEF123456', steps: true }).items, []);
  assert.deepEqual(stepsOf(history.search(P, { query: 'home.mjs', steps: true, role: 'Builder' })).map(item => item.at), [4]);
  assert.deepEqual(stepsOf(history.search(P, { query: 'home.mjs', steps: true, role: 'Supervisor' })), []);
  // Without --steps nothing changes (only the result), and a search with few hits says --steps exists.
  const plain = history.search(P, { query: 'left-pad' });
  assert.deepEqual(ids(plain), ['run:r2']);
  assert.match(plain.hint, /--steps/);
  assert.equal(found.hint, undefined);
  assert.throws(() => history.search(P, { query: '', steps: true }), /--steps/);
});

test('a turn hidden by review isolation shows no steps; read --at shows the steps around one, the target marked', () => {
  const { db, history } = withSteps();
  const read = history.read(P, { kind: 'auto', id: 'r2', at: 2 });
  assert.equal(read.kind, 'steps');
  assert.match(read.lines, /→ 2 Downgrading did not help/);
  assert.match(read.lines, /  1 commandExecution: npm install left-pad@1\.2/);
  assert.match(read.lines, /  4 Edit: src\/home\.mjs/);
  assert.doesNotMatch(read.lines, /SECRET OUTPUT|abcDEF123456|Final answer/);
  assert.throws(() => history.read(P, { kind: 'auto', id: 'r3', at: 1 }), /cannot be read|看不到/);
  assert.throws(() => history.read(P, { kind: 'auto', id: 'r4', at: 1 }), /cannot be read|看不到/);
  assert.throws(() => history.read(P, { kind: 'auto', id: 'r2', at: 0 }), /--at/);
  // The reader's own view decides: a lens that marks the run as review-redacted hides its steps.
  const lens = new Proxy(db, { get(target, prop) {
    if (prop === 'get') return (kind, id) => { const value = target.get(kind, id); return kind === 'runs' && id === 'r2' ? { ...value, result: null, reviewRedacted: true } : value; };
    const value = Reflect.get(target, prop, target); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const isolated = new History(lens, { index: history.index });
  assert.deepEqual(isolated.search(P, { query: 'left-pad', steps: true }).items, []);
  assert.throws(() => isolated.read(P, { kind: 'auto', id: 'r2', at: 2 }), /cannot be read|看不到/);
});

test('steps page with a cursor; a partly built index says so; the CLI takes --steps and read --at', () => {
  const { db, history, index, at } = withSteps();
  const first = history.search(P, { query: 'r', steps: true, limit: 1 });
  assert.ok(first.nextCursor);
  const second = history.search(P, { query: 'r', steps: true, limit: 1, cursor: first.nextCursor });
  assert.notDeepEqual(ids(second), ids(first));
  const partial = new History(db, { index: { candidates: index.candidates.bind(index), available: () => true, stepsProgress: () => 0.4 } }).search(P, { query: 'left-pad', steps: true });
  assert.match(partial.note, /40%/);
  assert.deepEqual(historySearchInput(['left-pad', '--steps', '--role', 'Builder']), { query: 'left-pad', steps: true, role: 'Builder' });
});

test('a damaged index file is set aside and rebuilt; a broken index never breaks search', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-hidx-'));
  try {
    const path = join(dir, 'history-index.sqlite');
    await writeFile(path, 'this is not a database');
    const { db } = env(), index = new HistoryIndex({ store: db, path, schedule: () => null, log: { error() {} } });
    drain(index);
    assert.equal(index.available(), true);
    assert.ok((await readdir(dir)).some(name => name.startsWith('history-index.sqlite.damaged-')));
    const history = new History(db, { index });
    assert.deepEqual(ids(history.search(P, { query: '分页读取' })), ['message:m1']);
    index.index.close();
    // The index stops working while Home runs: search scans, and writes still succeed.
    assert.deepEqual(ids(history.search(P, { query: '分页读取' })), ['message:m1']);
    db.put('roomMessages', { id: 'm9', projectId: P, sender: 'human', text: 'still writable', taskIds: [], createdAt: new Date().toISOString() });
    assert.deepEqual(ids(new History(db, { index }).search(P, { query: 'still writable' })), ['message:m9']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('steps written after a project deletion are indexed; a malformed event is skipped; repeated reports of one call are one step', () => {
  const { db, at } = env();
  db.put('projects', { id: 'p2', name: 'gone' });
  db.put('runs', { id: 'rx', projectId: 'p2', roleId: 'b', status: 'running', createdAt: at(1) });
  db.put('runs', { id: 'r5', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', createdAt: at(1) });
  const index = new HistoryIndex({ store: db, schedule: () => null, log: { error() {} } });
  for (let i = 1; i <= 5; i++) db.event({ id: `rx-${i}`, runId: 'rx', seq: i, type: 'message', payload: { text: `old ${i}` }, createdAt: at(2) });
  drain(index);
  db.put('runs', { ...db.get('runs', 'rx'), status: 'succeeded', nodeId: 'w1' });
  db.deleteProject('p2');
  // Row numbers of the deleted events are reused by the next ones; ids are not.
  db.event({ id: 'r5-1', runId: 'r5', seq: 1, type: 'tool', payload: null, createdAt: at(3) });
  db.event({ id: 'r5-2', runId: 'r5', seq: 2, type: 'tool', payload: { item: { type: 'fileChange', changes: [null, { path: 'a.mjs' }] } }, createdAt: at(3) });
  for (let i = 3; i <= 6; i++) db.event({ id: `r5-${i}`, runId: 'r5', seq: i, type: 'tool', payload: { item: { id: 'call-1', type: 'commandExecution', command: 'npm test --workspace api' } }, createdAt: at(4) });
  db.event({ id: 'r5-7', runId: 'r5', seq: 7, type: 'tool', payload: { item: { type: 'fileChange', changes: ['one', 'two', 'three', 'four', 'five'].map(name => ({ path: `src/very/long/directory/name/for/testing/${name}-component-file.mjs` })) } }, createdAt: at(5) });
  drain(index);
  const history = new History(db, { index });
  const steps = query => history.search(P, { query, steps: true }).items.filter(item => item.source === 'step');
  assert.equal(steps('npm test').length, 1, 'one call, one step');
  assert.deepEqual(steps('a.mjs').map(item => item.at), [2]);
  assert.deepEqual(steps('five-component-file').map(item => item.at), [7], 'every file of a multi-file change');
  const read = history.read(P, { kind: 'auto', id: 'r5', at: 6 });
  assert.equal((read.lines.match(/npm test/g) || []).length, 1);
  assert.equal(index.stepsProgress(), 1);
});

test('a record not indexed yet and a very long one are still found; a final answer is not repeated as a step', () => {
  const { db, at } = env();
  const index = new HistoryIndex({ store: db, schedule: () => null, log: { error() {} } });
  drain(index);
  const history = new History(db, { index });
  db.put('roomMessages', { id: 'fresh', projectId: P, sender: 'human', text: 'written just now', taskIds: [], createdAt: at(30) });
  assert.deepEqual(ids(history.search(P, { query: 'written just now' })), ['message:fresh'], 'before the next indexing pass');
  db.put('runs', { id: 'long', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'succeeded', result: `${'x'.repeat(60000)} needle-at-the-end`, createdAt: at(31), updatedAt: at(31) });
  db.put('runs', { id: 'r6', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', createdAt: at(32) });
  db.event({ id: 'r6-1', runId: 'r6', seq: 1, type: 'message', payload: { text: 'The final summary of the change' }, createdAt: at(33) });
  db.put('runs', { ...db.get('runs', 'r6'), status: 'succeeded', result: 'The final summary of the change', updatedAt: at(34) });
  drain(index);
  assert.deepEqual(ids(history.search(P, { query: 'needle-at-the-end' })), ['run:long']);
  assert.deepEqual(history.search(P, { query: 'final summary', steps: true }).items.map(item => item.source), ['run']);
});

test('steps are found among many matches with role and time filters; a reader under review gets none; masking keeps ids', () => {
  const { db, at } = env();
  db.put('runs', { id: 'sup1', projectId: P, conversationId: P, roleId: 'sup', roleSnapshot: { name: 'Supervisor' }, status: 'running', createdAt: at(1) });
  db.event({ id: 'sup1-1', runId: 'sup1', seq: 1, type: 'tool', payload: { item: { type: 'commandExecution', command: 'grep common-word README.md' } }, createdAt: '2026-12-01T00:00:00.000Z' });
  db.put('runs', { id: 'many', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'running', createdAt: at(2) });
  for (let i = 1; i <= 650; i++) db.event({ id: `many-${i}`, runId: 'many', seq: i, type: 'message', payload: { text: `common-word note ${i}` }, createdAt: at(3) });
  const index = new HistoryIndex({ store: db, schedule: () => null });
  drain(index);
  const history = new History(db, { index });
  assert.deepEqual(history.search(P, { query: 'common-word', steps: true, role: 'Supervisor' }).items.map(item => item.id), ['sup1-1']);
  assert.deepEqual(history.search(P, { query: 'common-word', steps: true, until: '2026-12-01T12:00:00.000Z' }).items.map(item => item.id), ['sup1-1']);
  const guarded = new Proxy(db, { get(target, prop) { if (prop === 'reviewGuarded') return true; const value = Reflect.get(target, prop, target); return typeof value === 'function' ? value.bind(target) : value; } });
  const isolated = new History(guarded, { index }).search(P, { query: 'common-word', steps: true });
  assert.deepEqual(isolated.items, []);
  assert.match(isolated.note, /independent review|独立审查/);
  assert.throws(() => new History(guarded, { index }).read(P, { kind: 'auto', id: 'sup1', at: 1 }), /cannot be read|看不到/);
  assert.equal(maskSecrets('wb history read 11111111-2222-3333-4444-555555555555 at 0123456789abcdef0123456789abcdef01234567 on fix-timer-occurrence-without-message-20261128'),
    'wb history read 11111111-2222-3333-4444-555555555555 at 0123456789abcdef0123456789abcdef01234567 on fix-timer-occurrence-without-message-20261128');
  const masked = maskSecrets('psql postgres://admin:Sup3rS3cret@db/x; mysql -uroot -pPassW0rd; sshpass -p hunter2 ssh h; {"password": "x1y2"}; eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N; wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY; /srv/Work2Bench/src/Home.mjs');
  assert.doesNotMatch(masked, /Sup3rS3cret|PassW0rd|hunter2|x1y2|eyJhbGci|wJalrXUtnFEMI/);
  assert.match(masked, /\/srv\/Work2Bench\/src\/Home\.mjs/);
  assert.deepEqual(history.search(P, { query: 'paging\u0000' }).items.map(item => item.id), new History(db).search(P, { query: 'paging' }).items.map(item => item.id));
});
