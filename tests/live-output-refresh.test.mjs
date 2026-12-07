// A role's output steps no longer make every page re-read and redraw its whole state: Home announces which runs grew
// (run-output, coalesced over 100 ms) so pages fetch only those runs' events; usage samples wait for a slow re-read; real
// state changes still send "change" at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import net from 'node:net';
import WebSocket from 'ws';
import {Store} from '../src/store.mjs';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,what){const deadline=Date.now()+15000;while(Date.now()<deadline){if(await fn())return;await pause(25);}throw Error(`timed out: ${what}`);}

test('output steps announce their runs only; usage waits; other events still refresh at once',async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),data=await mkdtemp(join(tmpdir(),'xxxxx-live-'));
  const db=new Store(join(data,'home.sqlite')),token=randomUUID(),workerToken=randomUUID();let home,log='',ws,reader;
  t.after(async()=>{ws?.close();await reader?.cancel().catch(()=>{});if(home&&home.exitCode===null&&home.signalCode===null){home.kill('SIGTERM');await until(()=>home.exitCode!==null||home.signalCode!==null,'exit');}await rm(data,{recursive:true,force:true});});
  db.put('projects',{id:'p',name:'xxxxx',folderName:'xxxxx'});
  db.put('roles',{id:'a',projectId:'p',name:'xxxxx',enabled:true,nodeId:'n1',runtime:'claude',model:'xxxxx',mode:'workspace-write'});
  for(const id of ['r1','r2'])db.put('runs',{id,projectId:'p',roleId:'a',roleSnapshot:db.get('roles','a'),nodeId:'n1',status:'running',lastSeq:0,createdAt:new Date().toISOString()});
  db.close();
  const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const address=socket.address();await new Promise(r=>socket.close(r));const url=`http://${address.address}:${address.port}`;
  home=spawn(process.execPath,['src/home.mjs'],{cwd:root,env:{PATH:process.env.PATH,HOST:address.address,PORT:String(address.port),DATA_DIR:data,API_TOKEN:token,WORKER_TOKEN:workerToken,LANG:'en'},stdio:['ignore','pipe','pipe']});
  home.stdout.on('data',b=>log+=b);home.stderr.on('data',b=>log+=b);
  try{await until(async()=>{try{return (await fetch(url+'/healthz')).status===200;}catch{return false;}},'Home start');}catch(e){throw Error(e.message+' '+log);}
  // The page's live connection: every frame with its time.
  const frames=[];
  const response=await fetch(url+'/api/events',{headers:{Authorization:`Bearer ${token}`}});reader=response.body.getReader();
  void (async()=>{let buffer='';const decoder=new TextDecoder();for(;;){const {value,done}=await reader.read().catch(()=>({done:true}));if(done)return;buffer+=decoder.decode(value,{stream:true});
    let end;while((end=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,end);buffer=buffer.slice(end+2);const event=block.match(/^event: (.*)$/m)?.[1];if(event)frames.push({event,data:JSON.parse(block.match(/^data: (.*)$/m)?.[1]||'{}'),at:Date.now()});}}})();
  // A Worker that owns the runs.
  ws=new WebSocket(url.replace('http','ws')+'/worker',{headers:{Authorization:`Bearer ${workerToken}`}});
  const acks=new Set();let registered=false;
  ws.on('message',raw=>{const m=JSON.parse(raw);if(m.type==='registered')registered=true;if(m.type==='ack')acks.add(m.id);});
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  ws.send(JSON.stringify({type:'register',node:{id:'n1',name:'xxxxx',platform:'linux',capabilities:{}}}));
  await until(()=>registered,'registration');
  // Registration's own follow-up refresh comes about a second later; start once the connection has been quiet for 1.5 s.
  await until(()=>!frames.length||Date.now()-frames.at(-1).at>1500,'a quiet connection');
  let seq=0;const emit=(runId,type,payload={})=>{const id=randomUUID();ws.send(JSON.stringify({type:'event',event:{id,runId,seq:++seq,type,payload,createdAt:new Date().toISOString()}}));return id;};
  const settled=ids=>until(()=>ids.every(id=>acks.has(id)),'acks');

  await t.test('a burst of reply text, commentary, tool steps, logs and tasks is one run-output frame per 100 ms, and no change',async()=>{
    frames.length=0;
    const ids=[emit('r1','text',{text:'xxxxx'}),emit('r1','tool',{name:'Read'}),emit('r2','log',{text:'xxxxx'}),emit('r1','message',{text:'xxxxx'}),emit('r2','task',{id:'x',status:'running'}),emit('r2','text',{text:'xxxxx'})];
    await settled(ids);await pause(400);
    assert.deepEqual(frames.map(f=>f.event),['run-output'],JSON.stringify(frames));
    assert.deepEqual(frames[0].data.runs.sort((a,b)=>a.runId.localeCompare(b.runId)),[{runId:'r1',seq:4},{runId:'r2',seq:6}]);
  });
  await t.test('usage samples refresh once after 5 seconds, not at once',async()=>{
    frames.length=0;const sent=Date.now();
    await settled([emit('r1','context_usage',{usedTokens:1000,limitTokens:200000}),emit('r1','usage',{inputTokens:10,outputTokens:5}),emit('r1','context_usage',{usedTokens:1100,limitTokens:200000})]);
    await pause(600);
    assert.deepEqual(frames,[],'usage alone waits for the slow re-read');
    await until(()=>frames.length,'the slow re-read');
    assert.deepEqual(frames.map(f=>f.event),['change']);
    const waited=frames[0].at-sent;assert.ok(waited>=4500&&waited<6500,`about 5 s, got ${waited} ms`);
    await pause(700);assert.equal(frames.length,1,'one re-read for all of them');
  });
  await t.test('a real state change refreshes at once and covers a waiting usage refresh',async()=>{
    frames.length=0;
    await settled([emit('r1','context_usage',{usedTokens:1200,limitTokens:200000})]);
    const sent=Date.now();await settled([emit('r1','status',{status:'running'})]);
    await until(()=>frames.some(f=>f.event==='change'),'change after a status event');
    assert.ok(frames[0].at-sent<1000,`at once, got ${frames[0].at-sent} ms`);
    await pause(5600);
    assert.deepEqual(frames.map(f=>f.event),['change'],'the waiting usage refresh was covered');
  });
  await t.test('Home stored every step: the page reads them by run as before',async()=>{
    const r=await fetch(url+'/api/runs/r1/events?after=0',{headers:{Authorization:`Bearer ${token}`}});const body=await r.json();
    assert.deepEqual(body.events.map(e=>e.type),['text','tool','message','context_usage','usage','context_usage','context_usage','status']);
  });
});
