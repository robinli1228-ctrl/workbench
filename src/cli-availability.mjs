import { tr, getLanguage } from './i18n.mjs';

export const shortTime=at=>{const d=new Date(at),now=new Date(),zh=getLanguage()==='zh';
  const time=d.toLocaleTimeString(zh?'zh-CN':'en-US',{hour:'2-digit',minute:'2-digit',hour12:false});
  return d.toDateString()===now.toDateString()?time:`${d.toLocaleDateString(zh?'zh-CN':'en-US',{month:'numeric',day:'numeric'})} ${time}`;};

/**
 * Why a role's CLI definitely cannot take work right now: the CLI is not on the device, the device's probe got a real
 * "not signed in" answer, its model is missing from a non-empty catalog, or a Codex quota window is used up with no
 * credits left (until it resets). Anything uncertain — a probe that timed out or failed, a Claude window at 100% (its
 * extra usage may still allow work), an old or silent Worker — returns null, so the work queues as before.
 */
export function cliUnavailable(worker,type,model,now=Date.now()) {
  if(!worker?.capabilities?.runtimeDiscovery||!Array.isArray(worker.runtimes)||!worker.runtimes.length)return null;
  const runtime=worker.runtimes.find(r=>r.type===type&&r.supported);
  if(!runtime)return tr('runtimeProbe.deviceHasNoAvailableConnected');
  if(runtime.authState==='signed_out'&&!runtime.available)return runtime.reason||tr('cliAvailability.failedAuth');
  if(runtime.available&&model&&Array.isArray(runtime.models)&&runtime.models.length&&!runtime.models.some(m=>m.id===model))return tr('runtimeProbe.modelNotInDeviceS');
  const spent=quotaSpent(runtime,now);
  return spent?tr('cliAvailability.quotaUsedUp',{window:tr(spent.key==='fiveHour'?'cliAvailability.fiveHour':'cliAvailability.weekly'),time:shortTime(spent.reset)}):null;
}
/** A confirmed account's used-up window stays used up until reset; borrowed quota during an unknown login cannot reject work. */
export function quotaSpent(runtime,now=Date.now()) {
  const credits=runtime?.quota?.credits;
  if(runtime?.type!=='codex'||runtime.authUnknown||runtime.quotaUnconfirmed||runtime.quotaInvalidated||!credits||credits.hasCredits||credits.unlimited)return null;
  for(const key of ['fiveHour','weekly']){const w=runtime.quota?.[key],reset=Date.parse(w?.resetsAt);
    if(w&&Number.isFinite(w.remainingPercent)&&w.remainingPercent<=0&&Number.isFinite(reset)&&reset>now)return {key,reset};}
  return null;
}

// Only the CLIs' own quota and sign-in wording; a git "Authentication failed" or a context-length error is left as it is.
// Claude now says "You've hit your 5-hour limit" / "your session limit" / "your weekly limit".
const QUOTA=/usage limit|rate.?limit(ed| reached| exceeded)|exceeded your (current )?quota|insufficient_quota|credit balance is too low|too many requests|usageLimitExceeded|hit your (?:[\w-]+ )?limit/i;
const AUTH=/not logged in|please (run )?\/login|log ?in again|invalid api key|oauth token (has )?expired|authentication_error|session (has )?expired.*log ?in/i;
/** A CLI failure that says its quota or usage limit is used up (a busy service's 429 reads the same, so check the quota too). */
export const quotaFailure=error=>QUOTA.test(String(error||''));
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
/** The instant a wall-clock time has in a time zone (two corrections cover a DST edge). */
function zonedInstant(year,month,day,hour,minute,timeZone) {
  const wanted=Date.UTC(year,month-1,day,hour,minute);let at=wanted;
  for(let i=0;i<2;i++){const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric'}).formatToParts(at).map(x=>[x.type,Number(x.value)]));
    at+=wanted-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);}
  return at;
}
/** Claude's own wording: "You've hit your 5-hour limit · resets 10:50pm (America/Los_Angeles)", optionally with "Dec 22, " before the time. */
function statedReset(error,now) {
  const m=String(error||'').match(/resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC)\)/i);
  if(!m)return null;
  try{
    const hour=Number(m[3])%12+(m[5].toLowerCase()==='pm'?12:0),minute=Number(m[4]||0),zone=m[6];
    const today=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'numeric',day:'numeric'}).formatToParts(now).map(x=>[x.type,Number(x.value)]));
    if(m[1]){const month=MONTHS.indexOf(m[1].toLowerCase())+1;if(!month)return null;
      const at=zonedInstant(today.year,month,Number(m[2]),hour,minute,zone);return at<now-86400000?zonedInstant(today.year+1,month,Number(m[2]),hour,minute,zone):at;}
    // A time without a date is the 5-hour or session window, so it is at most about five hours after the failure; one more
    // than six hours ahead was earlier (the failure reached Home late) and has already passed.
    return [-1,0,1].map(shift=>zonedInstant(today.year,today.month,today.day+shift,hour,minute,zone)).find(at=>at>now-18*3600000&&at<=now+6*3600000)??null;
  }catch{return null;}
}
/**
 * When this CLI's used-up quota resets, as of `now` (the failure): the latest of the reset its own message states (Claude's
 * "resets 10:50pm (zone)" or older "usage limit reached|<epoch>") and the device's windows for that CLI at 99% or more.
 * Null when none is known, so a passing 429 never waits.
 */
export function quotaResetAt(worker,type,error,now=Date.now()) {
  const runtime=Array.isArray(worker?.runtimes)?worker.runtimes.find(r=>r.type===type):null;
  // A window's reset must be ahead: one already past is an old sample, not news that the quota is back.
  const resets=['fiveHour','weekly'].map(key=>runtime?.quota?.[key]).filter(w=>w&&Number.isFinite(w.remainingPercent)&&w.remainingPercent<=1).map(w=>Date.parse(w.resetsAt)).filter(at=>at>now);
  // What the CLI said may sit a few minutes before `now` (its clock and the device's differ); the caller then carries on shortly.
  const stamp=String(error||'').match(/limit[^|\n]{0,40}\|(\d{10})\b/i),stated=statedReset(error,now);
  for(const at of [stamp?Number(stamp[1])*1000:NaN,stated??NaN])if(at>now-600000)resets.push(at);
  const known=resets.filter(at=>Number.isFinite(at)&&at<now+8*86400000);
  return known.length?Math.max(...known):null;
}
/** A CLI failure in plain words first (quota used up, signed out), then what the CLI itself said. */
export function cliFailureText(error) {
  const raw=String(error||'').trim();if(!raw)return raw;
  const plain=QUOTA.test(raw)?tr('cliAvailability.failedQuota'):AUTH.test(raw)?tr('cliAvailability.failedAuth'):'';
  return plain?tr('cliAvailability.failedWith',{plain,raw:raw.slice(0,300)}):raw;
}
