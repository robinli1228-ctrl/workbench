// A role's model and effort belong to the chat they were chosen in (the role settings save them there, one Save); the role
// itself is shared. Moving the role to another device or Agent drops the chat choices made for the old one, so they never
// come back if it later returns, and a chat choice made for a binding the role has left meanwhile is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { conversationRole } from '../src/group-conversations.mjs';

const P = 'p1', X = 'chat-x';
const runtime = { type: 'codex', supported: true, available: true, checkedAt: new Date().toISOString(), models: [{ id: 'sol', efforts: ['low', 'high'] }, { id: 'astra', efforts: ['low', 'high'] }] };
const worker = id => ({ id, online: true, capabilities: { runtimeDiscovery: true, roomRoles: true, workspaceBindings: true }, runtimes: [runtime] });

function setup() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', root: '/tmp/demo' });
  for (const id of ['w1', 'w2']) { db.put('workers', worker(id)); db.put('workspaces', { id: `${P}:${id}`, projectId: P, nodeId: id, localRoot: '/tmp/demo' }); }
  db.put('groupConversations', { id: X, projectId: P, title: 'X', createdAt: new Date().toISOString() });
  db.put('roles', { id: 'r', projectId: P, name: 'Dev', enabled: true, configured: true, nodeId: 'w1', runtime: 'codex', model: 'sol', effort: 'high', revision: 1, mode: 'workspace-write', instructions: '', responsibility: '' });
  const rooms = new Rooms(db); rooms.touch = () => {};
  return { db, rooms, role: () => db.get('roles', 'r') };
}

test('a chat model is saved for that chat only; the role and the other chats keep theirs', () => {
  const { db, rooms, role } = setup();
  rooms.setConversationRoleModel(P, X, 'r', { nodeId: 'w1', runtime: 'codex', model: 'astra', effort: 'low' });
  assert.deepEqual([conversationRole(db, X, role()).model, conversationRole(db, X, role()).effort], ['astra', 'low']);
  assert.deepEqual([conversationRole(db, P, role()).model, role().model, role().effort], ['sol', 'sol', 'high']);
});

test('a chat model meant for a device or Agent the role has left is refused', () => {
  const { rooms } = setup();
  assert.throws(() => rooms.setConversationRoleModel(P, X, 'r', { nodeId: 'w2', runtime: 'codex', model: 'astra', effort: null }), /changed|变化/);
});

test('moving the role drops the chat choices of its old binding; moving back does not bring them back', () => {
  const { db, rooms, role } = setup();
  rooms.setConversationRoleModel(P, X, 'r', { nodeId: 'w1', runtime: 'codex', model: 'astra', effort: 'low' });
  const move = (nodeId, model) => rooms.saveRole(P, { ...role(), nodeId, model, effort: null, revision: role().revision });
  move('w2', 'sol');
  assert.equal(db.list('conversationRoleModels').length, 0);
  assert.equal(conversationRole(db, X, role()).model, 'sol', 'every chat uses the model chosen with the move');
  move('w1', 'sol');
  assert.equal(conversationRole(db, X, role()).model, 'sol', 'the old chat choice (astra) does not come back');
  // A choice kept from before this rule (made for w1 while the role was on w2) is dropped by the next move as well.
  db.put('conversationRoleModels', { id: JSON.stringify([X, 'r']), projectId: P, conversationId: X, roleId: 'r', nodeId: 'w2', runtime: 'codex', model: 'astra', effort: null });
  move('w2', 'sol');
  assert.equal(conversationRole(db, X, role()).model, 'sol');
});
