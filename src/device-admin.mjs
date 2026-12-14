import { spawn } from 'node:child_process';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { desktopTunnelSpec, normalizeDesktopConfig, probeExistingDesktopTunnel } from './remote-desktop.mjs';
import { tr } from './i18n.mjs';
import { switchSettled } from './role-switch-policy.mjs';
import {createBuildManifest} from './software-version.mjs';
import {remoteReconnectProbe} from './device-reconnect.mjs';

/** Probes only the local loopback listener and never touches the public desktop port. */
function localPortOpen(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/** Fixed commands run over SSH; the password is passed through the askpass environment and never enters arguments or public records. */
export class DeviceAdmin {
  constructor({ db, credentials, base, data, workerToken, change, homePort, online = () => false, spawnProcess = spawn, tunnelRestartMs = 5000, hostPlatform = process.platform, probePort = localPortOpen, probeExistingTunnel = probeExistingDesktopTunnel, reconnect = null, transport = null }) {
    Object.assign(this, { db, credentials, base, data, workerToken, change, online, spawnProcess, tunnelRestartMs, hostPlatform, probePort, probeExistingTunnel });
    this.homePort = Number(homePort || process.env.PORT || 4317);
    this.running = new Set();
    this.tunnels = new Map();
    this.tunnelTimers = new Map();
    this.desktopTunnels = new Map();
    this.stoppingTunnels = false;
    this.reconnectContext = reconnect;
    this.reconnections = new Map();
    this.transport = transport;
    this.tunnelLocks=new Map();this.repairs=new Map();this.repairTimers=new Map();this.repairState=new Map();this.tunnelStats=new Map();this.fastExits=new Map();
  }

  /** A loopback Home address means the Worker relies on reverse SSH forwarding; other directly reachable addresses are not taken over. */
  tunnelSpec(device, credential, transportOptions = []) {
    let url;
    try { url = new URL(device?.homeUrl); } catch { return null; }
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !credential?.keyPath) return null;
    const remotePort = Number(url.port || (url.protocol === 'wss:' ? 443 : 80));
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) return null;
    return {
      command: 'ssh',
      args: [
        ...transportOptions,
        // Match the probes: an existing SSH master must not bypass the selected route.
        '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
        '-NT', '-p', String(device.port), '-i', credential.keyPath,
        '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=10',
        '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10',
        // The Worker link, file sync and wb calls share this one connection; their JSON compresses 3-4x, which on a slow,
        // lossy cross-border link with a tiny congestion window is the difference between waiting and not.
        '-o', 'Compression=yes',
        '-R', `${url.hostname}:${remotePort}:127.0.0.1:${this.homePort}`,
        `${device.user}@${device.host}`,
      ],
    };
  }

  #locked(id,operation){
    const previous=this.tunnelLocks.get(id)||Promise.resolve(),next=previous.catch(()=>{}).then(operation);
    this.tunnelLocks.set(id,next);void next.finally(()=>{if(this.tunnelLocks.get(id)===next)this.tunnelLocks.delete(id);}).catch(()=>{});return next;
  }
  ensureTunnel(id){return this.#locked(id,()=>this.#spawnTunnelLocked(id));}
  async #spawnTunnelLocked(id) {
    if (this.stoppingTunnels || this.tunnels.has(id)) return false;
    const device = this.db.get('devices', id);
    if (!device) return false;
    const route = await this.transport?.options(id);
    const spec = this.tunnelSpec(device, await this.credentials.get(id), route?.args || []);
    if (!spec || this.stoppingTunnels || this.tunnels.has(id) || !this.db.get('devices',id)) return false;
    const timer = this.tunnelTimers.get(id);
    if (timer) { clearTimeout(timer); this.tunnelTimers.delete(id); }
    const child = this.spawnProcess(spec.command, spec.args, { env: process.env, stdio: 'ignore' });
    child.route=route?.route||'DIRECT';child.startedAt=Date.now();child.intentional=false;
    this.tunnels.set(id, child);
    console.info(JSON.stringify({event:'tunnel_started',id,route:child.route,pid:child.pid}));this.change();
    this.transport?.started(id,route?.route || 'DIRECT');
    let exited=false;
    const restart = (code,signal) => {
      if(exited)return;exited=true;
      const stats=this.tunnelStats.get(id)||{};this.tunnelStats.set(id,{...stats,exitCount:(stats.exitCount||0)+1,lastExit:{code:typeof code==='number'?code:null,signal:signal||null,at:Date.now()}});
      console.info(JSON.stringify({event:'tunnel_exit',id,route:child.route,intentional:child.intentional}));this.change();
      if(!child.intentional&&child.route!=='DIRECT')this.transport?.failed?.(id,child.route);
      if (this.tunnels.get(id) !== child) return;
      this.tunnels.delete(id);
      if (this.stoppingTunnels||child.intentional) return;
      const age=Date.now()-child.startedAt,previous=this.fastExits.get(id)||0;
      const count=age<20000?previous+1:age>60000?0:previous;this.fastExits.set(id,count);
      const delay=this.tunnelRestartMs*Math.min(6,2**Math.max(0,count-1));
      const next=setTimeout(()=>{this.tunnelTimers.delete(id);void this.ensureTunnel(id).catch(error=>console.error('Tunnel restart:',error.message));},delay);
      next.unref?.();this.tunnelTimers.set(id,next);
    };
    child.once('error', restart);
    child.once('close', restart);
    return true;
  }

  async startTunnels() {
    this.stoppingTunnels = false;
    await Promise.all(this.db.list('devices').map(device => this.ensureTunnel(device.id)));
  }

  /** Forget only a disconnected, settled device. A tombstone prevents its old Worker from silently registering again. */
  remove(input){const id=input.deviceId||this.db.list('devices').find(d=>d.nodeId===input.nodeId)?.id||input.nodeId;return this.#locked(id,()=>this.#removeLocked(input));}
  async #removeLocked({deviceId, nodeId}) {
    const device=deviceId?this.db.get('devices',deviceId):this.db.list('devices').find(d=>d.nodeId===nodeId);
    const prior=this.db.list('removedDevices').find(d=>deviceId?d.device?.id===deviceId:d.id===nodeId);
    nodeId=device?.nodeId||nodeId||prior?.id;
    const worker=nodeId?this.db.get('workers',nodeId):null;
    if(!device&&!worker){
      if(!prior)throw new Error(tr('deviceAdmin.deviceNotFound'));
      if(prior.device)await this.credentials.remove(prior.device.id);
      return {deleted:true,nodeId:prior.id};
    }
    if(this.online(nodeId))throw new Error(tr('deviceAdmin.disconnectBeforeDelete'));
    const taskNode=t=>t.executionBinding?.role?.nodeId||t.roleSnapshot?.nodeId||this.db.get('roles',t.assignedRoleId||t.roleId)?.nodeId;
    const busy=(device&&this.running.has(device.id))||this.db.activeRuns(nodeId).length
      ||this.db.chatTasks().some(t=>taskNode(t)===nodeId)
      ||this.db.list('terminalSessions').some(s=>s.nodeId===nodeId&&!['released','cancelled'].includes(s.status))
      ||this.db.list('roleSwitches').some(s=>s.nodeId===nodeId&&(!switchSettled(s)||!s.steps?.released))
      ||this.db.listSourceSyncCommands({nodeId,pending:true}).length
      ||(worker?.warmSessions||[]).length||Number(worker?.organizerBusy)>0
      ||Object.values(worker?.cliUsage||{}).some(v=>typeof v==='number'&&v>0);
    if(busy)throw new Error(tr('deviceAdmin.unfinishedWorkBeforeDelete'));
    if(device&&this.desktopTunnels.has(device.id))throw new Error(tr('deviceAdmin.desktopBeforeDelete'));
    if(device){
      const timer=this.tunnelTimers.get(device.id);if(timer)clearTimeout(timer);this.tunnelTimers.delete(device.id);
      const tunnel=this.tunnels.get(device.id);this.tunnels.delete(device.id);if(tunnel){tunnel.intentional=true;try{await this.#stopTunnelChildLocked(tunnel);}catch(error){tunnel.intentional=false;this.tunnels.set(device.id,tunnel);throw error;}}
    }
    this.db.transaction(()=>{
      this.db.put('removedDevices',{id:nodeId,deletedAt:new Date().toISOString(),device:device||null,worker:worker||null,config:this.db.get('workerConfigs',nodeId)||null});
      if(device)this.db.remove('devices',device.id);
      this.db.remove('workers',nodeId);this.db.remove('workerConfigs',nodeId);
    });
    this.change();
    if(device)await this.credentials.remove(device.id);
    return {deleted:true,nodeId};
  }

  /** Keep the reported runtime and native history for diagnosis; suppress only this unavailable catalog entry. */
  removeRuntime(nodeId,runtimeType) {
    const worker=this.db.get('workers',nodeId),runtime=worker?.runtimes?.find(r=>r.type===runtimeType);
    if(!worker||!runtime)throw new Error(tr('deviceAdmin.runtimeNotFound'));
    if(runtime.available)throw new Error(tr('deviceAdmin.onlyUnavailableRuntime'));
    const config=this.db.get('workerConfigs',nodeId)||{id:nodeId};
    const hiddenRuntimes=[...new Set([...(config.hiddenRuntimes||[]),runtimeType])];
    this.db.put('workerConfigs',{...config,hiddenRuntimes});this.change();
    return {deleted:true,nodeId,runtime:runtimeType};
  }

  async #stopTunnelChildLocked(child){
    if(!child||child.exitCode!=null||child.signalCode!=null)return;
    const wait=(signal,ms)=>new Promise(resolve=>{let timer;const done=()=>{clearTimeout(timer);child.removeListener('close',done);resolve(true);};child.once('close',done);timer=setTimeout(()=>{child.removeListener('close',done);resolve(false);},ms);try{child.kill(signal);}catch{clearTimeout(timer);child.removeListener('close',done);resolve(false);}});
    if(await wait('SIGTERM',this.stopTermMs??5000))return;
    if(await wait('SIGKILL',this.stopKillMs??2000))return;
    throw new Error(tr('deviceAdmin.reconnectExitTimeout'));
  }
  restartTunnel(id){return this.#locked(id,async()=>{
    const child=this.tunnels.get(id);this.tunnels.delete(id);
    if(child){child.intentional=true;try{await this.#stopTunnelChildLocked(child);}catch(error){child.intentional=false;this.tunnels.set(id,child);throw error;}}
    clearTimeout(this.tunnelTimers.get(id));this.tunnelTimers.delete(id);
    if(!this.stoppingTunnels)return this.#spawnTunnelLocked(id);
  });}
  #retryUnavailable(id){
    if(this.stoppingTunnels||!this.db.get('devices',id)||this.tunnelTimers.has(id))return;
    const timer=setTimeout(()=>{this.tunnelTimers.delete(id);void this.ensureTunnel(id).then(()=>{if(!this.tunnels.has(id))this.#retryUnavailable(id);},()=>this.#retryUnavailable(id));},300000);
    timer.unref?.();this.tunnelTimers.set(id,timer);
  }
  resetRepairs(id){const state=this.repairState.get(id);if(state){this.repairState.set(id,{...state,count:0,nextAllowedAt:0});this.change();}}
  tunnelView(id){const child=this.tunnels.get(id);return {route:child?.route||null,pid:child?.pid||null,startedAt:child?.startedAt||null,...this.tunnelStats.get(id),...this.repairState.get(id)};}
  repairTunnel(id,{reason,child=this.tunnels.get(id),needed=()=>true}={}){
    if(this.repairs.has(id))return this.repairs.get(id);
    if(!child||this.running.has(id)||this.stoppingTunnels)return Promise.resolve(false);
    const state=this.repairState.get(id)||{count:0,nextAllowedAt:0};
    if(Date.now()<state.nextAllowedAt){
      if(!this.repairTimers.has(id)){const timer=setTimeout(()=>{this.repairTimers.delete(id);if(this.tunnels.get(id)===child&&needed())void this.repairTunnel(id,{reason,child,needed}).catch(error=>console.error('Tunnel repair:',error.message));},state.nextAllowedAt-Date.now());timer.unref?.();this.repairTimers.set(id,timer);}return Promise.resolve(false);
    }
    const repair=this.#locked(id,async()=>{
      if(this.tunnels.get(id)!==child||this.running.has(id)||this.stoppingTunnels||!needed())return false;
      const count=state.count+1,delay=[30000,60000,120000,300000][Math.min(count-1,3)]*(0.8+Math.random()*0.4);
      this.repairState.set(id,{count,nextAllowedAt:Date.now()+delay,lastReason:reason,lastRepairAt:Date.now()});
      const stats=this.tunnelStats.get(id)||{};this.tunnelStats.set(id,{...stats,repairCount:(stats.repairCount||0)+1});
      console.info(JSON.stringify({event:'tunnel_repair',id,reason,route:child.route}));this.change();
      if(child.route!=='DIRECT')this.transport?.failed?.(id,child.route);
      this.tunnels.delete(id);child.intentional=true;
      try{await this.#stopTunnelChildLocked(child);}catch(error){child.intentional=false;this.tunnels.set(id,child);throw error;}
      try{const started=await this.#spawnTunnelLocked(id);if(!started)this.#retryUnavailable(id);return started;}catch(error){this.#retryUnavailable(id);throw error;}
    });
    this.repairs.set(id,repair);void repair.finally(()=>this.repairs.delete(id)).catch(()=>{});return repair;
  }

  reconnectStatus(id) {
    if(!this.db.get('devices',id))throw new Error(tr('deviceAdmin.deviceNotFound'));
    return this.reconnections.get(id)||{phase:'idle'};
  }

  /** Human recovery owns only Home's reverse tunnel. Admission stays fenced until a new Worker heartbeat or a bounded failure. */
  async reconnect(id, {before = null, rollback = null} = {}) {
    const d=this.db.get('devices',id),context=this.reconnectContext;
    if(!d)throw new Error(tr('deviceAdmin.deviceNotFound'));
    if(!context||this.stoppingTunnels)throw new Error(tr('deviceAdmin.reconnectUnsupported'));
    if(this.running.has(id))throw new Error(tr('deviceAdmin.reconnectBusy'));
    const fingerprint=JSON.stringify([d.nodeId,d.host,d.port,d.user,d.homeUrl]);
    const update=(phase,error)=>{const value={phase,updatedAt:new Date().toISOString(),...(error?{error}:{})};this.reconnections.set(id,value);this.change();return value;};
    const unchanged=()=>{const v=this.db.get('devices',id);if(!v||fingerprint!==JSON.stringify([v.nodeId,v.host,v.port,v.user,v.homeUrl])||this.stoppingTunnels)throw new Error(tr('deviceAdmin.reconnectChanged'));};
    const originalTunnel=this.tunnels.get(id);let prepared=false;
    this.running.add(id);context.hold(d.nodeId,true);update('checking');
    try {
      context.assertIdle(d.nodeId);
      const secret=await this.credentials.get(id);
      if(!this.tunnelSpec(d,secret))throw new Error(tr('deviceAdmin.reconnectUnsupported'));
      const result=await this.ssh(d,`console.log(JSON.stringify(await (${remoteReconnectProbe.toString()})(${JSON.stringify(d.nodeId)})));`,15000);
      if(result?.idle!==true||result.nodeId!==d.nodeId)throw new Error(tr('deviceAdmin.reconnectUnverified'));
      unchanged();context.assertIdle(d.nodeId);
      let previous,started;
      await this.#locked(id,async()=>{
        unchanged();context.assertIdle(d.nodeId);
        if(before){prepared=true;await before();unchanged();context.assertIdle(d.nodeId);}
        previous=context.connection(d.nodeId);started=Date.now();const child=this.tunnels.get(id);
        update('reconnecting');clearTimeout(this.tunnelTimers.get(id));this.tunnelTimers.delete(id);
        this.tunnels.delete(id);
        if(child){child.intentional=true;try{await this.#stopTunnelChildLocked(child);}catch(error){child.intentional=false;this.tunnels.set(id,child);throw error;}}
        unchanged();await this.#spawnTunnelLocked(id);update('waiting');
      });
      const deadline=Date.now()+(context.timeoutMs??45000);
      while(Date.now()<deadline) {
        unchanged();const next=context.connection(d.nodeId);
        if(next&&next.id!==previous?.id&&next.heartbeatAt>started)return update('recovered');
        await new Promise(resolve=>setTimeout(resolve,context.pollMs??250));
      }
      throw new Error(tr('deviceAdmin.reconnectHeartbeatTimeout'));
    } catch(error) {
      if(prepared&&rollback){
        try {
          await this.#locked(id,async()=>{
            await rollback();
            const replacement=this.tunnels.get(id);
            if(replacement&&replacement!==originalTunnel){this.tunnels.delete(id);replacement.intentional=true;try{await this.#stopTunnelChildLocked(replacement);}catch(error){replacement.intentional=false;this.tunnels.set(id,replacement);throw error;}}
            if(!this.stoppingTunnels&&!this.tunnels.has(id))await this.#spawnTunnelLocked(id);
          });
        } catch {update('failed','transport_rollback_failed');throw new Error('transport_rollback_failed');}
      }
      update('failed',error.message);throw error;
    }
    finally {this.running.delete(id);context.hold(d.nodeId,false);this.change();}
  }

  stopTunnels() {
    this.stoppingTunnels = true;
    for(const timer of this.repairTimers.values())clearTimeout(timer);this.repairTimers.clear();
    for (const timer of this.tunnelTimers.values()) clearTimeout(timer);
    this.tunnelTimers.clear();
    const children = [...this.tunnels.values()];
    this.tunnels.clear();
    for (const child of children) { child.intentional=true;try { child.kill('SIGTERM'); } catch {} }
    for (const child of this.desktopTunnels.values()) { if (!child.external) try { child.kill('SIGTERM'); } catch {} }
    this.desktopTunnels.clear();
  }

  /** Check remote xrdp first, then create a dedicated forward or verify an existing one without taking ownership. */
  async prepareDesktop(id) {
    if (this.hostPlatform !== 'darwin') throw new Error(tr('deviceAdmin.oneClickRemoteDesktopOnly'));
    const device = this.db.get('devices', id);
    if (!device) throw new Error(tr('deviceAdmin.deviceNotFound'));
    const config = normalizeDesktopConfig(device);
    if (!config) throw new Error(tr('deviceAdmin.configureRemoteDesktopUserIn'));
    const credential = await this.credentials.get(id);
    if (!credential?.keyPath) throw new Error(tr('deviceAdmin.oneClickRemoteDesktopNeeds'));
    const remote = await this.ssh(device, `import {connect} from 'node:net';
const socket=connect({host:'127.0.0.1',port:${config.desktopPort}});
const finish=ready=>{socket.destroy();console.log(JSON.stringify({ready}));};
socket.setTimeout(3000);socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.once('timeout',()=>finish(false));`, 15000);
    if (!remote.ready) throw new Error(tr('deviceAdmin.serverXrdpNotListeningOn', { desktopPort: config.desktopPort }));
    let tunnel = this.desktopTunnels.get(id);
    if (tunnel?.external && (await this.probeExistingTunnel(device))?.pid !== tunnel.pid) {
      this.desktopTunnels.delete(id); tunnel = null;
    }
    if (tunnel && (tunnel.exitCode !== null || !(await this.probePort(config.desktopLocalPort)))) {
      this.desktopTunnels.delete(id);
      if (!tunnel.external) try { tunnel.kill('SIGTERM'); } catch {}
      tunnel = null;
    }
    if (!tunnel) {
      if (await this.probePort(config.desktopLocalPort)) {
        const existing = await this.probeExistingTunnel(device);
        if (!existing) throw new Error(tr('deviceAdmin.localPortInUseBy', { desktopLocalPort: config.desktopLocalPort }));
        if(!this.db.get('devices',id))throw new Error(tr('deviceAdmin.deviceNotFound'));
        // The operator's existing forward may also carry other services; reuse it but never stop it on Home exit or device edits.
        this.desktopTunnels.set(id, {...existing, external:true, exitCode:null});
        return {localPort:config.desktopLocalPort, deviceName:device.name};
      }
      const spec = desktopTunnelSpec(device, credential.keyPath);
      if(!this.db.get('devices',id))throw new Error(tr('deviceAdmin.deviceNotFound'));
      tunnel = this.spawnProcess(spec.command, spec.args, { stdio: 'ignore' });
      this.desktopTunnels.set(id, tunnel);
      let exited = false;
      const clear = () => { exited = true; if (this.desktopTunnels.get(id) === tunnel) this.desktopTunnels.delete(id); };
      tunnel.once('error', clear);
      tunnel.once('close', clear);
      let ready = false;
      for (let attempt = 0; attempt < 20 && !exited; attempt++) {
        if (await this.probePort(config.desktopLocalPort)) { ready = true; break; }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      if (!ready) {
        this.desktopTunnels.delete(id);
        try { tunnel.kill('SIGTERM'); } catch {}
        throw new Error(tr('deviceAdmin.sshDesktopTunnelWasNot'));
      }
    }
    return { localPort: config.desktopLocalPort, deviceName: device.name };
  }
  /** Windows App only opens the saved connection list and does not create a new RDP configuration that loses the saved credentials. */
  async launchDesktop(id) {
    if (this.hostPlatform !== 'darwin') throw new Error(tr('deviceAdmin.oneClickRemoteDesktopOnly2'));
    const device = this.db.get('devices', id);
    if (!device) throw new Error(tr('deviceAdmin.deviceNotFound2'));
    const config = normalizeDesktopConfig(device);
    const tunnel = this.desktopTunnels.get(id);
    if (!config || !tunnel || tunnel.exitCode !== null || !(await this.probePort(config.desktopLocalPort))) throw new Error(tr('deviceAdmin.sshDesktopTunnelNotReady'));
    if (tunnel.external && (await this.probeExistingTunnel(device))?.pid !== tunnel.pid) throw new Error(tr('deviceAdmin.sshDesktopTunnelNotReady'));
    if(!this.db.get('devices',id))throw new Error(tr('deviceAdmin.deviceNotFound'));
    await new Promise((resolve, reject) => {
      // A new connection would not reuse the desktop credentials saved in Windows App; only launch the client and let the user click an existing connection.
      const child = this.spawnProcess('open', ['-a', 'Windows App'], { stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(tr('deviceAdmin.localRemoteDesktopClientTimed'))); }, 10000);
      child.once('error', () => { clearTimeout(timer); reject(new Error(tr('deviceAdmin.couldNotStartLocalWindows'))); });
      child.once('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(tr('deviceAdmin.windowsAppFailedStart'))); });
    });
    return { opened: true, localPort: config.desktopLocalPort };
  }
  /** One-step interface compatible with the original device card entry. */
  async openDesktop(id) {
    await this.prepareDesktop(id);
    return this.launchDesktop(id);
  }
  async save(input) {
    if(input.id&&this.running.has(input.id))throw new Error(tr('deviceAdmin.reconnectBusy'));
    const old = input.id ? this.db.get('devices', input.id) : null;
    if (input.id && !old) throw new Error(tr('deviceAdmin.deviceNotFound3'));
    if (!/^[a-zA-Z0-9._:-]+$/.test(input.host || '') || input.host.startsWith('-')) throw new Error(tr('deviceAdmin.invalidServerAddress'));
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(input.user || '')) throw new Error(tr('deviceAdmin.invalidSshUser'));
    if (!Number.isInteger(Number(input.port || 22)) || Number(input.port || 22) < 1 || Number(input.port || 22) > 65535) throw new Error(tr('deviceAdmin.invalidSshPort'));
    if (typeof input.workspaceRoot !== 'string' || !input.workspaceRoot.startsWith('/') || input.workspaceRoot.includes('\0')) throw new Error(tr('deviceAdmin.defaultWorkspaceMustBeAbsolute'));
    const url = new URL(input.homeUrl);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.pathname !== '/worker' || url.username || url.password || url.search) throw new Error(tr('deviceAdmin.enterHomeAddressReachableFrom'));
    const desktop = normalizeDesktopConfig(input);
    const id = old?.id || randomUUID();
    const priorSecret = await this.credentials.get(id);
    await this.credentials.set(id, { password: input.password || priorSecret?.password || '', keyPath: input.keyPath || priorSecret?.keyPath || '' });
    if(old&&!this.db.get('devices',id)){await this.credentials.remove(id);throw new Error(tr('deviceAdmin.deviceNotFound'));}
    const value = { id, name: String(input.name || input.host).slice(0,80), host: input.host, user: input.user, port: Number(input.port || 22), workspaceRoot: input.workspaceRoot,
      homeUrl: url.href, nodeId: old?.nodeId || `device-${id}`, status: old?.status || 'saved',
      desktopUser: desktop?.desktopUser || '', desktopPort: desktop?.desktopPort || null, desktopLocalPort: desktop?.desktopLocalPort || null };
    this.db.put('devices', value);
    if (!old || ['host','port','user','homeUrl'].some(key => old[key] !== value[key]) || input.password || input.keyPath) await this.restartTunnel(id);
    if (old && ['desktopUser','desktopPort','desktopLocalPort','host','port','user'].some(key => old[key] !== value[key])) {
      const tunnel = this.desktopTunnels.get(id); this.desktopTunnels.delete(id);
      if (!tunnel?.external) try { tunnel?.kill('SIGTERM'); } catch {}
    }
    this.change(); return value;
  }
  async ssh(device, script, timeout = 30000) {
    const credential = await this.credentials.get(device.id) || {};
    const args = ['-T', '-p', String(device.port), '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=10'];
    const env = { ...process.env };
    if (credential.keyPath) args.push('-i', credential.keyPath);
    if (credential.password) {
      const helper = join(this.data, 'ssh-askpass.sh');
      await writeFile(helper, '#!/bin/sh\nprintf "%s" "$WB_SSH_PASSWORD"\n', { mode: 0o700 });
      Object.assign(env, { SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'agent-workbench', WB_SSH_PASSWORD: credential.password });
    } else args.push('-o', 'BatchMode=yes');
    args.push(`${device.user}@${device.host}`, 'node --input-type=module');
    return new Promise((resolve, reject) => {
      const child = spawn('ssh', args, { env, stdio: ['pipe','pipe','pipe'] });
      let output = '', failure = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
      child.stdout.on('data', b => { if (output.length < 100000) output += b; });
      child.stderr.on('data', b => { if (failure.length < 10000) failure += b; });
      child.on('error', () => { clearTimeout(timer); reject(new Error(tr('deviceAdmin.homeCouldNotStartSsh'))); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error(tr('deviceAdmin.sshCheckFailedCheckConnection', { p1: code ?? tr('deviceAdmin.timedOut') })));
        try { resolve(JSON.parse(output.trim().split('\n').at(-1))); } catch { reject(new Error(tr('deviceAdmin.deviceReturnedNoValidCheck'))); }
      });
      child.stdin.on('error', () => {}); child.stdin.end(script);
    });
  }
  async check(id) {
    const d = this.db.get('devices', id); if (!d) throw new Error(tr('deviceAdmin.deviceNotFound4'));
    const r = await this.ssh(d, tr('deviceAdmin.importHostnamePlatformFromNode', { p1: JSON.stringify(d.workspaceRoot) }));
    const current=this.db.get('devices',id);if(!current)throw new Error(tr('deviceAdmin.deviceNotFound'));
    this.db.put('devices', { ...current, status:'checked', check:r, checkedAt:new Date().toISOString(), error:null }); this.change(); return r;
  }
  async provision(id) {
    const d = this.db.get('devices', id); if (!d) throw new Error(tr('deviceAdmin.deviceNotFound5'));
    if (this.running.has(id)) throw new Error(tr('deviceAdmin.deviceBeingOnboarded'));
    this.running.add(id);
    this.db.put('devices', { ...d, status:'installing', error:null }); this.change();
    try {
      await this.check(id);
      // Distribute only the source code and lock files the Worker needs; never send Home data, project files, or the account store.
      const { readdir } = await import('node:fs/promises');
      const files = {};
      for (const name of await readdir(join(this.base,'src'))) if (name.endsWith('.mjs')) files[`src/${name}`] = await readFile(join(this.base,'src',name),'utf8');
      // bin/wb-codex-proxy lets CODEX_BIN route Codex through WORKBENCH_CODEX_PROXY on this device too (see .env.example).
      for (const name of ['package.json','package-lock.json','bin/wb','bin/wb-codex-proxy']) files[name] = await readFile(join(this.base,name),'utf8');
      // Preserve source identity in source-only installs; dirty or legacy copies remain explicitly unknown.
      files['software-build.json']=JSON.stringify(await createBuildManifest(this.base,Object.keys(files)).catch(()=>null));
      const config = { HOME_URL:d.homeUrl, WORKER_TOKEN:this.workerToken, WORKER_ROOTS:d.workspaceRoot, WORKSPACE_ROOT:d.workspaceRoot, NODE_NAME:d.name, NODE_ID:d.nodeId, NODE_KIND:'cloud' };
      const script = `import {mkdir,writeFile,readFile,open,chmod} from 'node:fs/promises'; import {homedir} from 'node:os'; import {join,dirname} from 'node:path'; import {execFileSync,spawn} from 'node:child_process';
const dir=join(homedir(),'.agent-workbench',${JSON.stringify(d.id)}), config=${JSON.stringify(config)}, files=${JSON.stringify(files)};
await mkdir(dir,{recursive:true}); await mkdir(config.WORKER_ROOTS,{recursive:true});
const data=join(dir,'data'); await mkdir(data,{recursive:true});
let alive=false; try {const pid=Number(await readFile(join(data,'worker.lock'),'utf8')); if(pid>0){process.kill(pid,0);alive=true;}}catch(e){if(e.code==='EPERM')alive=true;}
if(alive){ console.log(JSON.stringify({started:false,alreadyRunning:true})); }
else {
for(const [name,content] of Object.entries(files)){const file=join(dir,name);await mkdir(dirname(file),{recursive:true});await writeFile(file,content);}
await chmod(join(dir,'bin/wb'),0o755); await chmod(join(dir,'bin/wb-codex-proxy'),0o755); execFileSync('npm',['ci','--omit=dev','--ignore-scripts'],{cwd:dir,stdio:'pipe',timeout:120000});
execFileSync(process.execPath,['src/prepare-ccusage.mjs'],{cwd:dir,stdio:'pipe',timeout:10000});
config.WORKER_DATA_DIR=data; config.PATH=join(homedir(),'.local/bin')+':'+join(homedir(),'.grok/bin')+':'+process.env.PATH; await writeFile(join(dir,'worker-config.json'),JSON.stringify(config),{mode:0o600});
const launcher="import {readFileSync,openSync} from 'node:fs';import {spawn} from 'node:child_process';import {join} from 'node:path';const dir="+JSON.stringify(dir)+";const config=JSON.parse(readFileSync(join(dir,'worker-config.json'),'utf8'));function start(){const log=openSync(join(dir,'worker.log'),'a',0o600);const child=spawn(process.execPath,['src/worker.mjs'],{cwd:dir,env:{...process.env,...config},stdio:['ignore',log,log]});child.on('exit',()=>setTimeout(start,5000));}start();";
await writeFile(join(dir,'launch.mjs'),launcher); const log=await open(join(dir,'launcher.log'),'a',0o600);
const child=spawn(process.execPath,[join(dir,'launch.mjs')],{cwd:dir,detached:true,stdio:['ignore',log.fd,log.fd]});child.unref();await log.close();
console.log(JSON.stringify({started:true,installDirectory:dir,autostart:false})); }
`;
      const result = await this.ssh(d, script, 180000);
      this.db.put('devices', { ...this.db.get('devices',id), status:'waiting_connection', result }); this.change(); return result;
    } catch (e) { this.db.put('devices',{...this.db.get('devices',id),status:'blocked',error:e.message});this.change();throw e; }
    finally { this.running.delete(id); }
  }
}
