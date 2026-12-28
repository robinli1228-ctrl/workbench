import { t } from './i18n.js';
import { timeText } from './time-text.js';
import { setActionIcon, stateBlock } from './role-icons.js';
import { simplifiedCliOutput } from './output-language.js';
import { isAssistant, ordinaryProjects } from './assistant.js';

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

/** What is scheduled, when and with which prompt, to look at, pause and delete. Jobs are made and changed in words: by the assistant, or by a role in its chat. */
export function createScheduledJobsUI({ api, getData, getProject, getConversationId=()=>getProject()?.id, refreshState, create }) {
  const container = document.querySelector('#global-scheduled-jobs');
  if (!container) return { refresh() {}, show() {} };
  let selectedProjectId = '', detailProjectId = '', detail = null, busy = false, requestSerial = 0;
  const unfolded = new Set();
  const option = (value, label) => { const el = create('option', '', label); el.value = value; return el; };
  const field = (label, control, className = '') => { const el = create('label', className, label); el.append(control); return el; };
  const button = (label, action, className = 'secondary') => {
    const el = create('button', className, label); el.type = 'button';
    const icon={'Pause':'pause','Resume':'play','Delete':'trash'}[label];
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
  toolbar.append(field('Project', projectSelect));
  const summary = create('div', 'timer-overview'); summary.id = 'timer-overview';
  const feedback = create('p', 'form-feedback'); feedback.hidden = true;
  const list = create('div', 'timer-job-list'); list.id = 'timer-job-list';
  container.replaceChildren(toolbar, summary, feedback, list);

  function fillProjects() {
    // The assistant first: what it does by the clock is asked for most.
    const projects = [...(getData().projects || [])].sort((a, b) => isAssistant(b) - isAssistant(a));
    if (selectedProjectId && !projects.some(project => project.id === selectedProjectId)) selectedProjectId = '';
    projectSelect.replaceChildren(option('', 'All projects'));
    for (const project of projects) projectSelect.append(option(project.id, project.name));
    projectSelect.value = selectedProjectId;
  }

  async function act(control, operation) {
    if (busy) return;
    busy = true; control.disabled = true; feedback.hidden = true;
    try { await operation(); await refreshState({ quiet: true }); await loadDetails(); }
    catch (error) { feedback.textContent = error.message; feedback.hidden = false; }
    finally { busy = false; control.disabled = false; }
  }

  /** The prompt, two lines of it until clicked. */
  function prompt(job) {
    const text = create('button', 'timer-job-text'); text.type = 'button'; text.translate = false; text.append(create('span', '', simplifiedCliOutput(job.description)));
    text.setAttribute('aria-expanded', String(unfolded.has(job.id)));
    text.addEventListener('click', () => {
      if (window.getSelection()?.toString()) return;
      if (!unfolded.delete(job.id)) unfolded.add(job.id);
      text.setAttribute('aria-expanded', String(unfolded.has(job.id)));
    });
    return text;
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
    if (!jobs.length) { list.append(stateBlock('history', selectedProjectId ? 'This project has no scheduled jobs yet.' : 'No scheduled jobs yet. Tell the assistant what to look up and when.')); return; }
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
      card.append(head, schedule);
      if (job.description) card.append(prompt(job));
      card.append(condition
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
  return {
    refresh() {
      render();
      if (selectedProjectId && !busy && document.querySelector('#settings-page')?.dataset.settingsScope === 'timers') void loadDetails();
    },
    show: () => { render(); void loadDetails(); },
    select(projectId) { selectedProjectId = projectId; render(); void loadDetails(); }
  };
}
