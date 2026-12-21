import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tr } from './i18n.mjs';
import { conversationIdOf } from './group-conversations.mjs';

const SYSTEM_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const exec=promisify(execFile);
const DATE=/^\d{4}-\d{2}-\d{2}$/;
const fields=['inputTokens','outputTokens','cacheCreationTokens','cacheReadTokens','totalTokens','costUSD'];
const number=value=>Number.isFinite(Number(value))&&Number(value)>=0?Number(value):0;
const validDate=value=>DATE.test(value||'')&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
const dateKey=(value,timezone)=>new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:timezone}).format(value);

/** The Worker only runs the ccusage installed with the app or found on PATH; it never downloads the program over the network on demand. */
export async function collectCcusageReport({base,since=null,until=null,timezone=SYSTEM_TIME_ZONE,execute=exec,exists=async file=>{try{await access(file);return true;}catch{return false;}},now=()=>new Date()}){
  if(since&&!validDate(since)||until&&!validDate(until))throw new Error(tr('tokenUsage.invalidCcusageDate'));
  try{new Intl.DateTimeFormat('en',{timeZone:timezone});}catch{throw new Error(tr('tokenUsage.invalidCcusageTimeZone'));}
  const bundled=join(base,'node_modules','.bin','ccusage'),command=await exists(bundled)?bundled:(process.env.CCUSAGE_BIN||'ccusage');
  const args=['daily','--offline','--json','--timezone',timezone];
  if(since)args.push('--since',since.replaceAll('-',''));if(until)args.push('--until',until.replaceAll('-',''));
  try{
    const {stdout}=await execute(command,args,{timeout:120000,maxBuffer:20*1024*1024,env:{...process.env,NO_COLOR:'1'}});
    const today=dateKey(now(),timezone);
    return {available:true,throughDate:until&&until<today?until:today,report:JSON.parse(stdout)};
  }catch(error){
    if(error.code==='ENOENT')return {available:false,error:tr('tokenUsage.ccusageNotInstalledOnDevice')};
    if(error instanceof SyntaxError)throw new Error(tr('tokenUsage.unableParseJsonReturnedBy'));
    if(error.killed)throw new Error(tr('tokenUsage.ccusageTimedOut120Seconds'));
    if(error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw new Error(tr('tokenUsage.ccusageOutputTooLargeExceeds'));
    if(typeof error.code==='number')throw new Error(tr('tokenUsage.ccusageFailedExitCode', { code: error.code }));
    throw new Error(tr('tokenUsage.ccusageFailedStart', { p1: error.code||error.signal||tr('tokenUsage.unknownReason') }));
  }
}

function total(rows){
  return rows.reduce((sum,row)=>{for(const key of fields)sum[key]+=number(row[key]);return sum;},Object.fromEntries(fields.map(key=>[key,0])));
}

/** Old and new ccusage JSON fields are normalized here, so Home only stores stable daily records. */
export function normalizeCcusageDaily(report,nodeId,collectedAt=new Date().toISOString()){
  const result=new Map();
  for(const row of report?.daily||report?.data||[]){
    const date=row.period||row.date;if(!DATE.test(date||''))continue;
    const current=result.get(date)||{id:`${nodeId}:${date}`,nodeId,date,inputTokens:0,outputTokens:0,cacheCreationTokens:0,cacheReadTokens:0,totalTokens:0,costUSD:0,agents:[],models:[],modelBreakdowns:[],collectedAt};
    for(const key of ['inputTokens','outputTokens','cacheCreationTokens','cacheReadTokens'])current[key]+=number(row[key]);
    current.totalTokens+=number(row.totalTokens)||number(row.inputTokens)+number(row.outputTokens)+number(row.cacheCreationTokens)+number(row.cacheReadTokens);
    current.costUSD+=number(row.totalCost??row.costUSD);
    current.agents=[...new Set([...current.agents,...(row.metadata?.agents||[]),...(row.agent&&row.agent!=='all'?[row.agent]:[])])].sort();
    const names=row.modelsUsed||row.models||[];
    current.models=[...new Set([...current.models,...(Array.isArray(names)?names:[])])].sort();
    // Preserve actual per-model amounts; model names alone cannot determine their share of a daily total.
    const breakdowns=Array.isArray(row.modelBreakdowns)?row.modelBreakdowns:Object.entries(row.breakdown||{}).map(([modelName,values])=>({...values,modelName}));
    for(const item of breakdowns){
      const modelName=typeof item.modelName==='string'?item.modelName.trim():'';if(!modelName)continue;
      let model=current.modelBreakdowns.find(value=>value.modelName===modelName);
      if(!model){model={modelName,...Object.fromEntries(fields.map(key=>[key,0]))};current.modelBreakdowns.push(model);}
      for(const key of ['inputTokens','outputTokens','cacheCreationTokens','cacheReadTokens'])model[key]+=number(item[key]);
      model.totalTokens+=number(item.totalTokens)||number(item.inputTokens)+number(item.outputTokens)+number(item.cacheCreationTokens)+number(item.cacheReadTokens);
      model.costUSD+=number(item.totalCost??item.costUSD??item.cost);
    }
    current.modelBreakdowns.sort((a,b)=>a.modelName.localeCompare(b.modelName));
    result.set(date,current);
  }
  return [...result.values()].sort((a,b)=>a.date.localeCompare(b.date));
}

function dates(from,to){
  if(!validDate(from)||!validDate(to)||from>to)throw new Error(tr('tokenUsage.invalidStatisticsDateRange'));
  const out=[],cursor=new Date(`${from}T00:00:00Z`),end=new Date(`${to}T00:00:00Z`);
  while(cursor<=end){if(out.length>=366)throw new Error(tr('tokenUsage.atMost366DaysCan'));out.push(cursor.toISOString().slice(0,10));cursor.setUTCDate(cursor.getUTCDate()+1);}
  return out;
}

const PARTS=['inputTokens','outputTokens','cacheCreationTokens','cacheReadTokens'];
/** One usage sample in common terms. Claude's input excludes its cache; Codex's input includes the cached part. */
function usageParts(usage){
  if(!usage||typeof usage!=='object')return null;
  if(['input_tokens','output_tokens','cache_read_input_tokens'].some(key=>key in usage))
    return {inputTokens:number(usage.input_tokens),outputTokens:number(usage.output_tokens),cacheCreationTokens:number(usage.cache_creation_input_tokens),cacheReadTokens:number(usage.cache_read_input_tokens)};
  if(['inputTokens','outputTokens'].some(key=>key in usage)){const cached=number(usage.cachedInputTokens);return {inputTokens:Math.max(0,number(usage.inputTokens)-cached),outputTokens:number(usage.outputTokens),cacheCreationTokens:0,cacheReadTokens:cached};}
  return null;
}
const runtimeOf=run=>run.roleSnapshot?.runtime||run.nativeSession?.runtime||run.runtime||'';

/**
 * What each role turn used, from the usage its CLI reported (`run.usage`, the last sample). Claude reports the turn itself;
 * Codex reports its thread's running total, so a turn is the rise since the thread's previous turn, or the whole total
 * when the count started over (a lower number in any part).
 */
export function runTokenUsage(runs){
  const out=new Map(),threads=new Map();
  for(const run of runs){
    const parts=usageParts(run.usage);if(!parts)continue;
    const thread=runtimeOf(run)==='codex'?run.nativeSessionId||run.threadId:null;
    if(!thread){out.set(run.id,parts);continue;}
    const key=`${run.nodeId}:${thread}`;if(!threads.has(key))threads.set(key,[]);threads.get(key).push({run,parts});
  }
  for(const list of threads.values()){
    list.sort((a,b)=>String(a.run.createdAt).localeCompare(String(b.run.createdAt)));
    let previous=null;
    for(const {run,parts} of list){
      const restarted=!previous||PARTS.some(key=>parts[key]<previous[key]);
      out.set(run.id,restarted?parts:Object.fromEntries(PARTS.map(key=>[key,parts[key]-previous[key]])));
      previous=parts;
    }
  }
  for(const parts of out.values())parts.totalTokens=PARTS.reduce((sum,key)=>sum+parts[key],0);
  return out;
}

const RUN_FIELDS=[['roleId','roleId'],['projectId','projectId'],['conversationId','conversationId'],['nodeId','nodeId'],['usage','usage'],['nativeSessionId','nativeSessionId'],
  ['threadId','threadId'],['createdAt','createdAt'],['finishedAt','finishedAt'],['updatedAt','updatedAt'],['roleSnapshot.runtime','runtime'],['nativeSession.runtime','nativeRuntime'],['roleSnapshot.name','roleName']];
/** Role runs with only the fields the ranking needs, read in SQL: a run's frozen context and instructions are never decoded. */
function roleRuns(db){
  const columns=RUN_FIELDS.map(([path],i)=>`json_extract(data,'$.${path}') AS f${i}`).join(',');
  return db.db.prepare(`SELECT id,${columns} FROM records WHERE kind='runs' AND json_extract(data,'$.roleId') IS NOT NULL ORDER BY rowid`).all().map(row=>{
    const run={id:row.id};RUN_FIELDS.forEach(([,name],i)=>{run[name]=row[`f${i}`];});
    if(typeof run.usage==='string')try{run.usage=JSON.parse(run.usage);}catch{run.usage=null;}
    run.runtime=run.runtime||run.nativeRuntime||'';return run;
  });
}

/** Group-chat role turns in the range (by the day they ended), per role and per chat, largest first. */
export function usageByRoleAndChat(db,{from,to,nodeIds,timezone=SYSTEM_TIME_ZONE}){
  const wanted=new Set(nodeIds),runs=roleRuns(db).filter(run=>wanted.has(run.nodeId));
  const usage=runTokenUsage(runs),roles=new Map(),chats=new Map(),records=new Map();
  // Each project, role and chat is read once; the day is formatted only for runs that can fall in the range.
  const record=(kind,id)=>{const key=`${kind}:${id}`;if(!records.has(key))records.set(key,db.get(kind,id));return records.get(key);};
  const day=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:timezone});
  const earliest=Date.parse(`${from}T00:00:00Z`)-86400000,latest=Date.parse(`${to}T00:00:00Z`)+2*86400000;
  const add=(map,key,base,parts)=>{const item=map.get(key)||{...base,runs:0,...Object.fromEntries([...PARTS,'totalTokens'].map(part=>[part,0]))};item.runs++;for(const part of [...PARTS,'totalTokens'])item[part]+=parts[part];map.set(key,item);};
  let measured=0,unmeasured=0;
  for(const run of runs){
    const at=Date.parse(run.finishedAt||run.updatedAt||run.createdAt);if(!Number.isFinite(at)||at<earliest||at>latest)continue;
    const date=day.format(at);if(date<from||date>to)continue;
    const parts=usage.get(run.id);if(!parts){unmeasured++;continue;}measured++;
    const project=record('projects',run.projectId),role=record('roles',run.roleId),conversationId=conversationIdOf(run);
    // The role's current Agent names it: one that switched CLI within the range is shown once, as it is now.
    add(roles,run.roleId,{roleId:run.roleId,name:role?.name||run.roleName||run.roleId,projectId:run.projectId,projectName:project?.name||'',runtime:role?.runtime||run.runtime},parts);
    const title=conversationId===run.projectId?project?.defaultChatTitle||project?.name||'':record('groupConversations',conversationId)?.title||'';
    add(chats,conversationId,{conversationId,projectId:run.projectId,projectName:project?.name||'',title},parts);
  }
  const ranked=map=>[...map.values()].sort((a,b)=>b.totalTokens-a.totalTokens);
  return {byRole:ranked(roles),byChat:ranked(chats),runsMeasured:measured,runsUnmeasured:unmeasured};
}

/** After collection from an online device, the snapshot for that day is overwritten per device and date; after a disconnect and reconnect, collection resumes from the last scanned day (inclusive). */
export class TokenUsage{
  constructor(db,query,online,change=()=>{},clock=()=>new Date(),timezone=process.env.TOKEN_USAGE_TIMEZONE||SYSTEM_TIME_ZONE){Object.assign(this,{db,query,online,change,clock,timezone});this.running=new Map();}
  async collect(nodeId,{from=null,to=null}={}){
    if(this.running.has(nodeId))return this.running.get(nodeId);
    const job=this.#collect(nodeId,{from,to}).finally(()=>this.running.delete(nodeId));this.running.set(nodeId,job);return job;
  }
  async #collect(nodeId,{from,to}){
    const worker=this.db.get('workers',nodeId);if(!worker)throw new Error(tr('tokenUsage.deviceNotFound'));
    const state=this.db.get('tokenUsageStates',nodeId)||{id:nodeId,nodeId};
    const until=to||dateKey(this.clock(),this.timezone),since=from||state.lastCollectedDate||null,attemptedAt=this.clock().toISOString();
    if(!this.online(nodeId)){const next=this.db.put('tokenUsageStates',{...state,lastAttemptAt:attemptedAt,status:'offline',error:tr('tokenUsage.deviceOfflineUsageWillBe')});this.change();return next;}
    try{
      const result=await this.query({nodeId},'token_usage',{since,until,timezone:this.timezone},120000);
      if(result?.available!==true)throw new Error(result?.error||tr('tokenUsage.deviceDoesNotProvideCcusage'));
      const rows=normalizeCcusageDaily(result.report,nodeId,attemptedAt);
      const lastCollectedDate=[state.lastCollectedDate,result.throughDate||until].filter(Boolean).sort().at(-1);
      this.db.transaction(()=>{for(const row of rows)this.db.put('tokenUsageDaily',row);this.db.put('tokenUsageStates',{...state,lastAttemptAt:attemptedAt,lastCollectedDate,status:'ready',error:null,version:result.version||null});});
      this.change();return {status:'ready',rows:rows.length};
    }catch(error){const next=this.db.put('tokenUsageStates',{...state,lastAttemptAt:attemptedAt,status:'blocked',error:error.message});this.change();throw error;}
  }
  report({from,to,nodeIds}){
    const range=dates(from,to),wanted=[...new Set(nodeIds||[])];
    if(!wanted.length)throw new Error(tr('tokenUsage.selectUsageDevices'));
    const rows=this.db.list('tokenUsageDaily');
    const devices=wanted.map(id=>{
      const worker=this.db.get('workers',id);if(!worker)throw new Error(tr('tokenUsage.statisticsDeviceNotFound'));
      const daily=range.map(date=>rows.find(row=>row.nodeId===id&&row.date===date)||{id:`${id}:${date}`,nodeId:id,date,inputTokens:0,outputTokens:0,cacheCreationTokens:0,cacheReadTokens:0,totalTokens:0,costUSD:0,agents:[],models:[]});
      return {id,name:worker.name,nodeKind:worker.nodeKind,online:this.online(id),state:this.db.get('tokenUsageStates',id)||null,total:total(daily),daily};
    });
    return {from,to,devices,total:total(devices.map(device=>device.total)),...usageByRoleAndChat(this.db,{from,to,nodeIds:wanted,timezone:this.timezone}),generatedAt:this.clock().toISOString()};
  }
}

/** If collection fails right after a Worker connects, it is retried only once; scheduled collection remains Home's own responsibility. */
export function createTokenUsageBackgroundCollector({collect,online,getState,schedule=setTimeout,cancel=clearTimeout,delay=30000}){
  const pending=new Map();
  async function run(nodeId,retry=false){
    try{
      await collect(nodeId);
      if(pending.has(nodeId)){cancel(pending.get(nodeId));pending.delete(nodeId);}
    }catch{
      if(retry||!online(nodeId)||pending.has(nodeId))return;
      const timer=schedule(()=>{
        pending.delete(nodeId);
        if(online(nodeId)&&getState(nodeId)?.status==='blocked')return run(nodeId,true);
      },delay);
      timer?.unref?.();pending.set(nodeId,timer);
    }
  }
  return {run,stop(){for(const timer of pending.values())cancel(timer);pending.clear();}};
}
