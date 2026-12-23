import {createGroupSideAsk} from './group-side-ask.js';
import { t } from './i18n.js';
import { timeText } from './time-text.js';
import {renderMarkdown} from './markdown.js';
import {simplifiedCliOutput} from './output-language.js';
import {UI_ICON,deviceIconEl,workerDisplayName,workerKind,stateBlock} from './role-icons.js';
import {sourceSyncPanel} from './source-sync.js';
import {sideButton,canOpenSide,createSidePreview,setSidePreviewOpener} from './side-preview.js';
import {saveConcurrentWrites} from './concurrent-writes.js';

const el=(tag,className,text)=>Object.assign(document.createElement(tag),{className:className||'',...(text!==undefined?{textContent:text}:{})});
const date=value=>timeText(value)||'Modified time unknown';
const sourceVersion=file=>file.readMode==='recorded'?[t(file.versionEvidence==='recorded_commit'?'Recorded commit':'Source workspace snapshot; execution-time version not recorded'),file.sourceCommit?.slice(0,12),file.sha256?`SHA256 ${file.sha256.slice(0,12)}`:''].filter(Boolean).join(' · '):'';
const fileState=file=>file.error?t('Read failed'):file.readMode==='recorded'?t('Read-only source file'):file.syncState==='conflict'?t('Sync conflict'):file.path
  ?[t('Available on Mac'),file.syncState==='disabled'?t('Sync disabled'):file.syncState==='pending'?t('Sync pending'):null].filter(Boolean).join(' · ')
  :t(file.syncState==='disabled'?'Sync disabled':file.syncState==='pending'?'Waiting for local synchronization':'Local file not found.');

/** Reuses existing file reading; late responses must not overwrite new content after switching projects or closing the dialog. */
export function createWorkspaceInspector({api,documentPreview,getProject,getData,openDevices,openProjectFolder,refreshState=async()=>{},onError=()=>{},onSideAskOpen=()=>{},getConversationId=()=>getProject()?.id}) {
  const sourceSync=sourceSyncPanel({api,getProject,getData});
  const names=['roles','artifacts','preview','ask'],titles={roles:'Role Settings',artifacts:'Recent Outputs',preview:'Side preview',ask:'Side question'};
  const panels=Object.fromEntries(names.map(name=>[name,document.querySelector(`#inspector-${name}`)]));
  const preview=createSidePreview({t,emptyText:t('Open a document, then choose Open on the right.')});panels.preview.append(preview.root);
  setSidePreviewOpener({key:'groups',available:()=>document.body.dataset.navigationMode==='groups'&&Boolean(getProject()),open:item=>{if(document.body.dataset.inspector==='hidden')document.querySelector('#toggle-inspector')?.click();select('preview');void preview.open(item);}});
  const tabs=[...document.querySelectorAll('.inspector-tabs [role="tab"]')],list=document.querySelector('#recent-artifact-list'),note=document.querySelector('#artifacts-note');
  const tabIcons={roles:UI_ICON.roles,artifacts:UI_ICON.original,preview:UI_ICON.sideOpen,ask:UI_ICON.sideAsk};
  tabs.forEach((tab,i)=>{tab.innerHTML=tabIcons[names[i]];tab.querySelector('svg').setAttribute('aria-hidden','true');});
  const dialog=document.querySelector('#artifact-detail-dialog'),content=document.querySelector('#artifact-detail-content');
  const refresh=document.querySelector('#refresh-artifacts');refresh.innerHTML=UI_ICON.refresh;
  const manage=document.querySelector('#manage-inspector-devices');manage.innerHTML=UI_ICON.settings||UI_ICON.project;manage.addEventListener('click',openDevices);
  // Quick switch for the project's concurrent edits, shown while a project is open; the project settings page has the same switch.
  const concurrent=document.querySelector('#toggle-concurrent-writes');concurrent.innerHTML=UI_ICON.concurrent;concurrent.querySelector('svg').setAttribute('aria-hidden','true');
  function syncConcurrent(){
    const project=getProject(),on=project?.allowConcurrentWrites===true,label=t(on?'Concurrent edits: on (click to turn off)':'Concurrent edits: off (click to turn on)');
    concurrent.hidden=!project;concurrent.setAttribute('aria-pressed',String(on));concurrent.title=label;concurrent.setAttribute('aria-label',label);
  }
  // Pause or resume this project's file sync from Device Management: pausing stops every running sync and the devices'
  // folder watching at once (a slow device link stops filling up); resuming picks up the changes made meanwhile.
  const syncPause=document.querySelector('#toggle-sync-pause');let syncConfig=null,syncFor=null,syncAt=0;
  const syncNote=el('p','workspace-note inspector-sync-paused',t('File sync paused; resume it with the button above.'));syncNote.hidden=true;document.querySelector('#inspector-device-list').before(syncNote);
  const syncUrl=id=>`/api/projects/${encodeURIComponent(id)}/source-sync`;
  function paintSync(){
    const on=Boolean(getProject()&&syncConfig?.enabled),paused=Boolean(syncConfig?.paused);syncPause.hidden=!on;syncNote.hidden=!(on&&paused);if(!on)return;
    syncPause.innerHTML=UI_ICON[paused?'play':'pause'];syncPause.querySelector('svg')?.setAttribute('aria-hidden','true');
    const label=t(paused?'File sync paused (click to resume)':'Pause file sync (stops all running sync)');
    syncPause.setAttribute('aria-pressed',String(paused));syncPause.title=label;syncPause.setAttribute('aria-label',label);
  }
  async function loadSync(force=false){
    const id=getProject()?.id||null;if(id!==syncFor){syncFor=id;syncConfig=null;syncAt=0;paintSync();}
    if(!id||!force&&Date.now()-syncAt<15000)return;syncAt=Date.now();
    try{const config=await api(`${syncUrl(id)}/config`);if(syncFor===id){syncConfig=config;paintSync();}}catch{ /* Older Home or no access: no button. */ }
  }
  syncPause.addEventListener('click',async()=>{
    const id=getProject()?.id;if(!id||syncPause.disabled||!syncConfig?.enabled)return;syncPause.disabled=true;
    try{const config=await api(`${syncUrl(id)}/pause`,{method:'POST',json:{paused:!syncConfig.paused}});if(syncFor===id)syncConfig=config;}
    catch(error){onError(error);}
    finally{syncPause.disabled=false;paintSync();void loadSync(true);}
  });
  concurrent.addEventListener('click',async()=>{
    const project=getProject();if(!project||concurrent.disabled)return;concurrent.disabled=true;
    try{if(await saveConcurrentWrites({api,getData,projectId:project.id,enabled:concurrent.getAttribute('aria-pressed')!=='true'})!==null)await refreshState({quiet:true});}
    catch(error){onError(error);}
    finally{concurrent.disabled=false;syncConcurrent();}
  });
  const sideAsk=createGroupSideAsk({api,getData,onError,getScope:()=>[getProject()?.id,getConversationId()],show(){select('ask');onSideAskOpen();}});
  let selected='roles',projectId=null,generation=0,detailVersion=0,loadedAt=0,busy=false,again=false,outdated=false;
  document.querySelector('#close-artifact-detail').addEventListener('click',()=>dialog.close());
  // Sessions page (desktop): "Open on the right" pins the file text beside the chat; shown once the text has loaded.
  let sideItem=null;const side=sideButton('icon-button artifact-detail-side',t('Open on the right'),()=>sideItem,{before:()=>dialog.close()});side.hidden=true;
  document.querySelector('#close-artifact-detail').before(side);
  dialog.addEventListener('close',()=>{detailVersion++;});
  async function detail(file){
    const path=file.relativePath||file.path||file.originPath;
    if(/\.(?:md|markdown|txt)$/i.test(path||'')){void documentPreview.open(path,file.shared?{kind:'project',projectId:file.projectId,scopeId:file.scopeId}:{kind:'run',runId:file.runId,readMode:file.readMode,sha256:file.sha256,sourceCommit:file.sourceCommit,versionEvidence:file.versionEvidence},{onError:listOutdated});return;}
    const version=++detailVersion;
    document.querySelector('#artifact-detail-title').textContent=file.name;
    const worker=getData().workers.find(w=>w.id===file.nodeId);
    document.querySelector('#artifact-detail-meta').textContent=`${file.type} · ${fileState(file)}${worker?` · ${worker.name}`:''}\n${file.path||''}${sourceVersion(file)?`\n${sourceVersion(file)}`:''}`;
    content.textContent='Reading file…';side.hidden=true;sideItem=null;dialog.showModal();
    if(!file.shared&&!file.path){content.textContent=file.error||t('Local file not found.');return;}
    // An older Worker may only lack the metadata query; the existing content API still works, so details are not blocked.
    const previewPath=file.relativePath||file.path,markdown=/\.(md|markdown)$/i.test(previewPath),text=/\.(md|markdown|txt)$/i.test(previewPath);
    try{
      const result=await api(file.shared?`/api/projects/${encodeURIComponent(file.projectId)}/local-file?${new URLSearchParams({scopeId:file.scopeId,path})}`:`/api/runs/${encodeURIComponent(file.runId)}/${text?'document':'file'}?${new URLSearchParams({path,...(file.readMode==='recorded'?{source:'recorded',sha256:file.sha256,...(file.sourceCommit?{commit:file.sourceCommit}:{})}:{})})}`);
      if(version!==detailVersion||!dialog.open)return;
      if(result.shared){document.querySelector('#artifact-detail-meta').textContent=`${fileState(result)}\n${result.path||''}`;
        if(result.content===null){content.textContent=t(result.preview==='binary'?'Binary file; preview unavailable.':result.preview==='too_large'?(result.reason==='serialized_response_limit'?'Text preview exceeds the serialized response size limit.':'Local file exceeds the 600 KB text preview limit.'):result.syncState==='pending'?'Waiting for local synchronization':'Local file not found.');return;}}
      content.replaceChildren(markdown?renderMarkdown(simplifiedCliOutput(result.content)):el('pre','artifact-code',result.content));
      sideItem={title:file.name,subtitle:file.path||'',copyText:markdown?simplifiedCliOutput(result.content):result.content,render:()=>{const box=el('div','artifact-side-content');box.append(markdown?renderMarkdown(simplifiedCliOutput(result.content)):el('pre','artifact-code',result.content));return box;}};
      side.hidden=!canOpenSide();
      if(result.syncState==='conflict'||result.syncState==='pending')content.prepend(el('p','workspace-note',t(result.syncState==='conflict'?'Conflict detected; showing actual local file.':'Showing local changes; synchronization pending.')));
    }catch(error){
      listOutdated(error);
      if(version===detailVersion&&dialog.open)content.textContent=t('Unable to preview online: {message}. File info is kept; view it in the workspace of the corresponding device.', { message: error.message });
    }
  }
  /** One project-output row; the Sessions panel reuses it so both views open files through the same detail dialog. */
  function artifactRow(file){
    const button=el('button','artifact-row');button.type='button';
    const type=el('span','artifact-filetype',file.type.slice(0,6));type.dataset.kind=/MD|TXT|DOCX|PDF/.test(file.type)?'document':'code';
    // One time: the newest of the write record, the newest mention and the file's modification (Home picks it).
    const latest=file.latest||{kind:file.sourceKind==='write'?'write':'reference',at:file.recordedAt,runtime:file.runtime,roleName:null};
    const who=latest.kind==='write'?latest.runtime:latest.kind==='reference'?latest.roleName:null;
    // Role and CLI names are the user's own labels: kept out of the page translator, which would rename e.g. a role called 总管.
    const meta=el('small','',t(latest.kind==='write'?'File write record':latest.kind==='modified'?'Locally modified':'Mentioned in reply'));
    if(who){const name=el('span','',who);name.setAttribute('translate','no');meta.append(' · ',name);}
    if(latest.at)meta.append(` · ${date(latest.at)}`);
    const body=el('span','artifact-row-body');body.append(el('strong','',file.name),meta);
    if(file.path){const path=el('small','artifact-local-path',file.path);path.setAttribute('translate','no');body.append(path);}
    body.append(el('small',file.error||file.syncState==='conflict'?'artifact-warning':'',fileState(file)));
    if(sourceVersion(file))body.append(el('small','artifact-local-path',`${getData().workers.find(w=>w.id===file.nodeId)?.name||file.nodeId} · ${sourceVersion(file)}`));
    if(file.error)body.append(el('small','artifact-warning',t(file.error)));
    button.title=`${file.path||''}\n${file.source}${file.roleName?` · ${file.roleName}`:''}`;
    button.append(type,body);button.addEventListener('click',()=>void detail(file));
    return button;
  }
  /** Home answers from its kept list at once and checks the devices behind it; the page shows the kept list, then waits for the new one. */
  function show(result){
    list.replaceChildren();
    const base=t(result.partial?'Showing partial outputs from recent runs · see the conversation log for earlier records':'Write records and reply references are shown separately; contents come from the bound Mac.');
    const checked=result.checkedAt?t(result.refreshing?'Checked {time} · checking devices again…':result.checkError?'Checked {time} · the new check failed: {message}':'Checked {time}',{time:date(result.checkedAt),message:result.checkError}):'';
    // One short line; what the list is made of sits in the tooltip. A cut list always says so.
    note.textContent=result.partial&&checked?`${base} · ${checked}`:checked||base;note.title=base;
    // Files the page cannot read are folded into one line at the end instead of sitting between real outputs.
    const readable=result.items.filter(file=>!file.error),unreadable=result.items.filter(file=>file.error);
    for(const file of readable)list.append(artifactRow(file));
    if(unreadable.length){const box=el('details','artifact-unreadable');box.append(el('summary','',t('{count} more files cannot be read',{count:unreadable.length})));for(const file of unreadable)box.append(artifactRow(file));list.append(box);}
    if(!result.items.length)list.append(stateBlock('original','No recognizable outputs yet. File write records and file links in replies will appear here.'));
  }
  // A card from a kept list whose file changed since: check the list again so the next open matches.
  // Without the tab open the check waits for its next load; during a load it follows that one.
  function listOutdated(error){if(/hash_changed|commit_changed/.test(error?.message||'')){outdated=true;void load(true);}}
  async function load(force=false){
    force||=outdated;if(busy&&force)again=true;
    if(selected!=='artifacts'||!projectId||busy||(!force&&Date.now()-loadedAt<30000))return;
    outdated=false;
    const version=generation,id=projectId,url=`/api/projects/${encodeURIComponent(id)}/artifacts`;busy=true;refresh.disabled=true;
    if(!list.childElementCount)note.textContent='Checking recent outputs and device files…';
    try{
      let result=await api(force?`${url}?refresh=1`:url);
      // A check behind the kept list: wait for it (Home answers after at most a minute), a few times at most.
      for(let round=0;version===generation;round++){
        show(result);loadedAt=Date.now();
        if(!result.refreshing||round>=5)break;
        result=await api(`${url}?wait=1`);
      }
    }catch(error){if(version===generation){note.textContent=t('Read failed: {message}', { message: error.message });loadedAt=Date.now();}}
    finally{if(version===generation){busy=false;refresh.disabled=false;if(again){again=false;void load(true);}}}
  }
  function select(name){
    selected=name;sideAsk.clear.hidden=name!=='ask';for(const [key,panel] of Object.entries(panels))panel.hidden=key!==name;
    document.querySelector('#inspector-title').textContent=titles[name];
    document.querySelector('#node-sidebar').setAttribute('aria-label',titles[name]);
    document.querySelector('#inspector-role-actions').hidden=name!=='roles';
    refresh.hidden=name!=='artifacts';
    tabs.forEach((tab,i)=>{const active=names[i]===name;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;});
    void load();sourceSync.render();
  }
  tabs.forEach((tab,i)=>{tab.addEventListener('click',()=>select(names[i]));tab.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?names.length-1:(i+(event.key==='ArrowRight'?1:-1)+names.length)%names.length;select(names[next]);tabs[next].focus();}});});
  refresh.addEventListener('click',()=>void load(true));
  return {artifactRow,showSyncConflicts:sourceSync.showConflicts,openSideAsk:message=>sideAsk.open(message),render(){
    sourceSync.render();sideAsk.syncScope();
    syncConcurrent();void loadSync();
    const next=getProject()?.id||null;
    if(next!==projectId){if(selected==='ask')select('roles');projectId=next;generation++;detailVersion++;if(dialog.open)dialog.close();loadedAt=0;busy=false;again=outdated=false;refresh.disabled=false;list.replaceChildren();note.textContent=next?'':'Please select a project';}
    const devices=document.querySelector('#inspector-device-list');devices.replaceChildren();
    for(const worker of getData().workers||[]){
      const row=el('button','inspector-device-row'),local=workerKind(worker)==='local';row.type='button';
      const name=workerDisplayName(worker);
      row.title=local?t('Open project folder on {name}',{name}):name;
      row.append(deviceIconEl(worker),el('span','',name),el('small',`settings-chip ${worker.online?'ok':'off'}`,worker.online?'Online':'Offline'));
      row.addEventListener('click',()=>local?void openProjectFolder(worker,row):openDevices());devices.append(row);
    }
    if(!devices.childElementCount)devices.append(el('p','artifact-list-note','No devices registered'));
    void load();
  }};
}

/** The divider is enabled on desktop only; width is bounded and persisted, and the touch drawer still uses its original 90vw. */
export function initWorkspaceColumns(){
  const shell=document.querySelector('.app-shell'),left=document.querySelector('.project-sidebar'),right=document.querySelector('.node-sidebar');
  const media=matchMedia('(min-width: 1001px)'),key='agent-workbench.column-widths';
  let sizes={left:260,right:320};try{const saved=JSON.parse(localStorage.getItem(key));if(Number.isFinite(saved?.left)&&Number.isFinite(saved?.right))sizes={left:saved.left,right:saved.right};}catch{}
  // Every right-side tab shares one width (the user widens it by hand when reading a preview), so the column never jumps.
  const slot=side=>side;
  function apply(){
    if(!media.matches)return;
    const slotRight=slot('right'),leftMax=Math.min(380,innerWidth-320-420),rightMax=Math.min(960,innerWidth-sizes.left-420);
    sizes.left=Math.max(180,Math.min(leftMax,sizes.left));sizes[slotRight]=Math.max(280,Math.min(rightMax,sizes[slotRight]));
    shell.style.setProperty('--project-width',`${sizes.left}px`);shell.style.setProperty('--inspector-width',`${sizes[slotRight]}px`);
    for(const [name,side,node] of [['project','left',left],['inspector','right',right]]){const bar=document.querySelector(`#${name}-splitter`);bar.setAttribute('aria-valuenow',String(Math.round(sizes[slot(side)])));bar.setAttribute('aria-valuemin',side==='left'?'180':'280');bar.setAttribute('aria-valuemax',String(Math.round(side==='left'?leftMax:rightMax)));bar.style.left=side==='left'?`${node.getBoundingClientRect().right}px`:`${node.getBoundingClientRect().left}px`;}
  }
  for(const [name,side] of [['project','left'],['inspector','right']]){
    const bar=document.querySelector(`#${name}-splitter`);let drag;
    const save=()=>{try{localStorage.setItem(key,JSON.stringify(sizes));}catch{}};
    const end=()=>{if(!drag)return;drag=null;document.body.classList.remove('resizing-columns');save();};
    bar.addEventListener('pointerdown',e=>{if(!media.matches||e.button!==0)return;e.preventDefault();drag={x:e.clientX,slot:slot(side),width:sizes[slot(side)]};bar.setPointerCapture(e.pointerId);document.body.classList.add('resizing-columns');});
    bar.addEventListener('pointermove',e=>{if(!drag)return;sizes[drag.slot]=drag.width+(e.clientX-drag.x)*(side==='left'?1:-1);apply();});
    bar.addEventListener('pointerup',end);bar.addEventListener('lostpointercapture',end);
    bar.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();sizes[slot(side)]+=(e.key==='ArrowRight'?16:-16)*(side==='left'?1:-1);apply();save();});
    bar.addEventListener('dblclick',()=>{const target=slot(side);sizes[target]=target==='left'?216:320;apply();save();});
  }
  new ResizeObserver(apply).observe(shell);
  new ResizeObserver(apply).observe(left);window.addEventListener('resize',apply);apply();
}
