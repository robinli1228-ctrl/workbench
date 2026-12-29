/**
 * The little robots of the AI overview, one inline SVG each, and what passes between a robot and the state at the end of
 * its row: code, a ball or a spell while a session works; a cup, notes, a snore or a fish when it rests; a sign while it
 * waits for an answer; the check itself when it has just finished. styles.css moves them, robot, lane and state on one
 * clock. Loaded when the overview opens.
 */
const TONE = { bench: ['#6f9bff', '#1f49d6'], codex: ['#7c89a8', '#3a4560'], buddy: ['#46dcaa', '#13a878'], hero: ['#a3adff', '#5a66ea'], rest: ['#7df0c6', '#22b586'] };
const EYE='#86ecff',R=(x,y,w,h,r,f,m='')=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${m}/>`,C=(x,y,r,f,m='')=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${m}/>`,L=(d,s,w=2,m='')=>`<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${m}/>`;
const eyes={on:`<g class="robot-scan"><g class="robot-blink">${R(24.6,20.8,4.2,7.2,2.1,EYE)}${R(35.2,20.8,4.2,7.2,2.1,EYE)}</g></g>`,shut:L('M23.6 24.2q3 3 6 0M34.4 24.2q3 3 6 0',EYE,2),joy:L('M23.4 26.4q3.2-5 6.4 0M34.2 26.4q3.2-5 6.4 0',EYE,2.3)};
eyes.look=`<g class="robot-look">${eyes.on}</g>`;
eyes.wide=C(27,24.4,3.5,'none',`stroke="${EYE}" stroke-width="2"`)+C(37,24.4,3.5,'none',`stroke="${EYE}" stroke-width="2"`);
eyes.wake=`<g class="robot-face-a">${eyes.shut}</g><g class="robot-face-b">${eyes.wide}</g>`;
eyes.catch=`<g class="robot-face-a">${eyes.look}</g><g class="robot-face-b">${eyes.joy}</g>`;
const head=(t,e,top='ant')=>(top==='ant'?`<g class="robot-ant">${L('M32 13V8',`url(#robot-${t})`,2.4)}${C(32,6,2.9,'#59d8ff','class="robot-led"')}</g>`:'')+R(11.4,20,6,9.5,3,TONE[t][1])+R(46.6,20,6,9.5,3,TONE[t][1])+R(14.5,11.5,35,26.5,12,`url(#robot-${t})`)+R(19,17,26,15.4,7.7,'#0f1431')+eyes[e]+`<path d="M20.5 15.6q3.4-2.4 8-2.4" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.7" stroke-linecap="round"/>`;
const body=t=>R(22,39,20,14.5,7,`url(#robot-${t})`)+C(32,46,2.6,'#fff','fill-opacity=".85"');
const arm=(t,d,c='')=>L(d,TONE[t][1],4.6,`class="${c}"`);
const STAR='M0-5.4L1.5-1.5 5.4 0 1.5 1.5 0 5.4-1.5 1.5-5.4 0-1.5-1.5Z';
const legs=t=>L('M28.5 51v8M35.5 51v8',TONE[t][1],4.6);
const BOT={
 // Types; every stroke sends a piece of code over to the state.
 type:t=>`<g class="robot-tap">${body(t)}${head(t,'on')}</g><g class="robot-lap">${R(16.5,43,31,17,3.4,'#e6eaf9')}${R(16.5,43,31,17,3.4,'none','stroke="#c3cbea" stroke-width="1.2"')}${C(32,51.5,2.7,'#7b88f5')}${C(32,51.5,2.7,'#59d8ff','class="robot-key"')}${R(11,58.4,42,3.8,1.9,'#aeb8dc')}</g>${C(17.2,57.6,3.3,TONE[t][1],'class="robot-h1"')}${C(46.8,57.6,3.3,TONE[t][1],'class="robot-h2"')}`,
 // Kicks a ball against the state and stops it when it comes back.
 kick:t=>`<g class="robot-lean">${L('M28.5 50v9.4h-2.6',TONE[t][1],4.6)}${L('M35.5 50v9.4h4',TONE[t][1],4.6,'class="robot-leg"')}${arm(t,'M24 43l-6 4','robot-a1')}${body(t)}${arm(t,'M40 43l6 4','robot-a2')}${head(t,'look')}</g>`,
 // Lifts the state with a wand.
 magic:t=>`<g class="robot-float">${arm(t,'M24 43q-5 2-4 7')}${body(t)}<g class="robot-wand">${L('M46 41L56.5 31.5','#8a5a3c',2.4)}<g transform="translate(58 30)"><path class="robot-tip" d="${STAR}" fill="#ffc84a"/></g>${arm(t,'M40 44.5L46.5 41')}</g>${head(t,'look','')}<path d="M18.5 13.6L31.4 1.6Q34 3.6 37 3.4L45.5 13.6Z" fill="#6b4fe0"/><ellipse cx="32" cy="13.6" rx="20" ry="3.6" fill="#8468f5"/><path transform="translate(31.4 8.4) scale(.62)" d="${STAR}" fill="#ffd968"/></g>`,
 // Hops with a question mark until somebody answers.
 ask:t=>`<g class="robot-plead">${legs(t)}${arm(t,'M24 43l-6 5')}${body(t)}${head(t,'on')}<g class="robot-sign">${L('M44.5 42L54 25','#a06a2c',2.2)}${C(56,17.5,8.6,'#fff')}${C(56,17.5,8.6,'none','stroke="#f09a2a" stroke-width="2.2"')}${L('M53.1 15.4q.2-2.9 3-2.9 2.9 0 2.9 2.6 0 1.7-2.9 3v.9','#d9780c',2.1)}${C(56.1,22.2,1.3,'#d9780c')}${arm(t,'M40 44.5L45 41')}</g></g>`,
 // Snores a bubble; when it bursts, robot and state both wake for a moment.
 sleep:t=>`<g class="robot-breath">${body(t)}${arm(t,'M24 44q1 6 6 5.6')}${arm(t,'M40 44q-1 6-6 5.6')}<g class="robot-drowse">${head(t,'wake','')}<path d="M16 16.5Q20 2.5 36 4.4 50 6.4 55 20.6 47.6 14.6 47.8 17Z" fill="#6674f2"/>${R(14.6,12.8,34.8,5.8,2.9,'#fff')}${R(14.6,12.8,34.8,5.8,2.9,'#5a66ea','fill-opacity=".14"')}${C(55,21.6,3.5,'#fff','stroke="#cfd6f7" stroke-width=".8"')}<g transform="translate(45 31)"><g class="robot-bubble">${C(4,1,5.2,'#bfe9ff','fill-opacity=".75" stroke="#7fc8f2" stroke-width=".9"')}${C(5.6,-.8,1.2,'#fff')}</g>${L('M10 1h3M6.6-5.4l1.6-2.6M6.6 7.4l1.6 2.6','#6fbdec',1.5,'class="robot-pop"')}</g></g></g>`,
 // Drinks, then slides a cup along the bar.
 coffee:t=>`<g class="robot-sway">${arm(t,'M24 43q-6 3-4 8')}${body(t)}${head(t,'joy')}</g><g class="robot-sip"><g class="robot-steam">${L('M52 36q-2-3 0-5.4t0-5','#9aa6c8',1.7)}${L('M57 36q-2-3 0-5.4t0-5','#9aa6c8',1.7)}</g>${arm(t,'M40 44q4 4 8 3')}${L('M59 42.6q5 .6 4 4.6t-5.4 3.2','#f0a565',2.4)}${R(47,39.6,13,13.4,3.6,'#ffb877')}${R(47,39.6,13,3.6,1.8,'#8a4f2a')}</g>`,
 // Dances; the state keeps the beat.
 music:t=>`<g class="robot-groove">${L('M28.5 50v9h-3',TONE[t][1],4.6,'class="robot-f1"')}${L('M35.5 50v9h3',TONE[t][1],4.6,'class="robot-f2"')}${arm(t,'M24 43l-6 5','robot-u1')}${arm(t,'M40 43l6 5','robot-u2')}${R(22,39,20,14.5,7,`url(#robot-${t})`)}${R(26.6,42.6,2.6,7,1.3,'#ffb877','class="robot-eq"')}${R(30.7,42.6,2.6,7,1.3,EYE,'class="robot-eq e2"')}${R(34.8,42.6,2.6,7,1.3,'#ffb877','class="robot-eq e3"')}${head(t,'shut','')}${L('M13.6 22Q14 6.6 32 6.6T50.4 22','#ff8f6b',3.4)}${R(8.6,19,8,13,4,'#ff8f6b')}${R(47.4,19,8,13,4,'#ff8f6b')}</g>`,
 // Fishes at the state; the catch flies back over the row.
 fish:t=>`<g class="robot-sway">${L('M28 51q-1 6-6 7M36 51q1 6 6 7',TONE[t][1],4.6)}${arm(t,'M24 43q-5 2-3 7')}${body(t)}${head(t,'catch','')}<path d="M21.5 13.4Q22 3.4 32 3.4t10.5 10Z" fill="#ffd98a"/>${R(21.6,10,20.8,3.2,1.2,'#e2843f')}<ellipse cx="32" cy="13.6" rx="21" ry="3.4" fill="#f6c25f"/></g><g class="robot-rod">${L('M43 47Q56 34 63 13','#8a5a3c',2)}${C(46.4,43.6,2.2,'#5b3a24')}${arm(t,'M40 44.5q3 2 5 .6')}</g>`,
 // Throws the check at the state, once.
 throw:t=>`<g class="robot-heave">${legs(t)}${arm(t,'M24 43l-6 5')}${body(t)}${head(t,'look')}${arm(t,'M40 43L48 36','robot-hurl')}</g>`,
 cheer:t=>`<g class="robot-jump">${L('M28.5 51v8M35.5 51v8',TONE[t][1],4.6)}${arm(t,'M23.5 43L13.5 35','robot-w1')}${arm(t,'M40.5 43L50.5 35','robot-w2')}${body(t)}${head(t,'joy')}</g>`,
 doze:t=>`<g class="robot-breath">${body(t)}${arm(t,'M24 44q1 6 6 5.6')}${arm(t,'M40 44q-1 6-6 5.6')}<g class="robot-nod">${head(t,'shut','')}<path d="M16 16.5Q20 2.5 36 4.4 50 6.4 55 20.6 47.6 14.6 47.8 17Z" fill="#6674f2"/>${R(14.6,12.8,34.8,5.8,2.9,'#fff')}${R(14.6,12.8,34.8,5.8,2.9,'#5a66ea','fill-opacity=".14"')}${C(55,21.6,3.5,'#fff','stroke="#cfd6f7" stroke-width=".8"')}</g></g><g class="robot-z" font-family="system-ui,sans-serif" font-weight="800" fill="currentColor"><text x="50" y="13" font-size="9">z</text><text x="50" y="13" font-size="11">z</text><text x="50" y="13" font-size="13">Z</text></g>`,
};
BOT.moon=t=>`<g class="robot-swing"><path d="M8 30A25 25 0 1 0 52 44 21 21 0 0 1 8 30Z" fill="#ffe2a0"/><path d="M8 30A25 25 0 0 0 20 57 28 28 0 0 1 8 30Z" fill="#fff" fill-opacity=".4"/><g transform="translate(6.5 4.5) scale(.76)">${BOT.doze(t)}</g></g>`;
/**
 * What travels between a robot and the state at the other end of its row. Each <i> is as wide as the way, so moving it by
 * its own width carries what it holds (<b>) from one end to the other on a row of any width; <b> adds height and spin.
 */
const small=(w,h,inner)=>`<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${inner}</svg>`,go=(name,inner,n=1)=>`<i class="go-${name} n${n}"><b>${inner}</b></i>`;
const tag=(d,f)=>small(17,13,R(0,0,17,13,4,f)+L(d,'#fff',1.6)),NOTE=(d,x,f)=>small(14,16,L(d,f,1.9)+x.map(v=>C(v,13,2.2,f)).join(''));
const LANE={
 type:go('code',tag('M6 3.6L3.6 6.5 6 9.4M11 3.6l2.4 2.9L11 9.4','#4f5bce'))+go('code',tag('M6.4 3.4q-1.6 0-1.6 1.6t-1.2 1.5q1.2 0 1.2 1.5t1.6 1.6M10.6 3.4q1.6 0 1.6 1.6t1.2 1.5q-1.2 0-1.2 1.5t-1.6 1.6','#0a93b8'),2)+go('code',tag('M3.8 4.6h6M3.8 8.4h9','#8456ea'),3),
 kick:go('ball',small(14,14,C(7,7,6.4,'#fff','stroke="#39435f" stroke-width="1.1"')+'<path d="M7 4.3l2.6 1.9-1 3H5.4l-1-3z" fill="#39435f"/>'+L('M7 4.3V1.2M9.6 6.2l2.9-1M8.6 9.2l1.8 2.5M5.4 9.2l-1.8 2.5M4.4 6.2l-2.9-1','#39435f',1))),
 magic:[1,2,3,4,5].map(n=>go('star',small(12,12,`<path transform="translate(6 6)" d="${STAR}" fill="${n%2?'#f5a90c':'#8a5cf5'}"/>`),n)).join(''),
 ask:go('hop',small(16,16,C(8,8,7.4,'#f09a2a')+L('M5.6 6.4q.1-2.4 2.5-2.4t2.4 2.1q0 1.4-2.4 2.5v.6','#fff',1.7)+C(8.1,11.9,1.1,'#fff'))),
 sleep:[1,2,3].map(n=>go('zed','z',n)).join(''),
 coffee:go('cup',small(18,15,L('M13 5.4q3.6-.2 3.4 2.4T12.6 10.6','#f0a565',1.8)+R(2,3,11.4,11,2.8,'#ffb877')+R(2,3,11.4,3,1.5,'#8a4f2a'))),
 music:go('note',NOTE('M4.6 12.6V3.6l7-1.6v9.6',[2.8,9.6],'#5f6cf0'))+go('note',NOTE('M5 12.6V2.6q4 .6 4 4.4',[3.1],'#0f9a6c'),2)+go('note',NOTE('M4.6 12.6V3.6l7-1.6v9.6',[2.8,9.6],'#ee7442'),3),
 fish:`<i class="line"></i>${go('fish',small(20,12,'<path d="M13.4 6L19 1.8v8.4z" fill="#ff8f6b"/><ellipse cx="8" cy="6" rx="7.4" ry="4.6" fill="#ffa46b"/>'+C(4.4,5,1.1,'#39435f')+L('M9 3.6q1.6 2.4 0 4.8','#ee7442',1.1)))}`,
};
export const lane = pose => LANE[pose] || '';
export const WORKING = ['type', 'kick', 'magic'], RESTING = ['sleep', 'coffee', 'music', 'fish'];
export const robot = (pose, tone) => `<svg class="robot" viewBox="0 0 64 64" overflow="visible" aria-hidden="true">${BOT[pose](tone)}</svg>`;
/** The shared gradients, once per page. */
export const robotColors = () => `<svg class="robot-colors" width="0" height="0" aria-hidden="true"><defs>${Object.entries(TONE).map(([name, [top, base]]) => `<linearGradient id="robot-${name}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${base}"/></linearGradient>`).join('')}</defs></svg>`;
