// Fast replies: a CLI's faster serving of a model, chosen per page session or per role in one chat. It costs more in every CLI,
// so nothing is sent until the user chooses, and a choice never follows a role to another device or CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { fastTurn, chatRoleFast } from '../src/fast-replies.mjs';
import { CliPrintSession } from '../src/cli-print-session.mjs';
import { CodexSession } from '../src/codex.mjs';
import { nativeTurnArgs, NativeCliSession } from '../src/native-turn-sessions.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { inspectClaude, inspectCodex, inspectGrok } from '../src/runtime-probe.mjs';
import { fastOption, fastNote } from '../public/fast-replies.js';

const SID = '00000000-1111-4222-8333-444444444444', P = 'p1', X = 'chat-x';
const runtimes = [
  { type: 'codex', supported: true, available: true, models: [{ id: 'sol', fast: { speed: 2, cost: 'usage' } }, { id: 'old' }] },
  { type: 'claude', supported: true, available: true, models: [{ id: 'fable', name: 'Fable 5.2', resolvedModel: 'claude-fable-5-2', fast: { speed: 2.5, cost: 'credits' } }, { id: 'opus', resolvedModel: 'claude-opus-5-6' }] },
  { type: 'grok', supported: true, available: true, models: [{ id: 'grok-4.7', fast: { model: 'grok-4.7-build-fast', cost: 'price' } }, { id: 'grok-4.7-build-fast' }, { id: 'grok-4.6' }] },
  { type: 'agy', supported: true, available: true, models: [{ id: 'gemini' }] }
].map(r => ({ ...r, checkedAt: new Date().toISOString() }));
const worker = (id = 'w1', capabilities = {}) => ({ id, online: true, capabilities: { fastReplies: 1, nativeTurns: 3, nativeControls: 1, runtimeDiscovery: true, roomRoles: true, ...capabilities }, runtimes });

/** A stand-in CLI on PATH-independent *_BIN variables, so the real probes run against known answers. */
async function withBin(name, script, run) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-fast-')), file = join(dir, 'cli.mjs'), key = `${name}_BIN`, before = process.env[key];
  writeFileSync(file, `#!${process.execPath}\n${script}`, { mode: 0o755 }); process.env[key] = file;
  try { return await run(); } finally { if (before === undefined) delete process.env[key]; else process.env[key] = before; rmSync(dir, { recursive: true, force: true }); }
}

test('each probe reports the fast option of its models: a Codex tier, Claude fast mode, a Grok variant, none for Agy', async () => {
  const codex = await withBin('CODEX', `
if(process.argv.includes('--version')){console.log('codex-cli 9');process.exit(0);}
import {createInterface} from 'node:readline';
createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(!m.id)return;const r={initialize:{},'account/read':{account:{type:'chatgpt',email:'a@example.com'}},'model/list':{data:[
 {model:'sol',supportedReasoningEfforts:[],serviceTiers:[{id:'priority',name:'Fast',description:'2x speed, increased usage'},{id:'ultrafast',name:'Ultrafast',description:'x'}]},
 {model:'terra',supportedReasoningEfforts:[],serviceTiers:[{id:'priority',name:'Fast',description:'1.5x speed'}]},{model:'old',supportedReasoningEfforts:[]}]}}[m.method];
 console.log(JSON.stringify(r?{id:m.id,result:r}:{id:m.id,error:{message:'no'}}));});`, () => inspectCodex());
  assert.deepEqual(codex.models.map(m => m.fast), [{ speed: 2, cost: 'usage' }, { speed: 1.5 }, undefined]);
  const claude = await withBin('CLAUDE', `
if(process.argv.includes('--version')){console.log('2.1');process.exit(0);}
if(process.argv.includes('auth')){console.log('{"loggedIn":true}');process.exit(0);}
process.stdin.once('data',()=>{console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:'wb-model-capabilities',response:{models:[
 {value:'fable',resolvedModel:'claude-fable-5-2',supportsFastMode:true},{value:'opus',resolvedModel:'claude-opus-5-6'},{value:'claude-opus-4-8',resolvedModel:'claude-opus-4-8',supportsFastMode:true}]}}}));});`, () => inspectClaude());
  assert.deepEqual(claude.models.map(m => m.fast), [{ speed: 2.5, cost: 'credits' }, undefined, undefined], 'Opus 4.8 lost fast mode in the API');
  const list = names => `if(process.argv.includes('--version')){console.log('1');process.exit(0);}console.log('You are logged in with grok.com.\\n\\nAvailable models:\\n${names.map(n => `  - ${n}`).join('\\n')}');`;
  const grok = await withBin('GROK', list(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6']), () => inspectGrok());
  assert.deepEqual(grok.models.map(m => m.fast), [{ model: 'grok-4.7-build-fast', cost: 'price' }, undefined, undefined]);
});

test('a turn says nothing until the user chose; a model without the option runs at standard speed', () => {
  assert.deepEqual(fastTurn(worker(), 'codex', 'sol', null), {});
  assert.deepEqual(fastTurn(worker(), 'codex', 'sol', true), { fast: true });
  assert.deepEqual(fastTurn(worker(), 'codex', null, true), { fast: true });
  assert.deepEqual(fastTurn(worker(), 'codex', 'old', true), { fast: false });
  assert.deepEqual(fastTurn(worker(), 'claude', 'claude-fable-5-2[1m]', true), { fast: true });
  assert.deepEqual(fastTurn(worker(), 'claude', 'opus', true), { fast: false });
  assert.deepEqual(fastTurn(worker(), 'grok', 'grok-4.7', true), { fast: true, fastModel: 'grok-4.7-build-fast' });
  assert.deepEqual(fastTurn(worker('w1', { fastReplies: 0 }), 'codex', 'sol', true), {}, 'an older Worker is sent nothing it would drop');
});

test('Claude starts with fast mode in its settings, Grok with the fast model; without a choice the arguments do not change', () => {
  const args = (runtime, options) => new CliPrintSession({ cwd: '/w', model: 'm', runtime, emit() {}, keepAlive: true, ...options }).args('hi').join(' ');
  assert.match(args('claude', { fast: true }), /--settings \{"fastMode":true\}/);
  assert.equal(args('claude', { fast: false }), args('claude', {}));
  assert.match(args('grok', { fast: true, fastModel: 'm-fast' }), /-m m-fast /);
  assert.match(args('grok', {}), /-m m /);
  const native = (runtime, options) => nativeTurnArgs(runtime, { cwd: '/w', sessionId: SID, prompt: 'hi', model: 'm', ...options }).join(' ');
  assert.match(native('claude', { fast: true, keepAlive: true }), /--settings \{"fastMode":true\}/);
  assert.equal(native('claude', { fast: false }), native('claude', {}));
  assert.match(native('grok', { fast: true, fastModel: 'm-fast' }), /-m m-fast /);
});

for (const [name, Session] of [['group chat', CliPrintSession], ['Sessions page', NativeCliSession]]) test(`a resident Claude (${name}) switches in place, ahead of the message, and only when it changes`, () => {
  const session = new Session({ cwd: '/w', model: 'fable', runtime: 'claude', emit() {}, keepAlive: true, resumeSessionId: SID }), written = [];
  session.proc = { stdin: { writable: true, write: line => { written.push(JSON.parse(line)); } }, killed: false, exitCode: null, signalCode: null };
  const turn = (fast, control = null) => { written.length = 0; session.done = true; session.reuse({ emit() {}, fast, control }); session.sendTurn('hi'); return written.filter(m => m.request?.subtype !== 'initialize').map(m => m.type === 'user' ? 'user' : m.request.settings); };
  assert.deepEqual(turn(null), ['user']);
  assert.deepEqual(turn(true), [{ fastMode: true }, 'user']);
  assert.deepEqual(turn(true), ['user']);
  assert.deepEqual(turn(false), [{ fastMode: false }, 'user']);
  assert.deepEqual(turn(false), ['user']);
  if (Session !== NativeCliSession) return;
  turn(true); turn(true, 'model');
  assert.deepEqual(turn(true), [{ fastMode: true }, 'user'], 'a /model turn can make Claude drop it, so it is stated again');
});

test('Codex gets the tier on each turn, standard speed when turned off, and nothing before a choice', async () => {
  const tier = async fast => {
    let sent; const session = new CodexSession({ cwd: '/w', model: 'sol', emit() {}, fast });
    session.proc = {}; session.openThread = async () => ({ id: 't' }); session.applyConfigurationUpdate = async () => {};
    session.request = async (method, params) => { sent = params; return { turn: { id: 'turn' } }; };
    await session.start('hi'); return sent;
  };
  assert.equal((await tier(true)).serviceTierForTurn, 'priority');
  assert.equal((await tier(false)).serviceTierForTurn, 'default');
  assert.equal('serviceTierForTurn' in await tier(null), false);
});

function sessions() {
  const db = new Store(':memory:'), sent = []; db.put('workers', worker('n1'));
  const turns = new NativeTurnsHome({ db, send: (nodeId, m) => sent.push(m), online: () => true, change() {}, assertIdle() {}, attachments: { resolve: () => [] } });
  let n = 0;
  return { turns, sent, save: (runtime, body) => turns.saveSettings('n1', db.get('workers', 'n1'), { runtime, sessionId: SID, ...body }),
    say: runtime => { turns.create('n1', db.get('workers', 'n1'), { runtime, sessionId: SID, clientTurnId: `client-turn-${++n}`, text: 'hi' }); return sent.at(-1); },
    end: () => turns.receive('n1', { type: 'native_turn_event', id: sent.at(-1).id, event: { kind: 'status', status: 'succeeded' } }) };
}

test('a page session keeps its choice, takes it while a reply runs, and refuses a model without it', () => {
  const { save, say, end, turns } = sessions();
  assert.equal(turns.settings('n1', 'claude', SID).fast, null);
  assert.throws(() => save('claude', { fast: true, model: 'claude-opus-5-6' }), /no fast replies/);
  assert.throws(() => save('claude', { fast: 'yes' }), /Invalid fast setting/);
  assert.equal('fast' in say('claude'), false);
  assert.equal(save('claude', { fast: true, model: 'claude-fable-5-2' }).fast, true, 'accepted although the reply is still running');
  end(); assert.equal(say('claude').fast, true); end();
  save('claude', { fast: false }); assert.equal(say('claude').fast, false);
  assert.equal(turns.settings('n1', 'claude', SID).model, null, 'the model the CLI chose itself is not pinned');
});

test('a Grok session remembers the model its fast variant stands in for, and returns to it', () => {
  const { save, say, end } = sessions();
  assert.equal(save('grok', { fast: true, model: 'grok-4.7' }).model, 'grok-4.7');
  const on = say('grok'); assert.deepEqual([on.model, on.fast, on.fastModel], ['grok-4.7', true, 'grok-4.7-build-fast']); end();
  save('grok', { fast: false }); const off = say('grok'); assert.deepEqual([off.model, off.fast, off.fastModel], ['grok-4.7', false, undefined]);
});

function chat() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', root: '/tmp/demo' });
  for (const id of ['w1', 'w2']) { db.put('workers', worker(id)); db.put('workspaces', { id: `${P}:${id}`, projectId: P, nodeId: id, localRoot: '/tmp/demo' }); }
  db.put('groupConversations', { id: X, projectId: P, title: 'X', createdAt: new Date().toISOString() });
  const role = (id, runtime, model) => db.put('roles', { id, projectId: P, name: id, enabled: true, configured: true, nodeId: 'w1', runtime, model, effort: null, revision: 1, mode: 'workspace-write', instructions: '', responsibility: '' });
  role('dev', 'codex', 'sol'); role('boss', 'claude', 'opus'); role('gem', 'agy', 'gemini');
  const rooms = new Rooms(db); rooms.touch = () => {};
  return { db, rooms, fast: (id, conversationId = X) => chatRoleFast(db, { projectId: P, conversationId }, db.get('roles', id)) };
}

test('a role is fast in the chat it was chosen for only, and the choice is dropped when the role moves', () => {
  const { db, rooms, fast } = chat();
  assert.equal(fast('dev'), null);
  rooms.setConversationFast(P, X, { roleIds: ['dev'], fast: true });
  assert.deepEqual([fast('dev'), fast('dev', P)], [true, null]);
  const move = nodeId => rooms.saveRole(P, { ...db.get('roles', 'dev'), nodeId, revision: db.get('roles', 'dev').revision });
  move('w2'); assert.equal(fast('dev'), null); move('w1'); assert.equal(fast('dev'), null, 'moving back does not bring it back');
});

test('a chat refuses fast replies for a model or CLI without them, and saves none of the roles then', () => {
  const { rooms, fast } = chat();
  assert.throws(() => rooms.setConversationFast(P, X, { roleIds: ['dev', 'boss'], fast: true }), /boss/);
  assert.equal(fast('dev'), null);
  assert.throws(() => rooms.setConversationFast(P, X, { roleIds: ['gem'], fast: true }), /gem/);
  assert.throws(() => rooms.setConversationFast(P, X, { roleIds: [], fast: true }));
  rooms.setConversationRoleModel(P, X, 'boss', { nodeId: 'w1', runtime: 'claude', model: 'fable', effort: null });
  rooms.setConversationFast(P, X, { roleIds: ['dev', 'boss'], fast: true });
  assert.deepEqual([fast('dev'), fast('boss')], [true, true]);
  rooms.setConversationFast(P, X, { roleIds: ['boss'], fast: false }); assert.equal(fast('boss'), false);
});

test('the page says what fast replies cost, or why they are not available', () => {
  const say = (runtime, model, w = worker()) => { const option = fastOption(w, runtime, model); return [option.state, fastNote(option)]; };
  assert.deepEqual(say('codex', 'sol'), ['ready', '2× speed, uses more quota']);
  assert.deepEqual(say('codex', null), ['ready', '2× speed, uses more quota']);
  assert.deepEqual(say('claude', 'claude-fable-5-2'), ['ready', 'Up to 2.5× speed, charged to usage credits on top of your plan']);
  assert.deepEqual(say('claude', 'opus'), ['model', 'This model has no fast replies; these do: Fable 5.2']);
  assert.deepEqual(say('grok', 'grok-4.7'), ['ready', 'Uses grok-4.7-build-fast, at a higher price']);
  assert.equal(say('grok', 'grok-4.7-build-fast')[0], 'variant');
  assert.equal(say('agy', 'gemini')[0], 'none');
  assert.equal(say('codex', 'sol', worker('w1', { fastReplies: undefined }))[0], 'upgrade');
});
