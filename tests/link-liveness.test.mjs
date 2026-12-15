import test from 'node:test';import assert from 'node:assert/strict';
import {WorkerLink,registrationDecision,closeType} from '../src/link-liveness.mjs';
test('silence closes with 4000; any inbound frame resets the deadline',()=>{let now=0;const closes=[];const link=new WorkerLink({clock:()=>now,close:(...args)=>closes.push(args)});link.open();link.registered();now=44000;link.inbound();now=88000;link.tick(0);assert.equal(closes.length,0);now=89000;link.tick(0);assert.equal(closes[0][0],4000);});
test('registration and acknowledgement deadlines have separate close codes',()=>{let now=0;const closes=[];const link=new WorkerLink({clock:()=>now,close:code=>closes.push(code)});link.open();now=10000;link.tick(0);assert.deepEqual(closes,[4001]);
 const ack=new WorkerLink({clock:()=>now,close:code=>closes.push(code)});ack.open();ack.registered();ack.tick(1);for(let i=0;i<4;i++){now+=15000;ack.inbound();ack.tick(1);}assert.equal(closes.at(-1),4002);
});
test('new registration must wait for closing or stale prior socket cleanup',()=>{assert.equal(registrationDecision({readyState:2,lastInboundAt:90},100),1013);assert.equal(registrationDecision({readyState:1,lastInboundAt:0},20000),1013);assert.equal(registrationDecision({readyState:1,lastInboundAt:99},100),1008);assert.equal(registrationDecision({readyState:3},100),null);});
test('close types keep graceful shutdown separate from uncertain connectivity',()=>{for(const n of [1006,4000,4001,4002])assert.equal(closeType(n),'link');for(const n of [1000,1001,1005])assert.equal(closeType(n),'closed');});
import {EventEmitter} from 'node:events';
import {DeviceAdmin} from '../src/device-admin.mjs';
import {DeviceTransportHome} from '../src/device-transport-home.mjs';
import {HomeLinkRecovery} from '../src/link-liveness.mjs';
import {inspectRunProgress} from '../src/run-monitor.mjs';
function fixture(t,{ignoreTerm=false}={}){
 const device={id:'d',nodeId:'n',homeUrl:'ws://127.0.0.1:14320/worker',host:'xxxxx',user:'xxxxx',port:22};const records=new Map([['devices:d',device]]);
 const db={get:(kind,id)=>records.get(`${kind}:${id}`),put:(kind,value)=>{records.set(`${kind}:${value.id}`,value);return value;},list:kind=>[...records].filter(([k])=>k.startsWith(kind+':')).map(([,v])=>v)};
 const children=[],spawns=[];let failed=0;
 const admin=new DeviceAdmin({db,credentials:{get:async()=>({keyPath:'xxxxx'})},change:()=>{},spawnProcess:(command,args)=>{spawns.push({command,args});const child=new EventEmitter();Object.assign(child,{pid:100+children.length,exitCode:null,signalCode:null,signals:[],kill(signal){this.signals.push(signal);if(ignoreTerm&&signal==='SIGTERM')return true;queueMicrotask(()=>{this.signalCode=signal;this.emit('close',null,signal);});return true;}});children.push(child);return child;},transport:{options:async()=>({args:[],route:'proxy'}),started:()=>{},failed:()=>failed++}});
 admin.stopTermMs=5;admin.stopKillMs=5;t.after(()=>admin.stopTunnels());return {admin,children,spawns,db,device,failed:()=>failed};
}
test('repairs serialize with ensure and reject an old generation',async t=>{
 const {admin,children,spawns,failed}=fixture(t);await admin.ensureTunnel('d');const old=children[0];
 await Promise.all([admin.repairTunnel('d',{child:old,reason:'silent'}),admin.ensureTunnel('d')]);assert.equal(children.length,2);assert.equal(failed(),1);assert.deepEqual(old.signals,['SIGTERM']);
 await admin.repairTunnel('d',{child:old,reason:'late'});assert.equal(children.length,2);assert.deepEqual(children[1].signals,[]);assert.ok(spawns[0].args.includes('ServerAliveInterval=10'));assert.ok(spawns[0].args.includes('Compression=yes'));
});
test('intentional settings restart never penalizes proxy; TERM escalates to KILL',async t=>{
 const {admin,children,failed}=fixture(t,{ignoreTerm:true});await admin.ensureTunnel('d');await admin.restartTunnel('d');assert.deepEqual(children[0].signals,['SIGTERM','SIGKILL']);assert.equal(failed(),0);assert.equal(children.length,2);
});
test('repair during backoff coalesces and revalidates need before killing',async t=>{
 const {admin,children}=fixture(t);await admin.ensureTunnel('d');admin.repairState.set('d',{count:1,nextAllowedAt:Date.now()+20});let needed=true;
 await admin.repairTunnel('d',{reason:'silent',needed:()=>needed});await admin.repairTunnel('d',{reason:'silent',needed:()=>needed});assert.equal(admin.repairTimers.size,1);needed=false;await new Promise(r=>setTimeout(r,40));assert.deepEqual(children[0].signals,[]);
});
test('failed proxy cooldown applies to both tunnel selection and probe',async t=>{
 const {admin,db}=fixture(t);db.put('deviceTransportSettings',{id:'d',enabled:true,revision:1,candidates:[{name:'proxy',port:12345}]});
 const transport=new DeviceTransportHome({db,admin,credentials:{get:async()=>({keyPath:'xxxxx'})},change:()=>{},portOpen:async()=>true,probe:async()=>assert.fail('cooling route must not be probed')});
 transport.routes.set('d','proxy');transport.failed('d','proxy');transport.routes.set('d','proxy');assert.equal((await transport.options('d')).route,'DIRECT');
 await assert.rejects(()=>transport.controller('d').probe('d',{name:'proxy',probePort:12345}),/transport_cooldown/);
});
test('Home repair triggers are generation-bound and suppressed after Home stalls',()=>{
 let now=1000,nextTimer=0;const timers=new Map(),repairs=[],child={startedAt:0},socket={connectedAt:1,lastInboundAt:1,readyState:3};
 const admin={tunnels:new Map([['d',child]]),repairTunnel:async(id,input)=>repairs.push(input.reason),resetRepairs:()=>{}};
 const health=new HomeLinkRecovery({admin,deviceFor:()=> 'd',connection:()=>null,clock:()=>now,setTimer:fn=>{timers.set(++nextTimer,fn);return nextTimer;},clearTimer:id=>timers.delete(id)});
 health.repair('n',socket,'silent');assert.deepEqual(repairs,['silent']);health.disconnected('n',socket,4002);assert.equal(repairs.length,1);
 now=61000;health.beat();health.disconnected('n',socket,4000);assert.equal(repairs.length,1);now=122000;health.beat();now=183000;health.lastBeat=now;health.suppressedUntil=0;health.disconnected('n',socket,4001);assert.equal(repairs.at(-1),'worker_4001');
 [...timers.values()].at(-1)();assert.equal(repairs.at(-1),'disconnected');health.close();
});
test('link alerts are stable within an episode and preserve normal shutdown wording',()=>{
 const alerts=new Map();let worker={lastDisconnectType:'link',lastInboundAt:12345};const db={activeRuns:()=>[{id:'r',nodeId:'n',projectId:'p'}],get:(kind,id)=>kind==='workers'?worker:alerts.get(id),put:(kind,v)=>alerts.set(v.id,v),openRunAlerts:()=>[]};
 assert.equal(inspectRunProgress(db,()=>false),true);const first=alerts.get('r');assert.match(first.reason,/unconfirmed/);assert.equal(inspectRunProgress(db,()=>false),false);
 worker={lastDisconnectType:'closed'};inspectRunProgress(db,()=>false);assert.match(alerts.get('r').reason,/offline/);
});
test('ack deadline resets on progress and empty outbox; close limit survives reconnect',()=>{
 let now=0;const limits={lastAckClose:-Infinity},closed=[];const make=()=>{const link=new WorkerLink({clock:()=>now,limits,close:code=>closed.push(code)});link.open();link.registered();return link;};
 let link=make();link.outbound(1);now=59000;link.inbound();link.ack();link.tick(1);assert.equal(closed.length,0);now=118000;link.inbound();link.tick(0);now=200000;link.inbound();link.tick(1);assert.equal(closed.length,0);now=260000;link.inbound();link.tick(1);assert.deepEqual(closed,[4002]);
 link=make();link.outbound(1);now+=60000;link.inbound();link.tick(1);assert.equal(closed.length,1);now+=600000;link.inbound();link.tick(1);assert.equal(closed.length,2);
});
test('manual reconnect takes route-change through spawn in one lock without self-deadlock',async t=>{
 const {admin,children}=fixture(t);await admin.ensureTunnel('d');const oldConnection={id:'old',heartbeatAt:0};
 admin.reconnectContext={hold:()=>{},assertIdle:()=>{},connection:()=>children.length>1?{id:'new',heartbeatAt:Date.now()+1}:oldConnection,timeoutMs:50,pollMs:1};admin.ssh=async()=>({idle:true,nodeId:'n'});
 let releaseBefore,entered;const ready=new Promise(r=>entered=r);const reconnect=admin.reconnect('d',{before:async()=>{entered();await new Promise(r=>releaseBefore=r);}});await ready;const ensure=admin.ensureTunnel('d');await Promise.resolve();assert.equal(children.length,1);releaseBefore();await Promise.all([reconnect,ensure]);assert.equal(children.length,2);assert.equal(admin.reconnectStatus('d').phase,'recovered');
});
test('unreapable child is restored with intentional cleared after manual failure',async t=>{
 const {admin,children}=fixture(t);await admin.ensureTunnel('d');children[0].kill=()=>true;
 admin.reconnectContext={hold:()=>{},assertIdle:()=>{},connection:()=>null};admin.ssh=async()=>({idle:true,nodeId:'n'});
 await assert.rejects(()=>admin.reconnect('d'));assert.equal(admin.tunnels.get('d'),children[0]);assert.equal(children[0].intentional,false);
});
test('manual heartbeat failure rolls back under the same lock and reaps replacement',async t=>{
 const {admin,children,failed}=fixture(t);await admin.ensureTunnel('d');let rolled=false;
 admin.reconnectContext={hold:()=>{},assertIdle:()=>{},connection:()=>null,timeoutMs:2,pollMs:1};admin.ssh=async()=>({idle:true,nodeId:'n'});
 await assert.rejects(()=>admin.reconnect('d',{before:async()=>{},rollback:async()=>{rolled=true;}}));assert.equal(rolled,true);assert.equal(children.length,3);assert.deepEqual(children[1].signals,['SIGTERM']);assert.equal(failed(),0);
});
test('quick child exits increase retry delay and long-lived children reset it',async t=>{
 const {admin,children}=fixture(t);admin.tunnelRestartMs=1000;
 for(let i=0;i<3;i++){await admin.ensureTunnel('d');const child=children.at(-1);child.emit('close',1);assert.equal(admin.tunnelTimers.get('d')._idleTimeout,1000*2**i);clearTimeout(admin.tunnelTimers.get('d'));}
 await admin.ensureTunnel('d');children.at(-1).startedAt=Date.now()-61000;children.at(-1).emit('close',1);assert.equal(admin.tunnelTimers.get('d')._idleTimeout,1000);
});
import {workerSocketOptions,currentSocketCallback,closeWorkerSocket} from '../src/link-liveness.mjs';
test('handshake has a bound and graceful close escalates only after two seconds',()=>{
 assert.equal(workerSocketOptions('test').handshakeTimeout,10000);let timer,delay,kills=0;const socket={readyState:2,close:()=>{},terminate:()=>kills++};closeWorkerSocket(socket,4000,'silent',(fn,ms)=>{timer=fn;delay=ms;});assert.equal(delay,2000);assert.equal(kills,0);timer();assert.equal(kills,1);socket.readyState=3;timer();assert.equal(kills,1);
});
test('late socket callbacks cannot mutate the current connection',()=>{
 const old={},replacement={};let current=old,mutations=0;const callback=currentSocketCallback(old,()=>current,()=>mutations++);callback();current=replacement;callback();assert.equal(mutations,1);
});
test('five minutes registered resets only the matching current tunnel generation',()=>{
 let callback,currentSocket,reset=0;const child={},admin={tunnels:new Map([['d',child]]),resetRepairs:()=>reset++};const health=new HomeLinkRecovery({admin,deviceFor:()=> 'd',connection:()=>currentSocket,setTimer:(fn,ms)=>{assert.equal(ms,300000);callback=fn;return 1;},clearTimer:()=>{}});
 currentSocket={readyState:1};health.connected('n',currentSocket);callback();assert.equal(reset,1);health.connected('n',currentSocket);admin.tunnels.set('d',{});callback();assert.equal(reset,1);
});
test('disconnected recovery repeats for replacement tunnels and stops on reconnect or removal',async()=>{
 let now=100000,current=null,id=0,deviceId='d';const timers=new Map(),repairs=[];
 const socket={connectedAt:1},admin={tunnels:new Map([['d',{startedAt:90000}]]),resetRepairs:()=>{},repairTunnel:async(d,input)=>{repairs.push(input);admin.tunnels.set(d,{startedAt:now});}};
 const health=new HomeLinkRecovery({admin,deviceFor:()=> deviceId,connection:()=>current,clock:()=>now,setTimer:fn=>{timers.set(++id,fn);return id;},clearTimer:key=>timers.delete(key)});
 const tick=()=>{const [key,fn]=timers.entries().next().value;timers.delete(key);fn();};
 health.disconnected('n',socket,1006);now+=60000;tick();assert.equal(repairs.length,1);assert.equal(repairs[0].reason,'disconnected');assert.equal(timers.size,1);
 now+=60000;tick();assert.equal(repairs.length,2);assert.equal(timers.size,1);
 current={readyState:1};health.connected('n',current);assert.equal(health.offline.size,0);health.close();current=null;
 health.disconnected('n',socket,1006);admin.tunnels.delete('d');now+=60000;tick();assert.equal(timers.size,1);deviceId=null;now+=60000;tick();assert.equal(timers.size,0);
});
test('repeated offline repair requests during backoff coalesce without stopping the new child',async t=>{
 const {admin,children}=fixture(t);await admin.ensureTunnel('d');const child=children[0];child.startedAt=Date.now()-120000;
 admin.repairState.set('d',{count:2,nextAllowedAt:Date.now()+60000});
 const health=new HomeLinkRecovery({admin,deviceFor:()=> 'd',connection:()=>null});
 await health.repair('n',{connectedAt:1},'disconnected');await health.repair('n',{connectedAt:1},'disconnected');
 assert.equal(admin.repairTimers.size,1);assert.deepEqual(child.signals,[]);health.close();
});
