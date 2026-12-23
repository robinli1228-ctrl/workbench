import {agentIconEl,noticeIcon} from './role-icons.js';
import {t} from './i18n.js';

/** A small portrait for the user: the agents have brand tiles, so the one person in the queue is told apart at a glance. */
const PORTRAIT='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" aria-hidden="true"><path class="is-back" d="M0 0h40v40H0z"/><path class="is-shirt" d="M5 41c.6-8 6.5-11.600 15-11.600S34.400 33 35 41Z"/>'
  +'<path class="is-neck" d="M15.800 24h8.400v5.400a4.200 4.200 0 0 1-8.400 0Z"/><ellipse class="is-face" cx="20" cy="18.500" rx="7.800" ry="8.700"/>'
  +'<path class="is-hair" d="M11 19.500C9.600 11.300 13.600 6 20.400 6c6.900 0 10.400 5.300 8.700 13.500-.7-3.300-2-5.500-4-6.900-3.300 1.900-8.600 1.800-11 1.300-1.700 1.400-2.600 3.200-3.100 5.600Z"/></svg>';
const WIDE=/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;

/** Two Chinese characters or three letters are enough to know a role; mixed names stop at the same width. */
export function shortName(name) {
  let room=3,out='';
  for(const char of String(name||'').trim()){const width=WIDE.test(char)||char.length>1?1.5:1;if(width>room)break;room-=width;out+=char;}
  return out.trim();
}

const fullName=who=>who.kind==='me'?t('Me'):who.kind==='reminder'?t('Scheduled'):who.kind==='platform'?t('Platform'):who.name||t(who.kind==='guest'?'Guest':'Role');

function face(create,who) {
  const node=create('span',`queue-face is-${who.kind}`);
  if(who.kind==='me'||who.kind==='guest')node.innerHTML=PORTRAIT;
  else if(who.kind==='role'){const icon=agentIconEl(who.runtime);icon.removeAttribute('title');node.append(icon);}
  else node.innerHTML=noticeIcon(who.kind==='reminder'?'reminder':who.notice||'').svg;
  return node;
}

function half(create,side,people) {
  const node=create('span',`queue-route-${side}`),faces=create('span','queue-faces');
  // One name fits; for several, their icons say it and the tooltip lists the names.
  const shown=people.length>3?people.slice(0,2):people;
  faces.append(...shown.map(who=>face(create,who)));node.append(faces);
  const name=people.length===1?shortName(fullName(people[0])):people.length>shown.length?`+${people.length-shown.length}`:'';
  if(name){const label=create('span','queue-route-name',name);label.setAttribute('translate','no');node.append(label);}
  return node;
}

/** Sender > recipient as one capsule: the sender's half, in the sender's colour, ends in a point into the recipient's half. */
export function queueRoute(create,from,to) {
  const node=create('span','queue-route'),names=list=>list.map(fullName).join(t(', '));
  if(from.length){node.append(half(create,'from',from));node.dataset.from=from.length>1?'several':from[0].kind==='role'?from[0].runtime||'':from[0].kind;}
  node.append(half(create,'to',to));
  const label=from.length?t('{from} to {to}',{from:names(from),to:names(to)}):names(to);
  node.title=label;node.setAttribute('role','img');node.setAttribute('aria-label',label);
  return node;
}
