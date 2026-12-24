import {agentIconEl} from './role-icons.js';
import {clockText,fullTimeText} from './time-text.js';
import {t,getLanguage} from './i18n.js';

/**
 * What a turn sent to other roles, folded to one line inside that turn's own card: who got it, the first line of the first
 * message, and how many there were. Opened, every message is there as it was written.
 */
const CHEVRON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const FOLDED_HEIGHT=29;

/** Home's record of each turn's calls, by run id. A history read from an older saved copy has only the messages themselves. */
export function turnCallsByRun(messages,calls) {
  const turns=new Map(Object.entries(calls||{})),loose=new Map();
  for(const m of messages) {
    if(!callInTurn(m)||turns.has(m.runId))continue;
    const handoff=m.handoff||{},to=handoff.toRoles?.length?handoff.toRoles:[{id:handoff.toRoleId,name:handoff.toRole||''}];
    if(!loose.has(m.runId))loose.set(m.runId,{items:[]});
    loose.get(m.runId).items.push({id:m.id,text:handoff.summary||m.text||'',createdAt:m.createdAt,to});
  }
  for(const [id,sent] of loose)turns.set(id,sent);
  return turns;
}
/** A call belongs to the card of the turn that made it; one without a turn (imported history) stays a card of its own. */
export const callInTurn=message=>message.kind==='handoff'&&message.sender==='agent'&&Boolean(message.runId);

/** The first line with words in it, without its Markdown marks. Names like __init__.py keep their underscores. */
export function firstLine(text) {
  const lines=String(text||'').split(/\r?\n/).map(line=>line.replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/,'').replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1')
    .replace(/\*\*(?=\S)(.+?)\*\*/g,'$1').replace(/`+([^`]+)`+/g,'$1').trim()).filter(line=>line&&!/^(?:```.*|~~~.*|[-*_]{3,})$/.test(line));
  return lines.length>1?`${lines[0]}…`:lines[0]||'';
}

const unique=roles=>[...new Map(roles.map(role=>[role.id||role.name,role])).values()];

function faces(create,roles,runtimeOf) {
  const node=create('span','turn-calls-faces');node.title=roles.map(role=>role.name).filter(Boolean).join(t(', '));node.translate=false;
  node.setAttribute('role','img');node.setAttribute('aria-label',node.title);
  for(const role of roles){const icon=agentIconEl(role.runtime||runtimeOf(role));icon.removeAttribute('title');const face=create('span','turn-calls-face');face.append(icon);node.append(face);}
  return node;
}
function sentTime(create,at) {
  const node=create('time','turn-calls-time',clockText(at));
  if(at){node.dateTime=at;node.title=fullTimeText(at);}
  return node;
}

/** `text(item)` is the message as shown, `body(item)` the same drawn; the bodies are drawn when the line is first opened. */
export function turnCallsEl(create,{items,open=false,onToggle=()=>{},text,body,runtimeOf=()=>''}) {
  const node=create('div','turn-calls'),fold=create('div','turn-calls-fold'),peek=create('div','turn-calls-peek'),list=create('div','turn-calls-list'),toggle=create('button','turn-calls-toggle');
  node.dataset.calls=`${getLanguage()}:${items.length}`;
  peek.append(faces(create,unique(items.flatMap(item=>item.to)),runtimeOf),create('span','turn-calls-first',firstLine(text(items[0]))),sentTime(create,items[0].createdAt));
  peek.children[1].translate=false;
  if(items.length>1)peek.append(create('span','turn-calls-count',String(items.length)));
  toggle.type='button';toggle.innerHTML=CHEVRON;toggle.setAttribute('aria-label',t('Sent to other roles: {count}',{count:items.length}));
  const fill=()=>{if(list.childElementCount)return;
    for(const item of items){const row=create('div','turn-calls-item'),main=create('div','turn-calls-text');row.dataset.callId=item.id;main.append(body(item));row.append(faces(create,unique(item.to),runtimeOf),main,sentTime(create,item.createdAt));list.append(row);}};
  let opened=open,motion=null;
  const show=value=>{if(value)fill();fold.classList.toggle('is-open',value);toggle.setAttribute('aria-expanded',String(opened));};
  show(open);
  // One listener for the whole line: folded, anywhere on it opens; opened, only the arrow closes, so the text can be selected.
  fold.addEventListener('click',event=>{
    if(opened&&!event.target.closest('.turn-calls-toggle'))return;
    const from=fold.offsetHeight;motion?.cancel();fold.classList.remove('is-moving');
    opened=!opened;onToggle(opened);
    if(!fold.animate||matchMedia('(prefers-reduced-motion: reduce)').matches)return show(opened);
    // Closing keeps the messages in place until the line has shrunk to them.
    show(true);
    const to=opened?fold.offsetHeight:FOLDED_HEIGHT;fold.classList.add('is-moving');
    motion=fold.animate([{height:`${from}px`},{height:`${to}px`}],{duration:220,easing:'cubic-bezier(.2,.7,.2,1)'});
    motion.onfinish=()=>{fold.classList.remove('is-moving');show(opened);};
  });
  fold.append(peek,list,toggle);node.append(fold);
  return node;
}

/**
 * A card drawn again keeps its calls block when the calls are the same: only what is around it is replaced, in place, so a
 * press on the line, the opening motion, the keyboard focus and selected text all survive a reply that is still streaming.
 * Returns the card to show.
 */
export function keepTurnCalls(old,fresh) {
  let kept=old?.querySelector('.turn-calls'),twin=fresh.querySelector('.turn-calls');
  if(!kept||!twin||kept.dataset.calls!==twin.dataset.calls)return fresh;
  for(;kept!==old&&twin!==fresh;kept=kept.parentElement,twin=twin.parentElement) {
    const into=kept.parentElement,from=twin.parentElement,nodes=[...from.childNodes],at=nodes.indexOf(twin);
    for(const node of [...into.childNodes])if(node!==kept)node.remove();
    kept.before(...nodes.slice(0,at));kept.after(...nodes.slice(at+1));
    for(const {name} of [...into.attributes])if(!from.hasAttribute(name))into.removeAttribute(name);
    for(const {name,value} of from.attributes)if(into.getAttribute(name)!==value)into.setAttribute(name,value);
  }
  return old;
}
