import {t,getLanguage} from './i18n.js';
import {UI_ICON} from './role-icons.js';
import {autoSave} from './auto-save.js';

/** The assistant lives in a project of its own that no project list shows. */
export const isAssistant=project=>project?.assistant===true;
export const ordinaryProjects=projects=>(projects||[]).filter(project=>!project.systemConfig);

const usableRuntimes=worker=>(worker?.runtimes||[]).filter(r=>['codex','claude','grok','agy'].includes(r.type)&&r.available&&r.authReady===true);
const modelValue=(runtime,model)=>runtime&&model?`${runtime}|${model}`:'';
/** What the choices of the tab offer for a device and a model; a saved choice stays listed when its device cannot report now. */
export function assistantChoices(workers,saved,{nodeId=saved.nodeId,choice=modelValue(saved.runtime,saved.model)}={}) {
  const devices=workers.filter(w=>w.online||w.id===saved.nodeId).map(w=>{
    const old=w.capabilities?.platformAssistant!==1;
    return {id:w.id,name:w.name||w.id,note:!w.online?'Offline':old?'Update Workbench on this device first':'',disabled:w.id!==saved.nodeId&&old};
  });
  // The saved device stays listed even when it was removed: the form never shows another one as chosen.
  if(saved.nodeId&&!devices.some(d=>d.id===saved.nodeId))devices.unshift({id:saved.nodeId,name:saved.nodeId,note:'Removed device',disabled:false});
  const groups=usableRuntimes(workers.find(w=>w.id===nodeId)).map(r=>({runtime:r.type,label:r.label||r.type,efforts:r.efforts,models:(r.models||[]).map(m=>({value:modelValue(r.type,m.id),name:m.name||m.id,efforts:m.efforts}))}));
  const kept=modelValue(saved.runtime,saved.model);
  if(kept&&nodeId===saved.nodeId&&!groups.some(g=>g.models.some(m=>m.value===kept)))groups.unshift({runtime:saved.runtime,label:saved.runtime,models:[{value:kept,name:saved.model}]});
  const group=groups.find(g=>g.models.some(m=>m.value===choice)),model=group?.models.find(m=>m.value===choice);
  const efforts=[...new Set(model?.efforts||group?.efforts||[])];
  if(saved.effort&&choice===kept&&!efforts.includes(saved.effort))efforts.unshift(saved.effort);
  return {devices,groups,choice:model?choice:'',efforts};
}

/** The WeChat connection as the status chip says it. */
export const wechatStatus=view=>!view?.bound?['off','Not connected']:({online:['ok','Connected'],expired:['bad','Connection ended, scan again'],offline:['warn','Interrupted, trying again']})[view.state]||['off','Connecting…'];
const LOGIN_STEP={loading:'Getting a code…',wait:'Scan with WeChat on your phone',scanned:'Confirm on your phone',code:'Enter the digits WeChat shows',expired:'The code expired, connect again',failed:'Connecting failed, try again'};

/** The entry beside the workbench's name, and Settings → Assistant. */
export function assistantUI({api,getData,refreshState,create,unread,open,openSettings,isOpen,isShown,wechatShown,formatTime=String}) {
  const entry=document.querySelector('#assistant-entry'),panel=document.querySelector('#settings-assistant-panel');
  const form=panel.querySelector('#assistant-form'),rules=panel.querySelector('#assistant-rules-form'),rulesCard=panel.querySelector('#assistant-rules-card');
  const chip=panel.querySelector('#assistant-status'),feedback=panel.querySelector('#assistant-feedback'),rulesFeedback=panel.querySelector('#assistant-rules-feedback'),openButton=panel.querySelector('#assistant-open');
  const state=()=>getData().assistant||null;
  entry.querySelector('.assistant-mark').innerHTML=UI_ICON.headset;

  function activity(view) {
    const marks=(getData().sidebarExecutions||[]).filter(item=>(item.conversationIds||item.projectIds||[]).includes(view.projectId));
    return marks.some(item=>!item.waiting)?'running':marks.length?'asking':unread.has(view.projectId)?'unread':'';
  }
  const titles={running:'In progress',asking:'Waiting for your answer',unread:'New reply, not read yet'};
  function renderEntry() {
    const view=state();entry.hidden=!view||Boolean(document.documentElement.dataset.share);if(!view)return;
    const now=view.configured?activity(view):'',active=isOpen(),name=t('Assistant');
    entry.className=`assistant-entry${active?' active':''}${now?` is-${now}`:''}`;
    entry.querySelector('.assistant-state').innerHTML=now==='asking'?UI_ICON.question:now==='unread'?UI_ICON.check:'';
    entry.title=now?`${name} · ${t(titles[now])}`:view.configured?name:`${name} · ${t('Not set up')}`;entry.setAttribute('aria-label',entry.title);
    if(active)entry.setAttribute('aria-current','page');else entry.removeAttribute('aria-current');
  }
  entry.addEventListener('click',()=>{const view=state();if(!view)return;if(view.configured)void open(view.projectId);else openSettings('assistant');});
  openButton.addEventListener('click',()=>{const view=state();if(view?.configured)void open(view.projectId);});

  const option=(value,text,{disabled=false,selected=false}={})=>{const node=create('option','',text);node.value=value;node.disabled=disabled;node.selected=selected;node.translate=false;return node;};
  function fill(nodeId,choice,effort) {
    const saved=state(),next=assistantChoices(getData().workers||[],saved,{nodeId,choice}),fields=form.elements;
    fields.nodeId.replaceChildren(...(saved.nodeId?[]:[option('',t('Select a device'),{selected:!nodeId})]),
      ...next.devices.map(d=>option(d.id,d.note?`${d.name} · ${t(d.note)}`:d.name,{disabled:d.disabled,selected:d.id===nodeId})));
    fields.model.replaceChildren(...(next.choice?[]:[option('',t('Select model'),{selected:true})]),...next.groups.map(group=>{
      const node=document.createElement('optgroup');node.label=group.label;node.append(...group.models.map(m=>option(m.value,m.name,{selected:m.value===next.choice})));return node;}));
    fields.effort.replaceChildren(option('',t('CLI default')),...next.efforts.map(id=>option(id,id,{selected:id===effort})));
    fields.model.disabled=!nodeId;fields.effort.disabled=!next.choice;
  }
  // The choices that depend on the changed one follow first; then the form saves itself.
  let editing=false;
  const chosen=()=>JSON.stringify([form.elements.nodeId.value,form.elements.model.value,form.elements.effort.value]);
  form.addEventListener('change',event=>{
    editing=true;feedback.hidden=true;const saved=state(),{nodeId,model,effort}=form.elements;
    // Back on the saved device, its model and effort come back with it.
    if(event.target===nodeId&&nodeId.value===saved.nodeId)fill(saved.nodeId,modelValue(saved.runtime,saved.model),saved.effort||'');
    else fill(nodeId.value,model.value,effort.value);
  });
  const say=(node,text)=>{node.textContent=text;node.hidden=!text;};
  const saver=autoSave(form,async()=>{
    const {nodeId,model,effort}=form.elements,[runtime,...rest]=model.value.split('|'),first=!state().configured,sent=chosen();
    if(first)say(feedback,t('Setting up…'));
    try{
      const saved=await api('/api/assistant',{method:'PUT',json:{nodeId:nodeId.value,runtime,model:rest.join('|'),effort:effort.value}});
      getData().assistant=saved;say(feedback,'');
      // Something else was chosen meanwhile: it stays in the form and is saved next.
      if(chosen()===sent)editing=false;
      await refreshState({quiet:true});render();
    }catch(error){
      // The choice did not take: the form shows what is in force, with the reason below.
      if(chosen()===sent)reset();
      say(feedback,t(error.message));return false;
    }
  },{snapshot:chosen});
  const rulesSaver=autoSave(rules,async()=>{
    const area=rules.elements.rules,sent=area.value;
    try{
      // Lines added to the rules since they were shown here come back with the answer.
      const saved=await api('/api/assistant',{method:'PUT',json:{rules:sent,base:shownRules??''}});
      getData().assistant=saved;shownRules=saved.rules;if(area.value===sent&&area!==document.activeElement)area.value=saved.rules;
      say(rulesFeedback,'');await refreshState({quiet:true});
    }
    catch(error){say(rulesFeedback,t(error.message));return false;}
  });

  let shown='',shownRules=null;
  function reset() {
    const saved=state();fill(saved.nodeId||'',modelValue(saved.runtime,saved.model),saved.effort||'');editing=false;saver.reset();
  }
  function render() {
    const view=state();if(!view||!isShown())return;
    const worker=(getData().workers||[]).find(w=>w.id===view.nodeId),now=view.configured?activity(view):'';
    const [tone,text]=!view.configured?['off','Not set up']:!worker?.online?['warn','Device offline']:now==='asking'?['warn','Waiting for your answer']:now==='running'?['ok','In progress']:['ok','Idle'];
    chip.className=`settings-chip ${tone}`;chip.textContent=t(text);openButton.hidden=!view.configured;rulesCard.hidden=!view.configured;
    // Drawn again only for something new, and never over a choice being made or words being typed.
    const {wechat:_wechat,tell:_tell,...choices}=view,key=JSON.stringify([getLanguage(),choices,(getData().workers||[]).map(w=>[w.id,w.name,w.online,w.capabilities?.platformAssistant,usableRuntimes(w)])]);
    if(key!==shown&&!editing&&!saver.busy()){shown=key;reset();}
    const area=rules.elements.rules;
    if(view.rules!==shownRules&&!rulesSaver.busy()&&area!==document.activeElement&&(shownRules===null||area.value.trim()===shownRules)){shownRules=view.rules;area.value=view.rules;rulesSaver.reset();}
  }

  // --- WeChat: its cards stand in Settings → Plugins ---
  const plugins=document.querySelector('#settings-plugins-panel'),wechatOn=()=>(getData().builtinPlugins||[]).includes('wechat');
  const wechat=Object.fromEntries(['card','status','bind','unbind','login','step','qr','code','cancel','last','sent','feedback'].map(name=>[name,plugins.querySelector(`#assistant-wechat-${name}`)]));
  // The code to scan is not part of the page state: it is read here, and only while the tab is open.
  let login=null,following=null,working=false;
  function renderWechat() {
    const view=state(),channel=view.wechat||{},[tone,text]=wechatStatus(channel);
    wechat.card.hidden=!view.configured||!wechatOn();
    wechat.status.className=`settings-chip ${tone}`;wechat.status.textContent=t(text);
    const over=Boolean(login)&&['expired','failed'].includes(login.state);
    wechat.bind.hidden=!over&&(Boolean(login)||channel.bound&&channel.state!=='expired');wechat.unbind.hidden=!channel.bound||Boolean(login);wechat.bind.disabled=wechat.unbind.disabled=working;
    wechat.login.hidden=!login;
    if(login){
      wechat.step.textContent=t(LOGIN_STEP[login.state]||LOGIN_STEP.wait);
      const shown=login.qr&&['wait','scanned'].includes(login.state);wechat.qr.hidden=!shown;wechat.qr.classList.toggle('is-scanned',login.state==='scanned');
      if(shown&&wechat.qr.dataset.code!==login.qr){wechat.qr.dataset.code=login.qr;wechat.qr.src=`data:image/svg+xml;charset=utf-8,${encodeURIComponent(login.qr)}`;}
      const asks=login.state==='code';if(asks&&wechat.code.hidden){wechat.code.hidden=false;wechat.code.value='';wechat.code.focus();}else if(!asks)wechat.code.hidden=true;
    }else{wechat.qr.removeAttribute('src');delete wechat.qr.dataset.code;wechat.code.hidden=true;}
    const last=channel.bound?channel.lastSend:null;wechat.last.hidden=!last;
    if(last)wechat.sent.textContent=last.delivered?formatTime(last.at):`${formatTime(last.at)} · ${t('not taken by WeChat; write anything there and it comes again')}`;
  }
  function follow(view) {
    login=view.login;getData().assistant={...state(),wechat:{...view,login:undefined}};
    clearTimeout(following);following=null;
    if(login&&!['expired','failed'].includes(login.state)&&wechatShown())following=setTimeout(async()=>{
      try{const next=await api('/api/assistant/wechat');if(following)follow(next);}catch{if(following&&login)follow({...state().wechat,login});}
    },1500);
    renderWechat();renderTell();
  }
  async function wechatAction(json) {
    if(working)return;working=true;say(wechat.feedback,'');renderWechat();
    try{follow(await api('/api/assistant/wechat',{method:'POST',json}));}catch(error){say(wechat.feedback,t(error.message));}
    finally{working=false;renderWechat();}
  }
  wechat.bind.addEventListener('click',()=>{login={state:'loading'};void wechatAction({action:'bind'}).then(()=>{if(login?.state==='loading'){login=null;renderWechat();}});});
  wechat.cancel.addEventListener('click',()=>void wechatAction({action:'cancel'}));
  wechat.unbind.addEventListener('click',()=>void wechatAction({action:'unbind'}));
  const enterCode=()=>{const code=wechat.code.value.trim();if(/^\d{4,12}$/.test(code)&&!wechat.code.hidden){wechat.code.value='';void wechatAction({action:'code',code});}};
  wechat.code.addEventListener('change',enterCode);
  wechat.code.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();enterCode();}});

  // --- When it tells me ---
  const tellCard=plugins.querySelector('#assistant-tell-card'),tellForm=plugins.querySelector('#assistant-tell-form'),tellFeedback=plugins.querySelector('#assistant-tell-feedback');
  const SUMMARY=['08:00','12:00','18:00','21:00','23:00'];let tellShown='';
  const tellSaver=autoSave(tellForm,async()=>{
    const {answers,failures,minutes,summary}=tellForm.elements;
    try{getData().assistant=await api('/api/assistant',{method:'PUT',json:{tell:{answers:answers.checked,failures:failures.checked,minutes:Number(minutes.value),summary:summary.value}}});say(tellFeedback,'');}
    catch(error){tellShown='';say(tellFeedback,t(error.message));return false;}
  },{snapshot:()=>JSON.stringify([...tellForm.elements].map(field=>field.type==='checkbox'?field.checked:field.value))});
  function renderTell() {
    const view=state(),tell=view.tell;tellCard.hidden=!view.configured||!wechatOn()||!view.wechat?.bound||!tell;
    const key=JSON.stringify([getLanguage(),tell]);if(tellCard.hidden||key===tellShown||tellSaver.busy())return;
    tellShown=key;const {answers,failures,minutes,summary}=tellForm.elements;
    answers.checked=tell.answers;failures.checked=tell.failures;
    minutes.replaceChildren(...[5,10,30,60].map(count=>option(String(count),t('{count} minutes',{count}),{selected:tell.minutes===count})),option('0',t('Only in the summary'),{selected:!tell.minutes}));
    const times=SUMMARY.includes(tell.summary)||!tell.summary?SUMMARY:[...SUMMARY,tell.summary].sort();
    summary.replaceChildren(...times.map(at=>option(at,t('Every day at {time}',{time:at}),{selected:tell.summary===at})),option('',t('No summary'),{selected:!tell.summary}));
    tellSaver.reset();
  }
  return {renderEntry,render(){render();if(state()&&wechatShown()){renderWechat();renderTell();}},wechatBound:()=>Boolean(state()?.wechat?.bound),show(){
    shown='';if(!saver.busy())editing=false;for(const node of [feedback,rulesFeedback])say(node,'');render();
  },showWechat(){
    for(const node of [wechat.feedback,tellFeedback])say(node,'');
    if(!state())return;renderWechat();renderTell();
    // A code asked for before the tab was left is still good.
    if(state().configured&&wechatOn())void api('/api/assistant/wechat').then(view=>{if(wechatShown()&&!working)follow(view);}).catch(()=>{});
  }};
}
