import {randomUUID,createHash} from 'node:crypto';
import {giteeRepository} from './repository.mjs';
import {fastTurn,modelFast} from './fast-replies.mjs';
import {traditionalInput,traditionalAnswers,sentText} from './input-language.mjs';

/**
 * Takeover turns: the user continues one exact native CLI session from the Sessions page.
 * Home records each turn with its process events; the Worker resumes the same native ID in its original folder
 * and keeps one resident CLI per taken-over session where the CLI has a resident input mode.
 * No Task/Run, role rules, platform prompt or wb context is created or injected; the one addition is the short page
 * instructions (see PAGE_INSTRUCTIONS), sent once per session and version.
 */
export const NATIVE_TURN_RUNTIMES=['codex','claude','grok','agy'];
/** Resident processes: Codex app-server (thread/resume once, then turn/start), Claude and Agy stream-json input. Grok resumes per turn. */
export const NATIVE_RESIDENT_RUNTIMES=new Set(['codex','claude','agy']);
/** Images reach the model only where the adapter has a native image input. */
export const NATIVE_IMAGE_RUNTIMES=new Set(['codex','claude']);
/** CLIs that take a message into the reply that is running: resident Claude reads it at its next step, Codex through turn/steer. */
export const SUPPLEMENT_RUNTIMES=new Set(['codex','claude']);
export const NATIVE_IDLE_MS=30*60*1000;
/** What a Worker keeps for Home: at most this many reports and this much text (see NativeTurnRunner.post). */
const OUTBOX_ITEMS=20000,OUTBOX_BYTES=16*1024*1024,KEPT_REPORTS=new Set(['status','supplement','supplement_failed','question','question_resolved']);
/** A Home that does not confirm reports gives a lost device up after 4 minutes and expects its replies and idle CLIs stopped by then. */
const OLD_HOME_GRACE_MS=3*60*1000;
const idPattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
export const turnIdPattern=/^[a-zA-Z0-9-]{8,100}$/;
const ACTIVE=new Set(['queued','starting','running','waiting_user']);
const MAX_TEXT=60000,MAX_PROMPT=12000,MAX_EVENTS=400,MAX_EVENT_TEXT=8000;
const MAX_EVENT_BYTES=128*1024,MAX_ITEM_BYTES=24*1024;
const now=()=>new Date().toISOString();
const sessionKey=(nodeId,runtime,sessionId)=>`${nodeId}/${runtime}/${sessionId}`;
/** Queue position: the order the user dragged to, otherwise the time it was sent. */
export const NATIVE_CAPACITY_RETRY_MS=30000;
/** How long after a reply its idle process certainly still stands: less than NATIVE_IDLE_MS by more than a report can be late on a live connection. */
const SETTLED_MS=NATIVE_IDLE_MS-5*60*1000;
const queueRank=turn=>Number.isFinite(turn.queueRank)?turn.queueRank:(Date.parse(turn.createdAt)||0);
/** Control turns: a compaction request, or the slash command that changes a resident Claude's model or effort in place. */
const CONTROLS=new Set(['compact','model','effort']);
/**
 * Page instructions, delivered like a group chat's role instructions: once per native session and version, as a block in
 * front of the first prompt this page sends (the page hides system-reminder blocks), never again until the text changes.
 * A nudge, not a rule: the page shows the model's questions as cards, so prefer asking to guessing.
 */
// The tools part goes to every page-driven CLI; the question-card part only to the CLIs whose question tool the page shows.
const PAGE_TOOLS='Workbench also keeps one platform memory shared by every project, device and CLI (environment, accounts and secrets, lessons, procedures); search it in the shell with `wb memory search WORDS` when the environment, accounts or earlier pitfalls matter. To look at or change files on another device (for example a local service\'s logs), use `wb device ls`, `wb device read` and `wb device write` (see `wb help`; how far it reaches is set in the session settings), rather than asking for copies, and where `wb device ls` shows run=yes, run commands there with `wb device run`; to read a project\'s group chat, use `wb history --project NAME`, and `wb history --tasks` lists the chat tasks still open in every project. To show the user a page, give a previewable URL or HTML file path rather than only a screenshot; see `wb help preview`.';
export const PAGE_INSTRUCTIONS='This session is now also driven from a Workbench page, which shows AskUserQuestion / request_user_input as a card with options and a free-text field. When a requirement is unclear or a choice belongs to the user, prefer asking with that tool over guessing or listing the options as plain text. Keep questions short, with a few options and the recommended one marked. '+PAGE_TOOLS;
export const PAGE_INSTRUCTIONS_VERSION=createHash('sha256').update(PAGE_INSTRUCTIONS).digest('hex').slice(0,16);
const TOOL_INSTRUCTIONS='This session is now also driven from a Workbench page. '+PAGE_TOOLS;
const PAGE_INSTRUCTION_SETS={claude:PAGE_INSTRUCTIONS,codex:PAGE_INSTRUCTIONS,grok:TOOL_INSTRUCTIONS,agy:TOOL_INSTRUCTIONS};
/** The page instructions a runtime gets, with their version (a hash of the text), or null. */
/**
 * The page instructions of a session, with its project's notes when it belongs to a project. The version covers both, so
 * an edit of the notes is sent once with the next turn and an unchanged text is not sent again. Once a session has had
 * notes, an emptied one says so (`notes: 'removed'`), so the old notes do not linger as if they still held.
 */
export function sessionInstructions(runtime,notes='',delivered=null){
 const page=pageInstructionsFor(runtime);
 if(!page)return null;
 const variant=(extra,notes)=>{const text=`${page.text}\n\n${extra}`;return {version:createHash('sha256').update(text).digest('hex').slice(0,16),text,notes};};
 // The block sits inside a system-reminder: the notes cannot close it early.
 if(notes)return variant(`${sentText('minimal.projectNotes')}\n${traditionalInput(notes).replace(/<(\/?system-reminder)/gi,'\\u003c$1')}`,'notes');
 // The removal is said once: it stands while it is what the session has, and a later page text goes without it.
 const removed=variant(sentText('minimal.projectNotesRemoved'),'removed');
 if(delivered?.notes==='notes'||(delivered?.notes==='removed'&&delivered.version===removed.version))return removed;
 return page;
}
export const pageInstructionsFor=runtime=>{const text=PAGE_INSTRUCTION_SETS[runtime];return text?{version:text===PAGE_INSTRUCTIONS?PAGE_INSTRUCTIONS_VERSION:createHash('sha256').update(text).digest('hex').slice(0,16),text}:null;};
/** The prompt a CLI receives: the page instructions block (when this turn carries it), then the person's words. */
export const withPageInstructions=(prompt,instructions)=>instructions?.text?`<system-reminder>\nWorkbench page instructions, version ${instructions.version}:\n${instructions.text}\n</system-reminder>\n\n${prompt}`:prompt;
const EFFORTS=new Set(['none','minimal','low','medium','high','xhigh','max','ultra','auto','default']);
const modelPattern=/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
export function nativeSettingsKey(nodeId,runtime,sessionId){return `settings:${sessionKey(nodeId,runtime,sessionId)}`;}
/** Only the live request can contain secret input. The page and history just need a filled marker. */
function savedAnswers(question,answers){
 const secret=new Set(question.questions.filter(item=>item.secret).map(item=>String(item.id)));
 return Object.fromEntries(Object.entries(answers||{}).map(([id,value])=>[id,secret.has(id)?['(filled)']:value]));
}
/** Older Homes may already have saved an unconfirmed answer. Ask again instead of replaying it or a marker. */
function reopenPrivateQuestion(turn){
 const q=turn.question;
 if(!q?.answered||q.skip===true||!q.questions.some(item=>item.secret))return turn;
 const {answers,answered,sent,skip,...pending}=q;
 return {...turn,question:pending};
}
const clip=value=>typeof value==='string'&&value.length>MAX_EVENT_TEXT?`${value.slice(0,MAX_EVENT_TEXT)}…`:value;
/** Tool snapshots are bounded field by field; the page renders them with the group-chat live-scene projection. */
function boundedItem(item){if(!item||typeof item!=='object')return item;const next={};for(const[rawKey,value]of Object.entries(item).slice(0,16)){const key=rawKey.slice(0,80);let bounded=value;if(typeof value==='string')bounded=clip(value);else if(value&&typeof value==='object'){const json=JSON.stringify(value);bounded=json.length>MAX_EVENT_TEXT?clip(json):value;}if(Buffer.byteLength(JSON.stringify({...next,[key]:bounded}))>MAX_ITEM_BYTES){next.outputTruncated=true;continue;}next[key]=bounded;}return next;}

/** Filter indexed records before parsing history bodies; polling one session never materializes other sessions. */
export function nativeTurnRows(db,{nodeId,runtime,sessionId,clientTurnId,active=false,limit=50}={}){
 const clauses=["kind='nativeTurns'"],params=[];
 for(const [key,value]of Object.entries({nodeId,runtime,sessionId,clientTurnId}))if(value!==undefined){clauses.push(`json_extract(data,'$.${key}')=?`);params.push(value);}
 if(active)clauses.push("json_extract(data,'$.status') IN ('queued','starting','running','waiting_user','stopping')");
 return db.db.prepare(`SELECT data FROM records WHERE ${clauses.join(' AND ')} ORDER BY rowid DESC LIMIT ?`).all(...params,limit).map(r=>JSON.parse(r.data));
}

/** The same turns as nativeTurnRows, newest first, without parsing their bodies. */
export function nativeTurnIds(db,{nodeId,runtime,sessionId,limit=50}){
 return db.db.prepare("SELECT id FROM records WHERE kind='nativeTurns' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.runtime')=? AND json_extract(data,'$.sessionId')=? ORDER BY rowid DESC LIMIT ?").all(nodeId,runtime,sessionId,limit).map(r=>r.id);
}

/** Pure reducer shared by Home and tests: ordered process events plus a reply text and coarse phase. */
export function applyNativeTurnEvent(turn,event){
 if(!turn||!event)return turn;
 const ended=!ACTIVE.has(turn.status)&&turn.status!=='stopping';
 // Replayed acceptance may arrive after disconnect expiry; record only this monotonic fact, never reopen a terminal turn.
 if(ended)return event.kind==='status'&&event.inputDeliveryState==='accepted'&&turn.inputDeliveryState!=='accepted'?{...turn,inputDeliveryState:'accepted',updatedAt:now()}:turn;
 const next={...turn,updatedAt:now()},events=[...(turn.events||[])];
 const push=(type,payload)=>{const prior=events.at(-1);
  // Adjacent text deltas are merged into one event, so long replies stay within the bounded event list.
  if(type==='text'&&prior?.type==='text'&&prior.payload.messageId===payload.messageId)events[events.length-1]={...prior,payload:{...payload,text:(prior.payload.text+payload.text).slice(-MAX_EVENT_TEXT)}};
  else events.push({seq:(prior?.seq||0)+1,type,payload:type==='text'?{...payload,text:payload.text.slice(-MAX_EVENT_TEXT)}:payload,createdAt:now()});
  if(events.length>MAX_EVENTS)events.splice(0,events.length-MAX_EVENTS);};
 const identity=typeof event.messageId==='string'&&event.messageId.length<=200?{messageId:event.messageId}:{};
 if(event.kind==='text'&&typeof event.text==='string'){next.live=((next.live||'')+event.text).slice(-MAX_TEXT);if(identity.messageId)next.liveMessageId=identity.messageId;push('text',{text:event.text,...identity});next.phase='replying';}
 if(event.kind==='message'&&typeof event.text==='string'&&event.text.trim()&&event.aggregate){push('message',{text:clip(event.text),phase:event.phase||null,aggregate:true});}
 if(event.kind==='message'&&typeof event.text==='string'&&event.text.trim()&&!event.aggregate){
  const parts=[...(next.parts||[])],ids=[...(next.partMessageIds||parts.map(()=>null))],index=identity.messageId?ids.indexOf(identity.messageId):-1;
  if(index>=0)parts[index]=event.text.slice(-MAX_TEXT);else{parts.push(event.text.slice(-MAX_TEXT));ids.push(identity.messageId||null);}
  while(parts.length>20||parts.length>1&&parts.join('\n\n').length>MAX_TEXT){parts.shift();ids.shift();}
  next.parts=parts;if(identity.messageId||next.partMessageIds)next.partMessageIds=ids;
  if(!identity.messageId||!next.liveMessageId||identity.messageId===next.liveMessageId){next.live='';delete next.liveMessageId;}
  push('message',{text:clip(event.text),phase:event.phase||null,...identity});next.phase='replying';
 }
 if(['text','message'].includes(event.kind))next.text=[...(next.parts||[]),next.live].filter(Boolean).join('\n\n').slice(-MAX_TEXT);
 // The latest context snapshot of the native session is kept on the turn, not in its event list.
 if(event.kind==='context_usage'&&event.sample&&typeof event.sample==='object')next.contextUsage={...event.sample};
 // The CLI's question to the user waits on the turn (not in its event list) until the page answers or the CLI withdraws it.
 if(event.kind==='question'&&event.id&&Array.isArray(event.questions)&&event.questions.length){next.question={id:String(event.id),questions:event.questions.slice(0,8),askedAt:now()};next.status='waiting_user';next.phase='waiting';}
 // An answer given on the page stays in the event list, where the page splits the reply into the part before it and after it.
 if(event.kind==='question_resolved'&&next.question?.answered&&(!event.id||next.question.id===String(event.id))){const q=next.question;
  const answers=savedAnswers(q,q.answers);
  push('answer',{questionId:q.id,questions:q.questions.map(item=>({id:item.id,question:String(item.question||'').slice(0,2000),...(item.secret?{secret:true}:{})})),answers,skip:q.skip===true});}
 if(event.kind==='question_resolved'){if(next.question&&(!event.id||next.question.id===String(event.id))){delete next.question;if(next.status==='waiting_user')next.status='running';if(next.phase==='waiting')next.phase='working';}}
 if(event.kind==='tool'&&event.item){push('tool',{text:clip(String(event.text||'')),item:boundedItem(event.item)});next.phase=['completed','failed'].includes(event.item.status)?'working':'tool';next.toolName=String(event.item.name||event.item.command||event.item.tool||event.item.title||event.item.type||event.text||'').slice(0,200);}
 // Subagents and background shells of the turn sit on it (not in its event list): start on Home's clock, as the turn's own time is,
 // the run time measured on the device; later events of one task fill in what it is doing now and how it ended.
 if(event.kind==='task'&&event.task?.id){
  const tk=event.task,id=String(tk.id).slice(0,80),tasks=[...(next.tasks||[])],i=tasks.findIndex(x=>x.id===id),str=(v,n)=>typeof v==='string'?v.slice(0,n):undefined;
  // One carried over from an earlier turn keeps its device-measured age, so its time counts from when it really started.
  if(i<0&&tk.status==='running'&&['agent','shell'].includes(tk.kind))tasks.push({id,kind:tk.kind,description:str(tk.description,200)||'',agentType:str(tk.agentType,80)||'',...(str(tk.model,80)?{model:str(tk.model,80)}:{}),status:'running',
   startedAt:tk.earlier&&Number.isFinite(tk.elapsedMs)&&tk.elapsedMs>=0?new Date(Date.now()-tk.elapsedMs).toISOString():now(),...(tk.earlier===true?{earlier:true}:{})});
  else if(i>=0&&tasks[i].status==='running'){const x={...tasks[i]};
   if(typeof tk.activity==='string')x.activity=str(tk.activity,200);if(Number.isFinite(tk.toolUses))x.toolUses=tk.toolUses;if(str(tk.model,80))x.model=str(tk.model,80);
   if(['completed','failed','stopped'].includes(tk.status)){x.status=tk.status;x.endedAt=now();if(Number.isFinite(tk.durationMs)&&tk.durationMs>=0)x.durationMs=tk.durationMs;}
   tasks[i]=x;}
  // At most 20 rows; finished ones leave first (oldest first), a running one only if all are running.
  while(tasks.length>20){const j=tasks.findIndex(x=>x.status!=='running');tasks.splice(j<0?0:j,1);}
  next.tasks=tasks;
 }
 // A queued message the user added to this reply while it ran: the page draws it as the user's message at this point of the reply.
 if(event.kind==='supplement'&&typeof event.text==='string')push('supplement',{turnId:String(event.turnId||''),text:clip(event.text),attachments:(event.attachments||[]).slice(0,6).map(({id,name,mime,size})=>({id,name,mime,size}))});
 if(event.kind==='log'&&typeof event.text==='string'){push('log',{text:clip(event.text)});if(event.thinking)next.phase='thinking';}
 if(event.kind==='status'){
  // Input acceptance is independent of the task outcome; a later failure cannot undo delivery.
  if(next.inputDeliveryState!=='accepted'&&['accepted','not_delivered'].includes(event.inputDeliveryState))next.inputDeliveryState=event.inputDeliveryState;
  if(next.runtime==='claude'&&next.inputDeliveryState==='not_delivered'&&['refused','discarded','cancelled'].includes(event.inputRejection))next.inputRejection=event.inputRejection;
  if(event.status&&!(turn.status==='stopping'&&ACTIVE.has(event.status)))next.status=event.status;
  if(event.status==='starting')next.phase='starting';
  if(event.status==='running'&&!next.phase)next.phase='thinking';
  if(event.status==='waiting_user')next.phase='waiting';
  if(event.status&&event.status!=='waiting_user'&&next.question)delete next.question;
  if(event.resident!==undefined)next.resident=Boolean(event.resident);
  if(event.error){next.error=String(event.error).slice(0,2000);push('error',{text:next.error});}
  if(['succeeded','failed','interrupted'].includes(next.status)){next.endedAt=next.endedAt||now();next.phase=null;
   // A parent ending is not evidence that its background child completed or stopped. Freeze the observation, not the outcome.
   if(next.tasks?.some(x=>x.status==='running'))next.tasks=next.tasks.map(x=>x.status==='running'?{...x,status:'unknown',endedAt:next.endedAt}:x);}
 }
 let bytes=2;next.events=[];for(let i=events.length-1;i>=0;i--){const size=Buffer.byteLength(JSON.stringify(events[i]))+1;if(bytes+size>MAX_EVENT_BYTES)break;bytes+=size;next.events.unshift(events[i]);}return next;
}

/** Locate complete saved reply parts in the already bounded text field; no body is duplicated in the API payload. */
export function nativeReplyRanges(turn) {
 const parts=turn.parts||[],ids=turn.partMessageIds||[],text=turn.text||'';
 const whole=[...parts,turn.live].filter(Boolean).join('\n\n');
 if(!parts.length||!text||!whole.endsWith(text))return [];
 const legacy=(turn.events||[]).filter(e=>e.type==='message'&&e.payload?.text&&!e.payload.messageId&&!e.payload.aggregate);
 const anonymous=parts.filter((body,i)=>body&&!ids[i]).length;let legacyIndex=legacy.length-anonymous,offset=0;
 const trimmed=whole.length-text.length,ranges=[];
 for(let i=0;i<parts.length;i++){
  const body=parts[i];if(!body)continue;const messageId=ids[i],event=messageId?null:legacy[legacyIndex++],start=offset-trimmed;
  if(body&&start>=0&&start+body.length<=text.length&&(messageId||event))ranges.push({...(messageId?{messageId}:{seq:event.seq}),offset:start,length:body.length});
  if(body)offset+=body.length+2;
 }
 return ranges;
}

export function nativeTurnView(turn){
 const {prompt,text,status,error,id,runtime,sessionId,nodeId,createdAt,endedAt,clientTurnId,events,phase,toolName,attachments,resident,control,contextUsage,steer,queueRank,withdrawn,question,disconnectedAt,tasks,waitingReason,deferReason,supplementOf,mergedInto}=turn;
 return {id,clientTurnId,nodeId,runtime,sessionId,prompt,text:text||'',replyRanges:nativeReplyRanges(turn),status,phase:phase||null,toolName:toolName||null,error:error||null,createdAt,endedAt:endedAt||null,events:events||[],
  attachments:(attachments||[]).map(({id,name,mime,size})=>({id,name,mime,size})),resident:Boolean(resident),control:control||null,contextUsage:contextUsage||null,steer:Boolean(steer),...(Number.isFinite(queueRank)?{queueRank}:{}),...(withdrawn?{withdrawn:true}:{}),...(question?{question:question.answers?{...question,answers:savedAnswers(question,question.answers)}:question}:{}),...(disconnectedAt?{disconnectedAt}:{}),...(tasks?.length?{tasks}:{}),...(waitingReason?{waitingReason}:{}),...(deferReason?{deferReason}:{}),...(supplementOf?{supplementing:true}:{}),...(supplementOf&&turn.withdrawing?{withdrawing:true}:{}),...(mergedInto?{mergedInto}:{})};
}

/** Home side: validation, idempotent creation, occupancy checks, attachment binding and event intake. */
export class NativeTurnsHome{
 constructor({db,send,online,change,output=()=>{},onTurn=()=>{},assertIdle,attachments=null,leases=null,gitCredential=null,fsFenced=()=>false,projectNotesFor=()=>''}){Object.assign(this,{db,send,online,change,output,onTurn,assertIdle,attachments,leases,gitCredential,fsFenced,projectNotesFor});
  // Every write of a turn gets the next number, so a page that has read the session once is sent only the turns written since.
  this.settled=new Map();this.epoch=randomUUID().slice(0,8);this.writes=0;this.written=new Map();db.addRecordListener?.((kind,id)=>{if(kind==='nativeTurns')this.written.set(id,++this.writes);});
  db.db.exec(`CREATE INDEX IF NOT EXISTS native_capacity_wait ON records(json_extract(data,'$.nodeId'),json_extract(data,'$.runtime'),json_extract(data,'$.sessionId'))
    WHERE kind='nativeTurns' AND json_extract(data,'$.status')='waiting' AND json_extract(data,'$.waitingReason')='device_capacity'`);
  db.db.exec("CREATE INDEX IF NOT EXISTS native_turn_session ON records(json_extract(data,'$.nodeId'),json_extract(data,'$.runtime'),json_extract(data,'$.sessionId')) WHERE kind='nativeTurns'; CREATE INDEX IF NOT EXISTS native_turn_client ON records(json_extract(data,'$.clientTurnId')) WHERE kind='nativeTurns';");
  // Sidebar reads must not parse finished turns' event bodies on every workspace refresh.
  db.db.exec("CREATE INDEX IF NOT EXISTS native_turn_active ON records(id) WHERE kind='nativeTurns' AND json_extract(data,'$.status') IN ('starting','running','stopping')");
  // The left list also marks a session whose turn waits for the user's answer.
  db.db.exec("CREATE INDEX IF NOT EXISTS native_turn_live ON records(id) WHERE kind='nativeTurns' AND json_extract(data,'$.status') IN ('starting','running','waiting_user','stopping')");
 }
 static owner(nodeId){return `native:${nodeId}`;}
 list(nodeId,runtime,sessionId){return this.views(nativeTurnRows(this.db,{nodeId,runtime,sessionId}));}
 /** Newest first in, oldest first out; what goes beyond 2 MB in total keeps its place without its events. */
 views(rows){let bytes=0;return rows.map(t=>{let view=nativeTurnView(t);bytes+=Buffer.byteLength(JSON.stringify(view));if(bytes>2*1024*1024)view={...view,events:[],text:view.text.slice(-4000),replyRanges:[],truncated:true};return view;}).reverse();}
 /**
  * The session's turns for the page. With the cursor of an earlier read of this Home process: `order` names every turn the full
  * list would hold, `items` carries only those written since; the page keeps the others. Without one, or after a restart: all.
  */
 read(nodeId,runtime,sessionId,since=null){
  const cursor=`${this.epoch}.${this.writes}`,known=typeof since==='string'&&since.startsWith(`${this.epoch}.`)?Number(since.slice(this.epoch.length+1)):NaN;
  if(!Number.isSafeInteger(known)||known<0||known>this.writes)return {items:this.list(nodeId,runtime,sessionId),cursor};
  const ids=nativeTurnIds(this.db,{nodeId,runtime,sessionId});
  return {items:this.views(ids.filter(id=>(this.written.get(id)||0)>known).map(id=>this.db.get('nativeTurns',id))),order:ids.reverse(),cursor};
 }
 active(nodeId,runtime,sessionId){return nativeTurnRows(this.db,{nodeId,runtime,sessionId,active:true,limit:1})[0];}
 process(nodeId,runtime,sessionId){const p=this.db.get('nativeTakeovers',sessionKey(nodeId,runtime,sessionId));return this.leases&&p?.leaseId?this.leases.held(p.leaseId):p?.status==='open';}
 /**
  * The last reply of this session ended well on the present connection, not long ago, and left its process waiting under this
  * very lease: the next message may go to it without asking the device first. The Worker still checks the lease and the process
  * before any input, and turns the message away if either is gone.
  */
 readyForNext(nodeId,runtime,sessionId,leaseId){
  const last=this.settled.get(sessionKey(nodeId,runtime,sessionId));
  return last?.leaseId===leaseId&&Date.now()-last.at<SETTLED_MS&&!this.active(nodeId,runtime,sessionId);
 }
 /** What was known of a device's processes ends with its connection. */
 unsettle(nodeId){for(const key of this.settled.keys())if(key.startsWith(`${nodeId}/`))this.settled.delete(key);}
 /** A finished turn is not permission to reuse an exiting process; only its matching lease closure releases the queue. */
 waitsForExit(nodeId,runtime,sessionId){const p=this.db.get('nativeTakeovers',sessionKey(nodeId,runtime,sessionId));return p?.status==='retiring'&&this.process(nodeId,runtime,sessionId);}
 /** Model and effort chosen on the Sessions page for this native session; they ride on every turn message. */
 settings(nodeId,runtime,sessionId){const s=this.db.get('nativeSessionSettings',nativeSettingsKey(nodeId,runtime,sessionId));return {model:s?.model||null,effort:s?.effort||null,fast:typeof s?.fast==='boolean'?s.fast:null,hostingAccountId:s?.hostingAccountId||null,repoUrl:s?.repoUrl||null,accountOptOut:s?.hostingAccountId===null,remoteChecked:s?.remoteChecked===true,updatedAt:s?.updatedAt||null};}
 /** The session's repository remote, remembered so a turn can match a hosting account without asking the device again. */
 rememberRemote(nodeId,runtime,sessionId,repoUrl){
  const key=nativeSettingsKey(nodeId,runtime,sessionId),current=this.db.get('nativeSessionSettings',key)||{},value=typeof repoUrl==='string'&&repoUrl.trim()?repoUrl.trim().slice(0,300):null;
  if(current.remoteChecked&&(current.repoUrl||null)===value)return value;
  const next={...current,id:key,nodeId,runtime,sessionId,repoUrl:value,remoteChecked:true,updatedAt:now()};
  // An account picked for an earlier remote no longer fits once the folder points elsewhere; an opt-out (null) stays.
  if(current.hostingAccountId&&current.repoUrl&&current.repoUrl!==value)delete next.hostingAccountId;
  this.db.put('nativeSessionSettings',next);return value;
 }
 /**
  * One field per call. Claude applies a change in place through a /model or /effort turn; Codex and Grok take it on the next
  * turn; a resident Agy must restart, so its takeover is released and the next message starts it with the new flags.
  */
 saveSettings(nodeId,worker,body){
  const {runtime,sessionId}=body||{};
  this.assertExecutable?.({nodeId,runtime,sessionId});
  if(!NATIVE_TURN_RUNTIMES.includes(runtime))throw Error('Unsupported CLI');
  if(!idPattern.test(sessionId||''))throw Error('Invalid native session ID');
  // The page sends the model it shows along with this choice; that is not a model change.
  if('fast' in body)return this.saveFast(nodeId,worker,body);
  const field='model' in body?'model':'effort' in body?'effort':'hostingAccountId' in body?'hostingAccountId':null;
  if(!field)throw Error('Nothing to change');
  const value=body[field]===null||body[field]===''?null:String(body[field]);
  if(field==='hostingAccountId'){
   // The account must exist and match the repository's host; the URL is remembered so a turn can resolve the credential.
   const repoUrl=typeof body.repoUrl==='string'&&body.repoUrl.trim()?body.repoUrl.trim().slice(0,300):null;
   if(value!==null){const account=this.db.get('hostingAccounts',value);if(!account)throw Error('Hosting account not found');if(!repoUrl)throw Error('The repository remote URL is unknown; refresh the Git card first');const remote=giteeRepository(repoUrl);if(!remote||remote.provider!==account.provider)throw Error('The account provider does not match the repository host');}
   const key=nativeSettingsKey(nodeId,runtime,sessionId),current=this.db.get('nativeSessionSettings',key)||{};
   const saved=this.db.put('nativeSessionSettings',{...current,id:key,nodeId,runtime,sessionId,hostingAccountId:value,repoUrl:value?repoUrl:current.repoUrl||repoUrl,updatedAt:now()});
   this.change();return {...this.settings(nodeId,runtime,sessionId),applied:'next_turn',updatedAt:saved.updatedAt};
  }
  if(value!==null&&(field==='model'?!modelPattern.test(value):!EFFORTS.has(value)))throw Error(field==='model'?'Invalid model':'Invalid reasoning effort');
  const runtimeInfo=(worker?.runtimes||[]).find(r=>r.type===runtime),models=runtimeInfo?.models||[];
  if(value!==null&&field==='model'&&models.length&&!models.some(m=>m.id===value))throw Error('Model is not available on this device');
  // A stale browser must not restart a busy resident CLI or save a setting that admission rejects.
  if(this.active(nodeId,runtime,sessionId))throw Error('This session is still replying; wait or stop it first');
  return this.db.transaction(()=>{
  const key=nativeSettingsKey(nodeId,runtime,sessionId),current=this.db.get('nativeSessionSettings',key)||{};
  const saved=this.db.put('nativeSessionSettings',{...current,id:key,nodeId,runtime,sessionId,[field]:value,updatedAt:now()});
  let applied='next_turn';
  if(this.process(nodeId,runtime,sessionId)){
   if(runtime==='claude'&&value!==null){this.create(nodeId,worker,{runtime,sessionId,clientTurnId:randomUUID(),text:`/${field} ${value}`,control:field});applied='in_place';}
   else if(runtime==='agy'){this.release(nodeId,{runtime,sessionId});applied='restart';}
  }
  this.change();return {model:saved.model||null,effort:saved.effort||null,updatedAt:saved.updatedAt,applied};
  });
 }
 /** Fast replies on or off, from the next message on; unlike a model change it is accepted while a reply runs. */
 saveFast(nodeId,worker,{runtime,sessionId,fast,model=null}){
  if(typeof fast!=='boolean')throw Error('Invalid fast setting');
  if(fast&&worker?.capabilities?.fastReplies!==1)throw Error('Upgrade this Worker to use fast replies');
  const key=nativeSettingsKey(nodeId,runtime,sessionId),current=this.db.get('nativeSessionSettings',key)||{};
  const used=current.model||(typeof model==='string'&&modelPattern.test(model)?model:null),info=modelFast(worker,runtime,used);
  if(fast&&!info&&(used||runtime!=='codex'))throw Error('This model has no fast replies');
  // Grok's fast option is another model: the one it stands in for is remembered, so turning it off returns to it.
  this.db.put('nativeSessionSettings',{...current,id:key,nodeId,runtime,sessionId,fast,...(info?.model&&!current.model?{model:used}:{}),updatedAt:now()});
  this.change();return {...this.settings(nodeId,runtime,sessionId),applied:'next_turn'};
 }
 create(nodeId,worker,body,{gitCredential=null}={}){
  const {runtime,sessionId,clientTurnId,attachmentIds=[],relay=null,guest=false}=body||{};let {text='',control=null}=body||{};
  this.assertExecutable?.({nodeId,runtime,sessionId});
  if(!NATIVE_TURN_RUNTIMES.includes(runtime))throw Error('Unsupported CLI');
  if(!idPattern.test(sessionId||''))throw Error('Invalid native session ID');
  if(!turnIdPattern.test(clientTurnId||''))throw Error('Invalid takeover message ID');
  if(control!==null&&!CONTROLS.has(control))throw Error('Unsupported control');
  if(control==='compact'){if(!['claude','codex'].includes(runtime))throw Error('This CLI cannot compact its context here');text=runtime==='claude'?'/compact':'';if(attachmentIds?.length)throw Error('A compaction carries no attachments');}
  // A model or effort control is exactly its own command; it cannot carry another one (such as /clear) past the checks below.
  else if(control!==null&&(typeof text!=='string'||!new RegExp(`^/${control} [^\\s]+$`).test(text)||attachmentIds?.length))throw Error('Invalid control message');
  else if(typeof text!=='string'||(!text.trim()&&!attachmentIds?.length))throw Error('Enter a message');
  // /clear (alias /reset, /new) gives the resident Claude another session ID, which this conversation can no longer follow.
  if(runtime==='claude'&&control===null&&/^\/(clear|reset|new)(\s|$)/i.test(text.trimStart()))throw Error('Clearing the context starts another session; start a new session here instead');
  if(text.length>MAX_PROMPT)throw Error('Message is too long for a takeover turn');
  const prior=nativeTurnRows(this.db,{clientTurnId,limit:1})[0];
  if(prior){if(prior.nodeId!==nodeId||prior.runtime!==runtime||prior.sessionId!==sessionId||prior.prompt!==text||(prior.control||null)!==control||JSON.stringify((prior.attachments||[]).map(a=>a.id))!==JSON.stringify(attachmentIds||[]))throw Error('Takeover message ID was already used');return nativeTurnView(prior);}
  const items=attachmentIds?.length?this.attachments.resolve(NativeTurnsHome.owner(nodeId),attachmentIds):[];
  if(items.some(item=>item.mime.startsWith('image/'))&&!NATIVE_IMAGE_RUNTIMES.has(runtime))throw Error('This CLI cannot receive images in a takeover; send files or use iTerm');
  if(worker?.capabilities?.nativeTurns!==3)throw Error('Upgrade this Worker to take over native sessions');
  if(!this.online(nodeId))throw Error('Device offline or not connected');
  const turn={id:randomUUID(),clientTurnId,nodeId,runtime,sessionId,prompt:text,text:'',events:[],attachments:items,status:'waiting',phase:null,createdAt:now(),updatedAt:now(),...(control?{control}:{}),...(relay?{relay}:{}),...(guest?{guest:true}:{})};
  // A message sent while the session is replying waits in Home's queue, like a queued group-chat message; it starts when the reply ends.
  const waiting=this.waiting(nodeId,runtime,sessionId);
  if(this.active(nodeId,runtime,sessionId)||this.waitsForExit(nodeId,runtime,sessionId)||waiting.length||this.queueState(nodeId,runtime,sessionId).paused){
   // A same-millisecond send must follow the user's reordered ranks, not fall back between them by its timestamp.
   turn.queueRank=Math.max(Date.parse(turn.createdAt),...waiting.map(t=>queueRank(t)+1));
   this.db.put('nativeTurns',turn);this.onTurn(turn);this.change();void this.pump(nodeId,runtime,sessionId);return nativeTurnView(turn);
  }
  const sent=this.dispatch(turn,{gitCredential});this.onTurn(sent);return nativeTurnView(sent);
 }
 /** Reserve the resident process and hand the turn to the Worker; the only place a turn leaves the queue. */
 dispatch(turn,{gitCredential=null}={}){
  if(this.fsFenced(turn.nodeId)){const waiting={...turn,status:'waiting',waitingReason:'device_capacity',deferReason:'fs_stalled'};this.db.put('nativeTurns',waiting);this.change();return waiting;}
  const {nodeId,runtime,sessionId}=turn,key=sessionKey(nodeId,runtime,sessionId),previous=this.db.get('nativeTakeovers',key);
  this.assertExecutable?.({nodeId,runtime,sessionId});
  const lease=this.leases?.reserve({nodeId,runtime,sessionId,previous});
  if(!this.leases)this.assertIdle({runtime,sessionId});
  const handoff=turn.control?null:this.handoffFor?.({nodeId,runtime,sessionId});
  // A message whose supplement did not settle before its reply ended (a stop) starts as its own turn.
  // A turn sent again (deferred by a full device) decides its instructions afresh, never keeping the first send's.
  const {supplementOf:_supplement,withdrawing:_withdrawing,instructionsVersion:_version,instructionsNotes:_notes,instructionsAt:_at,...base}=turn,started={...base,status:'queued',phase:'queued',waitingReason:null,deferReason:null,updatedAt:now(),...(handoff?{handoffId:handoff.id}:{})};
  this.db.put('nativeTurns',started);
  this.db.put('nativeTakeovers',{id:key,nodeId,runtime,sessionId,status:'open',...(lease?{leaseId:lease.leaseId}:{}),updatedAt:now()});
  const settings=this.settings(nodeId,runtime,sessionId);
  // The first page turn of a session (or the first after the instructions changed) carries them; a control turn never does.
  const record=this.db.get('nativePageInstructions',key),pageInstructions=sessionInstructions(runtime,this.projectNotesFor({nodeId,runtime,sessionId}),record),delivered=record?.version===pageInstructions?.version;
  // An older Worker would drop them unseen; it gets none, and nothing is marked delivered.
  const capable=this.db.get('workers',nodeId)?.capabilities?.nativePageInstructions===1;
  const instructions=capable&&!delivered&&!turn.control&&pageInstructions?{version:pageInstructions.version,text:pageInstructions.text}:null;
  if(instructions)this.db.put('nativeTurns',{...started,instructionsVersion:instructions.version,instructionsAt:now(),...(pageInstructions.notes?{instructionsNotes:pageInstructions.notes}:{})});
  this.send(nodeId,{type:'native_turn',id:turn.id,deferCapacity:true,runtime,sessionId,prompt:turn.prompt,...(instructions?{instructions}:{}),...(handoff?{handoff}:{}),attachments:turn.attachments||[],...(settings.model?{model:settings.model}:{}),...(settings.effort?{effort:settings.effort}:{}),...fastTurn(this.db.get('workers',nodeId),runtime,settings.model,settings.fast),...(turn.control?{control:turn.control}:{}),...(gitCredential?{gitCredential}:{}),...(lease||{})});
  this.change();return started;
 }
 /** Queued turns of one session: a steered message first, then in the order the user arranged (by default, the order they were sent). */
 waiting(nodeId,runtime,sessionId){
  return this.db.db.prepare("SELECT data FROM records WHERE kind='nativeTurns' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.runtime')=? AND json_extract(data,'$.sessionId')=? AND json_extract(data,'$.status')='waiting' ORDER BY rowid").all(nodeId,runtime,sessionId).map(r=>JSON.parse(r.data))
   .sort((a,b)=>Number(Boolean(b.steer))-Number(Boolean(a.steer))||String(a.steerAt||'').localeCompare(String(b.steerAt||''))||queueRank(a)-queueRank(b));
 }
 /** A paused queue keeps its messages after the reply ends; it only exists while something waits, so an emptied queue un-pauses itself. */
 queueState(nodeId,runtime,sessionId){
  const key=sessionKey(nodeId,runtime,sessionId),stored=this.db.get('nativeQueues',key);if(!stored?.paused)return {paused:false};
  if(!this.waiting(nodeId,runtime,sessionId).length){this.db.remove('nativeQueues',key);return {paused:false};}
  return {paused:true};
 }
 /** Pause or resume a session's queue, or store the order the user dragged its waiting messages into. */
 setQueue(nodeId,body){
  const {runtime,sessionId,paused,order}=body||{};
  if(!NATIVE_TURN_RUNTIMES.includes(runtime))throw Error('Unsupported CLI');
  if(!idPattern.test(sessionId||''))throw Error('Invalid native session ID');
  if(typeof paused!=='boolean'&&!Array.isArray(order))throw Error('Nothing to change');
  this.db.transaction(()=>{
   if(Array.isArray(order)){
    // The order must name exactly the messages still waiting (a steered one already goes first); a stale page refreshes instead.
    const waiting=this.waiting(nodeId,runtime,sessionId).filter(t=>!t.steer),ids=new Set(waiting.map(t=>t.id));
    if(order.length!==ids.size||new Set(order).size!==order.length||order.some(id=>!ids.has(id)))throw Error('The queue changed; refresh and try again');
    const base=Math.min(...waiting.map(queueRank));
    order.forEach((id,i)=>{const t=waiting.find(x=>x.id===id);this.db.put('nativeTurns',{...t,queueRank:base+i/1000,updatedAt:now()});});
   }
   if(typeof paused==='boolean'){const key=sessionKey(nodeId,runtime,sessionId);
    if(paused&&this.waiting(nodeId,runtime,sessionId).length)this.db.put('nativeQueues',{id:key,nodeId,runtime,sessionId,paused:true,updatedAt:now()});else this.db.remove('nativeQueues',key);}
  });
  this.change();if(!this.queueState(nodeId,runtime,sessionId).paused)void this.pump(nodeId,runtime,sessionId);
  return {queue:this.queueState(nodeId,runtime,sessionId),items:this.waiting(nodeId,runtime,sessionId).map(nativeTurnView)};
 }
 /** When the session is idle, start the next queued turn; the Git credential is resolved only now, never stored with the queue. */
 async pump(nodeId,runtime,sessionId){
  if(this.fsFenced(nodeId)){const next=this.waiting(nodeId,runtime,sessionId)[0];if(next)this.db.put('nativeTurns',{...next,waitingReason:'device_capacity',deferReason:'fs_stalled'});return;}
  while(this.online(nodeId)&&!this.fsFenced(nodeId)&&!this.active(nodeId,runtime,sessionId)&&!this.waitsForExit(nodeId,runtime,sessionId)){
   const next=this.waiting(nodeId,runtime,sessionId)[0];if(!next)return;
   // Deleted while it was being added to a reply that ended before the CLI could say whether it had read it.
   if(next.withdrawing){this.db.put('nativeTurns',{...next,status:'cancelled',withdrawn:true,endedAt:now(),updatedAt:now()});this.change();continue;}
   if(!next.steer&&this.queueState(nodeId,runtime,sessionId).paused)return;
   if(next.waitingReason==='device_capacity'&&!this.slotFree(nodeId,next))return;
   // Turned away by a device about to restart: it goes out over the next connection (reconnected), not into this one again.
   if(next.deferReason==='device_leaving')return;
   // A pause, reorder or capacity refusal can arrive during credential lookup. An error from
   // that lookup must pass the same checks as a successful result before consuming a turn.
   let credential=null,lookupError;
   try{if(!next.control&&this.gitCredential)credential=await this.gitCredential(this.settings(nodeId,runtime,sessionId),{nodeId,runtime,sessionId});}
   catch(error){lookupError=error;}
   if(this.fsFenced(nodeId)){await this.pump(nodeId,runtime,sessionId);return;}
   if(!this.online(nodeId)||this.active(nodeId,runtime,sessionId)||this.waitsForExit(nodeId,runtime,sessionId))return;
   const head=this.waiting(nodeId,runtime,sessionId)[0];
   if(!head||head.id!==next.id||head.withdrawing)continue;
   if(!head.steer&&this.queueState(nodeId,runtime,sessionId).paused)return;
   if(head.deferReason==='device_leaving'||head.waitingReason==='device_capacity'&&!this.slotFree(nodeId,head))return;
   try{
    if(lookupError)throw lookupError;
    this.dispatch(head,{gitCredential:credential});return;
   }catch(error){
    const fresh=this.db.get('nativeTurns',next.id);
    // A cancelled or concurrently dispatched message must not be resurrected by a late credential error.
    if(fresh?.status==='waiting'){this.db.put('nativeTurns',{...fresh,status:'failed',error:error.message,endedAt:now(),updatedAt:now()});this.onTurn(this.db.get('nativeTurns',next.id));this.change();}
   }
  }
 }
 /**
  * Whether to try a turn the device turned away for a full CLI capacity again: only after a capacity report newer than the
  * refusal that leaves a slot (an older one is what the refusal contradicted), or after 30 s in case no report comes.
  */
 slotFree(nodeId,turn){
  const worker=this.db.get('workers',nodeId),usage=worker?.cliUsage,capacity=worker?.capacity,since=Date.parse(turn?.deferredAt||0)||0;
  if(Date.now()-since>=NATIVE_CAPACITY_RETRY_MS)return true;
  if(!usage||!Number.isFinite(capacity)||!(Date.parse(worker.capacityReportedAt||0)>since))return false;
  return (usage.active||0)+(usage.organizer||0)+(usage.terminal||0)<capacity;
 }
 /** Even an unchanged capacity report can unblock a recently deferred turn. */
 hasCapacityWait(nodeId){
  return Boolean(this.db.db.prepare("SELECT 1 FROM records INDEXED BY native_capacity_wait WHERE kind='nativeTurns' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.status')='waiting' AND json_extract(data,'$.waitingReason')='device_capacity' LIMIT 1").get(nodeId));
 }
 /** A device reported its capacity (or the periodic check runs): sessions whose first message waits for a slot try again. */
 capacityChanged(nodeId){
  const rows=this.db.db.prepare("SELECT DISTINCT json_extract(data,'$.runtime') AS runtime,json_extract(data,'$.sessionId') AS sessionId FROM records INDEXED BY native_capacity_wait WHERE kind='nativeTurns' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.status')='waiting' AND json_extract(data,'$.waitingReason')='device_capacity'").all(nodeId);
  for(const r of rows)void this.pump(nodeId,r.runtime,r.sessionId);
  return rows.length;
 }
 /**
  * Steer: this queued message goes first. Claude and Codex take it into the reply that is running (Claude at its next step,
  * Codex at once) without interrupting it; if they cannot, it stays first in line. Other CLIs interrupt the reply so it starts at once.
  */
 steer(nodeId,id){
  const turn=this.db.get('nativeTurns',id);if(!turn||turn.nodeId!==nodeId)throw Error('Takeover turn not found');
  if(turn.status!=='waiting'||turn.supplementOf)return nativeTurnView(turn);
  const active=this.active(turn.nodeId,turn.runtime,turn.sessionId),marked={...turn,steer:true,steerAt:turn.steerAt||now(),updatedAt:now()};
  if(active&&this.canSupplement(active,turn)){
   this.db.put('nativeTurns',{...marked,supplementOf:active.id});
   this.send(nodeId,{type:'native_turn_supplement',id:active.id,supplementId:turn.id,prompt:turn.prompt,attachments:turn.attachments||[]});
   this.change();return nativeTurnView(this.db.get('nativeTurns',id));
  }
  this.db.put('nativeTurns',marked);
  if(active&&ACTIVE.has(active.status)&&!SUPPLEMENT_RUNTIMES.has(turn.runtime))this.stop(nodeId,active.id);else{this.change();void this.pump(turn.nodeId,turn.runtime,turn.sessionId);}
  return nativeTurnView(this.db.get('nativeTurns',id));
 }
 /** A running page reply of Claude or Codex on a Worker that can add input to it; a control turn (/compact, /model) never takes one. */
 canSupplement(active,turn){
  // A slash command is a CLI command, not words for the model: it waits for its own turn.
  return SUPPLEMENT_RUNTIMES.has(turn.runtime)&&!String(turn.prompt||'').trimStart().startsWith('/')&&active.status==='running'&&!active.control&&!turn.control&&!active.disconnectedAt&&this.online(turn.nodeId)&&this.db.get('workers',turn.nodeId)?.capabilities?.nativeSupplement===1;
 }
 /** The Worker's answer to a supplement: taken into the reply (the message leaves the queue), or not (it stays first in line). */
 supplemented(turn,event){
  const queued=this.db.get('nativeTurns',String(event.supplementId||''));
  if(!queued||queued.status!=='waiting'||queued.supplementOf!==turn.id)return turn;
  const {supplementOf,withdrawing,...rest}=queued;
  if(event.kind==='supplement_failed'&&withdrawing){this.db.put('nativeTurns',{...rest,status:'cancelled',withdrawn:true,endedAt:now(),updatedAt:now()});this.change();return turn;}
  if(event.kind==='supplement_failed'){this.db.put('nativeTurns',{...rest,updatedAt:now()});void this.pump(turn.nodeId,turn.runtime,turn.sessionId);return turn;}
  this.db.put('nativeTurns',{...rest,status:'merged',mergedInto:turn.id,inputDeliveryState:'accepted',endedAt:now(),updatedAt:now()});
  return applyNativeTurnEvent(turn,{kind:'supplement',turnId:queued.id,text:queued.prompt,attachments:queued.attachments||[]});
 }
 cancelWaiting(nodeId,runtime,sessionId,reason){
  let changed=false;
  for(const t of this.waiting(nodeId,runtime,sessionId)){this.db.put('nativeTurns',{...t,status:'cancelled',error:reason||null,endedAt:now(),updatedAt:now()});changed=true;}
  return changed;
 }
 /** Workers download only the attachments bound to an unfinished turn. */
 attachmentFor(turnId,attachmentId){const turn=this.db.get('nativeTurns',turnId);if(!turn||!(ACTIVE.has(turn.status)||turn.status==='stopping'||turn.status==='waiting'&&turn.supplementOf)||!turn.attachments?.some(a=>a.id===attachmentId))throw Error('Attachment does not belong to an unfinished takeover turn');return {owner:NativeTurnsHome.owner(turn.nodeId),id:attachmentId};}
 /** The capacity wake-up is indexed by turn. Withdrawing the head must leave the next
  * message reachable by the same wake-up, even if capacity is still full or the queue paused. */
 cancelQueued(turn){
  const {nodeId,runtime,sessionId}=turn;
  const next=this.db.transaction(()=>{
   const queue=this.waiting(nodeId,runtime,sessionId);
   this.db.put('nativeTurns',{...turn,status:'cancelled',withdrawn:true,endedAt:now(),updatedAt:now()});
   if(queue.length===1)this.db.remove('nativeQueues',sessionKey(nodeId,runtime,sessionId));
   if(queue[0]?.id!==turn.id||!queue[1])return false;
   if(turn.waitingReason==='device_capacity'||turn.deferReason==='device_leaving'){
    this.db.put('nativeTurns',{...queue[1],waitingReason:turn.waitingReason,deferReason:turn.deferReason,deferredAt:turn.deferredAt,updatedAt:now()});
   }
   return true;
  });
  this.change();if(next)void this.pump(nodeId,runtime,sessionId);
  return nativeTurnView(this.db.get('nativeTurns',turn.id));
 }
 stop(nodeId,id){
  const turn=this.db.get('nativeTurns',id);if(!turn||turn.nodeId!==nodeId)throw Error('Takeover turn not found');
  if(turn.status==='waiting'){if(turn.supplementOf)throw Error('This message is being added to the current reply');return this.cancelQueued(turn);}
  if(!ACTIVE.has(turn.status))return nativeTurnView(turn);
  this.db.put('nativeTurns',{...turn,status:'stopping',updatedAt:now()});this.send(nodeId,{type:'native_turn_stop',id});this.change();return nativeTurnView(this.db.get('nativeTurns',id));
 }
 /** The page's answer to the CLI's question: forwarded to the Worker, the card leaves the page at once, the CLI's own resolution clears the record. */
 answer(nodeId,id,body){
  const turn=this.db.get('nativeTurns',id);if(!turn||turn.nodeId!==nodeId)throw Error('Takeover turn not found');
  const q=turn.question;if(!q||q.answered||!ACTIVE.has(turn.status))throw Error('This question is no longer waiting for an answer');
  if(body?.questionId&&String(body.questionId)!==q.id)throw Error('This question is no longer waiting for an answer');
  const skip=body?.skip===true,answers={};
  if(!skip){const given=body?.answers;if(!given||typeof given!=='object'||Array.isArray(given))throw Error('Enter an answer');
   for(const question of q.questions){const value=[].concat(given[question.id]??[]).filter(v=>typeof v==='string').map(v=>v.trim().slice(0,4000)).filter(Boolean);if(value.length)answers[question.id]=value.slice(0,8);}
   if(!Object.keys(answers).length)throw Error('Enter an answer');}
  // While the device is away the answer waits here; `reconnected` sends it. A password is not kept for that long.
  const online=this.online(nodeId);if(!online&&q.questions.some(item=>item.secret))throw Error('Device offline or not connected');
  this.send(nodeId,{type:'native_turn_answer',id,questionId:q.id,answers,skip});
  this.db.put('nativeTurns',{...turn,question:{...q,answered:true,answers:savedAnswers(q,answers),skip,...(online?{sent:true}:{})},updatedAt:now()});this.change();
  return nativeTurnView(this.db.get('nativeTurns',id));
 }
 /** Delete or edit a queued message: it leaves the queue only while still waiting, so a message that has just started is never interrupted. */
 withdraw(nodeId,id,{cancelSupplement=false}={}){
  const turn=this.db.get('nativeTurns',id);if(!turn||turn.nodeId!==nodeId)throw Error('Takeover turn not found');
  if(turn.status!=='waiting')throw Error('This message has already been sent');
  if(turn.supplementOf){
   // Claude reads an added message only at its next step; until then delete asks it to take the message back from its queue.
   // The CLI's answer settles it: withdrawn (the message is deleted) or already read (it stays in the reply).
   if(!cancelSupplement||turn.runtime!=='claude')throw Error('This message is being added to the current reply');
   if(!turn.withdrawing){this.db.put('nativeTurns',{...turn,withdrawing:true,updatedAt:now()});this.send(nodeId,{type:'native_turn_supplement_cancel',id:turn.supplementOf,supplementId:turn.id});this.change();}
   return nativeTurnView(this.db.get('nativeTurns',id));
  }
  return this.cancelQueued(turn);
 }
 /** Ending takeover closes the resident CLI; an unfinished turn is stopped first by the Worker. */
 release(nodeId,{runtime,sessionId}={}){
  if(!NATIVE_TURN_RUNTIMES.includes(runtime)||!idPattern.test(sessionId||''))throw Error('Invalid native session');
  const key=sessionKey(nodeId,runtime,sessionId),current=this.db.get('nativeTakeovers',key);
  this.cancelWaiting(nodeId,runtime,sessionId,'Takeover ended before this message was sent');
  if(this.leases){
   if(!current||!this.process(nodeId,runtime,sessionId)){
    // A message on its way as the process ended is called back too: turned away, it would start a new one.
    for(const t of nativeTurnRows(this.db,{nodeId,runtime,sessionId,active:true,limit:-1}))this.stop(nodeId,t.id);
    return {released:true};
   }
   this.db.put('nativeTakeovers',{...current,status:'closing',updatedAt:now()});
   this.leases.stopping(current.leaseId);
   if(this.online(nodeId))this.send(nodeId,{type:'native_takeover_release',runtime,sessionId,leaseId:current.leaseId});
   this.change();return {released:false,pending:true};
  }
  if(current)this.db.put('nativeTakeovers',{...current,status:'closed',reason:'released',updatedAt:now()});
  if(this.online(nodeId))this.send(nodeId,{type:'native_takeover_release',runtime,sessionId});
  this.change();return {released:true};
 }
 receive(nodeId,m){
  if(m.type==='native_takeover_closed'){const key=sessionKey(nodeId,m.runtime,m.sessionId),current=this.db.get('nativeTakeovers',key);if(!current||this.leases&&current.leaseId!==m.leaseId||current.status==='closed')return true;
   // The CLI process going away (finished, idled out, crashed) is not the end of the queue: the next message, or a paused queue
   // once resumed, starts a fresh process. Only ending the takeover or losing the device (status 'closing') drops the queue, and
   // those paths cancelled it themselves.
   const resumeQueue=current.status!=='closing';this.settled.delete(key);
   this.leases?.closed(nodeId,m);this.db.put('nativeTakeovers',{...current,status:'closed',reason:m.reason||null,updatedAt:now()});this.change();if(resumeQueue)void this.pump(nodeId,m.runtime,m.sessionId);return true;}
  if(m.type==='native_takeover_lease'){this.leases?.update(nodeId,m);this.change();return true;}
  const stored=this.db.get('nativeTurns',m.id);if(!stored||stored.nodeId!==nodeId)return false;
  let turn=stored;
  // Sent again after a lost connection, because the device could not know that it had arrived.
  if(typeof m.epoch==='string'&&Number.isSafeInteger(m.seq)){if(stored.reportEpoch===m.epoch&&m.seq<=stored.reportSeq)return true;turn={...stored,reportEpoch:m.epoch.slice(0,64),reportSeq:m.seq};}
  if(m.event?.kind==='status'&&m.event.status==='deferred'){
   // The device turned the message away before any input.
   const waits=ACTIVE.has(turn.status);if(!waits&&turn.status!=='stopping')return true;
   const key=sessionKey(nodeId,turn.runtime,turn.sessionId),current=this.db.get('nativeTakeovers',key),reason=m.event.deferReason||null;
   if(!waits)this.db.put('nativeTurns',{...turn,status:'interrupted',phase:null,endedAt:now(),updatedAt:now()});
   else if(current?.status==='closing')this.db.put('nativeTurns',{...turn,status:'cancelled',phase:null,error:'Takeover ended before this message was sent',endedAt:now(),updatedAt:now()});
   else{
    const ranks=this.waiting(nodeId,turn.runtime,turn.sessionId).map(queueRank);
    this.db.put('nativeTurns',{...turn,status:'waiting',phase:null,waitingReason:['lease_ended','device_leaving'].includes(reason)?null:'device_capacity',deferReason:reason,deferredAt:now(),queueRank:Math.min(queueRank(turn),...ranks)-1,updatedAt:now()});
   }
   // The process is gone or going. Once its closure is in (it may already be), a new one takes the message.
   if(reason==='lease_ended'&&current?.status==='open'&&this.process(nodeId,turn.runtime,turn.sessionId))this.db.put('nativeTakeovers',{...current,status:'retiring',updatedAt:now()});
   if(!waits||reason==='lease_ended')void this.pump(nodeId,turn.runtime,turn.sessionId);
   this.change();return true;
  }
  if(['supplement','supplement_failed'].includes(m.event?.kind)){const next=this.supplemented(turn,m.event);if(next!==stored)this.db.put('nativeTurns',next);this.change();return true;}
  const next=applyNativeTurnEvent(turn,m.event);if(next!==turn)this.db.put('nativeTurns',next);
  // A step of a running reply changes nothing on other pages (no `change`): only a page showing this session reads its turns again.
  if(next!==turn)this.output(sessionKey(nodeId,turn.runtime,turn.sessionId));
  if(next.handoffId&&next.inputDeliveryState==='accepted')this.db.put('nativeHandoffDeliveries',{id:`${nodeId}/${next.handoffId}/${turn.sessionId}`,nodeId,runtime:turn.runtime,sessionId:turn.sessionId,handoffId:next.handoffId,deliveredAt:now()});
  // Only explicit input acceptance proves delivery: interruption can also happen before any input is sent.
  // The version this turn carried is what the session now has; a newer one (notes edited since) is sent with the next turn.
  if(next.instructionsVersion&&next.inputDeliveryState==='accepted'&&turn.inputDeliveryState!=='accepted'&&!(String(this.db.get('nativePageInstructions',sessionKey(nodeId,turn.runtime,turn.sessionId))?.at||'')>String(next.instructionsAt||''))){const key=sessionKey(nodeId,turn.runtime,turn.sessionId);this.db.put('nativePageInstructions',{id:key,nodeId,runtime:turn.runtime,sessionId:turn.sessionId,version:next.instructionsVersion,...(next.instructionsNotes?{notes:next.instructionsNotes}:{}),...(next.instructionsAt?{at:next.instructionsAt}:{}),deliveredAt:now()});}
  if(next.status!==turn.status){if(!ACTIVE.has(next.status)&&next.status!=='stopping'){
   this.onTurn(next);
   const key=sessionKey(nodeId,turn.runtime,turn.sessionId),current=this.db.get('nativeTakeovers',key);
   if(next.status==='succeeded'&&m.event.resident===true&&current?.status==='open')this.settled.set(key,{leaseId:current.leaseId,at:Date.now()});else this.settled.delete(key);
   if(this.leases&&m.event.resident===false&&current?.status==='open'&&this.process(nodeId,turn.runtime,turn.sessionId)){
    // The process is retiring however the turn ended; queued messages wait for its exit and then start a fresh process.
    this.db.put('nativeTakeovers',{...current,status:'retiring',updatedAt:now()});
   }
   // One failed reply never drops the queue. Two in a row that failed before the CLI produced anything mean the process
   // cannot start (login expired, binary gone): the rest would fail the same way one by one, so they are cancelled with the reason.
   // An explicit per-input rejection is not a startup failure; a later input can still be accepted.
   const silent=t=>t.status==='failed'&&!(t.runtime==='claude'&&t.inputDeliveryState==='not_delivered'&&['refused','discarded','cancelled'].includes(t.inputRejection))&&!(t.events||[]).some(e=>['message','text','tool'].includes(e.type));
   if(silent(next)){const previous=nativeTurnRows(this.db,{nodeId,runtime:turn.runtime,sessionId:turn.sessionId,limit:10}).find(t=>t.id!==turn.id&&t.endedAt&&t.status!=='cancelled');
    if(previous&&silent(previous))this.cancelWaiting(nodeId,turn.runtime,turn.sessionId,`The CLI did not start twice in a row${next.error?` (${next.error})`:''}; queued messages were not sent`);}
   void this.pump(nodeId,turn.runtime,turn.sessionId);
  }this.change();}
  return true;
 }
 waitingOn(nodeId=null){return this.db.db.prepare(`SELECT data FROM records WHERE kind='nativeTurns' AND json_extract(data,'$.status')='waiting'${nodeId===null?'':" AND json_extract(data,'$.nodeId')=?"}`).all(...(nodeId===null?[]:[nodeId])).map(r=>JSON.parse(r.data));}
 /**
  * A Home restart is an outage like any other: every device lost its connection, keeps its turns running and names them when it
  * is back (reconnected). Only a message that was being added to a reply is given up: the CLI may have read it.
  */
 recover(){
  const at=now();
  for(const t of this.waitingOn())this.db.put('nativeTurns',t.supplementOf?{...t,status:'cancelled',error:'Home restarted while this message was being added to the reply; the CLI may have read it',endedAt:at,updatedAt:at}:{...t,disconnectedAt:t.disconnectedAt||at});
  for(const t of nativeTurnRows(this.db,{active:true,limit:-1})){
   const safe=reopenPrivateQuestion(t);
   if(!t.disconnectedAt||safe!==t)this.db.put('nativeTurns',{...safe,disconnectedAt:t.disconnectedAt||at});
  }
 }
 /**
  * A lost Worker connection ends nothing: the Worker keeps its turns running and buffers their reports, however long Home is
  * away, as it does for the turns of roles. Running turns and queued messages are marked for the page and wait for the device.
  */
 disconnected(nodeId){
  let changed=false;const at=now();this.unsettle(nodeId);
  for(const t of [...nativeTurnRows(this.db,{nodeId,active:true,limit:-1}),...this.waitingOn(nodeId)])if(!t.disconnectedAt){this.db.put('nativeTurns',{...t,disconnectedAt:at});changed=true;}
  if(changed)this.change();
 }
 /** The Worker is back and names the turns it still runs: the others ended while it was away; queued messages are sent again. */
 reconnected(nodeId,turnIds=[]){
  this.unsettle(nodeId);
  const alive=new Set(turnIds.map(String));let changed=false;
  for(const t of nativeTurnRows(this.db,{nodeId,active:true,limit:-1})){
   if(!t.disconnectedAt)continue;
   const {disconnectedAt,...rest}=reopenPrivateQuestion(t);
   if(alive.has(t.id)){
    // A message still on its way counts as just sent again: the device's own report settles it, not the end of a process (underway).
    this.db.put('nativeTurns',rest.status==='queued'?{...rest,updatedAt:now()}:rest);
    // What the user did meanwhile, or just as the link died unnoticed, never arrived. Both are harmless when it did.
    if(rest.status==='stopping')this.send(nodeId,{type:'native_turn_stop',id:t.id});
    else if(rest.question?.answered)this.send(nodeId,{type:'native_turn_answer',id:t.id,questionId:rest.question.id,answers:rest.question.answers||{},skip:rest.question.skip===true,...(rest.question.sent?{again:true}:{})});
   }
   // Sent into a connection that was already dead, or its reports were lost with it: nobody runs it now, and nobody can say whether it was read.
   else if(t.status==='queued')this.db.put('nativeTurns',{...rest,status:'interrupted',phase:null,error:'The connection was lost while this message was being sent; check the session before sending it again',endedAt:now(),updatedAt:now()});
   else this.db.put('nativeTurns',{...rest,status:this.leases?'stopping':'interrupted',phase:null,error:'Device reconnected without this turn',...(!this.leases?{endedAt:now()}:{})});
   changed=true;
  }
  for(const p of this.db.list('nativeTakeovers'))if(p.nodeId===nodeId&&p.status==='closing'&&p.leaseId&&this.leases?.held(p.leaseId))this.send(nodeId,{type:'native_takeover_release',runtime:p.runtime,sessionId:p.sessionId,leaseId:p.leaseId});
  for(const t of this.waitingOn(nodeId)){
   if(t.disconnectedAt||t.deferReason==='device_leaving'){const {disconnectedAt,...rest}=t;this.db.put('nativeTurns',{...rest,deferReason:t.deferReason==='device_leaving'?null:t.deferReason});changed=true;}
   if(t.withdrawing&&alive.has(t.supplementOf))this.send(nodeId,{type:'native_turn_supplement_cancel',id:t.supplementOf,supplementId:t.id});
  }
  if(changed)this.change();
  this.resumeQueues(nodeId);
 }
 /** Every queue of this device goes on where it can. */
 resumeQueues(nodeId){
  for(const t of new Map(this.waitingOn(nodeId).map(t=>[sessionKey(nodeId,t.runtime,t.sessionId),t])).values())void this.pump(nodeId,t.runtime,t.sessionId);
 }
}

const uuidPattern=/^[a-f0-9-]{36}$/;
/** A message's text for the CLI: images go as image input (Claude, Codex); other files are named by their local paths. */
function inputText(runtime,prompt,files=[]){
 const others=files.filter(f=>!(NATIVE_IMAGE_RUNTIMES.has(runtime)&&f.mime?.startsWith('image/')));
 return [prompt,others.length?`Attached files for this message (local paths):\n${others.map(f=>`- ${f.name}: ${f.path}`).join('\n')}`:''].filter(Boolean).join('\n\n');
}
const reportSize=m=>JSON.stringify(m).length;
const alive=session=>Boolean(session?.proc&&session.proc.exitCode===null&&session.proc.signalCode===null&&!session.proc.killed);

/** Worker side: one resident CLI per taken-over session (where supported), exact resume in the history's original folder. */
export class NativeTurnRunner{
 constructor({send,createSession,resolveSession,canStart,prepareInputs=async()=>({files:[],images:[]}),receiveFiles=async()=>({files:[],images:[]}),cleanup=null,idleMs=NATIVE_IDLE_MS,leases=null,onQuota=()=>{},onFastState=()=>{}}){Object.assign(this,{send,createSession,resolveSession,canStart,prepareInputs,receiveFiles,cleanup,idleMs,leases,onQuota,onFastState});this.turns=new Map();this.resident=new Map();this.closing=new Map();this.outbox=[];this.outboxBytes=0;this.unsent=0;this.away=false;this.confirming=false;this.grace=null;this.epoch=randomUUID();this.seq=0;}
 /**
  * Reports to Home go out at once while connected. Each stays here until a pong proves that Home has it (confirm): a link can be
  * dead for the better part of a minute before anyone notices, and what was sent into it is sent again on the next one. Home
  * skips what it already has by epoch and seq. While Home is away reports only wait, possibly for hours: the pieces of one text
  * wait as one report, and a full buffer sheds the oldest text, log and tool reports first; how a turn ended is always kept.
  */
 post(m){
  const report={...m,epoch:this.epoch,seq:++this.seq};
  if(!this.away){this.send(report);if(!this.confirming)return;}
  const last=this.outbox.at(-1),text=e=>e?.kind==='text'&&typeof e.text==='string';
  // Never into one that may have arrived: Home would skip the whole of it, or take its beginning twice.
  if(this.unsent&&text(m.event)&&text(last.event)&&last.id===m.id&&last.event.messageId===m.event.messageId&&last.event.text.length+m.event.text.length<=MAX_TEXT){
   this.outbox[this.outbox.length-1]={...report,event:{...last.event,text:last.event.text+m.event.text}};this.outboxBytes+=reportSize(this.outbox.at(-1))-reportSize(last);
  }else{this.outbox.push(report);this.outboxBytes+=reportSize(report);if(this.away)this.unsent++;}
  while(this.outbox.length>OUTBOX_ITEMS||this.outboxBytes>OUTBOX_BYTES){
   const i=this.outbox.findIndex(x=>x.type==='native_turn_event'&&!KEPT_REPORTS.has(x.event?.kind));if(i<0)break;
   if(i>=this.outbox.length-this.unsent)this.unsent--;
   this.outboxBytes-=reportSize(this.outbox.splice(i,1)[0]);
  }
 }
 /** The newest report on the present connection, for the next ping to carry; a ping before `resume` proves nothing. */
 get marked(){return this.away?0:this.seq;}
 /** Home answered the ping that carried `seq`: it has everything up to there. */
 confirm(seq){
  let n=0;while(n<this.outbox.length-this.unsent&&this.outbox[n].seq<=seq)this.outboxBytes-=reportSize(this.outbox[n++]);
  if(n)this.outbox.splice(0,n);
 }
 /** Turn ids this Worker still runs, or whose reports still wait in the buffer; sent with the next registration so Home can
  * tell a kept turn from a lost one, and a turn that ended during the blip is settled by its own buffered status, not as lost. */
 activeIds(){const ids=new Set(this.turns.keys());for(const m of this.outbox)if(m.type==='native_turn_event'&&m.id)ids.add(m.id);return [...ids];}
 /** Home went away: the CLIs keep running and what they report waits here, until Home is back or this Worker exits. */
 suspend(){
  if(this.away)return;this.away=true;
  if(!this.confirming){this.grace=setTimeout(()=>void this.stopAll(),OLD_HOME_GRACE_MS);this.grace.unref?.();}
 }
 /** Home is back and this Worker is registered: deliver what it may lack, in order. A Home that cannot skip repeats gets each report once. */
 resume({confirming=false}={}){
  const queued=confirming?this.outbox:this.outbox.slice(this.outbox.length-this.unsent);
  clearTimeout(this.grace);this.away=false;this.unsent=0;this.confirming=confirming;
  for(const m of queued)this.send(m);
  if(!confirming){this.outbox=[];this.outboxBytes=0;}
 }
 /** CLI slots: each resident process counts once, plus per-turn processes that are not resident. */
 get size(){return this.resident.size+[...this.turns.values()].filter(t=>!t.resident).length;}
 holds(runtime,sessionId){return this.resident.has(`${runtime}/${sessionId}`)||[...this.turns.values()].some(t=>t.key===`${runtime}/${sessionId}`);}
 /** Refresh reports the retained process and in-flight preparation separately; a failed preparation never owns the old CLI. */
 snapshot(runtime,sessionId,leaseId){
  const key=`${runtime}/${sessionId}`,entry=this.resident.get(key),matching=entry?.message?.leaseId===leaseId;
  return {activeIds:[...this.turns.entries()].filter(([,t])=>t.key===key&&t.message.leaseId===leaseId).map(([id])=>id),
   reusable:Boolean(matching&&alive(entry.session)&&!entry.closing),closing:Boolean(matching&&(entry.closing||this.closing.has(key)))};
 }
 event(id,event){this.post({type:'native_turn_event',id,event:{...event,...(typeof event.text==='string'?{text:event.text.slice(-MAX_TEXT)}:{}),...(event.item?{item:boundedItem(event.item)}:{})}});}
 /** A production lease remains occupied until its exact process tree has exited. */
 close(key,reason){const entry=this.resident.get(key);if(!entry)return this.closing.get(key);clearTimeout(entry.timer);entry.closing=true;
  const finish=()=>{if(this.resident.get(key)===entry)this.resident.delete(key);for(const state of this.turns.values())if(state.key===key&&state.session===entry.session)state.finish?.('interrupted');const [runtime,sessionId]=key.split('/');this.post({type:'native_takeover_closed',runtime,sessionId,reason,...(entry.message?.leaseId?{leaseId:entry.message.leaseId}:{})});};
  if(!this.leases){if(typeof entry.session.close==='function')entry.session.close();else entry.session.shutdown?.();finish();return;}
  if(this.closing.has(key))return this.closing.get(key);
  const pending=this.leases.retire(entry.message,entry.session).then(finish).catch(error=>{this.event(entry.busy,{kind:'status',status:'stopping',error:error.message});}).finally(()=>this.closing.delete(key));this.closing.set(key,pending);return pending;
 }
 idle(key){const entry=this.resident.get(key);if(!entry)return;clearTimeout(entry.timer);entry.timer=setTimeout(()=>this.close(key,'idle'),this.idleMs);entry.timer.unref?.();}
 async start(m){
  if(this.turns.has(m.id))return;
  const key=`${m.runtime}/${m.sessionId}`,existing=this.resident.get(key),state={stopRequested:false,session:null,key,resident:Boolean(existing),message:m,acquired:false};this.turns.set(m.id,state);
  let ended=false;
  const end=(status,error)=>{if(ended)return;ended=true;this.turns.delete(m.id);for(const id of [m.id,...(state.extraFiles||[])])void Promise.resolve().then(()=>this.cleanup?.(id)).catch(()=>{});
   const entry=this.resident.get(key);
   // Preparation may fail before reuse() attaches this turn. The old idle CLI still belongs to its lease.
   const retained=Boolean(entry&&state.resident&&!state.session&&alive(entry.session)&&!entry.closing&&(!this.leases||entry.session.done));
   if(entry&&entry.session===state.session){if(alive(entry.session)&&status!=='mismatch'&&(!this.leases||entry.session.done)){entry.busy=null;this.idle(key);}else this.close(key,status==='mismatch'?'mismatch':'exited');}
   else if(!state.resident){if(this.leases){if(state.acquired)void this.leases.retire(m,state.session).catch(()=>{});else this.leases.rejected?.(m);}else state.session?.shutdown?.();}
   this.event(m.id,{kind:'status',status:status==='mismatch'?'failed':status,...(error?{error}:{}),...(state.deferReason?{deferReason:state.deferReason}:{}),resident:retained||Boolean(entry&&entry.session===state.session&&!entry.closing&&alive(entry.session)&&(!this.leases||entry.session.done))});};
  state.finish=end;
  try{
   if(!NATIVE_TURN_RUNTIMES.includes(m.runtime)||!idPattern.test(m.sessionId||''))throw Error('Invalid native session');
   // The idle CLI is just exiting: nothing of this message was given to it.
   if(existing?.closing&&!existing.busy)throw Object.assign(Error('The previous CLI is exiting'),{code:'lease_ended'});
   if(existing?.busy||existing?.closing||[...this.turns.entries()].some(([id,t])=>id!==m.id&&t.key===key))throw Error('This session is still replying; wait or stop it first');
   this.canStart?.(m,{reusing:Boolean(existing)});
   this.leases?.reserve(m,{reusing:Boolean(existing)});
   state.acquired=true;
   const {workspace}=await this.resolveSession(m.runtime,m.sessionId,{reusing:Boolean(existing),message:m});
   if(!workspace)throw Error('The original working folder of this session is unknown; continue it in iTerm');
   if(state.stopRequested)return end('interrupted');
   this.leases?.validate(m);
   this.event(m.id,{kind:'status',status:'starting'});
   const {files=[],images=[],env=null,handoffText=null}=await this.prepareInputs(m,workspace);
   if(state.stopRequested)return end('interrupted');
   if(images.length&&!NATIVE_IMAGE_RUNTIMES.has(m.runtime))throw Error('This CLI cannot receive images in a takeover; send files or use iTerm');
   const body=inputText(m.runtime,m.prompt,files);
   const prompt=withPageInstructions(!m.control&&handoffText?`<system-reminder>\nWorkbench Agent handoff:\n${handoffText.replaceAll('<','\\u003c')}\n</system-reminder>\n\n${body}`:body,m.control?null:m.instructions);
   const emit=(type,p={})=>{
    if(type==='quota')return this.onQuota(m.runtime,p,state.session?.quotaIdentity);
    if(type==='fast_state')return this.onFastState(m.runtime,p,state.session?.quotaIdentity);
    if(ended)return;
    if(type==='status'&&p.nativeSessionId&&p.nativeSessionId!==m.sessionId){void state.session?.stop();return end('mismatch','The CLI resumed a different native session; stopped');}
    // Delivery receipts need not carry a status; forward them before settling a terminal event.
    if(type==='status'&&['accepted','not_delivered'].includes(p.inputDeliveryState))this.event(m.id,{kind:'status',inputDeliveryState:p.inputDeliveryState,...(['refused','discarded','cancelled'].includes(p.inputRejection)?{inputRejection:p.inputRejection}:{})});
    if(type==='status'&&p.status==='reconciling'){this.event(m.id,{kind:'status',status:'stopping',error:p.error});if(this.leases)void this.close(key,'unconfirmed');return;}
    if(type==='status'&&['succeeded','failed','interrupted'].includes(p.status))return end(p.status,p.error);
    if(type==='status'&&p.status)this.event(m.id,{kind:'status',status:p.status});
    else if(type==='tool'&&p.item)this.event(m.id,{kind:'tool',text:p.text,item:p.item});
    else if(type==='message'&&typeof p.text==='string')this.event(m.id,{kind:'message',text:p.text,phase:p.phase||null,...(p.aggregate?{aggregate:true}:{}),...(p.messageId?{messageId:p.messageId}:{})});
    else if(type==='text'&&typeof p.text==='string')this.event(m.id,{kind:'text',text:p.text,...(p.messageId?{messageId:p.messageId}:{})});
    else if(type==='log'&&typeof p.text==='string')this.event(m.id,{kind:'log',text:p.text.slice(0,4000),thinking:/think|\u601d\u8003/i.test(p.text)});
    else if(type==='context_usage'&&p&&typeof p==='object')this.event(m.id,{kind:'context_usage',sample:p});
    else if(type==='question'&&p.id&&Array.isArray(p.questions))this.event(m.id,{kind:'question',id:String(p.id),questions:p.questions});
    else if(type==='question_resolved')this.event(m.id,{kind:'question_resolved',id:p.id==null?null:String(p.id)});
    else if(type==='task'&&p.id)this.event(m.id,{kind:'task',task:p});
    else if(['supplement','supplement_failed'].includes(type)&&p.id)this.event(m.id,{kind:type,supplementId:String(p.id),...(p.error?{error:String(p.error).slice(0,500)}:{})});
   };
   // Model/effort from the Sessions page: flags at spawn for Claude/Agy (Claude later changes them in place), per turn for Codex and Grok.
   const resident=NATIVE_RESIDENT_RUNTIMES.has(m.runtime),inputs={attachments:files,inputImages:images,model:typeof m.model==='string'&&m.model?m.model:null,effort:typeof m.effort==='string'&&m.effort?m.effort:null,fast:typeof m.fast==='boolean'?m.fast:null,fastModel:typeof m.fastModel==='string'?m.fastModel:null,control:m.control||null,...(env?{env}:{})};
   if(existing&&alive(existing.session)){clearTimeout(existing.timer);existing.busy=m.id;state.session=existing.session;state.resident=true;existing.session.reuse({emit,...inputs});}
   else{
    if(existing){await this.close(key,'exited');throw Error('The previous CLI exited; retry after its lease is returned');}
    state.session=this.createSession({runtime:m.runtime,cwd:workspace,resumeSessionId:m.sessionId,emit,keepAlive:resident,onProcess:proc=>this.leases?.started(m,proc),beforeInput:()=>this.leases?.validate(m),...inputs});
    if(resident){this.resident.set(key,{session:state.session,busy:m.id,timer:null,message:m});state.resident=true;}
   }
   this.event(m.id,{kind:'status',status:'starting',resident:state.resident});
   // Like group-chat runs: the CLI receives the prose in Traditional Chinese; Home keeps what the user typed, the page shows Simplified.
   await state.session.start(m.control?prompt:traditionalInput(prompt));
   if(state.stopRequested)await state.session.stop();
  }catch(error){
   // A full device is not a failure: a Home that can wait gets the turn back and starts it again once a slot frees. Nor is a
   // process that ended just before the message came, or a Worker about to restart: Home sends it again, to the next one.
   if(['capacity_full','fs_stalled','lease_ended','device_leaving'].includes(error.code)&&m.deferCapacity){state.deferReason=error.code;end('deferred',error.message);}else end('failed',error.message);
  }
 }
 /**
  * A queued message added to the running reply (Claude/Codex). The session reports whether the CLI took it ('supplement') or
  * not ('supplement_failed'); a reply that already ended, or a CLI without this input, answers 'supplement_failed' at once.
  */
 async supplement(m){
  const state=this.turns.get(m.id),failed=error=>this.event(m.id,{kind:'supplement_failed',supplementId:String(m.supplementId||''),error});
  if(!uuidPattern.test(m.supplementId||''))return;
  if(!state?.session||state.stopRequested||typeof state.session.supplement!=='function')return failed('The reply has already ended');
  const preparing=state.preparingSupplements||=new Map();
  if(preparing.has(m.supplementId))return;
  const input={withdrawn:false};
  preparing.set(m.supplementId,input);
  try{
   const runtime=state.message.runtime;(state.extraFiles||=[]).push(m.supplementId);
   const {files=[],images=[]}=await this.receiveFiles({...m,id:m.supplementId,runtime});
   if(input.withdrawn)return;
   if(files.some(f=>f.mime?.startsWith('image/'))&&!NATIVE_IMAGE_RUNTIMES.has(runtime))throw Error('This CLI cannot receive images in a takeover; send files or use iTerm');
   if(this.turns.get(m.id)!==state||state.stopRequested)return failed('The reply has already ended');
   state.session.supplement({id:m.supplementId,prompt:traditionalInput(inputText(runtime,m.prompt,files)),images,files});
  }catch(error){if(!input.withdrawn)failed(error.message);}
  finally{preparing.delete(m.supplementId);}
 }
 /** Withdraw before writing to the CLI, or forward the request if Claude already has the input queued. */
 cancelSupplement(m){
  const state=this.turns.get(m.id),id=String(m.supplementId||''),input=state?.preparingSupplements?.get(id);
  if(input){
   if(!input.withdrawn){
    input.withdrawn=true;
    this.event(m.id,{kind:'supplement_failed',supplementId:id,error:'Withdrawn before delivery'});
   }
   return;
  }
  if(typeof state?.session?.cancelSupplement!=='function')return this.event(m.id,{kind:'supplement_failed',supplementId:id,error:'The reply has already ended'});
  state.session.cancelSupplement(id);
 }
 /** Stop interrupts the current turn; a resident process stays for the next message where the CLI supports it. */
 async stop(id){const state=this.turns.get(id);if(!state)return;state.stopRequested=true;if(state.session)await state.session.stop();}
 /** The page's answer reaches the session that asked; a stale answer is reported on the turn instead of being dropped silently. */
 answer(id,{questionId=null,answers={},skip=false,again=false}={}){
  const state=this.turns.get(id);
  try{if(!state?.session||typeof state.session.answerQuestion!=='function')throw Error('This question is no longer waiting for an answer');state.session.answerQuestion({id:questionId,answers:traditionalAnswers(answers),skip});}
  // An answer sent again after an outage may have arrived the first time.
  catch(error){if(!again)this.event(id,{kind:'log',text:error.message});this.event(id,{kind:'question_resolved',id:questionId});}
 }
 release(runtime,sessionId){const key=`${runtime}/${sessionId}`;for(const [id,state] of this.turns)if(state.key===key)void this.stop(id);return this.close(key,'released');}
 async stopAll(){const active=[...this.turns.entries()];for(const [id]of active)void this.stop(id);await Promise.all([...this.resident.keys()].map(key=>this.close(key,'disconnected')));if(this.leases)await Promise.allSettled(active.filter(([,s])=>!s.resident&&s.acquired).map(([,s])=>this.leases.retire(s.message,s.session)));}
}
