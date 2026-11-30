// The helper only receives internal launch steps over a private IPC channel. Never put credentials on argv.
import {fork, execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,realpath} from 'node:fs/promises';
import {join,relative,sep,isAbsolute} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {getLanguage,runWithLanguage,tr} from './i18n.mjs';
import {prepareExecutionWorkspace} from './execution-workspace.mjs';
import {receiveProjectDelivery} from './project-delivery.mjs';
import {receiveDelivery} from './git-delivery.mjs';
import {runtimeGitEnvironment} from './hosting.mjs';
import {writeTurnContext} from './turn-context.mjs';
import {workMaterialsFolder} from './work-materials.mjs';
import {receiveAttachments} from './attachments.mjs';

const exec = promisify(execFile);
const file = fileURLToPath(import.meta.url);

/** Stop only this launch's writer and its Git descendants before another launch can claim the slot. */
function terminate(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    // Windows has no POSIX process groups. taskkill includes only descendants of this helper.
    execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],() => {});
    return;
  }
  try {
    // Fence further JS writes, but give Git a chance to clean its lock files on TERM before reaping the group.
    process.kill(pid,'SIGSTOP');
    process.kill(-pid,'SIGTERM');
    setTimeout(() => { try { process.kill(-pid,'SIGKILL'); } catch (e) { if (e.code!=='ESRCH') throw e; } },250);
  } catch (error) { if (error.code !== 'ESRCH') throw error; }
}

/** A single lazily opened helper handles the sequential write steps of one Run. Read probes stay in the Worker. */
export function launchFiles(preparation) {
  let child, exited;
  const abort = () => {
    if (child?.pid && child.exitCode===null && child.signalCode===null) terminate(child.pid);
  };
  function run(stage,path,args) {
    return preparation.read(stage, async () => {
      if (!child) {
        child = fork(file,[],{detached:process.platform!=='win32',stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
        // IPC can be disconnected explicitly before exit; in that case Node need not emit 'close'.
        exited = new Promise(resolve => {
          child.once('exit',resolve);
          child.once('error',() => { if (!child.pid) resolve(); });
        });
        preparation.signal.addEventListener('abort',abort,{once:true});
      }
      const listeners = new AbortController();
      try {
        const response = Promise.race([
          once(child,'message',{signal:listeners.signal}).then(([reply]) => reply),
          once(child,'exit',{signal:listeners.signal}).then(() => { throw Error('Launch file helper exited'); }),
        ]);
        child.send({stage,args,language:getLanguage()});
        const reply = await response;
        if (reply.error) throw Object.assign(new Error(reply.error),{code:reply.code});
        return reply.value;
      } finally { listeners.abort(); }
    },path);
  }
  return {run, async close() {
    if (!child) return;
    if (child.connected) child.disconnect();
    await exited;
    preparation.signal.removeEventListener('abort',abort);
  }};
}

async function createWorkspace({root,run}) {
  if (run.execution?.isolated) return prepareExecutionWorkspace(root,run,run.repositories||[]);
  const parent=join(root,'.worktrees'), folder=join(parent,'run-'+run.id);
  await mkdir(parent,{recursive:true});
  const rel=relative(root,await realpath(parent));
  if (isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep)) throw Error(tr('worker.workingDirectoryLinkEscapesAllowed'));
  let head;
  try {
    const top=(await exec('git',['rev-parse','--show-toplevel'],{cwd:root})).stdout.trim();
    if(await realpath(top)===root) head=(await exec('git',['rev-parse','HEAD'],{cwd:root})).stdout.trim();
  } catch {}
  if(head) await exec('git',['worktree','add','-b','agent/'+run.id,folder,head],{cwd:root,timeout:30000});
  else await mkdir(folder);
  return {folder,baseCommit:head||null};
}

/** Source overlays are journalled by the same Store and sync implementation as the Worker. */
async function sourceInputs({run,repositories,data,home,token,blobRoot,freshIsolated}) {
  const {Store}=await import('./store.mjs');
  const {prepareSourceInputs,sourceInputReader}=await import('./source-sync-input.mjs');
  const db=new Store(join(data,'worker.sqlite'));
  try { return await prepareSourceInputs({run,repositories,db,blobRoot,...sourceInputReader(home,run.id,token),freshIsolated}); }
  finally { db.close(); }
}

const steps = new Map([
  ['prepare workspace',createWorkspace],
  ['receive project delivery',a=>receiveProjectDelivery(a.root,a.runId,a.repositories,a.delivery)],
  ['receive delivery',receiveDelivery],
  ['prepare source inputs',sourceInputs],
  ['mkdir',a=>mkdir(a.path,a.options)],
  ['receive attachments',receiveAttachments],
  ['prepare Git environment',async a=>(await runtimeGitEnvironment(a)).GIT_CONFIG_GLOBAL],
  ['write turn context',a=>writeTurnContext(a.path,a.env)],
  ['prepare work materials',a=>workMaterialsFolder(a.root,a.task,a.role)],
]);

if (process.send && process.argv[1]===file) {
  let writing = false;
  process.once('disconnect',()=>{
    // The owning Worker may have died while the step was executing.
    if (writing && process.platform!=='win32') process.kill(-process.pid,'SIGKILL');
    if (writing && process.platform==='win32') { terminate(process.pid); return; }
    process.exit(0);
  });
  process.on('message',async ({stage,args,language}) => {
    writing = true;
    try { const value=await runWithLanguage(language,()=>steps.get(stage)(args)); process.send({value}); }
    catch(error) { process.send({error:error.message,code:error.code}); }
    finally { writing = false; }
  });
}
