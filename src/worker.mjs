import {WorkerLink,workerSocketOptions,currentSocketCallback,closeWorkerSocket} from './link-liveness.mjs';
import {runTimerCheck,CONDITION_LIMITS} from './timer-check.mjs';
import {NativeSessionIndex,registeredSources,snippetAt,inScope} from './native-session-index.mjs';
import {outsideSessions} from './outside-sessions.mjs';
import {WorkerFsHealth,fsFenced,fileQuery as isFileQuery,restartAllowed,restartIdle,collectFsEvidence,runHealthChild,armWorkerExitGuard,boundedShutdown,createWorkerExit} from './worker-fs-health.mjs';
import {pendingFileWaits} from './worker-coordinator.mjs';
import { WebSocket } from 'ws';
import { randomUUID, createHash } from 'node:crypto';
import { WarmSessions, warmSessionFingerprint } from './warm-sessions.mjs';
import {RoleSwitchWorker,recordSwitchOutput} from './role-switch-worker.mjs';
import {discussionPolicy,supportsDiscussion} from './discussion-policy.mjs';
import {inspectArtifactFiles} from './run-artifacts.mjs';
import { turnToolCommand } from './turn-context.mjs';
import { hostname, platform, homedir } from 'node:os';
import { readFile, mkdir, realpath, readdir, stat, rm, lstat } from 'node:fs/promises';
import {acquireWorkerLock} from './worker-lock.mjs';
import { resolve, dirname, join, relative, isAbsolute, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Store, terminal } from './store.mjs';
import {validateCliCapacity,reservedTerminalSlots} from './device-capacity.mjs';
import { readRunDocument } from './run-document.mjs';
import {readRecordedArtifact} from './run-artifact-source.mjs';
import {readProjectFile,listProjectFiles} from './project-file-read.mjs';
import {deviceList,deviceWrite,deviceRead,deviceRemove,deviceMove,deviceRun,openDeviceFile,readRootsFrom} from './device-read.mjs';
import {WechatUploads} from './wechat-media.mjs';
import {budgetReadReply} from './read-query-response.mjs';
import {inspectReadSource,readSourceCurrent} from './cross-device-read-worker.mjs';
import {executeReadQuery,normalizeFileRead,normalizeReadQuery,readError} from './node-query-recipes.mjs';
import { CodexSession } from './codex.mjs';
import { CliPrintSession } from './cli-print-session.mjs';
import { supportedPermissionScopes, workerPermissionScopes, PERMISSION_CONTRACT_VERSION } from './role-permissions.mjs';
import { browseFolders, createFolder, prepareNativeSessionFolder } from './folders.mjs';
import {FolderAccess} from './folder-access.mjs';
import {createWorkerNativeTurns,receiveTurnFiles} from './native-turns-worker.mjs';
import {SideAsks} from './native-side-ask.mjs';
import {applyFastState} from './fast-replies.mjs';
import {dataStats,cleanupData,normalizeRetention,compactAcknowledgedCommands} from './data-retention.mjs';
import {listNativeSessions,readNativeSession,readNativeToolDetail,registeredNativeSession,nativeTuiArgs,assertNativeSessionIdle} from './native-sessions.mjs';
import {createWorkerNativeAgentSwitch,assertNativeSwitchAccess,nativeAgentSourceBusy} from './native-agent-switch-worker.mjs';
import {readAgentsFile,writeAgentsFile} from './agents-md.mjs';
import {grokProjectRules} from './grok-project-rules.mjs';
import {BRANCH_RUNTIMES,branchTarget,copyFolder,deletableFolder,forkClaude,forkCodex} from './native-branch.mjs';
import { giteeRepository } from './repository.mjs';
import { inspectRuntimes, runtimeIssue, mergeRuntimeReports, runtimeCheckDue, RUNTIME_CHECK_MS, useQuotaIdentitySalt } from './runtime-probe.mjs';
import {applyRuntimeQuota,quotaSignature,sessionQuotaIdentity,sampleQuotaIdentity} from './runtime-quota.mjs';
import { writeHandoff } from './wb-tools.mjs';
import {handoffReadPaths} from './handoff-paths.mjs';
import { resolveNodeKind } from './node-kind.mjs';
import { normalizeRemoteDesktopUrl, windowsDesktopUrl } from './remote-desktop.mjs';
import { launchPreparation, launchDirectoryReads, traceFileWait, validateLaunch, afterProcessExit, recordDeliveryResult, recoverDeliveryCommands, continuationSource, claimWorkspace, workspaceTakenByLaterRun } from './worker-coordinator.mjs';
import {CliSessionRecovery,driverIdentity} from './cli-session-recovery.mjs';
import { publishDelivery } from './git-delivery.mjs';
import { composeAgentInstructions, englishExecutionRules, executionRules, projectNotesText } from './platform-prompts.mjs';
import { runtimeGuidance } from './runtime-guidance.mjs';
import { prepareSupervisorDirectory, setupRepository } from './setup-workspace.mjs';
import { startAgentBridge, agentProcessEnv, canSendAgentOperation, agentOperationBlock } from './agent-bridge.mjs';
import { QueueSlots,terminalDeliveryFacts } from './session-queue-worker.mjs';
import { TurnStates } from './session-queue-adapters.mjs';
import { outboxBatch } from './worker-outbox.mjs';
import { branchProjectFolder } from './project-folder-branch.mjs';
import { prepareProjectSpace } from './project-space.mjs';
import { runProcesses } from './run-processes.mjs';
import { publishProjectDelivery, fetchExecutionDeliveries } from './project-delivery.mjs';
import { collectCcusageReport } from './token-usage.mjs';
import { scopedTerminalArgs, nativeEnvironment, findSessionHistory, projectTerminalLock, nativeTerminalProject, managedRunProcessState, releaseTerminalSession, checkTerminalSession, stopTerminalSession, resumeEnvironment, freshTerminalArgs } from './terminal-resume.mjs';
import { receiveAttachments } from './attachments.mjs';
import {statMedia,streamMedia,hashMedia,receiveMedia} from './media-files.mjs';
import {MediaPace} from './media-pace.mjs';
import {inspectWorkspaceGit} from './workspace-git.mjs';
import { inspectExecutionRepositories, executionConflict, verifyExecutionVersions,resolveExecutionRepositories,inspectExecutionInput,assertExecutionInputVersions,executionInputBaselines } from './execution-workspace.mjs';
import { createRunInput, instructionDelivery,executionInstructionComponents,executionEnvironmentHint,tellsRepositoryVersion } from './run-input.mjs';
import { shippedConfiguration } from './execution-configuration.mjs';
import {launchFiles} from './launch-files.mjs';
import { inspectGitRepositoryVersion, alignRepository } from './git-version.mjs';
import { prepareProjectBaseline, advanceProjectBaseline } from './project-baseline.mjs';
import { runOrganizer, runModelPrompt, sweepOrganizerFolders } from './conversation-organizer.mjs';
import { runtimeGitEnvironment, nativeGitConfigKey } from './hosting.mjs';
import { tr, getLanguage, setLanguage, initLanguage, runWithLanguage } from './i18n.mjs';
import { executionText, traditionalInput, traditionalAnswers, sentText } from './input-language.mjs';
import {SourceSyncClient} from './source-sync-transport.mjs';
import {syncError} from './source-sync-manifest.mjs';
import {sourceInputReader,sourceOverlayUnchanged} from './source-sync-input.mjs';
import {captureSourceCandidate,captureDirectoryCandidate} from './source-sync-candidate.mjs';
import {readSourceBlob} from './source-sync-files.mjs';
import {recordSourceBinding} from './source-sync-scopes.mjs';
import {readSoftwareVersion} from './software-version.mjs';

const SYSTEM_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const exec = promisify(execFile);
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const softwareVersion=await readSoftwareVersion(base);
const data = resolve(process.env.WORKER_DATA_DIR || join(base, '.data/worker'));
initLanguage(data); // saved language (data/language.json, written when Home announces its language); WB_LANGUAGE is only the first-run default
await mkdir(data, { recursive: true, mode: 0o700 });
// Acquire ownership before opening business state; the lock module releases only this process's receipt on exit.
acquireWorkerLock(data);
// Organizer folders left by runs a crash or kill cut off; with the lock held and before any request is taken, no run can be using one.
await sweepOrganizerFolders(data);
const db = new Store(join(data, 'worker.sqlite'));
// Sessions page search: a rebuildable index of registered native sessions' messages; it resumes reading new history on start.
let nativeIndex = null;
try { nativeIndex = new NativeSessionIndex({ path: join(data, 'native-search.sqlite') }); nativeIndex.start(); }
catch (error) { console.error('Sessions search unavailable on this device:', error.message); }
const identity = db.get('identity', 'node') || db.put('identity', { id: 'node', nodeId: process.env.NODE_ID || randomUUID() });
// External session queue: turn facts per role session and short-lived reservations; nothing here writes to a CLI.
const turnStates = new TurnStates({ nodeId: identity.nodeId }), queueSlots = new QueueSlots();
const roots = await Promise.all((process.env.WORKER_ROOTS || base).split(delimiter).map(p => realpath(p)));
// Extra folders the device owner lets roles on other devices read (wb device), e.g. logs kept outside the project.
const readRoots = await readRootsFrom(process.env.WORKER_READ_ROOTS, delimiter);
// Media uploads in progress, by relay ID, so Home can stop one it no longer waits for; all of them share one paced budget.
const mediaUploads=new Map(),mediaPace=new MediaPace(),wechatUploads=new WechatUploads({open:openDeviceFile});
/** Uploads end when a viewer closes or seeks (Home then drops the request): only other failures are worth a log line. */
function logMediaFailure(error){
  const cause=error?.cause,detail=[error?.code,error?.message,cause?.code,cause?.message].filter(Boolean).join(' · ');
  if(error?.name==='AbortError'||/HTTP 4\d\d|other side closed|ECONNRESET|EPIPE|terminated/i.test(detail))return;
  console.error('Media stream failed:',detail);
}
const pendingFolderReads=launchDirectoryReads();
const folderAccess=new FolderAccess({db,roots,nodeId:identity.nodeId,local:resolveNodeKind(process.env.NODE_KIND,platform())==='local'});
let defaultRoot = db.get('settings','workspace')?.localRoot || process.env.WORKSPACE_ROOT || roots[0];
const homeUrl = process.env.HOME_URL || 'ws://127.0.0.1:4317/worker';
const token = process.env.WORKER_TOKEN || (await readFile(join(base, '.data/home/worker-token'), 'utf8')).trim();
const sessions = new Map();
let organizerRunning = 0;
const organizerControllers = new Set();
let capacity = validateCliCapacity(db.get('settings','cli-capacity')?.capacity??Number(process.env.WORKER_CONCURRENCY||2));
// True until Home accepts this Worker's registration and again once the connection drops; the guards below refuse work in between.
let ws, homeDisconnected = true, quitting = false, registered = false, readySent = false,cliRecoveryEnabled=false;
const eventSent = new Map();
const fsHealth=new WorkerFsHealth({directory:data,pending:pendingFileWaits,changed:health=>send({type:'heartbeat',fsHealth:health}),diagnose:()=>collectFsEvidence(data,pendingFileWaits())});
const fsBlocked=()=>fsFenced(fsHealth.snapshot());
useQuotaIdentitySalt((db.get('settings','quota-identity')||db.put('settings',{id:'quota-identity',salt:randomUUID()})).salt);
let runtimes = await inspectRuntimes(), probing, runtimeFailures = {}, runtimeRetry = null, runtimeRetryDue = false;
{ const first = mergeRuntimeReports([], runtimes, {}); runtimes = first.runtimes; runtimeFailures = first.failures; if (first.retryMs) scheduleRuntimeRetry(first.retryMs); }
// The discussion protocol preview was retired: questions and reviews go through wb call, so no adapter reports it.
const discussionCapabilities=()=>({discussionProtocol:0,discussionRuntimes:[],discussionConfigurations:[]});
/** Only the periodic check may reuse the cached Claude model catalog; a check someone asked for reads it again. */
async function refreshRuntimes({ periodic = false } = {}) {
  if (!probing) probing = inspectRuntimes({ force: !periodic }).then(r => { const merged = mergeRuntimeReports(runtimes, r, runtimeFailures); runtimes = merged.runtimes; runtimeFailures = merged.failures; scheduleRuntimeRetry(merged.retryMs); send({ type: 'runtime_report', runtimes,discussionCapabilities:discussionCapabilities() }); return runtimes; }).finally(() => { probing = null; });
  return probing;
}
/** One pending retry at a time; it reuses the single in-flight probe instead of starting another App Server. */
function scheduleRuntimeRetry(ms) {
  clearTimeout(runtimeRetry); runtimeRetry = null;
  runtimeRetryDue = false;
  if (ms) { runtimeRetry = setTimeout(() => { runtimeRetry = null; if (ws?.readyState === 1 && registered) void refreshRuntimes(); else runtimeRetryDue = true; }, ms); runtimeRetry.unref?.(); }
}
const send = m => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
let quotaReportTimer=null;
/** Coalesce passive device snapshots; reconnect registration carries the latest values without altering sample time. */
const quotaSentAt={};
function receiveRuntimeQuota(type,sample,quotaIdentity) {
  const before=runtimes.find(r=>r.type===type);
  runtimes=applyRuntimeQuota(runtimes,type,sample,sampleQuotaIdentity(quotaIdentity,before));
  const after=runtimes.find(r=>r.type===type);
  // Codex repeats the same limits after every response: a changed value goes out at once, a refreshed sample time at most every five minutes.
  if(after===before||quotaSignature(after)===quotaSignature(before)&&Date.now()-(quotaSentAt[type]||0)<300000)return;
  quotaSentAt[type]=Date.now();
  if(!quotaReportTimer){quotaReportTimer=setTimeout(()=>{quotaReportTimer=null;send({type:'runtime_report',runtimes});},1000);quotaReportTimer.unref();}
}
/** Why the CLI did not serve the last fast turn (Claude: no usage credits, a rate limit), for both pages; null once it did. */
function receiveFastState(type,sample,quotaIdentity) {
  const next=applyFastState(runtimes,type,sample,quotaIdentity);
  if(next!==runtimes){runtimes=next;send({type:'runtime_report',runtimes});}
}
const configurationQueries=new Map();
/** This control-channel query is not an agent tool: Home resolves the sender from the registered Worker and Run. */
/** Asks for the latest: Home replaces a snapshot it shipped with the launch but no Worker used. */
function currentExecutionConfiguration(runId) {
  return new Promise((resolve,reject)=>{
    if(ws?.readyState!==1)return reject(new Error('Home disconnected before execution configuration was read.'));
    const id=randomUUID(),timer=setTimeout(()=>{configurationQueries.delete(id);reject(new Error('Execution configuration query timed out; no old configuration was used.'));},20000);
    configurationQueries.set(id,{resolve,reject,timer});send({type:'execution_config',id,runId,refresh:true});
  });
}
/** Events are kept until acknowledged; after a reconnect, old events are reconciled first, and only then may Home dispatch new tasks. */
function flushOutbox() {
  if(!registered||ws?.readyState!==1)return;
  const events=db.list('outbox'),now=Date.now();
  for(const event of outboxBatch(events,eventSent,now,{bufferedAmount:ws.bufferedAmount})) {
    send({type:'event',event});eventSent.set(event.id,now);ws.link?.outbound(eventSent.size);
  }
  if(!events.length&&!readySent){readySent=true;send({type:'ready'});}
}
// An idle role keeps its CLI process for an hour, so the next message to it skips the restart and resume.
const warmSessions = new WarmSessions({idleMs:3600000,max:capacity,changed:()=>{send({type:'warm_sessions',sessions:warmSessions.snapshot()});reportCapacity();},retired:(metadata,pid)=>{if(!quitting&&metadata.runId&&db.get('runs',metadata.runId))emit(metadata.runId,'status',{pid:null,previousPid:pid,runtimeRetained:false,processSettled:true,driverState:'exited'});}});
const cliRecovery=new CliSessionRecovery({db,warmSessions,activeSessions:sessions,emit});
const recoveryBinding=m=>({taskId:m.run.taskId||m.task.id,projectId:m.run.projectId,roleId:m.run.roleId,nodeId:identity.nodeId,roleSessionId:m.run.roleSessionId||null,
  nativeSessionId:m.run.resumeNativeSessionId||db.get('runs',m.run.continuationRunId||'')?.nativeSession?.id||null,priorRunId:m.run.continuationRunId||null,runId:m.run.id});
async function checkNativeDriver(m,preparation){const binding=recoveryBinding(m);if(!binding.nativeSessionId&&!binding.priorRunId)return;if(!cliRecoveryEnabled){const owned=sessions.get(binding.runId),pid=(owned?.preparing?owned.session:owned)?.proc?.pid;if(cliRecovery.records(binding).some(r=>r.pid!==pid&&!warmSessions.owns(r.pid)&&managedRunProcessState(r)!=='exited'))throw Error(tr('worker.nativeSessionStillHasProcess'));return;}const result=await cliRecovery.check(binding,preparation);preparation?.signal.throwIfAborted();if(result.state!=='ready'){const error=Error(result.reason||tr('cliRecovery.waiting'));error.code='CLI_RECOVERY_WAIT';error.recovery=result;throw error;}}
/** Slot reservations count before asynchronous preparation; retained processes are reclaimed, never active work. */
let nativeTurns=null;
/** Side questions (src/native-side-ask.mjs): read-only, one temporary session each, removed on close, expiry or restart. */
let sideAsks=null;
function occupiedSlots(){return sessions.size+organizerRunning+reservedTerminalSlots(db,identity.nodeId)+(sideAsks?.size||0)+compacting.size;}
/** After a role's task is done, Home asks to compact its large native context. The compaction runs in that role's retained
 * process (a new Run for the role waits for it), never in a second process on the same session; without one it is skipped. */
const compacting=new Map();
function compactRoleSession(m) {
  const key=m.roleSessionId;
  if(typeof key!=='string'||!key||compacting.has(key)||homeDisconnected||quitting||fsBlocked())return;
  // Register maintenance before borrow() reports capacity, so Home never observes a false idle gap.
  const job=Promise.resolve().then(async()=>{
    const entry=warmSessions.borrow(key);
    if(!entry)return {ok:false,error:'not_retained'};
    const {session}=entry;let usage=null;
    const outcome=await new Promise(resolve=>{
      const timer=setTimeout(()=>resolve({status:'failed',error:'timeout'}),10*60000);timer.unref?.();
      const done=p=>{clearTimeout(timer);resolve(p);};
      try {
        // The role's own thread: a Codex process whose last Run started the thread holds it as threadId, not resumeSessionId.
        session.reuse({emit:(type,p={})=>{if(type==='context_usage')usage=p;if(type==='status'&&['succeeded','failed','interrupted','reconciling'].includes(p.status))done(p);},
          beforeInput:null,onProcess:null,control:'compact',maintenance:true,fast:false,fastModel:null,attachments:[],inputImages:[],configurationUpdate:null,
          resumeSessionId:session.threadId||session.nativeSessionId||session.resumeSessionId});
        void Promise.resolve(session.start('/compact')).catch(error=>done({status:'failed',error:error.message}));
      } catch(error) {done({status:'failed',error:error.message});}
    });
    session.control=null;
    // Kept warm again after a good compaction; otherwise closed and retired like any idle process.
    await warmSessions.giveBack(key,{keep:outcome.status==='succeeded'&&!quitting});
    return {ok:outcome.status==='succeeded',error:outcome.error||null,usedTokens:Number.isFinite(usage?.usedTokens)?usage.usedTokens:null};
  }).catch(error=>({ok:false,error:error.message})).then(result=>{compacting.delete(key);reportCapacity();send({type:'role_session_compacted',roleSessionId:key,afterRunId:m.afterRunId||null,...result});});
  compacting.set(key,job);reportCapacity();
}
/** Session-page takeover hook (src/native-turns-worker.mjs); idle unless a native session is taken over. */
nativeTurns=createWorkerNativeTurns({db,send:m=>send(m),data,homeHttp:homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,''),token,projectRoot:path=>projectRoot(path),
  fsBlocked,isDisconnected:()=>homeDisconnected||quitting,runtimes:()=>runtimes,capacity:()=>capacity,occupiedSlots:()=>occupiedSlots(),nodeId:identity.nodeId,changed:()=>reportCapacity(),trim:()=>warmSessions.trim(occupiedSlots()),onQuota:receiveRuntimeQuota,onFastState:receiveFastState});
const nativeAgentSwitches=createWorkerNativeAgentSwitch({db,nodeId:identity.nodeId,data,projectRoot,runtimes:()=>runtimes,isDisconnected:()=>homeDisconnected||quitting,
 // Only a side question about this session holds its switch; one about another session on the device does not.
 sourceBusy:source=>nativeAgentSourceBusy({db,runner:nativeTurns,source,sideBusy:Boolean(sideAsks?.busyFor(source.runtime,source.sessionId))}),
 sideAsking:source=>Boolean(sideAsks?.busyFor(source.runtime,source.sessionId)),
 releaseIdle:async source=>{if(nativeAgentSourceBusy({db,runner:nativeTurns,source,sideBusy:Boolean(sideAsks?.busyFor(source.runtime,source.sessionId))}))throw Error('Source Agent still has work or process state is unknown');const resident=nativeTurns.resident.get(`${source.runtime}/${source.sessionId}`);if(resident)await nativeTurns.releaseLease(source.runtime,source.sessionId,resident.message.leaseId);},
 query:async(action,path)=>{let response;await query({action,path,id:randomUUID()},message=>{response=message;});if(!response||response.error)throw Error(response?.error||'Native preparation returned no receipt');return response.result;},
 check:claim=>checkTerminalSession(db,{id:claim.id,nodeId:identity.nodeId,projectId:claim.projectId},join(data,'worker.sqlite'),{automatic:true}),
 prepareGrant:op=>folderAccess.local?folderAccess.prepare({operationId:op.id,scope:`native:${op.leaseId}`,path:op.workspace}):null,
 cancelGrant:op=>folderAccess.local?folderAccess.cancel({id:`${identity.nodeId}:${op.id}`,scope:`native:${op.leaseId}`}):null});
function reportCapacity(){send({type:'capacity_state',capacity,usage:{active:sessions.size+compacting.size,retained:warmSessions.snapshot().length,organizer:organizerRunning,terminal:reservedTerminalSlots(db,identity.nodeId)}});}
const terminalStops=new Map();
async function applyCapacity(value) {
  capacity=validateCliCapacity(value);db.put('settings',{id:'cli-capacity',capacity});warmSessions.max=capacity;
  await warmSessions.trim(occupiedSlots());reportCapacity();return {capacity};
}
const roleSwitchWorker=new RoleSwitchWorker({db,warmSessions,activeSessions:sessions,roots:()=>folderAccess.allowedRoots(),runtimes:()=>runtimes,readHistory:async id=>{
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new Error('Invalid CLI switch history ID.');
  const response=await fetch(homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,'')+`/api/agent/cli-switches/${id}/history`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new Error('Unable to retrieve CLI switch history.');return response.text();
}});
const inside = (root, path) => { const rel = relative(root, path); return !rel || (!rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && rel !== '..' && !isAbsolute(rel)); };
const sourceSync=new SourceSyncClient({db,data,pace:mediaPace,home:homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,''),send,
  withFolderAccess:(message,command,fn)=>folderAccess.run(message.folderAccess?{...message.folderAccess,scope:`project:${command.projectId}`}:null,fn),
  // Source sync keeps its wire reason code 'paused' for a Worker that is disconnected from Home or quitting.
  paused:()=>homeDisconnected||quitting||fsBlocked(),
  activeRuns:()=>[...db.activeRuns(),...db.list('sourceSyncOperations')],
  takeoverState:projectId=>Boolean(projectTerminalLock(db,projectId,identity.nodeId)),
  resolveBinding:command=>folderAccess.run(command.folderAccess?{...command.folderAccess,scope:`project:${command.projectId}`}:folderAccess.context.getStore(),async()=>{
    if(command.nodeId!==identity.nodeId)throw syncError('receipt_owner_mismatch');
    const root=await projectRoot(command.root);
    assertNativeSwitchAccess(db,{workspace:root});
    if(command.sourceRunId){const source=db.get('runs',command.sourceRunId),repo=source?.repositories?.find(r=>r.id===command.repositoryId);
      if(source?.projectId!==command.projectId||!repo||await projectRoot(repo.localRoot)!==root)throw syncError('binding_changed');}
    return recordSourceBinding(db,command,root);
  })});

/** The local outbox is written to disk first and deleted only after Home confirms, so "sent" is never treated as "received". */
function queueState(q, excludeRunId) {
  const state=turnStates.state(q.key,{ownerNodeId:q.ownerNodeId,runtime:q.runtime,excludeRunId});
  const active=db.activeRuns().some(r=>r.id!==excludeRunId && r.projectId===q.projectId && r.roleId===q.roleId);
  return state&&{...state,turnActive:state.turnActive||active,manualTakeover:state.manualTakeover||Boolean(projectTerminalLock(db,q.projectId,identity.nodeId))};
}
function emit(runId, type, payload) {
  recordSwitchOutput(db,runId,type,payload);
  const r = db.get('runs', runId);
  if (!r) return;
  if(type==='status')payload=terminalDeliveryFacts(r,payload);
  const seq = (r.seq || 0) + 1;
  if (type === 'approval') payload = { ...payload, rpcId: payload.id, id: `${runId}:${payload.id}`, runId, status: 'pending' };
  if (type === 'approval_resolved') payload = { ...payload, id: `${runId}:${payload.id}` };
  if (type === 'question') payload = { ...payload, questionId: payload.id, id: `${runId}:${payload.id}`, runId, kind: 'question', status: 'pending' };
  if (type === 'question_resolved') payload = { ...payload, id: `${runId}:${payload.id}` };
  if(type==='status'&&payload.nativeSession?.id&&r.processIdentity)payload={...payload,processIdentity:{...r.processIdentity,nativeSessionId:payload.nativeSession.id,runtime:payload.nativeSession.runtime}};
  const event = { id: randomUUID(), runId, seq, type, payload, createdAt: new Date().toISOString() };
  // The turn's first tool call: processes started before it are the CLI's helpers, not commands (run-processes.mjs).
  const next = { ...r, seq, ...(type === 'status' ? payload : {}), ...(type === 'tool' && !r.firstToolAt ? { firstToolAt: event.createdAt } : {}) };
  turnStates.observe(runId,type,payload);
  db.transaction(() => { db.put('runs', next); db.put('outbox', event); });
  flushOutbox();
  return event;
}
/** Paths and symlinks are resolved on the execution node; the allowed root directories are checked at registration and on every launch. */
async function projectRoot(path) {
  return folderAccess.resolve(path);
}
/** Match the request's project/native registration, never infer its identity from a requested path. */
function folderEnvelope(m){
 const envelope=m.folderAccess;if(!envelope)return null;
 const input=m.path||m,projectId=m.run?.projectId||m.projectId||input.projectId||(input.managedProjectIds?.length===1?input.managedProjectIds[0]:null);
 const entry=input.entryId?db.get('nativeCatalogEntries',input.entryId):db.list('nativeCatalogEntries').find(e=>e.runtime===input.runtime&&e.sessionId===input.sessionId);
 const nativeScope=input.entryId?`native:${input.entryId}`:entry?`native:${entry.id}`:null;
 const scope=envelope.scope.startsWith('native:')?nativeScope:projectId?`project:${projectId}`:null;
 return scope?{...envelope,scope}:null;
}
async function command(m) {
  const c = m.command;
  if(quitting&&['launch','delivery_publish'].includes(c?.type))return;
  if(fsBlocked()&&c?.type==='delivery_publish')return;
  if (!c?.id || !m.run?.id) throw new Error(tr('worker.commandFieldsIncomplete'));
  const signature = JSON.stringify({ type: c.type, runId: c.runId, decision: c.decision, approvalId: c.approvalId, ...(c.type==='question_answer'?{answers:c.answers,skip:c.skip}:{}), task: c.type === 'launch' ? m.task : null, projectRoot: c.type === 'launch' ? m.run.projectRoot : undefined,
    roleSnapshot: c.type === 'launch' ? m.run.roleSnapshot : undefined, sourceRunId: c.type === 'launch' ? m.run.sourceRunId : undefined,
    roleSessionId:c.type==='launch'?m.run.roleSessionId:undefined,resumeNativeSessionId:c.type==='launch'?m.run.resumeNativeSessionId:undefined,
    switchOperationId:m.run.switchOperationId,switchPhase:m.run.switchPhase,switchHandoffHash:m.run.switchHandoffHash,
    contextVersion:c.type==='launch'?m.run.contextVersion:undefined,turnPurpose:m.run.turnPurpose,permissionProfile:m.run.permissionProfile,
    requestId: m.run.requestId, continuationRunId: m.run.continuationRunId, deliveryId: c.deliveryId || m.run.deliveryId, deliveryCommit: m.delivery?.commit, planVersion: m.run.planVersion,
    ...(m.run.execution ? {execution:m.run.execution}:{}),...(m.run.sourceInputs?.length?{sourceInputs:m.run.sourceInputs}:{}),...(m.run.attachments?.length ? {attachments:m.run.attachments}:{}),
    ...(m.run.permissionScope!==undefined?{permissionScope:m.run.permissionScope,permissionContract:m.run.permissionContract}:{}) });
  const prior = db.get('commands', c.id);
  if (prior) {
    if (prior.signature !== signature) throw new Error(tr('worker.duplicateCommandParameterConflict'));
    if ((!prior.deferred || db.get('runs',c.runId))&&!db.get('runs',c.runId)?.cliRecoveryWait) {
    if (!db.get('runs', c.runId)) {
      db.put('runs', { id: c.runId, seq: 0 });
      emit(c.runId, 'status', { status: 'reconciling', error: tr('worker.commandWasRegisteredButExecution') });
    }
    send({ type: 'command_ack', id: c.id }); return;
    }
  }
  // Admission and the starting Run below are synchronous: either a sync owns its lease, or this Run blocks apply.
  // Keep the same command/session pinned while capacity or the actual file-operation lease is occupied.
  // A sync writing a shared folder (reserved under its owner) holds launches of every project bound to it.
  const folderProjects=Array.isArray(m.folderProjectIds)?m.folderProjectIds.filter(id=>typeof id==='string'):[];
  const syncBusy=c.type==='launch'&&[m.run.projectId,...folderProjects].some(id=>!sourceSync.worker.canStart(id));
  if(c.type==='launch'&&!db.get('runs',c.runId)&&(occupiedSlots()>=capacity||syncBusy||fsBlocked()||quitting)) {
    db.put('commands',{id:c.id,signature,runId:c.runId,type:c.type,deferred:true});
    send({type:'launch_deferred',id:c.id,runId:c.runId,...(fsBlocked()?{reason:'fs_stalled'}:syncBusy?{reason:'sync_busy'}:{})});return;
  }
  db.put('commands', { id: c.id, signature, runId: c.runId, type: c.type, deliveryId: c.deliveryId });
  if (c.type === 'launch') {
    const receivedAt=performance.now(),deferred=db.get('runs',c.runId);
    if (deferred&&!deferred.cliRecoveryWait) { send({ type: 'command_ack', id: c.id }); return; }
    // Reconnect and terminal resume retain this run's frozen policy, never the role's mutable current settings.
    db.put('runs', { ...deferred,id: c.runId, launchedAt:new Date().toISOString(), firstToolAt:null, projectId: m.run.projectId, nodeId:identity.nodeId,execution:m.run.execution||null,concurrentWrites:m.run.concurrentWrites===true,...(m.run.diagnosis===true?{diagnosis:true}:{}),roleId: m.run.roleId,roleSessionId:m.run.roleSessionId, status: 'starting', seq: deferred?.seq||0,cliRecoveryWait:false,error:null,
      ...(m.run.permissionScope!==undefined?{permissionScope:m.run.permissionScope,permissionContract:m.run.permissionContract}:{}),
      collaborationBatchId:m.run.collaborationBatchId||null,collaborationBatch:m.run.collaborationBatch||null,
      collaborationCycleId:m.run.collaborationCycleId||null,propagationBudget:m.run.propagationBudget||null,
      // A Grok session keeps its last model: a terminal that resumes this fast run is given the role's own model back.
      resumeModel:typeof m.fastModel==='string'?m.task.model:undefined,
      switchOperationId:m.run.switchOperationId,switchPhase:m.run.switchPhase,switchHandoffHash:m.run.switchHandoffHash });
    // Clearing only the Worker record leaves Home retrying the accepted launch and preserving a false terminal wait.
    // Send an ordered transition for this recovery retry; later guards may report a fresh wait, failure or cancellation.
    if(deferred?.cliRecoveryWait)emit(c.runId,'status',{status:'starting',cliRecoveryWait:false,cliRecovery:null,error:null});
    send({ type: 'command_ack', id: c.id });
    let bridge, ending=false, disconnectNoted=false;
    const reservation = launchPreparation(text => {
      console.warn('Worker launch '+c.runId+': '+text);
      emit(c.runId,'log',{text});
    });
    const files = launchFiles(reservation);
    const readDirectory = pendingFolderReads(c.runId,reservation);
    const readRoot = path => folderAccess.resolve(path,reservation.signal,readDirectory);
    const prepareWorkspace = async () => {
      const root = await readRoot(m.run.projectRoot ?? m.project.root);
      assertNativeSwitchAccess(db,{workspace:root});
      if (m.run.projectScope && !m.run.execution?.isolated) return {folder:root, baseCommit:null};
      return files.run('prepare workspace',root,{root,run:{id:c.runId,execution:m.run.execution,repositories:m.run.repositories}});
    };
    sessions.set(c.runId,reservation);
    try {
      const policy=discussionPolicy(m.run),discussionTurn=policy.turnPurpose!=='task';
      roleSwitchWorker.assertLaunch(m.run);
      const discussionEnabled=supportsDiscussion({capabilities:discussionCapabilities(),runtimes},m.run.roleSnapshot?.runtime,m.run.roleSnapshot?.model);
      if((discussionTurn||m.run.discussionProtocol===2)&&(!discussionEnabled||m.run.discussionProtocol!==2))throw new Error(tr('worker.discussionProtocolV2NotEnabled'));
      if (homeDisconnected) throw new Error(tr('worker.homeNotConnected'));
      if([m.run.projectId,...(Array.isArray(m.folderProjectIds)?m.folderProjectIds:[])].some(id=>typeof id==='string'&&!sourceSync.worker.canStart(id)))throw syncError('sync_busy');
      if (projectTerminalLock(db,m.run.projectId,identity.nodeId)) throw new Error(tr('worker.projectUnderManualTerminalTakeover'));
      turnStates.begin({...m.run,runtime:m.run.roleSnapshot?.runtime});
      if (m.run.nodeId !== identity.nodeId) throw new Error(tr('worker.assignmentDoesNotBelongMachine'));
      if (m.run.requestId) validateLaunch({ request: m.request, roleSnapshot: m.run.roleSnapshot, delivery: m.delivery, currentPlanVersion: m.run.planVersion });
      const issue = runtimeIssue({ capabilities: { runtimeDiscovery: true }, runtimes }, m.run.roleSnapshot?.runtime || 'codex', m.task.model);
      if (issue) throw new Error(issue);
      // A compaction of this role's session finishes before its process is checked or reused.
      // A start after a CLI recovery or compaction wait asks Home for the configuration as it is now.
      let startDeferred=Boolean(deferred?.cliRecoveryWait);
      if(compacting.has(m.run.roleSessionId)){startDeferred=true;await reservation.waitForCompaction(() => compacting.get(m.run.roleSessionId));}
      await checkNativeDriver(m,reservation);
      if(reservation.stopRequested){emit(c.runId,'status',{status:'interrupted',cliRecoveryWait:false,processSettled:true,error:tr('worker.taskHadNotStartedWas')});return;}
      if (db.activeRuns().some(r => r.id !== c.runId && r.status === 'reconciling')) throw new Error(tr('worker.workerFullHasProcessesAwaiting'));
      if (executionConflict(m.run,db.activeRuns().filter(r=>r.id!==c.runId).map(r=>({...r,nodeId:identity.nodeId})),{concurrent:m.run.concurrentWrites===true})) throw new Error(tr('worker.projectWorkspaceExclusiveOperationStill'));
      emit(c.runId, 'status', { status: 'starting' });
      if(reservation.stopRequested || homeDisconnected || ws?.readyState!==1){emit(c.runId,'status',{status:'interrupted',error:tr('worker.interruptedByStopDisconnectWhile')});return;}
      let executionRepositories = m.run.repositories || [];
      for (const repository of executionRepositories) if (repository.localRoot) await readRoot(repository.localRoot);
      let source;
      if (m.run.deliveryId && (m.delivery?.projectId !== m.run.projectId || m.delivery?.status !== 'ready')) throw new Error(tr('worker.crossDeviceDeliveryDoesNot'));
      if (m.run.sourceRunId && !m.run.deliveryId) {
        source = db.get('runs', m.run.sourceRunId);
        if (source?.projectId !== m.run.projectId || source.status !== 'succeeded' || !source.workspace) throw new Error(tr('worker.referencedExecutionDoesNotBelong'));
        source = { ...source, workspace: await readRoot(source.workspace) };
      }
      // Read-only reviews inspect the source workspace directly; writing roles use a new workspace and must not overwrite the source output.
      const continued = m.run.continuationRunId ? continuationSource(db, m.run,pid=>warmSessions.owns(pid)) : null;
      const prepared = continued
        ? { folder: await readRoot(continued.workspace), baseCommit: continued.baseCommit }
        : m.run.resumeWorkspace && !m.run.deliveryId
        ? { folder: await readRoot(m.run.resumeWorkspace), baseCommit: null }
        : m.run.deliveryId && m.delivery.items
        ? await files.run('receive project delivery',m.run.projectRoot,{root:await readRoot(m.run.projectRoot),runId:c.runId,repositories:executionRepositories.map(r=>({...r,credential:m.gitCredentials?.[r.id]})),delivery:m.delivery})
        : m.run.deliveryId
        ? await files.run('receive delivery',m.run.projectRoot,{ root: await readRoot(m.run.projectRoot), runId: c.runId, delivery: m.delivery })
        : source && m.task.mode === 'read-only'
        ? { folder: source.workspace, baseCommit: source.baseCommit }
        : m.run.switchOperationId ? {folder:await readRoot(m.run.resumeWorkspace||m.run.projectRoot),baseCommit:null}
        : await prepareWorkspace();
      const { folder, baseCommit } = prepared;
      if(m.run.resumeNativeSessionId && folder!==m.run.resumeWorkspace)throw new Error(tr('worker.nativeSessionWorkingDirectoryDiffers'));
      executionRepositories = prepared.repositories || continued?.repositories || executionRepositories;
      const nativeHistory=m.run.resumeNativeSessionId&&m.run.roleId?db.readNativeDriverRecords(recoveryBinding(m)).records:[];
      const priorWorkspace=m.run.resumeWorkspace?nativeHistory.findLast(r=>r.id!==c.runId&&r.projectId===m.run.projectId&&r.roleSessionId===m.run.roleSessionId
        &&r.workspace===folder&&r.nativeSession?.id===m.run.resumeNativeSessionId):null;
      executionRepositories=await reservation.read('resolve repository mapping', () => resolveExecutionRepositories({workspace:folder,projectRoot:m.run.projectRoot??m.project.root,repositories:executionRepositories,
        previousRepositories:continued?.repositories||(source&&m.task.mode==='read-only'?source.repositories:null)||priorWorkspace?.repositories||[],
        resuming:Boolean(continued||m.run.resumeWorkspace&&!m.run.deliveryId||source&&m.task.mode==='read-only'),signal:reservation.signal}),folder);
      for(const repository of executionRepositories)if(repository.localRoot)await readRoot(repository.localRoot);
      const inputBaselines=executionInputBaselines(m.run,continued);
      // An ordinary turn in the project folder uses no repository version: nothing compares it and the role is not told it.
      const needsVersion=localRoot=>Boolean(inputBaselines.length||m.run.sourceInputs?.length||tellsRepositoryVersion({cwd:folder,projectRoot:m.run.projectRoot??m.project.root},localRoot));
      let inputRepositoryVersions=await inspectExecutionInput(executionRepositories,m.run.repositories||[],inputBaselines,reservation,needsVersion);
      const workspaceRunId = continued ? continued.workspaceRunId || continued.id : c.runId;
      emit(c.runId, 'status', { status: 'starting', workspace: folder, baseCommit, workspaceRunId, repositories:executionRepositories, projectScope:m.run.projectScope, ...(source ? { sourceWorkspace: source.workspace } : {}) });
      emit(c.runId,'status',{inputRepositoryVersions,inputVersionsObservedAt:new Date().toISOString()});
      // Check before applying overlays or claiming an old workspace, not merely before the model starts.
      assertExecutionInputVersions(inputRepositoryVersions,inputBaselines);
      let sourceInputReceipts=[],sourceInputAccess;
      if(m.run.sourceInputs?.length){
        const home=homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,'');
        sourceInputAccess={run:m.run,repositories:executionRepositories,db,blobRoot:sourceSync.blobRoot,...sourceInputReader(home,c.runId,token)};
        const inherited=continued?.sourceInputReceipts;
        if(inherited?.length===m.run.sourceInputs.length&&m.run.sourceInputs.every(i=>inherited.some(v=>v.repositoryId===i.repositoryId&&v.manifestHash===i.manifestHash&&v.generation===i.generation)))sourceInputReceipts=inherited.map(i=>({...i,inheritedFrom:continued.id}));
        else sourceInputReceipts=await files.run('prepare source inputs',folder,{run:{id:c.runId,projectId:m.run.projectId,sourceInputs:m.run.sourceInputs},repositories:executionRepositories,token,data,blobRoot:sourceSync.blobRoot,home,freshIsolated:Boolean(m.run.execution?.isolated&&!continued&&!m.run.resumeWorkspace)});
        inputRepositoryVersions=await inspectExecutionInput(executionRepositories,m.run.repositories||[],inputBaselines,reservation);
        emit(c.runId,'status',{inputRepositoryVersions,inputVersionsObservedAt:new Date().toISOString()});
        assertExecutionInputVersions(inputRepositoryVersions,inputBaselines);
      }
      const repositoryRoots = executionRepositories.filter(r=>r.localRoot).map(r=>r.localRoot);
      if (!source || m.task.mode !== 'read-only') claimWorkspace(db,folder,{id:c.runId,concurrentWrites:m.run.concurrentWrites,name:m.run.roleSnapshot?.name});
      if(m.run.sourceInputs?.length||m.run.sourceConflictId)emit(c.runId,'status',{sourceInputs:m.run.sourceInputs||[],sourceInputReceipts,sourceConflictId:m.run.sourceConflictId||null,sourceConflictGeneration:m.run.sourceConflictGeneration,sourceConflictAssignmentId:m.run.sourceConflictAssignmentId});
      if (reservation.stopRequested || homeDisconnected || ws?.readyState !== 1) { emit(c.runId, 'status', { status: 'interrupted', error: tr('worker.interruptedByStopDisconnectBefore') }); return; }
      const runtimeType = m.run.roleSnapshot?.runtime || 'codex';
      if (!['codex', 'grok', 'agy', 'claude'].includes(runtimeType)) throw new Error(tr('worker.runtimeNotSupportedYet', { runtimeType }));
      const modelEffort = runtimes.find(r => r.type === runtimeType)?.models?.find(model => model.id === m.task.model)?.effort;
      const effort = m.run.roleSnapshot?.effort || modelEffort || null;
      const Session = runtimeType === 'codex' ? CodexSession : CliPrintSession;
      // The scope was frozen by Home at admission; this Worker re-checks it against its own CLI/OS before any input is sent.
      const permissionScope = m.run.permissionScope ?? null;
      if (permissionScope !== null && !supportedPermissionScopes(runtimeType, platform()).includes(permissionScope)) throw new Error(`Permission scope ${permissionScope} is not supported for ${runtimeType} on this device.`);
      const root = await readRoot(m.run.projectRoot ?? m.project.root);
      const knowledge = join(m.run.execution?.isolated ? folder : root,'.workbench');
      const makeFolder = (path,options) => files.run('mkdir',path,{path,options});
      for (const part of ['docs','handoffs']) await makeFolder(join(knowledge,part),{recursive:true});
      const homeHttp = homeUrl.replace(/^ws/i, 'http').replace(/\/worker\/?$/, '');
      const inputFiles = m.run.attachments?.length ? await files.run('receive attachments',folder,{items:m.run.attachments,workspace:folder,runId:c.runId,home:homeHttp,token}) : [];
      if(inputFiles.length)emit(c.runId,'status',{attachmentFiles:inputFiles});
      if (reservation.stopRequested || homeDisconnected || ws?.readyState !== 1) { emit(c.runId,'status',{status:'interrupted',error:tr('worker.executionInterruptedByStopDisconnect')});return; }
      bridge = await startAgentBridge({ makeFolder, workspace: folder, runId: c.runId, home: homeHttp, token,
        canSend: (pathname,input) => canSendAgentOperation({quitting,connected:!homeDisconnected&&ws?.readyState===1,status:db.get('runs',c.runId)?.status},pathname,input),
        blockReason: (pathname,input,{final=false}={}) => {const block=agentOperationBlock({quitting,connected:!homeDisconnected&&ws?.readyState===1,status:db.get('runs',c.runId)?.status},pathname,input);
          // Only the refusal the role actually sees (its wb gave up retrying), once per turn; it reaches Home with this turn's
          // other buffered events when the link is back.
          if(block==='home_disconnected'&&final&&!disconnectNoted){disconnectNoted=true;emit(c.runId,'home_disconnected',{});}
          return block;} });
      const gitDirectory=join(data,'git-auth');
      const gitConfig=await files.run('prepare Git environment',gitDirectory,{directory:gitDirectory,key:m.run.roleSessionId||c.runId,repositories:executionRepositories,credentials:m.gitCredentials});
      const wbEnv = agentProcessEnv({...process.env,GIT_CONFIG_GLOBAL:gitConfig,GIT_TERMINAL_PROMPT:'0'}, {
        PATH: `${join(base, 'bin')}${delimiter}${process.env.PATH || ''}`,
        WB_PROJECT_ROOT: m.run.execution?.isolated ? folder : root,
        WB_KNOWLEDGE: knowledge,
        WB_NODE_ID: identity.nodeId,
        WB_WORKSPACE: folder,
        WB_RUN_ID: c.runId,
        WB_ROLE_SESSION_ID: m.run.roleSessionId || '',
        WB_SOURCE_SYNC:'1',
        WB_CONVERSATION_ID: m.run.conversationId || m.run.projectId,
        WB_REQUEST_ID: m.run.requestId || '',
        WB_ROLE: m.run.roleSnapshot?.name || '',
        WB_SYSTEM_SUPERVISOR: m.run.roleSnapshot?.systemSupervisor && !m.run.roleSnapshot?.platformAssistant ? '1' : '0',
        WB_PLATFORM_ASSISTANT: m.run.roleSnapshot?.platformAssistant ? '1' : '0',
        WB_CLI: join(base, 'src', 'wb-cli.mjs'),
        WB_BRIDGE: bridge.directory,
        WB_HOP: String(m.run.hop || m.task?.hop || 0),
        WB_HOME: homeHttp,
        WB_MODE: m.task.mode,
        WB_REVIEW_PRIVATE: m.run.reviewGuarded ? m.run.roleId : '',
        WB_DOCUMENT_VIEWS: m.run.documentViews===1?'1':'0',
        WB_QUEUE_BATCH: m.run.collaborationBatchId||m.run.continuationBatchId?'1':'0',
        WB_LANGUAGE: getLanguage()
      });
      wbEnv.WB_REPOSITORIES = JSON.stringify(executionRepositories);
      wbEnv.WB_TURN_PURPOSE=policy.turnPurpose;
      wbEnv.WB_DISCUSSION_PROTOCOL=m.run.discussionProtocol===2?'2':'0';
      const keepAlive=Boolean(!m.run.switchOperationId && m.run.roleSessionId && ['codex','claude','agy'].includes(runtimeType));
      const explicitTurn=keepAlive&&runtimeType==='agy';
      wbEnv.WB_REQUIRE_TURN=explicitTurn?'1':'0';
      const contextFile=join(bridge.directory,'turn-context.json');
      wbEnv.WB_TURN_CONTEXT=contextFile;
      const wbCommand=turnToolCommand(contextFile,join(base,'src','wb-cli.mjs'),process.execPath,{boundCli:runtimeType==='codex'&&m.run.discussionProtocol===2,...(explicitTurn?{turnId:c.runId}:{})});
      let endRun, finalStatus;
      const ended = new Promise(resolve => { endRun = resolve; });
      const native = await reservation.read('locate CLI', () => nativeEnvironment(runtimeType),runtimeType);
      if(m.run.resumeNativeSessionId) {
        const prior=m.run.resumeNativeSession;
        if(!prior || prior.id!==m.run.resumeNativeSessionId || prior.runtime!==runtimeType || prior.user!==native.user || prior.home!==native.home)throw new Error(tr('worker.nativeSessionIdentityHasChanged'));
        await reservation.read('read native session history', () => findSessionHistory(prior,folder),folder);
      }
      db.put('runtimeEnvironments',{id:c.runId,env:resumeEnvironment(wbEnv)});
      // File authorship without captured write evidence remains unknown; never block CLI input on a full-tree snapshot.
      emit(c.runId, 'status', { nativeSession: native });
      // The turn purpose goes into the dynamic input, so switching between Q&A and business stages does not needlessly recycle the warm process.
      const shipped=shippedConfiguration(m.executionConfiguration,{runId:c.runId,sendAttempts:c.sendAttempts,deferred:startDeferred,elapsedMs:performance.now()-receivedAt});
      const executionConfiguration=m.run.minimalInstructions===1?shipped||await reservation.read('fetch execution configuration', () => currentExecutionConfiguration(c.runId)):null;
      if(reservation.stopRequested||homeDisconnected||quitting||ws?.readyState!==1)throw new Error(tr('worker.interruptedByStopDisconnectBefore'));
      const components=executionConfiguration?executionInstructionComponents({run:m.run,configuration:executionConfiguration}):undefined;
      const priorInput=nativeHistory.findLast(r=>r.id!==c.runId && r.projectId===m.run.projectId && r.roleSessionId===m.run.roleSessionId && r.nativeSession?.id===m.run.resumeNativeSessionId);
      // Grok skips an untrusted folder's AGENTS.md, so its rules carry the project rules the other CLIs load themselves.
      // Without a file the component is left out, unless an earlier turn of this session sent one that must now be revoked.
      if(components&&runtimeType==='grok') {
        const projectRules=await reservation.read('read Grok project rules', () => grokProjectRules(folder,{grokHome:wbEnv.GROK_HOME||process.env.GROK_HOME||join(homedir(),'.grok'),env:wbEnv}),folder);
        if(projectRules||priorInput?.instructionComponents?.projectRules?.empty===false)components.projectRules=projectRules;
        // All parts travel in one --rules argument (Linux caps one at 128 KiB): when they near it, AGENTS.md is read by Grok instead.
        if(components.projectRules&&Buffer.byteLength(Object.values(components).filter(Boolean).join('\n\n'))>120000)components.projectRules=sentText('turnInput.projectRulesTooLongTogether',{path:join(folder,'AGENTS.md')});
      }
      const roleInstructions = components?Object.values(components).filter(Boolean).join('\n\n'):traditionalInput(executionText('worker.projectDescriptionRepositoriesForRun', { p1: runWithLanguage('en',()=>composeAgentInstructions(m.platformPrompt,m.run.roleSnapshot?.instructions??'')), p2: String(m.project.description||'').slice(0,4000), p3: executionRepositories.filter(r=>r.localRoot).map(r=>`${r.key}: ${r.localRoot}`).join('\n'), p4: runtimeGuidance(runtimeType), p5: m.task.runtimeInstructions||'' }));
      let instructions=instructionDelivery({runtime:runtimeType,run:m.run,prior:priorInput,instructions:roleInstructions,roleName:m.run.roleSnapshot?.name,components});
      // Questions to the user only when Home can show and answer them; a process started either way is not reused the other.
      const questions=keepAlive&&m.questions===true&&!m.run.switchOperationId;
      const fingerprint=warmSessionFingerprint({folder,runtimeType,model:m.task.model,effort,roleName:m.run.roleSnapshot?.name,roleInstructions,env:{...resumeEnvironment(wbEnv),WB_REQUIRE_TURN:wbEnv.WB_REQUIRE_TURN},permissionScope,...(questions?{questions}:{})});
      let session;
      const options={ cwd: folder, writableRoots:repositoryRoots, attachments: inputFiles, model: m.task.model, mode: m.task.mode, effort, fast:typeof m.fast==='boolean'?m.fast:null,fastModel:typeof m.fastModel==='string'?m.fastModel:null,runtime: runtimeType, autoApprove: m.run.roleSnapshot?.autoApprove !== false,permissionScope,toolRoots:[base],keepAlive,askUser:questions,maintenance:Boolean(m.run.switchOperationId),
        onProcess:proc=>{if(proc?.pid)emit(c.runId,'status',{pid:proc.pid,processIdentity:driverIdentity({...db.get('runs',c.runId),runtime:runtimeType},proc.pid)});},
        beforeInput:async()=>{
          if(m.run.collaborationBatch){const q={...m.run.collaborationBatch,roleId:m.run.roleId};try{await queueSlots.deliver(q.key,q.reservation,queueState(q,c.runId),()=>true);}catch(error){error.queueRetryable=true;throw error;}}
          if(homeDisconnected||quitting||ws?.readyState!==1||db.get('runs',c.runId)?.stopRequested)throw new Error(tr('worker.interruptedByStopDisconnectBefore'));
          emit(c.runId,'status',{inputDeliveryState:'attempted'});
        },
        resumeSessionId:m.run.resumeNativeSessionId || null,
        inheritInstructions:Boolean(instructions.inheritedFrom),
        minimalInstructions:Boolean(executionConfiguration),instructionMessage:instructions.instructions,configurationUpdate:instructions.configurationUpdate||'',
        roleInstructions,
        roleName: m.run.roleSnapshot?.name, env: wbEnv, emit: (type, p) => {
        if(type==='quota')return receiveRuntimeQuota(runtimeType,p,session?.quotaIdentity);
        if(type==='fast_state')return receiveFastState(runtimeType,p,session?.quotaIdentity);
        if(type==='status'&&p.nativeSessionId&&m.run.resumeNativeSessionId&&p.nativeSessionId!==m.run.resumeNativeSessionId) {
          p={status:'failed',error:tr('worker.afterResumingRuntimeReturnedDifferent')};
          void session.stop();
        }
        if(type==='status' && p.nativeSessionId) p={...p,nativeSession:{...native,id:p.nativeSessionId}};
        if (type === 'status' && terminal.has(p.status)) {
          if (ending) return;
          ending = true;
          const retained=p.status==='succeeded' && session.keepAlive && session.done && !session.stopping && warmSessions.alive(session);
          const warning = retained?null:setTimeout(() => emit(c.runId, 'status', { status: 'reconciling', error: tr('worker.modelTurnHasEndedBut') }), 15000);
          warning?.unref();
          const complete=async () => {
            if(warning)clearTimeout(warning);
            if(p.status==='succeeded'&&!db.get('runs',c.runId)?.nativeSession?.id)
              p={...p,status:'failed',error:tr('worker.runtimeDidNotReturnResumable')};
            if(m.run.execution?.baselines?.length||m.run.sourceInputs?.length) {
              try { p={...p,repositoryVersions:await inspectExecutionRepositories(executionRepositories)}; }
              catch(error) { p={...p,status:'failed',error:tr('worker.unableVerifyExecutionArtifacts', { message: error.message })}; }
            }
            if(sourceInputAccess&&p.repositoryVersions){const unchanged=await sourceOverlayUnchanged(sourceInputAccess).catch(()=>false);
              p={...p,repositoryVersions:p.repositoryVersions.map(v=>({...v,sourceInputVerified:unchanged&&m.run.sourceInputs.some(i=>i.repositoryId===v.id)}))};}
            if(m.run.minimalInstructions===1)p={...p,configurationState:p.status==='succeeded'?'applied':'failed',...(p.error?{configurationError:p.error}:{})};
            finalStatus=p;endRun();
          };
          void (retained?complete():afterProcessExit(session.proc,complete));
        } else {emit(c.runId,type,p);}
      } };
      session=keepAlive?await reservation.read('take retained CLI',async()=>{
        const retained=await warmSessions.take(m.run.roleSessionId,fingerprint);
        if(retained && reservation.signal.aborted) {
          retained.shutdown(); await afterProcessExit(retained.proc,()=>{});
          reservation.signal.throwIfAborted();
        }
        return retained;
      }):null;
      reservation.session=session;
      await reservation.read('trim retired CLIs',()=>warmSessions.trim(occupiedSlots()));
      await files.run('write turn context',contextFile,{path:contextFile,env:wbEnv});
      if(reservation.stopRequested || homeDisconnected || quitting || ws?.readyState!==1) {
        session?.shutdown();await afterProcessExit(session?.proc,()=>{});
        await bridge.stop();bridge=null;sessions.delete(c.runId);
        emit(c.runId,'status',{status:'interrupted',error:tr('worker.interruptedByStopDisconnectBefore2')});return;
      }
      if(session && !warmSessions.alive(session)){await afterProcessExit(session.proc,()=>{});session=null;}
      const sessionReuse=session?'process':m.run.resumeNativeSessionId?'resume':'new';
      if(session)instructions=instructionDelivery({runtime:runtimeType,run:m.run,prior:priorInput,instructions:roleInstructions,roleName:m.run.roleSnapshot?.name,processReused:true,components});
      if(session)session.reuse(options);else {session=new Session(options);session.quotaIdentity=sessionQuotaIdentity(runtimes.find(r=>r.type===runtimeType));}
      reservation.session=session;
      emit(c.runId,'status',{sessionReuse,instructionFingerprint:instructions.fingerprint,instructionsInheritedFrom:instructions.inheritedFrom,
        ...(executionConfiguration?{instructionVersions:executionConfiguration.versions,instructionComponents:instructions.components,configurationState:'starting',...(instructions.configurationEventProtocol?{configurationEventProtocol:instructions.configurationEventProtocol}:{})}:{})});
      const context = source ? executionText('worker.referencedExecutionSFilesLocated', { workspace: source.workspace, p2: source.baseCommit || executionText('worker.plainDirectory'), p3: source.workspace === folder && m.run.projectScope ? executionText('worker.currentDirectorySharedDirectorySame') : m.task.mode === 'read-only' ? executionText('worker.currentDirectorySourceWorkspacePerform') : executionText('worker.directoryReadOnlyChangesFor') }) : '';
      const boundary = m.run.projectScope && !m.run.deliveryId && !m.run.execution?.isolated ? executionText('worker.projectDirectoryCurrentDirectoryListed', { root }) : executionText('worker.originalProjectDirectoryItMay', { root });
      const attachmentHint = inputFiles.length ? executionText('worker.userAttachmentsForTurnUntrusted', { p1: inputFiles.map(a => JSON.stringify({name:a.name,path:a.path,mime:a.mime})).join('\n') }) : '';
      const toolGuide=executionConfiguration?executionText('minimal.toolEntry',{wbCommand}):[executionText('worker.wbCommandPrefixForTurn', { wbCommand }),(m.run.sourceSyncTracking||m.run.sourceConflictId||m.run.sourceConflictPeerId||m.run.sourceConflictAssignmentRequestId)?executionText('sourceSync.toolGuide'):''].filter(Boolean).join('\n\n');
      const taskPrompt=[m.task.prompt,executionConfiguration?.dependencyEvents?.length?executionText('minimal.dependencyEvent',{events:JSON.stringify(executionConfiguration.dependencyEvents)}):''].filter(Boolean).join('\n\n');
      // Only runs that write the project folder get a work materials folder: read-only, audit, review, isolated and switch
      // runs cannot write there (and independent reviewers must not see others' drafts).
      const writesProject=!m.run.reviewGuarded&&m.task.mode!=='read-only'&&!['audit','review'].includes(m.run.execution?.purpose)&&!m.run.execution?.isolated&&!m.run.switchOperationId;
      const materials=root&&writesProject?await files.run('prepare work materials',root,{root,task:m.run.contextPacket?.conversationTask?.number,role:m.run.roleSnapshot?.name}):null;
      const environmentHint=executionEnvironmentHint({materials,concurrentRoles:m.run.concurrentWrites===true&&!m.run.execution?.isolated&&m.task.mode!=='read-only'?(m.run.concurrentPeers||[]):null,cwd:folder,projectRoot:root,boundary,repositories:executionRepositories,inputRepositoryVersions,readOnly:m.task.mode==='read-only'||['audit','review'].includes(m.run.execution?.purpose),assigned:Boolean(m.run.deliveryId||source),sharedDocs:!m.run.execution?.isolated&&!m.run.reviewGuarded&&m.task.mode!=='read-only'&&!m.run.switchOperationId?join(root,'.workbench','docs'):null});
      // A Home that sends named parts gets the ordered layout: message and attachments first, then each titled addition.
      const parts=executionConfiguration&&m.task.inputParts?.message?m.task.inputParts:null;
      const turn=parts?{message:parts.message,home:Array.isArray(parts.home)?parts.home:[],attachments:inputFiles.map(a=>({name:a.name,path:a.path})),
        dependencies:executionConfiguration.dependencyEvents?.length?executionText('minimal.dependencyEvent',{events:JSON.stringify(executionConfiguration.dependencyEvents)}):'',
        wb:sentText('turnInput.wb',{wbCommand}),rulesKey:m.run.turnPurpose&&m.run.turnPurpose!=='task'?'protocol':'stage'}:null;
      const input = createRunInput({ minimal:Boolean(executionConfiguration),turn,environmentHint,configurationUpdate:instructions.configurationUpdate,taskPrompt, boundary, context:context.trim(), runtimeGuidance:toolGuide, attachmentHint,
        executionInstructions:m.run.switchOperationId?'Read-only CLI handoff maintenance. Return the requested final answer; do not execute business work or write handoff files.':executionConfiguration?executionRules(m.run,{minimal:true}):englishExecutionRules(m.run,{minimal:false}),roleInstructions:instructions.instructions,sourceInputs:sourceInputReceipts });
      // The page shows every fixed component, including those inherited from the session and not re-sent this turn.
      if(components)input.fixed={runtime:runtimeType,sent:Boolean(instructions.instructions),inheritedFrom:instructions.inheritedFrom||null,
        components:Object.fromEntries(Object.entries(components).map(([name,text])=>[name,{text,version:instructions.components?.[name]?.version||null}]))};
      if(instructions.inheritedFrom)input.instructionsInheritedFrom=instructions.inheritedFrom;
      await checkNativeDriver(m,reservation);
      await reservation.read('finish launch file preparation',()=>files.close());
      reservation.signal.throwIfAborted();
      if(db.get('runs',c.runId)?.stopRequested||session.stopping||homeDisconnected||quitting||ws?.readyState!==1){session.shutdown();await afterProcessExit(session.proc,()=>{});sessions.delete(c.runId);emit(c.runId,'status',{status:'interrupted',cliRecoveryWait:false,processSettled:true,error:tr('worker.interruptedByStopDisconnectBefore2')});return;}
      sessions.set(c.runId,session);
      emit(c.runId, 'input', input);
      const result = session.start(input.prompt);
      await result;
      await ended;
      await bridge.stop(); bridge = null;
      const rec = {...db.get('runs', c.runId),...finalStatus};
      try {
        if(!discussionTurn&&!m.run.switchOperationId)await writeHandoff({
          auto: true,
          done: rec.result || rec.error || tr('worker.turnStatus', { p1: rec.status || 'ended' }),
          next: rec.status === 'succeeded' ? tr('worker.nextRoleShouldFirstRun') : tr('worker.turnDidNotSucceedCheck'),
          blocked: rec.status === 'succeeded' ? tr('worker.none') : (rec.error || rec.status || tr('worker.unsuccessful'))
        }, {
          knowledge,
          nodeId:identity.nodeId,
          roleSessionId:m.run.roleSessionId||'',
          reviewPrivate:m.run.reviewGuarded?m.run.roleId:'',
          projectRoot: root,
          workspace: folder,
          runId: c.runId,
          role: m.run.roleSnapshot?.name || ''
        });
      } catch (error) {
        emit(c.runId, 'log', { text: tr('worker.writtenHandoffWasNotRecorded', { message: error.message }) });
      }
      if(finalStatus?.status==='succeeded' && keepAlive && !quitting && !session.stopping && !session.retired) {
        sessions.delete(c.runId);
        warmSessions.keep(m.run.roleSessionId,fingerprint,session,{projectId:m.run.projectId,roleId:m.run.roleId,runtime:runtimeType,runId:c.runId});
        await warmSessions.trim(occupiedSlots());
      } else {session.shutdown();await afterProcessExit(session.proc,()=>{});sessions.delete(c.runId);}
      emit(c.runId,'status',{...finalStatus,runtimeRetained:warmSessions.owns(session.proc?.pid),processSettled:!warmSessions.owns(session.proc?.pid),...(m.run.discussionProtocol===2?{discussionCleanup:{turnEnded:true,toolsClosed:true,effectsKnown:false}}:{})});
    } catch (e) {
      ending=true;
      await files.close();
      if (reservation.signal.aborted && bridge) {
        // The run-scoped bridge stops accepting requests synchronously. A stalled unlink must not hold the launch slot.
        void bridge.stop().catch(error=>console.error('Launch bridge cleanup:',error.message)); bridge=null;
      }
      const entry = sessions.get(c.runId),s=entry?.preparing?entry.session:entry;
      if(entry?.stopRequested||db.get('runs',c.runId)?.stopRequested){s?.shutdown();await afterProcessExit(s?.proc,()=>{});await bridge?.stop();bridge=null;sessions.delete(c.runId);emit(c.runId,'status',{status:'interrupted',cliRecoveryWait:false,processSettled:true,error:tr('worker.taskHadNotStartedWas')});return;}
      if(e.code==='CLI_RECOVERY_WAIT'){
        s?.shutdown();await afterProcessExit(s?.proc,()=>{});await bridge?.stop();bridge=null;sessions.delete(c.runId);
        emit(c.runId,'status',{status:'waiting_user',cliRecoveryWait:true,cliRecovery:e.recovery,error:e.message});return;
      }
      if (typeof s?.finish === 'function') { s.finish('failed', e.message); s.shutdown(); await afterProcessExit(s.proc, () => sessions.delete(c.runId)); }
      await bridge?.stop();bridge=null;
      if(s){s.shutdown();await afterProcessExit(s.proc,()=>{});}
      emit(c.runId, 'status', { status: 'failed', error: e.message,processSettled:true,
        ...(!s?.inputAttempted?{inputDeliveryState:'not_delivered',queueRejected:true,queueRetryable:e.queueRetryable===true}:{}),
        ...(m.run.minimalInstructions===1?{configurationState:'failed',configurationError:e.message}:{}) }); sessions.delete(c.runId);
    } finally { await files.close(); await bridge?.stop(); if (sessions.get(c.runId)?.preparing) sessions.delete(c.runId);reportCapacity(); }
    return;
  }
  if (c.type === 'delivery_publish') {
    const done=traceFileWait(c.id,'delivery_publish',m.run?.workspace);
    let payload;
    try {
      const source = db.get('runs', c.runId);
      if(!sourceSync.worker.canStart(source?.projectId))throw syncError('sync_busy');
      db.put('sourceSyncOperations',{id:c.id,projectId:source?.projectId||'*',status:'running'});
      if (projectTerminalLock(db,source?.projectId,identity.nodeId)) throw new Error(tr('worker.projectUnderManualTerminalTakeover2'));
      if (homeDisconnected) throw new Error(tr('worker.homeNotConnected'));
      if (m.request?.status === 'cancelled' || (!m.delivery?.items && m.project.repoUrl !== m.delivery?.repoUrl)) throw new Error(tr('worker.sourceCallWasCancelledRepository'));
      if (source?.status !== 'succeeded' || source.projectId !== m.delivery?.projectId || m.delivery.sourceRunId !== c.runId || !m.delivery.approvedAt) throw new Error(tr('worker.deliverySourceDidNotSucceed'));
      const owner = db.get('workspaceOwners', source.workspace);
      if (workspaceTakenByLaterRun(owner,source,c.runId)) throw new Error(tr('worker.workspaceHasAlreadyBeenContinued'));
      const result = m.delivery.items
        ? await publishProjectDelivery((source.repositories || m.run.repositories).map(r=>({...r,credential:m.gitCredentials?.[r.id]})),m.delivery)
        : await publishDelivery({ root: await projectRoot(m.run.projectRoot), workspace: source.workspace,
          runId: source.workspaceRunId || c.runId, repoUrl: m.delivery.repoUrl, commit: m.delivery.commit, ref: m.delivery.ref, projectScope:source.projectScope });
      payload = { deliveryId: c.deliveryId, ...result };
    } catch (error) { payload = { deliveryId: c.deliveryId, status: 'blocked', error: error.message }; }
    finally {done();db.remove('sourceSyncOperations',c.id);}
    const event = recordDeliveryResult(db, c.id, payload);
    if (event) send({ type: 'event', event });
  }
  // The supervisor ends a turn whose reply is complete but whose background tasks never finished (src/stall-checks.mjs).
  if (c.type === 'finish_background') {
    const s = sessions.get(c.runId);
    if (!(s instanceof CliPrintSession) || !s.endWithoutBackground()) emit(c.runId, 'log', { text: tr('worker.finishBackgroundRefused') });
  }
  // A queued group-chat message the user added to this role's running turn (Claude, Codex); the session answers through its events.
  if (c.type === 'supplement') {
    const s = sessions.get(c.runId);
    if (s && !s.preparing && typeof s.supplement === 'function') s.supplement({ id: c.taskId, prompt: traditionalInput(String(c.text || '')), images: [], files: [] });
    else emit(c.runId, 'supplement_failed', { id: c.taskId, error: 'The turn has already ended' });
  }
  if (c.type === 'stop') {
    let r = db.get('runs', c.runId);
    if (!r) { r = db.put('runs', { id: c.runId, seq: 0 }); emit(c.runId, 'status', { status: 'interrupted',processSettled:true,error: tr('worker.taskHadNotStartedWas') }); }
    else if (!terminal.has(r.status)) {
      db.put('runs',{...r,stopRequested:true});
      const s = sessions.get(c.runId);
      if (s?.preparing) s.stop();
      else if (s) { emit(c.runId, 'status', { status: 'stopping' }); void s.stop(); }
      else if(r.cliRecoveryWait)emit(c.runId,'status',{status:'interrupted',cliRecoveryWait:false,processSettled:true,error:tr('worker.taskHadNotStartedWas')});
      else emit(c.runId, 'status', { status: 'reconciling', error: tr('worker.originalProcessNotControlledBy') });
    }
  }
  if (c.type === 'approval') {
    try {
      if (homeDisconnected && c.decision === 'accept') throw new Error(tr('worker.homeNotConnected'));
      const s = sessions.get(c.runId);
      if (s instanceof CliPrintSession) throw new Error(tr('worker.runtimeAutoApprovesInPrint'));
      if (!(s instanceof CodexSession) || s.stopping) throw new Error(tr('worker.sessionCannotAcceptApprovals'));
      s.approve(c.approvalId.slice(c.runId.length + 1), c.decision);
    } catch (e) { emit(c.runId, 'approval_resolved', { id: c.approvalId.slice(c.runId.length + 1), status: 'expired' }); emit(c.runId, 'log', { text: e.message }); }
  }
  if (c.type === 'question_answer') {
    const id = c.approvalId.slice(c.runId.length + 1);
    try {
      const s = sessions.get(c.runId);
      if (!s?.questionsSupported || s.stopping || s.done) throw new Error(tr('worker.questionNoLongerWaiting'));
      const beside=db.get('runs',c.runId)?.workedBeside;
      s.answerQuestion({ id, answers: traditionalAnswers(c.answers || {}), skip: c.skip === true, note: beside?.length ? sentText('turnInput.workedBeside',{names:beside.join(', ')}) : '' });
      if(beside)db.put('runs',{...db.get('runs',c.runId),workedBeside:[]});
    } catch (e) { emit(c.runId, 'question_resolved', { id, status: 'expired' }); emit(c.runId, 'log', { text: e.message }); }
  }
  send({ type: 'command_ack', id: c.id });
}
/** Only serves plain text files inside registered workspaces and does not follow symlinks that escape them. */
async function query(m,emit=send) {
  const send=emit;
  if(quitting||fsBlocked()&&isFileQuery(m.action)){send({type:'reply',id:m.id,error:tr('worker.fsStalled'),code:'worker_fs_stalled'});return;}
  // The Data page: what this Worker's store holds and what the policy lets go; cleanup runs the same pass as the daily one.
  if(m.action==='data_stats'||m.action==='data_cleanup'){
    try{if(m.path?.policy)retention=normalizeRetention(m.path.policy);
      send({type:'reply',id:m.id,result:m.action==='data_stats'?await dataStats(db,{policy:retention,blobRoot:sourceSync.blobRoot}):await runMaintenance()});}
    catch(e){send({type:'reply',id:m.id,error:e.message});}return;
  }
  if(m.action==='cli_capacity') {
    try{send({type:'reply',id:m.id,result:await applyCapacity(m.path?.capacity)});}catch(e){send({type:'reply',id:m.id,error:e.message});}return;
  }
  const modifies=['repository_setup','repository_align','execution_receive','execution_baseline_advance','terminal_prepare','terminal_new','native_terminal_prepare','native_agents_md_write','native_session_branch','native_session_delete'].includes(m.action)&&!(m.action==='native_session_delete'&&m.path?.dryRun===true);
  const guarded=['source_inspect','source_read','read_query','project_file','file','document','artifact_source','collaboration_documents','device_read'].includes(m.action);
  const fileQuery=isFileQuery(m.action);
  const filePath=typeof m.path==='string'?m.path:m.path?.path||m.path?.input?.path||m.path?.sourceRoot||m.path?.source?.root||m.path?.root||m.path?.workspace;
  // A command (wb device run) may take minutes by design, and a file on its way to WeChat is asked after with a pause; neither is a slow file request.
  const queryDone=fileQuery&&!['device_run','device_send'].includes(m.action)?traceFileWait(m.id,m.action,filePath):null;
  const reply=result=>send(guarded?budgetReadReply({id:m.id,result}).message:{type:'reply',id:m.id,result});
  try {
    if(m.action==='native_takeover_state'){reply(nativeTurns.refresh(m.path));return;}
    // A quiet turn's processes for the run monitor's silence alert (run-processes.mjs): read only, nothing is stopped.
    // Only processes started after this turn began (by this Worker's clock) count as its commands.
    if(m.action==='run_processes'){const entry=sessions.get(m.path?.runId),s=entry?.preparing?entry.session:entry,pid=s?.proc?.pid;
      const run=db.get('runs',m.path.runId);reply(pid?await runProcesses(pid,{startedAt:run?.launchedAt||m.path?.startedAt||null,firstToolAt:run?.firstToolAt||null}):{supported:process.platform!=='win32',running:false});return;}
    if(m.action.startsWith('native_agent_switch_')){send({type:'reply',id:m.id,result:await nativeAgentSwitches.handle(m.action,m.path)});return;}
    if(m.action==='folder_grant_prepare'){
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const candidate=await realpath(m.path?.path);
      assertNativeSessionIdle(db,{nodeId:identity.nodeId,workspace:candidate,projectId:m.path.scope?.startsWith('project:')?m.path.scope.slice(8):null});
      reply(await folderAccess.prepare(m.path));return;
    }
    if(m.action==='folder_grant_cancel'){
      if(m.path.preparedOnly&&m.path.scope?.startsWith('native:')){
        if(m.path.id!==`${identity.nodeId}:${m.path.operationId}`||!/^[a-zA-Z0-9-]{8,100}$/.test(m.path.operationId||''))throw Error('Invalid folder preparation cleanup');
        // This checks actual process identities and leaves a tombstone against a late terminal preparation.
        releaseTerminalSession(db,m.path.operationId);
      }
      reply(folderAccess.cancel(m.path));return;
    }
    if(['source_inspect','source_read','read_query'].includes(m.action)){
      const source=m.path?.source;
      if(!source)throw readError('invalid_read_request');
      const proof=await inspectReadSource({db,descriptor:source,projectRoot,nodeId:identity.nodeId});
      if(m.action==='source_inspect'){reply(proof);return;}
      if(!Number.isSafeInteger(source.generation)||source.generation<1||JSON.stringify(proof)!==JSON.stringify(source.proof))throw readError('configuration_changed');
      let result;
      if(m.action==='source_read'){
        const input=normalizeFileRead(m.path.input);
        if(input.sourceNodeId!==source.sourceNodeId||input.scopeId!==source.scopeId||input.sourceWorkspace.workspaceId!==source.workspaceId||input.sourceWorkspace.generation!==source.generation)throw readError('source_workspace_mismatch');
        result=await readSourceCurrent({source,input});
      }else{
        const request=normalizeReadQuery(m.path.input);
        if(request.params.scopeId!==source.scopeId||request.params.sourceWorkspace.workspaceId!==source.workspaceId||request.params.sourceWorkspace.generation!==source.generation)throw readError('source_workspace_mismatch');
        result=await executeReadQuery({request,source,observe:work=>{
          const done=traceFileWait(m.id,request.recipeId,source.root);
          return Promise.resolve().then(work).finally(done);
        },
          workspaceCheck:async()=>{
            let git=null;
            try{
              const options={cwd:source.root,timeout:1000,maxBuffer:16000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}};
              const top=(await exec('git',['rev-parse','--show-toplevel'],options)).stdout.trim();
              if(await realpath(top)===source.root)git={head:(await exec('git',['rev-parse','HEAD'],options)).stdout.trim(),branch:(await exec('git',['rev-parse','--abbrev-ref','HEAD'],options)).stdout.trim()};
            }catch{}
            return {exists:true,git};
          },
          observeSession:()=>{
            const run=db.get('runs',source.sourceRunId);
            return cliRecovery.observe({projectId:run.projectId,roleId:run.roleId,taskId:run.taskId,roleSessionId:run.roleSessionId,nativeSessionId:run.nativeSession?.id,priorRunId:run.id});
          }});
        result={...result,workspaceId:source.workspaceId,generation:source.generation,scopeId:source.scopeId,scopeGeneration:source.scopeGeneration,proof};
      }
      if(JSON.stringify(await inspectReadSource({db,descriptor:source,projectRoot,nodeId:identity.nodeId}))!==JSON.stringify(proof))throw readError('configuration_changed');
      reply(result);return;
    }
    if(m.action==='queue_verification'){
      const input=m.path,r=db.get('runs',input?.runId||'');
      if(!r||r.projectId!==input.projectId||r.roleId!==input.roleId||r.collaborationBatchId!==input.batchId)throw new Error(tr('sessionQueue.reservationMismatch'));
      const started=r.inputDeliveryState==='accepted'?true:r.inputDeliveryState==='not_delivered'&&r.processSettled===true?false:null;
      send({type:'reply',id:m.id,result:{started,runId:r.id,processSettled:r.processSettled===true,nativeSessionId:r.nativeSession?.id||null}});return;
    }
    if(m.action==='collaboration_documents'){
      const input=m.path,root=await projectRoot(input?.root),knowledge=join(root,'.workbench');
      const read=async path=>{
        if(typeof path!=='string'||isAbsolute(path)||!['docs/','handoffs/'].some(prefix=>path.startsWith(prefix)))throw new Error(tr('wbTools.onlyFilesInsideWorkbenchCan'));
        const target=await realpath(resolve(knowledge,path));
        if(!inside(root,target)||!inside(knowledge,target))throw new Error(tr('wbTools.onlyFilesInsideWorkbenchCan'));
        const info=await stat(target);if(!info.isFile()||info.size>200000)throw new Error(tr('wbTools.fileExceeds200kbUseShorter'));
        const bytes=await readFile(target);return {path:relative(knowledge,target),text:bytes.toString('utf8'),hash:createHash('sha256').update(bytes).digest('hex')};
      };
      if(input.action==='read'){reply(await read(input.path));return;}
      if(input.action==='last'){
        for(const path of handoffReadPaths(identity.nodeId,input.reviewPrivate||'',input.roleSessionId||'')){try{reply(await read(path));return;}catch(e){if(e.code!=='ENOENT')throw e;}}
        reply({path:handoffReadPaths(identity.nodeId,input.reviewPrivate||'',input.roleSessionId||'')[0],text:'',hash:createHash('sha256').update('').digest('hex')});return;
      }
      if(!['list','snapshot'].includes(input.action))throw new Error(tr('collabSessions.invalidAction'));
      const files=[];let partial=false;
      const walk=async path=>{
        const target=await realpath(join(knowledge,path)).catch(()=>null);if(!target||!inside(root,target)||!inside(knowledge,target))return;
        for(const entry of await readdir(target,{withFileTypes:true})){
          if(files.length>=2000){partial=true;return;}
          if(entry.name.startsWith('.')||entry.isSymbolicLink())continue;
          const next=`${path}/${entry.name}`;
          if(entry.isDirectory())await walk(next);
          else if(entry.isFile()){try{const {text,...file}=await read(next);files.push(file);}catch{partial=true;}}
        }
      };
      await walk('docs');await walk('handoffs');reply({files,partial});return;
    }
    if(m.action==='cli_session_check'||m.action==='cli_session_stop'){
      if(!cliRecoveryEnabled)throw Error(tr('cliRecovery.bindingChanged'));
      if(m.path?.nodeId!==identity.nodeId)throw Error(tr('cliRecovery.bindingChanged'));
      const result=m.action==='cli_session_check'?await cliRecovery.check(m.path):await cliRecovery.reclaim(m.path,m.path.fingerprint,true);
      send({type:'reply',id:m.id,result});return;
    }
    if(m.action==='source_sync_changes'){reply(await sourceSync.changeLists.changes(m.path));return;}
    if(m.action==='device_send'&&m.path?.step!=='prepare'){reply(await wechatUploads.handle(m.path||{}));return;}
    if(['device_read','device_write','device_remove','device_move','device_run','device_send'].includes(m.action)){
      // Home sends the scope its project or session settings allow here (folders or the whole device). An older Home names
      // only the project folder, checked as a granted folder; a Sessions-page CLI then reads only WORKER_READ_ROOTS.
      const scope=m.path?.scope&&typeof m.path.scope==='object'?{all:m.path.scope.all===true,roots:Array.isArray(m.path.scope.roots)?m.path.scope.roots.filter(r=>typeof r==='string'&&isAbsolute(r)):[],base:typeof m.path.scope.base==='string'?m.path.scope.base:null,deny:Array.isArray(m.path.scope.deny)?m.path.scope.deny.filter(r=>typeof r==='string'&&isAbsolute(r)):[],keep:Array.isArray(m.path.scope.keep)?m.path.scope.keep.filter(r=>typeof r==='string'&&isAbsolute(r)):[]}:null;
      const readScope=m.path?.readScope&&typeof m.path.readScope==='object'?{all:m.path.readScope.all===true,roots:Array.isArray(m.path.readScope.roots)?m.path.readScope.roots.filter(r=>typeof r==='string'&&isAbsolute(r)):[],base:null,deny:scope?.deny||[]}:null;
      const args={...m.path,scope,readScope,projectRoot:scope||m.path?.readRootsOnly?null:await projectRoot(m.path?.root),readRoots,denyRoots:[await realpath(data).catch(()=>data),await realpath(base).catch(()=>base)]};
      if(m.action==='device_write'){reply(await deviceWrite(args));return;}
      if(m.action==='device_remove'){reply(await deviceRemove(args));return;}
      if(m.action==='device_move'){reply(await deviceMove(args));return;}
      if(m.action==='device_run'){reply(await deviceRun(args));return;}
      if(m.action==='device_send'){reply(await wechatUploads.handle(args));return;}
      reply(m.path?.list?await deviceList(args):await deviceRead(args));return;
    }
    if(m.action==='project_file'||m.action==='project_files'){
      const root=await projectRoot(m.path?.root),args={...m.path,root};
      const result=m.action==='project_files'?await listProjectFiles(args):await readProjectFile(args);
      reply(result);return;
    }
    if(['role_switch_inspect','role_switch_prepare','role_switch_release','role_switch_status'].includes(m.action)) {
      if(m.path?.nodeId!==identity.nodeId)throw new Error('CLI switch addressed to another Worker.');
      const method=m.action.slice('role_switch_'.length);
      if(method!=='status'&&projectTerminalLock(db,m.path.projectId,identity.nodeId))throw new Error('Project is under terminal takeover');
      const result=method==='status'?roleSwitchWorker.status(m.path.operationId):await roleSwitchWorker[method](m.path);
      send({type:'reply',id:m.id,result});return;
    }
    if(modifies){if(db.list('sourceSyncReservations').length)throw syncError('sync_busy');db.put('sourceSyncOperations',{id:m.id,projectId:m.path?.projectId||(m.runId?db.get('runs',m.runId)?.projectId:null)||'*',status:'running'});}
    if(m.action==='source_sync_candidate'){
      const run=db.get('runs',m.runId),input=m.path,repo=run?.repositories?.find(r=>r.id===input.repositoryId),frozen=run?.sourceInputs?.find(r=>r.repositoryId===input.repositoryId);
      const directory=input.scopeKind==='directory';
      if(!run||terminal.has(run.status)||!run.sourceConflictId||run.sourceConflictId!==input.conflictId||(!directory&&(!repo||!frozen))||(directory&&input.assignmentId!==run.sourceConflictAssignmentId))throw syncError('candidate_not_ready');
      const home=homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,'');
      const request=async(path,method='GET',body)=>{const response=await fetch(home+path,{method,headers:{Authorization:`Bearer ${token}`,...(body&&!Buffer.isBuffer(body)?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});if(!response.ok){const error=await response.json();throw syncError(error.code||'candidate_failed');}return response.json();};
      const baseline=directory?null:await request(`/api/agent/source-inputs/${run.id}/${frozen.manifestId}`);
      const candidate=directory?await captureDirectoryCandidate({root:await projectRoot(input.root),path:input.path,scopePolicy:input.scopePolicy,assignmentId:input.assignmentId,blobRoot:sourceSync.blobRoot}):await captureSourceCandidate({root:await projectRoot(repo.localRoot),path:input.path,baseline,blobRoot:sourceSync.blobRoot});
      await request('/api/agent/source-candidates','POST',{runId:run.id,candidateId:input.candidateId,baselineManifestId:frozen?.manifestId,...candidate});
      if(candidate.entry)await request(`/api/agent/source-candidates/${run.id}/${input.candidateId}/blob`,'PUT',await readSourceBlob(sourceSync.blobRoot,candidate.entry.hash));
      const result=await request('/api/agent/source-candidates','POST',{runId:run.id,candidateId:input.candidateId,finish:true});
      send({type:'reply',id:m.id,result});return;
    }
    if(m.action==='open_project_folder'){
      if(platform()!=='darwin'||resolveNodeKind(process.env.NODE_KIND,platform())!=='local')throw new Error(tr('folders.localDeviceRequired'));
      const folder=await projectRoot(m.path);
      await exec('/usr/bin/open',[folder],{timeout:10000});
      send({type:'reply',id:m.id,result:{opened:true,path:folder}});return;
    }
    // Background conversation organizing and memory organizing: a tool-less model run in an organizer slot of this device.
    if(['conversation_summary','memory_organize'].includes(m.action)) {
      if(homeDisconnected || quitting)throw new Error(tr('worker.homeNotConnected'));
      if(occupiedSlots()>=capacity)throw new Error(tr('worker.organizerDeviceCurrentlyHasNo'));
      const {snapshot,prompt,config}=m.path||{};
      if(!config?.model)throw new Error(tr('worker.conversationOrganizerParametersIncomplete'));
      if(m.action==='conversation_summary') {
        if(!snapshot?.projectId || !Array.isArray(snapshot.delta))throw new Error(tr('worker.conversationOrganizerParametersIncomplete'));
        if(JSON.stringify(snapshot).length>50000)throw new Error(tr('worker.conversationOrganizerInputTooLong'));
      } else if(typeof prompt!=='string' || !prompt || Buffer.byteLength(prompt)>126000)throw new Error(tr('worker.conversationOrganizerParametersIncomplete'));
      const issue=runtimeIssue({capabilities:{runtimeDiscovery:true},runtimes},config.runtime,config.model);
      if(issue)throw new Error(issue);
      organizerRunning++;
      const controller=new AbortController();organizerControllers.add(controller);
      let release;controller.finished=new Promise(resolve=>{release=resolve;});
      send({type:'organizer_busy',count:organizerRunning});
      try {
        await warmSessions.trim(occupiedSlots());reportCapacity();
        const result=m.action==='conversation_summary'?await runOrganizer({snapshot,config,dataRoot:data,signal:controller.signal}):await runModelPrompt({prompt,config,dataRoot:data,timeoutMs:300000,signal:controller.signal});
        send({type:'reply',id:m.id,result});
      }
      finally {organizerControllers.delete(controller);organizerRunning--;send({type:'organizer_busy',count:organizerRunning});release();reportCapacity();}
      return;
    }
    if(m.action==='attachments_receive') {
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const input=m.path;
      if(!input?.projectId || !Array.isArray(input.items) || input.items.some(a=>a.projectId!==input.projectId))throw new Error(tr('worker.attachmentsDoNotMatchProject'));
      const workspace=await projectRoot(input.workspace);
      const home=homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,'');
      const files=await receiveAttachments({items:input.items,workspace,transferId:input.transferId,home,token});
      send({type:'reply',id:m.id,result:{files}});return;
    }
    // Large files stay where they are: stat, hash and ranged reads are served from allowed roots; bytes go over HTTP.
    // Home stops an upload it gave up on (viewer closed, no arrival in time) and passes on what its link carries.
    if(m.action==='media_stream_cancel'){const upload=mediaUploads.get(m.path?.id);upload?.abort();send({type:'reply',id:m.id,result:{stopped:true,known:Boolean(upload)}});return;}
    if(m.action==='media_rate'){mediaPace.set(m.path?.rate);send({type:'reply',id:m.id,result:{rate:mediaPace.rate}});return;}
    if(['media_stat','media_stream','media_hash','media_receive'].includes(m.action)) {
      const input=m.path||{},homeHttp=homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,'');
      if(m.action==='media_receive'){
        if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
        if(typeof input.path!=='string'||!/^\/media\/[A-Za-z0-9_.-]+\?download=1$/.test(input.path))throw new Error('invalid_media_path');
        const workspace=await projectRoot(input.workspace);
        send({type:'reply',id:m.id,result:await receiveMedia({url:homeHttp+input.path,size:input.size,sha256:input.sha256,name:input.name,transferId:input.transferId,workspace})});return;
      }
      const root=await projectRoot(input.root);
      if(m.action==='media_stat'){send({type:'reply',id:m.id,result:await statMedia({root,path:input.file})});return;}
      if(m.action==='media_hash'){send({type:'reply',id:m.id,result:await hashMedia({root,path:input.file,version:input.version})});return;}
      if(typeof input.path!=='string'||!/^\/api\/worker\/media-streams\/[a-f0-9-]{36}$/.test(input.path)||typeof input.secret!=='string'||!input.secret)throw new Error('invalid_media_path');
      const info=await statMedia({root,path:input.file}),expected=input.version||{};
      if(info.size!==expected.size||info.mtimeMs!==expected.mtimeMs||info.ino!==expected.ino||info.dev!==expected.dev)throw new Error('file_changed');
      // Acknowledge first, then upload this range on its own request; a later failure simply ends that request.
      // Only a Home that measures the link sends a rate; an older one gets the upload unpaced, as before.
      if(input.rate)mediaPace.set(input.rate);
      const upload=new AbortController();mediaUploads.set(input.id,upload);
      send({type:'reply',id:m.id,result:{accepted:true}});
      void streamMedia({root,path:input.file,version:expected,start:input.start,end:input.end,url:homeHttp+input.path,secret:input.secret,signal:upload.signal,pace:input.rate?mediaPace:null})
        .catch(error=>{if(!upload.signal.aborted)logMediaFailure(error);}).finally(()=>{if(mediaUploads.get(input.id)===upload)mediaUploads.delete(input.id);});
      return;
    }
    // Session sidebar facts: offline Git state of an allowed working folder, and the name of a Workbench-created session.
    if(m.action==='native_file'){
      // One text file inside the registered working folder; the folder grant arrives with the query envelope.
      const root=await realpath(await projectRoot(m.path?.workspace)),requested=String(m.path?.path||'');
      const real=await realpath(isAbsolute(requested)?requested:join(root,requested)).catch(()=>null);
      if(!real||real!==root&&!real.startsWith(`${root}/`))throw new Error('File is outside the session working folder');
      const info=await stat(real);if(!info.isFile())throw new Error('Not a file');
      const common={path:real,relativePath:relative(root,real),size:info.size,modifiedAt:info.mtime.toISOString()};
      if(info.size>600000){send({type:'reply',id:m.id,result:{...common,preview:'too_large',content:null}});return;}
      const bytes=await readFile(real),content=bytes.toString('utf8'),binary=bytes.includes(0)||!Buffer.from(content).equals(bytes);
      send({type:'reply',id:m.id,result:{...common,preview:binary?'binary':'text',content:binary?null:content}});return;
    }
    if(m.action==='native_agents_md'){send({type:'reply',id:m.id,result:await readAgentsFile(await folderAccess.allowedRoots(),await projectRoot(m.path?.workspace),{stopAt:m.path?.stopAt?await projectRoot(m.path.stopAt):null})});return;}
    if(m.action==='native_agents_md_write'){const input=m.path||{};send({type:'reply',id:m.id,result:await writeAgentsFile(await folderAccess.allowedRoots(),await projectRoot(input.workspace),{path:input.path||null,content:input.content,expectedModifiedAt:input.expectedModifiedAt||null,create:input.create===true,createDir:input.createDir?await projectRoot(input.createDir):null,stopAt:input.stopAt?await projectRoot(input.stopAt):null})});return;}
    // A condition timer's check: the role's own command in its project folder, bounded in time and output; problems come back as data.
    if(m.action==='timer_check'){
      let cwd;try{cwd=await projectRoot(m.path?.cwd);}catch(error){reply({error:'folder_unavailable',message:String(error?.message||error).slice(0,300)});return;}
      const command=typeof m.path?.command==='string'?m.path.command:'';if(!command.trim()||command.length>CONDITION_LIMITS.commandChars||command.includes('\0')){reply({error:'invalid_command',message:''});return;}
      reply(await runTimerCheck({command,cwd,timeoutMs:Math.min(Number(m.path?.timeoutMs)||CONDITION_LIMITS.timeoutMs,CONDITION_LIMITS.timeoutMs)}));return;
    }
    if(m.action==='native_workspace_git'){send({type:'reply',id:m.id,result:await inspectWorkspaceGit(await projectRoot(m.path?.workspace),{authorizeRoot:projectRoot})});return;}
    // Branch: copy the session's folder next to it and fork the CLI session into the copy (Claude, Codex). The new entry is
    // registered here first; Home records its own copy after this reply.
    if(m.action==='native_session_branch'){
      const input=m.path||{},runtime=input.runtime;
      if(!BRANCH_RUNTIMES.has(runtime))throw new Error('Only Claude Code and Codex sessions can be branched for now');
      if(!runtimes.some(r=>r.type===runtime&&r.available&&r.supported!==false))throw new Error('CLI is not available on this device');
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      if(occupiedSlots()>=capacity)throw new Error('Device CLI capacity is full');
      if(typeof input.branchEntryId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(input.branchEntryId)||db.get('nativeCatalogEntries',input.branchEntryId))throw new Error('Invalid branch entry');
      if(runtime==='claude'&&(typeof input.newSessionId!=='string'||!/^[0-9a-f-]{36}$/i.test(input.newSessionId)))throw new Error('Upgrade Home to branch Claude sessions');
      const base=typeof input.title==='string'?input.title.trim():'';if(!base||base.length>110)throw new Error('Session title is required and must be at most 110 characters');
      const record=input.record||registeredNativeSession(db,runtime,input.sessionId);if(!record)throw new Error('Session is not registered with Workbench');
      const history=await readNativeSession(runtime,input.sessionId,{record,metadataOnly:true});
      const source=await projectRoot(history.workspace||record.workspace);
      const roots=await Promise.all((await folderAccess.allowedRoots()).map(root=>realpath(root).catch(()=>root)));
      const target=await branchTarget(source,roots),size=await copyFolder(source,target);
      // A Git copy gets its own local branch, so pushes from the two folders never land on the same branch by accident.
      let gitBranch=null;
      try{await lstat(join(target,'.git'));const head=(await exec('git',['-C',target,'symbolic-ref','--short','-q','HEAD'])).stdout.trim();
        if(head){const name=`${head}-${target.match(/branch-\d+$/)[0]}`;await exec('git',['-C',target,'switch','-q','-c',name]);gitBranch=name;}}catch{}
      const notice=tr('nativeBranch.notice',{source,target});
      let forked;
      try{forked=runtime==='claude'?await forkClaude({cwd:target,sessionId:input.sessionId,newSessionId:input.newSessionId,notice}):await forkCodex({cwd:target,sessionId:input.sessionId,notice});}
      catch(error){await rm(target,{recursive:true,force:true}).catch(()=>{});throw error;}
      const n=Number(target.match(/branch-(\d+)$/)[1]),title=n>1?`${base} ${n}`:base,now=new Date().toISOString();
      db.put('nativeCatalogEntries',{id:input.branchEntryId,runtime,sessionId:forked.sessionId,title,workspace:target,origin:'dialog',status:'ready',folderCreated:true,branchOf:{sessionId:input.sessionId},createdAt:now,modifiedAt:now});
      send({type:'reply',id:m.id,result:{entryId:input.branchEntryId,sessionId:forked.sessionId,title,workspace:target,source,gitBranch,entries:size.entries,bytes:size.bytes}});return;
    }
    // Delete: only a folder Workbench made for this session (see deletableFolder); dryRun answers whether and why not.
    if(m.action==='native_session_delete'){
      const input=m.path||{},runtime=input.runtime;
      const entry=input.entryId?db.get('nativeCatalogEntries',input.entryId):db.list('nativeCatalogEntries').find(e=>e.runtime===runtime&&e.sessionId===input.sessionId);
      if(entry&&(entry.runtime!==runtime||(input.sessionId&&entry.sessionId&&entry.sessionId!==input.sessionId)))throw new Error('Native catalog entry does not match this session');
      const verdict=await deletableFolder({workspace:entry?.workspace,entry,registry:db.list('nativeCatalogEntries'),runs:db.activeRuns(),bindings:input.bindings||[],roots:await folderAccess.allowedRoots()});
      const holder=verdict.path&&db.list('terminalSessions').find(s=>!['released','cancelled'].includes(s.status)&&s.workspace&&(s.workspace===verdict.path||s.workspace.startsWith(`${verdict.path}/`)||verdict.path.startsWith(`${s.workspace}/`)&&s.sessionId===entry?.sessionId));
      const allowed=verdict.ok&&!holder,reason=!verdict.ok&&!verdict.missing?verdict.reason:holder?'A CLI is still running in this folder; end the takeover or quit it in iTerm first':null;
      if(input.dryRun){send({type:'reply',id:m.id,result:{ok:allowed||Boolean(verdict.missing&&entry),missing:Boolean(verdict.missing),reason,path:verdict.path||entry?.workspace||null}});return;}
      if(verdict.missing&&entry){db.remove('nativeCatalogEntries',entry.id);send({type:'reply',id:m.id,result:{deleted:true,missing:true,entryId:entry.id,path:entry.workspace}});return;}
      if(!allowed)throw new Error(reason||verdict.reason);
      await rm(verdict.path,{recursive:true,force:false});
      db.remove('nativeCatalogEntries',entry.id);
      send({type:'reply',id:m.id,result:{deleted:true,entryId:entry.id,path:verdict.path}});return;
    }
    if(m.action==='native_session_title'){
      const input=m.path||{},title=typeof input.title==='string'?input.title.trim():'';
      if(!title||title.length>120)throw new Error('Session title is required and must be at most 120 characters');
      const entry=db.get('nativeCatalogEntries',input.entryId||'');
      if(!entry||entry.runtime!==input.runtime||(entry.sessionId||null)!==(input.sessionId||null))throw new Error('Native catalog entry not found for this session');
      // Only the display name changes: native ID, workspace, status, timestamps and takeover records stay as they are.
      const updated=db.put('nativeCatalogEntries',{...entry,title,renamedAt:new Date().toISOString()});
      send({type:'reply',id:m.id,result:{entryId:updated.id,sessionId:updated.sessionId||null,title:updated.title}});return;
    }
    if(m.action==='native_terminal_start'){
      const id=m.path?.id,s=typeof id==='string'&&/^[a-zA-Z0-9-]{8,100}$/.test(id)?db.get('terminalSessions',id):null;
      if(s?.kind!=='native'||s.nodeId!==identity.nodeId||s.status!=='prepared')throw Error('Terminal request is already used or changed');
      // The iTerm launcher itself, run headlessly on this device: it claims, observes and returns the session exactly like a terminal.
      const child=spawn(process.execPath,[join(base,'src','terminal-resume.mjs'),join(data,'worker.sqlite'),s.id],{cwd:s.workspace,env:{...process.env,WB_NATIVE_HELLO:'1'},stdio:'ignore',detached:process.platform!=='win32'});
      child.unref();
      const claimed=await new Promise(resolve=>{
        const onExit=code=>{clearInterval(poll);clearTimeout(limit);resolve({exited:code??1});};
        const poll=setInterval(()=>{if(db.get('terminalSessions',s.id)?.status==='active'){clearInterval(poll);clearTimeout(limit);child.removeListener('exit',onExit);resolve({pid:child.pid});}},100);
        const limit=setTimeout(()=>{clearInterval(poll);child.removeListener('exit',onExit);resolve({timeout:true});},10000);
        child.once('exit',onExit);child.once('error',()=>onExit(1));
      });
      if(claimed.exited!==undefined)throw Error(db.get('terminalSessions',s.id)?.status==='prepared'?'The CLI did not start; check that the working folder and CLI are available on this device':'The CLI exited before it finished starting');
      if(claimed.timeout)throw Error('The CLI did not start in time');
      reportCapacity();send({type:'reply',id:m.id,result:{id:s.id,pid:claimed.pid}});return;
    }
    // The AI overview asks, only while it is open, what runs on this device outside Workbench.
    if(m.action==='outside_sessions'){send({type:'reply',id:m.id,result:await outsideSessions({since:Number(m.path?.since)||0,limit:Math.min(20,Math.max(1,Number(m.path?.limit)||8))})});return;}
    // Sessions page search: registered sessions of the asked runtimes and scope, read through this device's message index.
    if(m.action==='native_search'){
      if(!nativeIndex)throw new Error('Sessions search is unavailable on this device: its index cannot be opened.');
      const input=m.path||{},query=typeof input.query==='string'?input.query.replace(/\0/g,'').trim().slice(0,200):'';
      const valid=list=>(Array.isArray(list)?list:[]).filter(r=>['codex','claude','grok','agy'].includes(r));
      const scope=['created','group','all'].includes(input.scope)?input.scope:'all',runtimeList=valid(input.runtimes),shown=new Set(valid(input.shown??input.runtimes));
      const staged=new Set(db.list('workerNativeAgentSwitches').filter(op=>!op.published).map(op=>op.leaseId)),registry=db.list('nativeCatalogEntries').filter(e=>!staged.has(e.id));
      // Every registered session of every installed CLI keeps the index in step; the page's filters only narrow the results.
      const sources=[];
      for(const runtime of runtimeList){const lists=input.lists?.[runtime]||{};sources.push(...await registeredSources(runtime,{registry,managedSessions:Array.isArray(lists.managedSessions)?lists.managedSessions:[],adoptedSessions:Array.isArray(lists.adoptedSessions)?lists.adoptedSessions:[]}));}
      nativeIndex.track(sources);
      // Catch up with what was written since the last pass (bounded), so the newest messages are found too.
      await nativeIndex.step(2*1024*1024).catch(()=>{});
      const wanted=sources.filter(source=>shown.has(source.runtime)&&inScope(source.item,scope));
      const keys=wanted.map(source=>`${source.runtime}:${source.sessionId}`),byKey=new Map(wanted.map(source=>[`${source.runtime}:${source.sessionId}`,source]));
      const found=query?nativeIndex.search({query,keys}):{sessions:[],more:false},sessions=[];
      for(const entry of found.sessions){
        const source=byKey.get(entry.key);if(!source)continue;
        const hits=[];for(const [i,hit] of entry.hits.entries())hits.push({id:`${source.sessionId}:${hit.offset}${hit.index?`:${hit.index}`:''}`,role:hit.role,at:hit.at,...(i<3?{snippet:await snippetAt(source.path,source.runtime,hit.offset,hit.index,query).catch(()=>'')}:{})});
        sessions.push({item:source.item,count:entry.count,hits});
      }
      send({type:'reply',id:m.id,result:{sessions,more:found.more,searched:keys.length,progress:await nativeIndex.progress(keys)}});return;
    }
    if(['native_sessions','native_session','native_tool_detail','native_terminal_preview','native_terminal_prepare'].includes(m.action)) {
      const input=m.path||{},runtime=input.runtime;
      // Reading history and opening iTerm need the CLI installed, not signed in: a signed-out CLI opens in iTerm, where the
      // person signs in. Running it from the page still requires a ready CLI.
      const installed=runtimes.some(r=>r.type===runtime&&r.installed&&r.supported!==false),ready=runtimes.some(r=>r.type===runtime&&r.available&&r.supported!==false);
      if(m.action!=='native_sessions'&&!ready&&!(installed&&['native_session','native_tool_detail','native_terminal_preview','native_terminal_prepare'].includes(m.action)))throw Error(installed?'CLI is not signed in on this device':'CLI is not available on this device');
      if(m.action==='native_sessions'){const staged=new Set(db.list('workerNativeAgentSwitches').filter(op=>!op.published).map(op=>op.leaseId));send({type:'reply',id:m.id,result:await listNativeSessions(runtime,{scope:input.scope||'created',registry:db.list('nativeCatalogEntries').filter(e=>!staged.has(e.id)),managedSessions:input.managedSessions||[],adoptedSessions:input.adoptedSessions||[],nodeId:identity.nodeId})});return;}
      const record=input.record||registeredNativeSession(db,runtime,input.sessionId);
      if(m.action==='native_tool_detail'){send({type:'reply',id:m.id,result:await readNativeToolDetail(runtime,input.sessionId,{record,ref:input.ref,offset:input.offset})});return;}
      if(m.action==='native_session'){send({type:'reply',id:m.id,result:await readNativeSession(runtime,input.sessionId,{record,historyPage:input.historyPage===true,cursor:input.cursor,snapshot:input.snapshot,delta:input.delta===true,toolPreview:input.toolPreview===true})});return;}
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const freshId=input.sessionId?null:input.freshSessionId||null;
      if(!input.sessionId&&['claude','grok'].includes(runtime)&&!freshId)throw Error('Upgrade Home to create an exact native session ID');
      nativeTuiArgs(runtime,{id:input.sessionId,freshId,allowAll:input.allowAll??false});
      const history=input.sessionId?await readNativeSession(runtime,input.sessionId,{record,metadataOnly:true}):null;
      if(history?.workspace&&input.workspace&&await realpath(input.workspace)!==await realpath(history.workspace))throw Error('Resume must use the original working folder');
      const workspace=m.action==='native_terminal_preview'&&input.folderCandidate?.scope===`native:${input.entryId}`
        ?await folderAccess.run({scope:input.folderCandidate.scope,active:true,previewOnly:true,grant:input.folderCandidate},()=>projectRoot(input.workspace))
        :await projectRoot(history?.workspace||input.workspace);
      const projectIds=new Set();
      const shared=[];
      for(const binding of input.bindings||[]){const root=await realpath(binding.localRoot).catch(()=>null);if(root&&(inside(root,workspace)||inside(workspace,root))){projectIds.add(binding.projectId);if(Array.isArray(binding.sharedWith))shared.push(...binding.sharedWith);}}
      const owner=nativeTerminalProject(db,{nodeId:identity.nodeId,runtime,sessionId:input.sessionId,folderProjectIds:[...projectIds],managedProjectIds:input.managedProjectIds||[],sharedFolderProjectIds:shared});
      const projectId=owner||input.projectId;
      const assertIdle=()=>assertNativeSessionIdle(db,{nodeId:identity.nodeId,runtime,sessionId:input.sessionId,workspace,projectId,claimId:input.id});
      assertIdle();
      if(m.action==='native_terminal_preview'){send({type:'reply',id:m.id,result:{workspace,projectId:owner,runtime,sessionId:input.sessionId||null}});return;}
      if(typeof input.id!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(input.id)||!input.projectId||input.nodeId!==identity.nodeId||projectId!==input.projectId)throw Error('Terminal binding changed; refresh and try again');
      const nativeSession={...await nativeEnvironment(runtime),id:input.sessionId||null};
      // The terminal inherits the session's private gitconfig (a bound hosting account, or just the user's own includes).
      const credential=input.gitCredential?.token?input.gitCredential:null;
      const terminalEnv=await runtimeGitEnvironment({directory:join(data,'git-auth'),key:nativeGitConfigKey(runtime,input.sessionId||freshId||input.entryId||input.id),repositories:credential?[{id:'session',repoUrl:credential.repoUrl}]:[],credentials:credential?{session:credential}:{}});
      assertIdle();
      if(db.get('terminalSessions',input.id)||projectTerminalLock(db,projectId,identity.nodeId)||db.get('sourceSyncReservations',projectId))throw Error('Session is occupied; no second CLI was started');
      if(occupiedSlots()>=capacity)throw Error('Device CLI capacity is full');
      const now=new Date().toISOString(),catalogEntryId=input.entryId||(!input.sessionId?input.id:null),priorEntry=catalogEntryId?db.get('nativeCatalogEntries',catalogEntryId):null;
      if(!input.sessionId){
        if(typeof input.title!=='string'||!input.title.trim()||input.title.trim().length>120)throw Error('Session title is required and must be at most 120 characters');
        if(priorEntry&&(priorEntry.runtime!==runtime||priorEntry.workspace!==workspace||priorEntry.status!=='draft'))throw Error('Native catalog entry cannot be reused for a different or active session');
      }
      if(input.sessionId&&priorEntry&&(priorEntry.runtime!==runtime||priorEntry.sessionId!==input.sessionId))throw Error('Native catalog entry does not match this history');
      db.transaction(()=>{if(!input.sessionId)db.put('nativeCatalogEntries',{...priorEntry,id:catalogEntryId,runtime,title:input.title.trim(),workspace,origin:'dialog',status:'prepared',sessionId:freshId,createdAt:priorEntry?.createdAt||now,modifiedAt:now,exactLastScan:priorEntry?.exactLastScan||null});db.put('terminalSessions',{id:input.id,kind:'native',catalogEntryId,projectId,nodeId:identity.nodeId,status:'prepared',workspace,nativeSession,nativeOptions:{allowAll:input.allowAll===true,freshId,...(input.sessionId&&runtime==='grok'&&typeof input.model==='string'?{model:input.model}:{})},privateEnv:resumeEnvironment(terminalEnv),createdAt:now});});
      reportCapacity();send({type:'reply',id:m.id,result:{id:input.id,entryId:catalogEntryId,kind:'native',workspace,user:nativeSession.user,runtime,sessionId:nativeSession.id||freshId,launcher:[process.execPath,join(base,'src','terminal-resume.mjs'),join(data,'worker.sqlite'),input.id]}});return;
    }
    if(m.action==='terminal_check') {
      const input=m.path;
      if(!Array.isArray(input?.claims)||input.nodeId!==identity.nodeId)throw new Error(tr('worker.invalidTakeoverId'));
      const results=input.claims.map(binding=>{if(binding.projectId!==input.projectId||binding.nodeId!==identity.nodeId||typeof binding.id!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(binding.id))throw new Error(tr('worker.invalidTakeoverId'));return db.get('terminalSessions',binding.id)?.kind==='native-turn'?nativeTurns.check(binding):checkTerminalSession(db,binding,join(data,'worker.sqlite'),{automatic:input.automatic===true});});
      reportCapacity();send({type:'reply',id:m.id,result:{results}});return;
    }
    if(m.action==='terminal_stop') {
      const binding=m.path;
      if(binding?.nodeId!==identity.nodeId||typeof binding.id!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(binding.id))throw new Error(tr('worker.invalidTakeoverId'));
      let pending=terminalStops.get(binding.id);
      if(!pending){pending=stopTerminalSession(db,binding,join(data,'worker.sqlite')).finally(()=>terminalStops.delete(binding.id));terminalStops.set(binding.id,pending);}
      const result=await pending;reportCapacity();send({type:'reply',id:m.id,result});return;
    }
    if(m.action==='terminal_prepare' || m.action==='terminal_release' || m.action==='terminal_new') {
      const id=m.path?.id;
      if(typeof id!=='string' || !/^[a-zA-Z0-9-]{8,100}$/.test(id))throw new Error(tr('worker.invalidTakeoverId'));
      const prior=db.get('terminalSessions',id);
      if(m.action==='terminal_release') {
        // Even if the prepare request timed out, the revocation is recorded so that a delayed request cannot re-prepare an old link.
        const released=releaseTerminalSession(db,id),catalogEntry=released.catalogEntryId?db.get('nativeCatalogEntries',released.catalogEntryId):null;
        reportCapacity();
        send({type:'reply',id:m.id,result:{released:true,...(catalogEntry?{catalogEntry}: {})}});return;
      }
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      if(m.action==='terminal_new') {
        const input=m.path,role=input.roleSettings;
        if(input.nodeId!==identity.nodeId||typeof input.projectId!=='string'||!input.projectId||typeof input.roleId!=='string'||!input.roleId||!role)throw new Error(tr('worker.invalidTakeoverId'));
        const issue=runtimeIssue({capabilities:{runtimeDiscovery:true},runtimes},role.runtime,role.model);if(issue)throw new Error(issue);
        const busy=()=>db.activeRuns().some(r=>r.status==='reconciling'||r.projectId===input.projectId)||db.list('workerRoleSwitches').some(s=>s.projectId===input.projectId&&s.roleId===input.roleId&&!s.released);
        if(busy())throw new Error(tr('home.projectStillExecutingOnDevice'));
        await warmSessions.closeProject(input.projectId);
        const workspace=await projectRoot(input.workspace),nativeSession={...await nativeEnvironment(role.runtime),id:null};
        // The terminal role gets its rules in Traditional, like the group-chat turns of the same role.
        // The project notes come with them, as in the role's group-chat turns.
        const notes=projectNotesText(input.projectNotes)?`${executionText('minimal.projectNotes')}\n${projectNotesText(input.projectNotes)}`:'';
        const instructions=traditionalInput([runWithLanguage('en',()=>composeAgentInstructions(input.platformPrompt,[role.instructions,input.supervisorPrompt].filter(Boolean).join('\n\n'))),notes,executionText('roleTerminal.manualContext')].filter(Boolean).join('\n\n'));
        const roleSettings={runtime:role.runtime,model:role.model,effort:role.effort||null,instructions,...(role.permissionScope?{permissionScope:role.permissionScope,toolRoots:[base]}:{})};
        freshTerminalArgs({...roleSettings,workspace});
        // Preparation can race a dispatch, a duplicate request or revocation while directories are checked.
        if(db.get('terminalSessions',id)||projectTerminalLock(db,input.projectId,identity.nodeId)||busy())throw new Error(tr('worker.executionStateHasChangedCheck'));
        if(occupiedSlots()>=capacity)throw new Error(tr('capacity.full'));
        const info={id,kind:'new',projectId:input.projectId,roleId:input.roleId,nodeId:identity.nodeId,status:'prepared',workspace,nativeSession,roleSettings,privateEnv:resumeEnvironment(process.env),createdAt:new Date().toISOString()};
        db.put('terminalSessions',info);
        try{await warmSessions.trim(occupiedSlots());}catch(e){releaseTerminalSession(db,id);reportCapacity();throw e;}
        if(db.get('terminalSessions',id)?.status!=='prepared')throw new Error(tr('worker.executionStateHasChangedCheck'));
        reportCapacity();send({type:'reply',id:m.id,result:{id,kind:'new',workspace,user:nativeSession.user,runtime:role.runtime,model:role.model,sessionId:null,launcher:[process.execPath,join(base,'src','terminal-resume.mjs'),join(data,'worker.sqlite'),id]}});return;
      }
      const r=db.get('runs',m.runId);
      if(r)await warmSessions.closeProject(r.projectId);
      if(!r || !terminal.has(r.status) || sessions.has(r.id) || managedRunProcessState(r)!=='exited')throw new Error(tr('worker.originalCliHasNotExited'));
      if(db.activeRuns().some(other=>other.projectId===r.projectId))throw new Error(tr('worker.projectStillHasExecutionsOn'));
      const lock=projectTerminalLock(db,r.projectId,identity.nodeId);
      if(lock && lock.id!==id)throw new Error(tr('worker.projectHasBeenTakenOver'));
      if(prior)throw new Error(tr('worker.takeoverIdHasAlreadyBeen'));
      if(occupiedSlots()>=capacity)throw new Error(tr('capacity.full'));
      const workspace=await projectRoot(r.workspace);
      const privateEnv=db.get('runtimeEnvironments',r.id)?.env;
      if(!privateEnv)throw new Error(tr('worker.olderExecutionDidNotSave'));
      const native=r.nativeSession || await nativeEnvironment('codex');
      const nativeSession={...native,id:native.id || r.nativeSessionId || r.threadId};
      if(nativeSession.user!==(await nativeEnvironment(nativeSession.runtime)).user)throw new Error(tr('worker.workerUserDoesNotMatch'));
      const historyFile=await findSessionHistory(nativeSession,workspace);
      // The resumed terminal keeps the scope frozen on the original run; refuse here rather than after the terminal opens.
      if(r.permissionScope)scopedTerminalArgs(nativeSession.runtime,r.permissionScope,[base]);
      const info={id,projectId:r.projectId,nodeId:identity.nodeId,runId:r.id,status:'prepared',workspace,nativeSession,privateEnv,historyFile,...(nativeSession.runtime==='grok'&&r.resumeModel?{resumeModel:r.resumeModel}:{}),...(r.permissionScope?{permissionScope:r.permissionScope,toolRoots:[base]}:{}),createdAt:new Date().toISOString()};
      // A dispatch/revocation that occurred during the file check must be rejected again.
      if(db.get('terminalSessions',id) || projectTerminalLock(db,r.projectId,identity.nodeId) || db.activeRuns().some(other=>other.projectId===r.projectId))throw new Error(tr('worker.executionStateHasChangedCheck'));
      if(occupiedSlots()>=capacity)throw new Error(tr('capacity.full'));
      db.put('terminalSessions',info);
      try{await warmSessions.trim(occupiedSlots());}catch(e){releaseTerminalSession(db,id);reportCapacity();throw e;}
      if(db.get('terminalSessions',id)?.status!=='prepared')throw new Error(tr('worker.executionStateHasChangedCheck'));
      reportCapacity();
      send({type:'reply',id:m.id,result:{id,workspace,user:nativeSession.user,runtime:nativeSession.runtime,sessionId:nativeSession.id,launcher:[process.execPath,join(base,'src','terminal-resume.mjs'),join(data,'worker.sqlite'),id]}});return;
    }
    if(m.action==='execution_receive') {
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const repositories=m.path?.repositories,deliveries=m.path?.deliveries;
      if(!Array.isArray(repositories)||!Array.isArray(deliveries)||deliveries.length>12)throw new Error(tr('worker.invalidDeliveryParameters'));
      for(const r of repositories)await projectRoot(r.localRoot);
      send({type:'reply',id:m.id,result:await fetchExecutionDeliveries(repositories,deliveries)});return;
    }
    if(m.action==='execution_snapshot' || m.action==='execution_versions') {
      const repositories=m.path?.repositories;
      if(!Array.isArray(repositories) || repositories.length>30) throw new Error(tr('worker.invalidRepositorySet'));
      for(const r of repositories) await projectRoot(r.localRoot);
      const result=m.action==='execution_versions' ? await verifyExecutionVersions(repositories,m.path.versions||[]) : await inspectExecutionRepositories(repositories);
      send({type:'reply',id:m.id,result});return;
    }
    if(m.action==='execution_baseline_advance') {
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const repositories=m.path?.repositories,versions=m.path?.versions;
      if(!Array.isArray(repositories)||!Array.isArray(versions)||versions.length>30)throw new Error(tr('worker.invalidProjectBaselineAdvanceParameters'));
      const result=[];
      for(const version of versions) {
        const repo=repositories.find(r=>r.id===version.id);
        if(!repo?.baselineRoot||!repo.baselineBranch)continue;
        await projectRoot(repo.baselineRoot);
        result.push(await advanceProjectBaseline({localRoot:repo.baselineRoot,branch:repo.baselineBranch,
          commit:version.commit,repoUrl:repo.repoUrl}));
      }
      send({type:'reply',id:m.id,result});return;
    }
    if(m.action==='cli_install'){
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      if(sessions.size)throw new Error(tr('worker.deviceExecutingInstallCliOnce'));
      const packages={codex:'@openai/codex',claude:'@anthropic-ai/claude-code'};
      const packageName=packages[m.path?.runtime];if(!packageName)throw new Error(tr('worker.installCliUsingVendorS'));
      const prefix=join(homedir(),'.local');await mkdir(prefix,{recursive:true});
      try{await exec('npm',['install','--global','--prefix',prefix,packageName],{timeout:150000,maxBuffer:1000000});}
      catch{throw new Error(tr('worker.cliInstallationFailedCheckDevice'));}
      process.env.PATH=`${join(prefix,'bin')}${delimiter}${process.env.PATH || ''}`;
      send({type:'reply',id:m.id,result:{runtimes:await refreshRuntimes(),note:tr('worker.youStillNeedSignIn')}});return;
    }
    if (m.action === 'supervisor_directory') {
      send({ type: 'reply', id: m.id, result: await prepareSupervisorDirectory(roots, m.path?.projectId) }); return;
    }
    if(m.action==='project_folder_share'){
      if(homeDisconnected||!m.projectId||m.projectId===m.path.projectId)throw Error('Invalid source project');
      const {sourceRoot,projectId,creationOperationId}=m.path;
      const result=await folderAccess.shareBoundFolder('project:'+m.projectId,'project:'+projectId,sourceRoot,creationOperationId);
      reply({...result,projectId,creationOperationId});return;
    }
    if (m.action === 'project_folder_branch') {
      if(homeDisconnected)throw new Error(tr('worker.homeNotConnected'));
      const source=await projectRoot(m.path.sourceRoot);
      send({type:'reply',id:m.id,result:await branchProjectFolder(roots,m.path,source)});
      return;
    }
    if (m.action === 'project_directory') {
      if (homeDisconnected) throw new Error(tr('worker.homeNotConnected'));
      const result = await prepareProjectSpace(roots, { ...m.path, workspaceRoot:m.path.workspaceRoot || defaultRoot });
      send({type:'reply',id:m.id,result}); return;
    }
    if (m.action === 'workspace_root') {
      const checked = await projectRoot(m.path);
      const { access, constants } = await import('node:fs/promises');
      await access(checked,constants.R_OK|constants.W_OK|constants.X_OK);
      db.put('settings',{id:'workspace',localRoot:checked}); defaultRoot=checked;
      send({type:'reply',id:m.id,result:{localRoot:checked}}); return;
    }
    if (m.action === 'repository_setup') {
      if (homeDisconnected) throw new Error(tr('worker.homeNotConnected'));
      const key = m.path?.operationId;
      if (!/^[a-f0-9-]{36}-[0-7]$/.test(key || '')) throw new Error(tr('worker.invalidSetupOperationId'));
      const { credential, ...publicInput } = m.path;
      const previous = db.get('setupOperations', key), signature = JSON.stringify(publicInput);
      if (previous && previous.signature !== signature) throw new Error(tr('worker.setupOperationParameterConflict'));
      if (previous?.result) { send({ type: 'reply', id: m.id, result: previous.result }); return; }
      if (previous) throw new Error(tr('worker.operationHasAlreadyStartedIts'));
      db.put('setupOperations', { id: key, signature, status: 'running' });
      try {
        const source = await setupRepository(await folderAccess.allowedRoots(), m.path);
        const result = m.path.projectId
          ? await prepareProjectBaseline({projectId:m.path.projectId,projectRoot:await projectRoot(m.path.projectRoot),
            sourceRoot:source.localRoot,key:m.path.key,baseBranch:m.path.baseBranch,baseCommit:m.path.baseCommit,
            expectedCommit:m.path.expectedCommit,publishBaseline:m.path.publishBaseline,
            repoUrl:m.path.repoUrl,credential:m.path.credential}) : source;
        db.put('setupOperations', { id: key, signature, status: 'succeeded', result });
        send({ type: 'reply', id: m.id, result });
      } catch (error) { db.put('setupOperations', { id: key, signature, status: 'blocked', error: error.message }); throw error; }
      return;
    }
    if (m.action === 'runtimes') { send({ type: 'reply', id: m.id, result: { runtimes: await refreshRuntimes() } }); return; }
    if (m.action === 'token_usage') { send({type:'reply',id:m.id,result:await collectCcusageReport({base,since:m.path?.since||null,until:m.path?.until||null,timezone:m.path?.timezone||SYSTEM_TIME_ZONE})}); return; }
    if (m.action === 'directories') {
      send({ type: 'reply', id: m.id, result: await browseFolders(folderAccess.browseRoots(), m.path?.path, m.path?.offset ?? 0,
        { includeFiles: m.path?.includeFiles === true,allDirectories:folderAccess.local }) }); return;
    }
    if (m.action === 'directory_create') {
      send({ type: 'reply', id: m.id, result: await createFolder(folderAccess.browseRoots(), m.path?.path, m.path?.name) }); return;
    }
    if (m.action === 'native_default_folder') {
      send({type:'reply',id:m.id,result:await prepareNativeSessionFolder(await folderAccess.allowedRoots(),defaultRoot,m.path?.bindings,{projectRoot:m.path?.projectRoot||null,name:m.path?.name||null})});return;
    }
    if (m.action === 'project_git_versions') {
      if (!Array.isArray(m.path?.repositories) || m.path.repositories.length > 30) throw new Error(tr('worker.invalidProjectRepositorySet'));
      const results=[];
      const inspectOne=async repository=>{
        const checkedAt=()=>new Date().toISOString();
        try {
          const root=await projectRoot(repository.localRoot);
          const expected=giteeRepository(repository.repoUrl);
          // The configured URL, not the one insteadOf rewrites it to (an SSH alias or a mirror), names the repository.
          const actual=giteeRepository((await exec('git',['config','--get','remote.origin.url'],{cwd:root,timeout:3000})).stdout.trim());
          if(!expected || actual?.webUrl!==expected.webUrl)throw new Error(tr('worker.repositoryOriginDoesNotMatch'));
          const result=await inspectGitRepositoryVersion({...repository,localRoot:root});
          return {repositoryId:repository.id,key:repository.key,localRoot:root,...result};
        } catch(error) {
          // A bound folder that is gone (deleted or moved) is reported as such, so the page can offer choosing another one.
          const missing=typeof repository.localRoot==='string'&&await lstat(repository.localRoot).then(()=>false,e=>e.code==='ENOENT');
          return {repositoryId:repository.id,key:repository.key,localRoot:repository.localRoot,status:missing?'missing':'unknown',ahead:0,behind:0,checkedAt:checkedAt(),error:error.message};
        }
      };
      for(let offset=0;offset<m.path.repositories.length;offset+=4) {
        results.push(...await Promise.all(m.path.repositories.slice(offset,offset+4).map(inspectOne)));
      }
      send({type:'reply',id:m.id,result:results});return;
    }
    if (m.action === 'repository_align') {
      if (homeDisconnected) throw new Error(tr('worker.homeNotConnected'));
      const root=await projectRoot(m.path?.localRoot),expected=giteeRepository(m.path?.repoUrl);
      // No run, terminal takeover or native session may be working in this checkout while its branch moves.
      assertNativeSessionIdle(db,{nodeId:identity.nodeId,workspace:root,projectId:m.path?.projectId||null});
      const actual=giteeRepository((await exec('git',['config','--get','remote.origin.url'],{cwd:root,timeout:3000})).stdout.trim());
      if(!expected||actual?.webUrl!==expected.webUrl)throw new Error(tr('worker.repositoryOriginDoesNotMatch'));
      reply(await alignRepository({localRoot:root,repoUrl:m.path.repoUrl,credential:m.path.credential,branch:m.path.branch,allowSwitch:m.path.allowSwitch===true}));return;
    }
    if (m.action === 'workspace_check') {
      const localRoot = await projectRoot(m.path);
      let git = null;
      // Only detects the repository root; does not run clone or fetch, or switch the user's branch.
      try {
        const options = { cwd: localRoot, timeout: 2000 };
        const top = (await exec('git', ['rev-parse', '--show-toplevel'], options)).stdout.trim();
        if (await realpath(top) === localRoot) {
          const head = (await exec('git', ['rev-parse', 'HEAD'], options)).stdout.trim();
          const branch = (await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], options)).stdout.trim();
          git = { head, branch };
        }
      } catch {}
      send({ type: 'reply', id: m.id, result: { localRoot, git } }); return;
    }
    if (!['file', 'files', 'document','artifact_files','artifact_source'].includes(m.action)) throw new Error(tr('worker.unknownNodeQuery'));
    const r = db.get('runs', m.runId); if (!r?.workspace) throw new Error(tr('worker.noTaskWorkspaceYet'));
    if(m.action==='artifact_source'){reply(await readRecordedArtifact(r,m.path?.path,{events:db.events(r.id),homeRecordedPath:m.path?.homeRecordedPath,metadata:m.path?.metadata===true,expectedHash:m.path?.expectedHash,expectedCommit:m.path?.expectedCommit}));return;}
    const root = await realpath(r.workspace);
    if(m.action==='artifact_files'){send({type:'reply',id:m.id,result:await inspectArtifactFiles(root,m.path)});return;}
    if (m.action === 'document') {
      reply(await readRunDocument(root,m.path));return;
    }
    if (m.action === 'file') {
      if (!m.path || m.path.split(/[\\/]/).some(p => p.startsWith('.') || /credential|secret/i.test(p))) throw new Error(tr('worker.readingPathNotAllowed'));
      const file = await realpath(resolve(root, m.path));
      if (!inside(root, file)) throw new Error(tr('worker.fileOutsideAllowedRoot'));
      const info = await stat(file); if (!info.isFile() || info.size > 200000) throw new Error(tr('worker.onlyTextPreviewsUp200kb'));
      const content = await readFile(file, 'utf8'); if (content.includes('\0')) throw new Error(tr('worker.binaryFilesDoNotSupport'));
      reply({path:m.path,content});
    } else {
      const files = [];
      const walk = async (dir, depth) => {
        if (depth > 4 || files.length >= 200) return;
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || ['node_modules', 'vendor'].includes(entry.name) || /credential|secret/i.test(entry.name)) continue;
          const path = join(dir, entry.name);
          if (entry.isDirectory()) await walk(path, depth + 1);
          else if (entry.isFile() && files.length < 200) files.push({ path: relative(root, path), size: (await stat(path)).size });
        }
      };
      await walk(root, 0); send({ type: 'reply', id: m.id, result: { files } });
    }
  } catch (e) { send(guarded?budgetReadReply({id:m.id,error:['source_inspect','source_read','read_query'].includes(m.action)?e.code||'read_failed':e.message}).message:{type:'reply',id:m.id,error:e.message}); }
  finally {queryDone?.();if(modifies)db.remove('sourceSyncOperations',m.id);}
}
// Reconcile saved startup identities after restart; PID reuse never authorizes a signal or native resume.
sourceSync.recoverUnstartedTransfers();
recoverDeliveryCommands(db);
for (const r of db.activeRuns()) {
  if(r.cliRecoveryWait){emit(r.id,'status',{status:'waiting_user',cliRecoveryWait:true});continue;}
  const exited=managedRunProcessState(r)==='exited';
  emit(r.id, 'status', { status: exited ? 'interrupted' : 'reconciling', controlLost: true,
    ...(exited?{pid:null,previousPid:r.pid||null,processSettled:true,driverState:'exited'}:{}),
    error: exited ? tr('worker.workerRestartedOriginalManagedProcess') : tr('worker.leftoverProcessFoundAwaitingManual') });
}
const linkLimits={lastAckClose:-Infinity};let reconnects=0,lastCloseReason=null;
function linkView(){const view=ws?.link?.view(eventSent.size)||{},events=db.list('outbox'),now=Date.now(),oldest=events.reduce((value,event)=>Math.min(value,Date.parse(event.createdAt)||now),now);return {...view,outbox:{count:events.length,oldestUnackedMs:events.length?Math.max(0,now-oldest):0},reconnects,lastCloseReason};}
function connect() {
  if (quitting) return;
  const socket = new WebSocket(homeUrl, workerSocketOptions(token));
  ws=socket;let killTimer,closed=false;
  const link=socket.link=new WorkerLink({limits:linkLimits,close:(code,reason)=>{if(socket!==ws)return;socket.closeReason=reason;lastCloseReason=reason;killTimer=closeWorkerSocket(socket,code,reason);},log:reason=>console.warn(JSON.stringify({event:'worker_link',reason}))});
  const linkTimer=setInterval(()=>{if(socket===ws)link.tick(eventSent.size);},1000);linkTimer.unref();
  const inbound=currentSocketCallback(socket,()=>ws,()=>link.inbound());socket.on('pong',inbound);socket.on('ping',inbound);
  // Frames arrive in order: the answer to a ping says Home has every report sent before it.
  socket.on('pong',currentSocketCallback(socket,()=>ws,data=>nativeTurns?.confirm(Number(data)||0)));
  socket.on('open', () => {
    if(socket!==ws)return;link.open();
    const systemPlatform = platform();
    send({ type: 'register', nativeTurns: nativeTurns?.activeIds?.() || [], node: { id: identity.nodeId, name: process.env.NODE_NAME || hostname(), platform: systemPlatform,link:linkView(),organizerBusy:organizerRunning,
      nodeKind: resolveNodeKind(process.env.NODE_KIND, systemPlatform),softwareVersion,
      remoteDesktopUrl: windowsDesktopUrl(process.env.WINDOWS_DESKTOP_LOCAL_PORT) || normalizeRemoteDesktopUrl(process.env.REMOTE_DESKTOP_URL),
      workspaceRoot:defaultRoot,warmSessions:warmSessions.snapshot(), capabilities: { launchConfiguration:1,platformAssistant:1,repositoryAlign:1,timerConditions:process.platform==='win32'?0:1,nativeSearch:1,outsideSessions:1,deviceRead:4,deviceSend:1,runProcesses:1,concurrentWrites:1,recordedArtifacts:1,nativeToolDetails:1,reviewDeliveries:1,localFolderSelection:folderAccess.local?1:0,permissionScopes:workerPermissionScopes(systemPlatform),permissionContract:PERMISSION_CONTRACT_VERSION,nativeDefaultFolder:1,nativeProjectFolder:1,nativeAgentsMd:1,groupConversations:1,projectFolderShare:1,projectFolderBranch:1,projectTeamCopy:1,nativeSessions:2,nativeSessionOwnership:1,nativeHistoryPages:1,dataRetention:1,nativeSideAsk:1,groupSideAsk:1,groupSideAskPrevious:1,nativePageInstructions:1,nativeSupplement:1,groupSupplement:1,roleCompaction:1,nativeAgentSwitch:1,nativeTakeover:1,nativeTakeoverRefresh:1,nativePageOpen:1,nativeFiles:1,nativeControls:1,fastReplies:1,nativeTurns:3,cliRecovery:1,minimalInstructions:1,terminalFresh:1,terminalControl:['darwin','linux'].includes(systemPlatform)?1:0,terminalAutoReturn:1,cliCapacity:1,roleSwitch:1,sourceSync:1,syncLaunchDeferral:1,sourceSyncBatching:1,sourceSyncDirectory:1,sourceSyncMetadataMode:1,sourceSyncOutputs:1,sourceSyncTools:1,sourceSyncChanges:1,projectFiles:1,openProjectFolder:systemPlatform==='darwin'&&resolveNodeKind(process.env.NODE_KIND,systemPlatform)==='local'?1:0,peerStatus:1,...discussionCapabilities(),summaryBatches:1,memoryOrganizer:1,stableInstructions:1,warmSessions:1,gitVersions:1,attachmentTransfer:1,mediaStream:1,mediaPace:1,workspaceGit:1,nativeSessionTitle:1,nativeBranch:1,managedResume:1,sessionTools:1,timerTools:1,terminalResume:1,collaborationTools:2,sessionQueue:2,executionScheduling:1,attachments:1, projectSpace:1, workspaceBindings: true, roomRoles: true, projectBrowser: true, directoryCreate:1, runtimeDiscovery: true, tokenUsage:1, coordinationVersion: 1, projectSetup: 1 }, allowedRoots: roots, runtimes, capacity } });
  });
  socket.on('message', async bytes => {
    if(socket!==ws)return;link.inbound();
    try {
      const m = JSON.parse(bytes);
      // A native turn is not dropped here: the runner turns it away with a reason, so Home keeps it for the next connection.
      if(quitting&&['side_ask','compact_role_session','source_sync_command','source_sync_watch_config'].includes(m.type))return;
      if(m.type==='execution_config') {
        const query=configurationQueries.get(m.id);if(!query)return;
        configurationQueries.delete(m.id);clearTimeout(query.timer);m.error?query.reject(new Error(m.error)):query.resolve(m.result);return;
      }
      if(m.type==='source_sync_command'){if(fsBlocked()||quitting)return;const done=traceFileWait(m.commandId,'source_sync',m.projectId);void sourceSync.execute(m).finally(done);return;}
      if(m.type==='source_sync_watch_config'){if(!fsBlocked()&&!quitting)await sourceSync.watch.configure(m);return;}
      if(m.type==='source_sync_dirty_ack'){sourceSync.watch.acknowledge(m.noticeId,m.disposition);return;}
      if(m.type==='source_sync_cancel'){sourceSync.cancel(m.commandId);return;}
      if(m.type==='source_sync_receipt_ack'){sourceSync.acknowledge(m.commandId,m);return;}
      if (m.type === 'registered') {
        link.registered();
        folderAccess.reconcile(Array.isArray(m.folderGrantIds)?m.folderGrantIds:[]);
        cliRecoveryEnabled=m.cliRecovery===1;
        homeDisconnected = false;
        // Home announces its language; run payloads carry their own, this covers Worker-originated text outside a run.
        if (m.language) try { setLanguage(m.language); } catch { /* keep current */ }
        const connection=ws;
        if(m.capacity!==undefined)await applyCapacity(m.capacity);
        if(ws!==connection||connection.readyState!==1)return;
        registered=true;readySent=false;eventSent.clear();
        nativeTurns?.resume?.({confirming:m.nativeTurnReceipts===1});
        if(m.retention)retention=normalizeRetention(m.retention);startMaintenance();
        for (const r of db.activeRuns()) emit(r.id, 'status', { status: r.status });
        flushOutbox();console.log(tr('worker.workerConnected', { homeUrl, nodeId: identity.nodeId }));
        if (runtimeRetryDue) { runtimeRetryDue = false; void refreshRuntimes(); }
        else if (runtimeCheckDue(runtimes)) void refreshRuntimes({ periodic: true });
      }
      if (m.type === 'settings') {if(m.retention)retention=normalizeRetention(m.retention);}
      if (m.type === 'language') { try { setLanguage(m.language); } catch { /* ignore unsupported values */ } }
      if (m.type === 'ack') {link.ack();db.remove('outbox', m.id);eventSent.delete(m.id);link.outbound(eventSent.size);flushOutbox();}
      // Each command/query runs under the language Home put on the message, so prompts and errors built on this Worker match it.
      if (m.type === 'command') void runWithLanguage(m.language, () => folderAccess.run(folderEnvelope(m),()=>command(m))).catch(e => console.error(tr('worker.commandRejected'), e.message));
      if (m.type === 'queue_reserve') {
        turnStates.prune();
        const result=queueSlots.reserve(m.key,queueState(m));
        send({type:'queue_reservation',id:m.id,projectId:m.projectId,roleId:m.roleId,key:m.key,...result});return;
      }
      if (m.type === 'queue_cancel') {queueSlots.cancel(m.key,{id:m.reservationId});return;}
      if (m.type === 'query') void runWithLanguage(m.language, () => folderAccess.run(folderEnvelope(m),()=>query(m)));
      if (m.type === 'native_turn') void runWithLanguage(m.language, () => folderAccess.run(folderEnvelope(m),()=>nativeTurns.start(m)));
      if (m.type === 'native_turn_stop') void nativeTurns.stop(m.id);
      if (m.type === 'compact_role_session') compactRoleSession(m);
      if (m.type === 'side_ask') void runWithLanguage(m.language, () => sideAsks.ask(m));
      if (m.type === 'side_ask_close') void sideAsks.close(m.sideId,'cleared');
      if (m.type === 'native_turn_answer') nativeTurns.answer(m.id,m);
      if (m.type === 'native_turn_supplement') void nativeTurns.supplement(m);
      if (m.type === 'native_turn_supplement_cancel') nativeTurns.cancelSupplement(m);
      if (m.type === 'native_takeover_release') void nativeTurns.releaseLease(m.runtime,m.sessionId,m.leaseId).catch(e=>console.error('Native takeover release:',e.message));
      if (m.type === 'error') console.error(tr('worker.rejectedByHome'), m.error);
    } catch (e) { console.error(tr('worker.protocolError'), e.message); }
  });
  socket.on('error',currentSocketCallback(socket,()=>ws,e=>console.error(tr('worker.connectionError'),e.message)));
  socket.on('close', code => {
    clearInterval(linkTimer);clearTimeout(killTimer);if(socket!==ws||closed)return;closed=true;reconnects++;lastCloseReason=link.closing?lastCloseReason:`close_${code}`;console.warn(JSON.stringify({event:'worker_link_closed',reason:lastCloseReason}));
    for(const query of configurationQueries.values()){clearTimeout(query.timer);query.reject(new Error('Home disconnected during execution configuration query.'));}configurationQueries.clear();
    homeDisconnected=true;registered=false;readySent=false;eventSent.clear();
    // Running turns outlive the connection and report what happened once Home is back. Idle role processes stay too, under
    // their own identity fingerprint and one-hour deadline; only an explicit quit closes them.
    if(quitting)void nativeTurns.stopAll();else nativeTurns.suspend();
    for(const controller of organizerControllers)controller.abort();if(!quitting)setTimeout(connect,5000);
  });
}
const outboxTimer=setInterval(flushOutbox,1000);outboxTimer.unref();
sideAsks=new SideAsks({db,send,data,env:process.env,
  canStart:m=>{
    if(homeDisconnected||quitting)throw new Error(tr('worker.homeNotConnected'));
    if(fsBlocked())throw Object.assign(new Error(tr('worker.fsStalled')),{code:'worker_fs_stalled'});
    const source=registeredNativeSession(db,m.runtime,m.sessionId);assertNativeSwitchAccess(db,{runtime:m.runtime,sessionId:m.sessionId,workspace:source?.workspace});
    if(!runtimes.some(r=>r.type===m.runtime&&r.available&&r.supported!==false))throw new Error('CLI is not available on this device');
    if(occupiedSlots()>=capacity)throw new Error('Device CLI capacity is full; try the side question again shortly');
  },
  receiveFiles:async m=>{if(!m.attachments?.length)return [];const root=join(data,'side-ask-files');m.questionDir=join(root,m.questionId);
    return receiveTurnFiles({items:m.attachments,turnId:m.questionId,root,home:homeUrl.replace(/^ws/i,'http').replace(/\/worker\/?$/,''),token,route:`/api/agent/side-asks/${m.sideId}`});}});
// Anything left from before this start is removed; then quiet or old side questions close every five minutes.
void sideAsks.sweep({all:true}).catch(e=>console.error('Side questions:',e.message));
const sideAskTimer=setInterval(()=>void sideAsks.sweep().catch(e=>console.error('Side questions:',e.message)),5*60000);sideAskTimer.unref();
/**
 * Data retention (src/data-retention.mjs): Home sets the policy; a pass runs a minute after the first registration and
 * daily after that, deleting in small batches. VACUUM waits for an idle moment (no CLI, no takeover turn, no sync in flight).
 */
let retention=normalizeRetention({}),maintenanceStarted=false;
async function runMaintenance(){
  try{const compacted=await compactAcknowledgedCommands(db);if(compacted)console.log(`Data: dropped the file lists of ${compacted} acknowledged sync commands`);
    const summary=await cleanupData(db,{policy:retention,blobRoot:sourceSync.blobRoot,log:line=>console.error('Data:',line)});
    const n=Object.values(summary.deleted).reduce((a,b)=>a+b,0);if(n||summary.blobsDeleted)console.log(`Data: removed ${n} records (${Math.round(summary.bytes/1048576)} MB) and ${summary.blobsDeleted} blobs (${Math.round(summary.blobBytes/1048576)} MB)`);
    return summary;}
  catch(e){console.error('Data: cleanup failed',e.message);return {error:e.message};}
}
function startMaintenance(){if(maintenanceStarted)return;maintenanceStarted=true;const first=setTimeout(()=>void runMaintenance(),60000);first.unref();const daily=setInterval(()=>void runMaintenance(),24*3600000);daily.unref();}
const sourceSyncTimer=setInterval(()=>{if(registered)sourceSync.flush();if(!fsBlocked()&&!quitting)void sourceSync.watch.tick().catch(e=>console.error('Source sync observation failed:',e.code||e.message));},500);sourceSyncTimer.unref();
const heartbeat = setInterval(() => {if(ws?.readyState===1)ws.ping(String(nativeTurns?.marked||0));send({ type: 'heartbeat',link:linkView(),fsHealth:fsHealth.snapshot() });}, 15000);
const runtimeTimer = setInterval(() => { if (ws?.readyState === 1) void refreshRuntimes({ periodic: true }); }, RUNTIME_CHECK_MS);
await nativeTurns.recover();
connect();
const finishWorkerExit=createWorkerExit({close:()=>db.close(),blocked:fsBlocked});
async function shutdownWorker(exitCode=0) {
 if(quitting)return;
 return boundedShutdown({code:exitCode,refuse:()=>{quitting=true;armWorkerExitGuard();},exit:finishWorkerExit,cleanup:async()=>{
  fsHealth.close();clearInterval(fsRestartTimer);clearInterval(heartbeat);clearInterval(runtimeTimer);clearInterval(outboxTimer);
  clearInterval(sourceSyncTimer);sourceSync.watch.close();
  const closingWarm=warmSessions.closeAll();
  for(const controller of organizerControllers)controller.abort();
  for(const s of sessions.values())if(typeof s.stop==='function')void s.stop();
  await Promise.all([closingWarm,nativeTurns.stopAll()]);
  await new Promise(resolve=>setTimeout(resolve,1500));ws?.close();finishWorkerExit.close();
 }});
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void shutdownWorker());
fsHealth.start();
void runHealthChild(['cleanup',join(data,'diagnostics')]);
const fsRestartTimer=setInterval(()=>{
 if(quitting||fsHealth.state!=='restart_pending')return;
 const history=db.get('settings','fs-restarts')?.times||[],policy=restartAllowed({history});
 if(fsHealth.restart?.reason!==policy.reason){fsHealth.restart={reason:policy.reason};fsHealth.notify();}
 if(!policy.allowed)return;
 const idle=restartIdle({sessions:sessions.size,compacting:compacting.size,native:nativeTurns.turns.size+nativeTurns.closing.size,nativeOutbox:nativeTurns.outbox?.length||0,organizers:organizerRunning,sideAsks:sideAsks?.size||0,terminals:db.list('terminalSessions').filter(s=>!['released','cancelled'].includes(s.status)&&s.kind!=='native-turn').length,operations:sourceSync.inFlight.size+db.list('sourceSyncOperations').length,connected:!homeDisconnected,outbox:db.list('outbox').length,outboxWaitMs:performance.now()-fsHealth.restartAt});
 if(!idle)return;
 db.put('settings',{id:'fs-restarts',times:[...policy.recent,Date.now()]});void shutdownWorker(75);
},1000);fsRestartTimer.unref();
