import {t,getLanguage} from './i18n.js';
import {chatRoleModel} from './group-conversations.js';
import {UI_ICON} from './role-icons.js';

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

/** A role's option and choice in one chat, on the device, CLI and model it uses there. */
export function roleFast(data,role,conversationId) {
  const model=(chatRoleModel(data.conversationRoleModels,role,conversationId)||role).model;
  return {option:fastOption(data.workers?.find(w=>w.id===role.nodeId),role.runtime,model),chosen:chatRoleModel(data.conversationRoleFast,role,conversationId)?.fast===true};
}

/** Whether replies carry the red outline: chosen, on a model that has it. */
export const fastShown=({option,chosen})=>chosen&&['ready','unknown'].includes(option.state);

export const fastLabel=({option,chosen})=>[chosen?t('Fast replies on'):option.state==='ready'?t('Fast replies off'):t('Fast replies'),fastNote(option)].filter(Boolean).join(' \u00B7 ');

/** The bolt of a role card and of the Sessions page's model card: solid red while on, faint where it has no effect. */
export function fastButton(fast,name,click) {
  const on=fastShown(fast),button=document.createElement('button');
  button.type='button';button.className=`chat-icon-btn role-fast${on?' is-on':''}${fast.option.state==='ready'&&!(fast.chosen&&fast.option.issue)?'':' is-unavailable'}`;
  button.innerHTML=UI_ICON[on?'fastOn':'fast'];button.title=fastLabel(fast);button.setAttribute('aria-label',[name,button.title].filter(Boolean).join(' \u00B7 '));button.setAttribute('aria-pressed',String(fast.chosen));
  button.addEventListener('click',event=>{event.stopPropagation();void click();});
  return button;
}
