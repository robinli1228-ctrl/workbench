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

/** The entry pinned above the lists, and Settings → Assistant. */
export function assistantUI({api,getData,refreshState,create,unread,open,openSettings,isOpen,isShown}) {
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
    entry.className=`project-item${active?' active':''}${now?` is-${now}`:''}`;
    entry.querySelector('strong').textContent=name;
    entry.querySelector('.list-run-status').innerHTML=now==='asking'?UI_ICON.question:now==='unread'?UI_ICON.check:'';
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
    const key=JSON.stringify([getLanguage(),view,(getData().workers||[]).map(w=>[w.id,w.name,w.online,w.capabilities?.platformAssistant,usableRuntimes(w)])]);
    if(key!==shown&&!editing&&!saver.busy()){shown=key;reset();}
    const area=rules.elements.rules;
    if(view.rules!==shownRules&&!rulesSaver.busy()&&area!==document.activeElement&&(shownRules===null||area.value.trim()===shownRules)){shownRules=view.rules;area.value=view.rules;rulesSaver.reset();}
  }
  return {renderEntry,render,show(){shown='';if(!saver.busy())editing=false;say(feedback,'');say(rulesFeedback,'');render();}};
}
