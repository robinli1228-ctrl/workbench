import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {tr} from './i18n.mjs';

const exec=promisify(execFile);

/**
 * A quiet turn's processes, looked at once when the run monitor raises its ten-minute silence alert (and again after ten
 * more quiet minutes): which commands run under the CLI process, how long they have run and whether they used any CPU in
 * a short sample. The alert then says whether the command is still working, idle (waiting for input or a network answer)
 * or stopped, instead of only that nothing was heard. Nothing is stopped or changed; Windows reports unsupported.
 */
export const RUN_PROCESS_LIMITS=Object.freeze({processes:20,command:200,sampleMs:2000});

/** Seconds from ps time fields: [[dd-]hh:]mm:ss, with fractions on BSD/macOS. */
export function psSeconds(value){
  const text=String(value||'').trim();if(!text)return null;
  const dash=text.indexOf('-'),days=dash>=0?Number(text.slice(0,dash)):0,parts=(dash>=0?text.slice(dash+1):text).split(':').map(Number);
  if(!Number.isFinite(days)||!parts.length||parts.some(n=>!Number.isFinite(n)))return null;
  return days*86400+parts.reduce((total,part)=>total*60+part,0);
}

/** `ps -A -o pid=,ppid=,etime=,time=,stat=,command=` lines: the first five fields, then the whole command line. */
export function parsePs(output){
  const rows=[];
  for(const line of String(output||'').split('\n')){
    const m=line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/);if(!m)continue;
    rows.push({pid:Number(m[1]),ppid:Number(m[2]),elapsed:psSeconds(m[3]),cpu:psSeconds(m[4]),stat:m[5],command:m[6]});
  }
  return rows;
}

/** Command lines are shown to the owner: obvious secret arguments are masked and the line is bounded. */
export function maskCommand(command){
  return String(command||'').replace(/((?:api[-_]?key|access[-_]?token|token|secret|password|passwd)(?:=|:|\s+))\S+/gi,'$1***').replace(/(Bearer\s+)\S+/gi,'$1***').slice(0,RUN_PROCESS_LIMITS.command);
}

async function listProcesses(){const {stdout}=await exec('ps',['-A','-o','pid=,ppid=,etime=,time=,stat=,command='],{timeout:5000,maxBuffer:8*1024*1024});return parsePs(stdout);}
// Linux counts CPU in clock ticks (usually 100 a second) in /proc; ps there rounds to whole seconds, too coarse for a sample.
async function linuxCpu(pid){try{const stat=await readFile(`/proc/${pid}/stat`,'utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');return (Number(fields[11])+Number(fields[12]))/100;}catch{return null;}}

/** The processes under `rootPid` (not the CLI itself), newest command first among the leaves, with a CPU sample each. */
export async function runProcesses(rootPid,{platform=process.platform,list=listProcesses,cpu=platform==='linux'?linuxCpu:null,sampleMs=RUN_PROCESS_LIMITS.sampleMs,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  if(platform==='win32')return {supported:false};
  const tree=rows=>{
    const children=new Map();for(const row of rows){if(!children.has(row.ppid))children.set(row.ppid,[]);children.get(row.ppid).push(row);}
    const out=[];const walk=pid=>{for(const child of children.get(pid)||[]){if(out.length>=50)return;out.push({...child,leaf:!(children.get(child.pid)||[]).length});walk(child.pid);}};
    walk(rootPid);return out;
  };
  const first=await list();
  if(!first.some(row=>row.pid===rootPid))return {supported:true,running:false};
  const sample=async rows=>new Map(await Promise.all(rows.map(async row=>[row.pid,cpu?await cpu(row.pid):row.cpu])));
  const before=await sample(tree(first));
  await sleep(sampleMs);
  const second=await list(),now=tree(second),after=await sample(now);
  const processes=now.map(row=>({pid:row.pid,ppid:row.ppid,elapsedSec:row.elapsed,stat:row.stat,leaf:row.leaf,command:maskCommand(row.command),
    cpuDeltaSec:before.get(row.pid)!=null&&after.get(row.pid)!=null?Math.max(0,after.get(row.pid)-before.get(row.pid)):null}))
    .sort((a,b)=>Number(b.leaf)-Number(a.leaf)||(a.elapsedSec??Infinity)-(b.elapsedSec??Infinity)).slice(0,RUN_PROCESS_LIMITS.processes);
  return {supported:true,running:true,processes,sampleMs};
}

/**
 * One line for the silence alert from a snapshot, or null when there is nothing better than the plain alert. The newest
 * leaf is the command most likely holding the turn (helpers such as MCP servers started with the CLI are older).
 */
export function silentRunDetail(snapshot){
  if(!snapshot?.supported)return null;
  if(!snapshot.running)return tr('runMonitor.processGone');
  const processes=snapshot.processes||[];
  if(!processes.length)return tr('runMonitor.noCommand');
  const newest=processes.find(p=>p.leaf)||processes[0],minutes=Math.max(1,Math.round((newest.elapsedSec||0)/60));
  const command=newest.command.length>120?`${newest.command.slice(0,117)}…`:newest.command;
  if(/^T/.test(newest.stat||''))return tr('runMonitor.commandStopped',{command,minutes});
  return tr(processes.some(p=>(p.cpuDeltaSec??0)>=0.05)?'runMonitor.commandBusy':'runMonitor.commandIdle',{command,minutes});
}
