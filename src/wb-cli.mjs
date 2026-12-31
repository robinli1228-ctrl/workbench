import { fileURLToPath } from 'node:url';
import { resolve, join, basename, dirname, sep } from 'node:path';
import { readFile, stat, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { DEVICE_COPY_BYTES, DEVICE_TEXT_BYTES } from './device-access.mjs';
import { loadTurnContext } from './turn-context.mjs';
import { agentRequest } from './agent-bridge.mjs';
import { setupCatalog, setupSet, platformHistory, relayWords } from './setup-tools.mjs';
import { conversationTask, helpText, historySearchInput, memorySearchInput, chatPost, noteArgs, callRole, waitForRole, requestDelivery, parseDeliveryArgs } from './wb-tools.mjs';
import { tr } from './i18n.mjs';
import { traditionalInput, traditionalRecord } from './input-language.mjs';

/** A history page as the CLI reads it: like other records, except a page that begins inside a code block keeps that code. */
const historyPage=result=>{const converted=traditionalRecord(result);if(result?.codeFence&&typeof result.content==='string')converted.content=traditionalInput(`${result.codeFence}\n${result.content}`).slice(result.codeFence.length+1);return converted;};

function out(data) {
  process.stdout.write(`${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}\n`);
}

/** Session queries accept only explicit pagination parameters and never swallow unknown parameters into the current project request. */
function sessionOptions(args) {
  const values={};
  const names={'--offset':'offset','--limit':'limit','--version':'version','--cursor':'cursor'};
  for(let i=0;i<args.length;i+=2) {
    const key=names[args[i]],value=args[i+1];
    if(!key || value===undefined || values[key]!==undefined)throw new Error(tr('wbCli.invalidSessionQueryParameters'));
    values[key]=['offset','limit'].includes(key)?Number(value):value;
  }
  return values;
}

/** wb call for the assistant: words for a numbered item, a chat, a session or the user's WeChat, a stop there, or a message taken back. */
export function assistantCallInput(args) {
  const values={},flags={'--own':'own','--now':'now','--stop':'stop','--wechat':'wechat'},fields={'--item':'item','--project':'project','--chat':'chat','--role':'role','--session':'session','--text':'text','--file':'file','--withdraw':'withdraw'};
  const usage=()=>new Error(tr('assistantReports.relayUsage'));
  for(let i=0;i<args.length;i++){
    if(flags[args[i]]){values[flags[args[i]]]=true;continue;}
    const key=fields[args[i]];
    if(!key||args[i+1]===undefined||values[key]!==undefined)throw usage();
    values[key]=args[++i];
  }
  const targets=['item','project','session','withdraw','wechat'].filter(key=>values[key]!==undefined),words=(values.text!==undefined)+(values.file!==undefined);
  if(targets.length!==1||values.project===undefined&&(values.chat!==undefined||values.role!==undefined)||words!==(values.stop||values.withdraw?0:1)||(values.stop||values.withdraw)&&(values.own||values.now)||values.item!==undefined&&values.now||values.stop&&values.withdraw||values.wechat&&(values.stop||values.own||values.now))throw usage();
  return values;
}
/** wb setup set '<JSON>' (or --file PATH). */
export async function setupChange(args) {
  const text=args[0]==='--file'&&args.length===2?await readFile(args[1],'utf8'):args.length===1?args[0]:'';
  try{const value=JSON.parse(text);if(value&&typeof value==='object'&&!Array.isArray(value))return value;}catch{ /* The usage below says how it is written. */ }
  throw new Error(tr('assistantActions.setUsage'));
}
/** wb history for the assistant: --tasks, --sessions, read ID, or a search over every project (one with --project). */
export function assistantHistoryInput(args) {
  const usage='assistant.historyUsage',rest=[...args];
  const option=key=>{const at=rest.indexOf(key),end=rest.indexOf('--');if(at<0||end>=0&&at>end)return undefined;const value=rest.splice(at,2)[1];if(!value)throw new Error(tr(usage));return value;};
  const flag=key=>{const at=rest.indexOf(key),end=rest.indexOf('--');if(at<0||end>=0&&at>end)return false;rest.splice(at,1);return true;};
  const given=value=>Object.fromEntries(Object.entries(value).filter(([,item])=>item!==undefined));
  if(rest[0]==='read'){
    const cursor=option('--cursor'),at=option('--at');
    // --project is not needed to read an ID, but a model used to it may still name one.
    option('--project');option('--chat');
    if(!rest[1]||rest.length>4||at!==undefined&&(!/^\d+$/.test(at)||rest.length>2)||cursor!==undefined&&rest.length>2||rest[2]!==undefined&&!/^\d+$/.test(rest[2]))throw new Error(tr(usage));
    return given({action:'read',id:rest[1],cursor,at:at===undefined?undefined:Number(at),offset:rest[2]===undefined?undefined:Number(rest[2]),version:rest[3]});
  }
  if(flag('--sessions')){
    const device=option('--device'),cli=option('--cli'),limit=option('--limit');if(rest[0]==='--')rest.shift();
    if(limit!==undefined&&!/^\d+$/.test(limit)||rest.some(word=>word.startsWith('--')))throw new Error(tr(usage));
    return given({action:'sessions',query:rest.join(' '),device,cli,limit:limit===undefined?undefined:Number(limit)});
  }
  const project=option('--project'),chat=option('--chat');
  if(flag('--tasks')){const status=option('--status');if(rest.length)throw new Error(tr(usage));return given({action:'tasks',project,chat,status});}
  return given({action:'search',project,chat,...historySearchInput(rest[0]==='search'?rest.slice(1):rest)});
}

const COMMANDS=['task','sync','discuss','capabilities','session','setup','history','memory','device','timer','run','note','wait','deliver','call','plugin'];

export async function main(argv = process.argv.slice(2)) {
  const turnId=argv[0]==='--turn'?argv[1]:undefined;
  if(argv[0]==='--turn')argv=argv.slice(2);
  const [cmd, sub, ...rest] = argv;
  // wb device ls|read|write|run '{JSON}'. write takes "content" (text), or "file": a local file of any kind, at most 10 MB, read
  // here and sent as bytes; read takes "to", a local path the whole file (any kind, at most 10 MB) is saved to.
  let saveTo=null;
  const deviceInput=async usage=>{
    if(!['ls','read','write','run'].includes(sub)||rest.length>1||sub!=='ls'&&rest.length!==1)throw new Error(tr(usage));
    let input={};if(rest.length)try{input=JSON.parse(rest[0]);}catch{throw new Error(tr(usage));}
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error(tr(usage));
    if(sub==='write'&&input.file!==undefined){
      if(typeof input.file!=='string'||!input.file||input.content!==undefined)throw new Error(tr(usage));
      const {file,...rest}=input,path=resolve(file);
      if((await stat(path)).size>DEVICE_COPY_BYTES)throw new Error(tr('wbCli.deviceCopyTooLarge'));
      // A UTF-8 text file of at most 1 MB goes as text, as before (older Workers and Homes take it); anything else as bytes.
      const bytes=await readFile(path);let text=null;
      if(bytes.length<=DEVICE_TEXT_BYTES&&!bytes.includes(0))try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{}
      input=text!==null&&Buffer.from(text,'utf8').equals(bytes)?{...rest,content:text}:{...rest,data:bytes.toString('base64')};
    }
    if(sub==='read'&&input.to!==undefined){
      if(typeof input.to!=='string'||!input.to)throw new Error(tr(usage));
      const {to,...rest}=input;saveTo=to;input={...rest,download:true};
    }
    return {...input,action:sub};
  };
  const devicePath=base=>`/api/agent/${base}device-${sub==='write'||sub==='run'?sub:'read'}`;
  // A copied file lands whole (a temporary file renamed into place); "to" naming a folder keeps the file's own name.
  const saveCopy=async result=>{
    let path=resolve(saveTo);
    if(saveTo.endsWith('/')||saveTo.endsWith(sep)||(await stat(path).catch(()=>null))?.isDirectory())path=join(path,basename(result.path.replace(/\\/g,'/')));
    await mkdir(dirname(path),{recursive:true});
    const temporary=`${path}.wb-copy-${process.pid}.tmp`;
    try{await writeFile(temporary,Buffer.from(result.data,'base64'));await rename(temporary,path);}catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}
    const {data,...rest}=result;return {...rest,savedTo:path};
  };
  // ls answers as one line per entry (or device) instead of indented JSON: about a third of the text for the model to read.
  // run answers with the command's output as it is and a last line with how it ended; a failed command fails wb too.
  const deviceText=result=>{
    if(!result||typeof result!=='object')return result;
    if(sub==='run'&&typeof result.output==='string'){
      if(result.exitCode!==0||result.timedOut)process.exitCode=1;
      const end=result.timedOut?tr('wbCli.deviceRunTimedOut',{seconds:result.timeout}):result.signal?`signal=${result.signal}`:`exit=${result.exitCode}`;
      return `${result.output}${result.output&&!result.output.endsWith('\n')?'\n':''}[${result.device} ${result.cwd}: ${end}, ${(result.durationMs/1000).toFixed(1)}s${result.outputCut?`, ${tr('wbCli.deviceRunOutputCut',{bytes:result.outputBytes})}`:''}]`;
    }
    if(sub!=='ls')return result;
    if(Array.isArray(result.devices))return result.devices.map(d=>[d.device,d.online?'online':'offline',`read=${d.read}`,`write=${d.write}`,`run=${d.run?'yes':'no'}`,...(d.id!==d.device?[`id=${d.id}`]:[])].join('\t')).join('\n');
    if(!Array.isArray(result.items))return result;
    const entry=item=>item.kind==='folder'?`${item.name}/`:item.kind==='link'?`${item.name}@`:[item.name,item.size??'',(item.modifiedAt||'').slice(0,16).replace('T',' ')].join('\t');
    return [`${result.device}:${result.path??''} (read=${result.level}, ${result.items.length})`,...result.items.map(entry),
      ...(result.partial?[tr('wbCli.deviceListPartial')]:[]),...(result.skipped?.length?[tr('wbCli.deviceListSkipped',{names:result.skipped.join(', ')})]:[])].join('\n');
  };
  const deviceAnswer=async result=>out(deviceText(saveTo?await saveCopy(result):result));
  const tail = [sub, ...rest].filter(v => v !== undefined);
  try {
    // A sessions-page CLI has no Run and no collaboration tools: only platform memory search, relayed by its Worker.
    if(process.env.WB_NATIVE==='1'){
      if(cmd==='memory'&&sub==='search'&&!tail.some(value=>['--help','-h'].includes(value)))return out(await agentRequest('/api/agent/native-memory/search',memorySearchInput(rest)));
      if(cmd==='device'){const input=await deviceInput('wbCli.nativeDeviceUsage');return deviceAnswer(await agentRequest(devicePath('native-'),input));}
      // The group chats this session may read: wb history [--project NAME] [WORDS], wb history read ID --project NAME.
      if(cmd==='history'){
        if(tail.some(value=>['--help','-h'].includes(value)))return out(tr('wbCli.nativeHistoryUsage'));
        const args=[...tail],option=key=>{const at=args.indexOf(key);if(at<0)return undefined;const value=args.splice(at,2)[1];if(!value)throw new Error(tr('wbCli.nativeHistoryUsage'));return value;};
        const project=option('--project'),chat=option('--chat');
        if(args.includes('--tasks')){args.splice(args.indexOf('--tasks'),1);const status=option('--status');if(args.length)throw new Error(tr('wbCli.nativeHistoryUsage'));
          return out(traditionalRecord(await agentRequest('/api/agent/native-history',{action:'tasks',project,chat,...(status?{status}:{})})));}
        if(args[0]==='read'&&args.includes('--at')){const at=option('--at');if(!args[1]||args.length!==2||!/^\d+$/.test(at||''))throw new Error(tr('wbCli.nativeHistoryUsage'));
          return out(traditionalRecord(await agentRequest('/api/agent/native-history',{action:'read',project,chat,id:args[1],at:Number(at)})));}
        if(args[0]==='read'){if(!args[1]||args.length>4||args[2]!==undefined&&!/^\d+$/.test(args[2]))throw new Error(tr('wbCli.nativeHistoryUsage'));return out(historyPage(await agentRequest('/api/agent/native-history',{action:'read',project,chat,id:args[1],offset:args[2]===undefined?0:Number(args[2]),version:args[3]})));}
        return out(traditionalRecord(await agentRequest('/api/agent/native-history',{action:'search',project,chat,...historySearchInput(args[0]==='search'?args.slice(1):args)})));
      }
      // Showing the user a page applies to sessions-page CLIs too; it is static text and needs no Run.
      if(['help','-h','--help'].includes(cmd)&&sub==='preview')return out(tr('wbTools.helpPreview'));
      if(!cmd||['help','-h','--help'].includes(cmd)||cmd==='memory')return out(tr('wbCli.nativeHelp'));
      throw new Error(tr('wbCli.nativeHelp'));
    }
    // Long-form guidance that left the platform template: read on demand, no turn context needed; one that is there gives the language.
    if(['help','-h','--help'].includes(cmd)&&['review','sync','errors','preview'].includes(sub)){try{loadTurnContext(process.env,{turnId});}catch{}return out(tr(`wbTools.help${sub[0].toUpperCase()}${sub.slice(1)}`));}
    // The turn file can be the only source of the assistant flag. Offline help still works after a turn expires.
    const turnHelp=()=>{
      const inherited=process.env.WB_PLATFORM_ASSISTANT;
      try { loadTurnContext(process.env,{turnId}); } catch { return helpText(); }
      // Older turn files have no role flag. Only an explicit flag supersedes the shell's identity.
      if(!process.env.WB_PLATFORM_ASSISTANT && inherited)process.env.WB_PLATFORM_ASSISTANT=inherited;
      return helpText();
    };
    if(!cmd||['help','-h','--help'].includes(cmd)||(tail.some(value=>['--help','-h'].includes(value))&&!tail.includes('--'))||(cmd==='deliver'&&sub==='help'))
      return out(turnHelp());
    if(['report','schedule','collaboration','pass','notify'].includes(cmd))throw new Error(tr(`wbCli.retired.${cmd}`));
    if(!COMMANDS.includes(cmd))throw new Error(tr('wbCli.unknownCommand',{cmd,HELP:turnHelp()}));
    loadTurnContext(process.env,{turnId});
    const supervisor = process.env.WB_SYSTEM_SUPERVISOR === '1';
    const sourceSync=process.env.WB_SOURCE_SYNC==='1';
    if(cmd==='task'){
      if(sub==='list'&&(!rest.length||rest.length===2&&rest[0]==='--status'))return out(traditionalRecord(await conversationTask('list',rest.length?{status:rest[1]}:{})));
      if(sub==='show'&&rest.length===1)return out(traditionalRecord(await conversationTask('show',{id:rest[0]})));
      if(sub==='create'&&rest.length===1)return out(traditionalRecord(await conversationTask('create',JSON.parse(rest[0]))));
      if(sub==='update'&&rest.length===2)return out(traditionalRecord(await conversationTask('update',{...JSON.parse(rest[1]),id:rest[0]})));
      throw new Error(tr('conversationTasks.help'));
    }
    if(cmd==='sync'){
      if(!sourceSync)throw new Error(tr('sourceSync.failure',{code:'worker_unsupported',detail:''}));
      if(!['status','read','request','propose'].includes(sub)||rest.length>1)throw new Error(tr('sourceSync.toolGuide'));
      return out(await agentRequest('/api/agent/source-sync',{runId:process.env.WB_RUN_ID,action:sub,input:rest.length?JSON.parse(rest[0]):{}}));
    }
    if(cmd==='discuss') {
      if(sub!=='peers'||rest.length>1)throw new Error(tr('wbCli.discussPeersUsage'));
      return out(await agentRequest('/api/agent/discussions',{runId:process.env.WB_RUN_ID,action:'peers',input:rest.length?JSON.parse(rest[0]):{view:'summary'}}));
    }
    if (cmd === 'capabilities') return out({protocol:2,sourceSyncTools:sourceSync?1:0,sessionTools:1,timerTools:1,transfer:1,
      tools:[...(sourceSync?['sync status','sync read','sync request','sync propose']:[]),'task list','task show','task create','task update','discuss peers','call','wait','note','timer',
        'history','history search','history read','history summary','memory search','device ls','device read','device write','device run','deliver','session current',...(process.env.WB_PLATFORM_ASSISTANT==='1'?['setup catalog','setup set']:[])]});
    if (cmd === 'session' && sub === 'current') return out(await agentRequest('/api/agent/sessions/current',{runId:process.env.WB_RUN_ID}));
    // The whole platform belongs to the user's assistant; project roles read the team with wb discuss peers.
    const assistant = process.env.WB_PLATFORM_ASSISTANT === '1';
    if (cmd === 'setup' && !assistant) throw new Error(tr('wbCli.setupAssistantOnly'));
    if (cmd === 'setup') { if (sub === 'set') return out(await setupSet(await setupChange(rest))); if (sub !== 'catalog') throw new Error(helpText()); return out(traditionalRecord(await setupCatalog(rest.join(' ').trim()))); }
    if (cmd === 'history' && assistant && sub !== 'summary') {
      const input = assistantHistoryInput(tail), result = await platformHistory(input);
      return out(input.action === 'read' && input.at === undefined && !result.messages ? historyPage(result) : traditionalRecord(result));
    }
    if (cmd === 'history' && sub === 'search') return out(traditionalRecord(await agentRequest('/api/agent/history/search',{runId:process.env.WB_RUN_ID,...historySearchInput(rest)})));
    if (cmd === 'history' && sub === 'read') {
      // wb history read RUN --at STEP: what a turn did around one step (a step a --steps search returned).
      const atIndex=rest.indexOf('--at');
      if(atIndex>=0){const args=[...rest];const [,value]=args.splice(atIndex,2);if(args.length!==1||!/^\d+$/.test(value||''))throw new Error(tr('wbCli.historyReadUsage'));
        return out(traditionalRecord(await agentRequest('/api/agent/history/read',{runId:process.env.WB_RUN_ID,kind:'auto',id:args[0],at:Number(value)})));}
      if(!rest[0]||rest.length>3)throw new Error(tr('wbCli.historyReadUsage'));
      return out(historyPage(await agentRequest('/api/agent/history/read',{runId:process.env.WB_RUN_ID,kind:'auto',id:rest[0],offset:rest[1]===undefined?0:Number(rest[1]),version:rest[2]})));
    }
    if (cmd === 'history' && sub === 'summary') return out(await agentRequest('/api/agent/conversation/summary',{runId:process.env.WB_RUN_ID,...sessionOptions(rest)}));
    // Bare wb history lists the latest messages; any other words are search terms, as with wb history search.
    if (cmd === 'history') return out(traditionalRecord(await agentRequest('/api/agent/history/search',{runId:process.env.WB_RUN_ID,...historySearchInput(tail)})));
    if (cmd === 'memory') {
      if (sub !== 'search') throw new Error(tr('platformMemory.searchUsage'));
      return out(await agentRequest('/api/agent/memory/search',{runId:process.env.WB_RUN_ID,...memorySearchInput(rest)}));
    }
    // wb plugin [NAME] lists the plugins and their tools; wb plugin NAME TOOL '{JSON}' uses one. Only the owner's plugins note names it.
    if (cmd === 'plugin') {
      let input={};
      if(rest.length>2)throw new Error(tr('plugins.usage',{name:sub}));
      if(rest[1]!==undefined)try{input=JSON.parse(rest[1]);}catch{throw new Error(tr('plugins.usage',{name:sub}));}
      const result=await agentRequest('/api/agent/plugins',{runId:process.env.WB_RUN_ID,...(sub===undefined?{}:{name:sub}),...(rest[0]===undefined?{}:{tool:rest[0],input})});
      if(result.failed)process.exitCode=1;
      return out(result.text);
    }
    if (cmd === 'device') {
      const input=await deviceInput('wbCli.deviceUsage');
      return deviceAnswer(await agentRequest(devicePath(''),{...input,runId:process.env.WB_RUN_ID}));
    }
    // Supervisor only: end another role's quiet turn whose reply is complete and only an abandoned background task keeps open.
    if (cmd === 'run') {
      if (sub !== 'finish' || rest.length !== 1 || !rest[0]) throw new Error(tr('wbCli.usageWbRunFinish'));
      return out(await agentRequest('/api/agent/run-finish',{runId:process.env.WB_RUN_ID,targetRunId:rest[0]}));
    }
    if (cmd === 'timer') {
      if (sub === 'list' && !rest.length) return out(await agentRequest('/api/agent/timers',{runId:process.env.WB_RUN_ID,action:'list'}));
      if (!['create','update','pause','resume','delete'].includes(sub) || rest.length !== 1) throw new Error(tr('wbCli.usageWbTimerListWb'));
      // pause / resume / delete also take the bare timer id the reminder message names.
      const input=['pause','resume','delete'].includes(sub)&&!rest[0].trim().startsWith('{')?{id:rest[0].trim()}:JSON.parse(rest[0]);
      return out(await agentRequest('/api/agent/timers',{...input,runId:process.env.WB_RUN_ID,action:sub}));
    }
    if (cmd === 'note') { const { roles, text } = noteArgs(tail); return out(await chatPost(text, roles)); }
    if (cmd === 'wait') {
      if(tail.length===1&&tail[0].trim().startsWith('{')){const input=JSON.parse(tail[0]);if(Object.keys(input).some(k=>!['summary','requestIds','timeoutSeconds'].includes(k)))throw new Error(tr('minimal.invalidWait'));return out(await waitForRole(input.summary,input));}
      return out(await waitForRole(tail.join(' ')));
    }
    if (cmd === 'deliver') {
      if (['help', '-h', '--help'].includes(sub)) return out(tr('wbTools.deliveryUsage'));
      const {requestId,commit,summary,...options}=parseDeliveryArgs(tail);
      return out(await requestDelivery(requestId,commit,summary,options));
    }
    if (cmd === 'call' && assistant) return out(await relayWords(assistantCallInput(tail)));
    if (cmd === 'call') {
      const values = {}, flags = { '--role': 'role', '--kind': 'kind', '--request-id': 'requestId', '--text': 'text', '--file':'file', '--delivery-id': 'deliveryId','--source-sync-batch-id':'sourceSyncBatchId',
        '--task':'task','--goal':'goal','--scope':'scope','--input':'input','--return':'returns' };
      for (let i = 0; i < tail.length; i += 2) {
        const key = flags[tail[i]];
        if (!key || tail[i + 1] === undefined || key!=='role'&&values[key] !== undefined) throw new Error(tr('wbCli.invalidDuplicateWbCallParameters'));
        if(key==='role'&&values.role!==undefined){values.roles||=[values.role];values.roles.push(tail[i+1]);continue;}
        values[key] = tail[i + 1];
      }
      if(values.roles)delete values.role;
      return out(await callRole(values));
    }
    throw new Error(tr('wbCli.unknownCommand', { cmd, HELP: helpText() }));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
