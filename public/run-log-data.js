import { t } from './i18n.js';
import {executionProgress} from './execution-progress.js';
/** Acceptance stays in the report/actions. A historical or discussion Run is not relabeled by the current task's waits. */
export function taskRunDisplayStatus(task,run,request) {
  return executionProgress({run,task,request}).state;
}

/** Read-only reply projection: a complete message supersedes its own provisional stream, never the tool records. */
export function replyEvents(events=[]) {
  const rows=[],completed=new Set(),ordered=mergeRunEvents([],events);
  const legacyText=ordered.filter(e=>e.type==='text'&&!e.payload?.messageId);
  for(const event of ordered) {
    const payload=event.payload||{},id=payload.messageId;
    if(event.type==='text'&&id&&completed.has(id))continue;
    const aggregate=payload.aggregate||event.type==='message'&&payload.phase==='final_answer'&&!id&&legacyText.length>1&&legacyText.map(e=>e.payload?.text||'').join('')===payload.text;
    if(aggregate){if(!rows.some(e=>['text','message'].includes(e.type)&&e.payload?.text))rows.push(event);continue;}
    if(event.type==='message'&&['commentary','final_answer'].includes(payload.phase)&&!String(payload.text||'').trim())continue;
    if(event.type==='message'&&payload.text&&['commentary','final_answer'].includes(payload.phase)) {
      let matches=[];
      if(id)matches=rows.map((row,i)=>row.payload?.messageId===id&&['text','message'].includes(row.type)?i:-1).filter(i=>i>=0);
      if(!matches.length){
        // Older recordings have no message IDs. Only the latest text segment is provisional;
        // an earlier completed message or tool starts a separate segment. Logs do not split prose.
        let last=rows.length-1;while(last>=0&&['log','error'].includes(rows[last].type))last--;
        if(last>=0&&rows[last].type==='text'&&!rows[last].payload?.messageId){
          for(let i=last;i>=0&&!['message','tool','input'].includes(rows[i].type);i--)if(rows[i].type==='text'&&!rows[i].payload?.messageId)matches.push(i);
        }
      }
      // Keep the original event objects untouched. A corrected snapshot stays at its reply's position.
      if(matches.length){const at=Math.min(...matches),first=rows[at],remove=new Set(matches),replacement={...event,seq:first.seq,createdAt:first.createdAt||event.createdAt};
        const kept=rows.filter((_,i)=>!remove.has(i));kept.splice(at,0,replacement);rows.splice(0,rows.length,...kept);
      }else rows.push(event);
      if(id)completed.add(id);
    }else rows.push(event);
  }
  return rows;
}

/** Execution details put only real tool calls on the tools page; status updates of the same tool are merged. */
export function partitionRunLog(events = []) {
  const result = { input: null, output: [], tools: [] };
  const toolIndex = new Map();
  for (const event of replyEvents(events)) {
    if (event.type === 'input') {
      result.input = event.payload || null;
      continue;
    }
    if (['text', 'message', 'log', 'error'].includes(event.type)) {
      result.output.push(event);
      continue;
    }
    if (event.type !== 'tool') continue;
    const item = event.payload?.item;
    if (!item || ['reasoning', 'userMessage', 'contextCompaction'].includes(item.type)) continue;
    const key = item.id || `seq:${event.seq}`;
    const previous = toolIndex.get(key);
    const merged={...(previous?.item||{}),...item};
    if(item.aggregatedOutput!==undefined||item.output!==undefined)merged.aggregatedOutput=item.aggregatedOutput??item.output;
    else if(typeof item.outputDelta==='string')merged.aggregatedOutput=String(previous?.item?.aggregatedOutput||'')+item.outputDelta;
    delete merged.outputDelta;
    if (previous) {
      previous.item = merged;
      previous.updatedAt = event.createdAt || previous.updatedAt;
    } else {
      const tool = { seq: event.seq, createdAt: event.createdAt, updatedAt: event.createdAt, item:merged };
      toolIndex.set(key, tool);
      result.tools.push(tool);
    }
  }
  return result;
}

/**
 * Subagents and background shells of a run, from its 'task' events, kept the way the Sessions page keeps them on a turn: a
 * start, what it is doing now, how it ended and how long it took. One still running when the run ended is "status unknown".
 */
export function runTasks(events=[],run={}){
  const tasks=new Map();
  for(const event of events){
    const p=event.type==='task'?event.payload:null;if(!p?.id)continue;
    const id=String(p.id).slice(0,80),known=tasks.get(id),text=(v,n)=>typeof v==='string'?v.slice(0,n):'';
    if(!known){if(p.status==='running'&&['agent','shell'].includes(p.kind))tasks.set(id,{id,kind:p.kind,description:text(p.description,200),agentType:text(p.agentType,80),...(text(p.model,80)?{model:text(p.model,80)}:{}),status:'running',
      startedAt:p.earlier===true&&Number.isFinite(p.elapsedMs)?new Date(Date.parse(event.createdAt)-p.elapsedMs).toISOString():event.createdAt,...(p.earlier===true?{earlier:true}:{})});continue;}
    if(known.status!=='running')continue;
    if(typeof p.activity==='string')known.activity=text(p.activity,200);
    if(text(p.model,80))known.model=text(p.model,80);
    if(['completed','failed','stopped'].includes(p.status)){known.status=p.status;known.endedAt=event.createdAt;if(Number.isFinite(p.durationMs))known.durationMs=p.durationMs;}
  }
  const ended=['succeeded','failed','interrupted'].includes(run?.status);
  return [...tasks.values()].slice(-20).map(x=>ended&&x.status==='running'?{...x,status:'unknown',endedAt:run.finishedAt||x.startedAt}:x);
}

/** Token 只换显示单位；缺失值保持未知，小于两位小数的非零用量不显示成零。 */
export function formatTokenMillions(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) return null;
  const count=Number(value);
  return count>0&&count<10000?'<0.01 M':`${(count/1000000).toFixed(2)} M`;
}

/** 工具和运行提示组成会话页的活动块；正文保持顺序，输入只出现在独立输入页。 */
export function runTimeline(events = []) {
  const logs=partitionRunLog(events),rows=[];
  const added=events.filter(event=>event.type==='supplement'&&event.payload?.id);
  const entries=[...[...logs.output,...added].map(event=>({seq:event.seq,event})),...logs.tools.map(tool=>({seq:tool.seq,tool}))].sort((a,b)=>(a.seq||0)-(b.seq||0));
  for(const entry of entries){
    const last=rows.at(-1);
    if(entry.tool){
      if(last?.kind==='tools')last.tools.push(entry.tool);
      else rows.push({kind:'tools',seq:entry.seq,tools:[entry.tool],notes:[]});
      continue;
    }
    const event=entry.event,payload=event.payload||{};
    if(event.type==='supplement'){
      rows.push({kind:'added',seq:entry.seq,createdAt:event.createdAt,taskId:String(payload.id)});
      continue;
    }
    const text=stripAnsi(typeof payload==='string'?payload:typeof payload.text==='string'?payload.text:typeof payload.message==='string'?payload.message:['log','error'].includes(event.type)?JSON.stringify(payload):'');
    if(!text)continue;
    if(event.type==='log'){
      const note={kind:'log',text,createdAt:event.createdAt};
      if(last?.kind==='tools')last.notes.push(note);
      else rows.push({kind:'tools',seq:entry.seq,tools:[],notes:[note]});
      continue;
    }
    const kind=event.type==='error'?'error':'text';
    if(last?.kind==='text'&&kind==='text'&&event.type==='text'&&last.streaming&&last.messageId===payload.messageId)last.text+=text;
    else rows.push({kind,seq:entry.seq,text,streaming:event.type==='text',messageId:payload.messageId,createdAt:event.createdAt});
  }
  return rows;
}

/** When an old Run has no input snapshot, show only the original task request; do not pass it off as the full CLI input. */
export function displayRunInput(task, input) {
  if (input && typeof input.prompt === 'string') return { instructions: input.instructions || '', prompt: input.prompt, complete: true, instructionsInheritedFrom:input.instructionsInheritedFrom||null,configurationUpdate:input.configurationUpdate||'',
    groups:runInputGroups(input),fixed:input.fixed&&typeof input.fixed==='object'?input.fixed:null };
  return { instructions: '', prompt: task?.prompt || '', complete: false, groups:null, fixed:null };
}

/** Split a recorded input by the ranges the Worker wrote when it built it; records without valid ranges are not guessed at. */
export function runInputGroups(input) {
  const prompt=typeof input?.prompt==='string'?input.prompt:'',sections=Array.isArray(input?.sections)?input.sections:null;
  if(!sections?.length)return null;
  let last=0;
  for(const s of sections)if(!Number.isInteger(s?.start)||!Number.isInteger(s.end)||s.start<last||s.end<s.start||s.end>prompt.length)return null;else last=s.end;
  const groups={message:[],home:[],worker:[]};
  for(const s of sections)if(groups[s.group])groups[s.group].push({key:String(s.key||''),text:prompt.slice(s.start,s.end)});
  return groups;
}

/** Use the context frozen at dispatch time; do not rewrite history logs with later-updated summaries. */
export function contextUsageLabel(context) {
  if(!context || context.uncoveredCount===undefined)return '';
  const state={running:'Organizing',queued:'Queued for background organizing',idle:'Idle',failed:'Update failed'}[context.organizer?.status]||'Not enabled';
  let summary=context.version?t('Summary {v} · covers through {v2}', { v: context.version.slice(0,8), v2: context.coveredThroughMessageId||t('no complete message yet') }):'No summary available';
  if(context.organizer?.skippedBatches)summary+=t(' · {count} batches skipped after three timeouts', {count:context.organizer.skippedBatches});
  return t('At dispatch: {state} · {summary} · {uncoveredCount} supplemental messages this round{v}{v2}{v3}{v4}', { state, summary, uncoveredCount: context.sentUncoveredCount??context.uncoveredCount, v: context.inheritedMessageCount?t(' · {inheritedMessageCount} inherited', { inheritedMessageCount: context.inheritedMessageCount }):'', v2: context.excerptCount?t(' ({excerptCount} excerpted, with a link to the full text)', { excerptCount: context.excerptCount }):'', v3: context.omittedCount?t(' · {omittedCount} more viewable by page', { omittedCount: context.omittedCount }):'', v4: context.partialThrough?t(' · long-message organizing incomplete'):'' });
}

/** SSE and concurrent delta requests may overlap; merge by stable event ID, then display by Run sequence. */
export function mergeRunEvents(existing = [], incoming = []) {
  const merged = new Map();
  for (const event of [...existing, ...incoming]) merged.set(event.id || `seq:${event.seq}`, event);
  return [...merged.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
}

/** Show the final result only when it is missing from the stream, to avoid duplicating the CLI's streamed body and completion event. */
export function shouldShowFinalResult(result, events = []) {
  if (!result) return false;
  const streamed = events.filter(event => event.type === 'text').map(event => event.payload?.text || '').join('');
  return !streamed.includes(result) && !events.some(event => event.type === 'message' && event.payload?.text === result);
}

/** Some CLIs only return the tool start event; after the Run ends, do not keep marking it as "in progress". */
export function toolStatusLabel(item, runStatus) {
  if (item.status === 'completed') return 'Completed';
  if (item.status === 'failed') return 'Failed';
  if (item.status === 'inProgress' && ['succeeded', 'failed', 'interrupted'].includes(runStatus)) return 'Result not recorded';
  return item.status || item.type || 'Call';
}

/** CLI color terminal control codes should not render as boxes or garbled text in the page. */
export function stripAnsi(value) {
  return String(value ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}
