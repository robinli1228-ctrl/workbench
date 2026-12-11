import {terminal} from './store.mjs';
import { tr } from './i18n.mjs';

/** Model-free inspection only flags suspected stalls: silence is not treated as a hang, and processes are never killed or re-run automatically. */
export function inspectRunProgress(db,online,now=Date.now()) {
  let changed=false;
  for(const run of db.activeRuns()) {
    let reason=null,kind=null;
    if(!online(run.nodeId)){const worker=db.get('workers',run.nodeId);reason=worker?.lastDisconnectType==='link'?tr(worker.lastInboundAt?'runMonitor.linkLostAt':'runMonitor.linkLost',{time:worker.lastInboundAt?new Date(worker.lastInboundAt).toLocaleString():''}):tr('runMonitor.deviceOfflineExecutionStateNeeds');kind='offline';}
    // A turn waiting for the person is not silent: an alert raised before it asked is resolved.
    else if(run.status==='waiting_user'){}
    else if(run.status!=='queued'&&now-Date.parse(run.updatedAt||run.createdAt)>10*60*1000){reason=tr('runMonitor.noRunEventsForOver');kind='silent';}
    const old=db.get('runAlerts',run.id);
    if(reason && (old?.reason!==reason || old.status!=='open')) {
      db.put('runAlerts',{id:run.id,projectId:run.projectId,reason,kind,createdAt:new Date(now).toISOString(),status:'open'});changed=true;
    } else if(!reason && old?.status==='open') {db.put('runAlerts',{...old,status:'resolved'});changed=true;}
  }
  for(const alert of db.openRunAlerts())if(terminal.has(db.get('runs',alert.id)?.status)){db.put('runAlerts',{...alert,status:'resolved'});changed=true;}
  return changed;
}
