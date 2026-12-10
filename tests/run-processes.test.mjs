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
    'curl -sS -H Authorization: lin_api_SECRET123 https://xxxxx': 'curl -sS -H Authorization: *** https://xxxxx',
    'curl -H "Cookie: session=abc; csrf=def" https://xxxxx': 'curl -H "Cookie: ***" https://xxxxx',
    'sshpass -p hunter2 ssh xxxxx': 'sshpass -p *** ssh xxxxx',
    'docker login -u robot -p hunter2 registry': 'docker login -u robot -p *** registry',
    'git push https://xxxxx ghp_abcdefghijklmnop1234': 'git push https://xxxxx ***',
    'mysql -h db -uroot -pS3cret app': 'mysql -h db -uroot -p*** app',
    'grep -rn password src/': 'grep -rn password src/',
    'mkdir -p build/out && npm test': 'mkdir -p build/out && npm test',
  };
  for (const [command, expected] of Object.entries(masked)) assert.equal(maskCommand(command), expected, command);
  const began = performance.now();
  for (const command of ['a.'.repeat(64_000), 'Ab1-'.repeat(32_000), `x ${'k'.repeat(100_000)}=1`]) assert.ok(maskCommand(command).length <= 200);
  assert.ok(performance.now() - began < 500, 'a huge command line is masked quickly (only its first kilobyte is looked at)');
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

test('a CLI started for the turn: what it launches before the first tool call (MCP helpers) is no command', async () => {
  const start = 1_000_000_000_000, now = start + 12 * 60_000, sec = s => Math.round((now - start) / 1000) - s, iso = s => new Date(start + s * 1000).toISOString();
  const rows = [
    { pid: 100, ppid: 1, elapsed: sec(1), cpu: 5, stat: 'S', command: 'claude -p' },
    { pid: 200, ppid: 100, elapsed: sec(3), cpu: 1, stat: 'S', command: 'node mcp-server.js' },
    { pid: 210, ppid: 100, elapsed: sec(4), cpu: 1, stat: 'S', command: 'npx -y @scope/mcp-tool' }];
  const options = { startedAt: iso(0), platform: 'linux', cpu: async () => 1, sleep: async () => {}, now: () => now };
  const names = async (extra, more = {}) => (await runProcesses(100, { ...options, ...more, list: async () => [...rows, ...extra] })).commands.map(c => c.command);
  // No tool call seen yet: what started within seconds of the CLI is a helper, a later process is a command.
  const helpers = await runProcesses(100, { ...options, list: async () => rows });
  assert.deepEqual(helpers.commands, []);assert.match(silentRunDetail(helpers), /no command is/);
  assert.deepEqual(await names([{ pid: 300, ppid: 100, elapsed: sec(60), cpu: 1, stat: 'S', command: 'npm test' }]), ['npm test']);
  // The first tool call decides: a quick first command counts even when its shell exec'd into it (no wrapper to see) ...
  const quick = { pid: 310, ppid: 100, elapsed: sec(9), cpu: 1, stat: 'S', command: 'node /usr/bin/npm test' };
  assert.deepEqual(await names([quick], { firstToolAt: iso(8) }), ['node /usr/bin/npm test']);
  assert.deepEqual(await names([quick]), [], 'without the tool call it looks like a helper');
  // ... and a helper the CLI started later, still before the first tool call, does not.
  assert.deepEqual(await names([{ pid: 320, ppid: 100, elapsed: sec(20), cpu: 1, stat: 'S', command: 'node lazy-mcp.js' }], { firstToolAt: iso(30) }), []);
});

test('a command is named as the model wrote it, through sandboxes and shell wrappers, or by the process under a shell that hides it', () => {
  const name = (head, ...rows) => commandName(head, [head, ...rows]);
  // Claude: the eval text, with variables as written (not filled in) and quoting undone, whatever runs under it.
  const claude = command => ({ pid: 300, ppid: 100, elapsed: 600, command: `/bin/bash -c source /home/xxxxx/.claude/shell-snapshots/snapshot-bash-1.sh && shopt -u extglob 2>/dev/null || true && eval ${command} \\< /dev/null && pwd -P >| /tmp/claude-1-cwd` });
  const curl = claude(`'curl -sS -H "Authorization: $LINEAR_KEY" https://xxxxx/graphql'`);
  assert.equal(name(curl, { pid: 301, ppid: 300, elapsed: 600, command: 'curl -sS -H Authorization: lin_api_SECRET123 https://xxxxx/graphql' }), 'curl -sS -H "Authorization: $LINEAR_KEY" https://xxxxx/graphql');
  const background = claude(`'npm run dev > /tmp/dev.log 2>&1 & sleep 5 && npx playwright test'`);
  assert.equal(name(background, { pid: 301, ppid: 300, elapsed: 600, command: 'npm run dev' }, { pid: 302, ppid: 300, elapsed: 595, command: 'npx playwright test' }), 'npm run dev > /tmp/dev.log 2>&1 & sleep 5 && npx playwright test', 'the whole command, not its oldest process');
  assert.equal(name(claude(`''"'"'./my tool.sh'"'"' --wait'`)), "'./my tool.sh' --wait", 'quotes inside the eval text');
  for (const command of ['$HOME/.local/bin/tool --run', '$(npm bin)/jest --ci', '${PROJECT_ROOT}/scripts/build.sh']) assert.equal(name(claude(`'${command}'`)), command, 'a command starting with a variable');
  assert.equal(name({ pid: 310, ppid: 100, elapsed: 60, command: 'bash -lc eval "$(ssh-agent -s)" && ssh-add && git fetch' }), 'eval "$(ssh-agent -s)" && ssh-add && git fetch', 'Codex: an eval inside the -c text is part of it');
  // Codex on Linux: bwrap and its seccomp helper, then the bash -lc text; on macOS sandbox-exec, then zsh -lc.
  const bwrap = { pid: 400, ppid: 100, elapsed: 300, command: 'bwrap --as-pid-1 --new-session --die-with-parent --ro-bind / / --dev /dev --perms 000 --tmpfs /tmp/codex-daemon-1 -- /usr/bin/codex-linux-sandbox --apply-seccomp-then-exec -- bash -lc cd app && cargo build' };
  const seccomp = { pid: 401, ppid: 400, elapsed: 300, command: '/usr/bin/codex-linux-sandbox --apply-seccomp-then-exec -- bash -lc cd app && cargo build' };
  assert.equal(name(bwrap, seccomp, { pid: 402, ppid: 401, elapsed: 299, command: 'cargo build' }), 'cd app && cargo build');
  assert.equal(name({ pid: 410, ppid: 100, elapsed: 300, command: 'bwrap --ro-bind / / --unshare-net' }, { pid: 411, ppid: 410, elapsed: 300, command: 'cargo test' }), 'cargo test', 'a sandbox showing no shell: its child');
  const sandbox = { pid: 420, ppid: 100, elapsed: 300, command: 'sandbox-exec -p (version 1) -- /bin/zsh -lc cargo build' };
  assert.equal(name(sandbox), 'cargo build');
  // Agy: bash -c -- <command>; Grok: the command comes on a descriptor, so the process under the wrapper names it.
  assert.equal(name({ pid: 500, ppid: 100, elapsed: 60, command: 'bash -c -- python3 compare.py | tee out.log' }), 'python3 compare.py | tee out.log');
  assert.equal(name({ pid: 510, ppid: 100, elapsed: 60, command: 'bash -l -c make test' }), 'make test');
  const grok = { pid: 600, ppid: 100, elapsed: 120, command: `bash -c IFS= builtin read -r -d '' __cursor_command <&5; exec 5<&-; snap=$(command cat <&3) && builtin eval -- "$snap" && { builtin eval "\${__CURSOR_SANDBOX_ENV_RESTORE:-}"; builtin eval "$__cursor_command"; }` };
  assert.equal(name(grok, { pid: 601, ppid: 600, elapsed: 119, command: 'pytest -x tests/' }, { pid: 602, ppid: 600, elapsed: 1, command: 'cat' }), 'pytest -x tests/');
  // Not a wrapper: its own name, not a short-lived child's.
  assert.equal(name({ pid: 700, ppid: 100, elapsed: 60, command: 'make -j4' }, { pid: 701, ppid: 700, elapsed: 1, command: 'cc1 a.c' }), 'make -j4');
  for (const command of ['envsubst < a > b', 'shellcheck run.sh', 'nicegui serve', 'timeout_test.py']) assert.equal(name({ pid: 800, ppid: 100, elapsed: 60, command }), command);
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
