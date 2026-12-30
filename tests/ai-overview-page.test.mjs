// The phone's AI overview: what its entry counts, how times read, and when the page asks Home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { agoText, clockText, workingCount } from '../public/ai-overview.js';

const read = name => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

test('the entry counts chats and sessions with work, not runs', () => {
  const run = (id, chat) => ({ id: `run:${id}`, conversationIds: [chat], nodeId: 'n1', runtime: 'codex', sessionId: `s${id}` }), turn = (id, session) => ({ id: `native:${id}`, conversationIds: [], nodeId: 'n1', runtime: 'claude', sessionId: session });
  assert.equal(workingCount(undefined), 0);
  assert.equal(workingCount([run(1, 'a'), run(2, 'a'), run(3, 'b')]), 2, 'two roles in one chat are one');
  assert.equal(workingCount([turn(1, 'x'), turn(2, 'x'), turn(3, 'y'), run(1, 'a')]), 3);
});

test('times read as a clock while working and as an age afterwards', () => {
  assert.deepEqual([0, 65_000, 3_845_000, -5000].map(clockText), ['0:00', '1:05', '1:04:05', '0:00']);
  const now = Date.parse('2026-12-29T12:00:00Z'), ago = minutes => agoText(new Date(now - minutes * 60_000).toISOString(), now);
  assert.deepEqual([0, 5, 59, 60, 300].map(ago), ['Just now', '5 min ago', '59 min ago', '1 h ago', '5 h ago']);
  assert.match(ago(3000), /\d/); assert.equal(agoText(null, now), '');
});

test('the phone shows the overview in place of the remote desktop, and nothing is asked while it is closed', async () => {
  const [page, css, script, app] = await Promise.all(['public/index.html', 'public/styles.css', 'public/ai-overview.js', 'public/app.js'].map(read));
  assert.match(page, /id="show-ai-overview"/); assert.match(app, /aiOverview\.update\(\)/);
  assert.match(css, /^#show-ai-overview \{ display: none; \}$/m, 'no entry on a wide page');
  const phone = css.slice(css.indexOf('#show-ai-overview { display: none; }')).split('\n}\n')[0];
  assert.match(phone, /@media \(max-width: 760px\)/); assert.match(phone, /#show-ai-overview \{ display: flex; \}/); assert.match(phone, /#show-remote-desktop \{ display: none; \}/);
  assert.equal(script.split("api('/api/ai-overview')").length, 2, 'one place asks');
  assert.match(script, /clearInterval\(timer\); clearInterval\(ticker\)/); assert.match(script, /if \(!open \|\| !dialog\) return;/);
  assert.match(script, /now !== signature && !document\.hidden/, 'a hidden page asks nothing');
  assert.match(css, /body:not\(\[data-mobile-panel="projects"\]\), body:has\(> #ai-overview\[open\]\)\) #show-ai-overview \* \{ animation: none !important; \}/, 'the entry is still while out of sight');
});

test('the overview CSS moves and fades cards and strips without layout on every frame', async () => {
  const css = await read('public/styles.css'), block = css.slice(css.indexOf('#show-ai-overview { display: none; }')), frames = [...block.matchAll(/@keyframes [\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];
  assert.ok(frames.length > 15);
  for (const [whole, body] of frames) for (const [, rules] of body.matchAll(/\{([^{}]*)\}/g)) for (const rule of rules.split(';').filter(r => r.trim())) assert.match(rule.trim(), /^(transform|opacity|animation-timing-function):/, whole.slice(0, 80));
});

test('every robot reaches the state of its row, and the state answers on the same clock', async () => {
  const { WORKING, RESTING, lane, end, robot, robotColors, attachProps } = await import('../public/ai-robots.js'), css = await read('public/styles.css');
  const colors = new Set([...robotColors().matchAll(/ id="([\w-]+)"/g)].map(m => m[1])), seconds = pattern => [...css.matchAll(new RegExp(`${pattern}[^{}]*\\{[^}]*animation:[\\w-]+ ([\\d.]+)s`, 'g'))].map(m => Number(m[1]));
  for (const pose of [...WORKING, ...RESTING, 'ask', 'throw', 'cheer', 'moon']) for (const tone of ['bench', 'codex', 'buddy']) {
    const drawn = robot(pose, tone) + lane(pose) + end(pose, tone); assert.doesNotMatch(drawn, /undefined|NaN/, pose);
    for (const [, id] of drawn.matchAll(/url\(#([\w-]+)\)/g)) assert.ok(colors.has(id), `${pose}: ${id}`);
  }
  for (const pose of [...WORKING, ...RESTING, 'ask']) {
    const sent = /class="((?:go|at)-\w+)/.exec(lane(pose) + end(pose, 'codex'))?.[1];
    // The hand, the far end and the prop now share one SVG for these three poses.
    if (['coffee', 'fish', 'bubble'].includes(pose)) {
      const slot = { getBoundingClientRect: () => ({ left: 240, y: 0, height: 32 }) };
      for (const model of ['panda', 'hare', 'human', 'ox', 'fox']) {
        const gear = { querySelectorAll() {
          return [...this.innerHTML.matchAll(/data-motion="([^"]+)"/g)].map(([, motion]) => ({
            dataset: { motion }, animate: (frames, options) => ({ frames, ...options })
          }));
        } };
        const effects = attachProps({ model, pose, gear, node: { ...slot, querySelector: () => slot },
          robot: { querySelector: () => ({ getAnimations: () => [] }) } });
        const answers = seconds(`\\[data-pose="${pose}"\\] \\.ai-check`);
        assert.ok(answers.length && effects.length, pose);
        for (const effect of effects) {
          assert.equal(effect.duration, answers[0] * 1000, pose);
          assert.doesNotMatch(JSON.stringify(effect.frames), /undefined|NaN/, model + ' ' + pose);
        }
      }
      continue;
    }
    assert.ok(sent, pose);
    const way = seconds(`\\.${sent}\\b`)[0], answers = seconds(`\\[data-pose="${pose}"\\] \\.ai-(?:mark|check|word)`);
    assert.ok(way && answers.length, `${pose}: the state moves`);
    for (const each of answers) assert.ok([way / each, each / way].some(n => Math.abs(n - Math.round(n)) < 0.001), `${pose}: ${way} s and ${each} s keep together`);
  }
});
