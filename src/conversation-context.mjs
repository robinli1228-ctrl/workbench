import { createHash, randomUUID } from 'node:crypto';
import { organizerInput } from './conversation-organizer.mjs';
import { tr, isMessage } from './i18n.mjs';
import {groupConversationIdOfSession} from './group-conversations.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isTimeout=message=>isMessage(message,'conversationOrganizer.conversationOrganizerModelTimedOut') || isMessage(message,'home.nodeQueryTimedOut');
// Hash only the material in this interval; an edit beyond it keeps the unchanged skipped text excluded.
const rangeHash=(message,text)=>digest([message.sender,message.senderName,message.roleId,message.createdAt,text,(message.attachments||[]).map(a=>[a.id,a.name])]);
/** Settings saves also update revision and timestamp. Only the source and the effective model invocation define a timeout streak. */
function timeoutAttemptKey(job) {
  if(!job.config)return job.inputFingerprint || job.id;
  const {nodeId,runtime,model,effort,prompt}=job.config;
  const instructions=!prompt || isMessage(prompt.trim(),'conversationOrganizer.youOnlyOrganizeConversationSpecified')?null:prompt;
  return digest([job.snapshot.fingerprint,nodeId,runtime,model,effort||'',instructions]);
}
// Accepted work lives in conversationContexts. Ordinary failures rebuild from messages on retry.
// Keep provenance without duplicating the previous summary and source bodies on every attempt.
// Running jobs, timeout recovery and the exact input of a skipped batch retain their full snapshot.
function finishedAttempt(job) {
  const {fingerprint,lastMessageId,partialThrough,prior,delta}=job.snapshot;
  return {...job,snapshot:{fingerprint,lastMessageId,partialThrough,priorVersion:prior?.version||null,
    sources:delta.map(({id,range})=>({id,range}))}};
}
const now=()=>new Date().toISOString();
const idFor=(projectId,conversationId)=>`${projectId}:${conversationId}`;

/** Input and version boundaries of the independent organizer; summaries never become group-chat messages. */
export class ConversationContext {
  constructor(db) { this.db=db; }

  read(projectId,conversationId) { return this.db.get('conversationContexts',idFor(projectId,conversationId)); }

  /** Batch in source order; a long message keeps a character cursor, and the full-message coverage position does not advance until it is fully read. */
  snapshot(projectId,conversationId,sourceMessageId=null,throughMessageId=null) {
    const position=id=>this.db.organizerMessagePosition(projectId,conversationId,id);
    const cutoff=sourceMessageId?position(sourceMessageId):null;
    if(sourceMessageId && cutoff==null)throw new Error(tr('conversationContext.sourceMessageForRoundDoes'));
    const through=Math.min(cutoff==null?Number.MAX_SAFE_INTEGER:cutoff-1,
      throughMessageId?(position(throughMessageId)??Number.MAX_SAFE_INTEGER):Number.MAX_SAFE_INTEGER);
    let prior=this.read(projectId,conversationId);
    let after=prior?.coveredThroughMessageId?position(prior.coveredThroughMessageId):0;
    const rewind=after==null || after>through;
    if(rewind){prior=null;after=0;}
    const queue=this.db.get('summaryQueues',idFor(projectId,conversationId));
    const skip=queue?.skipCursor;
    let lastMessageId=prior?.coveredThroughMessageId||null,saved=prior?.partialThrough;
    // A skipped range advances the reader only. Keep the accepted summary and its source boundary until the next success.
    let lostSkip=false;
    if(skip && skip.priorVersion===(prior?.version||null)) {
      const full=skip.lastMessageId?position(skip.lastMessageId):0;
      const last=skip.partialThrough?position(skip.partialThrough.messageId):full;
      if(full!=null && full>=after && last!=null && last<=through) {
        after=full;lastMessageId=skip.lastMessageId;saved=skip.partialThrough;
      } else lostSkip=true;
    }
    const snapshot={projectId,conversationId,prior,delta:[],recent:[],
      roleSessions:this.db.listProject('roleSessions',projectId).filter(session=>groupConversationIdOfSession(session)===conversationId).map(session=>({id:session.id,roleId:session.roleId,name:this.db.get('roles',session.roleId)?.name||session.roleId})),
      lastMessageId,partialThrough:null,...(queue?.skippedBatches?{skippedBatches:queue.skippedBatches}:{})};
    let budget=10000,gaps;
    const checkGaps=queue?.skippedBatches && (rewind || lostSkip || sourceMessageId);
    // Gap-only rows consume no input slots. SQLite streams the scoped index until we have up to twenty usable sources.
    const limit=checkGaps || (queue?.skippedBatches && saved)?-1:20;
    for(const message of this.db.organizerMessages(projectId,conversationId,after,through,limit)) {
      const text=String(message.text||''),version=digest(text);
      let start=saved?.messageId===message.id && saved.version===version?saved.offset:0;
      let stop=text.length;
      if(checkGaps || (queue?.skippedBatches && saved?.messageId===message.id && saved.version!==version)) {
        gaps??=this.db.organizerSkippedRanges(projectId,conversationId);
        const ranges=gaps.get(message.id)||[];
        let matched=false;
        for(const range of ranges.toSorted((a,b)=>a.start-b.start)) {
          if(range.end>text.length || range.end<start || rangeHash(message,text.slice(range.start,range.end))!==range.hash)continue;
          matched=true;
          if(range.start>start){stop=range.start;break;}
          start=Math.max(start,range.end);
        }
        if(matched && start===text.length){snapshot.lastMessageId=message.id;continue;}
      }
      let end=Math.min(stop,start+budget);
      if(end<text.length && /[\uD800-\uDBFF]/.test(text[end-1]))end--;
      const item={id:message.id,sender:message.sender,senderName:message.senderName,roleId:message.roleId,createdAt:message.createdAt,
        text:text.slice(start,end),range:{start,end,totalLength:text.length},attachments:(message.attachments||[]).map(a=>({id:a.id,name:a.name}))};
      snapshot.delta.push(item);
      let fits=false;
      while(!fits) {
        if(end<=start && start<text.length) {
          snapshot.delta.pop();
          if(!snapshot.delta.length)throw new Error(tr('conversationContext.fixedSummaryBackgroundHasUsed'));
          break;
        }
        try {organizerInput(snapshot);fits=true;}
        catch(error) {
          if(end-start<=1){snapshot.delta.pop();if(!snapshot.delta.length)throw error;break;}
          end=start+Math.floor((end-start)/2);
          if(end<text.length && /[\uD800-\uDBFF]/.test(text[end-1]))end--;
          item.text=text.slice(start,end);item.range.end=end;
        }
      }
      if(!fits)break;
      budget-=end-start;
      if(end<text.length){snapshot.partialThrough={messageId:message.id,offset:end,totalLength:text.length,version};break;}
      snapshot.lastMessageId=message.id;
      if(budget<=0 || snapshot.delta.length>=20)break;
    }
    // The recent window contains only sources actually read in this batch; later unread messages are not disguised as summarized material.
    if(snapshot.lastMessageId) {
      snapshot.recent=this.db.organizerRecent(projectId,conversationId,position(snapshot.lastMessageId));
      // After a gap, only the current delta or the prior accepted summary can authorize a cited source ID.
      if(snapshot.skippedBatches)snapshot.recent=snapshot.recent.filter(m=>snapshot.delta.some(d=>d.id===m.id) || prior?.sourceMessageIds?.includes(m.id));
    }
    while(snapshot.recent.length) {try {organizerInput(snapshot);break;}catch {snapshot.recent.shift();}}
    snapshot.fingerprint=digest([prior?.version||null,snapshot.delta,snapshot.lastMessageId,snapshot.partialThrough]);
    return snapshot;
  }

  /** A conversation may have only one batch in flight; failures back off, and later dispatches do not wait for the model here. */
  start(snapshot,config={}) {
    const id=idFor(snapshot.projectId,snapshot.conversationId);
    const key=digest([snapshot.fingerprint,snapshot.prior?.version||null,config]);
    if(!snapshot.delta.length)return {id,status:'ready',result:snapshot.prior};
    const pending=this.db.recentSummaryJobs(snapshot.projectId,snapshot.conversationId,'running',1)[0];
    if(pending)return pending;
    return this.db.put('summaryJobs',{id:randomUUID(),projectId:snapshot.projectId,conversationId:snapshot.conversationId,
      inputFingerprint:key,status:'running',snapshot,config,createdAt:now(),updatedAt:now()});
  }

  /** Accept only the real sources of this batch; an old organizing result cannot overwrite the newer saved coverage range. */
  accept(jobId,output) {
    return this.db.transaction(()=>{
      const job=this.db.get('summaryJobs',jobId);
      if(!job || job.status!=='running')throw new Error(tr('conversationContext.organizingJobDoesNotExist'));
      const {snapshot}=job,current=this.read(job.projectId,job.conversationId);
      if((current?.version||null)!==(snapshot.prior?.version||null))throw new Error(tr('conversationContext.organizingResultStale'));
      if(!output || !Array.isArray(output.constraints) || !Array.isArray(output.openItems) || !Array.isArray(output.roleSummaries) || typeof output.recentSummary!=='string')throw new Error(tr('conversationContext.invalidOrganizingResultStructure'));
      if(output.constraints.length>12 || output.openItems.length>12 || output.roleSummaries.length>30 || output.recentSummary.length>1500)throw new Error(tr('conversationContext.organizingResultExceedsFieldLimits'));
      if(JSON.stringify(output).length>12000)throw new Error(tr('conversationContext.organizingResultTooLongCompress'));
      if(output.coveredThroughMessageId!==snapshot.lastMessageId)throw new Error(tr('conversationContext.organizingCoverageDoesNotMatch'));
      const known=new Set([...snapshot.delta,...snapshot.recent].map(m=>m.id));
      for(const value of [output.goal,...output.constraints,...output.openItems,...output.roleSummaries]) {
        if(value==null)continue;
        if(typeof value.text!=='string' || value.text.length>1200 || !Array.isArray(value.sourceMessageIds) || value.sourceMessageIds.length>20 || value.sourceMessageIds.some(source=>!known.has(source) && !snapshot.prior?.sourceMessageIds?.includes(source)))throw new Error(tr('conversationContext.invalidOrganizingSourceId'));
      }
      const validRoleSummaries=output.roleSummaries.filter(item=>{
        const session=this.db.get('roleSessions',item.roleSessionId);
        return session?.projectId===job.projectId && groupConversationIdOfSession(session)===job.conversationId;
      });
      const recentSummary=output.recentSummary;
      const roleSummaries=[...(snapshot.prior?.roleSummaries||[]).filter(item=>!validRoleSummaries.some(update=>update.roleSessionId===item.roleSessionId)),...validRoleSummaries];
      const sourceMessageIds=[...new Set([output.goal,...output.constraints,...output.openItems,...roleSummaries].flatMap(item=>item?.sourceMessageIds||[]))];
      const value={id:idFor(job.projectId,job.conversationId),projectId:job.projectId,conversationId:job.conversationId,
        inputFingerprint:job.inputFingerprint,sourceFingerprint:snapshot.fingerprint,configFingerprint:digest(job.config),
        version:digest([job.inputFingerprint,output]),status:'ready',goal:output.goal||null,
        constraints:output.constraints.slice(0,12),openItems:output.openItems.slice(0,12),recentSummary,roleSummaries,
        warnings:validRoleSummaries.length===output.roleSummaries.length?[]:[tr('conversationContext.modelReferencedUnknownRoleSession')],
        sourceMessageIds,coveredThroughMessageId:snapshot.lastMessageId,partialThrough:snapshot.partialThrough||null,updatedAt:now()};
      this.db.put('conversationContexts',value);
      this.db.put('summaryJobs',{...finishedAttempt(job),status:'succeeded',updatedAt:now()});
      return value;
    });
  }

  fail(jobId,error) {
    const job=this.db.get('summaryJobs',jobId);
    if(job?.status==='running')this.db.put('summaryJobs',{...(isTimeout(error)?job:finishedAttempt(job)),status:'failed',error:String(error||tr('conversationContext.organizingFailed')).slice(0,300),updatedAt:now()});
  }

  /** Register the background queue only for conversations actually in use; do not organize all historical projects automatically on upgrade. */
  enqueue(projectId,conversationId=projectId) {
    const id=idFor(projectId,conversationId);
    return this.db.get('summaryQueues',id)||this.db.put('summaryQueues',{id,projectId,conversationId,status:'queued',failures:0,updatedAt:now()});
  }

  /** A Home restart interrupts the organizing process, not the messages; accepted batches and unfinished cursors are kept. */
  recover() {
    for(const job of this.db.runningSummaryJobs()) {
      this.db.put('summaryJobs',{...job,status:'interrupted',error:tr('conversationContext.homeRestartedUnconfirmedBatchWill'),updatedAt:now()});
      this.enqueue(job.projectId,job.conversationId);
    }
    for(const queue of this.db.list('summaryQueues')) {
      if(queue.status==='running')this.db.put('summaryQueues',{...queue,status:'queued'});
      // Old queues counted all errors together and stopped at three. Import only jobs with matching source evidence.
      if(queue.status!=='failed' || !isTimeout(queue.error) || Object.hasOwn(queue,'timeoutSegment'))continue;
      const jobs=this.db.lastSummaryAttempts(queue.projectId,queue.conversationId);
      const job=jobs[0];
      const currentVersion=this.read(queue.projectId,queue.conversationId)?.version||null;
      if(job?.status!=='failed' || !job.snapshot?.delta?.length || !isTimeout(job.error) || currentVersion!==(job.snapshot.prior?.version||null)) {
        this.db.put('summaryQueues',{...queue,status:'queued',failures:0,error:null,retryAt:null});
        continue;
      }
      const segment={throughMessageId:job.snapshot.delta.at(-1).id,fingerprint:job.snapshot.fingerprint,attemptKey:timeoutAttemptKey(job),count:0};
      for(const attempt of jobs) {
        if(attempt.status!=='failed' || !isTimeout(attempt.error) || attempt.snapshot?.fingerprint!==segment.fingerprint || timeoutAttemptKey(attempt)!==segment.attemptKey)break;
        segment.count++;
      }
      this.db.transaction(()=>{
        if(segment.count===3 && this.skipTimedOut(queue,job))return;
        this.db.put('summaryQueues',{...queue,status:'queued',failures:0,error:null,retryAt:null,timeoutSegment:segment.count<3?segment:null});
      });
    }
  }

  /** Persist the exact audited input and advance the separate reader cursor, atomically with releasing the queue. */
  skipTimedOut(queue,job) {
    const snapshot=job.snapshot,last=snapshot.delta.at(-1);
    if((this.read(queue.projectId,queue.conversationId)?.version||null)!==(snapshot.prior?.version||null))return false;
    let current;
    try {current=this.snapshot(queue.projectId,queue.conversationId,null,last.id);}
    catch(error) {
      // A changed role roster may no longer fit even one character. Let normal queue processing report that failure.
      if(isMessage(error.message,'conversationContext.fixedSummaryBackgroundHasUsed') || isMessage(error.message,'conversationOrganizer.messagesOrganizeExceedPerBatch'))return false;
      throw error;
    }
    if(current.fingerprint!==snapshot.fingerprint)return false;
    const updatedAt=now();
    const skippedRanges=snapshot.delta.map(m=>({id:m.id,start:m.range.start,end:m.range.end,hash:rangeHash(m,m.text)}));
    this.db.put('summaryJobs',{...job,status:'skipped',reason:'three_timeouts',timeoutCount:3,skippedRanges,updatedAt});
    this.db.put('summaryQueues',{...queue,status:'queued',timeoutSegment:null,failures:0,retryAt:null,error:null,
      skipCursor:{lastMessageId:snapshot.lastMessageId,partialThrough:snapshot.partialThrough,priorVersion:snapshot.prior?.version||null},
      skippedBatches:(queue.skippedBatches||0)+1,lastSkippedJobId:job.id,updatedAt});
    return true;
  }

  /** Working roles have priority. A failed batch backs off even when new messages land beyond its input window. */
  async drainOne({config,canRun,query,change=()=>{}}) {
    if(this.processing || !config?.nodeId || !canRun(config.nodeId))return;
    this.processing=true;
    try {
      const configKey=digest(config);
      for(const queue of this.db.list('summaryQueues').sort((a,b)=>String(a.updatedAt).localeCompare(String(b.updatedAt)))) {
        if(!this.db.has('projects',queue.projectId))continue;
        const latest=this.db.latestConversationMessageId(queue.projectId,queue.conversationId);
        const changed=queue.targetMessageId!==latest || queue.configKey!==configKey;
        if(!changed && (queue.status==='idle' || queue.failures>=3))continue;
        const backingOff=queue.configKey===configKey && Date.parse(queue.retryAt)>Date.now();
        if(backingOff && (!changed || queue.timeoutSegment || queue.deferredLatest===latest))continue;
        let job;
        try {
          const snapshot=this.snapshot(queue.projectId,queue.conversationId,null,queue.timeoutSegment?.throughMessageId);
          if(!snapshot.delta.length){this.db.put('summaryQueues',{...queue,status:'idle',targetMessageId:latest,configKey,failures:0,error:null,timeoutSegment:null,retryAt:null,updatedAt:now()});continue;}
          // A later message can be outside the bounded input. It must not bypass the failed
          // batch's backoff. Remember that tail so idle scheduler ticks do not rebuild the batch.
          if(backingOff && queue.failedFingerprint===snapshot.fingerprint){
            this.db.put('summaryQueues',{...queue,deferredLatest:latest});continue;
          }
          job=this.start(snapshot,config);
          const working={...queue,status:'running',targetMessageId:latest,configKey,failedFingerprint:null,deferredLatest:null,failures:changed?0:queue.failures,error:null,retryAt:null,updatedAt:now()};
          this.db.put('summaryQueues',working);change();
          const output=await query(job.snapshot,config);
          // The project may be deleted during the query; a late result must not revive it.
          if(!this.db.get('projects',queue.projectId))return;
          this.db.transaction(()=>{
            this.accept(job.id,output);
            this.db.put('summaryQueues',{...working,status:'queued',failures:0,timeoutSegment:null,skipCursor:null,updatedAt:now()});
          });
        } catch(error) {
          if(!this.db.get('projects',queue.projectId))return;
          if(job && isMessage(error.message,'conversationOrganizer.conversationOrganizingYieldedWorkTask')) {
            this.db.put('summaryJobs',{...job,status:'interrupted',error:error.message,updatedAt:now()});
            this.db.put('summaryQueues',{...queue,status:'queued',targetMessageId:latest,configKey,failedFingerprint:null,deferredLatest:null,error:null,retryAt:new Date(Date.now()+5000).toISOString(),updatedAt:now()});
            change();return;
          }
          const message=String(error.message),timedOut=job && isTimeout(message);
          this.db.transaction(()=>{
            let segment=queue.timeoutSegment;
            if(timedOut) {
              const fingerprint=job.snapshot.fingerprint,attemptKey=timeoutAttemptKey(job);
              const count=(segment?.attemptKey===attemptKey?segment.count:0)+1;
              segment={fingerprint,attemptKey,throughMessageId:job.snapshot.delta.at(-1).id,count};
              if(count>=3) {
                if(this.skipTimedOut({...queue,targetMessageId:latest,configKey},{...job,error:message}))return;
                segment=null; // The source changed while the timed-out request was in flight.
              }
            } else if(segment) {
              // Keep the pinned source boundary for retry; an ordinary failure ends the timeout streak.
              segment={...segment,count:0};
            }
            if(job)this.fail(job.id,message);
            const sameBatch=job && queue.configKey===configKey && queue.failedFingerprint===job.snapshot.fingerprint;
            const failures=timedOut?0:Math.min(3,(changed&&!sameBatch?0:queue.failures||0)+1);
            this.db.put('summaryQueues',{...queue,status:'failed',targetMessageId:latest,configKey,timeoutSegment:segment||null,
              failures,failedFingerprint:timedOut?null:job?.snapshot.fingerprint||null,deferredLatest:null,error:message.slice(0,300),retryAt:new Date(Date.now()+((segment?.count||failures)<=1?60000:300000)).toISOString(),updatedAt:now()});
          });
        }
        change();return;
      }
    } finally {this.processing=false;}
  }
}
