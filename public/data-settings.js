import {t} from './i18n.js';
import {timeText} from './time-text.js';
import {formatBytes} from './media.js';
import {autoSave} from './auto-save.js';

/**
 * Settings → Data: what Home and each device store, how much the retention policy would let go, and a cleanup on demand.
 * The numbers come from Home (/api/data/stats asks each online Worker); cleanup runs the same pass as the daily one.
 * Chat history, session turns, attachments and run logs are never part of what is reclaimed, so the page says so.
 */
const el=(tag,className='',text)=>{const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
const KIND_LABELS={sourceSyncCommands:'Sync command records',sourceSyncTransport:'Sync transport receipts',sourceSyncVersions:'Manifest versions',sourceSyncManifests:'Current manifests',sourceSyncBatches:'Sync batches',sourceSyncJournals:'Sync journals',sourceSyncWatchStates:'Folder watch states',events:'Run logs',roomMessages:'Chat messages',nativeTurns:'Session turns',runs:'Runs',commands:'Commands'};
const stamp=value=>timeText(value)||t('Never');

export function createDataSettingsUI({api}){
  const panel=document.querySelector('#settings-data-panel');if(!panel)return {show(){}};
  const form=panel.querySelector('#data-retention-form'),feedback=panel.querySelector('#data-feedback'),table=panel.querySelector('#data-table'),cleanAll=panel.querySelector('#data-clean-all'),refresh=panel.querySelector('#data-refresh');
  const performanceTable=panel.querySelector('#performance-table'),performanceFeedback=panel.querySelector('#performance-feedback'),performanceRefresh=panel.querySelector('#performance-refresh');
  let loading=false,busy=false,last=null,performanceLoading=false,saver=null;
  const note=(text,error=false)=>{feedback.hidden=!text;feedback.textContent=text;feedback.classList.toggle('is-error',error);};
  const mb=bytes=>formatBytes(bytes||0);
  const HEADS=['Device','Database','Sync snapshots','Reclaimable now','Last cleanup',''];
  /** On a phone the table has no head row: each figure carries its heading. */
  const label=(tr,heads)=>{[...tr.children].forEach((td,i)=>{if(heads[i]&&!td.classList.contains('data-note'))td.dataset.label=t(heads[i]);});return tr;};
  function row(name,stats,{target,online=true,disabled=false,reason=''}){
    const tr=el('tr');
    tr.append(el('td','data-name',name));
    if(!stats){const td=el('td','data-note');td.colSpan=5;td.textContent=reason;tr.append(td);return tr;}
    const total=stats.dbBytes+(stats.blobs?.bytes||0),reclaim=stats.reclaimableBytes||0;
    tr.append(el('td','',mb(stats.dbBytes)+(stats.dbFreeBytes>1048576?` (${t('{size} free inside', {size:mb(stats.dbFreeBytes)})})`:'')));
    tr.append(el('td','',stats.blobs?`${mb(stats.blobs.bytes)} · ${stats.blobs.count}`:'—'));
    const r=el('td',reclaim?'data-reclaim':'');r.textContent=reclaim?mb(reclaim):t('Nothing');tr.append(r);
    tr.append(el('td','',stamp(stats.lastCleanupAt)));
    const actions=el('td','data-actions'),button=el('button','secondary compact',t('Clean up'));button.type='button';button.disabled=disabled||busy||!reclaim;button.addEventListener('click',()=>void cleanup(target));actions.append(button);tr.append(actions);label(tr,HEADS);
    // What makes up the store, largest kinds first, with what the policy would let go of each.
    const detail=el('tr','data-detail'),cell=el('td');cell.colSpan=6;const list=el('ul','data-kinds');
    for(const k of (stats.kinds||[]).filter(k=>k.bytes>=65536).slice(0,8))list.append(el('li','',`${t(KIND_LABELS[k.kind]||k.kind)}: ${k.count} · ${mb(k.bytes)}${k.reclaimableCount?` · ${t('{count} ({size}) reclaimable',{count:k.reclaimableCount,size:mb(k.reclaimableBytes)})}`:''}`));
    if(stats.blobs?.reclaimableCount)list.append(el('li','',`${t('Sync snapshots')}: ${t('{count} ({size}) reclaimable',{count:stats.blobs.reclaimableCount,size:mb(stats.blobs.reclaimableBytes)})}`));
    // Home's copies of pictures and videos from devices: cleared automatically, shown so the size is never a surprise.
    if(stats.mediaCache)list.append(el('li','',t('Media cache: {count} files · {size} (dropped after {days} days unused, at most {limit})',{count:stats.mediaCache.count,size:mb(stats.mediaCache.bytes),days:stats.mediaCache.maxAgeDays,limit:mb(stats.mediaCache.limitBytes)})));
    cell.append(list);detail.append(cell);
    const frag=document.createDocumentFragment();frag.append(tr,detail);void total;return frag;
  }
  function render(data){
    last=data;table.replaceChildren();
    const head=el('tr');for(const h of HEADS)head.append(el('th','',h?t(h):''));table.append(head);
    table.append(row(t('Home'),data.home,{target:'home'}));
    for(const d of data.devices||[])table.append(row(d.name||d.nodeId,d.stats||null,{target:d.nodeId,online:d.online,disabled:!d.online||d.upgrade,reason:!d.online?t('Offline'):d.upgrade?t('Upgrade this Worker to see its data'):d.error?t('Unavailable: {message}',{message:d.error}):''}));
    const reclaimable=(data.home?.reclaimableBytes||0)+(data.devices||[]).reduce((sum,d)=>sum+(d.stats?.reclaimableBytes||0),0);
    cleanAll.disabled=busy||!reclaimable;cleanAll.textContent=reclaimable?t('Clean up all ({size})',{size:mb(reclaimable)}):t('Nothing to clean up');
    // A field being typed in keeps its value; the rest show what Home has saved.
    const r=data.retention||{};for(const [name,value] of [['syncCommandDays',r.syncCommandDays??1],['blobDays',r.blobDays??7],['manifestVersions',r.manifestVersions??20]])if(form.elements[name]!==document.activeElement)form.elements[name].value=value;
    if(!form.contains(document.activeElement)||document.activeElement.tagName!=='INPUT')saver?.reset();
  }
  /** Performance reads are independent of Worker storage queries, with no polling while settings are closed. */
  async function loadPerformance(){
    if(performanceLoading||!performanceTable)return;performanceLoading=true;performanceRefresh.disabled=true;
    try{
      const data=await api('/api/data/performance');performanceTable.replaceChildren();
      const head=el('tr');for(const title of ['Time','Operation','Duration (ms)','HTTP'])head.append(el('th','',t(title)));performanceTable.append(head);
      for(const operation of data.operations||[]){const tr=el('tr','data-operation');tr.append(el('td','',stamp(operation.at)),el('td','',operation.operation),el('td','',String(operation.durationMs)),el('td','',[operation.method,operation.status].filter(Boolean).join(' ')||'—'));performanceTable.append(tr);}
      if(!data.operations?.length){const tr=el('tr'),td=el('td','',t('No slow operations observed since Home started.'));td.colSpan=4;tr.append(td);performanceTable.append(tr);}
      performanceFeedback.hidden=true;
    }catch(error){performanceFeedback.textContent=t('Unable to read slow operations: {message}',{message:error.message});performanceFeedback.hidden=false;}
    finally{performanceLoading=false;performanceRefresh.disabled=false;}
  }
  async function load({keepNote=false}={}){if(loading)return;loading=true;refresh.disabled=true;if(!keepNote)note(t('Reading…'));
    try{render(await api('/api/data/stats'));if(!keepNote)note('');}catch(e){note(t('Unable to read data statistics: {message}',{message:e.message}),true);}
    finally{loading=false;refresh.disabled=false;}}
  async function cleanup(target){
    if(busy)return;
    if(!confirm(t('Delete the reclaimable data now? Chat history, session turns, attachments and run logs are never touched.')))return;
    busy=true;if(last)render(last);note(t('Cleaning up… this can take a moment on a large store.'));
    try{const result=await api('/api/data/cleanup',{method:'POST',json:{target}});
      const freed=Object.values(result).reduce((sum,r)=>sum+(r?.bytes||0)+(r?.blobBytes||0),0);
      note(t('Removed {size}.',{size:mb(freed)})+(freed?` ${t('SQLite reuses freed database space. Shrinking the file requires separate maintenance.')}`:''));}
    catch(e){note(t('Cleanup failed: {message}',{message:e.message}),true);}
    finally{busy=false;await load({keepNote:true});}
  }
  // Retention applies as soon as a field is committed; there is no Save button.
  saver=autoSave(form,async()=>{const f=form.elements;
    try{await api('/api/settings/retention',{method:'POST',json:{syncCommandDays:Number(f.syncCommandDays.value),blobDays:Number(f.blobDays.value),manifestVersions:Number(f.manifestVersions.value)}});note(t('Retention saved.'));await load({keepNote:true});}
    catch(err){note(t('Unable to save: {message}',{message:err.message}),true);return false;}});
  cleanAll.addEventListener('click',()=>void cleanup('all'));
  refresh.addEventListener('click',()=>{void load();void loadPerformance();});
  performanceRefresh?.addEventListener('click',()=>void loadPerformance());
  return {show(){void load();void loadPerformance();}};
}
