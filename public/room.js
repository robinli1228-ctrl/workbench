import {rowIndex} from './render-budget.js';
import {bootRead,bootWrite,savedLater} from './boot-cache.js';
import {copyText,pendingAction,bindCopyFeedback,bindPendingAction} from './role-icons.js';
import {renderRetiredCommandWarning} from './retired-commands.js';
import {sideButton} from './side-preview.js';
import {renderSessionQueue} from './session-queue.js';
import { t, getLanguage } from './i18n.js';
import { fullTimeText, timeText } from './time-text.js';
import { trackLoading } from './load-bar.js';
import {shareGuestName} from './share-mode.js';
import { agentIconEl, UI_ICON, workerDisplayName, closeIcon, noticeIcon } from './role-icons.js';
import { renderMarkdown, renderMessageMarkdown } from './markdown.js';
import { linkMedia, openImageLightbox, openVideoLightbox, markImageOpener, fileGlyph } from './media.js';
import {simplifiedCliOutput} from './output-language.js';
import {createAskCard} from './ask-card.js';
import {attachJumpToBottom} from './jump-to-bottom.js';
import {executionProgress} from './execution-progress.js';
import {setChatCardState,highlightLatestChatCard} from './chat-card-state.js';
import { createHistoryViewer } from './history-view.js';
import {createRoleSwitchUI} from './role-switch.js';
import {createRoleHistoryTabs} from './role-history.js';
import {createCliRecoveryUI} from './cli-recovery.js';
import {createListOrder,orderedItems,readListOrder} from './list-order.js';
import { renderPermissionScope, permissionScopeValue } from './permission-scope.js';
import {renderModelUsageNotice} from './model-usage.js';
import {chatRoleModel,saveChatRoleModel,roleConfigured} from './group-conversations.js';
import {fastShown,roleFast} from './fast-replies.js';
import {queueRoute} from './queue-route.js';
import {callInTurn,keepTurnCalls,turnCallsByRun,turnCallsEl} from './turn-calls.js';
import {createMentionInput,roleMentionRanges} from './mention-input.js';
import { elapsedEl, formatElapsed } from './elapsed.js';
import {createLocalBrowser} from './local-browser.js';
import {classifyStep,toolFilePaths} from './native-transcript.js';
import { SEND_LABELS, uncertainSend, sendStateOf, sendLocked, lookupFailureState, sameSend, createSendRecovery } from './send-state.js';
import { pastesAsFile, pastedTextName, readPastedFile } from './pasted-text.js';
import {answerContent,answerPlainText,questionsContent,questionsPlainText} from './question-answer.js';

/** Typed text that grows this long moves into an attachment too; pasted text moves at a much lower limit (pasted-text.js). The file keeps the original line breaks, whitespace and trailing characters. */
export function longTextFileName(text) {
  if (text.length <= 8000 && text.split(/\r\n|\r|\n/).length <= 80) return null;
  return pastedTextName(text);
}

/** Refresh real terminal processes before CLI probes; stale takeover receipts let the original queued work continue. */
export function createRoleRefresh({api,refreshState,getData,getProject,getProbeRole=role=>role,button,feedback,onUpdate=()=>{}}) {
  let busy=false;
  const notices=new Map(),checks=new Map(),terminalChecks=new Map();
  const binding=role=>JSON.stringify([role.nodeId,role.runtime,role.model]);
  const setCheck=(role,state)=>checks.set(role.id,{...state,binding:binding(role),checkedAt:new Date().toISOString()});
  const transient=error=>![401,403,429].includes(error.status)&&(error.isNetworkError||error.status>=500||/timed? ?out|disconnect|ECONNRESET|ETIMEDOUT|temporarily unavailable|超时|断开|暂时不可用/i.test(error.message||''));
  const rolesFor=id=>(getData().roles||[]).filter(role=>role.projectId===id&&!role.archivedAt);
  function update() {
    const project=getProject(),notice=notices.get(project?.id);
    button.disabled=busy||!project||!rolesFor(project.id).length;
    button.classList.toggle('is-refreshing',busy);button.setAttribute('aria-busy',String(busy));
    button.title=busy?'Querying CLI status and remaining quota…':'Refresh role status and remaining quota';
    feedback.hidden=!notice;feedback.textContent=notice||'';
  }
  /** Both refresh buttons share one per-project check; offline/old Workers are reported without removing their lock. */
  function refreshTerminals() {
    const project=getProject();if(!project)return refreshState().then(()=> '');
    if(terminalChecks.has(project.id))return terminalChecks.get(project.id);
    const operation=(async()=>{const result=await api(`/api/projects/${encodeURIComponent(project.id)}/terminals/refresh`,{method:'POST',json:{},signal:AbortSignal.timeout(25000)});
      const summary=t('Terminal processes checked: {released} returned, {active} running, {unknown} unverified.',result);
      const reasons=[...new Set(result.results.filter(r=>r.reason).map(r=>r.reason))];
      notices.set(project.id,[summary,...reasons].join(' '));await refreshState({quiet:true});update();onUpdate();return [summary,...reasons].join(' ');
    })().finally(()=>terminalChecks.delete(project.id));terminalChecks.set(project.id,operation);return operation;
  }
  async function refresh() {
    const project=getProject();
    if(busy||!project||!rolesFor(project.id).length)return;
    // Capture the selected model before awaiting device reports. A late result must match the card's current binding.
    const roles=rolesFor(project.id).map(getProbeRole),workers=getData().workers||[],groups=new Map();
    for(const role of roles){const group=groups.get(role.nodeId)||[];group.push(role);groups.set(role.nodeId,group);}
    busy=true;notices.set(project.id,'Refreshing CLI status and remaining quota…');for(const role of roles)setCheck(role,{state:'checking'});update();onUpdate();
    const warnings=[];let checked=0,retried=0,terminalSummary='';
    try {
      try{terminalSummary=await refreshTerminals();}catch(error){warnings.push(t('Terminal check failed: {message}',{message:error.message}));}
      await Promise.all([...groups].map(async([nodeId,members])=>{
        const worker=workers.find(item=>item.id===nodeId),label=worker?.name||members.map(role=>role.name).join(t(', '));
        if(!worker?.online){warnings.push(t('{label}: device offline or not connected', { label }));for(const role of members)setCheck(role,{state:'failed',error:'Device offline or not connected'});return;}
        if(!worker.capabilities?.runtimeDiscovery){warnings.push(t('{label}: Worker does not support status refresh', { label }));for(const role of members)setCheck(role,{state:'failed',error:'Worker does not support status refresh; please update the device'});return;}
        try {
          let result;
          for(let attempt=0;attempt<2;attempt++){
            try{
              result=await api(`/api/workers/${encodeURIComponent(nodeId)}/runtimes`,{method:'POST',json:{},signal:AbortSignal.timeout(30000)});
              const temporary=result.runtimes?.find(r=>members.some(role=>role.runtime===r.type)&&!r.available&&transient({message:r.reason}));
              if(!attempt&&temporary){retried++;continue;}
              break;
            }catch(error){if(attempt||!transient(error))throw error;retried++;}
          }
          checked++;
          for(const role of members){const report=result.runtimes?.find(r=>r.type===role.runtime);setCheck(role,report?{state:'checked',report}:{state:'failed',error:'No check result returned for this CLI'});}
          for(const runtime of new Set(members.map(role=>role.runtime))) {
            const report=result.runtimes?.find(item=>item.type===runtime);
            const names=members.filter(role=>role.runtime===runtime).map(role=>role.name).join(t(', '));
            if(!report?.available)warnings.push(t('{names}: CLI unavailable', { names }));
            else if(report.quotaStatus!=='ok'||report.quotaStale||!report.quota)warnings.push(t('{names}: latest quota not obtained', { names }));
          }
        }catch(error){warnings.push(t('{label}: {message}', { label, message: error.message }));for(const role of members)setCheck(role,{state:'failed',error:error.message});}
      }));
      await refreshState({quiet:true});
      const devices = t(checked===1?'{count} device':'{count} devices', { count: checked });
      notices.set(project.id,`${terminalSummary?terminalSummary+' ':''}${warnings.length?t('Checked {devices}; {warnings}. Quota that could not be obtained keeps its previous value or is unknown', { devices, warnings: warnings.join(t('; ')) }):t('Refreshed role status and quota on {devices} · {time}', { devices, time: timeText(new Date()) })}${retried?t(retried===1?' · {count} transient check failure was retried':' · {count} transient check failures were retried', { count: retried }):''}${t('. Old tasks were not re-run; history is preserved.')}`);
    }catch(error){notices.set(project.id,t('Refresh incomplete: {message}', { message: error.message }));}
    finally{busy=false;update();onUpdate();}
  }
  button.addEventListener('click',()=>void refresh());
  update();
  return {refresh,refreshTerminals,update,getCheck:role=>{const check=checks.get(role.id);return check?.binding===binding(role)?check:null;}};
}

// Keep committed paragraphs separate from the incomplete segment: a CLI snapshot can replace either.
function streamBuffer() { return { committed:'', lastParagraph:'', pending:'', tool:'', command:'' }; }
// Item states that mean a tool ended (the same set the queue adapters use, plus interrupted).
const TOOL_ENDED=new Set(['completed','failed','declined','cancelled','canceled','error','success','interrupted']);
function appendEvent(buffer,event) {
  const p=event.payload||{}, text=p.text||p.message||'';
  if(event.type==='text')buffer.pending+=text;
  else if(event.type==='message'&&text){
    if(p.phase==='final_answer'){buffer.committed='';buffer.lastParagraph='';buffer.pending=text;}
    else {
      if(buffer.lastParagraph!==text){
        buffer.committed+=(buffer.committed?'\n\n':'')+text;
        buffer.lastParagraph=text;
      }
      buffer.pending='';
    }
  }else if(event.type==='tool'){
    buffer.tool=p.text||p.name||'Working';
    // A running command is named by what it runs (its first line), not only by the tool that runs it ("run_command").
    const command=p.item&&typeof p.item==='object'&&!TOOL_ENDED.has(String(p.item.status||'').toLowerCase())?classifyStep(p.item).command:null;
    buffer.command=typeof command==='string'&&command.trim()?command.trim().split('\n')[0].slice(0,120):'';
  }
}
function streamBody(buffer){
  return (buffer.committed+(buffer.committed&&buffer.pending?'\n\n':'')+buffer.pending).trim() || (buffer.command?t('Running: {command}',{command:buffer.command}):buffer.tool?t('{tool}…',{tool:buffer.tool}):'');
}

/** Reconstruct text for a saved event window or a newly selected post-answer segment. */
export function extractLiveText(events) {
  const buffer=streamBuffer();
  for(const event of events||[])appendEvent(buffer,event);
  return streamBody(buffer);
}

/** Ordered deltas append in place. An overlap or out-of-order receipt rebuilds the canonical sequence once. */
export function mergeLiveEvents(previous,incoming){
  if(previous&&!incoming.length)return previous;
  let live=previous, last=previous?.seq??-Infinity;
  for(const event of incoming){
    if(event.seq<=last){
      incoming=[...new Map([...(previous?.events||[]),...incoming].map(e=>[e.seq,e])).values()].sort((a,b)=>a.seq-b.seq);
      live=null;break;
    }
    last=event.seq;
  }
  live??={events:[],buffer:streamBuffer(),segment:null,seq:0,text:'',paths:null};
  for(const event of incoming){
    live.events.push(event);live.seq=event.seq;appendEvent(live.buffer,event);
    if(live.segment&&event.seq>live.segment.after)appendEvent(live.segment.buffer,event);
    if(event.type==='tool')live.paths=null;
  }
  live.text=streamBody(live.buffer);
  return live;
}

/** Only the crossing of an answered question changes the start of the visible stream. */
export function liveTextAfter(live,after){
  if(!live||!after)return live?.text||'';
  if(live.segment?.after!==after){
    const buffer=streamBuffer();
    for(const event of live.events)if(event.seq>after)appendEvent(buffer,event);
    live.segment={after,buffer};
  }
  return streamBody(live.segment.buffer);
}

/** A chat notice for a failed final state must not overwrite the streamed body already received. */
export function fullRunReply(run, text, message) { return run?.result || text || message?.text || ''; }

/** Match the room publisher: explicit business reports are never replaced by a compact handoff wait. */
/** A note a role posted during its turn (wb note) is sent and done: only the turn's final reply (`result-<runId>`) follows
 * its run, so a role shows one running state however many notes it posts. */
export const midTurnNote = message => message?.sender === 'agent' && Boolean(message.runId) && message.id !== `result-${message.runId}`;

export function quietHandoff(run,data={}) {
  const report=data.runReports?.find(report=>report.id===run?.id)||run?.report;
  return run?.status==='succeeded'&&Boolean(run.handoffWait?.requestId)&&!['passed','failed','blocked','needs_input'].includes(report?.verdict);
}

/** Delivery status does not mean understanding or business approval; late records can only serve as historical material. */
export function discussionDisplay(message,data) {
  if(message.kind!=='discussion'||!message.discussion?.messageId)return null;
  const meta=message.discussion,thread=data.discussionThreads?.find(t=>t.id===meta.threadId),delivery=data.discussionDeliveries?.find(d=>d.messageId===meta.messageId);
  const to=data.roles?.find(r=>r.id===meta.toRoleId)?.name||data.runs?.find(r=>r.roleId===meta.toRoleId)?.roleSnapshot?.name||meta.toRoleId;
  const historical=meta.late||(thread&&thread.currentQuestionId!==meta.questionId);
  const task=data.tasks?.find(t=>t.id===thread?.taskId),blocked=task?.discussionResumeBlocked;
  const after=blocked?data.runs?.find(r=>r.id===blocked.afterRunId):null;
  const canResume=!historical&&thread?.status==='resolved'&&!blocked?.confirmed&&blocked?.threadId===thread.id&&['failed','interrupted'].includes(after?.status)
    &&!after.stopRequested&&!after.controlLost&&after.discussionCleanup?.turnEnded===true&&after.discussionCleanup?.toolsClosed===true;
  const canStop=!historical&&task?.status!=='cancelled'&&Boolean(task?.currentRunId)
    &&(task.discussionWait?.threadId===thread?.id||blocked?.threadId===thread?.id);
  const state=historical?'Historical note; task not resumed':thread?.status==='resolved'?'Question resolved':thread?.status==='cancelled'?'Question cancelled':
    ({queued:'Awaiting delivery',dispatched:'Delivering',runtime_accepted:'Delivered; awaiting response',consumed:'Message handled',failed:'No valid reply received',reconciling:'Execution state to be reconciled',cancelled:'Cancelled',superseded:'Superseded'}[delivery?.status]||'Recorded');
  const detail=task?.status==='cancelled'?'Original task stopped':!historical&&blocked&&thread&&blocked.threadId===thread.id?task.waitingReason:!historical&&thread?.status==='open'?(delivery?.status==='queued'?delivery.waitingReason:delivery?.error):null;
  return {to,thread,state:detail?`${state} · ${detail}`:state,canReply:!historical&&thread?.status==='open',canResume,resumeAfterRunId:canResume?after.id:null,canStop,stopRunId:canStop?task.currentRunId:null,questionId:meta.questionId};
}

/** Identify the reply target from the real call relationship; when history pagination lacks the question card, call records can still locate it. */
export function dialogueReplyDirection(message,messages,data) {
  if(message.sender!=='agent'||message.kind==='handoff'||message.id!==`result-${message.runId}`)return null;
  if(message.dialogue)return message.dialogue;
  const call=messages.find(m=>m.id===message.replyToId&&m.projectId===message.projectId)?.handoff;
  // A transferred owner answers the user, not the role that handed the task over.
  if(call)return call.kind==='transfer'?null:{from:message.senderName,to:call.fromRole};
  const run=data.runs?.find(r=>r.id===message.runId&&r.projectId===message.projectId);
  const request=data.requests?.find(r=>r.id===run?.requestId&&r.projectId===message.projectId);
  if(!request?.parentRequestId||request.kind==='continuation')return null;
  const parent=data.requests?.find(r=>r.id===request.parentRequestId&&r.projectId===message.projectId);
  const role=data.roles?.find(r=>r.id===parent?.targetRoleId&&r.projectId===message.projectId)
    ||data.runs?.find(r=>r.roleId===parent?.targetRoleId&&r.projectId===message.projectId)?.roleSnapshot;
  return role?{from:message.senderName,to:role.name}:null;
}

/** Subtasks created by the supervisor's plan may not be written to a visible message's taskIds, yet must still appear in the live chat area. */
export function unlinkedLiveTasks(messages, tasks, runs, projectId) {
  const linkedTaskIds=new Set(messages.flatMap(message=>message.taskIds || []));
  const reportedRunIds=new Set(messages.filter(message=>message.runId&&message.id===`result-${message.runId}`).map(message=>message.runId));
  const runById=new Map(runs.map(run=>[run.id,run]));
  return tasks.filter(task=>{
    if(task.switchOperationId || task.projectId!==projectId || linkedTaskIds.has(task.id))return false;
    const run=task.currentRunId ? runById.get(task.currentRunId) : null;
    if(run && reportedRunIds.has(run.id))return false;
    if(run)return ['queued','starting','running','waiting_user','stopping','reconciling'].includes(run.status);
    return ['ready','in_progress'].includes(task.status);
  }).sort((a,b)=>String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

const supervisorAlias = /^(?:manager|supervisor|\u4e3b\u7ba1|\u603b\u7ba1)$/i;
/** One queued message: who sent it to whom, then its text. Only recipients of the same message can make an inline mention active. */
function queueRow(create,from,to,text,recipients=to) {
  const info=create('div','message-queue-info has-route'),title=create('strong','queue-title');
  title.title=text;
  const aliases=recipients.some(role=>role.systemSupervisor)?supervisorAlias:null;
  let offset=0;
  for(const {start,end} of roleMentionRanges(text,recipients.map(role=>role.name),aliases)){
    title.append(text.slice(offset,start),create('span','queue-mention',text.slice(start,end)));
    offset=end;
  }
  title.append(text.slice(offset));
  info.append(queueRoute(create,from,to.map(role=>({kind:'role',name:role.name,runtime:role.runtime}))),title);
  return {info,title};
}

/** Show existing dispatches without creating a separate queue; request retries reuse the ID to avoid repeated interruptions. */
function createMessageQueue({api,refreshState,create,setError,cliRecoveryUI,onUpdate,editQueued,getConversationId,getSending=()=>[]}) {
  const panel=document.querySelector('#message-queue'),summary=panel.querySelector('summary'),list=panel.querySelector('.message-queue-list');
  // "View all" moves the live list into a dialog, where every item shows in full; closing puts it back in the tray.
  const allDialog=create('dialog','message-queue-dialog'),allHead=create('div','message-queue-dialog-head');allDialog.append(allHead);allDialog.setAttribute('aria-label',t('Queue'));
  let fullView=false,foldedByQuestion=null;
  allDialog.addEventListener('close',()=>{fullView=false;allHead.replaceChildren();panel.append(list);if(lastData)view.update(lastData,currentProject);});
  allDialog.addEventListener('click',e=>{if(e.target===allDialog)allDialog.close();});
  // Page data holds only the first 80 characters of a queued message; the dialog reads each one's full text once.
  const fullText=new Map();
  const readFull=ids=>{for(const id of ids){if(fullText.has(id))continue;fullText.set(id,null);
    api(`/api/tasks/${encodeURIComponent(id)}/detail`).then(r=>{fullText.set(id,r?.task?.prompt||'');if(fullView&&lastData)view.update(lastData,currentProject);}).catch(()=>fullText.delete(id));}};
  // While a question waits the queue stays folded in the tray: its title bar opens the full list in the dialog instead.
  summary.addEventListener('click',e=>{if(foldedByQuestion!==null&&!e.target.closest('button')){e.preventDefault();openAll();}});
  const openAll=()=>{fullView=true;if(!allDialog.isConnected)document.body.append(allDialog);allDialog.append(list);readFull([...displayedTaskIds]);if(lastData)view.update(lastData,currentProject);allDialog.showModal();};
  // The displayed queue owns these tasks until its next render, including while a drag is active.
  let displayedTaskIds=new Set();
  const commands=new Map(),pending=new Set(),steeringPending=new Set(),steeringErrors=new Map();let currentProject=null,lastData=null,optimistic=null,pausing=false;
  const queueKey=task=>Number.isFinite(task.queueOrder)?task.queueOrder:(Date.parse(task.createdAt)||0);
  // Long press reorders waiting items; Home stores the order and the scheduler runs them in that order.
  const order=createListOrder({container:list,scope:()=>`queue:${currentProject||''}`,onEnd:()=>{if(lastData){view.update(lastData,currentProject);onUpdate();}},onError:setError,
    persist:async taskIds=>{
      optimistic=taskIds;
      try{await api(`/api/projects/${encodeURIComponent(currentProject)}/queue/order`,{method:'POST',json:{taskIds}});await refreshState({quiet:true});}
      catch(error){setError(error.message);}
      finally{optimistic=null;if(lastData)view.update(lastData,currentProject);}
    }});
  const view={hasTask:id=>displayedTaskIds.has(id),
  /** While a question waits right above the input, the queue folds to its title bar; it opens again as it was once answered. */
  questionWaiting(on){if(on&&foldedByQuestion===null){foldedByQuestion=panel.open;panel.open=false;}else if(!on&&foldedByQuestion!==null){panel.open=foldedByQuestion;foldedByQuestion=null;}},
  update(data,projectId){
    lastData=data;if(order.active())return;
    // Open on each project, as the Sessions queue: queued messages and waits are shown only here. A fold stays for this project.
    if(currentProject!==projectId){panel.open=true;currentProject=projectId;optimistic=null;foldedByQuestion=null;}
    const rank=new Map((optimistic||[]).map((id,index)=>[id,index]));
    const runs=new Map((data.runs||[]).map(run=>[run.id,run]));
    let tasks=(data.tasks||[]).filter(task=>{
      if(task.projectId!==projectId||task.origin!=='chat')return false;
      if(task.status==='ready'&&!task.currentRunId)return true;
      if(!task.steering||!['ready','in_progress','blocked'].includes(task.status))return false;
      const run=runs.get(task.currentRunId);
      // Creating a Run is not input acceptance. Keep the interruption/startup visible, including a failed launch.
      return !run||!(run.inputDeliveryState==='accepted'||run.status==='succeeded');
    })
      .sort((a,b)=>Number(Boolean(b.steering))-Number(Boolean(a.steering))||(rank.size?(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity):0)||queueKey(a)-queueKey(b));
    // A message about to start is not waiting: its role is idle, nothing for that role is ahead of it and Home gave no reason
    // to wait. It shows as the role's starting card instead of in the queue (for at most 30s, so a stuck one comes back here).
    // A role runs one turn at a time per group chat; its turn in another chat does not hold this chat's message back.
    const chat=getConversationId()||projectId,inChat=record=>(record.conversationId||record.projectId)===chat;
    const busyRoles=new Set((data.runs||[]).filter(r=>r.projectId===projectId&&inChat(r)&&['queued','starting','running','waiting_user','stopping','reconciling'].includes(r.status)).map(r=>r.roleId));
    const firstForRole=new Map();for(const task of [...tasks].filter(inChat).sort((a,b)=>queueKey(a)-queueKey(b)))if(!firstForRole.has(task.roleId))firstForRole.set(task.roleId,task.id);
    const starting=task=>!task.steering&&!task.waitingReason&&!data.chatQueuePaused&&!busyRoles.has(task.roleId)
      &&firstForRole.get(task.roleId)===task.id&&Date.now()-Date.parse(task.createdAt)<30000;
    tasks=tasks.filter(task=>!starting(task));
    const conversation=getConversationId()||projectId;
    // Open waits of this chat sit in the queue at the slot their wake will run in; they hold nothing back and can be dragged.
    const waits=(data.queuedWaits||[]).filter(w=>w.projectId===projectId&&w.conversationId===conversation);
    const items=[...tasks.map(task=>({id:task.id,task,key:queueKey(task)})),...waits.map(wait=>({id:wait.id,wait,key:wait.queueOrder}))]
      .sort((a,b)=>Number(Boolean(b.task?.steering))-Number(Boolean(a.task?.steering))||(rank.size?(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity):0)||a.key-b.key);
    // A send that will wait is listed here at once, last, until Home's queued tasks for it arrive.
    for(const sending of getSending())items.push({id:`sending:${sending.id}`,sending});
    displayedTaskIds=new Set(tasks.map(task=>task.id));
    // A message queued while the dialog is open is read in full too.
    if(fullView)readFull([...displayedTaskIds]);
    list.classList.toggle('is-orderable',Boolean(data.capabilities?.queueOrder)&&items.length>1);
    panel.hidden=!items.length;list.replaceChildren();if(!items.length&&allDialog.open)allDialog.close();
    // Pause/resume at the right of the title, as on the Sessions queue: paused messages wait after the running replies end.
    const paused=Boolean(data.chatQueuePaused)&&items.some(item=>item.task||item.sending);panel.classList.toggle('is-paused',paused);
    // The same title bar in the tray and, while it is open, in the "View all" dialog: icon, title, pause, then View all or Close.
    const titleBar=inDialog=>{
    const icon=create('span','message-queue-icon');icon.innerHTML=UI_ICON.queue;
    // A role waiting for a reply has a slot here, but no message pending dispatch.
    const queued=items.length-waits.length;
    const label=!waits.length?t('Queue · {v}',{v:queued})
      :queued?t('Queued {queued} · Replies pending {waiting}',{queued,waiting:waits.length})
      :t('Awaiting replies · {v}',{v:waits.length});
    const title=create('span','message-queue-title',label),head=[icon,title];
    if(paused)head.push(create('span','message-queue-paused',t('Paused')));
    if(data.capabilities?.queuePause&&tasks.length){
      const toggle=create('button',`icon-button message-queue-pause${paused?' is-paused':''}`),label=t(paused?'Resume the queue':'Pause the queue: keep these messages after the current replies end');
      toggle.type='button';toggle.innerHTML=UI_ICON[paused?'play':'pause'];toggle.querySelector('svg')?.setAttribute('aria-hidden','true');toggle.title=label;toggle.setAttribute('aria-label',label);toggle.disabled=pausing;
      // Inside <summary>: the click must not fold the queue.
      toggle.onclick=async e=>{e.preventDefault();e.stopPropagation();pausing=true;toggle.disabled=true;
        try{await api(`/api/projects/${encodeURIComponent(projectId)}/queue/pause`,{method:'POST',json:{paused:!paused,conversationId:conversation}});await refreshState({quiet:true});}
        catch(error){setError(error.message);}finally{pausing=false;if(lastData)view.update(lastData,currentProject);}};
      head.push(toggle);
    }
    const end=create('button',`icon-button ${inDialog?'message-queue-close':'message-queue-all'}`);end.type='button';
    if(inDialog){closeIcon(end);end.title=t('Close');end.onclick=()=>allDialog.close();}
    else{end.innerHTML=UI_ICON.fullscreen;end.title=t('View all');end.onclick=e=>{e.preventDefault();e.stopPropagation();openAll();};}
    end.setAttribute('aria-label',end.title);head.push(end);return head;};
    summary.replaceChildren(...titleBar(false));
    // Redrawn on every refresh: a focused button in the dialog's title bar keeps the focus (keyboard users stay in place).
    if(fullView){const focused=allHead.contains(document.activeElement)?[...document.activeElement.classList].find(name=>name.startsWith('message-queue-')):null;allHead.replaceChildren(...titleBar(true));if(focused)allHead.querySelector(`.${focused}`)?.focus();}
    if(!items.length)return;
    const roles=[...(data.roles||[]),...(data.supervisorRoles||[])].filter(role=>role.projectId===projectId);
    const byId=new Map(roles.map(role=>[role.id,role]));
    const target=task=>task.roleSnapshot||byId.get(task.roleId)||{name:t('Role')};
    // Several tasks may share one user message. Group once, including recipients that started before the others.
    const recipients=new Map();
    for(const task of tasks)if(task.sourceMessageId)recipients.set(task.sourceMessageId,[]);
    for(const task of data.tasks||[]){
      if(task.projectId===projectId&&inChat(task)&&task.origin==='chat')recipients.get(task.sourceMessageId)?.push(target(task));
    }
    const senders=new Map((data.queuedSenders||[]).map(entry=>[entry.id,entry.from]));
    for(const item of items) {
      if(item.wait) {
        const wait=item.wait,row=create('div','message-queue-item is-wait');
        if(data.capabilities?.queueOrder){row.dataset.orderId=wait.id;row.title=t('Long press to drag and reorder');}
        const names=[...new Set(wait.waitingFor.map(w=>w.roleName||byId.get(w.roleId)?.name||t('Role')))].join(t(', '));
        // Without a readable dependency list (or in the moment before the wake exists) say only that it waits.
        const label=wait.waitingFor.length?t('Waiting for results from {names} ({open}/{total} still out); the reply runs here when they are back',{names,open:wait.waitingFor.length,total:wait.total})
          :t('Waiting for results; the reply runs here when they are back');
        const owner=byId.get(wait.roleId)||{name:wait.roleName||t('Role')};
        const from=wait.waitingFor.map(w=>({kind:'role',name:w.roleName||byId.get(w.roleId)?.name,runtime:byId.get(w.roleId)?.runtime}));
        row.append(queueRow(create,from,[owner],label,[]).info);list.append(row);continue;
      }
      if(item.sending){
        const sending=item.sending,row=create('div','message-queue-item is-sending');
        const targets=sending.roles.map(name=>roles.find(role=>role.name===name)||{name});
        const guest=shareGuestName(),{info}=queueRow(create,[guest?{kind:'guest',name:guest}:{kind:'me'}],targets,sending.text);
        info.append(create('span','message-queue-status',t(sending.status)));row.append(info);list.append(row);continue;
      }
      const task=item.task;
      // Being added to a turn only while that turn is still going (role-steering.mjs supplementPending).
      const supplementing=Boolean(task.supplementing)&&!['succeeded','failed','interrupted','cancelled'].includes(runs.get(task.supplementing.runId)?.status);
      const row=create('div','message-queue-item');
      if(data.capabilities?.queueOrder&&!task.steering&&!supplementing&&!steeringPending.has(task.id)){row.dataset.orderId=task.id;row.title=t('Long press to drag and reorder');}
      const text=fullView?fullText.get(task.id)||task.prompt||task.title:task.title||task.prompt;
      const {info,title}=queueRow(create,senders.get(task.id)||[],[target(task)],text||'',recipients.get(task.sourceMessageId));
      // Keep the tray compact. The full list also exposes the reason on a touch screen.
      const reason=task.status==='ready'&&!task.currentRunId&&!supplementing&&task.waitingReason;
      title.title=[task.prompt||task.title,reason].filter(Boolean).join('\n');
      if(fullView&&reason)info.append(create('span','queue-reason',reason));
      row.append(info);
      // Supervisor plans/consultations are not messages the user just sent and must not pose as a manual steering entry.
      const human=!task.planId&&!task.scheduledJobId&&!task.continuationRunId&&!task.requiresCoordination;
      if(human&&!task.steering&&!supplementing){
        const edit=create('button','icon-button message-queue-edit');edit.type='button';edit.innerHTML=UI_ICON.edit;edit.title='Return queued message to input';edit.setAttribute('aria-label',t('Return queued message to input'));
        edit.disabled=pending.has(task.id);edit.onclick=async()=>{if(allDialog.open)allDialog.close();pending.add(task.id);edit.disabled=true;try{await editQueued(task);}finally{pending.delete(task.id);edit.disabled=false;}};row.append(edit);
      }
      if(human) {
        const run=runs.get(task.currentRunId),stopped=(task.steering?.waitForRunIds||[]).map(id=>runs.get(id));
        const error=task.steering?(task.error||run?.error||stopped.find(r=>r?.status==='reconciling')?.error):steeringErrors.get(task.id);
        // Claude and Codex roles take the message into their running turn rather than being interrupted (role-steering.mjs supplement).
        const adds=Boolean(data.capabilities?.groupSupplement)&&['claude','codex'].includes(task.roleSnapshot?.runtime)&&busyRoles.has(task.roleId)
          &&(data.runs||[]).some(r=>r.roleId===task.roleId&&r.status==='running'&&(r.conversationId||r.projectId)===(task.conversationId||task.projectId));
        const busy=(Boolean(task.steering)||supplementing||steeringPending.has(task.id))&&!error;
        row.classList.toggle('is-error-card',Boolean(error));
        const steer=create('button',`icon-button message-queue-steer${busy?' is-active':''}${error?' is-error':''}`);steer.type='button';
        steer.setAttribute('aria-busy',String(busy));steer.setAttribute('aria-label',error?t('Steering needs attention'):t(busy?'Steering':'Steer now'));
        steer.innerHTML=busy?'<svg class="message-queue-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" opacity=".2"/><path d="M12 4a8 8 0 0 1 8 8"/></svg>':error?'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/></svg>':'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3 10.5 13.5"/><path d="M21 3 14.5 21l-4-7.5L3 9.5z"/><path d="M3.5 17.5H7M2.5 21H6"/></svg>';
        steer.title=error?t('Steering needs attention: {reason}',{reason:error}):supplementing||busy&&adds?t('Adding to this role current turn'):adds?t('Add to this role current turn without interrupting it'):busy?[t('Interrupting and starting this message'),task.waitingReason].filter(Boolean).join(' · '):busyRoles.has(task.roleId)?t('Interrupt this role now; run this message in the same conversation. The old task will not resume automatically; existing changes are kept'):t('Run this message first; nothing is interrupted, and a pending wait keeps its place in the queue');
        steer.disabled=Boolean(task.steering)||supplementing||pending.has(task.id)||!(data.capabilities?.roleSteering>=2);
        if(!(data.capabilities?.roleSteering>=2))steer.title='Steer now becomes available after the service is upgraded';
        steer.onclick=async()=>{
          pending.add(task.id);steeringPending.add(task.id);steeringErrors.delete(task.id);setError('');view.update(lastData,currentProject);
          if(!commands.has(task.id))commands.set(task.id,crypto.randomUUID());
          try {
            const receipt=await api(`/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/steer`,{method:'POST',json:{mode:'replace',commandId:commands.get(task.id),conversationId:task.conversationId||task.projectId}});
            // A successful stop request stays busy even if the following workspace refresh fails.
            const current=lastData.tasks?.find(t=>t.id===task.id);if(current&&receipt.supplementing)current.supplementing={runId:receipt.runId};else if(current&&!receipt.queuedFirst)current.steering=receipt;
            await refreshState({quiet:true});
          }
          catch(error){steeringErrors.set(task.id,error.message);setError(error.message);}
          finally{pending.delete(task.id);steeringPending.delete(task.id);if(lastData)view.update(lastData,currentProject);onUpdate();}
        };
        row.append(steer);
      }
      // A queued task has no chat placeholder; keep its existing recovery action accessible here.
      const recovery=cliRecoveryUI.button(task);
      if(recovery){recovery.className='icon-button cli-recovery-open';row.append(recovery);}
      const cancel=closeIcon(create('button','icon-button'));cancel.type='button';cancel.title='Cancel queued item';cancel.setAttribute('aria-label',t('Cancel queued item {v} {v2}', { v: task.roleSnapshot?.name||t('Role'), v2: task.title||'' }));
      cancel.disabled=pending.has(task.id)||Boolean(task.currentRunId)||supplementing||task.status!=='ready';cancel.onclick=async()=>{
        cancel.disabled=true;try{await api(`/api/tasks/${encodeURIComponent(task.id)}/cancel`,{method:'POST',json:{}});await refreshState({quiet:true});}catch(error){setError(error.message);cancel.disabled=false;}
      };row.append(cancel);list.append(row);
    }
  }};
  return view;
}

/** The chat only handles display and user actions; role selection, idempotency and scheduling are validated by Home. */
export function createRoomUI({ api, showChatPage, documentPreview, refreshState, openTask, stopRun, decideApproval, create, formatTime, setError, configureDevice, openSideAsk }) {
  const historyViewer=createHistoryViewer({api});
  const cliRecoveryUI=createCliRecoveryUI({api,refreshState,getData:()=>data,create});
  const messageQueue=createMessageQueue({api,refreshState,create,setError,cliRecoveryUI,onUpdate:()=>renderMessages(),editQueued,getConversationId:()=>conversationId,getSending:()=>queuedSends()});
  const feed = document.querySelector('#chat-feed');
  // Configuration, plans and messages share one scroll area so status cards do not permanently crowd out the body.
  const scroller = document.querySelector('#chat-scroll');
  const jump = attachJumpToBottom(scroller, document.querySelector('#content-grid'));
  // Cards drawn in the first frame of a chat being opened; older ones held back follow a frame later.
  const OPENING_CARDS = 20;
  let heldBack = null;
  const form = document.querySelector('#chat-form');
  const input = form.elements.text;
  const send = form.querySelector('[type="submit"]');send.innerHTML=UI_ICON.sendSolid;
  // Send is an icon inside the field; its state reads through the tooltip and accessible name.
  const sendLabel=label=>{send.title=t(label);send.setAttribute('aria-label',t(label));};
  const quoteBar = document.querySelector('#chat-quote');
  // A role's question to the user (AskUserQuestion / request_user_input) waits above the composer; its turn waits with it.
  // It takes focus only when nothing else has it: a question arriving must not pull the cursor out of a dialog or the composer.
  const askCard=createAskCard({t,shouldFocus:()=>!document.activeElement||document.activeElement===document.body,onSend:async(entry,body)=>{
    try{await api(`/api/approvals/${encodeURIComponent(entry.key)}`,{method:'POST',json:{...(body.skip?{skip:true}:{answers:body.answers}),commandId:crypto.randomUUID()}});await refreshState({quiet:true});return true;}
    catch(error){setError(error.message);return false;}}});
  // The question waits in the composer tray, right above the input and under the queue.
  document.querySelector('.chat-tray').append(askCard.node);
  /** The oldest waiting question of this chat; the others follow once it is answered. */
  function renderQuestions(){
    const chatOf=run=>run.conversationId||data.tasks?.find(task=>task.id===run.taskId)?.conversationId||run.projectId;
    const waiting=(data.approvals||[]).filter(a=>a.kind==='question'&&a.status==='pending'&&Array.isArray(a.questions)&&a.questions.length).map(a=>({a,run:data.runs?.find(r=>r.id===a.runId)}))
      .filter(({run})=>run&&run.projectId===projectId&&chatOf(run)===(conversationId||projectId)&&run.status==='waiting_user').sort((x,y)=>String(x.a.createdAt||'').localeCompare(String(y.a.createdAt||'')));
    const first=waiting[0];
    messageQueue.questionWaiting(Boolean(first));
    askCard.render(first?{key:first.a.id,title:t('Question from {role}',{role:first.run.roleSnapshot?.name||t('Role')})+(waiting.length>1?` · ${t('{v} waiting',{v:waiting.length})}`:''),question:{id:first.a.questionId||first.a.id,questions:first.a.questions}}:null);
  }
  const roleDialog = document.querySelector('#role-dialog');
  const roleForm = document.querySelector('#role-form');
  const roleCommandWarnings={};
  for(const key of ['responsibility','instructions']) {
    const warning=create('p','workspace-note full-width');warning.dataset.retiredWarning=key;
    roleForm.elements[key].after(warning);roleCommandWarnings[key]=warning;
    roleForm.elements[key].addEventListener('input',()=>renderRetiredCommandWarning(warning,roleForm.elements[key].value,t));
  }
  const chatModelNote=create('p','workspace-note full-width','The model and effort apply to this chat only; the other settings to every chat in this project.');roleForm.prepend(chatModelNote);
  const roleHistory=createRoleHistoryTabs({getConversationId:()=>conversationId,host:roleDialog,settings:roleForm,getData:()=>data,getRole:()=>editingRoleSnapshot,api,refreshState,create,formatTime,openTask});
  const cliSwitch=createRoleSwitchUI({api,refreshState});
  const roleError = document.querySelector('#role-error');
  const older = document.querySelector('#load-older');
  const pageActions = document.querySelector('#chat-page-actions');
  const newer = document.querySelector('#load-newer');
  const latest = document.querySelector('#chat-latest');
  const mentionMenu = document.querySelector('#mention-menu');
  const attachTray = document.querySelector('#chat-attachments');
  const fileInput = document.querySelector('#chat-file-input');
  const attachButton = document.querySelector('#chat-attach');
  const uploadCounts = new Map();
  const textUploads = new Map();
  const attachmentUrls = new Map();
  const previewDialog = create('dialog', 'attachment-dialog');
  document.body.append(previewDialog);
  window.addEventListener('pagehide', () => { for (const promise of attachmentUrls.values()) void promise.then(url => URL.revokeObjectURL(url)).catch(()=>{}); });

  /** Preview and download reuse the authenticated API and never put the access token in a link. */
  function attachmentUrl(item) {
    const key = `${item.projectId}:${item.id}`;
    if (!attachmentUrls.has(key)) attachmentUrls.set(key, api(`/api/projects/${encodeURIComponent(item.projectId)}/attachments/${item.id}`, { blob:true }).then(blob => URL.createObjectURL(blob)).catch(e => { attachmentUrls.delete(key); throw e; }));
    return attachmentUrls.get(key);
  }
  /** Markdown attachments reuse the safe renderer; viewing and copying both use the full body. */
  function previewText(text, name, downloadUrl = null) {
    previewDialog.className = 'message-fullscreen';
    previewDialog.setAttribute('aria-label', 'Full attachment text');
    const header = create('div', 'message-fullscreen-heading');
    // A Markdown file is shown rendered in Simplified, any other file as it is: Copy takes the same text.
    const markdown=/\.(md|markdown)$/i.test(name);
    header.append(create('strong', '', name), copyMessageButton(text,undefined,{raw:!markdown}), iconAction('close', 'Close attachment preview', () => previewDialog.close()));
    if (downloadUrl) header.insertBefore(iconAction('original', 'Download original', () => {
      const link = create('a'); link.href = downloadUrl; link.download = name; link.click();
    }), header.lastChild);
    const body = create('div', 'message-fullscreen-body');
    const content = create('div', 'message-fullscreen-content');
    content.append(markdown ? renderMarkdown(simplifiedCliOutput(text)) : create('pre', 'attachment-text', text));
    body.append(content); previewDialog.replaceChildren(header, body);
    if (!previewDialog.open) previewDialog.showModal();
  }
  function attachmentCard(item, removable = false, ownerId = scopeId) {
    // A sent picture or video is only its preview: name, size and download live in the viewer it opens.
    // Videos uploaded before Home recognised them are typed by their name.
    const video = item.mime.startsWith('video/') || item.mime === 'application/octet-stream' && /\.(?:mp4|m4v|mov|webm)$/i.test(item.name), preview = !removable && (item.mime.startsWith('image/') || video);
    const card = create('div', `attachment-card${preview ? ' is-preview' : item.mime.startsWith('image/') ? '' : ' attachment-file-card'}${removable && item.pastedText ? ' attachment-text-card' : ''}`);
    card.title = item.name;
    const open = button('', async () => {
      try {
        const url = await attachmentUrl(item);
        // Pictures open in the same viewer as media named in replies: download, copy, close; name, size and the message time.
        if (item.mime.startsWith('image/')) {
          openImageLightbox({ name:item.name, size:item.size, at:open.closest('.chat-row')?.querySelector('time[datetime]')?.getAttribute('datetime')||null, url, from:open });
        } else if (preview) {
          openVideoLightbox({ name:item.name, size:item.size, at:open.closest('.chat-row')?.querySelector('time[datetime]')?.getAttribute('datetime')||null, url, from:open });
        } else if (/\.(md|markdown|txt)$/i.test(item.name)) {
          const response = await fetch(url);
          previewText(await response.text(), item.name, url);
        } else if (removable) {
          // 不支持正文预览的草稿附件也先显示详情，不在点击卡片时直接下载。
          previewDialog.className = 'attachment-dialog';
          previewDialog.setAttribute('aria-label', item.name);
          const link = create('a', '', 'Download original'); link.href = url; link.download = item.name;
          previewDialog.replaceChildren(iconAction('close','Close',()=>previewDialog.close()),create('p','attachment-text',item.name),create('p','',`${item.size} B`),link);
          previewDialog.showModal();
        } else {
          const link = create('a'); link.href = url; link.download = item.name; link.click();
        }
      } catch (e) { setError(e.message); }
    }, 'attachment-open');
    if (item.mime.startsWith('image/')) {
      const thumb = create('img'); thumb.alt = item.name; open.append(thumb); if (!removable) markImageOpener(open);
      void attachmentUrl(item).then(url=>{thumb.src=url;}).catch(()=>{thumb.alt='Preview failed to load; click to retry';});
    } else if (preview) {
      // The first frame stands for the video; the play mark says it is one.
      const frame = create('video'); frame.muted = true; frame.preload = 'metadata'; frame.setAttribute('playsinline', ''); frame.setAttribute('aria-hidden', 'true');
      frame.addEventListener('loadedmetadata', () => { frame.currentTime = Math.min(0.1, frame.duration || 0); }, { once:true });
      open.append(frame, create('span', 'attachment-play')); open.setAttribute('aria-label', item.name); markImageOpener(open);
      void attachmentUrl(item).then(url=>{frame.src=url;}).catch(()=>{});
    } else open.append(fileGlyph(item.name, 'attachment-file-icon'));
    if (!preview) open.append(create('span','attachment-name',item.name),create('small','',item.size<1024?`${item.size} B`:`${(item.size/1024).toFixed(1)} KB`));
    card.append(open);
    if (!removable && !preview) card.append(iconAction('transfer', 'Send to device', () => openAttachmentTransfer(item)));
    if (removable) card.append(closeIcon(button('', () => {
      const d = drafts[ownerId]; if (d?.pending || sendingProject === ownerId) return;
      d.attachments = (d.attachments || []).filter(a=>a.id!==item.id); composer();
    },'attachment-remove'), t('Remove attachment')));
    return card;
  }

  let transferDialog;
  /** File transfer is independent of dispatch: the user picks a target device and the Worker writes to the project temp folder. */
  function openAttachmentTransfer(item) {
    if(!transferDialog){transferDialog=create('dialog','attachment-transfer-dialog');transferDialog.setAttribute('aria-label','Send to device');document.body.append(transferDialog);}
    transferDialog.replaceChildren();
    const header=create('div','dialog-heading');header.append(create('h2','','Send to device'),iconAction('close','Close',()=>transferDialog.close()));
    const select=create('select');select.setAttribute('aria-label','Target device');
    const bindings=(data.workspaces||[]).filter(w=>w.projectId===item.projectId);
    const workers=(data.workers||[]).filter(w=>bindings.some(b=>b.nodeId===w.id)).sort((a,b)=>Number(b.nodeKind==='cloud')-Number(a.nodeKind==='cloud'));
    for(const worker of workers){const ready=worker.online&&worker.capabilities?.attachmentTransfer===1;const option=create('option','',`${workerDisplayName(worker)}${!worker.online?t(' · Offline'):!ready?t(' · Upgrade required'):''}`);option.value=worker.id;option.disabled=!ready;select.append(option);}
    select.value=workers.find(w=>w.online&&w.capabilities?.attachmentTransfer===1)?.id||'';
    const status=create('p','workspace-note');status.setAttribute('role','status');
    const paths=create('div','attachment-transfer-paths');
    const action=button('Transfer file',async b=>{
      const nodeId=select.value;if(!nodeId)return;
      let id=requestIds.get(nodeId);
      if(!id){id=crypto.randomUUID();requestIds.set(nodeId,id);}
      b.disabled=true;select.disabled=true;status.textContent='Transferring and verifying the file, please wait…';
      try {
        const result=await api(`/api/projects/${encodeURIComponent(item.projectId)}/attachment-transfers`,{method:'POST',json:{clientTransferId:id,nodeId,attachmentIds:[item.id]}});
        await refreshState({quiet:true});
        status.textContent='Transfer complete; file size and SHA-256 verified.';showPaths(result.files);b.textContent='Send another';requestIds.delete(nodeId);
      } catch(e) {status.textContent=t('Transfer incomplete: {message}. Click retry to reuse the same batch.', { message: e.message });b.textContent='Retry transfer';}
      finally {b.disabled=false;select.disabled=false;}
    },'primary');
    const requestIds=new Map();
    function showPaths(files) {
      paths.replaceChildren();
      for(const file of files||[]) {const row=create('div','attachment-transfer-path');row.append(create('code','',file.path),copyMessageButton(file.path,undefined,{raw:true}));paths.append(row);}
    }
    function targetChanged() {
      action.disabled=!select.value;action.textContent='Transfer file';paths.replaceChildren();
      const binding=bindings.find(b=>b.nodeId===select.value);
      status.textContent=binding?t('Target folder: {localRoot}/.workbench/tmp/attachments/. Files only; no model is started.', { localRoot: binding.localRoot }):'No device can receive files right now. Prepare a folder in Project Settings and confirm the device is online in Basic Settings.';
      const recent=(data.attachmentTransfers||[]).filter(t=>t.projectId===item.projectId&&t.nodeId===select.value&&t.attachmentIds.includes(item.id)).at(-1);
      if(recent?.status==='completed'){showPaths(recent.files);action.textContent='Send another';}
      else if(recent && recent.attachmentIds.length===1 && ['failed','transferring'].includes(recent.status)){requestIds.set(select.value,recent.id);action.textContent='Retry transfer';}
      if(!recent) {
        const run=(data.runs||[]).filter(r=>r.projectId===item.projectId&&r.nodeId===select.value&&r.attachmentFiles?.some(f=>f.id===item.id)).at(-1);
        if(run)showPaths(run.attachmentFiles.filter(f=>f.id===item.id));
      }
    }
    select.onchange=targetChanged;
    transferDialog.append(header,create('p','',item.name),select,status,paths,action);
    targetChanged();transferDialog.showModal();
  }
  async function uploadFiles(files, { pasted = false } = {}) {
    if (!projectId || draft().pending || draft().queueEdit || sendingProject === scopeId) return;
    const id = scopeId, targetProjectId=projectId, d = draft(), incoming = [...files];
    if ((d.attachments?.length || 0) + (d.textFiles?.length || 0) + (uploadCounts.get(id) || 0) + incoming.length > 6) { setError('At most 6 attachments per message'); return; }
    if (incoming.some(f=>!f.size || f.size>20*1024*1024)) { setError('Attachments cannot be empty; each file is limited to 20 MB'); return; }
    uploadCounts.set(id,(uploadCounts.get(id)||0)+incoming.length); composer();
    for (const file of incoming) {
      try {
        const item = await api(`/api/projects/${encodeURIComponent(targetProjectId)}/attachments`, {method:'POST',body:pasted ? await readPastedFile(file) : file,headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name || 'pasted-image.png')}});
        (d.attachments ||= []).push(item);
      } catch(e) { setError(t(e.message)); }
      finally { uploadCounts.set(id,Math.max(0,(uploadCounts.get(id)||0)-1)); if (id===scopeId) composer(); }
    }
  }
  /** Keep the original text in the draft before uploading, so an upload failure can be retried from the card. */
  function uploadTextFile(entry, ownerId) {
    if (textUploads.has(entry.id)) return textUploads.get(entry.id);
    const d = drafts[ownerId];
    const job = Promise.resolve().then(async () => {
      entry.error = ''; if (ownerId === scopeId) composer();
      try {
        const file = new File([entry.text], entry.name, { type: 'text/markdown;charset=utf-8' });
        const item = await api(`/api/projects/${encodeURIComponent(d.projectId||ownerId)}/attachments`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(entry.name) } });
        (d.attachments ||= []).push({ ...item, pastedText: true });
        d.textFiles = d.textFiles.filter(value => value.id !== entry.id);
      } catch (error) { entry.error = error.message; }
      finally { textUploads.delete(entry.id); if (ownerId === scopeId) composer(); }
    });
    textUploads.set(entry.id, job); return job;
  }
  function textDraftCard(entry, ownerId) {
    const card = create('div', `attachment-card attachment-file-card attachment-text-card attachment-text-draft${entry.error && !textUploads.has(entry.id) ? ' is-error' : ''}`);
    card.title = entry.name;
    const busy = textUploads.has(entry.id);
    const open = button('', () => previewText(entry.text, entry.name), 'attachment-open');
    open.append(fileGlyph(entry.name, 'attachment-file-icon'), create('span', 'attachment-name', entry.name), create('small', '', busy ? 'Uploading…' : entry.error ? 'Upload failed; original text kept' : 'Pending upload'));
    card.append(open);
    if (!busy) {
      card.append(iconAction('refresh',entry.error ? 'Retry upload' : 'Upload', () => { void uploadTextFile(entry, ownerId); }));
      card.append(closeIcon(button('', () => {
        drafts[ownerId].textFiles = drafts[ownerId].textFiles.filter(value => value.id !== entry.id); composer();
      }, 'attachment-remove'), t('Remove attachment')));
    }
    if (entry.error) card.title = entry.error;
    return card;
  }
  function queueTextFile(text, remaining) {
    if (!projectId || draft().pending || draft().queueEdit || sendingProject === scopeId) return null;
    const d = draft(), ownerId = scopeId;
    if ((d.attachments?.length || 0) + (d.textFiles?.length || 0) + (uploadCounts.get(ownerId) || 0) >= 6) { setError('Attachments are full; the long text stays in the input box. Remove an attachment first'); return null; }
    if (new Blob([text]).size > 20 * 1024 * 1024) { setError('Text exceeds the 20 MB per-attachment limit; the original is kept, please split it before sending'); return null; }
    const entry = { id: crypto.randomUUID(), name: pastedTextName(text), text };
    (d.textFiles ||= []).push(entry); d.text = remaining;
    d.inlineLongText = false;
    input.value = remaining; hideMentionMenu();
    void uploadTextFile(entry, ownerId); composer(); return entry;
  }
  function attachComposerText() {
    const text = input.value;
    // Keep the explicit mention at the start of the input; the full body still goes into the attachment to avoid rerouting to the supervisor.
    const mentions = text.match(/^(?:@[\p{L}\p{N}_-]+[ \t]*)+/u)?.[0] || '';
    return queueTextFile(text, mentions);
  }
  attachButton.addEventListener('click',()=>fileInput.click());
  fileInput.addEventListener('change',()=>{void uploadFiles(fileInput.files);fileInput.value='';});
  input.addEventListener('paste',e=>{
    const items=[...(e.clipboardData?.items||[])].filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean);
    const files=items.length?items:[...(e.clipboardData?.files||[])];
    if(files.length){e.preventDefault();void uploadFiles(files,{pasted:true});return;}
    const text = e.clipboardData?.getData('text/plain') || '';
    // Pasted text over 200 characters becomes a text attachment; the rest of what was typed stays in the box.
    if (pastesAsFile(text)) {
      const remaining = input.value.slice(0, input.selectionStart) + input.value.slice(input.selectionEnd);
      if (queueTextFile(text, remaining)) e.preventDefault();
    }
  });
  const inputField=document.querySelector('.chat-input-field');
  inputField.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();inputField.classList.add('is-dragging');}});
  inputField.addEventListener('dragleave',()=>inputField.classList.remove('is-dragging'));
  inputField.addEventListener('drop',e=>{inputField.classList.remove('is-dragging');if(e.dataTransfer?.files.length){e.preventDefault();void uploadFiles(e.dataTransfer.files);}});
  // Respect the compact CSS baseline while retaining automatic growth for actual text.
  // Measuring the box forces a layout of the whole page; it is measured again only when its text changed (or the window did).
  const manualInputSizing = !CSS.supports('field-sizing', 'content');
  let sizedFor = null, composingMessage = false;
  const lineBreaks = text => text.split('\n').length;
  /**
   * Browsers without field-sizing size the box by hand. Text that only grew needs one read of its scroll height (the box
   * grows when the text overflows it); only text that got shorter, or lost a line, resets the height first, which lays the
   * whole chat out twice. While an input method is composing nothing is measured: the box is sized once the text is chosen.
   */
  function resizeInput() {
    if (!manualInputSizing || composingMessage || input.value === sizedFor) return;
    const grew = sizedFor !== null && input.value.length >= sizedFor.length && lineBreaks(input.value) >= lineBreaks(sizedFor);
    sizedFor = input.value;
    if (grew) { if (input.scrollHeight > input.clientHeight) input.style.height = `${input.scrollHeight}px`; return; }
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }
  let mentionChoices = [];
  let mentionIndex = 0;
  let mentionRange = null;
  const histories = new Map();
  const pendingReads = new Set();
  const liveByRun = new Map();
  const liveFetching = new Set();
  let data = {}, projectId = null, conversationId = null, scopeId = null, editingProjectId = null, editingRoleId = null;
  let sendingProject = null, savingRole = false;
  let preferredModel = '', preferredRuntime = 'codex', preferredEffort = '', checkingRuntime = false;
  const recovery = createSendRecovery('agent-workbench.chat-drafts'), { drafts } = recovery;
  const draft = () => drafts[scopeId] ||= { projectId, text: '', replyToId: null, replyLabel: '' };
  const queueEditing=new Set();
  /** Save the recall identity first so a lost response can be retried without dispatching or losing the original. */
  async function editQueued(task) {
    const ownerId=scopeId,d=draft();
    if(d.queueEdit||d.pending||sendingProject||uploadCounts.get(ownerId)||d.text?.trim()||d.attachments?.length||d.textFiles?.length||d.replyToId){setError('Keep or send the current draft before editing a queued message');return;}
    d.queueEdit={projectId,conversationId,taskId:task.id,commandId:crypto.randomUUID()};
    if(!recovery.save(ownerId)){delete d.queueEdit;setError('Browser storage is unavailable. The queued message was not recalled');return;}
    await finishQueueEdit(ownerId);
  }
  async function finishQueueEdit(ownerId) {
    const d=drafts[ownerId],pending=d?.queueEdit;if(!pending||queueEditing.has(ownerId))return;
    queueEditing.add(ownerId);if(ownerId===scopeId)composer();
    try{
      const result=await api(`/api/projects/${encodeURIComponent(pending.projectId)}/tasks/${encodeURIComponent(pending.taskId)}/edit-queued`,{method:'POST',json:{commandId:pending.commandId,conversationId:pending.conversationId}});
      const message=result.message,quote=result.replySource;
      drafts[ownerId]={projectId:pending.projectId,text:message.text||'',attachments:message.attachments||[],replyToId:message.replyToId||null,replyLabel:quote?`${quote.senderName}: ${quote.text}`:'Quoting an earlier message',inlineLongText:true};
      recovery.save(ownerId);if(ownerId===scopeId){input.value=drafts[ownerId].text;setError('');composer();input.focus();}
      await refreshState({quiet:true});
    }catch(error){if(error.status>=400&&error.status<500){delete d.queueEdit;recovery.save(ownerId);}setError(error.message);}
    finally{queueEditing.delete(ownerId);if(ownerId===scopeId)composer();}
  }
  // Send lifecycle per draft scope (see send-state.js). Home already treats a repeated clientMessageId idempotently.
  // Nothing here adds polling: checks run after a send fails and when the existing state refresh redraws the room,
  // at most every few seconds per scope.
  const verifying = new Set(), verifiedAt = new Map(), submitLocks = new Set();
  const sendState = (d, ownerId = scopeId) => sendStateOf(d, sendingProject === ownerId);
  const scopeProject = ownerId => { try { return ownerId.startsWith('[') ? JSON.parse(ownerId)[0] : ownerId; } catch { return ownerId; } };
  /** Home's stored copy of a send goes straight into the chat, before any state refresh or history read. */
  function adoptSent(ownerId, stored) {
    if (!stored?.id || !histories.has(ownerId)) return;
    const history = histories.get(ownerId);
    if (!history.messages.some(m => m.id === stored.id)) histories.set(ownerId, { ...history, messages: [...history.messages, stored] });
  }
  // Home starts the reply within a second or two; a polling page would otherwise learn of it only on its next poll.
  const followSend = () => { for (const ms of [1000, 3000, 6000]) setTimeout(() => void refreshState({ quiet: true }).catch(() => {}), ms); };
  // A send confirmed by lookup (its response was lost) stays drawn until Home's copy reaches the history.
  const confirmedEchoes = new Map();
  // A message whose every recipient waits sits in the queue, not the chat, and joins the chat when its reply starts.
  // Sends predicted to wait (by id) are held from the chat until Home's tasks for them show where they are.
  // Each prediction keeps the role names and when this page made it; drafts carry the names across a reload.
  const waitingSends = new Map(), queuedMessageIds = new Set();
  for (const d of Object.values(drafts)) if (d?.pending?.clientMessageId && d.waitingFor?.length) waitingSends.set(d.pending.clientMessageId, { names: d.waitingFor, at: Date.now() });
  const activeRun = ['queued','starting','running','waiting_user','stopping','reconciling'];
  /** Before Home answers: the names of the roles this send reaches when every one of them would wait (the chat's queue is
   * paused, or each is busy, already has queued work or sits on an offline device), else null. Recipients follow Home: the
   * named roles (the manager's aliases included), else the quoted reply's sender, else the manager; unclear targets are
   * drawn in the chat. */
  function sendWillQueue(sent) {
    if (sent.discussion) return null;
    const roles = [...(data.roles || []), ...(data.supervisorRoles || [])].filter(r => r.projectId === projectId && !r.archivedAt);
    const supervisorId = data.projects?.find(p => p.id === projectId)?.supervisorRoleId;
    const names = [...new Set([...String(sent.text || '').matchAll(/(?:^|[\s,.!?;:(\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a\uff08])@([\p{L}\p{N}_-]+)/gu)].map(m => m[1]))];
    let targets = names.map(name => roles.find(r => r.name === name) || (supervisorAlias.test(name) ? roles.find(r => r.id === supervisorId) : null));
    if (!names.length) {
      const quote = sent.replyToId && histories.get(scopeId)?.messages.find(m => m.id === sent.replyToId);
      if (sent.replyToId && !quote) return null;
      targets = quote ? (quote.sender === 'agent' ? [roles.find(r => quote.roleId ? r.id === quote.roleId : r.name === quote.senderName)] : []) : supervisorId ? [roles.find(r => r.id === supervisorId)] : [];
    }
    if (!targets.length || targets.some(role => !role)) return null;
    // A role queues per group chat: being busy in another chat does not hold this message.
    const chat = sent.conversationId || projectId, inChat = record => record.projectId === projectId && (record.conversationId || record.projectId) === chat;
    const busy = new Set((data.runs || []).filter(r => inChat(r) && activeRun.includes(r.status)).map(r => r.roleId));
    const waiting = new Set((data.tasks || []).filter(task => inChat(task) && task.origin === 'chat' && task.status === 'ready' && !task.currentRunId).map(task => task.roleId));
    const online = new Set((data.workers || []).filter(w => w.online).map(w => w.id));
    return data.chatQueuePaused || targets.every(role => busy.has(role.id) || waiting.has(role.id) || !online.has(role.nodeId)) ? [...new Set(targets.map(role => role.name))] : null;
  }
  /** Home's tasks for a message: by its task ids, or, for the copy still being sent, by their source id (a pushed state can
   * bring them before the POST answers; Home creates them together). */
  const tasksOf = m => m.taskIds?.length ? (data.tasks || []).filter(task => m.taskIds.includes(task.id)) : m.localSend ? (data.tasks || []).filter(task => task.origin === 'chat' && task.sourceMessageId === m.id) : [];
  /** Still predicted to wait: Home's tasks are not known yet. The prediction ends once they are, when the send failed (a
   * Not sent copy stays in the chat with its actions), or when Home's copy reached nobody or its tasks never show up. */
  function predictedWait(m) {
    const wait = waitingSends.get(m.id);
    if (!wait) return false;
    if (tasksOf(m).length || m.localSend === 'failed' || !m.localSend && (!m.taskIds?.length || Date.now() - wait.at > 30000)) { waitingSends.delete(m.id); return false; }
    return true;
  }
  /** Held from the chat: every task that can still start waits in the queue, or the send is predicted to wait. A message
   * whose tasks were all cancelled before starting (cancelled or taken back from the queue) never reached anyone and stays out. */
  function inQueue(m) {
    if (m.sender !== 'human') return false;
    const tasks = tasksOf(m);
    if (!tasks.length) return predictedWait(m);
    // A cancelled recipient never starts, as Home counts it when placing the message (rooms.mjs placeAtStart).
    const live = tasks.filter(task => task.status !== 'cancelled');
    if (!live.length) return !tasks.some(task => task.currentRunId);
    const held = (!m.taskIds?.length || tasks.length === m.taskIds.length) && live.every(task => messageQueue.hasTask(task.id));
    if (held) queuedMessageIds.add(m.id);
    return held;
  }
  /** A message that waited joins the chat at its first reply's start (Home records the same time), never above later messages. */
  function startedAt(m) {
    if (!queuedMessageIds.has(m.id)) return m;
    const starts = [...(data.runs || []).filter(r => (m.taskIds || []).includes(r.taskId)).map(r => String(r.createdAt || '')),
      ...(data.tasks || []).filter(t => (m.taskIds || []).includes(t.id) && t.mergedAt).map(t => String(t.mergedAt))].filter(Boolean).sort();
    return starts[0] && starts[0] > String(m.orderAt || m.createdAt || '') ? { ...m, orderAt: starts[0] } : m;
  }
  /** Sends this chat holds in the queue whose tasks Home has not reported yet, with their send state. */
  function queuedSends() {
    const stored = histories.get(scopeId)?.messages || [], echo = pendingEcho(scopeId, stored);
    return [...(echo ? [echo] : []), ...stored].filter(predictedWait)
      .map(m => ({ id: m.id, text: m.text || '', roles: waitingSends.get(m.id).names, status: m.localSend && m.localSend !== 'stored' ? { sending: 'Sending…', checking: 'Checking…', offline: 'Waiting for network…' }[m.localSend] || 'Sending…' : 'Queued' }));
  }
  /** Redraw both places a send can show. */
  const drawSend = ownerId => { if (ownerId === scopeId && projectId) { messageQueue.update(data, projectId); renderMessages(); } };
  /** The scope's pending send as a chat message, until Home's copy of the same id is in the history. */
  function pendingEcho(ownerId, messages) {
    const confirmed = confirmedEchoes.get(ownerId);
    if (confirmed && messages.some(m => m.id === confirmed.id)) confirmedEchoes.delete(ownerId);
    const d = drafts[ownerId], sent = d?.pending;
    if (!sent) return confirmedEchoes.get(ownerId) || null;
    if (sent.discussion || messages.some(m => m.id === sent.clientMessageId)) return null;
    const ids = new Set(sent.attachmentIds || []);
    return { id: sent.clientMessageId, projectId: d.projectId || scopeProject(ownerId), conversationId: sent.conversationId || scopeProject(ownerId), sender: 'human', text: sent.text || '', replyToId: sent.replyToId || null, attachments: (d.attachments || []).filter(a => ids.has(a.id)),
      taskIds: [], createdAt: d.sentAt || new Date().toISOString(), orderAt: '\uffff', localSend: sendState(d, ownerId) };
  }
  /** Clear only what the confirmed send carried; text typed afterwards or another scope's draft is never touched. */
  function settleSent(ownerId, sent) {
    const d = drafts[ownerId];
    if (!d) return;
    if ((d.text || '') === (sent.text || '')) {
      drafts[ownerId] = { projectId: d.projectId || scopeProject(ownerId), text: '', replyToId: null, replyLabel: '' };
      if (ownerId === scopeId) renderMessages();
      if (ownerId === scopeId) input.value = '';
      return;
    }
    const carried = new Set(sent.attachmentIds || []);
    delete d.pending; delete d.sendState; delete d.sentAt;
    d.attachments = (d.attachments || []).filter(a => !carried.has(a.id));
    if (d.replyToId === sent.replyToId) { d.replyToId = null; d.replyLabel = ''; delete d.replyMention; delete d.discussion; }
  }
  /** Ask Home for an exact receipt of the frozen id; only a confirmed absence leads back to Send. */
  async function verifyPending(ownerId, force = false) {
    const d = drafts[ownerId], sent = d?.pending;
    if (!sent || sendingProject === ownerId || verifying.has(ownerId) || d.sendState === 'failed') return;
    if (!force && Date.now() - (verifiedAt.get(ownerId) || 0) < 5000) return;
    verifying.add(ownerId); verifiedAt.set(ownerId, Date.now());
    if (ownerId === scopeId) composer();
    const targetProjectId = d.projectId || scopeProject(ownerId);
    try {
      // Read-only receipts on the same authenticated routes; a recent-message window never decides that a send is missing.
      const receipt = sent.discussion
        ? await api(`/api/projects/${encodeURIComponent(targetProjectId)}/discussions/${encodeURIComponent(sent.discussion.threadId)}/reply?requestId=${encodeURIComponent(sent.clientMessageId)}`)
        : await api(`/api/projects/${encodeURIComponent(targetProjectId)}/messages?conversationId=${encodeURIComponent(sent.conversationId || targetProjectId)}&id=${encodeURIComponent(sent.clientMessageId)}`);
      if (drafts[ownerId]?.pending?.clientMessageId !== sent.clientMessageId) return;
      if (receipt?.exists === true) {
        const echo = pendingEcho(ownerId, histories.get(ownerId)?.messages || []);
        if (echo) confirmedEchoes.set(ownerId, { ...echo, localSend: 'stored', confirmedAt: Date.now() });
        settleSent(ownerId, sent); if (ownerId === scopeId) setError('');
        void refreshState({ quiet: true }).catch(() => {}); followSend();
      }
      else if (receipt?.exists === false) drafts[ownerId].sendState = 'failed';
    } catch (error) {
      // 401/403/429 or an unreachable Home say nothing about the original POST: stay unknown and look again later.
      if (drafts[ownerId]?.pending?.clientMessageId === sent.clientMessageId) drafts[ownerId].sendState = lookupFailureState(error);
    } finally { verifying.delete(ownerId); recovery.save(ownerId); if (ownerId === scopeId) composer(); drawSend(ownerId); }
  }
  let mentionNames = [];
  const mentionInput = createMentionInput(input, () => mentionNames);
  function refreshMentionNames(id) {
    const names=[...(data.roles||[]),...(data.supervisorRoles||[])].filter(r=>r.projectId===id&&!r.archivedAt).map(r=>r.name);
    const project=data.projects?.find(p=>p.id===id);if(project?.supervisorRoleId&&!project.assistant)names.push('Manager','manager','\u4e3b\u7ba1','Supervisor','supervisor','\u603b\u7ba1');
    mentionNames = names;
  }
  const hasMention=text=>/(?:^|[\s,.!?;:(\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a\uff08])@([\p{L}\p{N}_-]+)/u.test(text);
  const taskProgress=(task,run)=>{
    const request=run?.discussionDeliveryId?null:data.requests?.find(r=>r.id===(run?.requestId||task?.requestId));
    const nodeId=run?.nodeId||task?.roleSnapshot?.nodeId;
    return executionProgress({run,task:run?.discussionDeliveryId?null:task,request,online:!nodeId||Boolean(data.workers?.some(w=>w.id===nodeId&&w.online))});
  };
  const button = (label, action, className = 'secondary compact') => {
    const b = create('button', className, label); b.type = 'button'; b.addEventListener('click', () => action(b)); return b;
  };
  function iconAction(name, title, action) {
    const b = create('button', 'chat-icon-btn');
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = UI_ICON[name] || '';
    b.addEventListener('click', e => { e.stopPropagation(); action(b); });
    return b;
  }

  function composer() {
    if (!projectId) return;
    const project = data.projects?.find(p => p.id === projectId);
    input.placeholder = project?.assistant ? 'Ask about any group chat, session or project' : project?.supervisorRoleId ? 'Without @, a message goes to the role that replied last within 30 minutes, otherwise to the manager; @ several roles dispatches to each' : 'Type a message; @role to start work';
    const d = draft(), busy = sendingProject === scopeId, state = sendState(d);
    input.disabled = busy || !!d.pending || !!d.queueEdit;
    send.disabled = !!sendingProject || Boolean(uploadCounts.get(scopeId)) || Boolean(d.textFiles?.length) || sendLocked(state) || verifying.has(scopeId);
    attachButton.disabled = busy || !!d.pending || !!d.queueEdit;
    markFast();
    sendLabel(SEND_LABELS[state] || 'Send');
    if(d.queueEdit){sendLabel(queueEditing.has(scopeId)?'Retrieving queued message…':'Retry editing queued message');send.disabled=queueEditing.has(scopeId)||!!sendingProject;}
    attachTray.replaceChildren();
    // A pending send is drawn in the chat as its own message, so the box shows neither its text nor its files.
    const echoed = d.pending && !d.pending.discussion;
    if (echoed && input.value === (d.pending.text || '')) input.value = '';
    for (const item of echoed ? [] : d.attachments || []) attachTray.append(attachmentCard(item,true));
    for (const entry of d.textFiles || []) attachTray.append(textDraftCard(entry, scopeId));
    if (uploadCounts.get(scopeId)) attachTray.append(create('span','attachment-uploading','Uploading attachments…'));
    attachTray.hidden = !attachTray.childElementCount;
    resizeInput();
    quoteBar.replaceChildren(); quoteBar.hidden = !d.replyToId;
    if (d.replyToId && !echoed) quoteBar.append(create('span', '', t('Quoting {replyLabel}', { replyLabel: d.replyLabel })), iconAction('close', 'Cancel quote', () => {
      if (d.pending || busy) return;
      if(d.replyMention&&input.value.startsWith(d.replyMention)){input.value=input.value.slice(d.replyMention.length);d.text=input.value;}
      delete d.replyMention;
      d.replyToId = null; d.replyLabel = ''; delete d.discussion;composer();
    }));
  }

  function liveText(runId) {
    const live=liveByRun.get(runId),after=partSeq(runId);
    // After an answer the live card shows only what the role says from then on; the earlier part is its own card.
    return liveTextAfter(live,after);
  }
  // A run whose new output was announced while its events were being fetched is fetched once more afterwards.
  const liveWanted = new Map();
  async function pullLive(runId, wanted = 0) {
    if (!runId) return;
    if (liveFetching.has(runId)) { if (wanted) liveWanted.set(runId, Math.max(wanted, liveWanted.get(runId) || 0)); return; }
    liveFetching.add(runId);
    try {
      const prior=liveByRun.get(runId);
      const result = await api(`/api/runs/${encodeURIComponent(runId)}/events?after=${prior?.seq || 0}`);
      if(data.chatPage && fullscreenView?.runId!==runId && !data.runs.some(r=>r.id===runId && activeRun.includes(r.status)))return;
      const incoming=Array.isArray(result?.events)?result.events:[];
      if(!incoming.length)return;
      const after=partSeq(runId), previousText=liveTextAfter(prior,after), live=mergeLiveEvents(prior,incoming);
      liveByRun.set(runId,live);
      updateLiveFullscreen();
      if(projectId && (liveTextAfter(live,after)!==previousText || incoming.some(event=>event.type==='tool'||event.type==='task')))scheduleLiveCard(runId);
    } catch {
      if(fullscreenView?.runId===runId)fullscreenView.heading.textContent='Live reply · connection unavailable; content already received is kept';
    } finally {
      liveFetching.delete(runId);
      const more=liveWanted.get(runId);liveWanted.delete(runId);
      if(more&&more>(liveByRun.get(runId)?.seq||0))void pullLive(runId);
    }
  }
  // A streaming card is redrawn at most every 300 ms (its whole reply is rendered again each time; CLIs send text about as
  // often): the first change draws at once, later ones within the interval share one draw at its end.
  const liveDrawnAt = new Map(), liveDrawTimers = new Map();
  function scheduleLiveCard(runId) {
    if (liveDrawTimers.has(runId)) return;
    const wait = 300 - (Date.now() - (liveDrawnAt.get(runId) || 0));
    const draw = () => { liveDrawTimers.delete(runId); liveDrawnAt.set(runId, Date.now()); if (projectId) updateLiveCard(runId); };
    if (wait <= 0) draw(); else liveDrawTimers.set(runId, setTimeout(draw, wait));
  }
  /**
   * Home announced new output of a run (text or tool steps). Only a run of the open project, or the one in full screen, is
   * fetched now; others catch up from the next state read when they are shown.
   */
  function liveOutput(runId, seq) {
    if ((liveByRun.get(runId)?.seq || 0) >= seq) return;
    const run = data.runs?.find(r => r.id === runId);
    if (fullscreenView?.runId === runId || (run && projectId && run.projectId === projectId)) void pullLive(runId, seq);
  }
  /**
   * New live output changes one card: only that card is drawn again, with the builder the last full draw used for it, and
   * swapped in only when its markup changed. Anything else (no card yet, the card going away) takes the full draw.
   */
  function updateLiveCard(runId) {
    const key=`run:${runId}`,entry=liveEntries.get(key);
    // A card kept as it was because its run left the list stays as it is (renderMessages keeps it frozen too).
    if(entry?.missingRun)return void updateLiveFullscreen();
    const old=[...feed.querySelectorAll('[data-entry-key]')].find(node=>node.dataset.entryKey===key&&node.dataset.entryScope===scopeId);
    if(!entry)return renderMessages();
    const node=entry.node(old&&entry.hold?drawnLiveText.get(old)||'':'');
    // A run that shows no card (a background follow-up, a quiet handoff) changes nothing on screen; one that now has a card
    // where none was drawn takes the full draw to find its place.
    if(!old){if(node)renderMessages();else updateLiveFullscreen();return;}
    if(!node)return renderMessages();
    node.dataset.entryKey=key;node.dataset.entryScope=scopeId;node.dataset.entryAt=old.dataset.entryAt||'';
    const markup=liveMarkup(node);
    if(drawnMarkup.get(old)===markup)return void updateLiveFullscreen();
    // Positions are read only when the card is actually swapped (a tool step often leaves its markup unchanged).
    const scrollTop=scroller.scrollTop,atBottom=jump?.following()||scroller.scrollHeight-scroller.clientHeight-scrollTop<120;
    const previewScroll=new Map();
    for(const preview of old.querySelectorAll('.chat-reply-preview'))if(preview.scrollTop||preview.scrollLeft)previewScroll.set(preview.dataset.previewKey,{top:preview.scrollTop,left:preview.scrollLeft});
    const shown=keepTurnCalls(old,node);drawnMarkup.set(shown,markup);drawnLiveText.set(shown,drawnLiveText.get(node));if(shown!==old)old.replaceWith(shown);
    if(previewScroll.size)shown.querySelectorAll('.chat-reply-preview').forEach(preview=>{const position=previewScroll.get(preview.dataset.previewKey);if(position){preview.scrollTop=position.top;preview.scrollLeft=position.left;}});
    highlightLatestChatCard(feed);
    scroller.scrollTop=atBottom?scroller.scrollHeight:scrollTop;
    updateLiveFullscreen();
  }

  function quoteReply(m,{mentionSender=true}={}) {
    if (draft().pending || draft().queueEdit || sendingProject === scopeId) return;
    const d=draft();
    // Replace only our own previous prefix; explicit mentions and the unsent body remain the user's choice.
    if(d.replyMention&&input.value.startsWith(d.replyMention))input.value=input.value.slice(d.replyMention.length);
    delete d.replyMention;
    const senderId=m.roleId||(data.runs||[]).find(r=>r.id===m.runId&&r.projectId===projectId)?.roleId;
    const role=m.sender==='agent'?(data.roles||[]).find(r=>r.projectId===projectId&&(senderId?r.id===senderId:r.name===m.senderName)):null;
    if(mentionSender&&role&&!hasMention(input.value)){
      d.replyMention=`@${role.name} `;input.value=d.replyMention+input.value;
    }
    Object.assign(d, { text:input.value,replyToId: m.id, replyLabel: t('{senderName}: {v}', { senderName: m.senderName, v: m.text.slice(0, 100) }) });
    delete d.discussion;
    composer(); input.focus();
  }

  /** Fills the composer with "@role … continue" (the user still sends it); an unsent draft is kept after it. */
  function typeContinue(names){
    if(draft().pending||draft().queueEdit||sendingProject===scopeId)return;
    const roles=names.filter(name=>(data.roles||[]).some(r=>r.projectId===projectId&&r.name===name));if(!roles.length)return;
    const lead=`${roles.map(name=>`@${name}`).join(' ')} ${t('Continue')}`,rest=input.value.trim();if(rest.startsWith(lead)){input.focus();return;}
    input.value=rest?`${lead}\n${rest}`:lead;draft().text=input.value;composer();input.focus();
  }

  /** The roles with fast replies on in this chat have a red outline on their icon, older replies included. */
  let fastRoles = new Set();
  function markFast() {
    const chat = conversationId || projectId, on = [...(data.supervisorRoles || []), ...(data.roles || [])].filter(r => r.projectId === projectId && fastShown(roleFast(data, r, chat))).map(r => r.id);
    if (on.length === fastRoles.size && on.every(id => fastRoles.has(id))) return;
    fastRoles = new Set(on);
    for (const icon of feed.querySelectorAll('.chat-avatar[data-role-id]')) icon.classList.toggle('is-fast', fastRoles.has(icon.dataset.roleId));
  }

  function avatarFor(roleOrRuntime, name, roleId = roleOrRuntime?.id) {
    const runtime = typeof roleOrRuntime === 'string' ? roleOrRuntime : roleOrRuntime?.runtime;
    const wrap = create('span', 'chat-avatar');
    if (roleId) { wrap.dataset.roleId = roleId; wrap.classList.toggle('is-fast', fastRoles.has(roleId)); }
    wrap.append(agentIconEl(runtime, name));
    return wrap;
  }

  function chatMeta(timeText, actions) {
    const meta = create('div', 'chat-meta');
    if (timeText) meta.append(create('time', '', timeText));
    for (const node of actions || []) meta.append(node);
    return meta;
  }

  /** Recipients come only from routing records; displayed prose is never parsed as dispatch metadata. */
  function messageRecipients(message,replyDirection) {
    const routed=message.kind==='discussion'&&message.discussion?.toRoleId
      ? [data.roles?.find(role=>role.id===message.discussion.toRoleId)||{id:message.discussion.toRoleId,name:message.discussion.toRoleId}]
      : Array.isArray(message.handoff?.toRoles)&&message.handoff.toRoles.length
      ? message.handoff.toRoles
      : message.handoff?.toRole ? [{id:message.handoff.toRoleId,name:message.handoff.toRole}] : [];
    const tasks=(message.taskIds||[]).map(id=>data.tasks?.find(task=>task.id===id)).filter(Boolean);
    const roster=message.sender==='human'?tasks.flatMap(task=>task.schedulingRoster||[]):[];
    if(roster.length)return [...new Map(roster.filter(role=>role?.name).map(role=>[role.id||role.name,role])).values()];
    const requestIds=Array.isArray(message.requestIds)?message.requestIds:[];
    const taskRequestIds=tasks.map(task=>task.requestId).filter(Boolean);
    const requested=[...requestIds,...taskRequestIds].map(id=>data.requests?.find(request=>request.id===id))
      .map(request=>data.roles?.find(role=>role.id===request?.targetRoleId)).filter(Boolean);
    const singleTaskTargets=message.sender==='human'&&!requested.length?tasks.map(task=>task.roleSnapshot||data.roles?.find(role=>role.id===task.roleId)).filter(Boolean):[];
    const replyTarget=replyDirection?.to?[data.roles?.find(role=>role.name===replyDirection.to)||{name:replyDirection.to}]:[];
    const resolved=[...routed,...requested,...singleTaskTargets];
    return [...new Map((resolved.length?resolved:replyTarget).filter(role=>role?.name).map(role=>[role.id||role.name,role])).values()];
  }

  /** Remove only leading mentions that exactly match already-resolved recipients; stored text is never changed. */
  function messageDisplayText(text,recipients) {
    let display=String(text||'');
    const targets=new Set(recipients.flatMap(role=>[role.id,role.name]).filter(Boolean).map(String));
    while(targets.size) {
      const mention=display.match(/^\s*[@\uFF20]([\p{L}\p{N}_-]+)(?=$|[^\p{L}\p{N}_-])\s*/u);
      if(!mention||!targets.has(mention[1]))break;
      display=display.slice(mention[0].length);
    }
    return display;
  }

  /**
   * A role's question the user answered (or skipped) splits its card: the part up to the question ("Asked you a question", led
   * by what it said first), the user's answer as the user's own message, and the rest of the run timed from the answer.
   */
  // Only an answer the role received (or is receiving): one that never reached it (the turn ended first) splits nothing.
  const answeredQuestions=runId=>(data.approvals||[]).filter(a=>a.kind==='question'&&a.runId===runId&&['answered','responding'].includes(a.status)&&(a.skipped||a.answers&&Object.keys(a.answers).length))
    .sort((x,y)=>String(x.createdAt||'').localeCompare(String(y.createdAt||'')));
  const answeredAt=a=>a.answeredAt||a.resolvedAt||a.updatedAt||a.createdAt||'';
  /** Where the role's current part starts: at its last answer, or the run start. */
  const partStart=run=>{const list=run?answeredQuestions(run.id):[];return list.length?answeredAt(list.at(-1)):run?.startedAt||null;};
  const partSeq=runId=>Math.max(0,...answeredQuestions(runId).map(a=>a.seq||0));
  const answerRecordOf=a=>({items:(a.questions||[]).map(q=>{const given=[].concat(a.answers?.[q.id]??[]).map(String).filter(Boolean);
    return a.skipped||!given.length?{question:q.question,skipped:true}:{question:q.question,answer:given,...(q.secret?{secret:true}:{})};}),skipped:a.skipped===true});
  /** The two cards one answered question adds to the timeline, as message-like records drawn by renderMessageRow. */
  // The question card quotes what the run replies to and lists the questions with their options, so the answer card shows
  // only the answers. Only the run's first question quotes: later parts answer the user's answer.
  function questionCards(run,a,start,source){
    const role=run.roleSnapshot||(data.roles||[]).find(r=>r.id===run.roleId)||{},record=answerRecordOf(a),asker=role.name||t('Role');
    const base={projectId:run.projectId,conversationId:run.conversationId||run.projectId,synthetic:true},asked=(a.questions||[]).filter(q=>q?.question);
    const text=[a.lead,asked.length?questionsPlainText(asked):t('Asked you a question')].filter(Boolean).join('\n\n');
    return [{...base,id:`ask-${a.id}`,sender:'agent',senderName:role.name,roleId:run.roleId,runId:run.id,kind:'question_ask',lead:a.lead||'',questions:asked,text,createdAt:a.createdAt,partStart:start,...(source?{replyToId:source.id,replySource:source}:{})},
      {...base,id:`answer-${a.id}`,sender:'human',kind:'answer',answer:record,asker,text:answerPlainText(record,{asker,t,questions:false}),createdAt:answeredAt(a),...(a.relay?{relay:a.relay}:{})}];
  }
  /** The message a run replies to, as its result or live card quotes it. */
  function runReplySource(run,messages){
    const result=messages.find(q=>q.id===`result-${run.id}`);
    if(result?.replyToId)return result.replySource||messages.find(q=>q.id===result.replyToId)||null;
    const task=data.tasks?.find(x=>x.id===run.taskId)||{},request=data.requests?.find(r=>r.id===(run.requestId||task.requestId)),quotes=histories.get(scopeId)?.liveReplySources;
    return (quotes&&task.id&&Object.hasOwn(quotes,task.id)?quotes[task.id]:messages.find(q=>q.id===(request?.callMessageId||`call:${request?.id}`))||(!request?.parentRequestId&&!['consult','handoff','continuation'].includes(request?.kind)?messages.find(q=>q.id===task.sourceMessageId):null))||null;
  }

  /**
   * A persisted outbound card is complete; only a receiver's own reply follows its run state.
   * A role's card is timed from the start of the run that wrote it: a reply to the run's end, a question or handoff sent
   * during the run to its sending. The card header shows that start.
   */
  function messageCardMeta(message) {
    const outbound=message.sender!=='agent'||['handoff','discussion'].includes(message.kind);
    const kind=message.kind==='discussion'?'Question':message.kind==='handoff'
      ? ({consult:'Question',direct:'Instruction',transfer:'Transfer',note:'Notice',steer:'Correction',interrupt:'Interruption'}[message.handoff?.kind]||'Instruction')
      : message.sender==='agent'?'Reply':'Message';
    // A send still on its way says so.
    if(message.localSend==='stored')return {kind,status:'Completed'};
    if(message.localSend)return {kind,status:{sending:'Sending…',checking:'Checking…',offline:'Waiting for network…',failed:'Not sent'}[message.localSend]||'Sending…',state:message.localSend==='failed'?'failed':'waiting'};
    if(message.kind==='answer')return {kind:'Answer',status:'Completed'};
    // The card of a turn that wrote nothing itself and only called other roles.
    if(message.callsOnly){const run=data.runs?.find(item=>item.id===message.runId),startedAt=partStart(run),ms=Date.parse(run?.finishedAt)-Date.parse(startedAt);
      return {kind:'Instruction',status:'Completed',duration:Number.isFinite(ms)&&ms>=0?formatElapsed(ms):'',startedAt,done:true};}
    if(message.kind==='question_ask'){const ms=Date.parse(message.createdAt)-Date.parse(message.partStart);return {kind:'Question',status:'Answered',duration:Number.isFinite(ms)&&ms>=0?formatElapsed(ms):'',startedAt:message.partStart||null,done:true};}
    const run=message.sender==='agent'&&message.runId?data.runs?.find(item=>item.id===message.runId)||null:null;
    // Only the run's own execution counts, never its queue time or a missing historical time.
    const startedAt=partStart(run),elapsedMs=Date.parse(midTurnNote(message)?message.createdAt:run?.finishedAt)-Date.parse(startedAt);
    const duration=Number.isFinite(elapsedMs)&&elapsedMs>=0?formatElapsed(elapsedMs):'',done=message.sender==='agent';
    if(outbound)return {kind,status:'Completed',...(done?{duration,startedAt,done}:{})};
    if(midTurnNote(message))return {kind,status:'Sent',duration,startedAt,done};
    const task=run&&data.tasks?.find(item=>item.id===run.taskId);
    const progress=run&&taskProgress(task||{roleSnapshot:run.roleSnapshot},run),completed=!progress||progress.state==='completed';
    return {kind,status:progress?t(progress.label):'Completed',duration:completed&&run?duration:'',startedAt,done:completed,state:progress?.state||'completed'};
  }

  /** Copy the message text as shown (Simplified), without the rendered action buttons, time or quote summary. */
  /** Copy what is shown: replies in Simplified like the card; with `raw`, text shown as it is (file bodies, paths) is copied as it is. */
  function copyMessageButton(text,key,{raw=false}={}) {
    const copy = iconAction('copy', 'Copy', async b => {
      b.disabled = true;
      try {
        const value=typeof text==='function'?text():text;
        if (!value) { b.disabled=false;return; }
        await copyText(b,raw?value:simplifiedCliOutput(value));
        b.disabled=false;
      } catch {
        b.disabled = false;
        setError('Copy failed. Allow clipboard access, or select the text and copy it manually.');
      }
    });
    copy.disabled = !text;
    return bindCopyFeedback(copy,key);
  }

  /** Chat prose is simplified for display only; copying and the Original view retain the complete stored text. */
  /** Media files named in a reply open in the shared viewer; bytes stay on the device that ran the turn until requested. */
  const filePathsByRun=new Map(),filePathsLoading=new Map();
  const eventPaths=events=>{const tools=new Map();for(const event of events||[]){const item=event.type==='tool'&&event.payload?.item,id=item&&(item.id||item.tool_use_id);if(id)tools.set(id,{...tools.get(id),...item});}
    return toolFilePaths([...tools.values()].map(item=>classifyStep(item,'succeeded')));};
  const filePathsFor=runId=>{
    const live=liveByRun.get(runId);
    if(live && live.paths===null)live.paths=eventPaths(live.events);
    return [...new Set([...(filePathsByRun.get(runId)?.paths||[]),...(live?.paths||[])])];
  };
  /** Old group cards load only their own Run on an explicit file click; retain paths, not full tool outputs. */
  async function loadFilePaths(runId){
    if(!runId)return;const saved=filePathsByRun.get(runId),lastSeq=liveByRun.get(runId)?.seq||0;
    if(saved&&Date.now()-saved.at<30000&&saved.seq>=lastSeq)return;
    if(filePathsLoading.has(runId))return filePathsLoading.get(runId);
    const request=(async()=>{let after=0;const events=[];
      for(let page=0;page<5;page++){
        const result=await api(`/api/runs/${encodeURIComponent(runId)}/events?after=${after}&limit=100`),batch=result.events||[];
        for(const event of batch)if(event.type==='tool')events.push(event);
        const seq=batch.at(-1)?.seq||after;
        if(!result.hasMore){filePathsByRun.delete(runId);filePathsByRun.set(runId,{paths:eventPaths(events),seq,at:Date.now()});while(filePathsByRun.size>32)filePathsByRun.delete(filePathsByRun.keys().next().value);return;}
        if(seq<=after)break;after=seq;
      }
      throw Error(t('Tool history is incomplete; use a full path.'));
    })().finally(()=>filePathsLoading.delete(runId));filePathsLoading.set(runId,request);return request;
  }
  const fileContext=runId=>({filePaths:()=>filePathsFor(runId),loadFilePaths:()=>loadFilePaths(runId)});
  // A local folder or file link opens in the page, on whichever device the run used (see local-browser.js).
  const localBrowser=createLocalBrowser({api});
  const mediaContext=runId=>{
    if(!runId)return null;
    const context={key:`run:${runId}`,...fileContext(runId),describe:path=>api(`/api/runs/${encodeURIComponent(runId)}/media?path=${encodeURIComponent(path)}`)};
    return Object.assign(context,{openPath:path=>localBrowser.open(runId,path,context)});
  };
  const renderLinkedMarkdown=(text,runId)=>documentPreview.decorate(linkMedia(renderMessageMarkdown(simplifiedCliOutput(text)),mediaContext(runId)),{kind:'run',runId,...fileContext(runId)});
  function replyPreview(text, markdown = true, runId = null, key = '') {
    const preview = create('div', 'chat-reply-preview');
    preview.dataset.previewKey = `${projectId}:${key}`;
    preview.append(markdown ? renderLinkedMarkdown(text,runId) : create('div', 'chat-message-text', simplifiedCliOutput(text)));
    return preview;
  }

  // What a turn sent to other roles sits folded in its card; the lines the user opened stay open while this page lives.
  const openTurns = new Set();
  /** The turn's calls for its card; `sent` is Home's record of them (see turnCallsByRun). */
  function turnCallsBlock(runId, sent) {
    if (!sent?.items.length) return null;
    const text = item => simplifiedCliOutput(messageDisplayText(item.text, item.to));
    return turnCallsEl(create, { items: sent.items, open: openTurns.has(runId), onToggle: open => { openTurns[open ? 'add' : 'delete'](runId); if (open) jump?.release(); },
      text, body: item => renderLinkedMarkdown(text(item), runId), runtimeOf: role => (data.roles || []).find(r => r.id === role.id || !role.id && r.projectId === projectId && r.name === role.name)?.runtime });
  }
  const turnCallsOf = runId => turnCallsByRun(histories.get(scopeId)?.messages || [], histories.get(scopeId)?.calls).get(runId);

  let messageFullscreen, fullscreenView;
  /** Full-screen and side views keep the same text, attachments and originating Run links. */
  function fullMessageContent(text,markdown,attachments,runId){
    const content=create('div','message-fullscreen-content');
    content.append(markdown?renderLinkedMarkdown(text,runId):create('div','chat-message-text',simplifiedCliOutput(text)));
    if(attachments?.length){const files=create('div','chat-attachments');for(const item of attachments)files.append(attachmentCard(item));content.append(files);}
    return content;
  }
  function sideMessageButton(text,name,markdown=true,attachments=[],runId=null){
    return sideButton('chat-icon-btn message-fullscreen-side',t('Open on the right'),()=>({title:name||t('Message'),copyText:simplifiedCliOutput(text),render:()=>fullMessageContent(text,markdown,attachments,runId)}));
  }
  /** Update only the same run that is open; stop auto-scrolling after the user scrolls up manually. */
  function updateLiveFullscreen() {
    const view=fullscreenView;
    if(!messageFullscreen?.open || !view?.taskId)return;
    const task=data.tasks?.find(t=>t.id===view.taskId);
    view.runId ||= task?.currentRunId;
    const run=data.runs?.find(r=>r.id===view.runId);
    const message=histories.get(scopeId)?.messages.find(m=>m.id===`result-${view.runId}`);
    const text=fullRunReply(run,liveText(view.runId),message);
    const label=t(taskProgress(task,run).label);
    view.heading.textContent=`${view.name || t('Role')} · ${label}`;
    view.copy.disabled=!text;
    if(text===view.text && view.label===label)return;
    const top=view.body.scrollTop;
    view.text=text;view.label=label;
    view.content.replaceChildren(text?renderLinkedMarkdown(text,view.runId):create('p','workspace-note',t('{label}; no reply content received yet.', { label })));
    view.body.scrollTop=view.follow?view.body.scrollHeight:top;
  }
  /** Open the full-screen reading layer on demand; no extra overlays are permanently shown on the normal chat page. */
  function fullscreenMessageButton(text, name, markdown = true, attachments = [], taskId = null, runId = null) {
    return iconAction('fullscreen', 'Full screen', () => {
      if (!messageFullscreen) {
        messageFullscreen = create('dialog', 'message-fullscreen');
        messageFullscreen.setAttribute('aria-label', 'Full reply');
        messageFullscreen.addEventListener('close',()=>{fullscreenView=null;});
        document.body.append(messageFullscreen);
      }
      const header = create('div', 'message-fullscreen-heading');
      const close = iconAction('close', 'Close', () => messageFullscreen.close());
      close.autofocus = true;
      const heading=create('strong', '', t('{v} · Full reply', { v: name || t('Message') }));
      const view={text,name,taskId,projectId,follow:true,runId};
      const copy=copyMessageButton(()=>view.text);
      // Pin the text and source visible at click time, so later live replies do not replace the side preview.
      const side=sideButton('chat-icon-btn message-fullscreen-side',t('Open on the right'),()=>{
        const snapshot=view.text,source=view.runId;
        return {title:name||t('Message'),copyText:simplifiedCliOutput(snapshot),render:()=>fullMessageContent(snapshot,markdown,attachments,source)};
      },{before:()=>messageFullscreen.close()});
      header.append(heading,copy,side,close);
      const body = create('div', 'message-fullscreen-body');
      const content = fullMessageContent(text,markdown,attachments,runId);
      body.append(content);
      Object.assign(view,{body,content,copy,heading});fullscreenView=view;
      if(taskId) {
        const follow=iconAction('follow','Follow latest reply',()=>{view.follow=true;body.scrollTop=body.scrollHeight;follow.setAttribute('aria-pressed','true');});
        follow.setAttribute('aria-pressed','true');header.insertBefore(follow,close);
        body.addEventListener('scroll',()=>{view.follow=body.scrollHeight-body.clientHeight-body.scrollTop<40;follow.setAttribute('aria-pressed',String(view.follow));});
      }
      messageFullscreen.replaceChildren(header, body);
      messageFullscreen.showModal();
      updateLiveFullscreen();
      if(view.runId)void pullLive(view.runId);
    });
  }

  /** 仅显示消息或任务当时的模型记录，避免角色改配置后误标历史。 */
  function appendModelLabel(header, model) {
    if (typeof model !== 'string' || !model.trim()) return;
    const label = create('span', 'chat-model-label', model.trim());
    label.translate = false;
    label.title = `${t('Model')}: ${model.trim()}`;
    header.append(label);
  }

  function renderApprovalsInline(run) {
    const list = (data.approvals || []).filter(a => a.kind !== 'question' && a.runId === run.id && ['pending', 'waiting'].includes(a.status));
    if (!list.length) return null;
    const wrap = create('div', 'chat-approvals');
    for (const approval of list) {
      const card = create('div', 'chat-approval');card.dataset.approval=`${approval.id}:${approval.status||''}:${approval.updatedAt||''}`;
      const method = approval.method?.includes('fileChange') ? 'File change' : approval.method?.includes('command') ? 'Command' : 'Action';
      card.append(create('p', '', t('Confirmation needed: {method}', { method })));
      const actions = create('div', 'chat-approval-actions');
      const accept = button('Approve', b => decideApproval(approval, 'accept', b, decline), 'primary compact');
      const decline = button('Reject', b => decideApproval(approval, 'decline', b, accept), 'secondary compact');
      actions.append(accept, decline);
      card.append(actions);
      wrap.append(card);
    }
    return wrap;
  }

  function renderLiveBubble(task, messages, retainedText = '') {
    // A recalled draft never ran: keep its human history, without inventing a stopped Agent reply.
    if(task.queueEditId&&!task.currentRunId)return null;
    // A message added to a turn that was already running is answered by that turn's reply, not by a card of its own.
    if(task.mergedIntoRunId&&!task.currentRunId)return null;
    // Share the queue's actual displayed membership rather than maintaining a second eligibility rule.
    if(messageQueue.hasTask(task.id))return null;
    const run = data.runs?.find(r => r.id === task.currentRunId);
    const recoveryButton=cliRecoveryUI.button(task);
    if(task.backgroundFollowup||run?.backgroundFollowup){const approvals=run?renderApprovalsInline(run):null;if(!recoveryButton)return approvals;const entry=create('div','chat-approvals');if(approvals)entry.append(approvals);entry.append(recoveryButton);return entry;}
    if (run && messages.some(m => m.id === `result-${run.id}` && m.runId === run.id)) return null;
    const role = task.roleSnapshot || {};
    // A turn that only handed work off and waits shows nothing here: the card of what it sent carries the work and the queue lists
    // the wait, where its continuation will run.
    if (quietHandoff(run, data)) return null;
    const row = create('article', 'chat-row agent is-live');
    row.append(avatarFor(role, role.name));
    const col = create('div', 'chat-col');
    const progress=taskProgress(task,run),label=t(progress.label);
    const running=progress.state==='running'&&run?.startedAt;
    const nameLine=create('div', 'chat-name', `@${role.name || t('Role')}`);
    nameLine.translate=false;nameLine.title=nameLine.textContent;
    // The time sits on the name line outside the card, like every other message.
    const header = create('div', 'chat-message-header');
    const sent = run && turnCallsOf(run.id);
    // A card that moved below the reply of a role it called shows that moment, so times read down the page in order.
    const sentAt = [partStart(run) || run?.createdAt || task.createdAt, sent?.replyAt].filter(Boolean).sort().at(-1);
    const time = create('time', '', formatTime(sentAt));
    if (sentAt) { time.dateTime = sentAt; time.title = fullTimeText(sentAt); }
    header.append(nameLine);
    appendModelLabel(header,run?.model||run?.roleSnapshot?.model||role.model);
    header.append(time);
    col.append(header);
    const bubble = setChatCardState(create('div', 'chat-bubble is-live-card'),progress.state);
    // Home resolves the immediate call before pagination; older Homes can still resolve visible call cards locally.
    const request=data.requests?.find(r=>r.id===(run?.requestId||task.requestId));
    const quotes=histories.get(scopeId)?.liveReplySources;
    const source = quotes&&Object.hasOwn(quotes,task.id)?quotes[task.id]:messages.find(q=>q.id===(request?.callMessageId||`call:${request?.id}`))||(!request?.parentRequestId&&!['consult','handoff','continuation'].includes(request?.kind)?messages.find(q=>q.id===task.sourceMessageId):null);
    // An attachment-only source still names its sender and opens the original; its files stand in for the empty text.
    const sourceFiles = source?.attachments?.length ? t('[Attachment] {v}', { v: source.attachments.map(a => a.name).filter(Boolean).join(t(', ')) || source.attachments.length }) : '';
    const sourceText = simplifiedCliOutput(source ? source.text || sourceFiles || task.title || task.prompt || '' : task.title || task.prompt || '');
    if (sourceText) {
      const flat = sourceText.replace(/\s+/g, ' ').trim(), summary = flat.length > 240 ? `${flat.slice(0, 240)}…` : flat;
      const label = source ? t('Reply to {senderName}: {v}', { senderName: source.senderName, v: summary }) : t('Reply to: {v}', { v: summary });
      const quote = create(source ? 'button' : 'div', 'quoted-message chat-live-reply');
      quote.append(create('span', 'chat-live-reply-text', label));
      quote.translate = false;
      if (source) {
        quote.type = 'button'; quote.title = 'View quoted original'; quote.setAttribute('aria-label', 'View quoted original');
        quote.addEventListener('click', () => void historyViewer.open(source.projectId || task.projectId, 'message', source.id, source.conversationId || source.projectId || task.projectId).catch(e => setError(e.message)));
      }
      bubble.append(quote);
    }
    const preview = run && !run.explicitPublish ? liveText(run.id) || retainedText : '';
    if (preview) bubble.append(replyPreview(preview,true,run?.id,`run:${run?.id || task.id}`));
    else if(progress.state==='error')bubble.append(create('div','chat-message-text',progress.reason||run?.error||task.error||t(progress.detail)));
    else {
      const typing = create('div', 'chat-typing');
      typing.append(create('span'), create('span'), create('span'));
      const typingRow = create('div', 'chat-typing-row');
      // The status line below already names the state; the dots only show the card is alive.
      typing.setAttribute('role', 'status'); typing.setAttribute('aria-label', label);
      typingRow.append(typing);
      bubble.append(typingRow);
    }
    col.append(bubble);
    const alert=run&&data.runAlerts?.find(a=>a.id===run.id);
    if(alert)bubble.append(create('p','run-alert',alert.detail||alert.reason));
    const approvals = run ? renderApprovalsInline(run) : null;
    if (approvals) col.append(approvals);
    const actions = [],stateActions=[];
    if (preview) actions.push(copyMessageButton(preview,`group:${scopeId}:run:${run.id}`));
    actions.push(fullscreenMessageButton(preview, role.name, true, [], task.id, run?.id));
    actions.push(sideMessageButton(preview,role.name,true,[],run?.id));
    if (run && ['queued', 'starting', 'running', 'waiting_user'].includes(run.status)) {
      stateActions.push(bindPendingAction(iconAction('stop', 'Stop', b => stopRun(run, b)),`stop:${run.id}`));
    }
    if (task.status === 'ready' && !run) {
      stateActions.push(iconAction('stop', 'Cancel queued item', async b => {
        b.disabled = true;
        try { await api(`/api/tasks/${encodeURIComponent(task.id)}/cancel`, { method: 'POST', json: {} }); await refreshState({ quiet: true }); }
        catch (e) { setError(e.message); b.disabled = false; }
      }));
    }
    if(run&&['starting','running','waiting_user'].includes(run.status)&&['claude','codex'].includes(run.nativeSession?.runtime||run.runtime||role.runtime)&&openSideAsk)actions.push(iconAction('sideAsk','Side question',()=>void openSideAsk({id:`running:${run.id}`,sideRunId:run.id,projectId:task.projectId,conversationId:task.conversationId||task.projectId})));
    if (run) actions.push(iconAction('live', 'Log', () => openTask(task.id,run.id)));
    actions.push(...stateActions);
    // Status and actions sit inside the card, the same footer as finished messages.
    // Keep the footer concise; tool names and arguments belong in the run log.
    const preparing=progress.stage==='worker_received';
    const stage=progress.stage==='stopping'?t('Stopping'):label;
    const footer = create('div', 'chat-card-footer'), status = create('span', 'chat-card-kind', stage);status.title=stage;
    // A running CLI shows a spinner instead of the word, then its timer.
    if(progress.stage==='running'){const spin=create('span','chat-card-spinner');spin.setAttribute('role','img');spin.setAttribute('aria-label',stage);status.replaceChildren(spin);}
    if (running||preparing) { const elapsed = elapsedEl(create, running?partStart(run):run.createdAt); if (elapsed) status.append(elapsed); }
    const actionBar = create('div', 'chat-card-actions'); actionBar.append(...actions);
    // The CLI occupancy check stays available as one more icon in the row, instead of a box standing in for the body.
    if (recoveryButton) actionBar.append(recoveryButton);
    footer.append(status, actionBar);
    const callsBlock = run && turnCallsBlock(run.id, sent);
    if (callsBlock) bubble.append(callsBlock);
    bubble.append(footer);
    row.append(col);
    if (run && ['starting', 'running', 'waiting_user', 'stopping'].includes(run.status)) void pullLive(run.id);
    drawnLiveText.set(row,preview);return row;
  }

  function renderMessageRow(m, messages) {
    const agent = m.sender === 'agent';
    // People: a share-link guest by the name they typed; the owner by the current user name (Basic Settings), else "Me".
    const humanName = m.sender === 'human' && !m.scheduledJobId ? (m.guest ? m.senderName : String(data.settings?.ownerName || '').trim()) : '';
    const handoff = m.kind === 'handoff' && !m.callsOnly && m.handoff;
    const replyDirection=dialogueReplyDirection(m,messages,data);
    const discussion=discussionDisplay(m,data);
    // What the question buttons send (revisions, question, run) is part of the drawing, so a kept node never sends stale values.
    const discussionKey=discussion?JSON.stringify([discussion.thread?.id,discussion.thread?.revision,discussion.thread?.directionRevision,discussion.questionId,discussion.stopRunId,discussion.canReply,discussion.canResume,discussion.canStop]):'';
    // A scheduled reminder, and a task the platform posts itself (source sync, follow-ups), are stored on the human side but
    // are the platform speaking, not the user: they sit on the left under the platform's own name.
    const system=!agent&&m.sender==='system',reminder=!agent&&(Boolean(m.scheduledJobId)||system);
    const row = create('article', `chat-row ${agent ? 'agent' : 'human'}${reminder ? ' is-reminder' : ''}${handoff || replyDirection ? ' is-handoff' : ''}`);
    row.dataset.messageId=m.id;if(discussionKey)row.dataset.discussion=discussionKey;
    const role = agent ? (data.roles || []).find(r => r.id === m.roleId) || (data.runs || []).find(r => r.id === m.runId)?.roleSnapshot : null;
    if (agent) row.append(avatarFor(role, m.senderName, m.roleId || role?.id));
    else if (reminder) { const icon = create('span', 'chat-avatar chat-avatar-reminder'),notice=noticeIcon(!system?'reminder':m.kind||(m.id?.startsWith('welcome-')?'welcome':''),m.id||'');icon.dataset.tone=notice.tone;icon.innerHTML=notice.svg; row.append(icon); }
    const col = create('div', 'chat-col');
    const header = create('div', 'chat-message-header');
    // A role's card shows when its run started (the footer says how long it took); other cards their send time.
    // One that sits below the reply of a role it called shows that moment instead, so times read down the page in order.
    const cardMeta=messageCardMeta(m),placedAt=(m.callsOnly||m.id===`result-${m.runId}`)&&String(m.orderAt||''),shownAt=placedAt>String(cardMeta.startedAt||m.createdAt)?placedAt:cardMeta.startedAt||m.createdAt;
    const time = create('time', '', formatTime(shownAt));
    if (shownAt) { time.dateTime = shownAt; time.title = fullTimeText(shownAt); }
    if (cardMeta.startedAt) time.title = t('Started {start} · sent {sent}', { start: fullTimeText(cardMeta.startedAt), sent: fullTimeText(m.createdAt) });
    const sender=create('div', 'chat-name', agent ? m.senderName : system ? m.senderName || 'Workbench' : reminder ? 'Scheduled reminder' : humanName || 'Me');
    // Saved role names and people's names are identities, not UI dictionary keys.
    if(agent||humanName)sender.setAttribute('translate','no');
    if(agent)sender.title=m.senderName||'';
    // The user's words, passed on by the assistant.
    if(m.relay){const icon=create('span','chat-relay');icon.innerHTML=UI_ICON.headset;icon.title=t(m.relay==='assistant'?'Decided by the assistant itself':'Passed on by the assistant');icon.setAttribute('role','img');icon.setAttribute('aria-label',icon.title);sender.append(icon);}
    // Name and send time share the line above the card; the card itself starts with the reply quote, if any.
    header.append(sender);
    if (agent) {
      const run=data.runs?.find(r=>r.id===m.runId);
      appendModelLabel(header,run?.model||run?.roleSnapshot?.model||m.model);
    }
    header.append(time);
    col.append(header);
    const bubble = create('div', `chat-bubble${handoff || replyDirection ? ' handoff-card' : ''}`);
    const top = create('div', 'chat-bubble-top');
    // A reply that follows the user's answer answers that, not the message the run started from: no quote above it.
    if (m.replyToId && !(m.runId && m.id === `result-${m.runId}` && answeredQuestions(m.runId).length)) {
      const source = m.replySource || messages.find(q => q.id === m.replyToId);
      const quoteText=source?simplifiedCliOutput(source.text|| (source.attachments?.length?t('[Attachment] {v}',{v:source.attachments.map(a=>a.name).filter(Boolean).join(t(', '))||source.attachments.length}):'')):'';
      const quote=create(source?.id?'button':'div', 'quoted-message', source ? t('{senderName}: {v}', { senderName: source.senderName, v: quoteText.slice(0, 180)+(quoteText.length>=180?'...':'') }) : 'Quoting an earlier message');
      if(source?.id){quote.type='button';quote.title='View quoted original';quote.setAttribute('aria-label','View quoted original');quote.addEventListener('click',()=>void historyViewer.open(m.projectId,'message',source.id,m.conversationId||m.projectId).catch(error=>setError(error.message)));}
      top.append(quote);
      bubble.append(top);
    }
    const recipients=m.synthetic||m.callsOnly?[]:messageRecipients(m,replyDirection);
    const bodyText=messageDisplayText(handoff?m.handoff.summary||m.text:m.text,recipients);
    let body;
    // The user's answer to a role's question: the role it answers, then each question with its answer.
    if(m.kind==='answer'){body=create('div','chat-reply-preview');const inner=create('div','chat-message-text');inner.append(answerContent(m.answer,{asker:m.asker,t,questions:false}));body.append(inner);}
    // A role's question: what it said first (if anything), then the questions with their options.
    else if(m.kind==='question_ask'&&m.questions?.length){body=m.lead?replyPreview(m.lead,true,m.runId,`message:${m.id}`):create('div','chat-reply-preview');
      const asked=create('div','chat-message-text qa-asked-box');asked.append(questionsContent(m.questions));body.append(asked);}
    else if(!m.callsOnly)body=replyPreview(bodyText,handoff||agent,m.runId,`message:${m.id}`);
    if(recipients.length){
      const list=create('span','chat-recipient-list');list.translate=false;
      for(const recipient of recipients)list.append(create('span','chat-recipient role-mention-token',`@${recipient.name}`),document.createTextNode(' '));
      const content=body.firstElementChild,first=content.firstElementChild;
      // Ordinary Markdown paragraphs accept the inline prefix; lists and code blocks keep their own structure.
      (content.classList.contains('markdown-body')&&first?.tagName==='P'?first:content).prepend(list);
    }
    if(body)bubble.append(body);
    // A device is back after an outage: one click puts "@role continue" in the composer for the roles it stopped.
    // Roles that already ran again after the notice need no reminder.
    const toContinue=system&&m.kind==='connection_restored'?(m.continueRoles||[]).filter(name=>!(data.runs||[]).some(r=>r.projectId===m.projectId&&(r.roleSnapshot?.name===name)&&String(r.createdAt||'')>String(m.createdAt||''))):[];
    if(toContinue.length){
      const go=create('button','link-button connection-continue',t('Continue'));go.type='button';
      go.title=t('Fill in a message asking {roles} to continue',{roles:toContinue.join(t(', '))});
      go.addEventListener('click',()=>typeContinue(toContinue));bubble.append(go);
    }
    if (m.attachments?.length) {
      const files = create('div','chat-attachments');
      for(const item of m.attachments) files.append(attachmentCard(item));
      bubble.append(files);
    }
    const actions = [],discussionActions=[];
    if(discussion?.canReply) {
      actions.push(iconAction('quote','Reply to this question',()=>{quoteReply(m,{mentionSender:false});draft().discussion={threadId:discussion.thread.id,expectedQuestionId:discussion.questionId,revision:discussion.thread.revision,directionRevision:discussion.thread.directionRevision};}));
    } else actions.push(iconAction('quote', 'Reply', () => quoteReply(m)));
    if(discussion?.canReply||discussion?.canResume) {
      discussionActions.push(iconAction('check',discussion.canResume?'Changes verified; continue the original task':'Mark question as handled',async b=>{
        b.disabled=true;const requestId=`user-${discussion.canResume?'resume':'resolve'}:${discussion.thread.id}:${discussion.questionId}:${discussion.thread.revision}`;
        try{await api(`/api/projects/${encodeURIComponent(m.projectId)}/discussions/${encodeURIComponent(discussion.thread.id)}/resolve`,{method:'POST',json:{requestId,expectedQuestionId:discussion.questionId,revision:discussion.thread.revision,directionRevision:discussion.thread.directionRevision,...(discussion.canResume?{resumeAfterRunId:discussion.resumeAfterRunId}:{}),conclusion:discussion.canResume?'User reviewed the exception log and actual changes and explicitly chose to continue the original task':'User explicitly marked this question as handled in the web UI'}});await refreshState({quiet:true});}catch(e){setError(e.message);b.disabled=false;}
      }));
    }
    if(discussion?.canStop)discussionActions.push(bindPendingAction(iconAction('stop','Stop original task',async b=>{
      const restore=pendingAction(b);
      try{await api(`/api/runs/${encodeURIComponent(discussion.stopRunId)}/stop`,{method:'POST',json:{commandId:`discussion-owner-stop:${discussion.stopRunId}:${discussion.questionId}`}});await refreshState({quiet:true});}catch(e){setError(e.message);}finally{restore();}
    }),`stop:${discussion.stopRunId}`));
    actions.push(copyMessageButton(handoff ? m.handoff.summary || m.text : m.text,`group:${scopeId}:message:${m.id}`));
    const shownName = agent || handoff ? m.senderName : humanName || (m.sender === 'human' && !m.guest && !m.scheduledJobId ? t('Me') : m.senderName);
    actions.push(fullscreenMessageButton(handoff ? m.handoff.summary || m.text : m.text, shownName, agent || Boolean(handoff), m.attachments, null, m.runId));
    actions.push(sideMessageButton(handoff ? m.handoff.summary || m.text : m.text,shownName,agent||Boolean(handoff),m.attachments,m.runId));
    if(agent&&m.runId&&openSideAsk)actions.push(iconAction('sideAsk','Side question',()=>void openSideAsk(m)));
    if (m.runId) {
      const run = data.runs?.find(r => r.id === m.runId);
      if (run) actions.push(iconAction('live', 'Log', () => openTask(run.taskId,run.id)));
    }
    actions.push(...discussionActions);
    // A send not yet stored offers only Copy: there is nothing to reply to, open or ask about until Home has it.
    if(m.localSend)actions.splice(0,actions.length,copyMessageButton(m.text));
    // A question/answer card is drawn from the run's question record: Copy and full screen, nothing to reply to or open.
    if(m.synthetic)actions.splice(0,actions.length,copyMessageButton(m.text,`group:${scopeId}:message:${m.id}`),fullscreenMessageButton(m.text,agent?m.senderName:humanName||t('Me'),agent,null,null,m.runId));
    const footer=create('div','chat-card-footer');setChatCardState(bubble,cardMeta.state);
    const kindLabel=t('{kind} · {status}',{kind:t(cardMeta.kind),status:t(cardMeta.status)}),kindEl=create('span','chat-card-kind');
    // A finished role card: the kind as a small icon, then how long its run took to it, like the running card's timer.
    if(cardMeta.done){
      const icon=create('span','chat-card-kind-icon');icon.innerHTML=UI_ICON[{Reply:'replied',Question:'question',Instruction:'send',Transfer:'transfer',Notice:'notice',Correction:'send',Interruption:'stop'}[cardMeta.kind]||'replied'];
      icon.querySelector('svg')?.setAttribute('aria-hidden','true');icon.setAttribute('role','img');icon.setAttribute('aria-label',kindLabel);icon.title=kindLabel;kindEl.append(icon);
      if(cardMeta.duration){const took=create('span','elapsed-time',cardMeta.duration);took.title=t('Took {time}',{time:cardMeta.duration});kindEl.append(took);}
    }else kindEl.textContent=kindLabel+(cardMeta.duration?` · ${cardMeta.duration}`:'');
    footer.append(kindEl);
    const actionBar=create('div','chat-card-actions');actionBar.append(...actions);footer.append(actionBar);
    const callsBlock=m.calls&&turnCallsBlock(m.runId,m.calls);if(callsBlock)bubble.append(callsBlock);
    bubble.append(footer);
    col.append(bubble);
    row.append(col);
    return row;
  }

  /** Continuation notices are historical events, not a persistent footer or a new message on every refresh. */
  function renderResumeNotice(request, at) {
    const task=data.tasks?.find(t=>t.id===request.taskId);
    const role=task?.roleSnapshot||data.roles?.find(r=>r.id===request.targetRoleId)||{};
    const progress=executionProgress({task,request}),row=create('article','chat-row agent is-resume-notice'),col=create('div','chat-col');
    const header=create('div','chat-message-header'),line=create('div','chat-message-text',t(progress.detail));
    line.setAttribute('role','status');line.title=progress.reason||request.error||request.resumeError?.message||'';
    header.append(create('div','chat-name',role.name||t('Role')));
    appendModelLabel(header,task?.roleSnapshot?.model);
    if(at){const time=create('time','',formatTime(at));time.dateTime=at;time.title=fullTimeText(at);header.append(time);}
    const bubble=setChatCardState(create('div','chat-bubble'),progress.state),footer=create('div','chat-card-footer'),actions=create('div','chat-card-actions');
    bubble.append(line);if(line.title)bubble.append(create('div','chat-message-text',line.title));
    if(task)actions.append(iconAction('live','Log',()=>openTask(task.id,request.currentRunId)));
    footer.append(create('span','chat-card-kind',t(progress.label)),actions);bubble.append(footer);col.append(header,bubble);
    row.append(avatarFor(role,role.name),col);return row;
  }

  function chatSkeleton() {
    const box = create('div', 'chat-skeleton');box.setAttribute('aria-hidden', 'true');
    for (const side of ['in', 'out', 'in']) { const row = create('div', `chat-skeleton-row is-${side}`); row.append(create('span', 'chat-skeleton-avatar'), create('span', 'chat-skeleton-bubble')); box.append(row); }
    return box;
  }

  // Each chat entry keeps its DOM node while what it shows is unchanged (see renderMessages).
  const drawnMarkup=new WeakMap(),drawnLiveText=new WeakMap(),drawnSignature=new WeakMap();
  // The live cards of the last full draw, by entry key, so new output can redraw one card alone (updateLiveCard).
  const liveEntries=new Map();
  // Running timers tick on their own, so their seconds are left out of the comparison.
  const liveMarkup=node=>node.outerHTML.replace(/(class="[^"]*elapsed-time[^"]*"[^>]*>)[^<]*/g,'$1');
  // Cards of the last few chats left, by chat: switching back reuses the ones whose signature did not change.
  const leftScopes=new Map();
  /**
   * Everything a message card is drawn from (see renderMessageRow): the message, its quoted source, run, task, report, role,
   * reply direction, discussion state, recipients, footer state, the run's known file paths and the language. An equal
   * signature draws an equal card, so the kept node is reused without drawing it again; a refresh that changed nothing for
   * a message costs only this string.
   */
  function messageSignature(m,messages){
    const run=m.runId?rowIndex(data.runs).get(m.runId)||null:null,task=run&&rowIndex(data.tasks).get(run.taskId)||null;
    const replyDirection=dialogueReplyDirection(m,messages,data),source=m.replyToId?m.replySource||rowIndex(messages).get(m.replyToId)||null:null;
    let discussion=null;try{discussion=JSON.stringify(discussionDisplay(m,data));}catch{return null;}
    // The owner's current user name is part of how a person's card looks, so renaming redraws the kept cards. So is the
    // day: a time of today shows the clock only.
    return JSON.stringify([getLanguage(),new Date().toDateString(),scopeId,projectId,Boolean(openSideAsk),String(data.settings?.ownerName||''),m,run,task,run&&(rowIndex(data.runReports).get(run.id)||null),
      m.sender==='agent'?rowIndex(data.roles).get(m.roleId)||null:null,source&&[source.id,source.senderName,source.text,source.attachments],
      replyDirection,discussion,messageRecipients(m,replyDirection).map(r=>[r.id,r.name]),messageCardMeta(m),m.runId?filePathsFor(m.runId):null]);
  }
  // A clicked card may change itself (a busy button, a cleared icon after a failed stop): it is drawn afresh next time.
  // The line of calls keeps its own state, so opening it is no reason to draw the card again.
  feed.addEventListener('click',event=>{if(event.target.closest?.('.turn-calls'))return;const node=event.target.closest?.('[data-entry-key]');if(node){drawnMarkup.delete(node);drawnSignature.delete(node);}},true);
  function renderMessages() {
    cliRecoveryUI.refresh();
    const history = histories.get(scopeId), stored = history?.messages || [];
    const echo = pendingEcho(scopeId, stored), messages = (echo ? [...stored, echo] : stored).filter(m => !inQueue(m)).map(startedAt);
    const scrollTop = scroller.scrollTop;
    // A chat just switched to opens at its latest message and follows it until the reader scrolls up.
    const atBottom = jump?.following() || scroller.scrollHeight - scroller.clientHeight - scrollTop < 120;
    // Cards held back while this chat was opened go in above the view, so a reader who scrolled up before they came keeps
    // their place by the oldest card shown (measured in the scroll content, before anything here changes).
    const contentTop=node=>node.getBoundingClientRect().top-scroller.getBoundingClientRect().top+scroller.scrollTop;
    const anchor=heldBack?.scope===scopeId&&!atBottom?[...feed.children].find(node=>node.dataset.entryScope===scopeId&&node.dataset.entryKey&&!['empty','queue'].includes(node.dataset.entryKey)):null,anchorTop=anchor&&contentTop(anchor);
    // 状态刷新会重建消息节点，按消息身份保留正文阅读位置，不抢回顶部。Read once before any change (one layout at most); only
    // previews actually scrolled are remembered, and only rebuilt ones get their position back (kept nodes keep it).
    const previewScroll = new Map();
    for (const node of feed.querySelectorAll('.chat-reply-preview')) if (node.scrollTop || node.scrollLeft) previewScroll.set(node.dataset.previewKey, { top: node.scrollTop, left: node.scrollLeft });
    older.hidden = !history?.hasMore;
    pageActions.hidden = !history?.nextAfter;
    // Use the saved error time, never refresh time. Older notices follow the same history window as messages.
    const eventTime=value=>Date.parse(value)||0;
    const notices=(data.requests||[]).filter(r=>r.projectId===projectId&&(r.conversationId||r.projectId)===conversationId&&!r.continuationRequestId&&
      (r.status==='waiting_call'&&r.resumeError?.kind==='transient'||r.status==='failed'&&r.failureKind==='resume_failed')&&
      data.tasks?.find(task=>task.id===r.taskId)?.status!=='cancelled')
      .map(request=>({request,at:request.resumeError?.at||request.updatedAt||request.createdAt}))
      .filter(item=>!history?.hasMore||messages.length&&eventTime(item.at)>=eventTime(messages[0].createdAt))
      .sort((a,b)=>eventTime(a.at)-eventTime(b.at)||a.request.id.localeCompare(b.request.id));
    // One timeline, one key: trigger time. Messages carry the server's order; a running role's card sits where its run was
    // triggered (the same place its reply will take). A message waiting in the queue joins the timeline when it starts.
    const entries=[],orderOf=m=>String(m.orderAt||m.createdAt||'');
    const liveTasks=new Map(),sourceOf=new Map();
    for(const m of messages)for(const id of m.taskIds||[]){sourceOf.set(id,m);const task=data.tasks?.find(t=>t.id===id);if(task)liveTasks.set(task.id,task);}
    const triggerAt=(run,task,source)=>{let at=String(run?.createdAt||task?.createdAt||'');if(source&&orderOf(source)>at)at=orderOf(source);return at;};
    // What a turn sent to other roles is drawn in that turn's card, not as cards of its own.
    const turns=turnCallsByRun(messages,history?.calls);
    messages.forEach((m,i)=>{
      if(callInTurn(m))return;
      const calls=m.id===`result-${m.runId}`&&turns.get(m.runId);if(calls)m={...m,calls};
      const run=m.runId&&m.id===`result-${m.runId}`?data.runs?.find(r=>r.id===m.runId):null,task=run&&data.tasks?.find(t=>t.id===run.taskId);
      const source=run&&(sourceOf.get(run.taskId)||messages.find(item=>item.id===(task?.sourceMessageId||m.replyToId)));
      entries.push({key:`m:${m.id}`,at:run?[triggerAt(run,task,source),orderOf(m)].sort().at(-1):orderOf(m),rank:run?2:0,seq:typeof m.orderSeq==='number'?m.orderSeq:i,signature:()=>messageSignature(m,messages),node:()=>renderMessageRow(m,messages)});
    });
    for(const item of notices)entries.push({key:`n:${item.request.id}`,at:String(item.request.createdAt||item.at||''),rank:1,seq:0,node:()=>renderResumeNotice(item.request,item.at)});
    for(const task of unlinkedLiveTasks(messages,data.tasks || [],data.runs || [],projectId))liveTasks.set(task.id,task);
    const reportedRunIds=new Set(messages.filter(m=>m.runId&&m.id===`result-${m.runId}`).map(m=>m.runId));
    // 与 Rooms.complete 的发布边界一致，私有讨论和显式发布不等待额外 result 卡。
    const waitsForResult=run=>{const report=data.runReports?.find(item=>item.id===run?.id)||run?.report;return run?.status==='succeeded'&&Boolean(run.roleId)&&!run.discussionDeliveryId&&!run.switchOperationId&&!run.backgroundFollowup&&(!run.explicitPublish||report?.verdict==='needs_input')&&!quietHandoff(run,data);};
    const shown=[...feed.children].filter(node=>node.dataset.entryKey&&node.dataset.entryScope===scopeId);
    // Coming back to a chat, its cards from last time are the old nodes, so unchanged ones are reused rather than drawn again.
    // Only message cards come back: a live card that was waiting for its reply is not revived from a chat left earlier.
    const previous=shown.length?new Map(shown.map(node=>[node.dataset.entryKey,node])):new Map([...(leftScopes.get(scopeId)||[])].filter(([key])=>key.startsWith('m:')));
    // Older cards held back while this chat was opened are reused, not drawn again.
    if(heldBack?.scope===scopeId)for(const [key,node] of heldBack.nodes)if(!previous.has(key))previous.set(key,node);
    const leftBehind=heldBack?.scope===scopeId?null:heldBack;heldBack=null;
    leftScopes.delete(scopeId);
    for(const task of liveTasks.values()){
      // The asking message by its task link, or by the task's source id (which is also the id a pending send is drawn under).
      const run=data.runs?.find(r=>r.id===task.currentRunId),source=sourceOf.get(task.id)||(task.sourceMessageId&&messages.find(m=>m.id===task.sourceMessageId));
      // Each run is its own card. Before it starts, the card sits right under the message that asked for it (when that is
      // loaded; a relayed or older source keeps the card at its own time), so queued work never shows above its question.
      const at=[triggerAt(run,task,source),run&&turns.get(run.id)?.replyAt||''].sort().at(-1);
      // 已显示的正文保留到本轮正式回复读回，不能用超时推断历史已到达。
      if(run&&reportedRunIds.has(run.id))continue;
      const hold=waitsForResult(run);
      entries.push({key:run?`run:${run.id}`:`task:${task.id}`,at,rank:2,seq:0,hold,node:retained=>renderLiveBubble(task,messages,retained)});
    }
    for(const run of (data.runs||[]).filter(r=>r.projectId===projectId&&!reportedRunIds.has(r.id)&&r.discussionDeliveryId&&['queued','starting','running','waiting_user','stopping','reconciling'].includes(r.status)))
      entries.push({key:`run:${run.id}`,at:String(run.createdAt||''),rank:2,seq:0,node:()=>renderLiveBubble({id:run.taskId,currentRunId:run.id,roleSnapshot:run.roleSnapshot},messages)});
    // task.currentRunId 可先进入下一轮；上一轮卡片仍按 runId 等待自己的正式回复。
    // A window response already contains its final replies. Only legacy split reads need a holding card.
    for(const [key,old] of data.chatPage ? [] : previous){
      if(!key.startsWith('run:')||entries.some(entry=>entry.key===key))continue;
      const id=key.slice(4);if(reportedRunIds.has(id))continue;
      const run=data.runs?.find(item=>item.id===id),task=data.tasks?.find(item=>item.id===run?.taskId);
      const hold=!run||waitsForResult(run);
      entries.push({key,at:old.dataset.entryAt||String(run?.createdAt||''),rank:2,seq:0,hold,missingRun:!run,
        node:retained=>renderLiveBubble({...task,id:task?.id||run?.taskId,currentRunId:id,roleSnapshot:task?.roleSnapshot||run?.roleSnapshot},messages,retained)});
    }
    // A turn that ended without words of its own (it only handed work off, then waits) keeps one card for what it sent.
    // When its reply is on another page, that page's card has them.
    for(const [runId,sent] of turns){
      const base=messages.find(m=>callInTurn(m)&&m.runId===runId),run=data.runs?.find(r=>r.id===runId),task=data.tasks?.find(item=>item.id===run?.taskId);
      if(!base||sent.replied||reportedRunIds.has(runId)||entries.some(entry=>entry.key===`run:${runId}`)&&!quietHandoff(run,data)&&!run?.backgroundFollowup&&!task?.backgroundFollowup)continue;
      const at=[run?triggerAt(run,task,sourceOf.get(run.taskId)):orderOf(base),sent.replyAt||''].sort().at(-1);
      const card={...base,callsOnly:true,calls:sent,orderAt:at,text:sent.items.map(item=>messageDisplayText(item.text,item.to)).join('\n\n')};
      entries.push({key:`m:calls-${runId}`,at,rank:2,seq:0,signature:()=>messageSignature(card,messages),node:()=>renderMessageRow(card,messages)});
    }
    const entryRun=entry=>entry.key.match(/^(?:m:result-|m:calls-|run:)(.+)$/s)?.[1]||null;
    // Answered questions split a role's card: the part up to each question and the user's answer come first, at their times,
    // and the role's card (its reply, or the live card) moves to its last answer.
    for(const entry of [...entries]){
      const runId=entryRun(entry);if(entry.key===`run:${runId}`&&entries.some(other=>other.key===`m:calls-${runId}`))continue;
      const run=runId&&data.runs?.find(r=>r.id===runId),list=run?answeredQuestions(run.id):[];if(!list.length)continue;
      // The first question card takes the run's own place, even when a redraw kept the card's later (moved) time; at the
      // same time a question card comes before its answer, and both before the role's card.
      let start=run.startedAt||run.createdAt,at=[entry.at,String(run.createdAt||''),answeredAt(list[0])].filter(Boolean).sort()[0];
      let source=runReplySource(run,messages);
      for(const [index,a] of list.entries()){const [ask,answer]=questionCards(run,a,start,source);source=null;
        entries.push({key:`m:${ask.id}`,at,rank:1,seq:index*2,signature:()=>messageSignature(ask,messages),node:()=>renderMessageRow(ask,messages)},
          {key:`m:${answer.id}`,at:answer.createdAt,rank:1,seq:index*2+1,signature:()=>messageSignature(answer,messages),node:()=>renderMessageRow(answer,messages)});
        start=at=answer.createdAt;}
      if(entry.at<at)entry.at=at;
    }
    // A message added to a running turn shows at the time it was taken; the role's card that answers it moves below it.
    for(const entry of entries){
      const runId=entryRun(entry);if(!runId)continue;
      // One added by another role shows in that role's card, so nothing here needs to move below it.
      const merged=(data.tasks||[]).filter(t=>t.mergedIntoRunId===runId&&t.mergedAt&&!data.requests?.find(r=>r.id===t.requestId)?.sourceRunId).map(t=>String(t.mergedAt)).sort().at(-1);
      if(merged&&entry.at<merged)entry.at=merged;
    }
    entries.sort((a,b)=>a.at.localeCompare(b.at)||a.rank-b.rank||a.seq-b.seq);
    // A page contains 50 persisted messages. Keep live work and questions reachable even at its boundary.
    let remaining=50;
    for(let i=entries.length-1;i>=0;i--){
      if(entries[i].key.startsWith('m:') && --remaining<0)entries.splice(i,1);
    }
    const skeleton=!history&&[...pendingReads].some(key=>key.startsWith(`${scopeId}:`));
    if (!messages.length) entries.push({key:'empty',node:()=>skeleton?chatSkeleton():create('div', 'chat-empty', history
      ? data.projects?.find(p=>p.id===projectId)?.assistant
        ? 'Ask about any project, group chat, session or device. The assistant looks through the records and files, then answers with advice.'
        : data.projects?.find(p=>p.id===projectId)?.supervisorRoleId
        ? 'This is the project chat. A message without @ goes to the role that replied last within 30 minutes, otherwise to the manager; a quoted reply goes to its sender; multiple @ mentions dispatch to each role; @everyone only sends a notification and does not start an Agent.'
        : 'This is the project chat. Without @ it is only logged; @someone dispatches to them; @everyone only sends a notification and does not start an Agent.'
      : 'Loading chat…')});
    entries.push({key:'queue',node:()=>renderSessionQueue(data.sessionQueues?.[projectId],{create,api,refreshState,projectId,roleName:id=>(data.roles||[]).find(r=>r.id===id)?.name||id})});
    // Keyed update: a node whose freshly drawn markup is unchanged stays in place (no flash, images and selection survive);
    // only changed entries are swapped and nodes are moved only when the order changed.
    let next=[];const redrawn=new Set();
    liveEntries.clear();for(const entry of entries)if(entry.key.startsWith('run:'))liveEntries.set(entry.key,entry);
    for(const entry of entries){
      const old=previous.get(entry.key);
      if(entry.missingRun&&old){next.push(old);continue;}
      const signature=entry.signature?.()||null;
      if(old&&signature&&drawnSignature.get(old)===signature&&old.dataset.entryAt===(entry.at||'')){next.push(old);continue;}
      // 只保留正文；状态外壳重新绘制，成功后不再留下 Stop 或运行计时。
      const node=entry.node(entry.hold&&old?drawnLiveText.get(old)||'':'');if(!node)continue;
      node.dataset.entryKey=entry.key;node.dataset.entryScope=scopeId;node.dataset.entryAt=entry.at||'';const markup=liveMarkup(node);
      if(old&&drawnMarkup.get(old)===markup){if(signature)drawnSignature.set(old,signature);next.push(old);continue;}
      const card=keepTurnCalls(old,node);if(card===old)redrawn.add(card);
      drawnMarkup.set(card,markup);drawnSignature.delete(card);if(signature)drawnSignature.set(card,signature);if(drawnLiveText.has(node))drawnLiveText.set(card,drawnLiveText.get(node));next.push(card);
    }
    // A chat being opened at its latest message shows its newest cards in the first frame; the older ones (laid out above,
    // out of sight) are added a frame later, so a long chat does not hold up the switch.
    if(!shown.some(node=>!['empty','queue'].includes(node.dataset.entryKey))&&jump?.following()&&next.length>OPENING_CARDS){
      const scope=scopeId,later=next.slice(0,next.length-OPENING_CARDS);next=next.slice(-OPENING_CARDS);
      heldBack={scope,nodes:new Map(later.map(node=>[node.dataset.entryKey,node]))};older.hidden=true;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{if(heldBack?.scope===scope&&scopeId===scope)renderMessages();}));
    }
    // Drop what is gone first, then insert or move only what is out of place: a kept node is never taken out, so its
    // animations, playback and selection go on.
    let moved=redrawn.size>0;
    const keep=new Set(next),left=new Map();
    for(const node of [...feed.children])if(!keep.has(node)){
      if(node.dataset.entryScope&&node.dataset.entryScope!==scopeId){const scope=left.get(node.dataset.entryScope)||new Map();scope.set(node.dataset.entryKey,node);left.set(node.dataset.entryScope,scope);}
      node.remove();moved=true;
    }
    // Cards still held back from a chat left before they were shown go with its other cards.
    if(leftBehind){const nodes=left.get(leftBehind.scope)||new Map();for(const [key,node] of leftBehind.nodes)if(!nodes.has(key))nodes.set(key,node);left.set(leftBehind.scope,nodes);}
    for(const [scope,nodes] of left){leftScopes.delete(scope);leftScopes.set(scope,nodes);while(leftScopes.size>4)leftScopes.delete(leftScopes.keys().next().value);}
    let cursor=feed.firstElementChild;
    for(const node of next){if(node===cursor){cursor=cursor.nextElementSibling;continue;}feed.insertBefore(node,cursor);moved=true;}
    while(cursor){const after=cursor.nextElementSibling;cursor.remove();cursor=after;moved=true;}
    // Nothing changed in the feed: no scroll position to restore and nothing to measure, so no layout is forced.
    if(!moved)return void updateLiveFullscreen();
    if(previewScroll.size)for(const node of next)if(!previous.has(node.dataset.entryKey)||previous.get(node.dataset.entryKey)!==node||redrawn.has(node))node.querySelectorAll('.chat-reply-preview').forEach(preview => {
      const position = previewScroll.get(preview.dataset.previewKey);
      if (position) { preview.scrollTop = position.top; preview.scrollLeft = position.left; }
    });
    highlightLatestChatCard(feed);
    scroller.scrollTop = atBottom ? scroller.scrollHeight : scrollTop + (anchor?.isConnected ? contentTop(anchor) - anchorTop : 0);
    // Newest cards too short to fill the view would sit at its top until the older ones came, so those come at once.
    if(heldBack?.scope===scopeId&&scroller.scrollHeight<=scroller.clientHeight)return void renderMessages();
    updateLiveFullscreen();
  }

  /** Read messages by Room revision; Token updates only refresh cards and do not re-fetch the whole history. */
  // The latest messages of each chat read from Home are saved in this browser (boot-cache.js), newest part only, so the
  // chat opens with them next time. A trimmed copy says older messages exist and where they start.
  const savedCopies = new Map(), unsavedCopies = new Set();
  const saveCopiesLater = savedLater(() => {
    for (const id of unsavedCopies) {
      const history = histories.get(id); if (!history?.messages?.length) continue;
      let messages = history.messages.slice(-50);
      while (messages.length > 10 && JSON.stringify(messages).length > 1500000) messages = messages.slice(Math.ceil(messages.length / 2));
      const trimmed = messages.length < history.messages.length;
      const { fromCopy, copyIds, ...rest } = history;
      void bootWrite(`room:${id}`, { ...rest, messages, hasMore: trimmed ? true : history.hasMore, nextBefore: trimmed ? messages[0].id : history.nextBefore });
    }
    unsavedCopies.clear();
  }, 8000);
  async function refresh(nextData, nextProjectId, nextConversationId=nextProjectId, unchanged=false) {
    data = nextData;
    refreshMentionNames(nextProjectId);
    roleHistory.refresh();
    if (roleDialog.open && !savingRole && !checkingRuntime) renderDeviceOptions(roleForm.elements.nodeId.value);
    if (projectId !== nextProjectId || conversationId!==nextConversationId) {
      if(messageFullscreen?.open)messageFullscreen.close();
      hideMentionMenu();
      projectId = nextProjectId;
      conversationId=nextConversationId;scopeId=conversationId===projectId?projectId:JSON.stringify([projectId,conversationId]);
      jump?.follow();
      if (projectId) input.value = draft().pending && !draft().pending.discussion ? '' : draft().text || '';
      sizedFor = null;
      liveDrawnAt.clear();
    }
    if (!projectId) return;
    if(data.chatPage===null)histories.delete(scopeId);
    const page=data.chatPage;
    if(page && page.projectId===projectId && page.conversationId===conversationId){
      const prior=histories.get(scopeId);
      if(prior!==page){
        histories.set(scopeId,page);
        const confirmed=confirmedEchoes.get(scopeId);
        if(confirmed && page.messages.some(m=>m.id===confirmed.id))confirmedEchoes.delete(scopeId);
        // Long runs can accumulate thousands of tool events. Retire their buffers after the final card arrives.
        const active=new Set((data.runs||[]).filter(r=>activeRun.includes(r.status)).map(r=>r.id));
        for(const id of liveByRun.keys())if(!active.has(id)&&id!==fullscreenView?.runId){
          liveByRun.delete(id);liveDrawnAt.delete(id);
          clearTimeout(liveDrawTimers.get(id));liveDrawTimers.delete(id);
        }
      }
    }
    mentionInput.refresh();
    // A newly queued send may cross its 30s display boundary while the server state is unchanged.
    if(!unchanged || draft().pending || waitingSends.size || (data.tasks||[]).some(t=>t.projectId===projectId && t.status==='ready')){
      messageQueue.update(data,projectId);composer();renderMessages();renderQuestions();
    }
    if (!unchanged && mentionMenu && !mentionMenu.hidden) renderMentionMenu(true);
    if (draft().pending && sendState(draft()) !== 'failed') void verifyPending(scopeId);
    for (const run of (data.runs || []).filter(r => r.projectId === projectId && ['starting', 'running', 'waiting_user', 'stopping'].includes(r.status))) {
      void pullLive(run.id);
    }
    const viewing=data.runs?.find(r=>r.id===fullscreenView?.runId);
    if(viewing && (liveByRun.get(viewing.id)?.seq || 0)<viewing.lastSeq)void pullLive(viewing.id);
    if(page!==undefined)return;
    const revision = data.rooms?.find(r => r.id === conversationId)?.revision || 0;
    // A chat this tab has not read yet is drawn first from the copy saved in this browser; Home is then asked for the rest.
    if (!histories.get(scopeId)) {
      const opened = scopeId;
      if (!savedCopies.has(opened)) savedCopies.set(opened, bootRead(`room:${opened}`));
      const saved = await savedCopies.get(opened);
      // The copy is read against Home once in any case (no revision), so the latest page is always current after opening.
      if (saved && Array.isArray(saved.messages) && !histories.get(opened)) { histories.set(opened, { ...saved, revision: null, fromCopy: true, copyIds: new Set(saved.messages.map(m => m.id)) }); if (opened === scopeId) renderMessages(); }
      if (opened !== scopeId) return;
    }
    const previous = histories.get(scopeId);
    if (previous?.revision === revision) return;
    const id = scopeId, targetProjectId=projectId, targetConversationId=conversationId, key = `${id}:${revision}`;
    if (pendingReads.has(key)) return;
    pendingReads.add(key);const readStarted=Date.now();
    if (!previous && id === scopeId) renderMessages();
    try {
      const receiptQuery=Number.isSafeInteger(previous?.receiptCursor)?`&afterReceipt=${previous.receiptCursor}`:'';
      // Opening a chat whose history is not on screen yet shows the top bar; live-update re-reads stay silent.
      const read = api(`/api/projects/${encodeURIComponent(targetProjectId)}/messages?conversationId=${encodeURIComponent(targetConversationId)}${receiptQuery}`);
      let result = await (previous ? read : trackLoading(read));
      // A saved copy too far behind (more new messages than one read carries) is dropped: the latest page alone is shown,
      // as on a first visit, instead of catching up page by page with a gap in the middle.
      if (histories.get(id)?.fromCopy && result.hasMoreUpdates) {
        histories.delete(id);
        result = await api(`/api/projects/${encodeURIComponent(targetProjectId)}/messages?conversationId=${encodeURIComponent(targetConversationId)}`);
      }
      const current = histories.get(id);
      if ((current?.revision ?? -1) > revision) return;
      const recentIds = new Set(result.messages.map(m => m.id));
      // A copy saved by an earlier visit may hold messages removed since: any it places inside the latest page that Home
      // no longer returns. (nextBefore names the first message of that page.)
      const edge = current?.fromCopy ? result.messages.find(m => m.id === result.nextBefore) : null;
      // Only messages that came from the copy: one sent or received since it was drawn is newer than this answer.
      const gone = m => edge && current.copyIds?.has(m.id) && (String(m.orderAt) > String(edge.orderAt) || String(m.orderAt) === String(edge.orderAt) && (m.orderSeq ?? 0) >= (edge.orderSeq ?? 0));
      histories.set(id, { ...result, messages: [...(current?.messages || []).filter(m => !recentIds.has(m.id) && !gone(m)), ...result.messages],
        hasMore: current ? current.hasMore : result.hasMore, nextBefore: current?.nextBefore || result.nextBefore, revision:result.hasMoreUpdates?null:revision });
      // A confirmed send whose copy sits outside the loaded window (an old draft restored late) is not kept drawn at the bottom.
      if (confirmedEchoes.get(id)?.confirmedAt < readStarted) confirmedEchoes.delete(id);
      unsavedCopies.add(id); saveCopiesLater();
      if (id === scopeId) renderMessages();
    } catch (e) { if (id === scopeId) setError(t('Failed to load chat: {message}', { message: e.message })); }
    finally { pendingReads.delete(key); if (id === scopeId && !histories.get(id)) renderMessages(); }
  }

  async function navigatePage(position) {
    const owner=scopeId;
    older.disabled=newer.disabled=latest.disabled=true;
    try {
      if(!await showChatPage(position)||owner!==scopeId)return false;
      if (!position.before && !position.after && !position.through) jump?.follow();
      scroller.scrollTop=position.after ? 0 : scroller.scrollHeight;
      return true;
    } catch(error) {
      if(owner===scopeId)setError(error.message);
      return false;
    } finally {older.disabled=newer.disabled=latest.disabled=false;}
  }
  newer.onclick=()=>{jump?.release();return navigatePage({after:histories.get(scopeId).nextAfter});};
  latest.onclick=()=>navigatePage({});
  older.addEventListener('click', async () => {
    const id = scopeId, targetProjectId=projectId, targetConversationId=conversationId, history = histories.get(id); if (!history?.nextBefore) return;
    jump?.release();
    if(data.chatPage)return navigatePage({before:history.nextBefore});
    older.disabled = true;
    try {
      const result = await api(`/api/projects/${encodeURIComponent(targetProjectId)}/messages?conversationId=${encodeURIComponent(targetConversationId)}&before=${encodeURIComponent(history.nextBefore)}`);
      if (id !== scopeId) return;
      const current = histories.get(id), ids = new Set(current.messages.map(m => m.id));
      const height = scroller.scrollHeight, top = scroller.scrollTop;
      histories.set(id, { ...current, messages: [...result.messages.filter(m => !ids.has(m.id)), ...current.messages], hasMore: result.hasMore, nextBefore: result.nextBefore });
      renderMessages(); scroller.scrollTop = top + scroller.scrollHeight - height;
    } catch (e) { setError(e.message); } finally { older.disabled = false; }
  });

  function projectRoles() {
    return (data.roles || []).filter(r => r.projectId === projectId && r.enabled && !r.archivedAt);
  }

  function mentionQuery() {
    const text = input.value;
    if (!text.includes('@')) return null;
    const caret = input.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const match = before.match(/(^|[\s,.!?;:(\u3001\uFF0C\u3002\uFF01\uFF1F\uFF1B\uFF1A\uFF08])@([\p{L}\p{N}_-]*)$/u);
    if (!match) return null;
    return { start: match.index + match[1].length, end: caret, query: match[2] };
  }

  function hideMentionMenu() {
    if (!mentionMenu) return;
    if (!mentionMenu.hidden) mentionMenu.hidden = true;
    if (mentionMenu.hasChildNodes()) mentionMenu.replaceChildren();
    mentionChoices = [];
    mentionRange = null;
  }

  function applyMention(name) {
    if (!mentionRange) return;
    const { start, end } = mentionRange;
    const next = `${input.value.slice(0, start)}@${name} ${input.value.slice(end)}`;
    input.value = next;
    resizeInput();
    const pos = start + name.length + 2;
    input.setSelectionRange(pos, pos);
    if (projectId) draft().text = next;
    hideMentionMenu();
    input.focus();
  }

  function renderMentionMenu(refreshing = false) {
    if (!mentionMenu) return;
    mentionRange = mentionQuery();
    if (!mentionRange || input.disabled) { hideMentionMenu(); return; }
    const q = mentionRange.query.toLowerCase();
    // The project supervisor is routed by name on the server; offer it in the menu like any other role.
    const project = data.projects?.find(p => p.id === projectId);
    const supervisorRole = project?.supervisorRoleId ? (data.supervisorRoles || []).find(r => r.projectId === projectId && r.id === project.supervisorRoleId && !r.archivedAt) : null;
    const supervisor = supervisorRole ? { ...supervisorRole, name: supervisorRole.platformAssistant ? supervisorRole.name : t('Manager@@roleCard') } : null;
    const supervisorMatches = supervisor && (!q || supervisor.name.toLowerCase().includes(q) || 'manager'.startsWith(q) || 'supervisor'.startsWith(q) || '\u4e3b\u7ba1'.includes(q) || '\u603b\u7ba1'.includes(q));
    const roles = orderedItems(projectRoles(),readListOrder(`roles:${projectId}`)).filter(r => !q || r.name.toLowerCase().includes(q));
    const everyone = !q || 'everyone'.includes(q) || 'all'.startsWith(q);
    // Keep @everyone above the roles; role candidates follow the sidebar's pinned supervisor and saved card order.
    // Use the same next-turn model as the role card. Keep role identity separate from the override record.
    const choices = [...(supervisorMatches ? [supervisor] : []), ...roles].map(role => {
      const effective = chatRoleModel(data.conversationRoleModels, role, conversationId) || role;
      return { id: role.id, name: role.name, runtime: role.runtime, model: effective.model };
    });
    if (everyone) choices.unshift({ name: 'everyone', everyone: true });
    if (refreshing) {
      // A Home update can change the model while the menu is open. Keep the keyboard target and scroll position.
      if (choices.length === mentionChoices.length && choices.every((item, i) => {
        const prior = mentionChoices[i];
        return item.id === prior.id && item.name === prior.name && item.runtime === prior.runtime && item.model === prior.model;
      })) return;
      const selected = mentionChoices[mentionIndex];
      mentionIndex = Math.max(0, choices.findIndex(item => item.id === selected?.id));
    }
    mentionChoices = choices;
    if (!mentionChoices.length) { hideMentionMenu(); return; }
    mentionIndex = Math.min(mentionIndex, mentionChoices.length - 1);
    mentionMenu.replaceChildren();
    mentionChoices.forEach((item, i) => {
      const row = create('button', `mention-item${i === mentionIndex ? ' active' : ''}`);
      row.type = 'button';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === mentionIndex));
      if (item.everyone) row.append(create('span', 'mention-mark', '@'), create('span', '', 'everyone'), create('em', '', 'Notification only; does not start an Agent'));
      else {
        row.append(agentIconEl(item.runtime, item.name), create('span', '', `@${item.name}`), create('em', '', item.model || item.runtime || ''));
      }
      row.addEventListener('mousedown', e => { e.preventDefault(); applyMention(item.name); });
      mentionMenu.append(row);
    });
    mentionMenu.hidden = false;
  }

  input.addEventListener('beforeinput',e=>{
    const d=projectId&&draft(),start=input.selectionStart??input.value.length,end=input.selectionEnd??start;
    // Editing the automatic prefix makes it user-owned, even if the same mention is later retyped.
    if(d?.replyMention&&(start<d.replyMention.length||start===end&&start===d.replyMention.length&&e.inputType==='deleteContentBackward'))delete d.replyMention;
  });
  let compositionCommit = 0;
  function captureDraftText() {
    if (!projectId) return;
    const d = draft();
    if (d.replyMention && !input.value.startsWith(d.replyMention)) delete d.replyMention;
    d.text = input.value;
  }
  function commitInput() {
    if (projectId && !draft().inlineLongText && longTextFileName(input.value) && attachComposerText()) return;
    mentionIndex = 0;
    renderMentionMenu();
  }
  input.addEventListener('compositionstart', () => {
    composingMessage = true;
    cancelAnimationFrame(compositionCommit);
    hideMentionMenu();
  });
  input.addEventListener('input', e => {
    // Pasted or replaced text may be longer yet take fewer lines: it is measured from scratch.
    if (/^insertFrom|Replacement/.test(e.inputType || '')) sizedFor = null;
    resizeInput();
    captureDraftText();
    if (composingMessage || e.isComposing) return;
    cancelAnimationFrame(compositionCommit);
    commitInput();
  });
  input.addEventListener('compositionend', () => {
    composingMessage = false;
    const ownerId = scopeId;
    // Some engines deliver the final input after compositionend.
    compositionCommit = requestAnimationFrame(() => {
      if (ownerId !== scopeId) return;
      resizeInput();
      captureDraftText();
      commitInput();
    });
  });
  input.addEventListener('click', () => renderMentionMenu());
  // A quick return to the composer can open a new menu before the previous blur timer fires.
  let hideMentionTimer;
  input.addEventListener('blur', () => { hideMentionTimer = setTimeout(hideMentionMenu, 120); });
  input.addEventListener('focus', () => clearTimeout(hideMentionTimer));
  input.addEventListener('keydown', e => {
    if(composingMessage||e.isComposing||e.keyCode===229)return;
    if (!mentionMenu?.hidden && mentionChoices.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); mentionIndex = (mentionIndex + 1) % mentionChoices.length; renderMentionMenu(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); mentionIndex = (mentionIndex - 1 + mentionChoices.length) % mentionChoices.length; renderMentionMenu(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyMention(mentionChoices[mentionIndex].name); return; }
      if (e.key === 'Escape') { e.preventDefault(); hideMentionMenu(); return; }
    }
    if (window.matchMedia('(max-width: 1000px)').matches) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !send.disabled) { e.preventDefault(); form.requestSubmit(); }
  });
  // A box that got wider or narrower (window, side panels) is measured again from scratch.
  if (manualInputSizing) { let width = 0; new ResizeObserver(([entry]) => { if (entry.contentRect.width === width) return; width = entry.contentRect.width; sizedFor = null; resizeInput(); }).observe(input); }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    hideMentionMenu();
    if (!projectId || sendingProject || uploadCounts.get(scopeId) || submitLocks.has(scopeId)) return;
    if(histories.get(scopeId)?.nextAfter){
      if(older.disabled || !await navigatePage({}))return;
    }
    const id = projectId, ownerId=scopeId, targetConversationId=conversationId, d = draft();
    if(d.queueEdit){await finishQueueEdit(ownerId);return;}
    // Click, double click, Enter and redraws all land here: an in-flight or unknown send is only ever looked up, never resent.
    if (d.pending && d.sendState !== 'failed') { void verifyPending(ownerId, true); return; }
    submitLocks.add(ownerId);
    try {
    if (d.textFiles?.length) { setError('Finish uploading the long-text attachment first, or restore it to the input box'); return; }
    if (!d.pending && input.value.length > 12000) {
      const entry = attachComposerText();
      if (!entry) return;
      await textUploads.get(entry.id);
      if (scopeId !== ownerId || d.textFiles?.length) return;
    }
    if (!d.pending && !input.value.trim() && !d.attachments?.length) return;
    if(d.discussion&&d.attachments?.length){setError('Use text for discussion replies; send attachments as a separate regular message');return;}
    if (!d.pending) {
      const guestName = shareGuestName();
      const payload = { conversationId:targetConversationId, text: input.value, replyToId: d.replyToId || null, attachmentIds:(d.attachments||[]).map(a=>a.id),...(guestName?{guestName}:{}),...(d.discussion&&!hasMention(input.value)?{discussion:d.discussion}:{}) };
      // A retry of exactly the content Home rejected keeps its id; any edit gets a new id, never the old one.
      d.pending = { clientMessageId: sameSend(d.rejected?.payload, payload) ? d.rejected.clientMessageId : crypto.randomUUID(), ...payload };
    }
    delete d.rejected; d.sendState = 'sending'; d.projectId ||= id; d.sentAt ||= new Date().toISOString();
    const sent = d.pending;
    // Judged afresh on every attempt, a retry included; the draft keeps the names in case the page reloads.
    const waitFor = sendWillQueue(sent); if (waitFor) { waitingSends.set(sent.clientMessageId, { names: waitFor, at: Date.now() }); d.waitingFor = waitFor; } else { waitingSends.delete(sent.clientMessageId); delete d.waitingFor; }
    // The message appears now, under the id it is sent with: in the queue when it will wait, else in the chat.
    recovery.save(ownerId); sendingProject = ownerId; composer(); drawSend(ownerId);
    try {
      if(sent.discussion)await api(`/api/projects/${encodeURIComponent(id)}/discussions/${encodeURIComponent(sent.discussion.threadId)}/reply`,{method:'POST',json:{...sent.discussion,requestId:sent.clientMessageId,text:sent.text}});
      else { const stored = await api(`/api/projects/${encodeURIComponent(id)}/messages`, { method: 'POST', json: sent }); adoptSent(ownerId, stored); }
      settleSent(ownerId, sent);
      recovery.save(ownerId);
      setError('');
      await refreshState({ quiet: true });
      followSend();
    } catch (error) {
      // Lost connections, timeouts and server errors leave the outcome unknown: keep the id and look it up.
      // A definite rejection (4xx) stored nothing, so the draft becomes editable again with its text and files.
      if (uncertainSend(error)) d.sendState = 'checking';
      else { const { clientMessageId, ...payload } = sent; d.rejected = { clientMessageId, payload }; delete d.pending; delete d.sendState; delete d.sentAt; if (scopeId === ownerId) input.value = d.text || ''; }
      if (scopeId === ownerId) setError(error.message);
    } finally { sendingProject = null; recovery.save(ownerId); composer(); drawSend(ownerId); if (drafts[ownerId]?.pending === sent && drafts[ownerId].sendState === 'checking') void verifyPending(ownerId, true); }
    } finally { submitLocks.delete(ownerId); }
  });

  const customPreset = { key: 'custom', name: '', mode: 'workspace-write', autoApprove: true, responsibility: '', instructions: '' };
  const rolePreset = key => key === 'custom' ? customPreset : (data.roleTemplates || []).find(item => item.key === key);
  let editingRoleRevision;
  // The role editor edits the role itself (shared by every chat of the project), except the model and effort: those belong
  // to the chat it was opened in (`editingChat`), unless the device or Agent changes, which re-binds the role for all chats.
  let editingRoleSnapshot = null, editingChat = null, roleRuntimeReady = false;
  const sameBinding = () => Boolean(editingRoleSnapshot) && roleForm.elements.nodeId.value === editingRoleSnapshot.nodeId && roleForm.elements.runtime.value === editingRoleSnapshot.runtime;
  const chatModelChanged = () => Boolean(editingChat) && sameBinding()
    && (roleForm.elements.model.value !== editingChat.model || roleForm.elements.effort.value !== editingChat.effort);

  /** Offline text edits retain the original binding; changing any execution setting still needs the normal checks. */
  function definitionOnly() {
    const role = editingRoleSnapshot, fields = roleForm.elements;
    return role && fields.name.value.trim() === role.name
      && (editingChat ? sameBinding() : ['nodeId', 'runtime', 'model', 'effort'].every(key => fields[key].value === (role[key] || '')))
      && fields.mode.value === (role.mode || 'workspace-write')
      && fields.enabled.checked === Boolean(role.enabled)
      && fields.autoApprove.checked === (role.autoApprove !== false)
      && (!fields.permissionScope.value || fields.permissionScope.value === role.permissionScope);
  }
  function renderRoleSaveState() {
    if(!savingRole)document.querySelector('#role-save').textContent=t(!editingRoleSnapshot?'Create role':editingRoleSnapshot.runtime&&roleForm.elements.runtime.value!==editingRoleSnapshot.runtime?'Handoff and switch':'Save');
    document.querySelector('#role-save').disabled = savingRole || checkingRuntime
      || (!definitionOnly() && !roleRuntimeReady && !(editingRoleId && !roleForm.elements.enabled.checked))
      || (chatModelChanged() && !roleForm.elements.model.value);
  }
  /** A saved unavailable value remains visible for metadata edits; it is not a claim that the CLI is usable. */
  function retainSavedOption(select, value) {
    if (!value || [...select.options].some(o => o.value === value)) return;
    const option = create('option', '', t('{value} (saved; unavailable)', { value }));
    option.value = value; option.disabled = true; select.append(option);
  }

  function roleBinding(nodeId) {
    return data.workspaces?.find(b => b.projectId === editingProjectId && b.nodeId === nodeId);
  }

  // The role name a template filled in; a name typed over it is kept when another template is picked.
  let presetName = '';
  function populateRole(role) {
    editingRoleId = role?.id || null; roleForm.reset();
    editingRoleSnapshot = role ? { ...role } : null;
    // A role still waiting for setup saves its model to the role, which is what configures it.
    const chat = conversationId || projectId, chatModel = roleConfigured(role) && editingProjectId === projectId ? chatRoleModel(data.conversationRoleModels, role, chat) || role : null;
    editingChat = chatModel ? { conversationId: chat, model: chatModel.model || '', effort: chatModel.effort || '' } : null;
    chatModelNote.hidden = !editingChat;
    const value = role || customPreset;
    editingRoleRevision = role ? role.revision || 1 : undefined;
    const presets = roleForm.elements.preset;
    presets.replaceChildren();
    for (const template of [customPreset, ...(data.roleTemplates || [])]) {
      // Home localizes built-ins; saved template names and prompt text remain user content.
      const option = create('option', '', template.key === 'custom' ? 'Blank role' : template.name);
      if (template.key !== 'custom') option.setAttribute('translate', 'no');
      option.value = template.key; presets.append(option);
    }
    presets.disabled = Boolean(role);
    document.querySelector('#role-archive').hidden = !role;
    for (const key of ['name', 'mode', 'responsibility', 'instructions']) roleForm.elements[key].value = value[key] ?? (key === 'mode' ? 'workspace-write' : '');
    presetName = roleForm.elements.name.value;
    for(const key of ['responsibility','instructions'])renderRetiredCommandWarning(roleCommandWarnings[key],roleForm.elements[key].value,t);
    roleForm.elements.preset.value = rolePreset(role?.templateKey)?.key || 'custom';
    preferredModel = editingChat ? editingChat.model : value.model || '';
    preferredRuntime = role?.runtime || 'codex';
    preferredEffort = editingChat ? editingChat.effort : role?.effort || '';
    roleForm.elements.enabled.checked = role?.enabled ?? true;
    roleForm.elements.autoApprove.checked = role ? role.autoApprove !== false : true;
    renderDeviceOptions(role?.nodeId);
    roleError.hidden = true;
    // One title pattern for the supervisor and every other role: "New role", or "Role settings · name".
    document.querySelector('#role-dialog-title').textContent = role ? t('Role settings · {name}', { name: role.name }) : t('New role');
    document.querySelector('#role-save').textContent = t(role ? 'Save' : 'Create role');
    roleHistory.reset();
  }

  function renderDeviceOptions(selected) {
    const select = roleForm.elements.nodeId; select.replaceChildren();
    const blank = create('option', '', 'Select device…'); blank.value = ''; select.append(blank);
    const workers = [...(data.workers || [])].sort((a, b) => Number(b.online) - Number(a.online));
    for (const w of workers) {
      const bound = Boolean(roleBinding(w.id));
      const system = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[w.platform] || w.platform || 'Unknown system';
      const usable = w.runtimes?.some(r => r.supported && r.available);
      const option = create('option', '', `${workerDisplayName(w)} · ${system} · ${w.online ? t('Online') : t('Offline')}${usable ? '' : t(' · CLI not ready')}${bound ? '' : t(' · Folder not bound')}`);
      option.value = w.id; option.disabled = !w.online; select.append(option);
    }
    if (selected) retainSavedOption(select, selected);
    select.value = selected !== undefined ? selected : workers.find(w => w.online && w.runtimes?.some(r => r.available && r.supported))?.id || '';
    renderRuntimeOptions();
  }

  /** The compact dropdown truncates long names; hovering still shows the full option. */
  function syncRoleSelectTitles() {
    for (const select of roleForm.querySelectorAll('select')) select.title = select.selectedOptions[0]?.textContent || '';
  }
  function renderRuntimeOptions() {
    const w = data.workers?.find(w => w.id === roleForm.elements.nodeId.value);
    const runtimeSelect = roleForm.elements.runtime, prior = runtimeSelect.value;
    runtimeSelect.replaceChildren();
    const placeholder = create('option', '', w?.runtimes?.some(r => r.available && r.supported) ? 'Select an available CLI…' : 'No CLI available on this device'); placeholder.value = ''; runtimeSelect.append(placeholder);
    for (const r of w?.runtimes || []) {
      const o = create('option', '', `${r.label || r.type} · ${r.available && r.supported ? r.version || t('Available') : r.reason || t('Unavailable')}`);
      o.value = r.type; o.disabled = !r.available || !r.supported; runtimeSelect.append(o);
    }
    const usable = [...runtimeSelect.options].filter(o => o.value && !o.disabled);
    const savedRuntime = editingRoleSnapshot?.nodeId === roleForm.elements.nodeId.value ? editingRoleSnapshot.runtime : '';
    if (savedRuntime) retainSavedOption(runtimeSelect, savedRuntime);
    runtimeSelect.value = (savedRuntime && preferredRuntime === savedRuntime ? savedRuntime : '')
      || usable.find(o => o.value === prior)?.value
      || usable.find(o => o.value === preferredRuntime)?.value
      || (!editingRoleId && (usable.find(o => o.value === 'codex')?.value || usable[0]?.value))
      || '';
    renderModelOptions();
  }
  function renderModelOptions() {
    const w = data.workers?.find(w => w.id === roleForm.elements.nodeId.value), r = w?.runtimes?.find(r => r.type === roleForm.elements.runtime.value);
    const select = roleForm.elements.model; select.replaceChildren();
    select.disabled = !w?.online || !r?.available;
    const blank = create('option', '', preferredModel && !r?.models?.some(m => m.id === preferredModel) ? t('Previously selected model {preferredModel} is not listed; please choose', { preferredModel }) : 'Select model…'); blank.value = ''; select.append(blank);
    for (const m of r?.models || []) { const o = create('option', '', m.name || m.id); o.value = m.id; select.append(o); }
    const savedBinding = editingRoleSnapshot?.nodeId === roleForm.elements.nodeId.value && editingRoleSnapshot.runtime === roleForm.elements.runtime.value;
    if (savedBinding) retainSavedOption(select, editingChat?.model || editingRoleSnapshot.model);
    select.value = [...select.options].some(o => o.value === preferredModel) ? preferredModel : '';
    renderEffortOptions(r?.models?.find(m => m.id === select.value) || null, r);
    renderModelUsageNotice(roleForm.querySelector('[data-model-usage-note]'),roleForm.elements.runtime.value,r?.models?.find(m=>m.id===select.value)||{id:select.value});
    const fresh = r?.checkedAt && Date.now() - Date.parse(r.checkedAt) < 600000;
    const binding = roleBinding(w?.id);
    const ready = w?.online && w.capabilities?.runtimeDiscovery && r?.supported && r.available && fresh && select.value && binding;
    const reason = !w?.online ? 'Please select an online device' : !w.capabilities?.runtimeDiscovery ? 'Please upgrade the Worker on this device' : !r?.available ? (w.runtimes?.[0]?.reason || 'No connected and available CLI Agent') : !fresh ? 'CLI check is stale; refresh it in "Basic Settings > Devices and CLIs"' : !select.value ? 'Select a model actually returned by this CLI; the previously selected model is not replaced automatically' : !binding ? 'First bind the project folder in "Project Settings > Project Workspace"' : 'Device, CLI, model and project folder match; they are checked again on save';
    document.querySelector('#role-runtime-note').textContent = t('{reason}{v}. The check does not invoke model inference; actual runs may still be limited by network or quota.', { reason: t(reason), v: r?.checkedAt ? t('. Checked {time}', { time: formatTime(r.checkedAt) }) : '' });
    roleRuntimeReady = ready;
    renderRoleSaveState();
    renderAutoApproveNote();
    syncRoleSelectTitles();
  }
  function renderAutoApproveNote() {
    const field = document.querySelector('#role-auto-approve-field');
    const note = document.querySelector('#role-auto-approve-note');
    if (field) field.hidden = true;
    if (note) note.hidden = true;
  }
  function renderEffortOptions(model, runtime) {
    const field = document.querySelector('#role-effort-field');
    const select = roleForm.elements.effort;
    const efforts = Array.isArray(model?.efforts) ? model.efforts.filter(Boolean)
      : Array.isArray(runtime?.efforts) ? runtime.efforts.filter(Boolean) : [];
    const saved = editingRoleSnapshot && { ...editingRoleSnapshot, ...(editingChat ? { model: editingChat.model, effort: editingChat.effort } : {}) };
    const keepEffort = saved && saved.nodeId === roleForm.elements.nodeId.value && saved.runtime === roleForm.elements.runtime.value && saved.model === roleForm.elements.model.value && saved.effort;
    if (keepEffort && !efforts.includes(saved.effort)) efforts.push(saved.effort);
    if (!efforts.length) {
      field.hidden = true;
      select.replaceChildren();
      const blank = create('option', '', 'Use CLI default'); blank.value = ''; select.append(blank);
      select.value = '';
      return;
    }
    field.hidden = false;
    select.replaceChildren();
    const blank = create('option', '', 'Use CLI default'); blank.value = ''; select.append(blank);
    for (const e of efforts) {
      const o = create('option', '', String(e)); o.value = String(e); select.append(o);
    }
    select.value = efforts.includes(preferredEffort) ? preferredEffort : '';
  }
  roleForm.addEventListener('change', syncRoleSelectTitles);
  roleForm.addEventListener('input', renderRoleSaveState);
  roleForm.addEventListener('change', renderRoleSaveState);
  roleForm.elements.nodeId.addEventListener('change', renderRuntimeOptions);
  roleForm.elements.runtime.addEventListener('change', () => { preferredRuntime = roleForm.elements.runtime.value; renderModelOptions(); });
  roleForm.elements.model.addEventListener('change', () => { preferredModel = roleForm.elements.model.value; renderModelOptions(); });
  roleForm.elements.effort.addEventListener('change', () => { preferredEffort = roleForm.elements.effort.value; });
  const renderRolePermission = () => renderPermissionScope(roleForm.elements.permissionScope, roleForm.querySelector('[data-permission-note]'), {
    worker: data.workers?.find(w => w.id === roleForm.elements.nodeId.value), runtime: roleForm.elements.runtime.value,
    saved: editingRoleSnapshot?.permissionScope, isNew: !editingRoleId || editingRoleSnapshot?.configured === false });
  roleForm.elements.permissionScope.addEventListener('change', () => { roleForm.elements.permissionScope.dataset.touched = '1'; renderRolePermission(); });
  roleForm.elements.nodeId.addEventListener('change', renderRolePermission);
  roleForm.elements.runtime.addEventListener('change', renderRolePermission);
  roleForm.elements.enabled.addEventListener('change', renderModelOptions);

  function openRoleEditor(roleId) {
    if (savingRole) return;
    if (!projectId) {
      setError('Select a project on the left before adding or editing a role.');
      return;
    }
    editingProjectId = projectId;
    const role = roleId ? (data.roles || []).find(r => r.id === roleId) : null;
    populateRole(role || undefined);
    delete roleForm.elements.permissionScope.dataset.touched; renderRolePermission();
    roleDialog.showModal();
    if(role){const pending=cliSwitch.resume({projectId:editingProjectId,role,host:roleForm,operation:data.roleSwitches?.find(op=>op.roleId===role.id&&!['committed','cancelled'].includes(op.status))});if(pending){savingRole=true;void pending.then(op=>{if(op.status==='committed')roleDialog.close();}).catch(error=>setError(error.message)).finally(()=>{savingRole=false;renderRoleSaveState();});}}
  }
  document.querySelector('#manage-roles')?.addEventListener('click', () => openRoleEditor());
  document.querySelector('#add-role-sidebar')?.addEventListener('click', () => openRoleEditor());
  for (const id of ['#close-role-dialog', '#cancel-role']) document.querySelector(id).addEventListener('click', () => { if (!savingRole) roleDialog.close();else void cliSwitch.cancel(); });
  roleDialog.addEventListener('cancel', e => { if (savingRole){e.preventDefault();void cliSwitch.cancel();} });
  roleForm.elements.preset.addEventListener('change', () => {
    if (editingRoleId) return;
    const preset = rolePreset(roleForm.elements.preset.value);
    if (preset) {
      // A template fills the prompt and settings; the name only while it is empty or still the one a template put there.
      const name = roleForm.elements.name;
      if (!name.value.trim() || name.value === presetName) { name.value = preset.name || ''; presetName = name.value; }
      for (const key of ['mode', 'responsibility', 'instructions']) roleForm.elements[key].value = preset[key] || '';
      roleForm.elements.autoApprove.checked = preset.autoApprove !== false;
      renderModelOptions();
    }
  });
  document.querySelector('#role-archive').addEventListener('click', async () => {
    if (!editingRoleId || savingRole) return;
    savingRole = true;
    try {
      await api(`/api/projects/${encodeURIComponent(editingProjectId)}/roles/${encodeURIComponent(editingRoleId)}/archive`, { method: 'POST', json: {} });
      await refreshState({ quiet: true }); populateRole();
      roleError.textContent = 'Role archived; message history and run records are kept.'; roleError.hidden = false;
    } catch (error) { roleError.textContent = error.message; roleError.hidden = false; }
    finally { savingRole = false; renderModelOptions(); }
  });
  roleForm.addEventListener('submit', async e => {
    e.preventDefault(); if (savingRole || checkingRuntime || document.querySelector('#role-save').disabled) return;
    const values = Object.fromEntries(new FormData(roleForm));
    // Disabled saved options are omitted by FormData; keep the binding shown by the editor instead of treating omission as a CLI switch or clear.
    for(const key of ['nodeId','runtime','model','effort'])values[key]=roleForm.elements[key].value;
    delete values.permissionScope; const permissionScope = permissionScopeValue(roleForm.elements.permissionScope); if (permissionScope) values.permissionScope = permissionScope;
    const onlyDefinition = definitionOnly(), chat = editingChat, chatChange = chatModelChanged();
    const effort = String(values.effort || '').trim();
    const body = { ...values, id: editingRoleId || undefined, enabled: roleForm.elements.enabled.checked, autoApprove: roleForm.elements.autoApprove.checked, effort: effort || null };
    body.revision = editingRoleRevision;
    // Same device and Agent: the model and effort go to this chat only, the role keeps its own (unless that one is no longer offered).
    if (chat && sameBinding()) {
      const offered = data.workers?.find(w => w.id === body.nodeId)?.runtimes?.find(r => r.type === body.runtime)?.models?.some(m => m.id === editingRoleSnapshot.model);
      if (offered) { body.model = editingRoleSnapshot.model; body.effort = editingRoleSnapshot.effort || null; }
    }
    const definitionChanged = editingRoleSnapshot && ['responsibility', 'instructions'].some(key => (values[key] || '') !== (editingRoleSnapshot[key] || ''));
    if (!editingRoleId && values.preset !== 'custom') body.templateKey = values.preset;
    delete body.preset;
    savingRole = true; document.querySelector('#role-save').disabled = true; roleError.hidden = true;
    document.querySelector('#role-save').textContent = onlyDefinition && !(chatChange && !definitionChanged) ? 'Saving role definition…' : 'Checking device and CLI…';
    try {
      const endpoint = `/api/projects/${encodeURIComponent(editingProjectId)}/roles`;
      if(editingRoleSnapshot?.runtime&&roleForm.elements.runtime.value!==editingRoleSnapshot.runtime) {
        const op=await cliSwitch.begin({projectId:editingProjectId,role:editingRoleSnapshot,draft:body,host:roleForm,conversationId:editingProjectId===projectId?conversationId||projectId:undefined});
        if(op.status==='committed'){roleDialog.close();await refreshState({quiet:true});}
        return;
      }
      // The chat's model first, so the chat's waiting work does not start on the old one when the role save re-enables it.
      if (chatChange) {
        await saveChatRoleModel(api, { projectId: editingProjectId, conversationId: chat.conversationId, roleId: editingRoleId, nodeId: editingRoleSnapshot.nodeId, runtime: editingRoleSnapshot.runtime, model: values.model, effort: effort || null });
        editingChat = { ...chat, model: values.model, effort: effort || '' };
      }
      const role = !onlyDefinition ? await api(endpoint, { method: 'POST', json: body })
        : definitionChanged || !chatChange ? await api(`${endpoint}/${encodeURIComponent(editingRoleId)}/definition`, { method: 'PATCH', json: { revision: editingRoleRevision, responsibility: values.responsibility, instructions: values.instructions } })
        : editingRoleSnapshot;
      data.roles = [...(data.roles || []).filter(r => r.id !== role.id), role];
      populateRole(role);
      roleDialog.close();
      await refreshState({ quiet: true });
    } catch (error) {
      if (roleDialog.open) { roleError.textContent = error.message; roleError.hidden = false; }
      else setError(t('Role saved, but refreshing the list failed: {message}', { message: error.message }));
    }
    finally { savingRole = false; document.querySelector('#role-save').textContent = t(editingRoleSnapshot ? 'Save' : 'Create role'); renderModelOptions(); }
  });
  /** The card a message is drawn in: its own, or for a call the card of the turn that made it. */
  function messageNode(id){
    const nodes=[...feed.querySelectorAll('[data-message-id]')],own=nodes.find(n=>n.dataset.messageId===id);if(own)return own;
    const history=histories.get(scopeId),runId=[...turnCallsByRun(history?.messages||[],history?.calls)].find(([,sent])=>sent.items.some(item=>item.id===id))?.[0];
    return runId?[...feed.children].find(n=>[`m:result-${runId}`,`m:calls-${runId}`,`run:${runId}`].includes(n.dataset.entryKey)&&n.querySelector('.turn-calls'))||null:null;
  }
  function revealMessage(id){
    const node=messageNode(id);if(!node)return false;
    node.tabIndex=-1;node.focus({preventScroll:true});
    const call=()=>[...node.querySelectorAll('.turn-calls-item')].find(n=>n.dataset.callId===id),line=node.querySelector('.turn-calls-toggle');
    if(line?.getAttribute('aria-expanded')==='false'&&id.startsWith('call:')){line.click();for(const motion of line.parentElement.getAnimations?.()||[])motion.finish();}
    (call()||node).scrollIntoView({block:'center'});return true;
  }
  async function jumpMessage(target,id){
    if(target.projectId!==projectId||target.conversationId!==conversationId)return;
    jump?.release();
    if(heldBack?.scope===scopeId)renderMessages();
    const owner=scopeId;
    if(data.chatPage){
      const find=()=>messageNode(id);
      if(!find()&&!await navigatePage({through:id}))return;
      if(revealMessage(id))return;
      throw new Error(t('Message is not in the loaded history. Use Load older messages to continue.'));
    }
    // Explicit navigation uses the existing paginated history, never a background history scan.
    for(let page=0;page<100;page++){
      if(owner!==scopeId)return;
      if(revealMessage(id))return;
      const history=histories.get(owner);if(!history?.hasMore||!history.nextBefore)break;
      const before=history.nextBefore;
      const result=await api(`/api/projects/${encodeURIComponent(target.projectId)}/messages?${new URLSearchParams({conversationId:target.conversationId,before})}`);
      if(owner!==scopeId)return;
      const current=histories.get(owner),ids=new Set(current.messages.map(m=>m.id));
      histories.set(owner,{...current,messages:[...result.messages.filter(m=>!ids.has(m.id)),...current.messages],hasMore:result.hasMore,nextBefore:result.nextBefore});renderMessages();
      if(result.nextBefore===before)break;
    }
    throw new Error(t('Message is not in the loaded history. Use Load older messages to continue.'));
  }
  /** Only a history page confirmed by Home can advance the shared read position. */
  function readReceipt(expectedProject, expectedChat) {
    const history = histories.get(scopeId);
    if (!projectId || projectId !== expectedProject || conversationId !== expectedChat ||
        history?.nextAfter || history?.fromCopy || !Number.isSafeInteger(history?.receiptCursor) || !feed.getClientRects().length) return null;
    return { projectId, conversationId, receiptCursor: history.receiptCursor };
  }
  return { refresh, openRoleEditor, jumpMessage, readReceipt, liveOutput, showLatest: () => jump?.follow() };
}
