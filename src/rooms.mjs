import { tr } from './i18n.mjs';
import {registerCallOutcome,BLOCKED_NOTICE_MS} from './result-receipts.mjs';
import {conversationIdOf,resolveConversationId,assertConversationRecord,conversationRole,pinConversationRole} from './group-conversations.mjs';
import {modelFast,saveChatRoleFast} from './fast-replies.mjs';
import {assertBindingEditAllowed, applyToQueuedWork, activeRoleSwitch,roleSwitchWaitReason,effectiveExecutionRole} from './role-switch-policy.mjs';
import {sourceInputWaitReason} from './source-sync-input.mjs';
import { normalizeResponsibility } from './role-definition.mjs';
import { randomUUID } from 'node:crypto';
import { terminal } from './store.mjs';
import {reservedTerminalSlots} from './device-capacity.mjs';
import { runtimeIssue } from './runtime-probe.mjs';
import { cliUnavailable, cliFailureText, shortTime } from './cli-availability.mjs';
import { listRoleTemplates } from './role-templates.mjs';
import { isRoleConfigured, isSupervisorName, isBroadcastName } from './default-roles.mjs';
import { roleWorkspace } from './project-repositories.mjs';
import { executionConflict } from './execution-workspace.mjs';

import { lockRules } from './concurrent-writes.mjs';
import { folderProjectIds } from './shared-folder.mjs';
/** A takeover of another project bound to the same folder holds this one too; the reason names that project. */
const takeoverReason=(db,lock,projectId,nodeId)=>lock?.projectId&&lock.projectId!==projectId&&folderProjectIds(db,projectId,nodeId).includes(lock.projectId)?tr('rooms.sharedFolderTakeover',{project:db.get('projects',lock.projectId)?.name||lock.projectId}):tr('rooms.projectUnderManualTerminalTakeover');
import { resolveRolePermissionScope, withPermissionScope } from './role-permissions.mjs';
import { steeringWaitReason,supplementPending } from './role-steering.mjs';
import { ConversationContext } from './conversation-context.mjs';
import {RoleDiscussions} from './role-discussions.mjs';
import {ProactiveFollowup,followupFor,privateFollowup} from './proactive-followup.mjs';
import {legacyContinuationFeedback,waitQueueKey} from './coordination-wait.mjs';
import {turnCalls,turnOrder} from './turn-calls.mjs';
import {ASSISTANT_PROJECT_ID,ASSISTANT_ROLE_ID} from './assistant-matters.mjs';

const now = () => new Date().toISOString();

/** A turn that only handed work to peers and is waiting for them needs no extra room message: the handoff cards show it.
 *  An explicit business report is substantive output, even when the same turn also registered a wait. */
export function handoffOnly(run,report=run?.report){return run?.status==='succeeded'&&Boolean(run.handoffWait?.requestId)&&!['passed','failed','blocked','needs_input'].includes(report?.verdict);}

/** Arrival time, or the slot the user dragged the queued item into; priority ranks still come first. */
export const queueKey=t=>Number.isFinite(t.queueOrder)?t.queueOrder:(Date.parse(t.createdAt)||0);
/** The timer's own message (its request is the one adoptTask made for it). Work that roles hand out later in the chain it began carries scheduledJobId too, but is theirs. */
export const timerMessage=task=>Boolean(task.scheduledJobId)&&(!task.requestId||task.requestId===`task:${task.id}`);
/** Steering first, then queue order; a wake holds the slot of the wait it ends, so dragging the wait moves the wake too. */
export function orderRoleQueue(tasks,discussionUsed=()=>false) {
  const rank=t=>t.steering ? -1 : (t.discussionDeliveryId||t.discussionIntentId) ? (discussionUsed(t.roleSnapshot?.nodeId)?1:0) : timerMessage(t)||t.proactiveInitial ? 2 : 1;
  return [...tasks].sort((a,b)=>rank(a)-rank(b)||queueKey(a)-queueKey(b));
}
/** Reordering permutes the queued items' existing keys, so other projects' items keep their relative positions. */
export function reorderedQueueKeys(tasks,taskIds) {
  const byId=new Map(tasks.map(t=>[t.id,t]));
  if(new Set(taskIds).size!==taskIds.length||taskIds.some(id=>!byId.has(id)))throw new Error(tr('rooms.queueOrderMismatch'));
  const keys=taskIds.map(id=>queueKey(byId.get(id))).sort((a,b)=>a-b);
  return taskIds.map((id,index)=>[id,keys[index]+index*1e-3]);
}
/**
 * A message that waited in the queue joins the chat when its first reply starts (the page holds it in the queue until then),
 * so it never lands above messages sent while it waited. Not when another recipient already started: it is in the chat.
 */
export function placeAtStart(db,task,startedAt) {
  const message=task.sourceMessageId&&db.get('roomMessages',task.sourceMessageId);
  if(message?.sender!=='human'||message.orderAt)return;
  if((message.taskIds||[]).some(id=>id!==task.id&&!['ready','cancelled'].includes(db.get('tasks',id)?.status)))return;
  // The run's own start: its reply sorts there too, and on a tie the message's earlier receipt keeps it first.
  db.put('roomMessages',{...message,orderAt:startedAt||new Date().toISOString()});
}
export function mentionNames(text) {
  return [...new Set([...text.matchAll(/(?:^|[\s,.!?;:(\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a\uff08])@([\p{L}\p{N}_-]+)/gu)].map(m => m[1]))];
}

/** Recognize only explicit collective dispatch in the user's own text; quotes, negations, and exception scopes are not guessed at and are left to the supervisor to clarify.
 *  English and Chinese phrasings are both recognised; the Chinese patterns are \u-escaped. */
export function collectiveRoleScope(text) {
  const prose=text.replace(/```[\s\S]*?(?:```|$)/g,'').replace(/^\s*>.*$/gm,'').replace(/`[^`]*`|\u201c[^\u201d]*\u201d|\u300c[^\u300d]*\u300d|"[^"]*"/g,'');
  for(const sentence of prose.split(/[.!;\n\u3002\uff01\uff1f\uff1b]+/)) {
    const scope=collectiveRoleScopeEn(sentence)||collectiveRoleScopeZh(sentence);
    if(scope)return scope;
  }
  return null;
}
function collectiveRoleScopeEn(sentence) {
  const match=sentence.match(/\b(?:all|every|each)(?:\s+of)?(?:\s+the)?\s+(?:(?:(review(?:er|ing)?|audit(?:or|ing)?)\s+)?roles?\b|(reviewers|auditors)\b)[^.!?;\n]{0,40}?\b(?:review|audit|assess|evaluate|comment|give|provide|propose|participate|check|execute|handle|analy[sz]e)\b/i);
  if(!match)return null;
  const prefix=sentence.slice(0,match.index).split(',').at(-1).trim().replace(/^@(?:Supervisor|Manager)\s*/i, '');
  const head=match[0].match(/^\S+(?:\s+of)?(?:\s+the)?\s+(?:\S+\s+)?(?:roles?|reviewers|auditors)\b/i)?.[0]||match[0];
  const action=match[0].slice(head.length).replace(/^[,\s]+/,'').split(',')[0];
  const tail=sentence.slice(match.index+head.length).trim();
  // The collective roles must be the ones being asked to act, not the source material of a request like "summarize / refer to the existing opinions of all roles".
  if(/\?\s*$/.test(sentence)||(prefix&&!/\b(?:please|ask|have|let|get|make|want|need|require|arrange|request|tell|instruct|schedule|assign)(?:\s+(?:you\s+to|you|to|that|for))?$/i.test(prefix)))return null;
  if(/\b(?:don'?t|do not|no need|need not|without|shouldn'?t|should not|cannot|can'?t|must not|not|why|whether|if|how)\b/i.test(prefix+' '+action))return null;
  if(/\b(?:except|other than|apart from|besides|only)\b/i.test(sentence)||/^(?:'s|\u2019s|who|that|which|already|previously|earlier|have|has|had)\b/i.test(action)||/\balready\b|\bpreviously\b/i.test(action))return null;
  if(/^(?:that|who|which|whose)\b/i.test(tail))return null;
  return (match[1]||match[2])?'reviewers':'all';
}
function collectiveRoleScopeZh(sentence) {
  const match=sentence.match(/(?:\u6240\u6709|\u5168\u90e8|\u5404\u4e2a|\u6bcf\u4e2a|\u5404\u4f4d|\u6bcf\u4f4d|\u5404)(?:\u7684)?(?:(\u5ba1\u6838|\u5ba1\u67e5|\u8bc4\u5ba1|\u590d\u6838)(?:\u7684)?)?\u89d2\u8272[^\u3002\uff01\uff1f!?;\uff1b\n]{0,40}?(?:\u5ba1\u6838|\u8bc4\u5ba1|\u5ba1\u67e5|\u590d\u6838|\u53d1\u8868|\u7ed9\u51fa|\u63d0\u51fa|\u63d0\u4f9b|\u53c2\u4e0e|\u68c0\u67e5|\u6267\u884c|\u5904\u7406|\u5206\u6790)/);
  if(!match)return null;
  const prefix=sentence.slice(0,match.index).split(/[\uff0c,]/).at(-1).trim().replace(/^@(?:\u603b\u7ba1|\u4e3b\u7ba1)\s*/, '');
  const roleEnd=match[0].indexOf('\u89d2\u8272')+2;
  const action=match[0].slice(roleEnd).replace(/^[\uff0c,\s]+/,'').split(/[\uff0c,]/)[0];
  const tail=sentence.slice(match.index+roleEnd).trim();
  if(/\u5417\s*$/.test(sentence)||(prefix&&!/(?:\u8ba9|\u8bf7|\u5b89\u6392|\u8981\u6c42|\u5e0c\u671b)(?:\u8ba9|\u8bf7)?$/.test(prefix)))return null;
  if(/\u4e0d\u8981|\u4e0d\u7528|\u65e0\u9700|\u4e0d\u5fc5|\u4e0d\u9700\u8981|\u4e0d\u5e0c\u671b|\u4e0d\u8ba9|\u4e0d\u80fd|\u522b\u8ba9|\u4e3a\u4ec0\u4e48|\u4e3a\u4f55|\u662f\u5426|\u6709\u6ca1\u6709|\u600e\u4e48|\u5982\u4f55/.test(prefix+action))return null;
  if(/\u9664\u4e86|\u9664\u5916|\u4ec5\u8ba9|\u53ea\u8ba9|\u53ea\u6709/.test(sentence)||/^(?:\u7684|\u4e4b\u524d|\u6b64\u524d|\u5df2\u7ecf|\u66fe\u7ecf)/.test(action)||/\u90fd\u5df2\u7ecf|\u90fd\u66fe\u7ecf/.test(action))return null;
  if(/^(?:\u90fd|\u5df2|\u5df2\u7ecf|\u66fe\u7ecf|\u5206\u522b)*(?:\u7ed9\u51fa|\u63d0\u4f9b|\u63d0\u51fa|\u53d1\u8868|\u5ba1\u6838|\u5ba1\u67e5|\u8bc4\u5ba1|\u590d\u6838|\u5206\u6790|\u6267\u884c|\u5904\u7406)(?:\u8fc7|\u4e86)?\u7684/.test(tail))return null;
  return match[1]?'reviewers':'all';
}

const IMPLICIT_REPLY_MS=30*60000;

/** In a new project, a message with no @ goes to the fixed supervisor; an explicit @ dispatches to that role; @everyone and legacy project discussions are only stored. */
export class Rooms {
  constructor(db) { this.db = db; }

  /** Internal system dispatch has a real queued task, but never impersonates a human message. */
  postSystemTask(projectId,{id,roleId,text,source,sourceInputs=[],execution=null,conversationId}) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    return this.db.transaction(()=>{
      const role=conversationRole(this.db,conversationId,this.db.get('roles',roleId));
      if(role?.projectId!==projectId||role.archivedAt||!role.enabled||!isRoleConfigured(role))throw new Error(tr('rooms.roleDisabled2'));
      if(!['repair','peer','assignment','proactive_followup','call_outcome','task_return','task_start','stall_check','assistant_report','assistant_question'].includes(source?.kind))throw new Error(tr('rooms.projectNotFound'));
      const fingerprint=JSON.stringify({projectId,roleId,text,source,sourceInputs,execution,...(conversationId!==projectId?{conversationId}:{})}),prior=this.db.get('roomMessages',id);
      if(prior){if(prior.fingerprint!==fingerprint)throw new Error(tr('rooms.projectNotFound'));return prior;}
      const task=this.db.createTask({projectId,title:text.slice(0,80),prompt:text,model:role.model,mode:role.mode});
      this.db.put('tasks',{...task,conversationId,origin:'chat',roleId,roleSnapshot:role,sourceMessageId:id,contextPrepared:true,sourceInputs,execution,
        ...(source.kind==='proactive_followup'?{proactiveFollowup:source.context,proactiveInitial:true,backgroundFollowup:true}:{}),
        // A stall check runs in the background like a follow-up (no reply card, private result) without its silence rules.
        // Its CLI may still have write access, so it keeps the ordinary workspace lock and can queue behind the quiet turn.
        ...(source.kind==='stall_check'?{proactiveFollowup:source.context,backgroundFollowup:true,diagnosis:true}:{}),
        ...(source.kind==='repair'?{sourceConflictId:source.conflictId,sourceConflictGeneration:source.generation,sourceConflictAssignmentId:source.assignmentId}:{}),
        ...(source.kind==='peer'?{sourceConflictPeerId:source.conflictId}:{}),
        ...(source.kind==='assignment'?{sourceConflictAssignmentRequestId:source.conflictId}:{})});
      const platform=['proactive_followup','call_outcome','task_return','task_start','stall_check','assistant_report','assistant_question'].includes(source.kind);
      const message=this.db.put('roomMessages',{id,projectId,conversationId,sender:'system',senderName:platform?'Workbench':tr('sourceSync.systemName'),kind:platform?source.kind:'source_conflict',text,taskIds:[task.id],source,fingerprint,createdAt:now(),
        ...(source.kind==='proactive_followup'?{visibility:'internal',proactiveFollowup:source.context}:['call_outcome','task_return','task_start','stall_check','assistant_report','assistant_question'].includes(source.kind)?{visibility:'internal'}:{} )});
      this.touch(projectId,conversationId);return message;
    });
  }

  /** What the platform says for the assistant in its conversation without a turn (a question of a role, a report in the fixed form). */
  assistantNotice({id,text,internal=false,about=null}) {
    const role=this.db.get('roles',ASSISTANT_ROLE_ID),projectId=role.projectId;
    const message=this.db.put('roomMessages',{id,projectId,conversationId:projectId,sender:'agent',senderName:role.name,roleId:role.id,kind:'assistant_notice',text,replyToId:null,taskIds:[],...(internal?{visibility:'internal'}:{}),...(about?{about}:{}),createdAt:now()});
    this.touch(projectId,projectId);return message;
  }
  /** What the user said there that needs no turn: an answer a rule placed, or a message no turn could take. */
  assistantHeard({id,text,replyToId=null,via=null}) {
    const prior=this.db.get('roomMessages',id);if(prior)return prior;
    const projectId=this.db.get('roles',ASSISTANT_ROLE_ID).projectId;
    const message=this.db.put('roomMessages',{id,projectId,conversationId:projectId,sender:'human',senderName:this.#ownerName(),text,attachments:[],replyToId,taskIds:[],...(via?{via}:{}),createdAt:now()});
    this.touch(projectId,projectId);return message;
  }
  #ownerName(){return String(this.db.get('settings','main')?.ownerName||'').trim()||tr('rooms.me');}

  /**
   * The chat's latest final reply of a role, when it is from the last 30 minutes and that role can take work now: an
   * unaddressed message goes to whoever replied last. Otherwise (and when that is the supervisor) the default intake
   * decides, as before; a project without a supervisor keeps unaddressed messages as discussion.
   */
  implicitReply(projectId,conversationId) {
    const project=this.db.get('projects',projectId);
    if(!project?.supervisorRoleId)return null;
    const last=this.db.get('roomMessages',this.db.latestConversationMessageId(projectId,conversationId,{visibleOnly:true,finalReply:true})||'');
    if(!last?.runId||last.id!==`result-${last.runId}`||Date.now()-Date.parse(last.createdAt)>IMPLICIT_REPLY_MS)return null;
    const run=this.db.get('runs',last.runId),role=conversationRole(this.db,conversationId,this.db.get('roles',run?.roleId||''));
    if(!run||!role||role.id===project.supervisorRoleId||role.projectId!==projectId||!role.enabled||role.archivedAt||!isRoleConfigured(role))return null;
    return roleWorkspace(this.db,projectId,role.nodeId,role.repositoryId)&&!cliUnavailable(this.db.get('workers',role.nodeId),role.runtime,role.model)?last.id:null;
  }

  touch(projectId,conversationId=projectId) {
    const prior = this.db.get('rooms', conversationId);
    this.db.put('rooms', { id: conversationId, projectId, conversationId, revision: (prior?.revision || 0) + 1 });
  }

  /** Instruction settings are stored on the role record and copied at dispatch time; they never overwrite Markdown files in the user's repository. */
  saveRole(projectId, input) {
    const old = input.id && this.db.get('roles', input.id);
    assertBindingEditAllowed(this.db, old, input);
    return this.db.transaction(() => applyToQueuedWork(this.db, old, this.db.put('roles', this.validateRole(projectId, input))));
  }

  /** Update a single chat and its pending deliveries atomically, without touching a running turn. */
  setConversationRoleModel(projectId,conversationId,roleId,input) {
    return this.db.transaction(()=>{
      resolveConversationId(this.db,projectId,conversationId);
      const role=this.db.get('roles',roleId);
      if(!role||role.projectId!==projectId||role.archivedAt||role.platformAssistant)throw new Error(tr('rooms.roleDoesNotBelongProject'));
      if(activeRoleSwitch(this.db,roleId))throw new Error(tr('roleTerminal.switchBusy'));
      // The device and Agent the choice was made for (the dialog's): a role moved meanwhile is not given a model meant for another.
      if((input.nodeId!==undefined&&input.nodeId!==role.nodeId)||(input.runtime!==undefined&&input.runtime!==role.runtime))throw new Error(tr('rooms.roleConfigurationHasChangedReopen'));
      const before=conversationRole(this.db,conversationId,role);
      if(input.inherit===true){
        this.db.remove('conversationRoleModels',JSON.stringify([conversationId,roleId]));
      }else{
        if(typeof input.model!=='string'||!input.model.trim())throw new Error(tr('runtimeProbe.modelNotInDeviceS'));
        const worker=this.db.get('workers',role.nodeId), model=input.model.trim();
        const issue=runtimeIssue(worker,role.runtime,model);
        if(issue)throw new Error(issue);
        const runtime=worker.runtimes.find(r=>r.type===role.runtime&&r.supported);
        const efforts=runtime.models.find(m=>m.id===model)?.efforts??runtime.efforts??[];
        const effort=input.effort??null;
        if(effort!==null&&!efforts.includes(effort))throw new Error(tr('rooms.invalidReasoningEffort'));
        pinConversationRole(this.db,conversationId,{...role,model,effort});
      }
      const effective=conversationRole(this.db,conversationId,role);
      applyToQueuedWork(this.db,before,effective,conversationId);
      return effective;
    });
  }

  /** Turn fast replies on or off for some roles of one chat; the page sends all of them for its "all roles" switch. */
  setConversationFast(projectId,conversationId,{roleIds,fast}={}) {
    return this.db.transaction(()=>{
      const chat=resolveConversationId(this.db,projectId,conversationId);
      if(typeof fast!=='boolean'||!Array.isArray(roleIds)||!roleIds.length||roleIds.length>200)throw new Error(tr('rooms.invalidFastChoice'));
      return [...new Set(roleIds)].map(roleId=>{
        const role=this.db.get('roles',roleId);
        if(!role||role.projectId!==projectId||role.archivedAt||role.platformAssistant)throw new Error(tr('rooms.roleDoesNotBelongProject'));
        if(fast){
          const worker=this.db.get('workers',role.nodeId);
          if(worker?.capabilities?.fastReplies!==1)throw new Error(tr('rooms.fastWorkerUpgrade',{name:role.name}));
          if(!modelFast(worker,role.runtime,conversationRole(this.db,chat,role).model))throw new Error(tr('rooms.fastModelUnsupported',{name:role.name}));
        }
        return saveChatRoleFast(this.db,{projectId,conversationId:chat,role,fast});
      });
    });
  }

  /** Validate a draft without temporarily saving it as the live execution binding. */
  validateRole(projectId, input) {
    if (!this.db.get('projects', projectId)) throw new Error(tr('rooms.projectNotFound'));
    const old = input.id ? this.db.get('roles', input.id) : null;
    if (old?.systemSupervisor) throw new Error(tr('rooms.editSystemSupervisorThroughSupervisor'));
    if (input.id && old?.projectId !== projectId) throw new Error(tr('rooms.roleDoesNotBelongProject'));
    if (old?.archivedAt) throw new Error(tr('rooms.roleArchivedCannotBeModified'));
    if (old && input.revision !== undefined && input.revision !== (old.revision || 1)) throw new Error(tr('rooms.roleConfigurationHasChangedReopen'));
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(name)) throw new Error(tr('rooms.roleNamesMustBe1'));
    if (isBroadcastName(name) && old?.name !== name) throw new Error(tr('rooms.broadcastNameReserved'));
    if (isSupervisorName(name) && old?.name !== name) throw new Error(tr('rooms.supervisorFixedSystemRoleUse'));
    if (this.db.list('roles').some(r => r.projectId === projectId && r.name === name && r.id !== old?.id)) throw new Error(tr('rooms.projectAlreadyHasRoleWith'));
    const runtime = typeof input.runtime === 'string' ? input.runtime.trim() : '';
    const unchangedConfigured = Boolean(old && input.enabled === false && isRoleConfigured(old)
      && input.nodeId === old.nodeId && runtime === old.runtime && input.model === old.model);
    const repositoryId = null;
    const configured = unchangedConfigured || Boolean(input.nodeId && runtime && input.model && roleWorkspace(this.db, projectId, input.nodeId, repositoryId));
    if (input.enabled && !configured) throw new Error(tr('rooms.configureDeviceCliModelProject'));
    if (configured && !unchangedConfigured) {
      const issue = runtimeIssue(this.db.get('workers', input.nodeId), runtime, input.model);
      if (issue) throw new Error(issue);
    }
    if (typeof input.instructions !== 'string' || input.instructions.length > 12000) throw new Error(tr('rooms.roleInstructionsLimited12000Characters'));
    if (typeof input.enabled !== 'boolean') throw new Error(tr('rooms.enabledMustBeBoolean'));
    const autoApprove = true;
    let effort = null;
    if (input.effort != null && input.effort !== '') {
      effort = String(input.effort).trim();
      if (!effort || effort.length > 32) throw new Error(tr('rooms.invalidReasoningEffort'));
    }
    const templateKey = old ? old.templateKey : listRoleTemplates(this.db).find(t => t.key === input.templateKey)?.key;
    const permissionScope = resolveRolePermissionScope({ input, old, worker: this.db.get('workers', input.nodeId), runtime, configured, isNew: !old,
      message: (code, scope) => tr(`rolePermissions.${code}`, { scope }) });
    return withPermissionScope({ ...old, id: old?.id || randomUUID(), projectId, templateKey, revision: old ? (old.revision || 1) + 1 : 1,
      name, repositoryId, nodeId: configured ? input.nodeId : '', runtime: configured ? runtime : '', model: configured ? input.model : '',
      mode: 'workspace-write', effort, autoApprove, instructions: input.instructions.trim(), responsibility: normalizeResponsibility(input.responsibility, old?.responsibility || ''), configured, enabled: configured && input.enabled, updatedAt: now() }, permissionScope);
  }

  /** Definition edits do not run a CLI probe or change any execution binding, including for offline roles. */
  updateRoleDefinition(projectId, roleId, input) {
    const old = this.db.get('roles', roleId);
    if (!old || old.projectId !== projectId) throw new Error(tr('rooms.roleDoesNotBelongProject'));
    if (old.systemSupervisor || old.platformAssistant) throw new Error(tr('rooms.editSystemSupervisorThroughSupervisor'));
    if (old.archivedAt) throw new Error(tr('rooms.roleArchivedCannotBeModified'));
    if (!Number.isInteger(input?.revision) || input.revision !== (old.revision || 1)) throw new Error(tr('rooms.roleConfigurationHasChangedReopen'));
    if (Object.keys(input).some(key => !['revision', 'responsibility', 'instructions'].includes(key))
      || (!Object.hasOwn(input, 'responsibility') && !Object.hasOwn(input, 'instructions'))) throw new Error(tr('roleDefinition.onlyDefinitionFields'));
    if (Object.hasOwn(input, 'instructions') && (typeof input.instructions !== 'string' || input.instructions.length > 12000)) throw new Error(tr('rooms.roleInstructionsLimited12000Characters'));
    const updated = this.db.put('roles', { ...old, responsibility: normalizeResponsibility(input.responsibility, old.responsibility || ''),
      instructions: input.instructions === undefined ? old.instructions : input.instructions.trim(), revision: (old.revision || 1) + 1, updatedAt: now() });
    this.touch(projectId);
    return updated;
  }

  /** Archiving only hides a working role and keeps its history; unfinished work must be cancelled or handled first. */
  archiveRole(projectId, roleId) {
    return this.db.transaction(() => {
      const role = this.db.get('roles', roleId);
      if (role?.systemSupervisor) throw new Error(tr('rooms.fixedProjectSupervisorCannotBe'));
      if (activeRoleSwitch(this.db, roleId)) throw new Error('CLI switch in progress; cannot archive this role.');
      if (role?.projectId !== projectId) throw new Error(tr('rooms.roleDoesNotBelongProject2'));
      if (role.archivedAt) return role;
      const activeRun = this.db.activeRuns().some(r => r.projectId === projectId && r.roleId === roleId);
      const pendingTask = this.db.list('tasks').some(t => t.projectId === projectId && t.roleId === roleId && ['ready', 'in_progress', 'awaiting_acceptance'].includes(t.status));
      const pendingRequest = this.db.list('coordinationRequests').some(r => r.projectId === projectId && r.targetRoleId === roleId && !['succeeded', 'failed', 'cancelled'].includes(r.status));
      if (activeRun || pendingTask || pendingRequest) throw new Error(tr('rooms.roleStillHasUnfinishedWork'));
      return this.db.put('roles', { ...role, enabled: false, archivedAt: now(), updatedAt: now(), revision: (role.revision || 1) + 1 });
    });
  }

  /** The message and the execution records of all recipient roles are committed together; resending does not dispatch again. */
  post(projectId, { clientMessageId, text = '', replyToId = null, attachmentIds = [], targetRoleId = null, scheduledJobId = null, conversationId, guestName = null, guest: shared = false, via = null, relay = null }) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if (typeof clientMessageId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(clientMessageId)) throw new Error(tr('rooms.invalidMessageId'));
    if (typeof text !== 'string' || (!text.trim() && !attachmentIds.length) || text.length > 12000) throw new Error(tr('rooms.enterTextAddAttachmentText'));
    const attachments = this.attachments ? this.attachments.resolve(projectId, attachmentIds) : [];
    text = text.trim();
    const fingerprint = JSON.stringify({ projectId, text, replyToId, ...(attachmentIds.length ? { attachmentIds } : {}),...(targetRoleId?{targetRoleId}:{}),...(scheduledJobId?{scheduledJobId}:{}),...(conversationId!==projectId?{conversationId}:{}) });
    return this.db.transaction(() => {
      const prior = this.db.get('roomMessages', clientMessageId);
      if (prior) { if (prior.fingerprint !== fingerprint) throw new Error(tr('rooms.messageIdConflictsWithDifferent')); return prior; }
      // In the assistant's conversation everything is for the assistant: a name after @ there is a role somewhere else.
      if (projectId === ASSISTANT_PROJECT_ID) targetRoleId ||= ASSISTANT_ROLE_ID;
      if (!this.db.get('projects', projectId)) throw new Error(tr('rooms.projectNotFound2'));
      // Without @ or a quote, a message answers the role that replied last (within 30 minutes), as a quote of that reply would.
      if(!replyToId&&!targetRoleId&&!scheduledJobId&&!mentionNames(text).length)replyToId=this.implicitReply(projectId,conversationId);
      const quote = replyToId ? this.db.get('roomMessages', replyToId) : null;
      if (replyToId && quote?.projectId !== projectId) throw new Error(tr('rooms.quotedMessageDoesNotBelong'));
      if(quote)assertConversationRecord({projectId,conversationId},quote);
      const source = quote?.runId ? this.db.get('runs', quote.runId) : null;
      if(source)assertConversationRecord({projectId,conversationId},source);
      let fixedRole=targetRoleId?this.db.get('roles',targetRoleId):null;
      if(targetRoleId && fixedRole?.projectId!==projectId) throw new Error(tr('rooms.specifiedRoleDoesNotBelong'));
      const mentioned = fixedRole ? [fixedRole.name] : mentionNames(text);
      // Explicit recipients win; a reply otherwise resolves the saved sender, not the intake default.
      if(!mentioned.length&&quote?.sender==='agent'){
        const senderId=quote.roleId||(source?.projectId===projectId?source.roleId:null);
        fixedRole=senderId?this.db.get('roles',senderId):this.db.listProject('roles',projectId).find(r=>r.name===quote.senderName);
        if(fixedRole?.projectId!==projectId)throw new Error(tr('rooms.roleDoesNotExist',{name:quote.senderName}));
        mentioned.push(fixedRole.name);
      }
      const pingAll = !fixedRole && mentioned.some(isBroadcastName);
      const names = mentioned.filter(name => fixedRole || !isBroadcastName(name));
      const project = this.db.get('projects', projectId);
      const supervisorRole = project.supervisorRoleId ? this.db.get('roles', project.supervisorRoleId) : null;
      if (!mentioned.length && !quote && project.supervisorRoleId) names.push(supervisorRole?.name || tr('rooms.supervisor'));
      const broadcast = pingAll;
      let roles = [];
      if (names.length) {
        const knownRoles=this.db.listProject('roles',projectId),selected=new Map();
        for(const name of names){
          // The fixed Supervisor may have been created under a different display-name language, so @Supervisor / @\u603b\u7ba1 resolve through the project record.
          const role = conversationRole(this.db, conversationId, fixedRole || (!mentioned.length && project.supervisorRoleId ? supervisorRole : knownRoles.find(r => r.name === name) || (isSupervisorName(name) ? supervisorRole : null)));
          if (!role || role.projectId !== projectId) throw new Error(tr('rooms.roleDoesNotExist', { name }));
          if (!isRoleConfigured(role)) throw new Error(tr('rooms.roleHasNoDeviceCli', { name }));
          if (!role.enabled) throw new Error(tr('rooms.roleDisabled', { name }));
          if (!roleWorkspace(this.db, projectId, role.nodeId, role.repositoryId)) throw new Error(tr('rooms.roleHasNoRepositoryDirectory', { name }));
          // A CLI that cannot work now (signed out, quota used up, model gone) is named at once instead of queueing silently.
          const unavailable=!scheduledJobId&&cliUnavailable(this.db.get('workers',role.nodeId),role.runtime,role.model);
          if (unavailable) throw new Error(tr('rooms.roleCliUnavailable', { name: role.name, reason: unavailable }));
          selected.set(role.id,role);
          if(selected.size>4)throw new Error(tr('rooms.messageCanMentionAtMost'));
        }
        roles=[...selected.values()];
      }
      const scope=!broadcast&&!fixedRole&&roles.length===1&&roles[0].systemSupervisor?collectiveRoleScope(text):null;
      const participants=scope?this.db.list('roles').filter(r=>r.projectId===projectId&&!r.archivedAt&&r.enabled&&!r.systemSupervisor&&(scope==='all'||r.templateKey==='reviewer'||/review|audit|\u5ba1\u6838|\u5ba1\u67e5|\u8bc4\u5ba1|\u590d\u6838/i.test(r.name))):[];
      if(scope&&!participants.length)throw new Error(tr('rooms.noEnabledRoleInProject'));
      if(scope&&participants.length>12)throw new Error(tr('rooms.roundMatchesRolesExceedingLimit', { length: participants.length }));
      const schedulingTargets=participants.map(r=>r.id);
      const schedulingRoster=participants.map(r=>({id:r.id,name:r.name}));
      // Cross-device quotes carry conversation context; only explicit deliveries transfer code to another device.
      // Same-device workspace review retains its existing source-run behavior.
      const sourceRoles=source&&quote.kind!=='discussion'&&!source.roleSnapshot?.systemSupervisor
        ?roles.filter(r=>!r.systemSupervisor&&r.id!==(source.roleId||quote.roleId)&&r.nodeId===source.nodeId):[];
      if(sourceRoles.length&&(source.projectId!==projectId||source.status!=='succeeded'||!source.workspace))throw new Error(tr('rooms.onlyRunsCompletedSuccessfullyKept'));
      const taskIds = roles.map(role => {
        const reuseSource=sourceRoles.some(r=>r.id===role.id);
        // The original dispatch text is kept verbatim; quotes and recent conversation are attached separately by source in this turn's context pack.
        const prompt = text || tr('rooms.pleaseReviewAttachmentsInMessage');
        const task = this.db.createTask({ projectId, title: text.slice(0, 80) || tr('rooms.reviewAttachments'), prompt, model: role.model, mode: role.mode });
        this.db.put('tasks', { ...task, conversationId, origin: 'chat', sourceMessageId: clientMessageId, roleId: role.id, roleSnapshot: role,
          sourceRunId: reuseSource ? source.id : null, deliveryId: null,
          quoteMessageId:quote?.id||null,
          attachments: attachments.length ? attachments : (quote?.attachments?.length ? quote.attachments : source?.attachments || []), schedulingTargets,schedulingRoster,
          scheduledJobId,
          requiresCoordination: false, broadcast: broadcast || undefined });
        return task.id;
      });
      // A timed reminder is set by a role, not typed by the user, and says so where it appears.
      // A guest on a share link signs with the name they typed; the owner's messages carry the user name from Basic Settings.
      const guest = scheduledJobId ? null : typeof guestName === 'string' && guestName.trim() ? guestName.trim().slice(0, 32) : shared ? tr('rooms.guest') : null;
      const message = this.db.put('roomMessages', { id: clientMessageId, projectId, conversationId, sender: 'human', senderName: scheduledJobId ? tr('scheduledJobs.reminderSender') : guest || (relay === 'assistant' ? tr('assistantActions.ownAuthor') : this.#ownerName()), ...(guest ? { guest: true } : {}), ...(via ? { via } : {}), ...(relay ? { relay } : {}), ...(scheduledJobId ? { scheduledJobId } : {}), text, attachments, replyToId, taskIds, broadcast: broadcast || undefined, createdAt: now(), fingerprint });
      if(!project.systemConfig||project.assistant)new ConversationContext(this.db).enqueue(projectId,conversationId);
      this.touch(projectId,conversationId);
      return message;
    });
  }

  /** Paginate recent messages; the cursor must belong to the same project so that switching projects cannot leak history. */
  /** Read-only receipt for one composer send: is this exact client message id stored in this visible conversation? */
  messageReceipt(projectId, id, conversationId) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if (!this.db.get('projects', projectId)) throw new Error(tr('rooms.projectNotFound3'));
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error(tr('rooms.invalidMessageId'));
    const message = this.db.get('roomMessages', id);
    return { id, exists: Boolean(message && message.projectId === projectId && conversationIdOf(message) === conversationId && message.visibility !== 'internal') };
  }

  /** Quote the triggering feedback on result continuations without changing task origin or crossing chat/private boundaries. */
  replySourceFor(record) {
    const get=(kind,id)=>{
      const value=id?this.db.get(kind,id):null;
      return value?.projectId===record.projectId&&conversationIdOf(value)===conversationIdOf(record)&&value.visibility!=='internal'?value:null;
    };
    let request=get('coordinationRequests',record.requestId),seen=new Set();
    while(request){
      if(seen.has(request.id))return null;
      seen.add(request.id);
      if(request.kind!=='continuation'){
        const call=get('roomMessages',request.callMessageId||`call:${request.id}`);
        if(call)return call;
        if(request.callMessageId)return null;
      }
      if(request.reassignedFrom){
        const previous=get('coordinationRequests',request.reassignedFrom);
        if(!previous||previous.reassignedTo!==request.id)return null;
        request=previous;continue;
      }
      if(request.kind!=='continuation')return request.parentRequestId||['consult','handoff'].includes(request.kind)?null:get('roomMessages',record.sourceMessageId);
      const previous=get('coordinationRequests',request.continuationOf);
      if(!previous||previous.targetRoleId!==request.targetRoleId)return null;
      if(request.wakeReason!=='results')return null;
      const feedback=Object.hasOwn(request,'continuationFeedback')?request.continuationFeedback:legacyContinuationFeedback(this.db,request,previous);
      if(!feedback)return null;
      const sourceRun=get('runs',feedback.runId),sourceRequest=get('coordinationRequests',feedback.requestId);
      if(!sourceRun||!sourceRequest||sourceRun.requestId!==sourceRequest.id||sourceRun.roleId!==sourceRequest.targetRoleId||!terminal.has(sourceRun.status))return null;
      const result=get('roomMessages',`result-${sourceRun.id}`);
      return result?.runId===sourceRun.id&&result.sender==='agent'&&result.roleId===sourceRun.roleId?result:null;
    }
    return record.requestId?null:get('roomMessages',record.sourceMessageId);
  }

  messages(projectId, before, conversationId, afterReceipt) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if (!this.db.get('projects', projectId)) throw new Error(tr('rooms.projectNotFound3'));
    // Chat order is trigger time: a run's reply sits where the run was triggered (its live card's place); everything else at its own creation.
    const receipts=this.db.receiptSeqs(projectId),runAt=new Map();
    const orderAt=m=>{if(m.orderAt)return m.orderAt;if(m.sender==='agent'&&m.runId&&m.id===`result-${m.runId}`){if(!runAt.has(m.runId))runAt.set(m.runId,this.db.get('runs',m.runId)?.createdAt||null);return runAt.get(m.runId)||m.createdAt||'';}return m.createdAt||'';};
    const all = this.db.listProject('roomMessages',projectId).filter(m => conversationIdOf(m)===conversationId&&m.visibility!=='internal')
      .map((m,i)=>({...m,orderAt:orderAt(m),orderSeq:receipts.get(m.id)??i}))
      .sort((a,b)=>String(a.orderAt).localeCompare(String(b.orderAt))||a.orderSeq-b.orderSeq);
    const end = before ? all.findIndex(m => m.id === before) : all.length;
    if (end < 0) throw new Error(tr('rooms.historyCursorNotFound'));
    // Display order can place a newly received result before the latest page. Catch up by receipt separately,
    // in bounded batches, so a long-running turn never disappears when it finishes behind newer messages.
    const catchingUp=!before&&afterReceipt!==undefined&&afterReceipt!==null;
    const cursor=catchingUp?Number(afterReceipt):0;
    if(catchingUp&&(!Number.isSafeInteger(cursor)||cursor<0))throw Error('Invalid message receipt cursor');
    const updates=catchingUp?all.filter(m=>m.orderSeq>cursor).sort((a,b)=>a.orderSeq-b.orderSeq):[];
    const hasMoreUpdates=updates.length>60,updatePage=updates.slice(0,60);
    const receiptCursor=hasMoreUpdates?updatePage.at(-1).orderSeq:Math.max(cursor,0,...all.map(m=>m.orderSeq));
    const start = Math.max(0, end - 60), selected=new Map(all.slice(start,end).map(m=>[m.id,m]));
    for(const message of updatePage)selected.set(message.id,message);
    const page = [...selected.values()].sort((a,b)=>String(a.orderAt).localeCompare(String(b.orderAt))||a.orderSeq-b.orderSeq);
    return this.decoratePage(projectId,conversationId,{messages:page,hasMore:start>0,nextBefore:all[start]?.id||null,receiptCursor,hasMoreUpdates},!before);
  }

  /** A heartbeat or streamed token does not change a settled message or its quote. */
  chatPage(projectId,conversationId,cursor) {
    const revision=this.db.readRevision(['roomMessages','rooms','roles','tasks','coordinationRequests']);
    const key=JSON.stringify([projectId,conversationId,cursor]);
    if(revision!=null && this.lastPage?.revision===revision && this.lastPage.key===key)return this.lastPage.page;
    // A call is drawn in the card of the turn that made it: a page ending at the call ends at that turn's reply.
    const target=cursor?.through&&this.db.get('roomMessages',cursor.through),host=target?.kind==='handoff'&&target.runId?`result-${target.runId}`:'';
    const window=this.db.chatWindow(projectId,conversationId,host&&this.db.get('roomMessages',host)?{through:host}:cursor);
    const page={...this.decoratePage(projectId,conversationId,window,!window.nextAfter),projectId,conversationId};
    if(revision!=null)this.lastPage={key,revision,page};
    return page;
  }

  /** Keep quotes and live work accessible independently of the visible history window. */
  decoratePage(projectId,conversationId,page,includeLive) {
    const messages = page.messages.map(message => {
      const dialogue = this.messageDialogue(message);
      const run=message.sender==='agent'&&message.runId?this.db.get('runs',message.runId):null;
      // Correct legacy ancestral quotes in the read view only; explicit message replies and stored history remain intact.
      const derived=run?.projectId===projectId&&conversationIdOf(run)===conversationId&&message.replyToId===run.sourceMessageId;
      const source=derived?this.replySourceFor(run):message.replyToId?this.db.get('roomMessages',message.replyToId):null;
      const replySource=source?.projectId===projectId&&conversationIdOf(source)===conversationId&&source.visibility!=='internal'?this.quoteSummary(source):null;
      return {...message,...(derived?{replyToId:replySource?.id||null}:{}),...(dialogue?{dialogue}:{}),...(replySource?{replySource}:{})};
    });
    // Include only bounded quote excerpts for active cards, even when their call is outside the visible page.
    const liveReplySources={};
    if(includeLive){
      const tasks=new Map(this.db.chatTasks().filter(t=>t.projectId===projectId&&conversationIdOf(t)===conversationId).map(t=>[t.id,t]));
      const taskIds=new Set([...messages.flatMap(m=>m.taskIds||[]),...this.db.activeRuns().filter(r=>r.projectId===projectId&&conversationIdOf(r)===conversationId).map(r=>r.taskId)]);
      for(const id of taskIds){const task=this.db.get('tasks',id);if(task?.projectId===projectId&&conversationIdOf(task)===conversationId)tasks.set(id,task);}
      for(const task of tasks.values()){
        const source=this.replySourceFor(task);
        liveReplySources[task.id]=source?this.quoteSummary(source):null;
      }
    }
    // What each turn on this page sent to other roles, whole, even when some of it lies outside the visible page.
    const turns=new Set(messages.filter(m=>m.sender==='agent'&&m.runId).map(m=>m.runId)),calls={};
    if(includeLive)for(const run of this.db.activeRuns())if(run.projectId===projectId&&conversationIdOf(run)===conversationId)turns.add(run.id);
    for(const runId of turns){const sent=turnCalls(this.db,runId);if(sent)calls[runId]=sent;}
    // Their text is in `calls`, so the messages themselves go without it.
    const listed=new Set(Object.values(calls).flatMap(sent=>sent.items.map(item=>item.id)));
    return { ...page, messages:messages.map(m=>listed.has(m.id)?{...m,text:'',handoff:{...m.handoff,summary:''}}:m), liveReplySources, calls };
  }

  /** Quote metadata carries no private prompt or file contents; the original stays behind the history endpoint. */
  quoteSummary(source){return {id:source.id,projectId:source.projectId,conversationId:conversationIdOf(source),senderName:source.senderName,text:String(source.text||'').slice(0,240),attachments:(source.attachments||[]).map(a=>({name:a.name}))};}

  /** Resolve display-only recipients before pagination loses their source; never rewrite history or publish private Run output. */
  messageDialogue(message) {
    if (message.sender !== 'agent') return null;
    if (message.kind === 'handoff' && message.handoff?.fromRole && message.handoff?.toRole)
      return { from: message.handoff.fromRole, to: message.handoff.toRole };
    if (message.id !== `result-${message.runId}`) return null;
    const get = (kind, id) => {
      const record = id ? this.db.get(kind, id) : null;
      return record?.projectId === message.projectId && conversationIdOf(record)===conversationIdOf(message) ? record : null;
    };
    const run = get('runs', message.runId);
    let request = get('coordinationRequests', run?.requestId);
    const seen = new Set();
    while (request?.kind === 'continuation') {
      if (seen.has(request.id)) return null;
      seen.add(request.id);
      const previous = get('coordinationRequests', request.continuationOf);
      if (!previous || previous.targetRoleId !== request.targetRoleId) return null;
      request = previous;
    }
    if (!request?.parentRequestId) return null;
    const call = get('roomMessages', request.callMessageId||`call:${request.id}`);
    const source = get('runs', request.sourceRunId);
    const parent = get('coordinationRequests', request.parentRequestId);
    const role = get('roles', source?.roleId || parent?.targetRoleId);
    const to = call?.handoff?.fromRole || source?.roleSnapshot?.name || role?.name;
    return to ? { from: message.senderName, to } : null;
  }

  /** Only items still waiting in this chat's queue can be reordered; running or finished work keeps its history. */
  /** Queued messages and open waits ("wait:<request>") share one order; a wait's slot is where its wake will run. */
  reorderQueue(projectId, input) {
    let taskIds=Array.isArray(input?.taskIds)?input.taskIds.filter(id=>typeof id==='string'):[];
    if(!taskIds.length||taskIds.length>500)throw new Error(tr('rooms.queueOrderMismatch'));
    return this.db.transaction(()=>{
      const task=id=>{const value=this.db.get('tasks',id);return value&&{...value};};
      const items=taskIds.map(id=>{
        if(!id.startsWith('wait:'))return task(id);
        const request=this.db.get('coordinationRequests',id.slice(5));
        if(request?.status==='waiting_call'&&!request.continuationRequestId&&!request.steeringTaskId)
          return {...request,id,isWait:true,queueOrder:waitQueueKey(request),requestId:request.id};
        // A wait that woke between render and drop has handed its slot to its wake: move the wake instead, if it has not
        // started; one that ended any other way is dropped from the order.
        const wake=request?.continuationRequestId?this.db.get('coordinationRequests',request.continuationRequestId):null;
        const next=wake?.taskId?task(wake.taskId):null;
        return next?.status==='ready'&&!next.currentRunId?next:request?{dropped:true,projectId:request.projectId}:null;
      }).filter(item=>!(item?.dropped&&item.projectId===projectId));
      if(!items.length)return {taskIds:[]};
      if(items.some(t=>!t))throw new Error(tr('rooms.queueOrderMismatch'));
      const conversation=conversationIdOf(items[0]);
      if(new Set(items.map(i=>i.id)).size!==items.length||items.some(t=>t.projectId!==projectId||conversationIdOf(t)!==conversation
        ||(!t.isWait&&(t.origin!=='chat'||t.status!=='ready'||t.currentRunId))))throw new Error(tr('rooms.queueOrderMismatch'));
      taskIds=items.map(item=>item.id);
      const byId=new Map(items.map(item=>[item.id,item]));
      for(const [id,queueOrder] of reorderedQueueKeys(items,taskIds)) {
        const item=byId.get(id);
        if(item.isWait)this.db.put('coordinationRequests',{...this.db.get('coordinationRequests',item.requestId),queueOrder});
        else this.db.put('tasks',{...this.db.get('tasks',id),queueOrder});
      }
      return {taskIds};
    });
  }

  /** Queued chat messages of one group conversation, as the queue above its composer lists them. */
  queuedChatTasks(projectId,conversationId) {
    return this.db.chatTasks(['ready']).filter(t=>t.projectId===projectId&&conversationIdOf(t)===conversationId&&!t.currentRunId);
  }
  /** Pause keeps a conversation's queued messages after the running replies end (Steer now still goes ahead); like the Sessions
   * queue it only exists while something waits, so pausing an empty queue does nothing and an emptied queue un-pauses itself. */
  setQueuePaused(projectId,{paused,conversationId}={}) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if(typeof paused!=='boolean')throw new Error(tr('rooms.queuePauseInvalid'));
    return this.db.transaction(()=>{
      if(paused&&this.queuedChatTasks(projectId,conversationId).length)this.db.put('chatQueuePauses',{id:conversationId,projectId,conversationId,paused:true,updatedAt:new Date().toISOString()});
      else this.db.remove('chatQueuePauses',conversationId);
      return {paused:Boolean(this.db.get('chatQueuePauses',conversationId))};
    });
  }

  /** Recall one human message atomically, including its queued recipients; never stop a Run or rewrite the original. */
  editQueuedMessage(projectId,taskId,{commandId,conversationId}={}) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if(typeof commandId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(commandId))throw new Error(tr('rooms.invalidMessageId'));
    return this.db.transaction(()=>{
      const selected=this.db.get('tasks',taskId),message=selected&&this.db.get('roomMessages',selected.sourceMessageId);
      const belongs=value=>value?.projectId===projectId&&conversationIdOf(value)===conversationId;
      if(!belongs(selected)||!belongs(message)||message.sender!=='human'||!message.taskIds?.includes(taskId))throw new Error(tr('rooms.queueEditUnavailable'));
      const tasks=message.taskIds.map(id=>this.db.get('tasks',id));
      const editable=task=>belongs(task)&&task.origin==='chat'&&task.sourceMessageId===message.id&&!task.currentRunId&&!task.planId&&!task.scheduledJobId&&!task.continuationRunId&&!task.requiresCoordination&&!task.steering&&!supplementPending(this.db,task);
      const replay=tasks.every(task=>editable(task)&&task.status==='cancelled'&&task.queueEditId===commandId);
      if(!replay&&tasks.some(task=>!editable(task)||task.status!=='ready'))throw new Error(tr('rooms.queueEditUnavailable'));
      if(!replay){for(const task of tasks)this.db.put('tasks',{...this.cancel(task.id),queueEditId:commandId});this.touch(projectId,conversationId);}
      const quote=message.replyToId&&this.db.get('roomMessages',message.replyToId);
      return {message,requestIds:tasks.map(task=>task.requestId).filter(Boolean),replySource:belongs(quote)&&quote.visibility!=='internal'?this.quoteSummary(quote):null};
    });
  }

  cancel(taskId) {
    const task = this.db.get('tasks', taskId);
    if (task?.origin !== 'chat' || task.currentRunId || !['ready', 'cancelled'].includes(task.status)) throw new Error(tr('rooms.onlyGroupChatAssignmentsHave'));
    // Being added to the role's running turn: the CLI may already hold it, so it cannot be taken back here.
    if (supplementPending(this.db, task)) throw new Error(tr('rooms.messageBeingAdded'));
    return this.db.put('tasks', { ...task, status: 'cancelled', waitingReason: null });
  }

  /** Dispatch synchronously within a single Home, with one active run per role, respecting each node's total capacity. */
  schedule(isReady) {
    const steps=this.scheduleSteps(isReady);let next=steps.next();while(!next.done)next=steps.next(false);return next.value;
  }

  /** Home yields between complete admissions; synchronous callers keep the same admission implementation. */
  async scheduleCooperatively(isReady,checkpoint) {
    const steps=this.scheduleSteps(isReady);let next=steps.next();
    while(!next.done){const wait=checkpoint();next=steps.next(wait?await wait:false);}return next.value;
  }

  /** Never yield between capacity/ownership checks and startTask. A resumed slice rebuilds all mutable admission inputs. */
  *scheduleSteps(isReady) {
    const nodes = new Set(), recoveryChecks = new Set();let ownership=terminalOwnershipLookup(this.db),changed=false;
    const discussions=new RoleDiscussions(this.db,{online:isReady});changed=discussions.recover().changed;
    const candidates=[...this.db.chatTasks(['ready']).filter(t=>!t.switchOperationId),...discussions.candidates()];
    // A paused queue that has emptied (sent, recalled or cancelled) un-pauses itself.
    for(const pause of this.db.list('chatQueuePauses')){if(!candidates.some(t=>!t.currentRunId&&t.projectId===pause.projectId&&conversationIdOf(t)===pause.conversationId)){this.db.remove('chatQueuePauses',pause.id);changed=true;}}
    let queue=orderRoleQueue(candidates,id=>this.db.get('discussionQueueTurns',id)?.priorityUsed),cursor=0;const visited=new Set();
    while(cursor<queue.length) {
      if(yield){
        ownership=terminalOwnershipLookup(this.db);recoveryChecks.clear();
        // HTTP/Worker events may cancel, recall, reorder, rebind or add work while this pass is resting.
        queue=orderRoleQueue([...this.db.chatTasks(['ready']).filter(t=>!t.switchOperationId),...discussions.candidates()].filter(t=>!visited.has(t.id)),id=>this.db.get('discussionQueueTurns',id)?.priorityUsed);cursor=0;
      }
      let task=queue[cursor++];if(!task)break;visited.add(task.id);
      if(!task.discussionDeliveryId&&!task.discussionIntentId){task=this.db.get('tasks',task.id);if(!task||task.status!=='ready'||task.switchOperationId)continue;}
      if(!this.db.get('projects',task.projectId))continue;
      if(!task.discussionDeliveryId&&!task.discussionIntentId&&followupFor(this.db,task)){task=new ProactiveFollowup(this.db).prepareStart(task.id);if(!task){changed=true;continue;}}
      const discussion=Boolean(task.discussionDeliveryId||task.discussionIntentId);
      const kind=task.discussionDeliveryId?'discussionDeliveries':'discussionIntents',recordId=task.discussionDeliveryId||task.discussionIntentId;
      const role = effectiveExecutionRole(this.db,task), worker = this.db.get('workers', role.nodeId);
      const active = this.db.activeRuns();
      // A role has a single session in this chat, even when other roles may write at the same time.
      const previous = active.find(r => r.roleId === role.id && conversationIdOf(r) === conversationIdOf(task));
      const reason = !discussion&&!task.steering&&this.db.get('chatQueuePauses',conversationIdOf(task))?.paused ? tr('rooms.queuePaused')
        : this.db.get('projects',task.projectId)?.setupStatus==='copy_pending' ? tr('teamCopy.notReady')
        : roleSwitchWaitReason(this.db,task) ? roleSwitchWaitReason(this.db,task)
        : steeringWaitReason(this.db,task) ? steeringWaitReason(this.db,task)
        : !task.contextPrepared ? tr('rooms.organizingConversation')
        : (task.sourceConflictId||task.sourceConflictPeerId||task.sourceConflictAssignmentRequestId)&&worker?.capabilities?.sourceSyncTools!==1 ? tr('sourceSync.failure',{code:'worker_unsupported',detail:''})
        : sourceInputWaitReason(this.db,task,role.nodeId) ? tr('sourceSync.failure',{code:sourceInputWaitReason(this.db,task,role.nodeId),detail:''})
        : projectTerminalLock(this.db,task.projectId,role.nodeId,ownership) ? takeoverReason(this.db,projectTerminalLock(this.db,task.projectId,role.nodeId,ownership),task.projectId,role.nodeId)
        : !this.db.get('roles', role.id)?.enabled ? tr('rooms.roleDisabled2')
        : !isReady(role.nodeId) ? tr('rooms.waitingForNodeComeOnline')
        : !worker?.capabilities?.roomRoles ? tr('rooms.upgradeWorkerSupportRoles')
        : worker.capabilities.projectSpace !== 1 ? tr('rooms.upgradeWorkerSupportSharedProject')
        : worker.capabilities.managedResume !== 1 ? tr('rooms.upgradeWorkerSupportRoleSession')
        : conversationIdOf(task)!==task.projectId && worker.capabilities.groupConversations!==1 ? tr('conversations.workerUpgrade')
        : task.attachments?.length && worker.capabilities.attachments !== 1 ? tr('rooms.upgradeWorkerReceiveAttachments')
        : task.execution && worker.capabilities.executionScheduling !== 1 ? tr('rooms.upgradeWorkerRunSupervisorSchedules')
        : task.requiresCoordination && worker?.capabilities?.coordinationVersion !== 1 ? tr('rooms.upgradeWorkerSupportCrossDevice')
        : runtimeIssue(worker, role.runtime, role.model) ? runtimeIssue(worker, role.runtime, role.model)
        : previous ? tr(previous.status==='waiting_user' && !previous.cliRecoveryWait ? 'rooms.waitingForRoleAnswer' : 'rooms.waitingForRoleFinishIts')
        : executionConflict({...task,nodeId:role.nodeId},active,lockRules(this.db,task.projectId,role.nodeId,worker)) ? (task.execution?.exclusive ? tr('rooms.waitingForExclusiveOperationWindow') : tr('rooms.waitingForProjectWorkspaceExclusive'))
        : this.fsFenced?.(role.nodeId) ? tr('worker.fsStalled')
        : active.some(r => r.nodeId === role.nodeId && r.status === 'reconciling') ? tr('rooms.nodeHasRunsAwaitingReconciliation')
        : active.filter(r => r.nodeId === role.nodeId).length+reservedTerminalSlots(this.db,role.nodeId)+(worker.capabilities.cliCapacity!==1&&worker.capabilities.summaryBatches===1?0:worker.organizerBusy||0) >= (worker.capacity || 1) ? tr('rooms.waitingForNodeBecomeIdle')
        : discussion ? null : this.nativeRecoveryReason?.(task,recoveryChecks);
      if (reason) {
        const record=discussion?this.db.get(kind,recordId):task;
        // Offline devices and unusable CLIs keep queueing but count as blocked; a disabled target role waits for a person. Busy
        // roles, capacity, workspace exclusivity and Worker upgrades during a rolling deploy are normal queueing.
        const blockedKind=discussion?null:reason===tr('rooms.waitingForNodeComeOnline')?'device_offline':worker&&reason===runtimeIssue(worker, role.runtime, role.model)?'cli_unavailable'
          :reason===tr('rooms.roleDisabled2')?'role_disabled':null;
        const blockedSince=blockedKind?(record?.blockedKind===blockedKind&&record.blockedSince?record.blockedSince:new Date().toISOString()):null;
        // The caller hears about a block once per episode: at once when a person must act, after the wake window otherwise.
        if(blockedKind&&task.requestId&&(blockedKind==='role_disabled'||Date.now()-Date.parse(blockedSince)>=BLOCKED_NOTICE_MS))
          registerCallOutcome(this.db,this.db.get('coordinationRequests',task.requestId),{outcome:'blocked',reason,episode:`${blockedKind}:${blockedSince}`});
        // The second-long check of the role's previous CLI before a start is not a wait: the message stays "about to start".
        if (reason===tr('cliRecovery.checking') && !record?.waitingReason) continue;
        if (record?.waitingReason !== reason || (!discussion && ((record?.blockedKind||null)!==blockedKind || (record?.blockedSince||null)!==blockedSince))) {
          this.db.put(discussion?kind:'tasks', { ...record, waitingReason: reason, ...(discussion?{}:{blockedKind,blockedSince}) }); changed = true;
        }
        continue;
      }
      try {
        if(task.discussionDeliveryId){const delivery=this.db.get('discussionDeliveries',task.discussionDeliveryId);this.db.startDiscussionRun({deliveryId:delivery.id,commandId:`discussion:${delivery.id}:${delivery.recoveryCount}`,nodeId:role.nodeId},{online:isReady});}
        else if(task.discussionIntentId)this.db.resumeDiscussionTask({intentId:task.discussionIntentId,commandId:`resume:${task.discussionIntentId}`,nodeId:role.nodeId},{online:isReady});
        else{const run=this.db.startTask(task.id, { commandId: `chat-${task.id}`, nodeId: role.nodeId });if(!run){changed=true;continue;}if(task.waitingReason)placeAtStart(this.db,task,run.createdAt);}
        this.db.put('discussionQueueTurns',{id:role.nodeId,priorityUsed:discussion});
        nodes.add(role.nodeId); changed = true;
      } catch (error) {
        if(discussion){const record=this.db.get(kind,recordId);if(record?.waitingReason!==error.message){this.db.put(kind,{...record,waitingReason:error.message});changed=true;}continue;}
        this.db.transaction(() => {
          const current=this.db.get('tasks',task.id);
          if(current?.status==='ready' && !current.currentRunId) {
            this.db.put('tasks', { ...current, status: 'blocked', error: error.message });
            const request=current.requestId?this.db.get('coordinationRequests',current.requestId):null;
            if(request?.taskId===current.id && !request.currentRunId && !['succeeded','failed','cancelled'].includes(request.status)) {
              this.db.put('coordinationRequests',{...request,status:'failed',outcome:'blocked',result:tr('rooms.notStarted', { message: error.message }),updatedAt:now()});
            }
          }
        });changed = true;
      }
    }
    return { nodes: [...nodes], changed };
  }

  /** An agent leaves a note in the group; it does not trigger dispatch. */
  agentNote(run, text) {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body || body.length > 8000) throw new Error(tr('rooms.noteMustBe18000'));
    if (!run?.projectId || !run.roleSnapshot?.name) throw new Error(tr('rooms.currentRunInvalid'));
    const source=this.replySourceFor(run);
    const message = this.db.put('roomMessages', {
      id: randomUUID(), projectId: run.projectId, conversationId:conversationIdOf(run), sender: 'agent', senderName: run.roleSnapshot.name,
      roleId: run.roleId, text: body, replyToId: source?.id||null, runId: run.id, taskIds: [], createdAt: now()
    });
    if (run.collaborationBatchId||run.continuationBatchId) new SessionQueue(this.db).recordReply(run, message.id);
    this.touch(run.projectId,conversationIdOf(run));
    return message;
  }

  /** Post only a run's final state back to the group; text streams and tool logs stay in the run details. */
  complete(run) {
    if (!run?.roleId || !terminal.has(run.status)||run.discussionDeliveryId||run.switchOperationId) return;
    // Discussion bodies stay private even on failure. Only a distinct technical notice may be public.
    if (run.explicitPublish && run.status === 'succeeded' && this.db.get('runReports',run.id)?.verdict!=='needs_input') return;
    const id = `result-${run.id}`;
    if (this.db.get('roomMessages', id)) return;
    this.db.transaction(() => {
      const report = this.db.get('runReports', run.id);
      const question = report?.verdict === 'needs_input' ? tr('rooms.yourConfirmationNeededReplyBy', { summary: report.summary }) : '';
      const quiet=privateFollowup(this.db,run)||handoffOnly(run,report);
      if(quiet&&!question)return;
      const text = quiet||(run.explicitPublish||run.handoffWait&&question)&&run.status==='succeeded'?question:run.status === 'succeeded' ? (run.result || question || tr('rooms.runHasEndedRuntimeReturned'))
        : tr('rooms.text', { p1: run.status === 'interrupted' ? tr('rooms.runStopped') : tr('rooms.runFailed'), p2: cliFailureText(run.error) || tr('rooms.seeRunDetails'), p3: !run.explicitPublish && run.result ? tr('rooms.existingOutput', { result: run.result }) : '' });
      // A turn stopped by a used-up quota that will carry on after the reset says when, and how to call it off.
      const resume=run.status==='failed'&&this.db.list('scheduledJobs').find(job=>job.autoContinue?.runId===run.id);
      const source=this.replySourceFor(run),sent=this.db.turnCalls(run.id);
      // The assistant read a question by the user's rules: the answer shows at the question, the turn itself says nothing.
      const unseen=this.db.get('roomMessages',run.sourceMessageId||'')?.source?.kind==='assistant_question';
      this.db.put('roomMessages', { id, projectId: run.projectId, conversationId:conversationIdOf(run), sender: 'agent', senderName: run.roleSnapshot.name,
        ...(run.explicitPublish?{kind:question?'user_question':'technical_notice'}:{}),...(unseen?{visibility:'internal'}:{}),
        roleId: run.roleId, text:resume?.nextRunAt?`${text}\n\n${tr('rooms.quotaContinueAt',{time:shortTime(resume.nextRunAt)})}`:text, replyToId: source?.id||null,
        // A turn that called other roles sits below the replies it got while it was going.
        runId: run.id, taskIds: [], createdAt: now(), ...(sent.length?{orderAt:turnOrder(this.db,run,sent,run.finishedAt)}:{}) });
      this.touch(run.projectId,conversationIdOf(run));
    });
  }
}
import { projectTerminalLock,terminalOwnershipLookup } from './terminal-resume.mjs';
import { SessionQueue } from './session-queue.mjs';
