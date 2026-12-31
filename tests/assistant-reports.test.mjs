// What the assistant tells the user by itself: which events are worth a message, how they become one, and how an answer by
// number, quote or letter finds the question it belongs to.
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { PlatformAssistant } from '../src/platform-assistant.mjs';
import { ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID, matterLines, originOf, timedLine } from '../src/assistant-matters.mjs';
import { AssistantReports, mark, parseChoices, wechatText } from '../src/assistant-reports.mjs';
import { RoleSteering } from '../src/role-steering.mjs';
import { ScheduledJobs } from '../src/scheduled-jobs.mjs';
import { PushNotifications } from '../src/push-notifications.mjs';
import { assistantCallInput } from '../src/wb-cli.mjs';

const START = new Date(2026, 11, 25, 10, 0, 0).getTime();
afterEach(() => mock.timers.reset());
async function env({ bound = true } = {}) {
  mock.timers.reset(); mock.timers.enable({ apis: ['Date'], now: START });
  const db = new Store(':memory:'), e = { db, sent: [], notified: [], answered: [], passed: [], watching: new Set(), deliver: true };
  Object.defineProperty(e, 'clock', { get: () => Date.now(), set: at => { mock.timers.setTime(at); checked(); } });
  const checked = () => db.put('workers', { ...db.get('workers', 'debian'), runtimes: [{ ...runtime, checkedAt: new Date().toISOString() }] });
  new NativeTurnsHome({ db });
  const runtime = { type: 'claude', checkedAt: new Date().toISOString(), installed: true, available: true, supported: true, authReady: true, efforts: ['low'], models: [{ id: 'big' }] };
  db.put('workers', { id: 'debian', name: 'Debian', workspaceRoot: '/work', capacity: 9, runtimes: [runtime], capabilities: { projectSetup: 1, projectSpace: 1, runtimeDiscovery: true, platformAssistant: 1, minimalInstructions: 1, managedResume: 1, permissionScopes: { claude: ['device'] } } });
  db.put('settings', { id: 'main', ownerName: 'Robin' });
  for (const [id, name] of [['p1', 'TMS'], ['p2', 'Video']]) {
    db.put('projects', { id, name, supervisorRoleId: `boss-${id}`, folderName: id, createdAt: new Date(START).toISOString() });
    db.put('roles', { id: `boss-${id}`, projectId: id, name: 'Manager', systemSupervisor: true, nodeId: 'debian', runtime: 'claude', model: 'big', enabled: true, configured: true });
    db.bindWorkspace(id, 'debian', { localRoot: `/work/${id}` });
  }
  const rooms = new Rooms(db), online = () => true;
  await new PlatformAssistant({ db, online, change() {}, sessions: {}, tasks: () => [], projects: { prepare: async (projectId, nodeId) => db.bindWorkspace(projectId, nodeId, { localRoot: '/work/assistant' }) } }).configure({ nodeId: 'debian', runtime: 'claude', model: 'big' });
  const iso = () => new Date().toISOString();
  Object.assign(e, { rooms, iso, bound,
    channel: { view: () => ({ bound: e.bound }), send: async (text, { ref }) => { if (!e.deliver) return { delivered: false, reason: 'ret=1' }; e.sent.push({ text, ref }); return { delivered: true }; } } });
  e.reports = new AssistantReports({ db, rooms, channel: e.channel, online: id => e.offline !== id, log: { error(...text) { throw new Error(text.join(' ')); } },
    watched: place => e.watching.has(place.conversationId || place.sessionId), notify: item => e.notified.push(item), sessionTitle: () => 'Fix the login', sessionQuestions: () => e.sessionQuestions || [],
    answers: { run: (id, input) => { e.answered.push([id, input.answers]); db.put('approvals', { ...db.get('approvals', id), status: 'responding', answers: input.answers }); }, approval: (id, decision) => { e.answered.push([id, decision]); db.put('approvals', { ...db.get('approvals', id), status: 'responding' }); }, session: (nodeId, id, input) => e.answered.push([id, input.answers]) },
    sendToSession: async (place, input) => e.passed.push([place.sessionId, input.text]), rules: () => e.rules || '', stopItem: async matter => ({ stopped: [matter.id] }) });
  e.reports.tick();
  /** Time goes on, the scan runs, and what it sends arrives. */
  e.pass = async (seconds = 30) => { e.clock += seconds * 1000; e.reports.tick(); await e.reports.sending; };
  let count = 0;
  e.ask = (projectId, text, extra = {}) => { return rooms.post(projectId, { clientMessageId: `m${++count}`, text, ...extra }); };
  /** The turn a message started ends with a reply. */
  e.reply = (message, text, { status = 'succeeded', runId = `run${++count}` } = {}) => {
    const task = db.get('tasks', message.taskIds[0]), role = db.get('roles', task.roleId);
    const run = db.put('runs', { id: runId, taskId: task.id, projectId: message.projectId, conversationId: message.projectId, roleId: role.id, roleSnapshot: role, nodeId: 'debian', sourceMessageId: message.id, status, result: text, error: status === 'failed' ? text : null, createdAt: message.createdAt, finishedAt: iso() });
    db.put('tasks', { ...task, status: status === 'succeeded' ? 'done' : 'failed', currentRunId: run.id });
    rooms.complete(run); return run;
  };
  /** The assistant's own turn, started by the platform or the user, ends with a reply. */
  e.assistantReplies = (text, options) => { const task = db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID); return e.reply(db.get('roomMessages', task.sourceMessageId), text, options); };
  e.card = (id, projectId, questions, extra = {}) => { db.put('runs', { id: `run-${id}`, projectId, conversationId: projectId, roleId: `boss-${projectId}`, roleSnapshot: { name: 'Manager' }, nodeId: 'debian', status: 'waiting_user', createdAt: iso() }); return db.put('approvals', { id, runId: `run-${id}`, status: 'pending', ...(questions ? { kind: 'question', questions } : { method: 'item/commandExecution/requestApproval' }), ...extra }); };
  e.say = (text, { ref = null, id = `w${++count}`, quote = null, media = [] } = {}) => e.reports.receive({ id, at: iso(), text, ref, quote, media });
  e.matters = status => db.list('assistantMatters').filter(m => !status || m.status === status);
  return e;
}
const keep = { id: 'keep', question: 'How long are photos kept?', options: [{ label: '30 days', description: 'saves space' }, { label: 'Forever' }] };

test('answers by letter are read as such; anything more is for the assistant', () => {
  const read = text => parseChoices(text)?.map(({ number, letters }) => `${number ?? ''}${letters}`).join(' ') ?? null;
  for (const [text, expected] of [['a', 'A'], ['\u9009B', 'B'], ['4A', '4A'], ['4 A', '4A'], ['4. b', '4B'], ['\u2463A', '4A'], ['4\uff1aA\u3002', '4A'], ['4 A B', '4AB'], ['4AB', '4AB'], ['4A 5B', '4A 5B'], ['4A\uff0c5C', '4A 5C'],
    ['', null], ['bad', null], ['4 add', null], ['4AAC', '4AAC'], ['A, and always so from now on', null], ['A\uff0c\u4ee5\u540e\u90fd\u8fd9\u6837', null], ['3 days', null], ['3 \u5929\u540e\u63d0\u9192\u6211', null], ['A B 5', null], ['4', null], ['what is workbench doing', null], ['4A B5C', null]]) assert.equal(read(text), expected, text);
});

test('WeChat gets plain text', () => {
  assert.equal(wechatText('## Result\n**Done**, see [the page](https://example.com/a) and `a_b.mjs`.\n\n\n\n- one\n| a | b |\n|---|:--|\n| 1 | 2 |\n```js\nlet a = **b**;\n```\n[here](/tmp/x)'),
    'Result\nDone, see the page https://example.com/a and a_b.mjs.\n\n\u00b7 one\na \uff5c b\n1 \uff5c 2\nlet a = **b**;\nhere');
});

test('a question goes out at once in a fixed form, and a letter answers it', async () => {
  const e = await env();
  e.card('q1', 'p1', [keep]);
  await e.pass(3); assert.equal(e.sent.length, 0, 'questions of the same moment are waited for');
  e.card('q2', 'p2');
  await e.pass(9);
  assert.equal(e.sent.length, 1);
  assert.match(e.sent[0].text, /^\u2460 TMS Manager .*How long are photos kept\?\nA 30 days\uff08saves space\uff09\nB Forever\n\n\u2461 Video Manager/);
  assert.equal(e.db.get('roomMessages', e.sent[0].ref).projectId, ASSISTANT_PROJECT_ID, 'the page shows the same message');
  await e.say('B'); await e.reports.sending;
  assert.match(e.sent.at(-1).text, /1B/, 'two are open: it asks which one');
  await e.say('1B');
  assert.deepEqual(e.answered, [['q1', { keep: ['Forever'] }]]);
  await e.say('A', { ref: e.sent[0].ref });
  assert.deepEqual(e.answered[1], ['q2', 'accept'], 'the quoted message has one question left');
  const before = e.sent.length;
  await e.say('1A'); await e.reports.sending;
  assert.equal(e.answered.length, 2);
  assert.match(e.sent[before].text, /Forever/, 'an answered one says what was chosen');
  assert.equal(e.db.chatTasks().filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 0, 'no turn was needed');
  assert.deepEqual(e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).filter(m => m.sender === 'human').map(m => [m.text, m.senderName, m.via]), [['B', 'Robin', 'wechat'], ['1B', 'Robin', 'wechat'], ['A', 'Robin', 'wechat'], ['1A', 'Robin', 'wechat']]);
});

test('a card answered on the page is not asked, nor one in a chat the user has open', async () => {
  const e = await env();
  e.card('q1', 'p1', [keep]); e.reports.tick();
  e.db.put('approvals', { ...e.db.get('approvals', 'q1'), status: 'responding', answers: { keep: ['Forever'] } });
  await e.pass(30); assert.equal(e.sent.length, 0);
  e.watching.add('p2'); e.card('q2', 'p2', [keep]);
  await e.pass(30); assert.equal(e.sent.length, 0);
  e.watching.clear(); await e.pass(30);
  assert.equal(e.sent.length, 1, 'it is asked once the user looks away without answering');
  // A bare letter only answers what the assistant said last.
  e.rooms.assistantNotice({ id: 'later', text: 'Shall I do A or B?' });
  await e.say('A'); assert.equal(e.answered.length, 0);
  assert.equal(e.db.chatTasks().filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 1, 'the assistant reads it instead');
  // A file that arrives in WeChat meanwhile is nothing it said.
  const other = await env(); other.card('q1', 'p1', [keep]); await other.pass(3); await other.pass(9); other.rooms.assistantNotice({ id: 'sent-1', about: 'file', text: 'Sent to WeChat: a.mp4' }); other.reports.say('b.mp4 did not get through', 'file'); await other.reports.sending;
  assert.match(other.sent.at(-1).text, /b\.mp4/); await other.say('B'); assert.deepEqual(other.answered, [['q1', { keep: ['Forever'] }]]);
});

test('several questions on one card, a session question, and a password', async () => {
  const e = await env();
  e.card('q1', 'p1', [keep, { id: 'size', question: 'Size?', options: [{ label: 'S' }, { label: 'L' }] }]);
  e.sessionQuestions = [{ id: 'turn1', nodeId: 'debian', runtime: 'claude', sessionId: 's1', question: { id: 'x', questions: [{ id: 'k', question: 'Merge?', options: [{ label: 'Yes' }, { label: 'No' }] }] } }];
  e.card('q3', 'p2', [{ id: 'pw', question: 'Password?', secret: true }]);
  await e.pass(9);await e.pass(9);
  assert.match(e.sent[0].text, /1AA[\s\S]*1\) How long[\s\S]*2\) Size\?/); assert.match(e.sent[0].text, /Fix the login/);
  await e.say('1A 2A'); await e.reports.sending;
  assert.match(e.sent.at(-1).text, /2/);
  await e.say('1AB'); await e.say('3A'); await e.say('2A'); await e.reports.sending;
  const by = Object.fromEntries(e.answered.map(([id, given]) => [id, given]));
  assert.deepEqual(by.q1, { keep: ['30 days'], size: ['L'] });
  assert.ok(!by.q3, 'a password is never taken here');
});

test('finished work: long work is told, short work waits for the next message or the evening, and nothing twice', async () => {
  const e = await env();
  const short = e.ask('p2', 'rename the clip'); await e.pass(60); e.reply(short, 'Renamed.'); await e.pass(30);
  assert.deepEqual([e.matters('held').length, e.sent.length], [1, 0]);
  const long = e.ask('p1', 'speed up the report'); await e.pass(1500); e.reply(long, 'The report now takes 2 seconds.');
  await e.pass(5); assert.equal(e.matters('open').length, 1, 'roles may still pass it on');
  await e.pass(30); await e.pass(10);
  const trigger = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).find(m => m.kind === 'assistant_report');
  assert.match(trigger.text, /\u2460 Video[\s\S]*rename the clip[\s\S]*\u2461 TMS[\s\S]*speed up the report[\s\S]*2 seconds/);
  assert.equal(trigger.visibility, 'internal');
  assert.equal(e.sent.length, 0);
  e.assistantReplies('\u2460 Video: renamed.\n\u2461 TMS: the report takes 2 seconds now.'); await e.pass(3);
  assert.deepEqual(e.sent.map(m => m.text), ['\u2460 Video: renamed.\n\u2461 TMS: the report takes 2 seconds now.']);
  await e.pass(3600); assert.equal(e.sent.length, 1);
  // In the evening what is left goes out as one message, also what ended a moment before; an evening with nothing stays silent.
  const other = e.ask('p2', 'cut the intro'); e.clock = new Date(2026, 11, 25, 20, 59, 58).getTime(); e.reply(other, 'Cut.'); e.reports.tick();
  e.db.put('assistantReports', { id: 'tell', value: { ...e.reports.tell(), minutes: 0 } });
  e.clock = new Date(2026, 11, 25, 21, 0, 5).getTime(); await e.pass(1); assert.equal(e.matters('reporting').length, 0); await e.pass(20);
  assert.equal(e.matters('reporting').length, 1); e.assistantReplies('\u2462 Video: cut.'); await e.pass(3);
  e.clock = new Date(2026, 11, 26, 21, 0, 5).getTime(); await e.pass(1);
  assert.deepEqual([e.sent.length, e.matters('reporting').length], [2, 0]);
});

test('one matter is over when nothing it caused runs, waits or is queued; a stopped, seen or continued one is not told', async () => {
  const e = await env();
  const work = e.ask('p1', 'build it'); await e.pass(900); const run = e.reply(work, 'Handed to dev.');
  const child = e.db.put('tasks', { id: 'child', projectId: 'p1', conversationId: 'p1', origin: 'chat', roleId: 'boss-p1', status: 'in_progress', requestId: 'call' });
  e.db.put('coordinationRequests', { id: 'call', projectId: 'p1', conversationId: 'p1', sourceRunId: run.id, status: 'running', taskId: 'child' });
  assert.equal(originOf(e.db, child).id, work.id, 'a call goes back to the instruction it was made for');
  await e.pass(600); assert.equal(e.matters('open').length, 1);
  e.db.put('tasks', { ...child, status: 'done' }); e.db.put('coordinationRequests', { ...e.db.get('coordinationRequests', 'call'), status: 'succeeded' });
  await e.pass(30); assert.equal(e.matters('due').length, 1);
  const stopped = e.ask('p2', 'one'); await e.pass(900); e.reply(stopped, '', { status: 'interrupted' }); await e.pass(30); assert.equal(e.matters('stopped').length, 1);
  const seen = e.ask('p2', 'two'); await e.pass(900); e.watching.add('p2'); e.reply(seen, 'ok'); await e.pass(30); assert.equal(e.matters('seen').length, 1); e.watching.clear();
  const failed = e.ask('p2', 'three'); await e.pass(5); const broken = e.reply(failed, 'quota', { status: 'failed' });
  e.db.put('scheduledJobs', { id: 'later', projectId: 'p2', enabled: true, autoContinue: { runId: broken.id } });
  await e.pass(60); assert.equal(e.matters('open').length, 1, 'it carries on by itself after the quota is back');
  e.db.remove('scheduledJobs', 'later'); await e.pass(30);
  assert.ok(e.matters().some(m => m.title === 'three' && ['due', 'reporting'].includes(m.status)), 'a failure nobody carries on is told whatever it took');
});

test('writing in the chat takes what had ended there off the list; guests and timers start no matter', async () => {
  const e = await env();
  const work = e.ask('p1', 'short one'); await e.pass(30); e.reply(work, 'done'); await e.pass(30); assert.equal(e.matters('held').length, 1);
  await e.pass(30); e.ask('p1', 'thanks, now the next'); await e.pass(3); assert.equal(e.matters('held').length, 0);
  const guest = e.ask('p2', 'from a guest', { guestName: 'Eve' }); await e.pass(1200); e.reply(guest, 'done'); await e.pass(60);
  const timed = e.ask('p2', 'daily check', { scheduledJobId: 'job' }); await e.pass(1200); e.reply(timed, 'done'); await e.pass(60);
  assert.equal(e.matters().filter(m => m.place.projectId === 'p2').length, 0);
});

test('CLI sessions: a long page turn is told, the assistant\'s own session never', async () => {
  const e = await env(), turn = { id: 't1', nodeId: 'debian', runtime: 'claude', sessionId: 's1', prompt: 'migrate the disk', text: 'Moved 3 TB.', status: 'succeeded', createdAt: e.iso() };
  e.clock += 3600000; e.reports.sessionTurn({ ...turn, endedAt: e.iso() });
  e.db.put('roleSessions', { id: 'own', projectId: ASSISTANT_PROJECT_ID, nativeSessionId: 's9' });
  e.reports.sessionTurn({ ...turn, id: 't2', sessionId: 's9', endedAt: e.iso() });
  await e.pass(1); await e.pass(10);
  assert.deepEqual(e.matters('reporting').map(m => [m.where, m.minutes]), [['Fix the login', 60]]);
});

test('when the assistant cannot write, the news goes out in the fixed form', async () => {
  const e = await env();
  e.offline = 'debian'; e.db.put('workers', { ...e.db.get('workers', 'debian') });
  const work = e.ask('p1', 'build it'); await e.pass(900); e.reply(work, '**Built** and tested.'); await e.pass(30); await e.pass(10);
  assert.match(e.sent[0].text, /^\u2460 TMS.*15.*Built and tested\./);
  e.offline = null;
  const next = e.ask('p1', 'ship it'); await e.pass(900); e.reply(next, 'Shipped.'); await e.pass(30); await e.pass(10);
  e.assistantReplies('no quota', { status: 'failed' }); await e.pass(3);
  assert.match(e.sent.at(-1).text, /\u2461 TMS.*Shipped\./, 'a report that failed is replaced, not lost');
  assert.equal(e.sent.length, 2);
});

test('what WeChat refuses goes to the phone, and again to WeChat when the user writes', async () => {
  const e = await env(); e.deliver = false;
  e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(10);
  assert.deepEqual([e.sent.length, e.notified.length, e.notified[0].kind], [0, 1, 'answer']);
  await e.pass(60); assert.equal(e.notified.length, 1, 'once');
  e.deliver = true; await e.say('how is it going'); await e.reports.sending;
  assert.equal(e.sent.length, 1); assert.match(e.sent[0].text, /How long are photos kept/);
  await e.pass(60); assert.equal(e.sent.length, 1);
});

test('replies to what was asked in WeChat go there; those asked on the page stay on the page', async () => {
  const e = await env();
  await e.say('what is TMS doing', { id: 'same' }); await e.say('what is TMS doing', { id: 'same' });
  assert.equal(e.db.chatTasks(['ready']).filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 1, 'a message delivered twice counts once');
  e.assistantReplies('It is **testing**.'); await e.pass(3);
  assert.deepEqual(e.sent.map(m => m.text), ['It is testing.']);
  e.ask(ASSISTANT_PROJECT_ID, 'and Video?'); e.assistantReplies('Idle.'); await e.pass(3);
  assert.equal(e.sent.length, 1);
  await e.say('', { media: [] }); await e.reports.sending; assert.equal(e.sent.length, 2, 'a sticker is answered, not ignored');
});

test('a picture and the words after it become one message', async () => {
  const e = await env(); e.reports.saveMedia = async () => { e.db.put('attachments', { id: 'img', projectId: ASSISTANT_PROJECT_ID, name: 'image.jpg', mime: 'image/jpeg', size: 1 }); return ['img']; };
  e.rooms.attachments = { resolve: (projectId, ids) => ids.map(id => e.db.get('attachments', id)) };
  await e.say('', { media: [{ type: 2 }] }); await e.say('what is wrong here');
  const heard = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).filter(m => m.sender === 'human');
  assert.deepEqual(heard.map(m => [m.text, m.attachments.length]), [['what is wrong here', 1]]);
});

test('what the assistant itself asks reaches WeChat, and the next words answer it', async () => {
  const e = await env(); await e.say('tidy up the photos');
  const asked = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1), task = e.db.get('tasks', asked.taskIds[0]);
  e.db.put('runs', { id: 'own', taskId: task.id, projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, roleId: ASSISTANT_ROLE_ID, roleSnapshot: { name: 'Assistant' }, nodeId: 'debian', sourceMessageId: asked.id, status: 'waiting_user', createdAt: e.iso() });
  e.db.put('approvals', { id: 'o1', runId: 'own', status: 'pending', kind: 'question', questions: [keep] });
  e.watching.add(ASSISTANT_PROJECT_ID); await e.pass(1); await e.pass(9);
  assert.match(e.sent[0].text, /^\u2460 How long are photos kept\?\nA 30 days/);
  assert.equal(e.db.get('roomMessages', e.sent[0].ref).visibility, 'internal', 'the page shows its card, not a second copy');
  await e.say('sixty days, but keep the family ones'); assert.deepEqual(e.answered, [['o1', { keep: ['sixty days, but keep the family ones'] }]]);
  assert.equal(e.db.chatTasks(['ready']).filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 1, 'no message waits behind the turn');
});

test('a quote is recognised by its words when its number is unknown', async () => {
  const e = await env(); e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); e.card('q2', 'p2', [{ ...keep, question: 'Merge it now?' }]); await e.pass(1); await e.pass(9);
  await e.say('A', { quote: { id: '1', text: `${e.sent[0].text.replaceAll('\n', ' ').slice(0, 50)}\u2026` } });
  await e.say('B', { quote: { id: null, text: 'Merge it now?' } });
  assert.deepEqual(e.answered.map(([id]) => id), ['q1', 'q2']);
});

test('the assistant passes on the user\'s words by number, only when the user spoke, and never for a permission', async () => {
  const e = await env();
  const work = e.ask('p1', 'recolour it'); await e.pass(900); e.reply(work, 'Recoloured.'); e.card('q1', 'p2', [keep]); e.card('q2', 'p2');
  await e.pass(30); await e.pass(10); const report = e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID);
  await assert.rejects(e.reports.relay({ id: 'r0', sourceMessageId: report.sourceMessageId }, { item: '1', text: 'go on' }));
  e.assistantReplies('\u2462 TMS: recoloured.'); await e.pass(3);
  await e.say('3 a bit lighter, and keep the photos 60 days'); const heard = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1), run = { id: 'r1', sourceMessageId: heard.id };
  const lines = matterLines(e.db); assert.match(lines, /1\. Video: How long[\s\S]*3\. TMS: recolour it/);
  assert.equal((await e.reports.relay(run, { item: 1, text: '60 days' })).as, 'answer'); assert.deepEqual(e.answered, [['q1', { keep: ['60 days'] }]]);
  await assert.rejects(e.reports.relay(run, { item: 2, text: 'A' })); await assert.rejects(e.reports.relay(run, { item: 9, text: 'x' }), /9/);
  const sent = await e.reports.relay(run, { item: '3', text: 'a bit lighter' }); await e.reports.relay(run, { item: '3', text: 'a bit lighter' });
  assert.deepEqual([sent.to, sent.as], ['TMS', 'message']);
  const passed = e.db.listProject('roomMessages', 'p1').filter(m => m.relay);
  assert.deepEqual(passed.map(m => [m.text, m.senderName, m.relay, m.taskIds.length]), [['a bit lighter', 'Robin', 'user', 1]], 'once, in the user\'s name');
  e.assistantReplies('Passed on.'); await e.pass(1); e.reply(passed[0], 'Lighter now.'); await e.pass(30); await e.pass(10);
  assert.ok(e.matters().some(m => m.title === 'a bit lighter' && m.status === 'reporting'), 'work given this way is told however short it was');
  assert.deepEqual(assistantCallInput(['--item', '3', '--text', 'ok']), { item: '3', text: 'ok' });
  for (const bad of [[], ['--item', '3'], ['--role', 'dev', '--text', 'x'], ['--item', '3', '--text', 'a', '--file', 'b']]) assert.throws(() => assistantCallInput(bad));
});

test('a letter never answers what had not reached the phone when it was written', async () => {
  const e = await env(); e.card('perm', 'p1'); e.deliver = false; await e.pass(1); await e.pass(9);
  // Refused by WeChat: it arrives with the next message, which cannot be its answer.
  e.deliver = true; await e.say('A'); assert.deepEqual([e.answered.length, e.sent.length], [0, 1]);
  assert.equal(e.db.chatTasks().filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 1, 'the assistant reads it');
  await e.say('1A'); assert.deepEqual(e.answered, [['perm', 'accept']]);
  const other = await env(); other.card('perm', 'p1'); await other.pass(1); await other.pass(9);
  await other.reports.receive({ id: 'early', at: new Date(other.clock - 60000).toISOString(), text: 'A', media: [] }); assert.equal(other.answered.length, 0, 'written before it was told');
  await other.say('A', { quote: { id: '5', text: 'something nobody here said' } }); assert.equal(other.answered.length, 0, 'an unknown quote');
});

test('questions WeChat refused come again one by one, so a quote names one of them', async () => {
  const e = await env(); e.deliver = false; e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); e.card('q2', 'p2'); await e.pass(1); await e.pass(9);
  e.rooms.assistantNotice({ id: 'news', text: 'News' }); e.db.put('assistantReports', { ...e.db.get('assistantReports', 'state'), outbox: [...e.db.get('assistantReports', 'state').outbox, { id: 'news', kind: 'reply', failed: true, at: e.iso() }] });
  e.deliver = true; await e.say('hello'); assert.deepEqual(e.sent.map(m => [m.text.slice(0, 1), m.ref !== null]), [['N', true], ['\u2460', true], ['\u2461', true]]);
  await e.say('A', { ref: e.sent[1].ref }); assert.deepEqual(e.answered, [['q1', { keep: ['30 days'] }]]);
});

test('pictures wait for their words through a restart, more than one message holds become several, and a letter does not lose them', async () => {
  const e = await env(); let count = 0; e.rooms.attachments = { resolve: (projectId, ids) => { assert.ok(ids.length <= 6); return ids.map(id => ({ id, name: 'image.jpg' })); } };
  e.reports.saveMedia = async items => items.map(() => `img${++count}`); const heard = () => e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).filter(m => m.sender === 'human').map(m => [m.text, m.attachments.length]);
  for (let i = 0; i < 8; i++) await e.say('', { media: [{ type: 2 }] });
  await e.say('look at these'); assert.deepEqual(heard(), [['', 6], ['look at these', 2]]);
  await e.say('', { id: 'one', media: [{ type: 2 }] }); await e.say('', { id: 'one', media: [{ type: 2 }] });
  const after = new AssistantReports({ ...e.reports }); after.tick(); assert.equal(heard().length, 2); e.clock += 11000; after.tick(); assert.deepEqual(heard()[2], ['', 1], 'handed over by the next process, once');
  e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); await e.say('', { media: [{ type: 2 }] }); await e.say('A');
  assert.equal(e.answered.length, 1); assert.deepEqual(heard().slice(3).map(m => m[1]), [0, 1]);
});

test('while the assistant waits for an answer, words about another item are not that answer', async () => {
  const e = await env(); await e.say('tidy up'); const asked = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1);
  e.db.put('runs', { id: 'own', taskId: asked.taskIds[0], projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, roleId: ASSISTANT_ROLE_ID, roleSnapshot: { name: 'Assistant' }, nodeId: 'debian', sourceMessageId: asked.id, status: 'waiting_user', createdAt: e.iso() });
  e.reports.saveTell({ answers: true }); e.card('q2', 'p2', [keep]); await e.pass(1); await e.pass(9);
  e.reports.saveTell({ answers: false }); e.db.put('approvals', { id: 'o1', runId: 'own', status: 'pending', kind: 'question', questions: [{ id: 'sure', question: 'Delete 300 duplicates?', options: [{ label: 'Yes' }] }] });
  await e.pass(1); await e.pass(9); assert.match(e.sent[1].text, /Delete 300/, 'its own question goes to WeChat whatever is left out');
  await e.say('sixty days please', { ref: e.sent[0].ref }); await e.say('1 sixty days please'); assert.equal(e.answered.length, 0);
  await e.say('only the exact copies'); assert.deepEqual(e.answered, [['o1', { sure: ['only the exact copies'] }]]);
});

test('turns the platform started go back to the instruction; what goes back to none stays with the phone', async () => {
  const e = await env(), work = e.ask('p1', 'migrate'), run = e.reply(work, 'handed on');
  e.db.put('coordinationRequests', { id: 'call', projectId: 'p1', sourceRunId: run.id, status: 'cancelled' }); e.db.put('resultReceipts', { id: 'rr:1', projectId: 'p1', requestId: 'call' });
  const wake = (id, source) => originOf(e.db, { sourceMessageId: e.rooms.postSystemTask('p1', { id, roleId: 'boss-p1', text: 'go on', source }).id })?.id;
  assert.deepEqual([wake('w1', { kind: 'task_return', runId: run.id }), wake('w2', { kind: 'call_outcome', receiptId: 'rr:1' }), wake('w3', { kind: 'call_outcome', receiptId: 'rr:none' })], [work.id, work.id, undefined]);
  assert.equal(originOf(e.db, { taskStart: { anchorMessageId: `${work.id}:tasks:4` } }).id, work.id);
  const timed = e.reply(e.ask('p2', 'daily', { scheduledJobId: 'job' }), 'broken', { status: 'failed' }), asked = e.reply(e.ask('p2', 'cut'), 'cut');
  assert.deepEqual([timed, asked].map(run => e.reports.covers({ kind: 'reply', projectId: 'p2', run })), [false, true]);
  // Continued after the quota came back: the timer is gone, its firing is on record.
  const stopped = e.ask('p2', 'long'), quota = e.reply(stopped, 'quota', { status: 'failed' });
  e.db.put('scheduledOccurrences', { id: 'o', projectId: 'p2', jobId: 'gone', messageId: 'again', autoContinue: { runId: quota.id } });
  assert.equal(originOf(e.db, { sourceMessageId: e.rooms.post('p2', { clientMessageId: 'again', text: 'go on', scheduledJobId: 'gone', targetRoleId: 'boss-p2' }).id }).id, stopped.id);
});

test('one role of several failed, a queue that does not move, a full evening: nothing is lost or held back', async () => {
  const e = await env(); e.db.put('roles', { ...e.db.get('roles', 'boss-p1'), id: 'ops', name: 'ops', systemSupervisor: false }); e.db.put('roles', { ...e.db.get('roles', 'boss-p1'), id: 'dev', name: 'dev', systemSupervisor: false });
  const both = e.ask('p1', '@dev build it @ops update the server'), end = (role, text, status) => { const task = both.taskIds.map(id => e.db.get('tasks', id)).find(t => t.roleId === role); return e.reply({ ...both, taskIds: [task.id] }, text, { status }); };
  end('ops', 'disk is full', 'failed'); await e.pass(60); end('dev', 'built', 'succeeded'); await e.pass(30); await e.pass(10);
  const trigger = () => e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID); assert.match(trigger().prompt, /disk is full[\s\S]*dev: .*built/);
  // The report cannot start: after ten minutes it goes out in the fixed form.
  await e.pass(300); assert.equal(e.sent.length, 0); await e.pass(400); assert.match(e.sent[0].text, /disk is full/); assert.equal(trigger(), undefined);
  const part = e.ask('p2', 'two things'); await e.pass(900); const run = e.reply(part, 'first half done');
  e.db.put('coordinationRequests', { id: 'stuck', projectId: 'p2', sourceRunId: run.id, status: 'queued', createdAt: e.iso() }); await e.pass(60); assert.equal(e.matters('open').length, 1); await e.pass(600); await e.pass(10);
  assert.match(trigger().prompt, /first half done/); e.assistantReplies('', {}); await e.pass(3); assert.match(e.sent[1].text, /first half done/, 'a report without words is replaced');
  for (let i = 0; i < 25; i++) e.reports.sessionTurn({ id: `t${i}`, nodeId: 'debian', runtime: 'claude', sessionId: `s${i}`, prompt: `small ${i}`, text: 'ok', status: 'succeeded', createdAt: e.iso(), endedAt: e.iso() });
  await e.pass(1); assert.equal(e.matters('held').length, 25);
  e.reports.sessionTurn({ id: 'urgent', nodeId: 'debian', runtime: 'claude', sessionId: 'x', prompt: 'urgent', text: '', error: 'broken', status: 'failed', createdAt: e.iso(), endedAt: e.iso() });
  await e.pass(1); await e.pass(10); assert.match(trigger().prompt, /urgent/, 'what is due goes before what may wait'); assert.equal(e.matters('held').length, 14); e.assistantReplies('one'); await e.pass(3);
  for (let i = 25; i < 40; i++) e.reports.sessionTurn({ id: `t${i}`, nodeId: 'debian', runtime: 'claude', sessionId: `s${i}`, prompt: `small ${i}`, text: 'ok', status: 'succeeded', createdAt: e.iso(), endedAt: e.iso() });
  await e.pass(1); e.clock = new Date(2026, 11, 25, 21, 0, 5).getTime(); const left = []; for (let i = 0; i < 4; i++) { await e.pass(1); left.push(e.matters('held').length); if (trigger()) e.assistantReplies('more'); await e.pass(3); }
  assert.deepEqual(left, [9, 0, 0, 0], 'the summary goes on until all of it is told');
});

test('a number stays usable after a follow-up, the same words are given once, and a lost write is made good', async () => {
  const e = await env(), work = e.ask('p1', 'recolour'); await e.pass(900); const run = e.reply(work, 'done'); await e.pass(30); await e.pass(10); e.assistantReplies('told'); await e.pass(3);
  e.db.put('tasks', { id: 'more', projectId: 'p1', conversationId: 'p1', origin: 'chat', roleId: 'boss-p1', status: 'ready', sourceMessageId: work.id, createdAt: e.iso() }); e.reply({ ...work, taskIds: ['more'] }, 'and one more'); await e.pass(3);
  assert.equal(e.matters('open').length, 1); assert.match(matterLines(e.db), /1\. TMS: recolour/);
  e.card('q1', 'p2', [keep]); await e.pass(1); await e.pass(9); await e.say('1 lighter, and B for the photos'); const turn = { id: 'r1', sourceMessageId: e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1).id }, number = e.matters('waiting')[0].number;
  assert.equal((await e.reports.relay(turn, { item: 1, text: 'lighter' })).as, 'message');
  for (let i = 0; i < 2; i++) assert.equal((await e.reports.relay(turn, { item: number, text: 'B' })).as, 'answer');
  assert.deepEqual([e.answered.length, e.db.listProject('roomMessages', 'p2').length], [1, 0]);
  // The database refuses once: what it took back is worked out again, and the phone is not kept quiet meanwhile.
  const other = e.ask('p2', 'cut'); await e.pass(900); const cut = e.reply(other, 'cut'), put = e.db.put; e.db.put = () => { throw new Error('disk is full'); };
  assert.throws(() => e.reports.tick()); assert.equal(e.reports.covers({ kind: 'reply', projectId: 'p2', run: cut }), false); e.db.put = put;
  await e.pass(30); assert.ok(e.matters().some(m => m.title === 'cut')); assert.equal(e.reports.covers({ kind: 'reply', projectId: 'p2', run: cut }), true);
});

test('unbound, nothing waits to be told later; guests and a letter sent twice are recognised', async () => {
  const e = await env(); e.reply(e.ask('p1', 'old news'), 'done'); await e.pass(30); e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9);
  e.bound = false; await e.pass(3); assert.equal(e.matters().length, 0); e.bound = true; await e.pass(1); await e.pass(9);
  assert.deepEqual([e.matters().length, e.sent.length], [1, 2], 'an open question is asked anew');
  const taken = e.reports.takeChoice({ id: 'page1', text: `${e.matters()[0].number}A` }); assert.equal(e.reports.takeChoice({ id: 'page1', text: taken.text })?.id, 'page1');
  assert.equal(e.answered.length, 1);
  assert.deepEqual([e.ask('p1', 'x', { guest: true }).guest, e.ask('p1', 'y').guest], [true, undefined]);
  e.reports.sessionTurn({ id: 't', nodeId: 'debian', runtime: 'claude', sessionId: 's', prompt: 'p', text: 't', status: 'failed', guest: true, createdAt: e.iso() }); assert.equal(e.matters('open').filter(m => m.place.sessionId).length, 0);
  assert.equal(e.rooms.post(ASSISTANT_PROJECT_ID, { clientMessageId: 'at', text: '@Planner should stop' }).taskIds.length, 1, 'a name after @ is a role elsewhere');
});

test('with rules, the assistant reads a question first; what no rule settles reaches the user', async () => {
  const e = await env(); e.rules = '- keep nothing longer than needed';
  const trigger = () => e.db.chatTasks(['ready', 'in_progress']).find(t => t.projectId === ASSISTANT_PROJECT_ID), turn = task => ({ id: `turn-${task.id}`, taskId: task.id, sourceMessageId: task.sourceMessageId });
  e.card('q1', 'p1', [keep]); e.card('q2', 'p2', [{ ...keep, id: 'k2', question: 'Merge it now?' }]); e.card('q3', 'p2'); await e.pass(1); await e.pass(9);
  assert.equal(e.sent.length, 1); assert.match(e.sent[0].text, /Video/); assert.equal(e.matters('deciding').length, 2, 'a permission is asked at once and never read');
  const run = turn(trigger()), [first, second] = ['q1', 'q2'].map(id => e.matters().find(m => m.id === `card:${id}`).number);
  await assert.rejects(e.reports.relay(run, { item: first, text: 'whatever you like' }), undefined, 'only one of the options'); await assert.rejects(e.reports.relay({ ...run, taskId: 'other' }, { item: first, text: 'A' }));
  assert.equal((await e.reports.relay(run, { item: first, text: 'A' })).answer, '30 days'); assert.deepEqual(e.answered, [['q1', { keep: ['30 days'] }]]); assert.equal(e.db.get('approvals', 'q1').relay, 'assistant');
  e.assistantReplies('answered 1 by the rule'); await e.pass(3);
  assert.equal(e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).find(m => m.text === 'answered 1 by the rule').visibility, 'internal'); assert.equal(e.sent.length, 2); assert.match(e.sent[1].text, new RegExp(`^${mark(second)} Video.*Merge it now`));
  await e.say(`${second}B`); assert.deepEqual(e.answered[1], ['q2', { k2: ['Forever'] }]); assert.equal(e.db.get('approvals', 'q2').relay, 'user');
  const work = e.ask('p2', 'long'); await e.pass(900); e.reply(work, 'done'); await e.pass(30); await e.pass(10);
  assert.match(e.db.get('roomMessages', trigger().sourceMessageId).text, /How long are photos kept[\s\S]*30 days/, 'what it decided comes with the next message');
  // A turn that takes too long holds nothing back.
  e.assistantReplies('ok'); await e.pass(3); const before = e.sent.length; e.card('q4', 'p1', [keep]); await e.pass(1); await e.pass(9); assert.equal(e.sent.length, before); await e.pass(95); assert.equal(e.sent.length, before + 1);
});

test('unasked, the assistant may only have a failed item tried again, once; asked, it may stop one', async () => {
  const e = await env(), work = e.ask('p1', 'sync the data'); await e.pass(60); e.reply(work, 'timeout', { status: 'failed' }); const fine = e.ask('p2', 'cut'); await e.pass(900); e.reply(fine, 'cut'); await e.pass(30); await e.pass(10);
  const task = e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID), run = { id: 'r', taskId: task.id, sourceMessageId: task.sourceMessageId }, number = title => e.matters().find(m => m.title === title).number;
  await assert.rejects(e.reports.relay(run, { item: number('cut'), text: 'again' })); await assert.rejects(e.reports.relay(run, { item: number('sync the data'), stop: true }));
  await e.reports.relay(run, { item: number('sync the data'), text: 'please try once more' }); await assert.rejects(e.reports.relay(run, { item: number('sync the data'), text: 'and again' }));
  assert.deepEqual(e.db.listProject('roomMessages', 'p1').filter(m => m.relay).map(m => [m.text, m.relay]), [['please try once more', 'assistant']]);
  e.assistantReplies('told'); await e.pass(3); await e.say('stop the first'); const heard = e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1);
  assert.deepEqual((await e.reports.relay({ id: 'x', sourceMessageId: heard.id }, { item: number('sync the data'), stop: true })).stopped, [`work:${work.id}`]);
});

test('a turn continued after its quota came back belongs to what it continues', async () => {
  const e = await env(), work = e.ask('p1', 'build'), run = e.reply(work, 'quota', { status: 'failed' });
  e.db.put('scheduledOccurrences', { id: 'o', projectId: 'p1', conversationId: 'p1', jobId: 'gone', messageId: 'timer-gone-1', autoContinue: { runId: run.id } });
  const message = e.rooms.post('p1', { clientMessageId: 'timer-gone-1', text: 'go on', scheduledJobId: 'gone', targetRoleId: 'boss-p1' });
  assert.equal(originOf(e.db, { sourceMessageId: message.id }).id, work.id);
  const plain = e.rooms.post('p1', { clientMessageId: 'timer-other-1', text: 'every day', scheduledJobId: 'other', targetRoleId: 'boss-p1' }); assert.equal(originOf(e.db, { sourceMessageId: plain.id }), null);
  assert.deepEqual([e.reports.asked({ sourceMessageId: message.id }), e.reports.asked({ sourceMessageId: plain.id })], [true, true]);
});

test('a number means what was told last: in the list for the assistant, for its words and for a letter', async () => {
  const e = await env(), logo = e.ask('p1', 'recolour the logo'); await e.pass(900); e.reply(logo, 'done'); await e.pass(30); await e.pass(10); e.assistantReplies('told'); await e.pass(3);
  assert.match(matterLines(e.db), /^1\. TMS: recolour the logo/m);
  // Twenty answered questions later the numbers have started over.
  for (let i = 0; i < 20; i++) { e.card(`c${i}`, 'p2', [{ ...keep, id: `k${i}` }]); await e.pass(1); await e.pass(9); await e.say(`${e.matters('waiting')[0].number}A`); }
  assert.match(matterLines(e.db), /^1\. Video: How long/m); assert.doesNotMatch(matterLines(e.db), /TMS/);
  await e.say('1 forever after all'); assert.equal((await e.reports.relay({ id: 'r', sourceMessageId: e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1).id }, { item: 1, text: 'forever after all' })).to, 'Video'); e.assistantReplies('passed on'); await e.pass(3);
  // The other way round: a letter for newer work is not an answer to an old question of that number.
  const cover = e.ask('p1', 'pick a cover'); await e.pass(900); e.reply(cover, 'A sunset or B city?'); await e.pass(30); await e.pass(10); e.assistantReplies('A sunset or B city?'); await e.pass(3);
  const { number } = e.matters().find(m => m.title === 'pick a cover'), sent = e.sent.length; assert.ok(e.matters('answered').some(m => m.number === number));
  await e.say(`${number}A`); assert.equal(e.sent.length, sent, 'nobody says it was answered already'); assert.equal(e.db.chatTasks(['ready']).filter(t => t.projectId === ASSISTANT_PROJECT_ID).length, 1);
});

test('no number stands twice in one message, however much there is to tell', async () => {
  for (const away of [false, true]) {
    const e = await env(); e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9);
    for (let i = 0; i < 20; i++) e.reports.sessionTurn({ id: `t${i}`, nodeId: 'debian', runtime: 'claude', sessionId: `s${i}`, prompt: `small ${i}`, text: 'ok', status: 'succeeded', createdAt: e.iso(), endedAt: e.iso() });
    if (away) e.offline = 'debian';
    await e.pass(1); e.clock = new Date(2026, 11, 25, 21, 0, 5).getTime(); await e.pass(1); await e.pass(1);
    const told = e.matters(away ? 'reported' : 'reporting').map(m => m.number); assert.deepEqual([told.length, new Set([...told, e.matters('waiting')[0].number]).size], [20, 21]);
  }
});

test('every role that failed is named, and stays named until the user was told', async () => {
  const setup = async () => {
    const e = await env(); for (const id of ['ops', 'dev', 'qa']) e.db.put('roles', { ...e.db.get('roles', 'boss-p1'), id, name: id, systemSupervisor: false });
    const m = e.ask('p1', '@dev build @ops update @qa test'), end = (role, text, status = 'failed') => e.reply({ ...m, taskIds: [m.taskIds.find(id => e.db.get('tasks', id).roleId === role)] }, text, { status });
    return { e, end, asked: () => e.db.get('roomMessages', e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID).sourceMessageId).text };
  };
  const { e, end, asked } = await setup(); await e.pass(700); end('ops', 'disk is full'); end('dev', 'no compiler'); end('qa', 'tests written', 'succeeded'); await e.pass(30); await e.pass(10);
  for (const part of [/ops: .*disk is full/, /dev: .*no compiler/, /qa: tests written/]) assert.match(asked(), part);
  // One failure is being written about while the next role ends: a report that fails loses neither.
  for (const written of [false, true]) {
    const { e, end, asked } = await setup(); await e.pass(700); end('ops', 'disk is full'); for (const role of ['dev', 'qa']) { const task = e.db.list('tasks').find(t => t.roleId === role); e.db.put('tasks', { ...task, createdAt: new Date(START - 3600000).toISOString() }); }
    await e.pass(30); await e.pass(10); if (!e.matters('reporting').length) { await e.pass(600); await e.pass(10); } const { number } = e.matters('reporting')[0];
    end('dev', 'built', 'succeeded'); end('qa', 'tested', 'succeeded'); await e.pass(3); e.assistantReplies('ops failed: disk is full', written ? {} : { status: 'failed' }); await e.pass(3);
    if (written) { assert.match(matterLines(e.db), new RegExp(`^${number}\\. TMS`, 'm'), 'its number holds at once'); await e.say(`${number} clean it up`); assert.equal((await e.reports.relay({ id: 'r', sourceMessageId: e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1).id }, { item: number, text: 'clean it up' })).to, 'TMS'); e.assistantReplies('passed on'); }
    await e.pass(30); await e.pass(10); assert.match(asked(), /tested/); (written ? assert.doesNotMatch : assert.match)(asked(), /disk is full/);
  }
});

test('a report turn that was refused or is lost with its device is told in the fixed form, once', async () => {
  const e = await env(), begin = async title => { const work = e.ask('p1', title); await e.pass(900); e.reply(work, `${title} done`); await e.pass(30); await e.pass(10); return e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID); };
  e.db.put('tasks', { ...await begin('build'), status: 'blocked', error: 'could not start' }); await e.pass(3); assert.match(e.sent.at(-1).text, /TMS.*build done/);
  const task = await begin('cut'), run = e.db.put('runs', { id: 'rr', taskId: task.id, projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, roleId: ASSISTANT_ROLE_ID, roleSnapshot: { name: 'Assistant' }, nodeId: 'debian', sourceMessageId: task.sourceMessageId, status: 'reconciling', createdAt: e.iso(), updatedAt: e.iso() });
  e.db.put('tasks', { ...task, status: 'in_progress', currentRunId: 'rr' }); await e.pass(300); assert.equal(e.sent.length, 1, 'a device may come back'); await e.pass(400); assert.equal(e.sent.length, 2); assert.match(e.sent[1].text, /cut done/);
  const done = e.db.put('runs', { ...run, status: 'succeeded', result: 'cut is done', finishedAt: e.iso() }); e.db.put('tasks', { ...e.db.get('tasks', task.id), status: 'done' }); e.rooms.complete(done); await e.pass(3); assert.equal(e.sent.length, 2, 'not a second time');
});

test('what the user adds is never put into a turn the platform started', async () => {
  const e = await env(), work = e.ask('p1', 'long'); await e.pass(900); e.reply(work, 'done, publish?'); await e.pass(30); await e.pass(10);
  const task = e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID), role = e.db.get('roles', ASSISTANT_ROLE_ID), worker = e.db.get('workers', 'debian'); e.db.put('workers', { ...worker, capabilities: { ...worker.capabilities, groupSupplement: 1 } });
  const run = e.db.put('runs', { id: 'rr', taskId: task.id, projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, roleId: role.id, roleSnapshot: role, nodeId: 'debian', roleSessionId: 's', sourceMessageId: task.sourceMessageId, status: 'running', createdAt: e.iso() }); e.db.put('tasks', { ...task, status: 'in_progress', currentRunId: 'rr' });
  const add = text => new RoleSteering(e.db, {}).supplement(ASSISTANT_PROJECT_ID, e.ask(ASSISTANT_PROJECT_ID, text).taskIds[0], {});
  assert.deepEqual(add('publish it'), { queuedFirst: true });
  e.db.put('runs', { ...run, sourceMessageId: e.ask(ASSISTANT_PROJECT_ID, 'how is it going?').id }); assert.equal(add('and the video?').supplementing, true, 'a turn of the user takes it');
});

test('an answer by number to what the phone showed counts; a page question stays on the page after a quota pause', async () => {
  const e = await env(); e.card('perm', 'p1'); e.deliver = false; await e.pass(1); await e.pass(9); assert.equal(e.notified.length, 1);
  e.deliver = true; await e.say('1A'); assert.deepEqual(e.answered, [['perm', 'accept']]);
  const run = e.reply(e.ask(ASSISTANT_PROJECT_ID, 'asked on the page'), 'quota', { status: 'failed' }); await e.pass(3); const sent = e.sent.length;
  e.db.put('scheduledOccurrences', { id: 'o', projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, jobId: 'gone', messageId: 'timer-gone-1', autoContinue: { runId: run.id } });
  e.reply(e.rooms.post(ASSISTANT_PROJECT_ID, { clientMessageId: 'timer-gone-1', text: 'go on', scheduledJobId: 'gone' }), 'the answer'); await e.pass(3); assert.equal(e.sent.length, sent);
  e.reports.saveTell({ minutes: 0, summary: '' }); assert.equal(e.reports.covers({ kind: 'reply', projectId: 'p1', run: e.reply(e.ask('p1', 'x'), 'done') }), false, 'told by nobody else, a reply is left to the phone');
});

test('a retry is one try: its failure is told, not tried again', async () => {
  const e = await env(), task = () => e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID), turn = () => ({ id: `turn-${task().id}`, taskId: task().id, sourceMessageId: task().sourceMessageId }), offered = () => /--own/.test(e.db.get('roomMessages', task().sourceMessageId).text);
  const work = e.ask('p1', 'sync the data'); await e.pass(60); e.reply(work, 'timeout', { status: 'failed' }); await e.pass(30); await e.pass(10); assert.equal(offered(), true);
  const { id } = await e.reports.relay(turn(), { item: e.matters('reporting')[0].number, text: 'once more', own: true }); e.assistantReplies('trying again'); await e.pass(3);
  e.reply(e.db.get('roomMessages', id), 'timeout', { status: 'failed' }); await e.pass(30); await e.pass(10); assert.equal(offered(), false);
  await assert.rejects(e.reports.relay(turn(), { item: e.matters('reporting')[0].number, text: 'and again', own: true })); e.assistantReplies('it failed again'); await e.pass(3);
  e.reports.sessionTurn({ id: 'x', nodeId: 'debian', runtime: 'claude', sessionId: 's1', prompt: 'migrate', error: 'overloaded', status: 'failed', relay: 'assistant', createdAt: e.iso(), endedAt: e.iso() }); await e.pass(1); await e.pass(10); assert.equal(offered(), false, 'nor in a session');
});

test('a question is read by the rules only when they can settle it now, and leaves nothing behind', async () => {
  const e = await env(); e.rules = '- keep nothing longer than needed'; const reading = () => e.db.chatTasks(['ready']).filter(t => t.projectId === ASSISTANT_PROJECT_ID).length;
  e.card('free', 'p1', [{ id: 'f', question: 'What should it be called?' }]); await e.pass(1); await e.pass(9); assert.deepEqual([e.sent.length, reading()], [1, 0], 'nothing to choose from');
  const worker = e.db.get('workers', 'debian'); e.db.put('workers', { ...worker, capacity: 1 }); e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); assert.deepEqual([e.sent.length, reading()], [2, 0], 'no room for a turn');
  e.db.put('workers', { ...e.db.get('workers', 'debian'), capacity: 9 }); e.card('q2', 'p2', [keep]); await e.pass(1); await e.pass(9); assert.deepEqual([e.sent.length, reading()], [2, 1]);
  await e.pass(95); assert.deepEqual([e.sent.length, reading()], [3, 0], 'a turn that never began does not stay in the queue');
  e.card('q3', 'p2', [keep]); await e.pass(1); await e.pass(9); assert.equal(reading(), 1); e.db.put('approvals', { ...e.db.get('approvals', 'q3'), status: 'answered', answers: { keep: ['Forever'] } }); await e.pass(3); assert.deepEqual([e.sent.length, reading()], [3, 0], 'answered on the page meanwhile');
});

test('a report that names what the rules decided goes out again when WeChat refused it', async () => {
  const e = await env(); e.rules = '- keep nothing longer than needed'; const turn = () => { const task = e.db.chatTasks(['ready']).find(t => t.projectId === ASSISTANT_PROJECT_ID); return { id: `turn-${task.id}`, taskId: task.id, sourceMessageId: task.sourceMessageId }; };
  e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); await e.reports.relay(turn(), { item: e.matters('deciding')[0].number, text: 'A' }); e.assistantReplies('ok'); await e.pass(3);
  const work = e.ask('p2', 'long'); await e.pass(900); e.reply(work, 'done'); await e.pass(30); await e.pass(10); e.deliver = false; e.assistantReplies('Video is done; photos are kept 30 days'); await e.pass(3); assert.equal(e.sent.length, 0);
  e.deliver = true; await e.say('hello'); assert.match(e.sent[0].text, /Video is done/);
  assert.match(matterLines(e.db), /TMS: How long are photos kept.* \u2192 30 days/, 'and the user can come back to it by number');
});

test('the assistant never answers a waiting question in its own name', async () => {
  const e = await env(); e.card('q1', 'p1', [keep]); await e.pass(1); await e.pass(9); await e.say('what do you think about 1?'); const run = { id: 'r', sourceMessageId: e.db.listProject('roomMessages', ASSISTANT_PROJECT_ID).at(-1).id };
  await assert.rejects(e.reports.relay(run, { item: 1, text: 'A', own: true }), /--own/); assert.equal(e.answered.length, 0); assert.equal((await e.reports.relay(run, { item: 1, text: 'A' })).answer, '30 days');
});

test('phone notifications leave to the assistant what it tells, and only while WeChat is bound', async () => {
  const e = await env(), posts = [];
  const push = new PushNotifications({ db: e.db, covers: item => e.reports.covers(item), schedule: () => null, log: { error() {} }, fetch: async (_url, init) => { posts.push(JSON.parse(init.body)); return { ok: true }; } });
  push.configure({ code: `wbpush:${Buffer.from(JSON.stringify({ url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: `tk_${'a'.repeat(29)}`, read: `tk_${'b'.repeat(29)}` })).toString('base64url')}` });
  e.reply(e.ask('p1', 'one'), 'done'); assert.equal(push.scan(), 0);
  e.db.put('roomMessages', { id: 'lost', projectId: 'p1', conversationId: 'p1', sender: 'system', kind: 'connection_lost', text: 'Debian is gone' }); assert.equal(push.scan(), 1, 'a lost device is not left to it');
  e.reports.saveTell({ answers: false }); e.card('q1', 'p1', [keep]); assert.equal(push.scan(), 1, 'nor what it was told to leave out');
  await e.pass(60); assert.equal(e.sent.length, 0);
  e.bound = false; e.reply(e.ask('p1', 'two'), 'done'); assert.equal(push.scan(), 1);
  // What happens while it is not bound is not told afterwards.
  await e.pass(3); e.bound = true; await e.pass(60); assert.deepEqual(e.matters().filter(m => m.kind === 'work').map(m => m.title), []);
  push.presence('abcdefgh', { visible: true, session: { nodeId: 'n', runtime: 'claude', sessionId: 's' } });
  assert.deepEqual([push.watched({ nodeId: 'n', runtime: 'claude', sessionId: 's' }), push.watched({ projectId: 'p1', conversationId: 'p1' })], [true, false]);
  for (const bad of [{ minutes: 7 }, { summary: '25:00' }, { answers: 1 }, { other: true }]) assert.throws(() => e.reports.saveTell(bad));
  assert.deepEqual(e.reports.saveTell({ minutes: 0, summary: '' }), { answers: false, failures: true, minutes: 0, summary: '' });
  assert.equal(mark(20) + mark(21), '\u2473(21)');
});

test('a report the assistant holds not worth a message stays on the page, and is not made again', async () => {
  const e = await env(), ended = async text => { const work = e.ask('p1', text); await e.pass(1500); e.reply(work, 'Done.'); await e.pass(5); await e.pass(30); await e.pass(10); };
  await ended('tidy the old exports'); assert.equal(e.matters('reporting').length, 1);
  const silent = e.assistantReplies('\u65e0\u9700\u901a\u77e5'); await e.pass(3);
  assert.deepEqual([e.sent.length, e.matters('reporting').length, e.matters('reported').length], [0, 0, 1]);
  // The user saw no number for it: it is none of what they may refer to.
  assert.deepEqual(e.matters('reported').map(m => [m.number, m.toldAt, m.noticeId]), [[1, undefined, undefined]]);
  assert.equal(matterLines(e.db), null); await assert.rejects(e.reports.relay(e.reply(e.ask(ASSISTANT_PROJECT_ID, 'more on 1'), 'ok'), { item: 1, text: 'more' }), /1/);
  e.bound = false; assert.equal(e.reports.covers({ kind: 'reply', projectId: ASSISTANT_PROJECT_ID, run: silent }), true, 'no phone notification either'); e.bound = true;
  await e.pass(3600); assert.equal(e.sent.length, 0);
  // More than the bare answer is a report like any other, and so is the bare answer once the user wrote into the turn.
  await ended('and the new ones'); e.assistantReplies('\u2461 TMS: \u65e0\u9700\u901a\u77e5\u8d22\u52a1\u3002'); await e.pass(3); assert.equal(e.sent.length, 1);
  assert.match(matterLines(e.db), /TMS: and the new ones/); assert.doesNotMatch(matterLines(e.db), /tidy the old exports/);
  await ended('and the rest'); const added = e.ask(ASSISTANT_PROJECT_ID, 'anything new?', { via: 'wechat' });
  e.db.put('tasks', { ...e.db.get('tasks', added.taskIds[0]), status: 'completed', mergedIntoRunId: 'joined' });
  e.assistantReplies('Nothing to tell', { runId: 'joined' }); await e.pass(3); assert.equal(e.sent.length, 2);
});

test('an item told before keeps its number when a later report of it is not sent', async () => {
  const e = await env(); for (const id of ['dev', 'qa']) e.db.put('roles', { ...e.db.get('roles', 'boss-p1'), id, name: id, systemSupervisor: false });
  const work = e.ask('p1', '@dev check A @qa check B'), ends = (role, status) => e.reply({ ...work, taskIds: [work.taskIds.find(id => e.db.get('tasks', id).roleId === role)] }, `${role} done`, { status });
  assert.equal(work.taskIds.length, 2); await e.pass(900);
  ends('dev', 'failed'); await e.pass(30); await e.pass(605); await e.pass(12); e.assistantReplies('\u2460 TMS: A failed.'); await e.pass(3);
  assert.deepEqual([e.sent.length, e.matters()[0].number], [1, 1]); const { noticeId, toldAt } = e.matters()[0];
  ends('qa'); await e.pass(30); await e.pass(12); assert.deepEqual(e.matters('reporting').map(m => m.number), [2]);
  e.assistantReplies('Nothing to tell'); await e.pass(3); await e.pass(3600);
  // WeChat holds the first message only, and that is the one the user can still refer to.
  assert.equal(e.sent.length, 1); assert.deepEqual(e.matters().map(m => [m.status, m.number, m.noticeId, m.toldAt, 'toldAs' in m]), [['reported', 1, noticeId, toldAt, false]]);
  assert.match(matterLines(e.db), /\n1\. TMS: @dev check A/); const asked = e.reply(e.ask(ASSISTANT_PROJECT_ID, 'stop that one'), 'ok');
  assert.deepEqual(await e.reports.relay(asked, { item: 1, stop: true }), { stopped: [e.matters()[0].id] }); await assert.rejects(e.reports.relay(asked, { item: 2, stop: true }), /2/);
  // Told again in full, it goes by the new number like any other.
  ends('qa'); await e.pass(30); await e.pass(12); e.assistantReplies('\u2462 TMS: B is done.'); await e.pass(3);
  assert.deepEqual([e.sent.length, e.matters()[0].number, 'toldAs' in e.matters()[0]], [2, 3, false]); assert.notEqual(e.matters()[0].noticeId, noticeId);
});

test('a scheduled task reaches WeChat when there is something to tell, and says nothing otherwise', async () => {
  const e = await env(), timed = (text, extra = {}) => e.ask(ASSISTANT_PROJECT_ID, text, { scheduledJobId: 'mail', ...extra });
  await e.pass(3);
  e.reply(timed('look at the mail'), 'Anna asks for the contract by noon'); await e.pass(3);
  assert.deepEqual(e.sent.map(item => item.text), ['Anna asks for the contract by noon']);
  for (const nothing of ['\u65e0\u9700\u901a\u77e5', '\u7121\u9700\u901a\u77e5\u3002', '**\u65e0\u9700\u901a\u77e5**', 'Nothing to tell.']) {
    const run = e.reply(timed('look at the mail'), nothing); await e.pass(3); assert.equal(e.sent.length, 1, nothing);
    e.bound = false; assert.equal(e.reports.covers({ kind: 'reply', projectId: ASSISTANT_PROJECT_ID, run }), true, 'no phone notification either'); e.bound = true;
  }
  // Only the bare answer is silent, only for a scheduled task, and a failure is always told.
  e.reply(timed('look at the mail'), '\u65e0\u9700\u901a\u77e5\u8d22\u52a1\uff0c\u5df2\u7ecf\u4ed8\u6b3e'); await e.pass(3); assert.equal(e.sent.length, 2);
  e.reply(e.ask(ASSISTANT_PROJECT_ID, 'what do you answer then?', { via: 'wechat' }), 'Nothing to tell'); await e.pass(3); assert.equal(e.sent.length, 3);
  e.reply(timed('look at the mail'), 'Nothing to tell', { status: 'failed' }); await e.pass(3); assert.equal(e.sent.length, 4);
  // Words the user added to the turn are answered by its reply.
  const joined = timed('look at the mail'), added = e.ask(ASSISTANT_PROJECT_ID, 'and the weather?', { via: 'wechat' });
  e.db.put('tasks', { ...e.db.get('tasks', added.taskIds[0]), status: 'completed', mergedIntoRunId: 'joined' });
  e.reply(joined, 'Nothing to tell', { runId: 'joined' }); await e.pass(3); assert.equal(e.sent.length, 5);
  // Continued after a quota pause it is the same task still; words added before the pause are owed an answer after it.
  const go = (id, runId) => { e.db.put('scheduledOccurrences', { id: `o-${id}`, projectId: ASSISTANT_PROJECT_ID, messageId: id, autoContinue: { runId } }); return timed('go on', { clientMessageId: id, scheduledJobId: 'gone' }); };
  e.reply(timed('look at the mail'), 'quota', { status: 'failed', runId: 'paused' }); await e.pass(3); const before = e.sent.length;
  const on = go('timer-on-1', 'paused'); assert.match(timedLine(e.db, on), /Nothing to tell/);
  e.reply(on, 'Nothing to tell'); await e.pass(3); assert.equal(e.sent.length, before);
  e.reply(go('timer-on-2', 'joined'), 'Nothing to tell'); await e.pass(3); assert.equal(e.sent.length, before + 1);
  e.reply(e.ask(ASSISTANT_PROJECT_ID, 'the weather?', { via: 'wechat' }), 'quota', { status: 'failed', runId: 'asked' }); await e.pass(3);
  const answer = go('timer-on-3', 'asked'); assert.equal(timedLine(e.db, answer), null); e.reply(answer, 'Nothing to tell'); await e.pass(3); assert.equal(e.sent.length, before + 3, 'what the user asked is answered in any case');
});

test('a bare letter still answers the last question when a scheduled task found nothing meanwhile', async () => {
  const task = async (reply, seconds) => {
    const e = await env(); e.card('q1', 'p1', [keep]); await e.pass(3); await e.pass(9); assert.equal(e.sent.length, 1);
    const message = e.ask(ASSISTANT_PROJECT_ID, 'look at the mail', { scheduledJobId: 'mail' }); if (reply) { e.clock += seconds * 1000; e.reply(message, reply); await e.pass(3); }
    await e.say('B'); return e.answered.length;
  };
  assert.equal(await task(null), 1, 'the task runs'); assert.equal(await task('Nothing to tell', 5), 1, 'it was silent'); assert.equal(await task('Shall I take A or B?', 5), 0, 'it said something of its own');
});

test('a reply that comes before the first scan is not lost', async () => {
  const e = await env(); e.db.remove('assistantReports', 'state');
  const reports = new AssistantReports({ db: e.db, rooms: e.rooms, channel: e.channel, online: () => true, log: { error(...text) { throw new Error(text.join(' ')); } } });
  e.reply(e.ask(ASSISTANT_PROJECT_ID, 'hi', { via: 'wechat' }), 'Hello'); reports.tick(); await reports.sending;
  assert.deepEqual(e.sent.map(item => item.text), ['Hello']);
});

test('the assistant sends a WeChat message by itself, and its last reply goes out as well unless it says there is nothing more', async () => {
  const e = await env(), message = e.ask(ASSISTANT_PROJECT_ID, 'watch the order', { scheduledJobId: 'order' }), run = { id: 'watch', sourceMessageId: message.id };
  assert.deepEqual(await e.reports.tellUser(run, '**Paid** at 9:12'), { sent: true }); assert.equal(e.sent.at(-1).text, 'Paid at 9:12');
  assert.deepEqual(await e.reports.tellUser(run, '**Paid** at 9:12'), { sent: true }); assert.equal(e.sent.length, 1, 'the same words once more are the message sent already');
  assert.equal(e.db.get('roomMessages', e.sent[0].ref).text, '**Paid** at 9:12', 'the conversation keeps it');
  e.reply(message, 'It ships tomorrow', { runId: 'watch' }); await e.pass(3); assert.equal(e.sent.at(-1).text, 'It ships tomorrow');
  const next = e.ask(ASSISTANT_PROJECT_ID, 'watch the order', { scheduledJobId: 'order' }); await e.reports.tellUser({ id: 'again', sourceMessageId: next.id }, 'Shipped'); e.reply(next, 'Nothing to tell', { runId: 'again' }); await e.pass(3); assert.deepEqual(e.sent.slice(2).map(item => item.text), ['Shipped']);
  // Refused: the phone shows it, and it goes out again when the user writes.
  e.deliver = false; const refused = await e.reports.tellUser({ id: 'later' }, 'Delivered'); assert.equal(refused.sent, false); assert.match(refused.note, /do not send it again/); assert.equal(e.notified.at(-1).text, 'Delivered');
  e.deliver = true; await e.say('hello'); assert.equal(e.sent.at(-1).text, 'Delivered');
  await assert.rejects(e.reports.tellUser({ id: 'x' }, '  '), /Usage/); e.bound = false; await assert.rejects(e.reports.tellUser({ id: 'x' }, 'hi'), /not connected/);
  assert.deepEqual(assistantCallInput(['--wechat', '--text', 'hi']), { wechat: true, text: 'hi' });
  for (const bad of [['--wechat'], ['--wechat', '--project', 'TMS', '--text', 'x'], ['--wechat', '--own', '--text', 'x'], ['--wechat', '--stop']]) assert.throws(() => assistantCallInput(bad));
});

test('a turn a scheduled task started knows it, and the task is not offered for deletion', async () => {
  const e = await env(), jobs = new ScheduledJobs(e.db, e.rooms, { clock: () => new Date() });
  const job = jobs.save(ASSISTANT_PROJECT_ID, { name: 'Mail', description: 'Tell me about mail that needs an answer', roleId: ASSISTANT_ROLE_ID, schedule: { type: 'daily', time: '08:00', timezone: 'UTC' } });
  jobs.runNow(ASSISTANT_PROJECT_ID, job.id);
  const message = e.db.list('roomMessages').find(m => m.scheduledJobId === job.id);
  assert.equal(message.text, 'Scheduled task "Mail": Tell me about mail that needs an answer');
  assert.match(timedLine(e.db, message), /Nothing to tell/); assert.equal(timedLine(e.db, e.ask(ASSISTANT_PROJECT_ID, 'hi')), null);
});
