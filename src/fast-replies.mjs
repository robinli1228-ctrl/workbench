// Fast replies: the CLI's own faster serving of a model, chosen per page session or per role in one chat, off until the user
// turns it on because every CLI charges more for it. A Worker reports it on each model (`fast`): Codex as a service tier of a
// turn, Claude as its fast mode, Grok as a separate fast variant of the model; Agy has none.
import {conversationIdOf} from './group-conversations.mjs';

const recordId=(conversationId,roleId)=>JSON.stringify([conversationId,roleId]);
const bare=id=>String(id||'').replace(/\[[^\]]*\]$/,'');

/** The model's fast option on that device, or null; a CLI may record a session under the resolved name of a catalog alias. */
export function modelFast(worker,runtime,model) {
  const models=worker?.runtimes?.find(r=>r.type===runtime)?.models||[],wanted=bare(model);
  return (models.find(m=>m.id===model)||models.find(m=>bare(m.id)===wanted||bare(m.resolvedModel)===wanted))?.fast||null;
}

/**
 * What one turn tells the Worker. Nothing while the user never chose, so the CLI keeps its own setting; a choice whose model
 * has no fast option (it was changed since) runs at standard speed. An unknown model is left to the CLI.
 */
export function fastTurn(worker,runtime,model,choice) {
  if(typeof choice!=='boolean'||worker?.capabilities?.fastReplies!==1)return {};
  const info=modelFast(worker,runtime,model);
  if(!choice||(model&&!info))return {fast:false};
  return {fast:true,...(info?.model?{fastModel:info.model}:{})};
}

/** A role's choice in one chat holds only for the device and CLI it was made on: another one charges differently. */
export function chatRoleFast(db,context,role) {
  const saved=role?.id&&db.get('conversationRoleFast',recordId(conversationIdOf(context),role.id));
  return saved&&saved.projectId===context.projectId&&saved.nodeId===role.nodeId&&saved.runtime===role.runtime?saved.fast===true:null;
}

export function saveChatRoleFast(db,{projectId,conversationId,role,fast}) {
  return db.put('conversationRoleFast',{id:recordId(conversationId,role.id),projectId,conversationId,roleId:role.id,nodeId:role.nodeId,runtime:role.runtime,fast});
}

/** Grok keeps the last model of a session, so a terminal opened after a fast turn is given the session's own model again. */
export const grokOwnModel=(runtime,settings)=>runtime==='grok'&&settings&&typeof settings.fast==='boolean'&&settings.model?{model:settings.model}:{};

/**
 * What the last fast turn said about the account, kept on the runtime as `fastIssue`. Not the account's: a model that has no
 * fast option (typed with /model), or a process that still runs on an account the device has since left.
 */
export function applyFastState(runtimes,type,{issue=null,model=null},quotaIdentity=null) {
  const before=runtimes.find(r=>r.type===type);
  if(!before||(before.fastIssue||null)===issue||quotaIdentity&&before.quotaIdentity&&quotaIdentity!==before.quotaIdentity)return runtimes;
  if(issue&&model&&!modelFast({runtimes},type,model))return runtimes;
  const {fastIssue,...rest}=before;
  return runtimes.map(r=>r===before?{...rest,...(issue?{fastIssue:String(issue).slice(0,80)}:{})}:r);
}
