/** No timer owns more than one socket. All elapsed deadlines use a monotonic clock. */
export class WorkerLink {
 constructor({clock=()=>performance.now(),wall=Date.now,close,limits={lastAckClose:-Infinity},log=()=>{}}){Object.assign(this,{clock,wall,close,limits,log});this.lastInbound=clock();this.pendingSince=null;this.opened=null;this.accepted=false;this.closing=false;}
 open(){this.opened=this.clock();this.connectedAt=this.wall();this.lastInbound=this.clock();}
 inbound(){this.lastInbound=this.clock();}
 registered(){this.accepted=true;}
 ack(){this.pendingSince=this.clock();}
 outbound(count){if(!count)this.pendingSince=null;else this.pendingSince??=this.clock();}
 tick(count){
  if(this.opened===null||this.closing)return;this.outbound(count);const now=this.clock();
  if(!this.accepted&&now-this.opened>=10000)return this.stop(4001,'register_timeout');
  if(now-this.lastInbound>=45000)return this.stop(4000,'silent');
  if(this.accepted&&count&&now-this.pendingSince>=60000){if(now-this.limits.lastAckClose>=600000){this.limits.lastAckClose=now;this.stop(4002,'ack_stall');}else if(!this.ackLogged){this.ackLogged=true;this.log('ack_stall_rate_limited');}}
 }
 stop(code,reason){if(this.closing)return;this.closing=true;this.close(code,reason);}
 view(count){return {connectedAt:this.connectedAt||null,msSinceInbound:Math.max(0,Math.round(this.clock()-this.lastInbound)),outbox:{count,oldestUnackedMs:count&&this.pendingSince!==null?Math.max(0,Math.round(this.clock()-this.pendingSince)):0}};}
}
export const registrationDecision=(old,now=Date.now())=>!old||old.readyState===3?null:old.readyState===2||now-(old.lastInboundAt??old.connectedAt??now)>=20000?1013:1008;
export const closeType=(code,reason)=>reason==='silent'||[1006,4000,4001,4002].includes(code)?'link':'closed';
/** SIGSTOP of Home must not immediately be mistaken for a failed independent SSH process. */
export class HomeLinkRecovery {
 constructor({admin,deviceFor,connection,clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}){Object.assign(this,{admin,deviceFor,connection,clock,setTimer,clearTimer});this.lastBeat=clock();this.suppressedUntil=0;this.offline=new Map();this.stable=new Map();}
 beat(){const now=this.clock();if(now-this.lastBeat>30000)this.suppressedUntil=now+60000;this.lastBeat=now;}
 suppressed(){if(this.clock()-this.lastBeat>30000)this.suppressedUntil=this.clock()+60000;return this.clock()<this.suppressedUntil;}
 repair(nodeId,socket,reason){
  const id=this.deviceFor(nodeId),child=id&&this.admin.tunnels.get(id);if(!child||(reason==='disconnected'?this.clock()-child.startedAt<60000:!(socket.connectedAt>child.startedAt)))return;
  if(reason!=='disconnected'&&this.suppressed())return;
  return this.admin.repairTunnel(id,{reason,child,needed:()=>{const current=this.connection(nodeId);return !current||current===socket&&(current.readyState!==1||this.clock()-current.lastInboundAt>=45000);}}).catch(error=>console.error('Tunnel repair:',error.message));
 }
 connected(nodeId,socket){this.clearTimer(this.offline.get(nodeId));this.offline.delete(nodeId);this.clearTimer(this.stable.get(nodeId));const child=this.admin.tunnels.get(this.deviceFor(nodeId));const timer=this.setTimer(()=>{this.stable.delete(nodeId);if(this.connection(nodeId)===socket&&socket.readyState===1&&this.admin.tunnels.get(this.deviceFor(nodeId))===child)this.admin.resetRepairs(this.deviceFor(nodeId));},300000);timer.unref?.();this.stable.set(nodeId,timer);}
 disconnected(nodeId,socket,code){
  this.clearTimer(this.stable.get(nodeId));this.stable.delete(nodeId);
  if([4000,4001].includes(code))void this.repair(nodeId,socket,`worker_${code}`);
  this.clearTimer(this.offline.get(nodeId));
  const retry=()=>{this.offline.delete(nodeId);if(this.connection(nodeId))return;const deviceId=this.deviceFor(nodeId);if(!deviceId)return;const child=this.admin.tunnels.get(deviceId);if(!child||this.clock()-child.startedAt<60000){schedule();return;}void this.repair(nodeId,socket,'disconnected');schedule();};
  const schedule=()=>{const timer=this.setTimer(retry,60000);timer.unref?.();this.offline.set(nodeId,timer);};schedule();
 }
 close(){for(const map of [this.offline,this.stable]){for(const timer of map.values())this.clearTimer(timer);map.clear();}}
}
export const workerSocketOptions=token=>({handshakeTimeout:10000,headers:{Authorization:`Bearer ${token}`},maxPayload:1024*1024});
export const currentSocketCallback=(socket,current,callback)=>(...args)=>socket===current()?callback(...args):undefined;
export function closeWorkerSocket(socket,code,reason,setTimer=setTimeout){socket.close(code,reason);return setTimer(()=>{if(socket.readyState!==3)socket.terminate();},2000);}
