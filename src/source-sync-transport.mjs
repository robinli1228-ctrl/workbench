import {cooperativeSlice} from './home-performance.mjs';
import {tr} from './i18n.mjs';
import {metadataReadLookup} from './source-sync-batching.mjs';
import {initializationPage} from './source-sync-audit.mjs';
import {SourceSyncInitialization} from './source-sync-initialization.mjs';
import {Readable} from 'node:stream';
import {validateMetadataCapture,contentEqual} from './source-sync-metadata.mjs';
import {metadataBlobRoot,confirmMetadataRead} from './source-sync-metadata-files.mjs';
import {timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import {SourceSync} from './source-sync.mjs';
import {SourceSyncStorage} from './source-sync-storage.mjs';
import {SourceSyncWorker} from './source-sync-worker.mjs';
import {SourceSyncConflicts,deviceSides} from './source-sync-conflicts.mjs';
import {SourceSyncAgent} from './source-sync-agent.mjs';
import {runtimeIssue} from './runtime-probe.mjs';
import {validateSourceCapture,syncError,syncLimitError,contentHash,entryEqual,manifestDelta,applyManifestDelta,sortedEntries,SOURCE_SYNC_LIMITS} from './source-sync-manifest.mjs';
import {sourceScopeBinding} from './source-sync-scopes.mjs';
import {SourceSyncWatch} from './source-sync-watch.mjs';
import {folderAccessFor} from './folder-access.mjs';
import {saveSourceBlob,readSourceBlob} from './source-sync-files.mjs';
import {compactSyncCommand} from './data-retention.mjs';
import {ChangeLists,scopeRequest,CHANGE_LIST_LIMIT} from './source-sync-changes.mjs';

const CHANGE_BATCH_DONE=new Set(['completed','partial_conflict','blocked','cancelled','preview_ready','evidence_ready']);
const RESEND_MS=5000;
const ACTIVE_CAPTURE_MS=60000;

const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const matches=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function body(req,limit=64*1024*1024){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw syncError('request_too_large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}
const entries=bundle=>[...Object.values(bundle.base.entries),...Object.values(bundle.manifest.entries)].filter(Boolean);
// Cancelling or blocked batches never distribute capture content, so their late captures need no file bytes at Home.
const retiring=batch=>['cancelling','blocked','cancelled'].includes(batch?.status);
const retryDelay=attempt=>[5000,15000,30000,60000,300000][Math.min(Math.max(attempt-1,0),4)];
/**
 * Watch batches: a project's change notices become one batch once they have been quiet for WATCH_QUIET_MS (at most
 * WATCH_MAX_WAIT_MS after the first), and the batch captures only the directories that changed. Every WATCH_SWEEP_MS, after
 * a device reconnects and after Home starts, the next batch covers all of the project's directories once as a safety net.
 */
export const WATCH_QUIET_MS=30000,WATCH_MAX_WAIT_MS=120000,WATCH_SWEEP_MS=4*3600000;
// DOMException numeric codes describe transport failures, not permanent sync-policy failures.
const transportFailure=error=>!error.code||typeof error.code!=='string'||['transfer_failed','ECONNRESET','ECONNREFUSED','ETIMEDOUT'].includes(error.code)||['AbortError','TimeoutError'].includes(error.name);

/**
 * A capture upload: only what changed against the command's baseline when Home said it rebuilds deltas (a directory
 * scope, not the metadata mode, entries in path order), else the whole manifest as before. The entries key keeps its place
 * as null. A delta that is not clearly smaller (a first capture is all additions) is not worth it.
 */
function captureBody(command,result,delta){
  const entries=result.manifest?.entries,paths=entries?Object.keys(entries):[];
  const ordered=paths.every((path,i)=>i===0||paths[i-1]<path)||JSON.stringify(paths)===JSON.stringify(Object.keys(sortedEntries(entries)));
  const changes=delta&&ordered&&command.scopeKind==='directory'&&command.detection!=='metadata'&&command.baselineEntries?manifestDelta(command.baselineEntries,entries):null;
  if(!changes||JSON.stringify(changes).length*2>JSON.stringify(entries).length)return {base:result.base,manifest:result.manifest};
  const manifest={...result.manifest};manifest.entries=null;
  return {base:result.base,manifest,delta:changes};
}

/** Every replay path uses the same compact reference; durable result bytes and their hash remain unchanged. */
function receiptEnvelope(commandId,result){
  const inlineCancellation=result.status==='cancelled'&&result.files?.length===0;
  const reference=result.base?{status:'completed',captureId:commandId}:Array.isArray(result.files)&&!inlineCancellation?{status:result.status,receiptId:commandId}:result;
  return {type:'source_sync_receipt',commandId,result:reference,receiptHash:contentHash(JSON.stringify(result))};
}

/** The existing Home listener transports content; scoped transfer credentials never enter model input. */
export class SourceSyncHome {
  recentSends=new Map();
  acceptedCaptures=new Map();
  captureChecks=new Map();
  constructor({db,data,online,socket,change,rooms,query,now=Date.now,watchUpload=null,diagnostics=null}){Object.assign(this,{db,online,socket,change,watchUpload,diagnostics});this.clock=now;this.watchSockets=new Map();this.sync=new SourceSync({db,online,change,now});
    // A failed cleanup is logged and retried at the next start; it must not keep Home from starting.
    try{this.sync.dropExcludedEntries();}catch(error){console.error(tr('sourceSync.cleanupFailed'),error.message);}
    this.storage=new SourceSyncStorage({db,root:join(data,'source-sync')});this.ticking=false;this.baselines=new SourceSyncInitialization(this);
    this.conflicts=new SourceSyncConflicts({db,rooms,sync:this.sync,reachability:role=>online(role.nodeId)&&db.get('workers',role.nodeId)?.capabilities?.sourceSyncTools===1&&!runtimeIssue(db.get('workers',role.nodeId),role.runtime,role.model)});
    this.agent=new SourceSyncAgent({db,sync:this.sync,conflicts:this.conflicts,storage:this.storage,query});
    this.query=query;this.sentLists=new Map();
    // Repository bindings may change in several transactions. Check the committed layout at the
    // next tick, not on each individual put, and never walk all project bindings on an idle tick.
    this.checkBindings=true;
    this.deferredBindings=false;
    db.addRecordListener?.(kind=>{
      if(['repositoryWorkspaces','workspaces','sourceSyncConfigs'].includes(kind)
        ||this.deferredBindings&&['sourceSyncConflicts','sourceSyncInitializations','sourceSyncBatches','sourceSyncCommands'].includes(kind))this.checkBindings=true;
    });
  }
  /** Files waiting to be synchronized, for the open panel only: each online device lists what it changed since it last
   *  synchronized, and a running batch lists what it is writing where. Nothing is stored; Home only remembers in memory
   *  which synchronized list it last sent each Worker, so later refreshes send a small change instead of the whole list. */
  /**
   * Ticked conflicts on the sync panel: each item names the device to keep, or asks for the newer copy. The newer copy is the
   * one each device's file system says was modified last, read now; a deleted side, an unreachable device or equal times
   * cannot say which is newer, so that file is reported and left alone.
   */
  async chooseVersions(projectId,items){
    if(!Array.isArray(items)||!items.length||items.length>200)throw syncError('invalid_scope');
    const generation=this.sync.config(projectId).generation,unknown=[],chosen=[];
    for(const item of items){
      if(item?.newer!==true){chosen.push(item);continue;}
      const repositoryId=String(item.repositoryId||''),path=String(item.path||'');
      const c=this.db.listProject('sourceSyncConflicts',projectId).find(x=>x.repositoryId===repositoryId&&x.path===path&&x.syncGeneration===generation&&!['resolved','cancelled'].includes(x.status));
      if(!c){chosen.push({repositoryId,path,sourceNodeId:''});continue;}
      // The device's own copy decides (a deleted or unknown one cannot be dated), never an isolated run output.
      const all=deviceSides(c),sides=all.filter(s=>!s.unknown&&s.entry&&s.root);
      const times=sides.length===all.length?await Promise.all(sides.map(s=>this.query({nodeId:s.nodeId,projectId},'media_stat',{root:s.root,file:path},10000).then(info=>({nodeId:s.nodeId,at:Number(info?.mtimeMs)}),()=>({nodeId:s.nodeId,at:NaN})))):[];
      const known=times.filter(x=>Number.isFinite(x.at)).sort((a,b)=>b.at-a.at);
      if(known.length<2||known.length!==times.length||known[0].at===known[1].at){unknown.push({repositoryId,path,status:'newer_unknown'});continue;}
      chosen.push({repositoryId,path,sourceNodeId:known[0].nodeId});
    }
    return [...(chosen.length?this.conflicts.choose(projectId,chosen):[]),...unknown];
  }
  async changes(projectId){
    const config=this.sync.config(projectId),result={generation:config.generation,mode:config?.mode||null,detection:config?.detection||null,devices:[],applying:[],applyingTotal:0};
    if(!config?.enabled||config.scopeKind!=='directory')return result;
    const batch=this.sync.records('sourceSyncBatches',projectId).filter(b=>!CHANGE_BATCH_DONE.has(b.status)).at(-1);
    if(batch) {
      const origins=new Map(),origin=(repositoryId,path)=>{if(!origins.has(repositoryId))origins.set(repositoryId,this.db.get('sourceSyncManifests',`${projectId}:${repositoryId}`)?.origins||{});return origins.get(repositoryId)[path]?.nodeId||batch.sourceNodeId||null;};
      for(const c of this.db.listSourceSyncCommands({projectId,batchId:batch.id,action:'apply'}))for(const change of c.changes||[]) {
        if(result.applying.length<CHANGE_LIST_LIMIT)result.applying.push({repositoryId:c.repositoryId,path:change.path,change:change.move?'moved':!change.after||change.after.exists===false?'deleted':change.before&&change.before.exists!==false?'modified':'added',
          size:change.after?.size??null,previousSize:change.before?.size??null,from:origin(c.repositoryId,change.path),to:c.nodeId,done:Boolean(c.result)});
        result.applyingTotal++;
      }
      result.batchId=batch.id;
    }
    // Only continuous sync keeps an observation of each device's files to compare with; simple mode keeps no hashes to compare.
    if(config.mode!=='continuous'||config.detection==='metadata')return result;
    result.devices=await Promise.all((config.nodeIds||[]).map(async nodeId=>{
      if(!this.online(nodeId))return {nodeId,status:'offline'};
      if(this.db.get('workers',nodeId)?.capabilities?.sourceSyncChanges!==1)return {nodeId,status:'worker_unsupported'};
      const scopes=[];
      try {
        // One query per scope keeps each message small; a Worker that lost its copy is asked once more without it.
        for(const binding of (config.bindings||[]).filter(b=>b.nodeId===nodeId)) {
          const scope={repositoryId:binding.repositoryId,generation:config.generation},key=`${nodeId}:${projectId}:${scope.repositoryId}:${scope.generation}`;
          const entries=this.db.get('sourceSyncDevices',`${projectId}:${scope.repositoryId}:${nodeId}`)?.entries;
          const served=this.db.get('sourceSyncBaselinesServed',`${projectId}:${scope.repositoryId}:${nodeId}`);
          const heldEntries=served?.commandId?this.db.get('sourceSyncCommands',served.commandId)?.baselineEntries:null;
          const held=heldEntries?{hash:served.hash,entries:heldEntries}:null;
          let reply=null;
          for(const options of [{sent:this.sentLists.get(key),held},{held:null}]) {
            const built=scopeRequest(scope,entries,options);
            if(!built.request){this.sentLists.delete(key);reply={repositoryId:scope.repositoryId,status:'too_large'};break;}
            reply=(await this.query({nodeId,projectId},'source_sync_changes',{projectId,scopes:[built.request]},20000))[0]||{repositoryId:scope.repositoryId,status:'need_list'};
            if(reply.status!=='need_list'){this.sentLists.set(key,built.list);break;}
            this.sentLists.delete(key);
          }
          scopes.push(reply);
        }
        return {nodeId,status:'ok',scopes};
      } catch(error){return {nodeId,status:'error',error:error.message,scopes};}
    }));
    return result;
  }
  busy(projectId,nodeId){return this.db.listSourceSyncCommands({projectId,nodeId,action:'apply',pending:true}).length>0;}
  /** New Workers arbitrate launches against their local write lease; a queued sync is not a write lock. */
  blocksDispatch(projectId,nodeId,type){
    if(!['launch','delivery_publish'].includes(type))return false;
    if(type==='launch'&&this.db.get('workers',nodeId)?.capabilities?.syncLaunchDeferral===1)return false;
    // Older Workers fail a launch on a lease collision, and Git publish has no launch-deferral protocol.
    return this.busy(projectId,nodeId);
  }
  /** The persisted send time survives restarts. Keep only the retry window in memory to skip reading large plans. */
  markSent(command){
    const sent=Date.now();
    this.db.put('sourceSyncCommands',{...command,lastSentAt:new Date(sent).toISOString()});
    this.recentSends.set(command.id,sent);
  }
  async tick(){if(this.ticking)return;this.ticking=true;
    const start=performance.now(),checkpoint=cooperativeSlice();
    const phase=async(name,fn)=>{if(this.diagnostics)await this.diagnostics.measureAsync(`source_sync.${name}`,fn);else await fn();const wait=checkpoint();if(wait)await wait;};
    try{
    await phase('audit',()=>this.sync.audit.cleanup());
    await phase('batches',()=>this.cleanupMetadataBatches());
    await phase('baselines',()=>this.baselines.tick());
    await phase('conflict_cleanup',()=>this.cleanupMetadataConflicts());
    await phase('watch',()=>this.watchTick());
    await phase('conflicts',()=>this.conflicts.tick());
    let ids;await phase('schedule',()=>{ids=this.sync.scheduleIds();});
    const now=Date.now();
    for(const [id,sent] of this.recentSends)if(now-sent>=RESEND_MS)this.recentSends.delete(id);
    // Defer only acknowledged background captures on this connection. Reconnect, cancellation and failure release the delay.
    const pending=new Set(ids);
    for(const [id,ack] of this.acceptedCaptures){
      if(!pending.has(id)||now-ack.at>=ACTIVE_CAPTURE_MS||this.socket(ack.nodeId)!==ack.socket||
        this.db.get('sourceSyncBatches',ack.batchId)?.status!=='capturing')this.acceptedCaptures.delete(id);
    }
    await phase('dispatch',async()=>{for(const id of ids){
      const wait=checkpoint();if(wait)await wait;
      if(this.recentSends.has(id)||this.acceptedCaptures.has(id))continue;
      const c=this.sync.dispatchCandidate(id);if(!c)continue;
      const socket=this.socket(c.nodeId);if(!socket?.workerReady||socket.readyState!==1||['stalled','restart_pending'].includes(socket.fsHealth?.state))continue;
      if(c.lastSentAt&&Date.now()-Date.parse(c.lastSentAt)<RESEND_MS){this.recentSends.set(id,Date.parse(c.lastSentAt));continue;}
      // Cleanup uses frozen batch credentials and private paths, even after reconfiguration/cancellation.
      if(c.detection==='metadata'&&c.action==='cleanup'){
        this.markSent(c);
        socket.send(JSON.stringify({type:'source_sync_command',commandId:c.id,batchId:c.batchId,projectId:c.projectId,secret:c.secret}));continue;
      }
      if(c.boundedTransfers&&this.db.get('workers',c.nodeId)?.capabilities?.sourceSyncBatching!==1){this.sync.acceptReceipt(c.nodeId,{commandId:c.id,result:{status:'blocked',reason:'worker_unsupported'}});continue;}
      const binding=sourceScopeBinding(this.db,c.projectId,c.repositoryId,c.nodeId);
      if(c.scopeKind==='directory'){
        const batch=this.db.get('sourceSyncBatches',c.batchId);
        try{const current=this.sync.bindings(c.projectId,batch.repositoryIds,batch.nodeIds,batch).find(b=>b.repositoryId===c.repositoryId&&b.nodeId===c.nodeId);
          if(!current||current.root!==c.root||JSON.stringify(current.scopePolicy)!==JSON.stringify(c.scopePolicy))throw syncError('binding_changed');
        }catch(e){this.sync.acceptReceipt(c.nodeId,{commandId:c.id,result:{status:'blocked',reason:e.code||'binding_changed'}});continue;}
      }
      const source=c.sourceRunId?this.db.get('runs',c.sourceRunId):null,expectedRoot=source?.repositories?.find(r=>r.id===c.repositoryId)?.localRoot;
      const origin=this.db.get('sourceSyncBatches',c.batchId)?.actor?.runId;
      if(origin&&['failed','interrupted'].includes(this.db.get('runs',origin)?.status)){this.sync.acceptReceipt(c.nodeId,{commandId:c.id,result:{status:'blocked',reason:'source_run_failed'}});continue;}
      if(!this.db.get('projects',c.projectId)||(c.sourceRunId?(source?.projectId!==c.projectId||source.nodeId!==c.nodeId||expectedRoot!==c.root):binding?.localRoot!==c.root)){this.sync.acceptReceipt(c.nodeId,{commandId:c.id,result:{status:'blocked',reason:'binding_changed'}});continue;}
      this.markSent(c);
      if(['cancelling','blocked'].includes(this.db.get('sourceSyncBatches',c.batchId)?.status)){socket.send(JSON.stringify({type:'source_sync_cancel',commandId:c.id}));continue;}
      socket.send(JSON.stringify({type:'source_sync_command',commandId:c.id,batchId:c.batchId,projectId:c.projectId,folderAccess:folderAccessFor(this.db,c.nodeId,`project:${c.projectId}`),secret:c.secret}));
    }});
  }finally{this.ticking=false;this.diagnostics?.record('source_sync.tick',performance.now()-start);}}
  async cleanupMetadataConflicts(){
    const rows=this.db.db.prepare("SELECT data FROM records INDEXED BY records_metadata_conflict_gc WHERE kind='sourceSyncConflicts' AND json_extract(data,'$.detection')='metadata' AND json_extract(data,'$.status')='resolved' AND json_extract(data,'$.copiesReleasedAt') IS NULL AND id>? ORDER BY id LIMIT 16").all(this.conflictCleanupCursor||'').map(r=>JSON.parse(r.data));
    this.conflictCleanupCursor=rows.at(-1)?.id||'';
    for(const c of rows){
      // Inspect at most one page per tick; retained references are expensive to scan, so retry hourly.
      if(Date.parse(c.copiesNextCheckAt)>Date.now()||!c.resolutionBatchId||!this.db.get('sourceSyncBatches',c.resolutionBatchId)?.metadataCleanedAt)continue;
      const checked=Date.now();this.db.put('sourceSyncConflicts',{...c,copiesCheckedAt:new Date(checked).toISOString(),copiesNextCheckAt:new Date(checked+3600000).toISOString()});
      this.storage.releaseConflictCopies(c);
    }
  }
  async cleanupMetadataBatches(){
    const batches=this.db.metadataCleanupBatches(this.metadataCleanupCursor||'');
    this.metadataCleanupCursor=batches.at(-1)?.id||'';
    for(const b of batches){
      const commands=this.db.listSourceSyncCommands({projectId:b.projectId,batchId:b.id});
      // Home cannot inspect Worker journals. Wait for definite command results AND every Worker's guarded cleanup ACK.
      if(commands.some(c=>c.action!=='cleanup'&&(!c.result||c.status==='reconciling')))continue;
      const cleanups=b.bindings.map(binding=>{
        const extra={journalCommands:commands.filter(c=>c.action==='apply'&&c.nodeId===binding.nodeId&&c.repositoryId===binding.repositoryId).map(c=>c.id)};
        const previous=this.sync.command(b,binding,'cleanup',extra);
        // Pre-upgrade cleanup may already have a terminal failure. Preserve its receipt and use one stable retirement ID.
        return previous.result&&previous.result.status!=='completed'?this.sync.command(b,binding,'cleanup',{...extra,retirementOf:previous.id}):previous;
      });
      if(cleanups.some(c=>c.result?.status!=='completed'))continue;
      try{await this.storage.scoped(b.id).cleanup(b.projectId);}catch(e){if(e.code==='sync_busy')continue;throw e;}
      const current=this.db.get('sourceSyncBatches',b.id),cleanedAt=new Date().toISOString();
      this.db.put('sourceSyncBatches',{...current,metadataCleanedAt:cleanedAt,...(current.status==='cleaning'?{status:current.conflictIds.length||current.pendingMetadata?.length?'partial_conflict':'completed',updatedAt:cleanedAt}:{})});this.sync.audit.observe(this.db.get('sourceSyncBatches',b.id));
    }
  }
  /** Persist each observation once and coalesce later saves; file notifications never invoke a model. */
  watchTick(){
    // A paused project is left out: its devices stop watching and no batch is made from their notices until it resumes.
    const enabled=this.db.list('sourceSyncConfigs').filter(c=>c.enabled&&!c.paused&&c.scopeKind==='directory');
    if(this.checkBindings){
      this.checkBindings=false;this.deferredBindings=false;
      for(const [i,config] of enabled.entries()){
        try{enabled[i]=this.sync.refreshDirectoryBindings(config);}
        catch(error){
          // Wait for outstanding writes and decisions. Do not let one project's stale roots stall the other projects.
          if(['sync_busy','unresolved_conflicts'].includes(error.code))this.deferredBindings=true;
          else if(!error.code||error.code.startsWith('ERR_'))throw error;
        }
      }
    }
    const configs=enabled.filter(c=>c.mode==='continuous');
    for(const worker of this.db.list('workers').filter(w=>w.capabilities?.sourceSyncDirectory===1)){
      const socket=this.socket(worker.id);if(!socket?.workerReady||socket.readyState!==1||['stalled','restart_pending'].includes(socket.fsHealth?.state))continue;
      // A device that (re)connected may have missed changes: its projects' next watch batch covers every directory.
      if(this.watchSockets.get(worker.id)!==socket){this.watchSockets.set(worker.id,socket);for(const c of configs.filter(c=>c.nodeIds.includes(worker.id)))this.sweepDue(c.projectId);}
      const supported=configs.filter(c=>(c.contentMode!=='source-and-outputs'||worker.capabilities.sourceSyncOutputs===1)&&(c.detection!=='metadata'||worker.capabilities.sourceSyncMetadataMode===1));
      for(const c of configs.filter(c=>!supported.includes(c)))for(const b of c.bindings.filter(b=>b.nodeId===worker.id)){
        const id=`${worker.id}:${c.projectId}:${b.repositoryId}`,old=this.db.get('sourceSyncWatchStates',id);
        if(old?.error!=='worker_unsupported'||old.generation!==c.generation)this.db.put('sourceSyncWatchStates',{id,projectId:c.projectId,repositoryId:b.repositoryId,nodeId:worker.id,generation:c.generation,status:'blocked',error:'worker_unsupported'});
      }
      const scopes=supported.flatMap(c=>c.bindings.filter(b=>b.nodeId===worker.id&&sourceScopeBinding(this.db,c.projectId,b.repositoryId,b.nodeId)?.localRoot===b.root).map(b=>({...b,projectId:c.projectId,generation:c.generation,...(this.sync.supportsBatching(c.nodeIds)?{boundedTransfers:true}:{}),folderAccess:folderAccessFor(this.db,worker.id,`project:${c.projectId}`)})));
      const version=contentHash(JSON.stringify(scopes));
      if(socket.sourceWatchAck!==version&&(!socket.sourceWatchSent||Date.now()-socket.sourceWatchSent>5000)){socket.sourceWatchSent=Date.now();socket.send(JSON.stringify({type:'source_sync_watch_config',version,scopes}));}
    }
    for(const config of configs){
      const notices=this.db.listProject('sourceSyncWatchNotices',config.projectId).filter(n=>n.generation===config.generation&&!n.handled);
      for(const n of notices.filter(n=>n.batchId)){
        const batch=this.db.get('sourceSyncBatches',n.batchId);
        if(['completed','partial_conflict'].includes(batch?.status))this.db.put('sourceSyncWatchNotices',{...n,handled:true});
        else if(['blocked','cancelled'].includes(batch?.status)){
          // A newly supported protocol can retry one old size refusal without editing its historical batch.
          if(!batch.boundedTransfers&&this.sync.supportsBatching(config.nodeIds)&&['manifest_too_large','batch_too_large'].includes(batch.reason)){this.db.put('sourceSyncWatchNotices',{...n,batchId:null,error:null});continue;}
          const retryable=typeof batch.reason==='number'||['transfer_failed','waiting_device','paused','sync_paused'].includes(batch.reason);
          if(!retryable||(n.attempts||0)>=5){if(n.error!==(batch.reason||'retry_limit'))this.db.put('sourceSyncWatchNotices',{...n,error:batch.reason||'retry_limit'});continue;}
          if(this.clock()-Date.parse(n.queuedAt)>retryDelay(n.attempts||1))this.db.put('sourceSyncWatchNotices',{...n,batchId:null});
        }
      }
      if(this.db.listSourceSyncBatches({projectId:config.projectId}).length)continue;
      const pending=this.db.listProject('sourceSyncWatchNotices',config.projectId).filter(n=>n.generation===config.generation&&!n.handled&&!n.batchId);if(!pending.length)continue;
      const now=this.clock(),at=n=>Date.parse(n.receivedAt||n.observedAt)||0;
      // A retried notice (its batch failed) is not held back again.
      if(!pending.some(n=>n.attempts)&&now-Math.max(...pending.map(at))<WATCH_QUIET_MS&&now-Math.min(...pending.map(n=>Date.parse(n.firstAt||'')||at(n)))<WATCH_MAX_WAIT_MS)continue;
      // A full sweep whose batch did not finish is owed again.
      const sweep=this.db.get('sourceSyncWatchSweeps',config.projectId),sweptBatch=sweep?.batchId?this.db.get('sourceSyncBatches',sweep.batchId):null;
      const full=!sweep||sweep.due||sweep.generation!==config.generation||now-Date.parse(sweep.at||0)>=WATCH_SWEEP_MS||['blocked','cancelled'].includes(sweptBatch?.status);
      // Directories whose earlier batch stopped for good (an error is shown) ride along, as they did when every batch was full.
      const stuck=this.db.listProject('sourceSyncWatchNotices',config.projectId).filter(n=>n.generation===config.generation&&!n.handled&&n.error);
      const changed=[...new Set([...pending,...stuck].map(n=>n.repositoryId))].filter(id=>config.repositoryIds.includes(id));
      const sourceNodeId=config.nodeIds.includes(pending[0].nodeId)?pending[0].nodeId:config.nodeIds[0];
      try{const batch=this.sync.request(config.projectId,{requestId:contentHash(JSON.stringify([pending.map(n=>[n.noticeId,n.attempts||0]),full?'all':changed])),sourceNodeId,targetNodeIds:config.nodeIds.filter(id=>id!==sourceNodeId),...(full||!changed.length?{}:{repositoryIds:changed})} ,{kind:'watcher'});
        if(full)this.db.put('sourceSyncWatchSweeps',{id:config.projectId,projectId:config.projectId,generation:config.generation,at:new Date(now).toISOString(),due:false,batchId:batch.id});
        for(const n of pending)this.db.put('sourceSyncWatchNotices',{...n,batchId:batch.id,queuedAt:new Date(now).toISOString(),attempts:(n.attempts||0)+1});
      }catch(e){for(const n of pending)this.db.put('sourceSyncWatchNotices',{...n,error:e.code||'queue_failed'});}
    }
  }
  /** The project's next watch batch captures every directory once (device reconnect, Home start). */
  sweepDue(projectId){const sweep=this.db.get('sourceSyncWatchSweeps',projectId);
    // A flapping link does not turn every batch into a full one: one sweep per ten minutes is enough.
    if(sweep&&(sweep.due||this.clock()-Date.parse(sweep.at||0)<600000))return;
    this.db.put('sourceSyncWatchSweeps',{...(sweep||{id:projectId,projectId}),due:true});}
  watchMessage(nodeId,message){
    if(message.type==='source_sync_watch_ack'){const socket=this.socket(nodeId);if(socket)socket.sourceWatchAck=message.version;return;}
    const config=this.sync.config(message.projectId);
    if(!config.enabled||config.paused||config.scopeKind!=='directory'||config.mode!=='continuous'||config.generation!==message.generation||!config.nodeIds.includes(nodeId)||!config.repositoryIds.includes(message.repositoryId)){
      if(message.type==='source_sync_dirty')this.socket(nodeId)?.send(JSON.stringify({type:'source_sync_dirty_ack',noticeId:message.noticeId,disposition:'obsolete'}));return;
    }
    const id=`${nodeId}:${message.projectId}:${message.repositoryId}`;
    if(message.type==='source_sync_watch_status'){this.db.put('sourceSyncWatchStates',{id,projectId:message.projectId,nodeId,repositoryId:message.repositoryId,generation:message.generation,status:message.status,error:message.error,limit:message.limit,checkedAt:message.checkedAt,digest:message.digest});return;}
    if(!/^[a-f0-9-]{36}$/.test(message.noticeId||'')||!/^[a-f0-9]{64}$/.test(message.digest||''))throw syncError('invalid_notice');
    const prior=this.db.get('sourceSyncWatchNotices',id);
    // Home's clock times the quiet period; firstAt is kept while the directory's change still waits for its batch.
    const receivedAt=new Date(this.clock()).toISOString(),waiting=prior&&!prior.handled&&!prior.batchId&&prior.generation===message.generation;
    if(prior?.noticeId!==message.noticeId)this.db.put('sourceSyncWatchNotices',{id,projectId:message.projectId,nodeId,repositoryId:message.repositoryId,generation:message.generation,noticeId:message.noticeId,digest:message.digest,observedAt:message.observedAt,receivedAt,firstAt:waiting&&prior.firstAt||receivedAt});
    this.socket(nodeId)?.send(JSON.stringify({type:'source_sync_dirty_ack',noticeId:message.noticeId}));
  }
  /**
   * A timed-out Worker may offer the same capture again while Home is still reading thousands of blobs.
   * Share only the in-flight pass for that command and fingerprint. A receipt never relies on an upload check.
   */
  checkCapture(command,bundle,fingerprint,receipt=false){
    const key=`${command.id}:${receipt?'receipt':'offer'}:${fingerprint}`;
    if(this.captureChecks.has(key))return this.captureChecks.get(key);
    const check=async()=>{
      // Repeated paths may share bytes. A receipt must verify every distinct size claim for the same hash.
      const unique=new Map(entries(bundle).map(e=>[receipt?`${e.hash}:${e.size}`:e.hash,e]));
      // Check small files in groups. Read large files individually and preserve the order of missing entries.
      const missing=[],group=[];
      const flush=async()=>{
        const present=await Promise.all(group.map(entry=>this.storage.has(command.projectId,entry)));
        for(let i=0;i<group.length;i++)if(!present[i]){
          if(receipt)throw syncError('blob_missing');
          missing.push(group[i]);
        }
        group.length=0;
      };
      for(const entry of unique.values()){
        const large=entry.size>256*1024;
        if(large&&group.length)await flush();
        group.push(entry);
        if(large||group.length===4)await flush();
      }
      if(group.length)await flush();
      return missing;
    };
    const pending=check().finally(()=>this.captureChecks.delete(key));
    this.captureChecks.set(key,pending);
    return pending;
  }
  async message(nodeId,message){
    if(['source_sync_watch_ack','source_sync_watch_status','source_sync_dirty'].includes(message.type)){this.watchMessage(nodeId,message);return;}
    if(this.db.get('sourceSyncTombstones',message.commandId)?.nodeId===nodeId){this.socket(nodeId)?.send(JSON.stringify({type:'source_sync_receipt_ack',commandId:message.commandId,disposition:'project_deleted'}));return;}
    // Compact proof survives command retention: only the authenticated owner and exact accepted hash may replay its ACK.
    const ackKey=typeof message.receiptHash==='string'&&/^[a-f0-9]{64}$/.test(message.receiptHash)?`${message.commandId}:${message.receiptHash}`:null;
    const previousAck=ackKey&&(this.db.get('sourceSyncReceiptAcks',ackKey)||this.db.get('sourceSyncRetiredReceipts',ackKey));
    if(message.type==='source_sync_receipt'&&previousAck?.nodeId===nodeId){this.socket(nodeId)?.send(JSON.stringify(previousAck.ack));return;}
    const c=this.db.get('sourceSyncCommands',message.commandId);if(!c||c.nodeId!==nodeId)throw syncError('receipt_owner_mismatch');
    const uploaded=c.action!=='capture'?this.db.get('sourceSyncUploadReceipts',c.id):null;
    if(message.type==='source_sync_command_ack'){
      const socket=this.socket(nodeId);
      if(socket&&c.action==='capture'&&!c.result&&this.db.get('sourceSyncBatches',c.batchId)?.actor?.kind==='watcher'){
        this.acceptedCaptures.set(c.id,{socket,nodeId,batchId:c.batchId,at:Date.now()});
      }
      if(!c.ackedAt)this.db.put('sourceSyncCommands',{...c,ackedAt:new Date().toISOString()});
      if(!uploaded||['read','stage'].includes(c.action))return;
    }else if(message.type!=='source_sync_receipt')return;
    this.acceptedCaptures.delete(c.id);
    if(message.result?.receiptId&&message.result.receiptId!==c.id)throw syncError('receipt_owner_mismatch');
    // A timed-out upload response cannot invalidate saved evidence. The ordinary receipt validator still decides completion.
    let result=['read','stage'].includes(c.action)&&!message.result?.receiptId?message.result:uploaded?.result||message.result;
    if(uploaded&&result===uploaded.result&&uploaded.fingerprint!==contentHash(JSON.stringify(result)))throw syncError('receipt_changed');
    // Legacy Workers encoded cancelled captures as apply references despite having no upload.
    if(result?.receiptId&&c.action==='capture'&&result.status==='cancelled')result={status:'cancelled',files:[]};
    if(result?.receiptId)throw syncError('receipt_missing');
    if(result?.captureId){const upload=this.db.get('sourceSyncUploads',c.id),bundle=upload?.bundle;if(!bundle)throw syncError('manifest_missing');
      if(result.captureId!==c.id||c.action!=='capture')throw syncError('receipt_owner_mismatch');
      if(!bundle.manifest.metadataOnly&&!c.result&&!retiring(this.db.get('sourceSyncBatches',c.batchId)))await this.checkCapture(c,bundle,upload.fingerprint,true);
      // Another waiter on the same verification may already have committed this exact receipt.
      const ack=ackKey&&this.db.get('sourceSyncReceiptAcks',ackKey);
      if(ack?.nodeId===nodeId){this.socket(nodeId)?.send(JSON.stringify(ack.ack));return;}
      result={status:'completed',...bundle};
    }
    if(!['completed','partial_conflict','cancelled','blocked'].includes(result?.status)){
      if(!c.result)this.sync.acceptReceipt(nodeId,{commandId:c.id,result});
      return;
    }
    this.sync.validateReceipt(c,result);
    const receiptHash=contentHash(JSON.stringify(result));
    if(message.receiptHash&&message.receiptHash!==receiptHash)throw syncError('receipt_changed');
    const batch=this.db.get('sourceSyncBatches',c.batchId);
    if(c.result&&contentHash(JSON.stringify(c.result))!==receiptHash||batch?.status==='cancelled'&&!(c.detection==='metadata'&&c.action==='cleanup')){
      // Receipt delivery is complete, not the operation. Keep both outcomes and the original terminal status.
      const id=`${c.id}:${receiptHash}`,ack={type:'source_sync_receipt_ack',commandId:c.id,receiptHash,disposition:'recorded_terminal'};
      this.db.transaction(()=>{
        if(!this.db.get('sourceSyncLateReceipts',id))this.db.put('sourceSyncLateReceipts',{id,commandId:c.id,projectId:c.projectId,nodeId,result,receivedAt:new Date().toISOString()});
        this.db.put('sourceSyncReceiptAcks',{id,projectId:c.projectId,nodeId,ack});
      });
      this.socket(nodeId)?.send(JSON.stringify(ack));return;
    }
    if(c.detection==='metadata'&&['read','stage'].includes(c.action)&&result.status==='completed'&&!c.result&&!retiring(batch)){
      const storage=this.storage.scoped(c.batchId);
      for(const f of result.files)if(f.entry&&!(c.action==='read'&&c.paths.find(p=>p.path===f.path)?.compare)&&!await storage.has(c.projectId,f.entry))throw syncError('blob_missing');
      const stages=this.db.listSourceSyncCommands({batchId:c.batchId,action:'stage'}).map(x=>x.id===c.id?{...x,result}:x);
      const reads=this.db.listSourceSyncCommands({batchId:c.batchId,action:'read'}),read=metadataReadLookup(reads);
      if(c.action==='stage'&&stages.every(x=>x.result?.status==='completed'))for(const op of batch.metadataOperations||[]){
        // A recheck of an open conflict is only compared, never staged.
        if(op.source||op.decision==='recheck')continue;
        const sides=batch.nodeIds.map(n=>read(op.repositoryId,n,op.path));
        if(!['resolution','initialize_overwrite'].includes(op.decision)&&contentEqual(sides[0],sides[1]))continue;
        for(const entry of sides.filter(Boolean))await this.storage.receive(c.projectId,entry,Readable.from(await storage.read(c.projectId,entry.hash)));
      }
    }
    this.sync.acceptReceipt(nodeId,{commandId:c.id,result});
    const saved=this.db.get('sourceSyncCommands',c.id)?.result;
    // Only a validated, committed result can clear the matching Worker outbox; transient observations are not acknowledgments.
    if(saved){const ack={type:'source_sync_receipt_ack',commandId:c.id,receiptHash:contentHash(JSON.stringify(saved))};
      this.db.put('sourceSyncReceiptAcks',{id:`${c.id}:${ack.receiptHash}`,projectId:c.projectId,nodeId,ack});this.socket(nodeId)?.send(JSON.stringify(ack));}
    this.change();await this.tick();
  }
  /**
   * A capture's baseline as a change against the one this device was last sent for the scope, when the Worker says it still
   * holds it (by hash). Each capture carried the whole file list (up to 2.5 MB per scope, about 5 MB per batch for a project
   * with three repositories) down a link of under 100 KB/s, so a one-file change took most of a minute and held everything
   * behind it. The Worker checks the rebuilt list against the hash and fetches the whole plan if it does not match.
   */
  baselinePlan(plan,header,res){
    if(plan.action!=='capture'||!plan.baselineHash||!plan.baselineEntries)return plan;
    const key=`${plan.projectId}:${plan.repositoryId}:${plan.nodeId}`,served=this.db.get('sourceSyncBaselinesServed',key);
    const held=new Set(String(header||'').split(',').filter(hash=>/^[a-f0-9]{64}$/.test(hash)).slice(0,32));
    let out=plan;
    if(served&&held.has(served.hash)){
      const old=served.hash===plan.baselineHash?plan.baselineEntries:this.db.get('sourceSyncCommands',served.commandId)?.baselineEntries;
      const delta=old?manifestDelta(old,plan.baselineEntries):null;
      if(delta&&(Object.keys(delta.changed).length+delta.removed.length)*2<Object.keys(plan.baselineEntries).length){
        out={...plan,baselineEntries:null,baselineFrom:served.hash,baselineDelta:delta};res.setHeader('X-Source-Sync-Baseline','delta');
      }
    }
    if(served?.hash!==plan.baselineHash)this.db.put('sourceSyncBaselinesServed',{id:key,projectId:plan.projectId,hash:plan.baselineHash,commandId:plan.id});
    return out;
  }
  async workerHttp(req,res,pathname){
    const m=pathname.match(/^\/api\/worker\/source-sync\/([a-f0-9]{64})\/(plan|capture|receipt|blobs)(?:\/([a-f0-9]{64}))?$/);if(!m)return false;
    const c=this.db.get('sourceSyncCommands',m[1]);
    if(!c||!matches(req.headers.authorization||'',`Bearer ${c.secret}`)){json(res,{error:'Unauthorized'},401);return true;}
    // Uploads count toward the device link's measured rate (the one media is paced by) while they arrive.
    if(req.method==='PUT'&&this.watchUpload){const stop=this.watchUpload(c.nodeId,req);res.once('close',stop);}
    const batch=this.db.get('sourceSyncBatches',c.batchId);
    const evidenceRequest=req.method==='PUT'&&['capture','receipt'].includes(m[2])||req.method==='GET'&&m[2]==='receipt';
    if(!this.db.get('projects',c.projectId)||!batch||batch.status==='cancelled'&&!evidenceRequest&&!(c.detection==='metadata'&&c.action==='cleanup'))throw syncError('batch_inactive');
    if(m[2]==='receipt'&&req.method==='GET'){
      // A small proof avoids retransmitting historical manifests over a slow or recovering connection.
      const uploaded=c.action!=='capture'?this.db.get('sourceSyncUploadReceipts',c.id)?.result:null;
      const bundle=c.action==='capture'&&(c.result||retiring(batch))?this.db.get('sourceSyncUploads',c.id)?.bundle:null;
      const result=(['read','stage'].includes(c.action)&&!c.result?null:uploaded)||(bundle?{status:'completed',...bundle}:null);
      json(res,{receiptHash:result?contentHash(JSON.stringify(result)):null});return true;
    }
    if(m[2]==='plan'&&req.method==='GET'&&c.detection==='metadata'&&c.action!=='cleanup'&&batch.metadataCleanedAt)throw syncError('batch_inactive');
    // The header tells a Worker this Home rebuilds a directory capture from a delta against the command's baseline.
    if(m[2]==='plan'&&req.method==='GET'){const {result,lastResult,secret,status,lastSentAt,ackedAt,receivedAt,...plan}=c;res.setHeader('X-Source-Sync-Delta','1');if(this.watchUpload)res.setHeader('X-Source-Sync-Pace','1');json(res,this.baselinePlan(plan,req.headers['x-source-sync-baselines'],res));return true;}
    if(m[2]==='receipt'&&req.method==='PUT'&&c.action!=='capture'){
      const result=await body(req);if(!Array.isArray(result.files)||result.files.length>10000)throw syncError('invalid_receipt');
      const fingerprint=contentHash(JSON.stringify(result)),old=this.db.get('sourceSyncUploadReceipts',c.id);
      if(old&&old.fingerprint!==fingerprint)throw syncError('receipt_changed');
      this.sync.validateReceipt(c,result);
      this.db.put('sourceSyncUploadReceipts',{id:c.id,projectId:c.projectId,result,fingerprint});
      const missing=[];if(['read','stage'].includes(c.action)&&!c.result&&!retiring(batch))for(const f of result.files)if(f.entry&&!(c.action==='read'&&c.paths.find(p=>p.path===f.path)?.compare)&&!await this.storage.scoped(c.batchId).has(c.projectId,f.entry))missing.push(f.entry);json(res,{stored:true,missing});return true;
    }
    if(m[2]==='capture'&&req.method==='PUT'&&c.action==='capture'){
      let bundle=await body(req);
      // A delta becomes the full manifest in the Worker's own key order, then is checked (digest included) like a full one.
      if(bundle?.delta){
        if(c.scopeKind!=='directory'||c.detection==='metadata'||!bundle.manifest||bundle.manifest.entries!==null)throw syncError('invalid_manifest','delta');
        const manifest={...bundle.manifest};manifest.entries=applyManifestDelta(c.baselineEntries||{},bundle.delta);bundle={base:bundle.base,manifest};
      }
      // Reject old captures before accepting any content uploads, not after their bytes have been staged.
      for(const s of [bundle.base,bundle.manifest])(c.detection==='metadata'?validateMetadataCapture:validateSourceCapture)(s,c);
      if(c.scopeKind!=='directory'&&(bundle.base.baseCommit!==bundle.manifest.baseCommit||c.baseCommit&&c.baseCommit!==bundle.base.baseCommit))throw syncError('git_baseline_mismatch');
      const fingerprint=contentHash(JSON.stringify(bundle)),old=this.db.get('sourceSyncUploads',c.id);
      if(old&&old.fingerprint!==fingerprint)throw syncError('capture_changed');
      if(batch.detection!=='metadata'&&!batch.boundedTransfers&&batch.contentMode==='source-and-outputs'&&!c.result&&batch.status!=='cancelled'){
        const offered=new Set();let bytes=0;
        for(const capture of this.db.listSourceSyncCommands({projectId:c.projectId,batchId:c.batchId,action:'capture'})){
          const snapshot=capture.id===c.id?bundle.manifest:this.db.get('sourceSyncUploads',capture.id)?.bundle.manifest;
          for(const [path,entry] of Object.entries(snapshot?.entries||{})){
            if(!entry||entryEqual(entry,capture.baselineEntries?.[path]||null)||offered.has(entry.hash))continue;
            offered.add(entry.hash);bytes+=entry.size;
            if(bytes>SOURCE_SYNC_LIMITS.batchBytes)throw syncLimitError('batch_too_large','batch',SOURCE_SYNC_LIMITS.batchBytes,bytes,path);
          }
        }
      }
      if(!old)this.db.put('sourceSyncUploads',{id:c.id,projectId:c.projectId,bundle,fingerprint});
      // Terminal commands only retain late evidence; they cannot consume source blobs or advance a version.
      if(bundle.manifest.metadataOnly||c.result||retiring(batch)){json(res,{missing:[]});return true;}
      const missing=await this.checkCapture(c,bundle,fingerprint);
      json(res,{missing});return true;
    }
    if(m[2]==='blobs'&&m[3]){
      const bundle=this.db.get('sourceSyncUploads',c.id)?.bundle;
      const allowed=['read','stage'].includes(c.action)?(this.db.get('sourceSyncUploadReceipts',c.id)?.result.files||[]).map(f=>f.entry).filter(Boolean):c.action==='capture'&&bundle?entries(bundle):(c.changes||[]).map(x=>x.after).filter(Boolean);
      const storage=c.detection==='metadata'?this.storage.scoped(c.batchId):this.storage;
      const entry=allowed.find(e=>e.hash===m[3]);if(!entry)throw syncError('blob_not_in_command');
      const payloadPath=c.action==='apply'?c.changes?.find(x=>x.after?.hash===entry.hash)?.path:this.db.get('sourceSyncUploadReceipts',c.id)?.result.files?.find(x=>x.entry?.hash===entry.hash)?.path;
      if(req.method==='PUT'&&c.detection==='metadata'&&payloadPath){let bytes=0,counted=false;req.on('data',chunk=>bytes+=chunk.length);req.pause();const count=()=>{if(!counted){counted=true;this.sync.audit.transferred(c,payloadPath,bytes);}};req.once('end',count);req.once('close',count);}
      if(req.method==='PUT'&&['capture','read','stage'].includes(c.action)){if(c.result||retiring(batch)||['cleaning','completed','partial_conflict'].includes(batch.status)){req.resume();json(res,{stored:false,terminal:true});return true;}if(bundle?.manifest.metadataOnly)throw syncError('preview_metadata_only');json(res,await storage.receive(c.projectId,entry,req));return true;}
      if(req.method==='GET'&&c.action==='apply'){const bytes=await storage.read(c.projectId,entry.hash);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});res.end(bytes);this.sync.audit.transferred(c,payloadPath,bytes.length);return true;}
    }
    throw syncError('invalid_sync_action');
  }
  async browserHttp(req,res,pathname){const m=pathname.match(/^\/api\/projects\/([^/]+)\/source-sync(?:\/(.*))?$/);if(!m)return false;
    const projectId=m[1],route=m[2]||'';if(!this.db.get('projects',projectId))throw syncError('project_missing');
    let value;
    if(req.method==='GET'&&!route)value=this.sync.status(projectId);
    else if(req.method==='GET'&&route==='pending'){const q=new URL(req.url,'http://localhost').searchParams;value=this.baselines.pending(projectId,q.get('repositoryId'),{after:q.get('after')||'',limit:q.get('limit')});}
    else if(req.method==='GET'&&route==='changes')value=await this.changes(projectId);
    else if(req.method==='GET'&&route==='initializations')value=initializationPage(this.db,projectId,Object.fromEntries(new URL(req.url,'http://localhost').searchParams));
    else if(req.method==='GET'&&route==='audit')value=this.sync.audit.list(projectId,Object.fromEntries(new URL(req.url,'http://localhost').searchParams));
    else if(req.method==='GET'&&/^audit\/[-a-f0-9]+$/.test(route))value=this.sync.audit.detail(projectId,route.split('/')[1],Object.fromEntries(new URL(req.url,'http://localhost').searchParams));
    else if(req.method==='POST'&&route==='initializations')value=this.baselines.start(projectId,await body(req,100000));
    else if(req.method==='POST'&&/^initializations\/[a-f0-9]{64}\/resume$/.test(route))value=this.baselines.resume(projectId,route.split('/')[1],await body(req,100000));
    else if(req.method==='GET'&&route==='config')value=this.sync.config(projectId);
    else if(req.method==='PUT'&&route==='config')value=this.sync.configure(projectId,await body(req,100000));
    else if(req.method==='POST'&&route==='pause')value=this.sync.pause(projectId,await body(req,100000));
    else if(req.method==='POST'&&route==='preview')value=this.sync.preview(projectId,await body(req,100000));
    else if(req.method==='POST'&&route==='batches')value=this.sync.request(projectId,await body(req,100000));
    else if(req.method==='POST'&&/^batches\/[a-f0-9]{64}\/cancel$/.test(route))value=this.sync.cancel(projectId,route.split('/')[1],(await body(req,100000)).revision);
    else if(req.method==='GET'&&/^batches\/[a-f0-9]{64}$/.test(route)){
      const batch=this.db.get('sourceSyncBatches',route.split('/')[1]);if(batch?.projectId!==projectId)throw syncError('batch_changed');
      value={batch:{...batch,fingerprint:undefined},captures:this.db.listSourceSyncCommands({projectId,batchId:batch.id,action:'capture'}).map(c=>({nodeId:c.nodeId,repositoryId:c.repositoryId,status:c.status,root:c.root,entries:c.result?.manifest?.entries,newlyIncluded:c.result?.manifest?.newlyIncluded,excluded:c.result?.manifest?.excluded,reason:c.result?.reason,limit:c.result?.limit}))};
    }
    else if(req.method==='GET'&&/^conflicts\/[^/]+$/.test(route))value=await this.agent.execute({projectId},'read',{conflictId:route.split('/')[1]});
    else if(req.method==='POST'&&/^conflicts\/[^/]+\/read$/.test(route))value=await this.agent.execute({projectId},'read',{...await body(req,100000),conflictId:route.split('/')[1]});
    else if(req.method==='POST'&&route==='conflicts/choose'){
      const input=await body(req,200000);if(input.confirmed!==true)throw syncError('confirmation_required');
      value={items:await this.chooseVersions(projectId,input.items)};
    }
    else if(req.method==='POST'&&/^conflicts\/[^/]+\/resolve$/.test(route)){
      const c=this.db.get('sourceSyncConflicts',route.split('/')[1]),input=await body(req,100000);
      if(c?.projectId!==projectId||c.detection!=='metadata'||c.generation!==input.generation||input.confirmed!==true||['resolved','cancelled'].includes(c.status))throw syncError('conflict_changed');
      const side=c.sides.find(s=>s.nodeId===input.sourceNodeId);if(!side||side.unknown)throw syncError('invalid_scope');
      // Same as choosing the device in the list: its current file overwrites the other device.
      const [chosen]=await this.chooseVersions(projectId,[{repositoryId:c.repositoryId,path:c.path,sourceNodeId:side.nodeId}]);
      if(chosen?.status!=='applying')throw syncError(chosen?.status||'conflict_changed');value=chosen;
    }
    else if(req.method==='POST'&&/^conflicts\/[^/]+\/(assign|review)$/.test(route)){
      const id=route.split('/')[1],input=await body(req,100000);if(this.db.get('sourceSyncConflicts',id)?.projectId!==projectId)throw syncError('conflict_missing');
      value=route.endsWith('/assign')?this.conflicts.assign(id,input.generation,input.roleId,{kind:'human'}):this.conflicts.acceptReview(id,input.generation,input.proposalId);
    }
    else throw syncError('invalid_sync_action');
    await this.tick();json(res,value);return true;
  }
  /** A Worker may hydrate only manifests frozen on this active Run, never an arbitrary project hash. */
  async inputHttp(req,res,pathname){
    const candidate=pathname.match(/^\/api\/agent\/source-candidates\/([^/]+)\/([a-f0-9]{64})\/blob$/);
    if(candidate&&req.method==='PUT'){
      const run=this.db.get('runs',candidate[1]);if(!run||['succeeded','failed','interrupted','reconciling','stopping'].includes(run.status))throw syncError('candidate_not_ready');
      const value=this.agent.candidate(run,candidate[2]);if(!value.scopeVerified||!value.entry)throw syncError('candidate_not_ready');json(res,await this.storage.receive(run.projectId,value.entry,req));return true;
    }
    const m=pathname.match(/^\/api\/agent\/source-inputs\/([^/]+)\/([^/]+)(?:\/blobs\/([a-f0-9]{64}))?$/);if(!m||req.method!=='GET')return false;
    const run=this.db.get('runs',m[1]),input=run?.sourceInputs?.find(v=>v.manifestId===m[2]);
    if(!input||['succeeded','failed','interrupted'].includes(run.status)||!this.db.get('projects',run.projectId))throw syncError('source_input_not_ready');
    const version=this.db.get('sourceSyncVersions',input.manifestId);if(!version||version.projectId!==run.projectId||version.digest!==input.manifestHash)throw syncError('source_input_changed');
    if(!m[3]){json(res,version);return true;}
    if(!Object.values(version.entries).some(e=>e?.hash===m[3]))throw syncError('blob_not_in_command');
    const bytes=await this.storage.read(run.projectId,m[3]);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});res.end(bytes);return true;
  }
}

/** Network replay carries metadata receipts, not full manifests or source bytes on the event outbox. */
export class SourceSyncClient {
  constructor({db,data,home,send,resolveBinding,activeRuns,takeoverState,paused=()=>false,withFolderAccess=(message,command,fn)=>fn(),pace=null}){
    Object.assign(this,{db,home,send,paused,withFolderAccess,pace});this.blobRoot=join(data,'source-sync-blobs');this.inFlight=new Set();this.sent=new Map();
    // Resource hints never grant apply permission. Refresh at most once per second, not once per file.
    let loadAt=-Infinity,loaded=new Set();const terminals=new Map();
    const observationBusy=projectId=>{const at=Date.now();if(at-loadAt>=1000){loaded=new Set((activeRuns?.()||[]).filter(r=>!['succeeded','failed','interrupted'].includes(r.status)).map(r=>r.projectId));loadAt=at;terminals.clear();}
      if(!terminals.has(projectId))terminals.set(projectId,Boolean(takeoverState?.(projectId)));return loaded.size>0||terminals.get(projectId);};
    this.watch=new SourceSyncWatch({db,send,resolveBinding,recursive:process.platform==='darwin',busy:observationBusy,blocked:projectId=>Boolean(db.get('sourceSyncReservations',projectId))});
    this.worker=new SourceSyncWorker({db,blobRoot:this.blobRoot,resolveBinding,activeRuns,takeoverState,paused,observationBusy,
      transferObservation:scope=>this.watch.transferObservation(scope)});
    this.changeLists=new ChangeLists({db});
  }
  /**
   * Uploads (file contents, manifests, receipts) go out in pieces: at the shared media pace when Home measures this link
   * (it says so in the plan), and they are given up only when the link has taken nothing for a minute. A fixed one-minute
   * limit failed every file over about 1.5 MB on a 25 KB/s link, and each retry sent the same bytes again.
   */
  /** Hashes of the baselines this Worker holds for a project's scopes (one per scope, the last one it was sent). */
  heldBaselines(projectId){
    if(typeof projectId!=='string')return [];
    return this.db.db.prepare("SELECT json_extract(data,'$.hash') AS hash FROM records WHERE kind='sourceSyncBaselines' AND json_extract(data,'$.projectId')=? LIMIT 32").all(projectId).map(r=>r.hash).filter(Boolean);
  }
  /** The whole baseline from the held one and Home's change, or null when they do not give exactly the list Home hashed. */
  rebuildBaseline(command){
    const id=`${command.projectId}:${command.repositoryId}`,held=this.db.get('sourceSyncBaselines',id);
    // A held list that does not rebuild Home's is dropped, so the whole plan fetched next replaces it.
    const refuse=()=>{this.db.remove('sourceSyncBaselines',id);return null;};
    if(!held||held.hash!==command.baselineFrom)return refuse();
    let entries;try{entries=applyManifestDelta(held.entries,command.baselineDelta);}catch{return refuse();}
    if(contentHash(JSON.stringify(entries))!==command.baselineHash)return refuse();
    const {baselineFrom,baselineDelta,...rest}=command;
    return {...rest,baselineEntries:entries};
  }
  keepBaseline(command){
    const id=`${command.projectId}:${command.repositoryId}`;
    if(this.db.db.prepare("SELECT json_extract(data,'$.hash') AS hash FROM records WHERE kind='sourceSyncBaselines' AND id=?").get(id)?.hash===command.baselineHash)return;
    this.db.put('sourceSyncBaselines',{id,projectId:command.projectId,repositoryId:command.repositoryId,hash:command.baselineHash,entries:command.baselineEntries});
  }
  async request(message,path,method='GET',value,extraHeaders={}){
    const bytes=value===undefined?null:Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value)),stall=new AbortController();
    let body=bytes,watch=null;
    if(bytes&&(bytes.length>64*1024||message.paced&&this.pace)){
      let pulled=Date.now();const pace=message.paced?this.pace:null;
      const limit=this.stallMs??60000;watch=setInterval(()=>{if(Date.now()-pulled>limit)stall.abort(syncError('transfer_failed','upload stalled'));},Math.min(5000,limit/2));
      body=Readable.from((async function*(){for(let at=0;at<bytes.length;){
        const piece=bytes.subarray(at,at+(pace?Math.max(1024,Math.min(64*1024,Math.floor(pace.rate/8))):64*1024));at+=piece.length;
        if(pace)await pace.take(piece.length,stall.signal);pulled=Date.now();yield piece;pulled=Date.now();}})());
    }
    let response;
    try{response=await fetch(`${this.home}/api/worker/source-sync/${message.commandId}/${path}`,{method,headers:{Authorization:`Bearer ${message.secret}`,...extraHeaders,...(value&&!Buffer.isBuffer(value)?{'Content-Type':'application/json'}:{})},body,
      ...(body&&body!==bytes?{duplex:'half',signal:stall.signal}:{signal:AbortSignal.timeout(60000)})});}
    catch(error){throw stall.signal.aborted?stall.signal.reason:error;}
    finally{clearInterval(watch);}
    if(!response.ok){const result=await response.json();throw Object.assign(syncError(result.code||'transfer_failed',result.error||''),result.limit?{limit:result.limit}:{});}return response;
  }
  async execute(message){
    if(this.inFlight.has(message.commandId))return;
    this.inFlight.add(message.commandId);
    try{
      const settled=this.db.get('sourceSyncTransport',message.commandId);
      if(settled?.terminalResult){
        if(!this.db.get('sourceSyncReceipts',message.commandId))this.db.put('sourceSyncReceipts',{id:message.commandId,projectId:settled.projectId,result:settled.terminalResult,createdAt:new Date().toISOString()});
        this.send(receiptEnvelope(message.commandId,settled.terminalResult));return;
      }
      const prior=this.db.get('sourceSyncCommands',message.commandId);
      // A late resend of a capture Home has already acknowledged: its receipt is settled and its file lists dropped.
      if(prior?.compacted){this.settleCompacted(message.commandId);return;}
      // A retry with a saved result reads only the plan's headers (whether Home rebuilds deltas), not its body again.
      let delta=false,command=prior?.result&&prior.command?prior.command:null;
      // Only a command never seen before takes its baseline as a change: a retry must rebuild the exact command it stored.
      const held=command||prior?[]:this.heldBaselines(message.projectId);
      const plan=command?await this.request(message,'plan').catch(()=>null):await this.request(message,'plan','GET',undefined,held.length?{'X-Source-Sync-Baselines':held.join(',')}:{});
      if(plan){delta=plan.headers.get('x-source-sync-delta')==='1';message={...message,paced:plan.headers.get('x-source-sync-pace')==='1'};if(command)await plan.body?.cancel().catch(()=>{});
        else{command=await plan.json();if(plan.headers.get('x-source-sync-baseline')==='delta')command=this.rebuildBaseline(command)||await (await this.request(message,'plan')).json();}}
      if(!prior&&command.action==='capture'&&command.baselineHash&&command.baselineEntries)this.keepBaseline(command);
      if(command.detection==='metadata'&&command.action==='cleanup'&&[...this.inFlight].some(id=>{if(id===command.id)return false;const batchId=this.db.get('sourceSyncTransport',id)?.batchId||this.db.get('sourceSyncCommands',id)?.command?.batchId;return !batchId||batchId===command.batchId;})){
        this.send({type:'source_sync_receipt',commandId:command.id,result:{status:'waiting_idle',reason:'transfer_in_flight'}});return;
      }
      // A delayed command must not repopulate staging after this Worker's durable cleanup receipt.
      if(command.detection==='metadata'&&command.action!=='cleanup'&&!prior?.result&&this.db.db.prepare("SELECT 1 FROM records WHERE kind='sourceSyncCommands' AND json_extract(data,'$.command.batchId')=? AND json_extract(data,'$.command.action')='cleanup' AND json_extract(data,'$.result.status')='completed' LIMIT 1").get(command.batchId)){
        this.send(receiptEnvelope(command.id,{status:'cancelled',files:[]}));return;
      }
      const blobRoot=command.detection==='metadata'?metadataBlobRoot(this.blobRoot,command):this.blobRoot;
      const transport=this.db.get('sourceSyncTransport',command.id);
      this.db.put('sourceSyncTransport',{...transport,id:command.id,projectId:command.projectId,batchId:command.batchId,message,ready:false});
      this.send({type:'source_sync_command_ack',commandId:command.id});
      const saved=this.db.get('sourceSyncCommands',command.id)?.result;
      // Receipt replay needs only the saved result; execute still checks the exact command fingerprint below.
      if(command.action==='apply'&&!['completed','partial_conflict','cancelled','blocked'].includes(saved?.status))for(const entry of new Map(command.changes.map(c=>c.after).filter(Boolean).map(e=>[e.hash,e])).values()){
        let present=false;try{present=(await readSourceBlob(blobRoot,entry.hash)).length===entry.size;}catch{}
        if(!present){const r=await this.request(message,`blobs/${entry.hash}`),bytes=Buffer.from(await r.arrayBuffer());if(bytes.length!==entry.size||contentHash(bytes)!==entry.hash)throw syncError('blob_corrupt');await saveSourceBlob(blobRoot,bytes);}
      }
      const result=await this.withFolderAccess(message,command,()=>this.worker.execute(command));
      if(result.compacted){this.settleCompacted(command.id);return;}
      this.watch.received(command,result);
      let alreadyUploaded=false;
      if(saved)try{const proof=await (await this.request(message,'receipt')).json();alreadyUploaded=proof.receiptHash===contentHash(JSON.stringify(result));}catch{ /* Old Homes can still accept the original upload path. */ }
      if(!alreadyUploaded&&result.status==='completed'&&command.action==='capture'){
        const needed=await (await this.request(message,'capture','PUT',captureBody(command,result,delta))).json();
        for(const entry of needed.missing)await this.request(message,`blobs/${entry.hash}`,'PUT',await readSourceBlob(blobRoot,entry.hash));
      }
      if(!alreadyUploaded&&command.action!=='capture'&&Array.isArray(result.files)){const needed=await (await this.request(message,'receipt','PUT',result)).json();for(const entry of needed.missing||[])await this.request(message,`blobs/${entry.hash}`,'PUT',await readSourceBlob(blobRoot,entry.hash));
        if(['read','stage'].includes(command.action)&&result.status==='completed')await confirmMetadataRead(command,(await this.worker.resolveBinding(command)).root,result);
      }
      this.db.put('sourceSyncTransport',{...this.db.get('sourceSyncTransport',command.id),ready:true,recoveryAttempts:0,nextRecoveryAt:0});
      this.flush();
      if(!['completed','partial_conflict','cancelled'].includes(result.status))this.send({type:'source_sync_receipt',commandId:command.id,result});
    }catch(error){
      const transport=this.db.get('sourceSyncTransport',message.commandId),attempts=(transport?.recoveryAttempts||0)+1;
      if(this.retainQuotaResult(transport,message.commandId,error))return;
      if(!transportFailure(error)&&this.db.get('sourceSyncCommands',message.commandId)?.command?.detection==='metadata'){const result={status:'blocked',reason:error.code};this.db.put('sourceSyncTransport',{...transport,ready:true,terminalResult:result});this.db.put('sourceSyncReceipts',{id:message.commandId,projectId:transport.projectId,result});this.send(receiptEnvelope(message.commandId,result));return;}
      if(transport&&!this.dropUnstartedTransfer(transport))this.db.put('sourceSyncTransport',{...transport,recoveryAttempts:attempts,nextRecoveryAt:Date.now()+retryDelay(attempts),recoveryError:transportFailure(error)?'transfer_failed':error.code});
      this.send({type:'source_sync_receipt',commandId:message.commandId,result:{status:transportFailure(error)?'reconciling':'blocked',reason:transportFailure(error)?'transfer_failed':error.code,...(error.limit?{limit:error.limit}:{})}});
    }finally{this.inFlight.delete(message.commandId);}
  }
  /** At startup no downloads are running. A crashed first download has no durable command to replay. */
  recoverUnstartedTransfers(){
    for(const {id} of this.db.db.prepare("SELECT id FROM records WHERE kind='sourceSyncTransport' AND json_extract(data,'$.ready')=0").all()){
      if(!this.inFlight.has(id))this.dropUnstartedTransfer(this.db.get('sourceSyncTransport',id));
    }
  }
  /** A failed download can precede the command and its receipt. No Worker retry can pick
   * this marker up. Home resends the plan, and every retry pins blobs before reading them. */
  dropUnstartedTransfer(transport){
    const {id}=transport;
    if(transport.ready!==false||transport.message?.commandId!==id||transport.terminalResult||transport.acknowledgedAt||
       this.db.has('sourceSyncCommands',id)||this.db.has('sourceSyncReceipts',id))return false;
    this.db.remove('sourceSyncTransport',id);
    return true;
  }
  acknowledge(id,message={}){
    const receipt=this.db.get('sourceSyncReceipts',id);
    // Old Homes send no result hash. Keep that receipt until a matching confirmation arrives after upgrade.
    if(!receipt||message.disposition!=='project_deleted'&&message.receiptHash!==contentHash(JSON.stringify(receipt.result)))return;
    const transport=this.db.get('sourceSyncTransport',id);
    if(transport)this.db.put('sourceSyncTransport',{...transport,acknowledgedAt:new Date().toISOString(),receiptDisposition:message.disposition||'accepted',receiptHash:message.receiptHash});
    this.db.remove('sourceSyncReceipts',id);this.sent.delete(id);
    // Home holds this capture whatever the last upload attempt reported: with its lists dropped, nothing is left to send.
    if(transport){compactSyncCommand(this.db,id);if(transport.ready!==true&&this.db.get('sourceSyncCommands',id)?.compacted)this.settleCompacted(id);}
  }
  /** An acknowledged, compacted capture leaves no transfer pending, so recovery and blob cleanup are not held by it. */
  settleCompacted(id){const transport=this.db.get('sourceSyncTransport',id);if(transport&&transport.ready!==true)this.db.put('sourceSyncTransport',{...transport,ready:true,recoveryAttempts:0,nextRecoveryAt:0});}
  cancel(id){
    this.db.put('sourceSyncCancellations',{id});
    if(this.inFlight.has(id))return;
    const record=this.db.get('sourceSyncCommands',id),transport=this.db.get('sourceSyncTransport',id);
    if(!record&&transport)this.dropUnstartedTransfer(transport);
    if(record?.compacted){this.settleCompacted(id);return;}
    if(record&&!record.result){
      // Restart loses the in-memory flight, not the journal. Recover before claiming cancellation.
      if(transport?.message){void this.execute(transport.message);return;}
      this.send({type:'source_sync_receipt',commandId:id,result:{status:'reconciling',reason:'recovery_required'}});return;
    }
    // Home may never have stored this capture's manifest; offer the saved one again before the receipt, never a recapture.
    if(record?.command?.detection==='metadata'&&Array.isArray(record.result?.files)&&!transport?.terminalResult&&transport?.message){void this.execute(transport.message);return;}
    if(record?.result?.base&&!transport?.terminalResult&&transport?.message){void this.replayCapture(id,record.result,transport.message);return;}
    this.send(receiptEnvelope(id,transport?.terminalResult||record?.result||{status:'cancelled',files:[]}));
  }
  async replayCapture(id,result,message){
    if(this.inFlight.has(id))return;
    this.inFlight.add(id);
    try{
      // Cancellation settles the saved capture receipt; an already stored manifest must not block exit with another full upload.
      let stored=false;
      try{stored=(await (await this.request(message,'receipt')).json()).receiptHash===contentHash(JSON.stringify(result));}catch{ /* Older Homes and missing receipt proofs retain the original full-evidence fallback. */ }
      if(!stored)await this.request(message,'capture','PUT',{base:result.base,manifest:result.manifest});
      this.send(receiptEnvelope(id,result));
    }catch(error){
      // Only a quota rejection becomes terminal; anything else keeps the saved capture receipt for the next reminder.
      this.retainQuotaResult(this.db.get('sourceSyncTransport',id),id,error);
    }finally{this.inFlight.delete(id);}
  }
  /** Capture success is evidence, not successful transfer. Retain it and acknowledge the terminal quota result separately. */
  retainQuotaResult(transport,commandId,error){
    if(!transport||!error.limit||transportFailure(error))return false;
    const result={status:'blocked',reason:error.code,limit:error.limit};
    this.db.transaction(()=>{this.db.put('sourceSyncTransport',{...transport,ready:true,terminalResult:result,nextReceiptAt:0});this.db.put('sourceSyncReceipts',{...this.db.get('sourceSyncReceipts',commandId),id:commandId,projectId:transport.projectId,result,createdAt:new Date().toISOString()});});
    this.send({type:'source_sync_receipt',commandId,result,receiptHash:contentHash(JSON.stringify(result))});return true;
  }
  flush(){
    const at=Date.now(),exclude=[...this.inFlight];
    for(const transport of this.db.sourceReceiptTransports({at,exclude})){
      const receipt=this.db.get('sourceSyncReceipts',transport.id);if(!receipt)continue;
      const attempts=(transport.receiptAttempts||0)+1;
      this.db.put('sourceSyncTransport',{...transport,receiptAttempts:attempts,nextReceiptAt:at+retryDelay(attempts)});
      this.send(receiptEnvelope(receipt.id,receipt.result));this.sent.set(receipt.id,at);
    }
    // Recover a lost upload response from saved bytes, one command at a time; never recapture or reapply.
    if(!this.paused()&&!this.inFlight.size)for(const transport of this.db.sourceReceiptTransports({ready:false,at,limit:1}))void this.execute(transport.message);
  }
}
