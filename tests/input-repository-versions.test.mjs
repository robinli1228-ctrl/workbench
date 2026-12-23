// Reading a repository's version starts several git processes, for every repository of the project and every turn. It is read only
// where something uses it: a required version, sourced input, a separate working copy, or a repository outside the working folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectExecutionInput, assertExecutionInputVersions } from '../src/execution-workspace.mjs';
import { executionEnvironmentHint, tellsRepositoryVersion } from '../src/run-input.mjs';
import { runWithLanguage } from '../src/i18n.mjs';

function repository(folder) {
  mkdirSync(folder, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, encoding: 'utf8' }).trim();
  git('init', '-q'); writeFileSync(join(folder, 'a.txt'), 'a'); git('add', '.'); git('commit', '-qm', 'one');
  return git('rev-parse', 'HEAD');
}
function project(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-input-versions-'))); t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project'), app = repository(join(root, 'app')), lib = repository(join(base, 'lib'));
  symlinkSync(join(base, 'lib'), join(root, 'linked'));
  return { root, app, lib, repositories: [{ id: 'a', key: 'app', localRoot: join(root, 'app') }, { id: 'l', key: 'linked', localRoot: join(root, 'linked') }, { id: 'm', key: 'missing', localRoot: null }] };
}
// The same reads the Worker passes through, with every step that starts a git process counted.
const counted = () => { const steps = []; return { steps, read: (step, run) => { if (/git/i.test(step)) steps.push(step); return run(); } }; };

test('an ordinary turn in the project folder reads no version of the repositories in it', async t => {
  const { root, repositories, lib } = project(t), preparation = counted();
  const needs = localRoot => tellsRepositoryVersion({ cwd: root, projectRoot: root }, localRoot);
  const [app, linked, missing] = await inspectExecutionInput(repositories, repositories, [], preparation, needs);
  assert.deepEqual(app, { id: 'a', key: 'app', localRoot: join(root, 'app') });
  assert.equal(linked.commit, lib, 'a repository whose real folder is outside is still read');
  assert.equal(missing.unavailable, true);
  assert.equal(preparation.steps.filter(step => step === 'git status').length, 1, 'only the outside one started git');
  await assert.doesNotReject(inspectExecutionInput([repositories[0]], [repositories[0]], [], preparation, needs));
  assert.equal(preparation.steps.filter(step => step === 'git status').length, 1);
});

test('the role is told the same as when every version was read', async t => {
  const { root, repositories } = project(t);
  for (const cwd of [root, join(root, 'app')]) {
    const needs = localRoot => tellsRepositoryVersion({ cwd, projectRoot: root }, localRoot);
    const hint = async inspect => runWithLanguage('en', async () => executionEnvironmentHint({ cwd, projectRoot: root, boundary: '', inputRepositoryVersions: await inspect() }));
    assert.equal(await hint(() => inspectExecutionInput(repositories, repositories, [], undefined, needs)), await hint(() => inspectExecutionInput(repositories, repositories)), cwd);
  }
});

test('a required version is still read and enforced', async t => {
  const { repositories, app } = project(t), only = [repositories[0]];
  assert.doesNotThrow(() => assertExecutionInputVersions([{ id: 'a', commit: app }], [{ id: 'a', commit: app }]));
  const versions = await inspectExecutionInput(only, only, [{ id: 'a', key: 'app', commit: 'f'.repeat(40) }], undefined, () => true);
  assert.equal(versions[0].commit, app); assert.equal(versions[0].dirty, false); assert.equal(versions[0].expectedCommit, 'f'.repeat(40));
  assert.throws(() => assertExecutionInputVersions(versions, [{ id: 'a', key: 'app', commit: 'f'.repeat(40) }]));
  // A version nobody read must never pass as the required one.
  assert.throws(() => assertExecutionInputVersions([{ id: 'a', key: 'app' }], [{ id: 'a', key: 'app', commit: app }]));
});
