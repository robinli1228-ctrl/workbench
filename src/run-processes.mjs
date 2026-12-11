import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {tr} from './i18n.mjs';
import {maskSecrets} from './secret-mask.mjs';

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

/**
 * Command lines go into the alert and the supervisor's check: secrets are masked in the forms they usually take (NAME=value
 * or NAME: value for key/token/secret/password names, --password value style flags, passwords in URLs, -u user:password,
 * any Authorization: credential, Basic/Bearer, cookies, docker login -p), then by the history masking (known token shapes,
 * mysql -p, sshpass -p, long mixed-case keys), without touching a word like "password" that is only searched for. Only the
 * first kilobyte is looked at, so a huge command line cannot hold the Worker up.
 */
export function maskCommand(command){
  return maskSecrets(String(command||'').slice(0,1000)
    .replace(/(Authorization:\s*(?:(?:Bearer|Basic|Token|Bot|Digest|Negotiate)\s+)?)\S+/gi,'$1***')
    .replace(/((?:Bearer|Basic)\s+)(?!\*\*\*)\S+/gi,'$1***')
    .replace(/((?:^|[\s"'])(?:Set-)?Cookie:\s*)[^"'\n]+/gi,'$1***')
    .replace(/\b([\w.-]{0,64}(?:key|token|secret|passw(?:or)?d|pwd)[\w.-]{0,64}\s*[:=]\s*)(?!\*\*\*)("[^"]*"|'[^']*'|\S+)/gi,'$1***')
    .replace(/(\s--?[\w-]{0,64}(?:key|token|secret|passw(?:or)?d)[\w-]{0,64}\s+)(?!-)\S+/gi,'$1***')
    .replace(/(\/\/[^\s/:@]+:)[^\s/@]+@/g,'$1***@')
    .replace(/(\s-u\s+[^\s:]+:)\S+/g,'$1***')
    .replace(/(\b(?:docker|podman|nerdctl)\s+login\b[^\n]*?\s-p\s*)(?!\*\*\*)\S+/g,'$1***'))
    .slice(0,RUN_PROCESS_LIMITS.command);
}

async function listProcesses(){const {stdout}=await exec('ps',['-ww','-A','-o','pid=,ppid=,etime=,time=,stat=,command='],{timeout:5000,maxBuffer:16*1024*1024});return parsePs(stdout);}
// Linux counts CPU in clock ticks (usually 100 a second) in /proc; ps there rounds to whole seconds, too coarse for a sample.
async function linuxCpu(pid){try{const stat=await readFile(`/proc/${pid}/stat`,'utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');return (Number(fields[11])+Number(fields[12]))/100;}catch{return null;}}

/**
 * The turn's commands under `rootPid` (the CLI): only processes started after `startedAt` count, and not those started
 * before the turn's first tool call (`firstToolAt`; with none yet, those started within `helperWindowMs` of the CLI), so
 * helpers (MCP servers) and leftovers of earlier turns of a kept-alive CLI do not stand in for the command. Each top-level command of the turn (newest first) carries its whole subtree's activity in
 * the sample: CPU used by any of its processes, a process that appeared (its CPU counts whole) or one that ended. It is
 * named by what it runs below shell and sandbox wrappers (`commandName`).
 */
export async function runProcesses(rootPid,{startedAt=null,firstToolAt=null,helperWindowMs=10000,platform=process.platform,list=listProcesses,cpu=platform==='linux'?linuxCpu:null,sampleMs=RUN_PROCESS_LIMITS.sampleMs,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=()=>Date.now()}={}){
  if(platform==='win32')return {supported:false};
  const since=Date.parse(startedAt||'')||null,firstTool=Date.parse(firstToolAt||'')||null;
  const tree=rows=>{
    const children=new Map();for(const row of rows){if(!children.has(row.ppid))children.set(row.ppid,[]);children.get(row.ppid).push(row);}
    const out=[];const walk=(pid,top)=>{for(const child of children.get(pid)||[]){if(out.length>=200)return;out.push({...child,top:top??child.pid});walk(child.pid,top??child.pid);}};
    walk(rootPid,null);return out;
  };
  const first=await list();
  if(!first.some(row=>row.pid===rootPid))return {supported:true,running:false};
  const sample=async rows=>new Map(await Promise.all(rows.map(async row=>[row.pid,cpu?await cpu(row.pid):row.cpu])));
  const before=tree(first),beforeCpu=await sample(before);
  await sleep(sampleMs);
  const second=await list(),at=now(),after=tree(second),afterCpu=await sample(after),rootRow=second.find(row=>row.pid===rootPid);
  // A process belongs to the turn when it started after the turn did (a few seconds of slack for clocks and rounding) and
  // not before the model's first tool call (a second of slack: the CLI reports a call as it starts it): what a CLI started
  // for the turn launches first (MCP servers, other helpers) is not a command. Before any tool call is seen, what started within seconds of the CLI counts as such a helper.
  const cliStart=rootRow?.elapsed!=null?at-rootRow.elapsed*1000:null;
  const helper=start=>firstTool!==null?start<firstTool-1000:cliStart!==null&&start-cliStart<helperWindowMs;
  const ofTurn=row=>{const start=row.elapsed===null?null:at-row.elapsed*1000;return start===null||((since===null||start>=since-5000)&&!helper(start));};
  const turn=after.filter(ofTurn),beforeIds=new Set(before.map(row=>row.pid)),afterIds=new Set(after.map(row=>row.pid));
  const commands=[...new Set(turn.map(row=>row.top))].map(top=>{
    const head=after.find(row=>row.pid===top),members=after.filter(row=>row.top===top);
    if(!head||!ofTurn(head))return null;
    let cpuDeltaSec=0,changed=before.some(row=>row.top===top&&!afterIds.has(row.pid));
    for(const row of members){
      const was=beforeCpu.get(row.pid),is=afterCpu.get(row.pid);
      if(!beforeIds.has(row.pid)){changed=true;cpuDeltaSec+=is??0;}else if(was!=null&&is!=null)cpuDeltaSec+=Math.max(0,is-was);
    }
    return {pid:head.pid,elapsedSec:head.elapsed,stat:head.stat,command:maskCommand(commandName(head,after)),processes:members.length,cpuDeltaSec,changed};
  }).filter(Boolean).sort((a,b)=>(a.elapsedSec??Infinity)-(b.elapsedSec??Infinity)).slice(0,RUN_PROCESS_LIMITS.processes);
  return {supported:true,running:true,commands,sampleMs};
}

// CLIs run a command through a shell (Claude: bash -c "source <snapshot> && eval '<command>'"; Codex: bash -lc <command>;
// Agy: bash -c -- <command>; Grok: bash -c <script reading the command from a descriptor>), often inside a sandbox or a
// plain wrapper (sandbox-exec, bwrap, codex-linux-sandbox, env...).
const SHELL_C=/^(?:\S*\/)?(?:ba|z|da|k|fi)?sh\s+(?:-[\w-]+\s+){0,4}?-[a-z]*c\s+(?:--\s+)?/;
const PASS=/^(?:\S*\/)?(?:sandbox-exec|bwrap|codex-linux-sandbox|env|nohup|timeout|nice|ionice|stdbuf|setsid)\b/;
// One shell word from `at` (quotes removed), as Claude quotes the command it evals: 'it'"'"'s' is it's.
function shellWord(text,at){
  let out='',i=at;
  while(i<text.length&&!/\s/.test(text[i])){
    const c=text[i];
    if(c==="'"){const end=text.indexOf("'",i+1);if(end<0)return out+text.slice(i+1);out+=text.slice(i+1,end);i=end+1;}
    else if(c==='"'){i++;while(i<text.length&&text[i]!=='"'){if(text[i]==='\\'&&'"\\$`'.includes(text[i+1]??''))i++;out+=text[i++];}i++;}
    else if(c==='\\'){out+=text[i+1]??'';i+=2;}
    else out+=text[i++];
  }
  return out;
}
/**
 * The command a shell wrapper runs, as the model wrote it (variables not filled in): the single-quoted text Claude evals,
 * else the -c text; '' when the wrapper evals a variable holding the command (Grok reads it from a descriptor into one), so
 * its child names it.
 */
function shellScript(command){
  const shell=command.match(SHELL_C);if(!shell)return '';
  const script=command.slice(shell[0].length),literal=script.match(/(?:^|[\s;&|(])eval\s+(?:--\s+)?(?=')/);
  const word=literal?shellWord(script,literal.index+literal[0].length).trim():'';if(word)return word;
  return /(?:^|[\s;&|(])eval\s+(?:--\s+)?"\$\{?\w+(?::-)?\}?"/.test(script)?'':script.trim();
}
/**
 * What a top-level command runs: through sandboxes and plain wrappers to the shell, then the command the model wrote there
 * (the whole of it, not one of its processes, and without secrets filled in from variables); below a shell that does not
 * show it, its oldest child (not a short-lived one); a process that is no wrapper is named by its own command line.
 */
export function commandName(head,rows){
  let node=head;
  for(let depth=0;depth<6;depth++){
    if(SHELL_C.test(node.command)){const script=shellScript(node.command);if(script)return script;}
    else if(!PASS.test(node.command))return node.command;
    else{const inner=node.command.match(/\s--\s+((?:\S*\/)?(?:ba|z|da|k|fi)?sh\s.*)$/),script=inner?shellScript(inner[1]):'';if(script)return script;}
    const child=rows.filter(row=>row.ppid===node.pid).sort((a,b)=>(b.elapsed??0)-(a.elapsed??0))[0];
    if(!child)break;node=child;
  }
  return node.command;
}

/**
 * One line for the silence alert from a snapshot, or null when there is nothing better than the plain alert: the turn's
 * newest command, whether it (any of its processes) worked during the sample, idled or is stopped.
 */
export function silentRunDetail(snapshot){
  if(!snapshot?.supported)return null;
  if(!snapshot.running)return tr('runMonitor.processGone');
  const command=(snapshot.commands||[])[0];
  if(!command)return tr('runMonitor.noCommand');
  const minutes=Math.max(1,Math.round((command.elapsedSec||0)/60)),text=command.command.length>120?`${command.command.slice(0,117)}…`:command.command;
  if(/^T/.test(command.stat||''))return tr('runMonitor.commandStopped',{command:text,minutes});
  return tr(command.cpuDeltaSec>=0.05||command.changed?'runMonitor.commandBusy':'runMonitor.commandIdle',{command:text,minutes});
}
