import { mkdir, readdir, readFile, writeFile, rename, link, lstat, unlink, rmdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tr } from './i18n.mjs';

// Paths a role's wb command may reach; Home re-checks each request against the run and its role.
const allowed = new Set(['/api/agent/plugins', '/api/agent/conversation-tasks', '/api/agent/setup/catalog', '/api/agent/setup/set', '/api/agent/platform-history', '/api/agent/platform-relay', '/api/agent/timers', '/api/agent/run-finish', '/api/agent/note', '/api/agent/calls', '/api/agent/wait', '/api/agent/deliveries', '/api/agent/deliveries/review', '/api/agent/history/search', '/api/agent/history/read', '/api/agent/sessions/current', '/api/agent/conversation/summary', '/api/agent/memory/search', '/api/agent/device-read', '/api/agent/device-write', '/api/agent/device-run', '/api/agent/native-memory/search','/api/agent/native-device-read', '/api/agent/native-device-write', '/api/agent/native-device-run', '/api/agent/native-history',
  '/api/agent/discussions', '/api/agent/source-sync']);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Why an operation cannot be sent now, or null. `connected` means registered with Home, not just an open socket; identity,
 * connection and live process checks apply to every tool call. The code tells the caller whether retrying the same request can help.
 */
export function agentOperationBlock({quitting,connected,status}) {
  if(quitting)return 'run_ended';
  if(!connected)return 'home_disconnected';
  if(!['running','starting'].includes(status))return status==='stopping'?'run_stopping':status==='reconciling'?'run_reconciling':'run_ended';
  return null;
}
export function canSendAgentOperation(state) {return !agentOperationBlock(state);}
/** Refused before anything ran, so the identical request may be sent again. */
const RETRYABLE=new Set(['run_reconciling','home_disconnected']),RETRY_DELAYS=[1000,2000,4000,5000,5000];
const blockMessage=code=>tr({home_disconnected:'agentBridge.homeDisconnected',run_stopping:'home.runStopping',run_reconciling:'home.runReconciling'}[code]||'agentBridge.executionHasStoppedRemoteOperations');
async function withRetry(send) {
  for(let attempt=0;;attempt++) {
    // The last attempt says so: a refusal that the model will actually see is told apart from one a retry may still fix.
    try{return await send(attempt>=RETRY_DELAYS.length);}
    catch(error){
      if(!RETRYABLE.has(error.code)||attempt>=RETRY_DELAYS.length){if(error.code&&!error.message.startsWith(`[${error.code}]`))error.message=`[${error.code}] ${error.message}`;throw error;}
      await delay(RETRY_DELAYS[attempt]);
    }
  }
}

/** Sender identity belongs to the persisted Run; target role/session identifiers remain valid tool input. */
const identityKeys=['sender','senderId','senderName','senderRoleId','fromRoleId','sourceRoleId','ownerRoleId','author','authorId','authorRoleId','authorName','speaker','speakerRoleId','collaborationSessionId','batchId','runtimeIdentity'];
/** Project, role, Run and (later) batch come from the trusted runtime; identity-looking fields are rejected at any nesting depth. */
export function assertAgentSender(input,pathname) {
  // ownerRoleId here is a target, never the sender. All other identity fields stay forbidden at every depth.
  if(pathname==='/api/agent/conversation-tasks'&&['create','update'].includes(input?.action)&&input.input&&typeof input.input==='object'&&!Array.isArray(input.input)){
    const {ownerRoleId,...rest}=input.input;input={...input,input:rest};
  }
  if (['projectId','nodeId'].some(key=>Object.hasOwn(input||{},key)) || hasIdentityKey(input,0))
    throw new Error(tr('agentBridge.toolRequestCannotImpersonateAnother'));
}
function hasIdentityKey(value,depth) {
  if(!value||typeof value!=='object'||depth>6)return false;
  if(Array.isArray(value))return value.some(item=>hasIdentityKey(item,depth+1));
  return Object.keys(value).some(key=>identityKeys.includes(key)||hasIdentityKey(value[key],depth+1));
}

/** A managed CLI may be bridged through the current Run, but must not inherit the Worker's control-plane token. */
export function agentProcessEnv(base, additions) {
  const env={...base,...additions};
  for(const key of ['WORKER_TOKEN','API_TOKEN','WB_TOKEN'])delete env[key];
  return env;
}

/** The CLI sandbox needs no network access; requests can only land in this workspace and are sent on its behalf by the Worker that holds the connection. */
export async function agentRequest(pathname, payload) {
  return withRetry(final=>agentRequestOnce(pathname,payload,final));
}
async function agentRequestOnce(pathname,payload,final=false) {
  if (!allowed.has(pathname)) throw new Error(tr('agentBridge.operationNotAgentTool'));
  const directory = process.env.WB_BRIDGE;
  if (!directory) return homeRequest(process.env.WB_HOME, process.env.WB_TOKEN, pathname, payload);
  const id = randomUUID(), temporary = join(directory, `${id}.tmp`), requestFile = join(directory, `${id}.request`);
  await writeFile(temporary, JSON.stringify({ pathname, payload, ...(final?{final:true}:{}) }), { flag: 'wx', mode: 0o600 });
  await rename(temporary, requestFile);
  const deadline = Date.now() + waitFor(pathname) + 5000;
  while (Date.now() < deadline) {
    try {
      const response = JSON.parse(await readFile(join(directory, `${id}.response`), 'utf8'));
      if (response.error) throw Object.assign(new Error(response.error),{status:response.status,code:response.code,outcomeUnknown:response.outcomeUnknown});
      return response.result;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await delay(150);
  }
  throw Object.assign(new Error(tr('agentBridge.workerCommunicationTimedOutOutcome')),{outcomeUnknown:true});
}

// Device writes and copies (up to 10 MB) go in parts over a possibly slow link and may take minutes; a command may run for
// up to 10 minutes, plus its stop and output.
const waitFor = pathname => /\/(?:native-)?device-run$/.test(pathname) ? 660000 : /\/(?:native-)?device-(?:read|write)$/.test(pathname) ? 300000 : pathname === '/api/agent/platform-history' ? 60000 : ['/api/agent/platform-relay', '/api/agent/setup/set', '/api/agent/plugins'].includes(pathname) ? 90000 : 20000;
/**
 * A POST whose answer may take longer than fetch waits for response headers (300 s): a command run with wb device run.
 * Plain node:http has no such limit; only the given time bounds it.
 */
function postLong(url, token, payload, ms) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: `Bearer ${token || ''}` } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', error => { clearTimeout(timer); reject(error); });
      response.on('end', () => { clearTimeout(timer); const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, json: async () => JSON.parse(text) }); });
    });
    const timer = setTimeout(() => request.destroy(Object.assign(new Error(tr('agentBridge.workerCommunicationTimedOutOutcome')), { name: 'TimeoutError' })), ms);
    request.on('error', error => { clearTimeout(timer); reject(error); });
    request.end(body);
  });
}
/** Only allowlisted Agent endpoints pass through the bridge, never arbitrary URLs or shell. */
export async function homeRequest(home, token, pathname, payload) {
  if (!home || !allowed.has(pathname)) throw new Error(tr('agentBridge.invalidHomeToolPath'));
  try {
  const response = /\/(?:native-)?device-run$/.test(pathname) ? await postLong(new URL(pathname, home), token, payload, waitFor(pathname))
    : await fetch(new URL(pathname, home), { method: 'POST', signal: AbortSignal.timeout(waitFor(pathname)),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token || ''}` }, body: JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`),{status:response.status,code:data.code,outcomeUnknown:response.status>=500});
  return data;
  }catch(error){if(!error.status)error.outcomeUnknown=true;throw error;}
}

/** The answer appears atomically (temp file, then a hard link), so a polling CLI never reads half of it. */
async function publishResponse(directory, file, response) {
  const responseFile = join(directory, file.replace('.request', '.response')), temporary = `${responseFile}.tmp`;
  await unlink(temporary).catch(() => {});
  await writeFile(temporary, JSON.stringify(response), { flag: 'wx', mode: 0o600 });
  try { await link(temporary, responseFile); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

/** Each Run gets its own bridge directory, and on exit only the communication files it created are cleaned up. */
export async function startAgentBridge({ workspace, runId, home, token, canSend, blockReason, makeFolder=mkdir }) {
  const directory = join(workspace, `.wb-bridge-${runId}`);
  await makeFolder(directory, { mode: 0o700 });
  const consumed = new Set(), pending = new Set();
  let stopped = false, scanning = false;
  async function scan() {
    if (scanning || stopped) return;
    scanning = true;
    try {
      for (const file of await readdir(directory)) {
        if (!/^[a-f0-9-]{36}\.request$/.test(file) || consumed.has(file)) continue;
        consumed.add(file);
        const handle = async () => {
          let response;
          try {
            const path = join(directory, file), info = await lstat(path);
            if (!info.isFile() || info.size > REQUEST_FILE_BYTES) throw new Error(tr('agentBridge.toolRequestFileInvalidToo'));
            const input = JSON.parse(await readFile(path, 'utf8'));
            if (info.size > SMALL_REQUEST_BYTES && !LARGE_REQUEST.test(input.pathname)) throw new Error(tr('agentBridge.toolRequestFileInvalidToo'));
            assertAgentSender(input.payload,input.pathname);
            const block=blockReason?blockReason(input.pathname,input.payload,{final:input.final===true}):canSend(input.pathname,input.payload)?null:'run_ended';
            if (block) throw Object.assign(new Error(blockMessage(block)),{code:block});
            if(input.payload?.runId&&input.payload.runId!==runId)throw new Error(tr('agentBridge.toolRequestCannotImpersonateAnother'));
            // A role's run bridge never serves the Sessions-page endpoints (they trust the session named by the Worker).
            if(NATIVE_PATHS.has(input.pathname))throw new Error(tr('agentBridge.operationNotAgentTool'));
            response = { result: await homeRequest(home, token, input.pathname, { ...input.payload, runId }) };
          } catch (error) { response = { error: error.message,status:error.status,code:error.code,outcomeUnknown:error.outcomeUnknown }; }
          await publishResponse(directory, file, response);
        };
        const task = handle(); pending.add(task);
        void task.finally(() => pending.delete(task)).catch(error => console.error('Failed to publish Agent bridge response:', error));
      }
    } catch { /* Do not recreate the communication directory during exit cleanup. */ }
    finally { scanning = false; }
  }
  const timer = setInterval(() => { void scan(); }, 150); timer.unref();
  return { directory, async stop() {
    stopped = true; clearInterval(timer); await Promise.allSettled([...pending]);
    for (const file of await readdir(directory).catch(() => [])) {
      if (/^[a-f0-9-]{36}\.(request|response|response\.tmp|tmp)$/.test(file) || ['turn-context.json','turn-context.json.tmp'].includes(file)) await unlink(join(directory, file)).catch(() => {});
    }
    await rmdir(directory).catch(() => {});
  } };
}

/**
 * Sessions-page CLIs have no Run: each session gets its own request folder under the Worker's data (named in its env as
 * WB_BRIDGE), and the Worker relays only memory search, wb device and group-chat reads, adding that session's CLI and this device. Files are removed a
 * minute after the answer is written.
 */
export const NATIVE_BRIDGE_PATH='/api/agent/native-memory/search',NATIVE_DEVICE_PATH='/api/agent/native-device-read';
const NATIVE_PATHS=new Set([NATIVE_BRIDGE_PATH,NATIVE_DEVICE_PATH,'/api/agent/native-device-write','/api/agent/native-device-run','/api/agent/native-history']);
// A device write's request file holds at most a 10 MB file as base64 (or a 1 MB text write, escaped) plus its fields;
// every other request stays within 3 MB.
const REQUEST_FILE_BYTES=16*1024*1024,SMALL_REQUEST_BYTES=3*1024*1024,LARGE_REQUEST=/\/(?:native-)?device-write$/;
export async function nativeBridgeFolder(root,runtime,sessionId) {
  const directory=join(root,createHash('sha256').update(`${runtime}/${sessionId}`).digest('hex').slice(0,24));
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(join(directory,'session.json'),JSON.stringify({runtime,sessionId}),{mode:0o600});
  return directory;
}
export function startNativeBridges({root,home,token,device,canSend=()=>true,activeFor=12*3600e3}) {
  // Only folders of sessions the page drove recently are scanned; no CLI survives a Worker restart, so old folders go.
  // Keep permission identity in Worker memory; the CLI may edit session.json, which is only a discovery hint.
  const active=new Map(),consumed=new Set();let scanning=false;
  const ready=rm(root,{recursive:true,force:true}).catch(()=>{});
  async function answer(directory,file,binding) {
    try {
      let response;
      try {
        const path=join(directory,file),info=await lstat(path);
        if(!info.isFile()||info.size>REQUEST_FILE_BYTES)throw new Error(tr('agentBridge.toolRequestFileInvalidToo'));
        const input=JSON.parse(await readFile(path,'utf8'));
        if(!NATIVE_PATHS.has(input.pathname))throw new Error(tr('agentBridge.operationNotAgentTool'));
        if(info.size>SMALL_REQUEST_BYTES&&!LARGE_REQUEST.test(input.pathname))throw new Error(tr('agentBridge.toolRequestFileInvalidToo'));
        assertAgentSender(input.payload,input.pathname);
        if(!canSend())throw Object.assign(new Error(blockMessage('home_disconnected')),{code:'home_disconnected'});
        response={result:await homeRequest(home,token,input.pathname,{...input.payload,caller:{cli:binding.runtime,device,sessionId:binding.sessionId}})};
      } catch(error) { response={error:error.message,status:error.status,code:error.code}; }
      await publishResponse(directory,file,response);
    } finally {
      setTimeout(()=>{for(const name of [file,file.replace('.request','.response')])unlink(join(directory,name)).catch(()=>{});consumed.delete(join(directory,file));},60000).unref();
    }
  }
  async function scan() {
    if(scanning)return;scanning=true;
    try {
      const now=Date.now();
      for(const [directory,binding] of active) {
        if(now-binding.usedAt>activeFor){active.delete(directory);void rm(directory,{recursive:true,force:true}).catch(()=>{});continue;}
        for(const file of await readdir(directory).catch(()=>[])) {
          const key=join(directory,file);
          // Stray files of a crashed wb or an answered request are aged out.
          if(/\.tmp$/.test(file)||/\.response$/.test(file)){const info=await lstat(key).catch(()=>null);if(info&&now-info.mtimeMs>120000)await unlink(key).catch(()=>{});continue;}
          if(!/^[a-f0-9-]{36}\.request$/.test(file)||consumed.has(key))continue;
          consumed.add(key);
          void answer(directory,file,binding).catch(error=>console.error('Native bridge:',error.message));
        }
      }
    } finally { scanning=false; }
  }
  const timer=setInterval(()=>{if(active.size)void scan();},200);timer.unref();
  return {
    /** A page turn is about to start in this session: create (or keep) its folder and scan it from now on. */
    async open(runtime,sessionId){await ready;const directory=await nativeBridgeFolder(root,runtime,sessionId);active.set(directory,{usedAt:Date.now(),runtime,sessionId});return directory;},
    stop(){clearInterval(timer);}
  };
}
