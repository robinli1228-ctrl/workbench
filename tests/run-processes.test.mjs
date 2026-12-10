// A quiet turn's silence alert says what is actually running: the command under the CLI, how long, and whether it used CPU
// in a short sample (still working / idle, waiting for input or a network answer / stopped). The live card names a running
// command by what it runs, not only by the tool ("run_command").
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { psSeconds, parsePs, maskCommand, runProcesses, silentRunDetail } from '../src/run-processes.mjs';
import { mergeLiveEvents } from '../public/room.js';

test('ps time fields and lines parse on procps and BSD ps; secret arguments are masked', () => {
  assert.equal(psSeconds('05:03'), 303);assert.equal(psSeconds('01:02:03'), 3723);assert.equal(psSeconds('1-02:03:04'), 93784);
  assert.equal(psSeconds('0:01.50'), 1.5, 'macOS CPU time has hundredths');assert.equal(psSeconds(''), null);assert.equal(psSeconds('x:y'), null);
  assert.deepEqual(parsePs('  100     1    14:20 00:00:03 Ss   agy -p run it\n 300   100    00:05 00:00:01 R+   python3 compare.py --samples 50\nbad line\n'), [
    { pid: 100, ppid: 1, elapsed: 860, cpu: 3, stat: 'Ss', command: 'agy -p run it' },
    { pid: 300, ppid: 100, elapsed: 5, cpu: 1, stat: 'R+', command: 'python3 compare.py --samples 50' }]);
  assert.equal(maskCommand('curl -H "Authorization: Bearer abc.def" --api-key sk-123 https://xxxxx token=zzz'), 'curl -H "Authorization: Bearer *** --api-key *** https://xxxxx token=***');
});

test('the newest command under the CLI comes first, with its CPU sample; a gone CLI and Windows say so', async () => {
  const rows = [
    { pid: 100, ppid: 1, elapsed: 900, cpu: 10, stat: 'S', command: 'agy -p' },
    { pid: 200, ppid: 100, elapsed: 890, cpu: 1, stat: 'S', command: 'node mcp-server.js' },
    { pid: 300, ppid: 100, elapsed: 840, cpu: 2, stat: 'S', command: 'bash -c python3 compare.py' },
    { pid: 301, ppid: 300, elapsed: 839, cpu: 50, stat: 'R', command: 'python3 compare.py --samples 50' },
    { pid: 999, ppid: 1, elapsed: 5, cpu: 0, stat: 'S', command: 'unrelated' }];
  let round = 0;
  const cpu = pid => ({ 200: 1, 300: 2, 301: round ? 51.5 : 50 })[pid];
  const snapshot = await runProcesses(100, { platform: 'linux', list: async () => rows, cpu: async pid => cpu(pid), sleep: async () => { round = 1; } });
  assert.deepEqual(snapshot.processes.map(p => [p.pid, p.leaf, p.cpuDeltaSec]), [[301, true, 1.5], [200, true, 0], [300, false, 0]], 'leaves first, newest first; the CLI and other processes left out');
  assert.match(silentRunDetail(snapshot), /still running \(14 min, using CPU\): python3 compare\.py --samples 50/);
  const idle = await runProcesses(100, { platform: 'linux', list: async () => rows, cpu: async pid => ({ 200: 1, 300: 2, 301: 50 })[pid], sleep: async () => {} });
  assert.match(silentRunDetail(idle), /not using CPU now; it may be waiting for input or a network answer: python3 compare\.py/);
  assert.match(silentRunDetail({ supported: true, running: true, processes: [{ pid: 1, leaf: true, elapsedSec: 600, stat: 'T', command: 'git commit', cpuDeltaSec: 0 }] }), /stopped .*: git commit/);
  assert.match(silentRunDetail({ supported: true, running: true, processes: [] }), /no command is; it may be waiting for the model/);
  assert.deepEqual(await runProcesses(100, { platform: 'linux', list: async () => rows.filter(r => r.pid !== 100), sleep: async () => {} }), { supported: true, running: false });
  assert.match(silentRunDetail({ supported: true, running: false }), /CLI process is gone/);
  assert.deepEqual(await runProcesses(100, { platform: 'win32' }), { supported: false });assert.equal(silentRunDetail({ supported: false }), null, 'the plain alert stays');
});

test('a real command under this process is found with its elapsed time and an idle CPU sample', { skip: process.platform === 'win32' && 'no ps' }, async t => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });t.after(() => child.kill('SIGKILL'));
  await new Promise(resolve => setTimeout(resolve, 300));
  const snapshot = await runProcesses(process.pid, { sampleMs: 300 });
  const sleeper = snapshot.processes.find(p => p.pid === child.pid);
  assert.ok(sleeper, JSON.stringify(snapshot.processes.slice(0, 5)));assert.match(sleeper.command, /sleep 30/);
  assert.ok(sleeper.cpuDeltaSec !== null && sleeper.cpuDeltaSec < 0.05, 'sleeping uses no CPU');assert.equal(typeof sleeper.elapsedSec, 'number');
});

test('the live card names a running command by what it runs, and goes back to the tool name once it ended', () => {
  const step = (seq, status) => ({ seq, type: 'tool', payload: { text: 'run_command', item: { id: 'agy:c:2', type: 'tool_call', name: 'run_command', arguments: { CommandLine: 'python3 compare.py --samples 50\nsecond line' }, status } } });
  assert.equal(mergeLiveEvents(null, [step(1, 'inProgress')]).text, 'Running: python3 compare.py --samples 50', 'Agy keeps the command in CommandLine');
  assert.equal(mergeLiveEvents(null, [step(1, 'inProgress'), step(2, 'completed')]).text, 'run_command…');
  const claude = { seq: 1, type: 'tool', payload: { text: 'Bash', item: { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } } } };
  assert.equal(mergeLiveEvents(null, [claude]).text, 'Running: npm test');
  assert.equal(mergeLiveEvents(null, [{ seq: 1, type: 'tool', payload: { text: 'Read', item: { name: 'Read', input: { file_path: '/xxxxx/a.md' } } } }]).text, 'Read…', 'tools that run no command keep their name');
});
