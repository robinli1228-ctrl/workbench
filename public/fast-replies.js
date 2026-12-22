import {t,getLanguage} from './i18n.js';
import {agentIconEl,UI_ICON} from './role-icons.js';

/** The CLIs with a faster way to serve a model; Antigravity has none, so its sessions show no icon. */
const FAST_CLIS=new Set(['codex','claude','grok']);
const joined=(parts,mark)=>parts.filter(Boolean).join(getLanguage()==='zh'?mark:', ');
const names=parts=>joined(parts,'\u3001');
const bare=id=>String(id||'').replace(/\[[^\]]*\]$/,'');

/**
 * Whether fast replies can be used for a model on a device: 'ready' with its option, 'variant' (the model already is the fast
 * one), 'model' (this model has none; `models` do), 'upgrade' (an older Worker) or 'none' (the CLI has none).
 */
export function fastOption(worker,runtime,model) {
  if(!FAST_CLIS.has(runtime))return {state:'none'};
  if(worker?.capabilities?.fastReplies!==1)return {state:'upgrade'};
  const models=worker.runtimes?.find(r=>r.type===runtime)?.models||[],wanted=bare(model);
  // A session that never chose a model runs the CLI's default; every current Codex model has the fast tier.
  const found=model?models.find(m=>m.id===model)||models.find(m=>bare(m.id)===wanted||bare(m.resolvedModel)===wanted):runtime==='codex'?models.find(m=>m.fast):null;
  if(found?.fast)return {state:'ready',info:found.fast};
  if(found&&models.some(m=>m.fast?.model===found.id))return {state:'variant'};
  return {state:'model',models:models.filter(m=>m.fast).map(m=>m.name||m.id)};
}

/** What it does and what it costs, or why it cannot be turned on. */
export function fastNote(option) {
  const {state,info,models}=option;
  if(state==='upgrade')return t('Upgrade Workbench on this device to use fast replies');
  if(state==='variant')return t('This model is already the fast version');
  if(state==='model')return models.length?t('This model has no fast replies; these do: {models}',{models:names(models)}):t('This model has no fast replies');
  if(state!=='ready')return '';
  if(info.model)return t('Uses {model}, at a higher price',{model:info.model});
  if(info.cost==='credits')return t('Up to {speed}× speed, charged to usage credits on top of your plan',{speed:info.speed});
  return joined([info.speed?t('{speed}× speed',{speed:info.speed}):'',info.cost==='usage'?t('uses more quota'):''],'\uFF0C');
}

/** The composer icon: hollow while off, solid while on, faint where the model cannot; a tap still says why. */
export function drawFastButton(button,{state,on,note}) {
  const look=`${state}|${on}|${note}`;if(button.dataset.look===look)return;button.dataset.look=look;
  button.hidden=state==='none';button.innerHTML=UI_ICON[on?'fastOn':'fast'];
  button.classList.toggle('is-on',on);button.classList.toggle('is-unavailable',state!=='ready');
  const title=[state==='ready'?t(on?'Fast replies on':'Fast replies off'):t('Fast replies'),note].filter(Boolean).join(' · ');
  button.title=title;button.setAttribute('aria-label',title);
}
export function createFastButton() {
  const button=document.createElement('button');button.type='button';button.className='chat-fast';return button;
}

/**
 * Group chat: each role has its own CLI, so the icon opens the list of roles with a switch each. `getRoles()` returns
 * [{role,name,model,option,on}] for the open chat; `save(roleIds,fast)` stores the choice.
 */
export function createFastMenu({button,anchor,getRoles,save}) {
  const menu=document.createElement('div');menu.className='fast-menu';menu.hidden=true;menu.id='chat-fast-menu';menu.setAttribute('role','group');menu.setAttribute('aria-label',t('Fast replies'));
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',menu.id);anchor.append(menu);
  const node=(tag,className,text)=>{const e=document.createElement(tag);if(className)e.className=className;if(text!==undefined)e.textContent=text;return e;};
  let busy=false,error='';
  const close=()=>{if(menu.hidden)return;menu.hidden=true;error='';button.setAttribute('aria-expanded','false');};
  function row({key,icon,name,note,ids,on,ready}) {
    const line=node('label',`fast-row${ready?'':' is-unavailable'}`),text=node('span','fast-row-text');
    const title=node('strong','',name);title.translate=false;text.append(title,node('small','',note));line.append(icon,text);
    if(!ready)return line;
    const wrap=node('span','settings-switch'),input=node('input');input.type='checkbox';input.checked=on;input.disabled=busy;input.dataset.key=key;input.setAttribute('aria-label',`${t('Fast replies')} · ${name}`);
    input.addEventListener('change',async()=>{
      const fast=input.checked;busy=true;error='';
      for(const other of menu.querySelectorAll('input'))other.disabled=true;
      try{await save(ids,fast);}catch(failure){error=failure.message;}
      finally{busy=false;const focused=document.activeElement===document.body||menu.contains(document.activeElement);update();if(focused)[...menu.querySelectorAll('input')].find(i=>i.dataset.key===key)?.focus({preventScroll:true});}
    });
    const track=node('span');track.setAttribute('aria-hidden','true');wrap.append(input,track);line.append(wrap);return line;
  }
  function draw(roles) {
    const ready=roles.filter(r=>r.option.state==='ready'),rows=[];
    if(ready.length>1){const icon=node('span','fast-all');icon.innerHTML=UI_ICON.fast;
      rows.push(row({key:'all',icon,name:t('All roles'),note:t('{count} roles can use it',{count:ready.length}),ids:ready.map(r=>r.role.id),on:ready.every(r=>r.on),ready:true}));}
    for(const r of roles)rows.push(row({key:r.role.id,icon:agentIconEl(r.role.runtime,r.name),name:r.name,note:[r.model,r.option.state==='none'?t('This CLI has no fast replies'):fastNote(r.option)].filter(Boolean).join(' · '),ids:[r.role.id],on:r.on,ready:r.option.state==='ready'}));
    if(error)rows.push(node('p','fast-error',error));
    const top=menu.scrollTop;menu.replaceChildren(...rows);menu.scrollTop=top;
  }
  let drawn='';
  function update() {
    const roles=getRoles(),usable=roles.filter(r=>r.option.state!=='none'),on=roles.filter(r=>r.on&&r.option.state==='ready');
    drawFastButton(button,{state:usable.length?usable.some(r=>r.option.state==='ready')?'ready':'model':'none',on:on.length>0,note:names(on.map(r=>r.name))});
    if(button.hidden)close();
    if(menu.hidden||busy)return;
    const key=JSON.stringify([error,roles.map(r=>[r.role.id,r.role.runtime,r.name,r.model,r.option,r.on])]);
    if(key!==drawn||!menu.hasChildNodes()){drawn=key;draw(roles);}
  }
  button.addEventListener('click',()=>{if(!menu.hidden)return close();menu.hidden=false;drawn='';button.setAttribute('aria-expanded','true');update();});
  document.addEventListener('pointerdown',event=>{if(!menu.hidden&&!menu.contains(event.target)&&!button.contains(event.target))close();});
  for(const target of [menu,button])target.addEventListener('keydown',event=>{if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();close();button.focus();}});
  return {update,close};
}
