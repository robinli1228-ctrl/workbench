import { isRoleConfigured } from './default-roles.mjs';
import { cliUnavailable } from './cli-availability.mjs';
import {RoleDiscussions} from './role-discussions.mjs';
import { terminal } from './store.mjs';
import { roleWorkspace } from './project-repositories.mjs';
import {outcomeFor,runFailureKind} from './run-reports.mjs';
import { tr } from './i18n.mjs';
import {freezeSourceInputs,sourceInputBatch,sourceConflictContext} from './source-sync-input.mjs';
import {createHash} from 'node:crypto';
import {currentContinuation,waitDependencies,continuationFeedback,waitQueueKey} from './coordination-wait.mjs';
import {SessionQueue} from './session-queue.mjs';
import {reviewView} from './collaboration-sessions.mjs';
import {conversationIdOf,resolveConversationId,assertConversationRecord,conversationRole} from './group-conversations.mjs';
import {registerResultReceipt,registerCallOutcome} from './result-receipts.mjs';
import {noteTaskReturn} from './task-return.mjs';

export const callTerminal = new Set(['succeeded', 'failed', 'cancelled']);
const DELIVERY_WAIT_MS = 24 * 3600000;
/** A task may change owner this many times in a row before the next owner must finish it or hand it to the supervisor. */
const MAX_TRANSFERS = 8;
/** Calls one user instruction may lead to; roles that keep calling each other stop here and the user decides. */
const MAX_CHAIN_CALLS = 100;

/** Owners a task has had before this request: each transfer starts a new root chain whose root records where it came from. */
export function transferDepth(db, requestId) {
  let depth = 0, request = db.get('coordinationRequests', requestId);
  const seen = new Set();
  while (request && !seen.has(request.id) && seen.size < 200) {
    seen.add(request.id);
    const root = db.get('coordinationRequests', request.rootRequestId || request.id) || request;
    if (!root.transferredFrom) break;
    depth++;
    request = db.get('coordinationRequests', root.transferredFrom);
  }
  return depth;
}
export const BLOCKED_WAKE_MS = 10 * 60000;
/** Storage errors get this many resume attempts; a wait whose replies settled longer ago than STALE_WAIT_MS is history at Home start. */
const RESUME_ATTEMPTS = 3;
export const STALE_WAIT_MS = 10 * 60000;

/**
 * A queued dependency whose task has been blocked for the window and not yet reported for this blocked episode.
 * waitDependencies hands back the effective continuation's fields under the original id, so the mark is read here and
 * written by resume() on that same effective record (resultRequestId), never on the original child.
 */
export function blockedDependency(db,request,time=Date.now()) {
  if(!['queued','waiting_delivery'].includes(request?.status))return null;
  const task=db.get('tasks',request.taskId||'');
  if(task?.status!=='ready'||task.currentRunId||!['device_offline','cli_unavailable','role_disabled'].includes(task.blockedKind))return null;
  const since=Date.parse(task.blockedSince);
  if(!Number.isFinite(since)||time-since<BLOCKED_WAKE_MS)return null;
  if(request.blockedWake?.kind===task.blockedKind&&request.blockedWake?.since===task.blockedSince)return null;
  return {kind:task.blockedKind,since:task.blockedSince,reason:task.waitingReason||task.blockedKind};
}

/**
 * When a wait times out. Time a call spends queued behind its receiver's other work is not waiting time: while one is not
 * started the timeout moves out by up to QUEUE_GRACE_MS (a receiver that cannot start at all wakes the waiter earlier through
 * blockedDependency; anything else that keeps it queued still ends the wait then), and once all have started the wait's
 * length counts from the last one to start. Waits recorded without a start time keep their saved deadline.
 */
const QUEUE_GRACE_MS=2*3600000;
function waitDeadline(db,parent,children) {
  const saved=Date.parse(parent.waitDeadlineAt),length=saved-Date.parse(parent.waitStartedAt||'');
  const open=children.filter(c=>!callTerminal.has(c.status));
  // A correction waiting first in its target's queue is behind the very turn being watched; it does not buy the wait more time.
  if(open.some(c=>!c.roleSteer&&['queued','waiting_delivery'].includes(c.status)))return saved+QUEUE_GRACE_MS;
  if(!Number.isFinite(length))return saved;
  const started=Math.max(0,...open.map(c=>Date.parse(db.get('runs',c.currentRunId||'')?.createdAt||'')||0));
  return Math.max(saved,started+length);
}

function clippedResult(text, limit) {
  if (text.length <= limit) return text;
  const marker = tr('roleCalls.truncatedInMiddle');
  if (limit <= marker.length + 2) return text.slice(0, limit);
  const available = limit - marker.length;
  const head = Math.ceil(available * 0.65);
  return `${text.slice(0, head)}${marker}${text.slice(-(available - head))}`;
}

/**
 * Characters each text may keep within one budget. Everyone is entitled to an equal share; what a short text leaves unused goes
 * to the longer ones, again in equal parts, so nothing is cut while there is room and no text can push another below its share.
 */
export function resultShares(lengths, budget) {
  const shares = lengths.map(() => 0), order = lengths.map((_, index) => index).sort((a, b) => lengths[a] - lengths[b] || a - b);
  let left = Math.max(0, budget);
  order.forEach((index, position) => { shares[index] = Math.min(lengths[index], Math.floor(left / (order.length - position))); left -= shares[index]; });
  return shares;
}

/** Fit the roles' results into the continuation budget; a few long answers cannot swallow the later roles, short ones lend their room. */
export function packCoordinationResults(children, limit) {
  if (!Array.isArray(children) || !children.length || limit <= 0) return '';
  const prefixes = children.map(child => tr('roleCalls.outcomeFullTextWbResult', { p1: child.targetSnapshot?.name || tr('roleCalls.unknownRole'), p2: child.notExecutedReason?tr('roleCalls.runNotExecuted'):child.runStatus?tr('roleCalls.run', { runStatus: child.runStatus }):tr('roleCalls.call', { status: child.status }), p3: child.outcome||tr('roleCalls.unverified'), id: child.id }));
  const overhead = prefixes.reduce((sum, prefix) => sum + prefix.length, 0) + children.length - 1;
  const texts = children.map(child => {
    const failureLabel={temporary_service:tr('roleCalls.temporaryServiceError'),incomplete_output:tr('roleCalls.incompleteResult'),authorization:tr('roleCalls.permissionLoginProblem'),unknown:tr('roleCalls.errorBeChecked')}[child.failureKind]||tr('roleCalls.executionError');
    return String((child.error?tr('roleCalls.partialOutputNotDelivery', { failureLabel, error: child.error, p3: child.result||'' }):child.reportSummary||child.result)||tr('roleCalls.noTextResultWasProvided'));
  });
  const shares = resultShares(texts.map(text => text.length), limit - overhead);
  return texts.map((text, index) => `${prefixes[index]}${clippedResult(text, shares[index])}`).join('\n').slice(0, limit);
}

/** Stable call identity and role snapshot; kept separate from Git delivery identity, and a consultation does not depend on the source run succeeding. */
export class RoleCalls {
  constructor(db) { this.db = db; }

  create(input) {
    const owners=[['coordinationRequests',input.parentRequestId],['coordinationRequests',input.continuationOf],['runs',input.sourceRunId],['roomMessages',input.sourceMessageId]]
      .filter(([,id])=>id).map(([kind,id])=>this.db.get(kind,id));
    const conversationId=resolveConversationId(this.db,input.projectId,input.conversationId===undefined&&owners.length?conversationIdOf(owners[0]):input.conversationId);
    for(const owner of owners)assertConversationRecord({projectId:input.projectId,conversationId},owner);
    if (typeof input.id !== 'string' || !/^[a-zA-Z0-9:_-]{1,200}$/.test(input.id)) throw new Error(tr('roleCalls.invalidCallId'));
    if (!['direct', 'consult', 'handoff', 'continuation'].includes(input.kind)) throw new Error(tr('roleCalls.invalidCallType'));
    if(input.kind==='continuation'&&!input.continuationOf)throw new Error(tr('roleCalls.invalidCallType'));
    if (typeof input.summary !== 'string' || !input.summary.trim() || input.summary.length > 12000) throw new Error(tr('roleCalls.callSummaryMustBe1'));
    const normalized = { id: input.id, projectId: input.projectId, ...(conversationId!==input.projectId?{conversationId}:{}), targetRoleId: input.targetRoleId,
      kind: input.kind, summary: input.summary.trim(), sourceMessageId: input.sourceMessageId || null,
      originNodeId: input.originNodeId || null, parentRequestId: input.parentRequestId || null,
      ...(input.sourceRunId?{sourceRunId:input.sourceRunId}:{}),
      continuationOf: input.continuationOf || null, deliveryId: input.deliveryId || null,
      ...(input.waitRequestIds?{waitRequestIds:[...input.waitRequestIds]}:{}),...(input.wakeReason?{wakeReason:input.wakeReason}:{}),
      ...(input.sourceSyncBatchId?{sourceSyncBatchId:input.sourceSyncBatchId}:{}),
      ...(input.transferredFrom?{transferredFrom:input.transferredFrom}:{}),
      planId: input.planId || null, planVersion: input.planVersion || null, stepId: input.stepId || null };
    const fingerprint = JSON.stringify(normalized);
    return this.db.transaction(() => {
      if (!this.db.get('projects', input.projectId)) throw new Error(tr('roleCalls.projectNotFound'));
      const prior = this.db.get('coordinationRequests', input.id);
      if (prior) {
        const {sourceRunId,...legacyNormalized}=normalized;
        const compatible=sourceRunId&&prior.fingerprint===JSON.stringify(legacyNormalized)&&(!prior.sourceRunId||prior.sourceRunId===sourceRunId);
        if (prior.fingerprint !== fingerprint && !compatible) throw new Error(tr('roleCalls.callIdConflictsWithDifferent'));
        if(compatible&&!prior.sourceRunId){if(this.db.get('runs',sourceRunId)?.projectId!==input.projectId)throw new Error(tr('roleCalls.sourceMessageDoesNotBelong'));return this.db.put('coordinationRequests',{...prior,sourceRunId});}
        return prior;
      }
      const role = conversationRole(this.db, conversationId, this.db.get('roles', input.targetRoleId));
      if (role?.projectId !== input.projectId) throw new Error(tr('roleCalls.targetRoleDoesNotBelong'));
      if (role.archivedAt || !role.enabled || !isRoleConfigured(role)) throw new Error(tr('roleCalls.targetRoleNotConfiguredDisabled'));
      if (!roleWorkspace(this.db, input.projectId, role.nodeId, role.repositoryId)) throw new Error(tr('roleCalls.targetRoleHasNoRepository'));
      // A new call to a role whose CLI cannot work now fails at once, so the caller (often the supervisor) picks another role.
      // Plan stages are created up front and run later; their roles are checked when they actually start.
      if (normalized.kind!=='continuation'&&!input.planId) { const unavailable=cliUnavailable(this.db.get('workers',role.nodeId),role.runtime,role.model); if (unavailable) throw new Error(tr('roleCalls.targetRoleCliUnavailable', { name: role.name, reason: unavailable })); }
      for (const id of [normalized.parentRequestId, normalized.continuationOf, normalized.transferredFrom].filter(Boolean)) {
        if (this.db.get('coordinationRequests', id)?.projectId !== input.projectId) throw new Error(tr('roleCalls.sourceCallDoesNotBelong'));
      }
      if (normalized.transferredFrom && transferDepth(this.db, normalized.transferredFrom) >= MAX_TRANSFERS) throw new Error(tr('roleCalls.transferChainTooLong'));
      // A transfer has no parent to check, so the handing-over chain must itself still be live: no cancel, no user redirect.
      for (let id = normalized.transferredFrom, seen = new Set(); id && !seen.has(id); ) {
        seen.add(id); const r = this.db.get('coordinationRequests', id);
        if (!r || r.status === 'cancelled' || r.steeringTaskId) throw new Error(tr('roleCalls.sourceCallHasEndedBeen'));
        id = r.continuationOf;
      }
      let ancestor = normalized.parentRequestId ? this.db.get('coordinationRequests', normalized.parentRequestId) : null;
      // A new call needs a live source call. A continuation only resumes work already delegated, so an upstream turn that
      // simply finished (succeeded or failed) does not end it; an explicit cancel or a user redirect does.
      const sourceEnded = ancestor && (normalized.kind === 'continuation' ? ancestor.status === 'cancelled' : callTerminal.has(ancestor.status));
      if (ancestor && (sourceEnded || ancestor.steeringTaskId)) throw new Error(tr('roleCalls.sourceCallHasEndedBeen'));
      // Schedule completion and different reviewers also cause continuations; bound actual calls with the root budget and cycle checks, not wake-up count.
      let childOnPath=null;
      let depth = 0, rootRequestId = ancestor?.rootRequestId || ancestor?.id || normalized.id;
      while (ancestor) {
        if(ancestor.steeringTaskId)throw new Error(tr('roleCalls.userHasChangedDirectionOld'));
        if (++depth > 4) throw new Error(tr('roleCalls.collaborationCallsExceed4Levels'));
        if (ancestor.targetRoleId === input.targetRoleId && !callTerminal.has(ancestor.status)) {
          const awaitingResult=childOnPath && ancestor.status==='waiting_call' && this.dependencies(ancestor).some(child=>child.id===childOnPath.id||child.resultRequestId===childOnPath.id);
          throw new Error(tr(awaitingResult?'roleCalls.returnToWaitingCaller':'roleCalls.rejectedRoleLoopInActive'));
        }
        childOnPath=ancestor;
        ancestor = ancestor.parentRequestId ? this.db.get('coordinationRequests', ancestor.parentRequestId) : null;
      }
      const continued = normalized.continuationOf ? this.db.get('coordinationRequests', normalized.continuationOf) : null;
      const continuedRole = continued?.executionBinding?.role || continued?.targetSnapshot;
      // Same-CLI continuations keep their original role definition and take the chat model for their next turn.
      const targetSnapshot = continuedRole?.id === role.id && continuedRole.nodeId === role.nodeId && continuedRole.runtime === role.runtime
        ? {...continuedRole,model:role.model,effort:role.effort}
        : continued?.targetSnapshot || {...role,revision:role.revision || 1};
      // A transfer keeps the publication, session and scheduled-job context of the request that handed it over.
      const sourceRequest = continued || this.db.get('coordinationRequests', normalized.parentRequestId || normalized.transferredFrom || '');
      const sourceTask=this.db.get('tasks',sourceRequest?.taskId||'');
      if (continued) rootRequestId = continued.rootRequestId || continued.id;
      if (input.kind!=='continuation'&&this.db.list('coordinationRequests').filter(r => r.rootRequestId === rootRequestId&&r.kind!=='continuation').length >= MAX_CHAIN_CALLS) throw new Error(tr('roleCalls.collaborationChainFull', { limit: MAX_CHAIN_CALLS }));
      if (normalized.sourceMessageId && this.db.get('roomMessages', normalized.sourceMessageId)?.projectId !== input.projectId) throw new Error(tr('roleCalls.sourceMessageDoesNotBelong'));
      if(normalized.sourceRunId && this.db.get('runs',normalized.sourceRunId)?.projectId!==input.projectId)throw new Error(tr('roleCalls.sourceMessageDoesNotBelong'));
      if (normalized.deliveryId && this.db.get('deliveries', normalized.deliveryId)?.projectId !== input.projectId) throw new Error(tr('roleCalls.deliveryDoesNotBelongProject'));
      if(normalized.sourceSyncBatchId&&this.db.get('sourceSyncBatches',normalized.sourceSyncBatchId)?.projectId!==input.projectId)throw new Error(tr('roleCalls.deliveryDoesNotBelongProject'));
      if(normalized.sourceSyncBatchId)sourceInputBatch(this.db,normalized.sourceSyncBatchId,input.projectId);
      const now = new Date().toISOString();
      return this.db.put('coordinationRequests', { ...normalized, conversationId, fingerprint,
        collaborationSessionId: sourceRequest?.collaborationSessionId || null,
        collaborationCycleId: sourceRequest?.collaborationCycleId || null,
        continuationBatchId: continued?.continuationBatchId || null,
        ...(continued?.conversationTaskId?{conversationTaskId:continued.conversationTaskId,...(continued.taskLinkedByWake?{taskLinkedByWake:true}:{})}:{}),
        ...(continued?.callMessageId?{callMessageId:continued.callMessageId}:{}),
        // Publication is independent of charging: necessary continuations retain the original private boundary, including legacy requests.
        explicitPublish:Boolean(sourceRequest?.explicitPublish||sourceRequest?.automaticPropagation||sourceRequest?.continuationBatchId||sourceTask?.explicitPublish||sourceTask?.automaticPropagation||sourceTask?.collaborationBatchId),
        automaticPropagation: input.kind !== 'continuation' && !normalized.transferredFrom && Boolean(sourceRequest?.collaborationCycleId),
        sourceInputs:continued?.sourceInputs||[],
        ...sourceConflictContext(continued),
        consultRound:continued ? (continued.consultRound||0)+(['timeout','blocked'].includes(input.wakeReason)?0:1) : 0,
        scheduledJobId:input.scheduledJobId||continued?.scheduledJobId||this.db.get('coordinationRequests',normalized.parentRequestId||normalized.transferredFrom||'')?.scheduledJobId||null,
        attachments: input.attachments || continued?.attachments || [], execution:input.execution || continued?.execution || null,
        rootRequestId, targetSnapshot,
        status: input.kind === 'handoff' ? 'waiting_delivery' : 'queued', currentRunId: null,
        createdAt: now, updatedAt: now });
    });
  }

  /** Backfill a stable call identity for an existing group-chat task without replacing the original role snapshot or restarting the task. */
  adoptTask(taskId) {
    const task = this.db.get('tasks', taskId);
    if (!task || task.origin !== 'chat' || task.switchOperationId) return null;
    if (task.requestId) return this.db.get('coordinationRequests', task.requestId);
    const id = `task:${task.id}`, now = new Date().toISOString();
    return this.db.transaction(() => {
      const existing = this.db.get('coordinationRequests', id);
      const batch = task.collaborationBatchId ? this.db.get('sessionBatches', task.collaborationBatchId) : null;
      const record = existing || this.db.put('coordinationRequests', { id, projectId: task.projectId, conversationId:conversationIdOf(task),
        collaborationSessionId: batch?.sessionId || task.collaborationSessionId || null,
        collaborationCycleId: batch?.cycleId || task.collaborationCycleId || null,
        continuationBatchId: task.collaborationBatchId || task.continuationBatchId || null,
        automaticPropagation: Boolean(task.automaticPropagation),
        explicitPublish:Boolean(task.explicitPublish||task.automaticPropagation||task.collaborationBatchId||task.continuationBatchId),
        rootRequestId: id, targetRoleId: task.roleId, targetSnapshot: task.roleSnapshot,executionBinding:task.executionBinding||null,
        kind: task.deliveryId ? 'handoff' : 'direct', deliveryId: task.deliveryId || null, sourceMessageId: task.sourceMessageId, summary: task.prompt,
        attachments:task.attachments||[],scheduledJobId:task.scheduledJobId||null,
        sourceInputs:task.sourceInputs||[],sourceSyncBatchId:task.sourceSyncBatchId||null,
        ...sourceConflictContext(task),sourceSessionKey:task.sourceSessionKey||task.sourceConflictAssignmentId||task.id,
        taskId, currentRunId: task.currentRunId || null,
        status: task.currentRunId ? 'running' : task.status === 'cancelled' ? 'cancelled' : 'queued', createdAt: now, updatedAt: now });
      this.db.put('tasks', { ...task, requestId: id });
      new SessionQueue(this.db).attachRequest(record);
      return record;
    });
  }

  /** Materialize a Task once; trusted request provenance and publication policy survive native-session continuations. */
  reconcile(requestId) {
    try {return this.db.transaction(() => {
      const r = this.db.get('coordinationRequests', requestId);
      if (!r || callTerminal.has(r.status)) return r;
      if (r.taskId || r.currentRunId || !['queued', 'waiting_delivery'].includes(r.status)) return r;
      if(reviewView(this.db,{projectId:r.projectId,roleId:r.targetRoleId}).get('coordinationRequests',r.id)?.reviewRedacted)
        return this.db.put('coordinationRequests',{...r,waitingReason:'review_isolation'});
      const delivery = r.deliveryId ? this.db.get('deliveries', r.deliveryId) : null;
      if(r.sourceSyncBatchId&&sourceInputBatch(this.db,r.sourceSyncBatchId,r.projectId).status!=='completed')return r;
      if (r.kind === 'handoff' && !r.sourceSyncBatchId && delivery?.status !== 'ready') return r;
      const role = r.targetSnapshot;
      const previous = r.continuationOf ? this.db.get('coordinationRequests', r.continuationOf) : null;
      const sourceInputs=r.sourceSyncBatchId?freezeSourceInputs(this.db,r.sourceSyncBatchId,role.nodeId,r.projectId):r.sourceInputs||previous?.sourceInputs||[];
      const task = this.db.createTask({ projectId: r.projectId, title: r.summary.slice(0, 80), prompt: r.summary,
        model: r.executionBinding?.role?.model || role.model, mode: role.mode });
      // Continuations retain the isolated source conversation; older requests can recover its key from their materialized task.
      const sourceSessionKey=r.sourceSessionKey||previous?.sourceSessionKey||this.db.get('tasks',previous?.taskId||'')?.sourceSessionKey||task.id;
      this.db.put('tasks', { ...task, conversationId:conversationIdOf(r), origin: 'chat', sourceMessageId: r.sourceMessageId,
        collaborationSessionId:r.collaborationSessionId,collaborationCycleId:r.collaborationCycleId,automaticPropagation:r.automaticPropagation,
        continuationBatchId:r.kind==='continuation'?r.continuationBatchId||null:null,
        explicitPublish:Boolean(r.explicitPublish||r.automaticPropagation||r.continuationBatchId||previous?.explicitPublish||previous?.automaticPropagation||this.db.get('tasks',previous?.taskId||'')?.explicitPublish),
        requestId: r.id, roleId: role.id, roleSnapshot: role, executionBinding:r.executionBinding||null, deliveryId: r.deliveryId,
        ...(delivery?.purpose==='review'?{reviewDeliveryId:delivery.id}:{}),
        sourceSyncBatchId:r.sourceSyncBatchId,sourceInputs,
        ...sourceConflictContext(r),sourceSessionKey,
        continuationRunId: previous?.currentRunId || null,
        // A wake runs in the queue slot its wait held (or was dragged to), not after everything that arrived meanwhile.
        ...(r.kind==='continuation'&&previous?{queueOrder:waitQueueKey(previous)}:{}),
        requiresCoordination: r.kind !== 'direct', contextPrepared:['consult','continuation'].includes(r.kind), planId: r.planId, planVersion: r.planVersion, stepId: r.stepId,
        execution:r.execution || null,attachments:r.attachments || [],scheduledJobId:r.scheduledJobId||null });
      const next = this.db.put('coordinationRequests', { ...r,sourceInputs,sourceSessionKey, status: 'queued', taskId: task.id, updatedAt: new Date().toISOString() });
      new SessionQueue(this.db).attachRequest(next);
      return next;
    });}catch(error){return this.failAdmission(requestId,error);}
  }

  /** A rolled-back admission has no execution to stop. Keep the failed request as evidence, settle its queue and wake only its waiter. */
  failAdmission(requestId,error) {
    if(/^(?:ERR_SQLITE|SQLITE_)/.test(error?.code||'')||['ENOSPC','EIO','EROFS'].includes(error?.code))throw error;
    return this.db.transaction(()=>{
      const r=this.db.get('coordinationRequests',requestId);
      if(!r||r.taskId||r.currentRunId||!['queued','waiting_delivery'].includes(r.status))throw error;
      const at=new Date().toISOString(),message=String(error?.message||error).slice(0,4000);
      const next=this.db.put('coordinationRequests',{...r,status:'failed',notExecutedReason:message,
        admissionError:{code:typeof error?.code==='string'?error.code:'request_admission_failed',message,at},
        result:tr('executionPlans.notExecuted',{message}),updatedAt:at});
      registerCallOutcome(this.db,next,{outcome:'not_executed',reason:message});
      this.settleResult(next);
      return next;
    });
  }

  forRun(run) {
    const request=run.requestId ? this.db.get('coordinationRequests', run.requestId) : this.adoptTask(run.taskId);
    if(request)assertConversationRecord(run,request);
    return request;
  }

  /** Waiting is only a business state; the execution slot cannot be released until the Worker confirms the turn is complete. */
  wait(run, summary, options={}) {
    return this.db.transaction(()=>{
    const r = this.forRun(run);
    const current=this.db.get('runs',run.id);
    if (!r || !current||terminal.has(current.status)||current.stopRequested||current.roleId!==r.targetRoleId||r.currentRunId&&r.currentRunId!==run.id||callTerminal.has(r.status)||r.continuationRequestId) throw new Error(tr('roleCalls.currentRunCannotWaitFor'));
    // A call that settled while this role handled an earlier result can still be named; omitting requestIds waits for open calls only.
    const children=this.dependencies(r),waitable=waitDependencies(this.db,r,{uncarried:true}),available=new Set(waitable.map(c=>c.id));
    // wb call stores "<run>:<request-id>"; the short --request-id the role chose names the same call when it is unambiguous.
    const resolve=id=>{if(typeof id!=='string'||available.has(id))return id;const matches=waitable.filter(c=>c.id.endsWith(`:${id}`));return matches.length===1?matches[0].id:id;};
    const requestIds=Array.isArray(options.requestIds)?options.requestIds.map(resolve):options.requestIds??children.map(c=>c.id);
    if (!Array.isArray(requestIds)||!requestIds.length||requestIds.some(id=>!available.has(id))) throw new Error(tr('roleCalls.currentRunHasNoChild'));
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 8000) throw new Error(tr('roleCalls.provideResumeSummary18000'));
    const timeoutSeconds=options.timeoutSeconds??1800;
    if(!Number.isSafeInteger(timeoutSeconds)||timeoutSeconds<60||timeoutSeconds>86400)throw new Error(tr('minimal.invalidWait'));
    // A lost tool response/retry cannot extend the same wait deadline or replace its dependency set.
    if(r.status==='waiting_call') {
      if(JSON.stringify([...new Set(requestIds)].sort())!==JSON.stringify([...(r.waitRequestIds||requestIds)].sort()))throw new Error(tr('minimal.invalidWait'));
      return r;
    }
    // The wait takes its slot in the chat's queue now; the wake inherits it, unless the user drags the wait elsewhere.
    const startedAt=new Date().toISOString();
    const next=this.db.put('coordinationRequests', { ...r, currentRunId: run.id, status: 'waiting_call', resumeSummary: summary.trim(),
      waitRequestIds:[...new Set(requestIds)],waitDeadlineAt:new Date(Date.now()+timeoutSeconds*1000).toISOString(),waitStartedAt:startedAt,queueOrder:Date.parse(startedAt),updatedAt:startedAt });
    // The handoff cards already tell the room what this turn did; its own final reply stays in run details.
    this.db.put('runs',{...current,handoffWait:{requestId:r.id,requestIds:[...new Set(requestIds)],at:new Date().toISOString()}});
    new SessionQueue(this.db).settleRequest(next);return next;
    });
  }

  /** Shared by call and discussion recovery so inherited dependencies cannot be bypassed. */
  dependencies(request) {return waitDependencies(this.db,request);}

  /** Persisted deadlines survive Home restart; expired waits never stop or replay the receiving CLI. */
  expireWaits(time=Date.now()) {
    let changed=false;
    for(const request of this.db.schedulableRequests({currentOnly:true}).filter(r=>r.status==='waiting_call'&&r.waitDeadlineAt)) {
      const before=JSON.stringify(this.db.get('coordinationRequests',request.id));this.resume(request.id,time);
      changed=before!==JSON.stringify(this.db.get('coordinationRequests',request.id))||changed;
    }
    // A handoff whose delivery can no longer become ready (missing, blocked or cancelled) would wait forever: it reappears in
    // every stall reminder and keeps its target from ever looking idle. A day after it was sent, with nothing run for it, it
    // is cancelled and says why. Waits that can still end (a sync batch, review isolation) are left alone.
    for(const request of this.db.schedulableRequests({currentOnly:true}).filter(r=>r.status==='waiting_delivery'&&!r.currentRunId&&!r.taskId&&time-Date.parse(r.createdAt)>DELIVERY_WAIT_MS)) {
      if(request.sourceSyncBatchId||request.waitingReason==='review_isolation')continue;
      const delivery=request.deliveryId?this.db.get('deliveries',request.deliveryId):null;
      if(delivery&&!['blocked','cancelled'].includes(delivery.status))continue;
      if(this.db.list('coordinationRequests').some(c=>c.parentRequestId===request.id&&!callTerminal.has(c.status)))continue;
      // The caller learns why, not just that it was cancelled.
      this.cancel(request.id,{reason:tr('roleCalls.deliveryExpired')});
      this.db.put('coordinationRequests',{...this.db.get('coordinationRequests',request.id),cancelReason:'delivery_expired',result:tr('roleCalls.deliveryExpired')});
      changed=true;
    }
    return changed;
  }

  /** A call completes only on the Worker's turn-final state; after the child results return, the original session is resumed with exactly one new run. */
  finish(runId) {
    const run = this.db.get('runs', runId);
    if (!run || !terminal.has(run.status)||run.discussionDeliveryId||run.discussionWaiting||run.switchOperationId) return;
    let r = run.requestId ? this.db.get('coordinationRequests', run.requestId)
      : this.db.list('coordinationRequests').find(c => c.currentRunId === runId);
    if (!r || (r.currentRunId && r.currentRunId !== runId) || r.status === 'cancelled') return;
    const settledBefore=callTerminal.has(r.status);
    if (!callTerminal.has(r.status) && (r.status !== 'waiting_call' || run.status !== 'succeeded')) {
      const outcome=outcomeFor(this.db,run), report=this.db.get('runReports',run.id);
      // A negative review is a delivered answer. Only execution or missing-response errors fail a call.
      const missingReply=run.status==='succeeded'&&r.kind==='consult'&&![run.result,report?.summary].some(text=>typeof text==='string'&&text.trim());
      r = this.db.put('coordinationRequests', { ...r, outcome,runStatus:run.status,failureKind:missingReply?'incomplete_output':runFailureKind(run),reportSummary:report?.summary||null,error:missingReply?tr('messageProgress.runEndedWithoutReply'):run.status==='succeeded'?null:run.error||null,
        status: run.status === 'succeeded' && !missingReply ? 'succeeded' : 'failed',
        result: run.result || run.error || '', updatedAt: new Date().toISOString() });
    }
    // Register the settled call before resuming its owner, so the safe continuation includes this result. Replaying a call
    // that had already settled (Home restart, upgrade) only refreshes an existing receipt and never backfills history.
    if(callTerminal.has(r.status))registerResultReceipt(this.db,{run,request:r,refreshOnly:settledBefore});
    if(!settledBefore&&callTerminal.has(r.status))noteTaskReturn(this.db,{run,request:r});
    this.settleResult(r,{triggerRequestId:!settledBefore&&callTerminal.has(r.status)?r.id:null});
  }

  /** Run results and pre-execution failures must settle the same queue and continuation chain; neither rewrites historical Runs or reports. */
  settleResult(r,{resumeParents=true,triggerRequestId=null}={}) {
    this.resume(r.id);
    new SessionQueue(this.db).settleRequest(r);
    if (resumeParents&&r.parentRequestId) this.resume(r.parentRequestId,Date.now(),triggerRequestId);
    if (r.continuationOf && callTerminal.has(r.status)) {
      let previousId = r.continuationOf;
      const seen=new Set();
      for (; previousId&&!seen.has(previousId);) {
        seen.add(previousId);
        const prior = this.db.get('coordinationRequests', previousId);
        if (!prior || callTerminal.has(prior.status)) break;
        const next=this.db.put('coordinationRequests', { ...prior, status: r.status, result: r.result, outcome:r.outcome,runStatus:r.runStatus,failureKind:r.failureKind||null,reportSummary:r.reportSummary,error:r.error||null,
          ...(r.notExecutedReason?{notExecutedReason:r.notExecutedReason,admissionError:r.admissionError}:{}),updatedAt: r.updatedAt });
        new SessionQueue(this.db).settleRequest(next);
        if (resumeParents&&prior.parentRequestId) this.resume(prior.parentRequestId,Date.now(),triggerRequestId);
        previousId = prior.continuationOf;
      }
    }
  }

  /** Replay synchronous wrap-up after a Home restart; existing decisions are unchanged and only the parent-chain propagation unfinished before the crash is completed. */
  recoverTerminalRuns() {
    return this.db.transaction(() => {
      for (const run of this.db.list('runs').filter(item => terminal.has(item.status))) this.finish(run.id);
    });
  }

  resume(requestId,time=Date.now(),triggerRequestId=null) {
    return this.db.transaction(()=>{
    const parent = currentContinuation(this.db,requestId);
    if (parent?.status !== 'waiting_call' || parent.continuationRequestId || parent.steeringTaskId || this.db.get('tasks',parent.taskId)?.status==='cancelled') return;
    if(this.db.get('tasks',parent.taskId)?.discussionWait||this.db.list('discussionIntents').some(i=>i.taskId===parent.taskId&&['queued','blocked'].includes(i.status)))return;
    if (this.db.list('executionPlans').some(p=>p.parentRequestId===parent.id && ['running','cancelled'].includes(p.status))) return;
    if (this.db.get('runs', parent.currentRunId)?.status !== 'succeeded') return;
    const children = this.dependencies(parent);
    if (!children.length) return;
    const ready=children.every(r=>callTerminal.has(r.status)),expired=parent.waitDeadlineAt&&waitDeadline(this.db,parent,children)<=time;
    // A dependency that cannot start (device offline, CLI unusable) wakes the waiter once per blocked episode, like an
    // early timeout: the requests stay active and nothing is cancelled or redispatched.
    const blocked=!ready&&!expired?children.filter(c=>!callTerminal.has(c.status)).map(c=>({request:c,block:blockedDependency(this.db,c,time)})).filter(x=>x.block):[];
    if(!ready&&!expired&&!blocked.length)return;
    // Work the user interrupted (by steering the role doing it) wakes the caller to look at that run and decide.
    const interrupted=ready?children.filter(c=>c.status==='cancelled'&&c.cancelReason==='user_interrupted'):[];
    const reason=interrupted.length?'interrupted':ready?'results':expired?'timeout':'blocked';
    // A teammate's correction (wb call --kind interrupt) names who stopped the work; a user's steer names nobody.
    const interruptedBy=[...new Set(interrupted.map(r=>r.interruptedByRole).filter(Boolean))].join(', ');
    if(!parent.waitEvent)this.db.put('coordinationRequests',{...parent,waitEvent:{id:`wait:${parent.id}`,reason,...(interruptedBy?{by:interruptedBy}:{}),observedAt:new Date(time).toISOString(),requestIds:children.map(r=>r.id)}});
    // The user cancelled or redirected the work this wait served: keep the late replies, close the wait, start nothing.
    const source=parent.parentRequestId?this.db.get('coordinationRequests',parent.parentRequestId):null;
    if(source&&(source.status==='cancelled'||source.steeringTaskId)) {
      const closed=this.db.put('coordinationRequests',{...parent,status:'cancelled',cancelReason:'source_cancelled',result:tr('roleCalls.lateReplyAfterCancel'),
        waitingReason:null,updatedAt:new Date(time).toISOString()});
      this.settleResult(closed);
      return;
    }
    try {
      // Creating the continuation and linking it to the wait must roll back together before recording a retry/failure.
      this.db.transaction(()=>{
      // The role that interrupted its own handed-out work already sent the correction; it is only told the old call ended.
      const self=interruptedBy&&interruptedBy===(parent.targetSnapshot?.name||this.db.get('roles',parent.targetRoleId)?.name);
      const header = reason==='interrupted'?tr(self?'minimal.waitInterruptedBySelf':interruptedBy?'minimal.waitInterruptedByRole':'minimal.waitInterrupted',{resumeSummary:parent.resumeSummary,requestIds:interrupted.map(r=>r.id).join(', '),by:interruptedBy,
          roles:[...new Set(interrupted.map(r=>r.targetSnapshot?.name||this.db.get('roles',r.targetRoleId)?.name||r.targetRoleId))].join(', ')})
        :reason==='timeout'?tr('minimal.waitTimeout',{resumeSummary:parent.resumeSummary,requestIds:children.map(r=>r.id).join(', ')})
        :reason==='blocked'?tr('minimal.waitBlocked',{resumeSummary:parent.resumeSummary,requestIds:blocked.map(x=>x.request.id).join(', '),reasons:blocked.map(x=>`${x.request.id}: ${x.block.reason}`).join('; ')})
        :tr('roleCalls.assistanceResultsContextOnly', { resumeSummary: parent.resumeSummary });
      const next = this.create({ id: `resume:${createHash('sha256').update(parent.id).digest('hex')}`, projectId: parent.projectId, targetRoleId: parent.targetRoleId,
        kind: 'continuation', continuationOf: parent.id, sourceMessageId: parent.sourceMessageId,
        parentRequestId: parent.parentRequestId, deliveryId: parent.deliveryId,attachments:parent.attachments||[],
        planId:parent.planId,planVersion:parent.planVersion,stepId:parent.stepId,execution:parent.execution,
        wakeReason:reason,waitRequestIds:reason!=='results'?children.filter(c=>!callTerminal.has(c.status)).map(c=>c.id):[],
        summary: `${header}${packCoordinationResults(children, Math.max(0, 12000 - header.length))}`.slice(0, 12000) });
      // Quote metadata only: inputs, task origin and scheduling stay intact. The result message may be published after this transaction.
      // A wake for results of work on one chat task belongs to that task, so the owner sees it and may close it.
      const linkedTasks=new Set(children.map(c=>c.conversationTaskId).filter(Boolean)),taskLink=!next.conversationTaskId&&linkedTasks.size===1?{conversationTaskId:[...linkedTasks][0],taskLinkedByWake:true}:{};
      if(!Object.hasOwn(next,'continuationFeedback'))this.db.put('coordinationRequests',{...next,...taskLink,continuationFeedback:reason==='results'?continuationFeedback(children,triggerRequestId):null});
      this.db.put('coordinationRequests', { ...this.db.get('coordinationRequests',parent.id), continuationRequestId: next.id, updatedAt: new Date().toISOString() });
      // Mark the episode as reported only once the wake exists, so a failed wake can be retried.
      for(const {request,block} of blocked){const id=request.resultRequestId||request.id;this.db.put('coordinationRequests',{...this.db.get('coordinationRequests',id),blockedWake:{kind:block.kind,since:block.since,notifiedAt:new Date(time).toISOString()}});}
      });
    } catch (error) { this.resumeFailed(parent.id,error,time); }
    });
  }

  /**
   * Replies arrived but the continuation could not be created. Storage errors are retried on later scheduling passes
   * (same deterministic continuation ID); anything else, or repeated storage errors, ends the wait as resume_failed so
   * the role is no longer held by a wait that cannot continue. Replies and history stay linked; the delegating role is told once.
   */
  resumeFailed(parentId,error,time=Date.now()) {
    const current=this.db.get('coordinationRequests',parentId);
    if(current?.status!=='waiting_call'||current.continuationRequestId)return null;
    const message=String(error?.message||error).slice(0,1000),at=new Date(time).toISOString();
    const transient=/^(?:ERR_SQLITE|SQLITE_)/.test(error?.code||'')||['ENOSPC','EIO','EROFS','EBUSY'].includes(error?.code);
    const attempts=(current.resumeError?.kind==='transient'?current.resumeError.attempts||0:0)+1;
    if(transient&&attempts<RESUME_ATTEMPTS)
      return this.db.put('coordinationRequests',{...current,waitingReason:message,resumeError:{kind:'transient',message,attempts,at}});
    const reason=tr('roleCalls.resumeFailed',{message});
    const failed=this.db.put('coordinationRequests',{...current,status:'failed',failureKind:'resume_failed',error:reason,result:reason,waitingReason:null,
      resumeError:{kind:transient?'transient':'deterministic',message,attempts,at},updatedAt:at});
    registerCallOutcome(this.db,failed,{outcome:'resume_failed',reason});
    this.settleResult(failed);
    return failed;
  }

  /**
   * Once at Home start, before replaying results: a wait the old resume bug left behind (all dependencies settled, no
   * continuation, and the failed attempt recorded in waitingReason) is ended as resume_failed when its replies settled
   * long ago, instead of being revived on stale context. Recent ones are left to the normal resume, which now succeeds.
   * Waits held for other reasons (running plan, discussion) carry no failure and are never touched.
   */
  reconcileStuckWaits(time=Date.now()) {
    return this.db.transaction(()=>{
      const ended=[];
      for(const r of this.db.list('coordinationRequests')) {
        if(r.status!=='waiting_call'||r.continuationRequestId||r.steeringTaskId||!r.waitingReason)continue;
        // Review admission can leave this reason after release; it is not evidence of a failed continuation.
        if(r.waitingReason==='review_isolation')continue;
        if(this.db.get('tasks',r.taskId||'')?.status==='cancelled'||this.db.get('runs',r.currentRunId||'')?.status!=='succeeded')continue;
        let dependencies=[];try{dependencies=this.dependencies(r);}catch{continue;}
        if(!dependencies.length||!dependencies.every(d=>callTerminal.has(d.status)))continue;
        const last=Math.max(...dependencies.map(d=>Date.parse(d.updatedAt||d.createdAt||'')).filter(Number.isFinite));
        if(Number.isFinite(last)&&time-last<STALE_WAIT_MS)continue;
        const at=new Date(time).toISOString(),reason=tr('roleCalls.staleWaitEnded',{reason:r.waitingReason});
        const failed=this.db.put('coordinationRequests',{...r,status:'failed',failureKind:'resume_failed',error:reason,result:reason,waitingReason:null,
          resumeError:{kind:'stale',message:r.waitingReason,at},updatedAt:at});
        // History closes without new work: no receipt, and parents are left to the normal scheduler.
        this.settleResult(failed,{resumeParents:false});
        ended.push(r.id);
      }
      return ended;
    });
  }

  /** Before the steering fix, steering a role also froze the wait of another role that had called it: the wait kept the
   *  steering mark, so nothing ever woke or closed it. Close those once at Home start, without waking anyone; a steer now
   *  only marks the steered role's own requests, so nothing new matches. */
  closeSteeredWaits(time=Date.now()) {
    return this.db.transaction(()=>{
      const closed=[];
      for(const r of this.db.list('coordinationRequests')) {
        if(r.status!=='waiting_call'||r.continuationRequestId||!r.steeringTaskId)continue;
        const steered=this.db.get('tasks',r.steeringTaskId)?.roleId;
        if(!steered||steered===r.targetRoleId)continue;
        const at=new Date(time).toISOString(),reason=tr('roleCalls.steeredWaitClosed');
        const next=this.db.put('coordinationRequests',{...r,status:'cancelled',cancelReason:'user_interrupted',result:reason,waitingReason:null,updatedAt:at});
        this.settleResult(next,{resumeParents:false});
        closed.push(r.id);
      }
      return closed;
    });
  }

  /** The stop scope and the command are fixed in the same transaction; an HTTP retransmission can only resend the original scope and cannot rescan for new runs. */
  stopRun(runId,commandId) {
    return this.db.transaction(()=>{
      const run=this.db.get('runs',runId),prior=this.db.get('commands',commandId);
      if(!run||typeof commandId!=='string'||!commandId)throw new Error(tr('roleCalls.runDoesNotExistCommand'));
      if(prior) {
        if(prior.type!=='stop'||prior.runId!==runId)throw new Error(tr('roleCalls.commandidConflictsWithDifferentParameters'));
        return {run,stopRunIds:prior.stopRunIds||[runId]};
      }
      this.db.requestStop(runId,commandId);
      const discussions=new RoleDiscussions(this.db),scope=discussions.stopRun(run);
      const ids=new Set([runId,...scope.stopRunIds]);
      const task=this.db.get('tasks',run.businessTaskId||run.taskId);
      const ownsCurrent=run.discussionDeliveryId||run.discussionWaiting?scope.current:task?.currentRunId===runId;
      if(run.turnPurpose!=='clarification'&&ownsCurrent) {
        const request=this.forRun(run);
        if(request)for(const id of this.cancel(request.id))ids.add(id);
      }
      for(const id of ids)if(id!==runId)this.db.requestStop(id,`${commandId}:${id}`);
      this.db.put('commands',{...(this.db.get('commands',commandId)||{id:commandId,type:'stop',runId,nodeId:run.nodeId,acked:true,createdAt:new Date().toISOString()}),stopRunIds:[...ids]});
      return {run:this.db.get('runs',runId),stopRunIds:[...ids]};
    });
  }

  /**
   * The user closed a group-chat task: every unfinished call linked to it is cancelled with the reason, and the runs still
   * working on it are returned so Home stops them. A role changing a task's status does not come here.
   */
  cancelForTask(projectId,conversationTaskId) {
    return this.db.transaction(()=>{
      const runs=new Set(),reason=tr('roleCalls.taskClosed');
      // A caller's wake that only carries this task's results is the caller's own work: cancelling it would end the caller's
      // whole chain, other tasks included.
      for(const request of this.db.listProject('coordinationRequests',projectId).filter(r=>r.conversationTaskId===conversationTaskId&&!r.taskLinkedByWake&&!callTerminal.has(r.status))) {
        if(callTerminal.has(this.db.get('coordinationRequests',request.id)?.status))continue;
        for(const id of this.cancel(request.id,{reason}))runs.add(id);
        this.db.put('coordinationRequests',{...this.db.get('coordinationRequests',request.id),cancelReason:'task_closed',result:reason});
      }
      return [...runs];
    });
  }

  /** Cancelling the chain first blocks new dispatches, then returns the truly active runs so Home can send stop commands. */
  cancel(requestId,{preserveRunningChildren=false,reason=null,cause=null}={}) {
    return this.db.transaction(()=>{
    let root = this.db.get('coordinationRequests', requestId);
    if (!root) throw new Error(tr('roleCalls.callNotFound'));
    const seen=new Set();
    while(root.continuationOf&&!seen.has(root.id)) {
      seen.add(root.id);const previous=this.db.get('coordinationRequests',root.continuationOf);
      if(!previous||previous.projectId!==root.projectId||previous.targetRoleId!==root.targetRoleId)throw new Error('Invalid continuation cancellation scope.');root=previous;
    }
    const ids = new Set([root.id]);
    const all = this.db.list('coordinationRequests').filter(r => r.projectId === root.projectId);
    // A transfer that has not started yet goes with the chain that handed it over; once its owner runs, it stands alone.
    for (let i = 0; i < all.length; i++) for (const r of all) if (ids.has(r.parentRequestId) || ids.has(r.continuationOf) || ids.has(r.transferredFrom) && !r.currentRunId && !callTerminal.has(r.status)) ids.add(r.id);
    // A human steering one role does not authorize interrupting an admitted peer Run, even before launch acknowledgement.
    // Preserve that peer's continuation ancestry and descendants so its late result remains attributable.
    if(preserveRunningChildren) {
      const active=this.db.activeRuns(),preserved=new Set();
      for(const r of all.filter(r=>ids.has(r.id)&&r.targetRoleId!==root.targetRoleId)) {
        if(!active.some(run=>run.id===r.currentRunId||run.requestId===r.id||r.taskId&&(run.taskId===r.taskId||run.businessTaskId===r.taskId)))continue;
        let owner=r;
        while(owner&&owner.targetRoleId!==root.targetRoleId&&!preserved.has(owner.id)) {
          preserved.add(owner.id);owner=all.find(next=>next.id===owner.continuationOf);
        }
      }
      for(let i=0;i<all.length;i++)for(const r of all)if(preserved.has(r.parentRequestId)||preserved.has(r.continuationOf))preserved.add(r.id);
      for(const id of preserved)ids.delete(id);
    }
    const runs = [], cancelledNow = [];
    this.db.transaction(() => {
      for (const r of all.filter(r => ids.has(r.id))) {
        const task = r.taskId ? this.db.get('tasks', r.taskId) : null;
        // A retransmission only repairs the idle wait left by the original turn; it must not cancel a new run that this Task resumed later.
        const staleWait=r.status==='cancelled'&&task?.status==='waiting_discussion'&&task.currentRunId===r.currentRunId
          &&terminal.has(this.db.get('runs',task.currentRunId)?.status)
          &&!this.db.activeRuns().some(run=>(run.taskId===task.id||run.businessTaskId===task.id));
        if(!callTerminal.has(r.status)||staleWait) {
          const stopRunIds=task?new RoleDiscussions(this.db).invalidateTask(task.id,{reason:tr('roleCalls.businessCallCancelled')}).stopRunIds:[];
          runs.push(...stopRunIds);
          // Fix the original stop targets in the same transaction as the cancelled state; a crash before Home sends the command can still be retransmitted without scanning later runs.
          this.db.put('coordinationRequests', { ...r, status: 'cancelled', cancelRunIds:[...new Set([...(r.cancelRunIds||[]),...stopRunIds])],...(cause?{cancelReason:cause}:{}), updatedAt: new Date().toISOString() });
          if(!staleWait)cancelledNow.push(r.id);
          new SessionQueue(this.db).settleRequest(this.db.get('coordinationRequests',r.id));
          // While waiting for a reply the finished business run ID is retained; no further terminal event will clean up the Task for it.
          // Read the record after invalidation handling to avoid writing back the old discussionWait; active/unknown runs still wait for stop verification.
          const current=task?.currentRunId?this.db.get('runs',task.currentRunId):null;
          if (task && (!task.currentRunId||terminal.has(current?.status))) this.db.put('tasks', { ...this.db.get('tasks',task.id), status: 'cancelled', waitingReason:null });
        }
        for(const id of r.cancelRunIds||[]) {
          const pending=this.db.get('runs',id);
          if(pending&&!terminal.has(pending.status))runs.push(id);
        }
        // Cancelling a call does not mean the process has exited; a repeated cancel must still wait for stop confirmation from the active child runs.
        const run = r.currentRunId ? this.db.get('runs', r.currentRunId) : null;
        if (run && !terminal.has(run.status)) runs.push(run.id);
      }
      // Tell a caller whose own chain goes on that its call was cancelled; a cancelled chain needs no notice to itself.
      for(const id of cancelledNow) {
        const r=this.db.get('coordinationRequests',id),parent=r?.parentRequestId?currentContinuation(this.db,r.parentRequestId):null;
        if(parent&&!ids.has(r.parentRequestId)&&!callTerminal.has(parent.status))registerCallOutcome(this.db,r,{outcome:'cancelled',reason:reason||tr('resultReceipts.cancelledReason')});
      }
    });
    return [...new Set(runs)];
    });
  }
}
