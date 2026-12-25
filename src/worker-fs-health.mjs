import {stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

export const fsFenced=health=>['stalled','restart_pending'].includes(health?.state);
// Shared admission classification: control/ack/stop paths remain available while disk work is fenced.
export const fileQuery=action=>!['native_takeover_state','media_rate','cli_capacity','native_turn_stop','terminal_stop','terminal_release','native_takeover_release','native_agent_switch_state','media_stream_cancel','cli_session_stop','queue_verification','folder_grant_cancel','run_processes'].includes(action);
export function restartAllowed({env=process.env,ppid=process.ppid,history=[],now=Date.now()}={}){
 const recent=history.filter(t=>Number.isFinite(t)&&now-t<6*3600000&&t<=now);
 const managed=env.WORKER_FS_STALL_RESTART==='1'||ppid===1&&Boolean(env.INVOCATION_ID||env.XPC_SERVICE_NAME&&env.XPC_SERVICE_NAME!=='0');
 return {allowed:env.WORKER_FS_STALL_RESTART!=='0'&&managed&&recent.length<3,reason:env.WORKER_FS_STALL_RESTART==='0'?'disabled':!managed?'unmanaged':recent.length>=3?'restart_limit':null,recent};
}
export function restartIdle(s){return ['sessions','compacting','native','nativeOutbox','organizers','sideAsks','terminals','operations'].every(k=>s[k]===0)&&(!s.connected||!s.outbox||s.outboxWaitMs>=60000);}
/** Single outstanding syscall; its completion, never a timeout race, releases the probe slot. */
export class WorkerFsHealth {
 constructor({directory,probe=()=>stat(directory),clock=()=>performance.now(),wall=()=>Date.now(),changed=()=>{},pending=()=>[],helper=()=>runHealthChild(['stat',directory],5000),diagnose=()=>Promise.resolve(null)}){
  Object.assign(this,{probe,clock,wall,changed,pending,helper,diagnose});this.state='ok';this.next=0;this.flight=null;this.generation=0;
 }
 snapshot(){return {state:this.state,since:this.since||null,pending:this.pending(),helper:this.helperResult||null,evidence:this.evidence||null,restart:this.restart||null};}
 notify(){this.changed(this.snapshot());}
 tick(){
  const now=this.clock();
  if(this.flight!==null){
   if(this.state==='ok'&&now-this.flight>=20000){this.state='stalled';this.since=this.wall();this.stalledAt=now;const generation=++this.generation;this.notify();void this.helper().then(result=>{if(generation===this.generation){this.helperResult=result;this.notify();}},()=>{});}
   if(this.state==='stalled'&&!this.collecting&&now-this.stalledAt>=60000){this.collecting=true;const generation=this.generation;void this.diagnose(this.snapshot()).catch(error=>({error:error.message})).then(evidence=>{this.evidence=evidence;if(generation!==this.generation){this.notify();return;}this.state='restart_pending';this.restartAt=this.clock();this.notify();});}
   return;
  }
  if(now<this.next)return;this.flight=now;this.next=now+15000;
  void Promise.resolve().then(this.probe).then(()=>this.settled(),()=>this.settled());
 }
 settled(){this.flight=null;if(this.state!=='ok'){this.generation++;this.state='ok';this.since=null;this.collecting=false;this.restart=null;this.notify();}}
 start(){this.tick();this.timer=setInterval(()=>this.tick(),1000);this.timer.unref();}
 close(){clearInterval(this.timer);this.generation++;}
}
/** Helpers have a separate libuv pool; neither output nor timeout cleanup needs parent filesystem I/O. */
export function runHealthChild(args,timeoutMs=30000){
 return new Promise(resolve=>{
  const start=performance.now(),child=spawn(process.execPath,[fileURLToPath(new URL('./worker-fs-diagnostics.mjs',import.meta.url)),...args],{detached:process.platform!=='win32',stdio:['ignore','pipe','ignore']});
  let output='',done=false;const finish=result=>{if(done)return;done=true;clearTimeout(timer);resolve(result);};
  const timer=setTimeout(()=>{try{process.kill(process.platform==='win32'?child.pid:-child.pid,'SIGKILL');}catch{}finish({helperTimeout:true});},timeoutMs);
  child.stdout.on('data',b=>{if(output.length<4096)output+=b.toString();});
  child.on('error',e=>finish({error:e.message}));child.on('close',code=>finish(code===0?{helperStatMs:Math.round(performance.now()-start),...(args[0]==='collect'?{path:args[1]}:{})}:{error:`helper_exit_${code}`}));
 });
}
export async function collectFsEvidence(data,pending){const path=join(data,'diagnostics',`fs-stall-${new Date().toISOString().replace(/[:.]/g,'-')}`);return {...await runHealthChild(['collect',path,String(process.pid),JSON.stringify(pending)]),path};}
/** Socket-local fence; a fresh connection must never inherit an old connection's admission state. */
export function updateFsHealth(socket,health,{persist=()=>{},changed=()=>{},dispatch=()=>{},schedule=()=>{},capacity=()=>{}}={}){
 if(!health||!['ok','stalled','restart_pending'].includes(health.state))return;
 const was=fsFenced(socket.fsHealth),previous=JSON.stringify(socket.fsHealth);socket.fsHealth=health;persist(health);
 if(previous!==JSON.stringify(health))changed();
 if(was&&!fsFenced(health)){dispatch();schedule();capacity();}
}
/** Arm only during shutdown. The extra five seconds cover native teardown after the JS deadline. */
export function armWorkerExitGuard(){
 if(process.platform==='win32')return; // Native Windows does not reparent orphan processes. WSL runs the POSIX path.
 const failed=error=>console.error(JSON.stringify({event:'worker_exit_guard_failed',pid:process.pid,code:error.code}));
 try{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./worker-exit-guard.mjs',import.meta.url)),String(process.pid)],
   {detached:true,stdio:['ignore','ignore','inherit'],env:{}});
  child.once('error',failed);
  child.once('exit',(code,signal)=>{if(code!==0)failed({code:signal||code});});
  child.unref();
 }catch(error){failed(error);}
}
/** Fence admissions before cleanup. The timer and a late cleanup must not finish twice. */
export function boundedShutdown({refuse,cleanup,exit,code=0,setTimer=setTimeout,clearTimer=clearTimeout}){
 refuse();
 let finished=false;
 const finish=()=>{if(finished)return;finished=true;clearTimer(timer);exit(code);};
 const timer=setTimer(finish,15000);
 return Promise.resolve().then(cleanup).catch(()=>{}).then(finish);
}
/** process.exit joins libuv workers and can block forever on a stuck filesystem call. */
export function createWorkerExit({close,blocked,kill=(pid,signal)=>process.kill(pid,signal),exit=code=>process.exit(code),log=value=>console.error(JSON.stringify(value)),pid=process.pid}){
 let closed=false;
 const closeOnce=()=>{if(closed)return;closed=true;close();};
 const finish=code=>{if(code===75||blocked()){log({event:'worker_forced_exit',code,signal:'SIGKILL'});try{closeOnce();}finally{kill(pid,'SIGKILL');}}else exit(code);};
 finish.close=closeOnce;return finish;
}
