import {indexRuns,historyPage} from './render-budget.js';
import {parseQuotaResetDate} from './quota-state.js';
// First: a share link points the saved selection at the shared chat or session before anything below reads it.
import './share-mode.js';
import {rememberPlace} from './last-place.js';
import {createUnreadMarks} from './unread-marks.js';
import {createAiOverview} from './ai-overview.js';
import {assistantUI,isAssistant,ordinaryProjects} from './assistant.js';
import {copyText,pendingAction,bindPendingAction,bindCopyFeedback} from './role-icons.js';
import {createSharePanel} from './share-settings.js';
import {createDocumentPreview} from './side-preview.js';
import {deliveryRepositorySummary} from './delivery-summary.js';
import {renderRetiredCommandWarning} from './retired-commands.js';
import {createConversationTaskUI} from './conversation-tasks.js';
import {createDataSettingsUI} from './data-settings.js';
import {createRemoteAccessSettingsUI} from './remote-access-settings.js';
import {createChatReadReporter,createDesktopAttention,createNotificationSettings,startPresence} from './notification-settings.js';
import { t, getLanguage, setLanguage, onLanguageChange, syncLanguageWithBackend } from './i18n.js';
import { clockText, fullTimeText, timeText } from './time-text.js';
import { trackLoading } from './load-bar.js';
import {activityBlock,classifyStep,createPreviewSheet,taskBlock,stepTitle,elapsedText} from './native-transcript.js';
import stepZh from './locales/native-takeover-zh.js';
import {renderMarkdown} from './markdown.js';
import {simplifiedCliOutput} from './output-language.js';
import {createNativeSessionUI} from './native-sessions.js';
import {createListOrder} from './list-order.js';
import {installSelectControls} from './select-controls.js';
import {renderModelUsageNotice} from './model-usage.js';

installSelectControls();
import {roleContextRing} from './context-usage.js';
import {latestTerminalRun} from './role-history.js';
import {createHistoryViewer} from './history-view.js';
import {executionProgressLabels} from './execution-progress.js';
import {createLiveScene} from './live-scene.js';
import { createRoomUI, createRoleRefresh } from './room.js';
import { projectSettings } from './project-settings.js';
import {chatRoleModel,createGroupConversationUI} from './group-conversations.js';
import {createProjectTeamCopyUI} from './project-team-copy.js';
import { agentIconEl, agentWatermarkEl, machineIconEl, quotaForRole, roleActivity, roleNameQuota, UI_ICON, deviceIconEl, workerDisplayName, workerKind, setActionIcon, projectIconAssignments, projectIconEl, closeIcon, bindDescriptionNotes, stateBlock } from './role-icons.js';
import {fastButton,fastNote,roleFast} from './fast-replies.js';
import { desktopSettings, settingsIcon, layoutSettings, activateSettingsTab, showSelectedTab, normalizeSettingsTab, settingsView, initProjectSettingsTabs } from './settings-page.js';
import { supervisorSettings } from './supervisor-settings.js';
import { roleTemplatesUI } from './role-templates.js';
import { rememberSupervisorChoice, projectSetupUI } from './project-setup.js';
import { deviceEntries, platformAdminUI } from './platform-admin.js';
import { projectSpaceUI } from './project-space.js';
import { platformMemoryUI } from './platform-memory.js';
import { pluginsUI } from './plugins.js';
import { accessSession, bootClear, bootRead, bootWrite, markOwnerPage, savedLater } from './boot-cache.js';
import { tokenUsageUI } from './token-usage.js';
import { createScheduledJobsUI } from './scheduled-jobs.js';
import { formatGitVersionStatus, formatProjectGitSummary } from './git-version.js';
import { runTimeline, runTasks, formatTokenMillions, partitionRunLog, displayRunInput, contextUsageLabel, mergeRunEvents, shouldShowFinalResult, toolStatusLabel, stripAnsi, taskRunDisplayStatus } from './run-log-data.js';
import {createWorkspaceInspector,initWorkspaceColumns} from './workspace-inspector.js';
import {applyStateUpdate} from './state-data.js';
import {createLiveUpdates,createHiddenTurn} from './live-updates.js';
import { TOKEN_KEY, readApiToken, saveApiToken } from './browser-token.js';
import { elapsedEl, startElapsedTicker } from './elapsed.js';
import { createBackNavigation, createBackStep } from './back-navigation.js';

const DRAFT_KEY = 'agent-workbench.drafts';
const COMMAND_KEY = 'agent-workbench.commands';
const POLL_INTERVAL = 10_000;
const STATE_REQUEST_TIMEOUT = 20_000;

const dom = {
  connectionNote: document.querySelector('#connection-note'),
  apiToken: document.querySelector('#api-token'),
  saveToken: document.querySelector('#save-token'),
  projectList: document.querySelector('#project-list'),
  roleList: document.querySelector('#role-list'),
  projectGitSummary: document.querySelector('#project-git-summary'),
  settingsDeviceList: document.querySelector('#settings-device-list'),
  promptsForm: document.querySelector('#platform-prompts-form'),
  promptsDialog: document.querySelector('#platform-prompts-dialog'),
  promptsUpdated: document.querySelector('#platform-prompts-updated'),
  promptsFeedback: document.querySelector('#platform-prompts-feedback'),
  workspaceTitle: document.querySelector('#workspace-title'),
  mobileDeviceCount: document.querySelector('#mobile-device-count'),
  versionLabel: document.querySelector('#version-label'),
  globalError: document.querySelector('#global-error'),
  desktopDialog: document.querySelector('#remote-desktop-dialog'),
  desktopDevice: document.querySelector('#remote-desktop-device'),
  desktopFeedback: document.querySelector('#remote-desktop-feedback'),
  emptyState: document.querySelector('#empty-state'),
  contentGrid: document.querySelector('#content-grid'),
  projectFormPanel: document.querySelector('#project-form-panel'),
  settingsPage: document.querySelector('#settings-page'),
  projectForm: document.querySelector('#project-form'),
  runDialog: document.querySelector('#run-dialog'),
  runTitle: document.querySelector('#run-dialog-title'),
  runSession: document.querySelector('#run-dialog-session'),
  runCreated: document.querySelector('#run-dialog-created'),
  runStatus: document.querySelector('#run-dialog-status'),
  taskList: document.querySelector('#task-list'),
  taskDetail: document.querySelector('#task-detail'),
  fileDialog: document.querySelector('#file-dialog'),
  fileDialogTitle: document.querySelector('#file-dialog-title'),
  fileContent: document.querySelector('#file-content')
};
dom.settingsHomeVersion = document.querySelector('#settings-home-version');

const app = {
  data: { projects: [], roles: [], roleTemplates: [], conversationRoleModels: [], conversationRoleFast: [], nativeFast: {}, tasks: [], runs: [], workers: [], approvals: [], settings: {}, promptDefaults: {}, version: '', builtinPlugins: [] },
  selectedProjectId: sessionStorage.getItem('agent-workbench.project') || null,
  selectedConversationId:sessionStorage.getItem('agent-workbench.conversation')||sessionStorage.getItem('agent-workbench.project')||null,
  selectedTaskId: sessionStorage.getItem('agent-workbench.task') || null,
  token: readApiToken(),
  authPromptShown: false,
  drafts: readSessionJson(DRAFT_KEY, { project: {}, tasks: {} }),
  commands: readSessionJson(COMMAND_KEY, {}),
  nodeSelections: {},
  events: [],
  files: [],
  detailTab: 'output',
  detailRunId: null,
  loadedRunId: null,
  detailError: '',
  pollTimer: null,
  requestVersion: 0,
  loadingState: false,
  lastStateAt: null,
  stateCache: null,
  stateGeneration: 0,
  chatPosition: {},
  fullRun: null,
  fullTask: null,
  detailFetch: null,
  pendingStateRefresh: false,
  refreshWaiters: [],
  desktopChainVersion: 0,
  fileReadVersion: 0
};
// Set once the sessions UI exists; the dot can render before that, while the page is still connecting.
let sessionProjectId=()=>null;
app.view = 'workspace';
// The page last shown in the workspace (groups, sessions or settings): coming back to a chat opens its latest message.
let shownPage = null;
app.settingsTab = 'general';
const groupListNote=create('p','workspace-note');groupListNote.id='group-list-note';groupListNote.hidden=true;dom.projectList.before(groupListNote);
bindDescriptionNotes(document.querySelector('#inspector-title'),[document.querySelector('#role-refresh-feedback'),document.querySelector('#role-sidebar-note')],{key:'roles',visible:()=>document.body.dataset.navigationMode==='groups',watch:[document.body,document.querySelector('#inspector-roles')]});
const projectOrder=createListOrder({container:dom.projectList,scope:'projects',onEnd:()=>renderProjects(),onError:message=>{groupListNote.textContent=message;groupListNote.hidden=false;setError(message);}});
let nextRoleClockChange=Infinity;
const roleOrder=createListOrder({container:dom.roleList,scope:()=>`roles:${app.selectedProjectId||''}`,onEnd:()=>renderRoles(),onError:setError});

const statusLabels = {
  draft: 'Draft', ready: 'Ready', in_progress: 'In progress', in_review: 'In review',
  awaiting_acceptance: 'Awaiting acceptance', blocked: 'Blocked', done: 'Accepted', completed: 'Completed', cancelled: 'Cancelled',
  queued: 'Queued', starting: 'Starting', running: 'Running', waiting_user: 'Awaiting confirmation',
  stopping: 'Stopping', reconciling: 'Awaiting node confirmation', succeeded: 'Succeeded',
  failed: 'Failed', interrupted: 'Stopped'
};

if (dom.apiToken) dom.apiToken.value = app.token;
for (const [id, name, label] of [
  ['refresh-state', 'refresh', 'Refresh'],
  ['show-project-settings', 'gear', 'Project Settings'],
  ['toggle-inspector', 'panel', 'Hide right panel'],
  ['add-role-sidebar', 'plus', 'New role'],
  ['refresh-role-status', 'refresh', 'Refresh role status and remaining quota']
]) {
  const el = document.querySelector(`#${id}`);
  if (el) { el.innerHTML = UI_ICON[name]; el.title = label; el.setAttribute('aria-label', label); }
}
/** Fast replies of a role in the open chat, from its next message on. What it costs, or why it cannot, shows on the card's last line for a moment: a phone has no tooltip. */
const roleFastNotes=new Map(),roleFastSaving=new Set();
async function toggleRoleFast(role){
  const chat=app.selectedConversationId||role.projectId,note=`${chat}|${role.id}`,state=roleFast(app.data,role,chat),fast=!state.chosen;
  if(roleFastSaving.has(note))return;
  const say=text=>{clearTimeout(roleFastNotes.get(note)?.timer);if(text)roleFastNotes.set(note,{text,timer:setTimeout(()=>{roleFastNotes.delete(note);renderRoles();},6000)});else roleFastNotes.delete(note);renderRoles();};
  if(fast&&state.option.state!=='ready')return say(fastNote(state.option));
  roleFastSaving.add(note);
  try{
    const saved=await api(`/api/projects/${encodeURIComponent(role.projectId)}/conversations/${encodeURIComponent(chat)}/fast`,{method:'PUT',json:{roleIds:[role.id],fast}});
    app.data.conversationRoleFast=[...(app.data.conversationRoleFast||[]).filter(old=>!saved.some(item=>item.id===old.id)),...saved];
    say(fast?fastNote(state.option):'');void refreshState({quiet:true});
  }catch(error){say(t(error.message));}finally{roleFastSaving.delete(note);}
}
/** Use the chat's next-turn model without replacing the role ID used for activity and session lookups. */
function currentChatRole(role) {
  const choice=chatRoleModel(app.data.conversationRoleModels,role,app.selectedConversationId||role.projectId);
  return choice ? {...role,model:choice.model,effort:choice.effort??null} : role;
}
const roleRefresh=createRoleRefresh({api,refreshState,getData:()=>({...app.data,roles:[...(app.data.supervisorRoles||[]),...app.data.roles]}),getProject:getCurrentProject,getProbeRole:currentChatRole,
  button:document.querySelector('#refresh-role-status'),feedback:document.querySelector('#role-refresh-feedback'),onUpdate:()=>renderRoles()});
const liveScene=createLiveScene({api,getProjectId:()=>app.selectedProjectId,onNewSession:role=>nativeSessionUI.openNew({nodeId:role.nodeId,runtime:role.runtime}),onResumeSession:role=>openRoleTerminal(role)});
const runOriginal=createHistoryViewer({api,inline:true});
const runStepText=(key,params={})=>getLanguage()==='zh'&&stepZh[key]?stepZh[key].replace(/\{(\w+)\}/g,(_,k)=>String(params[k]??'')):t(key,params);
const runPreview=createPreviewSheet(dom.runDialog,runStepText);
let originalRunSnapshot=null;
const documentPreview=createDocumentPreview({api});
const room = createRoomUI({ api, showChatPage, documentPreview, openSideAsk:message=>inspector.openSideAsk(message), refreshState, openTask, stopRun, decideApproval, create, formatTime, setError, configureDevice(projectId, nodeId) {
  if (app.data.projects.some(p => p.id === projectId)) { app.selectedProjectId=projectId;openSettings('project'); }
} });
// Icons are for utility actions only (close, add, edit, refresh, settings). Commit actions such as send, save, prepare and delete
// stay text-only, the same as the confirm buttons at the bottom of dialogs, so a row never mixes the two styles.
for(const [selector,icon,label] of [
  ['#close-settings-page, dialog button.icon-button[id^="close-"], #folder-close, #close-project-form','close'],['#show-device-enroll','plus'],
  ['[data-prompt-edit]','edit'],['#edit-conversation-organizer','edit','Edit background organizing'],['#edit-memory-organizer','edit','Edit memory organizing'],['#manage-role-templates','edit','Manage role templates'],['#edit-api-token','edit'],
  ['#token-usage-refresh','refresh'],['#open-project-timers','history'],
  ['#refresh-followup','refresh'],['#view-followup','log'],['#data-refresh','refresh'],['#performance-refresh','refresh'],['#check-software-updates','refresh'],
  ['#copy-setup-guide','copy'],['#toggle-setup-guide','overview']
])document.querySelectorAll(selector).forEach(button=>setActionIcon(button,icon,label));
const projectsUI = projectSettings({ api, getData: () => app.data, getProject: getCurrentProject, getConversationId:()=>app.selectedConversationId, refreshState, create, setError, openSettings, closeSettings,openTask });
const supervisorsUI = supervisorSettings({ api, getData: () => app.data, getProject: getCurrentProject, getConversationId:()=>app.selectedConversationId, refreshState, create,openTask });
// The role settings show the chat's own model and effort: right after switching to a chat whose state is not loaded yet, a
// card click waits for that state instead of showing the project's model as the chat's.
let pendingRoleOpen=null;
const chatStateReady=()=>{const {selectedProjectId:projectId,selectedConversationId:conversationId,stateCache}=app;
  return stateCache?.projectId===projectId&&(stateCache?.conversationId||projectId)===(conversationId||projectId)&&Boolean(stateCache?.state);};
function openRoleSettings(roleId,isSupervisor){
  if(isAssistant(getCurrentProject()))return openSettings('assistant');
  const open=()=>isSupervisor?supervisorsUI.open():room.openRoleEditor(roleId);
  pendingRoleOpen=chatStateReady()?null:{generation:app.stateGeneration,projectId:app.selectedProjectId,at:Date.now(),open};
  if(!pendingRoleOpen)open();
}
// Only in the group chat view, for the same chat and project, and soon (a failed read does not open it much later).
function openPendingRole(){
  if(!pendingRoleOpen)return;
  const {generation,projectId,at,open}=pendingRoleOpen;
  if(generation!==app.stateGeneration||projectId!==app.selectedProjectId||Date.now()-at>15000||nativeSessionUI.active()){pendingRoleOpen=null;return;}
  if(chatStateReady()){pendingRoleOpen=null;open();}
}
const roleTemplates = roleTemplatesUI({ api, getData: () => app.data, refreshState, create });
const setupUI = projectSetupUI({ api, getData: () => app.data, getProject: getCurrentProject, refreshState, create, setError,openFolder:projectsUI.openFolder });
const platformUI = platformAdminUI({api,getData:()=>app.data,refreshState,create});
const spacesUI = projectSpaceUI({api,getData:()=>app.data,getProject:getCurrentProject,refreshState,create,openFolder:(...args)=>projectsUI.openFolder(...args)});
const memoryUI = platformMemoryUI({api,getData:()=>app.data,create,formatTime,visible:()=>app.view==='settings'&&app.settingsTab==='memory'});
const pluginsPage = pluginsUI({api,create,formatTime,getData:()=>app.data,refreshState,remoteAccess:()=>remoteAccessUI,visible:()=>app.view==='settings'&&app.settingsTab==='plugins',switched:id=>{if(id==='wechat')assistantPage.showWechat();}});
const tokenUI = tokenUsageUI({api,getData:()=>app.data,create});
const dataUI = createDataSettingsUI({api});
const assistantPage = assistantUI({api,getData:()=>app.data,refreshState,create,openSettings,unread:{has:row=>unread.has(row)},
  isOpen:()=>document.body.dataset.navigationMode==='groups'&&app.view!=='settings'&&isAssistant(getCurrentProject()),isShown:()=>app.view==='settings'&&app.settingsTab==='assistant',wechatShown:()=>app.view==='settings'&&app.settingsTab==='plugins',formatTime,
  open:async projectId=>{
    // Chosen before the mode changes, or the chat shown last would count as read.
    selectProject(projectId);if(nativeSessionUI.active())document.querySelector('button[data-mode="groups"]').click();
    closeSettings();setError('');mobilePanel('chat');render();await refreshState({quiet:true});
  }});
const schedulesUI = createScheduledJobsUI({api,getData:()=>app.data,getProject:getCurrentProject,getConversationId:()=>app.selectedConversationId,refreshState,create,
  openTask:async(projectId,taskId,conversationId=projectId)=>{
    selectProject(projectId,conversationId);closeSettings();await refreshState({quiet:true});
    if(app.selectedProjectId===projectId&&app.selectedConversationId===conversationId)openTask(taskId);
  }});

/** Recognize only clear short horizontal gestures; do not hijack vertical scrolling while reading. */
function swipePanel(panel, dx, dy, elapsed) {
  if (elapsed > 2000 || Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.6) return panel;
  if (panel === 'projects') return dx < 0 ? 'chat' : panel;
  if (panel === 'roles') return dx > 0 ? 'chat' : panel;
  return dx > 0 ? 'projects' : 'roles';
}

/** Drawers reuse the existing DOM; closing does not rebuild the chat, so drafts and reading position are kept. */
function createMobileDrawers() {
  const media = phone;
  const workspace = document.querySelector('.workspace');
  const panels = { projects: document.querySelector('.project-sidebar'), roles: document.querySelector('.node-sidebar') };
  const buttons = { projects: document.querySelector('#mobile-projects'), roles: document.querySelector('#mobile-roles') };
  const backdrop = document.querySelector('#mobile-drawer-backdrop');
  let previousFocus;
  const focusable = panel => [...panel.querySelectorAll('button:not(:disabled), a[href], input, select, textarea, [tabindex="0"]')].filter(node => node.getClientRects().length);
  function set(panel = 'chat') {
    const next = media.matches && ['projects', 'roles'].includes(panel) ? panel : 'chat';
    const wasOpen = document.body.dataset.mobilePanel !== 'chat';
    if (next !== 'chat' && !wasOpen) previousFocus = document.activeElement;
    document.body.dataset.mobilePanel = next;
    document.dispatchEvent(new Event('workbench:mobile-panel'));
    workspace.inert = next !== 'chat';
    backdrop.hidden = next === 'chat';
    for (const [name, aside] of Object.entries(panels)) {
      aside.inert = media.matches && next !== name;
      buttons[name].setAttribute('aria-expanded', String(next === name));
    }
    if (next !== 'chat') requestAnimationFrame(() => {
      if (document.body.dataset.mobilePanel === next && !document.querySelector('dialog[open]')) focusable(panels[next])[0]?.focus({ preventScroll: true });
    });
    else if (wasOpen && previousFocus?.isConnected && !document.querySelector('dialog[open]')) previousFocus.focus({ preventScroll: true });
  }
  function resize() { set('chat'); }
  // Restore focus after the visibility transition ends, since some browsers reject focus on the first animation frame.
  for (const [name, aside] of Object.entries(panels)) aside.addEventListener('transitionend', event => {
    if (event.target === aside && document.body.dataset.mobilePanel === name && !aside.contains(document.activeElement) && !document.querySelector('dialog[open]')) focusable(aside)[0]?.focus({ preventScroll: true });
  });
  for (const [name, button] of Object.entries(buttons)) button.addEventListener('click', () => set(name));
  backdrop.addEventListener('click', () => set('chat'));
  document.addEventListener('keydown', event => {
    const panel = document.body.dataset.mobilePanel;
    if (!media.matches || panel === 'chat' || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); set('chat'); }
    if (event.key === 'Tab') {
      const items = focusable(panels[panel]);
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
    }
  });
  let gesture;
  function start(event, x, y) {
    if (!media.matches || document.body.dataset.workspaceView === 'settings' || document.querySelector('dialog[open]')) return;
    if (event.target.closest('button,a,input,textarea,select,label,summary,pre,code,table,[contenteditable="true"],[role="button"]')) return;
    if (window.getSelection()?.toString().trim()) return;
    // Horizontally scrollable content keeps its own gestures (e.g. wide Markdown tables, tabs).
    for (let node = event.target; node && node !== document.body; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
    }
    gesture = { x, y, time: performance.now(), panel: document.body.dataset.mobilePanel };
  }
  function end(x, y) {
    if (!gesture) return;
    const initial = gesture; gesture = null;
    if (window.getSelection()?.toString().trim()) return;
    const next = swipePanel(initial.panel, x - initial.x, y - initial.y, performance.now() - initial.time);
    if (next !== initial.panel) set(next);
  }
  document.addEventListener('touchstart', event => {
    gesture = null;
    if (event.touches.length === 1) start(event, event.touches[0].clientX, event.touches[0].clientY);
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!gesture) return;
    if (event.touches.length !== 1) { gesture = null; return; }
    const dx = event.touches[0].clientX - gesture.x, dy = event.touches[0].clientY - gesture.y;
    if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) { gesture = null; return; }
    if (Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.6 && event.cancelable) event.preventDefault();
  }, { passive: false });
  document.addEventListener('touchend', event => { if (event.changedTouches[0]) end(event.changedTouches[0].clientX, event.changedTouches[0].clientY); });
  document.addEventListener('touchcancel', () => { gesture = null; });
  // On narrow desktop windows blank areas can also be dragged; text selection and control interaction are not hijacked.
  document.addEventListener('pointerdown', event => { if (event.pointerType === 'mouse' && event.button === 0) start(event, event.clientX, event.clientY); });
  document.addEventListener('pointerup', event => { if (event.pointerType === 'mouse') end(event.clientX, event.clientY); });
  document.addEventListener('pointercancel', () => { gesture = null; });
  media.addEventListener('change', resize);
  resize();
  return { set, isMobile: () => media.matches };
}
const phone = matchMedia('(max-width: 1000px)');
const drawers = createMobileDrawers();
const inspector=createWorkspaceInspector({api,documentPreview,refreshState,onError:setError,getConversationId:()=>app.selectedConversationId||app.selectedProjectId,onSideAskOpen:()=>{setInspectorMode('shown');mobilePanel('roles');},getProject:getCurrentProject,getData:()=>app.data,openDevices:()=>openSettings('devices'),openProjectFolder});
const conversationTaskUI=createConversationTaskUI({api,getActivity:()=>({requests:app.data.requests||[],runs:app.data.runs||[]}),getScope:()=>({projectId:app.selectedProjectId,conversationId:app.selectedConversationId||app.selectedProjectId}),getRoles:()=>[...app.data.roles,...app.data.supervisorRoles],openMessage:async(scope,id)=>{mobilePanel('chat');await room.jumpMessage(scope,id);}});
const unread=createUnreadMarks();
const aiOverview=createAiOverview({api,getData:()=>app.data,agentIcon:agentIconEl,onError:setError});
const nativeSessionUI=createNativeSessionUI({api,documentPreview,getData:()=>app.data,onModeChange:()=>{app.view='workspace';render();},onPreview:automatic=>{if(!automatic || document.body.dataset.mobilePanel!=='projects')mobilePanel('chat');},onStateRefresh:()=>refreshState({quiet:true}),pushed:()=>live.connected(),unread,reading:()=>reading('sessions'),onSelect:()=>setTimeout(()=>{desktopAttention.viewed();presence.changed();})});
sessionProjectId=()=>nativeSessionUI.currentProjectId();
initWorkspaceColumns();
const mobilePanel = drawers.set;
document.querySelector('#mobile-projects').innerHTML = UI_ICON.folder;
document.querySelector('#mobile-roles').innerHTML = UI_ICON.roles;
dom.mobileDeviceCount.innerHTML = `${UI_ICON.monitor}<span></span>`;
function viewportHeight() { document.documentElement.style.setProperty('--app-height', `${window.visualViewport?.height || window.innerHeight}px`); }
window.visualViewport?.addEventListener('resize', viewportHeight); window.addEventListener('resize', viewportHeight); viewportHeight();

const remoteAccessUI=createRemoteAccessSettingsUI({root:document.querySelector('#remote-access-settings'),api});
const notificationUI=createNotificationSettings({api,enabled:()=>app.data.builtinPlugins.includes('push')});
const desktopAttention=createDesktopAttention({api,openChat:showChat,openSession:showSession,sessionInView:()=>reading('sessions')?nativeSessionUI.current():null});
async function showChat(item){
  // Chosen before the mode changes, or the chat shown last would count as read.
  selectProject(item.projectId,item.conversationId);
  if(nativeSessionUI.active())document.querySelector('button[data-mode="groups"]').click();
  closeSettings(); mobilePanel('chat'); render(); await refreshState({quiet:true});
}
async function showSession(item){
  // The sessions come first, or the group chat behind the settings or the drawer would count as read.
  const opened=nativeSessionUI.open(item); if(app.view==='settings')closeSettings();
  mobilePanel('chat'); await opened.catch(error=>setError(t(error.message)));
}
/** The assistant shows the user a chat or session: every open page hears it, the first to claim it goes there. */
async function openForAssistant({id,background,projectId,...place}){
  if(document.documentElement.dataset.share||!background&&document.visibilityState!=='visible')return;
  // The page the assistant is open on comes first: the user is most likely there.
  if(!background&&!assistantPage.isOpen())await new Promise(resolve=>setTimeout(resolve,300));
  if(!(await api('/api/assistant/open',{method:'POST',json:{id}})).yours)return;
  if(!projectId)return showSession(place);
  // A project or chat made a moment ago is not in this page's state yet.
  if(!app.data.projects.some(p=>p.id===projectId))await refreshState({quiet:true});
  await showChat({projectId,...place});
}
/** Whether the open chat or session is in front: not a background tab, the settings or another phone panel. */
const reading=mode=>document.visibilityState==='visible'&&document.body.dataset.navigationMode===mode&&app.view!=='settings'&&!(drawers.isMobile()&&document.body.dataset.mobilePanel!=='chat');
const reportChatRead=createChatReadReporter({api, snapshot:()=>{
  if(document.documentElement.dataset.share || !reading('groups') || document.querySelector('dialog[open]'))return null;
  return room.readReceipt(app.selectedProjectId,app.selectedConversationId||app.selectedProjectId);
}, changed:()=>desktopAttention.refresh()});
document.addEventListener('visibilitychange',reportChatRead);
document.addEventListener('workbench:mobile-panel',reportChatRead);
document.addEventListener('close',reportChatRead,true);
// Back in front of the reader: the lists drop the open row's mark as they are drawn.
for(const type of ['visibilitychange','workbench:mobile-panel'])document.addEventListener(type,()=>{renderProjects();if(nativeSessionUI.active())nativeSessionUI.renderList();});
// Home skips notifying the group chat or session this page shows while it is visible; a share link never reports.
const presence=startPresence({api,configured:()=>!document.documentElement.dataset.share&&(notificationUI.configured()||assistantPage.wechatBound()),
  chat:()=>{
    if(app.view==='settings' || (phone.matches && document.body.dataset.mobilePanel === 'projects'))return null;
    if(nativeSessionUI.active()){const session=nativeSessionUI.current();return session?{session:{nodeId:session.nodeId,runtime:session.runtime,sessionId:session.sessionId}}:null;}
    return app.selectedProjectId?{projectId:app.selectedProjectId,conversationId:app.selectedConversationId||app.selectedProjectId}:null;
  }});
document.addEventListener('workbench:mobile-panel', () => { if (phone.matches) presence.changed(); });
// The Android app's Back button asks the page first: close the top layer; at the main chat the app goes to the background.
const backNavigation=createBackNavigation({layers:[
  {open:()=>app.view==='settings',close:backFromSettings},
  {open:()=>!dom.projectFormPanel.hidden&&dom.projectFormPanel.getClientRects().length>0,close:()=>showProjectForm(false)}]});
window.workbenchBack=()=>backNavigation.back();
// Phone browsers and older versions of the app take Back as a step in the history; each open layer holds one.
const shown=node=>node.getClientRects().length>0;
const backStep=createBackStep({back:backNavigation.back,depth:()=>drawers.isMobile()?[document.body.dataset.mobilePanel!=='chat',app.view==='settings',shown(dom.projectFormPanel),
  ...[...document.querySelectorAll('dialog[open],.nt-sheet')].map(shown)].filter(Boolean).length:0});
new MutationObserver(backStep.sync).observe(document.documentElement,{subtree:true,attributeFilter:['open','data-mobile-panel','data-workspace-view']});
document.addEventListener('workbench:sheet',backStep.sync);
backStep.sync();
// A link to a section leads nowhere in a message or document here; followed, it would only add a step to the history.
document.addEventListener('click',event=>{if(event.target.closest?.('a[href^="#"]'))event.preventDefault();});
// 从手机目录打开的设置退回原目录。消息中的设置链接和项目设置沿原路返回。
let fromPhoneIndex = false;
function backFromSettings() {
  if (fromPhoneIndex && phone.matches) mobilePanel('projects');
  closeSettings();
}
function openSettings(value = 'general') {
  // A share link has no settings page (it is hidden), so entries that would open it do nothing there.
  if (document.documentElement.dataset.share) return;
  if (app.view !== 'settings') fromPhoneIndex = phone.matches && document.body.dataset.mobilePanel === 'projects' && document.querySelector('#project-sidebar').hasAttribute('data-settings-index');
  let tab = normalizeSettingsTab(value);
  if (tab === 'project' && isAssistant(getCurrentProject())) tab = 'assistant';
  if (tab === 'project' && !projectsUI.prepareSettings()) tab = 'general';
  dom.projectFormPanel.hidden = true;
  app.view = 'settings';
  app.settingsTab = activateSettingsTab(dom.settingsPage, tab);
  if (desktopSettings.matches) dom.settingsPage.scrollTop = 0;
  showSettingsOwner();
  if (dom.apiToken) dom.apiToken.value = app.token;
  renderSettingsDevices();
  platformUI.refresh(); spacesUI.refresh(); tokenUI.refresh();
  if (tab === 'usage') tokenUI.show({resetScroll:true});
  if (tab === 'data') dataUI.show();
  if (tab === 'plugins') { void pluginsPage.load(); void remoteAccessUI.refresh(); void notificationUI.refresh(); assistantPage.showWechat(); }
  if (tab === 'memory') { renderMemoryOrganizer(); void memoryUI.load(); }
  // Both read panels set up near the end of this module; a call during start-up simply skips them.
  if (tab === 'general') try { fillOwnerName(); } catch {}
  if (tab === 'project') try { refreshProjectShare(); } catch {}
  if (tab === 'timers') schedulesUI.show();
  if (tab === 'assistant') assistantPage.show();
  if (tab === 'prompts') renderPlatformPrompts();
  mobilePanel('chat');
  renderWorkspace();
  showSelectedTab(dom.settingsPage);
}

/** Label the owner or project without rebuilding the forms underneath the active tab. */
function showSettingsOwner() {
  const identity = dom.settingsPage.querySelector('.desktop-settings-owner');
  const project = app.settingsTab === 'project' ? getCurrentProject() : null;
  const name = project ? project.name : app.data?.settings?.ownerName;
  identity.hidden = !desktopSettings.matches || !name;
  if (!identity.hidden) {
    identity.querySelector('span').innerHTML = UI_ICON[project ? 'project' : 'headset'];
    identity.querySelector('strong').textContent = name;
  }
  const scope = dom.settingsPage.querySelector('.shared-chat-names');
  scope.hidden = !desktopSettings.matches || !project;
  if (!scope.hidden) {
    const names = (app.data.conversations || []).filter(chat => chat.projectId === project.id).map(chat => chat.title || name);
    scope.textContent = t('Chats in this project: {names}', { names: names.join(' · ') || name });
  }
}

desktopSettings.addEventListener('change', () => {
  if (app.view !== 'settings') return;
  layoutSettings(dom.settingsPage, settingsView(app.settingsTab));
  showSettingsOwner();
  showSelectedTab(dom.settingsPage);
  if (app.settingsTab === 'devices') renderSettingsDevices(true);
  if (app.settingsTab === 'plugins') pluginsPage.render();
  if (app.settingsTab === 'usage') tokenUI.layout();
});

function closeSettings() {
  app.view = 'workspace';
  if(app.stateCache?.state.fullHistory)void refreshState({quiet:true});
  dom.taskList.replaceChildren();
  renderWorkspace();renderProjects();
  nativeSessionUI.sync();
}

/** Chat cards and the history list share the detail dialog and do not require the user to create a separate task. */
async function openTask(taskId,runId=null) {
  if(!app.data.tasks.some(t=>t.id===taskId) || (runId && !app.data.runs.some(r=>r.id===runId))){
    const generation=app.stateGeneration;
    const params=new URLSearchParams({view:'workspace',chatWindow:'50',projectId:app.selectedProjectId,
      conversationId:app.selectedConversationId||app.selectedProjectId,detailTaskId:taskId,...app.chatPosition});
    if(runId)params.set('detailRunId',runId);
    try{
      const update=await readState(`/api/state?${params}`);
      if(generation!==app.stateGeneration)return;
      app.stateCache=applyStateUpdate(null,update);adoptState();
    }catch(error){setError(error.message);return;}
  }
  const task = app.data.tasks.find(t => t.id === taskId && t.projectId === app.selectedProjectId);
  if (!task) return;
  runOriginal.close();originalRunSnapshot=null;
  app.selectedTaskId = taskId; app.events = []; app.files = []; app.detailTab = 'output'; app.detailRunId = null; app.loadedRunId = null; app.requestVersion++;
  app.pinnedDetailRunId=app.data.runs.some(r=>r.id===runId&&r.taskId===taskId)?runId:null;
  if (!dom.runDialog.open) dom.runDialog.showModal();
  renderTaskDetail(); void refreshRunDetails();
}

/** Read recoverable UI state from sessionStorage; corrupted data falls back to defaults. */
function readSessionJson(key, fallback) {
  try {
    return JSON.parse(sessionStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}

function saveDrafts() {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(app.drafts));
}

function saveCommands() {
  sessionStorage.setItem(COMMAND_KEY, JSON.stringify(app.commands));
}

function setError(message = '') {
  dom.globalError.hidden = !message;
  dom.globalError.textContent = message;
}

function setConnection(message, state = /failed|interrupted/i.test(message)?'error':/^Connected/.test(message)?'connected':'waiting') {
  if (app.lastStateAt) message = t('{status} · Last update {time}', { status: t(message), time: formatTime(app.lastStateAt) });
  app.connection={message,state};
  const settingsNote = document.querySelector('#settings-connection-note');
  if (settingsNote) settingsNote.textContent = message;
  renderSyncDot();
}

/** Only the selected group project has a header sync indicator; Sessions and navigation labels never show one. */
const syncRetrying=new Set();
function syncDotProjectId(){return document.body.dataset.navigationMode==='groups'?app.selectedProjectId||null:null;}
function renderSyncDot(){
  const dot=dom.connectionNote,projectId=syncDotProjectId();if(!dot)return;dot.hidden=!projectId;if(!projectId)return;
  const connected=Boolean(app.lastStateAt)&&app.connection?.state==='connected';
  const indicator=connected?(app.data?.sourceSyncSummaries||[]).find(s=>s.projectId===projectId)?.indicator:null;
  const state=connected&&['green','orange','red'].includes(indicator?.state)?indicator.state:'gray';
  const title=connected?indicator?.title||t('File sync is off for this project'):t('{connection} · sync status unknown',{connection:t(app.connection?.message||'Connecting to Home…')});
  dot.dataset.sync=state;dot.textContent=title;dot.title=title;dot.setAttribute('aria-label',title);
  dot.setAttribute('aria-disabled',String(state!=='red'||syncRetrying.has(projectId)));
}
/** Preserve the existing explicit retry/settings action, without dispatching anything on display or in Sessions. */
async function syncDotClick(){
  const projectId=syncDotProjectId();if(!projectId||!app.lastStateAt||app.connection?.state!=='connected'||syncRetrying.has(projectId))return;
  const indicator=(app.data?.sourceSyncSummaries||[]).find(s=>s.projectId===projectId)?.indicator;if(indicator?.state!=='red')return;
  if(indicator.action==='devices'){openSettings('devices');return;}
  if(!indicator.retry){
    openSettings('project');
    document.querySelector(indicator.action==='workspace'?'#project-tab-workspace':'#project-tab-sync')?.click();
    if(indicator.action==='conflicts')inspector.showSyncConflicts();
    return;
  }
  syncRetrying.add(projectId);renderSyncDot();
  try{await api(`/api/projects/${encodeURIComponent(projectId)}/source-sync/batches`,{method:'POST',json:{requestId:crypto.randomUUID(),...indicator.retry}});await refreshState({quiet:true});}
  catch(error){setError(error.message);}
  finally{syncRetrying.delete(projectId);renderSyncDot();}
}

/**
 * Call the Home JSON API. Authentication goes in request headers only, so the Token never appears in URLs or logs.
 * @param {string} path
 * @param {RequestInit & {json?: unknown}} options
 */
async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');
  if (app.token) headers.set('Authorization', `Bearer ${app.token}`);
  if (options.json !== undefined) headers.set('Content-Type', 'application/json');

  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers,
      body: options.json === undefined ? options.body : JSON.stringify(options.json)
    });
  } catch (error) {
    const networkError = new Error(t('Unable to connect to Home: {message}', { message: error.message }));
    networkError.isNetworkError = true;
    throw networkError;
  }

  const contentType = response.headers.get('content-type') || '';
  if (options.blob && response.ok) return response.blob();
  const body = contentType.includes('application/json')
    ? await response.json().catch(() => ({}))
    : await response.text();

  if (!response.ok) {
    // On a share link a 401 means the link expired or was revoked: reload, and the gateway answers with that notice
    // instead of the page asking a guest for Home's access token.
    if(response.status===401 && document.documentElement.dataset.share) {
      // At most one reload in 15 s, so a 401 from Home itself cannot loop the page.
      let last=0;try{last=Number(sessionStorage.getItem('agent-workbench.share-reload')||0);}catch{}
      if(!app.shareEnded&&Date.now()-last>15000){app.shareEnded=true;try{sessionStorage.setItem('agent-workbench.share-reload',String(Date.now()));}catch{}location.reload();}
    }
    else if(response.status===401 && !app.authPromptShown) {
      app.authPromptShown=true;
      // Access ended: the copies saved by earlier visits go, and a page drawn from one starts again without it.
      const drawnFromCopy=app.openedFromCopy&&!app.lastStateAt;app.openedFromCopy=false;
      // At most one reload in 15 s, so a copy that cannot be cleared never loops the page.
      let last=0;try{last=Number(sessionStorage.getItem('agent-workbench.copy-reload')||0);}catch{}
      void bootClear().finally(()=>{if(!drawnFromCopy||Date.now()-last<15000)return;try{sessionStorage.setItem('agent-workbench.copy-reload',String(Date.now()));}catch{}location.reload();});
      const dialog=document.querySelector('#api-token-dialog');
      if(dialog && !dialog.open)dialog.showModal();
      const feedback=document.querySelector('#api-token-error');
      if(feedback){feedback.textContent='Home requires an access token; enter it and verify. This is not a GitHub/Gitee repository token.';feedback.hidden=false;}
    }
    const message = typeof body === 'object' && body?.error ? body.error : String(body || `HTTP ${response.status}`);
    const error = new Error(message);
    error.status = response.status;
    if (typeof body?.code === 'string') error.code = body.code;
    error.folderPreparationReleased = body?.folderPreparationReleased === true;
    throw error;
  }
  return body;
}

/** Fetch the raw file; the same auth headers are used, but the response need not be JSON. */
async function fetchFile(path) {
  const headers = new Headers();
  if (app.token) headers.set('Authorization', `Bearer ${app.token}`);
  let response;
  try {
    response = await fetch(path, { headers });
  } catch (error) {
    throw new Error(t('Unable to read file: {message}', { message: error.message }));
  }
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await response.json().catch(() => ({}))
    : await response.text();
  if (!response.ok) {
    throw new Error(body?.error || t('Failed to read file (HTTP {status})', { status: response.status }));
  }
  return typeof body === 'object' && 'content' in body ? body.content : String(body);
}

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatTime(value) {
  return value ? timeText(value) || String(value) : 'Unknown';
}

function statusChip(status) {
  return create('span', `status-chip ${{error:'failed',stopped:'cancelled',waiting:'waiting_user'}[status]||status||''}`, executionProgressLabels[status] || status || 'Unknown');
}

function getCurrentProject() {
  return app.data.projects.find((project) => project.id === app.selectedProjectId) || null;
}

function getCurrentTask() {
  const task=app.data.tasks.find(task=>task.id===app.selectedTaskId);
  return task?{...(app.fullTask?.id===task.id?app.fullTask:{}),...task}:null;
}

let indexedRunsSource=null,runsByTask=new Map();
function getTaskRuns(taskId) {
  if(indexedRunsSource!==app.data.runs){indexedRunsSource=app.data.runs;runsByTask=indexRuns(app.data.runs);}
  return runsByTask.get(taskId)||[];
}

function getLatestRun(taskId) {
  return getTaskRuns(taskId).find(r=>!r.discussionDeliveryId) || null;
}
function getDetailRun(taskId) {
  const run=app.data.runs.find(r=>r.id===app.pinnedDetailRunId&&r.taskId===taskId)||getLatestRun(taskId);
  if(!run||app.fullRun?.id!==run.id)return run;
  return {...app.fullRun,...run,error:app.fullRun.error,report:app.fullRun.report};
}

/** Switching projects immediately isolates old data and in-flight details so late responses are not shown in another project. */
const teamCopyUI=createProjectTeamCopyUI({api,getData:()=>app.data,onCreated:async op=>{closeSettings();selectProject(op.destinationProjectId);render();await refreshState({quiet:true});}});
createGroupConversationUI({api,getSelection:()=>({projectId:app.selectedProjectId,conversationId:app.selectedConversationId||app.selectedProjectId}),onCopyTeam:(selection,options)=>teamCopyUI.open(selection.projectId,{...options,sourceConversationId:selection.conversationId}),onCreated:async chat=>{closeSettings();selectProject(chat.projectId,chat.id);render();await refreshState({quiet:true});}});

// The last state of the few chats seen most recently: a chat opened again is drawn at once from its own last state (its cards
// are then reused, not drawn again), and Home is asked only for what changed since.
const chatStates = new Map(), chatStateKey = (projectId, conversationId) => `${projectId}\u0000${conversationId || projectId}`;
function selectProject(projectId,conversationId=projectId) {
  liveScene.close();
  app.chatPosition = {};
  if(app.stateCache?.projectId && !app.stateCache.state.chatPage?.nextAfter && !app.stateCache.state.fullHistory){
    const key=chatStateKey(app.stateCache.projectId,app.stateCache.conversationId);
    chatStates.delete(key);chatStates.set(key,app.stateCache);
    while(chatStates.size>6)chatStates.delete(chatStates.keys().next().value);
  }
  const cached=chatStates.get(chatStateKey(projectId,conversationId))||null;
  // Home sends overrides for the whole project. Switching chats must not roll them back to an older chat snapshot.
  if (app.selectedProjectId !== projectId) for (const kind of ['conversationRoleModels', 'conversationRoleFast']) app.data[kind] = cached?.state[kind] || [];
  app.selectedProjectId=projectId;app.selectedConversationId=conversationId;app.selectedTaskId=null;app.stateGeneration++;
  app.data.chatPage=cached?.state.chatPage || null;
  app.stateCache=cached;app.fullRun=null;app.fullTask=null;app.requestVersion++;
  for(const key of ['tasks','runs','requests','executionPlans','runReports','runAlerts','discussionThreads','discussionDeliveries','roleSessions','roleSwitches'])app.data[key]=Array.isArray(cached?.state?.[key])?cached.state[key]:[];
  if(dom.runDialog.open)dom.runDialog.close();
}

/** Execution progress is independent of acceptance; report details and the acceptance action retain their own records. */
function taskDisplayStatus(task, latestRun) {
  return taskRunDisplayStatus(task,latestRun,app.data.requests?.find(r=>r.id===(latestRun?.requestId||task?.requestId)));
}

function reconcileSelection() {
  if (!app.data.projects.some((project) => project.id === app.selectedProjectId)) {
    app.selectedProjectId = ordinaryProjects(app.data.projects)[0]?.id || null;
    app.selectedConversationId=app.selectedProjectId;
  }
  const projectTasks = app.data.tasks.filter((task) => task.projectId === app.selectedProjectId);
  if (!projectTasks.some((task) => task.id === app.selectedTaskId)) {
    app.selectedTaskId = projectTasks[0]?.id || null;
  }
}

/** Bound the whole read, including its body; a stalled request cannot hold the refresh lock or apply a late snapshot. Never retry writes here. */
async function readState(path) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      api(path, { signal: controller.signal }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(t('State update timed out; retrying automatically. Displayed data may be outdated.')));
          controller.abort();
        }, STATE_REQUEST_TIMEOUT);
      })
    ]);
  } finally { clearTimeout(timer); }
}

/** History navigation replaces one page atomically. A late poll cannot undo navigation or cross chats. */
async function showChatPage(position = {}) {
  const projectId=app.selectedProjectId, conversationId=app.selectedConversationId||projectId;
  const generation=++app.stateGeneration;
  const params=new URLSearchParams({view:'workspace',chatWindow:'50',projectId,conversationId,...position});
  const update=await trackLoading(readState(`/api/state?${params}`));
  if(generation!==app.stateGeneration)return false;
  app.stateGeneration++;
  app.stateCache=applyStateUpdate(null,update);
  app.chatPosition=update.state.chatPage?.nextAfter ? position : {};
  adoptState();
  if(!update.state.chatPage?.nextAfter)reportChatRead();
  return true;
}

/** Refresh authoritative state while keeping the user's current selection and unsubmitted forms. */
async function refreshState({ quiet = false, background = false } = {}) {
  if (app.loadingState) {
    app.pendingStateRefresh = true;
    return new Promise(resolve => app.refreshWaiters.push(resolve));
  }
  app.loadingState = true;
  const requestedProject=app.selectedProjectId,requestedConversation=app.selectedConversationId,generation=app.stateGeneration;
  if (!quiet) setConnection('Syncing Home…');
  // The top bar shows a read the user is waiting for: the first load, a visible sync, or a chat whose state is not loaded yet.
  // Background polls and live-update refreshes of the same chat stay silent.
  const indicate=!quiet||app.stateCache?.projectId!==requestedProject||(app.stateCache?.conversationId||requestedProject)!==requestedConversation;
  const read=path=>indicate?trackLoading(readState(path)):readState(path);
  try {
    const params=new URLSearchParams({view:'workspace',chatWindow:'50',...app.chatPosition});
    if((app.view==='settings' && app.settingsTab==='project' && !document.querySelector('#project-panel-history').hidden) ||
       document.querySelector('dialog[open] .role-history-panel:not([hidden])'))params.set('history','1');
    if(dom.runDialog.open && app.selectedTaskId){
      params.set('detailTaskId',app.selectedTaskId);
      if(app.pinnedDetailRunId)params.set('detailRunId',app.pinnedDetailRunId);
    }
    if(requestedProject)params.set('projectId',requestedProject);
    if(requestedConversation)params.set('conversationId',requestedConversation);
    if(app.stateCache?.cursor&&!app.stateCache.partial&&app.stateCache.projectId===requestedProject&&app.stateCache.conversationId===requestedConversation)params.set('cursor',app.stateCache.cursor);
    let update=await read(`/api/state?${params}`);
    if(generation!==app.stateGeneration||requestedProject!==app.selectedProjectId||requestedConversation!==app.selectedConversationId){app.pendingStateRefresh=true;return;}
    const previousCache=app.stateCache;
    try {app.stateCache=update.schema===1?applyStateUpdate(app.stateCache,update):{projectId:requestedProject||update.projects?.[0]?.id||null,cursor:null,state:update};}
    catch {
      params.delete('cursor');update=await read(`/api/state?${params}`);
      if(generation!==app.stateGeneration||requestedProject!==app.selectedProjectId||requestedConversation!==app.selectedConversationId){app.pendingStateRefresh=true;return;}
      app.stateCache=applyStateUpdate(null,update);
    }
    if(!app.stateCache.state.chatPage?.nextAfter)app.chatPosition={};
    if(background && previousCache===app.stateCache && app.view==='workspace' && !document.querySelector('dialog[open]'))refreshUnchangedWorkspace();
    else adoptState();
    void desktopAttention.refresh();
    setError('');
    void conversationTaskUI.refresh();
    // File queries may wait on a remote Worker and must not block authoritative state refresh or later SSE merging.
    void refreshRunDetails();
    app.lastStateAt = new Date().toISOString();
    // This browser has now read the owner's state from Home: later openings may start from the saved copies, until the
    // login ends. A share link's guest (its cookie can outlive the owner's login in one browser) keeps nothing instead.
    if(!app.ownerMarked){app.ownerMarked=true;void accessSession().then(session=>{if(session?.owner)markOwnerPage(session.until);else if(session)void bootClear();});}
    saveStateLater();
    // A failed read had turned the slow re-read on beside a working stream.
    if(live.connected())stopPolling();
    setConnection(t('Connected · {mode}', {
      mode: t(live.connected() ? 'Live updates' : '10 s polling')
    }), 'connected');
  } catch (error) {
    if(generation!==app.stateGeneration)return;
    // Recover with a full snapshot after a failed read instead of extending an uncertain cursor.
    app.stateCache = null;
    // Placeholders from the page shell stay only while a first load is still expected to arrive.
    if (!app.lastStateAt) for (const node of document.querySelectorAll('#project-list > .list-skeleton, #chat-feed > .chat-skeleton')) node.remove();
    setError(error.message);
    setConnection('Home connection failed');
    // The stream may stay open without another change event, so failed reads also need the polling fallback.
    startPolling();
  } finally {
    app.loadingState = false;
    // Settle this attempt's callers even during a sustained outage; polling must not accumulate unresolved waiters.
    for (const resolve of app.refreshWaiters.splice(0)) resolve();
    if (app.pendingStateRefresh) {
      app.pendingStateRefresh = false;
      void refreshState({ quiet: true });
    }
  }
}

/** Draw the page from the state held in app.stateCache: a fresh read from Home, or the copy this browser saved last time. */
function adoptState() {
    const data=app.stateCache.state;
    app.selectedProjectId=app.stateCache.projectId;app.selectedConversationId=app.stateCache.conversationId||app.selectedProjectId;
    app.data = {
      chatPage:data.chatPage,
      capabilities: data.capabilities || {},
      queuedWaits: data.queuedWaits || [],
      queuedSenders: data.queuedSenders || [],
      conversations:data.conversations||[],
      projectCopies:data.projectCopies||[],
      projects: Array.isArray(data.projects) ? data.projects : [],
      assistant: data.assistant || null,
      roles: Array.isArray(data.roles) ? data.roles : [],
      supervisorRoles: Array.isArray(data.supervisorRoles) ? data.supervisorRoles : [],
      conversationRoleModels:Array.isArray(data.conversationRoleModels)?data.conversationRoleModels:[],
      conversationRoleFast:Array.isArray(data.conversationRoleFast)?data.conversationRoleFast:[],
      nativeFast:data.nativeFast||{},
      roleSessions:Array.isArray(data.roleSessions)?data.roleSessions:[],
      roleSwitches:Array.isArray(data.roleSwitches)?data.roleSwitches:[],
      cliRecoveries:Array.isArray(data.cliRecoveries)?data.cliRecoveries:[],
      roleTemplates: Array.isArray(data.roleTemplates) ? data.roleTemplates : [],
      rooms: Array.isArray(data.rooms) ? data.rooms : [],
      workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
      sourceSyncSummaries: Array.isArray(data.sourceSyncSummaries) ? data.sourceSyncSummaries : [],
      tasks: Array.isArray(data.tasks) ? data.tasks : [],
      chatQueuePaused:data.chatQueuePaused===true,
      runs: Array.isArray(data.runs) ? data.runs : [],
      sidebarExecutions:Array.isArray(data.sidebarExecutions)?data.sidebarExecutions:[],
      deviceRuns:data.deviceRuns&&typeof data.deviceRuns==='object'?data.deviceRuns:null,
      workers: Array.isArray(data.workers) ? data.workers : [],
      approvals: Array.isArray(data.approvals) ? data.approvals : [],
      settings: data.settings || {},
      promptDefaults: data.promptDefaults || {},
      supervisors: data.supervisors || [], requests: data.requests || [], deliveries: data.deliveries || [],
      executionPlans:data.executionPlans||[],scheduledJobs:data.scheduledJobs||[],scheduledOccurrences:data.scheduledOccurrences||[],runReports:data.runReports||[],runAlerts:data.runAlerts||[],
      terminalSessions:data.terminalSessions||[],
      discussionThreads:data.discussionThreads||[],discussionDeliveries:data.discussionDeliveries||[],
      attachmentTransfers:data.attachmentTransfers||[],
      repositories: data.repositories || [], repositoryWorkspaces: data.repositoryWorkspaces || [], setupProposals: data.setupProposals || [], projectGitVersions:data.projectGitVersions||[],
      hostingAccounts:data.hostingAccounts||[],devices:data.devices||[],repositoryOperations:data.repositoryOperations||[],
      version: data.version || '', homePlatform: data.homePlatform || '', builtinPlugins: data.builtinPlugins || []
    };
    // The copy drawn while the page opens is old: only what Home says counts.
    if(app.opened&&!document.documentElement.dataset.share)unread.update(app.data.sidebarExecutions,app.data.workers);
    reconcileSelection();
    render();
}
/** The state of the chat on screen is saved for the next opening: now and then while it changes, and when the page is hidden. */
// Unchanged polls keep their cursor, and nothing is written for them.
let savedStateCursor = null;
const saveStateLater = savedLater(() => {
  if (!app.stateCache?.state || app.stateCache.state.chatPage?.nextAfter || app.stateCache.state.fullHistory || !app.lastStateAt || app.stateCache.cursor === savedStateCursor) return;
  const saved=app.stateCache; void bootWrite('state',saved).then(ok=>{if(ok)savedStateCursor=saved.cursor;});
});

/** Polls with an identical Home cursor still retry live reads and update open independent views. */
function refreshUnchangedWorkspace() {
  renderSyncDot();
  if(Date.now()>=nextRoleClockChange)renderRoles();
  inspector.render();
  if(!nativeSessionUI.active())void room.refresh(app.data,app.selectedProjectId,app.selectedConversationId,true).then(reportChatRead);
  nativeSessionUI.sync();
}

function render() {
  renderSyncDot();
  if (app.selectedProjectId) sessionStorage.setItem('agent-workbench.project', app.selectedProjectId);
  else sessionStorage.removeItem('agent-workbench.project');
  if(app.selectedConversationId)sessionStorage.setItem('agent-workbench.conversation',app.selectedConversationId);
  else sessionStorage.removeItem('agent-workbench.conversation');
  if (app.selectedTaskId) sessionStorage.setItem('agent-workbench.task', app.selectedTaskId);
  // A microtask: render can run while this module is still starting, before presence exists.
  rememberPlace();queueMicrotask(()=>{presence.changed();if(!document.documentElement.dataset.share)notificationUI.sync();});
  renderProjects();
  teamCopyUI.sync();
  renderRoles();
  renderProjectGitVersion();
  schedulesUI.refresh();
  renderSettingsDevices();
  renderOnlineDevices();
  inspector.render();
  conversationTaskUI.sync();
  renderDesktopShortcut();
  aiOverview.update();
  renderWorkspace();
  renderTasks();
  renderTaskDetail();
  projectsUI.refreshNodes();
  projectsUI.refreshConcurrent();
  projectsUI.refreshNotes();
  setupUI.refresh();
  platformUI.refresh(); spacesUI.refresh(); memoryUI.refresh(); assistantPage.render(); pluginsPage.render();
  // The open usage page follows devices going on or offline and devices being added or removed.
  if (app.view === 'settings' && app.settingsTab === 'usage') tokenUI.refresh();
  if(!nativeSessionUI.active())void room.refresh(app.data, app.selectedProjectId,app.selectedConversationId).then(reportChatRead);
  // After the chat UI took the new state (room.refresh adopts it synchronously), so the dialog reads this chat's models.
  openPendingRole();
  nativeSessionUI.sync();
}


function renderProjects() {
  assistantPage.renderEntry();
  if(projectOrder.active())return;
  // 手机上的列表常驻。有的状态更新只影响一行，不重建其余行的图标、文字和交互。
  const list = dom.projectList, compact = phone.matches;
  if (!compact) list.replaceChildren();
  let index = 0;
  const projects = ordinaryProjects(app.data.projects), icons = projectIconAssignments(projects);
  // Running wins over asking: a chat with one run working and another waiting for an answer shows the spinner.
  const marks=app.data.sidebarExecutions||[],executing=new Set(marks.filter(item=>!item.waiting).flatMap(item=>item.conversationIds||item.projectIds)),asking=new Set(marks.filter(item=>item.waiting).flatMap(item=>item.conversationIds||item.projectIds));
  if(reading('groups'))unread.opened(app.selectedConversationId||app.selectedProjectId);
  const conversations=app.data.conversations?.length?app.data.conversations:projects.map(p=>({id:p.id,projectId:p.id,title:p.name,isDefault:true}));
  for (const chat of projectOrder.ordered(conversations)) {
    const project=projects.find(p=>p.id===chat.projectId);if(!project)continue;
    const active=chat.id===(app.selectedConversationId||app.selectedProjectId),running=executing.has(chat.id),waiting=!running&&asking.has(chat.id),done=!running&&!waiting&&unread.has(chat.id);
    const count = project.supervisorRoleId ? (app.data.repositories || []).filter(r => r.projectId === project.id).length : (app.data.workspaces || []).filter(w => w.projectId === project.id).length;
    const old = compact ? list.children[index++] : null;
    const row = compact && JSON.stringify([chat.id, project.id, chat.title, project.name, chat.isDefault, !!project.supervisorRoleId,
      count, icons[project.id], active, running, waiting, done, getLanguage()]);
    if (row && old?.displayKey === row) continue;
    const button = create('button', `project-item${active ? ' active' : ''}${running?' is-running':''}${waiting?' is-asking':''}${done?' is-unread':''}`);
    button.type = 'button';
    button.dataset.orderId=chat.id;
    // Names, titles and accessible labels are user data; the count below is translated explicitly.
    button.translate = false;
    button.displayKey = row;
    const icon = projectIconEl(icons[project.id]);
    // Same right column as the session list: nothing beside the name, the running spinner beside the second line.
    const copy = create('span', 'project-item-copy has-status'), status = create('span', 'list-run-status');
    status.setAttribute('aria-hidden', 'true');if(waiting||done)status.innerHTML=UI_ICON[waiting?'question':'check'];
    copy.append(create('strong', '', chat.title), create('span', 'list-device-slot'), create('small', '', chat.isDefault?(project.supervisorRoleId ? t(count===1?'{count} code repository':'{count} code repositories', { count }) : t(count===1?'{count} node workspace':'{count} node workspaces', { count })):project.name), status);
    button.title = `${chat.title} · ${project.name}${running?` · ${t('In progress')}`:waiting?` · ${t('Waiting for your answer')}`:done?` · ${t('New reply, not read yet')}`:''}`;
    button.setAttribute('aria-label', button.title);
    if (active) button.setAttribute('aria-current', 'page');
    button.append(icon, copy);
    button.addEventListener('click', async () => {
      selectProject(project.id,chat.id);
      app.view = 'workspace';
      setError('');
      mobilePanel('chat');
      render();
      await refreshState({quiet:true});
    });
    if (old) old.replaceWith(button);
    else list.append(button);
  }
  if (compact) while (list.children.length > index) list.lastElementChild.remove();
}


/** Open the selected project's binding on its own local Worker, never a path inferred by the browser. */
async function openProjectFolder(worker, button) {
  const project=getCurrentProject();
  if(!project){setError(t('Select a project before opening its folder.'));return;}
  if(button)button.disabled=true;
  try { await api(`/api/projects/${encodeURIComponent(project.id)}/workspaces/${encodeURIComponent(worker.id)}/open`,{method:'POST',json:{}}); }
  catch(error){setError(error.message);}
  finally{if(button)button.disabled=false;}
}

function renderOnlineDevices() {
  const list = document.querySelector('#sidebar-online-devices');
  const online = (app.data.workers || []).filter(w => w.online)
    .sort((a, b) => Number(workerKind(a) !== 'local') - Number(workerKind(b) !== 'local'));
  dom.mobileDeviceCount.querySelector('span').textContent = online.length;
  dom.mobileDeviceCount.setAttribute('aria-label', t(online.length===1?'{count} device online':'{count} devices online', { count: online.length }));
  if (!list) return;
  list.replaceChildren();
  if (!online.length) {
    const empty = create('span', 'sidebar-device is-empty');
    empty.title = 'No devices online';
    empty.setAttribute('aria-label', 'No devices online');
    empty.append(deviceIconEl({ id: 'empty' }));
    list.append(empty);
    return;
  }
  for (const worker of online) {
    const row = create('button', 'sidebar-device');
    row.type = 'button';
    const name = workerDisplayName(worker);
    const desktopDevice = windowsDesktop(worker) || (desktopReady() && workerKind(worker) === 'cloud' ? (app.data.devices || []).find(device => device.nodeId === worker.id) : null);
    const local=workerKind(worker)==='local';
    row.title = local ? t('Open project folder on {name}',{name}) : desktopDevice ? t('Open remote desktop for {name}', { name }) : name;
    row.setAttribute('aria-label',row.title);
    row.append(deviceIconEl(worker), create('span', 'sidebar-device-label', local?'Local':'Cloud'), create('span', 'device-online-dot'));
    row.addEventListener('click', () => {
      if(local){void openProjectFolder(worker,row);return;}
      if (desktopDevice) { void openRemoteDesktop(desktopDevice, row); return; }
      const project = getCurrentProject();
      if (!project) {
        document.querySelector('#show-app-settings')?.click();
        return;
      }
      openSettings('devices');
    });
    list.append(row);
  }
}

/** Only a Home on macOS can launch the local Windows App; a cloud Home, or one without the plugin, shows no shortcut. */
function desktopReady() { return app.data.homePlatform === 'darwin' && app.data.builtinPlugins.includes('remote-desktop'); }
function renderDesktopShortcut() {
  document.querySelector('#show-remote-desktop').hidden = !desktopReady();
}

function setDesktopStep(name, state, note) {
  const row = document.querySelector(`#desktop-step-${name}`);
  row.dataset.state = state;
  row.querySelector('small').textContent = note;
}

function resetDesktopSteps() {
  for (const name of ['check', 'tunnel', 'app']) setDesktopStep(name, 'waiting', 'Waiting');
  setDesktopStep('connect', 'waiting', 'Your action');
}

function invalidateDesktopChain() {
  app.desktopChainVersion++;
}

// An explicit loopback forward belongs to this Mac. Never infer a Windows host from a
// Linux platform or a display name, or hand an arbitrary Worker URL to the desktop shortcut.
function windowsForwardPort(url) {
  const port=typeof url==='string' && url.match(/^rdp:\/\/full%20address=s%3A127\.0\.0\.1%3A([1-9]\d{3,4})$/i)?.[1];
  return port && Number(port)>=1024 && Number(port)<=65535 ? port : null;
}

function windowsDesktop(worker) {
  if(!desktopReady()||!['localhost','127.0.0.1','[::1]'].includes(location.hostname))return null;
  const port=windowsForwardPort(worker.remoteDesktopUrl);
  if(!port)return null;
  return {id:`windows:${worker.id}`,nodeId:worker.id,name:worker.name||'Windows',windowsPort:port};
}

function desktopTargets() {
  const hosts=(app.data.workers||[]).map(windowsDesktop).filter(Boolean);
  return [...(app.data.devices||[]).filter(d=>d.desktopUser&&!hosts.some(h=>h.nodeId===d.nodeId)),...hosts];
}

function selectDesktop() {
  invalidateDesktopChain();
  resetDesktopSteps();
  const selected=desktopTargets().find(item=>item.id===dom.desktopDevice.value);
  const host=Boolean(selected?.windowsPort);
  const start=document.querySelector('#start-remote-desktop');
  const launch=document.querySelector('#launch-windows-desktop');
  start.hidden=host;
  start.disabled=!selected;
  start.textContent='Open desktop';
  launch.hidden=!host;
  launch.removeAttribute('href');
  if(host)launch.href=`rdp://full%20address=s%3A127.0.0.1%3A${selected.windowsPort}`;
  document.querySelector('#windows-desktop-info').hidden=!host;
  document.querySelector('#windows-desktop-address').textContent=host?`127.0.0.1:${selected.windowsPort}`:'';
  dom.desktopDialog.querySelector('.remote-desktop-steps').hidden=host||!selected;
  document.querySelector('#desktop-linux-note').hidden=host||!selected;
  if(host)dom.desktopFeedback.textContent='If Windows App does not open, add a PC using the address above.';
  else if(selected)dom.desktopFeedback.textContent='Click "Open desktop" to start checking the selected server.';
  else dom.desktopFeedback.textContent=dom.desktopDevice.disabled?'Remote desktop is not configured; edit the cloud device in Basic Settings.':'Select a device to connect.';
}

/** The device card, online icon and the shortcut beside settings share the same connection instructions. */
function openRemoteDesktop(device = null) {
  if (!device?.desktopUser && !device?.windowsPort) {
    openSettings('devices');
    setError('First click "Edit" next to the cloud device name, enter the remote desktop username and save the connection info.');
    return;
  }
  openDesktopDialog(device);
}

function openDesktopDialog(device = null) {
  invalidateDesktopChain();
  const devices = desktopTargets();
  const select = dom.desktopDevice;
  const pick = document.createElement('option'); pick.value = ''; pick.textContent = 'Select a device'; pick.disabled = true; pick.hidden = true;
  select.replaceChildren(pick, ...devices.map(item => {
    const option = document.createElement('option'); option.value = item.id; option.textContent = item.name || item.host;
    return option;
  }));
  // A device card selects its own target. The general button waits for an explicit choice, even with one device.
  select.value = devices.some(item => item.id === device?.id) ? device.id : '';
  select.disabled = !devices.length;// An earlier check that was closed midway leaves it disabled.
  selectDesktop();
  if (!dom.desktopDialog.open) dom.desktopDialog.showModal();
  if (select.value && !device?.windowsPort) void startDesktopChain();
}

/** A step is marked done only after the backend completes it; launching the Windows App does not imply the user has signed in. */
async function startDesktopChain() {
  const id = dom.desktopDevice.value;
  if (!id || !desktopTargets().some(item=>item.id===id && item.desktopUser)) return;
  const version = ++app.desktopChainVersion;
  const current = () => version === app.desktopChainVersion && dom.desktopDialog.open && dom.desktopDevice.value === id;
  const start = document.querySelector('#start-remote-desktop');
  start.disabled = true;
  dom.desktopDevice.disabled = true;
  resetDesktopSteps();
  setDesktopStep('check', 'active', 'Checking');
  dom.desktopFeedback.textContent = 'Checking the server xrdp and preparing the SSH tunnel…';
  try {
    const prepared = await api(`/api/devices/${encodeURIComponent(id)}/desktop/prepare`, { method: 'POST', json: {} });
    if (!current()) return;
    setDesktopStep('check', 'done', 'Passed');
    setDesktopStep('tunnel', 'done', `127.0.0.1:${prepared.localPort}`);
    setDesktopStep('app', 'active', 'Starting');
    dom.desktopFeedback.textContent = 'Tunnel ready; launching the Windows App…';
    await api(`/api/devices/${encodeURIComponent(id)}/desktop/launch`, { method: 'POST', json: {} });
    if (!current()) return;
    setDesktopStep('app', 'done', 'Started');
    setDesktopStep('connect', 'active', 'Waiting for you');
    dom.desktopFeedback.textContent = 'In the Windows App, click the saved server connection; this page cannot read the RDP sign-in result.';
    start.textContent = 'Reopen';
  } catch (error) {
    if (!current()) return;
    const stage = document.querySelector('#desktop-step-app').dataset.state === 'active' ? 'app' : /tunnel|\bport\b|隧道|端口/i.test(error.message) ? 'tunnel' : 'check';
    setDesktopStep(stage, 'error', 'Failed');
    dom.desktopFeedback.textContent = error.message;
  } finally {
    if (current()) {
      start.disabled = false;
      dom.desktopDevice.disabled = false;
    }
  }
}


const roleCards=new Map();
function renderRoles() {
  if (!dom.roleList) return;
  if(roleOrder.active())return;
  roleRefresh.update();
  const now=Date.now(),clockExpired=now>=nextRoleClockChange;
  nextRoleClockChange=Infinity;
  function clockBoundary(timestamp) {
    if(timestamp>now)nextRoleClockChange=Math.min(nextRoleClockChange,timestamp);
  }
  const nextCards=[];
  const project = getCurrentProject();
  const supervisor = project && app.data.supervisorRoles?.find(r => r.id === project.supervisorRoleId && r.projectId === project.id);
  if(project?.initialRoleOrder)roleOrder.seedInitialOrder(project.initialRoleOrder);
  // Home preserves device registration order; include offline devices so reconnects do not renumber clouds.
  const cloudNumbers = new Map(app.data.workers.filter(w => workerKind(w) === 'cloud').map((w, index) => [w.id, index + 1]));
  const roles = project ? [...(supervisor ? [supervisor] : []), ...roleOrder.ordered((app.data.roles || []).filter(r => r.projectId === project.id && !r.archivedAt && r.id !== supervisor?.id))] : [];
  const note = document.querySelector('#role-sidebar-note');
  if (!project) {
    dom.roleList.replaceChildren();roleCards.clear();
    if (note) {
      note.hidden = false;
      note.textContent = 'Select a project before managing roles. Project folders are bound in Project Settings.';
    }
    dom.roleList.append(stateBlock('project', 'No project selected'));
    return;
  }
  if (note) {
    note.hidden = roles.length > 0;
    note.textContent = 'Click a card to edit the role. Project folders are bound in Project Settings.';
  }
  if (!roles.length) {
    dom.roleList.replaceChildren();roleCards.clear();
    dom.roleList.append(stateBlock('roles', 'This project has no roles yet. Click "+" in the title row to add one.'));
    return;
  }
  for (const role of roles) {
    const worker = app.data.workers.find(w => w.id === role.nodeId);
    const runtime = worker?.runtimes?.find(r => r.type === role.runtime);
    const effective=currentChatRole(role);
    const check=roleRefresh.getCheck(effective);
    // Stale probes, expiring warm slots and quota resets can change the card without a new Home cursor.
    const checked=Date.parse(check?.report?.checkedAt);
    for(const stamp of [checked,Date.parse(runtime?.checkedAt)]){
      clockBoundary(stamp+600001);clockBoundary(stamp-60000);
    }
    for(const slot of worker?.warmSessions||[])if(slot.roleId===role.id)clockBoundary(Date.parse(slot.idleUntil));
    const roleQuota=quotaForRole(runtime,worker,effective.model);
    for(const window of [runtime?.quota?.fiveHour,runtime?.quota?.weekly,roleQuota?.fiveHour,roleQuota?.weekly])clockBoundary(Date.parse(window?.resetsAt));
    const weeklyReset=parseQuotaResetDate(roleQuota?.weekly?.resetsAt,now)?.getTime();
    clockBoundary(weeklyReset-86400000);clockBoundary(weeklyReset+3600001);
    // A warm process belongs to one role session (one chat); another chat's idle process does not let this chat continue warm.
    const warm=worker?.online && worker.warmSessions?.some(s=>s.roleId===role.id && (app.data.roleSessions||[]).some(session=>session.id===s.id) && Date.parse(s.idleUntil)>Date.now());
    const activity = roleActivity(effective, app.data.tasks || [], app.data.runs || [],{requests:app.data.requests||[],warm,worker:worker||null,check});
    const configured = activity.tone !== 'setup';
    const isSupervisor=role.id===project.supervisorRoleId;
    const displayName=isSupervisor&&!role.platformAssistant?t('Manager@@roleCard'):role.name;
    const candidates=(app.data.runs||[]).filter(r=>r.roleId===role.id&&!r.switchOperationId).sort((a,b)=>Number(!['succeeded','failed','interrupted'].includes(b.status))-Number(!['succeeded','failed','interrupted'].includes(a.status))||Date.parse(b.createdAt)-Date.parse(a.createdAt));
    const takeover=(app.data.terminalSessions||[]).find(s=>s.projectId===role.projectId&&s.nodeId===role.nodeId);
    const context=configured?roleContextRing(effective,app.data):null;
    const chatId=app.selectedConversationId||role.projectId,fast=configured?roleFast(app.data,role,chatId):null,fastNow=roleFastNotes.get(`${chatId}|${role.id}`)?.text;
    const signature=JSON.stringify([getLanguage(),project.id,isSupervisor,fast,fastNow,effective,worker,activity,context?.outerHTML,takeover,candidates[0]?.id,cloudNumbers.get(role.nodeId)]);
    const previous=roleCards.get(role.id);
    if(!clockExpired&&previous?.signature===signature){nextCards.push(previous.node);continue;}
    const card = create('article', `worker-card role-card is-${activity.tone}${role.enabled ? '' : ' disabled'}${isSupervisor?' is-supervisor':''}`);
    if(!isSupervisor)card.dataset.orderId=role.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', role.platformAssistant?t('Assistant settings'):isSupervisor?t('Edit manager settings'):t('Edit role {name}', { name: role.name }));
    card.setAttribute('aria-haspopup','dialog');
    const head = create('div', 'role-card-head');
    const title = create('div', 'role-card-title');
    title.append(create('strong', 'role-card-name', displayName));
    if (configured) {
      const device = machineIconEl(worker || { id: role.nodeId }, cloudNumbers.get(role.nodeId));
      device.classList.add('role-name-device');
      if(worker && workerKind(worker)==='local'){
        device.setAttribute('role','button');device.tabIndex=0;
        device.title=t('Open project folder on {name}',{name:workerDisplayName(worker)});
        device.setAttribute('aria-label',device.title);
        device.addEventListener('click',event=>{event.stopPropagation();void openProjectFolder(worker);});
        device.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();void openProjectFolder(worker);}});
      }
      title.append(device);
    }
    head.append(title);
    const sceneButton=create('button','chat-icon-btn role-live-scene');sceneButton.type='button';sceneButton.innerHTML=UI_ICON.live;
    sceneButton.title=t('Live execution (read-only)');sceneButton.setAttribute('aria-label',t('Live execution for {name}',{name:displayName}));
    sceneButton.addEventListener('click',event=>{event.stopPropagation();void liveScene.open(candidates[0]?.id,{projectId:role.projectId,name:displayName,role});});head.append(sceneButton);
    if(fast&&fast.option.state!=='none')head.append(fastButton(fast,displayName,()=>toggleRoleFast(role)));
    if(activity.lastFailure){
      const failure=activity.lastFailure,dot=create('button','role-failure-dot');dot.type='button';
      dot.title=[t('Last execution failed'),fullTimeText(failure.at),failure.reason].filter(Boolean).join('\n');
      dot.setAttribute('aria-label',t('Last execution failed · View record'));
      dot.addEventListener('click',event=>{event.stopPropagation();openTask(failure.taskId,failure.runId);});
      dot.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' ')event.stopPropagation();});
      head.append(dot);
    }
    if (activity.label !== 'Idle') {
      const badge = create('span', `role-badge is-${activity.tone}`, activity.label);
      // Running roles show how long the current execution has taken.
      const elapsed = activity.startedAt ? elapsedEl(create, activity.startedAt, 'role-badge-elapsed') : null;
      if (elapsed) badge.append(elapsed);
      head.append(badge);
    }
    const ids = create('div', 'role-id-row');
    if (configured) {
      const model=create('span','role-model',effective.model||'—');
      const effort=create('span','role-effort',effective.effort||t('Default'));
      ids.append(
        agentIconEl(role.runtime, runtime?.label || role.runtime),
        model,
        effort,
        context
      );
    } else {
      ids.append(create('span', 'role-setup-hint', role.modelHint || 'No run device bound yet'));
    }
    const activityRow = create('div', 'role-activity-row');
    activityRow.append(create('p', `role-activity${fastNow?' is-note':''}`, fastNow||activity.detail));
    if(takeover&&!fastNow)activityRow.firstChild.textContent=takeover.processState==='unknown'?'Terminal takeover · process state unverified':takeover.processState==='active'?'Terminal CLI running · return after stopping':'Terminal takeover · refresh to check the process';
    if (configured) {
      const quota = roleNameQuota(roleQuota, { stale: Boolean(runtime?.quotaStale || runtime?.quotaStatus !== 'ok') });
      if (quota.childElementCount) activityRow.append(quota);
    }
    card.append(agentWatermarkEl(role.runtime), head, ids, activityRow);
    const open = () => {
      openRoleSettings(role.id,isSupervisor);
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.target===card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } });
    roleCards.set(role.id,{signature,node:card});nextCards.push(card);
  }
  const keep=new Set(nextCards);
  for(const node of [...dom.roleList.children])if(!keep.has(node))node.remove();
  let cursor=dom.roleList.firstElementChild;
  for(const node of nextCards){if(node===cursor)cursor=cursor.nextElementSibling;else dom.roleList.insertBefore(node,cursor);}
  const ids=new Set(roles.map(role=>role.id));for(const id of roleCards.keys())if(!ids.has(id))roleCards.delete(id);
  terminalDialog?.refreshState?.();
  supervisorsUI.refresh();
}

const gitVersionRequests=new Set();
const gitVersionAttemptedAt=new Map();
let gitVersionDialog;

function currentGitVersion(projectId) {
  return (app.data.projectGitVersions||[]).find(item=>item.projectId===projectId) || null;
}

async function refreshProjectGitVersion(projectId,{force=false}={}) {
  const current=currentGitVersion(projectId);
  if(!force && current?.updatedAt && Date.now()-Date.parse(current.updatedAt)<5*60*1000)return;
  if(!force && !current && Date.now()-(gitVersionAttemptedAt.get(projectId)||0)<5*60*1000)return;
  if(gitVersionRequests.has(projectId))return;
  const repositories=(app.data.repositories||[]).filter(repo=>repo.projectId===projectId);
  if(!repositories.length)return;
  gitVersionRequests.add(projectId);gitVersionAttemptedAt.set(projectId,Date.now());renderProjectGitVersion();
  try {await api(`/api/projects/${encodeURIComponent(projectId)}/git-versions`,{method:'POST',json:{}});await refreshState({quiet:true});}
  catch(error){setError(t('Git version check failed: {message}', { message: error.message }));}
  finally{gitVersionRequests.delete(projectId);renderProjectGitVersion();}
}

function openGitVersionDetails(project,status) {
  if(!gitVersionDialog){gitVersionDialog=create('dialog','git-version-dialog');gitVersionDialog.setAttribute('aria-label','Git Version Details');document.body.append(gitVersionDialog);}
  gitVersionDialog.replaceChildren();
  const heading=create('div','dialog-heading');
  const title=create('div');title.append(create('p','eyebrow',project.name),create('h2','','Git Version Details'));
  const close=closeIcon(create('button','icon-button'),t('Close Git version details'));close.type='button';close.onclick=()=>gitVersionDialog.close();
  heading.append(title,close);gitVersionDialog.append(heading);
  const tabs=create('div','git-version-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Select device');
  const list=create('div','git-version-list');
  const groups=new Map();
  for(const item of status?.items||[]) {
    const group=groups.get(item.nodeId||'unbound')||[];group.push(item);groups.set(item.nodeId||'unbound',group);
  }
  const ordered=[...groups].sort(([a],[b])=>{
    const rank=id=>{const worker=app.data.workers.find(entry=>entry.id===id);return worker?.nodeKind==='local'?0:worker?.nodeKind==='cloud'?1:2;};
    return rank(a)-rank(b) || String(a).localeCompare(String(b));
  });
  const tabButtons=[],panels=[];
  const selectTab=index=>{
    for(let i=0;i<tabButtons.length;i++) {
      tabButtons[i].setAttribute('aria-selected',String(i===index));tabButtons[i].tabIndex=i===index?0:-1;
      panels[i].hidden=i!==index;
    }
  };
  for(const [index,[nodeId,items]] of ordered.entries()) {
    const worker=app.data.workers.find(entry=>entry.id===nodeId);
    const button=create('button','git-version-tab',worker?workerDisplayName(worker):'Unbound device');
    button.type='button';button.id=`git-version-tab-${index}`;button.setAttribute('role','tab');
    button.setAttribute('aria-controls',`git-version-panel-${index}`);button.onclick=()=>selectTab(index);
    button.onkeydown=event=>{
      const next=event.key==='ArrowRight'?(index+1)%ordered.length:event.key==='ArrowLeft'?(index+ordered.length-1)%ordered.length
        :event.key==='Home'?0:event.key==='End'?ordered.length-1:null;
      if(next!==null){event.preventDefault();selectTab(next);tabButtons[next].focus();}
    };
    tabs.append(button);tabButtons.push(button);
    const section=create('section','git-version-device');section.id=`git-version-panel-${index}`;
    section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',button.id);panels.push(section);
    for(const [number,item] of items.entries()) {
      const row=create('article',`git-version-row is-${item.status||'unknown'}`);
      const top=create('div','git-version-row-head');
      const name=create('div','git-version-row-name');
      name.append(create('span','git-version-index',`${number+1}.`),create('strong','',item.key||item.repositoryId));
      top.append(name,create('span','git-version-state',formatGitVersionStatus(item)));
      const syncLabel=item.checkedAt?`${item.stale?t('Cached sync at'):t('Synced at')} ${formatTime(item.checkedAt)}`:(item.stale?'Cached sync time unknown':'Sync time unknown');
      row.append(top,create('code','git-version-commit',String(item.localCommit||'Version not obtained').slice(0,10)),
        create('p','workspace-note',`${item.branch||t('Unknown branch')} · ${syncLabel}`));
      if(item.error)row.append(create('p','inline-error',item.error));
      section.append(row);
    }
    list.append(section);
  }
  if(!list.childElementCount)list.append(stateBlock('git','No repository version records yet'));
  if(tabButtons.length){selectTab(0);gitVersionDialog.append(tabs);}
  gitVersionDialog.append(list);gitVersionDialog.showModal();
}

/** Project settings hold Git totals; per-repository versions, devices and sync times are viewed on click. */
document.querySelector('#project-tab-workspace')?.addEventListener('click',()=>requestAnimationFrame(renderProjectGitVersion));
function renderProjectGitVersion() {
  const panel=dom.projectGitSummary;if(!panel)return;
  const project=getCurrentProject();
  panel.hidden=!project;
  // Hidden ancestors and the workspace view are checked first: measuring the panel forces a layout on every render.
  if(panel.hidden||panel.parentElement?.closest('[hidden]')||document.body.dataset.workspaceView!=='settings'||!panel.getClientRects().length)return;
  const repositories=(app.data.repositories||[]).filter(repo=>repo.projectId===project.id);
  const status=currentGitVersion(project.id),busy=gitVersionRequests.has(project.id);
  panel.replaceChildren();
  const head=create('div','git-summary-head');
  const gitIcon=create('span','git-summary-icon');gitIcon.innerHTML=UI_ICON.git;gitIcon.setAttribute('aria-hidden','true');
  const heading=create('span','git-summary-title');heading.append(gitIcon,create('strong','','Repository Sync'));head.append(heading);
  const refresh=create('button','chat-icon-btn');refresh.type='button';refresh.innerHTML=UI_ICON.refresh;refresh.title='Refresh Git version';refresh.setAttribute('aria-label','Refresh Git version');refresh.disabled=busy||!repositories.length;
  refresh.onclick=event=>{event.stopPropagation();void refreshProjectGitVersion(project.id,{force:true});};head.append(refresh);
  const summary=create('p','git-summary-value',busy&&!status?'Syncing remote versions…':formatProjectGitSummary(status?.summary||{repositoryCount:repositories.length,unknown:repositories.length}));
  const cached=status?.items?.some(item=>item.stale);
  const syncText=status?.summary?.checkedAt ? `${cached?t('Cached sync at'):t('Synced at')} ${formatTime(status.summary.checkedAt)}`
    : cached ? t('Cached sync time unknown · checked {time}', { time: formatTime(status.updatedAt) }) : repositories.length?'Not synced yet':'No repository configured';
  const synced=create('small','git-summary-time',syncText);
  panel.append(head,summary,synced);
  panel.tabIndex=status?0:-1;panel.setAttribute('role',status?'button':'group');
  panel.onclick=()=>{if(status)openGitVersionDetails(project,status);};
  panel.onkeydown=event=>{if(event.target===panel&&status&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openGitVersionDetails(project,status);}};
  if(repositories.length)void refreshProjectGitVersion(project.id);
}

let terminalDialog;
/** Confirm resuming the latest exact role session; existing takeover ownership and safety gates are preserved. */
function openRoleTerminal(role) {
  if(!terminalDialog){terminalDialog=create('dialog','terminal-dialog');terminalDialog.setAttribute('aria-label','Terminal session');document.body.append(terminalDialog);}
  const useLocalSshKey=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  const activeStatuses=new Set(['queued','starting','running','waiting_user','stopping','reconciling']);
  let returning=false,lastSignature='';
  const claimFor=mode=>{const r=app.data.runs.find(r=>r.id===mode),nodeId=r?.nodeId||role.nodeId;return (app.data.terminalSessions||[]).find(s=>s.projectId===role.projectId&&s.nodeId===nodeId);};
  const signature=mode=>{const c=claimFor(mode),r=app.data.runs.find(r=>r.id===mode),nodeId=c?.nodeId||r?.nodeId||role.nodeId,w=app.data.workers.find(w=>w.id===nodeId);return JSON.stringify([app.data.deviceRuns?.[nodeId]||null,c?.id,c?.status,c?.processState,c?.lastCheckedAt,c?.processError,w?.online,w?.capabilities?.terminalControl,w?.capacity,w?.organizerBusy,app.data.runs.filter(r=>r.nodeId===nodeId&&activeStatuses.has(r.status)).map(r=>[r.id,r.status]),(app.data.roleSwitches||[]).filter(s=>s.roleId===role.id).map(s=>[s.id,s.status])]);};
  const currentMode=()=>latestTerminalRun(role,app.data.runs)?.id||'';
  const viewSignature=()=>JSON.stringify([signature(currentMode()),latestTerminalRun(role,app.data.runs)]);
  const render=()=>{
    terminalDialog.replaceChildren();
    const latest=latestTerminalRun(role,app.data.runs),claim=claimFor(latest?.id||'');
    // An existing takeover must keep its actual binding even if a newer execution was recorded.
    const held=claim?.runId?app.data.runs.find(r=>r.id===claim.runId):null;
    const run=claim?held:latest;
    lastSignature=viewSignature();
    const heading=create('div','dialog-heading');
    const close=create('button','icon-button');setActionIcon(close,'close','Close');close.type='button';close.onclick=()=>terminalDialog.close();
    heading.append(create('h2','',t('{name} · Resume session', { name: role.name })),close);terminalDialog.append(heading);
    terminalDialog.append(create('p','workspace-note','Verify and resume this role’s latest session. Terminal conversations do not automatically appear in the group chat.'));
    const summary=create('section','terminal-session-summary');
    const summaryHeading=create('div','terminal-session-heading');summaryHeading.append(create('strong','',claim?'Current terminal session':'Latest historical session'));
    if(run)summaryHeading.append(create('time','',formatTime(run.createdAt)));
    summary.append(summaryHeading);terminalDialog.append(summary);
    const info=create('p','workspace-note terminal-session-info');
    const ownerRole=claim?[...(app.data.roles||[]),...(app.data.supervisorRoles||[])].find(item=>item.id===(claim.roleId||run?.roleId)):role;
    const nodeId=claim?.nodeId||run?.nodeId||role.nodeId,worker=app.data.workers.find(item=>item.id===nodeId);
    const remote=workerKind(worker)==='cloud',sshDevice=(app.data.devices||[]).find(item=>item.nodeId===nodeId);
    if(claim){const checked=create('p','workspace-note',!worker?.online?'Device offline; terminal process state unknown':claim.processState==='active'?'Terminal CLI is running':claim.processState==='prepared'?'Waiting to open terminal':claim.processState==='unknown'?'Terminal process state unverified':'Terminal reserved; refresh to check the process');if(claim.lastCheckedAt)checked.append(document.createTextNode(' · '+t('Checked at: {time}',{time:formatTime(claim.lastCheckedAt)})));terminalDialog.append(checked);if(claim.processError)terminalDialog.append(create('p','workspace-note',claim.processError));}
    if(worker?.capabilities?.terminalAutoReturn===1)terminalDialog.append(create('p','workspace-note','Exited terminals return automatically within about 15 seconds. Unopened links expire after 5 minutes.'));
    const workspace=(app.data.workspaces||[]).find(item=>item.id===`${role.projectId}:${nodeId}`||item.projectId===role.projectId&&item.nodeId===nodeId);
    if(run)info.textContent=t('Device: {v}\nFolder: {v2}\nRun user: {v3}\nSession ID: {v4}', { v: worker?.name||nodeId, v2: claim?.workspace||run.workspace||t('not recorded'), v3: claim?.user||run.nativeSession?.user||t('verified by Worker'), v4: claim?.sessionId||run.nativeSession?.id||run.threadId||t('not recorded; resume cannot be guaranteed') });
    else if(claim) {
      const contextRole=ownerRole||role;
      info.textContent=[t('Role: {v}',{v:contextRole.name}),t('Device: {v}',{v:worker?.name||nodeId||t('not recorded')}),t('Project workspace: {v}',{v:claim?.workspace||workspace?.localRoot||t('not recorded')}),t('CLI: {v}',{v:claim?.runtime||contextRole.runtime||t('not recorded')}),t('Model: {v}',{v:claim?.model||contextRole.model||t('not recorded')})].join('\n');
      if(claim?.user)info.textContent+=`\n${t('Run user: {v}',{v:claim.user})}`;
    }
    else info.textContent=t('No historical session is available to resume.');
    if((run||claim)&&remote&&sshDevice)info.textContent+=`\n${t('SSH: {user}@{host}:{port}',{user:sshDevice.user,host:sshDevice.host,port:sshDevice.port})}`;
    info.style.whiteSpace='pre-wrap';summary.append(info);
    terminalDialog.append(create('p','workspace-note','History is kept. Resuming reserves this project on that device until the CLI exits; managed wb tools are unavailable in the terminal.'));
    if(claim&&ownerRole&&ownerRole.id!==role.id)terminalDialog.append(create('p','workspace-note',t('This project device is under terminal control for {name}.',{name:ownerRole.name})));
    const currentSwitches=app.stateCache?.state?.roleSwitches||[],switching=currentSwitches.some(item=>item.projectId===role.projectId&&item.roleId===role.id&&!['committed','cancelled'].includes(item.status));
    // The page holds only this chat's runs; the device's runs in every chat and project come with the state (deviceRuns).
    const device=app.data.deviceRuns?.[nodeId];
    const busy=device?device.project>0:app.data.runs.some(item=>item.projectId===role.projectId&&item.nodeId===nodeId&&activeStatuses.has(item.status));
    const occupied=(device?device.active:app.data.runs.filter(item=>item.nodeId===nodeId&&activeStatuses.has(item.status)).length)+(app.data.terminalSessions||[]).filter(item=>item.nodeId===nodeId&&['preparing','prepared','active','stopping'].includes(item.status)).length+(worker?.organizerBusy||0);
    const gate=claim?'':!run?'No historical session is available to resume.':switching?'This role is switching CLI; wait for the handoff to finish.':!worker?.online?'Device offline or not connected':busy?'This project is still running on that device; view live replies in the web page first and resume after it finishes.':occupied>=(worker?.capacity||1)?'Device CLI limit reached; return an unused terminal to the platform or wait for running work.':'';
    const feedback=create('p','inline-error',claim?.error||gate);feedback.hidden=!(claim?.error||gate);feedback.setAttribute('role','status');terminalDialog.append(feedback);
    const actions=create('div','form-actions');terminalDialog.append(actions);
    if(claim) {
      if(claim.url) {
        const open=create('a','secondary',remote?(claim.kind==='new'?'Open new session via SSH':'Resume via SSH'):(claim.kind==='new'?'Open in iTerm':'Continue in iTerm'));open.href=claim.url;
        open.title='iTerm will ask you to confirm the command; it opens only once and does not repeat automatically';actions.append(open);
        const copy=create('button','secondary',remote?'Copy SSH command':claim.kind==='new'?'Copy command':'Copy resume command');copy.type='button';
        copy.onclick=async()=>{try{await copyText(copy,claim.command);}catch{feedback.hidden=false;feedback.textContent='Clipboard unavailable; use the iTerm entry.';}};actions.append(copy);
      }
      const release=create('button','secondary','Return to platform');release.type='button';
      const stop=create('button','danger','Stop CLI and return');stop.type='button';
      const stopGate=!worker?.online?'Device offline; reconnect before stopping the CLI':worker?.capabilities?.terminalControl!==1?'Upgrade this Worker to check or stop terminal processes.':'';
      stop.disabled=!!stopGate;if(stopGate)stop.title=stopGate;
      const returnControl=async action=>{returning=true;release.disabled=true;stop.disabled=true;feedback.hidden=false;feedback.textContent=action==='stop'?'Stopping terminal CLI…':'Returning terminal control…';try{
        const path=claim.kind==='native'?`/api/native-sessions/${encodeURIComponent(claim.nodeId)}/terminal`:claim.kind==='new'?`/api/projects/${encodeURIComponent(claim.projectId)}/roles/${encodeURIComponent(claim.roleId)}/terminal`:`/api/runs/${encodeURIComponent(claim.runId)}/terminal`;
        await api(path,{method:'POST',json:claim.kind==='native'?{action,operationId:claim.id}:{action,id:claim.id}});await refreshState({quiet:true});render();
      }catch(e){feedback.hidden=false;feedback.textContent=e.message;release.disabled=false;stop.disabled=!!stopGate;}finally{returning=false;}};
      release.onclick=()=>void returnControl('release');stop.onclick=()=>{if(confirm(t('Stop this terminal CLI and return control to Workbench? Unfinished terminal work will be interrupted.')))void returnControl('stop');};
      actions.append(release,stop);
    } else {
      const prepare=create('button','primary','Verify and resume history');prepare.type='button';prepare.disabled=!!gate;
      prepare.onclick=async()=>{prepare.disabled=true;try{
        await api(`/api/runs/${encodeURIComponent(run.id)}/terminal`,{method:'POST',json:{action:'prepare',useLocalSshKey}});await refreshState({quiet:true});render();
      }catch(e){try{await refreshState({quiet:true});}catch{}render();const active=(app.data.terminalSessions||[]).find(item=>item.projectId===role.projectId&&item.nodeId===nodeId);if(!active){const status=terminalDialog.querySelector('[role="status"]');status.hidden=false;status.textContent=e.message;}}};
      actions.append(prepare);
    }
  };
  terminalDialog.languageCleanup?.();
  const languageCleanup=onLanguageChange(()=>{if(terminalDialog.open)render();});
  terminalDialog.languageCleanup=languageCleanup;terminalDialog.addEventListener('close',languageCleanup,{once:true});
  terminalDialog.refreshState=()=>{if(terminalDialog.open&&!returning&&viewSignature()!==lastSignature)render();};
  render();if(!terminalDialog.open)terminalDialog.showModal();
}

function renderSettingsDevices(layoutChanged = false) {
  const list = dom.settingsDeviceList;
  if (!list || app.view!=='settings' || app.settingsTab!=='devices') return;
  // Redrawing would take the cursor out of a field being typed into (the CLI limit on a card).
  if (!layoutChanged && list.contains(document.activeElement) && document.activeElement.matches('input, select, textarea')) return;
  const picker = document.querySelector('#settings-device-picker');
  const refocus = picker.contains(document.activeElement);
  picker.hidden = true;
  list.replaceChildren();
  const workers = [...app.data.workers].sort((a, b) => {
    const kind = Number(workerKind(a) !== 'local') - Number(workerKind(b) !== 'local');
    return kind || Number(b.online) - Number(a.online);
  });
  const entries = deviceEntries(workers, app.data.devices || []);
  if (!entries.length) {
    list.append(stateBlock('desktop', 'No execution devices registered'));
    return;
  }
  // A device can move in the list on a heartbeat. Keep the selection by node ID, never by index.
  let visible = entries;
  if (desktopSettings.matches && entries.length > 1) {
    const nodeId = entry => entry.worker?.id ?? entry.device.nodeId;
    const selected = entries.find(entry => nodeId(entry) === picker.dataset.node) || entries[0];
    picker.dataset.node = nodeId(selected);
    const choices = entries.map(entry => {
      const worker = entry.worker || { id: entry.device.nodeId, name: entry.device.name, nodeKind: 'cloud' };
      const button = create('button', 'device-choice');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(entry === selected));
      button.append(deviceIconEl(worker), create('strong', '', workerDisplayName(worker)),
        create('small', worker.online ? 'online' : '', t(worker.online ? 'Online' : entry.worker ? 'Offline' : 'Awaiting connection')));
      button.addEventListener('click', () => {
        if (picker.dataset.node === worker.id) return;
        picker.dataset.node = worker.id;
        renderSettingsDevices();
      });
      return button;
    });
    picker.replaceChildren(...choices);
    picker.hidden = false;
    if (refocus) picker.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    visible = [selected];
  }
  for (const entry of visible) {
    const { device } = entry;
    const worker = entry.worker || { id: device.nodeId, name: device.name, nodeKind: 'cloud', platform: 'linux', online: false };
    const card = create('article', 'worker-card device-card');
    const head = create('div', 'worker-card-head');
    head.append(deviceIconEl(worker), create('i', `status-dot ${worker.online ? 'online' : 'offline'}`), create('strong', '', workerDisplayName(worker)));
    const edit = create('button', 'secondary compact device-edit-button', 'Edit');
    edit.type = 'button';
    edit.setAttribute('aria-haspopup', 'dialog');
    edit.setAttribute('aria-label', t('Edit {v}', { v: workerDisplayName(worker) }));
    setActionIcon(edit,'edit');
    head.append(edit);
    if (!worker.online) head.append(platformUI.deleteDeviceButton(entry));
    const hostDesktop=windowsDesktop(worker);
    if (hostDesktop || (desktopReady() && workerKind(worker) === 'cloud' && device)) {
      const desktop = create('button', 'secondary compact device-open-desktop', 'Open remote desktop');
      desktop.type = 'button';
      setActionIcon(desktop,'desktop',t('Open remote desktop for {v}', { v: workerDisplayName(worker) }));
      desktop.addEventListener('click', () => void openRemoteDesktop(hostDesktop || device, desktop));
      head.append(desktop);
    }
    const meta = create('div', 'worker-meta');
    meta.append(
      create('span', '', `${worker.platform || t('Unknown platform')} · ${worker.online ? t('Online') : entry.worker ? t('Offline') : t('Awaiting connection')}`),
      create('span', '', t('Last seen: {time}', { time: formatTime(worker.lastSeen) }))
    );
    card.append(head, meta);
    if (entry.worker) card.append(platformUI.capacityRow(worker));
    const detail = platformUI.deviceDetails(entry);
    const actions = create('div', 'device-actions');
    const remoteDesktopUrl = app.data.builtinPlugins.includes('remote-desktop') && typeof worker.remoteDesktopUrl === 'string' ? worker.remoteDesktopUrl.trim() : '';
    if (remoteDesktopUrl && !windowsForwardPort(remoteDesktopUrl)) {
      const remoteDesktop = create('a', 'secondary compact device-remote-desktop', 'Open remote desktop');
      remoteDesktop.href = remoteDesktopUrl;
      remoteDesktop.target = '_blank';
      remoteDesktop.rel = 'noopener noreferrer';
      remoteDesktop.title = remoteDesktopUrl.startsWith('rdp://')
        ? 'Start the SSH tunnel first, then call the local RDP client'
        : 'Open the remote desktop in a new window';
      actions.append(remoteDesktop);
      if (remoteDesktopUrl.startsWith('rdp://')) detail.append(create('p', 'workspace-note', 'Native RDP · start the SSH tunnel to 127.0.0.1:3390 first'));
    }
    if (entry.worker) {
      const refresh = create('button', 'secondary compact', 'Refresh CLI');
      refresh.type = 'button';
      refresh.disabled = !worker.online || !worker.capabilities?.runtimeDiscovery;
      refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        refresh.textContent = 'Refreshing…';
        try {
          await api(`/api/workers/${encodeURIComponent(worker.id)}/runtimes`, { method: 'POST', json: {} });
          await refreshState({ quiet: true });
        } catch (e) {
          setError(e.message);
        } finally {
          refresh.disabled = !worker.online || !worker.capabilities?.runtimeDiscovery;
          refresh.textContent = 'Refresh CLI';
        }
      });
      actions.append(refresh);
    }
    detail.append(actions);
    edit.addEventListener('click', () => {
      const dialog = document.querySelector('#device-edit-dialog');
      document.querySelector('#device-edit-title').textContent = t('Edit {v}', { v: workerDisplayName(worker) });
      document.querySelector('#device-edit-content').replaceChildren(detail);
      dialog.showModal();
    });
    const runtimes = Array.isArray(worker.runtimes) ? worker.runtimes : [];
    if (runtimes.length) {
      const runtimeList = create('div', 'device-runtime-list');
      for (const runtime of runtimes) {
        if (!runtime || typeof runtime !== 'object') continue;
        appendRuntimeModels(runtimeList, worker, runtime);
      }
      card.append(runtimeList);
    }
    list.append(card);
  }
}

function renderRetiredPromptSettings(settings) {
  for(const [field,id] of [['platformPrompt','platform-prompt-summary'],['supervisorPrompt','supervisor-prompt-summary']]) {
    const summary=document.getElementById(id);
    let box=summary.parentElement.querySelector('[data-retired-warning]');
    if(!box){box=create('div','workspace-note');box.dataset.retiredWarning=field;summary.after(box);}
    box.replaceChildren();
    const warning=create('p','');
    if(renderRetiredCommandWarning(warning,settings[field],t)) {
      box.append(warning);
      const button=create('button','secondary compact','Update to current default');button.type='button';
      const revision=settings.promptsRevision||0;
      button.addEventListener('click',async()=>{
        button.disabled=true;
        try {app.data.settings=await api('/api/settings/prompts',{method:'POST',json:{[field]:app.data.promptDefaults[field],promptsRevision:revision}});renderPlatformPrompts();}
        catch(error){warning.textContent=error.message;button.disabled=false;}
      });box.append(button);
    }
    const textarea=dom.promptsForm.elements[field];
    let editorWarning=textarea.parentElement.querySelector('[data-retired-warning]');
    if(!editorWarning){editorWarning=create('p','workspace-note');editorWarning.dataset.retiredWarning=field;textarea.after(editorWarning);textarea.addEventListener('input',()=>renderRetiredCommandWarning(editorWarning,textarea.value,t));}
    renderRetiredCommandWarning(editorWarning,textarea.value,t);
  }
}

function renderPlatformPrompts() {
  if (!dom.promptsForm) return;
  const settings = app.data.settings || {};
  dom.promptsForm.elements.platformPrompt.value = settings.platformPrompt ?? app.data.promptDefaults?.platformPrompt ?? '';
  dom.promptsForm.elements.supervisorPrompt.value = settings.supervisorPrompt ?? app.data.promptDefaults?.supervisorPrompt ?? '';
  renderRetiredPromptSettings(settings);
  dom.promptsUpdated.textContent = settings.promptsUpdatedAt ? t('Last saved: {time}', { time: formatTime(settings.promptsUpdatedAt) }) : 'Not saved separately; using the default';
  document.querySelector('#platform-prompt-summary').textContent = dom.promptsForm.elements.platformPrompt.value.trim() || 'Not set; using the platform default rules.';
  document.querySelector('#supervisor-prompt-summary').textContent = dom.promptsForm.elements.supervisorPrompt.value.trim() || 'Not set; using the default manager instructions.';
  dom.promptsFeedback.hidden = true;
  roleTemplates.render();
  const organizer=settings.conversationOrganizer||{};
  const worker=app.data.workers?.find(item=>item.id===organizer.nodeId);
  document.querySelector('#conversation-organizer-summary').textContent=organizer.nodeId
    ? t('{v} · {runtime} · {model}{v2}\nLast updated: {v3}', { v: worker?.name||organizer.nodeId, runtime: organizer.runtime, model: organizer.model, v2: organizer.effort?` · ${organizer.effort}`:'', v3: organizer.updatedAt?formatTime(organizer.updatedAt):t('not recorded') })
    : 'Not configured; dispatch uses original excerpts.';
  renderMemoryOrganizer();
}

function organizerOptions(select,items,value,blank) {
  select.replaceChildren();
  const empty=create('option','',blank);empty.value='';select.append(empty);
  for(const item of items){const option=create('option','',item.name||item.label||item.id);option.value=item.id;select.append(option);}
  select.value=items.some(item=>item.id===value)?value:'';
}
function refreshOrganizerChoices(saved,form,usable) {
  const workers=(app.data.workers||[]).filter(worker=>worker.online&&usable(worker));
  organizerOptions(form.elements.nodeId,workers.map(worker=>({id:worker.id,name:worker.name})),saved.nodeId||form.elements.nodeId.value,'Not enabled for now');
  const worker=workers.find(item=>item.id===form.elements.nodeId.value);
  const runtimes=(worker?.runtimes||[]).filter(runtime=>['codex','claude','grok','agy'].includes(runtime.type)&&runtime.available&&runtime.authReady===true);
  organizerOptions(form.elements.runtime,runtimes.map(runtime=>({id:runtime.type,name:runtime.label||runtime.type})),saved.runtime||form.elements.runtime.value,'Select CLI');
  const runtime=runtimes.find(item=>item.type===form.elements.runtime.value);
  organizerOptions(form.elements.model,(runtime?.models||[]).map(model=>({id:model.id,name:model.name||model.id})),saved.model||form.elements.model.value,'Select model');
  const model=runtime?.models?.find(item=>item.id===form.elements.model.value);
  renderModelUsageNotice(form.querySelector('[data-model-usage-note]'),runtime?.type,model||{id:form.elements.model.value});
  organizerOptions(form.elements.effort,[...new Set(model?.efforts||runtime?.efforts||[])].map(id=>({id})),saved.effort||form.elements.effort.value,'CLI default');
}

/** Reuse one editor; the project entry edits only the shared supervisor prompt, not model defaults. */
function openPromptEditor(mode) {
  if (!['platform', 'supervisor', 'supervisor-prompt'].includes(mode)) return;
  // Reuse the existing global editor; its containing panel must be visible before showModal.
  if(mode==='supervisor-prompt')openSettings('prompts');
  renderPlatformPrompts();
  dom.promptsDialog.dataset.editMode = mode;
  dom.promptsDialog.dataset.promptsRevision=String(app.data.settings?.promptsRevision||0);
  for (const section of dom.promptsForm.querySelectorAll('[data-prompt-field]')) section.hidden = section.dataset.promptField !== (mode === 'platform' ? 'platform' : 'supervisor');
  document.querySelector('#platform-prompts-dialog-title').textContent = t(mode === 'platform' ? 'Edit platform prompt' : 'Edit manager prompt');
  dom.promptsDialog.showModal();
  (mode === 'platform' ? dom.promptsForm.elements.platformPrompt : dom.promptsForm.elements.supervisorPrompt).focus();
}

function appendRuntimeModels(parent, worker, runtime) {
  const details = create('details', `runtime-settings${runtime.available ? ' is-available' : ''}`);
  const summary = create('summary', 'runtime-settings-summary');
  const label = runtime.label || runtime.type || 'Runtime';
  const name = create('strong', '', label);
  // Show the reported CLI version beside its name; keep the complete vendor/build string in the tooltip.
  const rawVersion = typeof runtime.version === 'string' ? runtime.version.trim() : '';
  const number = rawVersion.match(/\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\b/)?.[0];
  const version = create('span', 'runtime-version', number ? `v${number}` : rawVersion || t('Version unknown'));
  version.title = rawVersion || t('Version unknown');
  name.append(version);
  summary.append(
    agentIconEl(runtime.type, label),
    name,
    create('span', `settings-chip ${runtime.available ? 'ok' : 'bad'}`, runtime.available ? 'Available' : 'Unavailable')
  );
  if (!runtime.available) summary.append(platformUI.deleteRuntimeButton(worker,runtime));
  details.append(summary);
  const auth = runtime.authReady === true ? 'Signed in' : runtime.authReady === false ? 'Not signed in' : 'Sign-in status unknown';
  details.append(create('p', 'workspace-note runtime-meta', `${auth}${runtime.version ? ` · ${runtime.version}` : ''}${runtime.checkedAt ? t(' · Checked {time}', { time: formatTime(runtime.checkedAt) }) : ''}`));
  const models = Array.isArray(runtime.models) ? runtime.models : [];
  const modelList = create('div', 'inline-model-list');
  if (!models.length) {
    modelList.append(stateBlock('terminal', runtime.reason || 'This CLI has not returned a model list yet'));
  } else {
    for (const model of models) {
      const row = create('article', 'model-mgmt-row');
      const head = create('div', 'model-mgmt-row-head');
      head.append(create('strong', '', model.name || model.id), create('code', 'model-id', model.id));
      const quota = create('div', 'model-mgmt-quota');
      quota.append(create('span', 'model-mgmt-quota-label', 'Quota remaining'), create('strong', 'model-mgmt-quota-value', modelQuotaLabel(runtime, model)));
      row.append(head, quota);
      const last = lastRunUsageForModel(worker.id, runtime.type, model.id);
      if (last) row.append(create('p', 'workspace-note model-mgmt-last-usage', t('Last run usage: {text} · {time}', { text: last.text, time: formatTime(last.at) })));
      modelList.append(row);
    }
  }
  details.append(modelList);
  parent.append(details);
}

/** Account quota: when the probe returns no balance field, label it "Not available" rather than inventing a number. Optionally shows the last run's usage. */
function lastRunUsageForModel(nodeId, runtimeType, modelId) {
  const runs = (app.data.runs || [])
    .filter(r => r.nodeId === nodeId && r.model === modelId && (!r.roleSnapshot?.runtime || r.roleSnapshot.runtime === runtimeType) && r.usage)
    .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  if (!runs.length) return null;
  const text = formatUsage(runs[0].usage);
  return text ? { text, at: runs[0].updatedAt || runs[0].createdAt } : null;
}

function modelQuotaLabel(runtime, model) {
  const quota = model?.quota ?? quotaForRole(runtime, null, model?.id);
  const status = model?.quotaStatus ?? runtime?.quotaStatus;
  if (quota && typeof quota === 'object') {
    const parts = [];
    if (quota.fiveHour?.remainingPercent != null) parts.push(`5h ${Math.round(quota.fiveHour.remainingPercent)}%`);
    if (quota.weekly?.remainingPercent != null) parts.push(t('Week {v}%', { v: Math.round(quota.weekly.remainingPercent) }));
    if (quota.credits?.balance != null) parts.push(`Credits ${quota.credits.balance}`);
    if (parts.length) return parts.join(' · ');
  }
  if (quota != null && typeof quota === 'object' && (quota.remaining != null || quota.remainingTokens != null)) {
    return String(quota.remaining ?? quota.remainingTokens);
  }
  if (typeof quota === 'number' || (typeof quota === 'string' && quota.trim())) return String(quota);
  if (status === 'unavailable' || quota == null) return 'Not available';
  return 'Unknown';
}


/** The sidebar footer marks the page that is currently open, matching the right panel tab bar. */
function renderSidebarNav() {
  const target = app.view !== 'settings' ? null
    : app.settingsTab === 'usage' ? 'show-token-usage'
    : app.settingsTab === 'timers' ? 'show-scheduled-jobs'
    : 'show-app-settings';
  document.querySelectorAll('.sidebar-footer .icon-button').forEach(button => {
    if (button.id === target) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function renderWorkspace() {
  renderSidebarNav();
  const project = getCurrentProject();
  const hasProjects = Boolean(project) || ordinaryProjects(app.data.projects).length > 0;
  document.body.toggleAttribute('data-assistant', isAssistant(project));
  const settingsOpen = app.view === 'settings';
  document.body.dataset.workspaceView = settingsOpen ? 'settings' : 'workspace';
  dom.settingsPage.hidden = !settingsOpen;
  dom.emptyState.hidden = settingsOpen || hasProjects || !dom.projectFormPanel.hidden;
  dom.contentGrid.hidden = settingsOpen || !project || !dom.projectFormPanel.hidden;
  // Coming to a chat from another page (Sessions, group chats, Settings) opens it at the latest message, as switching chats
  // and sessions does.
  const page = settingsOpen ? 'settings' : nativeSessionUI.active() ? 'sessions' : 'groups';
  if (page !== shownPage) { shownPage = page; if (page === 'groups') room.showLatest(); else if (page === 'sessions') nativeSessionUI.showLatest(); }
  dom.workspaceTitle.translate = settingsOpen || !project;
  dom.workspaceTitle.textContent = settingsOpen ? settingsView(app.settingsTab).title : (app.data.conversations?.find(c=>c.id===app.selectedConversationId)?.title||project?.name||'Select a project');
  document.querySelector('#project-group-actions').hidden=!project;
  document.querySelector('#branch-group-chat').disabled=app.data.capabilities?.projectFolderShare!==1;
  document.querySelector('#new-project-chat').disabled=app.data.capabilities?.groupConversations!==1;
  document.querySelector('#copy-project-team').disabled=app.data.capabilities?.projectTeamCopy!==1;
  document.querySelector('#show-project-settings').disabled = !project;
  const repoBar = document.querySelector('#project-repository'); repoBar.replaceChildren(); repoBar.hidden = settingsOpen || !project?.repository;
  if (!settingsOpen && project?.repository) { const link = create('a', '', `Gitee · ${project.repository.owner}/${project.repository.repo}`); link.href = project.repository.webUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; repoBar.append(link); }
  dom.versionLabel.textContent = app.data.version ? `Home ${app.data.version}` : '';
  if (dom.settingsHomeVersion) dom.settingsHomeVersion.textContent = app.data.version ? `Home ${app.data.version}` : 'Home status unknown';
  const tokenSummary = document.querySelector('#api-token-summary');
  if (tokenSummary) { tokenSummary.textContent = t(app.token ? 'Set' : 'Not set'); tokenSummary.className = `settings-chip ${app.token ? 'ok' : 'off'}`; }
}

let historyLimit=50,historyProject=null;
function renderTasks() {
  if(app.view!=='settings'||app.settingsTab!=='project'||document.querySelector('#project-panel-history').hidden)return;
  if(historyProject!==app.selectedProjectId){historyProject=app.selectedProjectId;historyLimit=50;}
  const {rows:tasks,hasMore}=historyPage(app.data.tasks,app.selectedProjectId,historyLimit,app.selectedTaskId);
  dom.taskList.replaceChildren();
  if (!tasks.length) {
    dom.taskList.append(stateBlock('history', 'This project has no run records yet; @role in the chat to start'));
    return;
  }
  for (const task of tasks) {
    const latestRun = getLatestRun(task.id);
    const button = create('button', `task-card${task.id === app.selectedTaskId ? ' active' : ''}`);
    button.type = 'button';
    const top = create('div', 'task-card-top');
    top.append(create('h3', '', task.title), statusChip(taskDisplayStatus(task, latestRun)));
    const meta = create('div', 'task-meta');
    // Execution snapshots retain the original role name after a role is renamed or removed.
    const roleId=latestRun?.roleId||task.roleId;
    const roleName=latestRun?.roleSnapshot?.name||task.roleSnapshot?.name||[...(app.data.roles||[]),...(app.data.supervisorRoles||[])].find(role=>role.id===roleId&&role.projectId===task.projectId)?.name||t('Unknown role');
    const roleLabel=create('span','task-role-name',roleName);roleLabel.translate=false;
    meta.append(
      roleLabel,
      create('span', '', task.model || 'gpt-5.6-sol'),
      create('span', '', task.mode === 'workspace-write' ? 'Workspace write' : 'Read-only'),
      create('span', '', formatTime(task.createdAt))
    );
    button.append(top, meta);
    button.addEventListener('click', async () => {
      openTask(task.id);
    });
    dom.taskList.append(button);
  }
  if(hasMore){const more=create('button','secondary',t('Show more'));more.type='button';more.onclick=()=>{historyLimit+=50;renderTasks();};dom.taskList.append(more);}
}

function renderTaskDetail() {
  if (!dom.runDialog.open) return;
  const oldPanel = dom.taskDetail.querySelector('.run-tab-panel');
  const oldTab = oldPanel?.getAttribute('aria-labelledby');
  const oldFilesOpen = dom.taskDetail.querySelector('.run-workspace-files')?.open;
  const openTools = new Map([...dom.taskDetail.querySelectorAll('.nt-activity[open]')].map(card => [card.dataset.toolId,[...card.querySelectorAll('.nt-step')].flatMap((row,i)=>row.classList.contains('is-open')?[i]:[])]));
  const inputRulesOpen=dom.taskDetail.querySelector('.run-input-rules')?.open;
  const inputGroupsOpen=[...dom.taskDetail.querySelectorAll('.run-input-group[open]')].map(box=>box.dataset.group);
  const oldScroll = oldPanel?.scrollTop || 0;
  const followTail = oldPanel && oldPanel.scrollHeight - oldScroll - oldPanel.clientHeight < 72;
  const oldRunId = app.detailRunId;
  dom.taskDetail.replaceChildren();
  const task = getCurrentTask();
  if (!task) {
    dom.runTitle.textContent = 'Conversation Log';
    dom.runCreated.textContent = '';
    dom.runSession.replaceChildren();
    dom.runStatus.replaceChildren();
    const placeholder = create('div', 'detail-placeholder');
    placeholder.append(create('span', '', '↗'), create('p', '', 'Select a run record in the conversation to view details'));
    dom.taskDetail.append(placeholder);
    return;
  }

  const latestRun = getDetailRun(task.id);
  renderRunHeading(task, latestRun);

  renderRunToolbar(task, latestRun);
  const body = create('div', 'detail-body');
  const tabs = renderRunTabs(task, latestRun), messages = [];
  // Keep status details and approval controls in the scrolling content, below the fixed metadata and tabs.
  if (latestRun?.error) messages.push(create('div', 'inline-error full-width', latestRun.error));
  if (app.detailError) messages.push(create('div', 'inline-error', app.detailError));
  if (latestRun) { const approvals = renderApprovals(latestRun); if (approvals.childElementCount) messages.push(approvals); }
  tabs.querySelector('.run-tab-panel').prepend(...messages);
  body.append(tabs);
  dom.taskDetail.append(body);
  app.detailRunId = latestRun?.id || null;
  const panel = dom.taskDetail.querySelector('.run-tab-panel');
  if (oldFilesOpen && oldRunId === app.detailRunId && oldTab === 'run-tab-artifacts') panel?.querySelector('.run-workspace-files')?.setAttribute('open', '');
  if(oldRunId===app.detailRunId&&oldTab===`run-tab-${app.detailTab}`){
    if(inputRulesOpen)panel?.querySelector('.run-input-rules')?.setAttribute('open','');
    for(const key of inputGroupsOpen)panel?.querySelector(`.run-input-group[data-group="${key}"]`)?.setAttribute('open','');
    for(const card of panel?.querySelectorAll('.nt-activity')||[]){const steps=openTools.get(card.dataset.toolId);if(!steps)continue;card.open=true;card.dispatchEvent(new Event('toggle'));for(const i of steps)card.querySelectorAll('.nt-step-head')[i]?.click();}
  }
  if(oldRunId!==app.detailRunId)runPreview.close();
  const activeRun = latestRun && !['succeeded', 'failed', 'interrupted'].includes(latestRun.status);
  if (panel && app.detailTab === 'output' && activeRun && (!oldPanel || oldTab !== 'run-tab-output')) panel.scrollTop = panel.scrollHeight;
  else if (panel && oldPanel && oldRunId === app.detailRunId && oldTab !== `run-tab-${app.detailTab}`) panel.scrollTop = 0;
  else if (panel && oldPanel && oldRunId === app.detailRunId) panel.scrollTop = app.detailTab === 'output' && activeRun && followTail ? panel.scrollHeight : oldScroll;
  else if (panel) panel.scrollTop = 0;
}

/**
 * The run's heading: who ran it (agent icon, role, model) and how it stands (status, with its time), then one quiet line with
 * when it started, the device, the session and the tokens it used. Values that are not known are left out; the message text
 * itself is in the chat and the Input tab (its full title stays the heading's tooltip).
 */
function renderRunHeading(task, run) {
  const role=run?.roleSnapshot||task.roleSnapshot||{},runtime=role.runtime||run?.runtime,model=run?.model||role.model;
  const title=run?.inputTask?.title||task.title||'';
  const avatar=create('span','run-heading-avatar');avatar.append(agentIconEl(runtime));
  const name=create('span','run-heading-name',role.name||task.title||t('Role'));name.translate=false;
  dom.runTitle.replaceChildren(avatar,name);dom.runTitle.title=title;
  if(model){const tag=create('span','run-heading-model',model);tag.translate=false;dom.runTitle.append(tag);}
  const status=taskDisplayStatus(task, run),chip=statusChip(status),took=run&&!['queued','starting','running','waiting_user','stopping'].includes(run.status)?runDuration(run):'';
  if(run&&['starting','running','waiting_user'].includes(run.status)){const since=elapsedEl(create,run.startedAt||run.createdAt,'run-heading-elapsed');if(since)chip.append(create('span','',' \u00b7 '),since);}
  else if(took)chip.append(create('span','',` \u00b7 ${runStepText('Took {duration}',{duration:took})}`));
  dom.runStatus.replaceChildren(chip);
  const item=(label,value,cls='')=>{const span=create('span',`run-meta-item ${cls}`.trim());span.append(create('span','run-meta-label',label),value);return span;};
  const started=run?.startedAt||run?.createdAt||task.createdAt;
  dom.runCreated.replaceChildren(item(t('Run started at'),create('b','',formatTime(started))));
  const worker=run?.nodeId&&(app.data.workers||[]).find(w=>w.id===run.nodeId);
  if(worker){const device=create('b','',workerDisplayName(worker));device.translate=false;dom.runCreated.append(item(t('Device'),device));}
  dom.runSession.replaceChildren();dom.runSession.removeAttribute('title');
  if(run?.threadId){const id=create('code','run-session-short',`${run.threadId.slice(0,8)}\u2026`);id.translate=false;dom.runSession.append(item(t('Session'),id),runCopyButton(run.threadId));dom.runSession.title=run.threadId;}
  const raw=run?.usage,usage=raw&&typeof raw==='object'?raw:{totalTokens:raw};
  let known=[['inputTokens','input_tokens','Input'],['outputTokens','output_tokens','Output']].map(([key,legacy,label])=>[label,formatTokenMillions(usage[key]??usage[legacy])]).filter(([,v])=>v);
  // Older runs recorded only a total.
  if(!known.length){const total=formatTokenMillions(usage.totalTokens??usage.total_tokens);if(total)known=[['Total',total]];}
  if(known.length){const value=create('b','',known.map(([label,v])=>`${t(label)} ${v.replace(' ','')}`).join(' \u00b7 '));
    const cached=formatTokenMillions(usage.cachedInputTokens??usage.cached_input_tokens),total=formatTokenMillions(usage.totalTokens??usage.total_tokens);
    value.title=[cached&&`${t('Cached input')} ${cached}`,total&&`${t('Total')} ${total}`,t('Cached input is included in input. 1 M = 1,000,000 tokens.')].filter(Boolean).join(' \u00b7 ');
    dom.runSession.append(item(runtime==='codex'?t('Token · Session cumulative'):'Token',value,'run-meta-token'));}
}

function renderRunToolbar(task, run) {
  if (run && ['queued', 'starting', 'running', 'waiting_user'].includes(run.status)) {
    const stop = create('button', 'secondary run-stop-button', 'Stop'); stop.type = 'button';
    bindPendingAction(stop,`stop:${run.id}`);stop.addEventListener('click', () => stopRun(run, stop));
    dom.runStatus.append(stop);
  }
  if (task.origin === 'chat') return;
  const toolbar = create('div', 'run-toolbar');
  const onlineWorkers = app.data.workers.filter(worker => worker.online
    && worker.runtimes?.some(r => r.supported && r.available)
    && (app.data.workspaces || []).some(w => w.projectId === task.projectId && w.nodeId === worker.id));
  const workerLabel = create('label', '', 'Execution node');
  const select = create('select');
  select.setAttribute('aria-label', 'Execution node');
  if (!onlineWorkers.length) {
    const option = create('option', '', 'Must be online, bound, and have a usable CLI');
    option.value = '';
    select.append(option);
    select.disabled = true;
  } else {
    for (const worker of onlineWorkers) {
      const option = create('option', '', worker.name || worker.id);
      option.value = worker.id;
      if ((app.nodeSelections[task.id] || run?.nodeId) === worker.id) option.selected = true;
      select.append(option);
    }
  }
  select.addEventListener('change', () => { app.nodeSelections[task.id] = select.value; });
  workerLabel.append(select);
  toolbar.append(workerLabel);

  const activeStatuses = ['queued', 'starting', 'running', 'waiting_user', 'stopping', 'reconciling'];
  if (run?.status === 'succeeded' && task.status === 'awaiting_acceptance') {
    const accept = create('button', 'primary', 'Confirm acceptance');
    accept.type = 'button';
    accept.addEventListener('click', () => acceptTask(task, run, accept));
    toolbar.append(accept);
  } else if (!run || !activeStatuses.includes(run.status)) {
    const start = create('button', 'primary', run ? 'Run again' : 'Start run');
    start.type = 'button';
    start.disabled = !onlineWorkers.length;
    start.addEventListener('click', () => startTask(task, select.value, start));
    toolbar.append(start);
  } else if (['stopping', 'reconciling'].includes(run.status)) {
    const waiting = create('button', 'secondary', run.status === 'stopping' ? 'Stopping' : 'Awaiting node confirmation');
    waiting.type = 'button';
    waiting.disabled = true;
    toolbar.append(waiting);
  }
  dom.taskDetail.append(toolbar);
}

function renderRunResult(result) {
  const section = create('section', 'subsection run-result');
  const heading = create('div', 'subsection-heading');
  heading.append(create('h3', '', 'Execution Result'), create('span', 'subsection-note', 'Runtime output'));
  section.append(heading, create('div', 'result-content', typeof result === 'string' ? simplifiedCliOutput(result) : safeJson(result)));
  return section;
}

/** Copy always uses the original value, even when the visible ID or input is abbreviated. */
function runCopyButton(value) {
  const button=create('button','icon-button run-copy');button.type='button';setActionIcon(button,'copy','Copy');
  button.addEventListener('click',async()=>{try{await copyText(button,value);}catch{button.title=t('Copy failed');}});
  return bindCopyFeedback(button,`run:${app.detailRunId}:${value}`);
}


/** The conversation log groups input, output, tools, artifacts and stored original text of the same Run. */
function renderRunTabs(task, run) {
  const logs = partitionRunLog(app.events);
  const tabs = [
    ['output', 'Run record'],
    ['input', 'Input'],
    ['artifacts', 'Artifacts'],
    ['original', 'Result original']
  ];
  const wrapper = create('div', 'run-log-tabs');
  const navigation = create('div', 'run-tab-list');
  navigation.setAttribute('role', 'tablist');
  navigation.setAttribute('aria-label', 'Conversation log categories');
  for (const [key, label] of tabs) {
    const button = create('button', `run-tab${app.detailTab === key ? ' active' : ''}`, label);
    button.type = 'button';
    const icon=create('span','run-tab-icon');icon.innerHTML=UI_ICON[{input:'original',output:'log',artifacts:'folder',original:'original'}[key]]||UI_ICON.original;button.prepend(icon);
    button.id = `run-tab-${key}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(app.detailTab === key));
    button.setAttribute('aria-controls', 'run-tab-panel');
    button.addEventListener('click', () => {
      app.detailTab = key;
      renderTaskDetail();
      dom.taskDetail.querySelector(`#run-tab-${key}`)?.focus();
    });
    navigation.append(button);
  }
  const panel = create('div', 'run-tab-panel');
  panel.id = 'run-tab-panel';
  panel.setAttribute('role', 'tabpanel');
  panel.tabIndex = 0;
  panel.setAttribute('aria-labelledby', `run-tab-${app.detailTab}`);
  if (app.detailTab === 'input') panel.append(renderRunInput(task, logs.input,run));
  if (app.detailTab === 'output') panel.append(renderRunOutput(run, app.events));
  if (app.detailTab === 'artifacts') panel.append(renderRunArtifacts(run));
  if (app.detailTab === 'original') {
    if(!run)panel.append(create('p','run-log-note','Task has not started yet'));
    else {
      const original=runOriginal.element(),copy=original.parts.copy;setActionIcon(copy,'copy','Copy full text');copy.classList.add('run-copy');original.querySelector('.dialog-heading').append(copy);panel.append(original);
      const snapshot={id:run.id,result:run.result,error:run.error,status:run.status};
      if(!originalRunSnapshot||Object.keys(snapshot).some(key=>snapshot[key]!==originalRunSnapshot[key])) {
        originalRunSnapshot=snapshot;
        void runOriginal.open(run.projectId,'result',run.id,run.conversationId||run.projectId).then(result=>{if(!result&&originalRunSnapshot===snapshot)originalRunSnapshot=null;});
      }
    }
  }
  wrapper.append(navigation, panel);
  return wrapper;
}

const RUN_INPUT_LABELS={steering:'Direction change',task:'Current task',followup:'Reminder facts',discussion:'Discussion conclusion',roster:'Roles that must take part',
  references:'Related messages',deliveries:'Related deliveries',completion:'Completion requirement',dependencies:'Dependency status',sourceWorkspace:'Referenced execution directory',
  sourceInputs:'Cross-device synced input',environment:'Environment',stage:'Stage boundary',wb:'wb command',matters:'Items told by number'};
const RUN_INPUT_FIXED=[['identity','Identity'],['platform','Platform prompt'],['project','Project description'],['role','Role instructions'],['supervisor','Manager prompt'],['projectRules','Project rules (AGENTS.md)'],['plugins','Plugins']];
const RUN_INPUT_METHOD={claude:'Claude system prompt (--append-system-prompt)',codex:'Codex developer instructions',grok:'Grok rules (--rules)',agy:'Agy: first message of the session'};

function renderRunInput(task, snapshot,run) {
  const section = create('section', 'run-log-content');
  const input = displayRunInput(task, snapshot);
  const skipped=run?.contextPacket?.context?.organizer?.skippedBatches;
  if(skipped && (input.groups || run?.minimalInstructions===1)) {
    section.append(create('p','run-log-note',t('Conversation summary skipped {count} batches after three timeouts; the original messages remain in history.',{count:skipped})));
  }
  if(input.groups)return renderGroupedRunInput(section,input);
  // Minimal turns do not send the conversation context, so the dispatch-time context line would describe input that was never sent.
  const contextNote=run?.minimalInstructions===1?'':contextUsageLabel(run?.contextPacket?.context);
  if(contextNote)section.append(create('p','run-log-note',contextNote));
  if (!input.complete) section.append(create('p', 'run-log-note', 'The full CLI input was not saved for this past run; below is only the recorded task request.'));
  // Only a regular minimal turn recorded before sections existed is "older"; maintenance turns and turns without a context packet never have them.
  else section.append(create('p', 'run-log-note', run?.minimalInstructions===1&&run.contextPacket&&!run.switchOperationId?'Older record without sections; shown as one block.':'This is the input the platform sent to the CLI this round; it excludes history kept by the CLI itself and vendor built-in prompts.'));
  if(input.instructionsInheritedFrom)section.append(create('p','run-log-note',t('Fixed rules are inherited from the original session run {instructionsInheritedFrom} and are not appended again this round; execution boundaries and tool entries are still shown in full below.', { instructionsInheritedFrom: input.instructionsInheritedFrom })));
  const card=create('div','run-input-card'),head=create('div','run-input-head');
  head.append(create('h3','',input.complete?'Actual input this round':'Task request'),runCopyButton(input.prompt||''));
  card.append(head,create('pre','run-log-pre',input.prompt||'No execution request provided'));section.append(card);
  if(input.instructions){const rules=create('details','run-input-rules'),heading=create('summary','','Platform and Role Work Instructions');rules.append(heading,create('pre','run-log-pre',input.instructions),runCopyButton(input.instructions));section.append(rules);}
  if(input.configurationUpdate)section.append(create('h3','','Native configuration update event'),create('pre','run-log-pre',input.configurationUpdate));
  return section;
}

/** Message first and open; then Home's and the Worker's additions and the platform prompts, each collapsed and named. */
function renderGroupedRunInput(section,input) {
  const head=create('div','run-input-head');
  // Copy what the CLI actually received: Agy gets the instruction message in front, Claude and Grok a configuration update.
  const runtime=input.fixed?.runtime,sent=[runtime==='agy'?input.instructions:['claude','grok'].includes(runtime)?input.configurationUpdate:'',input.prompt].filter(Boolean).join('\n\n');
  head.append(create('p','run-log-note','This is the input the platform sent to the CLI this round; it excludes history kept by the CLI itself and vendor built-in prompts.'),runCopyButton(sent));
  section.append(head);
  const message=create('div','run-input-card');
  message.append(create('h3','','This round\'s message'),create('pre','run-log-pre',input.groups.message.map(part=>part.text).join('\n\n')||t('No execution request provided')));
  section.append(message);
  const group=(key,title,parts)=>{
    if(!parts.length)return;
    const box=create('details','run-input-group');box.dataset.group=key;
    box.append(create('summary','',t(title,{names:parts.map(part=>t(RUN_INPUT_LABELS[part.key]||part.key)).join(t(', '))})));
    for(const part of parts)box.append(create('pre','run-log-pre',part.text));
    section.append(box);
  };
  group('home','Home additions: {names}',input.groups.home);
  group('worker','Worker additions: {names}',input.groups.worker);
  const components=input.fixed?.components||null;
  const present=components?RUN_INPUT_FIXED.filter(([name])=>components[name]?.text):[];
  if(present.length||input.instructions||input.configurationUpdate) {
    const box=create('details','run-input-group');box.dataset.group='fixed';
    const names=present.length?present.map(([,label])=>t(label)):[t('Platform and Role Work Instructions')];
    if(input.configurationUpdate)names.push(t('Configuration update'));
    box.append(create('summary','',t('Platform prompts: {names}',{names:names.join(t(', '))})));
    if(present.length) {
      const method=RUN_INPUT_METHOD[input.fixed.runtime];
      box.append(create('p','run-log-note',[input.fixed.sent?t('Sent this round.'):t('Kept from the session; not re-sent this round.'),method?t('Delivered as: {method}',{method:t(method)}):''].filter(Boolean).join(' ')));
      for(const [name,label] of present){
        const version=components[name].version;
        box.append(create('h4','',version?t('{label} · version {version}',{label:t(label),version:version.slice(0,8)}):t(label)),create('pre','run-log-pre',components[name].text));
      }
    }else if(input.instructions)box.append(create('pre','run-log-pre',input.instructions));
    if(input.configurationUpdate)box.append(create('h4','',t('Configuration update sent this round')),create('pre','run-log-pre',input.configurationUpdate));
    section.append(box);
  }
  return section;
}

/** Reuse the Sessions transcript's expandable steps; no user messages or sender header in a Run. */
/**
 * One run, as the Sessions page shows a turn: the role's steps, its subagents and background commands, its notes and reply,
 * then Copy and how long it took (or, while it runs, what it is doing now). The user's own message is in the chat and the Input
 * tab; only a message added to this run while it ran shows here, as a divider where the reply took it.
 */
function renderRunOutput(run, events) {
  const section=create('section','run-log-content run-transcript native-session-content');
  // The working line only while the CLI is at it; queued, stopping or reconciling runs say so in the heading.
  const live=Boolean(run)&&['starting','running','waiting_user'].includes(run.status);
  const rows=runTimeline(events);
  const tasks=runTasks(events,run);let taskCard=tasks.length?taskBlock({tasks},runStepText,{live}):null;
  let runningStep=null;
  const appendText=(value)=>{const body=create('div','markdown-body run-reply');body.append(renderMarkdown(simplifiedCliOutput(value)));section.append(body);};
  if(!rows.length&&!run?.result)section.append(create('div','event-empty',run?'Waiting for CLI output…':'Task has not started yet'));
  for(const row of rows){
    if(row.kind==='tools'){
      const block=activityBlock({steps:row.tools.map(tool=>{const step=classifyStep(tool.item,run?.status);step.startedAt=tool.createdAt;if(!step.running&&tool.updatedAt)step.endedAt=tool.updatedAt;if(tool.item.query!=null){step.args={...step.args,query:step.args.query??tool.item.query};if(step.kind==='web'&&!step.url)step.url=typeof tool.item.query==='string'?tool.item.query:JSON.stringify(tool.item.query);if(step.kind==='search'&&!step.query)step.query=tool.item.query;}return step;}),notes:row.notes.map(note=>({...note,text:simplifiedCliOutput(note.text)})),t:runStepText,onPreview:(step,path)=>runPreview.open(step,path)});
      block.dataset.toolId=String(row.seq);section.append(block);
      if(live)runningStep=row.tools.map(tool=>classifyStep(tool.item,run.status)).reverse().find(step=>step.running)||runningStep;
      // The subagent and background-command cards follow the first steps, as on the Sessions page.
      if(taskCard){section.append(taskCard);taskCard=null;}
    }else if(row.kind==='added')section.append(addedDivider(row));
    else if(row.kind==='text')appendText(row.text);
    else section.append(create('div','nt-error',simplifiedCliOutput(row.text)));
  }
  if(taskCard)section.prepend(taskCard);
  if(shouldShowFinalResult(run?.result,partitionRunLog(events).output))appendText(run.result);
  if(live){
    // What it is doing now: the running step, or the background work that still holds the turn open.
    const line=create('div','nt-working'),waiting=tasks.filter(x=>x.status==='running').length;
    line.append(create('span','nt-pulse'),elapsedEl(create,run.startedAt||run.createdAt,'nt-working-time')||create('span','nt-working-time',''),create('span','nt-working-hint',runningStep?(({verb,target})=>`${verb} ${target||''}`.trim())(stepTitle(runningStep,runStepText)):run.awaitingBackground&&waiting?runStepText(waiting===1?'Waiting for 1 background task\u2026':'Waiting for {n} background tasks\u2026',{n:waiting}):runStepText('Working…')));
    section.append(line);
  }else if(run&&(run.result||rows.length)){
    const foot=create('div','nt-reply-foot run-reply-foot'),copy=create('button','icon-button nt-copy');copy.type='button';setActionIcon(copy,'copy',t('Copy'));
    // The reply as shown: the stored result, or the streamed text when the run ended without one.
    const reply=run.result||rows.filter(row=>row.kind==='text').map(row=>row.text).join('\n\n');
    copy.addEventListener('click',()=>void copyText(copy,simplifiedCliOutput(reply)).catch(()=>{}));copy.disabled=!reply.trim();foot.append(bindCopyFeedback(copy,`run-reply:${run.id}`));
    const took=runDuration(run);if(took)foot.append(create('span','nt-duration',runStepText('Took {duration}',{duration:took})));
    section.append(foot);
  }
  return section;
}

/** How long a run took, from its start to its end; none for a run without both. */
function runDuration(run){
  const start=Date.parse(run?.startedAt||run?.createdAt||''),end=Date.parse(run?.finishedAt||'');
  return Number.isFinite(start)&&Number.isFinite(end)&&end>=start?elapsedText(start,end):'';
}

/** A message the user added to this run while it ran: where the reply took it, with its text. */
function addedDivider(row){
  const task=(app.data.tasks||[]).find(item=>item.id===row.taskId),line=create('div','run-added');
  const label=create('span','run-added-label',t('Added · {time}',{time:row.createdAt?clockText(row.createdAt):''}));
  const text=create('span','run-added-text',simplifiedCliOutput(task?.prompt||task?.title||''));text.translate=false;
  line.append(label,text);return line;
}

function renderRunArtifacts(run) {
  const section = create('section', 'run-log-content');
  if (run?.report) {
    const report = create('div', 'run-artifact-report');
    const verdict={passed:'Passed',failed:'Not passed',blocked:'Blocked',needs_input:'User decision needed'}[run.report.verdict]||'To verify';
    report.append(create('h3', '', 'Delivery Report'),create('p','',t('Business verdict: {v}',{v:t(verdict)})), create('p', '', run.report.summary || ''));
    if (run.report.evidence?.length) report.append(create('pre', 'run-log-pre', simplifiedCliOutput(run.report.evidence.join('\n'))));
    section.append(report);
  }
  if (run) section.append(renderDeliveries(run));
  const files = create('details', 'run-workspace-files');
  files.append(create('summary', '', t('Browse workspace files{v}', { v: app.files.length ? t(' ({v})', { v: app.files.length }) : '' })), renderFiles());
  section.append(files);
  return section;
}

/** Push confirmation is bound to this delivery's SHA and does not grant the Agent arbitrary Git write ability. */
function renderDeliveries(run) {
  const section = create('section', 'subsection');
  const records = (app.data.deliveries || []).filter(d => d.projectId === run.projectId && d.sourceRunId === run.id);
  if (!records.length) return section;
  section.append(create('h3', '', 'Cross-device Git Delivery'));
  const labels = { waiting_source: 'Waiting for the source run to finish', awaiting_approval: 'Awaiting push confirmation', publishing: 'Publishing delivery', ready: 'Available to other devices', blocked: 'Delivery blocked' };
  for (const d of records) {
    const card = create('div', 'approval-card');
    card.append(create('strong', '', labels[d.status] || d.status), create('p', '', d.summary),
      create('p', '', `${d.repoUrl}\n${d.commit}\n${d.ref}`));
    const scope=deliveryRepositorySummary(d,run.repositories||[]);
    if(scope.names.length)card.append(create('p','',`${t(scope.partial?'Only some repositories':'Repositories')}: ${scope.names.join(', ')}`));
    if (d.error) card.append(create('p', 'inline-error', d.error));
    if (!d.approvedAt && ['waiting_source', 'awaiting_approval'].includes(d.status)) {
      const approve = create('button', 'secondary', 'Confirm push of this commit'); approve.type = 'button';
      approve.addEventListener('click', async () => {
        approve.disabled = true;
        try { await api(`/api/projects/${encodeURIComponent(d.projectId)}/deliveries/${encodeURIComponent(d.id)}/approve`, { method: 'POST', json: {} }); await refreshState({ quiet: true }); }
        catch (error) { setError(error.message); approve.disabled = false; }
      });
      card.append(approve);
    }
    section.append(card);
  }
  return section;
}

function renderApprovals(run) {
  const section = create('section', 'subsection');
  const approvals = app.data.approvals.filter((approval) => approval.kind !== 'question' && approval.runId === run.id && ['pending', 'waiting'].includes(approval.status));
  if (!approvals.length) return section;
  const heading = create('div', 'subsection-heading');
  heading.append(create('h3', '', 'Pending Approvals'), create('span', 'subsection-note', t('{v}@@approvals', { v: approvals.length })));
  section.append(heading);
  for (const approval of approvals) {
    const card = create('div', 'approval-card');
    const detail = [approval.method, approval.params ? safeJson(approval.params) : '', approval.expiresAt ? t('Valid until {time}', { time: formatTime(approval.expiresAt) }) : '']
      .filter(Boolean).join('\n');
    card.append(create('p', '', detail || 'Runtime requests manual confirmation'));
    const actions = create('div', 'approval-actions');
    const accept = create('button', 'primary compact', 'Approve');
    const decline = create('button', 'secondary compact', 'Reject');
    accept.type = decline.type = 'button';
    accept.addEventListener('click', () => decideApproval(approval, 'accept', accept, decline));
    decline.addEventListener('click', () => decideApproval(approval, 'decline', decline, accept));
    actions.append(accept, decline);
    card.append(actions);
    section.append(card);
  }
  return section;
}

function renderFiles() {
  const section = create('section', 'subsection');
  const heading = create('div', 'subsection-heading');
  heading.append(create('h3', '', 'Workspace Files'), create('span', 'subsection-note', t('{v}@@files', { v: app.files.length })));
  const list = create('div', 'file-list');
  if (!app.files.length) {
    list.append(create('div', 'event-empty', 'No workspace files to browse'));
  } else {
    for (const file of app.files) {
      const button = create('button', 'file-button');
      button.type = 'button';
      button.append(create('span', '', file.path), create('small', '', formatBytes(file.size)));
      button.addEventListener('click', () => openFile(file.path));
      list.append(button);
    }
  }
  section.append(heading, create('p', 'run-log-note', 'These are the files browsable in the current workspace; not all were produced this round. This round\'s deliverables are defined by the report and Git delivery records.'), list);
  return section;
}

function safeJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function eventPayloadText(event) {
  const payload = event.payload ?? {};
  if (event.type === 'status') return statusLabels[payload.status] || payload.status || safeJson(payload);
  if (event.type === 'text' || event.type === 'message') return payload.text || payload.message || safeJson(payload);
  if (event.type === 'tool') return payload.text || payload.name || safeJson(payload);
  if (event.type === 'usage') return formatUsage(payload) || safeJson(payload);
  if (event.type === 'error') return payload.error || payload.message || payload.text || safeJson(payload);
  if (event.type === 'home_disconnected') return t('A wb request was not sent: this device had lost its connection to Home');
  return payload.text || payload.message || safeJson(payload);
}

function formatUsage(usage) {
  if (!usage) return '';
  if (typeof usage === 'number' || typeof usage === 'string') return String(usage);
  const input = usage.inputTokens ?? usage.input_tokens;
  const cachedInput = usage.cachedInputTokens ?? usage.cached_input_tokens;
  const output = usage.outputTokens ?? usage.output_tokens;
  const total = usage.totalTokens ?? usage.total_tokens;
  const parts = [];
  if (input !== undefined) parts.push(t('Input {input}', { input }));
  if (cachedInput !== undefined) parts.push(t('Cached input {cachedInput}', { cachedInput }));
  if (output !== undefined) parts.push(t('Output {output}', { output }));
  if (total !== undefined) parts.push(t('Total {total}', { total }));
  return parts.join(' / ') || safeJson(usage);
}

function formatBytes(size) {
  if (!Number.isFinite(Number(size))) return 'Size unknown';
  const bytes = Number(size);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

/**
 * New output of the run in the details dialog: only its new events are read (files and the run record follow the next
 * state refresh, as before), one read at a time and one more if more arrived meanwhile.
 */
let detailFollow=null,detailAgain=false;
function followRunDetails(){
  if(detailFollow){detailAgain=true;return;}
  const task=getCurrentTask(),run=task?getDetailRun(task.id):null;
  if(!dom.runDialog.open||!run||run.id!==app.loadedRunId)return;
  const version=app.requestVersion,stillCurrent=()=>dom.runDialog.open&&version===app.requestVersion&&app.selectedTaskId===task.id&&app.loadedRunId===run.id;
  detailFollow=api(`/api/runs/${encodeURIComponent(run.id)}/events?after=${app.events.at(-1)?.seq||0}`).then(result=>{
    if(!stillCurrent())return;
    app.events=mergeRunEvents(app.events,Array.isArray(result.events)?result.events:[]);renderTaskDetail();
  }).catch(()=>{}).finally(()=>{detailFollow=null;if(detailAgain){detailAgain=false;followRunDetails();}});
}
/** Event deltas are shown first; a slow remote file query does not block the CLI's streamed output. */
async function refreshRunDetails() {
  if (!dom.runDialog.open) return;
  const task = getCurrentTask();
  const run = task ? getDetailRun(task.id) : null;
  if (run?.id !== app.loadedRunId) {
    app.events = [];
    app.files = [];
    app.detailError = '';
    app.loadedRunId = run?.id || null;
  }
  if (!run) {
    if(task?.summaryOnly&&app.fullTask?.id!==task.id) {
      const version=app.requestVersion;
      const key=`task:${task.id}`;
      if(app.detailFetch?.id!==key)app.detailFetch={id:key,promise:api(`/api/tasks/${encodeURIComponent(task.id)}/detail`)};
      const pending=app.detailFetch;
      try {
        const detail=await pending.promise;
        if(version!==app.requestVersion||app.selectedTaskId!==task.id||!dom.runDialog.open)return;
        app.fullTask=detail.task;
      }catch(error){if(version===app.requestVersion&&app.selectedTaskId===task.id)app.detailError=t('Details: {message}', { message: error.message });}
      finally{if(app.detailFetch===pending)app.detailFetch=null;}
    }
    renderTaskDetail();
    return;
  }
  const version = app.requestVersion;
  const stillCurrent = () => dom.runDialog.open && version === app.requestVersion && app.selectedTaskId === task.id && getDetailRun(task.id)?.id === run.id;
  if(run.summaryOnly && (app.fullRun?.id!==run.id || app.fullRun?.lastSeq!==run.lastSeq)) {
    if(app.detailFetch?.id!==run.id)app.detailFetch={id:run.id,promise:api(`/api/runs/${encodeURIComponent(run.id)}/detail`)};
    const pending=app.detailFetch;
    try {
      const detail=await pending.promise;
      if(!stillCurrent())return;
      app.fullRun=detail.run;app.fullTask=detail.task;renderTaskDetail();
    }catch(error){if(stillCurrent())app.detailError=t('Details: {message}', { message: error.message });}
    finally{if(app.detailFetch===pending)app.detailFetch=null;}
  }
  if(!stillCurrent())return;
  const after = app.events.at(-1)?.seq || 0;
  const events = api(`/api/runs/${encodeURIComponent(run.id)}/events?after=${after}`).then(result => {
    if (!stillCurrent()) return;
    app.events = mergeRunEvents(app.events, Array.isArray(result.events) ? result.events : []);
    if ((app.detailError.startsWith('Events: ') || app.detailError.startsWith(t('Events: ')))) app.detailError = '';
    renderTaskDetail();
  }).catch(error => {
    if (!stillCurrent()) return;
    app.detailError = t('Events: {message}', { message: error.message });
    renderTaskDetail();
  });
  const files = api(`/api/runs/${encodeURIComponent(run.id)}/files`).then(result => {
    if (!stillCurrent()) return;
    app.files = Array.isArray(result.files) ? result.files : [];
    if ((app.detailError.startsWith('Files: ') || app.detailError.startsWith(t('Files: ')))) app.detailError = '';
    renderTaskDetail();
  }).catch(error => {
    if (!stillCurrent()) return;
    app.detailError = t('Files: {message}', { message: error.message });
    renderTaskDetail();
  });
  await Promise.allSettled([events, files]);
}

/**
 * A write operation's commandId is kept while the network state is uncertain; it is released only after a definite HTTP result.
 */
async function commandRequest(key, path, json, button, busyIcon=false) {
  const commandId = app.commands[key] || crypto.randomUUID();
  app.commands[key] = commandId;
  saveCommands();
  const original = button.innerHTML;
  const restore=busyIcon?pendingAction(button):null;
  button.disabled = true;
  if(!busyIcon)button.textContent = 'Submitting…';
  try {
    const result = await api(path, { method: 'POST', json: { ...json, commandId } });
    delete app.commands[key];
    saveCommands();
    setError('');
    return result;
  } catch (error) {
    if (!error.isNetworkError) {
      delete app.commands[key];
      saveCommands();
    }
    setError(error.isNetworkError ? t('{message}\nClick again; the system will reuse the same commandId to look up the original operation.', { message: error.message }) : error.message);
    return null;
  } finally {
    if(restore)restore();else{button.disabled=false;button.innerHTML=original;}
  }
}

async function startTask(task, nodeId, button) {
  if (!nodeId) return setError('Please select an online execution node.');
  const result = await commandRequest(`start:${task.id}`, `/api/tasks/${encodeURIComponent(task.id)}/start`, { nodeId }, button);
  if (result) await refreshState({ quiet: true });
}

async function stopRun(run, button) {
  const result = await commandRequest(`stop:${run.id}`, `/api/runs/${encodeURIComponent(run.id)}/stop`, {}, button, true);
  if (result) await refreshState({ quiet: true });
}

async function acceptTask(task, run, button) {
  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'Accepting…';
  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}/accept`, { method: 'POST', json: { runId: run.id } });
    setError('');
    await refreshState({ quiet: true });
  } catch (error) {
    setError(error.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function decideApproval(approval, decision, button, sibling) {
  sibling.disabled = true;
  const result = await commandRequest(`approval:${approval.id}:${decision}`, `/api/approvals/${encodeURIComponent(approval.id)}`, { decision }, button);
  sibling.disabled = false;
  if (result) await refreshState({ quiet: true });
}

async function openFile(path) {
  const task = getCurrentTask();
  const run = task ? getLatestRun(task.id) : null;
  if (!run) return;
  const version = ++app.fileReadVersion;
  const current = () => version === app.fileReadVersion && dom.fileDialog.open;
  dom.fileDialogTitle.textContent = path;
  dom.fileContent.textContent = 'Reading…';
  dom.fileDialog.showModal();
  try {
    const content = await fetchFile(`/api/runs/${encodeURIComponent(run.id)}/file?path=${encodeURIComponent(path)}`);
    if (current()) dom.fileContent.textContent = content;
  } catch (error) {
    if (current()) dom.fileContent.textContent = t('Read failed: {message}', { message: error.message });
  }
}

function showProjectForm(show) {
  if (show) app.view = 'workspace';
  dom.projectFormPanel.hidden = !show;
  if (show) {
    mobilePanel('chat'); projectsUI.refreshNodes();
    hydrateForm(dom.projectForm, app.drafts.project);
    dom.projectForm.elements.name.focus();
  }
  renderWorkspace();
}

function hydrateForm(form, draft) {
  for (const [name, value] of Object.entries(draft || {})) {
    if (form.elements[name]) form.elements[name].value = value;
  }
}

function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

/** Home announces changes over one stream; the ten-second re-read only covers the time without it. */
const live = createLiveUpdates({
  token: () => app.token,
  // Home sends "change" as soon as a stream opens, so what was missed meanwhile is read right away.
  onOpen: stopPolling,
  onEvent({ event, data }) {
    if (event === 'change') { nativeSessionUI.changed(); void refreshState({ quiet: true, background: true }); }
    // A reply on the Sessions page moved on: the page showing that session reads its changed turns.
    if (event === 'native-output') { let sessions;try{sessions=JSON.parse(data).sessions;}catch{return;}if(Array.isArray(sessions))nativeSessionUI.output(sessions); }
    // A role's new output steps: only the runs on screen fetch their new events (live card, full-screen view, run details);
    // nothing else is re-read or redrawn, so typing is not held up by a page redraw on every step.
    if (event === 'open') { let place;try{place=JSON.parse(data);}catch{return;}void openForAssistant(place).catch(error=>setError(error.message)); }
    if (event !== 'run-output') return;
    let runs=[];try{runs=JSON.parse(data).runs;}catch{return;}
    if(!Array.isArray(runs))return;
    for(const item of runs){
      if(typeof item?.runId!=='string'||!Number.isSafeInteger(item.seq))continue;
      if(!nativeSessionUI.active())room.liveOutput(item.runId,item.seq);
      if(dom.runDialog.open&&getDetailRun(getCurrentTask()?.id)?.id===item.runId)followRunDetails();
    }
  },
  onDown(failures) {
    startPolling();
    // One retry a second later usually brings it back; only a longer interruption is worth a word.
    if (failures > 1) setConnection('Live connection interrupted · 10 s polling');
  }
});
const hiddenTurn = createHiddenTurn(() => live.start());
// The installed app's window shows the attention badge while hidden, so it does not queue behind ordinary tabs.
const appWindow = matchMedia('(display-mode: standalone)').matches || Boolean(window.WorkbenchApp);
let hideTimer = null;

function connectUpdates() {
  live.stop();
  startPolling();
  followVisibility();
}

/** In view: live. Hidden: live only if this is the one hidden tab that may be, otherwise the slow re-read. */
function followVisibility() {
  clearTimeout(hideTimer);
  if (document.visibilityState !== 'hidden' || appWindow) { hiddenTurn.end(); live.start(); live.wake(); return; }
  hiddenTurn.wait();
  if (hiddenTurn.mine()) { live.start(); return; }
  // Two seconds to get the turn, or to be looked at again: switching tabs does not cost a reconnect each time.
  hideTimer = setTimeout(() => { if (!hiddenTurn.mine()) { live.stop(); startPolling(); } }, 2000);
}

function startPolling() {
  if (app.pollTimer) return;
  app.pollTimer = setInterval(() => refreshState({ quiet: true, background: true }), POLL_INTERVAL);
}

function stopPolling() {
  clearInterval(app.pollTimer);
  app.pollTimer = null;
}

/** A resumed PWA must verify its data immediately; this does not reload the page or discard drafts. */
function refreshAfterActivation() {
  live.wake();
  // The opening read comes after the saved copy is drawn (below), so it can ask Home only for what changed since.
  if (document.visibilityState === 'hidden' || !app.opened) return;
  void refreshState();
}


const SIDEBAR_KEY = 'agent-workbench.project-sidebar';
function setProjectSidebarMode(mode) {
  // A share link never shows the project list; the stylesheet's own "hidden" layout then fits every inspector state.
  const next = document.documentElement.dataset.share ? 'hidden' : ['expanded', 'collapsed', 'hidden'].includes(mode) ? mode : 'expanded';
  document.body.dataset.projectSidebar = next;
  sessionStorage.setItem(SIDEBAR_KEY, next);
  const toggle = document.querySelector('#toggle-project-sidebar');
  const brandMark = document.querySelector('#toggle-project-sidebar-collapse');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(next !== 'expanded'));
    toggle.textContent = next === 'hidden' ? 'Show projects' : 'Hide projects';
  }
  if (brandMark && phone.matches) {
    brandMark.removeAttribute('aria-pressed');
    brandMark.setAttribute('aria-label', t('Close'));
    brandMark.title = t('Close');
  } else if (brandMark) {
    const collapsed = next === 'collapsed';
    brandMark.setAttribute('aria-label', collapsed ? 'Expand project menu' : 'Collapse project menu');
    brandMark.title = collapsed ? 'Expand' : 'Collapse';
    brandMark.setAttribute('aria-pressed', String(collapsed));
  }
}
setProjectSidebarMode(sessionStorage.getItem(SIDEBAR_KEY) || 'expanded');
document.querySelector('#toggle-project-sidebar-collapse')?.addEventListener('click', () => {
  if (drawers.isMobile()) { mobilePanel('chat'); return; }
  const cur = document.body.dataset.projectSidebar || 'expanded';
  // Avatar only toggles expanded ↔ collapsed (not hidden).
  setProjectSidebarMode(cur === 'collapsed' ? 'expanded' : 'collapsed');
});
document.querySelector('#toggle-project-sidebar')?.addEventListener('click', () => {
  const cur = document.body.dataset.projectSidebar || 'expanded';
  setProjectSidebarMode(cur === 'hidden' ? 'expanded' : 'hidden');
});
/* The right panel (role settings in group chats, session details on the sessions page) hides and returns with one button beside the settings gear; the choice lives in this tab. */
const INSPECTOR_KEY = 'agent-workbench.inspector';
function setInspectorMode(mode) {
  const next = mode === 'hidden' ? 'hidden' : 'shown';
  document.body.dataset.inspector = next;
  try { sessionStorage.setItem(INSPECTOR_KEY, next); } catch { /* storage is optional */ }
  const toggle = document.querySelector('#toggle-inspector');
  if (toggle) { const label = t(next === 'hidden' ? 'Show right panel' : 'Hide right panel'); toggle.setAttribute('aria-pressed', String(next === 'hidden')); toggle.title = label; toggle.setAttribute('aria-label', label); }
}
setInspectorMode(sessionStorage.getItem(INSPECTOR_KEY) || 'shown');
dom.connectionNote?.addEventListener('click',()=>void syncDotClick());
document.querySelector('#toggle-inspector')?.addEventListener('click', () => {
  if (drawers.isMobile()) { document.querySelector('#mobile-roles')?.click(); return; }
  setInspectorMode(document.body.dataset.inspector === 'hidden' ? 'shown' : 'hidden');
});

document.querySelector('#show-project-form').addEventListener('click', () => nativeSessionUI.active()?nativeSessionUI.openNew():showProjectForm(true));
document.querySelector('#empty-create-project').addEventListener('click', () => showProjectForm(true));
document.querySelector('#close-project-form').addEventListener('click', () => showProjectForm(false));
document.querySelector('#cancel-project').addEventListener('click', () => showProjectForm(false));
document.querySelector('#close-device-edit').addEventListener('click', () => document.querySelector('#device-edit-dialog').close());
document.querySelector('#device-edit-dialog').addEventListener('close', () => document.querySelector('#device-edit-content').replaceChildren());
document.querySelector('#close-run').addEventListener('click', () => { dom.runDialog.close(); app.requestVersion++; });
dom.runDialog.addEventListener('keydown',event=>{if(event.key==='Escape'&&dom.runDialog.classList.contains('has-preview')){event.preventDefault();runPreview.close();}});
dom.runDialog.addEventListener('close',()=>{
  if(dom.runDialog.open)return;
  app.requestVersion++;
  runPreview.close();runOriginal.close();originalRunSnapshot=null;
  app.events=[];app.files=[];app.fullRun=null;app.fullTask=null;
  app.detailRunId=null;app.loadedRunId=null;app.pinnedDetailRunId=null;app.detailFetch=null;
  dom.taskDetail.replaceChildren();
  dom.runSession.replaceChildren();dom.runStatus.replaceChildren();
});
document.querySelector('#refresh-state').addEventListener('click', () => {if(nativeSessionUI.active()){nativeSessionUI.refresh();return;}void roleRefresh.refreshTerminals().catch(error=>setError(error.message));});
document.querySelector('#close-file-dialog').addEventListener('click', () => dom.fileDialog.close());
dom.fileDialog.addEventListener('close', () => { app.fileReadVersion++; });

dom.saveToken?.addEventListener('click', async () => {
  const candidate=dom.apiToken.value.trim(),feedback=document.querySelector('#api-token-error');
  dom.saveToken.disabled=true;feedback.hidden=true;
  try {
    const response=await fetch('/api/state',{headers:candidate?{Authorization:`Bearer ${candidate}`}:{}});
    if(!response.ok)throw new Error(response.status===401?'Incorrect Home access token; please enter it again.':t('Home verification failed (HTTP {status})', { status: response.status }));
    saveApiToken(candidate);
    app.token=candidate;app.authPromptShown=false;
    connectUpdates();await refreshState();document.querySelector('#api-token-dialog').close();void syncLanguage();
  } catch(error) {feedback.textContent=error.message;feedback.hidden=false;}
  finally {dom.saveToken.disabled=false;}
});
document.querySelector('#edit-api-token')?.addEventListener('click', () => {
  const feedback=document.querySelector('#api-token-error');if(feedback)feedback.hidden=true;
  dom.apiToken.value = app.token;
  document.querySelector('#api-token-dialog').showModal();
  dom.apiToken.focus();
});
for (const id of ['#close-api-token-dialog', '#cancel-api-token-dialog']) document.querySelector(id)?.addEventListener('click', () => document.querySelector('#api-token-dialog').close());
document.querySelector('#api-token-dialog')?.addEventListener('close', () => { dom.apiToken.value = app.token; });
window.addEventListener('storage', event => {
  if (event.storageArea !== localStorage || (event.key !== TOKEN_KEY && event.key !== null)) return;
  app.token=readApiToken();app.authPromptShown=false;
  dom.apiToken.value=app.token;
  connectUpdates();void refreshState();
});

document.querySelector('#show-remote-desktop')?.addEventListener('click', () => openDesktopDialog());
document.querySelector('#start-remote-desktop')?.addEventListener('click', () => void startDesktopChain());
document.querySelector('#remote-desktop-device')?.addEventListener('change',selectDesktop);
document.querySelector('#copy-desktop-address')?.addEventListener('click',async event=>{
  try {await copyText(event.currentTarget,document.querySelector('#windows-desktop-address').textContent);}
  catch {dom.desktopFeedback.textContent='Copy failed. Allow clipboard access, or select the text and copy it manually.';}
});
for (const id of ['#close-remote-desktop-dialog', '#dismiss-remote-desktop-dialog']) document.querySelector(id)?.addEventListener('click', () => dom.desktopDialog.close());
dom.desktopDialog.addEventListener('close', invalidateDesktopChain);
document.querySelector('#show-token-usage')?.addEventListener('click', () => openSettings('usage'));
document.querySelector('#show-scheduled-jobs')?.addEventListener('click', () => openSettings('timers'));
document.querySelector('#open-project-timers')?.addEventListener('click', () => { schedulesUI.select(getCurrentProject()?.id || ''); openSettings('timers'); });
document.querySelector('#close-settings-page')?.addEventListener('click', backFromSettings);
initProjectSettingsTabs(dom.settingsPage,()=>{
  renderTasks();
  void refreshState({quiet:true});
});
// Share tab: links for the sub-chat that was open when the settings opened (several sub-chats share one project's settings).
const projectShareScope=()=>({kind:'group',projectId:app.selectedProjectId||'',conversationId:app.selectedConversationId||app.selectedProjectId||''});
const projectShareTitle=()=>app.data.conversations?.find(c=>c.id===projectShareScope().conversationId)?.title||getCurrentProject()?.name||'';
const projectSharePanel=createSharePanel({api,t,scope:projectShareScope,title:projectShareTitle,hint:t('Read-only: guests can only watch. Open to messages: guests type a name when they open the link, then can send messages and @ roles.')});
document.querySelector('#project-share-panel')?.append(projectSharePanel.root);
function refreshProjectShare(){void projectSharePanel.load();}
document.querySelector('#project-tab-share')?.addEventListener('click',refreshProjectShare);
// User name: shown as the sender of the owner's messages (empty keeps "Me").
const ownerNameInput=document.querySelector('#owner-name-input');
function fillOwnerName(){if(ownerNameInput&&document.activeElement!==ownerNameInput)ownerNameInput.value=app.data?.settings?.ownerName||'';}
{
  const input=ownerNameInput,note=document.querySelector('#owner-name-feedback');
  input?.addEventListener('change',async()=>{
    note.hidden=false;note.textContent=t('Saving…');
    try{const saved=await api('/api/settings/owner-name',{method:'POST',json:{ownerName:input.value}});app.data.settings={...app.data.settings,ownerName:saved.ownerName};input.value=saved.ownerName;note.textContent=t('Saved');render();}
    catch(error){note.textContent=t(error.message);}
  });
}
dom.settingsPage?.querySelectorAll('[data-settings-tab]').forEach(button => {
  button.addEventListener('click', () => openSettings(button.dataset.settingsTab));
});

document.querySelectorAll('[data-prompt-edit]').forEach(button => button.addEventListener('click', () => openPromptEditor(button.dataset.promptEdit)));
/**
 * One editor for both organizer dialogs (background organizing and memory organizing): device → CLI → model → effort
 * choices narrowed as each is picked, then a save to the dialog's route.
 */
function organizerEditor({key,name,route,usable,fill=()=>{},values=form=>Object.fromEntries(new FormData(form)),saved=()=>{}}) {
  const dialog=document.querySelector(`#${name}-dialog`),form=document.querySelector(`#${name}-form`),feedback=document.querySelector(`#${name}-feedback`);
  if(!form)return;
  const choices=picked=>refreshOrganizerChoices(picked,form,usable);
  document.querySelector(`#edit-${name}`)?.addEventListener('click',()=>{
    const current=app.data.settings?.[key]||{};
    for(const field of ['nodeId','runtime','model','effort'])form.elements[field].value='';
    choices(current);fill(current,form);feedback.hidden=true;dialog.showModal();
  });
  for(const id of [`#close-${name}`,`#cancel-${name}`])document.querySelector(id)?.addEventListener('click',()=>dialog.close());
  for(const [field,keep] of [['nodeId',['nodeId']],['runtime',['nodeId','runtime']],['model',['nodeId','runtime','model']]])
    form.elements[field]?.addEventListener('change',()=>choices(Object.fromEntries(keep.map(item=>[item,form.elements[item].value]))));
  form.addEventListener('submit',async event=>{
    event.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;feedback.hidden=true;
    try {app.data.settings[key]=await api(route,{method:'POST',json:values(form)});saved();dialog.close();}
    catch(error) {feedback.textContent=error.message;feedback.hidden=false;}
    finally {button.disabled=false;}
  });
}
organizerEditor({key:'conversationOrganizer',name:'conversation-organizer',route:'/api/settings/conversation-organizer',usable:worker=>worker.capabilities?.managedResume===1,
  fill:(current,form)=>{form.elements.prompt.value=current.prompt||'';},saved:renderPlatformPrompts});
function renderMemoryOrganizer() {
  const settings=app.data.settings||{};
  const memory=settings.memoryOrganizer||{},memoryWorker=app.data.workers?.find(item=>item.id===memory.nodeId);
  document.querySelector('#memory-organizer-summary').textContent=memory.nodeId
    ? t('{v} · {runtime} · {model}{v2}\nDaily at {time}', { v: memoryWorker?.name||memory.nodeId, runtime: memory.runtime, model: memory.model, v2: memory.effort?` · ${memory.effort}`:'', time: memory.time||'03:00' })
    : t('Not configured; no memory is organized.');
}
organizerEditor({key:'memoryOrganizer',name:'memory-organizer',route:'/api/settings/memory-organizer',usable:worker=>worker.capabilities?.memoryOrganizer===1,
  // Only the first setup asks where to start; later saves keep how far organizing has got.
  fill:(current,form)=>{form.elements.time.value=current.time||'03:00';form.querySelector('[data-memory-start]').hidden=Boolean(current.nodeId);form.elements.startFrom.value='all';},
  values:form=>({...Object.fromEntries(new FormData(form)),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||''}),saved:()=>{renderMemoryOrganizer();memoryUI.refresh();}});
for (const id of ['#close-platform-prompts-dialog', '#cancel-platform-prompts-dialog']) document.querySelector(id)?.addEventListener('click', () => dom.promptsDialog.close());
dom.promptsDialog?.addEventListener('close', renderPlatformPrompts);
document.querySelector('#restore-platform-prompts')?.addEventListener('click', () => {
  const mode = dom.promptsDialog.dataset.editMode;
  if (mode === 'platform') dom.promptsForm.elements.platformPrompt.value = app.data.promptDefaults?.platformPrompt || '';
  if (mode === 'supervisor' || mode === 'supervisor-prompt') dom.promptsForm.elements.supervisorPrompt.value = app.data.promptDefaults?.supervisorPrompt || '';
  for(const field of ['platformPrompt','supervisorPrompt'])dom.promptsForm.elements[field].dispatchEvent(new Event('input'));
  dom.promptsFeedback.textContent = 'Prompts have been restored to their defaults; click "Save settings" to apply.';
  dom.promptsFeedback.hidden = false;
});
dom.promptsForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = dom.promptsForm.querySelector('[type="submit"]');
  const values = Object.fromEntries(new FormData(dom.promptsForm));
  button.disabled = true;
  dom.promptsFeedback.hidden = true;
  try {
    app.data.settings = await api('/api/settings/prompts', { method: 'POST', json: {...(dom.promptsDialog.dataset.editMode==='platform'?{platformPrompt:values.platformPrompt}:{supervisorPrompt:values.supervisorPrompt}),promptsRevision:Number(dom.promptsDialog.dataset.promptsRevision)} });
    dom.promptsUpdated.textContent = t('Last saved: {time}', { time: formatTime(app.data.settings.promptsUpdatedAt) });
    dom.promptsDialog.close();
  } catch (error) {
    dom.promptsFeedback.textContent = error.message;
    dom.promptsFeedback.hidden = false;
  } finally {
    button.disabled = false;
  }
});

dom.projectForm.addEventListener('input', () => {
  app.drafts.project = formValues(dom.projectForm);
  saveDrafts();
});

let pendingProjectRequest;
dom.projectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = dom.projectForm.querySelector('[type="submit"]');
  const values = formValues(dom.projectForm);
  pendingProjectRequest ||= crypto.randomUUID(); values.requestId=pendingProjectRequest;
  values.supervisor = setupUI.selection();
  values.syncDevices = values.syncDevices === 'on' && Boolean(String(values.localRoot || '').trim()) && !dom.projectForm.querySelector('.project-sync-devices')?.hidden;
  for (const key of ['root', 'repoUrl', 'nodeId', 'supervisorNodeId', 'supervisorRuntime', 'supervisorModel', 'supervisorEffort']) delete values[key];
  button.disabled = true;
  try {
    const project = await api('/api/projects', { method: 'POST', json: values });
    pendingProjectRequest=null;
    rememberSupervisorChoice(values.supervisor);
    let repositoryError='';
    if(values.repositoryMode!=='none'){
      try {
        // A linked repository uses the account its URL matches; only a new repository needs the account to create it under.
        const result=await api(`/api/projects/${project.id}/repositories`,{method:'POST',json:{key:'code',mode:values.repositoryMode,
          ...(values.repositoryMode==='create'?{accountId:values.hostingAccountId,remoteName:values.folderName}:{repoUrl:values.repositoryUrl}),nodeIds:[values.supervisor.nodeId]}});
        if(result.status==='blocked')repositoryError=result.results.filter(r=>r.error).map(r=>r.error).join(t('; '));
      }catch(e){repositoryError=e.message;}
    }
    app.drafts.project = {};
    saveDrafts();
    dom.projectForm.reset();
    selectProject(project.id);
    showProjectForm(false);
    await refreshState();
    if(repositoryError){openSettings('project');setError(t('Project created, but the repository is not finished: {repositoryError}', { repositoryError }));}
  } catch (error) {
    if(error.folderPreparationReleased)pendingProjectRequest=null;
    setError(error.message);
  } finally {
    button.disabled = false;
  }
});

// Not beforeunload: opening an iTerm link fires that too, and the page stays.
window.addEventListener('pagehide', () => { live.stop(); stopPolling(); hiddenTurn.end(); });
window.addEventListener('pageshow', event => { if (event.persisted) connectUpdates(); });

/* Language setting: i18n.js owns the choice (localStorage 'wb.language'); Home keeps a copy via GET/PUT /api/language. */
// Only in the Android app: where it looks for this workbench. Changing it opens the app's own dialog.
if (typeof window.WorkbenchApp?.changeAddress === 'function') {
  document.querySelector('#app-address-row').hidden = false; document.querySelector('#app-address').textContent = location.host;
  document.querySelector('#change-app-address').addEventListener('click', () => window.WorkbenchApp.changeAddress());
}
const languageSelect = document.querySelector('#language-select');
function showLanguageChoice() { if (languageSelect) languageSelect.value = getLanguage(); }
languageSelect?.addEventListener('change', () => setLanguage(languageSelect.value));
onLanguageChange(() => {
  showLanguageChoice();
  // Text built in JavaScript is regenerated from the current state; static text is handled by the DOM translator.
  // Each step is independent so one failing renderer cannot leave the rest of the page in the old language.
  for (const step of [
    render,
    () => { if (!dom.promptsDialog?.open) renderPlatformPrompts(); },
    () => tokenUI.refresh(),
    () => { if (app.view === 'settings' && app.settingsTab === 'usage') tokenUI.show(); }
  ]) {
    try { step(); } catch (error) { console.warn('Re-render after language change failed', error); }
  }
});
showLanguageChoice();
function syncLanguage() {
  return syncLanguageWithBackend({
    get: () => api('/api/language'),
    put: language => api('/api/language', { method: 'PUT', json: { language } })
  }).then(showLanguageChoice);
}

/**
 * 手机上沿用原来的按钮、列表和设置表单。只在跨过宽度分界时移位，保持未读标记、草稿和键盘操作。
 * 手机设置目录只负责跳转，打开具体栏目时才走原来的加载逻辑。
 */
function initPhoneNavigation() {
  if (document.documentElement.dataset.share) return;
  const sidebar = document.querySelector('#project-sidebar'), brand = sidebar.querySelector('.brand');
  const title = sidebar.querySelector('.sidebar-heading'), mark = brand.querySelector('.brand-mark-wrap');
  const modes = sidebar.querySelector('#navigation-mode'), assistant = sidebar.querySelector('#assistant-entry');
  const footer = sidebar.querySelector('.sidebar-footer'), tabs = sidebar.querySelector('#phone-tabs');
  const settings = sidebar.querySelector('#show-app-settings'), filters = title.querySelector('#phone-states');
  const lists = { groups: dom.projectList, sessions: sidebar.querySelector('#native-session-list') };
  const buttons = [...modes.querySelectorAll('[data-mode]')];
  const icons = {'is-running': UI_ICON.spinner, 'is-asking': UI_ICON.question, 'is-unread': UI_ICON.check};
  for (const tab of filters.querySelectorAll('button:not([data-mark=""])')) {
    const symbol = create('span', 'phone-symbol');
    symbol.setAttribute('aria-hidden', 'true');
    symbol.innerHTML = icons[tab.dataset.mark];
    tab.prepend(symbol);
  }

  function showIndex(open) {
    refreshMarks();
    sidebar.toggleAttribute('data-settings-index', open);
    settings.setAttribute('aria-pressed', String(open));
    for (const button of buttons) button.setAttribute('aria-pressed', String(!open && button.dataset.mode === document.body.dataset.navigationMode));
  }
  settings.addEventListener('click', () => {
    if (!phone.matches || document.body.dataset.mobilePanel !== 'projects') return openSettings('general');
    if (!footer.querySelector('.phone-category')) {
      // 用导航原有的栏目名，复用底栏原有的用量和定时入口。
      for (const tab of document.querySelectorAll('#global-settings-tabs [data-settings-tab]')) {
        const key = tab.dataset.settingsTab;
        if (key === 'usage' || key === 'timers') continue;
        const row = create('button', 'phone-category');
        row.type = 'button';
        row.dataset.section = key;
        row.innerHTML = settingsIcon(key);
        row.append(create('span', '', tab.textContent));
        row.addEventListener('click', () => openSettings(key));
        footer.append(row);
      }
    }
    showIndex(true);
  });
  // 两份列表各自保留所选项，使用同一个标题栏。
  function refreshMarks() {
    const list = lists[document.body.dataset.navigationMode];
    for (const tab of filters.children) tab.setAttribute('aria-pressed', String(tab.dataset.mark === (list.dataset.mark || '')));
  }
  function selectMark(mark) {
    const list = lists[document.body.dataset.navigationMode];
    if (list.classList.contains('is-reordering')) return;
    if (mark) list.dataset.mark = mark;
    else delete list.dataset.mark;
    refreshMarks();
    list.scrollTop = 0;
  }
  filters.addEventListener('click', event => {
    const tab = event.target.closest('button');
    if (tab) selectMark(tab.dataset.mark);
  });
  document.addEventListener('workbench:mobile-panel', () => {
    if (!phone.matches) return;
    // 助手和提醒可以直接切换会话，不一定经过底部按钮。再次展开时以当前列表为准。
    if (document.body.dataset.mobilePanel === 'projects') refreshMarks();
    else if (app.view !== 'settings' && sidebar.hasAttribute('data-settings-index')) showIndex(false);
  });
  modes.addEventListener('click', () => { if (phone.matches) showIndex(false); });
  modes.addEventListener('keydown', event => {
    if (phone.matches && ['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) showIndex(false);
  });
  function layout() {
    if (phone.matches) {
      title.prepend(mark);
      tabs.append(modes, assistant, settings);
      settings.setAttribute('aria-pressed', 'false');
      setProjectSidebarMode(document.body.dataset.projectSidebar);
    } else if (tabs.contains(modes)) {
      fromPhoneIndex = false;
      showIndex(false);
      settings.removeAttribute('aria-pressed');
      footer.append(settings);
      brand.prepend(mark);
      brand.append(assistant);
      title.prepend(modes);
      for (const list of Object.values(lists)) delete list.dataset.mark;
      refreshMarks();
      setProjectSidebarMode(document.body.dataset.projectSidebar);
    }
  }
  phone.addEventListener('change', layout);
  layout();
  // 没有上次位置的新窗口从列表进入，通知、分享和再次打开仍直达原来的内容。
  if (phone.matches && !app.selectedProjectId && !sessionStorage.getItem('agent-workbench.native-session')) mobilePanel('projects');
}

initPhoneNavigation();
window.addEventListener('focus', refreshAfterActivation);
window.addEventListener('online', refreshAfterActivation);
window.addEventListener('pageshow', refreshAfterActivation);
document.addEventListener('visibilitychange', refreshAfterActivation);
document.addEventListener('visibilitychange', followVisibility);
connectUpdates();
// Opening the page: the copy of the last view saved in this browser is drawn at once (for the chat this tab opens at, or
// the saved one when the tab has no place yet), then Home is asked for what changed since. A failed read keeps the copy
// on screen under the connection notice instead of an empty page.
bootRead('state').then(saved => {
  if (!saved?.state?.chatPage || !saved.projectId || app.lastStateAt || app.stateCache) return;
  const wantedProject = app.selectedProjectId, wantedChat = app.selectedConversationId || wantedProject;
  if (wantedProject && (saved.projectId !== wantedProject || (saved.conversationId || saved.projectId) !== wantedChat)) return;
  app.stateCache = saved; app.openedFromCopy = true;
  try { adoptState(); } catch { app.stateCache = null; app.openedFromCopy = false; }
}).finally(() => { app.opened = true; return refreshState().finally(() => void syncLanguage()); });
// The service worker found that access as the owner has ended, on a browser where it cannot reopen the page itself.
navigator.serviceWorker?.addEventListener('message', event => { if (event.data?.type === 'wb-reopen') location.reload(); });
startElapsedTicker();
