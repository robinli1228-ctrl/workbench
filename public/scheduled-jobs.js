import { t } from './i18n.js';
import { timeText } from './time-text.js';
import { setActionIcon, closeIcon, stateBlock } from './role-icons.js';
import { simplifiedCliOutput } from './output-language.js';
import { ordinaryProjects } from './assistant.js';

/** Converts a stored UTC value to the browser-local wall clock needed by datetime-local; the ISO string cannot be sliced directly. */
export function localDateTimeValue(value) {
  const date = new Date(value), pad = number => String(number).padStart(2, '0');
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The global snapshot stores only the state at trigger time; the list must combine current Task/call facts to show the latest status. */
export function recentTimerOccurrences(occurrences, data, jobId) {
  return occurrences.filter(item => item.jobId === jobId).map(item => {
    if (item.status === 'cancelled') return item;
    const tasks = (item.taskIds || []).map(id => (data.tasks || []).find(task => task.id === id)).filter(Boolean);
    const calls = (data.requests || []).filter(call => call.sourceMessageId === item.messageId);
    if (tasks.length && tasks.every(task => task.status === 'ready' && !task.currentRunId)
      && calls.every(call => ['queued', 'waiting_delivery'].includes(call.status))) return { ...item, status: 'queued' };
    if (tasks.some(task => ['ready', 'in_progress', 'awaiting_acceptance'].includes(task.status))
      || calls.some(call => !['succeeded', 'failed', 'cancelled'].includes(call.status))) return { ...item, status: 'running' };
    if (tasks.some(task => task.status === 'blocked') || calls.some(call => call.status === 'failed')) return { ...item, status: 'failed' };
    if (tasks.length && tasks.every(task => ['completed', 'done', 'succeeded', 'cancelled'].includes(task.status))) {
      if (tasks.every(task => task.status === 'cancelled')) return { ...item, status: 'cancelled' };
      return { ...item, status: calls.every(call => call.status === 'succeeded') ? 'succeeded' : 'unverified' };
    }
    return item;
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 5);
}

/** A single shared edit form is provided for project scheduled jobs; the authoritative schedule and trigger facts remain in Home. */
export function createScheduledJobsUI({ api, getData, getProject, getConversationId=()=>getProject()?.id, refreshState, create }) {
  const container = document.querySelector('#global-scheduled-jobs');
  const dialog = document.querySelector('#scheduled-job-dialog');
  if (!container || !dialog) return { refresh() {}, show() {} };
  let selectedProjectId = '', detailProjectId = '', detail = null, editing = null, busy = false, requestSerial = 0;
  const option = (value, label) => { const el = create('option', '', label); el.value = value; return el; };
  const field = (label, control, className = '') => { const el = create('label', className, label); el.append(control); return el; };
  const input = (name, type = 'text') => { const el = create('input'); el.name = name; el.type = type; return el; };
  const button = (label, action, className = 'secondary') => {
    const el = create('button', className, label); el.type = 'button';
    const icon={'Add scheduled job':'plus','Edit':'edit','Pause':'pause','Resume':'play','Delete':'trash'}[label];
    if(icon)setActionIcon(el,icon,label);
    el.addEventListener('click', () => void action(el)); return el;
  };
  const format = value => timeText(value) || '—';
  const status = value => ({ queued: 'Queued', running: 'Running', succeeded: 'Passed', unverified: 'To verify', failed: 'Failed', cancelled: 'Cancelled', dispatching: 'Dispatching' }[value] || value || 'Unknown');
  // A condition timer's last check, in the words the role also gets: exit code, timeout, or why it was not checked.
  const checkText = check => {
    if (!check) return t('not checked yet');
    if (check.state) return t({ offline: 'device offline', unsupported: 'Worker too old for condition timers', unreachable: 'no reply from the device' }[check.state] || 'Unknown');
    if (check.error) return t('cannot run: {message}', { message: check.message || check.error });
    if (check.timedOut) return t('did not finish in time');
    return t('exit code {code}', { code: check.exitCode ?? '?' });
  };
  const projectName = id => getData().projects?.find(project => project.id === id)?.name || id;
  // 日程来自任务配置；暂停后的旧下次时间不能用来推算执行间隔。
  const scheduleText = (schedule = {}) => {
    if (schedule.type === 'interval') {
      const minutes = Number(schedule.intervalMinutes);
      if (!Number.isFinite(minutes) || minutes <= 0) return t('Unknown');
      if (minutes % 1440 === 0) return minutes === 1440 ? t('Every day') : t('Every {count} days', { count: minutes / 1440 });
      if (minutes % 60 === 0) return minutes === 60 ? t('Every hour') : t('Every {count} hours', { count: minutes / 60 });
      return t('Every {count} minutes', { count: minutes });
    }
    if (schedule.type === 'once') return t('Once at {time}', { time: format(schedule.onceAt) });
    if (schedule.type === 'when') {
      const command = String(schedule.command || '').length > 120 ? `${String(schedule.command).slice(0, 117)}…` : String(schedule.command || '');
      return t({ success: 'When {command} succeeds', failure: 'When {command} fails', change: 'When the output of {command} changes' }[schedule.until] || 'When {command} succeeds', { command });
    }
    const time = `${schedule.time || '—'}${schedule.timezone ? ` (${schedule.timezone})` : ''}`;
    if (schedule.type === 'daily') return t('Every day at {time}', { time });
    if (schedule.type === 'weekly') {
      const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][schedule.weekday];
      return t('Every {day} at {time}', { day: t(day || 'Unknown'), time });
    }
    return t('Unknown');
  };

  const toolbar = create('div', 'timer-toolbar');
  const projectSelect = create('select'); projectSelect.id = 'timer-project-filter'; projectSelect.setAttribute('aria-label', 'Filter by project');
  const add = button('Add scheduled job', () => edit(), 'icon-button'); add.id = 'timer-add';
  toolbar.append(field('Project', projectSelect), add);
  const summary = create('div', 'timer-overview'); summary.id = 'timer-overview';
  const feedback = create('p', 'form-feedback'); feedback.hidden = true;
  const list = create('div', 'timer-job-list'); list.id = 'timer-job-list';
  container.replaceChildren(toolbar, summary, feedback, list);

  const heading = create('div', 'dialog-heading');
  const dialogTitle = create('h3', '', 'Add scheduled job');
  heading.append(dialogTitle, closeIcon(button('', () => dialog.close(), 'icon-button'), t('Close')));
  const form = create('form', 'form-grid timer-edit-form');
  const formProject = create('select'); formProject.name = 'projectId';
  const jobType = create('select'); jobType.name = 'jobType'; jobType.append(option('dispatch', 'Scheduled dispatch'), option('monitor', 'Progress check'));
  const name = input('name'), description = create('textarea'), roleId = create('select'), type = create('select');
  description.name = 'description'; description.rows = 3;
  type.name = 'type'; type.append(option('once', 'Once'), option('interval', 'At intervals'), option('daily', 'Daily'), option('weekly', 'Weekly'));
  const onceAt = input('onceAt', 'datetime-local'), intervalMinutes = input('intervalMinutes', 'number');
  intervalMinutes.min = '5'; intervalMinutes.step = '1'; intervalMinutes.value = '60';
  const time = input('time', 'time'), timezone = input('timezone'); time.value = '09:00'; timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const weekday = create('select'); weekday.name = 'weekday';
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].forEach((label, index) => weekday.append(option(String(index), label)));
  const enabled = input('enabled', 'checkbox'); enabled.checked = true;
  const projectField = field('Project', formProject), roleField = field('Role', roleId);
  const onceField = field('Run at', onceAt), intervalField = field('Interval (minutes)', intervalMinutes);
  const timeField = field('Local time', time), zoneField = field('IANA time zone', timezone), weekdayField = field('Day of week', weekday);
  const formActions = create('div', 'form-actions full-width');
  const save = create('button', 'primary', 'Save'); save.type = 'submit';
  formActions.append(button('Cancel', () => dialog.close()), save);
  const dialogFeedback = create('p', 'form-feedback full-width'); dialogFeedback.hidden = true;
  form.append(projectField, field('Job type', jobType), field('Name', name), roleField,
    field('Description', description, 'full-width'), field('Schedule', type), field('Enabled', enabled),
    onceField, intervalField, timeField, weekdayField, zoneField, dialogFeedback, formActions);
  dialog.replaceChildren(heading, form);

  function fillProjects() {
    const projects = getData().projects || [];
    const formProjectId = formProject.value;
    if (selectedProjectId && !projects.some(project => project.id === selectedProjectId)) selectedProjectId = '';
    projectSelect.replaceChildren(option('', 'All projects'));
    formProject.replaceChildren(option('', 'Select project'));
    for (const project of projects) {
      projectSelect.append(option(project.id, project.name));
      formProject.append(option(project.id, project.name));
    }
    projectSelect.value = selectedProjectId;
    formProject.value = projects.some(project => project.id === formProjectId) ? formProjectId : '';
  }

  function fillRoles(selected = '') {
    const project = getData().projects?.find(item => item.id === formProject.value);
    const roles = (getData().roles || []).filter(role => role.projectId === project?.id && !role.archivedAt && role.enabled && role.configured !== false);
    roleId.replaceChildren(option('', 'Select role'));
    for (const role of roles) roleId.append(option(role.id, role.systemSupervisor ? 'Manager' : role.name));
    if (project?.supervisorRoleId && !roles.some(role => role.id === project.supervisorRoleId)) roleId.append(option(project.supervisorRoleId, project.assistant ? 'Assistant' : 'Manager'));
    roleId.value = selected || (jobType.value === 'monitor' ? project?.supervisorRoleId || '' : '');
  }

  function showFields() {
    // A progress check watches a project's team; the assistant has none.
    const teamless = getData().projects?.find(item => item.id === formProject.value)?.assistant === true;
    for (const item of jobType.options) item.disabled = teamless && item.value === 'monitor';
    if (teamless) jobType.value = 'dispatch';
    const monitor = jobType.value === 'monitor';
    if (monitor) type.value = 'interval';
    for (const item of type.options) item.disabled = monitor && item.value !== 'interval';
    intervalMinutes.min = monitor ? '10' : '5';
    if (monitor && Number(intervalMinutes.value) < 10) intervalMinutes.value = '10';
    roleField.hidden = monitor;
    if (monitor) fillRoles(getData().projects?.find(item => item.id === formProject.value)?.supervisorRoleId || '');
    onceField.hidden = type.value !== 'once'; intervalField.hidden = type.value !== 'interval';
    timeField.hidden = !['daily', 'weekly'].includes(type.value); zoneField.hidden = timeField.hidden;
    weekdayField.hidden = type.value !== 'weekly';
  }

  function edit(job = null) {
    editing = job;
    form.reset();
    dialogFeedback.hidden = true;
    dialogTitle.textContent = job ? t('Edit · {name}', { name: job.name }) : 'Add scheduled job';
    formProject.value = job?.projectId || selectedProjectId || getProject()?.id || '';
    formProject.disabled = Boolean(job);
    jobType.value = job?.jobType || 'dispatch';
    name.value = job?.name || '';
    description.value = job?.description || '';
    type.value = job?.schedule?.type || 'interval';
    onceAt.value = localDateTimeValue(job?.schedule?.onceAt);
    intervalMinutes.value = String(job?.schedule?.intervalMinutes || 60);
    time.value = job?.schedule?.time || '09:00'; timezone.value = job?.schedule?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    weekday.value = String(job?.schedule?.weekday ?? 1); enabled.checked = job?.enabled ?? true;
    fillRoles(job?.roleId || ''); showFields(); dialog.showModal(); name.focus();
  }

  async function act(control, operation) {
    if (busy) return;
    busy = true; control.disabled = true; feedback.hidden = true; dialogFeedback.hidden = true;
    try { await operation(); await refreshState({ quiet: true }); await loadDetails(); }
    catch (error) {
      const target = dialog.open ? dialogFeedback : feedback;
      target.textContent = error.message; target.hidden = false;
    } finally { busy = false; control.disabled = false; }
  }

  function render() {
    fillProjects();
    const data = getData();
    const allJobs = data.scheduledJobs || [];
    const jobs = allJobs.filter(job => !selectedProjectId || job.projectId === selectedProjectId&&(job.conversationId||job.projectId)===(selectedProjectId===getProject()?.id?getConversationId()||selectedProjectId:selectedProjectId));
    const occurrences = selectedProjectId && detailProjectId === selectedProjectId && detail?.occurrences
      ? detail.occurrences : data.scheduledOccurrences || [];
    const count = allJobs.length, enabledCount = allJobs.filter(job => job.enabled).length;
    const projectCount = ordinaryProjects(data.projects).length, monitorCount = allJobs.filter(job => job.jobType === 'monitor').length;
    summary.replaceChildren(create('div', 'timer-overview-number', t(count===1?'{count} job':'{count} jobs', { count })),
      create('span', '', t('{enabled} enabled · {checks} · {projects}', { enabled: enabledCount, checks: t(monitorCount===1?'{count} progress check':'{count} progress checks', { count: monitorCount }), projects: t(projectCount===1?'{count} project':'{count} projects', { count: projectCount }) })));
    list.replaceChildren();
    if (!jobs.length) { list.append(stateBlock('history', selectedProjectId ? 'This project has no scheduled jobs yet.' : 'No scheduled jobs yet.')); return; }
    for (const job of jobs) {
      const card = create('article', 'timer-job-card');
      const head = create('div', 'timer-job-head');
      const title = create('div', 'timer-job-title', simplifiedCliOutput(job.name)); title.translate = false;
      const tools = create('div', 'timer-job-tools');
      tools.append(create('span', job.enabled ? 'settings-chip ok' : 'settings-chip off', job.enabled ? 'Enabled' : 'Paused'));
      head.append(title, tools);
      const schedule = create('div', 'timer-job-summary');
      const project = create('span', 'timer-job-project', projectName(job.projectId)); project.translate = false;
      schedule.append(create('span', 'timer-job-schedule', scheduleText(job.schedule || {})), project,
        create('span', '', job.jobType === 'monitor' ? 'Progress check' : job.schedule?.type === 'when' ? 'Condition' : 'Scheduled dispatch'));
      const condition = job.schedule?.type === 'when';
      card.append(head, schedule, condition
        ? create('p', 'timer-job-meta', t('Checks every {count} min · expires {time}', { count: job.schedule.everyMinutes, time: format(job.schedule.expiresAt) }))
        : create('p', 'timer-job-meta', t('Next {next} · Last {last}', { next: format(job.nextRunAt), last: format(job.lastCheckAt || job.lastRunAt) })));
      if (job.autoPausedAt && !job.enabled) card.append(create('p', 'timer-job-meta', t('Paused automatically after 3 failures in a row')));
      if (condition) card.append(create('p', 'timer-job-meta', t('Last check {time}: {result}', { time: format(job.lastCheck?.at), result: checkText(job.lastCheck) })));
      else if (job.jobType === 'monitor') card.append(create('p', 'timer-job-meta', t('Last check: {v}', { v: job.lastCheckResult === 'deferred' ? t('new anomaly; manager will be notified when idle') : job.lastCheckResult === 'alerted' ? t('new anomaly found') : job.lastCheckAt ? t('no new anomalies') : t('not checked yet') })));
      else {
        const latest = recentTimerOccurrences(occurrences, data, job.id)[0];
        if (latest) card.append(create('p', 'timer-job-meta', t('Latest result: {result}', { result: t(status(latest.status)) })));
      }
      const controls = create('div', 'timer-actions');
      // A condition timer is set by a role and cannot be changed, only paused or deleted.
      if (!condition) controls.append(button('Edit', () => edit(job)));
      controls.append(
        button(job.enabled ? 'Pause' : 'Resume', control => act(control, () => api(`/api/projects/${encodeURIComponent(job.projectId)}/scheduled-jobs/${encodeURIComponent(job.id)}/toggle`, { method: 'POST', json: { conversationId:job.conversationId||job.projectId,enabled: !job.enabled, revision: job.revision } }))),
        button('Delete', control => {
          if (!window.confirm(t('Delete scheduled job "{name}"? Existing run records are kept.', { name: job.name }))) return;
          return act(control, () => api(`/api/projects/${encodeURIComponent(job.projectId)}/scheduled-jobs/${encodeURIComponent(job.id)}/delete`, { method: 'POST', json: { conversationId:job.conversationId||job.projectId,revision: job.revision } }));
        }, 'secondary danger-text'));
      tools.append(controls);
      list.append(card);
    }
  }

  async function loadDetails() {
    const projectId = selectedProjectId,conversationId=projectId===getProject()?.id?getConversationId()||projectId:projectId;
    if (!projectId) { detailProjectId = ''; detail = null; render(); return; }
    const serial = ++requestSerial;
    try {
      const result = await api(`/api/projects/${encodeURIComponent(projectId)}/scheduled-jobs?conversationId=${encodeURIComponent(conversationId)}`);
      if (serial !== requestSerial || selectedProjectId !== projectId||(projectId===getProject()?.id?getConversationId()||projectId:projectId)!==conversationId) return;
      detailProjectId = projectId; detail = result; render();
    } catch (error) { if (serial === requestSerial) { feedback.textContent = error.message; feedback.hidden = false; } }
  }

  projectSelect.addEventListener('change', () => {
    selectedProjectId = projectSelect.value; detail = null; detailProjectId = ''; render(); void loadDetails();
  });
  formProject.addEventListener('change', () => { fillRoles(); showFields(); });
  jobType.addEventListener('change', showFields);
  type.addEventListener('change', showFields);
  form.addEventListener('submit', event => {
    event.preventDefault();
    void act(save, async () => {
      const projectId = formProject.value;
      if (!projectId) throw new Error('Please select a project');
      const project = getData().projects.find(item => item.id === projectId);
      const payload = { conversationId:editing?(editing.conversationId||editing.projectId):(projectId===getProject()?.id?getConversationId()||projectId:projectId),id: editing?.id, revision: editing?.revision, name: name.value, description: description.value,
        roleId: jobType.value === 'monitor' ? project.supervisorRoleId : roleId.value, jobType: jobType.value,
        type: type.value, enabled: enabled.checked };
      if (type.value === 'once') {
        const date = new Date(onceAt.value);
        if (!onceAt.value || Number.isNaN(date.getTime())) throw new Error('Please select a valid one-time run time');
        payload.onceAt = date.toISOString();
      }
      if (type.value === 'interval') payload.intervalMinutes = Number(intervalMinutes.value);
      if (['daily', 'weekly'].includes(type.value)) Object.assign(payload, { time: time.value, timezone: timezone.value });
      if (type.value === 'weekly') payload.weekday = Number(weekday.value);
      await api(`/api/projects/${encodeURIComponent(projectId)}/scheduled-jobs`, { method: 'POST', json: payload });
      selectedProjectId = projectId;
      detail = null; detailProjectId = '';
      dialog.close();
    });
  });
  return {
    refresh() {
      render();
      if (selectedProjectId && !busy && document.querySelector('#settings-page')?.dataset.settingsScope === 'timers') void loadDetails();
    },
    show: () => { render(); void loadDetails(); },
    select(projectId) { selectedProjectId = projectId; render(); void loadDetails(); }
  };
}
