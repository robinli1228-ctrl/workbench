// A group chat's own settings: its name, and whether it follows the project's description or has its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { GroupConversations } from '../src/group-conversations.mjs';
import { mergeChatSettings } from '../public/project-settings.js';

const P = 'p1', C = 'c2';
function env() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'Shop', description: 'Project text' });
  db.put('groupConversations', { id: C, projectId: P, title: 'Second chat', createdAt: new Date().toISOString() });
  const chats = new GroupConversations(db);
  const save = change => { const now = chats.settings(P, C); return chats.updateSettings(P, C, { revision: now.revision, title: now.title, inherit: now.inherit, description: now.description, autoNotes: now.autoNotes, ...change }); };
  return { db, chats, save };
}

test('a chat that follows the project again keeps its own text for later', () => {
  const { chats, save } = env();
  assert.equal(chats.settings(P, C).inherit, true);
  save({ inherit: false, description: 'Own text' });
  const following = save({ inherit: true });
  assert.equal(following.description, 'Project text');assert.equal(following.ownDescription, 'Own text');
  assert.equal(save({ autoNotes: !following.autoNotes }).ownDescription, 'Own text', 'another setting saved meanwhile does not drop it');
  const own = save({ inherit: false, description: following.ownDescription });
  assert.equal(own.description, 'Own text');assert.equal(own.ownDescription, undefined);
});

test('each save returns the revision the next one needs; an older revision is refused', () => {
  const { chats, save } = env(), first = chats.settings(P, C);
  const next = save({ title: 'Renamed' });
  assert.notEqual(next.revision, first.revision);assert.equal(chats.settings(P, C).revision, next.revision);
  assert.throws(() => chats.updateSettings(P, C, { ...next, revision: first.revision, title: 'Late' }));
  assert.equal(chats.settings(P, C).title, 'Renamed');
});

test('a copy of the project\'s text is not kept as the chat\'s own', () => {
  const { db, chats, save } = env();
  save({ inherit: false, description: 'Project text' });
  assert.equal(save({ inherit: true }).ownDescription, null);
  db.put('projects', { ...db.get('projects', P), description: 'Newer project text' });
  assert.equal(chats.settings(P, C).description, 'Newer project text');
});

const base = { title: 'Chat', inherit: true, description: 'Project text', autoNotes: true };
test('a form saved over a change made elsewhere keeps the person\'s edit and takes the rest', () => {
  assert.deepEqual(mergeChatSettings(base, { ...base, title: 'Mine' }, { ...base, description: 'New project text', autoNotes: false }),
    { title: 'Mine', inherit: true, description: 'New project text', autoNotes: false });
  assert.deepEqual(mergeChatSettings(base, { ...base, inherit: false, description: 'Own' }, { ...base, description: 'New project text' }),
    { title: 'Chat', inherit: false, description: 'Own', autoNotes: true }, 'the project\'s text moving on is no edit of this chat');
  const own = { ...base, inherit: false, description: 'Own' };
  assert.equal(mergeChatSettings(own, { ...own, autoNotes: false }, { ...own, description: 'Organized' }).description, 'Organized');
});

test('two edits of the same text are left to the person', () => {
  const own = { ...base, inherit: false, description: 'Own' };
  assert.equal(mergeChatSettings(own, { ...own, description: 'Mine' }, { ...own, description: 'Organized' }), null);
  assert.equal(mergeChatSettings(own, { ...own, description: 'Mine' }, base), null, 'an edited text is never dropped because the chat follows the project now');
  assert.equal(mergeChatSettings(base, { ...base, title: 'Mine' }, { ...base, title: 'Theirs' }), null);
});
