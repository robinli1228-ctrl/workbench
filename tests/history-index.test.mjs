// wb history search reads candidates from a full-text index (its own file) instead of scanning every record, with the same
// results; --steps also searches what roles said and did during their turns (one line per step, never tool output, keys
// masked, never a run hidden by review or a private discussion), and wb history read RUN --at STEP shows a step in context.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { History } from '../src/history.mjs';
import { HistoryIndex, maskSecrets } from '../src/history-index.mjs';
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

test('--steps finds what a role said and did during its turn: no tool output, no final answer, keys masked, hidden turns left out', () => {
  const { history, index } = withSteps();
  assert.equal(index.stepsProgress(), 1);
  const stepsOf = result => result.items.filter(item => item.source === 'step');
  const found = history.search(P, { query: 'left-pad', steps: true });
  // The final answer is the run's result (found as before); the turn's own step is found as a step.
  assert.deepEqual(found.items.map(item => [item.source, item.runId, item.at, item.step]), [['step', 'r2', 1, 'tool'], ['run', 'r2', undefined, undefined]]);
  assert.match(stepsOf(found)[0].summary, /npm install left-pad@1\.2/);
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
  assert.match(read.content, /→ 2 Downgrading did not help/);
  assert.match(read.content, /  1 commandExecution: npm install left-pad@1\.2/);
  assert.match(read.content, /  4 Edit: src\/home\.mjs/);
  assert.doesNotMatch(read.content, /SECRET OUTPUT|abcDEF123456|Final answer/);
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
  db.event({ id: 'r2-7', runId: 'r2', seq: 7, type: 'message', payload: { text: 'late step' }, createdAt: at(40) });
  index.eventRow = 0; index.index.meta('event_row', 0);
  const partial = new History(db, { index: { ...index, candidates: index.candidates.bind(index), stepsProgress: () => 0.4 } }).search(P, { query: 'left-pad', steps: true });
  assert.match(partial.note, /40%/);
  assert.deepEqual(historySearchInput(['left-pad', '--steps', '--role', 'Builder']), { query: 'left-pad', steps: true, role: 'Builder' });
});
