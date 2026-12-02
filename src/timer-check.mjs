import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { agentProcessEnv } from './agent-bridge.mjs';

/**
 * A condition timer ("wb timer create" with type "when") waits for something outside the chat: CI finishing, a deploy, a long
 * job. Home asks the role's device to run the role's check command in the run's folder every few minutes; no model runs and no
 * tokens are spent. The timer wakes the role once, when the condition is met, when it expires, or when the command cannot run.
 */
export const CONDITION_LIMITS = Object.freeze({
  commandChars: 2000, timeoutMs: 30000, outputBytes: 4096,
  everyMinutes: { min: 1, max: 60, default: 2 }, expiresInMinutes: { min: 5, max: 1440, default: 360 },
  perChat: 5, firesPerHour: 12, rearms: 3
});
export const CONDITION_UNTIL = Object.freeze(['success', 'failure', 'change']);
/** Exit codes a shell uses for a command it could not find or run: retrying will not help. */
const UNRUNNABLE = new Set([126, 127]);

/**
 * Runs one check on the Worker. The command runs in its own process group so a timeout also stops what it started; output is
 * stdout and stderr together, hashed whole (for "change") with only the last bytes kept. A folder or spawn problem is returned
 * as `error` (never thrown), so Home can tell it from a lost reply.
 */
export function runTimerCheck({ command, cwd, timeoutMs = CONDITION_LIMITS.timeoutMs, maxBytes = CONDITION_LIMITS.outputBytes,
  env = process.env, shell = env.SHELL || '/bin/sh' } = {}) {
  return new Promise(resolve => {
    const started = Date.now(), hash = createHash('sha256');
    let tail = Buffer.alloc(0), bytes = 0, timedOut = false, settled = false, child;
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer); resolve({ ...value, durationMs: Date.now() - started }); };
    try {
      child = spawn(shell, ['-c', command], { cwd, env: agentProcessEnv(env, {}), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (error) { finish({ error: 'spawn_failed', message: String(error?.message || error).slice(0, 500) }); return; }
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, timeoutMs);
    const take = chunk => {
      bytes += chunk.length; hash.update(chunk);
      tail = Buffer.concat([tail, chunk]); if (tail.length > maxBytes) tail = tail.subarray(tail.length - maxBytes);
    };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', error => finish({ error: 'spawn_failed', message: String(error?.message || error).slice(0, 500) }));
    child.on('close', (code, signal) => finish({ exitCode: typeof code === 'number' ? code : null, signal: signal || null, timedOut,
      output: tail.toString('utf8').replace(/^�+/, ''), outputHash: hash.digest('hex'), bytes }));
  });
}

/**
 * What one check result means for the timer: `fire` (condition met), `error` (the command cannot run: tell the role and stop),
 * or `wait` (check again later). "change" compares with the first successful check's output.
 */
export function conditionOutcome(until, result, baselineHash = null) {
  if (!result || result.error) return 'error';
  if (UNRUNNABLE.has(result.exitCode)) return 'error';
  if (result.timedOut) return 'wait';
  if (until === 'success') return result.exitCode === 0 ? 'fire' : 'wait';
  if (until === 'failure') return result.exitCode !== 0 ? 'fire' : 'wait';
  return baselineHash && result.outputHash !== baselineHash ? 'fire' : 'wait';
}
