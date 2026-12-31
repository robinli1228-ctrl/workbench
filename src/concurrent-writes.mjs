import {conversationIdOf} from './group-conversations.mjs';
import {tr} from './i18n.mjs';
import {folderProjectIds} from './shared-folder.mjs';
import {pausedForUser} from './execution-workspace.mjs';
/** A project's manual switch lets several roles on one device work in it at once; a Worker that cannot honour it keeps the lock. */
export const concurrentWritesAllowed=(project,worker)=>project?.allowConcurrentWrites===true&&worker?.capabilities?.concurrentWrites===1;
/**
 * The other projects bound to the same folder on this device whose ordinary runs this project's runs take turns with
 * (executionConflict's folderProjects): all of them, unless both sides allow concurrent writes.
 */
export const folderWriters=(db,projectId,nodeId,worker)=>{
  const own=concurrentWritesAllowed(db.get('projects',projectId),worker);
  return folderProjectIds(db,projectId,nodeId).filter(id=>id!==projectId&&!(own&&concurrentWritesAllowed(db.get('projects',id),worker)));
};
/** What executionConflict needs to decide on Home whether a run of this project may start on this device. */
export const lockRules=(db,projectId,nodeId,worker)=>({concurrent:concurrentWritesAllowed(db.get('projects',projectId),worker),
  besidePaused:worker?.capabilities?.concurrentWrites===1,folderProjects:folderWriters(db,projectId,nodeId,worker)});

/**
 * Roles already admitted on this device in this project, named once so a starting run can say who else is working. The
 * starting role's own session in another group chat is named as such: it owns the same files, so the rule to change only
 * your own files does not keep the two apart.
 */
export const concurrentPeers=(db,projectId,nodeId,self={})=>{
  // Roles of another project bound to the same folder on this device work in the same files too.
  const names=new Set(),projects=folderProjectIds(db,projectId,nodeId);
  for(const r of db.activeRuns(nodeId).filter(r=>projects.includes(r.projectId))){
    if(self.roleId&&r.roleId===self.roleId){if(conversationIdOf(r)!==self.conversationId)names.add(tr('concurrentWrites.ownOtherChat',{chat:db.get('groupConversations',conversationIdOf(r))?.title||db.get('projects',r.projectId)?.defaultChatTitle||db.get('projects',r.projectId)?.name||conversationIdOf(r)}));continue;}
    // A branch copies the team, names included: a role of the other project is named with its project.
    if(r.roleSnapshot?.name)names.add(r.projectId===projectId?r.roleSnapshot.name:tr('concurrentWrites.otherProject',{name:r.roleSnapshot.name,project:db.get('projects',r.projectId)?.name||r.projectId}));
  }
  return [...names];
};

/**
 * What a starting run records when it may overlap others: always with the project's switch on, else when it starts beside a
 * turn paused for the user. The Worker's own start check follows the stamp, so an answer given meanwhile does not fail it.
 */
export const concurrentStamp=(db,{projectId,nodeId,execution=null},self)=>{
  const worker=db.get('workers',nodeId);
  if(!concurrentWritesAllowed(db.get('projects',projectId),worker)){
    if(execution||worker?.capabilities?.concurrentWrites!==1)return {};
    const projects=folderProjectIds(db,projectId,nodeId);
    if(!db.activeRuns(nodeId).some(r=>projects.includes(r.projectId)&&pausedForUser(r)))return {};
  }
  return {concurrentWrites:true,concurrentPeers:concurrentPeers(db,projectId,nodeId,self)};
};
