import {PAGE_SUMMARY_PATHS} from './workspace-state.mjs';

const paths=fields=>fields.map(field=>`'$.${field}'`).join(',');
// Match JavaScript String.trim exactly: SQLite's default trim only removes ASCII spaces.
// Non-text legacy values are not replies, just as in the existing full-record projection.
const whitespace='char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const replied=fields=>`json(CASE WHEN ${fields.map(field=>`(json_type(data,'$.${field}')='text' AND trim(json_extract(data,'$.${field}'),${whitespace})!='')`).join(' OR ')} THEN 'true' ELSE 'false' END)`;
const caches=new WeakMap(), windowCache=new WeakMap();
const summaryKinds=['runs','tasks','coordinationRequests','runReports','commands'];

/** Collect only records needed by the visible messages and unfinished work. Follow request
 * continuations so progress, quoted replies and handoffs still refer to the right execution. */
function windowSummaries(db, projectId, window) {
  const {conversationId, messages, detailTaskId} = window;
  const belongs = row => row.projectId === projectId && (row.conversationId || projectId) === conversationId;
  const ids = {runs:new Set(), tasks:new Set(), requests:new Set()};
  const pending = [];
  function include(kind,id) {
    if (!id || ids[kind].has(id)) return;
    ids[kind].add(id);
    pending.push([kind,id]);
  }
  if (detailTaskId) include('tasks',detailTaskId);
  if (window.detailRunId) include('runs',window.detailRunId);
  for (const message of messages) {
    if (message.runId) include('runs',message.runId);
    for (const id of message.taskIds || []) include('tasks',id);
    for (const id of message.requestIds || []) include('requests',id);
    if (message.id.startsWith('call:')) include('requests',message.id.slice(5));
  }
  const otherActiveRuns = [];
  for (const run of db.activeRuns()) {
    if (belongs(run)) include('runs',run.id);
    else otherActiveRuns.push(run);
  }
  for (const task of [...db.chatTasks(), ...db.tasksWaitingForDiscussion()]) if (belongs(task)) include('tasks',task.id);
  for (const request of db.schedulableRequests()) if (belongs(request)) include('requests',request.id);
  // Keep the last session per role available for terminal shortcuts even after its message scrolls out.
  for (const session of db.listProject('roleSessions',projectId)) {
    if ((session.groupConversationId || projectId) === conversationId && !session.historyClearedAt &&
        session.status !== 'archived' && session.lastRunId) include('runs',session.lastRunId);
  }
  const runs = [], tasks = [], requests = [];
  const select = (kind, fields, replies) => {
    const body = `json_remove(data,${paths(fields)})`;
    const summary = replies ? `json_set(${body},'$.hasReply',${replied(replies)})` : body;
    return db.db.prepare(`SELECT ${summary} AS data FROM records WHERE kind='${kind}' AND id=?`);
  };
  const read = {
    runs: select('runs',[...PAGE_SUMMARY_PATHS.runs,'repositories','inputRepositoryVersions','instructionComponents','instructionVersions','processIdentity'],['result','report.summary']),
    tasks: select('tasks',PAGE_SUMMARY_PATHS.tasks),
    requests: select('coordinationRequests',PAGE_SUMMARY_PATHS.requests,['result','reportSummary'])
  };
  const lists = {runs,tasks,requests};
  // The iterator also visits newly discovered dependencies. Each scoped ID is fetched at most once.
  for (const [kind,id] of pending) {
    const result = read[kind].get(id);
    if (!result) continue;
    const row = JSON.parse(result.data);
    if (!belongs(row)) continue;
    lists[kind].push(row);
    include('runs',row.currentRunId);
    include('tasks',row.taskId);
    if (kind !== 'requests') include('requests',row.requestId);
    if (kind === 'requests') {
      include('requests',row.parentRequestId);
      include('requests',row.continuationRequestId);
    }
  }
  const visibleRuns = JSON.stringify(runs.map(run=>run.id));
  const runReports = db.db.prepare(`SELECT json_remove(data,${paths(PAGE_SUMMARY_PATHS.runReports)}) AS data
    FROM records WHERE kind='runReports' AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
    .all(visibleRuns).map(row=>JSON.parse(row.data));
  const launches = db.db.prepare(`SELECT json_remove(data,'$.launchInput') AS data FROM records INDEXED BY records_launch_run
    WHERE kind='commands' AND json_extract(data,'$.type')='launch' AND json_extract(data,'$.runId') IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
    .all(visibleRuns).map(row=>JSON.parse(row.data));
  return {runs,tasks,requests,runReports,launches,otherActiveRuns};
}

/** One project's page summaries, read straight from SQLite: omitted bodies never become JS strings, and the
 * (kind, projectId) index returns rowid order without a sort. Full records stay where they are for the detail reads. */
export function pageSummaries(db,projectId,window) {
  if (window) {
    const revision=db.readRevision([...summaryKinds,'roomMessages','roleSessions']);
    const key=JSON.stringify([projectId,window.conversationId,window.detailTaskId,window.detailRunId,window.messages[0]?.id,window.messages.at(-1)?.id]);
    const prior=windowCache.get(db);
    if(revision!=null && prior?.revision===revision && prior.key===key)return prior.page;
    const page=windowSummaries(db,projectId,window);
    if(revision!=null)windowCache.set(db,{revision,key,page});
    return page;
  }
  const revision=db.readRevision?.(summaryKinds),cache=caches.get(db)||new Map();
  caches.set(db,cache);
  const prior=cache.get(projectId);
  if(revision!=null&&prior?.revision===revision){cache.delete(projectId);cache.set(projectId,prior);return prior.page;}
  const rows=(kind,select)=>db.db.prepare(summaryQuery(select)).all(kind,projectId).map(r=>JSON.parse(r.data));
  const runs=rows('runs',`json_set(json_remove(data,${paths(PAGE_SUMMARY_PATHS.runs)}),'$.hasReply',${replied(['result','report.summary'])})`);
  const tasks=rows('tasks',`json_remove(data,${paths(PAGE_SUMMARY_PATHS.tasks)})`);
  const requests=rows('coordinationRequests',`json_set(json_remove(data,${paths(PAGE_SUMMARY_PATHS.requests)}),'$.hasReply',${replied(['result','reportSummary'])})`);
  const runReports=rows('runReports',`json_remove(data,${paths(PAGE_SUMMARY_PATHS.runReports)})`);
  // Launch timestamps feed message progress; the launch input body does not.
  const launches=db.db.prepare(`SELECT json_remove(data,'$.launchInput') AS data FROM records WHERE kind='commands' AND json_extract(data,'$.type')='launch'
    AND json_extract(data,'$.runId') IN (SELECT id FROM records WHERE kind='runs' AND json_extract(data,'$.projectId')=?) ORDER BY rowid`).all(projectId).map(r=>JSON.parse(r.data));
  // Sidebar execution marks for the other projects come from the active-run index, never from their histories.
  const otherActiveRuns=db.activeRuns().filter(r=>r.projectId!==projectId);
  const page={runs,tasks,requests,runReports,launches,otherActiveRuns};
  // Summary objects are private immutable inputs to the page projection, bounded to four recently viewed projects.
  if(revision!=null){cache.delete(projectId);cache.set(projectId,{revision,page});while(cache.size>4)cache.delete(cache.keys().next().value);}
  return page;
}

export const summaryQuery=select=>`SELECT ${select} AS data FROM records WHERE kind=? AND json_extract(data,'$.projectId')=? ORDER BY rowid`;
