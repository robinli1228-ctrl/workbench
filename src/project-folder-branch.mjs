import {cp,lstat,mkdtemp,readdir,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {join,relative,sep} from 'node:path';
import {BRANCH_LIMITS} from './native-branch.mjs';
import {folderName,prepareProjectSpace,within} from './project-space.mjs';

const excluded = new Set(['.git','.workbench','.local','.local-integration','.worktrees','.data','.agent-workbench-project.json','node_modules']);
// Copies in progress by creation operation, with what they have copied so far.
const jobs = new Map();

/**
 * Reserve the parent for this operation, then copy the business files into it and publish them in one rename. A large copy
 * runs in the background: a request waits at most `wait` ms and otherwise answers `{pending:true}` with the progress, and
 * the same request asked again joins the copy in progress (or finds it published), so Home keeps asking instead of holding
 * one query open for minutes.
 */
export async function branchProjectFolder(roots,request,source,{wait=20000}={}) {
  const root=await realpath(request.workspaceRoot);
  const parent=join(root,folderName(request.folder));
  if(within(source,parent)||within(parent,source))throw Error('Source and destination folders overlap');
  const receipt=await prepareProjectSpace(roots,request);
  const target=join(receipt.localRoot,'files');
  const key=request.creationOperationId;
  let job=jobs.get(key);
  if(!job){
    job={progress:{entries:0,bytes:0}};
    job.promise=publish(source,parent,target,request,job.progress).finally(()=>{if(jobs.get(key)===job)jobs.delete(key);});
    job.promise.catch(()=>{});jobs.set(key,job);
  }
  let timer;
  const finished=await Promise.race([job.promise.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),wait);})]).finally(()=>clearTimeout(timer));
  if(!finished)return {pending:true,projectId:request.projectId,creationOperationId:key,copiedEntries:job.progress.entries,copiedBytes:job.progress.bytes};
  return {...receipt,localRoot:target,copiedFiles:true};
}

async function publish(source,parent,target,request,progress) {
  const current=await lstat(target).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
  if(current){
    if(!current.isDirectory())throw Error('Branch destination changed');
    const owner=JSON.parse(await readFile(join(target,'.agent-workbench-project.json'),'utf8'));
    if(owner.projectId!==request.projectId||owner.creationOperationId!==request.creationOperationId)throw Error('Branch destination changed');
    return;
  }
  // A copy cut short (a Worker restart) left its staging folder behind; this operation owns the parent, so it goes.
  for(const name of await readdir(parent))if(name.startsWith('.copy-'))await rm(join(parent,name),{recursive:true,force:true});
  const staging=await mkdtemp(join(parent,'.copy-'));
  // Skip runtime state and links at every depth so a copy cannot point back to the original. Of Workbench's own folder only
  // the project's documents come along (.workbench/docs, its formal reports), not hand-offs, work materials or state.
  async function include(path) {
    const parts=relative(source,path).split(sep),name=parts[parts.length-1];
    const workbenchFolder=parts.length===1&&name==='.workbench';
    if(!workbenchFolder&&(excluded.has(name)||name.startsWith('.wb-')))return false;
    if(parts[0]==='.workbench'&&parts.length>1&&parts[1]!=='docs')return false;
    const item=await lstat(path);
    if(!item.isDirectory()&&!item.isFile())return false;
    progress.entries++;
    if(item.isFile())progress.bytes+=item.size;
    if(progress.entries>BRANCH_LIMITS.entries||progress.bytes>BRANCH_LIMITS.bytes)throw Error('Project folder exceeds the branch copy limit');
    return true;
  }
  try {
    for(const name of await readdir(source)){
      await cp(join(source,name),join(staging,name),{recursive:true,force:false,errorOnExist:true,preserveTimestamps:true,filter:include});
    }
    await writeFile(join(staging,'.agent-workbench-project.json'),JSON.stringify({projectId:request.projectId,creationOperationId:request.creationOperationId}),{flag:'wx',mode:0o600});
    await rename(staging,target);
  } finally {await rm(staging,{recursive:true,force:true});}
}
