import {t,getLanguage} from './i18n.js';
import {agentIconEl,UI_ICON} from './role-icons.js';

/** The CLIs with a faster way to serve a model; Antigravity has none, so its sessions show no icon. */
const FAST_CLIS=new Set(['codex','claude','grok']);
const joined=(parts,mark)=>parts.filter(Boolean).join(getLanguage()==='zh'?mark:', ');
const names=parts=>joined(parts,'\u3001');
const bare=id=>String(id||'').replace(/\[[^\]]*\]$/,'');

/**
 * Whether fast replies can be used for a model on a device: 'ready' with its option, 'variant' (the model already is the fast
 * one), 'model' (this model has none; `models` do), 'unknown' (a session that has not named its model yet), 'upgrade' (an
 * older Worker) or 'none' (the CLI has none).
 */
export function fastOption(worker,runtime,model) {
  if(!FAST_CLIS.has(runtime))return {state:'none'};
  if(worker?.capabilities?.fastReplies!==1)return {state:'upgrade'};
  const report=worker.runtimes?.find(r=>r.type===runtime),models=report?.models||[],wanted=bare(model);
  // A session that never chose a model runs the CLI's default; every current Codex model has the fast tier.
  const found=model?models.find(m=>m.id===model)||models.find(m=>bare(m.id)===wanted||bare(m.resolvedModel)===wanted):runtime==='codex'?models.find(m=>m.fast):null;
  if(found?.fast)return {state:'ready',info:found.fast,...(report.fastIssue?{issue:report.fastIssue}:{})};
  if(found&&models.some(m=>m.fast?.model===found.id))return {state:'variant'};
  if(!model&&!found)return {state:'unknown'};
  return {state:'model',models:models.filter(m=>m.fast).map(m=>m.name||m.id)};
}

/** What it does and what it costs, or why it cannot be turned on. */
export function fastNote(option) {
  const {state,info,models}=option;
  if(state==='upgrade')return t('Upgrade Workbench on this device to use fast replies');
  if(state==='unknown')return t('The model is not known yet; available after the first reply');
  if(state==='variant')return t('This model is already the fast version');
  if(state==='model')return models.length?t('This model has no fast replies; these do: {models}',{models:names(models)}):t('This model has no fast replies');
  if(state!=='ready')return '';
  if(option.issue)return t(option.issue==='extra_usage_disabled'?'Last reply was not sped up: this Claude account has usage credits turned off':option.issue==='cooldown'?'Last reply was not sped up: Claude is limiting fast replies for now and resumes them by itself':'Last reply was not sped up: Claude cannot serve it now');
  if(info.model)return t('Uses {model}, at a higher price',{model:info.model});
  if(info.cost==='credits')return t('Up to {speed}× speed, charged to usage credits on top of your plan',{speed:info.speed});
  return joined([info.speed?t('{speed}× speed',{speed:info.speed}):'',info.cost==='usage'?t('uses more quota'):''],'\uFF0C');
}

/** The composer icon: hollow while off, solid while on, faint where the model cannot; a tap still says why. `chosen` alone
    (turned on, but the model was changed to one without it) reads as on in the label while the icon stays faint. */
export function drawFastButton(button,{state,on,chosen=on,note}) {
  const look=`${state}|${on}|${chosen}|${note}`;if(button.dataset.look===look)return;button.dataset.look=look;
  button.hidden=state==='none';button.innerHTML=UI_ICON[on?'fastOn':'fast'];
  button.classList.toggle('is-on',on);button.classList.toggle('is-unavailable',state!=='ready'||chosen&&!on);
  const title=[chosen?t('Fast replies on'):state==='ready'?t('Fast replies off'):t('Fast replies'),note].filter(Boolean).join(' · ');
  button.title=title;button.setAttribute('aria-label',title);
}
export function createFastButton() {
  const button=document.createElement('button');button.type='button';button.className='chat-fast';return button;
}

/**
 * Group chat: each role has its own CLI, so the icon opens the list of roles with a switch each. `getRoles()` returns
 * [{role,name,model,option,on}] for the open chat; `save(roleIds,fast)` stores the choice.
 */
export function createFastMenu({button,anchor,getRoles,save,onError=()=>{}}) {
  const menu=document.createElement('div');menu.className='fast-menu';menu.hidden=true;menu.id='chat-fast-menu';menu.setAttribute('role','group');menu.setAttribute('aria-label',t('Fast replies'));
  button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',menu.id);anchor.append(menu);
  const node=(tag,className,text)=>{const e=document.createElement(tag);if(className)e.className=className;if(text!==undefined)e.textContent=text;return e;};
  let busy=false,error='',scope=null;
  const close=()=>{error='';if(menu.hidden)return;menu.hidden=true;button.setAttribute('aria-expanded','false');};
  function row({key,icon,name,note,ids,on,ready,mixed=false}) {
    const line=node('label',`fast-row${ready?'':' is-unavailable'}`),text=node('span','fast-row-text');
    const title=node('strong','',name);title.translate=false;text.append(title,node('small','',note));line.append(icon,text);
    // A role left on with a model that has none keeps its switch, so the choice can still be taken back.
    if(!ready&&!on)return line;
    const wrap=node('span','settings-switch'),input=node('input');input.type='checkbox';input.checked=on;input.indeterminate=mixed;input.disabled=busy;input.dataset.key=key;input.setAttribute('aria-label',`${t('Fast replies')} · ${name}`);
    input.addEventListener('change',async()=>{
      const fast=!on,from=scope;busy=true;error='';
      for(const other of menu.querySelectorAll('input'))other.disabled=true;
      try{await save(ids,fast);}catch(failure){if(menu.hidden||scope!==from)onError(failure.message);else error=failure.message;}
      finally{busy=false;drawn='';const focused=document.activeElement===document.body||menu.contains(document.activeElement);update();if(focused)[...menu.querySelectorAll('input')].find(i=>i.dataset.key===key)?.focus({preventScroll:true});}
    });
    const track=node('span');track.setAttribute('aria-hidden','true');wrap.append(input,track);line.append(wrap);return line;
  }
  function draw(roles) {
    // While any role is on this switch turns them all off: saving money must never first turn more on.
    const ready=roles.filter(r=>r.option.state==='ready'),on=ready.filter(r=>r.on),rows=[];
    if(ready.length>1){const icon=node('span','fast-all');icon.innerHTML=UI_ICON.fast;
      rows.push(row({key:'all',icon,name:t('All roles'),note:on.length?t('On for {on} of {count} roles',{on:on.length,count:ready.length}):t('{count} roles can use it',{count:ready.length}),ids:(on.length?on:ready).map(r=>r.role.id),on:on.length>0,mixed:on.length>0&&on.length<ready.length,ready:true}));}
    for(const r of roles)rows.push(row({key:r.role.id,icon:agentIconEl(r.role.runtime,r.name),name:r.name,note:[r.model,r.option.state==='none'?t('This CLI has no fast replies'):fastNote(r.option)].filter(Boolean).join(' · '),ids:[r.role.id],on:r.on,ready:r.option.state==='ready'}));
    if(error)rows.push(node('p','fast-error',error));
    const top=menu.scrollTop;menu.replaceChildren(...rows);menu.scrollTop=top;
  }
  let drawn='';
  /** `chat` names the open chat: the menu of another one closes instead of changing under the pointer. */
  function update(chat=scope) {
    if(chat!==scope){scope=chat;close();}
    const roles=getRoles(),usable=roles.filter(r=>r.option.state!=='none'),chosen=roles.filter(r=>r.on&&r.option.state==='ready'),on=chosen.filter(r=>!r.option.issue);
    drawFastButton(button,{state:usable.length?usable.some(r=>r.option.state==='ready')?'ready':'model':'none',on:on.length>0,chosen:chosen.length>0,note:names(chosen.map(r=>r.name))});
    if(button.hidden)close();
    if(menu.hidden||busy)return;
    const key=JSON.stringify([error,roles.map(r=>[r.role.id,r.role.runtime,r.name,r.model,r.option,r.on])]);
    if(key!==drawn||!menu.hasChildNodes()){drawn=key;draw(roles);}
  }
  button.addEventListener('click',()=>{if(!menu.hidden)return close();menu.hidden=false;drawn='';button.setAttribute('aria-expanded','true');update();});
  document.addEventListener('pointerdown',event=>{if(!menu.hidden&&!menu.contains(event.target)&&!button.contains(event.target))close();});
  // Safari does not focus a clicked button, so Escape is heard on the page while the menu is open.
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();close();button.focus();}},true);
  // The menu is part of the message form: Enter on a switch flips it, never sends the draft.
  menu.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();if(event.target.matches('input')&&!event.repeat)event.target.click();}});
  return {update,close};
}
