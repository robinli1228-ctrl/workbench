// Branching a group chat into a new project: with an independent copy of the project files, or sharing the source folder.
// A copy brings business files and project documents, never Git, dependencies, Workbench state or links, and a large one
// runs in the background while Home asks again. A shared folder gets its own receipt derived from the exact source grant;
// projects sharing it take turns writing it, a takeover holds all of them, and the project created first owns it (sync,
// Sessions-page notes).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,rm,realpath,chmod} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/store.mjs';
import {branchProjectFolder} from '../src/project-folder-branch.mjs';
import {prepareProjectSpace} from '../src/project-space.mjs';
import {FolderAccess} from '../src/folder-access.mjs';
import {ProjectTeamCopy} from '../src/project-team-copy.mjs';
import {folderProjectIds,folderOwner,ownerBindings} from '../src/shared-folder.mjs';
import {executionConflict} from '../src/execution-workspace.mjs';
import {projectTerminalLock,nativeTerminalProject} from '../src/terminal-resume.mjs';
import {concurrentPeers,folderWriters} from '../src/concurrent-writes.mjs';
import {nativeSessionProjectId} from '../src/native-turns-home.mjs';
import {SourceSync} from '../src/source-sync.mjs';
import {SourceSyncWorker} from '../src/source-sync-worker.mjs';

const code=async promise=>{try{await promise;return 'ok';}catch(error){return error.message;}};
// Scratch folders may hold read-only folders (copied with their permissions): made writable before they go.
async function writable(dir){await chmod(dir,0o755).catch(()=>{});for(const entry of await readdir(dir,{withFileTypes:true}).catch(()=>[]))if(entry.isDirectory())await writable(join(dir,entry.name));}
async function scratch(t){const base=await realpath(await mkdtemp(join(tmpdir(),'xxxxx-branch-')));t.after(async()=>{await writable(base);await rm(base,{recursive:true,force:true});});return base;}
async function files(root){const out=[];const walk=async dir=>{for(const entry of await readdir(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())await walk(path);else out.push(relative(root,path)+(entry.isSymbolicLink()?'@':''));}};await walk(root);return out.sort();}
const request=(roots,folder,extra={})=>({workspaceRoot:roots,folder,projectId:randomUUID(),creationOperationId:randomUUID(),...extra});

test('a copy brings business files and project documents, never Git, dependencies, Workbench state or links', async t => {
  const base=await scratch(t),source=join(base,'source'),roots=join(base,'roots');
  for(const dir of ['app','.git','node_modules/pkg','.workbench/docs/plan','.workbench/handoffs','.workbench/tmp','sub/.workbench/docs','.wb-bridge-1',roots.slice(base.length+1)])await mkdir(join(base,dir.startsWith('roots')?dir:join('source',dir)),{recursive:true});
  await writeFile(join(source,'app','main.js'),'main');await writeFile(join(source,'.env'),'X=1');await writeFile(join(source,'.git','config'),'git');
  await writeFile(join(source,'node_modules','pkg','i.js'),'dep');await writeFile(join(source,'.workbench','docs','plan','设计.md'),'doc');
  await writeFile(join(source,'.workbench','handoffs','h.md'),'h');await writeFile(join(source,'.workbench','tmp','t.log'),'t');await writeFile(join(source,'sub','.workbench','docs','x.md'),'x');
  await symlink('/etc/hosts',join(source,'link'));await writeFile(join(source,'.wb-bridge-1','request.json'),'{}');
  const r=request(roots,'copy1'),result=await branchProjectFolder([roots],r,source);
  assert.equal(result.localRoot,join(roots,'copy1','files'));assert.equal(result.copiedFiles,true);
  assert.deepEqual(await files(result.localRoot),['.agent-workbench-project.json','.env','.workbench/docs/plan/设计.md','app/main.js'],'only the top-level .workbench/docs comes along');
  assert.deepEqual(JSON.parse(await readFile(join(result.localRoot,'.agent-workbench-project.json'),'utf8')),{projectId:r.projectId,creationOperationId:r.creationOperationId});
  // Asked again, the same operation finds its published copy; the source is untouched.
  assert.equal((await branchProjectFolder([roots],r,source)).localRoot,result.localRoot);
  assert.equal(await readFile(join(source,'app','main.js'),'utf8'),'main');
  // A destination inside the source (or the source inside it) is refused before anything is made.
  assert.match(await code(branchProjectFolder([source],request(source,'inner'),source)),/overlap/);
  assert.equal(existsSync(join(source,'inner')),false);
});

test('a large copy answers pending with its progress and is joined when asked again; staging left behind goes first', async t => {
  const base=await scratch(t),source=join(base,'source'),roots=join(base,'roots');await mkdir(roots,{recursive:true});
  for(let d=0;d<20;d++){await mkdir(join(source,`d${d}`),{recursive:true});for(let f=0;f<100;f++)await writeFile(join(source,`d${d}`,`f${f}.txt`),'x'.repeat(200));}
  const r=request(roots,'big');
  // A copy cut short before left a staging folder in the operation's own parent.
  const receipt=await prepareProjectSpace([roots],r);await mkdir(join(join(roots,'big'),'.copy-stale'));
  assert.equal(receipt.localRoot,join(roots,'big'));
  const first=await branchProjectFolder([roots],r,source,{wait:0});
  assert.equal(first.pending,true,'answers before the copy ends');assert.equal(first.creationOperationId,r.creationOperationId);
  assert.ok(first.copiedEntries>=0&&first.copiedBytes>=0);
  const done=await branchProjectFolder([roots],r,source);
  assert.equal(done.localRoot,join(roots,'big','files'));assert.equal((await files(done.localRoot)).length,2001,'2000 files and the ownership marker');
  assert.deepEqual((await readdir(join(roots,'big'))).filter(name=>name.startsWith('.copy-')),[],'no staging folder left, the stale one included');
});

test('a failed copy is reported to the next request (not restarted unseen), cleans up read-only folders, and can be retried', {skip:process.platform==='win32'?'chmod cannot make a file unreadable':process.getuid?.()===0&&'root reads everything'}, async t => {
  const base=await scratch(t),source=join(base,'source'),roots=join(base,'roots');await mkdir(roots,{recursive:true});
  await mkdir(join(source,'ro'),{recursive:true});await writeFile(join(source,'ro','a.txt'),'a');await chmod(join(source,'ro'),0o555);
  await writeFile(join(source,'zz-secret.txt'),'s');await chmod(join(source,'zz-secret.txt'),0o000);
  const r=request(roots,'broken');
  const first=await branchProjectFolder([roots],r,source,{wait:0}).catch(error=>({error:error.message}));
  // The failure lands between requests; the next one reports it instead of quietly copying again.
  await new Promise(resolve=>setTimeout(resolve,300));
  const second=first.error?first:await branchProjectFolder([roots],r,source,{wait:0}).catch(error=>({error:error.message}));
  assert.match(second.error||'',/EACCES|permission/i,JSON.stringify(second));
  assert.deepEqual((await readdir(join(roots,'broken'))).filter(name=>name.startsWith('.copy-')),[],'the staging folder went, read-only folders in it included');
  await chmod(join(source,'zz-secret.txt'),0o644);
  const third=await branchProjectFolder([roots],r,source);
  assert.equal(third.localRoot,join(roots,'broken','files'),'fixed, the same operation copies afresh');
  assert.deepEqual(await files(third.localRoot),['.agent-workbench-project.json','ro/a.txt','zz-secret.txt']);
});

test('a shared folder outside the managed roots gets its own receipt, derived only from the exact active source grant', async t => {
  const base=await scratch(t),managed=join(base,'managed'),external=join(base,'external');await mkdir(managed);await mkdir(external);
  const db=new Store(':memory:'),access=new FolderAccess({db,roots:[managed],nodeId:'n1',local:true});
  const source=await access.prepare({operationId:'source-op-1',scope:'project:src',path:external});
  const envelope={scope:'project:src',active:true,grant:source};
  const shared=await access.run(envelope,()=>access.shareBoundFolder('project:src','project:dst',external,'share-op-1'));
  assert.equal(shared.localRoot,external);assert.equal(shared.sourceGrantId,source.id);
  assert.deepEqual([shared.grant.id,shared.grant.scope,shared.grant.root],['n1:share-op-1','project:dst',external]);
  assert.deepEqual(await access.run(envelope,()=>access.shareBoundFolder('project:src','project:dst',external,'share-op-1')),shared,'asked again: the same receipt');
  assert.match(await code(access.run({...envelope,scope:'project:other'},()=>access.shareBoundFolder('project:src','project:dst',external,'share-op-2'))),/binding changed|not authorized/);
  assert.match(await code(access.run(envelope,()=>access.shareBoundFolder('project:src','project:src',external,'share-op-3'))),/binding changed/,'not onto itself');
  db.put('folderGrantReceipts',{...db.get('folderGrantReceipts',source.id),cancelledAt:Date.now()});
  assert.match(await code(access.run(envelope,()=>access.shareBoundFolder('project:src','project:dst',external,'share-op-4'))),/binding changed|not authorized/,'a revoked source grant derives nothing');
  // A folder inside the managed roots needs no receipt.
  await mkdir(join(managed,'p'));
  assert.deepEqual(await access.shareBoundFolder('project:src','project:dst',join(managed,'p'),'share-op-5'),{localRoot:join(managed,'p')});
});

function sharedDb(){
  const db=new Store(':memory:');
  db.put('workers',{id:'n1',name:'xxxxx'});db.put('workers',{id:'n2',name:'xxxxx'});
  db.put('projects',{id:'src',name:'Source',folderName:'src',createdAt:'2026-12-01T00:00:00.000Z'});
  db.put('projects',{id:'dst',name:'Branch',folderName:'dst',createdAt:'2026-12-08T00:00:00.000Z'});
  db.put('projects',{id:'other',name:'Other',folderName:'other',createdAt:'2026-11-01T00:00:00.000Z'});
  db.put('workspaces',{id:'src:n1',projectId:'src',nodeId:'n1',localRoot:'/xxxxx/shared'});
  db.put('workspaces',{id:'dst:n1',projectId:'dst',nodeId:'n1',localRoot:'/xxxxx/shared'});
  db.put('workspaces',{id:'src:n2',projectId:'src',nodeId:'n2',localRoot:'/xxxxx/n2/src'});
  db.put('workspaces',{id:'other:n1',projectId:'other',nodeId:'n1',localRoot:'/xxxxx/other'});
  return db;
}

test('projects sharing a folder take turns writing it, a takeover holds them all, and the roles of both are named', () => {
  const db=sharedDb();
  assert.deepEqual(folderProjectIds(db,'dst','n1'),['dst','src']);assert.deepEqual(folderProjectIds(db,'src','n2'),['src'],'each device on its own');
  assert.deepEqual(folderProjectIds(db,'other','n1'),['other']);assert.equal(folderOwner(db,['dst','src']),'src','created first');
  const run=(projectId,nodeId='n1',execution=null)=>({projectId,nodeId,execution});
  const group={folderProjects:folderProjectIds(db,'dst','n1')};
  assert.equal(executionConflict(run('dst'),[run('src')],group),true,'an ordinary run of each takes turns in the shared folder');
  assert.equal(executionConflict(run('dst'),[run('src','n2')],group),false,'not across devices');
  assert.equal(executionConflict(run('dst'),[run('other')],group),false,'nor with projects in other folders');
  assert.equal(executionConflict(run('dst'),[run('src','n1',{isolated:true,batchId:'b'})],group),false,'an isolated run works elsewhere');
  assert.equal(executionConflict(run('dst'),[run('src')]),false,'without a group nothing changes');
  // The concurrent-writes switch lets them overlap only when both projects allow it.
  const worker={capabilities:{concurrentWrites:1}},allow=id=>db.put('projects',{...db.get('projects',id),allowConcurrentWrites:true});
  assert.deepEqual(folderWriters(db,'dst','n1',worker),['src']);
  allow('dst');assert.deepEqual(folderWriters(db,'dst','n1',worker),['src'],'one side is not enough');
  allow('src');assert.deepEqual(folderWriters(db,'dst','n1',worker),[]);
  assert.equal(executionConflict(run('dst'),[run('src')],{folderProjects:folderWriters(db,'dst','n1',worker),concurrent:true}),false);
  db.put('terminalSessions',{id:'term-1',nodeId:'n1',projectId:'src',status:'active'});
  assert.equal(projectTerminalLock(db,'dst','n1')?.id,'term-1','a takeover in the source holds the branch on that device');
  assert.equal(projectTerminalLock(db,'other','n1'),null);assert.equal(projectTerminalLock(db,'src','n2'),null);
  db.activeRuns=nodeId=>nodeId==='n1'?[{id:'r1',projectId:'src',nodeId:'n1',roleId:'a',roleSnapshot:{name:'开发'}}]:[];
  assert.deepEqual(concurrentPeers(db,'dst','n1'),['开发 (project Source)'],'a run starting in the branch is told who works in the folder, and in which project');
  assert.deepEqual(concurrentPeers(db,'src','n1'),['开发'],'its own project needs no name');
  // Session ownership sees a shared folder once, as its owner's, naming the group.
  const bindings=ownerBindings(db,'n1');
  assert.deepEqual(bindings.map(b=>b.projectId).sort(),['other','src']);assert.deepEqual(bindings.find(b=>b.projectId==='src').sharedWith.sort(),['dst','src']);
  // A role session of the branch, opened in the shared folder: the folder is listed as the owner's, the session stays the branch's.
  db.put('roleSessions',{id:'rs-1',projectId:'dst',nodeId:'n1',runtime:'claude',nativeSessionId:'native-1'});
  assert.equal(nativeTerminalProject(db,{nodeId:'n1',runtime:'claude',sessionId:'native-1',folderProjectIds:['src'],sharedFolderProjectIds:['src','dst']}),'dst');
  assert.throws(()=>nativeTerminalProject(db,{nodeId:'n1',runtime:'claude',sessionId:'native-1',folderProjectIds:['other']}),/different group chats/,'a folder of an unrelated project still refuses');
  assert.equal(nativeTerminalProject(db,{nodeId:'n1',runtime:'claude',sessionId:'unowned',folderProjectIds:['src'],sharedFolderProjectIds:['src','dst']}),'src','an unowned session in it is the owner\'s');
});

test('the folder owner alone turns on file sync, and Sessions-page sessions inside it get its project notes', () => {
  const db=sharedDb(),guard=projectId=>SourceSync.prototype.sharedFolderGuard.call({db},projectId);
  assert.throws(()=>guard('dst'),error=>error.code==='shared_folder'&&/Source/.test(error.message));
  assert.doesNotThrow(()=>guard('src'));assert.doesNotThrow(()=>guard('other'));
  const guardOn=(projectId,nodeIds)=>SourceSync.prototype.sharedFolderGuard.call({db},projectId,nodeIds);
  assert.throws(()=>guardOn('dst',['n1']));assert.doesNotThrow(()=>guardOn('dst',['n2']),'only the devices being synced count');
  // Once the owner is gone, the branch owns the folder.
  db.remove('projects','src');assert.doesNotThrow(()=>guard('dst'));
  const notes=sharedDb();
  assert.equal(nativeSessionProjectId(notes,{workspace:'/xxxxx/shared/app'},{nodeId:'n1',runtime:'claude',sessionId:'s'}),'src','a tie at the same depth is the shared folder: its owner');
  assert.equal(nativeSessionProjectId(notes,{workspace:'/xxxxx/other'},{nodeId:'n1',runtime:'claude',sessionId:'s'}),'other');
});

test('a sync applying into a shared folder waits for the runs and takeovers of every project bound to it', async () => {
  const runs=[{projectId:'dst',status:'running'}],taken=new Set();
  const worker=new SourceSyncWorker({db:new Store(':memory:'),resolveBinding:async()=>null,blobRoot:'/xxxxx',activeRuns:()=>runs,takeoverState:id=>taken.has(id)});
  const command=(id,extra={})=>({id,projectId:'src',batchId:'b',repositoryId:'r',nodeId:'n1',action:'apply',scopeKind:'directory',generation:1,...extra});
  assert.deepEqual(await worker.execute(command('c1',{folderProjectIds:['src','dst']})),{status:'waiting_idle'},'the branch role is still writing the folder');
  runs.length=0;taken.add('dst');
  assert.deepEqual(await worker.execute(command('c2',{folderProjectIds:['src','dst']})),{status:'waiting_idle'},'the branch is taken over in a terminal');
  taken.clear();runs.push({projectId:'dst',status:'running'});
  assert.notDeepEqual(await worker.execute(command('c3')).catch(error=>({error:error.code})),{status:'waiting_idle'},'an unshared folder ignores other projects, as before');
});

function teamDb(root){
  const db=new Store(':memory:');
  // The CLI check is a fixture: finishing a copy checks the roles' CLIs, no model is asked anything.
  db.put('workers',{id:'n1',name:'xxxxx',workspaceRoot:root,allowedRoots:[root],capabilities:{projectTeamCopy:1,projectFolderBranch:1,projectFolderShare:1,runtimeDiscovery:1},
    runtimes:[{type:'claude',supported:true,available:true,checkedAt:new Date().toISOString(),models:[{id:'xxxxx'}]}]});
  db.put('projects',{id:'src',name:'Source',folderName:'src',supervisorRoleId:'sup',supervisorNodeId:'n1',createdAt:'2026-12-01T00:00:00.000Z'});
  db.put('roles',{id:'sup',projectId:'src',name:'xxxxx',systemSupervisor:true,nodeId:'n1',runtime:'claude',model:'xxxxx',enabled:true});
  db.put('supervisorConfigs',{id:'src:n1',projectId:'src',nodeId:'n1',runtime:'claude',model:'xxxxx',enabled:true,revision:1});
  db.put('workspaces',{id:'src:n1',projectId:'src',nodeId:'n1',localRoot:join(root,'src')});
  return db;
}

test('team copy with files: Home asks again while the Worker copies, keeps the progress, and gives up after its limit', async () => {
  const root='/xxxxx/roots',db=teamDb(root),calls=[];let answers=2;
  const query=async(target,action,input,timeout)=>{calls.push({action,timeout,projectId:target.projectId});
    if(answers-->0)return {pending:true,projectId:input.projectId,creationOperationId:input.creationOperationId,copiedEntries:10*(2-answers),copiedBytes:100};
    return {projectId:input.projectId,creationOperationId:input.creationOperationId,managed:true,folderName:input.folder,localRoot:join(input.workspaceRoot,input.folder,'files'),copiedFiles:true};};
  const progress=[];
  const copy=new ProjectTeamCopy({db,query,online:()=>true,sleep:async()=>{progress.push(db.get('projectCopyOperations',op.id).deviceReceipts.n1.copiedEntries);}});
  const preview=copy.preview('src'),op=copy.begin('src',{requestId:randomUUID(),name:'Branch',folderName:'branch',copyFiles:true,sourceRevision:preview.sourceRevision,roleOrder:preview.roleOrder});
  const done=await copy.prepare(op.id);
  assert.equal(done.status,'ready',JSON.stringify(done));
  assert.deepEqual(calls.map(c=>[c.action,c.timeout,c.projectId]),Array(3).fill(['project_folder_branch',60000,'src']),'asked again with short queries, under the source project');
  assert.deepEqual(progress,[10,20],'each pending answer is kept on the receipt');
  assert.equal(db.get('workspaces',`${done.destinationProjectId}:n1`).localRoot,join(root,'branch','files'));
  // A copy that never finishes is given up after the limit.
  const stuck=new ProjectTeamCopy({db:teamDb(root),query:async(t,a,input)=>({pending:true,projectId:input.projectId,creationOperationId:input.creationOperationId,copiedEntries:1,copiedBytes:1}),online:()=>true,sleep:async()=>{},copyLimitMs:0});
  const p2=stuck.preview('src'),op2=stuck.begin('src',{requestId:randomUUID(),name:'Branch 2',folderName:'branch2',copyFiles:true,sourceRevision:p2.sourceRevision,roleOrder:p2.roleOrder});
  const blocked=await stuck.prepare(op2.id);
  assert.equal(blocked.status,'blocked');assert.match(blocked.deviceReceipts.n1.error,/copy_timeout/);
});

test('team copy sharing the folder binds the same root with its own grant; both modes need upgraded Workers and a source binding', async () => {
  const root='/xxxxx/roots',db=teamDb(root);
  db.put('folderGrants',{id:'n1:project:src',nodeId:'n1',scope:'project:src',grant:{id:'n1:source-op',nodeId:'n1',scope:'project:src',root:join(root,'src')},status:'active'});
  const query=async(target,action,input)=>{assert.equal(action,'project_folder_share');assert.equal(target.projectId,'src');
    return {localRoot:input.sourceRoot,sourceGrantId:'n1:source-op',grant:{id:`n1:${input.creationOperationId}`,nodeId:'n1',scope:`project:${input.projectId}`,root:input.sourceRoot},projectId:input.projectId,creationOperationId:input.creationOperationId};};
  const copy=new ProjectTeamCopy({db,query,online:()=>true});
  const preview=copy.preview('src'),op=copy.begin('src',{requestId:randomUUID(),name:'Shared',folderName:'ignored',shareFolder:true,sourceRevision:preview.sourceRevision,roleOrder:preview.roleOrder});
  const done=await copy.prepare(op.id);assert.equal(done.status,'ready',JSON.stringify(done));
  const dst=done.destinationProjectId;
  assert.equal(db.get('workspaces',`${dst}:n1`).localRoot,join(root,'src'),'the same folder');
  assert.equal(db.get('folderGrants',`n1:project:${dst}`).grant.scope,`project:${dst}`,'with its own revocable grant');
  assert.deepEqual(folderProjectIds(db,dst,'n1'),[dst,'src']);assert.equal(folderOwner(db,[dst,'src']),'src');
  // Refusals before anything is made.
  const old=teamDb(root);old.put('workers',{...old.get('workers','n1'),capabilities:{projectTeamCopy:1,runtimeDiscovery:1}});
  const oldCopy=new ProjectTeamCopy({db:old,query,online:()=>true}),p=oldCopy.preview('src');
  for(const mode of [{copyFiles:true},{shareFolder:true}])assert.throws(()=>oldCopy.begin('src',{requestId:randomUUID(),name:`x${Object.keys(mode)[0]}`,folderName:`f${Object.keys(mode)[0]}`,...mode,sourceRevision:p.sourceRevision,roleOrder:p.roleOrder}),/Upgrade participating Workers/);
  assert.throws(()=>oldCopy.begin('src',{requestId:randomUUID(),name:'both',folderName:'both',copyFiles:true,shareFolder:true,sourceRevision:p.sourceRevision,roleOrder:p.roleOrder}));
  const unbound=teamDb(root);unbound.remove('workspaces','src:n1');
  const unboundCopy=new ProjectTeamCopy({db:unbound,query,online:()=>true}),up=unboundCopy.preview('src');
  assert.throws(()=>unboundCopy.begin('src',{requestId:randomUUID(),name:'nb',folderName:'nb',copyFiles:true,sourceRevision:up.sourceRevision,roleOrder:up.roleOrder}),/no source folder bound/);
});
