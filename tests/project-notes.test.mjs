// Project notes: the project's description goes to every role of the project as its own instruction part (frozen per turn,
// at most 4000 characters), is not sent again while unchanged in the same session, replaces itself once when changed, is
// left out of platform memory, and new projects no longer get AGENTS.md or CLAUDE.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { freezeExecutionConfiguration } from '../src/execution-configuration.mjs';
import { executionInstructionComponents, instructionDelivery } from '../src/run-input.mjs';
import { PROJECT_NOTES_LIMIT, projectNotesText } from '../src/platform-prompts.mjs';
import { PlatformMemory } from '../src/platform-memory.mjs';
import { prepareProjectSpace } from '../src/project-space.mjs';
import { runWithLanguage } from '../src/i18n.mjs';

function fixture(description) {
  const db = new Store(':memory:');
  db.put('projects', { id: 'p', name: 'Demo', description });
  db.put('roles', { id: 'r', projectId: 'p', nodeId: 'w', name: 'Builder', runtime: 'claude', model: 'm', enabled: true, instructions: 'Build things.' });
  db.put('runs', { id: 'run1', projectId: 'p', nodeId: 'w', roleId: 'r', roleSessionId: 's', status: 'queued', minimalInstructions: 1, roleSnapshot: { id: 'r', name: 'Builder', runtime: 'claude' } });
  return db;
}

test('the notes are frozen with the turn and cut to the limit; an empty description adds nothing', () => {
  const long = 'x'.repeat(PROJECT_NOTES_LIMIT + 50);
  const db = fixture(`  ${long}  `);
  const frozen = freezeExecutionConfiguration(db, 'run1');
  assert.equal(frozen.projectNotes.length, PROJECT_NOTES_LIMIT);
  assert.equal(frozen.projectName, 'Demo');
  assert.equal(frozen.versions.project, createHash('sha256').update(frozen.projectNotes).digest('hex'));
  // A later edit does not change a turn that already started.
  db.put('projects', { ...db.get('projects', 'p'), description: 'changed' });
  assert.equal(freezeExecutionConfiguration(db, 'run1').projectNotes.length, PROJECT_NOTES_LIMIT);
  assert.equal(projectNotesText(`${'a'.repeat(PROJECT_NOTES_LIMIT - 1)}😀`).length, PROJECT_NOTES_LIMIT - 1, 'a character is never cut in half');
  const none = fixture('   ');
  assert.equal(freezeExecutionConfiguration(none, 'run1').projectNotes, '');
  db.close(); none.close();
});

test('the notes are one instruction part between the platform prompt and the role, in the sent script', () => runWithLanguage('zh', () => {
  const run = { roleId: 'r', roleSnapshot: { name: '开发' } };
  const parts = executionInstructionComponents({ run, configuration: { platformPrompt: 'P', roleInstructions: 'R', supervisorPrompt: '', projectName: '演示', projectNotes: '接口统一用 JSON' } });
  assert.deepEqual(Object.keys(parts), ['identity', 'platform', 'project', 'role', 'supervisor']);
  assert.match(parts.project, /^項目 演示 的說明/);
  assert.match(parts.project, /接口統一用 JSON$/);
  const empty = executionInstructionComponents({ run, configuration: { platformPrompt: 'P', roleInstructions: 'R', supervisorPrompt: '' } });
  assert.equal(empty.project, '', 'no notes, no part (and the joined instructions stay as before)');
}));

test('unchanged notes are not sent again in the same session; a change replaces them once', () => runWithLanguage('en', () => {
  const run = { resumeNativeSessionId: 'n1', roleSessionId: 's1', projectId: 'p', nodeId: 'w' };
  const parts = notes => ({ identity: 'I am Builder', platform: 'rules', project: notes, role: 'role', supervisor: '' });
  const versions = components => Object.fromEntries(Object.entries(components).map(([k, v]) => [k, { version: createHash('sha256').update(v).digest('hex'), empty: v === '' }]));
  const prior = components => ({ status: 'succeeded', configurationState: 'applied', configurationEventProtocol: 1, projectId: 'p', nodeId: 'w', roleSessionId: 's1', nativeSession: { id: 'n1' }, instructionComponents: versions(components) });
  const same = instructionDelivery({ runtime: 'claude', run, prior: prior(parts('Use JSON')), instructions: 'x', components: parts('Use JSON') });
  assert.equal(same.configurationUpdate, '');
  const changed = instructionDelivery({ runtime: 'codex', run, prior: prior(parts('Use JSON')), instructions: 'x', components: parts('Use YAML') });
  assert.equal((changed.configurationUpdate.match(/Workbench project instructions/g) || []).length, 1);
  assert.match(changed.configurationUpdate, /Use YAML/);
  assert.doesNotMatch(changed.configurationUpdate, /Workbench (identity|platform|role) instructions/);
  // Antigravity gets them in the message: only the changed part.
  const agy = instructionDelivery({ runtime: 'agy', run, prior: prior(parts('Use JSON')), instructions: 'x', components: parts('Use YAML') });
  assert.match(agy.instructions, /Workbench project instructions/);
  assert.doesNotMatch(agy.instructions, /Workbench role instructions/);
  assert.equal(instructionDelivery({ runtime: 'agy', run, prior: prior(parts('Use JSON')), instructions: 'x', components: parts('Use JSON') }).instructions, '');
}));

test('the memory organizer gets the notes as already known; a new project folder has no AGENTS.md or CLAUDE.md', async () => {
  const db = fixture('Deploy only from the release branch');
  const memory = new PlatformMemory(db);
  const prompt = memory.prompt({ projectId: 'p', conversation: 'Demo', messages: [] }, [], null);
  assert.match(prompt, /"projectNotes":"Deploy only from the release branch"/);
  db.close();
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-notes-')));
  try {
    const { localRoot } = await prepareProjectSpace([base], { projectId: 'p1', folder: 'demo' });
    assert.deepEqual(readdirSync(localRoot), ['.agent-workbench-project.json']);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
