/** Shared indexes and bounded browser-only snapshots; never changes the live state. */
export function indexRuns(runs) {
  const result=new Map();
  for(const run of runs){if(!result.has(run.taskId))result.set(run.taskId,[]);result.get(run.taskId).push(run);}
  const times=new Map(runs.map(r=>[r,new Date(r.createdAt||0).getTime()]));
  for(const rows of result.values())rows.sort((a,b)=>times.get(b)-times.get(a));
  return result;
}
export function historyPage(tasks,projectId,limit=50,selectedId=null){
  const all=tasks.filter(t=>t.projectId===projectId).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));
  const rows=all.slice(0,limit),selected=all.find(t=>t.id===selectedId);
  if(selected&&!rows.includes(selected))rows.push(selected);
  return {rows,hasMore:all.length>limit};
}
/** Conservative JSON character bound, stopping before traversing an oversized value. No serialization or cloning. */
function fits(value,budget){
  let left=budget,nodes=50000;
  const visit=v=>{
    if(--nodes<0||left<0)return false;
    if(typeof v==='string'){left-=v.length*6+2;return left>=0;}
    if(v===null||typeof v!=='object'){left-=32;return left>=0;}
    left-=2;
    if(Array.isArray(v)){for(const item of v){left--;if(!visit(item))return false;}}
    else for(const key of Object.keys(v)){left-=key.length*6+4;if(!visit(v[key]))return false;}
    return left>=0;
  };
  return visit(value);
}
const terminal=status=>['succeeded','failed','interrupted','done','cancelled'].includes(status);
export function boundedBootValue(key,value,budget=4*1024*1024){
  // Room snapshots are already bounded by their caller; preserve their exact size semantics.
  if(key!=='state')return JSON.stringify(value).length<=budget?value:null;
  if(fits(value,budget))return value;
  if(key!=='state'||!value?.state)return null;
  const state=value.state,tasks=state.tasks||[],runs=state.runs||[];
  const active=new Set(tasks.filter(t=>!terminal(t.status)&&!['completed','blocked'].includes(t.status)).map(t=>t.id));
  for(const run of runs)if(!terminal(run.status))active.add(run.taskId);
  const recent=tasks.filter(t=>!active.has(t.id)).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));
  for(let count=50;;count=Math.floor(count/2)){
    const keep=new Set([...active,...recent.slice(0,count).map(t=>t.id)]);
    const snapshot={...state,tasks:tasks.filter(t=>keep.has(t.id)),runs:runs.filter(r=>keep.has(r.taskId)||!terminal(r.status))};
    // Historical requests and reports can outweigh the retained runs. Keep their visible links and outstanding requests.
    const requestIds=new Set([...snapshot.tasks,...snapshot.runs].map(row=>row.requestId).filter(Boolean));
    const runIds=new Set(snapshot.runs.map(run=>run.id));
    if(state.requests)snapshot.requests=state.requests.filter(r=>requestIds.has(r.id)||keep.has(r.taskId)||!terminal(r.status));
    if(state.runReports)snapshot.runReports=state.runReports.filter(r=>runIds.has(r.runId??r.id)||requestIds.has(r.requestId));
    if(state.approvals)snapshot.approvals=state.approvals.filter(a=>runIds.has(a.runId)||!['answered','expired','approved','rejected'].includes(a.status));
    const planIds=new Set([...snapshot.runs,...snapshot.tasks].map(row=>row.planId).filter(Boolean));
    if(state.executionPlans)snapshot.executionPlans=state.executionPlans.filter(p=>planIds.has(p.id)||runIds.has(p.sourceRunId)||!['completed','completed_with_issues','blocked','succeeded','failed','cancelled'].includes(p.status));
    const candidate={...value,cursor:null,partial:true,state:snapshot};
    if(fits(candidate,budget))return candidate;
    if(!count)return null;
  }
}

const indexes=new WeakMap();
/** State updates replace collection arrays. Match Array.find's first-row semantics. */
export function rowIndex(rows){
  if(!rows)return new Map();
  let index=indexes.get(rows);
  if(!index){index=new Map();for(const row of rows)if(!index.has(row.id))index.set(row.id,row);indexes.set(rows,index);}
  return index;
}
