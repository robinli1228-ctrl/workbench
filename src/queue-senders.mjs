import { conversationIdOf } from './group-conversations.mjs';
import { timerMessage } from './rooms.mjs';

/** The same tasks the page lists in its queue: not started yet, or steering that has not been accepted. */
const queued=task=>task.origin==='chat'&&(task.status==='ready'&&!task.currentRunId||Boolean(task.steering)&&['ready','in_progress','blocked'].includes(task.status));

/**
 * Who sent each queued message, for the queue's "sender > recipient" mark. The page only holds a window of runs, requests
 * and messages, and never the platform's internal ones, so Home resolves it: the user, a guest on a share link, a role
 * (one or several, when their results wake a waiting role), a timed reminder, or the platform itself.
 */
export function queuedSenders(db,tasks) {
  return tasks.filter(queued).map(task=>({id:task.id,projectId:task.projectId,conversationId:conversationIdOf(task),from:sendersOf(db,task)}));
}

function sendersOf(db,task) {
  const get=(kind,id)=>{const record=id?db.get(kind,id):null;return record?.projectId===task.projectId?record:null;};
  const role=(id,snapshot)=>id?{kind:'role',id,name:get('roles',id)?.name||snapshot?.name||null,runtime:snapshot?.runtime||get('roles',id)?.runtime||null}:null;
  const unique=list=>[...new Map(list.filter(Boolean).map(sender=>[`${sender.kind}:${sender.id||sender.name||''}`,sender])).values()];
  if(timerMessage(task))return [{kind:'reminder'}];
  if(task.sessionQueueAlert)return [{kind:'platform'}];
  let request=get('coordinationRequests',task.requestId);
  if(request?.kind==='continuation') {
    // A wake carries the results of the roles that were waited for; one for a timeout or a stopped call comes from the platform.
    if((request.wakeReason||'results')!=='results')return [{kind:'platform'}];
    const wait=get('coordinationRequests',request.continuationOf);
    const roles=unique((wait?.waitEvent?.requestIds||wait?.waitRequestIds||[request.continuationFeedback?.requestId]).map(id=>get('coordinationRequests',id)).map(r=>r&&role(r.targetRoleId,r.targetSnapshot)));
    return roles.length?roles:[{kind:'platform'}];
  }
  // A request moved to another role before it started keeps its first sender.
  for(const seen=new Set();request&&!request.sourceRunId&&request.reassignedFrom&&!seen.has(request.id);){seen.add(request.id);request=get('coordinationRequests',request.reassignedFrom)||request;}
  const run=get('runs',request?.sourceRunId),parent=run?null:get('coordinationRequests',request?.parentRequestId);
  const caller=run?role(run.roleId,run.roleSnapshot):parent?role(parent.targetRoleId,parent.targetSnapshot):null;
  if(caller)return [caller];
  // A discussion batch carries several messages; any other task has one source message.
  const batch=get('sessionBatches',task.collaborationBatchId);
  return unique((batch?.messageIds||[task.sourceMessageId]).map(id=>get('roomMessages',id)).map(message=>!message?null
    :message.sender==='system'?{kind:'platform',notice:message.kind||null}
    :message.sender==='agent'?role(message.roleId,{name:message.senderName})
    :message.scheduledJobId?{kind:'reminder'}
    :message.guest?{kind:'guest',name:message.senderName}:{kind:'me'}));
}
