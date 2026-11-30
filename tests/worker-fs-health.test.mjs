import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkerFsHealth,restartAllowed,restartIdle,fsFenced} from '../src/worker-fs-health.mjs';
import {sameFolder} from '../src/folder-access.mjs';
test('one pending probe, monotonic stall and recovery',async()=>{
 let now=0,resolveProbe,calls=0;const changes=[];
 const health=new WorkerFsHealth({probe:()=>{calls++;return new Promise(r=>resolveProbe=r);},clock:()=>now,changed:s=>changes.push(s.state),helper:async()=>({helperStatMs:1}),diagnose:async()=>null});
 health.tick();await Promise.resolve();now=15000;health.tick();assert.equal(calls,1);now=20000;health.tick();assert.equal(health.state,'stalled');assert.equal(fsFenced(health.snapshot()),true);
 resolveProbe();await new Promise(r=>setImmediate(r));assert.equal(health.state,'ok');assert.equal(changes[0],'stalled');assert.equal(changes.at(-1),'ok');
});
test('restart requires every busy condition, offline only skips durable outbox',()=>{
 const idle={sessions:0,compacting:0,native:0,nativeOutbox:0,organizers:0,sideAsks:0,terminals:0,operations:0};
 assert.equal(restartIdle({...idle,connected:false,outbox:7}),true);
 for(const key of Object.keys(idle))assert.equal(restartIdle({...idle,[key]:1,connected:false}),false,key);
 assert.equal(restartIdle({...idle,connected:true,outbox:1,outboxWaitMs:59999}),false);
 assert.equal(restartIdle({...idle,connected:true,outbox:1,outboxWaitMs:60000}),true);
});
test('service identity and six-hour restart cap',()=>{
 assert.equal(restartAllowed({env:{XPC_SERVICE_NAME:'job'},ppid:2}).allowed,false);
 assert.equal(restartAllowed({env:{XPC_SERVICE_NAME:'0'},ppid:1}).allowed,false);
 assert.equal(restartAllowed({env:{INVOCATION_ID:'job'},ppid:1}).allowed,true);
 assert.equal(restartAllowed({env:{INVOCATION_ID:'job',WORKER_FS_STALL_RESTART:'0'},ppid:1}).allowed,false);
 assert.equal(restartAllowed({env:{WORKER_FS_STALL_RESTART:'1'},ppid:2}).allowed,true);
 assert.equal(restartAllowed({env:{WORKER_FS_STALL_RESTART:'1'},history:[1,2,3],now:100}).allowed,false);
});
test('folder continuity only tolerates dev with finite positive birthtime',()=>{
 const a={dev:1,ino:9,birthtimeMs:123};assert.equal(sameFolder(a,{...a,dev:2}),true);
 for(const b of [{...a,ino:10},{...a,birthtimeMs:124},{...a,birthtimeMs:NaN}])assert.equal(sameFolder(a,b),false);
 assert.equal(sameFolder({...a,birthtimeMs:0},{...a,dev:2,birthtimeMs:0}),false);
});
import {updateFsHealth,boundedShutdown,runHealthChild,fileQuery} from '../src/worker-fs-health.mjs';
import {traceFileWait,pendingFileWaits} from '../src/worker-coordinator.mjs';
import {FolderAccess} from '../src/folder-access.mjs';
import {NativeTurnRunner,NativeTurnsHome} from '../src/native-turns.mjs';
import {Store} from '../src/store.mjs';
import {mkdtemp,mkdir,stat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('file wait inventory removes only the operation that settled and bounds paths',()=>{
 const a=traceFileWait('same','first','x'.repeat(300),()=>{}),b=traceFileWait('same','second','y',()=>{});
 assert.equal(pendingFileWaits().length,2);assert.equal(pendingFileWaits()[0].path.length,200);a();assert.equal(pendingFileWaits()[0].action,'second');b();assert.equal(pendingFileWaits().length,0);
});
test('socket health clears on replacement and recovery wakes all three schedulers',()=>{
 const socket={},calls=[];const hooks={dispatch:()=>calls.push('dispatch'),schedule:()=>calls.push('schedule'),capacity:()=>calls.push('capacity')};
 updateFsHealth(socket,{state:'stalled'},hooks);assert.equal(fsFenced(socket.fsHealth),true);assert.equal(fsFenced({}),false);
 updateFsHealth(socket,{state:'restart_pending'},hooks);assert.deepEqual(calls,[]);
 updateFsHealth(socket,{state:'ok'},hooks);assert.deepEqual(calls,['dispatch','schedule','capacity']);updateFsHealth(socket,{state:'ok'},hooks);assert.equal(calls.length,3);
 assert.equal(fileQuery('native_takeover_state'),false);assert.equal(fileQuery('terminal_stop'),false);assert.equal(fileQuery('device_write'),true);assert.equal(fileQuery('attachments_receive'),true);
});
test('diagnostics once per stall, recovery cancels pending restart and stale helper result',async()=>{
 let now=0,resolveProbe,finishEvidence,count=0;
 const health=new WorkerFsHealth({clock:()=>now,probe:()=>new Promise(r=>resolveProbe=r),helper:async()=>({}),diagnose:()=>{count++;return new Promise(r=>finishEvidence=r);}});
 health.tick();await Promise.resolve();now=20000;health.tick();now=80000;health.tick();health.tick();assert.equal(count,1);
 resolveProbe();await new Promise(r=>setImmediate(r));finishEvidence({path:'evidence'});await new Promise(r=>setImmediate(r));assert.equal(health.state,'ok');assert.equal(health.restart,null);
});
test('shutdown fences synchronously and stuck cleanup has a 15-second hard deadline',async()=>{
 let timer,delay,refused=false;const exits=[];
 void boundedShutdown({refuse:()=>refused=true,cleanup:()=>new Promise(()=>{}),exit:code=>exits.push(code),code:75,setTimer:(fn,ms)=>{timer=fn;delay=ms;},clearTimer:()=>{}});
 assert.equal(refused,true);assert.equal(delay,15000);timer();assert.deepEqual(exits,[75]);
});
test('native fs refusal is deferred, never failure',async()=>{
 const messages=[];const runner=new NativeTurnRunner({send:m=>messages.push(m),canStart:()=>{throw Object.assign(Error('stalled'),{code:'fs_stalled'});},createSession:()=>assert.fail(),resolveSession:()=>assert.fail()});
 await runner.start({id:'turn',runtime:'codex',sessionId:'00000000-1111-4222-8333-444444444444',deferCapacity:true});
 const end=messages.find(m=>m.event?.status==='deferred');assert.ok(end);assert.equal(end.event.deferReason,'fs_stalled');assert.equal(runner.turns.size,0);assert.equal(messages.some(m=>m.event?.status==='failed'),false);
});
test('first native message is queued behind fs fence and capacity recovery dispatches it',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'fs-native-')),db=new Store(join(dir,'state.sqlite'));t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});let fenced=true;const sent=[];
 const turns=new NativeTurnsHome({db,send:(id,m)=>sent.push(m),online:()=>true,change:()=>{},assertIdle:()=>{},fsFenced:()=>fenced});
 const item=turns.create('n',{capabilities:{nativeTurns:3}},{runtime:'codex',sessionId:'00000000-1111-4222-8333-444444444444',clientTurnId:'client-000001',text:'hello'});
 assert.equal(item.status,'waiting');assert.equal(sent.length,0);
 db.put('nativeTurns',{...db.get('nativeTurns',item.id),waitingReason:null,deferReason:null});await turns.pump('n','codex',item.sessionId);assert.equal(db.get('nativeTurns',item.id).deferReason,'fs_stalled');turns.capacityChanged('n');assert.equal(sent.length,0);fenced=false;turns.capacityChanged('n');await new Promise(r=>setImmediate(r));assert.equal(sent.length,1);
});
test('folder device migration updates receipt without activating preview',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'fs-folder-')),root=join(dir,'project');await mkdir(root);const db=new Store(join(dir,'state.sqlite'));t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});const info=await stat(root),grant={id:'grant',nodeId:'n',scope:'native:test',root,ino:info.ino,birthtimeMs:info.birthtimeMs,dev:info.dev+1};
 db.put('folderGrantReceipts',grant);const access=new FolderAccess({db,roots:[],nodeId:'n',local:true});
 await access.run({scope:grant.scope,active:true,grant,previewOnly:true},()=>access.grantedRoot());const receipt=db.get('folderGrantReceipts','grant');assert.equal(receipt.dev,info.dev);assert.equal(receipt.devHistory.length,1);assert.equal(receipt.activatedAt,undefined);
 await access.run({scope:grant.scope,active:true,grant},()=>access.grantedRoot());assert.ok(db.get('folderGrantReceipts','grant').activatedAt);
 db.put('folderGrantReceipts',{...receipt,ino:info.ino+1});assert.equal(await access.run({scope:grant.scope,active:true,grant},()=>access.grantedRoot()),null);
});
test('helper stat uses argument array even for shell metacharacters',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'fs-helper-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'; echo unwanted');await mkdir(path);const result=await runHealthChild(['stat',path]);assert.equal(typeof result.helperStatMs,'number');assert.equal(result.error,undefined);
});
import {createWorkerExit} from '../src/worker-fs-health.mjs';
test('stalled and controlled restart kill self after closing once; healthy stop exits normally',()=>{
 for(const [code,blocked,forced] of [[75,false,true],[0,true,true],[0,false,false]]){
  const calls=[];const finish=createWorkerExit({close:()=>calls.push('close'),blocked:()=>blocked,kill:(...args)=>calls.push(args),exit:n=>calls.push(['exit',n]),log:v=>calls.push(v),pid:123});
  finish.close();finish(code);assert.equal(calls.filter(v=>v==='close').length,1);assert.deepEqual(calls.at(-1),forced?[123,'SIGKILL']:['exit',code]);
 }
});
