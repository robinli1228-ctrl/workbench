// The file a turn's wb commands read: it carries what the shell of a kept-alive CLI may not hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTurnContext, writeTurnContext } from '../src/turn-context.mjs';

test('wb speaks the language of the turn, also in a shell that was given none', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-turn-')), path = join(dir, 'turn-context.json'), run = promisify(execFile);
  const wb = async (argv, env = {}) => (await run(process.execPath, ['src/wb-cli.mjs', ...argv], { env: { PATH: process.env.PATH, WB_TURN_CONTEXT: path, ...env } })).stdout;
  try {
    await writeTurnContext(path, { WB_RUN_ID: 'run-1', WB_BRIDGE: dir, WB_LANGUAGE: 'zh' });
    assert.equal(JSON.parse(await readFile(path, 'utf8')).WB_LANGUAGE, 'zh');
    const env = { WB_TURN_CONTEXT: path }; loadTurnContext(env); assert.equal(env.WB_LANGUAGE, 'zh');
    assert.match(await wb(['help']), /\u5de5\u4f5c\u53f0/); assert.match(await wb(['help', 'sync']), /\u8de8\u8bbe\u5907/);
    // The assistant's own help as well, and the turn decides over what the shell holds.
    await writeTurnContext(path, { WB_RUN_ID: 'run-1', WB_BRIDGE: dir, WB_LANGUAGE: 'zh', WB_PLATFORM_ASSISTANT: '1' });
    assert.match(await wb(['help'], { WB_LANGUAGE: 'en' }), /\u52a9\u624b\u7684 wb \u547d\u4ee4/);
    // A turn file from before the language was kept leaves the shell's own.
    await writeFile(path, JSON.stringify({ WB_RUN_ID: 'run-1', WB_BRIDGE: dir }));
    const old = { WB_TURN_CONTEXT: path, WB_LANGUAGE: 'zh' }; loadTurnContext(old); assert.equal(old.WB_LANGUAGE, 'zh');
    assert.match(await wb(['help'], { WB_LANGUAGE: 'zh' }), /\u5de5\u4f5c\u53f0/); assert.match(await wb(['help']), /wb discuss peers/);
    assert.doesNotMatch(await wb(['help']), /\u5de5\u4f5c\u53f0/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
