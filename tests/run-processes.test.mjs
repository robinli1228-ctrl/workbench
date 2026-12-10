// A quiet turn's silence alert says what is actually running: the command under the CLI, how long, and whether it used CPU
// in a short sample (still working / idle, waiting for input or a network answer / stopped). The live card names a running
// command by what it runs, not only by the tool ("run_command").
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { psSeconds, parsePs, maskCommand, runProcesses, commandName, silentRunDetail } from '../src/run-processes.mjs';
import { mergeLiveEvents } from '../public/room.js';

test('ps time fields and lines parse on procps and BSD ps; secrets are masked in their usual forms, searched words are not', () => {
  assert.equal(psSeconds('05:03'), 303);assert.equal(psSeconds('01:02:03'), 3723);assert.equal(psSeconds('1-02:03:04'), 93784);
  assert.equal(psSeconds('0:01.50'), 1.5, 'macOS CPU time has hundredths');assert.equal(psSeconds(''), null);assert.equal(psSeconds('x:y'), null);
  assert.deepEqual(parsePs('  100     1    14:20 00:00:03 Ss   agy -p run it\n 300   100    00:05 00:00:01 R+   python3 compare.py --samples 50\nbad line\n'), [
    { pid: 100, ppid: 1, elapsed: 860, cpu: 3, stat: 'Ss', command: 'agy -p run it' },
    { pid: 300, ppid: 100, elapsed: 5, cpu: 1, stat: 'R+', command: 'python3 compare.py --samples 50' }]);
  const masked = {
    'curl -H "x-api-key: sk-ant-123" https://xxxxx': 'curl -H "x-api-key: *** https://xxxxx',
    'curl -H "PRIVATE-TOKEN: glpat-abc" https://xxxxx': 'curl -H "PRIVATE-TOKEN: *** https://xxxxx',
    'AWS_SECRET_ACCESS_KEY=abc123 aws s3 ls': 'AWS_SECRET_ACCESS_KEY=*** aws s3 ls',
    'deploy --api-key sk-123 --region x': 'deploy --api-key *** --region x',
    'curl -u robot:hunter2 https://xxxxx': 'curl -u robot:*** https://xxxxx',
    'git clone https://user:pa55@xxxxx/repo.git': 'git clone https://user:***@xxxxx/repo.git',
    'curl -H "Authorization: Basic dXNlcjpwYXNz" x': 'curl -H "Authorization: Basic *** x',
    'curl -H "Authorization: token ghp_abc123" https://xxxxx': 'curl -H "Authorization: token *** https://xxxxx',
    'curl -H "authorization: Bearer eyJhbGc" x': 'curl -H "authorization: Bearer *** x',
    'mysql -h db -uroot -pS3cret app': 'mysql -h db -uroot -p*** app',
    'grep -rn password src/': 'grep -rn password src/',
    'mkdir -p build/out && npm test': 'mkdir -p build/out && npm test',
  };
  for (const [command, expected] of Object.entries(masked)) assert.equal(maskCommand(command), expected, command);
});

test('only the turn\'s commands count: older helpers and leftovers are ignored; a command\'s whole subtree decides busy or idle', async () => {
  const start = 1_000_000_000_000, now = start + 15 * 60_000, at = minutesAgo => minutesAgo * 60;
  const rows = [
    { pid: 100, ppid: 1, elapsed: at(130), cpu: 10, stat: 'S', command: 'claude --resume' },
    { pid: 200, ppid: 100, elapsed: at(130), cpu: 1, stat: 'S', command: 'node mcp-server.js' },
    { pid: 210, ppid: 100, elapsed: at(120), cpu: 90, stat: 'S', command: 'npm run dev' },
    { pid: 211, ppid: 210, elapsed: at(120), cpu: 900, stat: 'R', command: 'node vite' },
    { pid: 300, ppid: 100, elapsed: at(14), cpu: 2, stat: 'S', command: 'bash -c make -j4' },
    { pid: 301, ppid: 300, elapsed: at(14), cpu: 1, stat: 'S', command: 'make -j4' }];
  const startedAt = new Date(start).toISOString();
  // vite (an earlier turn's dev server) burns CPU, the turn's make waits: the turn's command is named and is idle.
  let round = 0;
  const cpu = pid => ({ 200: 1, 210: 90, 211: round ? 902 : 900, 300: 2, 301: 1 })[pid];
  const idle = await runProcesses(100, { startedAt, platform: 'linux', list: async () => rows, cpu: async pid => cpu(pid), sleep: async () => { round = 1; }, now: () => now });
  assert.deepEqual(idle.commands.map(c => [c.pid, c.command, c.processes, c.cpuDeltaSec, c.changed]), [[300, 'make -j4', 2, 0, false]], 'named below the shell wrapper');
  assert.match(silentRunDetail(idle), /has run 14 min and is not using CPU now.*: make -j4$/);
  // A compiler that came and went within the sample counts as work, even with no CPU on the long-lived processes.
  let listed = 0;
  const churn = await runProcesses(100, { startedAt, platform: 'linux', list: async () => (listed++ ? [...rows, { pid: 302, ppid: 301, elapsed: 1, cpu: 0.3, stat: 'R', command: 'cc1 b.c' }] : [...rows, { pid: 303, ppid: 301, elapsed: 1, cpu: 0.2, stat: 'R', command: 'cc1 a.c' }]),
    cpu: async pid => ({ 302: 0.3, 303: 0.2 })[pid] ?? cpu(pid), sleep: async () => {}, now: () => now });
  assert.equal(churn.commands[0].changed, true);assert.match(silentRunDetail(churn), /still running \(14 min, using CPU\): make -j4$/, 'named by the long-lived command, not the short-lived compiler');
  // Nothing of the turn: the CLI waits for the model, whatever older processes do.
  const quiet = await runProcesses(100, { startedAt, platform: 'linux', list: async () => rows.filter(r => r.pid < 300), cpu: async pid => cpu(pid), sleep: async () => {}, now: () => now });
  assert.deepEqual(quiet.commands, []);assert.match(silentRunDetail(quiet), /no command is; it may be waiting for the model/);
  assert.match(silentRunDetail({ supported: true, running: true, commands: [{ pid: 1, elapsedSec: 600, stat: 'T', command: 'git commit', cpuDeltaSec: 0, changed: false }] }), /stopped .*: git commit/);
  assert.deepEqual(await runProcesses(100, { platform: 'linux', list: async () => rows.filter(r => r.pid !== 100), sleep: async () => {} }), { supported: true, running: false });
  assert.match(silentRunDetail({ supported: true, running: false }), /CLI process is gone/);
  assert.deepEqual(await runProcesses(100, { platform: 'win32' }), { supported: false });assert.equal(silentRunDetail({ supported: false }), null, 'the plain alert stays');
});

test('a CLI started for the turn: its helpers (started with it) are not commands, a command started later is', async () => {
  const start = 1_000_000_000_000, now = start + 12 * 60_000, sec = s => Math.round((now - start) / 1000) - s;
  const rows = [
    { pid: 100, ppid: 1, elapsed: sec(1), cpu: 5, stat: 'S', command: 'claude -p' },
    { pid: 200, ppid: 100, elapsed: sec(3), cpu: 1, stat: 'S', command: 'node mcp-server.js' },
    { pid: 210, ppid: 100, elapsed: sec(4), cpu: 1, stat: 'S', command: 'npx -y @scope/mcp-tool' }];
  const options = { startedAt: new Date(start).toISOString(), platform: 'linux', cpu: async () => 1, sleep: async () => {}, now: () => now };
  const helpers = await runProcesses(100, { ...options, list: async () => rows });
  assert.deepEqual(helpers.commands, []);assert.match(silentRunDetail(helpers), /no command is/);
  const later = await runProcesses(100, { ...options, list: async () => [...rows, { pid: 300, ppid: 100, elapsed: sec(60), cpu: 1, stat: 'S', command: 'npm test' }] });
  assert.deepEqual(later.commands.map(c => c.command), ['npm test']);
  const quick = await runProcesses(100, { ...options, list: async () => [...rows, { pid: 310, ppid: 100, elapsed: sec(5), cpu: 1, stat: 'S', command: "/bin/bash -c eval 'npm test'" }] });
  assert.deepEqual(quick.commands.map(c => c.command), ['npm test'], 'a first command run through a shell soon after the start still counts');
});

test('a command is named by what it runs below shell and sandbox wrappers', () => {
  const wrapper = { pid: 300, ppid: 100, elapsed: 600, command: "/bin/bash -c source /home/xxxxx/.claude/shell-snapshots/snapshot-bash.sh && shopt -u extglob 2>/dev/null || true && eval 'python3 compare.py --samples 50' \< /dev/null && pwd -P >| /tmp/claude-cwd" };
  const python = { pid: 301, ppid: 300, elapsed: 600, command: 'python3 compare.py --samples 50' };
  assert.equal(commandName(wrapper, [wrapper, python]), 'python3 compare.py --samples 50', 'Claude: the child under its bash wrapper');
  assert.equal(commandName(wrapper, [wrapper]), 'python3 compare.py --samples 50', 'no child (a shell builtin): the eval text');
  const sandbox = { pid: 400, ppid: 100, elapsed: 300, command: 'sandbox-exec -p (version 1) -- /bin/zsh -lc cargo build' };
  const zsh = { pid: 401, ppid: 400, elapsed: 300, command: '/bin/zsh -lc cargo build' };
  const cargo = { pid: 402, ppid: 401, elapsed: 299, command: 'cargo build' }, rustc = { pid: 403, ppid: 402, elapsed: 1, command: 'rustc --crate-name a' };
  assert.equal(commandName(sandbox, [sandbox, zsh, cargo, rustc]), 'cargo build', 'Codex on macOS: through sandbox-exec and the shell');
  assert.equal(commandName(zsh, [zsh]), 'cargo build', 'the -c text when nothing runs under it');
  const make = { pid: 500, ppid: 100, elapsed: 60, command: 'make -j4' };
  assert.equal(commandName(make, [make, { pid: 501, ppid: 500, elapsed: 1, command: 'cc1 a.c' }]), 'make -j4', 'not a wrapper: its own name');
});

test('a real command under this process is found with its elapsed time and an idle CPU sample', { skip: process.platform === 'win32' && 'no ps' }, async t => {
  const startedAt = new Date().toISOString();
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });t.after(() => child.kill('SIGKILL'));
  await new Promise(resolve => setTimeout(resolve, 300));
  const snapshot = await runProcesses(process.pid, { startedAt, sampleMs: 300, helperWindowMs: 0 });
  const sleeper = snapshot.commands.find(c => c.pid === child.pid);
  assert.ok(sleeper, JSON.stringify(snapshot.commands.slice(0, 5)));assert.match(sleeper.command, /sleep 30/);
  assert.ok(sleeper.cpuDeltaSec < 0.05 && !sleeper.changed, 'sleeping uses no CPU');assert.equal(typeof sleeper.elapsedSec, 'number');
});

test('the live card names a running command by what it runs, and goes back to the tool name once it ended', () => {
  const step = (seq, status) => ({ seq, type: 'tool', payload: { text: 'run_command', item: { id: 'agy:c:2', type: 'tool_call', name: 'run_command', arguments: { CommandLine: 'python3 compare.py --samples 50\nsecond line' }, status } } });
  assert.equal(mergeLiveEvents(null, [step(1, 'inProgress')]).text, 'Running: python3 compare.py --samples 50', 'Agy keeps the command in CommandLine');
  assert.equal(mergeLiveEvents(null, [step(1, 'inProgress'), step(2, 'completed')]).text, 'run_command…');
  assert.equal(mergeLiveEvents(null, [step(1, 'inProgress'), step(2, 'declined')]).text, 'run_command…', 'a declined command (Codex) ended too');
  const claude = { seq: 1, type: 'tool', payload: { text: 'Bash', item: { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } } } };
  assert.equal(mergeLiveEvents(null, [claude]).text, 'Running: npm test');
  assert.equal(mergeLiveEvents(null, [{ seq: 1, type: 'tool', payload: { text: 'Read', item: { name: 'Read', input: { file_path: '/xxxxx/a.md' } } } }]).text, 'Read…', 'tools that run no command keep their name');
});
