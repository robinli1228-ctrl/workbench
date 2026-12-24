/**
 * A chat or session whose work ended while it was not open shows a white check on green in the left lists until it is
 * opened. The page works it out from the running marks it already gets, and this browser alone remembers it.
 */
const KEY='wb.unread-marks';
export const sessionRow=({nodeId,runtime,sessionId})=>JSON.stringify([nodeId,runtime,sessionId]);
/** A role's run belongs to its chat, a turn sent from the Sessions page to its session. */
const rowsOf=item=>item.id.startsWith('native:')?[sessionRow(item)]:item.conversationIds||[];

export function createUnreadMarks(storage=()=>localStorage) {
  let marks={running:{},done:[]};
  const save=next=>{if(JSON.stringify(next)===JSON.stringify(marks))return;marks=next;try{storage().setItem(KEY,JSON.stringify(marks));}catch{ /* no storage: the marks last as long as the page */ }};
  const load=()=>{try{const saved=JSON.parse(storage().getItem(KEY));if(saved?.running&&Array.isArray(saved.done))marks=saved;}catch{}};
  return {
    /** With every state from Home: what ran before and runs no more is done. */
    update(executions,workers) {
      load();
      const online=new Set(workers.filter(w=>w.online).map(w=>w.id)),running={};
      for(const item of executions)for(const row of rowsOf(item))running[row]=item.nodeId;
      const done=marks.done.filter(row=>!running[row]);
      // Work on a device that went offline has not ended as far as anyone knows.
      for(const [row,nodeId] of Object.entries(marks.running))if(!running[row]){if(online.has(nodeId))done.push(row);else running[row]=nodeId;}
      save({running,done:[...new Set(done)].slice(-200)});
    },
    opened(row) { if(marks.done.includes(row))save({...marks,done:marks.done.filter(other=>other!==row)}); },
    has:row=>marks.done.includes(row),
  };
}
