import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { nativeSessionId } from './terminal-resume.mjs';
import { tr } from './i18n.mjs';
import { executionText } from './input-language.mjs';
import { ClaudeContextUsage } from './context-usage.mjs';
import { normalizeRuntimeQuota } from './runtime-quota.mjs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

/** Seconds Claude gets to send AskUserQuestion's permission request before the question is shown from the tool call. */
export const QUESTION_FALLBACK_MS=8000;
/** AskUserQuestion input as the page's question card. */
export function pageQuestions(input){return (input?.questions||[]).map((q,i)=>({id:`q${i+1}`,header:String(q.header||'').slice(0,40),question:String(q.question||'').slice(0,2000),multiSelect:q.multiSelect===true,allowOther:true,
  options:(Array.isArray(q.options)?q.options:[]).slice(0,8).map(o=>({label:String(o?.label||'').slice(0,200),description:String(o?.description||'').slice(0,600)}))}));}
import { homedir } from 'node:os';

const MAX_TOOL_OUTPUT = 12000;

/** Read only the bound Agy history: an old CLI's terminal ERROR can name a prior turn. Missing evidence keeps the failure. */
function agyErrorBoundary(session) {
  const id=session.nativeSessionId||session.resumeSessionId;
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id||''))return null;
  let db;
  try {
    db=new DatabaseSync(join(session.env.HOME||homedir(),'.gemini','antigravity-cli','conversations',`${id}.db`),{readOnly:true});
    const last=db.prepare('SELECT MAX(idx) AS idx FROM steps').get();
    // Agy's persisted step type 17 is an error. Never load prose/tool history, and bound a diagnostic payload to 64 KiB.
    const error=db.prepare('SELECT idx,CASE WHEN length(step_payload)<=65536 THEN step_payload END AS payload FROM steps WHERE step_type=17 ORDER BY idx DESC LIMIT 1').get();
    return {id,last:last.idx,errorIndex:error?.idx,payload:error?.payload?Buffer.from(error.payload):null};
  }catch{return null;}finally{db?.close();}
}

/** A fresh user step owns this turn. Only its last completed reply counts; a new error or another input invalidates it. */
function agyStep(turn,m) {
  if(!turn?.before||m.conversation_id!==turn.before.id||!Number.isSafeInteger(m.step_index)||m.step_index<=turn.before.last)return;
  if(m.step_type==='user_input'){
    if(turn.user!==undefined&&turn.user!==m.step_index)turn.invalid=true;
    turn.user=m.step_index;
  }
  if(turn.user===undefined||m.step_index<=turn.user)return;
  turn.last=Math.max(turn.last||0,m.step_index);
  if(m.step_type==='error'||['ERROR','FAILED','CANCELLED','INTERRUPTED'].includes(m.state))turn.invalid=true;
  if(m.step_type==='agent_response'){
    if(turn.response?.index!==m.step_index)turn.response={index:m.step_index,text:'',done:false};
    if(typeof m.text_delta==='string')turn.response.text+=m.text_delta;
    if(m.state)turn.response.done=m.state==='DONE';
  }
}

/** Text alone is insufficient: require a pre-input error, a matching completed reply and no later error in the native store. */
function historicalAgyResult(session,m) {
  const t=session.agyTurn,r=t?.response,error=extractText(m.error);
  if(session.runtime!=='agy'||session.runtimeError||m.status!=='ERROR'||m.is_error||m.finished_reason!=='error'||t?.invalid||!r?.done
    ||t.user===undefined||t.last!==r.index||m.conversation_id!==t.before.id||!r.text.trim()||r.text.trim()!==String(m.response||'').trim()
    ||!error||error.length>4096||!t.before.payload?.includes(Buffer.from(error)))return false;
  const after=agyErrorBoundary(session);
  return Boolean(after&&after.last===r.index&&after.errorIndex===t.before.errorIndex&&after.errorIndex<t.user&&after.payload?.includes(Buffer.from(error)));
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(extractText).filter(Boolean).join('');
  if (!content || typeof content !== 'object') return '';
  if (typeof content.text === 'string') return content.text;
  if (content.content !== undefined) return extractText(content.content);
  if (typeof content.result === 'string') return content.result;
  return '';
}

function boundedToolOutput(content) {
  const text=extractText(content);
  let output;
  if(typeof content==='string'||text)output=text;
  else if(content===undefined||content===null)return {value:undefined,truncated:false};
  else try{output=JSON.stringify(content);}catch{output=String(content);}
  return {value:output.slice(-MAX_TOOL_OUTPUT),truncated:output.length>MAX_TOOL_OUTPUT};
}

function roleRules(roleName, roleInstructions) {
  return executionText('cliPrintSession.you', { p1: roleName ? executionText('cliPrintSession.roleInProjectGroupChat', { roleName }) : executionText('cliPrintSession.executorTask'), p2: roleInstructions || '' });
}

/** Print mode ignores a fast mode saved in the user's settings; only this flag (or its control request) turns it on. */
export const claudeFastArgs=fast=>fast===true?['--settings','{"fastMode":true}']:[];

/** print/stream CLI adapter: tools are auto-approved, with no native per-item approval. */
const TURN_USAGE_KEYS=['input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens'];
/** Claude's per-result usage, summed over the results of one run. */
function addTurnUsage(total,usage){
  return {...usage,...Object.fromEntries(TURN_USAGE_KEYS.map(key=>[key,(Number(total?.[key])||0)+(Number(usage[key])||0)]))};
}

export class CliPrintSession {
  constructor({ cwd, model, mode, emit, roleInstructions = '', roleName = '', effort = null, runtime, env = process.env, resumeSessionId = null, keepAlive = false, inheritInstructions = false, maintenance = false, minimalInstructions=false, instructionMessage='',configurationUpdate='',beforeInput,onProcess,askUser=false,fast=null,fastModel=null }) {
    this.fast=fast;this.fastModel=fastModel;this.fastApplied=false;
    this.askUser=askUser;this.question=null;this.initialized=false;
    this.beforeInput=beforeInput;this.onProcess=onProcess;this.inputAttempted=false;
    this.minimalInstructions=minimalInstructions;this.instructionMessage=instructionMessage;
    this.configurationUpdate=configurationUpdate;
    this.maintenance=maintenance;
    this.keepAlive=keepAlive && ['claude','agy'].includes(runtime);
    this.cwd = cwd; this.model = model; this.mode = mode; this.emit = emit;
    this.roleInstructions = roleInstructions; this.roleName = roleName;
    this.effort = effort; this.runtime = runtime; this.env = env;
    this.resumeSessionId = resumeSessionId;
    this.inheritInstructions = inheritInstructions;
    this.stopping = false; this.done = false;
    this.backgroundTasks = new Set(); this.backgroundTaskInfo = []; this.awaitingBackground = false;
    this.lastThinkingAt = 0;
    this.contextTracker = runtime==='claude'?new ClaudeContextUsage():null;
    this.answer = ''; this.textBuffer = ''; this.finalText = ''; this.runtimeError = '';
    this.claudeMessages=new Map();this.claudeMessageAliases=new Map();this.messageId=null;this.bestAnswerId=null;this.messageSerial=0;
  }
  bin() {
    if (this.runtime === 'agy') return process.env.AGY_BIN || 'agy';
    if (this.runtime === 'claude') return process.env.CLAUDE_BIN || 'claude';
    return process.env.GROK_BIN || 'grok';
  }
  args(prompt) {
    if(this.configurationUpdate&&['claude','grok'].includes(this.runtime))prompt=[this.configurationUpdate,prompt].join('\n\n');
    const rules = this.minimalInstructions?this.roleInstructions:roleRules(this.roleName, this.roleInstructions);
    // A maintenance turn is not allowed to inherit an adapter's ordinary auto-approved write tools.
    if(this.maintenance) {
      if(this.runtime!=='grok')throw new Error('Safe maintenance is not yet verified for this adapter.');
      return ['--cwd',this.cwd,'-m',this.model,'--output-format','streaming-messages-json','--include-partial-messages','--rules',rules,
        '--tools','read_file','--permission-mode','dontAsk','--no-subagents','--disable-web-search',
        ...(this.effort?['--reasoning-effort',this.effort]:[]),...(this.resumeSessionId?['--resume',this.resumeSessionId]:[]),'-p',prompt];
    }
    if (this.runtime === 'agy') {
      const args = ['--output-format', 'stream-json', '--model', this.model, '--dangerously-skip-permissions'];
      if (this.effort) args.push('--effort', this.effort);
      args.push('--mode', 'accept-edits');
      if(this.resumeSessionId)args.push('--conversation',this.resumeSessionId);
      if(this.keepAlive)args.push('--input-format','stream-json');
      else args.push('--print', this.minimalInstructions?[this.instructionMessage,prompt].filter(Boolean).join('\n\n'):this.inheritInstructions && this.resumeSessionId ? prompt : `${rules}\n\n${prompt}`);
      return args;
    }
    if (this.runtime === 'claude') {
      // Claude 2.x: -p + stream-json requires --verbose, otherwise it exits with code 1 immediately.
      // A resident process echoes each stdin message when it starts on it (--replay-user-messages); see receive().
      const args = ['-p', ...(this.keepAlive?['--input-format','stream-json','--include-partial-messages','--replay-user-messages']:[prompt]), '--model', this.model, '--output-format', 'stream-json', '--verbose', '--append-system-prompt', rules];
      // After a resume, the role rules most recently saved by the supervisor must still be used, not the prompt snapshot frozen at the first turn.
      args.push('--system-prompt-snapshot','off');
      if(this.resumeSessionId)args.push('--resume',this.resumeSessionId);
      if (this.effort) args.push('--effort', this.effort);
      args.push(...claudeFastArgs(this.fast));
      // With a permission host every tool is still allowed by the bypass mode, but AskUserQuestion (which exists only with a
      // host) reaches the page as a question card.
      args.push(...(this.questionsSupported?['--permission-mode','bypassPermissions','--permission-prompt-tool','stdio']:['--dangerously-skip-permissions']));
      return args;
    }
    const args = ['--always-approve', '--no-plan', '--cwd', this.cwd, '-m', this.fastModel || this.model, '--output-format', 'streaming-messages-json', '--include-partial-messages', '--rules', rules];
    if (this.effort) args.push('--reasoning-effort', this.effort);
    args.push('--permission-mode', 'bypassPermissions');
    if(this.resumeSessionId)args.push('--resume',this.resumeSessionId);
    args.push('-p', prompt);
    return args;
  }
  /** Claude/Agy keep the process with bidirectional input; Grok keeps using single-turn resume with the specified native ID. */
  reuse(options) {
    if(!this.keepAlive || !this.done || !this.proc || this.proc.killed || this.proc.exitCode!==null || this.proc.signalCode!==null)throw new Error(tr('cliPrintSession.cliProcessCannotBeReused'));
    Object.assign(this,options);this.done=false;this.stopping=false;this.awaitingBackground=false;
    clearTimeout(this.questionWatch?.timer);this.questionWatch=null;this.pendingAnswer=null;this.questionToolIds=new Set();
    this.answer='';this.textBuffer='';this.finalText='';this.bestAnswer='';this.runtimeError='';this.emittedFinal=false;
    this.claudeMessages.clear();this.claudeMessageAliases.clear();this.messageId=null;this.bestAnswerId=null;this.messageSerial=0;
    this.lastThinkingAt=0;this.turnUsage=null;
  }
  async start(prompt) {
    this.inputAttempted=false;
    await this.beforeInput?.();
    if(this.runtime==='agy')this.agyTurn={before:agyErrorBoundary(this)};
    if(this.proc && this.keepAlive) {
      this.onProcess?.(this.proc);
      this.emit('status',{status:'running',workspace:this.cwd,nativeSessionId:this.nativeSessionId});
      this.sendTurn(prompt);return;
    }
    this.inputAttempted=true;this.fastApplied=this.fast===true;
    this.proc = spawn(this.bin(), this.args(prompt), { cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: this.env,detached:process.platform!=='win32' });
    this.onProcess?.(this.proc);
    this.proc.once('spawn',()=>{if(this.keepAlive)this.sendTurn(prompt);else this.emit('status',{inputDeliveryState:'accepted'});});
    this.proc.stdin.on('error',e=>{if(!this.done&&!this.stopping){this.finish('failed',tr('cliPrintSession.cliInputStreamClosed', { message: e.message }));this.shutdown();}});
    // Grok uses stdin EOF as a user-cancel signal while headless tools are running.
    if (this.runtime !== 'grok' && !this.keepAlive) try { this.proc.stdin.end(); } catch {}
    this.emit('status', { status: 'running', workspace: this.cwd });
    this.proc.on('error', e => {this.inputAttempted=false;this.emit('status',{inputDeliveryState:'not_delivered',queueRejected:true,queueRetryable:false,processSettled:true});this.finish('failed', e.message);});
    this.proc.on('exit', (code, signal) => {
      clearTimeout(this.killTimer);
      if (this.done) return;
      if (this.stopping) this.finish('interrupted');
      else if(this.awaitingBackground||this.backgroundTasks.size)this.finish('failed',this.runtimeError||tr('cliPrintSession.processExited', { p1: code ?? signal }));
      else if (code === 0 && !this.runtimeError) this.finish('succeeded');
      else this.finish('failed', this.runtimeError || tr('cliPrintSession.processExited', { p1: code ?? signal }));
    });
    this.proc.stderr.on('data', bytes => {
      const text = bytes.toString().slice(0, 6000);
      if (!this.runtimeError) {
        const line = text.split('\n').map(s => s.trim()).find(s => /^error:/i.test(s) || /requires --verbose/i.test(s));
        if (line) this.runtimeError = line.replace(/^error:\s*/i, '');
      }
      this.emit('log', { text });
    });
    const lines = createInterface({ input: this.proc.stdout });
    lines.on('line', line => { try { this.receiveLine(line); } catch (e) { this.emit('log', { text: tr('cliPrintSession.eventHandlingError', { message: e.message }) }); } });
  }
  /** Agy uses event:user and Claude uses type:user; the rules are attached to Agy only on the first turn or when the rules change. */
  sendTurn(prompt) {
    this.initializeQuestions();
    this.applyFast();
    if(this.configurationUpdate&&this.runtime==='claude')prompt=[this.configurationUpdate,prompt].join('\n\n');
    const content=this.runtime==='agy'?this.minimalInstructions?[this.instructionMessage,prompt].filter(Boolean).join('\n\n'):!this.inheritInstructions?`${roleRules(this.roleName,this.roleInstructions)}\n\n${prompt}`:prompt:prompt;
    const message=this.runtime==='agy' ? {event:'user',message:{role:'user',content}}
      : {type:'user',session_id:this.nativeSessionId||this.resumeSessionId||'',message:{role:'user',content},parent_tool_use_id:null};
    this.inputAttempted=true;
    // A resident Claude takes this input only when it echoes its uuid; until then what it says answers something it queued
    // first (after a restart, the notice of a background command the old process left), so delivery is confirmed on the echo.
    const echo=this.keepAlive&&this.runtime==='claude';
    if(echo){message.uuid=this.echoUuid=randomUUID();this.echoSession=message.session_id;}
    this.supplements=new Map();this.resultHeld=false;
    // This turn's visible tasks; ones an earlier turn left running are listed with the time they have run so far.
    if(this.runtime==='claude'){this.tasks=new Map();this.carryLiveTasks();}
    this.proc.stdin.write(`${JSON.stringify(message)}\n`,error=>{if(!error&&!echo)this.emit('status',{inputDeliveryState:'accepted'});});
  }
  /**
   * A queued message added to the reply that is running: written to Claude's input now, read by Claude at its next step
   * (after the tool it is waiting for), so the reply goes on with it. Until its echo the turn does not end on a result.
   */
  supplement({id,prompt,images=[]}){
    if(!this.keepAlive||this.runtime!=='claude'||this.done||this.stopping||this.echoUuid||this.awaitingEcho||this.controlTurn||!this.proc?.stdin?.writable)return this.emit('supplement_failed',{id,error:'The reply has already ended'});
    const content=images.length?[...(prompt?[{type:'text',text:prompt}]:[]),...images.map(image=>({type:'image',source:{type:'base64',media_type:image.mime,data:image.data}}))]:prompt;
    const uuid=randomUUID();(this.supplements||=new Map()).set(uuid,id);
    this.proc.stdin.write(`${JSON.stringify({type:'user',session_id:this.inputSessionId||this.echoSession||this.nativeSessionId||this.resumeSessionId||'',message:{role:'user',content},parent_tool_use_id:null,uuid})}\n`,error=>{
      if(error&&this.supplements?.delete(uuid))this.emit('supplement_failed',{id,error:error.message});});
  }
  /** Delete on the page: ask Claude to take the message back from its queue; its 'cancelled' receipt reports it withdrawn. */
  cancelSupplement(id){const uuid=[...(this.supplements||new Map())].find(([,value])=>value===id)?.[0];
    if(!uuid)return this.emit('supplement_failed',{id,error:'Not waiting in the queue'});
    this.write({type:'control_request',request_id:`withdraw-${uuid}`,request:{subtype:'cancel_async_message',message_uuid:uuid}});}
  /** A result while an added message still waits in Claude's queue is not the end: Claude answers that message next. */
  inputsQueued(){return Boolean(this.supplements?.size)&&!this.stopping;}
  /**
   * Claude's answer about an added message: its echo, or its own started/completed receipt (a build that folds it in without a
   * replay), means Claude took it; a refusal leaves it unsent. True when the message is consumed here.
   */
  receiveSupplement(message){
    if(!this.supplements?.size||!message||message.parent_tool_use_id)return false;
    const key=message.type==='command_lifecycle'?message.command_uuid:message.type==='user'&&message.isReplay?message.uuid:null,id=key?this.supplements.get(key):null;
    if(!id)return false;
    if(message.type==='user'||['started','completed'].includes(message.state)){this.supplements.delete(key);this.resultHeld=false;this.emit('supplement',{id});return message.type==='user';}
    if(!['refused','discarded','cancelled'].includes(message.state))return false;
    this.supplements.delete(key);this.emit('supplement_failed',{id,error:`Claude ${message.state} this message`});
    // Reassess background work before publishing the held result.
    if(this.resultHeld&&!this.supplements.size&&!this.done){this.resultHeld=false;this.settleResidentResult();}
    return true;
  }
  /** The turn ends (an error, a stop) with added messages Claude has not read: take them back so they do not run unseen afterwards. */
  withdrawSupplements(){
    if(!this.supplements?.size)return;
    for(const [uuid,id] of this.supplements){this.write({type:'control_request',request_id:`withdraw-${uuid}`,request:{subtype:'cancel_async_message',message_uuid:uuid}});this.emit('supplement_failed',{id,error:'The reply ended first'});}
    this.supplements.clear();
  }
  /**
   * Claude's subagents and background shells, for the page: the live list (kept between turns, so a later turn knows what
   * still runs) and this turn's task events. Before this turn's echo only a task it already lists may report on it.
   */
  observeTasks(message){
    // Also while idle or stopping: a turn that starts later must not wait for a task that already ended.
    if(message.type==='system'&&message.subtype==='background_tasks_changed'&&!message.parent_tool_use_id&&Array.isArray(message.tasks)){this.backgroundTasks=new Set(message.tasks.map(t=>t?.task_id).filter(Boolean));
      for(const id of this.liveTasks?.keys()||[])if(!this.backgroundTasks.has(id))this.liveTasks.delete(id);}
    if(message.type==='assistant')this.subagentModels(message);
    if(message.type==='system'&&String(message.subtype||'').startsWith('task_')&&!message.parent_tool_use_id){
      this.track(message);
      if(!this.done&&(!(this.awaitingEcho||this.echoUuid)||this.tasks?.has(message.task_id)))this.task(message);
    }
    this.backgroundChanged();
  }
  /**
   * Which model a subagent uses: the one the main session asked for when it called the Agent tool, until the subagent's own
   * first message (which names the model it really runs) replaces it. Claude links both to the task by the call's id.
   */
  subagentModels(message){
    const hints=this.agentModelHints||=new Map();
    if(!message.parent_tool_use_id){for(const block of message.message?.content||[])if(block?.type==='tool_use'&&['Agent','Task'].includes(block.name)&&typeof block.input?.model==='string')hints.set(block.id,block.input.model.slice(0,80));if(hints.size>50)hints.delete(hints.keys().next().value);return;}
    const model=typeof message.message?.model==='string'?message.message.model.slice(0,80):'';if(!model)return;
    for(const [id,known] of this.tasks||[])if(known.toolUseId===message.parent_tool_use_id&&!known.modelSeen){known.modelSeen=true;if(known.model!==model){known.model=model;this.emit('task',{id,status:'running',model});}}
  }
  /** Process-wide record of the live tasks (they outlive the turn that started them), so a later turn can show what it waits for. */
  track(m){
    const id=m.task_id;if(!id)return;const live=this.liveTasks||=new Map();
    if(m.subtype==='task_started')return void live.set(id,{at:Date.now(),kind:m.task_type==='local_bash'?'shell':'agent',description:String(m.description||'').slice(0,200),agentType:String(m.subagent_type||'').slice(0,80)});
    const status=m.subtype==='task_notification'?m.status:m.subtype==='task_updated'?m.patch?.status:null;
    if(status&&!['pending','running'].includes(status))live.delete(id);
  }
  /** Live tasks this turn does not list yet, shown as from earlier (a control turn does not wait for them, so it lists none). */
  carryLiveTasks(){
    if(this.controlTurn)return;const tasks=this.tasks||=new Map();
    for(const id of this.backgroundTasks||[]){const info=this.liveTasks?.get(id);if(!info||tasks.has(id))continue;tasks.set(id,{at:info.at,shown:0});
      this.emit('task',{id,status:'running',kind:info.kind,description:info.description,agentType:info.agentType,earlier:true,elapsedMs:Date.now()-info.at});}
  }
  /** A subagent or background shell of this turn for the page: start, what it is doing now (at most every 5s), end. An end
   * without a start here (a task of an earlier, killed process) is not reported. */
  task(m){
    const id=m.task_id;if(!id)return;const tasks=this.tasks||=new Map(),known=tasks.get(id),now=Date.now();
    if(m.subtype==='task_started'){const toolUseId=typeof m.tool_use_id==='string'?m.tool_use_id:null,model=toolUseId?this.agentModelHints?.get(toolUseId):undefined;
      tasks.set(id,{at:now,shown:0,toolUseId,model});
      return this.emit('task',{id,status:'running',kind:m.task_type==='local_bash'?'shell':'agent',description:String(m.description||'').slice(0,200),agentType:String(m.subagent_type||'').slice(0,80),...(model?{model}:{})});}
    if(!known)return;
    if(m.subtype==='task_progress'){if(now-known.shown<5000)return;known.shown=now;return this.emit('task',{id,status:'running',activity:String(m.description||'').slice(0,200),toolUses:Number.isFinite(m.usage?.tool_uses)?m.usage.tool_uses:undefined});}
    const status=m.subtype==='task_notification'?m.status:m.subtype==='task_updated'?m.patch?.status:null;
    if(!status||['pending','running'].includes(status))return;
    tasks.delete(id);this.emit('task',{id,status:['completed','failed'].includes(status)?status:'stopped',durationMs:now-known.at});
  }
  /** A resident process with live background work cannot be returned to the idle pool. */
  settleResidentResult(){
    // Background tasks still run in this process: this reply is only progress, so the Run stays active (slot held, never pooled as idle).
    if(!this.runtimeError&&this.backgroundTasks.size){
      // Kept so the supervisor can still end the turn with this answer if the background work turns out to be abandoned.
      this.backgroundAnswer=this.finalText;this.awaitingSince={since:new Date().toISOString()};
      this.awaitingBackground=true;this.flushText();this.bestAnswer='';this.bestAnswerId=null;this.finalText='';
      this.emit('status',{awaitingBackground:{...this.awaitingSince,tasks:this.backgroundTaskInfo}});return;
    }
    this.finish(this.runtimeError?'failed':'succeeded',this.runtimeError||undefined);
    if(this.runtimeError)this.shutdown();
  }
  receiveLine(line) {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { this.emit('log', { text: line.slice(0, 6000) }); return; }
    this.receive(m);
  }
  receive(raw) {
    if(raw?.type==='control_response')this.fastAnswered(raw);
    if(this.questionsSupported&&['control_request','control_cancel_request','control_response'].includes(raw?.type))return this.receiveControl(raw);
    if(this.keepAlive&&this.runtime==='claude'&&this.receiveSupplement(raw))return;
    if(this.runtime==='claude'&&raw?.type==='rate_limit_event') {
      if(raw.session_id!==(this.nativeSessionId||this.resumeSessionId))return;
      const sample=normalizeRuntimeQuota('claude',raw);if(sample)this.emit('quota',sample);
      return;
    }
    // Until this turn's echo, a resident Claude is answering something it queued first: that output and its result are not
    // this turn's, so they neither show in it nor end it (otherwise a reply to an old notice ends the turn as "no text" and the
    // real answer that follows is lost). Replays of other messages are never output.
    if(this.keepAlive&&this.runtime==='claude'&&raw?.type==='user'&&raw.isReplay){
      if(this.echoUuid&&raw.uuid===this.echoUuid&&!raw.parent_tool_use_id&&(!this.echoSession||raw.session_id===this.echoSession)){this.echoUuid=null;this.emit('status',{inputDeliveryState:'accepted'});
        // Tasks started while it was still queued (by a notice answered first) hold this turn open too: list them now.
        if(this.runtime==='claude')this.carryLiveTasks();}
      return;
    }
    if(this.runtime==='claude'&&raw&&typeof raw==='object')this.observeTasks(raw);
    if(this.echoUuid&&raw?.type!=='system')return;
    if(this.done||this.stopping)return;
    if (!raw || typeof raw !== 'object') return;
    const sessionId = nativeSessionId(raw, this.runtime);
    if (sessionId && !this.nativeSessionId) {
      this.nativeSessionId = sessionId;
      this.emit('status', { nativeSessionId: sessionId });
    }
    const context=this.contextTracker?.receive(raw,this.nativeSessionId||this.resumeSessionId||null);
    if(context)this.emit('context_usage',context);
    const eventPayload = typeof raw.event === 'string' && raw[raw.event] && typeof raw[raw.event] === 'object'
      ? { ...raw[raw.event], type: raw[raw.event].type || raw.event }
      : null;
    const m = raw.event && typeof raw.event === 'object' ? raw.event : eventPayload || raw.params?.update || raw.update || raw;
    // Child streams still expose tool activity, but only the owner can supply the turn's answer or completion.
    const ownerMessage=!raw.parent_tool_use_id&&!m.parent_tool_use_id;
    const type = m.type || m.event || m.sessionUpdate || '';
    if(this.runtime==='agy'&&ownerMessage&&type==='step_update')agyStep(this.agyTurn,m);
    // Claude answers at standard speed when it cannot serve fast mode (no usage credits, a rate limit) and says why only here.
    if(this.fastApplied===true&&this.runtime==='claude'&&ownerMessage&&type==='result'&&typeof raw.fast_mode_state==='string')this.emit('fast_state',{model:this.contextTracker?.current?.model,issue:raw.fast_mode_state==='on'?null:raw.fast_mode_disabled_reason||raw.fast_mode_state});
    const historicalError=ownerMessage&&type==='result'&&historicalAgyResult(this,m);
    if(this.runtime==='claude'&&ownerMessage&&type==='message_start')this.beginClaudeMessage(m.message?.id);
    // Only the turn's own stream counts. Claude's result carries its whole turn, and one run can hold several (an answer sent on,
    // a queued supplement, a background summary), so they add up; a streamed sample in between shows the sum so far plus that
    // call, so a run stopped before its result keeps what is known. Samples without token counts (a subagent's progress) are not usage.
    const usage = ownerMessage && (m.usage || m.tokenUsage || raw.usage);
    if (usage && typeof usage === 'object') {
      if (this.runtime !== 'claude') this.emit('usage', { ...usage, source: 'runtime' });
      else if (type === 'result') this.emit('usage', { ...(this.turnUsage = addTurnUsage(this.turnUsage, usage)), source: 'runtime' });
      else if (TURN_USAGE_KEYS.some(key => key in usage)) this.emit('usage', { ...addTurnUsage(this.turnUsage, usage), source: 'runtime' });
    }
    // The native thinking stream is also evidence of activity; only a throttled signal is reported, and private reasoning content is not recorded and tokens are not estimated.
    if(type==='content_block_delta'&&m.delta?.type==='thinking_delta'&&(!this.lastThinkingAt||Date.now()-this.lastThinkingAt>=15000)) {
      this.lastThinkingAt=Date.now();this.emit('log',{text:tr('cliPrintSession.modelThinkingNativeProgressEvent')});
    }
    // Claude reports the full list of its live background tasks (subagents, background shells) on every change.
    if(ownerMessage&&type==='system'&&m.subtype==='background_tasks_changed'&&Array.isArray(m.tasks)) {
      this.backgroundTasks=new Set(m.tasks.map(t=>t?.task_id).filter(Boolean));
      this.backgroundTaskInfo=m.tasks.filter(t=>t?.task_id).slice(0,20).map(t=>({id:String(t.task_id),description:String(t.description||t.summary||t.command||'').slice(0,200),type:String(t.task_type||t.type||'')}));
      if(this.awaitingBackground&&this.backgroundTasks.size)this.emit('status',{awaitingBackground:{...this.awaitingSince,tasks:this.backgroundTaskInfo}});
    }
    if (type === 'error' || m.error) {
      // Claude may put auth errors in assistant.message objects; handoff and UI need the actual text.
      const errText = extractText(m.error?.message) || extractText(m.message) || extractText(m.error) || tr('cliPrintSession.runtimeError');
      if(historicalError)this.emit('log',{text:tr('cliPrintSession.agyHistoricalError',{message:errText})});
      else {this.runtimeError = this.runtimeError || errText;this.emit('log', { text: errText });}
    }
    const delta = m.delta?.text || (m.delta?.type === 'text_delta' ? m.delta.text : '') || m.text_delta || (type === 'content_block_delta' ? extractText(m.delta) : '');
    // A background task came back and Claude is working on it again: the turn is no longer just waiting.
    if(this.awaitingBackground&&ownerMessage&&(delta||type==='assistant')){this.awaitingBackground=false;this.emit('status',{awaitingBackground:null});}
    if (ownerMessage&&delta) this.appendText(delta);
    else if (ownerMessage&&(type === 'assistant' || type === 'agent_message_chunk' || type === 'agent_message')) {
      const text = extractText(m.message?.content || m.content || m.message || m.text);
      if (text) this.appendSnapshot(text,m.message?.id||m.id);
    }
    if (ownerMessage&&!delta && type === 'message' && (m.role === 'assistant' || m.content)) {
      const text = extractText(m.content || m.message);
      if (text) this.appendSnapshot(text,m.message?.id||m.id);
    }
    if (ownerMessage&&(type === 'result' || type === 'completion' || m.subtype === 'success')) {
      const text = typeof m.result === 'string' ? m.result : extractText(m.response || m.result || m.message || m.content);
      if (text?.trim()) this.finalText = text;
      if ((m.is_error || m.status==='ERROR')&&!historicalError) {
        // result/response is partial body text, not the error reason; keep the real diagnostics received earlier.
        this.runtimeError = this.runtimeError || extractText(m.error) || tr('cliPrintSession.runtimeReturnedErrorResultCheck');
        this.emit('log', { text: this.runtimeError });
      } else if(historicalError||m.status==='SUCCESS' || m.subtype==='success') this.runtimeError='';
      if(this.keepAlive&&this.pendingAnswer&&!this.stopping){
        // The turn interrupted to deliver an answer the question tool could not take: the same run carries on with it.
        const answer=this.pendingAnswer;this.pendingAnswer=null;this.runtimeError='';this.flushText();this.questionTrace('turn interrupted; sending the answer');this.sendTurn(answer);return;
      }
      if(this.keepAlive) {
        // A message added to this reply still waits in the CLI's queue: the CLI answers it next, still within this turn.
        if(!this.runtimeError&&this.inputsQueued?.()){this.resultHeld=true;this.flushText();return;}
        this.settleResidentResult();
      }
    }
    // Agy 1.2.x reports the tool lifecycle via step_update; a stable ID lets the page merge start and end.
    if(this.runtime==='agy' && type==='step_update' && m.step_type==='tool' && m.tool_info && m.step_index!==undefined && (m.conversation_id||this.nativeSessionId)) {
      const output=boundedToolOutput(m.tool_info.output);
      this.emit('tool',{text:m.tool_name||m.tool_info.name||tr('cliPrintSession.toolCall'),item:{
        id:`agy:${m.conversation_id||this.nativeSessionId}:${m.step_index}`,type:'tool_call',
        name:m.tool_name||m.tool_info.name,arguments:m.tool_info.parameters,output:output.value,...(output.truncated?{outputTruncated:true}:{}),
        status:m.state==='DONE'?'completed':['ERROR','FAILED'].includes(m.state)?'failed':'inProgress'
      }});
    }
    const toolResult=m.tool_result||m.toolResult||(type==='tool_result'||type==='tool_result_delta'?m:null);
    if(toolResult) {
      const id=toolResult.tool_use_id||toolResult.toolUseId||toolResult.call_id||toolResult.id;
      const output=toolResult.output??toolResult.content??toolResult.result??toolResult.delta;
      if(id&&output!==undefined) {
        const isDelta=type==='tool_result_delta'||toolResult.type==='tool_result_delta';
        const bounded=boundedToolOutput(output);
        this.emit('tool',{text:toolResult.name||tr('cliPrintSession.toolResult'),item:{
          id,type:'tool_result',status:isDelta?'inProgress':toolResult.is_error?'failed':'completed',
          is_error:Boolean(toolResult.is_error),[isDelta?'outputDelta':'output']:bounded.value,...(bounded.truncated?{outputTruncated:true}:{})
        }});
      }
    }
    const tool = m.tool_use || m.toolCall || (type === 'tool_use' || type === 'tool_call' || type === 'tool' ? m : null);
    if (tool && (tool.name || tool.title || tool.command || type === 'tool_call')) {
      this.emit('tool', { text: tool.name || tool.title || tool.command || tool.kind || tr('cliPrintSession.working'), item: tool });
    }
    if (Array.isArray(m.message?.content)) {
      for (const block of m.message.content) {
        if (block?.type === 'tool_use' || block?.name) this.emit('tool', { text: block.name || block.type || tr('cliPrintSession.working2'), item: block });
        if(ownerMessage&&type==='assistant'&&this.runtime==='claude'&&block?.type==='tool_use'&&block.name==='AskUserQuestion'&&block.id&&Array.isArray(block.input?.questions)&&block.input.questions.length)this.watchQuestion(block);
        if(block?.type==='tool_result'&&block.tool_use_id){if(type==='user')this.questionReturned(block.tool_use_id);const output=boundedToolOutput(block.content);this.emit('tool',{text:tr('cliPrintSession.toolResult'),item:{id:block.tool_use_id,type:'tool_result',status:block.is_error?'failed':'completed',is_error:Boolean(block.is_error),output:output.value,...(output.truncated?{outputTruncated:true}:{})}});}
      }
    }
  }
  /** Claude's stream belongs to a native assistant message, not to every snapshot in the turn. */
  beginClaudeMessage(id) {
    this.flushText();this.messageId=this.claudeMessageAliases.get(id)||id||`claude-message-${++this.messageSerial}`;
    if(!this.claudeMessages.has(this.messageId))this.claudeMessages.set(this.messageId,{text:'',complete:false});
  }
  appendText(text) {
    if (!text) return;
    if(this.runtime==='claude'){
      if(!this.messageId)this.beginClaudeMessage();
      const message=this.claudeMessages.get(this.messageId);
      if(message.complete)return; // A late replay cannot extend an already complete message.
      message.text+=text;
    }
    this.answer += text;
    this.textBuffer += text;
    if (!this.textTimer) this.textTimer = setTimeout(() => this.flushText(), 300);
  }
  /** Claude snapshots replace their identified message; other print adapters retain their cumulative-stream contract. */
  appendSnapshot(text,id) {
    if(this.runtime==='claude') {
      if(!text?.trim())return;
      this.flushText();
      if(id&&!this.claudeMessages.has(id)&&this.messageId?.startsWith('claude-message-')&&!this.claudeMessages.get(this.messageId)?.complete)this.claudeMessageAliases.set(id,this.messageId);
      id=this.claudeMessageAliases.get(id)||id;
      // Native IDs distinguish genuinely separate replies even when their wording is identical.
      if(!id){const current=this.claudeMessages.get(this.messageId);id=current&&!current.complete?this.messageId:`claude-message-${++this.messageSerial}`;}
      const known=this.claudeMessages.has(id);
      this.claudeMessages.set(id,{text,complete:true});
      if(!known||!this.messageId)this.messageId=id;
      this.answer=[...this.claudeMessages.values()].map(message=>message.text).join('');
      if(id===this.bestAnswerId||text.length>(this.bestAnswer?.length||0)){this.bestAnswer=text;this.bestAnswerId=id;}
      this.emit('message',{text,phase:'commentary',messageId:id});
      return;
    }
    if (!text || this.answer.endsWith(text) || this.answer.startsWith(text)) return;
    if (text.length > (this.bestAnswer?.length || 0)) this.bestAnswer = text;
    if (text.startsWith(this.answer)) this.appendText(text.slice(this.answer.length));
    else this.appendText(text);
  }
  flushText() { clearTimeout(this.textTimer); this.textTimer = null; if (this.textBuffer) { this.emit('text', { text: this.textBuffer,...(this.runtime==='claude'&&this.messageId?{messageId:this.messageId}:{}) }); this.textBuffer = ''; } }
  approve() { throw new Error(tr('cliPrintSession.runtimeAutoApprovesInPrint')); }
  /** Only a resident Claude whose caller can answer (a takeover, or a group-chat role when Home asks for it) hosts questions. */
  get questionsSupported(){return Boolean(this.askUser)&&this.keepAlive&&this.runtime==='claude';}
  /** The SDK handshake precedes the first message of a session that hosts permission prompts. */
  /** A resident Claude switches fast mode in place, ahead of the input it is meant for; its context and process stay. */
  applyFast(){
    const fast=this.fast===true;if(this.runtime!=='claude'||!this.keepAlive||fast===this.fastApplied)return;
    this.fastSwitch={id:`fast-${randomUUID()}`,before:this.fastApplied,fast};this.fastApplied=fast;
    this.write({type:'control_request',request_id:this.fastSwitch.id,request:{subtype:'apply_flag_settings',settings:{fastMode:fast}}});
  }
  /** A refused switch did not happen: it is said in the run's log and tried again with the next message. */
  fastAnswered({response}={}){
    if(!this.fastSwitch||response?.request_id!==this.fastSwitch.id)return;
    if(response.subtype!=='success'){this.fastApplied=this.fastSwitch.before;this.emit('log',{text:`Claude did not turn fast replies ${this.fastSwitch.fast?'on':'off'}: ${response.error||'request refused'}`});}
    this.fastSwitch=null;
  }
  initializeQuestions(){if(this.questionsSupported&&!this.initialized){this.initialized=true;this.write({type:'control_request',request_id:`init-${Date.now()}`,request:{subtype:'initialize'}});}}
  receiveControl(message){
    if(message.type==='control_request')return this.control(message);
    if(message.type==='control_cancel_request'&&this.question?.requestId===message.request_id){const {id}=this.question;this.question=null;this.emit('question_resolved',{id});if(!this.done&&!this.stopping)this.emit('status',{status:'running'});}
  }
  /** Claude's stdio permission host: AskUserQuestion becomes a question for the page; every other prompt is allowed as the bypass mode would. */
  control(message){
    const {request_id:requestId,request={}}=message,reply=response=>this.write({type:'control_response',response:{subtype:'success',request_id:requestId,response}});
    if(request.subtype!=='can_use_tool')return this.write({type:'control_response',response:{subtype:'error',request_id:requestId,error:'Unsupported control request'}});
    if(request.tool_name!=='AskUserQuestion'||!Array.isArray(request.input?.questions)||!request.input.questions.length)return reply({behavior:'allow',updatedInput:request.input});
    const toolUseId=typeof request.tool_use_id==='string'?request.tool_use_id:null;
    this.questionTrace(`permission request received${toolUseId?` for ${toolUseId.slice(-8)}`:''}`);
    // The page already shows this question from the tool call (no request had come): the answer can now go back to the tool.
    if(this.question?.fallback&&!this.question.requestId&&(!toolUseId||toolUseId===this.question.toolUseId)){this.question={...this.question,requestId,input:request.input};this.questionTrace('request attached to the question already shown');return;}
    // Only the running turn can wait for an answer, one question at a time; otherwise Claude would wait on a question nobody sees.
    if(this.done||this.stopping||this.question)return reply({behavior:'deny',message:this.question?'Another question is already waiting for the user; ask one at a time.':'No turn is waiting for an answer now; continue without asking.'});
    clearTimeout(this.questionWatch?.timer);this.questionWatch=null;
    const id=requestId,questions=pageQuestions(request.input);
    this.question={id,requestId,toolUseId,input:request.input,questions};
    this.emit('question',{id,questions});this.waitForUser();
  }
  /** The turn waits for the answer; `paused` says that none of its subagents or background commands work on meanwhile. */
  waitForUser(){this.question.paused=!this.backgroundTasks.size&&!this.tasks?.size;this.emit('status',{status:'waiting_user',paused:this.question.paused});}
  /** Background work ended (or began) while the question waits. */
  backgroundChanged(){if(this.question&&!this.done&&!this.stopping&&this.question.paused!==(!this.backgroundTasks.size&&!this.tasks?.size))this.waitForUser();}
  /** The question tool returned without asking (its input was refused, say): Claude goes on, so nothing waits for the user. */
  questionReturned(toolUseId){
    if(this.questionWatch?.toolUseId===toolUseId){clearTimeout(this.questionWatch.timer);this.questionWatch=null;}
    if(!this.question||this.question.requestId||this.question.toolUseId!==toolUseId)return;
    const {id}=this.question;this.question=null;this.emit('question_resolved',{id,status:'expired'});if(!this.done&&!this.stopping)this.emit('status',{status:'running'});
  }
  /** Diagnostics in the run log: which step of a question was reached, so a question that never shows can be traced. */
  questionTrace(text){this.emit('log',{text:`[question] ${text}`});}
  /**
   * Claude called AskUserQuestion. Normally its permission request follows at once and becomes the page's question. If none
   * comes within a few seconds, the turn would wait on a question nobody sees: the question is shown from the tool call itself.
   */
  watchQuestion(block){
    // Each tool call is watched once (its message can come again as a partial and a full snapshot).
    this.questionToolIds??=new Set();if(!this.questionsSupported||this.question||this.questionToolIds.has(block.id))return;this.questionToolIds.add(block.id);
    this.questionTrace(`AskUserQuestion called (${String(block.id).slice(-8)}); waiting for its permission request`);
    clearTimeout(this.questionWatch?.timer);
    const watch={toolUseId:block.id,timer:setTimeout(()=>{
      if(this.questionWatch!==watch)return;this.questionWatch=null;
      if(this.done||this.stopping||this.question)return;
      this.questionTrace(`no permission request after ${QUESTION_FALLBACK_MS/1000} s; showing the question from the tool call`);
      this.question={id:block.id,requestId:null,toolUseId:block.id,input:block.input,questions:pageQuestions(block.input),fallback:true};
      this.emit('question',{id:block.id,questions:this.question.questions});this.waitForUser();
    },QUESTION_FALLBACK_MS)};
    watch.timer.unref?.();this.questionWatch=watch;
  }
  write(message){try{this.proc?.stdin?.write(`${JSON.stringify(message)}\n`);}catch{}}
  /** Answers go back as the tool's updatedInput ("question" -> "label, label" or the typed text); skip denies with a reason so the turn carries on. A note from the platform follows the last answer. */
  answerQuestion({id,answers={},skip=false,note=''}={}){
    const q=this.question;if(!q||(id&&q.id!==id))throw new Error('This question is no longer waiting for an answer');
    this.question=null;
    // Shown from the tool call and its request never came: the tool cannot take the answer, so this turn is interrupted and
    // the answer goes to Claude as the next message of the same run.
    if(!q.requestId){
      const given=q.questions.map((question,i)=>[question.question,[].concat(answers[question.id]??answers[String(i)]??[]).map(String).filter(Boolean).join(', ')]).filter(([,a])=>a);
      this.pendingAnswer=skip||!given.length?'The user skipped your questions (the question tool could not return the answer, so this comes as a message). Continue without the answers, using your best judgement.'
        :`The user answered your questions (the question tool could not return the answer, so it comes as this message): ${given.map(([question,a])=>`"${question}"="${a}"`).join('; ')}. Continue with these answers.`;
      if(note)this.pendingAnswer+=` ${note}`;
      this.questionTrace('answer cannot reach the tool; interrupting the turn to send it as the next message');
      this.write({type:'control_request',request_id:`interrupt-${Date.now()}`,request:{subtype:'interrupt'}});
      this.emit('question_resolved',{id:q.id});if(!this.done&&!this.stopping)this.emit('status',{status:'running'});return;
    }
    this.questionTrace(skip?'question skipped by the user':'answer sent back to the tool');
    if(skip)this.write({type:'control_response',response:{subtype:'success',request_id:q.requestId,response:{behavior:'deny',message:`The user skipped these questions. Continue without the answers, using your best judgement.${note?` ${note}`:''}`}}});
    else{const map={};q.questions.forEach((question,i)=>{const given=[].concat(answers[question.id]??answers[String(i)]??[]).map(String).filter(Boolean);if(given.length)map[q.input.questions[i].question]=given.join(', ');});
      const last=Object.keys(map).at(-1);if(note&&last!==undefined)map[last]+=`\n${note}`;
      this.write({type:'control_response',response:{subtype:'success',request_id:q.requestId,response:{behavior:'allow',updatedInput:{...q.input,answers:map}}}});}
    this.emit('question_resolved',{id:q.id});if(!this.done&&!this.stopping)this.emit('status',{status:'running'});
  }
  /** A stop answers a waiting question with a denial, so Claude is not left holding it. */
  dropQuestion(){clearTimeout(this.questionWatch?.timer);this.questionWatch=null;this.pendingAnswer=null;if(!this.question)return;const q=this.question;this.question=null;if(q.requestId)this.write({type:'control_response',response:{subtype:'success',request_id:q.requestId,response:{behavior:'deny',message:'Interrupted by the user.'}}});this.emit('question_resolved',{id:q.id,status:'expired'});}
  async stop() {
    if (this.done) return;
    this.stopping = true;
    this.dropQuestion();
    this.shutdown();
  }
  finish(status, error) {
    if (this.done) return;
    this.withdrawSupplements();
    this.flushText();
    // Claude sometimes sends the full body as an assistant message while result only returns "see the body above".
    // Only override the short result when a single body is significantly more complete, to avoid mistaking an ordinary progress message for the final answer.
    const current=this.runtime==='claude'?this.claudeMessages.get(this.messageId):null;
    const completed=this.finalText||(current?.complete?current.text:'');
    const useBest=status==='succeeded'&&this.bestAnswer?.length>500&&this.bestAnswer.length>(completed.length||0)*4;
    const answer=useBest?this.bestAnswer:completed||this.answer;
    const aggregate=!completed&&!useBest;
    if (answer && !this.emittedFinal) {
      this.emit('message', { text: answer, phase: 'final_answer',...(aggregate?{aggregate:true}:{}),...(this.runtime==='claude'&&!aggregate&&this.messageId?{messageId:useBest?this.bestAnswerId:this.messageId}:{}) });
      this.emittedFinal = true;
    }
    const waited=this.awaitingBackground;this.done = true; this.awaitingBackground = false;
    this.emit('status', { status, ...(error ? { error } : {}),...(waited?{awaitingBackground:null}:{}) });
  }
  /**
   * The reply is complete and only background tasks keep the turn open; the supervisor judged them abandoned. The turn ends
   * as succeeded with that reply, and this process (with whatever it still runs) is ended rather than kept warm.
   */
  endWithoutBackground() {
    if(this.done||!this.awaitingBackground||!this.backgroundTasks.size)return false;
    this.retired=true;if(!this.finalText)this.finalText=this.backgroundAnswer||'';
    this.finish('succeeded');this.shutdown();
    // Background shells may sit in the CLI's process group; end the group too once the CLI has had its chance to exit.
    const pid=this.proc?.pid;if(pid&&process.platform!=='win32')setTimeout(()=>{try{process.kill(-pid,'SIGTERM');}catch{}},4000).unref();
    return true;
  }
  shutdown() {
    if (!this.proc || this.proc.killed || this.proc.exitCode != null) return;
    try { this.proc.stdin.end(); } catch {}
    this.proc.kill('SIGTERM');
    // killed only means the signal was sent; whether to force termination must be decided by the real exit state.
    this.killTimer = setTimeout(() => { if (this.proc && this.proc.exitCode == null && this.proc.signalCode == null) this.proc.kill('SIGKILL'); }, 3000);
    this.killTimer.unref();
  }
}
