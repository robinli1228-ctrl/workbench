/**
 * The AI overview plays pre-rendered WebP strips with inline SVG props. A robot interacts with the state at the end of
 * its row: code, a ball, a tap through a portal or the robot itself while a session works; a cup, a fish, bubbles, a beat
 * or a snore when it rests; a knock on the glass while it waits for an answer; the check itself when it has just finished.
 * styles.css moves them, robot, lane and state on one clock. Loaded when the overview opens.
 */
/** Light, main, dark and deepest shade of each robot. */
const TONE = {
  bench: ['#b4ccff', '#5583f6', '#2450d8', '#14308f'], codex: ['#c3cbdf', '#7a88a9', '#444f6e', '#29324c'], buddy: ['#a2f5d8', '#36cf9e', '#0f9a6f', '#07634a'],
  hero: ['#d3d8ff', '#949dfa', '#5c68ec', '#373fb0'], rest: ['#b9fae3', '#58deb3', '#1fae82', '#0d735a'],
};
const R = (x, y, w, h, r, f, m = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${m}/>`;
const C = (x, y, r, f, m = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${m}/>`;
const E = (x, y, rx, ry, f, m = '') => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${f}" ${m}/>`;
const P = (d, f, m = '') => `<path d="${d}" fill="${f}" ${m}/>`;
const L = (d, s, w = 2, m = '') => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${m}/>`;
/** A part styles.css moves; with a point, it turns around that point of the drawing. */
const G = (name, inner, at) => `<g class="robot-${name}"${at ? ` style="transform-box:view-box;transform-origin:${at[0]}px ${at[1]}px"` : ''}>${inner}</g>`;
const crew = ['ox', 'human', 'fox', 'hare', 'panda'];
export const quadruped = model => model === 'ox' || model === 'fox';
/** A stable shuffle by conversation, independent of the row's position, title, app and current job. */
export function robotFor(id) {
  let hash = 2166136261;
  for (const c of String(id)) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
  return crew[(hash >>> 0) % crew.length];
}

// Only the visible action is fetched. All instances of a model doing the same thing share one image.
const seconds = { type: 1.6, kick: 2.8, portal: 3.2, rocket: 2.6, ask: 3, sleep: 6, coffee: 6, music: 1.48, fish: 6.4, bubble: 5.6, throw: .8, cheer: 1.26, leap: 1.5, charge: 2.56 };
const motion = { type: 'tap', kick: 'lean', rocket: 'lift', ask: 'knock', sleep: 'breath', coffee: 'bob', music: 'dance', fish: 'bob', bubble: 'blow', throw: 'heave', cheer: 'jump', moon: 'swing' };
const art = content => `<svg viewBox="0 0 64 64" aria-hidden="true">${content}</svg>`;

/** A strip moves inside a clipped square; the full figure and the original props have separate clocks. */
export function strip(pose, model) {
  const action = pose === 'moon' ? 'sleep' : pose;
  return `<span class="crew-strip crew-${action}" style="--period:${seconds[action]}s"><img alt="" draggable="false" decoding="async" data-strip="/ai-crew/${model}-${action}.webp"></span>`;
}

export function robot(pose, tone, model = tone === 'rest' ? 'panda' : 'human') {
  const figure = strip(pose, model);
  const fourFeet = quadruped(model);
  const behind = pose === 'portal' ? art(portal(model)) : '';
  const front = props[pose]?.(fourFeet) || '';
  const base = pose === 'moon' ? '' : '<span class="robot-shadow"></span>';
  const body = pose === 'music' ? `<span class="robot-bounce">${figure}</span>` : figure;
  return `<span class="robot model-${model}${fourFeet ? ' quadruped' : ''}" aria-hidden="true">${base}<span class="crew-motion robot-${motion[pose] || 'still'}">${behind}${body}${front && art(front)}</span></span>`;
}

const mug = R(47, 40.4, 13.4, 13.6, 3.6, 'url(#robot-mug)') + L('M60.2 43.4q5.2.4 4.4 4.6t-5.2 3.4', '#d98a4a', 2.3) + E(53.7, 41.4, 6.3, 1.9, '#fff', 'fill-opacity=".8"') + E(53.7, 41.6, 5.3, 1.4, '#6b3a1d') + P('M53.7 50.4q-3-1.9-3-3.9 0-1.6 1.5-1.6 1 0 1.5 1 .5-1 1.5-1 1.5 0 1.5 1.6 0 2-3 3.9Z', '#fff', 'fill-opacity=".92"');
// The strip supplies the limb. Only the opening goes behind it, on the ground for hooves and paws.
function portal(model) {
  const floor = quadruped(model);
  const [x, y, w, h] = floor ? [39, model === 'fox' ? 56 : 58, 13, 4] : [model === 'hare' ? 54 : 58, 29, 4, 11];
  return G('gate', E(x, y, w + 2, h + 2, '#a77bff', 'fill-opacity=".32"')
    + E(x, y, w, h, 'url(#robot-void)', 'stroke="#b18aff" stroke-width="1.4"')
    + E(x, y, w - 1.4, h - 1, 'none', 'stroke="#ebddff" stroke-width=".7"')
    + C(x + w, y - h, .9, '#ffd968') + C(x - w, y + h, .8, '#fff'));
}
const props = {
  type: () => G('lap', R(14.4, 42.4, 35.2, 17.4, 3.4, 'url(#robot-metal)', 'stroke="#a5b0d4" stroke-width=".7"') + R(16, 44, 32, 14.2, 2.4, 'none', 'stroke="#fff" stroke-opacity=".8" stroke-width=".7"') + C(32, 50.8, 4.4, '#cdd5ee') + G('key', C(32, 50.8, 4.4, '#86ecff')) + L('M29.9 49.1l1.8 1.7-1.8 1.7M32.9 52.6h1.8', '#3f4bc4', 1.1) + R(9.4, 59, 45.2, 3.4, 1.7, 'url(#robot-metal)', 'stroke="#a5b0d4" stroke-width=".6"') + R(27.4, 59, 9.2, 1.1, .5, '#8f9ac2')),
  rocket: () => G('puff', C(22, 60, 4, '#fff') + C(32, 61, 4.6, '#fff') + C(42, 60, 4, '#fff')) + G('burn', G('flame', P('M17 55h6.4l-3.2 9.5Z', 'url(#robot-flame)') + P('M40.6 55H47l-3.2 9.5Z', 'url(#robot-flame)'))),
  ask: floor => [1, 2, 3].map(n => `<g class="robot-wave w${n}">${C(floor ? 39 : 48, floor ? 55 : 26, 7, 'none', 'stroke="#e08a1e" stroke-width="1.4"')}</g>`).join('') + G('say', P('M46.4 1.6h11.2q4 0 4 4v6q0 4-4 4h-6.8l-4.6 4.2.6-4.4q-4.4-.2-4.4-3.8v-6q0-4 4-4Z', '#fff', 'stroke="#f09a2a" stroke-width="1.5"') + L('M49.4 6.4q.2-2.6 2.8-2.6 2.7 0 2.7 2.4 0 1.6-2.7 2.8v.9', '#d9780c', 1.9) + C(52.2, 12.4, 1.2, '#d9780c'), [46, 19]),
  sleep: () => `<g transform="translate(46 32)">${G('bubble', C(4.4, 1, 5.4, 'url(#robot-soap)', 'stroke="#8fd3f7" stroke-width=".8"') + E(6, -1.2, 1.5, 1, '#fff', 'transform="rotate(-30)"') + C(2.6, 3.4, .6, '#fff'))}${G('pop', L('M11 1h3M7-6l1.8-2.8M7 8l1.8 2.8M12-4l2.4-1.6M12 6l2.4 1.6', '#6fbdec', 1.5))}</g>`,
  coffee: floor => G(floor ? 'nudge' : 'sip', (floor ? L('M53 42l-3-5-7-1', '#4b7991', 1.8) : '') + G('steam', L('M51.6 37.4q-2-3 0-5.4t0-5', '#8f9bbf', 1.6) + L('M56.4 37.4q-2-3 0-5.4t0-5', '#8f9bbf', 1.6)) + mug),
  fish: floor => (floor ? G('stand', L('M35 61h12M36 60l5-7 5 7', '#435479', 2.3) + C(41, 53, 3, 'url(#robot-metal)')) : '') + G('rod', L('M41 53Q53 36 63 11', '#5b3a24', 2.2) + L('M41 53Q53 36 63 11', '#a8703f', 1.1) + L('M39.4 55.4L44 48.6', '#2f3550', 3.2) + C(45.8, 48.4, 2.5, 'url(#robot-metal)', 'stroke="#6c7a91" stroke-width=".7"') + C(45.8, 48.4, .8, '#39435f'), [41, 53]) + G('pail', P('M47 53.6h11l-1.4 8.2q-.2 1-1.4 1h-5.4q-1.2 0-1.4-1Z', 'url(#robot-metal)', 'stroke="#8f9ac2" stroke-width=".7"') + E(52.5, 53.8, 5.5, 1.6, '#4db5e6') + E(51.4, 53.6, 2, .5, '#fff', 'fill-opacity=".7"') + L('M47.4 53.4Q52.5 46.6 57.6 53.4', '#8f9ac2', .8) + L('M48.2 58.4h8.6', '#8f9ac2', .7)),
  bubble: floor => floor ? G('film', C(54, 39, 3.5, 'url(#robot-soap)', 'stroke="#6fbdec" stroke-width=".7"')) : R(13.4, 47.4, 7.4, 10.4, 2, 'url(#robot-soap)', 'stroke="#6fbdec" stroke-width=".8"') + R(13.8, 51.4, 6.6, 6, 1.6, '#ff8fb5') + R(14.4, 45.4, 5.4, 2.6, 1, '#fff', 'stroke="#c3cbea" stroke-width=".5"') + L('M51.6 44L55 34.6', '#e0567f', 1.5) + G('film', C(56.4, 30.4, 4, 'url(#robot-soap)')) + C(56.4, 30.4, 4, 'none', 'stroke="#e0567f" stroke-width="1.5"'),
  moon: () => P('M8 30A25 25 0 1 0 52 44 21 21 0 0 1 8 30Z', 'url(#robot-moon)') + C(15, 44, 2.6, '#e2ae55', 'fill-opacity=".5"') + C(22, 51.6, 1.8, '#e2ae55', 'fill-opacity=".5"') + C(32, 54, 2.3, '#e2ae55', 'fill-opacity=".45"') + C(42.4, 51.4, 1.3, '#e2ae55', 'fill-opacity=".5"') + L('M9.4 35A24 24 0 0 0 22 54', '#fff', 1.4, 'stroke-opacity=".55"') + '<g class="robot-z" font-family="system-ui,sans-serif" font-weight="800" fill="currentColor"><text x="50" y="13" font-size="9">z</text><text x="50" y="13" font-size="11">z</text><text x="50" y="13" font-size="13">Z</text></g>',
};

/**
 * What travels between a robot and its state. Each <i> is as wide as the way, so moving it by its own width carries what it
 * holds (<b>) from one end to the other on a row of any width; <b> adds height and spin.
 */
const small = (w, h, inner) => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${inner}</svg>`, go = (name, inner, n = 1) => `<i class="go-${name} n${n}"><b>${inner}</b></i>`;
const tag = (d, f) => small(19, 15, R(.5, .5, 18, 14, 4.4, f) + R(1, 1, 17, 6, 3.6, '#fff', 'fill-opacity=".22"') + L(d, '#fff', 1.7));
const SOAP = [16, 12, 20, 20].map(size => `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true">${C(10, 10, 9, 'url(#robot-soap)', 'stroke="#7cc8f2" stroke-width=".9"') + E(13, 5.8, 2.6, 1.5, '#fff', 'transform="rotate(34 13 5.8)"') + C(6.2, 14, .9, '#fff') + L('M4.4 8.4Q5 5.4 7.6 4', '#ff9ecb', 1, 'stroke-opacity=".7"')}</svg>`);
const LANE = {
  type: go('code', tag('M6.8 4.2L4 7.5l2.8 3.3M12.2 4.2L15 7.5l-2.8 3.3', '#4f5bce')) + go('code', tag('M7.4 3.8q-1.8 0-1.8 1.8T4.2 7.5q1.4 0 1.4 1.9t1.8 1.8M11.6 3.8q1.8 0 1.8 1.8t1.4 1.9q-1.4 0-1.4 1.9t-1.8 1.8', '#0a93b8'), 2) + go('code', tag('M4.4 5.4h6.4M4.4 9.6h10', '#8456ea'), 3),
  kick: go('ball', small(16, 16, C(8, 8, 7.3, '#fff', 'stroke="#39435f" stroke-width="1.1"') + P('M8 4.9l3 2.2-1.2 3.5H6.2L5 7.1z', '#39435f') + L('M8 4.9V1.3M11 7.1l3.4-1.2M9.8 10.6l2.1 2.9M6.2 10.6l-2.1 2.9M5 7.1L1.6 5.9', '#39435f', 1) + P('M8 .7a7.3 7.3 0 0 1 5 12.6A9 9 0 0 0 8 .7', '#39435f', 'fill-opacity=".14"'))),
  coffee: go('cup', small(21, 17, L('M15 6.2q4.2-.2 4 2.8t-4.6 3.2', '#d98a4a', 1.9) + R(2, 3, 13.4, 12.6, 3, 'url(#robot-mug)') + E(8.7, 4, 6, 1.7, '#fff', 'fill-opacity=".8"') + E(8.7, 4.2, 5, 1.2, '#6b3a1d'))),
  music: `<i class="go-bars">${'<b></b>'.repeat(11)}</i>`,
  sleep: [1, 2, 3].map(n => go('zed', 'z', n)).join(''),
  fish: `<i class="line"></i>${go('fish', small(22, 14, P('M14.6 7L21 2.2q-1.2 4.8 0 9.6z', '#ff7a5a') + P('M7 2.6q3-3 6 .2z', '#ff7a5a') + E(8.8, 7, 8.2, 5, 'url(#robot-koi)') + C(4.6, 5.9, 1.5, '#fff') + C(4.3, 5.9, .8, '#1f2533') + L('M9.4 4.4q1.6 2.6 0 5.2M12.2 4.8q1.4 2.2 0 4.4', '#e8603f', .9)))}`,
  bubble: SOAP.map((soap, n) => go('soap', soap, n + 1)).join(''),
};
const gate = `<i class="at-gate">${small(48, 10, E(24, 5, 23, 4.6, '#a77bff', 'fill-opacity=".28"') + E(24, 5, 20, 3.4, 'url(#robot-void)', 'stroke="#b48cff" stroke-width="1.3"'))}</i>`;
const glove = t => `<i class="at-glove">${small(20, 44, L('M10 0v30', TONE[t][3], 6) + L('M10 0v30', TONE[t][2], 4) + R(5, 25, 10, 4, 1.6, '#fff', 'stroke="#b9c2dc" stroke-width=".5"') + C(10, 34.6, 7, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".9"') + L('M6.6 37.4v3M10 38.2v3.2M13.4 37.4v3', TONE[t][3], 1))}</i>`;
/** A split hoof or a paw pad echoes the contact on the left, without adding a human arm. */
function footprint(model) {
  const ox = model === 'ox';
  const pad = ox
    ? P('M11 3C6 4 2 11 2 17Q2 22 9 20L11 3ZM13 3C18 4 22 11 22 17Q22 22 15 20L13 3Z', '#096b80')
    : P('M5 17Q12 5 19 17C22 23 15 20 12 20S2 23 5 17Z', '#bc5823')
      + [[4,10],[9,6],[15,6],[20,10]].map(([x,y]) => E(x,y,2.4,3.3,'#bc5823')).join('');
  return `<i class="at-print">${small(24, 24, C(12, 12, 11.7, '#fff', 'fill-opacity=".94"') + pad)}</i>`;
}
/** What happens at the state itself, over it or around its check. */
const END = {
  portal: (t, model) => gate + (quadruped(model) ? footprint(model) : glove(t)),
  rocket: (_, model) => `<i class="at-rider">${strip('rocket', model)}</i>`,
  ask: () => `<i class="at-bang">${small(16, 16, C(8, 8, 7.2, '#ef7d1a', 'stroke="#fff" stroke-width="1.2"') + L('M8 4.2v4.2', '#fff', 2) + C(8, 11.6, 1.15, '#fff'))}</i>`,
  sleep: () => '<i class="at-zed n1">z</i><i class="at-zed n2">z</i>',
  bubble: () => `<i class="at-soap">${SOAP[3]}</i>`,
};
export const lane = pose => LANE[pose] || '';
export const end = (pose, tone, model = 'human') => END[pose]?.(tone, model) || '';
export const WORKING = ['type', 'kick', 'portal', 'rocket'], RESTING = ['sleep', 'coffee', 'music', 'fish', 'bubble'];
/** The shared gradients, once per page. */
export const robotColors = () => {
  const down = (id, stops) => `<linearGradient id="robot-${id}" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient>`, round = (id, stops, at = 'cx=".36" cy=".3" r=".8"') => `<radialGradient id="robot-${id}" ${at}>${stops}</radialGradient>`, stop = (offset, color, opacity = 1) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`;
  return `<svg class="robot-colors" width="0" height="0" aria-hidden="true"><defs>${Object.entries(TONE).map(([name, [light, main, dark]]) => down(name, stop(0, light) + stop(.42, main) + stop(1, dark))).join('')
    + down('rim', stop(0, '#fff', .85) + stop(.5, '#fff', .12) + stop(1, '#fff', .2)) + down('metal', stop(0, '#fbfcff') + stop(.5, '#dbe1f3') + stop(1, '#aab4d3'))
    + down('mug', stop(0, '#ffcf9a') + stop(1, '#f09a55')) + down('flame', stop(0, '#fff3b0') + stop(.4, '#ffb52e') + stop(1, '#ff5a36', 0)) + down('koi', stop(0, '#ffc08f') + stop(1, '#ff7f55')) + down('moon', stop(0, '#fff0c2') + stop(1, '#f7c76a'))
    + round('void', stop(0, '#3a1a86') + stop(1, '#1a0b46'), '') + round('soap', stop(0, '#fff', .75) + stop(.6, '#c4eaff', .4) + stop(1, '#8ccdf6', .65))}</defs></svg>`;
};
