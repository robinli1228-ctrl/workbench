/**
 * Camera projections in card coordinates, sampled off-device from the same poses as the WebP.
 * Sleep follows the nose, fishing uses a fixed grip, and the other two follow the mouth and hand.
 * This module is loaded with the robots only after the phone opens the overview.
 */
const tracks = {
  'ox-sleep': [[98.83,51.03],[98.68,51.41],[97.38,52.51],[95.37,53.88],[93.34,55.06],[91.87,55.82],[91.22,56.1],[91.39,55.92],[92.36,55.25],[94.96,44.41],[96.03,52.72],[97.82,51.54]],
  'ox-coffee': [[[80.96,51.79]],[[79.68,54.21]],[[77.59,55.91]],[[76.64,55.75]],[[76.19,54.62]],[[75.74,52.39]],[[74.81,54.24]],[[75.16,52.36]],[[76.04,51.75]],[[77.46,51.49]],[[79.08,51.31]],[[80.37,51.44]]],
  'ox-fish': [93,65],
  'ox-bubble': [[[95.7,53.18]],[[95.38,53.54]],[[94.37,53.67]],[[92.95,53.53]],[[91.45,53.17]],[[90.22,52.68]],[[89.56,52.19]],[[89.71,51.83]],[[90.68,51.69]],[[92.24,51.83]],[[93.92,52.19]],[[95.18,52.68]]],
  'human-sleep': [[68.04,17.84],[67.72,18.12],[66.66,18.83],[65.22,19.67],[63.89,20.36],[63.05,20.76],[62.82,20.87],[63.17,20.72],[64.01,20.28],[65.95,12.86],[66.52,18.77],[67.58,18.09]],
  'human-coffee': [[[63.6,16.91],[97.82,54.32]],[[63.63,17.11],[97.67,54.42]],[[63.52,17.65],[97.07,53.95]],[[63.35,18.36],[96.26,51.46]],[[63.15,19.03],[95.17,46.44]],[[63.01,19.48],[93.48,39.19]],[[62.99,19.59],[90.96,31.13]],[[63.25,19.05],[87.96,24.13]],[[63.7,17.97],[85.49,19.53]],[[63.96,17.36],[84.54,17.91]],[[64.07,17.17],[84.4,17.58]],[[64.24,16.85],[84.06,16.98]],[[64.36,16.63],[83.85,16.65]],[[64.37,16.71],[84.61,17.93]],[[64.27,17.09],[85.66,19.84]],[[64.08,17.66],[88.56,25.45]],[[63.84,18.28],[92.34,33.76]],[[63.61,18.81],[95.7,42.75]],[[63.45,19.14],[97.58,50.15]],[[63.42,19.22],[97.9,54.72]],[[63.32,19.41],[97.43,56.75]],[[63.1,19.81],[97.14,57.27]],[[63.0,19.99],[99.89,54.95]],[[63.41,19.22],[102.46,52.3]],[[64.04,17.59],[97.89,56.93]],[[64.05,16.92],[92.45,60.96]],[[63.72,17.18],[94.76,60.02]],[[63.53,17.16],[97.01,58.72]],[[63.52,16.98],[97.64,57.05]],[[63.56,16.88],[97.73,54.36]]],
  'human-fish': [99.38,52.722],
  'human-bubble': [[[71.84,16.29],[102.89,44.64]],[[71.6,16.35],[103.22,44.42]],[[70.67,16.52],[103.46,44.08]],[[69.31,16.72],[103.55,43.73]],[[67.89,16.89],[103.48,43.44]],[[66.82,16.99],[103.25,43.3]],[[66.37,17.02],[102.93,43.35]],[[66.65,16.98],[102.59,43.57]],[[67.57,16.87],[102.32,43.9]],[[68.9,16.7],[102.22,44.26]],[[70.29,16.51],[102.3,44.54]],[[71.36,16.35],[102.55,44.68]]],
  'fox-sleep': [[94.09,48.85],[93.98,49.22],[92.7,50.38],[90.65,51.87],[88.52,53.21],[86.94,54.1],[86.2,54.47],[86.35,54.27],[87.36,53.5],[89.73,42.01],[91.17,50.7],[93.03,49.42]],
  'fox-coffee': [[[79.9,47.71]],[[79.0,50.81]],[[77.09,53.38]],[[75.9,53.33]],[[75.06,51.73]],[[74.25,48.78]],[[73.24,51.24]],[[73.46,48.69]],[[74.37,47.85]],[[75.9,47.46]],[[77.66,47.18]],[[79.14,47.29]]],
  'fox-fish': [93,65],
  'fox-bubble': [[[94.64,48.77]],[[94.44,49.27]],[[93.4,49.54]],[[91.8,49.48]],[[90.04,49.12]],[[88.54,48.55]],[[87.7,47.93]],[[87.77,47.43]],[[88.78,47.18]],[[90.49,47.24]],[[92.39,47.6]],[[93.91,48.16]]],
  'hare-sleep': [[67.66,28.33],[67.36,28.61],[66.37,29.31],[65.01,30.16],[63.74,30.86],[62.94,31.29],[62.72,31.41],[63.05,31.24],[63.84,30.79],[65.65,23.55],[66.22,29.24],[67.23,28.58]],
  'hare-coffee': [[[63.16,27.35],[92.45,59.87]],[[63.19,27.54],[92.31,59.97]],[[63.1,28.07],[91.79,59.52]],[[62.94,28.76],[91.08,57.26]],[[62.76,29.42],[90.12,52.76]],[[62.63,29.86],[88.64,46.3]],[[62.61,29.98],[86.43,39.18]],[[62.86,29.46],[83.8,33.01]],[[63.28,28.42],[81.63,28.97]],[[63.52,27.83],[80.8,27.55]],[[63.62,27.66],[80.67,27.26]],[[63.78,27.36],[80.38,26.74]],[[63.89,27.16],[80.19,26.44]],[[63.9,27.24],[80.86,27.57]],[[63.81,27.62],[81.78,29.24]],[[63.64,28.18],[84.32,34.17]],[[63.42,28.79],[87.64,41.5]],[[63.21,29.31],[90.58,49.49]],[[63.06,29.64],[92.24,56.13]],[[63.03,29.73],[92.51,60.3]],[[62.94,29.91],[92.1,62.2]],[[62.73,30.31],[91.85,62.69]],[[62.64,30.48],[94.26,60.68]],[[63.02,29.73],[96.51,58.38]],[[63.59,28.14],[92.5,62.39]],[[63.59,27.46],[87.73,65.88]],[[63.27,27.66],[89.76,65.07]],[[63.1,27.62],[91.73,63.95]],[[63.09,27.42],[92.28,62.37]],[[63.12,27.32],[92.37,59.91]]],
  'hare-fish': [93.81,58.431],
  'hare-bubble': [[[71.06,26.79],[97.56,51.15]],[[70.83,26.86],[97.86,50.98]],[[69.96,27.03],[98.07,50.69]],[[68.68,27.25],[98.15,50.38]],[[67.34,27.43],[98.08,50.13]],[[66.32,27.54],[97.88,50.0]],[[65.89,27.57],[97.6,50.03]],[[66.15,27.52],[97.3,50.2]],[[67.02,27.39],[97.07,50.49]],[[68.27,27.21],[96.98,50.8]],[[69.59,27.01],[97.05,51.05]],[[70.61,26.85],[97.27,51.18]]],
  'panda-sleep': [[69.44,28.33],[69.01,28.66],[67.62,29.51],[65.7,30.54],[63.9,31.42],[62.75,31.95],[62.43,32.11],[62.89,31.92],[64.01,31.37],[66.34,22.94],[67.39,29.48],[68.81,28.65]],
  'panda-coffee': [[[65.36,27.53],[100.99,58.96]],[[65.38,27.73],[100.81,59.05]],[[65.26,28.28],[100.12,58.66]],[[65.04,29.01],[99.14,56.52]],[[64.81,29.7],[97.83,52.12]],[[64.63,30.15],[95.91,45.69]],[[64.61,30.28],[93.14,38.49]],[[64.92,29.73],[89.9,32.21]],[[65.46,28.64],[87.25,28.06]],[[65.78,28.03],[86.23,26.6]],[[65.91,27.84],[86.08,26.3]],[[66.11,27.53],[85.72,25.76]],[[66.27,27.31],[85.49,25.46]],[[66.29,27.4],[86.3,26.62]],[[66.17,27.8],[87.43,28.35]],[[65.95,28.39],[90.53,33.4]],[[65.67,29.02],[94.65,40.83]],[[65.4,29.56],[98.37,48.8]],[[65.22,29.9],[100.59,55.29]],[[65.18,29.99],[101.13,59.22]],[[65.08,30.17],[100.78,60.92]],[[64.82,30.58],[100.53,61.34]],[[64.71,30.76],[103.55,59.19]],[[65.21,29.99],[106.37,56.76]],[[65.98,28.34],[101.37,61.05]],[[66.0,27.64],[95.46,64.77]],[[65.58,27.86],[97.99,63.89]],[[65.34,27.81],[100.44,62.68]],[[65.29,27.6],[100.96,61.3]],[[65.32,27.5],[100.91,59.01]]],
  'panda-fish': [102.333,57.799],
  'panda-bubble': [[[73.32,26.93],[105.42,50.71]],[[72.99,27.01],[105.75,50.49]],[[71.81,27.22],[105.99,50.17]],[[70.11,27.48],[106.08,49.84]],[[68.35,27.71],[106.0,49.59]],[[67.04,27.85],[105.78,49.49]],[[66.5,27.88],[105.46,49.55]],[[66.86,27.83],[105.12,49.77]],[[68.03,27.68],[104.86,50.08]],[[69.69,27.46],[104.76,50.41]],[[71.41,27.21],[104.85,50.66]],[[72.74,27.01],[105.09,50.77]]]
};
const mugTimes = [0, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16, 0.18, 0.2, 0.22, 0.245, 0.27, 0.29, 0.31, 0.33, 0.35, 0.37, 0.39, 0.41, 0.43, 0.45, 0.48, 0.51, 0.57, 0.66, 0.76, 0.85, 0.92, 0.96];
const dot = n => Math.round(n * 1000) / 1000;
const moveXY = (x, y, angle, scale) => `translate(${dot(x)}px,${dot(y)}px) rotate(${dot(angle)}deg) scale(${dot(scale)})`;

/** Prepare only the visible prop. The browser plays these keyframes with the sprite, without a JS frame loop
 * or adding a stylesheet to the chat page on every change. Only the small bending SVG paths need paint. */
export function drawProps(row, floor, duration) {
  const { pose, model, gear } = row, track = tracks[model + '-' + pose];
  if (!track) return [];
  const times = track.length === 30 ? mugTimes : track.map((_, i) => i / 12);
  // Measure the static status slot, never the animated checkmark.
  const r = row.node.getBoundingClientRect(), box = row.node.querySelector('.ai-spot').getBoundingClientRect();
  const right = box.left - r.left + 6.5, cy = box.y - r.y + box.height / 2;
  const clips = new Map();
  const clip = (name, frames) => {
    clips.set(name, frames);
    return `data-motion="${name}"`;
  };
  const xy = (name, points, ease = 'linear') => clip(name, points.map(([offset,x,y,a=0,s=1,opacity=1,easing = ease]) =>
    ({ offset, transform: moveXY(x,y,a,s), opacity, easing })));
  const path = (name, points, easing = 'ease-in-out') => clip(name, points.map(([offset,d]) =>
    ({ offset, d: `path("${d}")`, easing })));
  const at = (name, sprite) => `<g class="${name}" ${xy(name, track.map((frame,i) => [times[i], ...frame]), 'step-end')}>${sprite}</g>`;
  const soap=`<circle r="9.4" fill="url(#robot-soap)" fill-opacity=".8" stroke="#55b4d5" stroke-width=".95"/><path d="M-7 1Q-6 -5 -2 -6" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><path d="M2 7Q6 6 7 3" fill="none" stroke="#c094dd" stroke-width="1.1" stroke-linecap="round"/><circle r="1.2" cx="3" cy="-5" fill="white"/>`;
  let art='';
  if(pose==='sleep'){
    // The bubble pivots on the right nostril. A blink/pop never leaves a detached sphere.
    const breathe=xy('breath',[[0,0,0,0,0,0],[.08,0,0,0,.32,1],[.16,0,0,0,.54,1],[.26,0,0,0,.31,1],[.4,0,0,0,.77,1],[.5,0,0,0,.48,1],[.724,0,0,0,1,1],[.752,0,0,0,1.06,1],[.767,0,0,0,1.2,0],[1,0,0,0,0,0]],'ease-in-out');
    const pop=xy('puff',[[0,10,4,0,.6,0],[.75,10,4,0,.65,0],[.77,10,4,0,1,.9],[.82,10,4,0,1.13,0],[1,10,4,0,0,0]]);
    art=at('nostril',`<g transform="scale(${model==='ox'?.76:1})"><g ${breathe}><g transform="translate(9 3)">${soap}</g></g><path ${pop} d="M7 -7l2 -2M10 0h3M7 7l2 2M0 10v3" fill="none" stroke="#5eabcd" stroke-linecap="round" stroke-width="1.5"/></g>`);
  }
  if(pose==='coffee'){
    const mug=[];
    const anchor=floor?70:track[22][1][0];
    const rimRadius=Math.hypot(20,9);
    for(const [i,[lip,grip]] of track.entries()){
      const t=times[i];
      if(floor)continue;
      if(i>22&&i<29)continue;
      const q=i<7||i>16?0:[.28,.7,1,1,1,1,1,.78,.46,.15][i-7];
      const angle=(Math.atan2(grip[1]-lip[1],grip[0]-lip[0])-Math.atan2(9,20))*180/Math.PI*q;
      const sc=1+q*(Math.hypot(grip[0]-lip[0],grip[1]-lip[1])/rimRadius-1);
      mug.push([t,...grip,angle,sc,1,i===22||i===29?'ease-in-out':'step-end']);
    }
    // One physical cup, with the same rim, handle and decoration all the way across and back.
    if(floor)mug.push([0,anchor,84],[.46,anchor,84],[.5,anchor+4,82,3]);
    const offset=floor?-11:11;
    const left=row.node.querySelector('.ai-state').getBoundingClientRect().left-r.left;
    const meet=left-12,target=meet+offset*.75;
    mug.push([.55,107+offset,87,0,1,1,'ease-in-out'],[.67,target,87,0,.8,1,'ease-in-out'],
      [.735,target,floor?64:70,17,.72],[.78,target,floor?62:69,20,.74],[.83,target,floor?64:70,16,.72],
      [.865,target,87,0,.8,1,'linear'],[.94,108+offset,87,0,1,1,'ease-in-out']);
    // The gripper takes the cup back only after the return slide.
    if (floor) mug.push([.98,anchor,84],[1,anchor,84]);
    else mug.push([1,...track[0][1]]);
    mug.sort((a,b)=>a[0]-b[0]);
    const steam=xy('steam',[[0,0,0,0,1,.44],[.08,1,-6,0,.92,0],[.36,0,-1,0,1,0],[.43,0,-4,0,1,.54],[.52,0,-7,0,1,0],[.9,0,-1,0,1,0],[1,0,0,0,1,.44]]);
    const plate=xy('mugshade',[[0,89,95,0,.9,0],[.48,91,95,0,.9,0],[.55,107,96,0,1,.24],[.67,meet,96,0,1,.25],[.73,meet,96,0,.55,.06],[.83,meet,96,0,.55,.06],[.87,meet,96,0,1,.25],[.93,108,96,0,1,.24],[.965,91,95,0,.8,0],[1,91,95,0,.8,0]],'ease-in-out');
    art=`<ellipse rx="11" ry="1.6" fill="#906140" ${plate}/><g class="cup" ${xy('onecup',mug,'ease-in-out')}><g transform="scale(${floor?-1:1} 1)">
     <path ${steam} d="M-14 -14q-2 -3 0 -5t0 -4M-9 -14q-2 -2 0 -4t0 -4" stroke="#7c94a5" stroke-linecap="round" fill="none" stroke-width="1.6"/>
     <path d="M-3 -5C5 -7 5 5 -4 4" fill="none" stroke="#c76c2a" stroke-width="3"/>
     <path d="M-20 -9H-3L-4 5Q-4 8 -8 8H-15Q-19 8 -19 5Z" fill="url(#robot-ceramic)" stroke="#ba6124" stroke-width=".8"/>
     <path d="M-17 -6L-16 4" fill="none" stroke="#fff" opacity=".55" stroke-width="1.1" stroke-linecap="round"/>
     <ellipse class="rim" cx="-11.5" cy="-9" rx="8.5" ry="2.3" fill="#fff1dc"/><ellipse cx="-11.5" cy="-8.7" rx="7.2" ry="1.45" fill="#6f331d"/>
     <path d="M-11 4q-5 -3 -3 -5.5q1.5 -1.5 3 .4q1.5 -1.9 3 -.4q2 2.5 -3 5.5" fill="#fff"/>
    </g></g>`;
    if(floor){
      const points=track.map(([lip],i)=>[times[i],`M81 75 L86 59 L${lip[0]} ${lip[1]}`]);
      const tuck=xy('tuck',[[0,0,0,0,0,0],[.04,0,0,0,1,1],[.35,0,0,0,1,1],[.405,0,0,0,0,0],[1,0,0,0,0,0]]);
      art+=`<g transform="translate(81 75)"><g ${tuck}><path transform="translate(-81 -75)" class="straw" ${path('straw',points,'step-end')} stroke="#197985" fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="2.1"/></g></g>`;
    }
  }
  if(pose==='fish'){
    const [x, y] = track;
    // Tip, bend, and line end in card space. All three use precisely the same easing and sample times.
    const bucketX=111,bucketY=79;
    const poses=[
     [0,130,5,right,cy-4],[.24,130,5,right,cy-4],[.46,130,5,right,cy-4],
     [.5,136,10,right,cy+1],[.53,131,6,right,cy-3],[.56,138,12,right,cy+3],[.60,138,12,right,cy+3],
     [.65,119,-6,right-9,11],[.70,112,-8,right-55,4],
     [.75,110,-8,139,8],[.77,110,-7,bucketX,14],[.79,110,-6,bucketX,32],[.807,112,-3,bucketX,53],
     [.82,114,-2,bucketX,77],[.84,117,0,bucketX,86],[.867,120,1,bucketX,32],
     [.90,123,3,128,10],[.96,130,5,right,10],[1,130,5,right,cy-4]
    ];
    const rod=poses.map(([t,tx,ty])=>[t,`M${x} ${y} Q${x+10} ${ty+9} ${tx} ${ty}`]);
    const thread=poses.map(([t,tx,ty,bx,by])=>{
      const span=bx-tx, arc=span>40?Math.min(12,span*.073):1.2;
      return [t,`M${tx} ${ty} C${tx+span*.52} ${ty-arc} ${bx} ${Math.min(by-3,ty+1)} ${bx} ${by}`];
    });
    const tip=poses.map(([t,x,y])=>[t,x,y]);
    const bob=poses.map(([t,,,x,y])=>[t,x,y,0,1,t>=.65&&t<=.867?0:1]);
    const caught=poses.map(([t,,,x,y])=>[t,x,y,t<=.60?-100:t<.70?-22:t<.75?4:t<.77?-56:-90,t<.65?.5:1,t<=.60||t>=.84?0:1]);
    const dip=xy('bucket',[[0,bucketX,bucketY],[.815,bucketX,bucketY],[.845,bucketX,bucketY+2,0,1.05],[.88,bucketX,bucketY-1,0,.98],[.91,bucketX,bucketY],[1,bucketX,bucketY]],'ease-in-out');
    art=(floor?`<path d="M80 91H104M83 91L93 65L102 91" stroke="#47596b" fill="none" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`:'')+
    `<path class="thread" ${path('thread',thread)} fill="none" stroke="#456883" stroke-width="1.15" stroke-linecap="round"/>
    <path class="pole" ${path('rod',rod)} fill="none" stroke="#644229" stroke-width="3.5" stroke-linecap="round"/>
    <path ${path('glint',rod)} fill="none" stroke="#dd9750" stroke-width="1.55" stroke-linecap="round"/>
    <g class="rod-tip" ${xy('tip',tip,'ease-in-out')}><circle r="2.05" fill="#f6ce79" stroke="#795532" stroke-width=".8"/></g>
    <g transform="translate(${x},${y})"><path d="M-3 6L2 -6" stroke="#34455d" stroke-width="5" stroke-linecap="round"/>
    <circle cx="2" cy="-4" r="4.2" fill="url(#robot-steel)" stroke="#375975"/><circle cx="2" cy="-4" r="2" fill="#345470"/></g>
    <g class="float" ${xy('bob',bob,'ease-in-out')}>
     <path d="M0 -7V0" stroke="#c54f3d" stroke-width="1.1"/>
     <circle cy="-2.7" r="3.2" fill="#fffaf0" stroke="#cf5243" stroke-width=".8"/><path d="M-3.1 -3a3.1 3.1 0 0 1 6.2 0" fill="#ff6451"/>
    </g>
    <g ${dip}><path d="M-10 0Q0 -14 10 0" stroke="#7694a2" stroke-width="1.5" fill="none"/>
    <ellipse rx="10.5" ry="3.7" fill="#45acc9" stroke="#8ba7b4" stroke-width="1"/></g>
    <g class="koi" ${xy('catch',caught,'ease-in-out')}>
     <path d="M14 0L23 -5Q21 0 23 5Z" fill="#ed613e"/><path d="M5 -3Q8 -10 13 -3" fill="#e3693c"/>
     <ellipse cx="8.5" rx="8.6" ry="5.3" fill="url(#robot-koi)"/><path d="M9 -4Q11 0 9 4M13 -3Q15 0 13 3" stroke="#fff2d9" fill="none" stroke-width="1.4"/>
     <circle cx="4" cy="-1" r="1.25" fill="#263750"/>
    </g>
    <g class="pail" ${dip}><path d="M-10 0 Q0 6 10 0 L8 13 Q8 16 5 16H-5Q-8 16 -8 13Z" stroke="#66899f" stroke-width="1" fill="url(#robot-steel)"/>
     <path d="M-10 0Q0 6 10 0" stroke="#f9ffff" stroke-width="2" fill="none"/>
     <path d="M-9 7Q0 10 9 7L8.6 10Q0 13 -8.6 10Z" fill="#3896aa"/>
    </g>
    <g ${xy('splash',[[0,bucketX,79,0,0,0],[.82,bucketX,79,0,.45,0],[.85,bucketX,74,0,1,1],[.9,bucketX,78,0,1.33,0],[1,bucketX,78,0,1.33,0]])} fill="#409fc8">
    <circle cx="-7" cy="-3" r="1.6"/><circle cy="-6" r="1.45"/><circle cx="8" cy="-4" r="1.3"/></g>`;
  }
  if(pose==='bubble'){
    // The mask outlet is on the muzzle; only bipeds hold a wand. Its handle runs to the projected hand.
    const holes=track.map(([lip])=>[lip[0]+(floor?3:12),lip[1]+(floor?1:2)]);
    const wand=holes.map(([x,y],i)=>[times[i],x,y]);
    if(!floor){
      const stems=holes.map(([x,y],i)=>{
        const [gx,gy]=track[i][1],k=7/Math.hypot(gx-x,gy-y);
        return [times[i],`M${gx} ${gy} L${x+(gx-x)*k} ${y+(gy-y)*k}`];
      });
      art+=`<path class="wand-stem" ${path('wand',stems,'step-end')} fill="none" stroke="#c85276" stroke-width="2.65" stroke-linecap="round"/>
        <g class="wand" ${xy('wandpos',wand,'step-end')}>
        <circle r="7.2" fill="url(#robot-soap)" fill-opacity=".5" stroke="#db6086" stroke-width="2.3"/>
        <path d="M-5 -4Q-4 -6 -1 -6" fill="none" stroke="#fff1e9" stroke-linecap="round" stroke-width="1.3"/></g>`;
    }
    const origin=t=>holes[Math.floor(t*12)%12];
    const top=9;
    for(const [i,t] of [.008,.099,.19,.26].entries()){
      const [x,y]=origin(t),k=i===3?1:[.69,.5,.79][i],stop=t+.063;
      const route=[[0,x,y,0,.01,0],[t,x,y,0,.04,0],[t+.022,x+1,y,0,k*.38,1],[stop,x+6,y-1,0,k,1],[stop+.05,116,top,0,k,1]];
      if(i===3){
        route.push([.407,right-6,10,0,1,1],[.45,right,cy,0,1.05,1],[.49,right,cy,0,1.22,1],[.57,right,cy-7,0,1.15,1],[.675,right,cy-16,0,1.23,1],[.705,right,cy-16,0,1.45,0],[1,right,cy-16,0,1.45,0])
      }else{
        const dest=134+(right-134)*[.26,.53,.13][i]
        route.push([stop+.15,(116+dest)/2,5+i*4,0,k,.98],[stop+.33,dest,2-i*2,0,k,.8],[stop+.37,dest+5,-4,0,k*1.15,0],[1,dest+5,-4,0,.01,0])
      }
      art+=`<g class="soap soap-${i}" ${xy('soap'+i,route,'ease-in-out')}>${soap}</g>`
    }
  }
  gear.innerHTML = `<svg width="100%" height="100%" overflow="visible" aria-hidden="true">${art}</svg>`;
  return [...gear.querySelectorAll('[data-motion]')].map(node =>
    node.animate(clips.get(node.dataset.motion), { duration: duration * 1000, iterations: Infinity }));
}
