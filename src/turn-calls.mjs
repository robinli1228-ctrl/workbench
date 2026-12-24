import {terminal} from './store.mjs';

const requestIds=message=>message.requestIds||[message.requestId||message.id.replace(/^call:/,'')];

/** When the last role called by these messages answered (its reply entered the chat), up to `until`. A role that itself
 *  waited for others answers through its continuation, a call moved to another role through that role, and a correction
 *  added to a running turn through that turn. */
export function lastCallReply(db,messages,until='') {
  let last='';
  for(const id of messages.flatMap(requestIds)) {
    const seen=new Set();
    for(let request=db.get('coordinationRequests',id);request&&!seen.has(request.id);request=db.get('coordinationRequests',request.continuationRequestId||request.reassignedTo||'')) {
      seen.add(request.id);
      const answeredBy=request.currentRunId||request.mergedIntoRunId,at=answeredBy&&db.get('roomMessages',`result-${answeredBy}`)?.createdAt||'';
      if(at>last&&(!until||at<=until))last=at;
    }
  }
  return last;
}

/** The chat place of a turn that called other roles: below the replies it got while it was going, else where it started. */
export const turnOrder=(db,run,messages,until)=>[run.createdAt||'',lastCallReply(db,messages,until)].sort().at(-1);

/**
 * What one turn sent to other roles, for its card in the chat: every call in order with its recipients. `replied` means
 * the turn's own reply is in the chat and its card carries them; until then `replyAt` says which reply the card sits below.
 */
export function turnCalls(db,runId) {
  const messages=db.turnCalls(runId);
  if(!messages.length)return null;
  const run=db.get('runs',runId),items=messages.map(message=>{
    const targets=requestIds(message).map(id=>db.get('coordinationRequests',id)).filter(Boolean),handoff=message.handoff||{};
    const roles=handoff.toRoles?.length?handoff.toRoles:[{id:handoff.toRoleId||null,name:handoff.toRole||''}];
    return {id:message.id,text:handoff.summary||message.text||'',createdAt:message.createdAt,to:roles.map(role=>({id:role.id,name:role.name,
      runtime:targets.find(request=>request.targetRoleId===role.id)?.targetSnapshot?.runtime||db.get('roles',role.id||'')?.runtime||''}))};
  });
  if(db.get('roomMessages',`result-${runId}`))return {items,replied:true};
  const replyAt=lastCallReply(db,messages,terminal.has(run?.status)?run.finishedAt||run.updatedAt||run.createdAt:'');
  return {items,...(replyAt?{replyAt}:{})};
}

/** Replies written before turns carried their calls get their place in the chat once; a reply that has one is left alone. */
export function placeEarlierTurns(db) {
  for(const message of db.unplacedTurnReplies()) {
    const run=db.get('runs',message.runId);
    db.put('roomMessages',{...message,orderAt:turnOrder(db,run||message,db.turnCalls(message.runId),message.createdAt)});
  }
}
