import {decodeRunInput} from './run-input-archive.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {conversationIdOf,resolveConversationId,assertConversationRecord,conversationView} from './group-conversations.mjs';
import { mkdirSync,statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import { giteeRepository } from './repository.mjs';
import { roleWorkspace } from './project-repositories.mjs';
import { projectRepositories,assertProjectReady } from './project-space.mjs';
import { projectTerminalLock, terminalOwnsProject } from './terminal-resume.mjs';
import { RoleSessions,taskConversationId } from './role-sessions.mjs';
import {ConversationTasks} from './conversation-tasks.mjs';
import { buildRunContext, contextMessages, turnOrigin, turnReferences } from './run-context.mjs';
import { FILE_NOTICE, fileLines, matterLines, timedLine } from './assistant-matters.mjs';
import { steeringWaitReason,settleGroupSupplement,settleMergedTasks } from './role-steering.mjs';
import {RoleDiscussions} from './role-discussions.mjs';
import { tr } from './i18n.mjs';
import {switchSettled,roleSwitchWaitReason,effectiveExecutionRole,isSwitchMaintenance} from './role-switch-policy.mjs';
import {syncError} from './source-sync-manifest.mjs';
import {sourceInputWaitReason,sourceConflictContext} from './source-sync-input.mjs';
import {ProactiveFollowup,followupFor,privateFollowup} from './proactive-followup.mjs';
import {reviewView} from './collaboration-sessions.mjs';
import {tagMessage,SessionQueue,reservePropagation,settlePropagation} from './session-queue.mjs';
import { permissionScopeIssue } from './role-permissions.mjs';
import {claimResultReceipts,settleResultReceipts} from './result-receipts.mjs';
import {concurrentStamp} from './concurrent-writes.mjs';

export const terminal = new Set(['succeeded', 'failed', 'interrupted']);
const now = () => new Date().toISOString();
// Match the existing !command.result rule, including legacy null/false/zero/empty results.
const pendingSourceCommand = "COALESCE(json_extract(data,'$.result'),0) IN (0,'')";
const activeRun = "COALESCE(json_extract(data,'$.status'),'') NOT IN ('succeeded','failed','interrupted')";
// A batch that still needs work; terminal statuses match SourceSync's done set and the transport's watch gate.
const openSourceBatch = "COALESCE(json_extract(data,'$.status'),'') NOT IN ('completed','partial_conflict','blocked','cancelled','preview_ready','evidence_ready')";
const pendingMetadataCleanup = "json_extract(data,'$.detection')='metadata' AND json_extract(data,'$.status') IN ('cleaning','blocked','cancelled','completed','partial_conflict','evidence_ready') AND json_extract(data,'$.metadataCleanedAt') IS NULL";
const chatTask = "json_extract(data,'$.origin')='chat' AND json_extract(data,'$.status') IN ('ready','in_progress')";
const schedulableRequest = "json_extract(data,'$.status') IN ('queued','waiting_call','waiting_delivery')";
const pendingCallResult = "json_extract(data,'$.status') IN ('running','queued')";
const discussionWait = "(json_extract(data,'$.status')='waiting_discussion' OR json_extract(data,'$.discussionWait') IS NOT NULL)";
// Runs whose native driver could still exist. Left out: finished turns whose own driver is recorded as exited with nothing left to
// track, the same rule as needsGroupCheck in cli-session-recovery.mjs. Anything incomplete or unusual stays in.
const openDriver = `COALESCE(json_extract(data,'$.status') IN ('succeeded','failed','interrupted') AND json_extract(data,'$.driverState')='exited'
  AND json_type(data,'$.processSettled')='true' AND json_type(data,'$.runtimeRetained')='false' AND json_type(data,'$.pid')='null'
  AND (json_extract(data,'$.processIdentity.pid') IS NULL OR json_extract(data,'$.previousPid')=json_extract(data,'$.processIdentity.pid'))
  AND COALESCE(json_array_length(data,'$.driverStopProcesses'),0)=0,0)=0`;
const unresolvedRecovery = "COALESCE(json_extract(data,'$.state'),'')!='resolved'";
const isolatedRun = "COALESCE(json_extract(data,'$.execution.isolated'),0) NOT IN (0,'')";
const pendingCommand = "COALESCE(json_extract(data,'$.acked'),0) IN (0,'')";
// A call a turn made to other roles, shown inside that turn's card.
const turnCall = "json_extract(data,'$.kind')='handoff'", turnCallRun = "json_extract(data,'$.runId')";

// Legacy messages with no conversation ID belong to the project's original chat.
const roomProject = "json_extract(data,'$.projectId')";
const roomConversation = `CASE WHEN COALESCE(json_extract(data,'$.conversationId'),0) IN (0,'') THEN ${roomProject} ELSE json_extract(data,'$.conversationId') END`;
const organizerSource = "kind='roomMessages' AND COALESCE(json_extract(data,'$.kind'),'')!='summary'";
const organizerRoom = `${organizerSource} AND ${roomProject}=? AND ${roomConversation}=?`;

/** SQLite is the persistent record kept separately by Home and each Worker; files are not shared across machines. */
export class Store {
  constructor(file) {
    this.file=file;
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    // Sorts stay in memory: by default SQLite writes the full rows of every larger sorted read to a temporary file.
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS records_metadata_blobs ON records(json_extract(data,'$.projectId'),json_extract(data,'$.namespace')) WHERE kind='sourceSyncBlobs';
      CREATE INDEX IF NOT EXISTS records_metadata_cleanup ON records(id) WHERE kind='sourceSyncBatches' AND ${pendingMetadataCleanup};
      CREATE INDEX IF NOT EXISTS records_metadata_journal_batch ON records(json_extract(data,'$.batchId')) WHERE kind='sourceSyncJournals';
      CREATE INDEX IF NOT EXISTS records_metadata_worker_batch ON records(json_extract(data,'$.command.batchId')) WHERE kind='sourceSyncCommands';
      CREATE INDEX IF NOT EXISTS records_sync_journal_command ON records(json_extract(data,'$.commandId')) WHERE kind='sourceSyncJournals';
      CREATE INDEX IF NOT EXISTS records_sync_audit_state_finish ON records(json_extract(data,'$.finishedAt'),id) WHERE kind='sourceSyncAuditStates' AND json_extract(data,'$.status') IN ('succeeded','failed');
      CREATE INDEX IF NOT EXISTS records_sync_audit_head_state ON records(json_extract(data,'$.stateId')) WHERE kind='sourceSyncAuditHeads';
      CREATE INDEX IF NOT EXISTS records_sync_audit_expiry ON records(json_extract(data,'$.expiresAt'),id) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_project ON records(json_extract(data,'$.projectId'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_path ON records(json_extract(data,'$.projectId'),json_extract(data,'$.relativePath'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_source ON records(json_extract(data,'$.projectId'),json_extract(data,'$.sourceDevice'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_target ON records(json_extract(data,'$.projectId'),json_extract(data,'$.targetDevice'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_status ON records(json_extract(data,'$.projectId'),json_extract(data,'$.status'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_sync_audit_operation ON records(json_extract(data,'$.projectId'),json_extract(data,'$.operationId'),json_extract(data,'$.recordedAt') DESC,id DESC) WHERE kind='sourceSyncAudit';
      CREATE INDEX IF NOT EXISTS records_metadata_init_project ON records(json_extract(data,'$.projectId'),json_extract(data,'$.createdAt') DESC,id DESC) WHERE kind='sourceSyncInitializations';
      CREATE INDEX IF NOT EXISTS records_metadata_init ON records(id) WHERE kind='sourceSyncInitializations' AND json_extract(data,'$.status')='running';
      CREATE INDEX IF NOT EXISTS records_metadata_conflict_gc ON records(id) WHERE kind='sourceSyncConflicts' AND json_extract(data,'$.detection')='metadata' AND json_extract(data,'$.status')='resolved' AND json_extract(data,'$.copiesReleasedAt') IS NULL;
      CREATE INDEX IF NOT EXISTS records_metadata_scope ON records(json_extract(data,'$.projectId'),json_extract(data,'$.repositoryId'),json_extract(data,'$.generation'),json_extract(data,'$.path')) WHERE kind='sourceSyncMetadataBaselines';
      CREATE INDEX IF NOT EXISTS events_run ON events(run_id,seq);
      CREATE TABLE IF NOT EXISTS room_message_receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT NOT NULL UNIQUE,project_id TEXT NOT NULL,received_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS room_receipts_project ON room_message_receipts(project_id,seq);
      CREATE INDEX IF NOT EXISTS conversation_task_scope ON records(json_extract(data,'$.projectId'),json_extract(data,'$.conversationId'),json_extract(data,'$.status')) WHERE kind='conversationTasks';
      CREATE INDEX IF NOT EXISTS records_organizer_room ON records(${roomProject},${roomConversation}) WHERE ${organizerSource};
      CREATE INDEX IF NOT EXISTS records_summary_jobs ON records(json_extract(data,'$.status'),json_extract(data,'$.projectId'),json_extract(data,'$.conversationId')) WHERE kind='summaryJobs';
      CREATE INDEX IF NOT EXISTS records_kind ON records(kind);
      CREATE INDEX IF NOT EXISTS records_kind_project ON records(kind,json_extract(data,'$.projectId'));
      CREATE INDEX IF NOT EXISTS records_source_command_batch ON records(json_extract(data,'$.projectId'),json_extract(data,'$.batchId')) WHERE kind='sourceSyncCommands';
      CREATE INDEX IF NOT EXISTS records_source_command_pending ON records(json_extract(data,'$.projectId'),json_extract(data,'$.nodeId')) WHERE kind='sourceSyncCommands' AND ${pendingSourceCommand};
      CREATE INDEX IF NOT EXISTS records_source_batch_open ON records(json_extract(data,'$.projectId')) WHERE kind='sourceSyncBatches' AND ${openSourceBatch};
      CREATE INDEX IF NOT EXISTS records_run_native_identity ON records(json_extract(data,'$.nativeSession.runtime'),json_extract(data,'$.nativeSession.id')) WHERE kind='runs';
      CREATE INDEX IF NOT EXISTS records_run_task ON records(json_extract(data,'$.taskId')) WHERE kind='runs';
      CREATE INDEX IF NOT EXISTS records_run_request ON records(json_extract(data,'$.requestId')) WHERE kind='runs';
      CREATE INDEX IF NOT EXISTS records_isolated_runs ON records(json_extract(data,'$.projectId')) WHERE kind='runs' AND ${isolatedRun};
      CREATE INDEX IF NOT EXISTS records_active_runs ON records(json_extract(data,'$.nodeId')) WHERE kind='runs' AND ${activeRun};
      CREATE INDEX IF NOT EXISTS records_chat_tasks ON records(id) WHERE kind='tasks' AND ${chatTask};
      CREATE INDEX IF NOT EXISTS records_role_steering ON records(json_extract(data,'$.projectId'),json_extract(data,'$.roleId')) WHERE kind='tasks' AND json_extract(data,'$.steering') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_schedulable_requests ON records(id) WHERE kind='coordinationRequests' AND ${schedulableRequest};
      CREATE INDEX IF NOT EXISTS records_call_source_status ON records(json_extract(data,'$.sourceMessageId'),json_extract(data,'$.status')) WHERE kind='coordinationRequests';
      CREATE INDEX IF NOT EXISTS records_request_parent ON records(json_extract(data,'$.parentRequestId')) WHERE kind='coordinationRequests';
      CREATE INDEX IF NOT EXISTS records_task_merged ON records(json_extract(data,'$.mergedIntoRunId')) WHERE kind='tasks' AND json_extract(data,'$.mergedIntoRunId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_task_supplement ON records(json_extract(data,'$.supplementing.runId')) WHERE kind='tasks' AND json_extract(data,'$.supplementing.runId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_discussion_waits ON records(id) WHERE kind='tasks' AND ${discussionWait};
      CREATE INDEX IF NOT EXISTS records_pending_call_results ON records(id) WHERE kind='coordinationRequests' AND ${pendingCallResult};
      CREATE INDEX IF NOT EXISTS records_conflict_runs ON records(json_extract(data,'$.sourceConflictId')) WHERE kind='runs' AND json_extract(data,'$.sourceConflictId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_unresolved_recoveries ON records(id) WHERE kind='cliRecoveries' AND ${unresolvedRecovery};
      CREATE INDEX IF NOT EXISTS records_pending_approvals ON records(id) WHERE kind='approvals' AND json_extract(data,'$.status')='pending';
      CREATE INDEX IF NOT EXISTS records_launch_run ON records(json_extract(data,'$.runId')) WHERE kind='commands' AND json_extract(data,'$.type')='launch';
      CREATE INDEX IF NOT EXISTS records_turn_calls ON records(${turnCallRun}) WHERE kind='roomMessages' AND ${turnCall};
      CREATE INDEX IF NOT EXISTS records_pending_commands ON records(id) WHERE kind='commands' AND ${pendingCommand};
      CREATE INDEX IF NOT EXISTS records_native_driver_read ON records(json_extract(data,'$.projectId'),json_extract(data,'$.roleId'),json_extract(data,'$.nativeSession.id')) WHERE kind='runs';
      CREATE INDEX IF NOT EXISTS records_open_drivers ON records(json_extract(data,'$.projectId'),json_extract(data,'$.roleId'),json_extract(data,'$.nativeSession.id')) WHERE kind='runs' AND ${openDriver};`);
  }
  has(kind,id) {return Boolean(this.db.prepare('SELECT 1 FROM records WHERE kind=? AND id=?').get(kind,id));}
  get(kind, id) { const r = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id); return r ? this.decodeRecord(kind,r.data) : null; }
  /** Run input archives remain ordinary mutable records to callers, with bodies decoded only on access. */
  decodeRecord(kind,data) { const value=JSON.parse(data);return kind==='runs'?decodeRunInput(value):value; }
  /** UI-only invalidation. Unknown SQL and external connections invalidate every kind; scheduling always reads SQLite. */
  readRevision(kinds) {
    this.revisionTracking=true;
    const changes=(this.revisionChangesStatement??=this.db.prepare('SELECT total_changes() AS n')).get().n;
    const version=(this.revisionVersionStatement??=this.db.prepare('PRAGMA data_version')).get().data_version;
    if(!this.recordRevisions||changes!==this.revisionChanges||version!==this.revisionVersion){
      this.revisionEpoch=(this.revisionEpoch||0)+1;this.recordRevisions=new Map();
    }
    this.revisionChanges=changes;this.revisionVersion=version;
    // Never retain a view of uncommitted data, including direct SQL transactions.
    return this.db.isTransaction===false?`${this.revisionEpoch}:${kinds.map(kind=>this.recordRevisions.get(kind)||0).join(',')}`:null;
  }
  /** Account only for known writes; a later direct SQL statement remains detectable by total_changes(). */
  recordChanged(kind) {
    if(!this.revisionTracking)return;
    const changes=this.revisionChangesStatement.get().n;
    // Triggers or receipt writes can touch additional records; prefer a full invalidation over attributing them to one kind.
    if(changes-this.revisionChanges>1){this.revisionEpoch++;this.recordRevisions.clear();}
    this.recordRevisions.set(kind,(this.recordRevisions.get(kind)||0)+1);
    if(this.recordRevisions.size>128){this.revisionEpoch++;this.recordRevisions.clear();}
    this.revisionChanges=changes;
  }
  /** Admission uses the result-store filesystem, never a remote workspace or a caller-provided path. */
  readResultFreeBytes(){
    if(this.file===':memory:')return Infinity;
    const info=statfsSync(dirname(this.file));return info.bavail*info.bsize;
  }
  /**
   * A timer occurrence needs only the statuses of calls tied to its own message. An occurrence without one (older failed
   * occurrences can omit it) has no calls: a missing or null ID must not match every call that has no source message.
   */
  callStatusesForSourceMessage(messageId) {
    if (typeof messageId !== 'string' || !messageId) return [];
    return this.db.prepare("SELECT json_extract(data,'$.status') AS status FROM records WHERE kind='coordinationRequests' AND json_extract(data,'$.sourceMessageId')=?").all(messageId);
  }
  list(kind) { return this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid').all(kind).map(r => this.decodeRecord(kind,r.data)); }
  /** Native provenance needs identity and location only, not frozen prompts or result bodies. */
  nativeSessionRunMetadata(runtime,sessionId) {
    return this.db.prepare(`SELECT json_extract(data,'$.projectId') AS projectId,json_extract(data,'$.nodeId') AS nodeId,
      json_extract(data,'$.roleSessionId') AS roleSessionId,json_extract(data,'$.workspace') AS workspace,
      json_extract(data,'$.createdAt') AS createdAt FROM records INDEXED BY records_run_native_identity
      WHERE kind='runs' AND json_extract(data,'$.nativeSession.runtime')=? AND json_extract(data,'$.nativeSession.id')=? ORDER BY rowid`).all(runtime,sessionId);
  }
  /** Task and request lookups preserve insertion order without materializing unrelated history. */
  runsForTask(taskId) {return this.db.prepare("SELECT data FROM records INDEXED BY records_run_task WHERE kind='runs' AND json_extract(data,'$.taskId')=? ORDER BY rowid").all(taskId).map(r=>this.decodeRecord('runs',r.data));}
  runsForRequest(requestId) {return this.db.prepare("SELECT data FROM records INDEXED BY records_run_request WHERE kind='runs' AND json_extract(data,'$.requestId')=? ORDER BY rowid").all(requestId).map(r=>this.decodeRecord('runs',r.data));}
  /** Acknowledged history never participates in the one-second resend scan; no result or command is deleted. */
  pendingCommands() {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_pending_commands WHERE kind='commands' AND ${pendingCommand} ORDER BY rowid`).all().map(r=>JSON.parse(r.data));
  }
  /** Read one role/session with a hard row budget; omitted history is unknown, never proof of idle. */
  readNativeDriverRecords(binding,{limit=100}={}){
    if(!binding?.projectId||!binding.roleId||!binding.taskId||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('invalid_read_request');
    // A legacy prior Run is already unique; forcing the native-session index scans its role history.
    if(!binding.nativeSessionId){
      const record=this.get('runs',binding.priorRunId||'');
      const matches=record&&record.id!==binding.runId&&record.projectId===binding.projectId&&record.roleId===binding.roleId
        &&(!binding.roleSessionId||!record.roleSessionId||record.roleSessionId===binding.roleSessionId);
      return {records:matches?[record]:[],partial:false};
    }
    const conditions=["kind='runs'","json_extract(data,'$.projectId')=?","json_extract(data,'$.roleId')=?"],params=[binding.projectId,binding.roleId];
    conditions.push("json_extract(data,'$.nativeSession.id')=?");params.push(binding.nativeSessionId);
    if(binding.runId){conditions.push('id!=?');params.push(binding.runId);}
    if(binding.roleSessionId){conditions.push("(json_extract(data,'$.roleSessionId') IS NULL OR json_extract(data,'$.roleSessionId')=?)");params.push(binding.roleSessionId);}
    const rows=this.db.prepare(`SELECT data FROM records INDEXED BY records_native_driver_read WHERE ${conditions.join(' AND ')} ORDER BY rowid DESC LIMIT ?`).all(...params,limit+1);
    return {records:rows.slice(0,limit).reverse().map(r=>this.decodeRecord('runs',r.data)),partial:rows.length>limit};
  }
  /** Every earlier Run of one role session whose driver may still exist, oldest first; its long finished history is not read. */
  openDriverRuns(binding) {
    const matches=run=>run.id!==binding.runId&&run.projectId===binding.projectId&&run.roleId===binding.roleId
      &&(!binding.roleSessionId||!run.roleSessionId||run.roleSessionId===binding.roleSessionId);
    if(!binding.nativeSessionId)return [this.get('runs',binding.priorRunId||'')].filter(run=>run&&matches(run));
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_open_drivers WHERE kind='runs' AND ${openDriver}
      AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.roleId')=? AND json_extract(data,'$.nativeSession.id')=? ORDER BY rowid`)
      .all(binding.projectId,binding.roleId,binding.nativeSessionId).map(r=>this.decodeRecord('runs',r.data)).filter(matches);
  }
  /** Terminal admission must include finished runs with unsettled drivers or recorded tool children. */
  terminalDriverCandidates() {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_open_drivers WHERE kind='runs' AND ${openDriver}`)
      .all().map(r=>this.decodeRecord('runs',r.data));
  }
  /** Poll only live scheduling candidates; unknown Run states still reserve capacity, and history stays intact. */
  activeRuns(nodeId) {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_active_runs WHERE kind='runs' AND ${activeRun}${nodeId===undefined?'':" AND json_extract(data,'$.nodeId')=?"} ORDER BY rowid`).all(...(nodeId===undefined?[]:[nodeId])).map(r=>this.decodeRecord('runs',r.data));
  }
  /** Keep insertion order without decoding old page entries that will be discarded. */
  recentRecords(kind,limit) {
    return this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid DESC LIMIT ?').all(kind,limit).reverse().map(r=>this.decodeRecord(kind,r.data));
  }
  /** The scheduler needs pending work only. Query current rows, including writes outside this Store. */
  runningExecutionPlans() {
    return this.db.prepare("SELECT data FROM records WHERE kind='executionPlans' AND json_extract(data,'$.status')='running' ORDER BY rowid").all().map(r=>JSON.parse(r.data));
  }
  waitingDeliveries() {
    return this.db.prepare("SELECT data FROM records WHERE kind='deliveries' AND json_extract(data,'$.status') IN ('waiting_source','awaiting_approval') ORDER BY rowid").all().map(r=>JSON.parse(r.data));
  }
  /** Unknown lease states continue to reserve the workspace, just as in terminalOwnsProject. */
  openTerminalSessions() {
    return this.db.prepare("SELECT data FROM records WHERE kind='terminalSessions' AND COALESCE(json_extract(data,'$.status'),'') NOT IN ('released','cancelled') ORDER BY rowid").all().map(r=>JSON.parse(r.data));
  }
  /** Only open alerts participate in progress monitoring; closed history stays persisted. */
  openRunAlerts() {
    return this.db.prepare("SELECT data FROM records WHERE kind='runAlerts' AND json_extract(data,'$.status')='open' ORDER BY rowid").all().map(r=>JSON.parse(r.data));
  }
  /** Tasks whose role is waiting for a formal discussion answer; from their own index, never by reading every task. */
  tasksWaitingForDiscussion() {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_discussion_waits WHERE kind='tasks' AND ${discussionWait} ORDER BY rowid`).all().map(r=>JSON.parse(r.data)).filter(t=>t.status!=='cancelled'&&t.status!=='completed'&&t.status!=='failed');
  }
  chatTasks(statuses=['ready','in_progress']) {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_chat_tasks WHERE kind='tasks' AND ${chatTask} ORDER BY rowid`).all().map(r=>JSON.parse(r.data)).filter(t=>statuses.includes(t.status));
  }
  /** Steering checks read only this role's barriers, with fresh records rather than cached scheduling state. */
  roleSteeringTasks(projectId,roleId) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_role_steering WHERE kind='tasks' AND json_extract(data,'$.steering') IS NOT NULL AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.roleId')=? ORDER BY rowid").all(projectId,roleId).map(r=>JSON.parse(r.data));
  }
  /** The calls made from these calls, in the order they were made. */
  childRequests(parentIds) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_request_parent WHERE kind='coordinationRequests' AND json_extract(data,'$.parentRequestId') IN (SELECT value FROM json_each(?)) ORDER BY rowid").all(JSON.stringify([...parentIds])).map(r=>JSON.parse(r.data));
  }
  /** Keep linked waits for history and settlement. Only the tail of a continuation needs a timer. */
  schedulableRequests({currentOnly=false}={}) {
    const current=currentOnly?" AND (json_extract(data,'$.status')<>'waiting_call' OR COALESCE(json_extract(data,'$.continuationRequestId'),'')='')":'';
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_schedulable_requests WHERE kind='coordinationRequests' AND ${schedulableRequest}${current} ORDER BY rowid`).all().map(r=>JSON.parse(r.data));
  }
  /** Missed terminal receipts still settle queued/running requests, without polling completed history. */
  pendingCallResults() {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_pending_call_results WHERE kind='coordinationRequests' AND ${pendingCallResult} ORDER BY rowid`).all().map(r=>JSON.parse(r.data));
  }
  conflictRuns(conflictId) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_conflict_runs WHERE kind='runs' AND json_extract(data,'$.sourceConflictId') IS NOT NULL AND json_extract(data,'$.sourceConflictId')=? ORDER BY rowid").all(conflictId).map(r=>this.decodeRecord('runs',r.data));
  }
  unresolvedRecoveries() {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_unresolved_recoveries WHERE kind='cliRecoveries' AND ${unresolvedRecovery} ORDER BY rowid`).all().map(r=>JSON.parse(r.data));
  }
  /**
   * Organizer idle checks need an insertion-ordered cursor, not every conversation's message bodies; visibleOnly skips
   * platform-internal messages, finalReply keeps only a role turn's final reply (`result-<run>`).
   */
  latestConversationMessageId(projectId,conversationId,{visibleOnly=false,finalReply=false}={}) {
    return this.db.prepare(`SELECT id FROM records INDEXED BY records_organizer_room WHERE ${organizerRoom}${visibleOnly?" AND COALESCE(json_extract(data,'$.visibility'),'')!='internal'":''}${finalReply?" AND id LIKE 'result-%' AND json_extract(data,'$.sender')='agent'":''} ORDER BY rowid DESC LIMIT 1`).get(projectId,conversationId)?.id||null;
  }
  /**
   * One chat's messages in order, derived summaries left out, without reading the project's other chats. `from` starts at
   * that message (at the first one when the chat does not have it); `about` keeps only messages with that mark.
   */
  conversationMessages(projectId,conversationId,{from=null,about=null}={}) {
    const start=from?this.organizerMessagePosition(projectId,conversationId,from)??0:0;
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_organizer_room WHERE ${organizerRoom} AND rowid>=?${about?" AND json_extract(data,'$.about')=?":''} ORDER BY rowid`)
      .all(projectId,conversationId,start,...(about?[about]:[])).map(r=>JSON.parse(r.data));
  }
  /** The same messages by id and sender alone: the text of a long chat is most of the cost of reading it. */
  listConversation(projectId,conversationId,{from=null}={}) {
    return this.db.prepare(`SELECT id,json_extract(data,'$.sender') AS sender FROM records INDEXED BY records_organizer_room WHERE ${organizerRoom} AND rowid>=? ORDER BY rowid`)
      .all(projectId,conversationId,from?this.organizerMessagePosition(projectId,conversationId,from)??0:0).map(({id,sender})=>({id,sender}));
  }
  /** Compare message cursors in insertion order; reject IDs from another room and derived summaries. */
  organizerMessagePosition(projectId,conversationId,id) {
    return this.db.prepare(`SELECT rowid FROM records WHERE id=? AND ${organizerRoom}`).get(id,projectId,conversationId)?.rowid;
  }
  /** Each organizer batch has at most twenty sources. Read the next window directly from its room's index. */
  *organizerMessages(projectId,conversationId,after,through,limit=20) {
    const rows=this.db.prepare(`SELECT data FROM records INDEXED BY records_organizer_room WHERE ${organizerRoom} AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`)
      .iterate(projectId,conversationId,after,through,limit);
    for(const row of rows)yield JSON.parse(row.data);
  }
  organizerRecent(projectId,conversationId,through) {
    return this.db.prepare(`SELECT id,json_extract(data,'$.sender') AS sender FROM records INDEXED BY records_organizer_room WHERE ${organizerRoom} AND rowid<=? ORDER BY rowid DESC LIMIT 10`)
      .all(projectId,conversationId,through).reverse().map(({id,sender})=>({id,text:'',sender:sender??undefined}));
  }
  /** Recovery reads running jobs only; per-room lookups also serve bounded legacy timeout recovery. */
  runningSummaryJobs() {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_summary_jobs WHERE kind='summaryJobs' AND json_extract(data,'$.status')='running' ORDER BY rowid").all().map(row=>JSON.parse(row.data));
  }
  recentSummaryJobs(projectId,conversationId,status,limit) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_summary_jobs WHERE kind='summaryJobs' AND json_extract(data,'$.status')=? AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.conversationId')=? ORDER BY rowid DESC LIMIT ?")
      .all(status,projectId,conversationId,limit).map(row=>JSON.parse(row.data));
  }
  /** Only upgrade recovery uses chronological attempts across all statuses, including success and preemption. */
  lastSummaryAttempts(projectId,conversationId) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_kind_project WHERE kind='summaryJobs' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.conversationId')=? ORDER BY rowid DESC LIMIT 3")
      .all(projectId,conversationId).map(row=>JSON.parse(row.data));
  }
  /** A rewind reads compact gap evidence only, so old cutoffs and edited long messages never resend skipped text. */
  organizerSkippedRanges(projectId,conversationId) {
    const rows=this.db.prepare("SELECT json_extract(data,'$.skippedRanges') AS ranges FROM records INDEXED BY records_summary_jobs WHERE kind='summaryJobs' AND json_extract(data,'$.status')='skipped' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.conversationId')=? ORDER BY rowid")
      .iterate(projectId,conversationId);
    const messages=new Map();
    for(const row of rows)for(const range of JSON.parse(row.ranges||'[]')) {
      if(!messages.has(range.id))messages.set(range.id,[]);
      messages.get(range.id).push(range);
    }
    return messages;
  }
  /** When a person last wrote in this chat (ISO time), or null; timer reminders are posted as the owner and do not count. */
  latestHumanMessageAt(projectId,conversationId=projectId) {
    return this.db.prepare("SELECT MAX(json_extract(data,'$.createdAt')) AS at FROM records WHERE kind='roomMessages' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.sender')='human' AND json_extract(data,'$.scheduledJobId') IS NULL AND CASE WHEN COALESCE(json_extract(data,'$.conversationId'),0) IN (0,'') THEN json_extract(data,'$.projectId') ELSE json_extract(data,'$.conversationId') END=?").get(projectId,conversationId)?.at||null;
  }
  metadataBaselines(projectId,repositoryId,generation) {
    return this.db.prepare("SELECT data FROM records WHERE kind='sourceSyncMetadataBaselines' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.repositoryId')=?"+(generation===undefined?"":" AND json_extract(data,'$.generation')=?")).all(projectId,repositoryId,...(generation===undefined?[]:[generation])).map(r=>JSON.parse(r.data));
  }
  /** Project-local sync metadata must not scan or serialize other projects' full manifests. */
  listProject(kind,projectId) {return this.db.prepare("SELECT data FROM records WHERE kind=? AND json_extract(data,'$.projectId')=? ORDER BY rowid").all(kind,projectId).map(r=>this.decodeRecord(kind,r.data));}
  /** Scope checks need only identity and paths, not full historical outputs on every sync resend. */
  sourceIsolationRuns(projectId) {
    return this.db.prepare(`SELECT json_object('nodeId',data -> '$.nodeId',
      'execution',json_object('isolated',data -> '$.execution.isolated'),
      'workspace',data -> '$.workspace','projectRoot',data -> '$.projectRoot') AS data
      FROM records INDEXED BY records_isolated_runs WHERE kind='runs' AND ${isolatedRun} AND json_extract(data,'$.projectId')=? ORDER BY rowid`).all(projectId).map(r=>JSON.parse(r.data));
  }
  /** Sort just the pending IDs and indexed device IDs. Sorting bodies can spill whole baselines to temporary files. */
  pendingSourceCommandRefs() {
    return this.db.prepare(`SELECT id,json_extract(data,'$.nodeId') AS nodeId FROM records INDEXED BY records_source_command_pending WHERE kind='sourceSyncCommands' AND ${pendingSourceCommand} ORDER BY rowid`).all();
  }
  /** Check the pending index before loading completed directory manifests. */
  hasPendingCapture(projectId,batchId) {
    return !!this.db.prepare(`SELECT 1 FROM records INDEXED BY records_source_command_pending
      WHERE kind='sourceSyncCommands' AND ${pendingSourceCommand} AND json_extract(data,'$.projectId')=?
      AND json_extract(data,'$.batchId')=? AND json_extract(data,'$.action')='capture' LIMIT 1`).get(projectId,batchId);
  }
  /** Preserve insertion order without decoding batches outside the 50-row status window. */
  recentSourceBatches(projectId) {
    return this.db.prepare("SELECT data FROM records INDEXED BY records_kind_project WHERE kind='sourceSyncBatches' AND json_extract(data,'$.projectId')=? ORDER BY rowid DESC LIMIT 50")
      .all(projectId).reverse().map(r=>this.decodeRecord('sourceSyncBatches',r.data));
  }
  /** Filter before materializing manifest bodies; keep history and the existing row order intact. */
  listSourceSyncCommands({projectId,batchId,nodeId,repositoryId,action,pending=false}={}) {
    const conditions=["kind='sourceSyncCommands'"],params=[];
    if(pending)conditions.push(pendingSourceCommand);
    for(const [key,value] of Object.entries({projectId,batchId,nodeId,repositoryId,action}))if(value!==undefined){conditions.push(`json_extract(data,'$.${key}')=?`);params.push(value);}
    // Without statistics SQLite may prefer the general kind index and parse every historical manifest.
    const index=pending?'records_source_command_pending':'records_source_command_batch';
    return this.db.prepare(`SELECT data FROM records INDEXED BY ${index} WHERE ${conditions.join(' AND ')} ORDER BY rowid`).all(...params).map(r=>JSON.parse(r.data));
  }
  /** The project's newest finished non-preview sync batch of this generation; a cancelled batch is skipped, it proves nothing. */
  lastSourceSyncBatch(projectId,generation) {
    const row=this.db.prepare("SELECT data FROM records WHERE kind='sourceSyncBatches' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.generation')=? AND COALESCE(json_extract(data,'$.kind'),'')<>'preview' AND json_extract(data,'$.status') IN ('completed','partial_conflict','blocked') ORDER BY rowid DESC LIMIT 1").get(projectId,generation);
    return row?JSON.parse(row.data):null;
  }
  /** Open (non-terminal) batches, optionally one project or one status, from the partial index: the per-second sync tick never parses the finished history. */
  listSourceSyncBatches({projectId,status}={}) {
    const conditions=["kind='sourceSyncBatches'",openSourceBatch],params=[];
    if(projectId!==undefined){conditions.push("json_extract(data,'$.projectId')=?");params.push(projectId);}
    if(status!==undefined){conditions.push("json_extract(data,'$.status')=?");params.push(status);}
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_source_batch_open WHERE ${conditions.join(' AND ')} ORDER BY rowid`).all(...params).map(r=>JSON.parse(r.data));
  }
  /** Bounded, rotating retirement scan; completed history drops out of this partial index. */
  metadataCleanupBatches(after='',limit=32) {
    return this.db.prepare(`SELECT data FROM records INDEXED BY records_metadata_cleanup WHERE kind='sourceSyncBatches' AND ${pendingMetadataCleanup} AND id>? ORDER BY id LIMIT ?`).all(after,limit).map(r=>JSON.parse(r.data));
  }
  /** Page small transport records first; never parse historical receipt bodies just to select work. */
  sourceReceiptTransports({ready=true,at=Date.now(),limit=16,exclude=[]}={}) {
    const due=ready?'nextReceiptAt':'nextRecoveryAt';
    const conditions=["r.kind='sourceSyncReceipts'","t.kind='sourceSyncTransport'","t.id=r.id",`COALESCE(json_extract(t.data,'$.ready'),0)=${ready?1:0}`,
      `COALESCE(json_extract(t.data,'$.${due}'),0)<=?`];
    if(!ready)conditions.push("json_extract(t.data,'$.message.commandId') IS NOT NULL","COALESCE(json_extract(t.data,'$.recoveryAttempts'),0)<5");
    if(exclude.length)conditions.push(`t.id NOT IN (${exclude.map(()=>'?').join(',')})`);
    // CROSS JOIN keeps the durable outbox first: an empty queue must not decode every completed transport twice per tick.
    return this.db.prepare(`SELECT t.data FROM records r CROSS JOIN records t WHERE ${conditions.join(' AND ')} ORDER BY COALESCE(json_extract(t.data,'$.${due}'),0),t.rowid LIMIT ?`).all(at,...exclude,limit).map(r=>JSON.parse(r.data));
  }
  put(kind, value) {
    // A late event/edit expands the original fields before writing; no stale archived body can mask a new value.
    if(kind==='runs')value=decodeRunInput(value);
    if(this.revisionTracking)this.readRevision([]);
    if(kind==='roomMessages')return this.transaction(()=>{
      const previous=this.get(kind,value.id);
      // A message's creation time is fixed once written; rewrites (setup notices, channel relays) keep its place in the chat.
      if(previous?.createdAt)value={...value,createdAt:previous.createdAt};
      if(!previous)value=tagMessage(this,value); // Session tagging from existing links; no-op while the project flag is off.
      if(!previous)this.db.prepare('INSERT OR IGNORE INTO room_message_receipts(message_id,project_id,received_at) VALUES(?,?,?)').run(value.id,value.projectId,now());
      this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data').run(kind,value.id,JSON.stringify(value));
      this.recordChanged(kind);this.notifyRecord(kind,value.id);
      if(!previous&&value.collaborationSessionId)new SessionQueue(this,{now:this.queueNow||Date.now}).register(value); // no-op unless the session opted into broadcast
      return value;
    });
    this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data').run(kind, value.id, JSON.stringify(value));this.recordChanged(kind);this.notifyRecord(kind,value.id);return value;
  }
  /** Search indexes follow record writes: a listener only notes the id (it must be cheap and never fail a write). */
  addRecordListener(fn){(this.recordListeners||=[]).push(fn);}
  notifyRecord(kind,id){if(!this.recordListeners)return;for(const fn of this.recordListeners){try{fn(kind,id);}catch(error){console.error('Record listener failed:',error.message);}}}
  /** A run's events within a sequence range, in order (reading around one step). */
  eventsBetween(runId,from,to){return this.db.prepare('SELECT data FROM events WHERE run_id=? AND seq>=? AND seq<=? ORDER BY seq').all(runId,from,to).map(r=>JSON.parse(r.data));}
  eventById(id){const row=this.db.prepare('SELECT data FROM events WHERE id=?').get(id);return row?JSON.parse(row.data):null;}
  /** Events after a rowid, in insertion order, for an index following them. */
  eventsAfterRow(rowid,limit=500){return this.db.prepare('SELECT rowid AS row,data FROM events WHERE rowid>? ORDER BY rowid LIMIT ?').all(rowid,limit).map(r=>({row:r.row,event:JSON.parse(r.data)}));}
  /** Index only display keys, never message bodies. Older replies take their original run's trigger time.
   * The temporary index follows this Home connection's transactions and is rebuilt after external writes. */
  ensureChatKeys() {
    const version = this.db.prepare('PRAGMA data_version').get().data_version;
    if (this.timelineVersion !== version) {
      this.db.exec(`
        CREATE TEMP VIEW IF NOT EXISTS visible_chat_keys AS
          SELECT m.id, json_extract(m.data,'$.projectId') AS project,
            COALESCE(NULLIF(json_extract(m.data,'$.conversationId'),''),json_extract(m.data,'$.projectId')) AS chat,
            COALESCE(NULLIF(json_extract(m.data,'$.orderAt'),''),
              CASE WHEN json_extract(m.data,'$.sender')='agent' AND m.id='result-'||json_extract(m.data,'$.runId')
                THEN (SELECT json_extract(data,'$.createdAt') FROM records WHERE kind='runs' AND id=json_extract(m.data,'$.runId')) END,
              json_extract(m.data,'$.createdAt'),'') AS at,
            COALESCE(r.seq,m.rowid) AS seq, COALESCE(r.seq,0) AS receipt,
            COALESCE(json_extract(m.data,'$.kind')='handoff' AND json_extract(m.data,'$.runId') IS NOT NULL,0) AS inturn
          FROM records m LEFT JOIN room_message_receipts r ON r.message_id=m.id
          WHERE m.kind='roomMessages' AND COALESCE(json_extract(m.data,'$.visibility'),'')!='internal';
        CREATE TEMP TABLE IF NOT EXISTS chat_keys(id TEXT PRIMARY KEY,project TEXT,chat TEXT,at TEXT,seq INTEGER,receipt INTEGER,inturn INTEGER);
        CREATE INDEX IF NOT EXISTS temp.chat_order ON chat_keys(project,chat,at,seq,id);
        CREATE INDEX IF NOT EXISTS temp.chat_receipts ON chat_keys(project,chat,receipt);
        DELETE FROM chat_keys;
        INSERT INTO chat_keys SELECT * FROM visible_chat_keys;
        CREATE TEMP TRIGGER IF NOT EXISTS chat_insert AFTER INSERT ON main.records WHEN NEW.kind='roomMessages' BEGIN
          INSERT INTO chat_keys SELECT * FROM visible_chat_keys WHERE id=NEW.id;
        END;
        CREATE TEMP TRIGGER IF NOT EXISTS chat_update AFTER UPDATE ON main.records WHEN NEW.kind='roomMessages' BEGIN
          DELETE FROM chat_keys WHERE id=OLD.id;
          INSERT INTO chat_keys SELECT * FROM visible_chat_keys WHERE id=NEW.id;
        END;
        CREATE TEMP TRIGGER IF NOT EXISTS chat_delete AFTER DELETE ON main.records WHEN OLD.kind='roomMessages' BEGIN
          DELETE FROM chat_keys WHERE id=OLD.id;
        END;`);
      this.timelineVersion = version;
    }
  }
  /** When each chat last got something: `${projectId}/${conversationId}` → when Home received its newest message (a reply is
   * displayed at the start of its turn, which can lie hours back). */
  latestChatTimes() {
    this.ensureChatKeys();
    return new Map(this.db.prepare('SELECT k.project,k.chat,m.received_at AS at FROM (SELECT project,chat,MAX(receipt) AS receipt FROM chat_keys GROUP BY project,chat) k JOIN room_message_receipts m ON m.seq=k.receipt').all().map(row=>[`${row.project}/${row.chat}`,row.at]));
  }
  chatWindow(projectId, conversationId, {before, after, through} = {}) {
    this.ensureChatKeys();
    const scope = [projectId, conversationId], cursor = before || after || through;
    const anchor = cursor && this.db.prepare('SELECT at,seq,id FROM chat_keys WHERE project=? AND chat=? AND id=?').get(...scope,cursor);
    if (cursor && !anchor) throw new Error(tr('rooms.historyCursorNotFound'));
    const boundary = anchor ? `AND (at,seq,id) ${after ? '>' : through ? '<=' : '<'} (?,?,?)` : '';
    const direction = after ? 'ASC' : 'DESC';
    // A page is 50 cards. Calls are drawn in the card of the turn that made them, so they come along without being counted.
    const read = (rest, limit, params) => this.db.prepare(`SELECT id,at,seq FROM chat_keys WHERE project=? AND chat=? ${boundary} ${rest}
      ORDER BY at ${direction},seq ${direction},id ${direction} LIMIT ${limit}`).all(...scope,...(anchor ? [anchor.at,anchor.seq,anchor.id] : []),...params);
    const last = read('AND inturn=0',50,[])[49], keys = last ? read(`AND (at,seq,id) ${after ? '<=' : '>='} (?,?,?)`,-1,[last.at,last.seq,last.id]) : read('',-1,[]);
    if (!after) keys.reverse();
    const beyond = (edge,operator) => Boolean(edge && this.db.prepare(
      `SELECT 1 FROM chat_keys WHERE project=? AND chat=? AND (at,seq,id) ${operator} (?,?,?) LIMIT 1`
    ).get(...scope,edge.at,edge.seq,edge.id));
    const receiptCursor = this.db.prepare('SELECT MAX(receipt) AS n FROM chat_keys WHERE project=? AND chat=?').get(...scope).n || 0;
    const messages = keys.map(({id,at,seq}) => ({...this.get('roomMessages',id),orderAt:at,orderSeq:seq}));
    return {messages,receiptCursor,hasMore:beyond(keys[0],'<'),nextBefore:keys[0]?.id,
      nextAfter:beyond(keys.at(-1),'>') ? keys.at(-1).id : null};
  }

  /** The visible calls one turn made to other roles, in the order it sent them. */
  turnCalls(runId){return this.db.prepare(`SELECT data FROM records INDEXED BY records_turn_calls WHERE kind='roomMessages' AND ${turnCall} AND ${turnCallRun}=? ORDER BY rowid`).all(runId).map(r=>JSON.parse(r.data)).filter(m=>m.visibility!=='internal');}
  /** Replies of turns that called other roles and have no saved place in the chat yet. */
  unplacedTurnReplies(){return this.db.prepare(`SELECT m.data FROM (SELECT DISTINCT ${turnCallRun} AS run FROM records INDEXED BY records_turn_calls WHERE kind='roomMessages' AND ${turnCall}) c
    JOIN records m ON m.kind='roomMessages' AND m.id='result-'||c.run WHERE json_extract(m.data,'$.orderAt') IS NULL`).all().map(r=>JSON.parse(r.data));}

  /** A monotonic Home receipt survives edits, imports, deletion and restarts without trusting a device timestamp. */
  /** Home receipt order per message: the tie-breaker for messages created in the same millisecond. */
  receiptSeqs(projectId){return new Map(this.db.prepare('SELECT message_id,seq FROM room_message_receipts WHERE project_id=?').all(projectId).map(r=>[r.message_id,r.seq]));}
  messageCursor(projectId,conversationId=projectId){return this.db.prepare("SELECT COALESCE(MAX(m.seq),0) AS seq FROM room_message_receipts m JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.project_id=? AND COALESCE(NULLIF(json_extract(r.data,'$.conversationId'),''),m.project_id)=?").get(projectId,conversationId).seq;}
  /** Memory progress records with a pending request: the per-second organizer check reads only these. */
  requestedMemoryProgress(){return this.db.prepare("SELECT data FROM records WHERE kind='memoryProgress' AND json_extract(data,'$.requestedAt') IS NOT NULL ORDER BY rowid").all().map(r=>JSON.parse(r.data));}
  /** Receipts after a sequence number with their chat and whether they are summaries, read through the (project, seq) index. */
  receiptsAfter(projectId,after){return this.db.prepare("SELECT m.seq AS seq,COALESCE(NULLIF(json_extract(r.data,'$.conversationId'),''),m.project_id) AS conversationId,COALESCE(json_extract(r.data,'$.kind'),'')='summary' AS summary FROM room_message_receipts m JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.project_id=? AND m.seq>? ORDER BY m.seq").all(projectId,after);}
  /** Phone notifications: the newest receipt of any project, and the messages after a cursor in arrival order. */
  latestReceiptSeq(){return this.db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM room_message_receipts').get().seq;}
  /** The messages before a cursor, newest first, of all projects or one. CROSS JOIN keeps the receipts as the outer loop, so a page reads only its own rows. */
  receiptsBefore(before,limit=200,projectId=null){return this.db.prepare(`SELECT m.seq AS seq,r.data AS data FROM room_message_receipts m CROSS JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.seq<? ${projectId?'AND m.project_id=? ':''}ORDER BY m.seq DESC LIMIT ?`).all(...(projectId?[before,projectId,limit]:[before,limit])).map(r=>({seq:r.seq,message:JSON.parse(r.data)}));}
  receiptsSince(after,limit=200){return this.db.prepare("SELECT m.seq AS seq,r.data AS data FROM room_message_receipts m CROSS JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.seq>? ORDER BY m.seq LIMIT ?").all(after,limit).map(r=>({seq:r.seq,message:JSON.parse(r.data)}));}
  /** Cards still waiting for the person (questions and permission requests), from a partial index of pending ones only. */
  pendingApprovals(){return this.db.prepare("SELECT data FROM records INDEXED BY records_pending_approvals WHERE kind='approvals' AND json_extract(data,'$.status')='pending' LIMIT 200").all().map(r=>JSON.parse(r.data));}
  /** The newest receipt of a project, from the index alone. */
  projectReceiptCursor(projectId){return this.db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM room_message_receipts WHERE project_id=?').get(projectId).seq;}
  messageArrivals(projectId,after,conversationId=projectId){return this.db.prepare("SELECT r.data,m.seq,m.received_at FROM room_message_receipts m JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.project_id=? AND m.seq>? AND COALESCE(NULLIF(json_extract(r.data,'$.conversationId'),''),m.project_id)=? ORDER BY m.seq").all(projectId,after,conversationId).map(r=>({...JSON.parse(r.data),receiptSeq:r.seq,receivedAt:r.received_at}));}
  remove(kind, id) { if(this.revisionTracking)this.readRevision([]);this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);this.recordChanged(kind);this.notifyRecord(kind,id); }
  /** A synchronous transaction makes the check and the creation a single operation, avoiding duplicate claims. */
  transaction(fn) {
    const depth=this.transactionDepth||0,savepoint=`nested_${depth}`;
    this.db.exec(depth ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this.transactionDepth=depth+1;
    try { const r=fn();this.db.exec(depth ? `RELEASE ${savepoint}` : 'COMMIT');return r; }
    catch(e) {this.db.exec(depth ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');this.recordRevisions=null;throw e;}
    finally {this.transactionDepth=depth;}
  }
  createProject({ id = randomUUID(), name, root = '', description = '', repoUrl = '' }) {
    if (typeof name !== 'string' || !name.trim()) throw new Error(tr('store.projectNameRequired'));
    if (typeof root !== 'string' || (root && !root.startsWith('/'))) throw new Error(tr('store.projectDirectoryMustBeAbsolute'));
    const repository = giteeRepository(repoUrl);
    return this.put('projects', { id, name: name.trim(), root, description, repoUrl: repository?.url || '', repository, createdAt: now() });
  }
  /** Project metadata never changes any node's Git remote or account credentials. */
  // collaborationWaitReleaseMinutes from older clients is ignored: waits no longer hold the queue back.
  updateProject(id, { name, description, repoUrl, autoNotes }) {
    assertProjectReady(this,id);
    const p = this.get('projects', id); if (!p) throw new Error(tr('store.projectNotFound'));
    // The notes switch alone; a save without the notes keeps them (the page sends them only when a person changed them).
    if (name === undefined && description === undefined && typeof autoNotes === 'boolean') return this.put('projects', { ...p, autoNotes });
    if (description === undefined) description = p.description ?? '';
    if (typeof name !== 'string' || !name.trim()) throw new Error(tr('store.projectNameRequired2'));
    if (typeof description !== 'string' || description.length > 12000) throw new Error(tr('store.descriptionMustBeAtMost'));
    // A legacy main chat used the project name. Keep its current title on the first project rename.
    if (name.trim() !== p.name && !p.defaultChatTitle) p.defaultChatTitle = p.name;
    // The notes switch keeps its value unless sent.
    const notes = typeof autoNotes === 'boolean' ? { autoNotes } : {};
    // The old single repository link is no longer edited on the page; a save without it keeps what is stored.
    if (repoUrl === undefined) return this.put('projects', { ...p, name: name.trim(), description, ...notes });
    const repository = giteeRepository(repoUrl);
    return this.put('projects', { ...p, name: name.trim(), description, repoUrl: repository?.url || '', repository, ...notes });
  }
  deleteProject(id) {
    return this.transaction(() => {
      const project = this.get('projects', id);
      if (!project) throw new Error(tr('store.projectNotFound2'));
      assertProjectReady(this,id);
      if(this.list('roleSwitches').some(op=>op.projectId===id&&(!switchSettled(op)||!op.steps.released)))throw new Error('Project still has an unsettled CLI switch.');
      if(this.listProject('sourceSyncCommands',id).some(c=>!c.result))throw syncError('sync_busy');
      for(const c of this.listProject('sourceSyncCommands',id))this.put('sourceSyncTombstones',{id:c.id,nodeId:c.nodeId,projectId:id,generation:c.generation,deletedAt:now()});
      for(const kind of ['sourceSyncWatchSweeps','sourceSyncAudit','sourceSyncAuditStates','sourceSyncAuditHeads','sourceSyncInitializations','sourceSyncInitializationResumes','sourceSyncMetadataScopes','sourceSyncMetadataBaselines','sourceSyncConfigs','sourceSyncManifests','sourceSyncVersions','sourceSyncDevices','sourceSyncBatches','sourceSyncConflicts','sourceSyncConflictHistory','sourceSyncCandidates','sourceSyncProvenance','sourceSyncCommands','sourceSyncReceipts','sourceSyncUploads','sourceSyncUploadReceipts','sourceSyncWatchStates','sourceSyncWatchNotices','recentOutputCaches'])for(const r of this.listProject(kind,id))this.remove(kind,r.id);
      if(this.list('discussionThreads').some(t=>t.projectId===id&&t.status==='open')
        ||this.list('discussionDeliveries').some(d=>d.projectId===id&&['queued','dispatched','runtime_accepted','reconciling'].includes(d.status))
        ||this.list('discussionIntents').some(i=>i.projectId===id&&i.status==='queued'))throw new Error(tr('store.projectStillHasUnfinishedDiscussions'));
      if(this.list('terminalSessions').some(s=>terminalOwnsProject(this,s,id)))throw new Error(tr('store.projectStillUnderManualTerminal'));
      if (this.list('coordinationRequests').some(r => r.projectId === id && !['succeeded', 'failed', 'cancelled'].includes(r.status))
        || this.list('plans').some(p => p.projectId === id && !['completed', 'cancelled'].includes(p.status))) throw new Error(tr('store.projectStillHasUnfinishedCalls'));
      if (this.list('deliveries').some(d => d.projectId === id && !['ready', 'cancelled', 'blocked'].includes(d.status))) throw new Error(tr('store.projectStillHasUnfinishedGit'));
      const runs = this.listProject('runs',id);
      if (runs.some(r => !terminal.has(r.status))) {
        throw new Error(tr('store.projectStillHasExecutionsIn'));
      }
      for (const run of runs) {
        // Keep minimal ownership credentials so that old events from a disconnected Worker can be acknowledged and discarded, and cannot resurrect a deleted project.
        this.put('deletedRuns',{id:run.id,nodeId:run.nodeId,deletedAt:now()});
        this.db.prepare('DELETE FROM events WHERE run_id=?').run(run.id);
        for (const a of this.list('approvals').filter(a => a.runId === run.id)) this.remove('approvals', a.id);
        for (const c of this.list('commands').filter(c => c.runId === run.id)) this.remove('commands', c.id);
        this.remove('runs', run.id);
      }
      for (const t of this.list('tasks').filter(t => t.projectId === id)) this.remove('tasks', t.id);
      for (const m of this.list('roomMessages').filter(m => m.projectId === id)) this.remove('roomMessages', m.id);
      for (const c of this.listProject('conversationNotes',id)) this.remove('conversationNotes',c.id);
      this.remove('listOrders',`roles:${id}`);
      for (const c of this.listProject('groupConversations',id)) this.remove('groupConversations',c.id);
      for (const kind of ['conversationRoleModels','conversationRoleFast']) for (const choice of this.listProject(kind,id)) this.remove(kind,choice.id);
      if(this.get('memoryProgress',id))this.remove('memoryProgress',id);
      for(const kind of ['conversationTasks','conversationTaskReads','conversationTaskActivity'])for(const record of this.listProject(kind,id))this.remove(kind,record.id);
      for(const followup of this.listProject('proactiveFollowups',id))this.remove('proactiveFollowups',followup.id);
      // Only explicit project deletion releases its private read evidence; there is no background eviction.
      const readOperations=this.listProject('readOperations',id),readUsage=this.get('readStorageUsage','home');
      if(readUsage)this.put('readStorageUsage',{...readUsage,
        usedBytes:Math.max(0,readUsage.usedBytes-readOperations.reduce((sum,r)=>sum+(r.resultBytes||0),0)),
        reservedBytes:Math.max(0,readUsage.reservedBytes-readOperations.reduce((sum,r)=>sum+(r.reservedBytes||0),0))});
      for(const operation of readOperations){this.remove('readOperations',operation.id);this.remove('readResults',operation.id);}
      this.remove('projectReadAccess',id);
      for(const binding of this.listProject('readWorkspaceBindings',id))this.remove('readWorkspaceBindings',binding.id);
      for(const kind of ['cliRecoveries','cliRecoveryDecisions'])for(const record of this.list(kind).filter(r=>r.projectId===id))this.remove(kind,record.id);
      this.db.prepare('DELETE FROM room_message_receipts WHERE project_id=?').run(id);
      for (const r of this.list('roles').filter(r => r.projectId === id)) this.remove('roles', r.id);
      for (const w of this.list('workspaces').filter(w => w.projectId === id)) this.remove('workspaces', w.id);
      for (const g of this.list('gitChecks').filter(g => g.projectId === id)) this.remove('gitChecks', g.id);
      if (this.list('setupProposals').some(p => p.projectId === id && p.status === 'running')) throw new Error(tr('store.projectSetupOperationStillRunning'));
      for (const kind of ['repositories', 'repositoryWorkspaces', 'repositoryOperations', 'setupProposals', 'rolePromptChanges', 'supervisorConfigs', 'coordinationRequests', 'deliveries', 'plans', 'planVersions', 'planSteps', 'reports', 'executionPlans', 'attachments', 'scheduledJobs', 'scheduledOccurrences', 'timerActions', 'runReports', 'runReportFiles', 'mediaTransfers', 'resultReceipts', 'reportSubmissions', 'runAlerts', 'projectGitVersions', 'roleSessions']) {
        for (const record of this.list(kind).filter(r => r.projectId === id)) this.remove(kind, record.id);
      }
      this.remove('rooms', id);
      for(const room of this.listProject('rooms',id))this.remove('rooms',room.id);
      for(const kind of ['discussionThreads','discussionMessages','discussionDeliveries','discussionActions','discussionIntents'])for(const record of this.list(kind).filter(r=>r.projectId===id))this.remove(kind,record.id);
      // Even a small project may share Home with hundreds of MB of other projects' organizer inputs.
      const projectIds=this.db.prepare("SELECT id FROM records INDEXED BY records_kind_project WHERE kind=? AND json_extract(data,'$.projectId')=?");
      for(const kind of ['conversationContexts','summaryJobs','summaryQueues'])for(const row of projectIds.all(kind,id))this.remove(kind,row.id);
      this.remove('projects', id);
      for(const op of this.list('roleSwitches').filter(op=>op.projectId===id))this.remove('roleSwitches',op.id);
      for(const history of this.list('roleSwitchHistory').filter(history=>history.projectId===id))this.remove('roleSwitchHistory',history.id);
      return { id: project.id, name: project.name, deleted: true };
    });
  }
  /** Only stores the node directory the Worker actually checks; the legacy project root is only a configuration hint and takes no part in new dispatches. */
  bindWorkspace(projectId, nodeId, { localRoot, git = null }) {
    if (!this.get('projects', projectId)) throw new Error(tr('store.projectNotFound3'));
    if (!this.get('workers', nodeId)) throw new Error(tr('store.nodeNotFound'));
    if (typeof localRoot !== 'string' || !localRoot.startsWith('/') || localRoot.includes('\0')) throw new Error(tr('store.nodeDirectoryMustBeAbsolute'));
    return this.put('workspaces', { id: `${projectId}:${nodeId}`, projectId, nodeId, localRoot, git, checkedAt: now() });
  }
  createTask({ projectId, title, prompt, model = 'gpt-5.6-sol' }) {
    if (!this.get('projects', projectId)) throw new Error(tr('store.projectNotFound4'));
    if (!title?.trim() || !prompt?.trim()) throw new Error(tr('store.taskTitleRequirementsRequired'));
    if (typeof model !== 'string' || !model.trim() || model.length > 200 || /[\r\n]/.test(model)) throw new Error(tr('store.invalidModelId'));
    return this.put('tasks', { id: randomUUID(), projectId, title: title.trim(), prompt: prompt.trim(), model, mode: 'workspace-write', status: 'ready', createdAt: now() });
  }
  startDiscussionRun(options,context) {return new RoleDiscussions(this,context).startRun(options);}
  resumeDiscussionTask(options,context) {return new RoleDiscussions(this,context).resumeTask(options);}
  /** The same commandId returns the same Run; reassignment is not allowed while an unverified execution exists. */
  startTask(taskId, { commandId, nodeId }) {
    if (!commandId || !nodeId) throw new Error(tr('store.commandidNodeidRequired'));
    return this.transaction(() => {
      const fingerprint = JSON.stringify({ taskId, nodeId });
      const prior = this.get('commands', commandId);
      if (prior) { if (prior.fingerprint !== fingerprint) throw new Error(tr('store.commandidParameterConflict')); return this.get('runs', prior.runId); }
      if (this.get('workers',nodeId)?.capabilities?.projectSpace !== 1) throw new Error(tr('store.upgradeTargetWorkerSupportShared'));
      const storedTask = new ProactiveFollowup(this).prepareStart(taskId);
      if(!storedTask&&this.get('tasks',taskId))return null;
      if (!storedTask) throw new Error(tr('store.taskNotFound'));
      assertProjectReady(this,storedTask.projectId);
      const task = storedTask.executionBinding ? {...storedTask,roleSnapshot:effectiveExecutionRole(this,storedTask),model:effectiveExecutionRole(this,storedTask).model} : storedTask;
      const conversationId=resolveConversationId(this,task.projectId,task.conversationId);
      if(conversationId!==task.projectId&&this.get('workers',nodeId)?.capabilities?.groupConversations!==1)throw new Error(tr('conversations.workerUpgrade'));
      const switchReason=roleSwitchWaitReason(this,task);if(switchReason)throw new Error(switchReason);
      const steeringReason=steeringWaitReason(this,task);
      if(steeringReason)throw new Error(steeringReason);
      if(task.origin==='chat' && this.get('workers',nodeId)?.capabilities?.managedResume!==1)throw new Error(tr('store.upgradeTargetWorkerSupportRole'));
      if (projectTerminalLock(this,task.projectId,nodeId)) throw new Error(tr('store.projectUnderManualTerminalTakeover'));
      if (task.origin === 'chat' && (task.status !== 'ready' || task.roleSnapshot.nodeId !== nodeId)) throw new Error(tr('store.groupChatAssignmentStatusNode'));
      if (this.activeRuns().some(r => r.taskId === taskId)) throw new Error(tr('store.taskRunningUnverifiedCannotBe'));
      const repositoryId = null;
      const binding = roleWorkspace(this, task.projectId, nodeId, repositoryId);
      if (!binding) throw new Error(tr('store.bindProjectWorkspaceOnNode'));
      // Freeze the role's saved scope for this execution; switch maintenance keeps its own read-only boundary.
      const permissionScope = task.origin==='chat'&&!isSwitchMaintenance(task) ? (this.get('roles', task.roleSnapshot?.id||task.roleId)?.permissionScope ?? task.roleSnapshot?.permissionScope) : undefined;
      if (permissionScope !== undefined) { const issue = permissionScopeIssue(this.get('workers', nodeId), task.roleSnapshot?.runtime || 'codex', permissionScope); if (issue) throw new Error(tr(`rolePermissions.${issue}`, { scope: permissionScope })); }
      const delivery = task.deliveryId ? this.get('deliveries', task.deliveryId) : null;
      const reviewItems = delivery?.purpose === 'review' ? delivery.items : null;
      if (reviewItems && (delivery.projectId !== task.projectId || delivery.status !== 'ready' || !reviewItems.length)) throw new Error(tr('projectDelivery.projectRepositorySetHasChanged'));
      const repositories = projectRepositories(this, task.projectId, nodeId).filter(r=>(!task.execution?.repositoryKeys||task.execution.repositoryKeys.includes(r.key)) && (!reviewItems || reviewItems.some(item=>item.id===r.id && item.repoUrl===r.repoUrl)));
      if (reviewItems && repositories.length !== reviewItems.length) throw new Error(tr('projectDelivery.projectRepositorySetHasChanged'));
      if (!task.roleSnapshot?.systemSupervisor && repositories.some(repo => !repo.localRoot)) throw new Error(tr('store.projectRepositoriesOnDeviceNot'));
      const sourceWait=sourceInputWaitReason(this,task,nodeId);if(sourceWait)throw syncError(sourceWait);
      if (!reservePropagation(this, task)) return null;
      const roleSession = isSwitchMaintenance(task) ? this.get('roleSessions',task.switchSessionId) : task.origin === 'chat' && (task.roleSnapshot?.id || task.roleId)
        ? new RoleSessions(this).getOrCreate({projectId:task.projectId,conversationId:taskConversationId(task),groupConversationId:conversationId,
          roleId:task.roleSnapshot?.id||task.roleId,nodeId,runtime:task.roleSnapshot?.runtime||'codex',model:task.model,workspaceRoot:binding.localRoot}) : null;
      const run = { id: randomUUID(), taskId, projectId: task.projectId, conversationId, sessionConversationId:taskConversationId(task), nodeId, repositoryId,turnPurpose:'task',directionRevision:task.directionRevision||1,
        collaborationSessionId:task.collaborationSessionId||null,collaborationCycleId:task.collaborationCycleId||null,
        continuationBatchId:task.continuationBatchId||null,...(task.explicitPublish?{explicitPublish:true}:{}),...(task.diagnosis?{diagnosis:true}:{}),
        ...(task.automaticPropagation&&!task.collaborationBatchId?{propagationBudget:'reserved',explicitPublish:true}:{}),
        ...(followupFor(this,task)?{proactiveFollowup:followupFor(this,task),backgroundFollowup:privateFollowup(this,task)}:{}),
        ...(isSwitchMaintenance(task)?{switchOperationId:task.switchOperationId,switchPhase:task.switchPhase,switchHandoffHash:task.switchHandoffHash}:{}),
        ...(storedTask.executionBinding?{originalRoleSnapshot:storedTask.roleSnapshot,executionBinding:storedTask.executionBinding,inputTask:task}:{}),
        sourceInputs:structuredClone(task.sourceInputs||[]),sourceSyncBatchId:task.sourceSyncBatchId||null,
        ...sourceConflictContext(task),
        sourceSyncTracking:Boolean(this.get('sourceSyncConfigs',task.projectId)?.detection!=='metadata'&&this.get('sourceSyncConfigs',task.projectId)?.enabled&&this.get('sourceSyncConfigs',task.projectId)?.nodeIds?.includes(nodeId)),
        // The discussion protocol preview was retired; even an older preview Worker gets ordinary turns.
        discussionProtocol:0,peerStatus:this.get('workers',nodeId)?.capabilities?.peerStatus===1?1:0,permissionProfile:'business',
        roleSessionId:roleSession?.id||null,resumeNativeSessionId:roleSession?.nativeSessionId||null,resumeNativeSession:roleSession?.nativeSession||null,resumeWorkspace:roleSession?.workspace||null,
        projectScope: true, repositories, attachments: task.attachments || [], execution:task.execution||null,scheduledJobId:task.scheduledJobId||null,
        documentViews:this.get('workers',nodeId)?.capabilities?.sessionQueue===2?1:0,
        repositoryUrl: repositoryId ? this.get('repositories', repositoryId)?.repoUrl : null,
        projectRoot: binding.localRoot, model: task.model, mode: task.mode, status: 'queued', lastSeq: 0, createdAt: now(), updatedAt: now(),
        ...concurrentStamp(this,{projectId:task.projectId,nodeId,execution:task.execution},{roleId:task.roleSnapshot?.id||task.roleId,conversationId}),
        ...(permissionScope !== undefined ? { permissionScope, permissionContract: 1 } : {}),
        ...(task.collaborationBatchId?{collaborationBatchId:task.collaborationBatchId,collaborationBatch:task.collaborationBatch,explicitPublish:true}:{}),
        requestId: task.requestId || null, deliveryId: task.deliveryId || null, continuationRunId: task.continuationRunId || null, planId: task.planId || null, planVersion: task.planVersion || null, stepId: task.stepId || null,
        ...(task.origin === 'chat' ? { roleId: task.roleId, roleSnapshot: task.roleSnapshot, sourceMessageId: task.sourceMessageId, sourceRunId: task.sourceRunId, hop: task.hop || 0 } : {}) };
      if(task.origin==='chat'&&!isSwitchMaintenance(task)) {
        if(run.backgroundFollowup)run.followupState=this.listProject('tasks',task.projectId).filter(t=>t.id!==task.id&&conversationIdOf(t)===conversationId).slice(-10).map(t=>({taskId:t.id,status:t.status,roleId:t.roleId,runId:t.currentRunId||null,requestId:t.requestId||null,waitingReason:t.waitingReason||null}));
        // Independent review: other reviewers' unreleased opinions never enter this role's new input.
        for(const [kind,id] of [['roomMessages',task.sourceMessageId],['roomMessages',task.quoteMessageId],['runs',task.sourceRunId],['runs',task.continuationRunId],['coordinationRequests',task.requestId]])if(id)assertConversationRecord(run,this.get(kind,id));
        const view=conversationView(reviewView(this,{projectId:task.projectId,roleId:task.roleSnapshot?.id||task.roleId}),run);
        run.reviewGuarded=view.reviewGuarded===true;
        if(run.reviewGuarded&&this.get('workers',nodeId)?.capabilities?.sessionQueue!==2)throw new Error(tr('store.reviewWorkerUpgradeRequired'));
        const context=view.get('conversationContexts',`${task.projectId}:${task.conversationId||task.projectId}`);
        const source=task.sourceMessageId?view.get('roomMessages',task.sourceMessageId):null;
        // What the organizer already summarised is not read again. A follow-up shows the latest messages, summarised or not,
        // and a reviewer's turn needs every record to tell what it may see.
        const chat=[task.projectId,task.conversationId||task.projectId],covered=run.backgroundFollowup?null:context?.coveredThroughMessageId;
        const messages=run.backgroundFollowup||run.reviewGuarded?view.conversationMessages(...chat,{from:covered})
          :contextMessages(this.listConversation(...chat,{from:covered}),{covered,sourceMessageId:run.sourceMessageId},id=>this.get('roomMessages',id));
        const quote=task.quoteMessageId?view.get('roomMessages',task.quoteMessageId):null;
        const request=task.requestId?this.get('coordinationRequests',task.requestId):null;
        // Results that reached this role since its last accepted turn travel with this input, never as a separate task.
        const receipts=claimResultReceipts(this,run);
        if(receipts)run.resultReceipts={ids:receipts.ids,omitted:receipts.omitted};
        run.contextPacket=buildRunContext({run,task:{...task,coordinationKind:request?.kind},role:task.roleSnapshot,receipts,conversationTask:new ConversationTasks(this).forRun(run),
          previousRun:roleSession?.lastRunId?this.get('runs',roleSession.lastRunId):null,
          environment:{cwd:binding.localRoot,repositories:repositories.map(repository=>({key:repository.key,localRoot:repository.localRoot})),attachments:(task.attachments||[]).map(item=>({id:item.id,name:item.name}))},
          conversation:context,organizer:this.get('summaryQueues',`${task.projectId}:${task.conversationId||task.projectId}`),
          messages,deliveries:task.deliveryId?[this.get('deliveries',task.deliveryId)].filter(Boolean):[],
          references:turnReferences({task,source,quote})});
        run.contextPacket.origin=turnOrigin(this,task,request);
        if(task.roleSnapshot?.platformAssistant&&source?.sender==='human')run.contextPacket.matters=[timedLine(this,source),matterLines(this),fileLines(view.conversationMessages(...chat,{about:FILE_NOTICE}),roleSession?.lastRunId?this.get('runs',roleSession.lastRunId):null)].filter(Boolean).join('\n\n')||null;
        run.contextVersion=run.contextPacket.context.version;
        run.promptRevision=task.roleSnapshot?.revision||null;
      }
      if(roleSession)new RoleSessions(this).claim(roleSession.id,run.id);
      this.put('runs', run);
      // A new run ends both the queue wait and any attempt to add this message to the previous turn.
      const {supplementing,waitingReason,blockedKind,blockedSince,...startedTask}=storedTask;
      this.put('tasks', { ...startedTask, status: 'in_progress', currentRunId: run.id });
      if (task.requestId) {
        const request = this.get('coordinationRequests', task.requestId);
        if (!request || request.status !== 'queued') throw new Error(tr('store.callWasCancelledItsStatus'));
        this.put('coordinationRequests', { ...request, status: 'running', currentRunId: run.id, updatedAt: now() });
        new SessionQueue(this).attachRequest(this.get('coordinationRequests',request.id));
      }
      if(task.collaborationBatchId){const batch=this.get('sessionBatches',task.collaborationBatchId);
        if(!batch||batch.status!=='reserved')throw new Error(tr('sessionQueue.reservationInvalid'));
        this.put('sessionBatches',{...batch,deliveryAttempted:true,runId:run.id});}
      if(task.continuationBatchId){const batch=this.get('sessionBatches',task.continuationBatchId);
        if(!batch||batch.projectId!==run.projectId||batch.roleId!==run.roleId||!(batch.taskId===task.id||batch.waitingRunId===task.continuationRunId)||!(batch.waitingForDiscussion||batch.waitingForCall))throw new Error(tr('sessionQueue.reservationMismatch'));
        this.put('sessionBatches',{...batch,activeRunId:run.id,waitingForDiscussion:false,waitingForCall:false,continuationRunIds:[...(batch.continuationRunIds||[]),run.id]});}
      this.put('commands', { id: commandId, type: 'launch', runId: run.id, nodeId, fingerprint, acked: false, createdAt: now() });
      return run;
    });
  }
  requestStop(runId, commandId) {
    if (!commandId) throw new Error(tr('store.commandidRequired'));
    return this.transaction(() => {
      const r = this.get('runs', runId);
      if (!r) throw new Error(tr('store.runNotFound'));
      const prior = this.get('commands', commandId);
      if (prior && (prior.runId !== runId || prior.type !== 'stop')) throw new Error(tr('store.commandidParameterConflict2'));
      if (terminal.has(r.status)) return r;
      this.put('commands', { id: commandId, type: 'stop', runId, nodeId: r.nodeId, acked: false, createdAt: now() });
      return this.put('runs', { ...r, status: 'stopping', stopRequested: true, updatedAt: now() });
    });
  }
  /** Events are persisted first; status only accepts a larger seq, and a terminal state is never overwritten by progress events. */
  event(event) {
    return this.transaction(() => {
      const r = this.get('runs', event.runId);
      if (!r) throw new Error(tr('store.unknownRun'));
      if (!event.id || !Number.isSafeInteger(event.seq) || event.seq < 1) throw new Error(tr('store.invalidEventId'));
      const e = { ...event, createdAt: event.createdAt || now() };
      const inserted = this.db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?,?)').run(e.id, e.runId, e.seq, JSON.stringify(e));
      if (!inserted.changes) return r;
      // Steps and messages are followed by the history index (by id: event row numbers are reused after deletions).
      if (e.type === 'tool' || e.type === 'message') this.notifyRecord('events', e.id);
      if (e.seq <= r.lastSeq) return r;
      const next = { ...settlePropagation(this,r,e.type==='status'?e.payload:{}), lastSeq: e.seq, updatedAt: now() };
      if (e.type === 'status' && !terminal.has(r.status)) {
        Object.assign(next, e.payload);
        if(next.status==='running'&&!r.startedAt)next.startedAt=now();
        if(terminal.has(next.status)&&!r.finishedAt)next.finishedAt=now();
        if (r.stopRequested && !terminal.has(next.status) && next.status !== 'reconciling') next.status = 'stopping';
      }
      if (e.type === 'usage') next.usage = e.payload;
      if (e.type === 'context_usage') next.contextUsage = e.payload;
      // The Worker refused one of this turn's wb requests while it could not reach Home (the role was told to stop).
      if (e.type === 'home_disconnected' && !next.homeDisconnectedAt) next.homeDisconnectedAt = e.createdAt;
      // Preserve finished business results while accepting the owning Worker's driver-exit facts.
      if(e.type==='status'&&terminal.has(r.status)&&e.payload.runtimeRetained===false&&e.payload.processSettled===true)
        Object.assign(next,{runtimeRetained:false,processSettled:true,driverState:e.payload.driverState,...(e.payload.pid===null?{pid:null,previousPid:e.payload.previousPid||r.pid}:{})});
      if (e.type === 'status' && e.payload.controlLost) {
        for (const a of this.list('approvals').filter(a => a.runId === r.id && ['pending', 'responding'].includes(a.status))) {
          this.put('approvals', { ...a, status: a.status === 'responding' ? 'unconfirmed' : 'expired' });
        }
      }
      if (e.type === 'message' && e.payload.phase === 'final_answer') next.result = e.payload.text;
      if(r.collaborationBatchId&&e.type==='status'){
        const queue=new SessionQueue(this);
        const accepted=e.payload.inputDeliveryState==='accepted'||!r.collaborationBatch.deliveryProtocol&&e.payload.status==='running';
        if(accepted&&!terminal.has(r.status))queue.verify(r.collaborationBatchId,{started:true,runId:r.id})||null;
        if(this.get('sessionBatches',r.collaborationBatchId)?.status==='reserved'&&accepted)queue.confirmStarted(r.collaborationBatchId,{runId:r.id,reservationId:r.collaborationBatch.reservation.id});
      }
      this.put('runs', next);
      if(e.type==='status'&&next.resultReceipts&&!terminal.has(r.status))settleResultReceipts(this,next,{ended:terminal.has(next.status),
        accepted:e.payload.inputDeliveryState==='accepted'||next.status==='succeeded'&&next.inputDeliveryState!=='not_delivered'});
      if (next.roleSessionId && e.type === 'status' && e.payload.nativeSession?.id) {
        new RoleSessions(this).recordNative(next.roleSessionId,next.id,e.payload.nativeSession,next.workspace);
      }
      if (terminal.has(next.status)) {
        if((next.collaborationBatchId||next.continuationBatchId)&&!terminal.has(r.status)){this.put('runs',next);new SessionQueue(this).finish(next,{queueRejected:Boolean(e.payload.queueRejected||next.inputDeliveryState==='not_delivered'),queueRetryable:e.payload.queueRetryable!==false});}
        if(next.roleSessionId && !terminal.has(r.status))new RoleSessions(this).release(next.roleSessionId,next.id);
        const task = this.get('tasks', r.taskId);
        if (!r.discussionDeliveryId && task && (!task.currentRunId || task.currentRunId === r.id) && !['done','cancelled'].includes(task.status)) this.put('tasks', { ...task, waitingReason:next.discussionWaiting?task.waitingReason:null,error:next.status==='failed'?next.error||null:null,status:next.discussionWaiting?'waiting_discussion': next.status === 'succeeded' ? (task.origin === 'chat' ? 'completed' : 'awaiting_acceptance') : 'blocked' });
        if (!terminal.has(r.status)) settleMergedTasks(this, next);
        for (const a of this.list('approvals').filter(a => a.runId === r.id && ['pending', 'responding'].includes(a.status))) this.put('approvals', { ...a, status: 'expired' });
      }
      if (e.type === 'supplement' || e.type === 'supplement_failed') settleGroupSupplement(this, next, e.type, e.payload);
      if (e.type === 'approval' && !terminal.has(next.status)) this.put('approvals', e.payload);
      if (e.type === 'approval_resolved') { const a = this.get('approvals', e.payload.id); if (a) this.put('approvals', { ...a, status: e.payload.status }); }
      // A question to the user shares the approval record: pending until answered, skipped or the turn ends.
      // The page splits the role's card at the answer: what the role said since its previous question (or the run start) leads the
      // first part, and the next part is timed from the answer. Only this run's message events in that span are read.
      if (e.type === 'question' && !terminal.has(next.status)) {
        const since = this.db.prepare("SELECT coalesce(max(json_extract(data,'$.seq')),0) AS seq FROM records WHERE kind='approvals' AND json_extract(data,'$.runId')=? AND json_extract(data,'$.kind')='question'").get(r.id).seq;
        // Only a recent, indexed window contributes to the preview; tool payloads never cross into JS.
        const recent = this.db.prepare(`SELECT CASE WHEN json_extract(data,'$.type')='message'
          AND coalesce(json_extract(data,'$.payload.phase'),'')!='final_answer'
          AND json_type(data,'$.payload.text')='text' THEN substr(json_extract(data,'$.payload.text'),-4000) END AS text
          FROM events WHERE run_id=? AND seq>? AND seq<? ORDER BY seq DESC LIMIT 128`).all(r.id, since, e.seq);
        const said = recent.reverse().map(row => row.text?.trim()).filter(Boolean);
        this.put('approvals', { ...e.payload, createdAt: e.createdAt, seq: e.seq, ...(said.length ? { lead: said.join('\n\n').slice(-4000) } : {}) });
      }
      if (e.type === 'question_resolved') { const a = this.get('approvals', e.payload.id); if (a && ['pending', 'responding'].includes(a.status)) this.put('approvals', { ...a, status: e.payload.status || 'answered', resolvedAt: e.createdAt }); }
      return next;
    });
  }
  events(runId, after = 0, limit = -1) { return this.db.prepare('SELECT data FROM events WHERE run_id=? AND seq>? ORDER BY seq LIMIT ?').all(runId,after,limit).map(r => JSON.parse(r.data)); }
  /** The newest events of a run, oldest first: a running turn's recent steps without reading its whole log. */
  recentEvents(runId, limit = 200, type = null) {
    const rows = type ? this.db.prepare("SELECT data FROM events WHERE run_id=? AND json_extract(data,'$.type')=? ORDER BY seq DESC LIMIT ?").all(runId,type,limit)
      : this.db.prepare('SELECT data FROM events WHERE run_id=? ORDER BY seq DESC LIMIT ?').all(runId,limit);
    return rows.map(r => JSON.parse(r.data)).reverse();
  }
  /** Manual acceptance only applies to the latest successful execution; a stale page cannot confirm the result of another round. */
  acceptTask(taskId, runId) {
    return this.transaction(() => {
      const task = this.get('tasks', taskId), run = this.get('runs', runId);
      const latest = this.runsForTask(taskId).at(-1);
      if (!task || !run || latest?.id !== runId || run.status !== 'succeeded') throw new Error(tr('store.onlyLatestSuccessfulExecutionCan'));
      return this.put('tasks', { ...task, status: 'done', acceptedRunId: runId, acceptedAt: now() });
    });
  }
  close() { this.db.close(); }
}
