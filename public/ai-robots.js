/**
 * The little robots of the AI overview, one inline SVG each, and what passes between a robot and the state at the end of
 * its row: code, a ball, a hand through a portal or the robot itself while a session works; a cup, a fish, bubbles, a beat
 * or a snore when it rests; a knock on the glass while it waits for an answer; the check itself when it has just finished.
 * styles.css moves them, robot, lane and state on one clock. Loaded when the overview opens.
 */
/** Light, main, dark and deepest shade of each robot. */
const TONE = {
  bench: ['#b4ccff', '#5583f6', '#2450d8', '#14308f'], codex: ['#c3cbdf', '#7a88a9', '#444f6e', '#29324c'], buddy: ['#a2f5d8', '#36cf9e', '#0f9a6f', '#07634a'],
  hero: ['#d3d8ff', '#949dfa', '#5c68ec', '#373fb0'], rest: ['#b9fae3', '#58deb3', '#1fae82', '#0d735a'],
};
const EYE = '#86ecff';
const R = (x, y, w, h, r, f, m = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${m}/>`;
const C = (x, y, r, f, m = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${m}/>`;
const E = (x, y, rx, ry, f, m = '') => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${f}" ${m}/>`;
const P = (d, f, m = '') => `<path d="${d}" fill="${f}" ${m}/>`;
const L = (d, s, w = 2, m = '') => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${m}/>`;
/** A part styles.css moves; with a point, it turns around that point of the drawing. */
const G = (name, inner, at) => `<g class="robot-${name}"${at ? ` style="transform-box:view-box;transform-origin:${at[0]}px ${at[1]}px"` : ''}>${inner}</g>`;
/** A rounded block with light from above, shade below and a bright edge. */
const block = (x, y, w, h, r, f) => R(x, y, w, h, r, f) + R(x, y, w, h, r, 'url(#robot-shade)') + R(x + .4, y + .4, w - .8, h - .8, r - .4, 'none', 'stroke="url(#robot-rim)" stroke-width=".8"');
const STAR = 'M0-5.4L1.5-1.5 5.4 0 1.5 1.5 0 5.4-1.5 1.5-5.4 0-1.5-1.5Z';

const eye = x => E(x, 25, 4.3, 5.6, EYE, 'fill-opacity=".16"') + R(x - 2.35, 21.2, 4.7, 7.6, 2.35, 'url(#robot-eye)') + C(x + .75, 23.2, .9, '#fff');
const ring = x => C(x, 24.8, 3.7, EYE, 'fill-opacity=".14"') + C(x, 24.8, 3.7, 'none', `stroke="${EYE}" stroke-width="1.7"`) + C(x, 24.8, 1.2, EYE);
const cheeks = E(21.6, 29.6, 1.9, 1.05, '#ff8fb5', 'fill-opacity=".62"') + E(42.4, 29.6, 1.9, 1.05, '#ff8fb5', 'fill-opacity=".62"');
const open = G('scan', G('blink', eye(26.6) + eye(37.4)));
const eyes = {
  on: open + L('M30.4 30q1.6 1.1 3.2 0', EYE, 1, 'stroke-opacity=".8"'),
  shut: L('M23.4 25.2q3.2 3 6.4 0M34.2 25.2q3.2 3 6.4 0', EYE, 2) + C(32, 30, .8, EYE, 'fill-opacity=".8"') + cheeks,
  joy: L('M23.2 27q3.4-5.6 6.8 0M34 27q3.4-5.6 6.8 0', EYE, 2.3) + L('M29.5 29.4q2.5 2.2 5 0', EYE, 1.3) + cheeks,
  wide: ring(26.6) + ring(37.4) + C(32, 30.4, 1.1, 'none', `stroke="${EYE}" stroke-width="1"`),
  blow: open + C(33, 30.2, 1.25, 'none', `stroke="${EYE}" stroke-width="1.1"`) + cheeks,
};
eyes.look = G('look', open) + L('M30.4 30q1.6 1.1 3.2 0', EYE, 1, 'stroke-opacity=".8"');
/** Two faces in one place; styles.css shows one or the other. */
eyes.wake = G('face-a', eyes.shut) + G('face-b', eyes.wide);
eyes.catch = G('face-a', eyes.look) + G('face-b', eyes.joy);

const antenna = t => G('ant', R(31, 5.6, 2, 5.6, 1, 'url(#robot-metal)') + L('M30.6 7.6h2.8M30.6 9.2h2.8', TONE[t][3], .5) + R(28.2, 9.2, 7.6, 2.8, 1.3, TONE[t][2]) + C(32, 4, 4.4, '#59d8ff', 'fill-opacity=".22" class="robot-led"') + C(32, 4, 2.7, 'url(#robot-bulb)') + C(31.1, 3.1, .8, '#fff'));
const ear = (t, x, out) => R(x, 18.8, 6, 12, 2.8, TONE[t][3]) + block(x + (out < 0 ? -1.6 : 2.6), 20.6, 5, 8.4, 2.3, `url(#robot-${t})`) + C(x + (out < 0 ? .7 : 5.3), 24.8, 1.25, TONE[t][3]) + C(x + (out < 0 ? .7 : 5.3), 24.8, .65, EYE);
/** Shell with seams and screws, a framed glass visor with a reflection, cups for ears. */
const head = (t, e, top = antenna(t)) => top + ear(t, 10.4, -1) + ear(t, 47.6, 1) + block(13.6, 10.6, 36.8, 27.6, 12.8, `url(#robot-${t})`)
  + L('M32 11v4.6M15 28.4q1 5.6 6.4 7.8M49 28.4q-1 5.6-6.4 7.8', TONE[t][3], .55, 'stroke-opacity=".5"') + C(18.6, 15.8, .75, TONE[t][3], 'fill-opacity=".6"') + C(45.4, 15.8, .75, TONE[t][3], 'fill-opacity=".6"')
  + R(17, 16.8, 30, 17.4, 8.6, TONE[t][3]) + R(18.2, 17.9, 27.6, 15.2, 7.5, 'url(#robot-glass)') + eyes[e]
  + P('M22.4 18.8h8.2L24.8 31.8q-5.2-1.2-5.4-6.4Q19.2 20 22.4 18.8Z', '#fff', 'fill-opacity=".09"') + L('M20.6 14.6q3-2.4 7.6-2.5', '#fff', 1.6, 'stroke-opacity=".7"') + C(30.6, 12.2, .8, '#fff', 'fill-opacity=".7"');
/** Ribbed neck, torso with a chest plate, a glowing core, vents and a belt. */
const body = (t, chest = C(32, 45.6, 3.5, TONE[t][3]) + C(32, 45.6, 2.5, 'url(#robot-core)') + G('led', C(32, 45.6, 4.6, EYE, 'fill-opacity=".28"')) + C(31.2, 44.8, .7, '#fff')) => R(28.4, 31, 7.2, 9.6, 1.4, TONE[t][3]) + L('M29.4 38h5.2M29.4 39.4h5.2', TONE[t][1], .6)
  + P('M22 43q.3-3.6 4.2-3.6h11.6q3.9 0 4.2 3.6l.8 7.2q.2 4.4-4.6 4.4H25.8q-4.8 0-4.6-4.4Z', `url(#robot-${t})`) + P('M22 43q.3-3.6 4.2-3.6h11.6q3.9 0 4.2 3.6l.8 7.2q.2 4.4-4.6 4.4H25.8q-4.8 0-4.6-4.4Z', 'url(#robot-shade)', 'stroke="url(#robot-rim)" stroke-width=".7"')
  + R(26.2, 41, 11.6, 9.2, 3, '#fff', 'fill-opacity=".2" stroke="#fff" stroke-opacity=".35" stroke-width=".6"') + chest + L('M22 51.8h20', TONE[t][3], 1.1, 'stroke-opacity=".7"') + L('M23.6 45.2v3M24.9 45.2v3M39.1 45.2v3M40.4 45.2v3', TONE[t][3], .6, 'stroke-opacity=".6"');
/** Shoulder, elbow and a gripping hand. */
const limb = (t, a, b, c, name, hand = true) => { const d = `M${a}L${b} ${c}`, [x, y] = c, inner = L(d, TONE[t][3], 4.4) + L(d, TONE[t][2], 2.9) + C(...a, 2.7, `url(#robot-${t})`) + C(...b, 1.5, 'url(#robot-metal)') + (hand ? C(x, y, 3.2, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".6"') + L(`M${x - 1.2} ${y + .7}q1.2 1.1 2.4 0`, TONE[t][3], .7) : ''); return name ? G(name, inner, a) : inner; };
/** Leg with a knee and a boot; `side` points the toes. */
const leg = (t, x, name, side = 1) => { const inner = L(`M${x} 53v4`, TONE[t][3], 4.4) + L(`M${x} 53v4`, TONE[t][2], 2.8) + C(x, 56, 1.3, 'url(#robot-metal)') + P(`M${x - 3 * side} 61v-1.8q0-2.6 ${2.8 * side}-2.6t${3.6 * side} 1.5q${2.2 * side} .5 ${2.2 * side} 2.9z`, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".5"') + L(`M${x - 2.8 * side} 61.3h${8.2 * side}`, TONE[t][3], 1.5); return name ? G(name, inner, [x, 53]) : inner; };
const legs = t => leg(t, 28, '', -1) + leg(t, 36);
const shadow = G('shadow', E(32, 62.4, 13, 1.5, '#151c46', 'fill-opacity=".2"'));
/** Hands beside the body, legs apart: what most scenes start from. */
const stand = (t, e, { top, chest, left = [[24, 43], [18.6, 46.6], [18.4, 51.4]], right = [[40, 43], [45.4, 46.6], [45.6, 51.4]], names = [] } = {}) => legs(t) + limb(t, ...left, names[0]) + body(t, chest) + limb(t, ...right, names[1]) + head(t, e, top);

const cap = P('M15.4 17.6Q17.6 3 33.6 3.4 50.6 4.6 56 20.8 48.6 14.8 48.2 18.4Z', 'url(#robot-night)') + L('M35 4.4q4.6 5 5.6 11M43.4 7.6q4 3.6 5.4 8', '#fff', 1.1, 'stroke-opacity=".35"') + R(13.8, 13.6, 36.4, 6, 3, '#fff') + R(13.8, 13.6, 36.4, 6, 3, 'url(#robot-shade)', 'fill-opacity=".5"') + L('M19 14.6v4M24 14.4v4.4M29 14.4v4.4M34 14.4v4.4M39 14.4v4.4M44 14.6v4', '#b9c0e6', .6) + C(56.4, 22, 3.8, '#fff') + C(57.2, 23, 2.9, '#dfe4f8') + C(55.6, 21, 2.2, '#fff');
const mug = R(47, 40.4, 13.4, 13.6, 3.6, 'url(#robot-mug)') + L('M60.2 43.4q5.2.4 4.4 4.6t-5.2 3.4', '#d98a4a', 2.3) + E(53.7, 41.4, 6.3, 1.9, '#fff', 'fill-opacity=".8"') + E(53.7, 41.6, 5.3, 1.4, '#6b3a1d') + P('M53.7 50.4q-3-1.9-3-3.9 0-1.6 1.5-1.6 1 0 1.5 1 .5-1 1.5-1 1.5 0 1.5 1.6 0 2-3 3.9Z', '#fff', 'fill-opacity=".92"');
const BOT = {
  // Types; every stroke sends a piece of code over to the state.
  type: t => shadow + G('tap', body(t) + head(t, 'on')) + G('lap', R(14.4, 42.4, 35.2, 17.4, 3.4, 'url(#robot-metal)', 'stroke="#a5b0d4" stroke-width=".7"') + R(16, 44, 32, 14.2, 2.4, 'none', 'stroke="#fff" stroke-opacity=".8" stroke-width=".7"') + C(32, 50.8, 4.4, '#cdd5ee') + G('key', C(32, 50.8, 4.4, EYE)) + L('M29.9 49.1l1.8 1.7-1.8 1.7M32.9 52.6h1.8', '#3f4bc4', 1.1) + R(9.4, 59, 45.2, 3.4, 1.7, 'url(#robot-metal)', 'stroke="#a5b0d4" stroke-width=".6"') + R(27.4, 59, 9.2, 1.1, .5, '#8f9ac2')) + G('h1', C(15, 58.2, 3.5, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".6"') + L('M13.4 58.6v1.6M15 58.8v1.7M16.6 58.6v1.6', TONE[t][3], .6)) + G('h2', C(49, 58.2, 3.5, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".6"') + L('M47.4 58.6v1.6M49 58.8v1.7M50.6 58.6v1.6', TONE[t][3], .6)),
  // Kicks a ball against the state and stops it when it comes back.
  kick: t => shadow + G('lean', leg(t, 28, '', -1) + leg(t, 36, 'leg') + limb(t, [24, 43], [18.6, 45.6], [16.6, 50], 'a1') + body(t) + limb(t, [40, 43], [45.4, 45.6], [47.4, 50], 'a2') + head(t, 'look')),
  // Reaches into a portal; the hand comes out over the state and pats it.
  portal: t => shadow + legs(t) + limb(t, [24, 43], [18.6, 46.6], [18.4, 51.4]) + body(t) + G('gate', E(57, 41, 5.6, 13, '#a77bff', 'fill-opacity=".25"') + E(57, 41, 4, 11, 'url(#robot-void)', 'stroke="#c9a8ff" stroke-width="1.5"')) + G('reach', limb(t, [40, 43], [47, 44.4], [57, 41.4], '', false)) + G('gate', L('M57 30a4 11 0 0 1 0 22', '#e2d0ff', 1.6) + C(61.6, 31, .9, '#ffd968') + C(62.4, 47, .7, '#fff') + C(52.6, 28.6, .7, '#ffd968'))
    + head(t, 'look', '') + P('M17.6 14.4L31 .8Q34 3 37.6 2.6L46.4 14.4Z', 'url(#robot-hat)') + P('M20.2 11.8q12 3.4 24 0l2.2 2.6q-14.4 4-28.8 0Z', '#ffc84a') + E(32, 15, 21, 3.3, 'url(#robot-hat)') + E(32, 14.3, 17, 1.8, '#9d85ff', 'fill-opacity=".6"') + P(STAR, '#ffe08a', 'transform="translate(31.6 7.8) scale(.6)"') + C(38.4, 9.4, .7, '#ffe08a') + C(26.6, 10.4, .6, '#ffe08a'),
  // Takes off with a jet pack and lands on the state.
  rocket: t => shadow + G('puff', C(22, 60, 4, '#fff') + C(32, 61, 4.6, '#fff') + C(42, 60, 4, '#fff')) + G('lift', G('burn', G('flame', P('M17 55h6.4l-3.2 9.5Z', 'url(#robot-flame)') + P('M40.6 55H47l-3.2 9.5Z', 'url(#robot-flame)'))) + [16.4, 40].map(x => R(x + 1.6, 52.6, 4.4, 2.8, .8, TONE[t][3]) + block(x, 38.6, 7.6, 14.6, 3.4, 'url(#robot-metal)') + L(`M${x + 1} 43h5.6`, '#ee6a4a', 1.4)).join('') + stand(t, 'on', { left: [[24, 43], [18.8, 47], [21.4, 50.6]], right: [[40, 43], [45.2, 47], [42.6, 50.6]] })),
  // Steps up to the glass and knocks, then holds up its question.
  ask: t => shadow + G('knock', legs(t) + limb(t, [24, 43], [18.6, 46.6], [18.4, 51.4]) + body(t) + head(t, 'on') + G('fist', limb(t, [40, 43], [48, 45], [50, 36.4], '', false) + C(50, 35.4, 4.4, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".8"') + L('M47.6 34.2v2.6M49.2 33.8v3M50.8 33.8v3M52.4 34.2v2.6', TONE[t][3], .8), [40, 43]) + [1, 2, 3].map(n => `<g class="robot-wave w${n}">${C(50, 35.4, 7, 'none', 'stroke="#e08a1e" stroke-width="1.4"')}</g>`).join(''))
    + G('say', P('M46.4 1.6h11.2q4 0 4 4v6q0 4-4 4h-6.8l-4.6 4.2.6-4.4q-4.4-.2-4.4-3.8v-6q0-4 4-4Z', '#fff', 'stroke="#f09a2a" stroke-width="1.5"') + L('M49.4 6.4q.2-2.6 2.8-2.6 2.7 0 2.7 2.4 0 1.6-2.7 2.8v.9', '#d9780c', 1.9) + C(52.2, 12.4, 1.2, '#d9780c'), [46, 19]),
  // Snores a bubble; when it bursts, robot and state both wake for a moment.
  sleep: t => shadow + G('breath', leg(t, 27, '', -1) + leg(t, 37) + limb(t, [24, 43.4], [20.4, 48], [27.6, 50.4]) + body(t) + limb(t, [40, 43.4], [43.6, 48], [36.4, 50.4]) + G('drowse', head(t, 'wake', '') + cap + `<g transform="translate(46 32)">${G('bubble', C(4.4, 1, 5.4, 'url(#robot-soap)', 'stroke="#8fd3f7" stroke-width=".8"') + E(6, -1.2, 1.5, 1, '#fff', 'transform="rotate(-30)"') + C(2.6, 3.4, .6, '#fff'))}${G('pop', L('M11 1h3M7-6l1.8-2.8M7 8l1.8 2.8M12-4l2.4-1.6M12 6l2.4 1.6', '#6fbdec', 1.5))}</g>`)),
  // Drinks, then slides a cup along the bar.
  coffee: t => shadow + G('bob', legs(t) + limb(t, [24, 43], [18.2, 46.4], [21.4, 51]) + body(t) + head(t, 'joy')) + G('sip', G('steam', L('M51.6 37.4q-2-3 0-5.4t0-5', '#8f9bbf', 1.6) + L('M56.4 37.4q-2-3 0-5.4t0-5', '#8f9bbf', 1.6)) + mug) + G('hold', limb(t, [40, 43], [43.6, 48.4], [47.4, 47.6]), [40, 43]),
  // Dances, turns over and spins on its head; the bars and the state keep the beat.
  music: t => shadow + G('dance', G('bounce', leg(t, 28, 'f1', -1) + leg(t, 36, 'f2') + limb(t, [24, 43], [17.6, 43.4], [15, 38.4], 'u1') + body(t, R(27.2, 42, 9.6, 7.2, 1.8, '#10163c') + [28.6, 31, 33.4].map((x, n) => R(x, 43.2, 1.6, 5, .6, ['#ffb877', EYE, '#ff7fa5'][n], `class="robot-eq e${n + 1}"`)).join('')) + limb(t, [40, 43], [46.4, 43.4], [49, 38.4], 'u2') + head(t, 'joy', '') + L('M12.6 23Q12.6 5.4 32 5.4T51.4 23', '#3a2c4d', 4.2) + L('M12.6 22Q12.6 5.4 32 5.4T51.4 22', '#ff8f6b', 2.6) + L('M24 7.4q8-2.4 16 0', '#ffd0bd', 1.2) + [7.4, 47.6].map(x => block(x, 17.6, 9, 14.4, 4.4, '#ff8f6b') + R(x + 2.2, 20.4, 4.6, 8.8, 2.3, '#d95f3f') + C(x + 4.5, 24.8, 1.3, '#ffe3d8')).join('')), [32, 34]),
  // Fishes at the state; the catch flies into the bucket.
  fish: t => shadow + G('bob', legs(t) + limb(t, [24, 43], [18.4, 46.6], [20, 51.2]) + body(t) + head(t, 'catch', '') + P('M20.6 14Q21 2.4 32 2.4T43.4 14Z', 'url(#robot-straw)') + L('M23.6 7.4q8.4 2 16.8 0M26.6 4.2q5.4 1.4 10.8 0', '#c98f2e', .6, 'stroke-opacity=".7"') + P('M20.6 10.6q11.4 3 22.8 0l.2 3.6H20.4Z', '#d9603f') + E(32, 14.8, 22, 3.6, 'url(#robot-straw)') + L('M11.6 15.4q20.4 5 40.8 0', '#c98f2e', .7, 'stroke-opacity=".7"')) + G('rod', L('M41 53Q53 36 63 11', '#5b3a24', 2.2) + L('M41 53Q53 36 63 11', '#a8703f', 1.1) + L('M39.4 55.4L44 48.6', '#2f3550', 3.2) + C(45.8, 48.4, 2.5, 'url(#robot-metal)', 'stroke="#6c7a91" stroke-width=".7"') + C(45.8, 48.4, .8, '#39435f') + limb(t, [40, 43], [44.6, 47.4], [42.6, 51]), [41, 53]) + G('pail', P('M47 53.6h11l-1.4 8.2q-.2 1-1.4 1h-5.4q-1.2 0-1.4-1Z', 'url(#robot-metal)', 'stroke="#8f9ac2" stroke-width=".7"') + E(52.5, 53.8, 5.5, 1.6, '#4db5e6') + E(51.4, 53.6, 2, .5, '#fff', 'fill-opacity=".7"') + L('M47.4 53.4Q52.5 46.6 57.6 53.4', '#8f9ac2', .8) + L('M48.2 58.4h8.6', '#8f9ac2', .7)),
  // Blows soap bubbles; one carries the check up.
  bubble: t => shadow + legs(t) + limb(t, [24, 43], [18.2, 46], [17.8, 50.6]) + R(13.4, 47.4, 7.4, 10.4, 2, 'url(#robot-soap)', 'stroke="#6fbdec" stroke-width=".8"') + R(13.8, 51.4, 6.6, 6, 1.6, '#ff8fb5') + R(14.4, 45.4, 5.4, 2.6, 1, '#fff', 'stroke="#c3cbea" stroke-width=".5"') + body(t) + G('blow', head(t, 'blow') + L('M51.6 44L55 34.6', '#e0567f', 1.5) + G('film', C(56.4, 30.4, 4, 'url(#robot-soap)')) + C(56.4, 30.4, 4, 'none', 'stroke="#e0567f" stroke-width="1.5"') + limb(t, [40, 43], [46.6, 47], [51.8, 43])),
  // Throws the check at the state, once.
  throw: t => shadow + G('heave', legs(t) + limb(t, [24, 43], [18.4, 46], [16.8, 50.6]) + body(t) + head(t, 'look') + limb(t, [40, 43], [45.6, 40.4], [49.6, 35.6], 'hurl')),
  cheer: t => shadow + G('jump', legs(t) + limb(t, [24, 43], [17.6, 41.4], [12.6, 36], 'w1') + body(t) + limb(t, [40, 43], [46.4, 41.4], [51.4, 36], 'w2') + head(t, 'joy')),
};
const doze = t => G('breath', body(t) + limb(t, [24, 43.4], [20.4, 48], [27.6, 50.4]) + limb(t, [40, 43.4], [43.6, 48], [36.4, 50.4]) + G('nod', head(t, 'shut', '') + cap, [32, 38])) + '<g class="robot-z" font-family="system-ui,sans-serif" font-weight="800" fill="currentColor"><text x="50" y="13" font-size="9">z</text><text x="50" y="13" font-size="11">z</text><text x="50" y="13" font-size="13">Z</text></g>';
BOT.moon = t => G('swing', P('M8 30A25 25 0 1 0 52 44 21 21 0 0 1 8 30Z', 'url(#robot-moon)') + C(15, 44, 2.6, '#e2ae55', 'fill-opacity=".5"') + C(22, 51.6, 1.8, '#e2ae55', 'fill-opacity=".5"') + C(32, 54, 2.3, '#e2ae55', 'fill-opacity=".45"') + C(42.4, 51.4, 1.3, '#e2ae55', 'fill-opacity=".5"') + L('M9.4 35A24 24 0 0 0 22 54', '#fff', 1.4, 'stroke-opacity=".55"') + `<g transform="translate(6.5 4.5) scale(.76)" style="transform-origin:0 0;transform-box:view-box">${doze(t)}</g>`);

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
/** What happens at the state itself, over it or around its check. */
const END = {
  portal: t => `<i class="at-gate">${small(48, 10, E(24, 5, 23, 4.6, '#a77bff', 'fill-opacity=".28"') + E(24, 5, 20, 3.4, 'url(#robot-void)', 'stroke="#b48cff" stroke-width="1.3"'))}</i><i class="at-glove">${small(20, 44, L('M10 0v30', TONE[t][3], 6) + L('M10 0v30', TONE[t][2], 4) + R(5, 25, 10, 4, 1.6, '#fff', 'stroke="#b9c2dc" stroke-width=".5"') + C(10, 34.6, 7, `url(#robot-${t})`, 'stroke="url(#robot-rim)" stroke-width=".9"') + L('M6.6 37.4v3M10 38.2v3.2M13.4 37.4v3', TONE[t][3], 1))}</i>`,
  rocket: t => `<i class="at-rider"><svg viewBox="6 0 52 64" width="22" height="27" aria-hidden="true">${legs(t) + limb(t, [24, 43], [17.6, 41.4], [12.6, 36]) + body(t) + limb(t, [40, 43], [46.4, 41.4], [51.4, 36]) + head(t, 'joy')}</svg></i>`,
  ask: () => `<i class="at-bang">${small(16, 16, C(8, 8, 7.2, '#ef7d1a', 'stroke="#fff" stroke-width="1.2"') + L('M8 4.2v4.2', '#fff', 2) + C(8, 11.6, 1.15, '#fff'))}</i>`,
  sleep: () => '<i class="at-zed n1">z</i><i class="at-zed n2">z</i>',
  bubble: () => `<i class="at-soap">${SOAP[3]}</i>`,
};
export const lane = pose => LANE[pose] || '';
export const end = (pose, tone) => END[pose]?.(tone) || '';
export const WORKING = ['type', 'kick', 'portal', 'rocket'], RESTING = ['sleep', 'coffee', 'music', 'fish', 'bubble'];
export const robot = (pose, tone) => `<svg class="robot" viewBox="0 0 64 64" overflow="visible" aria-hidden="true">${BOT[pose](tone)}</svg>`;
/** The shared gradients, once per page. */
export const robotColors = () => {
  const down = (id, stops) => `<linearGradient id="robot-${id}" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient>`, round = (id, stops, at = 'cx=".36" cy=".3" r=".8"') => `<radialGradient id="robot-${id}" ${at}>${stops}</radialGradient>`, stop = (offset, color, opacity = 1) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`;
  return `<svg class="robot-colors" width="0" height="0" aria-hidden="true"><defs>${Object.entries(TONE).map(([name, [light, main, dark]]) => down(name, stop(0, light) + stop(.42, main) + stop(1, dark))).join('')
    + down('shade', stop(.5, '#0b1040', 0) + stop(1, '#0b1040', .3)) + down('rim', stop(0, '#fff', .85) + stop(.5, '#fff', .12) + stop(1, '#fff', .2)) + down('glass', stop(0, '#1d2560') + stop(.55, '#0d1236') + stop(1, '#070a22')) + down('eye', stop(0, '#e2fcff') + stop(1, '#4fd2ff')) + down('metal', stop(0, '#fbfcff') + stop(.5, '#dbe1f3') + stop(1, '#aab4d3'))
    + down('night', stop(0, '#8d9aff') + stop(1, '#4b57d6')) + down('hat', stop(0, '#8f74ff') + stop(1, '#4c34b8')) + down('straw', stop(0, '#ffe9ab') + stop(1, '#eab14a')) + down('mug', stop(0, '#ffcf9a') + stop(1, '#f09a55')) + down('flame', stop(0, '#fff3b0') + stop(.4, '#ffb52e') + stop(1, '#ff5a36', 0)) + down('koi', stop(0, '#ffc08f') + stop(1, '#ff7f55')) + down('moon', stop(0, '#fff0c2') + stop(1, '#f7c76a'))
    + round('bulb', stop(0, '#e2fbff') + stop(.5, '#59d8ff') + stop(1, '#1f8fe0')) + round('core', stop(0, '#fff') + stop(.45, '#86ecff') + stop(1, '#2a9be8')) + round('void', stop(0, '#3a1a86') + stop(1, '#1a0b46'), '') + round('soap', stop(0, '#fff', .75) + stop(.6, '#c4eaff', .4) + stop(1, '#8ccdf6', .65))}</defs></svg>`;
};
