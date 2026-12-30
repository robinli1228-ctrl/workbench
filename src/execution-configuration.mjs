import {createHash} from 'node:crypto';
import {assistantInstructions,normalizePlatformSettings,projectNotesText} from './platform-prompts.mjs';
import {conversationIdOf,conversationNotes} from './group-conversations.mjs';
import {dependencySnapshot} from './coordination-wait.mjs';
import {pluginLines} from './plugins.mjs';
import {tr} from './i18n.mjs';

const version=text=>createHash('sha256').update(String(text??'')).digest('hex');

/** A saved new-contract input must never be interpreted by a downgraded Worker; first-time old-contract launches remain supported. */
export function instructionProtocolIssue(run,worker) {
  return run?.minimalInstructions===1&&worker?.capabilities?.minimalInstructions!==1?tr('minimal.workerProtocolMismatch'):null;
}

/** Only managed role turns can use role-bound configuration; ordinary API tasks keep their original launch contract. */
export function supportsMinimalInstructions(run,worker) {
  return Boolean(run?.roleId&&run.roleSnapshot?.id===run.roleId&&run.roleSessionId&&!run.switchOperationId&&worker?.capabilities?.minimalInstructions===1);
}

/** How long after receiving a launch a Worker may still use the configuration shipped with it. */
export const SHIPPED_CONFIGURATION_MS=5000;
/** A larger snapshot is not shipped (the Worker asks for it as before), keeping launch frames well under the socket limit. */
export const SHIPPED_CONFIGURATION_BYTES=64*1024;

/**
 * Home's side: the configuration to ship with a launch it is about to send, frozen now. Only a first send of a minimal
 * turn to a Worker that can use it; a snapshot that cannot be frozen or is too large stays home, and the Worker asks.
 */
export function launchConfiguration(db,{command,run,worker,report=()=>{}}) {
  if(command?.type!=='launch'||command.firstSentAt||run?.minimalInstructions!==1||worker?.capabilities?.launchConfiguration!==1)return null;
  let snapshot;
  try{snapshot=freezeExecutionConfiguration(db,run.id);}catch(error){report(error);return null;}
  return Buffer.byteLength(JSON.stringify(snapshot))<=SHIPPED_CONFIGURATION_BYTES?snapshot:null;
}

/**
 * The configuration Home froze when it first sent this launch, if the Worker may use it instead of asking again: only for
 * this run, on the first send, and when nothing deferred the start (compaction, CLI recovery) and it began promptly.
 * Otherwise the Worker asks Home, which replaces a still unused snapshot with the latest.
 */
export function shippedConfiguration(shipped,{runId,sendAttempts,deferred,elapsedMs}) {
  return shipped&&typeof shipped==='object'&&shipped.runId===runId&&sendAttempts===1&&!deferred&&elapsedMs<SHIPPED_CONFIGURATION_MS?shipped:null;
}

/**
 * Freeze instructions when Home first sends the turn (shipped with it) or at Worker admission; queued audit snapshots and
 * native bindings stay untouched. `refresh` replaces a snapshot no Worker has used yet with the latest.
 */
export function freezeExecutionConfiguration(db,runId,{refresh=false}={}) {
  return db.transaction(()=>{
    const run=db.get('runs',runId),role=run?.roleId?db.get('roles',run.roleId):null;
    if(!run||!['queued','starting','running'].includes(run.status)||run.stopRequested||run.switchOperationId||run.minimalInstructions!==1)
      throw new Error('Execution configuration is not available for this active turn.');
    if(!role||role.projectId!==run.projectId||role.nodeId!==run.nodeId||role.runtime!==run.roleSnapshot?.runtime||!role.enabled||role.archivedAt)
      throw new Error('Execution role binding or authorization changed before start.');
    if(run.executionConfiguration&&!(refresh&&run.configurationState==='prepared'))return run.executionConfiguration;
    const settings=normalizePlatformSettings(db.get('settings','main'));
    // The fixed supervisor's internal role text is maintained setup guidance, not its user-editable prompt.
    // The assistant has duties of its own and works across projects, so the rules for a project's team do not go with it.
    const assistant=run.roleSnapshot?.platformAssistant===true,platformPrompt=assistant?'':settings.platformPrompt;
    const roleInstructions=assistant?assistantInstructions():run.roleSnapshot?.systemSupervisor?'':role.instructions??'';
    // The project notes every role of the project gets, frozen with the rest for this turn.
    const projectNotes=projectNotesText(conversationNotes(db,run.projectId,conversationIdOf(run)).description);
    const plugins=pluginLines(db);
    const snapshot={runId,roleId:run.roleId,roleRevision:role.revision||1,roleInstructions,projectNotes,...(plugins?{plugins}:{}),
      platformPrompt,supervisorPrompt:run.roleSnapshot?.systemSupervisor&&!assistant?settings.supervisorPrompt:'',
      platformSavedAt:settings.promptsUpdatedAt||null,versions:{role:version(roleInstructions),platform:version(platformPrompt),project:version(projectNotes),supervisor:version(run.roleSnapshot?.systemSupervisor?settings.supervisorPrompt:'')},
      dependencyEvents:dependencySnapshot(db,run.requestId),frozenAt:new Date().toISOString()};
    db.put('runs',{...run,executionConfiguration:snapshot,configurationState:'prepared'});
    return snapshot;
  });
}
