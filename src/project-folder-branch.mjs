import {cp,lstat,mkdtemp,readdir,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {BRANCH_LIMITS} from './native-branch.mjs';
import {folderName,prepareProjectSpace,within} from './project-space.mjs';

const excluded = new Set(['.git','.workbench','.local','.local-integration','.worktrees','.data','.agent-workbench-project.json','node_modules']);
const pending = new Map();

/** Reserve the parent for this operation. Publish the complete business directory in one rename. */
export async function branchProjectFolder(roots,request,source) {
  const root=await realpath(request.workspaceRoot);
  const parent=join(root,folderName(request.folder));
  if(within(source,parent)||within(parent,source))throw Error('Source and destination folders overlap');
  const receipt=await prepareProjectSpace(roots,request);
  const target=join(receipt.localRoot,'files');
  const key=request.creationOperationId;
  if(!pending.has(key))pending.set(key,publish(source,parent,target,request).finally(()=>pending.delete(key)));
  await pending.get(key);
  return {...receipt,localRoot:target,copiedFiles:true};
}

async function publish(source,parent,target,request) {
  const current=await lstat(target).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
  if(current){
    if(!current.isDirectory())throw Error('Branch destination changed');
    const owner=JSON.parse(await readFile(join(target,'.agent-workbench-project.json'),'utf8'));
    if(owner.projectId!==request.projectId||owner.creationOperationId!==request.creationOperationId)throw Error('Branch destination changed');
    return;
  }
  const staging=await mkdtemp(join(parent,'.copy-'));
  let entries=0,bytes=0;
  // Skip runtime state and links at every depth so a copy cannot point back to the original.
  async function include(path) {
    const name=basename(path);
    if(excluded.has(name)||name.startsWith('.wb-'))return false;
    const item=await lstat(path);
    if(!item.isDirectory()&&!item.isFile())return false;
    entries++;
    if(item.isFile())bytes+=item.size;
    if(entries>BRANCH_LIMITS.entries||bytes>BRANCH_LIMITS.bytes)throw Error('Project folder exceeds the branch copy limit');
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
