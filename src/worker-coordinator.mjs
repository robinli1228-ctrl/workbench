import { tr } from './i18n.mjs';
/** One monotonic deadline for launch I/O. A retained turn's prior compaction has its own limit. */
export function launchPreparation(report, {timeoutMs = 60_000} = {}) {
  const controller = new AbortController();
  const {signal} = controller;
  let deadline, sequence = 0;
  async function wait(stage, operation, path, bounded) {
    signal.throwIfAborted();
    const start = performance.now();
    const id = ++sequence, submittedAt = new Date().toISOString();
    const detail = () => `#${id} ${stage}${path ? ' ' + JSON.stringify(path) : ''} (${submittedAt}, ${Math.round(performance.now() - start)} ms)`;
    const expire = () => {
      const error = new Error(tr('worker.preparationTimeout', {ms:timeoutMs, request:detail()}));
      error.code = 'LAUNCH_PREPARATION_TIMEOUT';
      controller.abort(error);
      report(error.message);
    };
    if (bounded) deadline ??= start + timeoutMs;
    if (bounded && start >= deadline) { expire(); signal.throwIfAborted(); }
    const limit = bounded ? setTimeout(expire, Math.max(1, deadline - start)) : null;
    const slow = setTimeout(() => report(tr('worker.preparationSlow', {request:detail()})), 5000);
    let cancel;
    const stopped = new Promise((_,reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, {once:true});
    });
    try {
      const finishTrace=traceFileWait(String(id),stage,path);
      const pending = Promise.resolve().then(operation).finally(() => {
        finishTrace();
        if (signal.aborted) report(tr('worker.preparationSettled', {request:detail()}));
      });
      return await Promise.race([pending, stopped]);
    } finally {
      clearTimeout(limit); clearTimeout(slow);
      signal.removeEventListener('abort', cancel);
    }
  }
  return {
    preparing:true, signal,
    get stopRequested() { return signal.aborted && signal.reason?.code !== 'LAUNCH_PREPARATION_TIMEOUT'; },
    stop() { controller.abort(); },
    waitForCompaction: operation => wait('previous compaction', operation, null, false),
    read: (stage,operation,path) => wait(stage, operation, path, true),
  };
}

/**
 * Coalesce only the raw, in-flight directory syscall. Every caller still evaluates its own grant and folder identity.
 * After a timeout, fail that path promptly until the original syscall settles; retries must not consume more FS threads.
 */
export function launchDirectoryReads() {
  const pending = new Map();
  return (runId, preparation) => (stage, operation, path) => preparation.read(stage, async () => {
    const key = JSON.stringify([stage,path]);
    let entry = pending.get(key);
    if (entry?.timedOut) throw new Error(tr('worker.preparationPending', {stage,path:JSON.stringify(path),runId:entry.runId}));
    if (!entry) {
      entry = {runId, timedOut:false, result:Promise.resolve().then(operation).finally(() => pending.delete(key))};
      pending.set(key,entry);
    }
    const mark = () => { entry.timedOut = true; };
    preparation.signal.addEventListener('abort',mark,{once:true});
    try { return await entry.result; }
    finally { preparation.signal.removeEventListener('abort',mark); }
  },path);
}

const fileWaits=new Map();
export function pendingFileWaits(){return [...fileWaits.values()].sort((a,b)=>a.start-b.start).slice(0,5).map(({action,path,start})=>({action,path:path?.slice(0,200),waitMs:Math.round(performance.now()-start)}));}

/** Pair a slow filesystem request with its actual completion, even if its HTTP caller has already left. */
export function traceFileWait(id, action, path, report = line => console.warn(line)) {
  const start = performance.now();
  const fields = {id, action, path:typeof path==='string' ? path.slice(0,1024) : undefined, submittedAt:new Date().toISOString()};
  const key=Symbol();fileWaits.set(key,{action,path:fields.path,start});
  let warned = false;
  function log(state) {
    report('Worker file request: ' + JSON.stringify({...fields, state, elapsedMs:Math.round(performance.now()-start)}));
  }
  const timer = setTimeout(() => { warned=true; log('pending'); },5000);
  timer.unref();
  return () => { fileWaits.delete(key);clearTimeout(timer); if (warned) log('settled'); };
}

/** Deterministic gate of the node supervisor; communication may be forwarded, but the role binding and the designated commit cannot be changed. */
export function validateLaunch({ request, roleSnapshot, delivery, currentPlanVersion }) {
  if (!request || request.projectId !== roleSnapshot?.projectId || request.targetRoleId !== roleSnapshot.id) throw new Error(tr('workerCoordinator.callDoesNotMatchRole'));
  if (['cancelled', 'succeeded', 'failed'].includes(request.status)) throw new Error(tr('workerCoordinator.callHasAlreadyEnded'));
  if (request.planVersion && request.planVersion !== currentPlanVersion) throw new Error(tr('workerCoordinator.planVersionHasChanged'));
  for (const key of ['nodeId', 'runtime', 'model', 'revision']) {
    if (((request.executionBinding?.role||request.targetSnapshot)?.[key] ?? (key === 'revision' ? 1 : null)) !== (roleSnapshot[key] ?? (key === 'revision' ? 1 : null))) throw new Error(tr('workerCoordinator.roleExecutionConfigurationDiffersFrom'));
  }
  if (request.kind === 'handoff' && (delivery?.status !== 'ready' || delivery.projectId !== request.projectId)) throw new Error(tr('workerCoordinator.deliveryNotReadyYet'));
  return true;
}

/** A completed Runtime turn does not mean the managed process has exited; slots and final states are published together after exit. */
export function afterProcessExit(proc, complete) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve().then(complete);
  return new Promise(resolve => proc.once('exit', resolve)).then(complete);
}

/** Commit the command result together with the send queue, so a crash cannot leave the result known but unreportable. */
export function recordDeliveryResult(db, commandId, result) {
  return db.transaction(() => {
    const command = db.get('commands', commandId), run = db.get('runs', command.runId);
    if (command.result) return null;
    const seq = (run.seq || 0) + 1;
    const event = { id: `${commandId}:result`, runId: run.id, seq, type: 'delivery', payload: result, createdAt: new Date().toISOString() };
    db.put('commands', { ...command, result });
    db.put('runs', { ...run, seq });
    db.put('outbox', event);
    return event;
  });
}

export function recoverDeliveryCommands(db) {
  for (const command of db.list('commands').filter(c => c.type === 'delivery_publish' && !c.result)) {
    recordDeliveryResult(db, command.id, { deliveryId: command.deliveryId, status: 'blocked', error: tr('workerCoordinator.workerRestartedDeliveryResultUnconfirmed') });
  }
}

/**
 * A run starts in this folder. One admitted beside others (concurrentWrites) does not take the folder from the turns still
 * going there: they are stamped too, so a turn paused for the user can still deliver, and its answer names who came
 * (workedBeside) because it started without the rules for working at the same time.
 */
export function claimWorkspace(db,folder,run) {
  db.put('workspaceOwners',{id:folder,runId:run.id});
  if(run.concurrentWrites!==true)return;
  for(const other of db.activeRuns())if(other.id!==run.id&&other.workspace===folder&&(other.concurrentWrites!==true||other.workedBeside))
    db.put('runs',{...other,concurrentWrites:true,workedBeside:[...new Set([...(other.workedBeside||[]),run.name].filter(Boolean))]});
}

/** Another run took over the delivery source's directory; runs of a concurrent-writes project share it by design, so that proves nothing. */
export const workspaceTakenByLaterRun=(owner,source,runId)=>Boolean(owner&&owner.runId!==runId&&source?.concurrentWrites!==true);

/** A continuation keeps the code state of a finished run; it cannot take over another role's directory or one already occupied by a later run. */
export function continuationSource(db, run, retained=()=>false) {
  const source = db.get('runs', run.continuationRunId);
  if (!source || source.projectId !== run.projectId || source.roleId !== run.roleId || source.status !== 'succeeded' || !source.workspace) throw new Error(tr('workerCoordinator.continuationSourceNotFinishedDoes'));
  const owner = db.get('workspaceOwners', source.workspace);
  if (!source.projectScope && owner && owner.runId !== source.id) throw new Error(tr('workerCoordinator.continuationWorkspaceHasBeenTaken'));
  // With the project's concurrent-writes switch on, other roles legitimately work in the shared project directory.
  if (!run.concurrentWrites && db.activeRuns().some(r=>r.id !== run.id && r.workspace === source.workspace)) throw new Error(tr('workerCoordinator.continuationWorkspaceStillHasUnfinished'));
  if (source.pid && !retained(source.pid)) {
    try { process.kill(source.pid, 0); throw new Error(tr('workerCoordinator.sourceProcessStillRunningCannot')); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  return source;
}
