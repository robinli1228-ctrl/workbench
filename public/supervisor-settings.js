import { t } from './i18n.js';
import { workerDisplayName } from './role-icons.js';
import {createRoleSwitchUI} from './role-switch.js';
import {createRoleHistoryTabs} from './role-history.js';
import { renderPermissionScope, permissionScopeValue } from './permission-scope.js';
import {renderModelUsageNotice} from './model-usage.js';
import {chatRoleModel,saveChatRoleModel,roleConfigured} from './group-conversations.js';
/** 主管详情使用原有配置接口，页面调整不改变项目接待角色和会话绑定。 */
export function supervisorSettings({ api, getData, getProject, getConversationId = () => null, refreshState, create, openTask }) {
  const form = document.querySelector('#supervisor-form');
  const host=form.parentElement,settings=create('div','supervisor-configuration');settings.id='supervisor-settings-body';
  for(const child of [...host.children])if(!child.classList.contains('dialog-heading'))settings.append(child);
  host.append(settings);
  const history=createRoleHistoryTabs({host,settings,getData,getRole:()=>getData().supervisorRoles?.find(r=>r.id===getProject()?.supervisorRoleId),api,refreshState,create,formatTime:value=>new Date(value).toLocaleString(),openTask});
  const cliSwitch=createRoleSwitchUI({api,refreshState});
  const chatModelNote=create('p','workspace-note full-width','The model and effort apply to this chat only; the other settings to every chat in this project.');form.prepend(chatModelNote);
  const feedback = document.querySelector('#supervisor-feedback');
  // The manager's own settings are the project's; its model and effort, on the device and Agent it has, belong to the chat
  // the dialog was opened in (`chat`), while `config` keeps the project's own for the device shown.
  let projectId, revision = 0, busy = false, chat = null, config = null;
  const selectOptions = (select, values, selected, blank) => {
    select.replaceChildren();
    for (const value of [{ id: '', name: blank }, ...values]) {
      const option = create('option', '', value.name || value.id); option.value = value.id;
      select.append(option);
    }
    select.value = selected || '';
  };
  function models(selected = '') {
    const runtime = getData().workers.find(w => w.id === form.elements.nodeId.value)?.runtimes?.find(r => r.type === form.elements.runtime.value);
    const values=[...(runtime?.models||[])];
    if(selected&&!values.some(m=>m.id===selected))values.push({id:selected,name:t('{value} (saved; unavailable)',{value:selected})});
    selectOptions(form.elements.model, values, selected, 'Select an available model');
    efforts();
  }
  /** Only offer the selected model's advertised levels; keep unavailable saved values visible until explicitly changed. */
  function efforts(selected = '', preserveSaved = false) {
    const runtime = getData().workers.find(w => w.id === form.elements.nodeId.value)?.runtimes?.find(r => r.type === form.elements.runtime.value);
    const model = runtime?.models?.find(m => m.id === form.elements.model.value);
    renderModelUsageNotice(form.querySelector('[data-model-usage-note]'),form.elements.runtime.value,model||{id:form.elements.model.value});
    const values = [...new Set(model ? (model.efforts || runtime.efforts || []) : [])].map(id => ({ id }));
    if (selected && !values.some(v => v.id === selected)) {
      if (preserveSaved) values.push({ id: selected, name: t('{value} (saved; unavailable)', { value: selected }) });
      else selected = '';
    }
    selectOptions(form.elements.effort, values, selected, 'Use CLI default');
  }
  function nodeChanged() {
    const data = getData(), nodeId = form.elements.nodeId.value;
    const saved = (data.supervisors || []).find(c => c.projectId === projectId && c.nodeId === nodeId);
    const defaults = data.settings || {};
    const runtime = saved ? saved.runtime : defaults.defaultSupervisorRuntime;
    const model = saved ? saved.model : (runtime === defaults.defaultSupervisorRuntime ? defaults.defaultSupervisorModel : '');
    revision = saved?.revision || 0;
    config = { model: model || '', effort: saved ? saved.effort || '' : defaults.defaultSupervisorEffort || '' };
    const worker = data.workers.find(w => w.id === nodeId);
    selectOptions(form.elements.runtime, (worker?.runtimes || []).filter(r => r.supported && r.available).map(r => ({ id: r.type, name: r.label || r.type })), runtime, 'Select CLI');
    models(model);
    form.elements.enabled.checked = saved?.enabled ?? true;
    efforts(saved ? (saved.effort || '') : (defaults.defaultSupervisorEffort || ''), Boolean(saved));
    // Back on the device and Agent the dialog opened with: the chat's model again, not the project's.
    if (chat && nodeId === chat.nodeId && form.elements.runtime.value === chat.runtime) { models(chat.model); efforts(chat.effort, true); }
  }
  function prepare() {
    if (busy) return;
    const p = getProject(), data = getData(); projectId = p?.id;
    if (!p) return;
    const role=data.supervisorRoles?.find(r=>r.id===p.supervisorRoleId);
    form.elements.name.value=role?.name||t('Manager@@roleCard');
    document.querySelector('#supervisor-dialog-title').textContent=t('Role settings · {name}',{name:form.elements.name.value});
    form.elements.responsibility.value=role?.responsibility||'';
    document.querySelector('#project-supervisor-prompt-preview').value = data.settings?.supervisorPrompt ?? data.promptDefaults?.supervisorPrompt ?? '';
    // Device options read the same way as in the role dialog.
    const system = w => ({ darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[w.platform] || w.platform || t('Unknown system'));
    selectOptions(form.elements.nodeId, data.workers.map(w => ({ id: w.id, name: `${workerDisplayName(w)} · ${system(w)} · ${w.online ? t('Online') : t('Offline')}` })), p.supervisorNodeId, 'Select device…');
    form.elements.nodeId.disabled = false;
    form.elements.enabled.disabled = !!p.supervisorRoleId;
    chat = null;
    nodeChanged();
    const conversationId = getConversationId() || p.id, override = roleConfigured(role) && chatRoleModel(data.conversationRoleModels, role, conversationId);
    if (override && form.elements.nodeId.value === role.nodeId && form.elements.runtime.value === role.runtime) { models(override.model); efforts(override.effort || '', true); }
    chat = roleConfigured(role) && form.elements.nodeId.value === role.nodeId && form.elements.runtime.value === role.runtime ? { conversationId, roleId: role.id, nodeId: form.elements.nodeId.value, runtime: form.elements.runtime.value, model: form.elements.model.value, effort: form.elements.effort.value, enabled: form.elements.enabled.checked } : null;
    chatModelNote.hidden = !chat;
    feedback.hidden = true;
    history.refresh();
  }
  // Supervisors use the same per-role scope contract as every other role.
  function permission() {
    const data=getData(),role=data.supervisorRoles?.find(r=>r.id===getProject()?.supervisorRoleId);
    renderPermissionScope(form.elements.permissionScope, form.querySelector('[data-permission-note]'), {
      worker: data.workers.find(w => w.id === form.elements.nodeId.value), runtime: form.elements.runtime.value, saved: role?.permissionScope, isNew: !role || role.configured === false });
  }
  function open() {
    if(busy||!getProject())return;
    prepare();delete form.elements.permissionScope.dataset.touched;permission();history.reset();host.showModal();form.elements.nodeId.focus();
    const data=getData(),role=data.supervisorRoles?.find(r=>r.id===getProject()?.supervisorRoleId);
    if(role){const pending=cliSwitch.resume({projectId,role,host:form,operation:data.roleSwitches?.find(op=>op.roleId===role.id&&!['committed','cancelled'].includes(op.status))});if(pending){busy=true;void pending.catch(error=>{feedback.textContent=error.message;feedback.hidden=false;}).finally(()=>{busy=false;});}}
  }
  for(const id of ['#close-supervisor-dialog','#cancel-supervisor'])document.querySelector(id).addEventListener('click',()=>{if(!busy)host.close();else void cliSwitch.cancel();});
  host.addEventListener('cancel',event=>{if(busy){event.preventDefault();void cliSwitch.cancel();}});
  form.elements.nodeId.addEventListener('change', nodeChanged);
  form.elements.runtime.addEventListener('change', () => { models(); permission(); });
  form.elements.nodeId.addEventListener('change', permission);
  form.elements.permissionScope.addEventListener('change', () => { form.elements.permissionScope.dataset.touched = '1'; permission(); });
  form.elements.model.addEventListener('change', () => efforts(form.elements.effort.value));
  form.addEventListener('input', () => { feedback.hidden = true; });
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (busy || !projectId) return;
    const id = projectId, fields = Object.fromEntries(new FormData(form));
    fields.nodeId = form.elements.nodeId.value;
    busy = true; form.querySelector('button[type=submit]').disabled = true;
    try {
      const role=getData().supervisorRoles?.find(r=>r.id===getProject()?.supervisorRoleId);
      if(role?.runtime&&fields.runtime!==role.runtime){
        const result=await cliSwitch.begin({projectId:id,role,draft:{...fields,enabled:form.elements.enabled.checked,revision},expectedSupervisorRevision:revision,host:form});
        if(result.status==='committed'){await refreshState({quiet:true});busy=false;if(getProject()?.id===id)prepare();}
        return;
      }
      const scope = permissionScopeValue(form.elements.permissionScope), opened = chat;
      const sameBinding = opened && fields.nodeId === opened.nodeId && fields.runtime === opened.runtime;
      const chatChange = sameBinding && (fields.model !== opened.model || (fields.effort || '') !== opened.effort);
      // The chat's model first, so the chat's waiting work does not start on the old one.
      if (chatChange) {
        await saveChatRoleModel(api, { projectId: id, conversationId: opened.conversationId, roleId: opened.roleId, nodeId: opened.nodeId, runtime: opened.runtime, model: fields.model, effort: fields.effort || null });
        chat = { ...opened, model: fields.model, effort: fields.effort || '' };
      }
      const own = !sameBinding || (scope && scope !== role?.permissionScope) || form.elements.enabled.checked !== opened.enabled;
      if (own) {
        // Same device and Agent: the project's own model stays (unless it is no longer offered); the choice goes to the chat.
        const offered = getData().workers.find(w => w.id === fields.nodeId)?.runtimes?.find(r => r.type === fields.runtime)?.models?.some(m => m.id === config?.model);
        const own = sameBinding && offered ? config : { model: fields.model, effort: fields.effort };
        await api(`/api/projects/${encodeURIComponent(id)}/supervisors/${encodeURIComponent(fields.nodeId)}`, {
          method: 'PUT', json: { runtime: fields.runtime, model: own.model, effort: own.effort, enabled: form.elements.enabled.checked, revision, ...(scope ? { permissionScope: scope } : {}) }
        });
      }
      await refreshState({ quiet: true }); busy = false;
      if (getProject()?.id !== id) return;
      prepare(); feedback.textContent = t(own ? 'Local manager settings saved; they apply to later sessions.' : 'Saved'); feedback.hidden = false;
    } catch (error) { feedback.textContent = error.message; feedback.hidden = false; }
    finally { busy = false; form.querySelector('button[type=submit]').disabled = false; }
  });
  return { open, refresh:()=>{if(host.open){document.querySelector('#project-supervisor-prompt-preview').value=getData().settings?.supervisorPrompt??getData().promptDefaults?.supervisorPrompt??'';history.refresh();}} };
}
