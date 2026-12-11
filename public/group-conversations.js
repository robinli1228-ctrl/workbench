import {t} from './i18n.js';
import {closeIcon} from './role-icons.js';
import {renderModelUsageNotice} from './model-usage.js';

/** A saved override belongs to the role's current device and Agent binding. */
export function chatRoleModel(overrides,role,conversationId) {
  return overrides?.find(item=>item.projectId===role.projectId&&item.conversationId===conversationId
    &&item.roleId===role.id&&item.nodeId===role.nodeId&&item.runtime===role.runtime);
}

/** Capture the chat and binding at open time. The project editor has its own action and save path. */
export function createChatRoleModelUI({api,getSelection,getData,refreshState,create,openProjectSettings}) {
  const dialog=document.querySelector('#chat-role-model-dialog');
  const form=dialog.querySelector('form');
  const {model,effort}=form.elements;
  const title=dialog.querySelector('h2'),current=dialog.querySelector('[data-chat-role-model-current]');
  const status=dialog.querySelector('[role="status"]');
  const reset=form.querySelector('[data-chat-role-model-reset]'),save=form.querySelector('button[type="submit"]');
  const projectSettings=dialog.querySelector('[data-chat-role-project-settings]');
  let active=null,busy=false;

  function selectionIsCurrent(source) {
    const selected=getSelection();
    return source.projectId===selected.projectId&&source.conversationId===selected.conversationId&&source.generation===selected.generation;
  }
  function currentRole(source) {
    const data=getData();
    return (source.isSupervisor?data.supervisorRoles:data.roles)?.find(role=>role.id===source.roleId&&role.projectId===source.projectId&&!role.archivedAt);
  }
  function populate(select, options, value) {
    select.replaceChildren(...options.map(({id,name})=>{
      const option=create('option','',name||id);option.value=id;return option;
    }));
    select.value=value;
  }
  function renderEffort(value, retainSaved = false) {
    const selected=active.models.find(item=>item.id===model.value);
    const values=[...new Set(selected?.efforts||active.runtime?.efforts||[])].filter(Boolean);
    const options=[{id:'',name:'Use CLI default'},...values.map(id=>({id}))];
    if(retainSaved&&value&&!values.includes(value))options.push({id:value,name:t('{value} (saved; unavailable)',{value})});
    populate(effort,options,options.some(item=>item.id===value)?value:'');
    renderModelUsageNotice(form.querySelector('[data-model-usage-note]'),active.binding.runtime,selected||{id:model.value});
  }
  function controls() {
    if(!active)return;
    const available=active.models.some(item=>item.id===model.value);
    model.disabled=busy||!active.ready||!active.models.length;
    effort.disabled=busy||!active.ready||!available;
    save.disabled=busy||!active.ready||!available||(model.value===active.saved.model&&effort.value===(active.saved.effort||''));
    reset.disabled=busy||!active.ready||!active.override;
    projectSettings.disabled=busy;
  }
  function close() {active=null;dialog.close();}
  function open(role,isSupervisor) {
    const {projectId,conversationId,generation,ready}=getSelection();
    if(busy||!conversationId||projectId!==role.projectId)return;
    const data=getData(),chat=data.conversations?.find(item=>item.projectId===projectId&&item.id===conversationId);
    const worker=data.workers.find(item=>item.id===role.nodeId);
    const runtime=worker?.runtimes?.find(item=>item.type===role.runtime);
    const models=runtime?.available&&runtime.supported!==false?(runtime.models||[]):[];
    const override=chatRoleModel(data.conversationRoleModels,role,conversationId), saved=override||role;
    active={projectId,conversationId,generation,ready,roleId:role.id,isSupervisor,binding:{nodeId:role.nodeId,runtime:role.runtime},runtime,models,override,saved};
    title.textContent=t('Chat model · {name}',{name:isSupervisor?t('Manager@@roleCard'):role.name});
    dialog.querySelector('[data-chat-role-model-chat]').textContent=chat?.title||data.projects.find(item=>item.id===projectId)?.name||'';
    current.textContent=t(override?'This chat uses {model} · {effort}':'Project default · {model} · {effort}',{model:saved.model||'—',effort:saved.effort||t('Use CLI default')});
    const options=[{id:'',name:'Select model…'},...models];
    if(saved.model&&!models.some(item=>item.id===saved.model))options.push({id:saved.model,name:t('{value} (saved; unavailable)',{value:saved.model})});
    populate(model,options,saved.model||'');
    renderEffort(saved.effort||'',true);
    status.textContent=t(!ready?'Loading chat settings…':!models.length?'No models available from this role’s Agent.':'');
    controls();
    if(!dialog.open)dialog.showModal();
  }
  async function change(json) {
    const source=active;
    if(!source||busy||!source.ready||!selectionIsCurrent(source))return;
    const role=currentRole(source);
    if(!role||role.nodeId!==source.binding.nodeId||role.runtime!==source.binding.runtime){
      status.textContent=t('This role’s device or Agent changed. Reopen its chat model settings.');return;
    }
    busy=true;status.textContent='';controls();
    try {
      const path=[source.projectId,source.conversationId,source.roleId].map(encodeURIComponent);
      await api(`/api/projects/${path[0]}/conversations/${path[1]}/roles/${path[2]}/model`,{method:'PUT',json});
      await refreshState({quiet:true});
      if(active===source)close();
    } catch(error) {
      if(active===source)status.textContent=error.message;
    } finally {busy=false;controls();}
  }
  dialog.querySelector('#close-chat-role-model-dialog').onclick=close;
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  model.onchange=()=>{renderEffort(effort.value);status.textContent='';controls();};
  effort.onchange=()=>{status.textContent='';controls();};
  reset.onclick=()=>void change({inherit:true});
  form.onsubmit=event=>{event.preventDefault();if(!save.disabled)void change({model:model.value,effort:effort.value||null});};
  projectSettings.onclick=()=>{
    if(!active||!selectionIsCurrent(active))return;
    const {roleId,isSupervisor}=active;
    close();openProjectSettings(roleId,isSupervisor);
  };
  return {open,close,refresh(){
    if(!dialog.open){active=null;return;}
    if(!active)return;
    if(!selectionIsCurrent(active)){close();return;}
    const role=currentRole(active);
    if(!role){close();return;}
    if(!active.ready&&getSelection().ready)open(role,active.isSupervisor);
  }};
}

/** Creation changes navigation metadata only; the selected source is captured before any asynchronous work. */
export function createGroupConversationUI({api,getSelection,onCreated,onCopyTeam}) {
  const dialog=document.createElement('dialog');dialog.className='group-conversation-dialog';
  const heading=document.createElement('h3'),close=document.createElement('button');close.type='button';close.className='icon-button';closeIcon(close,t('Close'));
  const header=document.createElement('div');header.className='group-conversation-heading';header.append(heading,close);
  const branch=document.querySelector('#branch-group-chat'),copy=document.querySelector('#copy-project-team');
  const form=document.createElement('form'),label=document.createElement('label'),title=document.createElement('input'),note=document.createElement('p'),save=document.createElement('button'),error=document.createElement('p');
  title.id='group-conversation-title';title.required=true;title.maxLength=80;label.textContent=t('Chat title');label.append(title);
  note.textContent=t('Same project folders and roles; no messages or native context are copied. The original chat remains usable.');
  save.id='create-group-conversation';save.type='submit';save.className='primary';save.textContent=t('Create chat');error.setAttribute('role','status');
  form.append(label,note,error,save);dialog.append(header,form);document.body.append(dialog);
  let source=null,requestId=null,busy=false;
  close.onclick=()=>dialog.close();copy.onclick=()=>{const selection=getSelection();if(selection?.projectId)onCopyTeam?.({...selection});};
  document.querySelector('#new-project-chat').onclick=()=>open();
  branch.onclick=()=>{const selection=getSelection();if(selection?.projectId)onCopyTeam?.(selection,{branch:true});};
  form.onsubmit=async event=>{
    event.preventDefault();if(busy||!title.value.trim())return;
    busy=true;save.disabled=true;error.textContent='';requestId||=crypto.randomUUID();
    try{
      const created=await api(`/api/projects/${encodeURIComponent(source.projectId)}/conversations`,{method:'POST',json:{requestId,sourceConversationId:source.conversationId,title:title.value}});
      await onCreated(created);dialog.close();
    }catch(e){error.textContent=e.message;}finally{busy=false;save.disabled=false;}
  };
  function open(selection=getSelection()){
    if(!selection?.projectId||busy)return;
    source={...selection};requestId=null;heading.textContent=t('New chat in this project');title.value='';error.textContent='';
    if(!dialog.open)dialog.showModal();
    title.focus();
  }
  return {open};
}
