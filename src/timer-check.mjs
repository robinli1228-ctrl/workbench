import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { agentProcessEnv } from './agent-bridge.mjs';

/**
 * A condition timer ("wb timer create" with type "when") waits for something outside the chat: CI finishing, a deploy, a long
 * job. Home asks the role's device to run the role's check command in the run's folder every few minutes; no model runs and no
 * tokens are spent. The timer wakes the role once, when the condition is met, when it expires, or when the command cannot run.
 */
export const CONDITION_LIMITS = Object.freeze({
  commandChars: 2000, timeoutMs: 30000, outputBytes: 4096, totalOutputBytes: 16 * 1024 * 1024,
  everyMinutes: { min: 1, max: 60, default: 2 }, expiresInMinutes: { min: 5, max: 1440, default: 360 },
  perChat: 5, firesPerHour: 12, rearms: 3, roleWakes: 6
});
export const CONDITION_UNTIL = Object.freeze(['success', 'failure', 'change']);
/** Exit codes a shell uses for a command it could not find or run: retrying will not help. */
const UNRUNNABLE = new Set([126, 127]);
/** After the shell exits (or is stopped), this long is left for the last output; background leftovers are then stopped. */
const DRAIN_MS = 250;

/**
 * The check runs with the Worker's own rights, so only a role that already has them may set one: device scope, or a CLI
 * without a sandbox (a Codex role without a scope runs in its legacy sandbox unless its mode is danger-full-access), and never
 * a read-only role.
 */
export function fullDeviceRole({ runtime, permissionScope = null, mode = null } = {}) {
  if (mode === 'read-only') return false;
  if (permissionScope) return permissionScope === 'device';
  return runtime !== 'codex' || mode === 'danger-full-access';
}

/** Terminal colour codes and other control characters would reach the model's prompt (a NUL even stops some CLIs starting). */
export const cleanOutput = text => String(text || '').replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');

/**
 * Runs one check on the Worker with /bin/sh, stderr merged into stdout so the order is stable. The command has its own process
 * group: when the shell exits, or after the time limit, or once the output passes 16 MB, the group is stopped and the result is
 * returned without waiting for anything that escaped it. Output is hashed whole (for "change"); only the last bytes are kept.
 * A folder or spawn problem is returned as `error` (never thrown), so Home can tell it from a lost reply.
 */
export function runTimerCheck({ command, cwd, timeoutMs = CONDITION_LIMITS.timeoutMs, maxBytes = CONDITION_LIMITS.outputBytes,
  totalBytes = CONDITION_LIMITS.totalOutputBytes, env = process.env } = {}) {
  return new Promise(resolve => {
    const started = Date.now(), hash = createHash('sha256');
    let tail = Buffer.alloc(0), bytes = 0, timedOut = false, tooLarge = false, settled = false, exited = null, child = null, timer = null, drain = null;
    const stopGroup = () => { if (!child?.pid) return; try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
    const finish = value => {
      if (settled) return; settled = true; clearTimeout(timer); clearTimeout(drain); stopGroup();
      resolve({ ...value, durationMs: Date.now() - started });
    };
    const result = () => tooLarge ? { error: 'output_too_large', message: `${bytes}` }
      : { exitCode: typeof exited?.code === 'number' ? exited.code : null, signal: exited?.signal || null, timedOut,
        output: cleanOutput(tail.toString('utf8').replace(/^\uFFFD+/, '')), outputHash: hash.digest('hex'), bytes };
    // result() digests the hash, so it is built once, by whichever of close / drain / limit comes first.
    const done = () => { if (!settled) finish(result()); };
    const settle = () => { if (!drain) drain = setTimeout(done, DRAIN_MS); };
    try {
      child = spawn('/bin/sh', ['-c', `exec 2>&1\n${command}`], { cwd, env: agentProcessEnv(env, {}), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (error) { finish({ error: 'spawn_failed', message: String(error?.message || error).slice(0, 500) }); return; }
    timer = setTimeout(() => { timedOut = true; stopGroup(); settle(); }, timeoutMs);
    const take = chunk => {
      if (settled) return;
      bytes += chunk.length; hash.update(chunk);
      tail = Buffer.concat([tail, chunk]); if (tail.length > maxBytes) tail = tail.subarray(tail.length - maxBytes);
      if (bytes > totalBytes && !tooLarge) { tooLarge = true; stopGroup(); settle(); }
    };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', error => finish({ error: 'spawn_failed', message: String(error?.message || error).slice(0, 500) }));
    child.on('exit', (code, signal) => { exited = { code, signal }; settle(); });
    child.on('close', (code, signal) => { exited ||= { code, signal }; done(); });
  });
}

/**
 * What one check result means for the timer: `fire` (condition met), `error` (the command cannot run: tell the role and stop),
 * or `wait` (check again later). "change" compares a successful check's output with the first successful check's.
 */
export function conditionOutcome(until, result, baselineHash = null) {
  if (!result || result.error) return 'error';
  if (UNRUNNABLE.has(result.exitCode)) return 'error';
  if (result.timedOut) return 'wait';
  if (until === 'success') return result.exitCode === 0 ? 'fire' : 'wait';
  if (until === 'failure') return result.exitCode !== 0 ? 'fire' : 'wait';
  // Only successful checks are compared, so a network blip or a failing first check is not "a change".
  return result.exitCode === 0 && baselineHash && result.outputHash !== baselineHash ? 'fire' : 'wait';
}
