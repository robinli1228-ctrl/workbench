// Invoked by the deployment controller under its release lock. No Home or Worker connection is needed.
import {readFileSync,realpathSync,renameSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const failures=new Set(['exit_timeout','start_failed','registration_timeout','verification_failed']);
const unconfirmedMs=5*60000,escalateMs=30*60000;

/**
 * Only an actual cutover starts the clock. A busy preflight never opens an incident.
 * Keep the first failure across retries until the controller verifies the target.
 */
export function rolloutAlert({directory,commit,service,phase,now=Date.now()}){
  if(!/^[a-f0-9]{40}$/.test(commit)||!/^[a-z][a-z0-9-]{0,47}$/.test(service)||
    !['begin','check','verified'].includes(phase)&&!failures.has(phase))throw new Error('Invalid rollout event');
  const path=join(directory,`rollout-${commit}-${service}.json`);
  let state;
  try{state=JSON.parse(readFileSync(path,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
  if(!state&&['check','verified'].includes(phase))return null;
  if(state&&(!Number.isSafeInteger(state.startedAt)||state.reason&&
    (!Number.isSafeInteger(state.failedAt)||!(failures.has(state.reason)||state.reason==='unconfirmed'))))throw new Error('Invalid rollout state');
  let event;
  if(phase==='verified'){
    unlinkSync(path);
    if(!state.reason)return null;
    event='rollout_recovered';
  }else{
    if(phase==='begin'){
      if(state)return null;
      state={startedAt:now};
    }else if(!state?.reason){
      state??={startedAt:now};
      if(phase==='check'&&now-state.startedAt<unconfirmedMs)return null;
      state.reason=phase==='check'?'unconfirmed':phase;
      state.failedAt=now;
      event='rollout_failed';
    }else{
      if(state.escalated||now-state.failedAt<escalateMs)return null;
      state.escalated=true;
      event='rollout_still_blocked';
    }
    const temp=`${path}.${process.pid}.tmp`;
    writeFileSync(temp,JSON.stringify(state),{mode:0o600,flag:'wx'});
    renameSync(temp,path);
  }
  return event?{event,service,commit,reason:state.reason,startedAt:state.startedAt,elapsedMs:Math.max(0,now-state.startedAt)}:null;
}

if(process.argv[1]?.endsWith('rollout-alert.mjs')&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const [directory,commit,service,phase]=process.argv.slice(2);
  const alert=rolloutAlert({directory,commit,service,phase});
  if(alert)console.log(JSON.stringify(alert));
}
