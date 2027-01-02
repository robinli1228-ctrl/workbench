import {registrationDecision,closeType,HomeLinkRecovery} from './link-liveness.mjs';
import {compactRunInputs} from './run-input-archive.mjs';
import {ProjectSyncSetup} from './project-sync-setup.mjs';
import {isDeepStrictEqual} from 'node:util';
import {pageChanges,SlowOperations,cooperativeSlice,coalescedScheduler,httpOperation} from './home-performance.mjs';
import {fsFenced as fencedHealth,fileQuery as isFileQuery,updateFsHealth} from './worker-fs-health.mjs';
import {createHomeNativeTurns} from './native-turns-home.mjs';
import {DeviceTransportHome} from './device-transport-home.mjs';
import {mergeReportedRuntimes,expireRuntimeQuota} from './runtime-quota.mjs';
import {noteRoleCompaction,dueRoleCompactions,recordRoleCompaction} from './role-compaction.mjs';
import {createRemoteAccessSettings} from './remote-access-settings.mjs';
import { Readable } from 'node:stream';
import http from 'node:http';
import { sendBufferedResponse } from './http-response.mjs';
import { readFile, mkdir, writeFile, chmod, stat as statFile } from 'node:fs/promises';
import { resolve, dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { Store, terminal } from './store.mjs';
import {ProjectTeamCopy,projectCopyView} from './project-team-copy.mjs';
import {ConversationTasks} from './conversation-tasks.mjs';
import {GroupConversations,conversationNotes,conversationIdOf,conversationView,agentConversationInput,resolveConversationId,assertConversationRecord,groupConversationIdOfSession} from './group-conversations.mjs';
import {chatRoleFast,fastTurn,grokOwnModel} from './fast-replies.mjs';
import {assertAgentSender} from './agent-bridge.mjs';
import {freezeExecutionConfiguration,launchConfiguration,supportsMinimalInstructions,instructionProtocolIssue} from './execution-configuration.mjs';
import {validateCliCapacity,reservedTerminalSlots,registrationCapacity} from './device-capacity.mjs';
import { SessionTools } from './session-tools.mjs';
import { RoleSessions } from './role-sessions.mjs';
import {newTerminalBinding,publishNewTerminal} from './role-terminal.mjs';
import {RoleSwitches,roleSwitchView} from './role-switches.mjs';
import {RoleSwitchRuntime} from './role-switch-runtime.mjs';
import { ConversationContext } from './conversation-context.mjs';
import { renderRunPrompt,renderRunInputParts } from './run-context.mjs';
import { buildTeamContext, renderTeamContext } from './team-context.mjs';
import { Rooms } from './rooms.mjs';
import { CollaborationSessions, reviewView, reviewDocumentAllowed } from './collaboration-sessions.mjs';
import { SessionQueue, QueuePump, queueConfig, reassignRequest } from './session-queue.mjs';
import { renderBatch } from './session-queue-worker.mjs';
import { listRoleTemplates, saveRoleTemplate, restoreRoleTemplate } from './role-templates.mjs';
import { Coordinator } from './coordinator.mjs';
import { RoleCalls } from './role-calls.mjs';
import {callWithMentions,noteWithMentions} from './agent-calls.mjs';
import {RoleDiscussions} from './role-discussions.mjs';
import {supportsDiscussion} from './discussion-policy.mjs';
import {recentProjectArtifacts,recordedArtifactPath} from './run-artifacts.mjs';
import {RecentOutputs} from './recent-outputs-cache.mjs';
import {deviceAccessFor,normalizeDeviceAccess} from './device-access.mjs';
import {createDeviceOperations} from './device-operations-home.mjs';
import {silentRunDetail} from './run-processes.mjs';
import {pausedForUser} from './execution-workspace.mjs';
import {folderProjectIds,ownerBindings} from './shared-folder.mjs';
import {ProjectFiles} from './project-files.mjs';
import {MediaStreams,MEDIA_CACHE_CONTROL,cachedMediaAllowed} from './media-streams.mjs';
import {MediaCache} from './media-cache.mjs';
import { RoleSteering } from './role-steering.mjs';
import { queuedWaits, stampWaitSlots } from './coordination-wait.mjs';
import { queuedSenders } from './queue-senders.mjs';
import { WorkspaceStateFeed, workspaceScope, pageProjects, WORKSPACE_SUMMARY } from './workspace-state.mjs';
import { pageSummaries } from './workspace-summaries.mjs';
import { messageProgress, messageProgressView, reconcileCallResults } from './message-progress.mjs';
import { Deliveries, reviewDeliveryIssue } from './git-delivery.mjs';
import { visibleRuntimes, runtimeIssue } from './runtime-probe.mjs';
import { defaultPlatformPrompt, defaultSupervisorPrompt, normalizePlatformSettings, projectNotesText, updatePlatformPrompts, updateConversationOrganizer,updateMemoryOrganizer,legacyExecutionPrompt } from './platform-prompts.mjs';
import { PlatformMemory } from './platform-memory.mjs';
import { runtimeReportFresh } from './runtime-state.mjs';
import { ProjectSetup, validateLocalSupervisor, setupRules } from './project-setup.mjs';
import { roleWorkspace } from './project-repositories.mjs';
import { folderName,assertProjectReady } from './project-space.mjs';
import {folderAccessFor,nativeFolderAccess,FolderPreparations,runOpenablePath} from './folder-access.mjs';
import { CredentialStore, Hosting } from './hosting.mjs';
import { Plugins } from './plugins.mjs';
import { BuiltinPlugins } from './builtin-plugins.mjs';
import { ProjectAdmin } from './project-admin.mjs';
import { DeviceAdmin } from './device-admin.mjs';
import { WechatChannel } from './wechat-channel.mjs';
import { AssistantFiles } from './assistant-files.mjs';
import { PageLinks } from './page-links.mjs';
import { AssistantReports } from './assistant-reports.mjs';
import { guestTurn } from './assistant-matters.mjs';
import { AssistantActions } from './assistant-actions.mjs';
import { PlatformAssistant, isAssistantRun, namesAssistant, withoutAssistant, ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID } from './platform-assistant.mjs';
import { TokenUsage, createTokenUsageBackgroundCollector } from './token-usage.mjs';
import { AiOverview } from './ai-overview.mjs';
import { Attachments, AttachmentTransfers } from './attachments.mjs';
import { ExecutionPlans, schedulingRules } from './execution-plans.mjs';
import { History } from './history.mjs';
import { HistoryIndex } from './history-index.mjs';
import { archiveHistoricalReceipts, wakeCallOutcomes } from './result-receipts.mjs';
import {placeEarlierTurns} from './turn-calls.mjs';
import { wakeTaskReturns } from './task-return.mjs';
import { ScheduledJobs } from './scheduled-jobs.mjs';
import { ListOrders } from './list-orders.mjs';
import { ConnectionNotices } from './connection-notices.mjs';
import {ProactiveFollowup} from './proactive-followup.mjs';
import {CliRecoveryHome} from './cli-session-recovery-home.mjs';
import { TimerAgentActions } from './timer-agent.mjs';
import { PushNotifications } from './push-notifications.mjs';
import { inspectRunProgress } from './run-monitor.mjs';
import { dispatchStallChecks } from './stall-checks.mjs';
import { projectTerminalLock, nativeSessionProjectIds, nativeTerminalProject, terminalCommand, terminalLaunchView, TERMINAL_PREPARATION_TTL_MS } from './terminal-resume.mjs';
import { ProjectGitVersions } from './project-git-versions.mjs';
import {SourceSyncHome} from './source-sync-transport.mjs';
import {RepositoryDevices} from './project-repository-devices.mjs';
import {syncIndicator} from './sync-indicator.mjs';
import {dataStats,cleanupData,normalizeRetention} from './data-retention.mjs';
import {acceptSourceProvenance} from './source-sync-provenance.mjs';
import { tr, getLanguage, setLanguage, initLanguage, runWithLanguage } from './i18n.mjs';
import { roleResponsibility } from './role-definition.mjs';
import { resolveNodeKind } from './node-kind.mjs';
import {readSoftwareVersion} from './software-version.mjs';
import {SoftwareUpdates} from './software-updates.mjs';
import {giteeRepository} from './repository.mjs';

const base = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const softwareVersion=await readSoftwareVersion(base);
const softwareUpdates=new SoftwareUpdates({repository:softwareVersion.repository});
const data = resolve(process.env.DATA_DIR || join(base, '.data/home'));
initLanguage(data); // load the saved language (data/language.json) before any text is produced
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4317);
const apiToken = process.env.API_TOKEN || '';
const remoteAccessSettings=createRemoteAccessSettings({configFile:resolve(process.env.REMOTE_ACCESS_CONFIG||join(data,'remote-access','config.json')),homeOrigin:`http://${host==='::1'?'[::1]':host}:${port}`,
  plugin:{on:()=>builtinPlugins.on('remote-access'),set:enabled=>{builtinPlugins.set('remote-access',enabled);change();}}});
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !apiToken) throw new Error(tr('home.nonLoopbackListeningRequiresApi'));
await mkdir(data, { recursive: true, mode: 0o700 });
let workerToken = process.env.WORKER_TOKEN;
if (!workerToken) {
  const tokenFile = join(data, 'worker-token');
  try { workerToken = (await readFile(tokenFile, 'utf8')).trim(); }
  catch { workerToken = randomBytes(32).toString('hex'); await writeFile(tokenFile, workerToken, { mode: 0o600 }); }
  await chmod(tokenFile, 0o600);
}
const db = new Store(join(data, 'home.sqlite'));
const slowOperations=new SlowOperations();
// The global "pause remote execution" switch was removed; drop a stored flag so no install keeps a stale paused state around.
const storedSettings=db.get('settings','main');
/** Share link presets; the relay also refuses anything longer than 15 days. */
const SHARE_TTLS={'1h':3600000,'1d':86400000,'7d':7*86400000,'15d':15*86400000};
const shareText=(value,limit=200)=>typeof value==='string'&&value.trim()&&value.length<=limit?value.trim():null;
/** One group chat (project and sub-chat) or one session (device, CLI and session), with the title the guest page shows. */
function shareScope(input) {
  if(input?.kind==='group'){
    if(input.projectId===ASSISTANT_PROJECT_ID)throw new Error(tr('assistant.ownerOnly'));
    const projectId=shareText(input.projectId),conversationId=resolveConversationId(db,projectId,shareText(input.conversationId)||projectId);
    const title=new GroupConversations(db).list(projectId).find(c=>c.id===conversationId)?.title||'';
    return {kind:'group',projectId,conversationId,title:String(title).slice(0,120)};
  }
  if(input?.kind==='native'){
    const nodeId=shareText(input.nodeId),runtime=shareText(input.runtime,32),sessionId=shareText(input.sessionId),entryId=shareText(input.entryId);
    if(namesAssistant(db,[sessionId,entryId]))throw new Error(tr('assistant.ownerOnly'));
    if(!nodeId||!runtime||!(sessionId||entryId))throw new Error(tr('home.shareOptionsInvalid'));
    return {kind:'native',nodeId,runtime,...(sessionId?{sessionId}:{}),...(entryId?{entryId}:{}),title:shareText(input.title,120)||''};
  }
  throw new Error(tr('home.shareOptionsInvalid'));
}
const sameShareScope=(a,b)=>a?.kind===b.kind&&(b.kind==='group'?a.projectId===b.projectId&&a.conversationId===b.conversationId
  :a.nodeId===b.nodeId&&a.runtime===b.runtime&&(b.entryId?a.entryId===b.entryId:a.sessionId===b.sessionId));
if(storedSettings&&Object.hasOwn(storedSettings,'paused')){const {paused,...rest}=storedSettings;db.put('settings',rest);}
// The fixed role is now called Manager; a manager still carrying a former default name takes the new one in the same language,
// unless another role of the project already has that name (that role keeps it, and @name keeps reaching it).
for (const role of db.list('roles').filter(r => r.systemSupervisor && ['Supervisor', '\u603b\u7ba1'].includes(r.name))) {
  const name = role.name === 'Supervisor' ? 'Manager' : '\u4e3b\u7ba1';
  if (!db.listProject('roles', role.projectId).some(other => other.id !== role.id && other.name === name)) db.put('roles', { ...role, name });
}
for (const project of db.list('projects')) {
  if (!project.folderName) db.put('projects', { ...project, folderName:`project-${project.id.slice(0,8)}` });
}
// Workspace isolation is the unified security boundary; legacy roles no longer keep read-only or manual-approval policies at startup.
for (const role of db.list('roles')) {
  // A copied definition is an accepted exact snapshot, not an old preset awaiting migration.
  if(role.copyOperationId)continue;
  if (role.mode !== 'workspace-write' || role.autoApprove !== true || role.repositoryId || (role.systemSupervisor && !role.platformAssistant && role.instructions !== setupRules())) db.put('roles', { ...role, repositoryId:null, mode: 'workspace-write', autoApprove: true, ...(role.systemSupervisor && !role.platformAssistant ? {instructions:setupRules()} : {}) });
}
/** The fixed project supervisors always carry the platform setup rules in the current language (also refreshed when the language changes). */
function syncSupervisorInstructions() {
  const rules = setupRules();
  for (const role of db.list('roles')) {
    if (role.systemSupervisor && !role.platformAssistant && !role.copyOperationId && role.instructions !== rules) db.put('roles', { ...role, instructions: rules });
  }
  // The assistant's name is the platform's own word, in the page's language like the rest of it.
  for (const [kind, id] of [['roles', ASSISTANT_ROLE_ID], ['projects', ASSISTANT_PROJECT_ID]]) {
    const record = db.get(kind, id); if (record && record.name !== tr('assistant.name')) db.put(kind, { ...record, name: tr('assistant.name') });
  }
}
const fsFenced=nodeId=>fencedHealth(sockets.get(nodeId)?.fsHealth);
const rooms = new Rooms(db);rooms.fsFenced=fsFenced;
// A device link that drops while roles work there, and its recovery, are told in the group chat (no automatic retries).
const connectionNotices=new ConnectionNotices({db,change:()=>change(),online:id=>online(id)});
const projectTeamCopy=new ProjectTeamCopy({db,query:workerQuery,online:id=>online(id),change:()=>change()});
const attachments = new Attachments(db, join(data, 'attachments'));
rooms.attachments = attachments;
const attachmentTransfers=new AttachmentTransfers({db,attachments,query:workerQuery,online:id=>online(id),change:()=>ordinaryChange()});
const coordinator = new Coordinator(db);
const calls = new RoleCalls(db);
const discussions=new RoleDiscussions(db,{online:id=>online(id)});
const steering = new RoleSteering(db,calls);
// Full-text index of group-chat history (its own file, rebuildable); search falls back to scanning until it is built.
const historyIndex = new HistoryIndex({ store: db, path: join(data, 'history-index.sqlite') }).start();
const history = new History(db, { index: historyIndex });
const sessionTools = new SessionTools(db);
const collaborationSessions = new CollaborationSessions(db);
new SessionQueue(db).retire();
stampWaitSlots(db);

const conversationContext = new ConversationContext(db);
conversationContext.recover();
const platformMemory = new PlatformMemory(db);
platformMemory.recover();
for(const task of db.list('tasks').filter(task=>task.origin==='chat'&&task.status==='ready'&&task.contextState==='pending'))db.put('tasks',{...task,contextState:null});
const listOrders = new ListOrders(db);
const scheduledJobs = new ScheduledJobs(db,rooms,{query:(target,action,input,timeout)=>workerQuery(target,action,input,timeout),online:id=>online(id),change:()=>change()});
const proactiveFollowup=new ProactiveFollowup(db,rooms);
const timerAgent = new TimerAgentActions(db,scheduledJobs);
/** What the assistant tells the user by itself (assistant-reports.mjs); set once its parts exist. */
let assistantReports = null;
const pushNotifications = new PushNotifications({db,enabled:()=>builtinPlugins.on('push'),covers:item=>Boolean(assistantReports?.covers(item)),sessionTitle:(nodeId,runtime,sessionId)=>ownedNativeSession(nodeId,runtime,sessionId)?.title});
const executionPlans = new ExecutionPlans(db,calls,workerQuery,{
  request:(run,items)=>deliveries.request(run,{requestId:'planned-handoff',commit:items[0].commit,items,summary:tr('home.supervisorStageDeliveryContinueWith')}),
  receive:async(nodeId,repositories,records,projectId)=>{
    const prepared=[];for(const r of repositories)prepared.push({...r,credential:await hosting.auth(r.accountId,r.repoUrl)});
    return workerQuery({nodeId,projectId},'execution_receive',{repositories:prepared,deliveries:records},90000);
  }
});
const deliveries = new Deliveries(db);
db.transaction(()=>{
  discussions.recover();
  // Stuck waits from before the resume fix end explicitly here, so replaying results below cannot revive them.
  calls.reconcileStuckWaits();
  // Waits another role's steer froze before the steering fix are closed, not woken.
  calls.closeSteeredWaits();
  calls.recoverTerminalRuns();
  for (const run of db.list('runs').filter(r=>terminal.has(r.status))) rooms.complete(run);
  placeEarlierTurns(db);
  archiveHistoricalReceipts(db);
});
for (const run of db.activeRuns().filter(r => !terminal.has(r.status))) db.put('runs', { ...run, status: run.status === 'stopping' ? 'stopping' : 'reconciling' });
const sockets = new Map();
const reconnectingNodes = new Set();
/** Sessions-page takeover hook (src/native-turns-home.mjs). */
const nativeTurns=createHomeNativeTurns({db,fsFenced,dataDir:data,send:(nodeId,payload)=>{if(!reconnectingNodes.has(nodeId))send(sockets.get(nodeId),{...payload,language:getLanguage()});},online:id=>sockets.get(id)?.readyState===1&&!reconnectingNodes.has(id),change:()=>change(),output:session=>nativeOutput(session),silentFor:id=>Date.now()-(sockets.get(id)?.lastInboundAt??-Infinity),busy:(projectId,nodeId)=>sourceSync.busy(projectId,nodeId),sessionRecord:ownedNativeSession,onTurn:turn=>{pushNotifications.sessionTurn(turn);assistantReports?.sessionTurn(turn);},
  // A hosting account becomes the Basic-auth header for the session's own repository only: the account picked for the session,
  // or else the one whose space owns the folder's HTTPS remote. SSH remotes keep the device's key, a repository in nobody's
  // space gets no token, and a session set to the device's own credentials stays that way.
  workerQuery,gitCredential:async(settings,session)=>{
    if(settings?.hostingAccountId&&settings.repoUrl&&db.get('hostingAccounts',settings.hostingAccountId)){const auth=await hosting.auth(settings.hostingAccountId,settings.repoUrl);return auth?{...auth,repoUrl:settings.repoUrl}:null;}
    if(settings?.accountOptOut||!session||!db.list('hostingAccounts').length)return null;
    const repoUrl=settings?.remoteChecked?settings.repoUrl:await nativeSessionRemote(session);
    if(!/^https:\/\//i.test(repoUrl||''))return null;
    try{const id=hosting.match(repoUrl,{ownerOnly:true});const auth=id?await hosting.auth(id,repoUrl):null;return auth?{...auth,repoUrl}:null;}catch{return null;}
  }});
/** The session folder's remote (or that it has none), asked once from its device and remembered; the Git card refreshes it. */
async function nativeSessionRemote({nodeId,runtime,sessionId}){
  const record=ownedNativeSession(nodeId,runtime,sessionId),worker=db.get('workers',nodeId);
  if(!record?.workspace||!worker||!online(nodeId)||worker.capabilities?.workspaceGit!==1)return null;
  try{const git=await workerQuery({nodeId,projectId:record.roleBinding?.projectId},'native_workspace_git',{workspace:record.workspace,runtime,sessionId:record.sessionId||null,entryId:record.id||null},5000);
    return nativeTurns.turns.rememberRemote(nodeId,runtime,sessionId,git?.remoteUrl);}
  catch{return null;}
}
const viewers = new Set();
const queries = new Map();
let deviceTransport=null;
const cliRecovery=new CliRecoveryHome({db,query:workerQuery,online:id=>online(id),change:()=>{change();scheduleChatSoon();}});
rooms.nativeRecoveryReason=(task,checked)=>cliRecovery.scheduleReason(task,checked);
const workspaceFeed = new WorkspaceStateFeed(), guestFeed = new WorkspaceStateFeed();
const roleSwitches=new RoleSwitches(db);
const roleSwitchRuntime=new RoleSwitchRuntime({db,switches:roleSwitches,query:workerQuery,dispatch,change:()=>change(),
  stopRun:(runId,commandId)=>{const run=db.requestStop(runId,commandId);dispatch(run.nodeId);}});
const matches = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
let usageTimer=null,runOutputTimer=null;const runOutputs=new Map(),RUN_OUTPUT_EVENTS=new Set(['text','message','tool','log','task']);
// "change" makes every page re-read its state; a usage sample still waiting for its slow re-read is covered by this one.
const {immediate:change,ordinary:ordinaryChange}=pageChanges(()=>{clearTimeout(usageTimer);usageTimer=null;for (const r of viewers) r.write('event: change\ndata: {}\n\n');});
// A role's output steps (text, tool calls) only add to that run's live card: pages are told which runs grew, at most every
// 100 ms, and fetch just those runs' new events instead of re-reading and redrawing everything.
const flushRunOutputs=()=>{runOutputTimer=null;if(!runOutputs.size)return;
  const frame=`event: run-output\ndata: ${JSON.stringify({runs:[...runOutputs].map(([runId,seq])=>({runId,seq}))})}\n\n`;runOutputs.clear();
  for(const r of viewers)r.write(frame);};
const runOutput=(runId,seq)=>{runOutputs.set(runId,Math.max(seq,runOutputs.get(runId)||0));if(!runOutputTimer){runOutputTimer=setTimeout(flushRunOutputs,100);runOutputTimer.unref();}};
// The same for replies on the Sessions page: pages are told which sessions got something new, and one showing such a session
// reads its changed turns.
let nativeOutputTimer=null;const nativeOutputs=new Set();
const flushNativeOutputs=()=>{nativeOutputTimer=null;
  const frame=`event: native-output\ndata: ${JSON.stringify({sessions:[...nativeOutputs]})}\n\n`;nativeOutputs.clear();
  for(const r of viewers)r.write(frame);};
const nativeOutput=session=>{nativeOutputs.add(session);if(!nativeOutputTimer){nativeOutputTimer=setTimeout(flushNativeOutputs,100);nativeOutputTimer.unref();}};
// Token and context usage come with nearly every step and only feed counters: pages re-read for them at most every 5 seconds.
const usageChanged=()=>{if(!usageTimer){usageTimer=setTimeout(change,5000);usageTimer.unref();}};
// The assistant shows the user a chat or session. Every page of the owner hears it and one of them, the first to claim it, goes there:
// a page in view (the one the assistant is open on before others), else one in the background.
const pageOpens=new Map();
async function openOnPage(place){
  const id=randomUUID(),pages=()=>[...viewers].filter(r=>!r.guest);
  const claimed=new Promise(resolve=>pageOpens.set(id,()=>resolve(true))),within=ms=>Promise.race([claimed,new Promise(resolve=>setTimeout(resolve,ms,false))]);
  const tell=background=>{for(const r of pages())r.write(`event: open\ndata: ${JSON.stringify({id,background,...place})}\n\n`);};
  try{
    if(!pages().length)return false;
    tell(false);if(await within(1500))return true;
    tell(true);return await within(2500);
  }finally{pageOpens.delete(id);}
}
const send = (ws, payload) => { if (ws?.readyState === 1) ws.send(JSON.stringify(payload)); };
const online = id => sockets.get(id)?.readyState === 1&&!reconnectingNodes.has(id);
const sourceSync=new SourceSyncHome({db,data,diagnostics:slowOperations,online,socket:id=>online(id)?sockets.get(id):null,change:ordinaryChange,rooms,query:workerQuery,watchUpload:(nodeId,req)=>mediaStreams.watchUpload(nodeId,req)});
const projectSyncSetup=new ProjectSyncSetup({db,query:workerQuery,sourceSync,online,change});projectSyncSetup.recover();
const projectFiles=new ProjectFiles({db,online,query:workerQuery});
// wb device ls / read / write / run for roles and Sessions-page CLIs (src/device-operations-home.mjs).
const deviceOperation=createDeviceOperations({db,online,query:workerQuery,data});
const recentOutputs=new RecentOutputs({db,compute:(projectId,options)=>recentProjectArtifacts(db,projectId,workerQuery,online,projectFiles,options)});
// The media ticket key survives restarts, so a file version keeps its link (and the browser its cached copy) across them.
const mediaKeyFile=join(data,'media-ticket.key');
let mediaSecret;try{mediaSecret=Buffer.from((await readFile(mediaKeyFile,'utf8')).trim(),'base64');}catch{}
if(mediaSecret?.length!==32){mediaSecret=randomBytes(32);await writeFile(mediaKeyFile,mediaSecret.toString('base64'),{mode:0o600});}
await chmod(mediaKeyFile,0o600);
// Media bytes that came from a device are kept on Home by file version for 10 days (2 GB at most).
const mediaCache=new MediaCache({dir:join(data,'media-cache')});
const mediaStreams=new MediaStreams({db,online,secret:mediaSecret,cache:mediaCache,canReadCached:t=>cachedMediaAllowed(db,t),query:(target,action,payload,timeout)=>workerQuery(target,action,payload,timeout),onStall:(nodeId,reason)=>deviceTransport?.stalled(nodeId,reason),change:()=>change()});
const setup = new ProjectSetup(db, rooms, workerQuery, online, change);
const credentials = new CredentialStore(join(data, 'credentials'));
const hosting = new Hosting(db, credentials);
const plugins = new Plugins({ db, credentials });
// Settings → Plugins, the parts of Workbench itself: what was set up before there was a switch starts switched on.
const builtinPlugins = new BuiltinPlugins({ db, features: {
  'remote-access': { used: () => remoteAccessSettings.wasOn() },
  wechat: { used: async () => Boolean((await credentials.get('wechat'))?.token), switched: on => wechat.switched(on),
    // What came while it was off is read as such first, so it goes to the phone and not to WeChat.
    switching: on => { if (on) scanNews(); } },
  push: { used: () => Boolean(db.get('pushNotifications', 'config')?.url), switched: on => pushNotifications.switched(on) },
  'remote-desktop': { used: () => db.list('devices').some(device => device.desktopUser) || db.list('workers').some(worker => worker.remoteDesktopUrl) }
} });
await builtinPlugins.start();
const projectsAdmin = new ProjectAdmin(db, workerQuery, hosting, change);
const projectGitVersions = new ProjectGitVersions({db,query:workerQuery,hosting,online,change});
const repositoryDevices = new RepositoryDevices({db,admin:projectsAdmin,query:workerQuery,hosting,online,change,versions:projectGitVersions});
const devicesAdmin = new DeviceAdmin({ db, credentials, base, data, workerToken, change, online, homePort: port, reconnect:{
  hold:(id,held)=>{if(held)reconnectingNodes.add(id);else if(reconnectingNodes.delete(id))nativeTurns.turns.resumeQueues(id);},
  connection:id=>{const socket=sockets.get(id);return socket?.readyState===1?{id:socket,heartbeatAt:socket.lastHeartbeatAt||0}:null;},
  assertIdle:id=>{
    const worker=db.get('workers',id),usage=worker?.cliUsage;
    if(!usage||['active','retained','organizer','terminal'].some(key=>!Number.isFinite(usage[key])))throw new Error(tr('deviceAdmin.reconnectUnverified'));
    const taskNode=t=>t.executionBinding?.role?.nodeId||t.roleSnapshot?.nodeId||db.get('roles',t.assignedRoleId||t.roleId)?.nodeId;
    const native=db.db.prepare("SELECT 1 FROM records WHERE kind='nativeTurns' AND json_extract(data,'$.nodeId')=? AND coalesce(json_extract(data,'$.status'),'') NOT IN ('succeeded','failed','interrupted','cancelled','stopped','merged') AND NOT (json_extract(data,'$.status')='waiting' AND json_extract(data,'$.disconnectedAt') IS NOT NULL) LIMIT 1").get(id);
    if(Object.values(usage).some(n=>typeof n==='number'&&n>0)||(worker.warmSessions||[]).length||Number(worker.organizerBusy)>0
      ||dispatching.has(id)||db.activeRuns(id).length||native||db.chatTasks().some(t=>taskNode(t)===id)
      ||[...queries.values()].some(q=>q.nodeId===id)
      ||db.list('sourceSyncCommands').some(c=>c.nodeId===id&&c.status==='pending')
      ||db.list('terminalSessions').some(s=>s.nodeId===id&&!['released','cancelled','finished','expired'].includes(s.status))
      ||db.list('roleSwitches').some(s=>s.nodeId===id&&!s.steps?.released))throw new Error(tr('deviceAdmin.reconnectBusy'));
  }
} });
// Settings opt in only Home-owned reverse SSH routes; an unconfigured device keeps its original direct connection.
deviceTransport=new DeviceTransportHome({db,admin:devicesAdmin,credentials,change:()=>change()});
devicesAdmin.transport={options:id=>deviceTransport.options(id),started:(id,route)=>deviceTransport.started(id,route),failed:(id,route)=>deviceTransport.failed(id,route)};
const linkRecovery=new HomeLinkRecovery({admin:devicesAdmin,deviceFor:nodeId=>db.list('devices').find(d=>d.nodeId===nodeId)?.id,connection:nodeId=>sockets.get(nodeId)});
void devicesAdmin.startTunnels();
process.once('exit', () => devicesAdmin.stopTunnels());
setup.projectsAdmin = projectsAdmin;
const assistant = new PlatformAssistant({db,online,change,projects:projectsAdmin,refreshRuntimes:nodeId=>workerQuery({nodeId},'runtimes',null,25000),historyIndex,tasks:nativeTaskList,sessions:{find:findNativeSession,search:assistantSessions,read:readNativeSessionPage}});
const wechat = new WechatChannel({store:credentials,enabled:()=>builtinPlugins.on('wechat'),version:softwareVersion.version,onMessage:message=>assistantReports.receive(message),onChange:()=>change()});
assistantReports = new AssistantReports({db,rooms,channel:wechat,online,change:()=>change(),schedule:()=>scheduleChat(),watched:place=>pushNotifications.watched(place),notify:item=>pushNotifications.notify(item),
  sessionTitle:(nodeId,runtime,sessionId)=>ownedNativeSession(nodeId,runtime,sessionId)?.title,sessionQuestions:()=>pushNotifications.sessionQuestions(),
  answers:{run:answerRunQuestion,approval:respondApproval,session:(nodeId,id,input)=>nativeTurns.turns.answer(nodeId,id,input)},
  sendToSession:({nodeId,runtime,sessionId},{clientTurnId,text,relay='user'})=>nativeTurns.post(nodeId,{clientTurnId,runtime,sessionId,text,relay}),stopItem:matter=>assistantActions.stopItem(matter),rules:()=>assistant.view().rules||'',
  // What the user sends in WeChat becomes an attachment of the assistant's conversation, like an upload on the page.
  saveMedia:items=>Promise.all(items.map(async item=>{const {name,bytes}=await wechat.media(item);return (await attachments.upload(ASSISTANT_PROJECT_ID,Object.assign(Readable.from([bytes]),{headers:{'x-file-name':encodeURIComponent(name)}}))).id;}))});
const assistantFiles = new AssistantFiles({db,rooms,channel:wechat,query:workerQuery,say:(text,about)=>assistantReports.say(text,about),change:()=>change()});
const pageLinks = new PageLinks({dir:join(data,'page-links'),access:remoteAccessSettings});
/** A request of the page to this Home, for what the user has the assistant do: the same checks, queue and refresh. */
async function pageRequest(method,path,input){
  const response=await fetch(`http://${['0.0.0.0','::',''].includes(host)?'127.0.0.1':host.includes(':')?`[${host}]`:host}:${port}${path}`,{method,headers:{...(input===undefined?{}:{'content-type':'application/json'}),...(apiToken?{authorization:`Bearer ${apiToken}`}:{})},body:input===undefined?undefined:JSON.stringify(input),signal:AbortSignal.timeout(60000)});
  const result=await response.json().catch(()=>null);if(!response.ok)throw new Error(result?.error||`HTTP ${response.status}`);return result;
}
const assistantActions = new AssistantActions({db,api:pageRequest,findSession:findNativeSession,sessionModel:async entry=>(await readNativeSessionPage(entry))?.sessionConfiguration?.model||null,reports:assistantReports,assistant,
  post:(projectId,input)=>{const message=db.transaction(()=>rooms.post(projectId,input));scheduleChat();change();return message;},
  postSession:({nodeId,runtime,sessionId},input)=>nativeTurns.post(nodeId,{runtime,sessionId,...input}),show:openOnPage,settle:nodeId=>reconcileTerminals(nodeId)});
/** What the page may know of the assistant; the code to scan is read apart, only while it is shown. */
const assistantView = () => { const {login:_login,...channel}=wechat.view();return {...assistant.view(),tell:assistantReports.tell(),wechat:channel}; };
const tokenUsage = new TokenUsage(db,workerQuery,online,change);
const aiOverview = new AiOverview({db,online,query:workerQuery});
const usageRetry=createTokenUsageBackgroundCollector({collect:nodeId=>tokenUsage.collect(nodeId),online,getState:nodeId=>db.get('tokenUsageStates',nodeId)});
const collectUsage = nodeId => { if(db.get('workers',nodeId)?.capabilities?.tokenUsage===1) void usageRetry.run(nodeId); };

/** wb history --tasks for a Sessions-page CLI: the chat tasks of every project (or one), unfinished ones by default. */
function nativeTaskList(projects,{project,chat,status}) {
  if(status!==undefined&&!['todo','in_progress','done','cancelled','all'].includes(status))throw new Error(tr('wbCli.nativeHistoryUsage'));
  const chosen=project?projects.filter(p=>p.id===project||p.name===project):projects;
  if(!chosen.length)throw new Error(tr('wbCli.nativeHistoryProject',{projects:projects.map(p=>p.name).join(', ')||'-'}));
  const name=id=>id?db.get('roles',id)?.name||id:null,tasks=[];let chatFound=!chat;
  for(const p of chosen){
    const chats=new Map(new GroupConversations(db).list(p.id).map(c=>[c.id,c.title]));
    for(const t of db.listProject('conversationTasks',p.id)){
      if(status==='all'?false:status?t.status!==status:['done','cancelled'].includes(t.status))continue;
      const title=chats.get(t.conversationId)||null;if(chat&&t.conversationId!==chat&&title!==chat)continue;chatFound=true;
      const steps=t.plan?.steps||[];
      tasks.push({project:p.name,...(title?{chat:title}:{}),task:`T${t.number}`,title:t.title,status:t.status,owner:name(t.ownerRoleId),
        ...(steps.length?{step:`${Math.min(t.plan.currentStep+1,steps.length)}/${steps.length}`,stepsDone:steps.filter(s=>s.status==='done').length}:{}),updatedAt:t.updatedAt});
    }
  }
  if(!chatFound&&!chosen.some(p=>new GroupConversations(db).list(p.id).some(c=>c.id===chat||c.title===chat)))throw new Error(tr('wbCli.nativeHistoryChat',{chats:chosen.flatMap(p=>new GroupConversations(db).list(p.id).map(c=>c.title)).join(', ')||'-'}));
  // The most recently changed 200; count says how many there are.
  return {count:tasks.length,tasks:tasks.sort((a,b)=>String(a.updatedAt).localeCompare(String(b.updatedAt))).slice(-200)};
}

/** The user's answer to a role's question (labels or typed text per question id, or skip) goes to the Run's Worker once. */
function answerRunQuestion(id, { answers, skip = false, commandId } = {}) {
  const q = db.get('approvals', id), repeated = db.get('commands', commandId || '');
  if (repeated) {
    if (repeated.type !== 'question_answer' || repeated.approvalId !== id) throw new Error(tr('home.approvalCommandParameterConflict'));
    return q;
  }
  if (!q || q.status !== 'pending') throw new Error(tr('home.questionNoLongerWaiting'));
  if (!commandId || typeof skip !== 'boolean' || (!skip && (!answers || typeof answers !== 'object' || Array.isArray(answers)))) throw new Error(tr('home.invalidQuestionAnswer'));
  const known = new Set((q.questions || []).map(item => item.id)), clean = {};
  if (!skip) for (const [key, value] of Object.entries(answers)) {
    const list = [].concat(value).map(v => typeof v === 'string' ? v.trim().slice(0, 4000) : '').filter(Boolean);
    if (!known.has(key)) throw new Error(tr('home.invalidQuestionAnswer'));
    if (list.length) clean[key] = list.slice(0, 8);
  }
  if (!skip && !Object.keys(clean).length) throw new Error(tr('home.invalidQuestionAnswer'));
  const r = db.get('runs', q.runId);
  if (!r || !online(r.nodeId)) throw new Error(tr('home.nodeOfflineApprovalCannotBe'));
  if (terminal.has(r.status) || r.status === 'stopping') throw new Error(tr('home.executionHasEndedStopping'));
  db.transaction(() => {
    db.put('commands', { id: commandId, type: 'question_answer', nodeId: r.nodeId, runId: r.id, approvalId: q.id, answers: clean, skip, acked: false });
    db.put('approvals', { ...q, status: 'responding', answers: clean, skipped: skip, answeredAt: new Date().toISOString() });
  });
  dispatch(r.nodeId); change(); return db.get('approvals', q.id);
}

/** Validates a browser approval reply before it becomes an approval command for the Run's Worker. */
function respondApproval(approvalId, decision, commandId) {
  const a = db.get('approvals', approvalId), repeated = db.get('commands', commandId || '');
  if (repeated) {
    if (repeated.type !== 'approval' || repeated.approvalId !== approvalId || repeated.decision !== decision) throw new Error(tr('home.approvalCommandParameterConflict'));
    return a;
  }
  if (!a || a.kind === 'question' || a.status !== 'pending' || !Number.isFinite(Date.parse(a.expiresAt)) || Date.parse(a.expiresAt) < Date.now()) throw new Error(tr('home.approvalNoLongerValid'));
  if (!['accept', 'decline'].includes(decision) || !commandId) throw new Error(tr('home.invalidApprovalResult'));
  const r = db.get('runs', a.runId);
  if (!r || !online(r.nodeId)) throw new Error(tr('home.nodeOfflineApprovalCannotBe'));
  if (terminal.has(r.status) || r.status === 'stopping') throw new Error(tr('home.executionHasEndedStopping'));
  db.transaction(() => {
    db.put('commands', { id: commandId, type: 'approval', nodeId: r.nodeId, runId: r.id, approvalId: a.id, decision, acked: false });
    db.put('approvals', { ...a, status: 'responding' });
  });
  dispatch(r.nodeId); change(); return db.get('approvals', a.id);
}

/** Dispatch only registers the background organization request; the actual summary version and uncovered messages are frozen within the same transaction in startTask. */
function prepareChatContext(task) {
  conversationContext.enqueue(task.projectId,task.conversationId||task.projectId);
  if(!task.contextPrepared)db.put('tasks',{...task,contextPrepared:true,contextState:null,waitingReason:null});
}

/** Only unacknowledged commands are resent; the Worker returns the original result based on the stable command ID. */
const queuePump=new QueuePump(db,{send:(nodeId,payload)=>send(sockets.get(nodeId),payload),online:id=>online(id)&&sockets.get(id).workerReady,render:renderBatch,
  verify:b=>workerQuery({nodeId:b.workerId},'queue_verification',{batchId:b.id,runId:b.runId,projectId:b.projectId,roleId:b.roleId},10000)});
// A dispatch asked for while one runs for the same device runs again right after it, not at the next tick.
const dispatching=new Set(),dispatchAgain=new Set();
async function dispatch(nodeId) {
  if(!online(nodeId)||!sockets.get(nodeId).workerReady)return;
  if(dispatching.has(nodeId)){dispatchAgain.add(nodeId);return;}
  dispatching.add(nodeId);
  try {
  for (const c of db.pendingCommands().filter(c => c.nodeId === nodeId)) {
    if(fsFenced(nodeId)&&['launch','delivery_publish'].includes(c.type))continue;
    if(c.lastSentAt&&Date.now()-Date.parse(c.lastSentAt)<5000)continue;
    let run = db.get('runs', c.runId);
    if (!run) continue;
    // Historical launch receipts cannot execute again; reject them before native ownership reads or other admission work.
    if (c.type === 'launch' && (terminal.has(run.status) || run.status === 'stopping')) continue;
    // A sync writing a shared folder holds every project bound to it (shared-folder.mjs).
    const folder=folderProjectIds(db,run.projectId,nodeId);
    if(folder.some(id=>sourceSync.blocksDispatch(id,nodeId,c.type)))continue;
    if (['launch','delivery_publish'].includes(c.type) && projectTerminalLock(db,run.projectId,nodeId)) continue;
    const reviewIssue=reviewDeliveryIssue(db.get('workers',nodeId),db.get('deliveries',c.deliveryId||run.deliveryId||''));
    if(c.type==='delivery_publish'&&reviewIssue){
      const delivery=db.get('deliveries',c.deliveryId);
      if(delivery)db.put('deliveries',{...delivery,status:'blocked',error:reviewIssue});
      db.put('commands',{...c,acked:true});change();continue;
    }
    if(c.type==='launch') {
      const issue=reviewIssue||instructionProtocolIssue(run,db.get('workers',nodeId));
      if(issue||run.instructionProtocolIssue) {
        const task=db.get('tasks',run.taskId),previous=run.instructionProtocolIssue;
        run={...run,instructionProtocolIssue:issue};db.put('runs',run);
        if(task&&task.currentRunId===run.id&&(issue||task.waitingReason===previous))db.put('tasks',{...task,waitingReason:issue});
        if(issue!==previous)change();
      }
      if(issue)continue;
    }
    if(c.type==='launch'&&!c.firstSentAt&&run.minimalInstructions===undefined) {
      run={...run,minimalInstructions:supportsMinimalInstructions(run,db.get('workers',nodeId))?1:0};db.put('runs',run);
    }
    const minimal=run.minimalInstructions===1;
    if(c.type==='launch'&&!minimal&&run.roleSessionId&&!run.teamContext) {
      run={...run,teamContext:buildTeamContext(conversationView(reviewView(db,{projectId:run.projectId,roleId:run.roleId}),run),run,{online,forExecution:true})};
      db.put('runs',run);
    }
    const storedTask = run.inputTask||db.get('tasks', run.taskId);
    // Minimal turns get the execution rules once, from the Worker's executionInstructions; adding them here too repeated them.
    // Minimal turns follow the language pack the launch is sent in; legacy Workers keep the English wrapping.
    const promptLanguage=minimal?c.launchInput?.language??getLanguage():'en';
    const basePrompt=runWithLanguage(promptLanguage,()=>[run.contextPacket?renderRunPrompt(run.contextPacket,{minimal}):storedTask.prompt,minimal||run.switchOperationId?'':renderTeamContext(run.teamContext)].filter(Boolean).join('\n\n'));
    // Named parts let a current Worker put the message first and title each platform addition; older Workers use the prompt.
    const inputParts=minimal&&run.contextPacket&&!run.switchOperationId?runWithLanguage(promptLanguage,()=>renderRunInputParts(run.contextPacket)):null;
    const rulesText = runWithLanguage('en',()=>schedulingRules());
    // The timer line is matched in both languages; it is dropped for Workers without timer tools.
    const schedulingRulesText = db.get('workers',nodeId)?.capabilities?.timerTools===1 ? rulesText : rulesText.replace(/^(?:Use wb timer only when given an explicit wall-clock time or recurrence requirement; |\u53ea\u6709\u6536\u5230\u660e\u786e\u7684\u5899\u949f\u65f6\u95f4\/\u5468\u671f\u9700\u6c42\u624d\u7528 wb timer\uff1b).*\n/m,'');
    const supervisorInstructions=runWithLanguage('en',()=>!minimal&&!run.switchOperationId&&(!run.turnPurpose||run.turnPurpose==='task')&&run.roleSnapshot?.systemSupervisor && !run.roleSnapshot.platformAssistant ? tr('home.supervisorWorkingConventions', { supervisorPrompt: legacyExecutionPrompt(normalizePlatformSettings(db.get('settings', 'main')).supervisorPrompt,'supervisor'), schedulingRules: schedulingRulesText }):'');
    // New Workers put the fixed Supervisor conventions in the stable rules area; old Workers still receive the full original format, so rolling upgrades do not lose rules.
    const stableInstructions=db.get('workers',nodeId)?.capabilities?.stableInstructions===1;
    const task = c.launchInput?.task||{...storedTask,prompt:supervisorInstructions&&!stableInstructions?`${basePrompt}\n\n${supervisorInstructions}`:basePrompt,
      runtimeInstructions:stableInstructions?supervisorInstructions:'',...(inputParts?{inputParts}:{})};
    const storedProject = db.get('projects', run.projectId);
    const project = { ...storedProject, repoUrl: run.repositoryUrl ?? storedProject.repoUrl };
    const request = run.requestId ? db.get('coordinationRequests', run.requestId) : db.list('coordinationRequests').find(r => r.currentRunId === run.id);
    if (['launch', 'delivery_publish'].includes(c.type) && request?.status === 'cancelled') {
      if (c.type === 'delivery_publish') {
        const d = db.get('deliveries', c.deliveryId);
        if (d) db.put('deliveries', { ...d, status: 'cancelled', error: tr('home.sourceCallCancelled') });
        db.put('commands', { ...c, acked: true });
      }
      continue;
    }
    const dispatchSocket=sockets.get(nodeId);
    const gitCredentials = {};
    if (!run.switchOperationId && (c.type === 'launch' || c.type === 'delivery_publish' || run.deliveryId)) {
      const publishing = c.type === 'delivery_publish' ? db.get('deliveries', c.deliveryId) : null;
      try { for (const repo of (run.repositories || []).filter(r=>publishing?.purpose!=='review'||!publishing.items||publishing.items.some(item=>item.id===r.id))) gitCredentials[repo.id] = await hosting.auth(repo.accountId, repo.repoUrl); }
      catch (e) {
        if(c.type === 'delivery_publish') {
          const delivery=db.get('deliveries',c.deliveryId);
          if(delivery) db.put('deliveries',{...delivery,status:'blocked',error:e.message});
        } else { db.put('runs',{...run,status:'failed',error:e.message}); rooms.complete(db.get('runs',run.id)); }
        db.put('commands',{...c,acked:true}); change(); continue;
      }
    }
    const currentCommand=db.get('commands',c.id),currentRun=db.get('runs',run.id);
    if(!online(nodeId)||sockets.get(nodeId)!==dispatchSocket||!dispatchSocket.workerReady||!currentCommand||currentCommand.acked)continue;
    // Authentication yields to cancellation and reconnection. Never send the stale command/run snapshot afterwards.
    if(JSON.stringify(currentCommand)!==JSON.stringify(c)||JSON.stringify(currentRun)!==JSON.stringify(run))continue;
    const settings=normalizePlatformSettings(db.get('settings','main'));
    if(c.type==='launch'){
      const currentTask=db.get('tasks',run.taskId);
      const discussion=run.discussionDeliveryId?db.get('discussionDeliveries',run.discussionDeliveryId):null;
      const currentOwner=run.discussionDeliveryId?discussion?.processingRunId===run.id&&discussion.status==='dispatched':currentTask?.currentRunId===run.id;
      if(terminal.has(currentRun.status)||currentRun.status==='stopping'||!currentTask||!currentOwner||currentTask.status==='cancelled')continue;
    }
    if(['launch','delivery_publish'].includes(c.type)){
      const currentRequest=run.requestId?db.get('coordinationRequests',run.requestId):db.list('coordinationRequests').find(r=>r.currentRunId===run.id);
      if(currentRequest?.status==='cancelled'||folder.some(id=>sourceSync.blocksDispatch(id,nodeId,c.type))||projectTerminalLock(db,run.projectId,nodeId))continue;
    }
    const sentAt=new Date().toISOString(),platformPrompt=c.launchInput?.platformPrompt??(run.switchOperationId?'Maintenance only: read existing state; do not perform business actions.':minimal?settings.platformPrompt:legacyExecutionPrompt(settings.platformPrompt));
    // A launch keeps the language it was first sent in, so a re-send after a language change repeats the identical prompt.
    const language=c.launchInput?.language??getLanguage();
    const recorded={...c,firstSentAt:c.firstSentAt||sentAt,lastSentAt:sentAt,sendAttempts:(c.sendAttempts||0)+1,
      ...(c.type==='launch'?{launchInput:{task,platformPrompt,language}}:{})};
    db.put('commands',recorded);
    const {launchInput,...wireCommand}=recorded;
    // A first send carries the turn's frozen configuration, so a Worker that starts it straight away skips a round trip.
    // One that cannot be frozen now goes without; the Worker then asks and gets the reason.
    const executionConfiguration=launchConfiguration(db,{command:c,run,worker:db.get('workers',nodeId),
      report:error=>console.warn(JSON.stringify({event:'launch_configuration_not_shipped',runId:run.id,error:error.message}))});
    if(executionConfiguration)change();
    // The Worker never reads the run's stored snapshot; a re-send leaves it out instead of carrying it again.
    const wireRun={...run};delete wireRun.executionConfiguration;
    send(sockets.get(nodeId), { type: 'command', command: wireCommand, run:wireRun, task, request,...(folder.length>1?{folderProjectIds:folder}:{}),...(executionConfiguration?{executionConfiguration}:{}),
      gitCredentials,folderAccess:folderAccessFor(db,nodeId,`project:${run.projectId}`),
      delivery: (c.deliveryId || run.deliveryId) ? db.get('deliveries', c.deliveryId || run.deliveryId) : null,
      project: { ...project, root: run.projectRoot ?? project.root }, platformPrompt, language, questions: true,
      // Read when the turn is sent, so a switch also reaches the work already waiting.
      ...(c.type==='launch'&&!run.switchOperationId?fastTurn(db.get('workers',nodeId),run.roleSnapshot?.runtime,task.model,chatRoleFast(db,run,{...run.roleSnapshot,nodeId})):{}) });
  }
  } finally {dispatching.delete(nodeId);if(dispatchAgain.delete(nodeId))void dispatch(nodeId);}
}
/** Deployment identity stays separate from bound project versions and task input commits. */
function softwareInventory() {
  const workers=db.list('workers'),known=new Set(workers.map(w=>w.id));
  return [{id:'home',name:'Home',kind:'home',online:true,softwareVersion},
    ...workers.map(w=>({id:w.id,name:w.name||w.id,kind:w.nodeKind||resolveNodeKind(null,w.platform),online:online(w.id),lastSeen:w.lastSeen,softwareVersion:w.softwareVersion||null})),
    ...db.list('devices').filter(d=>!known.has(d.nodeId)).map(d=>({id:d.nodeId,name:d.name||d.nodeId,kind:'cloud',online:false,softwareVersion:null}))];
}
const workspaceProgress=new WeakMap();
function snapshot(scope=null) {
  // A workspace read takes one project's page summaries straight from SQLite; the unscoped form still returns full records.
  const page=scope?.projectId?pageSummaries(db,scope.projectId,scope.window):null;
  const runs=page?page.runs:db.list('runs'),tasks=page?page.tasks:db.list('tasks'),requests=page?page.requests:db.list('coordinationRequests');
  // Progress has no wall-clock dependency, but socket/reconnect and language changes must invalidate it even without a DB write.
  const progressKey=page?JSON.stringify([getLanguage(),[...sockets.keys()].filter(online).sort()]):null;
  let progress=page?workspaceProgress.get(page):null;
  if(!progress||progress.key!==progressKey){
    const progressView=messageProgressView({runs,tasks,requests}),launchCommands=page?page.launches:db.list('commands').filter(c=>c.type==='launch');
    const launches=new Map(launchCommands.map(c=>[c.runId,c])),continuationLaunches=new Map(launchCommands.toReversed().map(c=>[c.runId,c]));
    progress={key:progressKey,requests:requests.map(request=>{const {fingerprint,targetSnapshot,...r}=request;return {...r,messageProgress:messageProgress(progressView,request,online,launches.get(request.currentRunId)||null,continuationLaunches)};})};
    if(page)workspaceProgress.set(page,progress);
  }
  // Keep fixed supervisors separate from editable work roles.
  const projects=pageProjects(db),supervisorIds=new Map(projects.filter(p=>p.supervisorRoleId).map(p=>[p.id,p.supervisorRoleId]));
  return { [WORKSPACE_SUMMARY]:page?progress:null,version: tr('home.040ProjectWorkspace'), language: getLanguage(), capabilities: {nativeCatalogCache:1,roleSteering:2,groupSupplement:1,groupConversations:1,projectFolderShare:1,projectFolderBranch:1,projectTeamCopy:1,queueOrder:1,queuePause:1}, homePlatform: process.platform, builtinPlugins: builtinPlugins.list().filter(plugin=>plugin.enabled).map(plugin=>plugin.id), queuedWaits: queuedWaits(db), queuedSenders: queuedSenders(db,tasks), projects, assistant:assistantView(), projectCopies:db.list('projectCopyOperations').map(projectCopyView), conversations:projects.flatMap(p=>new GroupConversations(db).list(p.id)),  roles: db.list('roles').filter(r => !r.systemSupervisor), rooms: db.list('rooms'), workspaces: db.list('workspaces'), tasks, runs:page?[...runs,...page.otherActiveRuns]:runs,
    conversationRoleModels:page?db.listProject('conversationRoleModels',scope.projectId):db.list('conversationRoleModels'),
    // Page sessions with a fast choice, by the key the page uses; pushed with the state, so every open page shows a switch at once.
    nativeFast:Object.fromEntries(db.db.prepare("SELECT json_extract(data,'$.nodeId')||'/'||json_extract(data,'$.runtime')||'/'||json_extract(data,'$.sessionId') AS session,json_extract(data,'$.fast') AS fast FROM records WHERE kind='nativeSessionSettings' AND json_extract(data,'$.fast') IS NOT NULL").all().map(r=>[r.session,r.fast===1])),
    conversationRoleFast:page?db.listProject('conversationRoleFast',scope.projectId):db.list('conversationRoleFast'),
    supervisorRoles:db.list('roles').filter(r=>supervisorIds.get(r.projectId)===r.id&&r.systemSupervisor&&!r.archivedAt).map(({instructions,...r})=>({...r,responsibility:roleResponsibility(r)})),
    discussionThreads:db.list('discussionThreads'),discussionDeliveries:db.list('discussionDeliveries'),
    roleSwitches:db.list('roleSwitches').map(roleSwitchView),
    sessionQueues:Object.fromEntries(db.list('projects').filter(p=>db.listProject('collaborationSessions',p.id).length).map(p=>[p.id,new SessionQueue(db).status(p.id)])),
    cliRecoveries:db.unresolvedRecoveries().filter(r=>r.state!=='ready').map(({binding,fingerprint,...record})=>record),
    sourceSyncSummaries:db.list('projects').map(p=>{const conflicts=db.listProject('sourceSyncConflicts',p.id);return {id:p.id,projectId:p.id,enabled:sourceSync.sync.config(p.id).enabled,conflicts:conflicts.filter(c=>!['resolved','cancelled'].includes(c.status)).length,indicator:syncIndicator(db,p.id,{online,conflicts})};}),
    terminalSessions: db.openTerminalSessions().map(s=>terminalLaunchView({...s,roleId:s.roleId||(s.runId?db.get('runs',s.runId)?.roleId:null)})),
    attachmentTransfers:db.recentRecords('attachmentTransfers',200).map(({fingerprint,...t})=>t),
    hostingAccounts: db.list('hostingAccounts'), devices: db.list('devices').map(d => ({ ...d, tunnel:devicesAdmin.tunnelView(d.id),cooldown:deviceTransport?.fallbacks.get(d.id)||null,status: online(d.nodeId) ? 'online' : d.status })), repositoryOperations: db.list('repositoryOperations'),
    repositories: db.list('repositories'), repositoryWorkspaces: db.list('repositoryWorkspaces'), setupProposals: db.list('setupProposals'), projectGitVersions:db.list('projectGitVersions'),
    approvals: db.list('approvals'), settings: normalizePlatformSettings(db.get('settings', 'main')),
    promptDefaults: { platformPrompt: defaultPlatformPrompt(), supervisorPrompt: defaultSupervisorPrompt() },
    roleTemplates: listRoleTemplates(db), supervisors: db.list('supervisorConfigs'),
    executionPlans: db.list('executionPlans').map(({fingerprint,...p})=>p),
    chatQueuePauses:db.list('chatQueuePauses'),listOrders:listOrders.stamp(),
    roleSessions:db.list('roleSessions').filter(session=>!session.historyClearedAt).map(({nativeSession,...session})=>session),
    // Sidebar decoration only needs active native identities, never complete tool logs.
    nativeTurnExecutions:db.db.prepare("SELECT id,json_extract(data,'$.nodeId') AS nodeId,json_extract(data,'$.runtime') AS runtime,json_extract(data,'$.sessionId') AS sessionId,json_extract(data,'$.status') AS status FROM records INDEXED BY native_turn_live WHERE kind='nativeTurns' AND json_extract(data,'$.status') IN ('starting','running','waiting_user','stopping')").all(),
    scheduledJobs: db.list('scheduledJobs'),scheduledOccurrences:db.recentRecords('scheduledOccurrences',200),runReports:page?page.runReports:db.list('runReports'),runAlerts:db.openRunAlerts(),
    requests: progress.requests,
    deliveries: db.list('deliveries').map(({ fingerprint, ...r }) => r),
    workers: db.list('workers').map(w => ({ ...w, runtimes: visibleRuntimes(w.runtimes,db.get('workerConfigs',w.id)?.hiddenRuntimes), online: online(w.id) })) };
}
const chatScheduleErrors=new Map();
/** Keep bounded diagnostics without turning a bad persisted request into a process-wide restart loop. */
function chatScheduleError(error,requestId='') {
  const message=String(error?.message||error).slice(0,4000),key=`${requestId}:${message}`,at=Date.now();
  if(!chatScheduleErrors.has(key)||at-chatScheduleErrors.get(key)>=30000){
    console.error('Chat scheduling failed',requestId,message);
    chatScheduleErrors.delete(key);chatScheduleErrors.set(key,at);
    if(chatScheduleErrors.size>100)chatScheduleErrors.delete(chatScheduleErrors.keys().next().value);
  }
}
/** Timer, HTTP and Worker events share one pass; triggers during a yield coalesce into one follow-up. */
const chatScheduling=coalescedScheduler({run:scheduleChatTurn,onError:chatScheduleError});
function scheduleChat() { chatScheduling.request(); }
/** Event-driven wakes and the one-second fallback use the same coalescer. */
function scheduleChatSoon() { scheduleChat(); }
/** Scheduling issues executions only after Worker reconciliation, and rests between complete units after 200 ms. */
async function scheduleChatTurn() {
  const checkpoint=cooperativeSlice();
  const phase=async(name,fn)=>{await slowOperations.measureAsync(`scheduler.${name}`,fn);const wait=checkpoint();if(wait)await wait;};
  await slowOperations.measureAsync('scheduler.pass',async()=>{
    await phase('recovery',()=>{cliRecovery.tick();void roleSwitchRuntime.tick();});
    await phase('receipts',()=>{if(reconcileCallResults(db,calls))change();});
    await phase('jobs',()=>{
      try {if(scheduledJobs.tick())change();}catch(error){console.error(tr('home.scheduledJobCheckFailed'),error.message);}
      void executionPlans.advance().then(changed=>{if(changed)change();}).catch(error=>console.error(tr('home.executionStageAdvanceFailed'),error.message));
    });
    await phase('deliveries',()=>{for(const nodeId of deliveries.schedule())dispatch(nodeId);});
    await phase('adopt',async()=>{
      for(const candidate of db.chatTasks().filter(t=>!t.switchOperationId&&!t.requestId)){
        const wait=checkpoint();if(wait)await wait;
        const task=db.get('tasks',candidate.id);if(task&&['ready','in_progress'].includes(task.status)&&!task.switchOperationId&&!task.requestId)calls.adoptTask(task.id);
      }
    });
    await phase('waits',()=>{if(calls.expireWaits())change();});
    await phase('requests',async()=>{
      for(const candidate of db.schedulableRequests({currentOnly:true})){
        const wait=checkpoint();if(wait)await wait;
        const request=db.get('coordinationRequests',candidate.id);if(!request)continue;
        try {
          if(request.status==='waiting_call'&&!request.continuationRequestId)calls.resume(request.id);
          if(['queued','waiting_delivery'].includes(request.status)){
            const next=calls.reconcile(request.id);if(next?.status==='failed'&&next.admissionError)change();
          }
        }catch(error){chatScheduleError(error,request.id);}
      }
    });
    await phase('wakes',()=>{
      try {if(wakeCallOutcomes(db,(receipt,text)=>rooms.postSystemTask(receipt.projectId,{id:`outcome-${receipt.id.replace(/^rr:/,'')}`,conversationId:receipt.conversationId,
        roleId:receipt.ownerRoleId,text,source:{kind:'call_outcome',receiptId:receipt.id}})))change();}catch(error){console.error('Call outcome wake:',error.message);}
      try {if(wakeTaskReturns(db,(item,text)=>{const message=rooms.postSystemTask(item.projectId,{id:item.id,conversationId:item.conversationId,roleId:item.ownerRoleId,text,
        source:{kind:'task_return',conversationTaskId:item.conversationTaskId,runId:item.runId}}),request=calls.adoptTask(message.taskIds[0]);
        db.put('coordinationRequests',{...request,conversationTaskId:item.conversationTaskId,taskReturn:true});return message;}))change();}catch(error){console.error('Task return:',error.message);}
    });
    await phase('followup',()=>{try{if(proactiveFollowup.tick())change();}catch(error){console.error('Proactive follow-up:',error.message);}});
    await phase('compaction',()=>{try{if(dueRoleCompactions(db,{online:id=>online(id)&&sockets.get(id).workerReady,send:(nodeId,payload)=>send(sockets.get(nodeId),payload)}))change();}catch(error){console.error('Role compaction:',error.message);}});
    await phase('context',async()=>{
      for(const candidate of db.chatTasks(['ready'])){
        const wait=checkpoint();if(wait)await wait;
        const task=db.get('tasks',candidate.id);if(task?.status==='ready')prepareChatContext(task);
      }
    });
    await phase('rooms',async()=>{
      const scheduled=await rooms.scheduleCooperatively(id=>online(id)&&sockets.get(id).workerReady,checkpoint);
      for(const nodeId of scheduled.nodes)dispatch(nodeId);if(scheduled.changed)change();
    });
    await phase('dispatch',async()=>{
      for(const nodeId of new Set(db.pendingCommands().filter(c=>(!c.lastSentAt||Date.now()-Date.parse(c.lastSentAt)>=5000)).map(c=>c.nodeId))){
        const wait=checkpoint();if(wait)await wait;void dispatch(nodeId);
      }
    });
    // Queued work claims capacity first; background organization does not take a business role's waiting slot.
    await phase('organizers',()=>{
      const settings=normalizePlatformSettings(db.get('settings','main')),memoryConfig=settings.memoryOrganizer;
      // An organizer slot: the device is ready, offers the capability and has room beside running work and other organizers.
      const organizerSlot=(nodeId,capability)=>!fsFenced(nodeId)&&online(nodeId) && sockets.get(nodeId).workerReady && db.get('workers',nodeId)?.capabilities?.[capability]===1
        && db.activeRuns(nodeId).length+reservedTerminalSlots(db,nodeId)+(db.get('workers',nodeId)?.organizerBusy||0)<(db.get('workers',nodeId)?.capacity||1);
      void conversationContext.drainOne({
        config:settings.conversationOrganizer,
        // A memory batch holds its device's organizer slot from before its AGENTS.md read until the model answers.
        canRun:nodeId=>!(platformMemory.processing && memoryConfig.nodeId===nodeId) && organizerSlot(nodeId,'summaryBatches'),
        query:(snapshot,config)=>workerQuery({nodeId:config.nodeId},'conversation_summary',{snapshot,config},125000),change
      }).catch(error=>console.error(tr('home.backgroundConversationOrganizationFailed'),error.message));
      // Memory organizing runs once a day (or when asked), one batch at a time, after conversation organizing on a shared device.
      if(platformMemory.schedule(memoryConfig))change();
      void platformMemory.drainOne({
        config:memoryConfig,
        canRun:nodeId=>!conversationContext.processing && organizerSlot(nodeId,'memoryOrganizer'),
        query:(prompt,config)=>workerQuery({nodeId:config.nodeId},'memory_organize',{prompt,config},310000),
        agentsMd:projectAgentsMd,change
      }).catch(error=>console.error('Memory organizing:',error.message));
    });
  });
}
/** The project's own AGENTS.md from any online device holding its folder, so organizing does not repeat it; null when none is reachable. */
async function projectAgentsMd(projectId) {
  for(const binding of db.list('workspaces').filter(w=>w.projectId===projectId&&w.localRoot&&online(w.nodeId)&&db.get('workers',w.nodeId)?.capabilities?.nativeAgentsMd===1)) {
    try {const result=await workerQuery({nodeId:binding.nodeId,projectId},'native_agents_md',{workspace:binding.localRoot,stopAt:binding.localRoot,projectId},15000);if(typeof result?.content==='string')return result.content;}
    catch {}
  }
  return null;
}
/** A share-link guest (marked by the gateway) never reaches the assistant, which holds the highest rights on every device. */
const isGuest = req => Boolean(req.headers['x-workbench-guest']);
async function body(req, limit = 128000) {
  // Bytes are joined before decoding: a character split across two network chunks would otherwise turn into garbage.
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > limit * 4) throw new Error(tr('home.requestTooLarge')); chunks.push(chunk); }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.length > limit) throw new Error(tr('home.requestTooLarge'));
  const value = raw ? JSON.parse(raw) : {};
  if (isGuest(req) && namesAssistant(db, value)) throw new Error(tr('assistant.ownerOnly'));
  return value;
}
/** The page files Home serves, by URL path; also the set the service-worker fingerprint covers. */
function pageFileMap() {
  const files = { '/': 'index.html', '/platform-admin.js':'platform-admin.js', '/project-space.js':'project-space.js', '/token-usage.js':'token-usage.js', '/app-icon.png': 'app-icon.png', '/agent-codex.png':'agent-codex.png', '/agent-antigravity.png':'agent-antigravity.png', '/app.js': 'app.js', '/run-log-data.js':'run-log-data.js', '/room.js': 'room.js', '/markdown.js':'markdown.js', '/project-settings.js': 'project-settings.js', '/role-icons.js': 'role-icons.js', '/settings-page.js': 'settings-page.js', '/supervisor-settings.js':'supervisor-settings.js', '/elapsed.js':'elapsed.js', '/time-text.js':'time-text.js', '/send-state.js':'send-state.js', '/permission-scope.js':'permission-scope.js', '/project-setup.js':'project-setup.js', '/styles.css':'styles.css' };
  Object.assign(files,{'/history-view.js':'history-view.js','/scheduled-jobs.js':'scheduled-jobs.js','/git-version.js':'git-version.js','/document.html':'document.html','/document.js':'document.js','/manifest.webmanifest':'manifest.webmanifest','/sw.js':'sw.js','/app-icon-192.png':'app-icon-192.png'});
  files['/workspace-inspector.js']='workspace-inspector.js';
  files['/concurrent-writes.js']='concurrent-writes.js';
  files['/platform-memory.js']='platform-memory.js';
  files['/plugins.js']='plugins.js';
  files['/conversation-tasks.js']='conversation-tasks.js';
  files['/conversation-task-state.js']='conversation-task-state.js';
  files['/delivery-summary.js']='delivery-summary.js';
  files['/retired-commands.js']='retired-commands.js';
  files['/source-sync.js']='source-sync.js';
  files['/source-sync-audit.js']='source-sync-audit.js';
  files['/quota-state.js']='quota-state.js';
  files['/chat-card-state.js']='chat-card-state.js';
  files['/state-data.js']='state-data.js';
  files['/group-conversations.js']='group-conversations.js';files['/fast-replies.js']='fast-replies.js';files['/queue-route.js']='queue-route.js';files['/turn-calls.js']='turn-calls.js';files['/unread-marks.js']='unread-marks.js';
  files['/project-team-copy.js']='project-team-copy.js';
  files['/execution-progress.js']='execution-progress.js';
  files['/live-scene.js']='live-scene.js';
  files['/live-updates.js']='live-updates.js';
  files['/cli-recovery.js']='cli-recovery.js';
  files['/session-queue.js']='session-queue.js';
  files['/question-answer.js']='question-answer.js';
  files['/browser-token.js']='browser-token.js';
  files['/configuration-information.js']='configuration-information.js';
  files['/role-switch.js']='role-switch.js';
  files['/role-history.js']='role-history.js';
  files['/role-templates.js']='role-templates.js';
  files['/i18n.js']='i18n.js';
  files['/output-language.js']='output-language.js';
  files['/native-side-ask.js']='native-side-ask.js';
  files['/group-side-ask.js']='group-side-ask.js';
  files['/native-sessions.js']='native-sessions.js';
  files['/ask-card.js']='ask-card.js';
  files['/native-agent-switch.js']='native-agent-switch.js';
  files['/native-transcript.js']='native-transcript.js';
  files['/media.js']='media.js';files['/page-thumbnail.js']='page-thumbnail.js';
  files['/local-browser.js']='local-browser.js';
  files['/device-transport.js']='device-transport.js';
  files['/device-access.js']='device-access.js';
  files['/pasted-text.js']='pasted-text.js';
  files['/side-preview.js']='side-preview.js';
  files['/history-prompt.js']='history-prompt.js';
  files['/history-cache.js']='history-cache.js';
  files['/data-settings.js']='data-settings.js';
  files['/remote-access-settings.js']='remote-access-settings.js';
  files['/share-mode.js']='share-mode.js';
  files['/jump-to-bottom.js']='jump-to-bottom.js';
  files['/last-place.js']='last-place.js';
  files['/boot-cache.js']='boot-cache.js';
  files['/render-budget.js']='render-budget.js';
  files['/auto-save.js']='auto-save.js';
  files['/assistant.js']='assistant.js';
  files['/notification-settings.js']='notification-settings.js';
  files['/back-navigation.js']='back-navigation.js';
  files['/share-settings.js']='share-settings.js';
  files['/native-history-timeline.js']='native-history-timeline.js';
  files['/native-session-groups.js']='native-session-groups.js';
  files['/create-folder.js']='create-folder.js';
  files['/list-order.js']='list-order.js';files['/select-controls.js']='select-controls.js';files['/model-usage.js']='model-usage.js';
  files['/mention-input.js']='mention-input.js';
  files['/context-usage.js']='context-usage.js';files['/ai-overview.js']='ai-overview.js';files['/ai-robots.js']='ai-robots.js';files['/ai-robot-props.js']='ai-robot-props.js';
  files['/vendor/opencc-t2cn.js']='vendor/opencc-t2cn.js';
  files['/load-bar.js']='load-bar.js';
  files['/locales/zh.js']='locales/zh.js';
  files['/locales/native-takeover-zh.js']='locales/native-takeover-zh.js';
  return files;
}
/** One hash over every served page file (excluding the service worker itself), recomputed only when a file changes. */
let fingerprintCache = null;
async function staticFingerprint(files) {
  const names = [...new Set(Object.values(files))].filter(name => name !== 'sw.js').sort();
  const stamps = await Promise.all(names.map(async name => { try { const info = await statFile(join(base, 'public', name)); return `${name}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`; } catch { return `${name}:missing`; } }));
  const key = stamps.join('|');
  if (fingerprintCache?.key === key) return fingerprintCache.value;
  const hash = createHash('sha256');
  for (const name of names) { hash.update(name); try { hash.update(await readFile(join(base, 'public', name))); } catch {} }
  fingerprintCache = { key, value: hash.digest('hex').slice(0, 12) };
  return fingerprintCache.value;
}
function json(res, data, status = 200) { if (res.guest) data = withoutAssistant(db, data); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
/** Path checks and file reads are both done by the target Worker; Home does not probe the remote filesystem. */
function workerQuery(run, action, path, timeout = 10000) {
  if(fsFenced(run.nodeId)&&isFileQuery(action))throw Object.assign(new Error(tr('worker.fsStalled')),{code:'worker_fs_stalled'});
  if (!online(run.nodeId)) throw new Error(tr('home.executionNodeOfflineUnableRead'));
  if(action==='execution_receive')for(const delivery of path?.deliveries||[]){
    const issue=reviewDeliveryIssue(db.get('workers',run.nodeId),delivery);if(issue)throw new Error(issue);
  }
  const id = randomUUID();
  return new Promise((resolveQuery, reject) => {
    const timer = setTimeout(() => { queries.delete(id); reject(new Error(tr('home.nodeQueryTimedOut')));void deviceTransport?.stalled(run.nodeId,'node_query_timeout'); }, timeout);
    queries.set(id, { nodeId: run.nodeId,readProtocol:['source_inspect','source_read','read_query'].includes(action),resolve: value => { clearTimeout(timer); resolveQuery(value); }, reject: e => { clearTimeout(timer); reject(e); } });
    const projectId=['source_read','source_inspect','read_query'].includes(action)?path?.source?.projectId||run.projectId:run.projectId||path?.projectId;
    const folderAccess=projectId&&['native_agents_md','native_agents_md_write','timer_check'].includes(action)?folderAccessFor(db,run.nodeId,`project:${projectId}`):(action.startsWith('native_')||action.startsWith('media_')&&path?.runtime)?nativeFolderAccess(db,run.nodeId,path?.runtime,path?.sessionId,path?.entryId)||folderAccessFor(db,run.nodeId,projectId?`project:${projectId}`:path?.managedProjectIds?.length===1?`project:${path.managedProjectIds[0]}`:null):folderAccessFor(db,run.nodeId,projectId?`project:${projectId}`:null);
    send(sockets.get(run.nodeId), { type: 'query', id, runId: run.id, projectId,folderAccess,action, path, language: getLanguage() });
  });
}
/** Human creation only: preparation is not authorization; activate in the binding transaction. */
async function prepareFolderBinding(nodeId,scope,path,operationId){
 const worker=db.get('workers',nodeId);
 if(resolveNodeKind(worker?.nodeKind,worker?.platform)!=='local'||worker?.capabilities?.localFolderSelection!==1)throw Error('Upgrade the local Worker to select this folder');
 const bindings=[...db.list('workspaces'),...db.list('repositoryWorkspaces')].filter(b=>b.nodeId===nodeId).map(b=>({projectId:b.projectId,localRoot:b.localRoot}));
 return workerQuery({nodeId},'folder_grant_prepare',{scope,path,operationId,bindings});
}
function activateFolderBinding(grant){if(grant)db.put('folderGrants',{id:`${grant.nodeId}:${grant.scope}`,nodeId:grant.nodeId,scope:grant.scope,grant,status:'active'});}
const folderPreparations=new FolderPreparations({db,prepare:input=>prepareFolderBinding(input.nodeId,input.scope,input.path,input.operationId),cancel:input=>workerQuery({nodeId:input.nodeId},'folder_grant_cancel',input)});
/** Default/remote creation keeps its original path; only explicit local preparations need compensation. */
const withFolderPreparation=(input,apply)=>input?folderPreparations.run(input,apply):apply(null);
/** Stop issuing authorization immediately; Worker cleanup affects only this receipt, not any files. */
async function cancelFolderBinding(row){
 if(!row)return;
 if(db.get('folderGrants',row.id)?.grant?.id===row.grant.id)db.put('folderGrants',{...row,status:'revoked'});
 if(online(row.nodeId))try{await workerQuery({nodeId:row.nodeId},'folder_grant_cancel',{id:row.grant.id,scope:row.scope});}catch{/* Home has revoked it; subsequent requests carry no authorization. */}
}
const terminalRefreshes=new Map();
/** Standalone native terminals reserve a device slot without inventing a collaboration project. */
const terminalScopeExists=projectId=>Boolean(db.get('projects',projectId)||db.listProject('terminalSessions',projectId).some(s=>['native','native-turn'].includes(s.kind)&&projectId===`native-tui:${s.id}`));
/** Only the Worker can inspect remote PIDs; unknown/offline checks retain the lock and released receipts wake the original queue. */
function refreshProjectTerminals(projectId,{automatic=false}={}) {
  const key=`${projectId}:${automatic?'auto':'manual'}`;
  if(terminalRefreshes.has(key))return terminalRefreshes.get(key);
  const operation=(async()=>{
    if(!terminalScopeExists(projectId))throw new Error(tr('store.projectNotFound'));
    let changed=false;
    const claims=db.listProject('terminalSessions',projectId).filter(s=>{
      if(['released','cancelled'].includes(s.status))return false;
      if(!automatic)return true;
      const worker=db.get('workers',s.nodeId),expired=Date.now()-Date.parse(s.createdAt)>=TERMINAL_PREPARATION_TTL_MS;
      // Older Workers revoke unused links immediately, so never send them a fresh reservation automatically.
      return online(s.nodeId)&&worker?.capabilities?.terminalControl===1&&(s.status!=='preparing'||expired)&&(worker.capabilities.terminalAutoReturn===1||expired);
    }),groups=new Map(),results=[];
    for(const claim of claims){const group=groups.get(claim.nodeId)||[];group.push(claim);groups.set(claim.nodeId,group);}
    await Promise.all([...groups].map(async([nodeId,members])=>{
      let checked;
      try{
        if(!online(nodeId))throw new Error(tr('terminalControl.offline'));
        if(db.get('workers',nodeId)?.capabilities?.terminalControl!==1)throw new Error(tr('terminalControl.upgrade'));
        const reply=await workerQuery({nodeId},'terminal_check',{projectId,nodeId,automatic,claims:members.map(({id,projectId,nodeId})=>({id,projectId,nodeId}))},20000);
        checked=reply.results;
        if(!Array.isArray(checked)||checked.length!==members.length||members.some(s=>!checked.some(c=>c.id===s.id&&['released','active','unknown',...(automatic?['prepared']:[])].includes(c.processState)&&c.checkedAt)))throw new Error(tr('terminalControl.stopPending'));
      }catch(error){checked=members.map(s=>({id:s.id,processState:'unknown',checkedAt:new Date().toISOString(),reason:error.message}));}
      for(const result of checked){db.transaction(()=>{const current=db.get('terminalSessions',result.id);if(!current||current.projectId!==projectId||current.nodeId!==nodeId||['released','cancelled'].includes(current.status))return;
        const next={...current,processState:result.processState,processError:result.reason||null,
          ...(result.processState==='released'?{status:'released',releasedAt:result.checkedAt}:result.processState==='active'?{status:result.status==='stopping'?'stopping':'active'}:{})};
        const transition=next.status!==current.status||next.processState!==current.processState||next.processError!==current.processError;
        if(transition)changed=true;
        if(transition||!automatic||!current.lastCheckedAt||Date.parse(result.checkedAt)-Date.parse(current.lastCheckedAt)>=60000)
          db.put('terminalSessions',{...next,lastCheckedAt:result.checkedAt});
        if(result.catalogEntry?.id&&result.catalogEntry.id===current.catalogEntryId){
          const cached=db.get('nativeCatalogEntries',result.catalogEntry.id),entry={...cached,...result.catalogEntry,nodeId};
          if(cached?.nodeId===nodeId&&!isDeepStrictEqual(cached,entry)){db.put('nativeCatalogEntries',entry);changed=true;}
        }
      });results.push({...result,nodeId});}
    }));
    if(changed||!automatic)change();
    if(results.length||!automatic)scheduleChat();
    return {results,released:results.filter(s=>s.processState==='released').length,active:results.filter(s=>s.processState==='active').length,unknown:results.filter(s=>s.processState==='unknown').length};
  })().finally(()=>terminalRefreshes.delete(key));
  terminalRefreshes.set(key,operation);return operation;
}
/** Reconcile without a browser: process proofs survive disconnects and wake only the original queue after release. */
function reconcileTerminals(nodeId) {
  const projects=new Set(db.list('terminalSessions').filter(s=>!['released','cancelled'].includes(s.status)&&(!nodeId||s.nodeId===nodeId)).map(s=>s.projectId));
  return Promise.all([...projects].filter(terminalScopeExists).map(id=>refreshProjectTerminals(id,{automatic:true}))).then(()=>folderPreparations.cleanup(nodeId)).catch(error=>console.error('Terminal reconciliation failed:',error.message));
}
const nativeCatalogRecords=(nodeId,runtime)=>db.list('nativeCatalogEntries').filter(entry=>entry.nodeId===nodeId&&entry.runtime===runtime);
const nativeCatalogItem=entry=>({deviceAccess:normalizeDeviceAccess(entry.deviceAccess),id:entry.id,entryId:entry.id,nodeId:entry.nodeId,runtime:entry.runtime,sessionId:entry.sessionId||null,title:entry.title,createdAt:entry.createdAt,modifiedAt:entry.modifiedAt||entry.createdAt,historyRevision:entry.historyRevision||null,workspace:entry.workspace||null,origin:'dialog',status:entry.status||'awaiting_native_id',hasHistory:entry.hasHistory===true,previewAvailable:entry.previewAvailable===true,canReopen:entry.status==='draft',canResume:entry.hasHistory===true&&!['active','prepared'].includes(entry.status),exactLastScan:entry.exactLastScan||null});
function managedNativeSessions(nodeId,runtime){
  const items=new Map();for(const session of db.list('roleSessions')){
    if(session.nodeId!==nodeId||session.runtime!==runtime||session.historyClearedAt||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/.test(session.nativeSessionId||''))continue;
    const role=db.get('roles',session.roleId),project=db.get('projects',session.projectId),title=[project?.name,role?.name].filter(Boolean).join(' · ')||session.nativeSessionId;
    const previous=items.get(session.nativeSessionId),binding={projectId:session.projectId,conversationId:groupConversationIdOfSession(session),roleId:session.roleId,createdAt:session.createdAt||null,generation:session.generation||0};
    const ambiguous=previous&&(previous.ambiguous||previous.roleBinding.projectId!==binding.projectId||previous.roleBinding.roleId!==binding.roleId||previous.roleBinding.conversationId!==binding.conversationId);
    if(previous&&String(previous.createdAt||'')>String(session.createdAt||'')){if(ambiguous){previous.ambiguous=true;previous.roleBinding=null;}continue;}
    items.set(session.nativeSessionId,{sessionId:session.nativeSessionId,title,workspace:session.workspace||session.workspaceRoot||null,createdAt:session.createdAt||null,roleBinding:ambiguous?null:binding,ambiguous:Boolean(ambiguous)});
  }return [...items.values()].sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))||a.sessionId.localeCompare(b.sessionId));
}
/** A saved takeover is explicit provenance; a matching title or project folder is not. */
function adoptedNativeSessions(nodeId,runtime){
  // Clearing a role hides its old native association, including released takeover aliases, not its audit records.
  const cleared=new Set(db.db.prepare("SELECT json_extract(data,'$.nativeSession.id') AS id FROM records WHERE kind='runs' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.nativeSession.runtime')=? AND json_extract(data,'$.historyClearedAt') IS NOT NULL").all(nodeId,runtime).map(row=>row.id));
  const records=new Map();for(const claim of db.list('terminalSessions')){
    const sessionId=claim.sessionId||claim.nativeSession?.id;
    if(claim.nodeId!==nodeId||!['native','native-turn'].includes(claim.kind)||(claim.runtime||claim.nativeSession?.runtime)!==runtime||!sessionId||cleared.has(sessionId)||claim.status==='cancelled')continue;
    const previous=records.get(sessionId);
    records.set(sessionId,{runtime,sessionId,workspace:claim.workspace||previous?.workspace||null,createdAt:previous?.createdAt||claim.createdAt});
  }return [...records.values()];
}
/** Resolve browser reads solely from Home's saved Workbench ownership, before contacting a Worker. */
function ownedNativeSession(nodeId,runtime,sessionId){
  return nativeCatalogRecords(nodeId,runtime).find(r=>r.sessionId===sessionId)||managedNativeSessions(nodeId,runtime).find(r=>r.sessionId===sessionId)||adoptedNativeSessions(nodeId,runtime).find(r=>r.sessionId===sessionId)||null;
}
/** One session by its own ID (or its entry's), wherever Workbench knows it from; null when it is not registered. */
function findNativeSession(id){
  if(typeof id!=='string'||!id)return null;
  const own=db.list('nativeCatalogEntries').find(e=>e.sessionId===id||e.id===id);if(own)return own;
  const session=db.list('roleSessions').find(s=>s.nativeSessionId===id&&!s.historyClearedAt),claim=session?null:db.list('terminalSessions').find(s=>(s.sessionId||s.nativeSession?.id)===id);
  const nodeId=session?.nodeId||claim?.nodeId,runtime=session?.runtime||claim?.runtime||claim?.nativeSession?.runtime;
  const found=nodeId&&runtime?ownedNativeSession(nodeId,runtime,id):null;
  return found?{...found,nodeId,runtime}:null;
}
/** One page of a session's transcript as the Sessions page reads it. */
async function readNativeSessionPage(entry,cursor=null){
  const {nodeId,runtime,sessionId}=entry,stored=()=>nativeTurns.switches.historyPage({nodeId,runtime,sessionId},{cursor:cursor?.startsWith('home-turns:')?cursor:null});
  if(cursor?.startsWith('home-turns:'))return stored()||{messages:[]};
  if(!online(entry.nodeId))throw new Error(tr('assistant.sessionUnreadable',{device:db.get('workers',entry.nodeId)?.name||entry.nodeId}));
  const page=await workerQuery({nodeId},'native_session',{runtime,sessionId,scope:'all',record:entry,managedSessions:[],adoptedSessions:[],historyPage:true,toolPreview:db.get('workers',nodeId)?.capabilities?.nativeToolDetails===1,cursor},30000);
  // A CLI whose transcript cannot be read leaves the turns Home kept itself.
  return page?.previewAvailable===false?stored()||page:page;
}
/** wb history --sessions: sessions whose text has the words, or the latest ones the Sessions page created (their time comes
 * from the last catalog read and the newest page turns, so listing them asks no device). */
async function assistantSessions({query,device,cli,limit=20}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||query.length>200||cli!==undefined&&!['codex','claude','grok','agy'].includes(cli))throw new Error(tr('assistant.historyUsage'));
  const workers=db.list('workers'),chosen=device?workers.filter(w=>w.id===device||w.name===device):workers,name=id=>db.get('workers',id)?.name||id;
  if(!chosen.length)throw new Error(tr('wbCli.deviceUnknown',{device,devices:workers.map(w=>w.name||w.id).join(', ')||'-'}));
  if(query){
    const found=await searchNativeSessions({query,tool:cli||'all',devices:chosen.map(w=>w.id)}),skipped=found.devices.filter(d=>d.state!=='ok').map(d=>`${d.name||d.nodeId}: ${d.state}`);
    return {count:found.sessions.length,sessions:found.sessions.slice(0,limit).map(({item,count,hits})=>({title:item.title,id:item.sessionId||item.id,device:name(item.nodeId),cli:item.runtime,folder:item.workspace||null,hits:count,
      found:hits.filter(hit=>hit.snippet).map(hit=>({from:hit.role,at:hit.at,text:hit.snippet}))})),...(skipped.length?{notSearched:skipped}:{})};
  }
  const ids=new Set(chosen.map(w=>w.id)),turns=new Map(db.db.prepare("SELECT json_extract(data,'$.sessionId') AS id,json_extract(data,'$.updatedAt') AS at FROM records WHERE rowid IN (SELECT rowid FROM records WHERE kind='nativeTurns' ORDER BY rowid DESC LIMIT 300) ORDER BY rowid").all().map(row=>[row.id,row.at]));
  const rows=db.list('nativeCatalogEntries').filter(e=>ids.has(e.nodeId)&&(!cli||e.runtime===cli)&&e.sessionId).map(e=>({title:e.title,id:e.sessionId,device:name(e.nodeId),cli:e.runtime,folder:e.workspace||null,lastActiveAt:[e.modifiedAt,e.createdAt,turns.get(e.sessionId)].filter(Boolean).sort().at(-1)||null}));
  return {count:rows.length,sessions:rows.sort((a,b)=>String(b.lastActiveAt).localeCompare(String(a.lastActiveAt))).slice(0,limit)};
}
/** Each online device searches its registered sessions in its own index; null devices: all. */
async function searchNativeSessions({query,tool='all',devices:wanted=null}){
  const devices=await Promise.all(db.list('workers').filter(w=>!w.removedAt&&(!wanted||wanted.includes(w.id))).map(async worker=>{
    const base={nodeId:worker.id,name:worker.name};
    if(!online(worker.id))return {...base,state:'offline'};
    if(worker.capabilities?.nativeSearch!==1)return {...base,state:'unsupported'};
    // Every installed CLI keeps the device's index complete; results cover the signed-in ones.
    const runtimes=['codex','claude','grok','agy'].filter(runtime=>(worker.runtimes||[]).some(r=>r.type===runtime&&r.installed!==false&&r.supported!==false));
    const shown=runtimes.filter(runtime=>(tool==='all'||tool===runtime)&&(worker.runtimes||[]).some(r=>r.type===runtime&&r.available&&r.supported!==false));
    const lists=Object.fromEntries(runtimes.map(runtime=>[runtime,{managedSessions:managedNativeSessions(worker.id,runtime),adoptedSessions:adoptedNativeSessions(worker.id,runtime)}]));
    try{
      const result=await workerQuery({nodeId:worker.id},'native_search',{query,scope:'all',runtimes,shown,lists},45000);
      return {...base,state:'ok',searched:result.searched||0,progress:result.progress??1,more:Boolean(result.more),sessions:(result.sessions||[]).map(entry=>({...entry,item:{...entry.item,nodeId:worker.id}}))};
    }catch(error){return {...base,state:'error',error:error.message};}
  }));
  const sessions=devices.flatMap(device=>device.sessions||[]).sort((a,b)=>String(b.hits[0]?.at||'').localeCompare(String(a.hits[0]?.at||'')));
  return {query,devices:devices.map(({sessions:_sessions,...device})=>device),sessions};
}
/** The sessions created here on one device for one CLI: Home's saved copy at once, or as the device has them now. */
async function createdNativeSessions(nodeId,runtime,{cached=false}={}){
  const decorate=items=>nativeTurns.switches.decorateCatalog(nodeId,items);
  // First paint reads registered Home entries; normal Worker verification still enforces file access.
  if(cached){
    const items=nativeCatalogRecords(nodeId,runtime).map(nativeCatalogItem).sort((a,b)=>String(b.modifiedAt||b.createdAt||'').localeCompare(String(a.modifiedAt||a.createdAt||'')));
    return {items:decorate(items.slice(0,100)),cached:true,partial:items.length>100,offline:!online(nodeId)};
  }
  if(!online(nodeId))return {items:decorate(nativeCatalogRecords(nodeId,runtime).map(nativeCatalogItem)),partial:false,offline:true};
  const result=await workerQuery({nodeId},'native_sessions',{runtime,sessionId:null,scope:'created',record:null,managedSessions:[],adoptedSessions:[]},30000);
  cacheNativeCatalog(result.items,nodeId,runtime);
  const merged=new Map(nativeCatalogRecords(nodeId,runtime).map(entry=>[entry.id,nativeCatalogItem(entry)]));
  for(const item of result.items||[])merged.set(item.entryId||item.id,nativeCatalogAccess(item));
  return {...result,items:decorate([...merged.values()])};
}
/** Cross-device access lives only in Home's copy of an entry; the Worker's list does not carry it. */
const nativeCatalogAccess=item=>({...item,deviceAccess:normalizeDeviceAccess(db.get('nativeCatalogEntries',item.entryId||item.id||'')?.deviceAccess)});
function cacheNativeCatalog(items,nodeId,runtime){
  db.transaction(()=>{for(const item of items||[]){if(item.origin!=='dialog'||item.nodeId!==nodeId||item.runtime!==runtime||!item.entryId)continue;const current=db.get('nativeCatalogEntries',item.entryId);if(current?.nodeId!==nodeId||current.runtime!==runtime)continue;const next={...current,sessionId:item.sessionId||null,title:item.title,workspace:item.workspace||current.workspace,status:item.status,hasHistory:item.hasHistory===true,previewAvailable:item.previewAvailable===true,exactLastScan:item.exactLastScan||current.exactLastScan||null,modifiedAt:item.modifiedAt||current.modifiedAt,historyRevision:item.historyRevision||null};
    // The list is read again and again; an entry is written only when something about it changed.
    if(JSON.stringify(next)!==JSON.stringify(current))db.put('nativeCatalogEntries',next);}});
}
/** Stopping is an explicit human action, scoped to the saved lease rather than arbitrary browser-supplied PIDs. */
async function returnTerminal(claim,action) {
  let result;
  if(action==='stop'){
    if(db.get('workers',claim.nodeId)?.capabilities?.terminalControl!==1)throw new Error(tr('terminalControl.upgrade'));
    result=await workerQuery(claim,'terminal_stop',{id:claim.id,projectId:claim.projectId,nodeId:claim.nodeId},30000);
    if(result?.released!==true||result.id!==claim.id)throw new Error(tr('terminalControl.stopPending'));
  }else result=await workerQuery(claim,'terminal_release',{id:claim.id});
  db.transaction(()=>{const current=db.get('terminalSessions',claim.id);if(current&&current.projectId===claim.projectId&&current.nodeId===claim.nodeId)db.put('terminalSessions',{...current,status:'released',processState:'released',releasedAt:new Date().toISOString()});if(result.catalogEntry&&result.catalogEntry.id===claim.catalogEntryId){const cached=db.get('nativeCatalogEntries',result.catalogEntry.id);if(cached?.nodeId===claim.nodeId)db.put('nativeCatalogEntries',{...cached,...result.catalogEntry,nodeId:claim.nodeId});}});
  if(claim.catalogEntryId&&db.get('nativeCatalogEntries',claim.catalogEntryId)?.status==='draft')await cancelFolderBinding(db.get('folderGrants',`${claim.nodeId}:native:${claim.catalogEntryId}`));
  change();scheduleChat();return {released:true,forced:result.forced===true};
}
const server = http.createServer(async (req, res) => {
  // Request-to-finish wall time includes I/O and transfer waits, but not time before Node receives the request.
  const requestStart=performance.now(),operation=httpOperation(req.url||'');
  res.once('finish',()=>slowOperations.record(operation,performance.now()-requestStart,{method:req.method,status:res.statusCode}));
  // Timed-out clients never emit finish; keep the elapsed observation without claiming a completed HTTP status.
  res.once('close',()=>{if(!res.writableFinished)slowOperations.record(operation,performance.now()-requestStart,{method:req.method});});
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if(pathname.startsWith('/api/worker/source-sync/')&&await sourceSync.workerHttp(req,res,pathname))return;
    // Media bytes: the Worker uploads with a per-relay secret, the browser reads with a signed ticket; neither uses the API token.
    const mediaUpload=pathname.match(/^\/api\/worker\/media-streams\/([a-f0-9-]{36})$/);
    if(mediaUpload)return mediaStreams.receive(req,res,mediaUpload[1]);
    const mediaStatus=pathname.match(/^\/media\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/status$/);
    if(mediaStatus&&req.method==='GET')return mediaStreams.status(req,res,mediaStatus[1]);
    const mediaRead=pathname.match(/^\/media\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
    if(mediaRead)return mediaStreams.serve(req,res,mediaRead[1],{download:url.searchParams.get('download')==='1'});
    // A previewed web page and the files it loads by relative path, under one signed directory ticket.
    const previewRead=pathname.match(/^\/preview\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/(.+)$/);
    if(previewRead)return mediaStreams.preview(req,res,previewRead[1],previewRead[2]);
      if (pathname === '/healthz') return json(res, { ok: true, version: '0.4.0', toolProtocol:2, build: await staticFingerprint(pageFileMap()) });
    if (pathname.startsWith('/api/')) {
      const bearer = req.headers.authorization || '';
      const workerOk = matches(bearer, `Bearer ${workerToken}`);
      const userOk = !apiToken || matches(bearer, `Bearer ${apiToken}`);
      if (pathname.startsWith('/api/agent/')) {
        if (!workerOk) return json(res, { error: tr('home.agentToolsOnlyAllowedThrough') }, 401);
      } else if (apiToken && !userOk) return json(res, { error: tr('home.accessTokenRequired') }, 401);
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, { error: tr('home.crossSiteRequestRejected') }, 403);
      if (isGuest(req)) {
        // A plugin may open the owner's private data and holds a token: guests neither see nor use one.
        if (/^\/api\/plugins(\/|$)/.test(pathname)) return json(res, { error: tr('plugins.guest') }, 403);
        if (/^\/api\/assistant(\/|$)/.test(pathname) || namesAssistant(db, [...pathname.split('/'), ...url.searchParams.values()])) return json(res, { error: tr('assistant.ownerOnly') }, 403);
        res.guest = true;
      }
      if(await remoteAccessSettings.handle(req,res,pathname))return;
      if(pathname==='/api/platform/version'&&req.method==='GET')return json(res,{instances:softwareInventory()});
      // The complete setup guide from docs/, for reading on the page or copying to an AI assistant; no state involved.
      if(pathname==='/api/platform/setup-guide'&&req.method==='GET'){const language=url.searchParams.get('lang')==='zh'?'zh':'en',file=new URL(`../docs/${language==='zh'?'SETUP-GUIDE.zh-CN.md':'SETUP-GUIDE.md'}`,import.meta.url);
        return json(res,{language,version:softwareVersion?.version||null,markdown:await readFile(file,'utf8')});}
      if(pathname==='/api/platform/updates'&&req.method==='GET'){
        const instances=softwareInventory(),result=await softwareUpdates.check(instances.map(item=>item.softwareVersion));
        const {versions,...summary}=result;
        return json(res,{...summary,instances:instances.map((item,index)=>({...item,comparison:versions[index]}))});
      }
      const switchHistory=pathname.match(/^\/api\/agent\/cli-switches\/([^/]+)\/history$/);
      if(switchHistory&&req.method==='GET') {
        const record=db.get('roleSwitchHistory',switchHistory[1]);if(!record)throw new Error('CLI switch history not found.');
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(record.text);
      }
      if((pathname.startsWith('/api/agent/source-inputs/')||pathname.startsWith('/api/agent/source-candidates/'))&&await sourceSync.inputHttp(req,res,pathname))return;
      if(await sourceSync.browserHttp(req,res,pathname))return;
      const conversationTasksRoute=pathname.match(/^\/api\/projects\/([^/]+)\/conversation-tasks$/);
      if(conversationTasksRoute&&['GET','POST','PUT'].includes(req.method)){
        const api=new ConversationTasks(db),projectId=conversationTasksRoute[1];
        if(req.method==='GET'){const scope={projectId,conversationId:url.searchParams.get('conversationId')??undefined};return json(res,url.searchParams.has('id')?api.show(scope,url.searchParams.get('id')):api.list(scope,{status:url.searchParams.get('status')??undefined}));}
        const {conversationId,id,...input}=await body(req),scope={projectId,conversationId};
        // Closing a task from the page also ends the work still linked to it: waiting calls are cancelled, running roles stopped.
        const before=req.method==='PUT'?api.show(scope,id):null,stops=[];
        const result=db.transaction(()=>{
          const saved=req.method==='POST'?api.create(scope,input,{user:true}):api.update(scope,id,input,{user:true});
          if(before&&before.status!=='cancelled'&&saved.status==='cancelled')stops.push(...calls.cancelForTask(projectId,saved.id));
          return saved;
        });
        for(const runId of stops){const run=db.requestStop(runId,`task-closed:${runId}`);dispatch(run.nodeId);}
        change();return json(res,result,req.method==='POST'?201:200);
      }
      const chatModelRoute=pathname.match(/^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/roles\/([^/]+)\/model$/);
      if(chatModelRoute&&req.method==='PUT'){
        const [,projectId,conversationId,roleId]=chatModelRoute;
        const input=await body(req),role=db.get('roles',roleId);
        resolveConversationId(db,projectId,conversationId);
        if(role?.projectId!==projectId)throw new Error(tr('rooms.roleDoesNotBelongProject'));
        if(input.inherit!==true&&!runtimeReportFresh(db.get('workers',role.nodeId),role.runtime)){
          await workerQuery({nodeId:role.nodeId},'runtimes',null,25000);
          if(db.get('roles',roleId)?.revision!==role.revision)throw new Error(tr('rooms.roleConfigurationHasChangedReopen'));
        }
        const effective=rooms.setConversationRoleModel(projectId,conversationId,roleId,input);
        change();scheduleChat();return json(res,effective);
      }
      const chatFastRoute=pathname.match(/^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/fast$/);
      if(chatFastRoute&&req.method==='PUT'){
        const saved=rooms.setConversationFast(chatFastRoute[1],chatFastRoute[2],await body(req));
        change();return json(res,saved);
      }
      const chatSettings=pathname.match(/^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/settings$/);
      if(chatSettings&&['GET','PUT'].includes(req.method)){
        const [,projectId,conversationId]=chatSettings,chats=new GroupConversations(db);
        if(req.method==='GET')return json(res,chats.settings(projectId,conversationId));
        const saved=chats.updateSettings(projectId,conversationId,await body(req));
        change();return json(res,saved);
      }
      const conversationsRoute=pathname.match(/^\/api\/projects\/([^/]+)\/conversations$/);
      const copyPreviewRoute=pathname.match(/^\/api\/projects\/([^/]+)\/team-copy\/preview$/);
      if(copyPreviewRoute&&req.method==='GET')return json(res,projectTeamCopy.preview(copyPreviewRoute[1],{sourceConversationId:url.searchParams.get('sourceConversationId')??undefined,roleOrder:url.searchParams.has('roleOrder')?JSON.parse(url.searchParams.get('roleOrder')):undefined}));
      const teamCopyRoute=pathname.match(/^\/api\/projects\/([^/]+)\/team-copies$/);
      if(teamCopyRoute&&req.method==='POST'){
        const result=projectTeamCopy.begin(teamCopyRoute[1],await body(req));
        void projectTeamCopy.retry(result.id).catch(error=>console.error('Team copy preparation failed:',error.message));
        return json(res,result,201);
      }
      const copyRetryRoute=pathname.match(/^\/api\/project-copies\/([^/]+)\/retry$/);
      // A retry can take as long as a copy (up to 30 minutes): it runs in the background like the first attempt; the dialog
      // follows the operation through the state refresh (projectCopies).
      if(copyRetryRoute&&req.method==='POST'){
        projectTeamCopy.get(copyRetryRoute[1]);
        void projectTeamCopy.retry(copyRetryRoute[1]).catch(error=>console.error('Team copy preparation failed:',error.message));
        // Read after starting: the attempt has already marked itself preparing and cleared the last error.
        return json(res,projectTeamCopy.get(copyRetryRoute[1]));
      }
      const copyDetailRoute=pathname.match(/^\/api\/project-copies\/([^/]+)$/);
      if(copyDetailRoute&&req.method==='GET')return db.get('projectCopyOperations',copyDetailRoute[1])?json(res,projectTeamCopy.get(copyDetailRoute[1])):json(res,{error:tr('teamCopy.notFound')},404);
      if(conversationsRoute&&req.method==='GET')return json(res,new GroupConversations(db).list(conversationsRoute[1]));
      if(conversationsRoute&&req.method==='POST'){
        const result=new GroupConversations(db).create(conversationsRoute[1],await body(req));change();return json(res,result,201);
      }
      const uploadMatch = pathname.match(/^\/api\/projects\/([^/]+)\/attachments$/);
      if (uploadMatch && req.method === 'POST') return json(res, await attachments.upload(uploadMatch[1], req), 201);
      const transferMatch=pathname.match(/^\/api\/projects\/([^/]+)\/attachment-transfers$/);
      if(transferMatch && req.method==='POST')return json(res,await attachmentTransfers.copy(transferMatch[1],await body(req)));
      const attachmentMatch = pathname.match(/^\/api\/projects\/([^/]+)\/attachments\/([^/]+)$/);
      const runAttachment = pathname.match(/^\/api\/agent\/attachments\/([^/]+)\/([^/]+)$/);
      const transferAttachment=pathname.match(/^\/api\/agent\/attachment-transfers\/([^/]+)\/([^/]+)$/);
      if ((attachmentMatch || runAttachment || transferAttachment) && req.method === 'GET') {
        let projectId = attachmentMatch?.[1], id = attachmentMatch?.[2];
        if (runAttachment) {
          if (!workerOk) return json(res, { error: tr('home.workerCredentialsRequired') }, 401);
          const run = db.get('runs', runAttachment[1]);
          if (!run || terminal.has(run.status) || !run.attachments?.some(a => a.id === runAttachment[2])) throw new Error(tr('home.attachmentDoesNotBelongCurrent'));
          projectId = run.projectId; id = runAttachment[2];
        }
        if(transferAttachment) {
          if(!workerOk)return json(res,{error:tr('home.workerCredentialsRequired2')},401);
          const transfer=db.get('attachmentTransfers',transferAttachment[1]);
          if(!transfer || transfer.status!=='transferring' || !transfer.attachmentIds.includes(transferAttachment[2]))throw new Error(tr('home.attachmentDoesNotBelongCurrent2'));
          projectId=transfer.projectId;id=transferAttachment[2];
        }
        const { item, bytes } = await attachments.read(projectId, id);
        // An attachment never changes under its ID: the browser keeps it for 10 days instead of fetching it on every render (Workers still read no-store).
        res.writeHead(200, { 'Content-Type': item.mime, 'Content-Length': bytes.length, 'Cache-Control': attachmentMatch ? MEDIA_CACHE_CONTROL : 'private, no-store',
          'Content-Disposition': `${item.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(item.name)}` });
        return res.end(bytes);
      }
      if (pathname === '/api/state' && req.method === 'GET') {
        const workspace=url.searchParams.get('view')==='workspace';
        const scope=workspace?workspaceScope(db,url.searchParams.get('projectId')):null;
        let chatPage;
        if(scope?.projectId && url.searchParams.get('chatWindow')==='50'){
          const projectId=scope.projectId;
          const selected=projectId===url.searchParams.get('projectId');
          const conversationId=resolveConversationId(db,projectId,selected?url.searchParams.get('conversationId')||projectId:projectId);
          const cursor=selected?Object.fromEntries(['before','after','through'].map(k=>[k,url.searchParams.get(k)])):{};
          chatPage=rooms.chatPage(projectId,conversationId,cursor);
          if(!url.searchParams.has('history')){
            scope.window={...chatPage,detailTaskId:url.searchParams.get('detailTaskId'),detailRunId:url.searchParams.get('detailRunId')};
          }
        }
        const state=res.guest?withoutAssistant(db,snapshot(scope),2):snapshot(scope);
        if(chatPage){
          state.chatPage=chatPage;
          state.fullHistory=!scope.window;
        }
        const view=workspace?(res.guest?guestFeed:workspaceFeed).read(state,url.searchParams.get('projectId'),url.searchParams.get('cursor'),url.searchParams.get('conversationId')):state;
        return await sendBufferedResponse(req,res,Buffer.from(JSON.stringify(view)),{ 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
      }
      if((pathname.includes('native-')||/^\/api\/agent\/side-asks\/[^/]+\/[^/]+$/.test(pathname)||/^\/api\/projects\/[^/]+\/(?:messages|runs)\/[^/]+\/side$/.test(pathname))&&await nativeTurns.http(req,res,{pathname,url,json,body}))return;
      const nativeGit=pathname.match(/^\/api\/native-sessions\/([^/]+)\/git$/);
      if(nativeGit&&req.method==='GET'){
        // Read-only Git facts for the session's own registered working folder; the browser never supplies a path.
        const nodeId=decodeURIComponent(nativeGit[1]),runtime=url.searchParams.get('runtime'),sessionId=url.searchParams.get('sessionId'),entryId=url.searchParams.get('entryId');
        const entry=entryId?nativeCatalogRecords(nodeId,runtime).find(record=>record.id===entryId):null;
        if(entryId&&(!entry||sessionId&&entry.sessionId!==sessionId))throw Error('Session identity does not match its Workbench entry');
        const record=entry||(sessionId&&ownedNativeSession(nodeId,runtime,sessionId))||null;
        if(!record)throw Error('Session is not registered with Workbench');
        const workspace=record.workspace||null,worker=db.get('workers',nodeId);
        if(!workspace)return json(res,{available:false,reason:'no_workspace'});
        if(!worker||!online(nodeId))return json(res,{available:false,reason:'source_offline',workspace});
        if(worker.capabilities?.workspaceGit!==1)return json(res,{available:false,reason:'worker_upgrade',workspace});
        // Use the registered native/project identity to carry its existing scoped folder grant; never infer one from cwd.
        try{const git=await workerQuery({nodeId,projectId:record.roleBinding?.projectId},'native_workspace_git',{workspace,runtime,sessionId:record.sessionId||null,entryId:record.id||null},10000);
          if(record.sessionId)nativeTurns.turns.rememberRemote(nodeId,runtime,record.sessionId,git?.remoteUrl);
          return json(res,{available:true,workspace,...git});}
        catch(error){return json(res,{available:false,reason:'git_read_failed',detail:String(error.message||error).slice(0,300),workspace});}
      }
      const nativeFile=pathname.match(/^\/api\/native-sessions\/([^/]+)\/file$/);
      if(nativeFile&&req.method==='GET'){
        // Read-only text preview of one file inside the session's registered working folder, on its own device.
        const nodeId=decodeURIComponent(nativeFile[1]),runtime=url.searchParams.get('runtime'),sessionId=url.searchParams.get('sessionId'),entryId=url.searchParams.get('entryId'),path=url.searchParams.get('path')||'';
        const entry=entryId?nativeCatalogRecords(nodeId,runtime).find(record=>record.id===entryId):null;
        if(entryId&&(!entry||sessionId&&entry.sessionId!==sessionId))throw Error('Session identity does not match its Workbench entry');
        const record=entry||(sessionId&&ownedNativeSession(nodeId,runtime,sessionId))||null;
        if(!record)throw Error('Session is not registered with Workbench');
        if(!record.workspace)throw Error('No working folder is recorded for this session yet.');
        if(db.get('workers',nodeId)?.capabilities?.nativeFiles!==1)throw Error('Upgrade this Worker to read session files');
        return json(res,await workerQuery({nodeId,projectId:record.roleBinding?.projectId},'native_file',{workspace:record.workspace,path,runtime,sessionId:record.sessionId||null,entryId:record.id||null},15000));
      }
      const nativeAgents=pathname.match(/^\/api\/native-sessions\/([^/]+)\/agents-md$/);
      if(nativeAgents&&['GET','PUT'].includes(req.method)){
        // The AGENTS.md a CLI in this session's folder loads (nearest one upwards), read or written on its own device.
        const nodeId=decodeURIComponent(nativeAgents[1]),runtime=url.searchParams.get('runtime'),sessionId=url.searchParams.get('sessionId'),entryId=url.searchParams.get('entryId');
        const entry=entryId?nativeCatalogRecords(nodeId,runtime).find(record=>record.id===entryId):null;
        if(entryId&&(!entry||sessionId&&entry.sessionId!==sessionId))throw Error('Session identity does not match its Workbench entry');
        const record=entry||(sessionId&&ownedNativeSession(nodeId,runtime,sessionId))||null;
        if(!record)throw Error('Session is not registered with Workbench');
        if(!record.workspace)throw Error('No working folder is recorded for this session yet.');
        if(db.get('workers',nodeId)?.capabilities?.nativeAgentsMd!==1)throw Error('Upgrade this Worker to read or edit AGENTS.md');
        // The project folder on this device that holds the session bounds the lookup and receives a new file; outside a project only the working folder counts.
        const within=(root,path)=>path===root||path.startsWith(root.endsWith('/')?root:`${root}/`);
        const binding=[...db.list('workspaces')].filter(w=>w.nodeId===nodeId&&w.localRoot&&within(w.localRoot,record.workspace)).sort((x,y)=>y.localRoot.length-x.localRoot.length)[0]||null;
        const projectId=record.roleBinding?.projectId||binding?.projectId||null;
        const common={workspace:record.workspace,runtime,sessionId:record.sessionId||null,entryId:record.id||null,stopAt:binding?.localRoot||null,projectId},scope={nodeId,projectId};
        if(req.method==='GET')return json(res,await workerQuery(scope,'native_agents_md',common,15000));
        nativeTurns.switches.assertExecutable({nodeId,runtime,sessionId:record.sessionId});
        const b=await body(req);
        return json(res,await workerQuery(scope,'native_agents_md_write',{...common,path:typeof b.path==='string'?b.path:null,content:b.content,expectedModifiedAt:typeof b.expectedModifiedAt==='string'?b.expectedModifiedAt:null,create:b.create===true,createDir:binding?.localRoot||null},20000));
      }
      // Branch and delete from the session settings. Branch copies the session's folder next to it and forks the CLI session into
      // the copy; delete removes a folder Workbench made for the session and drops the entry (the CLI's own history stays).
      const nativeBranch=pathname.match(/^\/api\/native-sessions\/([^/]+)\/(branch|delete)$/);
      if(nativeBranch&&(req.method==='POST'||nativeBranch[2]==='delete'&&req.method==='GET')){
        const nodeId=decodeURIComponent(nativeBranch[1]),worker=db.get('workers',nodeId),check=req.method==='GET';
        const b=check?{runtime:url.searchParams.get('runtime'),sessionId:url.searchParams.get('sessionId'),entryId:url.searchParams.get('entryId')}:await body(req);
        const runtime=b.runtime,sessionId=typeof b.sessionId==='string'&&b.sessionId?b.sessionId:null;
        if(!check)nativeTurns.switches.assertExecutable({nodeId,runtime,sessionId});
        const entry=typeof b.entryId==='string'&&b.entryId?db.get('nativeCatalogEntries',b.entryId):sessionId?nativeCatalogRecords(nodeId,runtime).find(r=>r.sessionId===sessionId):null;
        if(entry&&(entry.nodeId!==nodeId||entry.runtime!==runtime||sessionId&&entry.sessionId&&entry.sessionId!==sessionId))throw Error('Session identity does not match its Workbench entry');
        const refuse=reason=>{if(check)return json(res,{ok:false,reason});throw Error(reason);};
        if(!worker||!online(nodeId))return refuse('Device is offline; reconnect it first');
        if(worker.capabilities?.nativeBranch!==1)return refuse('Upgrade this Worker to branch or delete sessions');
        const turns=nativeTurns.turns,busy=Boolean(sessionId&&(turns.active(nodeId,runtime,sessionId)||turns.waiting(nodeId,runtime,sessionId).length));
        const bindings=ownerBindings(db,nodeId);
        if(nativeBranch[2]==='delete'){
          if(!entry)return refuse('Only sessions created in Workbench can delete their folder');
          if(sessionId&&turns.process(nodeId,runtime,sessionId))return refuse('End the page takeover first');
          if(busy)return refuse('This session is still replying or has queued messages');
          const input={runtime,sessionId:entry.sessionId||sessionId,entryId:entry.id,bindings};
          if(check)return json(res,await workerQuery({nodeId},'native_session_delete',{...input,dryRun:true},15000));
          const result=await workerQuery({nodeId},'native_session_delete',input,120000);
          if(result?.deleted!==true||result.entryId!==entry.id)throw Error('The device did not confirm the deletion');
          db.remove('nativeCatalogEntries',entry.id);change();return json(res,result);
        }
        if(!['claude','codex'].includes(runtime))throw Error('Only Claude Code and Codex sessions can be branched for now');
        const record=sessionId?ownedNativeSession(nodeId,runtime,sessionId):null;
        if(!record)throw Error('Session is not registered with Workbench');
        if(busy)throw Error('This session is still replying or has queued messages; wait for it to finish first');
        const branchEntryId=randomUUID(),title=`${String((entry||record).title||'').trim().slice(0,90)||runtime} · ${tr('nativeBranch.titleSuffix')}`;
        const result=await workerQuery({nodeId},'native_session_branch',{runtime,sessionId,record,branchEntryId,newSessionId:runtime==='claude'?randomUUID():null,title},15*60000);
        if(result?.entryId!==branchEntryId||!result.sessionId||!result.workspace)throw Error('The device did not confirm the branch');
        const now=new Date().toISOString();
        db.put('nativeCatalogEntries',{id:branchEntryId,nodeId,runtime,sessionId:result.sessionId,title:result.title,workspace:result.workspace,origin:'dialog',status:'ready',hasHistory:true,previewAvailable:true,folderCreated:true,branchOf:{sessionId},createdAt:now,modifiedAt:now,...((entry||record)?.deviceAccess?{deviceAccess:(entry||record).deviceAccess}:{})});
        change();return json(res,result,201);
      }
      // Cross-device access of one session or of a project's roles: a read and a write level per device (device-access.mjs).
      const nativeAccess=pathname.match(/^\/api\/native-sessions\/([^/]+)\/device-access$/);
      if(nativeAccess&&req.method==='POST'){
        const nodeId=decodeURIComponent(nativeAccess[1]),b=await body(req),entry=db.get('nativeCatalogEntries',typeof b.entryId==='string'?b.entryId:'');
        if(!entry||entry.nodeId!==nodeId)throw Error('Only sessions created in Workbench have cross-device settings');
        const updated=db.put('nativeCatalogEntries',{...entry,deviceAccess:normalizeDeviceAccess(b.deviceAccess)});
        change();return json(res,nativeCatalogItem(updated));
      }
      const projectAccess=pathname.match(/^\/api\/projects\/([^/]+)\/device-access$/);
      if(projectAccess&&req.method==='POST'){
        const project=db.get('projects',projectAccess[1]),b=await body(req);
        if(!project||project.systemConfig)throw Error(tr('home.projectNotFound'));
        const updated=db.put('projects',{...project,deviceAccess:normalizeDeviceAccess(b.deviceAccess)});
        change();return json(res,{id:updated.id,deviceAccess:updated.deviceAccess});
      }
      const nativeTitle=pathname.match(/^\/api\/native-sessions\/([^/]+)\/title$/);
      if(nativeTitle&&req.method==='POST'){
        // Renames only a Workbench-created session: the Worker's catalog entry is the source the list is refreshed from,
        // so it is updated first and Home's copy follows. Native ID, workspace, status and takeover records are untouched.
        const nodeId=decodeURIComponent(nativeTitle[1]),b=await body(req),title=typeof b.title==='string'?b.title.trim():'';
        if(!title||title.length>120)throw Error('Session title is required and must be at most 120 characters');
        const entry=db.get('nativeCatalogEntries',typeof b.entryId==='string'?b.entryId:'');
        if(!entry||entry.nodeId!==nodeId||entry.runtime!==b.runtime||(entry.sessionId||null)!==(b.sessionId||null))throw Error('Only sessions created in Workbench can be renamed here');
        const worker=db.get('workers',nodeId);
        if(!worker||!online(nodeId))throw Error('Device is offline; reconnect it to rename this session');
        if(worker.capabilities?.nativeSessionTitle!==1)throw Error('Upgrade this Worker to rename sessions');
        const result=await workerQuery({nodeId},'native_session_title',{entryId:entry.id,runtime:entry.runtime,sessionId:entry.sessionId||null,title},10000);
        if(result?.entryId!==entry.id||result.title!==title)throw Error('The device did not confirm the new session name');
        const current=db.get('nativeCatalogEntries',entry.id),updated=db.put('nativeCatalogEntries',{...current,title,renamedAt:new Date().toISOString()});
        change();return json(res,nativeCatalogItem(updated));
      }
      const nativeMedia=pathname.match(/^\/api\/native-sessions\/([^/]+)\/media$/);
      if(nativeMedia&&req.method==='GET'){
        const nodeId=decodeURIComponent(nativeMedia[1]),record=ownedNativeSession(nodeId,url.searchParams.get('runtime'),url.searchParams.get('sessionId'));
        if(!record)throw Error('Session is not registered with Workbench');
        return json(res,await mediaStreams.describe(mediaStreams.sourceForNative(nodeId,{...record,runtime:url.searchParams.get('runtime')},url.searchParams.get('path'))));
      }
      const mediaTransferRoute=pathname.match(/^\/api\/projects\/([^/]+)\/media-transfers(?:\/([a-f0-9-]{36}))?$/);
      if(mediaTransferRoute&&req.method==='POST'&&!mediaTransferRoute[2])return json(res,await mediaStreams.transfer(mediaTransferRoute[1],await body(req)),202);
      if(mediaTransferRoute&&req.method==='GET'&&mediaTransferRoute[2]){
        const transfer=db.get('mediaTransfers',mediaTransferRoute[2]);
        if(transfer?.projectId!==mediaTransferRoute[1])return json(res,{error:'Transfer not found'},404);
        const {fingerprint,...visible}=transfer;return json(res,visible);
      }
      const nativeMatch=pathname.match(/^\/api\/native-sessions\/([^/]+)(?:\/(terminal|folders|default-folder))?$/);
      if(nativeMatch){
        const nodeId=decodeURIComponent(nativeMatch[1]),worker=db.get('workers',nodeId);
        if(!worker)throw Error('Device is unavailable');
        if(worker.capabilities?.nativeSessions!==2)throw Error('Upgrade this Worker to use the native session catalog');
        if(req.method==='GET'&&!nativeMatch[2]){
          const runtime=url.searchParams.get('runtime'),sessionId=url.searchParams.get('sessionId'),scope=url.searchParams.get('scope')||'created';
          if(!['created','group','all'].includes(scope))throw Error('Invalid native session scope');
          if(worker.capabilities?.nativeSessionOwnership!==1)throw Error('Upgrade this Worker to read only Workbench sessions; external history scanning is disabled');
          const cached=url.searchParams.get('cached')==='1',cli=['codex','claude','grok','agy'];
          // The page's list: every CLI of one device in one answer, asked for together, so a distant device costs the page
          // one round trip instead of one per CLI. A CLI that fails says so without hiding the others.
          if(!sessionId&&scope==='created'&&runtime==='all')return json(res,{runtimes:Object.fromEntries(await Promise.all(cli.map(async type=>
            [type,await createdNativeSessions(nodeId,type,{cached}).catch(error=>({error:error.message}))])))});
          const record=sessionId?ownedNativeSession(nodeId,runtime,sessionId):null;
          if(sessionId&&!record)throw Error('Session is not registered with Workbench');
          if(!sessionId&&cached&&!cli.includes(runtime))throw Error('Unsupported CLI');
          if(!sessionId&&scope==='created')return json(res,await createdNativeSessions(nodeId,runtime,{cached}));
          if(!sessionId&&cached){
            let items;
            if(scope==='group')items=managedNativeSessions(nodeId,runtime).map(entry=>({...entry,id:entry.sessionId,nodeId,runtime,origin:'managed'}));
            else {
              items=nativeCatalogRecords(nodeId,runtime).map(nativeCatalogItem);
              if(scope==='all'){
                const seen=new Set([...items.map(item=>item.sessionId),...managedNativeSessions(nodeId,runtime).map(item=>item.sessionId)]);
                items.push(...adoptedNativeSessions(nodeId,runtime).filter(entry=>!seen.has(entry.sessionId)).map(entry=>({...entry,id:entry.sessionId,nodeId,origin:'takeover'})));
              }
            }
            items.sort((a,b)=>String(b.modifiedAt||b.createdAt||'').localeCompare(String(a.modifiedAt||a.createdAt||'')));
            return json(res,{items:nativeTurns.switches.decorateCatalog(nodeId,items.slice(0,100)),cached:true,partial:items.length>100,offline:!online(nodeId)});
          }
          if(!online(nodeId)){
            // Offline All can show cached independent entries, but must not imply complete native history.
            if(!sessionId&&scope==='all')return json(res,{items:nativeTurns.switches.decorateCatalog(nodeId,nativeCatalogRecords(nodeId,runtime).map(nativeCatalogItem)),partial:true,offline:true});
            throw Error('Device is offline');
          }
          const toolDetail=url.searchParams.get('toolDetail'),toolPreview=url.searchParams.get('toolPreview')==='1';
          if(toolDetail!==null){
            const offset=Number(url.searchParams.get('detailOffset')||0);
            if(!sessionId||!toolDetail||toolDetail.length>2048||!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid native tool detail reference');
            if(worker.capabilities?.nativeToolDetails!==1)throw Error('Upgrade this Worker to read tool details on demand.');
            return json(res,await workerQuery({nodeId},'native_tool_detail',{runtime,sessionId,record,ref:toolDetail,offset},30000));
          }
          if(toolPreview&&worker.capabilities?.nativeToolDetails!==1)throw Error('Upgrade this Worker to read tool details on demand.');
          // Page authoritative cross-project bindings before the Worker catalogue's limit and WebSocket envelope.
          const managed=!sessionId&&['group','all'].includes(scope)?managedNativeSessions(nodeId,runtime):[];
          const offset=Number(url.searchParams.get('offset')||0);
          if(!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid native session offset');
          const revision=scope==='group'?createHash('sha256').update(JSON.stringify(managed)).digest('hex'):null;
          if(!sessionId&&scope==='group'&&offset&&url.searchParams.get('revision')!==revision)return json(res,{restart:true});
          const page=scope==='group'?managed.slice(offset,offset+50):managed.map(({sessionId})=>({sessionId}));
          const paged=Boolean(sessionId&&url.searchParams.get('historyPage')==='1'),cursor=url.searchParams.get('cursor'),historySnapshot=url.searchParams.get('snapshot'),delta=Boolean(historySnapshot&&url.searchParams.get('delta')==='1');
          if((cursor||historySnapshot)&&(!paged||cursor?.length>2048||historySnapshot?.length>2048||cursor&&historySnapshot))throw Error('Invalid native history cursor');
          if(paged&&worker.capabilities?.nativeHistoryPages!==1)throw Error('Upgrade this Worker to load older native history.');
          if(sessionId&&cursor?.startsWith('home-turns:')){const stored=nativeTurns.switches.historyPage({nodeId,runtime,sessionId},{cursor});if(!stored)throw Error('Conversation history is unavailable');return json(res,stored);}
          const nativeSnapshot=historySnapshot?.startsWith('home-turns:')?null:historySnapshot;
          const result=await workerQuery({nodeId},sessionId?'native_session':'native_sessions',{runtime,sessionId,scope,record,managedSessions:page,adoptedSessions:scope==='all'?adoptedNativeSessions(nodeId,runtime):[],...(paged?{historyPage:true,toolPreview,cursor,snapshot:nativeSnapshot,...(delta&&nativeSnapshot?{delta:true}:{})}:{})},30000);
          if(sessionId&&result.previewAvailable===false){const stored=nativeTurns.switches.historyPage({nodeId,runtime,sessionId});if(stored)return json(res,{...result,...stored,workspace:record.workspace,notice:undefined});}
          if(!sessionId&&scope==='group'){
            const bindings=new Map(page.map(record=>[record.sessionId,record.roleBinding]));
            return json(res,{...result,items:(result.items||[]).map(item=>({...item,roleBinding:bindings.get(item.sessionId||item.id)||null})),revision,hasMore:offset+50<managed.length,nextOffset:offset+50});
          }
          if(!sessionId&&scope==='all')cacheNativeCatalog(result.items,nodeId,runtime);
          if(!sessionId&&result.items)result.items=nativeTurns.switches.decorateCatalog(nodeId,result.items.map(nativeCatalogAccess));
          return json(res,result);
        }
        if(!online(nodeId))throw Error('Device is offline');
        if(req.method==='POST'&&nativeMatch[2]==='default-folder'){
          if(worker.capabilities?.nativeDefaultFolder!==1)throw Error('Upgrade this Worker to prepare the default session folder.');
          const bindings=[...db.list('workspaces'),...db.list('repositoryWorkspaces')].filter(w=>w.nodeId===nodeId).map(w=>({localRoot:w.localRoot}));
          // With a project: its own folder on this device holds the session, under native-sessions/<name>.
          const input=await body(req),projectId=typeof input?.projectId==='string'&&input.projectId?input.projectId:null;
          if(projectId&&worker.capabilities?.nativeProjectFolder!==1)throw Error('Upgrade this Worker to prepare a project session folder.');
          const binding=projectId?db.get('workspaces',`${projectId}:${nodeId}`):null;
          if(projectId&&!binding?.localRoot)throw Error('Bind the project folder on this device first');
          return json(res,await workerQuery({nodeId,projectId},'native_default_folder',{bindings,...(binding?{projectRoot:binding.localRoot,name:typeof input.name==='string'?input.name.slice(0,120):''}:{})},15000));
        }
        if(req.method==='GET'&&nativeMatch[2]==='folders')return json(res,await workerQuery({nodeId},'directories',{
          path:url.searchParams.get('path')||null,offset:Number(url.searchParams.get('offset')||0),includeFiles:true},15000));
        if(req.method!=='POST'||nativeMatch[2]!=='terminal')throw Error('Invalid session action');
        const b=await body(req);
        if(b.action==='release'||b.action==='stop'){const claim=db.get('terminalSessions',b.operationId);if(claim?.kind!=='native'||claim.nodeId!==nodeId)throw Error('Invalid native terminal binding');return json(res,await returnTerminal(claim,b.action));}
        // Open on the Sessions page: the prepared link is consumed by the Worker itself; the finished claim returns through the usual terminal checks.
        if(b.action==='start'){
          const claim=db.get('terminalSessions',b.operationId);
          if(claim?.kind!=='native'||claim.nodeId!==nodeId||claim.status!=='prepared')throw Error('Terminal request is already used or changed');
          nativeTurns.switches.assertExecutable({nodeId,runtime:claim.runtime,sessionId:claim.sessionId});
          if(worker.capabilities?.nativePageOpen!==1)throw Error('Upgrade this Worker to open sessions on this page');
          const started=await workerQuery(claim,'native_terminal_start',{id:claim.id},20000);
          db.transaction(()=>{const current=db.get('terminalSessions',claim.id);if(current?.status==='prepared')db.put('terminalSessions',{...current,status:'active',openedOn:'page',startedAt:new Date().toISOString()});});
          change();return json(res,{started:true,pid:started.pid});
        }
        if(worker.capabilities?.nativeSessionOwnership!==1)throw Error('Upgrade this Worker to read only Workbench sessions; external history scanning is disabled');
        const historyRecord=b.sessionId?ownedNativeSession(nodeId,b.runtime,b.sessionId):null;
        nativeTurns.switches.assertExecutable({nodeId,runtime:b.runtime,sessionId:b.sessionId});
        if(b.sessionId&&!historyRecord)throw Error('Session is not registered with Workbench');
        if(worker.capabilities?.nativeTakeover!==1)throw Error('Upgrade this Worker to safely take over native sessions');
        if(typeof b.operationId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(b.operationId)||typeof b.allowAll!=='boolean')throw Error('Invalid terminal request');
        const fresh=!b.sessionId,catalogEntryId=b.entryId||(fresh?b.operationId:nativeCatalogRecords(nodeId,b.runtime).find(entry=>entry.sessionId===b.sessionId)?.id||null),entry=catalogEntryId?db.get('nativeCatalogEntries',catalogEntryId):null,prior=db.get('terminalSessions',b.operationId);
        if(fresh&&(typeof b.title!=='string'||!b.title.trim()||b.title.trim().length>120))throw Error('Session title is required and must be at most 120 characters');
        if(b.entryId&&(typeof b.entryId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(b.entryId)))throw Error('Invalid native catalog entry');
        if(fresh&&entry&&(entry.nodeId!==nodeId||entry.runtime!==b.runtime||entry.title!==b.title.trim()||entry.status!=='draft'&&!(prior?.catalogEntryId===entry.id&&prior.status==='prepared')))throw Error('Native catalog entry cannot be reused for a different or active session');
        const freshSessionId=fresh&&['claude','grok'].includes(b.runtime)?entry?.sessionId||randomUUID():null;
        const fingerprint=JSON.stringify({nodeId,runtime:b.runtime,sessionId:b.sessionId||null,freshSessionId,entryId:catalogEntryId,workspace:b.workspace||null,title:fresh?b.title.trim():null,allowAll:b.allowAll});
        if(prior){if(prior.nativeFingerprint!==fingerprint||prior.status!=='prepared')throw Object.assign(Error('Terminal request is already used or changed'),{folderPreparationReleased:db.get('folderPreparations',`${nodeId}:${b.operationId}`)?.status==='cancelled'});return json(res,terminalLaunchView(prior));}
        const device=db.list('devices').find(d=>d.nodeId===nodeId);
        if(worker.nodeKind==='cloud'&&!device)throw Error('Register SSH access for this server first');
        const bindings=ownerBindings(db,nodeId);
        return await withFolderPreparation(fresh&&worker.capabilities?.localFolderSelection===1&&b.workspace?{nodeId,scope:`native:${catalogEntryId}`,path:b.workspace,operationId:b.operationId}:null,async folderCandidate=>{
        const gitCredential=b.sessionId?await nativeTurns.gitCredentialFor(nodeId,b.runtime,b.sessionId):null;
        const input={runtime:b.runtime,sessionId:b.sessionId||null,record:historyRecord,freshSessionId,entryId:catalogEntryId,title:fresh?b.title.trim():null,workspace:folderCandidate?.root||b.workspace,folderCandidate,allowAll:b.allowAll,...grokOwnModel(b.runtime,b.sessionId&&nativeTurns.turns.settings(nodeId,b.runtime,b.sessionId)),bindings,managedProjectIds:nativeSessionProjectIds(db,{nodeId,runtime:b.runtime,sessionId:b.sessionId}),...(gitCredential?{gitCredential}:{})};
        const preview=await workerQuery({nodeId},'native_terminal_preview',input,30000);
        input.managedProjectIds=nativeSessionProjectIds(db,{nodeId,runtime:b.runtime,sessionId:b.sessionId});
        const owner=nativeTerminalProject(db,{nodeId,runtime:b.runtime,sessionId:b.sessionId,folderProjectIds:preview.projectId?[preview.projectId]:[]}),projectId=owner||`native-tui:${b.operationId}`;
        if(owner&&!db.get('projects',owner))throw Error('The owning group chat is unavailable; its session was not reassigned');
        // Share the existing reservation/return lifecycle when a native folder belongs to a group chat.
        if(projectTerminalLock(db,projectId,nodeId)||sourceSync.busy(projectId,nodeId)||db.activeRuns().some(r=>r.nodeId===nodeId&&(r.status==='reconciling'||r.projectId===projectId&&!terminal.has(r.status))))throw Error('The related group chat is busy; finish its current work first');
        if(db.get('terminalSessions',b.operationId))throw Error('Terminal request is being prepared');
        const createdAt=entry?.createdAt||new Date().toISOString(),claim={id:b.operationId,kind:'native',catalogEntryId,projectId,nodeId,runtime:b.runtime,sessionId:b.sessionId||null,nativeFingerprint:fingerprint,status:'preparing',createdAt:new Date().toISOString()};
        db.transaction(()=>{if(fresh)db.put('nativeCatalogEntries',{...entry,id:catalogEntryId,nodeId,runtime:b.runtime,sessionId:freshSessionId,title:b.title.trim(),workspace:preview.workspace,origin:'dialog',status:'preparing',hasHistory:false,previewAvailable:false,createdAt,modifiedAt:new Date().toISOString()});activateFolderBinding(folderCandidate);db.put('terminalSessions',claim);});change();
        try{
          const info=await workerQuery(claim,'native_terminal_prepare',{...input,workspace:preview.workspace,id:claim.id,projectId,nodeId},30000);
          const identityFile=b.useLocalSshKey===true&&process.platform==='darwin'&&device?(await credentials.get(device.id))?.keyPath:null;
          const value=terminalLaunchView({...claim,...info,status:'prepared',command:terminalCommand(info,device||null,identityFile)});
          if(db.get('terminalSessions',claim.id)?.status!=='preparing')throw Error('Terminal preparation expired');
          db.transaction(()=>{db.put('terminalSessions',value);if(fresh){const current=db.get('nativeCatalogEntries',catalogEntryId);db.put('nativeCatalogEntries',{...current,sessionId:info.sessionId||current.sessionId,status:'prepared',workspace:info.workspace,modifiedAt:new Date().toISOString()});}});change();return json(res,value,201);
        }catch(error){let status='blocked';try{await workerQuery(claim,'terminal_release',{id:claim.id});status='released';}catch{}const current=db.get('terminalSessions',claim.id);db.transaction(()=>{if(!['released','cancelled'].includes(current?.status))db.put('terminalSessions',{...claim,status,error:error.message});if(fresh&&status==='released'){const catalog=db.get('nativeCatalogEntries',catalogEntryId);if(catalog)db.put('nativeCatalogEntries',{...catalog,status:'draft',modifiedAt:new Date().toISOString()});}});change();throw error;}
        });
      }
      // Phone notifications through the person's own push server; tokens never reach the page except the read-only one, on request.
      if (pathname === '/api/notifications' && req.method === 'GET') return json(res,pushNotifications.view());
      if (pathname === '/api/notifications' && req.method === 'POST') { const b=await body(req,8000);return json(res,pushNotifications.configure({code:b.code,events:b.events})); }
      if (pathname === '/api/notifications/desktop' && req.method === 'GET') return json(res,pushNotifications.desktopInbox());
      if (pathname === '/api/notifications/desktop/read' && req.method === 'POST') {
        if (pushNotifications.readDesktopChat(await body(req,16000))) change();
        return json(res,{ok:true});
      }
      if (pathname === '/api/notifications/desktop/ack' && req.method === 'POST') { const items=pushNotifications.acknowledgeDesktop((await body(req,8000)).ids); change(); return json(res,items); }
      if (pathname === '/api/notifications/subscription' && req.method === 'POST') return json(res,pushNotifications.subscription());
      if (pathname === '/api/notifications/presence' && req.method === 'POST') { const b=await body(req,2000);return json(res,pushNotifications.presence(b.clientId,b)); }
      // The phone's AI overview; read only while it is open, nothing is kept up to date for it.
      if (pathname === '/api/ai-overview' && req.method === 'GET') return res.guest?json(res,{error:'Not available to guests'},403):json(res,await aiOverview.read());
      if (pathname === '/api/token-usage' && req.method === 'GET') {
        const nodeIds=(url.searchParams.get('nodeIds')||'').split(',').filter(Boolean);
        return json(res,tokenUsage.report({from:url.searchParams.get('from'),to:url.searchParams.get('to'),nodeIds}));
      }
      if (pathname === '/api/token-usage/refresh' && req.method === 'POST') {
        const b=await body(req),nodeIds=[...new Set(Array.isArray(b.nodeIds)?b.nodeIds:[])];
        if(!nodeIds.length)throw new Error(tr('tokenUsage.selectUsageDevices'));
        await Promise.allSettled(nodeIds.map(nodeId=>tokenUsage.collect(nodeId,{from:b.from||null,to:b.to||null})));
        return json(res,tokenUsage.report({from:b.from,to:b.to,nodeIds}));
      }
      // Settings → Assistant: every choice applies at once; the first creates it.
      if (pathname === '/api/assistant' && req.method === 'GET') return json(res,assistantView());
      if (pathname === '/api/assistant' && req.method === 'PUT') {
        const b=await body(req);
        if(Object.hasOwn(b,'tell'))assistantReports.saveTell(b.tell);else if(Object.hasOwn(b,'rules'))assistant.saveRules(b.rules,b.base);else await assistant.configure(b);
        scheduleChat();return json(res,assistantView());
      }
      // Binding WeChat: the code to scan is shown only here and never part of the page state.
      if (pathname === '/api/assistant/open' && req.method === 'POST') { const {id}=await body(req,2000),claim=pageOpens.get(id);pageOpens.delete(id);claim?.();return json(res,{yours:Boolean(claim)}); }
      if (pathname === '/api/assistant/wechat' && req.method === 'GET') return json(res,wechat.view());
      if (pathname === '/api/assistant/wechat' && req.method === 'POST') {
        const b=await body(req,2000),actions={bind:()=>wechat.beginLogin(),cancel:()=>wechat.cancelLogin(),code:()=>wechat.enterCode(b.code),unbind:()=>wechat.unbind()};
        if(!assistant.role()||!Object.hasOwn(actions,b.action))throw new Error(tr('assistant.notConfigured'));
        return json(res,await actions[b.action]());
      }
      if (pathname === '/api/hosting/accounts' && req.method === 'POST') {
        const result = await hosting.save(await body(req)); change(); return json(res, result);
      }
      if (pathname === '/api/devices' && req.method === 'POST') return json(res, await devicesAdmin.save(await body(req)));
      const deleteRuntime=pathname.match(/^\/api\/workers\/([^/]+)\/runtimes\/([^/]+)$/);
      if(deleteRuntime&&req.method==='DELETE')return json(res,devicesAdmin.removeRuntime(decodeURIComponent(deleteRuntime[1]),decodeURIComponent(deleteRuntime[2])));
      const deleteDevice=pathname.match(/^\/api\/(devices|workers)\/([^/]+)$/);
      if(deleteDevice&&req.method==='DELETE')return json(res,await devicesAdmin.remove({[deleteDevice[1]==='devices'?'deviceId':'nodeId']:decodeURIComponent(deleteDevice[2])}));
      const desktopAction = pathname.match(/^\/api\/devices\/([^/]+)\/desktop\/(prepare|launch|open)$/);
      if (desktopAction && req.method === 'POST') {
        if (!builtinPlugins.on('remote-desktop')) throw new Error(tr('plugins.desktopOff'));
        const action = { prepare: 'prepareDesktop', launch: 'launchDesktop', open: 'openDesktop' }[desktopAction[2]];
        return json(res, await devicesAdmin[action](desktopAction[1]));
      }
      const deviceAction = pathname.match(/^\/api\/devices\/([^/]+)\/(check|connect)$/);
      const reconnectAction = pathname.match(/^\/api\/devices\/([^/]+)\/reconnect$/);
      if(reconnectAction&&req.method==='GET')return json(res,devicesAdmin.reconnectStatus(reconnectAction[1]));
      if(reconnectAction&&req.method==='POST')return json(res,await devicesAdmin.reconnect(reconnectAction[1]));
      const transportStatus=pathname.match(/^\/api\/devices\/([^/]+)\/transport(?:\/(test|direct))?$/);
      if(transportStatus){
        const id=transportStatus[1],action=transportStatus[2];
        if(req.method==='GET'&&!action)return json(res,deviceTransport.view(id));
        if(req.method==='PUT'&&!action)return json(res,deviceTransport.save(id,await body(req)));
        if(req.method==='POST'&&action==='test')return json(res,deviceTransport.test(id),202);
        if(req.method==='POST'&&action==='direct')return json(res,await deviceTransport.direct(id));
      }
      if (deviceAction && req.method === 'POST') {
        const result = await (deviceAction[2] === 'check' ? devicesAdmin.check(deviceAction[1]) : devicesAdmin.provision(deviceAction[1]));
        return json(res, result);
      }
      const workerCapacity=pathname.match(/^\/api\/workers\/([^/]+)\/capacity$/);
      if(workerCapacity && req.method==='POST') {
        const b=await body(req),capacity=validateCliCapacity(b.capacity),worker=db.get('workers',workerCapacity[1]);
        if(!worker)throw new Error(tr('home.deviceNotFound'));
        if(online(worker.id)&&worker.capabilities?.cliCapacity!==1)throw new Error(tr('capacity.upgrade'));
        db.put('workerConfigs',{...db.get('workerConfigs',worker.id),id:worker.id,capacity});
        db.put('workers',{...worker,desiredCapacity:capacity,capacity:Math.min(capacity,worker.appliedCapacity||worker.capacity||1)});change();
        // Persist the desired value even offline. Reconnection applies it before dispatching work.
        let applied=false;
        if(online(worker.id)) {
          try {const result=await workerQuery({nodeId:worker.id},'cli_capacity',{capacity},30000);applied=result.capacity===capacity&&db.get('workerConfigs',worker.id)?.capacity===capacity;}
          catch { /* saved, but pending reconnection or an in-flight update */ }
        }
        scheduleChat();return json(res,{capacity,applied});
      }
      const workerConfig = pathname.match(/^\/api\/workers\/([^/]+)\/configuration$/);
      if (workerConfig && req.method === 'POST') {
        const b = await body(req), worker = db.get('workers',workerConfig[1]);
        if (!worker) throw new Error(tr('home.deviceNotFound'));
        const checked = await workerQuery({nodeId:worker.id},'workspace_root',b.workspaceRoot);
        const config = db.put('workerConfigs',{...db.get('workerConfigs',worker.id),id:worker.id, workspaceRoot:checked.localRoot, name:String(b.name || worker.name).slice(0,80)});
        db.put('workers',{...db.get('workers',worker.id),name:config.name,workspaceRoot:config.workspaceRoot}); change(); return json(res,config);
      }
      if (pathname.startsWith('/api/agent/') && req.method === 'POST') {
        // A device write carries at most a 10 MB file as base64 (about 13.4 MB) plus its fields.
        const b = await body(req,/^\/api\/agent\/(?:native-)?device-write$/.test(pathname)?16*1024*1024:undefined);
        assertAgentSender(b,pathname);
        // Sessions-page CLIs search platform memory without a Run; their Worker adds which CLI and device is asking.
        if(pathname==='/api/agent/native-memory/search') {
          if(Object.keys(b).some(k=>!['query','type','cli','device','since','limit','caller'].includes(k)))throw new Error(tr('platformMemory.searchUsage'));
          return json(res,platformMemory.search(b,{runtime:typeof b.caller?.cli==='string'?b.caller.cli:null,nodeId:typeof b.caller?.device==='string'?b.caller.device:null}));
        }
        // A Sessions-page CLI reads a project's group chat (wb history --project NAME [--chat TITLE]) unless its settings deny
        // reading on every device. Read only: it cannot post, call roles or change tasks.
        if(pathname==='/api/agent/native-history') {
          const caller=b.caller||{},entry=db.list('nativeCatalogEntries').find(e=>e.nodeId===caller.device&&e.runtime===caller.cli&&e.sessionId===caller.sessionId)||null;
          if(db.list('workers').every(w=>deviceAccessFor(entry,w.id).read==='none'))throw new Error(tr('wbCli.nativeHistoryDenied'));
          const projects=db.list('projects').filter(p=>!p.systemConfig),wanted=typeof b.project==='string'?b.project.trim():'';
          if(b.action==='tasks')return json(res,nativeTaskList(projects,{project:wanted,chat:typeof b.chat==='string'?b.chat.trim():'',status:b.status}));
          const project=wanted?projects.find(p=>p.id===wanted||p.name===wanted):projects.length===1?projects[0]:null;
          if(!project)throw new Error(tr('wbCli.nativeHistoryProject',{projects:projects.map(p=>p.name).join(', ')||'-'}));
          const chat=typeof b.chat==='string'&&b.chat.trim()?new GroupConversations(db).list(project.id).find(c=>c.id===b.chat.trim()||c.title===b.chat.trim()):null;
          if(typeof b.chat==='string'&&b.chat.trim()&&!chat)throw new Error(tr('wbCli.nativeHistoryChat',{chats:new GroupConversations(db).list(project.id).map(c=>c.title).join(', ')||'-'}));
          const {action,project:_project,chat:_chat,caller:_caller,...input}=b,conversationId=chat?.id;
          if(action==='read')return json(res,{project:project.name,...new History(db,{index:historyIndex}).read(project.id,{kind:'auto',id:input.id,offset:input.offset,version:input.version,conversationId,...(input.at!==undefined?{at:input.at}:{})})});
          if(action!=='search')throw new Error(tr('wbCli.nativeHistoryUsage'));
          return json(res,{project:project.name,...new History(db,{index:historyIndex}).search(project.id,{...input,conversationId})});
        }
        // Sessions-page CLIs read and write other devices as far as the session's settings allow; their own folder counts as
        // the project folder on their own device. The Worker that relays the request names the session.
        if(/^\/api\/agent\/native-device-(?:read|write|run)$/.test(pathname)) {
          const caller=b.caller||{},entry=db.list('nativeCatalogEntries').find(e=>e.nodeId===caller.device&&e.runtime===caller.cli&&e.sessionId===caller.sessionId)||null;
          // A Worker too old to name the session cannot have its settings applied: it gets nothing beyond WORKER_READ_ROOTS.
          if(typeof caller.sessionId!=='string'||!caller.sessionId)throw new Error(tr('wbCli.deviceUpgrade',{device:caller.device||'-'}));
          return json(res,await deviceOperation(b,{owner:entry,folder:nodeId=>entry?.nodeId===nodeId?entry.workspace||null:null,usage:tr('wbCli.nativeDeviceUsage'),keys:['caller'],route:pathname.split('-').pop()}));
        }
        const run = db.get('runs', b.runId);
        // wb report was removed: results are the final reply, judged by whoever assigned the work.
        if(pathname==='/api/agent/report')throw new Error(tr('home.reportRemoved'));
        // Distinct codes: reconciling is retryable with the same request; stopping and ended are final for this Run.
        if (run?.status === 'reconciling') throw Object.assign(new Error(tr('home.runReconciling')),{code:'run_reconciling'});
        if (run?.status === 'stopping') throw Object.assign(new Error(tr('home.runStopping')),{code:'run_stopping'});
        if (!run || terminal.has(run.status)) throw Object.assign(new Error(tr('home.currentExecutionHasEndedStopping')),{code:'run_ended'});
        if(run.switchOperationId&&!['/api/agent/history/search','/api/agent/history/read','/api/agent/sessions/current','/api/agent/conversation/summary','/api/agent/memory/search'].includes(pathname))throw new Error('CLI handoff maintenance permits history reads only.');
        // The supervisor ends another role's turn whose reply is complete and that only an abandoned background task keeps open.
        if(pathname==='/api/agent/run-finish'){
          if(!run.roleSnapshot?.systemSupervisor||db.get('projects',run.projectId)?.supervisorRoleId!==run.roleId)throw new Error(tr('stallCheck.supervisorOnly'));
          // Only from the stall check that was raised for that very turn.
          if(!run.diagnosis||run.proactiveFollowup?.runId!==String(b.targetRunId||''))throw new Error(tr('stallCheck.onlyFromCheck'));
          const target=db.get('runs',String(b.targetRunId||''));
          if(!target||target.projectId!==run.projectId)throw new Error(tr('stallCheck.runNotFound'));
          if(terminal.has(target.status))return json(res,{runId:target.id,status:target.status,alreadyEnded:true});
          if(!target.awaitingBackground)throw new Error(tr('stallCheck.notAwaitingBackground'));
          // One command per waiting period: a later wait of the same turn can be finished again.
          const commandId=`finish-background-${target.id}-${Date.parse(target.awaitingBackground.since||'')||0}`;
          if(!db.get('commands',commandId))db.put('commands',{id:commandId,type:'finish_background',runId:target.id,nodeId:target.nodeId,acked:false,createdAt:new Date().toISOString()});
          change();return json(res,{runId:target.id,status:'finishing'});
        }
        if(pathname==='/api/agent/source-sync'){const result=await sourceSync.agent.execute(run,b.action,b.input||{});change();return json(res,result);}
        if(pathname==='/api/agent/source-candidates'){const result=b.finish?await sourceSync.agent.completeCandidate(run,b.candidateId):sourceSync.agent.stageCandidate(run,b);change();return json(res,result);}
        if(pathname==='/api/agent/discussions') {
          // Only the team roster is left of the discussion tools; questions and reviews go through wb call.
          if(Object.keys(b).some(k=>!['runId','action','input'].includes(k)))throw new Error(tr('home.discussionRequestContainsUnauthorizedFields'));
          if(b.action!=='peers')throw new Error(tr('wbCli.discussPeersUsage'));
          const peers=new RoleDiscussions(conversationView(reviewView(db,{projectId:run.projectId,roleId:run.roleId}),run),{online:id=>online(id)}).peers(run,b.input||{});
          // Who else is working in this project's other group chats (same folder under concurrent edits, the caller's own role
          // included): names, chat, device and status only, never their tasks or messages.
          const chat=conversationIdOf(run);
          peers.otherChats=db.activeRuns().filter(r=>r.projectId===run.projectId&&conversationIdOf(r)!==chat&&!terminal.has(r.status)).map(r=>({roleId:r.roleId,
            roleName:r.roleSnapshot?.name||db.get('roles',r.roleId)?.name||r.roleId,ownRole:r.roleId===run.roleId,
            chat:db.get('groupConversations',conversationIdOf(r))?.title||db.get('projects',r.projectId)?.defaultChatTitle||db.get('projects',r.projectId)?.name||conversationIdOf(r),nodeId:r.nodeId,status:r.status,updatedAt:r.updatedAt||null}));
          return json(res,peers);
        }
        // Independent-review isolation is applied to the data the read tools see, before search, pagination or summaries.
        const readView=conversationView(reviewView(db,{projectId:run.projectId,roleId:run.roleId}),run);
        if (pathname === '/api/agent/history/search') return json(res,new History(readView,{index:historyIndex}).search(run.projectId,agentConversationInput(run,b)));
        if (pathname === '/api/agent/history/read') return json(res,new History(readView,{index:historyIndex}).read(run.projectId,agentConversationInput(run,b)));
        if (pathname === '/api/agent/sessions/current') return json(res,sessionTools.current(run));
        if (pathname === '/api/agent/memory/search') {
          if(Object.keys(b).some(k=>!['runId','query','type','cli','device','since','limit'].includes(k)))throw new Error(tr('platformMemory.searchUsage'));
          return json(res,platformMemory.search(b,{projectId:run.projectId,runtime:run.roleSnapshot?.runtime||null,nodeId:run.nodeId||null}));
        }
        if (pathname === '/api/agent/plugins') {
          if(Object.keys(b).some(k=>!['runId','name','tool','input'].includes(k)))throw new Error(tr('plugins.usage',{name:b.name||'NAME'}));
          if(guestTurn(db,run))throw new Error(tr('plugins.guest'));
          return json(res,b.tool===undefined?{text:await plugins.guide(b.name)}:await plugins.call(b));
        }
        if (/^\/api\/agent\/device-(?:read|write|run)$/.test(pathname)) {
          // A role reads and writes another device's files as far as the project's settings allow on that device.
          return json(res,await deviceOperation(b,{owner:db.get('projects',run.projectId),projectId:run.projectId,usage:tr('wbCli.deviceUsage'),keys:['runId'],route:pathname.split('-').pop(),
            ...(isAssistantRun(run)?{sendFile:file=>assistantFiles.send(run,file),pageLinks}:{})}));
        }
        if (pathname === '/api/agent/conversation/summary') return json(res,new SessionTools(readView).chatSummary(run,b));
        if (pathname === '/api/agent/platform-relay') {
          if (!isAssistantRun(run)) throw new Error(tr('assistant.only'));
          const {runId:_run,...input}=b;
          if(input.item!==undefined)return json(res, await assistantReports.relay(run, input));
          assistantReports.assertAsked(run);return json(res, input.wechat===true ? await assistantReports.tellUser(run, input.text) : await assistantActions.call(run, input));
        }
        if (pathname === '/api/agent/setup/set') {
          if (!isAssistantRun(run)) throw new Error(tr('assistant.only'));
          assistantReports.assertAsked(run);return json(res, await assistantActions.set(b.change, run));
        }
        if (pathname === '/api/agent/setup/catalog' || pathname === '/api/agent/platform-history') {
          if (!isAssistantRun(run)) throw new Error(tr('assistant.only'));
          return json(res, pathname.endsWith('catalog') ? assistant.catalog(b.name) : await assistant.history(b));
        }
        if (pathname === '/api/agent/timers') {
          if (db.get('workers',run.nodeId)?.capabilities?.timerTools!==1) throw new Error(tr('home.upgradeCurrentWorkerUseScheduled'));
          // The assistant acts for the user when its timer fires, so only the user's own words may set one.
          if (isAssistantRun(run) && ['create','update','resume'].includes(b.action)) assistantReports.assertAsked(run);
          const result=timerAgent.execute(run,b.action,Object.fromEntries(Object.entries(b).filter(([key])=>!['runId','action'].includes(key))));
          if(b.action!=='list')change();
          return json(res,result);
        }
        if (pathname === '/api/agent/note') {
          const r = noteWithMentions({db,calls,rooms},run,b.text,b.roles); scheduleChat(); change(); return json(res, r, 201);
        }
        if(pathname==='/api/agent/conversation-tasks'){
          if(Object.keys(b).some(k=>!['runId','action','input'].includes(k)))throw new Error(tr('conversationTasks.invalid'));
          const result=new ConversationTasks(db).agent(run,b.action,b.input);
          if(['create','update'].includes(b.action))change();
          return json(res,result);
        }
        if (pathname === '/api/agent/calls') {
          const result=callWithMentions({db,calls,rooms,steering,online},run,b);
          // A correction (--kind steer|interrupt) reaches the teammate's device now, like a user's steer.
          for(const nodeId of result.dispatchNodeIds||[])dispatch(nodeId);
          scheduleChat(); change(); return json(res,result,201);
        }
        if (pathname === '/api/agent/wait') {
          const r = calls.wait(run, b.summary,{requestIds:b.requestIds,timeoutSeconds:b.timeoutSeconds}); change(); return json(res, { requestId: r.id, status: r.status,requestIds:r.waitRequestIds,deadlineAt:r.waitDeadlineAt,note: tr('home.endTurnNowExecutionSlot') });
        }
        if (pathname === '/api/agent/deliveries' || pathname === '/api/agent/deliveries/review') {
          const r = deliveries.request(run, pathname.endsWith('/review') ? {...b,purpose:'review'} : b); change(); return json(res, r, 201);
        }
        throw new Error(tr('home.unknownCollaborationEndpoint'));
      }
      if (pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write('event: change\ndata: {}\n\n'); viewers.add(res);
        req.on('close', () => viewers.delete(res)); return;
      }
      // Only explicit human close/release survives retirement, including release of an already closed review.
      const retiredReviewRoute=pathname.match(/^\/api\/projects\/([^/]+)\/collaboration-sessions\/([^/]+)\/(release|close)$/);
      if(retiredReviewRoute&&req.method==='POST'){
        const result=collaborationSessions[retiredReviewRoute[3]](retiredReviewRoute[1],decodeURIComponent(retiredReviewRoute[2]));
        scheduleChat();change();return json(res,result);
      }
      // Every other collaboration write remains gone; collection is never reopened.
      if(/^\/api\/projects\/[^/]+\/collaboration-sessions(?:\/|$)/.test(pathname)&&req.method!=='GET')
        return json(res,{error:tr('collabSessions.retired')},410);
      const queueRoute=pathname.match(/^\/api\/projects\/([^/]+)\/collaboration-sessions\/(queue|queue-config)$/);
      if(queueRoute&&req.method==='GET')return json(res,queueRoute[2]==='queue'?new SessionQueue(db).status(queueRoute[1]):queueConfig(db,queueRoute[1]));
      const collabListRoute=pathname.match(/^\/api\/projects\/([^/]+)\/collaboration-sessions$/);
      if(collabListRoute&&req.method==='GET')return json(res,{items:collaborationSessions.list(collabListRoute[1])});
      const reassignRoute=pathname.match(/^\/api\/projects\/([^/]+)\/requests\/([^/]+)\/reassign$/);
      if(reassignRoute&&req.method==='POST'){const r=reassignRequest(db,calls,reassignRoute[1],decodeURIComponent(reassignRoute[2]),(await body(req)).roleId);scheduleChat();change();return json(res,r);}
      const discussionBudgetRoute=pathname.match(/^\/api\/projects\/([^/]+)\/discussions\/budget$/);
      if(discussionBudgetRoute&&req.method==='POST') {
        const result=discussions.extendBudget({kind:'human',projectId:discussionBudgetRoute[1]},await body(req));change();return json(res,result);
      }
      const discussionReplyRoute=pathname.match(/^\/api\/projects\/([^/]+)\/discussions\/([^/]+)\/(reply|resolve)$/);
      // GET .../reply?requestId= answers only whether this user reply request was already accepted; it changes nothing.
      if(discussionReplyRoute&&discussionReplyRoute[3]==='reply'&&req.method==='GET')return json(res,discussions.userReplyReceipt(discussionReplyRoute[1],discussionReplyRoute[2],url.searchParams.get('requestId')));
      if(discussionReplyRoute&&req.method==='POST') {
        const input=await body(req);if(input.threadId&&input.threadId!==discussionReplyRoute[2])throw new Error(tr('home.threadIdMismatch'));
        const result=discussions[discussionReplyRoute[3]==='reply'?'userReply':'userResolve'](discussionReplyRoute[1],{...input,threadId:discussionReplyRoute[2]});scheduleChat();change();return json(res,result);
      }
      if (pathname === '/api/projects' && req.method === 'POST') {
        const b = await body(req);
        const supervisor = b.supervisor || {};
        validateLocalSupervisor(db.get('workers', supervisor.nodeId), supervisor, online(supervisor.nodeId));
        if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 80) throw new Error(tr('home.projectNameMustBe1'));
        if (b.description !== undefined && (typeof b.description !== 'string' || b.description.length > 12000)) throw new Error(tr('home.projectDescriptionMustBeAt'));
        const id = b.requestId || randomUUID();
        if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error(tr('home.invalidCreateRequestId'));
        const folder = folderName(b.folderName || `project-${id.slice(0,8)}`);
        if(b.localRoot!==undefined&&typeof b.localRoot!=='string')throw Error('Select an absolute folder path');
        const localRoot=b.localRoot?.trim()||'';
        const creationSignature=JSON.stringify([b.name.trim(),b.description||'',folder,supervisor.nodeId,supervisor.runtime,supervisor.model,supervisor.effort||'',supervisor.permissionScope||null,...(localRoot?[localRoot]:[])]);
        const previousProject=db.get('projects',id);
        if (previousProject) {
          if(previousProject.creationSignature && previousProject.creationSignature!==creationSignature) throw new Error(tr('home.createRequestHasAlreadyCompleted'));
          return json(res, previousProject);
        }
        if (db.list('projects').some(p => p.folderName === folder)) throw new Error(tr('home.projectFolderNameAlreadyIn'));
        const worker = db.get('workers',supervisor.nodeId);
        if (worker.capabilities?.projectSpace !== 1) throw new Error(tr('home.upgradeWorkerOnSupervisorDevice'));
        return await withFolderPreparation(localRoot?{nodeId:supervisor.nodeId,scope:`project:${id}`,path:localRoot,operationId:id}:null,async selectedGrant=>{
        const checked = selectedGrant?{localRoot:selectedGrant.root,git:null,managed:false,folderName:folder}:await workerQuery({ nodeId: supervisor.nodeId }, 'project_directory', { projectId: id, folder, workspaceRoot:worker.workspaceRoot || worker.allowedRoots?.[0] });
        // The node may disconnect during the check; the project, Supervisor, and initialization message must be persisted together.
        validateLocalSupervisor(db.get('workers', supervisor.nodeId), supervisor, online(supervisor.nodeId));
        const r = db.transaction(() => {
          const repeated=db.get('projects',id);if(repeated){if(repeated.creationSignature!==creationSignature)throw Error(tr('home.createRequestHasAlreadyCompleted'));return repeated;}
          const p = db.createProject({ ...b, id, root: '', repoUrl: '' });
          db.bindWorkspace(p.id, supervisor.nodeId, checked);
          activateFolderBinding(selectedGrant);
          const supervisorConfig=coordinator.saveSupervisor(p.id, supervisor.nodeId, { ...supervisor, enabled: true });
          const roleId = `supervisor-${p.id}`;
          db.put('roles', { id: roleId, projectId: p.id, name: tr('home.supervisor'), systemSupervisor: true,
            nodeId: supervisor.nodeId, runtime: supervisor.runtime, model: supervisor.model, effort: supervisor.effort || null,
            mode: 'workspace-write', autoApprove: true, enabled: true, configured: true,permissionScope:supervisorConfig.permissionScope,
            instructions: setupRules(), revision: 1 });
          const project = db.put('projects', { ...p, folderName:folder, creationSignature, projectScope:true, supervisorNodeId: supervisor.nodeId, supervisorRoleId: roleId, setupStatus: 'ready' });
          db.put('roomMessages', { id: `welcome-${id}`, projectId: id, sender: 'system', senderName: tr('home.projectAssistant'), taskIds: [],
            text: tr('home.projectDirectorySupervisorReadyYou'), createdAt: new Date().toISOString() });
          rooms.touch(id);
          return project;
        });
        // Asked for in the create dialog: the picked folder is mirrored on the other servers and synced, in the background.
        if(selectedGrant&&b.syncDevices===true&&!r.syncSetup)void projectSyncSetup.run(id,supervisor.nodeId).then(()=>rooms.touch(id)).catch(error=>console.error('Project sync setup:',error.message));
        change(); return json(res, r, 201);
        });
      }
      if (pathname === '/api/tasks' && req.method === 'POST') { const r = db.createTask(await body(req)); change(); return json(res, r, 201); }
      let m;
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/proactive-followup$/))){
        if(req.method==='GET')return json(res,proactiveFollowup.view(m[1],url.searchParams.get('conversationId')??undefined));
        if(req.method==='POST'){const result=proactiveFollowup.save(m[1],await body(req));change();return json(res,result);}
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/concurrent-writes$/)) && req.method==='POST') {
        // A manual, per-project switch: roles on one device may then run at the same time, even on the same files.
        const input=await body(req),project=db.get('projects',m[1]);
        if(!project||project.systemConfig)return json(res,{error:tr('home.projectNotFound')},404);
        assertProjectReady(db,project.id);
        if(typeof input.enabled!=='boolean')return json(res,{error:tr('home.concurrentWritesNeedsBoolean')},400);
        const saved=db.put('projects',{...project,allowConcurrentWrites:input.enabled,updatedAt:new Date().toISOString()});
        change();scheduleChat();return json(res,{allowConcurrentWrites:saved.allowConcurrentWrites});
      }
      // Platform memory: one shared set for every project; Settings → Memory reads and edits it.
      if((m=pathname.match(/^\/api\/memories(?:\/([^/]+))?$/))) {
        const id=m[1]&&decodeURIComponent(m[1]);
        if(!id&&req.method==='GET')return json(res,platformMemory.list(Object.fromEntries(['query','type','offset','limit'].filter(key=>url.searchParams.has(key)).map(key=>[key,url.searchParams.get(key)]))));
        if(!id&&req.method==='POST'){const result=platformMemory.save(await body(req));change();return json(res,result);}
        if(id==='organize'&&req.method==='POST'){
          if(!normalizePlatformSettings(db.get('settings','main')).memoryOrganizer.nodeId)throw new Error(tr('platformMemory.organizerNotConfigured'));
          const result=platformMemory.request();change();return json(res,result);
        }
        if(id&&req.method==='PUT'){const result=platformMemory.save({...await body(req),id});change();return json(res,result);}
        if(id&&req.method==='DELETE'){const result=platformMemory.remove(id);change();return json(res,result);}
      }
      // Plugins: Settings → Plugins adds, checks, turns off and deletes them; Workbench's own ones have a switch only.
      if((m=pathname.match(/^\/api\/plugins\/builtin\/([a-z-]+)$/))&&req.method==='PUT') {
        // Remote access is switched where it can be proven that the request comes from the Home computer itself.
        if(m[1]==='remote-access')return json(res,{error:tr('plugins.remoteAccessLocal')},403);
        const result=builtinPlugins.set(m[1],(await body(req,1000)).enabled);change();return json(res,result);
      }
      if((m=pathname.match(/^\/api\/plugins(?:\/([^/]+?)(\/check)?)?$/))) {
        const id=m[1]&&decodeURIComponent(m[1]);
        if(!id&&req.method==='GET')return json(res,plugins.list());
        if(!id&&req.method==='POST')return json(res,await plugins.save(await body(req,64*1024)));
        if(id&&m[2]&&req.method==='POST')return json(res,await plugins.check(id));
        if(id&&!m[2]&&req.method==='PUT')return json(res,await plugins.save({...await body(req,64*1024),id}));
        if(id&&!m[2]&&req.method==='DELETE')return json(res,await plugins.remove(id));
      }
      if((m=pathname.match(/^\/api\/tasks\/([^/]+)\/detail$/)) && req.method==='GET') {
        const task=db.get('tasks',decodeURIComponent(m[1]));
        if(!task)return json(res,{error:tr('home.taskNotFound')},404);
        return json(res,{task});
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/history\/(search|read)$/)) && req.method==='GET') {
        const input=Object.fromEntries(url.searchParams);for(const key of ['offset','limit'])if(input[key]!==undefined)input[key]=Number(input[key]);
        return json(res,history[m[2]](m[1],input));
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/scheduled-jobs$/))) {
        if(req.method==='GET')return json(res,scheduledJobs.list(m[1],url.searchParams.get('conversationId')??undefined));
        if(req.method==='POST'){const result=scheduledJobs.save(m[1],await body(req),{guest:isGuest(req)});change();return json(res,result);}
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/scheduled-jobs\/([^/]+)\/(toggle|run|delete)$/)) && req.method==='POST') {
        const b=await body(req);
        assertConversationRecord({projectId:m[1],conversationId:resolveConversationId(db,m[1],b.conversationId)},db.get('scheduledJobs',m[2]));
        const result=m[3]==='toggle'?scheduledJobs.pause(m[1],m[2],b.enabled,b.revision):m[3]==='run'?scheduledJobs.runNow(m[1],m[2]):scheduledJobs.remove(m[1],m[2],b.revision);
        scheduleChat();change();return json(res,result);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/prepare\/([^/]+)$/)) && req.method === 'POST') return json(res,await projectsAdmin.prepare(m[1],m[2]));
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/repositories$/)) && req.method === 'POST') return json(res,await projectsAdmin.repository(m[1],await body(req)));
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/repositories\/([a-zA-Z0-9_-]{1,40})(?:\/(branch|align)|\/devices\/([^/]+))?$/))) {
        const [,projectId,key,action,nodeId]=m;
        if(action==='branch'&&req.method==='POST')return json(res,repositoryDevices.setBranch(projectId,key,await body(req)));
        if(action==='align'&&req.method==='POST')return json(res,await repositoryDevices.align(projectId,key,await body(req)));
        if(nodeId&&req.method==='POST')return json(res,await repositoryDevices.moveDevice(projectId,key,decodeURIComponent(nodeId),await body(req)));
        if(nodeId&&req.method==='DELETE')return json(res,repositoryDevices.removeDevice(projectId,key,decodeURIComponent(nodeId)));
        if(!action&&!nodeId&&req.method==='DELETE')return json(res,repositoryDevices.removeRepository(projectId,key));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/setup-proposals\/([^/]+)\/(approve|reject)$/)) && req.method === 'POST') {
        if (m[3] === 'reject') { setup.reject(m[1], m[2]); return json(res, { rejected: true }); }
        return json(res, await setup.approve(m[1], m[2]));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/deliveries\/([^/]+)\/approve$/)) && req.method === 'POST') {
        const r = deliveries.approve(m[1], m[2]); scheduleChat(); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/calls\/([^/]+)\/cancel$/)) && req.method === 'POST') {
        const id = decodeURIComponent(m[2]);
        if (db.get('coordinationRequests', id)?.projectId !== m[1]) throw new Error(tr('home.callDoesNotBelongProject'));
        for (const runId of calls.cancel(id)) { const run = db.requestStop(runId, `cancel-call:${runId}`); dispatch(run.nodeId); }
        change(); return json(res, db.get('coordinationRequests', id));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/supervisors\/([^/]+)$/)) && req.method === 'PUT') {
        const b = await body(req);
        validateLocalSupervisor(db.get('workers', m[2]), b, online(m[2]));
        const project = db.get('projects', m[1]);
        if (project?.supervisorNodeId !== m[2] && db.activeRuns().some(r => r.projectId === m[1] && !terminal.has(r.status))) throw new Error(tr('home.supervisorDeviceCanOnlyBe'));
        if (!db.get('workspaces',`${m[1]}:${m[2]}`)) await projectsAdmin.prepare(m[1],m[2]);
        if (b.enabled && !runtimeReportFresh(db.get('workers', m[2]), b.runtime)) {
          if (!online(m[2])) throw new Error(tr('home.supervisorDeviceOfflineConnectIt'));
          await workerQuery({ nodeId: m[2] }, 'runtimes', null, 25000);
        }
        const r = coordinator.saveSupervisor(m[1], m[2], b); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/coordination-settings$/)) && req.method === 'POST') {
        const r = coordinator.configureProject(m[1], await body(req)); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/workers\/([^/]+)\/runtimes$/)) && req.method === 'POST') {
        if (!db.get('workers', m[1])?.capabilities?.runtimeDiscovery) throw new Error(tr('home.upgradeWorkerOnDevice'));
        const result = await workerQuery({ nodeId: m[1] }, 'runtimes', null, 25000);
        change(); return json(res, result);
      }
      if ((m = pathname.match(/^\/api\/workers\/([^/]+)\/directories$/)) && req.method === 'POST') {
        if (db.get('workers', m[1])?.capabilities?.directoryCreate !== 1) throw new Error(tr('folders.upgradeCreateFolder'));
        const input = await body(req);
        return json(res, await workerQuery({ nodeId: m[1] }, 'directory_create', { path: input.path, name: input.name }), 201);
      }
      if ((m = pathname.match(/^\/api\/workers\/([^/]+)\/directories$/)) && req.method === 'GET') {
        if (!db.get('workers', m[1])?.capabilities?.projectBrowser) throw new Error(tr('home.upgradeNodeUseDirectorySelection'));
        return json(res, await workerQuery({ nodeId: m[1] }, 'directories', { path: url.searchParams.get('path'), offset: Number(url.searchParams.get('offset') || 0) }));
      }
      // A folder or file linked in a reply opens in the page: a folder lists one level, a file shows its first text page.
      // Only inside that run's workspace, project root or project folder on its device; the Worker's device read refuses
      // secret names, private handoffs and binary content, and checks the folder grant.
      if ((m = pathname.match(/^\/api\/runs\/([^/]+)\/local$/)) && req.method === 'GET') {
        const run=db.get('runs',m[1]);if(!run?.workspace)throw new Error(tr('home.runNotFound2'));
        const root=db.get('workspaces',`${run.projectId}:${run.nodeId}`)?.localRoot||run.projectRoot||run.workspace;
        const target=runOpenablePath(run,root,url.searchParams.get('path'));
        if(!target)throw new Error(tr('folders.pathOutsideProject'));
        const worker=db.get('workers',run.nodeId);
        if(!online(run.nodeId))throw new Error(tr('wbCli.deviceOffline',{device:worker?.name||run.nodeId}));
        if(!(worker?.capabilities?.deviceRead>=1))throw new Error(tr('wbCli.deviceUpgrade',{device:worker?.name||run.nodeId}));
        const read=(list,extra={})=>workerQuery({nodeId:run.nodeId,projectId:run.projectId},'device_read',{root,path:target,list,...extra},15000);
        // The link does not say whether it names a folder or a file: try the folder first.
        try { return json(res,{kind:'folder',...await read(true)}); }
        catch(error) { if(!/not_a_folder/.test(error.message))throw error; }
        return json(res,{kind:'file',...await read(false,{offset:0,limit:65536})});
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/workspaces\/([^/]+)\/open$/)) && req.method === 'POST') {
        const project=db.get('projects',m[1]),worker=db.get('workers',m[2]),binding=db.get('workspaces',`${m[1]}:${m[2]}`);
        if(!project||!binding?.localRoot)throw new Error(tr('folders.projectBindingRequired'));
        if(!worker||resolveNodeKind(worker.nodeKind,worker.platform)!=='local')throw new Error(tr('folders.localDeviceRequired'));
        if(worker.capabilities?.openProjectFolder!==1)throw new Error(tr('folders.upgradeLocalWorker'));
        return json(res,await workerQuery({nodeId:worker.id,projectId:project.id},'open_project_folder',binding.localRoot,15000));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)$/)) && req.method === 'POST') {
        const r = db.updateProject(m[1], await body(req)); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)$/)) && req.method === 'DELETE') {
        const grants=db.list('folderGrants').filter(g=>g.scope===`project:${m[1]}`);
        const r = db.deleteProject(m[1]);for(const grant of grants)await cancelFolderBinding(grant);change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/git-versions$/)) && req.method === 'POST') {
        return json(res,await projectGitVersions.refresh(m[1]));
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/cli-recovery$/))&&req.method==='POST'){
        return json(res,await cliRecovery.confirm(m[1],m[2],await body(req)));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/archive$/)) && req.method === 'POST') {
        const r = rooms.archiveRole(m[1], m[2]); change(); return json(res, r);
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/cli-switch\/preview$/))&&req.method==='POST') {
        const preview=roleSwitches.preview(m[1],m[2],await body(req));
        return json(res,{supported:true,from:preview.role.runtime,to:preview.candidate.runtime});
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/cli-switches(?:\/([^/]+)(?:\/(renew|cancel))?)?$/))) {
        if(!m[3]&&req.method==='POST') {const op=roleSwitches.begin(m[1],m[2],await body(req));change();return json(res,roleSwitchView(op));}
        if(m[3]) {
          let op=roleSwitches.get(m[1],m[2],m[3]);
          if(req.method==='POST'&&m[4]==='renew')op=roleSwitches.renew(op.id,(await body(req)).leaseId);
          else if(req.method==='POST'&&m[4]==='cancel')op=roleSwitches.cancel(op.id,'operator');
          else if(req.method!=='GET'||m[4])throw new Error('Unsupported CLI switch action.');
          if(req.method==='POST')change();return json(res,roleSwitchView(op));
        }
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/history\/clear$/))&&req.method==='POST') {
        const input=await body(req),result=new RoleSessions(db).clearHistory(m[1],m[2],input.sessionId||null,input);
        change();return json(res,result);
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/session\/reset$/))&&req.method==='POST') {
        const input=await body(req),conversationId=resolveConversationId(db,m[1],input.conversationId);
        const role=db.get('roles',m[2]);if(role?.projectId!==m[1])throw new Error(tr('home.roleDoesNotBelongProject'));
        if(db.list('tasks').some(task=>task.projectId===m[1]&&conversationIdOf(task)===conversationId&&task.roleId===m[2]&&['ready','in_progress'].includes(task.status)))throw new Error(tr('home.roleStillHasUnfinishedAssignments'));
        if(db.list('coordinationRequests').some(request=>request.projectId===m[1]&&conversationIdOf(request)===conversationId&&request.targetRoleId===m[2]&&!['succeeded','failed','cancelled'].includes(request.status)))throw new Error(tr('home.roleStillHasUnfinishedCollaboration'));
        const session=new RoleSessions(db).currentForGroup(m[1],m[2],input);
        if(!session)throw new Error(tr('home.roleHasNoCurrentSession'));
        if(projectTerminalLock(db,m[1],role.nodeId))throw new Error(tr('home.deviceStillUnderManualTakeover'));
        const archived=new RoleSessions(db).archive(session.id);change();return json(res,archived);
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/sessions\/([^/]+)\/read$/))&&req.method==='GET') {
        if(!db.get('projects',m[1]))throw new Error(tr('home.projectNotFound'));
        return json(res,sessionTools.read({projectId:m[1],conversationId:resolveConversationId(db,m[1],url.searchParams.get('conversationId')??undefined)},m[2],{
          offset:Number(url.searchParams.get('offset')||0),limit:Number(url.searchParams.get('limit')||4000),version:url.searchParams.get('version')}));
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/sessions\/([^/]+)\/summary$/))&&req.method==='GET') {
        if(!db.get('projects',m[1]))throw new Error(tr('home.projectNotFound2'));
        return json(res,sessionTools.summary({projectId:m[1],conversationId:resolveConversationId(db,m[1],url.searchParams.get('conversationId')??undefined)},m[2]));
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/definition$/)) && req.method === 'PATCH') {
        const r = rooms.updateRoleDefinition(m[1], m[2], await body(req)); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/roles$/)) && req.method === 'POST') {
        const b = await body(req);
        if (!(b.id && b.enabled === false)) {
          if (!online(b.nodeId)) throw new Error(tr('home.selectedDeviceOfflineChooseOnline'));
          if (!db.get('workers', b.nodeId)?.capabilities?.runtimeDiscovery) throw new Error(tr('home.upgradeWorkerOnDevice2'));
          const binding = roleWorkspace(db, m[1], b.nodeId, b.repositoryId); if (!binding) throw new Error(tr('home.configureRepositoryDirectoryForSelected'));
          if (!runtimeReportFresh(db.get('workers', b.nodeId), b.runtime)) await workerQuery({ nodeId: b.nodeId }, 'runtimes', null, 25000);
          await workerQuery({ nodeId: b.nodeId,projectId:m[1] }, 'workspace_check', binding.localRoot);
          if (roleWorkspace(db, m[1], b.nodeId, b.repositoryId)?.localRoot !== binding.localRoot) throw new Error(tr('home.projectDirectoryHasChangedSave'));
          if (!online(b.nodeId)) throw new Error(tr('home.deviceHasGoneOfflineTry'));
        }
        const r = rooms.saveRole(m[1], b); scheduleChat(); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/messages$/))) {
        // ?id= is a read-only receipt for one composer send (same route, authentication and project scope as the list).
        if (req.method === 'GET' && url.searchParams.has('id')) return json(res, rooms.messageReceipt(m[1], url.searchParams.get('id'), url.searchParams.get('conversationId') ?? undefined));
        if (req.method === 'GET') return await sendBufferedResponse(req,res,Buffer.from(JSON.stringify(rooms.messages(m[1],url.searchParams.get('before'),url.searchParams.get('conversationId')??undefined,url.searchParams.get('afterReceipt')))),{ 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
        if (req.method === 'POST') {
          const {via:_via,relay:_relay,guest:_guest,scheduledJobId:_job,...input} = await body(req);
          // In the assistant's conversation an answer by letter goes straight to the question it belongs to.
          const taken = m[1]===ASSISTANT_PROJECT_ID&&!input.attachmentIds?.length&&/^[a-zA-Z0-9_-]{1,100}$/.test(input.clientMessageId||'') ? assistantReports.takeChoice({id:input.clientMessageId,text:input.text,replyToId:input.replyToId||null}) : null;
          const r = taken || db.transaction(() => rooms.post(m[1], {...input,guest:isGuest(req)}));
          scheduleChat(); change(); return json(res, r, 201);
        }
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/steer$/)) && req.method === 'POST') {
        const input=await body(req);
        // Claude and Codex roles take the message into their running turn (or queue it first) instead of being interrupted.
        const added=steering.supplement(m[1],m[2],input,{online});
        if(added){if(added.nodeId)dispatch(added.nodeId);scheduleChat();change();return json(res,added);}
        const result=steering.request(m[1],m[2],input.commandId,input);
        // A steer for a role that is only waiting stops nothing; only an interrupted running turn has runs to wait for.
        for(const id of result.waitForRunIds||[])dispatch(db.get('runs',id).nodeId);
        scheduleChat();change();return json(res,result);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/queue\/pause$/)) && req.method === 'POST') {
        const r = rooms.setQueuePaused(m[1], await body(req)); scheduleChat(); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/queue\/order$/)) && req.method === 'POST') {
        const r = rooms.reorderQueue(m[1], await body(req)); scheduleChat(); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/edit-queued$/)) && req.method === 'POST') {
        const input=await body(req),result=db.transaction(()=>{const recalled=rooms.editQueuedMessage(m[1],m[2],input);for(const id of recalled.requestIds)calls.cancel(id);return recalled;});
        change();return json(res,result);
      }
      if ((m = pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/)) && req.method === 'POST') {
        const r = rooms.cancel(m[1]); if (r.requestId) calls.cancel(r.requestId); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/workspaces\/([^/]+)$/)) && req.method === 'POST') {
        if (!db.get('projects', m[1])) throw new Error(tr('home.projectNotFound3'));
        projectsAdmin.check(m[1]);
        if (!db.get('workers', m[2])?.capabilities?.workspaceBindings) throw new Error(tr('home.upgradeWorkerBeforeConfiguringWorkspace'));
        const b = await body(req);
        const oldGrant=db.get('folderGrants',`${m[2]}:project:${m[1]}`),worker=db.get('workers',m[2]);
        return await withFolderPreparation(worker.capabilities?.localFolderSelection===1?{nodeId:m[2],scope:`project:${m[1]}`,path:b.localRoot,operationId:b.requestId||randomUUID()}:null,async grant=>{
        const checked = grant?{localRoot:grant.root,git:null}:await workerQuery({ nodeId: m[2],projectId:m[1] }, 'workspace_check', b.localRoot);
        const r = db.transaction(()=>{projectsAdmin.check(m[1]);const binding=db.bindWorkspace(m[1],m[2],checked);activateFolderBinding(grant);return binding;});
        if(oldGrant?.grant?.id!==grant?.id)await cancelFolderBinding(oldGrant);change(); return json(res, r);
        });
      }
      if ((m = pathname.match(/^\/api\/tasks\/([^/]+)\/accept$/)) && req.method === 'POST') {
        const r = db.acceptTask(m[1], (await body(req)).runId); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/tasks\/([^/]+)\/start$/)) && req.method === 'POST') {
        const b = await body(req);
        if (db.get('tasks', m[1])?.origin === 'chat') throw new Error(tr('home.groupChatExecutionsScheduledAutomatically'));
        if (!db.get('commands', b.commandId || '') && !online(b.nodeId)) throw new Error(tr('home.selectOnlineWorker'));
        const r = db.startTask(m[1], b); dispatch(r.nodeId); change(); return json(res, r);
      }
      if ((m = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/)) && req.method === 'POST') {
        const b = await body(req), run = db.get('runs', m[1]);
        if (!run || typeof b.commandId !== 'string' || !b.commandId) throw new Error(tr('home.executionNotFoundInvalidCommand'));
        if(b.conversationId!==undefined)assertConversationRecord({projectId:run.projectId,conversationId:resolveConversationId(db,run.projectId,b.conversationId)},run);
        if(b.roleSessionId&&b.roleSessionId!==run.roleSessionId)throw new Error(tr('conversations.recordMismatch'));
        const stopped=calls.stopRun(run.id,b.commandId);
        for(const id of stopped.stopRunIds){const target=db.get('runs',id);if(target)dispatch(target.nodeId);}
        change();return json(res,stopped.run);
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/terminals\/refresh$/))&&req.method==='POST')return json(res,await refreshProjectTerminals(m[1]));
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/terminal$/)) && req.method==='POST') {
        const [_,projectId,roleId]=m,b=await body(req);
        const conversationId=resolveConversationId(db,projectId,b.conversationId);
        if(b.roleSessionId)new RoleSessions(db).currentForGroup(projectId,roleId,b);
        if(['release','stop'].includes(b.action)) {
          const claim=db.get('terminalSessions',b.id);
          assertConversationRecord({projectId,conversationId},claim);
          if(claim?.kind!=='new'||claim.projectId!==projectId||claim.roleId!==roleId)throw new Error(tr('home.thereNoTerminalTakeoverFor'));
          return json(res,await returnTerminal(claim,b.action));
        }
        if(b.action!=='prepare'||typeof b.operationId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(b.operationId))throw new Error(tr('home.invalidTakeoverAction'));
        const repeated=db.get('terminalSessions',b.operationId);
        if(repeated) {
          assertConversationRecord({projectId,conversationId},repeated);
          if(repeated.kind!=='new'||repeated.projectId!==projectId||repeated.roleId!==roleId)throw new Error(tr('home.invalidTakeoverAction'));
          if(repeated.status==='prepared')return json(res,terminalLaunchView(repeated));
          throw new Error(tr('roleTerminal.pending'));
        }
        const {role,worker,workspace}=newTerminalBinding(db,projectId,roleId,id=>online(id)&&sockets.get(id).workerReady,conversationId),device=db.list('devices').find(d=>d.nodeId===role.nodeId);
        if(worker.nodeKind==='cloud'&&!device)throw new Error(tr('home.cloudDeviceMissingSshRegistration'));
        // A scoped role needs a Worker that applies the scope to terminals too; an older Worker would silently use legacy flags.
        if(role.permissionScope&&worker.capabilities?.permissionContract!==1)throw new Error(tr('rolePermissions.worker_unsupported',{scope:role.permissionScope}));
        const claim={id:b.operationId,kind:'new',projectId,conversationId,roleId,nodeId:role.nodeId,runtime:role.runtime,model:role.model,status:'preparing',createdAt:new Date().toISOString()};
        db.put('terminalSessions',claim);change();
        try {
          const settings=normalizePlatformSettings(db.get('settings','main'));
          const info=await workerQuery(claim,'terminal_new',{id:claim.id,projectId,roleId,nodeId:role.nodeId,workspace,
            roleSettings:{runtime:role.runtime,model:role.model,effort:role.effort||null,name:role.name,instructions:role.instructions||'',...(role.permissionScope?{permissionScope:role.permissionScope}:{})},
            platformPrompt:settings.platformPrompt,supervisorPrompt:role.systemSupervisor&&!role.platformAssistant?settings.supervisorPrompt:'',
            projectNotes:projectNotesText(conversationNotes(db,projectId,conversationId).description)},30000);
          const identityFile=b.useLocalSshKey===true&&process.platform==='darwin'&&device?(await credentials.get(device.id))?.keyPath:null;
          const command=terminalCommand(info,device||null,identityFile),value=terminalLaunchView({...claim,...info,status:'prepared',command});
          publishNewTerminal(db,claim,value);change();return json(res,value);
        }catch(error){
          const current=db.get('terminalSessions',claim.id);
          if(['released','cancelled'].includes(current?.status))throw error;
          let status='blocked';try{await workerQuery(claim,'terminal_release',{id:claim.id});status='released';}catch{}
          const after=db.get('terminalSessions',claim.id);
          if(!['released','cancelled'].includes(after?.status))db.put('terminalSessions',{...claim,status,error:error.message});change();throw error;
        }
      }
      if ((m = pathname.match(/^\/api\/runs\/([^/]+)\/terminal$/)) && req.method === 'POST') {
        const b=await body(req), r=db.get('runs',m[1]);
        if(!r)throw new Error(tr('home.runNotFound'));
        if(b.conversationId!==undefined)assertConversationRecord({projectId:r.projectId,conversationId:resolveConversationId(db,r.projectId,b.conversationId)},r);
        if(b.roleSessionId&&b.roleSessionId!==r.roleSessionId)throw new Error(tr('conversations.recordMismatch'));
        const existing=['release','stop'].includes(b.action)&&b.id?db.get('terminalSessions',b.id):projectTerminalLock(db,r.projectId,r.nodeId);
        if(['release','stop'].includes(b.action)) {
          if(!existing || existing.runId!==r.id||existing.projectId!==r.projectId||existing.nodeId!==r.nodeId)throw new Error(tr('home.thereNoTerminalTakeoverFor'));
          return json(res,await returnTerminal(existing,b.action));
        }
        if(b.action!=='prepare')throw new Error(tr('home.invalidTakeoverAction'));
        if(r.historyClearedAt)throw new Error(tr('roleSessions.historyWasCleared'));
        if(existing) {
          if(existing.runId===r.id && existing.status==='prepared')return json(res,terminalLaunchView(existing));
          throw new Error(tr('home.projectOnDeviceAlreadyUnder'));
        }
        const folder=folderProjectIds(db,r.projectId,r.nodeId);
        if(!terminal.has(r.status) || db.activeRuns().some(other=>folder.includes(other.projectId)&&other.nodeId===r.nodeId&&!terminal.has(other.status)))throw new Error(tr('home.projectStillExecutingOnDevice'));
        const worker=db.get('workers',r.nodeId);
        if(worker?.capabilities?.terminalResume!==1)throw new Error(tr('home.upgradeWorkerOnDeviceFirst'));
        const device=db.list('devices').find(d=>d.nodeId===r.nodeId);
        if(worker.nodeKind==='cloud' && !device)throw new Error(tr('home.cloudDeviceMissingSshRegistration'));
        const claim={id:randomUUID(),projectId:r.projectId,conversationId:conversationIdOf(r),nodeId:r.nodeId,runId:r.id,status:'preparing',createdAt:new Date().toISOString()};
        db.put('terminalSessions',claim);change();
        try {
          const info=await workerQuery(r,'terminal_prepare',{id:claim.id},30000);
          // The registered key path is reused only when accessed from the same Mac; when accessed from another computer, that computer's own SSH configuration is responsible.
          const identityFile=b.useLocalSshKey===true && process.platform==='darwin' && device ? (await credentials.get(device.id))?.keyPath : null;
          const command=terminalCommand(info,device || null,identityFile);
          const value=terminalLaunchView({...claim,...info,status:'prepared',command});
          db.transaction(()=>{if(db.get('terminalSessions',claim.id)?.status!=='preparing')throw new Error(tr('roleTerminal.pending'));db.put('terminalSessions',value);});change();return json(res,value);
        } catch(error) {
          if(['released','cancelled'].includes(db.get('terminalSessions',claim.id)?.status))throw error;
          let status='blocked';
          try { await workerQuery(r,'terminal_release',{id:claim.id});status='released'; } catch {}
          const current=db.get('terminalSessions',claim.id);
          if(!['released','cancelled'].includes(current?.status))db.put('terminalSessions',{...current,...claim,status,error:error.message});change();throw error;
        }
      }
      if ((m = pathname.match(/^\/api\/projects\/([^/]+)\/artifacts$/)) && req.method === 'GET') {
        return json(res,await recentOutputs.get(m[1],{refresh:url.searchParams.get('refresh')==='1',wait:url.searchParams.get('wait')==='1'}));
      }
      if((m=pathname.match(/^\/api\/projects\/([^/]+)\/(local-files|local-file)$/))&&req.method==='GET'){
        return json(res,m[2]==='local-files'?await projectFiles.list(m[1]):await projectFiles.read(m[1],url.searchParams.get('scopeId'),url.searchParams.get('path'),{metadata:url.searchParams.get('metadata')==='1'}));
      }
      if ((m = pathname.match(/^\/api\/runs\/([^/]+)\/media$/)) && req.method === 'GET') {
        const r = db.get('runs', m[1]); if (!r) throw new Error(tr('home.runNotFound2'));
        return json(res, await mediaStreams.describe(mediaStreams.sourceForRun(r, url.searchParams.get('path'))));
      }
      if ((m = pathname.match(/^\/api\/runs\/([^/]+)\/(detail|events|files|file|document)$/)) && req.method === 'GET') {
        const r = db.get('runs', m[1]); if (!r) throw new Error(tr('home.runNotFound2'));
        if(m[2]==='detail')return json(res,{run:r,task:db.get('tasks',r.taskId)});
        if (m[2] === 'events') {
          const after=Number(url.searchParams.get('after')||0);
          if(!Number.isSafeInteger(after)||after<0)throw new Error(tr('home.invalidEventCursor'));
          const limit=url.searchParams.has('limit')?Number(url.searchParams.get('limit')):null;
          if(limit!==null&&(!Number.isSafeInteger(limit)||limit<1||limit>1000))throw new Error(tr('home.invalidEventCursor'));
          const events=db.events(r.id,after,limit===null?-1:limit+1);
          return json(res, { events:limit===null?events:events.slice(0,limit),...(limit===null?{}:{hasMore:events.length>limit,runState:{status:r.status,lastSeq:r.lastSeq,finishedAt:r.finishedAt}}) });
        }
        if(['file','document'].includes(m[2])){
          const path=url.searchParams.get('path');
          if(url.searchParams.get('source')==='recorded'){
            if(db.get('workers',r.nodeId)?.capabilities?.recordedArtifacts!==1)throw Error('Upgrade the source Worker to read recorded artifacts.');
            const homeRecordedPath=recordedArtifactPath(db,r,path);
            return json(res,await workerQuery(r,'artifact_source',{path,homeRecordedPath,metadata:url.searchParams.get('metadata')==='1',expectedHash:url.searchParams.get('sha256'),expectedCommit:url.searchParams.get('commit')},30000));
          }
          const ref=projectFiles.reference(r,path);if(ref&&!projectFiles.legacyReadable(r))return json(res,await projectFiles.read(r.projectId,ref.scopeId,ref.path,{metadata:url.searchParams.get('metadata')==='1'}));
        }
        const result = await workerQuery(r, m[2], url.searchParams.get('path'),m[2]==='document'?30000:10000);
        return json(res, result);
      }
      if ((m = pathname.match(/^\/api\/approvals\/([^/]+)$/)) && req.method === 'POST') {
        const b = await body(req);
        return json(res, db.get('approvals', m[1])?.kind === 'question' ? answerRunQuestion(m[1], b) : respondApproval(m[1], b.decision, b.commandId));
      }
      if (pathname === '/api/list-orders') {
        if (res.guest) return json(res, { error: 'Not available to guests' }, 403);
        if (req.method === 'GET') return json(res, listOrders.read());
        if (req.method === 'PUT' || req.method === 'POST') {
          const b = await body(req, 1000000), view = db.transaction(() => req.method === 'PUT' ? listOrders.move(b) : listOrders.seed(b));
          change(); return json(res, view);
        }
      }
      if (pathname === '/api/language' && req.method === 'GET') return json(res, { language: getLanguage() });
      if (pathname === '/api/language' && req.method === 'PUT') {
        const b = await body(req);
        const language = setLanguage(b?.language);
        syncSupervisorInstructions();
        // Workers learn the new language immediately; viewers refresh via the change event.
        for (const ws of sockets.values()) send(ws, { type: 'language', language });
        change(); return json(res, { language });
      }
      // A copied HTML page behind a share link of its own; the gateway asks for its files here (page-links.mjs).
      if ((m = pathname.match(/^\/api\/page-links\/([a-f0-9-]{36})\/(.+)$/)) && ['GET','HEAD'].includes(req.method)) return await pageLinks.serve(req, res, m[1], m[2]);
      // Share links (remote access): one group chat or one session, read-only or open to messages, for at most 15 days.
      if (pathname === '/api/shares' && req.method === 'GET') {
        const scope = shareScope(Object.fromEntries(url.searchParams));
        return json(res, { items: (await remoteAccessSettings.shares('list')).filter(item => sameShareScope(item.scope, scope)) });
      }
      if (pathname === '/api/shares' && req.method === 'POST') {
        const b = await body(req), ttlMs = SHARE_TTLS[b.ttl];
        if (!ttlMs || !['ro', 'rw'].includes(b.mode)) return json(res, { error: tr('home.shareOptionsInvalid') }, 400);
        return json(res, await remoteAccessSettings.shares('create', { scope: shareScope(b.scope || {}), mode: b.mode, ttlMs }));
      }
      if ((m = pathname.match(/^\/api\/shares\/([a-f0-9]{16})\/revoke$/)) && req.method === 'POST') return json(res, await remoteAccessSettings.shares('revoke', { id: m[1] }));
      if (pathname === '/api/settings/owner-name' && req.method === 'POST') {
        const ownerName = String((await body(req)).ownerName ?? '').trim().slice(0, 32);
        db.put('settings', { ...(db.get('settings', 'main') || {}), id: 'main', ownerName });
        change(); return json(res, { ownerName });
      }
      // Data page: what Home and each device hold, what the retention policy lets go, and a cleanup on demand.
      if (pathname === '/api/settings/retention' && req.method === 'POST') {
        const b = await body(req), retention = normalizeRetention(b);
        db.put('settings', { ...(db.get('settings', 'main') || {}), id: 'main', retention });
        for (const ws of sockets.values()) send(ws, { type: 'settings', ...db.get('settings', 'main'), retention });
        change(); return json(res, { retention });
      }
      if(pathname==='/api/data/performance'&&req.method==='GET')return json(res,slowOperations.snapshot());
      if (pathname === '/api/data/stats' && req.method === 'GET') {
        // Home and every device count at the same time: the answer takes as long as the slowest, not as all of them together.
        const counting = dataStats(db, { policy: retentionPolicy() });
        counting.catch(() => {});
        const devices = await Promise.all(db.list('workers').filter(w => !db.get('removedDevices', w.id)).map(async w => {
          if (!online(w.id)) return { nodeId: w.id, name: w.name, online: false };
          if (w.capabilities?.dataRetention !== 1) return { nodeId: w.id, name: w.name, online: true, upgrade: true };
          try { return { nodeId: w.id, name: w.name, online: true, stats: await workerQuery({ nodeId: w.id }, 'data_stats', { policy: retentionPolicy() }, 20000) }; }
          catch (e) { return { nodeId: w.id, name: w.name, online: true, error: e.message }; }
        }));
        const home = { ...await counting, mediaCache: await mediaCache.stats().catch(() => null) };
        return json(res, { home, devices, retention: retentionPolicy() });
      }
      if (pathname === '/api/data/cleanup' && req.method === 'POST') {
        const b = await body(req), target = typeof b.target === 'string' ? b.target : 'all', results = {};
        if (target === 'home' || target === 'all') results.home = await runHomeMaintenance();
        for (const w of db.list('workers')) {
          if (target !== 'all' && target !== w.id) continue;
          if (!online(w.id) || w.capabilities?.dataRetention !== 1) { if (target === w.id) throw new Error(online(w.id) ? 'Upgrade this Worker to clean its data' : tr('home.executionNodeOfflineUnableRead')); continue; }
          try { results[w.id] = await workerQuery({ nodeId: w.id }, 'data_cleanup', { policy: retentionPolicy() }, 120000); } catch (e) { results[w.id] = { error: e.message }; }
        }
        change(); return json(res, results);
      }
      if (pathname === '/api/settings/role-templates' && req.method === 'POST') {
        const template = saveRoleTemplate(db, await body(req)); change(); return json(res, template);
      }
      if ((m = pathname.match(/^\/api\/settings\/role-templates\/([^/]+)\/restore$/)) && req.method === 'POST') {
        const input = await body(req);
        const template = restoreRoleTemplate(db, decodeURIComponent(m[1]), input.revision); change(); return json(res, template);
      }
      if (pathname === '/api/settings/prompts' && req.method === 'POST') {
        const settings = db.put('settings', updatePlatformPrompts(db.get('settings', 'main'), await body(req)));
        change(); return json(res, settings);
      }
      // Both organizers: the chosen device must be online (and new enough) and offer the chosen CLI and model.
      const organizerDevice=(input,capability)=>{
        if(!input.nodeId)return;
        const worker=db.get('workers',input.nodeId);
        if(!worker || !online(input.nodeId))throw new Error(tr('home.organizerDeviceNotOnline'));
        if(capability&&worker.capabilities?.[capability]!==1)throw new Error(tr('platformMemory.upgradeWorker'));
        const issue=runtimeIssue(worker,input.runtime,input.model);
        if(issue)throw new Error(issue);
      };
      if(pathname==='/api/settings/conversation-organizer' && req.method==='POST') {
        const input=await body(req);
        organizerDevice(input);
        const settings=db.put('settings',updateConversationOrganizer(db.get('settings','main'),input));
        change();return json(res,settings.conversationOrganizer);
      }
      if(pathname==='/api/settings/memory-organizer' && req.method==='POST') {
        const input=await body(req);
        organizerDevice(input,'memoryOrganizer');
        const first=!normalizePlatformSettings(db.get('settings','main')).memoryOrganizer.nodeId;
        const settings=db.put('settings',updateMemoryOrganizer(db.get('settings','main'),input));
        // Turning organizing on with "from now on" leaves everything said so far out.
        if(first&&input.nodeId&&input.startFrom==='now')platformMemory.skipHistory();
        change();return json(res,settings.memoryOrganizer);
      }
      return json(res, { error: tr('home.endpointNotFound') }, 404);
    }
    if (req.method !== 'GET') return json(res, { error: tr('home.unsupportedRequest') }, 405);
    const files = pageFileMap();
    // Optional phone-only strips: keep these images out of the page install and /healthz file scans.
    const strip = pathname === '/ai-crew/ox-charge.webp' || /^\/ai-crew\/(ox|human|fox|hare|panda)-(ready|throw|cheer|leap|(?:to-)?(?:type|portal|rocket|ask|sleep|coffee|music|fish|bubble))\.webp$/.test(pathname);
    const file = strip ? pathname.slice(1) : files[pathname]; if (!file) return json(res, { error: tr('home.pageNotFound') }, 404);
    let bytes = await readFile(join(base, 'public', file));
    // The service worker's cache name carries a fingerprint of every page file, so any change installs a fresh cache.
    if (pathname === '/sw.js') bytes = Buffer.from(String(bytes).replace(/^(const CACHE = 'agent-workbench-static-[^']*)'/m, `$1-${await staticFingerprint(files)}'`));
    // The page states which build it is, so a page running from an older cache can notice a newer Home (/healthz build).
    if (file === 'index.html') bytes = Buffer.from(String(bytes).replace('<meta name="workbench-build" content="">', `<meta name="workbench-build" content="${await staticFingerprint(files)}">`));
    // Unchanged files answer 304, so revalidation costs one small round trip instead of the whole file.
    // Weak, since the same validator covers the gzip and the plain body.
    const etag = `W/"${createHash('sha256').update(bytes).digest('base64url').slice(0, 22)}"`;
    const asked = String(req.headers['if-none-match'] || '').split(',').map(value => value.trim().replace(/^W\//, ''));
    if (asked.includes('*') || asked.includes(etag.slice(2))) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' }); return res.end(); }
    await sendBufferedResponse(req,res,bytes,{ 'Content-Type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json; charset=utf-8' }[extname(file)], 'Cache-Control': 'no-cache', ETag: etag });
  } catch (e) { if (!res.headersSent) json(res, { error: e.message,...(e.folderPreparationReleased===true?{folderPreparationReleased:true}:{}),...(e.code?{code:e.code}:{}),...(e.limit?{limit:e.limit}:{}) }, 400); else res.end(); }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/worker' || !matches(req.headers.authorization || '', `Bearer ${workerToken}`)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
});
wss.on('connection', ws => {
  let nodeId;
  // Receiver errors (including oversized frames) close this socket, never the Home process or other Workers.
  ws.on('error',error=>console.error('Worker WebSocket rejected',JSON.stringify({nodeId:nodeId||null,code:error.code||'socket_error'})));
  const registerTimer = setTimeout(() => { if (!nodeId) ws.close(); }, 10000);
  // Any frame proves the connection; a Worker whose pong queues behind a large reply on a slow tunnel is not dead.
  ws.connectedAt=Date.now();ws.lastInboundAt=ws.connectedAt;ws.alive = true; ws.missed = 0;
  const inbound=()=>{ws.alive=true;ws.lastInboundAt=Date.now();};ws.on('pong',inbound);ws.on('ping',inbound);
  ws.on('message', data => {
    inbound();
    try {
      const m = JSON.parse(data);
      if (m.type === 'register') {
        if (nodeId || typeof m.node?.id !== 'string') throw new Error(tr('home.invalidNodeRegistration'));
        nodeId = m.node.id;
        if (db.get('removedDevices',nodeId)) { ws.close(1008, 'Device registration was deleted'); nodeId = null; return; }
        const old=sockets.get(nodeId),decision=registrationDecision(old);
        if(decision){if(decision===1013&&old.readyState!==2){old.closeReason='replaced';old.terminate();}ws.close(decision,tr('home.workerAlreadyConnected'));nodeId=null;return;}
        sockets.set(nodeId, ws);ws.nodeId=nodeId;clearTimeout(registerTimer);connectionNotices.connected(nodeId);linkRecovery.connected(nodeId,ws);
        const config=db.get('workerConfigs',nodeId),limits=registrationCapacity(m.node,config);
        // A restarted Worker reports a fresh probe; the saved quota of the same account survives it.
        db.put('workers', { ...m.node, ...config,...limits,id:nodeId,runtimes:mergeReportedRuntimes(db.get('workers',nodeId)?.runtimes,m.node.runtimes), lastSeen: new Date().toISOString() });
        inspectRunProgress(db,online);
        send(ws, { type: 'registered', retention:retentionPolicy(), folderGrantIds:db.list('folderGrants').filter(g=>g.nodeId===m.node.id&&folderAccessFor(db,g.nodeId,g.scope)).map(g=>g.grant.id), language: getLanguage(),cliRecovery:1,nativeTurnReceipts:1,readTools:0,...(m.node.capabilities?.cliCapacity===1?{capacity:limits.desiredCapacity}:{}) });
        // Turns the Worker kept running through the disconnect continue; the ones it no longer has ended while it was away.
        // Only after `registered`: until then the Worker turns away the waiting messages this sends.
        nativeTurns.reconnected(nodeId, Array.isArray(m.nativeTurns) ? m.nativeTurns.filter(id => typeof id === 'string').slice(0, 200) : []);
        change(); return;
      }
      if (!nodeId || sockets.get(nodeId) !== ws) throw new Error(tr('home.nodeNotRegisteredYet'));
      if(['source_sync_receipt','source_sync_command_ack','source_sync_watch_ack','source_sync_watch_status','source_sync_dirty'].includes(m.type)){
        void sourceSync.message(nodeId,m).catch(e=>send(ws,{type:'error',error:e.message}));return;
      }
      if (m.type === 'ready') { ws.workerReady = true; void reconcileTerminals(nodeId); dispatch(nodeId); scheduleChat(); collectUsage(nodeId); nativeTurns.switches.resume(nodeId); }
      if (m.type === 'queue_reservation') { if(queuePump.onReservation(nodeId,m)){change();dispatch(nodeId);} return; }
      if (m.type === 'heartbeat') {
        updateFsHealth(ws,m.fsHealth,{persist:health=>db.put('workers',{...db.get('workers',nodeId),fsHealth:health}),changed:change,dispatch:()=>dispatch(nodeId),schedule:scheduleChat,capacity:()=>nativeTurns.turns.capacityChanged(nodeId)});
        ws.lastHeartbeatAt=Date.now();const prior=db.get('workers',nodeId);db.put('workers', { ...prior,...(m.link?{link:m.link}:{}), lastSeen: new Date().toISOString() });if(m.link&&m.link.lastCloseReason!==prior?.link?.lastCloseReason)change();void deviceTransport?.retry(nodeId);}
      if(m.type==='launch_deferred') {
        const c=db.get('commands',m.id);
        if(c?.nodeId===nodeId&&c.type==='launch'&&c.runId===m.runId&&!c.acked)db.put('commands',{...c,capacityDeferred:true});
      }
      if(m.type==='capacity_state') {
        const appliedCapacity=validateCliCapacity(m.capacity),worker=db.get('workers',nodeId),desiredCapacity=db.get('workerConfigs',nodeId)?.capacity??appliedCapacity;
        const usage={};for(const key of ['active','retained','organizer','terminal'])usage[key]=Math.max(0,Math.min(128,Number(m.usage?.[key])||0));
        const capacity=Math.min(desiredCapacity,appliedCapacity);
        const changed=worker.appliedCapacity!==appliedCapacity||worker.desiredCapacity!==desiredCapacity||worker.capacity!==capacity||!isDeepStrictEqual(worker.cliUsage,usage);
        // An identical report after a refusal is still fresh evidence for slotFree. Keep all wake-ups.
        if(changed||nativeTurns.turns.hasCapacityWait(nodeId))
          db.put('workers',{...worker,appliedCapacity,desiredCapacity,capacity,cliUsage:usage,capacityReportedAt:new Date().toISOString()});
        if(!fsFenced(nodeId)&&usage.active+usage.organizer+usage.terminal<Math.min(desiredCapacity,appliedCapacity))for(const c of db.pendingCommands().filter(c=>c.nodeId===nodeId&&c.capacityDeferred))db.put('commands',{...c,lastSentAt:null});
        if(!fsFenced(nodeId)){dispatch(nodeId);scheduleChat();nativeTurns.turns.capacityChanged(nodeId);}
        if(changed)ordinaryChange();
      }
      if(m.type==='role_session_compacted'){if(recordRoleCompaction(db,nodeId,m))change();}
      if(m.type==='warm_sessions') {
        db.put('workers',{...db.get('workers',nodeId),warmSessions:Array.isArray(m.sessions)?m.sessions.slice(0,64):[]});ordinaryChange();
      }
      if(m.type==='organizer_busy') {
        db.put('workers',{...db.get('workers',nodeId),organizerBusy:Math.max(0,Math.min(10,Number(m.count)||0))});
        scheduleChat();ordinaryChange();
      }
      if (m.type === 'runtime_report') {
        const runtimes = mergeReportedRuntimes(db.get('workers', nodeId)?.runtimes, m.runtimes);
        const worker=db.get('workers',nodeId);
        const discussion=m.discussionCapabilities;
        const next={ ...worker, runtimes,...(discussion?{capabilities:{...worker.capabilities,
          discussionProtocol:discussion.discussionProtocol===2?2:0,
          discussionRuntimes:Array.isArray(discussion.discussionRuntimes)?discussion.discussionRuntimes:[],
          discussionConfigurations:Array.isArray(discussion.discussionConfigurations)?discussion.discussionConfigurations:[]}}:{}) };
        // A repeated identical report (a quota resend, a reconnect) does not push a state refresh to every open page.
        if(JSON.stringify(next.runtimes)!==JSON.stringify(worker?.runtimes)||JSON.stringify(next.capabilities)!==JSON.stringify(worker?.capabilities)){db.put('workers',next);ordinaryChange();}
      }
      if(m.type==='execution_config') {
        try {
          if(db.get('runs',m.runId)?.nodeId!==nodeId)throw new Error(tr('home.runDoesNotBelongCurrent'));
          send(ws,{type:'execution_config',id:m.id,result:freezeExecutionConfiguration(db,m.runId,{refresh:m.refresh===true})});change();
        } catch(error) {send(ws,{type:'execution_config',id:m.id,error:error.message});}
        return;
      }
      if (m.type === 'event') {
        if(!db.get('runs',m.event?.runId||'')&&db.get('deletedRuns',m.event?.runId||'')?.nodeId===nodeId) {
          send(ws,{type:'ack',id:m.event.id,disposition:'project_deleted'});return;
        }
        if (db.get('runs', m.event?.runId)?.nodeId !== nodeId) throw new Error(tr('home.runDoesNotBelongCurrent'));
        let stateChanged=false;
        db.transaction(()=>{
          const before=db.get('runs',m.event.runId);
          const current=db.event(m.event);
          roleSwitchRuntime.onRunSettled(current);
          if(m.event.type==='source_provenance')acceptSourceProvenance(db,current,m.event.payload);
          if (m.event.type === 'delivery') deliveries.accept(current.id, m.event.payload);
          // The first step after a reconnect can move a discussion delivery on (accepted again): that is a state change.
          const discussion=discussions.finishRun(current.id);stateChanged=discussion.changed;
          if(!discussion.handled)calls.finish(current.id);
          // A chat turn stopped by a used-up quota is set to carry on after the reset, before its failure is posted: once, on the
          // event that ends it (as the Worker recorded it), never on a later process exit or a resent event.
          if(m.event.type==='status'&&terminal.has(current.status))scheduledJobs.continueAfterQuota(current,{previous:before,failedAt:Date.parse(m.event.createdAt)});
          rooms.complete(current);
          // A role whose work has ended with a large context is marked for compaction in its retained process once it stays idle.
          if(m.event.type==='status')noteRoleCompaction(db,db.get('runs',current.id),{online});
          if(m.event.type==='home_disconnected')connectionNotices.stopped(db.get('runs',current.id));
        });
        send(ws, { type: 'ack', id: m.event.id });
        // Output only (reply text, commentary, tool steps, logs, subagent and background tasks): the runs' live views follow it.
        if(!stateChanged&&RUN_OUTPUT_EVENTS.has(m.event.type))runOutput(m.event.runId,m.event.seq);
        else if(!stateChanged&&['usage','context_usage'].includes(m.event.type))usageChanged();else change();
        // A run that ended or paused for the user (or a delivery that settled) can let the next turn, a wake or a queued message start now.
        if(m.event.type==='delivery'||m.event.type==='status'&&(run=>run&&(terminal.has(run.status)||pausedForUser(run)))(db.get('runs',m.event.runId)))scheduleChatSoon();
      }
      if (nativeTurns.message(nodeId,m)) return;
      if (m.type === 'command_ack') { const c = db.get('commands', m.id); if (c?.nodeId === nodeId&&!c.acked) {db.put('commands', { ...c, acked: true,ackedAt:new Date().toISOString() });ordinaryChange();} }
      if (m.type === 'reply') { const q = queries.get(m.id); if (q?.nodeId === nodeId) {
        queries.delete(m.id);
        if(m.error){const error=new Error(m.error);if(q.readProtocol&&typeof m.error==='string'&&/^[a-z_]{1,64}$/.test(m.error))error.code=m.error;q.reject(error);}
        else q.resolve(m.result);
      } }
    } catch (e) { send(ws, { type: 'error', error: e.message }); }
  });
  ws.on('close', code => {
    clearTimeout(registerTimer);
    if (nodeId && sockets.get(nodeId) === ws) {
      sockets.delete(nodeId);
      db.put('workers',{...db.get('workers',nodeId),lastDisconnectType:closeType(code,ws.closeReason),lastInboundAt:ws.lastInboundAt});linkRecovery.disconnected(nodeId,ws,code);
      nativeTurns.disconnected(nodeId);
      for (const [id, q] of queries) if (q.nodeId === nodeId) { queries.delete(id); q.reject(new Error(tr('home.executionNodeDisconnectedTryAgain'))); }
      for (const r of db.activeRuns().filter(r => r.nodeId === nodeId && !terminal.has(r.status))) db.put('runs', { ...r, status: r.status === 'stopping' ? 'stopping' : 'reconciling', updatedAt: new Date().toISOString() });
      connectionNotices.disconnected(nodeId);
      inspectRunProgress(db,online);change();
    }
  });
});
const heartbeat = setInterval(() => {
  linkRecovery.beat();
  let quotaChanged=false;
  for(const worker of db.list('workers')) {
    const runtimes=(worker.runtimes||[]).map(r=>expireRuntimeQuota(r));
    if(runtimes.some((r,i)=>r!==worker.runtimes[i])){db.put('workers',{...worker,runtimes});quotaChanged=true;}
  }
  if(quotaChanged)ordinaryChange();
  // Three silent intervals (45 s) end a connection, not one: on a 170 ms, lossy tunnel one pong is easily late.
  for (const ws of wss.clients) { if (!ws.alive && ++ws.missed >= 3) { ws.closeReason='silent';console.warn(JSON.stringify({event:'worker_socket_closed',nodeId:ws.nodeId,reason:'silent'}));if(ws.nodeId)void linkRecovery.repair(ws.nodeId,ws,'silent');ws.terminate();continue; } if (ws.alive) ws.missed = 0; ws.alive = false; ws.ping(); }
  for (const r of viewers) r.write(': keepalive\n\n');
}, 15000);
const chatScheduler = setInterval(scheduleChat, 1000);
/** Data retention on Home: a pass a minute after start and daily. Physical compaction is a separate maintenance operation. */
function retentionPolicy() { return normalizeRetention(db.get('settings', 'main')?.retention || {}); }
async function runHomeMaintenance() {
  try { const runInputs=await compactRunInputs(db);
    if(runInputs.compacted)console.log(`Data: compressed inputs of ${runInputs.compacted} completed runs (${runInputs.beforeBytes-runInputs.afterBytes} bytes saved)`);
    const summary = await cleanupData(db, { policy: retentionPolicy(), log: line => console.error('Data:', line) });
    const n = Object.values(summary.deleted).reduce((a, b) => a + b, 0); if (n) console.log(`Data: removed ${n} records (${Math.round(summary.bytes / 1048576)} MB)`);
    const syncCache = await sourceSync.storage.sweep(); if (syncCache.blobsDeleted) console.log(`Data: sync cache dropped ${syncCache.blobsDeleted} files (${Math.round(syncCache.blobBytes / 1048576)} MB)`);
    const media = await mediaCache.sweep().catch(e => ({ error: e.message })); if (media.deleted) console.log(`Data: media cache dropped ${media.deleted} files (${Math.round(media.freed / 1048576)} MB)`);
    await pageLinks.prune();
    return { ...summary, runInputs, syncCache, mediaCache: media }; }
  catch (e) { console.error('Data: cleanup failed', e.message); return { error: e.message }; }
}
const maintenanceFirst = setTimeout(() => void runHomeMaintenance(), 60000); maintenanceFirst.unref();
const maintenanceDaily = setInterval(() => void runHomeMaintenance(), 24 * 3600000); maintenanceDaily.unref();
const sessionQueueTimer=setInterval(()=>{try{queuePump.tick();void queuePump.reconcileVerifications().then(changed=>{if(changed)change();}).catch(e=>console.error(e.message));}catch(e){console.error(e.message);}},2000);sessionQueueTimer.unref();
const terminalMonitor=setInterval(()=>{void reconcileTerminals();},15000);terminalMonitor.unref();
const sourceSyncTimer=setInterval(()=>{void sourceSync.tick().catch(e=>console.error(e.message));},1000);sourceSyncTimer.unref();
function scanNews(){
  // The assistant reads first: the events it takes over are then no phone notifications.
  try{assistantReports.tick();}catch(e){console.error(tr('wechat.log',{reason:e.message}));}
  try{pushNotifications.scan();}catch(e){console.error(tr('push.sendFailedLog'),e.message);}
}
const pushScanner=setInterval(scanNews,3000);pushScanner.unref();
void wechat.start().then(()=>assistantFiles.start()).catch(e=>console.error(tr('wechat.log',{reason:e.message})));
// A quiet turn's silence alert gets one look at its processes on the device (again after ten more quiet minutes), and the
// supervisor's stall check waits for that look so it carries the facts (run-processes.mjs).
const probingRuns=new Set();
async function probeQuietRuns(now=Date.now()){
  let changed=false;
  const due=db.openRunAlerts().filter(a=>a.kind==='silent'&&!probingRuns.has(a.id)&&(!a.probedAt||now-Date.parse(a.probedAt)>=10*60*1000));
  await Promise.all(due.map(async alert=>{
    const run=db.get('runs',alert.id),worker=run&&db.get('workers',run.nodeId),mark=patch=>{const current=db.get('runAlerts',alert.id);
      if(current?.status==='open'&&current.createdAt===alert.createdAt){db.put('runAlerts',{...current,probedAt:new Date().toISOString(),...patch});changed=true;}};
    if(!run||terminal.has(run.status)||run.status==='waiting_user'||!online(run.nodeId)||worker?.capabilities?.runProcesses!==1){if(!alert.probedAt)mark({});return;}
    probingRuns.add(alert.id);
    try{mark({detail:silentRunDetail(await workerQuery({nodeId:run.nodeId,projectId:run.projectId},'run_processes',{runId:run.id,startedAt:run.startedAt||run.createdAt||null},15000))||null});}
    // A failed look leaves the plain alert rather than an older conclusion with a new time.
    catch{mark({detail:null});}
    finally{probingRuns.delete(alert.id);}
  }));
  return changed;
}
const progressMonitor=setInterval(()=>{void (async()=>{const flagged=inspectRunProgress(db,online),probed=await probeQuietRuns(),checked=dispatchStallChecks(db,rooms);if(flagged||probed||checked)change();})().catch(error=>console.error('Run monitor:',error.message));},60000);progressMonitor.unref();
const usageCollector = setInterval(() => { for(const nodeId of sockets.keys())collectUsage(nodeId); }, 6*60*60*1000);
server.listen(port, host, () => console.log(tr('home.agentWorkbenchHttpData', { host, port, data })));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { wechat.stop();chatScheduling.close();linkRecovery.close();clearInterval(heartbeat); clearInterval(chatScheduler); clearInterval(terminalMonitor); clearInterval(usageCollector); usageRetry.stop(); for (const ws of wss.clients) ws.terminate(); for (const r of viewers) r.end(); server.close(() => { db.close(); process.exit(0); }); });
