import { randomUUID } from 'node:crypto';
import { progressFindings } from './timer-monitor.mjs';
import {conversationIdOf,resolveConversationId,assertConversationRecord,conversationView,conversationRole} from './group-conversations.mjs';
import { tr } from './i18n.mjs';
import { terminal } from './store.mjs';
import { quotaFailure, quotaResetAt } from './cli-availability.mjs';
import { ASSISTANT_PROJECT_ID } from './assistant-matters.mjs';
import { CONDITION_LIMITS, CONDITION_UNTIL, conditionOutcome, fullDeviceRole } from './timer-check.mjs';

const SYSTEM_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const TASK_ACTIVE = new Set(['ready', 'in_progress', 'awaiting_acceptance']);
const CALL_TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const TYPES = new Set(['once', 'interval', 'daily', 'weekly', 'when']);
/** Occurrence kinds a condition timer leaves when it wakes its role. */
const CONDITION_KINDS = new Set(['condition', 'condition_expired', 'condition_error']);
/** A check not answered in this long (Home restarted, reply lost) is started again. */
const CHECK_STALE_MS = CONDITION_LIMITS.timeoutMs + 60000;
const commandKey = command => String(command || '').replace(/\s+/g, ' ').trim();
const iso = date => date.toISOString();

function validZone(timeZone) {
  try { new Intl.DateTimeFormat('en', { timeZone }).format(); return true; }
  catch { return false; }
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}

/** Returns real instants for a local wall-clock minute. No result means a DST gap. */
function wallClockInstants(year, month, day, hour, minute, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const sample = new Date(wall + hours * 3600000);
    const p = zonedParts(sample, timeZone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - sample.getTime());
  }
  return [...offsets].map(offset => new Date(wall - offset)).filter(candidate => {
    const p = zonedParts(candidate, timeZone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  }).sort((a, b) => a - b);
}

function nextWallClock(after, schedule) {
  const local = zonedParts(after, schedule.timezone);
  const [hour, minute] = schedule.time.split(':').map(Number);
  const start = new Date(Date.UTC(local.year, local.month - 1, local.day));
  for (let offset = 0; offset < 3700; offset += 1) {
    const day = new Date(start.getTime() + offset * 86400000);
    if (schedule.type === 'weekly' && day.getUTCDay() !== schedule.weekday) continue;
    const candidates = wallClockInstants(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute, schedule.timezone);
    const next = candidates.find(candidate => candidate > after);
    if (next) return next;
  }
  throw new Error(tr('scheduledJobs.unableCalculateNextRunTime'));
}

function nextRun(schedule, after) {
  if (schedule.type === 'when') return new Date(after.getTime() + schedule.everyMinutes * 60000);
  if (schedule.type === 'once') return new Date(schedule.onceAt) > after ? new Date(schedule.onceAt) : null;
  if (schedule.type === 'interval') {
    const anchor = new Date(schedule.anchorAt).getTime(), step = schedule.intervalMinutes * 60000;
    return new Date(anchor + (Math.floor((after.getTime() - anchor) / step) + 1) * step);
  }
  return nextWallClock(after, schedule);
}

function normalizeSchedule(input, now, previous, jobType = 'dispatch', target = null) {
  const raw = input.schedule ? { ...input.schedule } : { ...input };
  const type = raw.type;
  if (!TYPES.has(type)) throw new Error(tr('scheduledJobs.scheduleTypeMustBeOnce'));
  if (jobType === 'monitor' && type !== 'interval') throw new Error(tr('scheduledJobs.progressInspectionCanOnlyUse'));
  if (type === 'when') {
    // The check runs on the device and in the folder of the run that set it; only a role's wb timer call supplies them.
    if (!target?.nodeId || typeof target.cwd !== 'string' || !target.cwd) throw new Error(tr('scheduledJobs.conditionRolesOnly'));
    const command = typeof raw.command === 'string' ? raw.command.trim() : '';
    if (!command || command.length > CONDITION_LIMITS.commandChars || command.includes('\0')) throw new Error(tr('scheduledJobs.conditionCommandInvalid', { max: CONDITION_LIMITS.commandChars }));
    const until = raw.until === undefined ? 'success' : raw.until;
    if (!CONDITION_UNTIL.includes(until)) throw new Error(tr('scheduledJobs.conditionUntilInvalid'));
    const minutes = (value, { min, max, default: fallback }, key) => {
      const number = value === undefined ? fallback : Number(value);
      if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(tr(key, { min, max }));
      return number;
    };
    const everyMinutes = minutes(raw.everyMinutes, CONDITION_LIMITS.everyMinutes, 'scheduledJobs.conditionEveryInvalid');
    const expiresInMinutes = minutes(raw.expiresInMinutes, CONDITION_LIMITS.expiresInMinutes, 'scheduledJobs.conditionExpiresInvalid');
    return { type, command, until, everyMinutes, expiresAt: iso(new Date(now.getTime() + expiresInMinutes * 60000)), nodeId: target.nodeId, cwd: target.cwd };
  }
  if (type === 'once') {
    const match = typeof raw.onceAt === 'string' && raw.onceAt.match(/^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/);
    const calendar = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    const validCalendar = calendar && calendar.getUTCFullYear() === Number(match[1]) && calendar.getUTCMonth() + 1 === Number(match[2]) && calendar.getUTCDate() === Number(match[3]);
    if (!match || !validCalendar || Number.isNaN(Date.parse(raw.onceAt))) throw new Error(tr('scheduledJobs.oneTimeScheduleMustBe'));
    return { type, onceAt: iso(new Date(raw.onceAt)) };
  }
  if (type === 'interval') {
    const intervalMinutes = Number(raw.intervalMinutes);
    const minimum = jobType === 'monitor' ? 10 : 5;
    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < minimum || intervalMinutes > 525600) throw new Error(tr('scheduledJobs.intervalMustBeAtLeast', { minimum }));
    const same = previous?.type === type && previous.intervalMinutes === intervalMinutes;
    return { type, intervalMinutes, anchorAt: same ? previous.anchorAt : iso(now) };
  }
  const time = typeof raw.time === 'string' ? raw.time : '';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(tr('scheduledJobs.localTimeMustBeHh'));
  const timezone = typeof raw.timezone === 'string' && raw.timezone.trim() ? raw.timezone.trim() : SYSTEM_TIME_ZONE;
  if (!validZone(timezone)) throw new Error(tr('scheduledJobs.invalidIanaTimeZone'));
  if (type === 'daily') return { type, time, timezone };
  const weekday = Number(raw.weekday);
  if (!Number.isSafeInteger(weekday) || weekday < 0 || weekday > 6) throw new Error(tr('scheduledJobs.weekdayMustBe06'));
  return { type, weekday, time, timezone };
}

/** One line on a condition check for the role: the exit code, a timeout, why it could not run, or why it was not checked. */
function checkSummary(check) {
  if (!check) return tr('scheduledJobs.conditionNotChecked');
  if (check.state) return tr(`scheduledJobs.conditionState.${check.state}`);
  if (check.error) return tr('scheduledJobs.conditionCannotRun', { message: check.error === 'output_too_large' ? tr('scheduledJobs.conditionTooMuchOutput') : check.message || check.error });
  if (check.timedOut) return tr('scheduledJobs.conditionTimedOut', { seconds: CONDITION_LIMITS.timeoutMs / 1000 });
  if (check.exitCode === 126 || check.exitCode === 127) return tr('scheduledJobs.conditionNotFound', { code: check.exitCode });
  return tr('scheduledJobs.conditionExit', { code: check.exitCode ?? '?' });
}

/** Lightweight project-level scheduling; database records determine idempotency, catch-up, and behavior after a restart. */
export class ScheduledJobs {
  constructor(db, rooms, { clock = () => new Date(), query = null, online = () => false, change = () => {} } = {}) {
    this.db = db;
    this.rooms = rooms;
    this.clock = clock;
    // Condition checks run on a device: query(target, 'timer_check', input, timeout) asks it, online(nodeId) says whether to try.
    this.query = query; this.online = online; this.change = change;
  }

  list(projectId,conversationId) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    this.#project(projectId);
    const jobs = this.db.list('scheduledJobs').filter(job => job.projectId === projectId&&conversationIdOf(job)===conversationId).map(job => ({ ...job, jobType: job.jobType || 'dispatch' }));
    const occurrences = this.db.list('scheduledOccurrences').filter(item => item.projectId === projectId&&conversationIdOf(item)===conversationId)
      .map(item => this.#withStatus(item)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { jobs, occurrences };
  }

  /** `conditionTarget` ({nodeId, cwd}) comes only from a role's run (wb timer), never from the request body; `guest` marks a timer a share-link guest had a hand in. */
  save(projectId, input, { conditionTarget = null, guest = false } = {}) {
    const conversationId=resolveConversationId(this.db,projectId,input?.conversationId);
    this.#project(projectId);
    if (!input || typeof input !== 'object') throw new Error(tr('scheduledJobs.scheduleConfigurationRequired'));
    const old = input.id ? this.db.get('scheduledJobs', input.id) : null;
    if(old)assertConversationRecord({projectId,conversationId},old);
    if (input.id && old?.projectId !== projectId) throw new Error(tr('scheduledJobs.scheduledJobDoesNotBelong'));
    if (old && input.revision !== old.revision) throw new Error(tr('scheduledJobs.scheduledJobConfigurationHasChanged'));
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const description = typeof input.description === 'string' ? input.description.trim() : '';
    if (!name || name.length > 80) throw new Error(tr('scheduledJobs.nameMustBe180'));
    if (!description || description.length > 12000) throw new Error(tr('scheduledJobs.descriptionMustBe112000'));
    const jobType = input.jobType || old?.jobType || 'dispatch';
    // A condition timer is set once and fires once; changing one means deleting it and setting a new one.
    if (old?.schedule?.type === 'when' || old && (input.schedule?.type ?? input.type) === 'when') throw new Error(tr('scheduledJobs.conditionNoUpdate'));
    if (!['dispatch', 'monitor'].includes(jobType)) throw new Error(tr('scheduledJobs.invalidScheduledJobType'));
    const role = this.#role(projectId, input.roleId);
    if (jobType === 'monitor' && role.id !== this.#project(projectId).supervisorRoleId) throw new Error(tr('scheduledJobs.progressInspectionCanOnlyBe'));
    const now = this.#now();
    const schedule = normalizeSchedule(input, now, old?.schedule, jobType, conditionTarget);
    if (schedule.type === 'when') this.#conditionGuards(projectId, conversationId, role.id, schedule, now);
    const scheduleChanged = !old || JSON.stringify(schedule) !== JSON.stringify(old.schedule);
    // A condition timer is always created running: a paused one would only hold a slot until someone noticed it.
    const enabled = schedule.type === 'when' ? true : input.enabled === undefined ? old?.enabled ?? true : input.enabled;
    if (typeof enabled !== 'boolean') throw new Error(tr('scheduledJobs.enabledMustBeBoolean'));
    // Turning a paused timer back on (here or with Resume) clears an automatic pause and starts its failure count afresh.
    const enabling = enabled && old && !old.enabled;
    const job = {
      id: old?.id || randomUUID(), projectId, conversationId, name, description, roleId: role.id, jobType, schedule, enabled,
      revision: (old?.revision || 0) + 1, manualSequence: old?.manualSequence || 0,
      activeFindingKeys: old?.activeFindingKeys || [], lastCheckAt: old?.lastCheckAt || null, lastCheckResult: old?.lastCheckResult || null,
      createdAt: old?.createdAt || iso(now), updatedAt: iso(now),
      autoPausedAt: enabling ? null : old?.autoPausedAt || null, resumedAt: enabling ? iso(now) : old?.resumedAt || null,
      ...(old?.autoContinue ? { autoContinue: old.autoContinue } : {}), ...(guest || old?.guest ? { guest: true } : {}),
      nextRunAt: scheduleChanged ? (schedule.type === 'when' ? iso(now) : nextRun(schedule, now)?.toISOString() || null) : old.nextRunAt,
      ...(schedule.type === 'when' ? { lastCheck: null, baselineHash: null, checking: null } : {})
    };
    this.db.put('scheduledJobs', job);
    if (!enabled) this.#cancelPending(job.id);
    return job;
  }

  /**
   * A chat turn that stopped because its CLI's quota ran out carries on by itself after the reset: a one-time job, listed
   * with the others (deleting it drops the continuation), asks the same role in the same chat to finish the work. Only when
   * the device's quota (or the CLI's own message) says when; one per role and chat. Calls, discussions and background
   * supervisor turns are left to whoever started them.
   */
  continueAfterQuota(run, { previous = null, failedAt = NaN } = {}) {
    try {
      if (run?.status !== 'failed' || terminal.has(previous?.status) || !run.roleId || run.discussionDeliveryId || run.switchOperationId || !quotaFailure(run.error)) return null;
      const task = this.db.get('tasks', run.taskId || '');
      if (task?.origin !== 'chat' || task.backgroundFollowup || task.proactiveFollowup || !this.#userWork(task)) return null;
      if (this.db.get('roomMessages', task.sourceMessageId || '')?.visibility === 'internal') return null;
      const conversationId = conversationIdOf(run), role = this.db.get('roles', run.roleId);
      if (!role || role.archivedAt || !role.enabled) return null;
      if (this.db.list('scheduledJobs').some(job => job.autoContinue && (job.autoContinue.runId === run.id || job.roleId === run.roleId && conversationIdOf(job) === conversationId))) return null;
      // A continuation that went out in the last ten minutes and stopped at the quota again waits for a person: no loop.
      const recent = this.#now().getTime() - 600000;
      if (this.db.list('scheduledOccurrences').some(item => item.autoContinue && item.roleId === run.roleId && conversationIdOf(item) === conversationId && Date.parse(item.createdAt) > recent)) return null;
      // The stated reset is read as of the failure on the device, so an event that reached Home late is not put off a day.
      const now = this.#now().getTime(), at = Number.isFinite(failedAt) && failedAt <= now ? failedAt : now;
      const reset = quotaResetAt(this.db.get('workers', run.nodeId), run.roleSnapshot?.runtime || role.runtime, run.error, at);
      if (!reset) return null;
      // A reset already past by the time Home heard of the failure: carry on shortly.
      const job = this.save(run.projectId, { conversationId, roleId: run.roleId, name: tr('scheduledJobs.quotaContinueName'), description: tr('scheduledJobs.quotaContinueText'),
        schedule: { type: 'once', onceAt: new Date(Math.max(reset + 120000, now + 60000)).toISOString() } });
      return this.db.put('scheduledJobs', { ...job, autoContinue: { runId: run.id } });
    } catch (error) {
      console.error(tr('scheduledJobs.quotaContinueFailed'), error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /** A chat message's own work: its call ID, if any, is `task:<id>`, also after resuming from a wait; a role's wb call is not. */
  #userWork(task) {
    if (!task.requestId || task.requestId === `task:${task.id}`) return true;
    let request = this.db.get('coordinationRequests', task.requestId);
    for (let i = 0; request?.continuationOf && i < 50; i++) request = this.db.get('coordinationRequests', request.continuationOf);
    return Boolean(request?.id?.startsWith('task:'));
  }

  /** enabled=false pauses and enabled=true resumes; resuming does not generate multiple backlogged runs from the offline period. */
  pause(projectId, id, enabled, revision) {
    const job = this.#job(projectId, id);
    if (revision !== undefined && revision !== job.revision) throw new Error(tr('scheduledJobs.scheduledJobConfigurationHasChanged2'));
    if (typeof enabled !== 'boolean') throw new Error(tr('scheduledJobs.enabledMustBeBoolean2'));
    const now = iso(this.#now());
    // Resuming clears an automatic pause and starts its failure count afresh; a condition timer checks again right away.
    const resumed = enabled && !job.enabled ? { autoPausedAt: null, resumedAt: now, ...(job.schedule?.type === 'when' ? { nextRunAt: now, checking: null } : {}) } : {};
    const updated = this.db.put('scheduledJobs', { ...job, enabled, ...resumed, revision: job.revision + 1, updatedAt: now });
    if (!enabled) this.#cancelPending(id);
    return updated;
  }

  remove(projectId, id, revision) {
    const job = this.#job(projectId, id);
    if (revision !== undefined && revision !== job.revision) throw new Error(tr('scheduledJobs.scheduledJobConfigurationHasChanged3'));
    this.#cancelPending(id);
    this.db.remove('scheduledJobs', id);
    return { id: job.id, deleted: true };
  }

  runNow(projectId, id) {
    const job = this.#job(projectId, id);
    if (job.jobType === 'monitor' && !job.enabled) throw new Error(tr('scheduledJobs.monitorPaused'));
    if (job.jobType !== 'monitor' && this.#hasActive(job.id)) throw new Error(tr('scheduledJobs.previousScheduledRunItsCollaboration'));
    return this.db.transaction(() => {
      const current = this.#job(projectId, id);
      const manualNumber = (current.manualSequence || 0) + 1;
      const updated = this.db.put('scheduledJobs', { ...current, manualSequence: manualNumber, updatedAt: iso(this.#now()) });
      if (current.jobType === 'monitor') return this.#checkMonitor(updated, `manual-${manualNumber}`, this.#now(), false, { manualNumber });
      return this.#dispatch(current, `manual-${manualNumber}`, { manualNumber });
    });
  }

  tick() {
    const now = this.#now(); let changed = false;
    for (const snapshot of this.db.list('scheduledJobs')) {
      if (snapshot.schedule?.type === 'when') {
        // One broken record must not hold back the other timers.
        try { if (this.#conditionTick(snapshot, now)) changed = true; }
        catch (error) { console.error(tr('scheduledJobs.conditionCheckFailed'), error instanceof Error ? error.message : String(error)); }
        continue;
      }
      if (!snapshot.enabled || !snapshot.nextRunAt || new Date(snapshot.nextRunAt) > now || (snapshot.jobType !== 'monitor' && this.#hasActive(snapshot.id))) continue;
      const role = this.db.get('roles', snapshot.roleId);
      if (!role || role.projectId !== snapshot.projectId || role.archivedAt || !role.enabled || role.configured === false) continue;
      try {
        const result = this.db.transaction(() => {
          const job = this.db.get('scheduledJobs', snapshot.id);
          if (!job?.enabled || !job.nextRunAt || new Date(job.nextRunAt) > now || (job.jobType !== 'monitor' && this.#hasActive(job.id))) return null;
          const dueAt = job.nextRunAt;
          const occurrenceId = `${job.id}:${dueAt}`;
          if (this.db.get('scheduledOccurrences', occurrenceId)) return null;
          if (job.jobType === 'monitor') return this.#checkMonitor(job, dueAt, now, true, { id: occurrenceId, dueAt });
          if (job.schedule.type !== 'once' && this.#failedInARow(job)) return this.#autoPause(job, now);
          const next = nextRun(job.schedule, now);
          this.db.put('scheduledJobs', { ...job, nextRunAt: next?.toISOString() || null, lastRunAt: iso(now), updatedAt: iso(now) });
          const dispatched = this.#dispatch(job, dueAt, { id: occurrenceId, dueAt });
          // A one-time reminder that has fired is done: it leaves the list (its occurrence and message stay in the history).
          if (job.schedule.type === 'once' && !next) this.db.remove('scheduledJobs', job.id);
          return dispatched;
        });
        if (result) changed = true;
      } catch (error) {
        this.db.transaction(() => {
          const job = this.db.get('scheduledJobs', snapshot.id);
          if (!job?.nextRunAt) return;
          const dueAt = job.nextRunAt, occurrenceId = `${job.id}:${dueAt}`;
          if (this.db.get('scheduledOccurrences', occurrenceId)) return;
          let next = null, message = error instanceof Error ? error.message : String(error);
          try { next = nextRun(job.schedule, now); }
          catch (scheduleError) { message = tr('scheduledJobs.subsequentScheduleInvalid', { message, p2: scheduleError instanceof Error ? scheduleError.message : String(scheduleError) }); }
          const role = conversationRole(this.db, conversationIdOf(job), this.db.get('roles', job.roleId));
          this.db.put('scheduledJobs', { ...job, nextRunAt: next?.toISOString() || null, lastRunAt: iso(now), updatedAt: iso(now) });
          this.db.put('scheduledOccurrences', {
            id: occurrenceId, projectId: job.projectId, conversationId:conversationIdOf(job), jobId: job.id, jobRevision: job.revision, jobName: job.name,
            dueAt, kind: job.jobType === 'monitor' ? 'monitor' : 'scheduled', roleId: job.roleId, roleSnapshot: role || null,
            messageId: `timer-${job.id}-${Date.parse(dueAt)}`, status: 'failed', error: message.slice(0, 2000), createdAt: iso(now)
          });
          changed = true;
        });
      }
    }
    return changed;
  }

  /** Health inspection only saves a checkpoint; new anomalies are merged into a single Supervisor dispatch. */
  #checkMonitor(job, key, now, advance, extra = {}) {
    const findings = progressFindings(conversationView(this.db,job), job.projectId, now);
    const previous = new Set(job.activeFindingKeys || []);
    const fresh = findings.filter(item => !previous.has(item.key));
    const deferred = fresh.length && this.#hasActive(job.id);
    const updated = this.db.put('scheduledJobs', {
      ...job, activeFindingKeys: findings.filter(item => !deferred || previous.has(item.key)).map(item => item.key), lastCheckAt: iso(now),
      lastCheckResult: deferred ? 'deferred' : fresh.length ? 'alerted' : 'healthy', lastRunAt: iso(now), updatedAt: iso(now),
      nextRunAt: advance ? nextRun(job.schedule, now)?.toISOString() || null : job.nextRunAt
    });
    if (!fresh.length || deferred) return updated;
    const text = tr('scheduledJobs.inspectionFoundNewAnomaliesVerify', { description: job.description, p2: fresh.map(item => `- ${item.text}`).join('\n') }).slice(0, 12000);
    const followupMessageIds=[...new Set(fresh.flatMap(finding=>{
      if(finding.key.startsWith('run:')){const run=this.db.get('runs',finding.key.split(':')[1]);return run?.sourceMessageId?[run.sourceMessageId,`result-${run.id}`]:[];}
      const plan=this.db.listProject('executionPlans',job.projectId).find(p=>finding.key===`plan:${p.id}:${p.status}`);
      const request=this.db.get('coordinationRequests',plan?.parentRequestId||'');return request?.sourceMessageId?[request.sourceMessageId]:[];
    }))];
    return this.#dispatch(updated, key, { ...extra, kind: 'monitor', text,followupMessageIds });
  }

  #dispatch(job, key, extra) {
    const now = this.#now();
    const role = conversationRole(this.db, conversationIdOf(job), this.#role(job.projectId, job.roleId));
    const { text, ...occurrenceExtra } = extra;
    const id = extra.id || `${job.id}:${key}`;
    const numericKey = key.startsWith('manual-') ? key.replace('manual-', 'm') : String(Date.parse(key));
    const messageId = `timer-${job.id}-${numericKey}`;
    const occurrence = this.db.put('scheduledOccurrences', {
      id, projectId: job.projectId, conversationId:conversationIdOf(job), jobId: job.id, jobRevision: job.revision, jobName: job.name,
      dueAt: extra.dueAt || iso(now), kind: extra.kind || (extra.manualNumber ? 'manual' : 'scheduled'), ...occurrenceExtra,
      ...(job.autoContinue ? { autoContinue: job.autoContinue } : {}), ...(job.guest ? { guest: true } : {}),
      roleId: role.id, roleSnapshot: role, messageId, status: 'dispatching', createdAt: iso(now)
    });
    const message = this.rooms.post(job.projectId, {
      clientMessageId: messageId, conversationId:conversationIdOf(job), // Reminders say who set them; supervisor patrols keep their own wording. The message limit still applies after labelling.
      // A repeating reminder names its id and how to stop it, so the role can close it without looking it up. The assistant's
      // tasks are the user's: they stay until the user says otherwise.
      text: (job.jobType === 'monitor' || job.schedule?.type === 'when' ? text || job.description : tr(job.schedule.type === 'once' ? 'scheduledJobs.reminderText' : job.projectId === ASSISTANT_PROJECT_ID ? 'scheduledJobs.assistantText' : 'scheduledJobs.reminderTextRepeating', { name: job.name, id: job.id, text: text || job.description })).slice(0, 12000), targetRoleId: role.id, scheduledJobId: job.id
    });
    if(extra.followupMessageIds?.length)for(const taskId of message.taskIds||[]){const task=this.db.get('tasks',taskId);this.db.put('tasks',{...task,followupMessageIds:extra.followupMessageIds});}
    return this.db.put('scheduledOccurrences', { ...occurrence, taskIds: message.taskIds || [], status: 'queued' });
  }

  /** Limits that keep condition timers from turning into a loop: per chat, per hour, and re-arming without a person in between. */
  #conditionGuards(projectId, conversationId, roleId, schedule, now) {
    const own = item => item.projectId === projectId && conversationIdOf(item) === conversationId;
    if (this.db.list('scheduledJobs').filter(job => own(job) && job.schedule?.type === 'when').length >= CONDITION_LIMITS.perChat)
      throw new Error(tr('scheduledJobs.conditionTooMany', { count: CONDITION_LIMITS.perChat }));
    const fired = this.db.listProject('scheduledOccurrences', projectId).filter(item => own(item) && CONDITION_KINDS.has(item.kind));
    if (fired.filter(item => now.getTime() - Date.parse(item.createdAt) < 3600000).length >= CONDITION_LIMITS.firesPerHour)
      throw new Error(tr('scheduledJobs.conditionHourly', { count: CONDITION_LIMITS.firesPerHour }));
    const since = this.db.latestHumanMessageAt(projectId, conversationId) || '';
    const sinceWritten = fired.filter(item => item.roleId === roleId && String(item.createdAt) > since);
    if (sinceWritten.filter(item => item.command === commandKey(schedule.command)).length >= CONDITION_LIMITS.rearms)
      throw new Error(tr('scheduledJobs.conditionRearm', { count: CONDITION_LIMITS.rearms }));
    // Rewording the command does not start a new count: any condition counts toward a per-role total.
    if (sinceWritten.length >= CONDITION_LIMITS.roleWakes) throw new Error(tr('scheduledJobs.conditionRoleWakes', { count: CONDITION_LIMITS.roleWakes }));
  }

  /** One pass for a condition timer: fire on expiry, wait while its device is away, otherwise start a check on the device. */
  #conditionTick(job, now) {
    const expired = now >= new Date(job.schedule.expiresAt);
    // A timer someone paused just ends at its expiry; it wakes nobody.
    if (!job.enabled) { if (!expired) return false; this.db.remove('scheduledJobs', job.id); return true; }
    if (!job.nextRunAt) return false;
    if (!expired && new Date(job.nextRunAt) > now) return false;
    if (job.checking && now.getTime() - Date.parse(job.checking.at) < CHECK_STALE_MS) return false;
    if (expired) return this.db.transaction(() => this.#fireCondition(job, now, 'condition_expired', job.lastCheck));
    const role = this.db.get('roles', job.roleId);
    if (!role || role.projectId !== job.projectId || role.archivedAt || !role.enabled || role.configured === false) return false;
    // The role's rights may have been narrowed since it set the timer: then the check must not run with the device's.
    if (!fullDeviceRole(role)) return this.db.transaction(() => this.#fireCondition(job, now, 'condition_error', { at: iso(now), state: 'restricted' }));
    const { nodeId, cwd, command } = job.schedule, at = iso(now), next = nextRun(job.schedule, now).toISOString();
    const reachable = Boolean(this.query) && this.online(nodeId), capable = this.db.get('workers', nodeId)?.capabilities?.timerConditions === 1;
    if (!reachable || !capable) {
      this.db.put('scheduledJobs', { ...job, nextRunAt: next, checking: null, lastCheck: { at, state: reachable ? 'unsupported' : 'offline' } });
      return true;
    }
    const checking = { id: randomUUID(), at };
    this.db.put('scheduledJobs', { ...job, checking });
    void this.#runCheck(job.id, checking.id, { nodeId, projectId: job.projectId, cwd, command });
    return true;
  }

  async #runCheck(jobId, checkingId, { nodeId, projectId, cwd, command }) {
    let result = null, lost = null;
    try { result = await this.query({ nodeId, projectId }, 'timer_check', { command, cwd, timeoutMs: CONDITION_LIMITS.timeoutMs }, CONDITION_LIMITS.timeoutMs + 15000); }
    catch (error) { lost = String(error instanceof Error ? error.message : error).slice(0, 300); }
    let changed = false;
    try {
      changed = this.db.transaction(() => {
        const job = this.db.get('scheduledJobs', jobId);
        if (!job || job.checking?.id !== checkingId) return false;
        const now = this.#now(), at = iso(now), next = nextRun(job.schedule, now).toISOString();
        if (!job.enabled) { this.db.put('scheduledJobs', { ...job, checking: null }); return true; }
        // No reply (link dropped, Home busy) says nothing about the condition: try again next time.
        if (lost || !result || typeof result !== 'object') {
          this.db.put('scheduledJobs', { ...job, checking: null, nextRunAt: next, lastCheck: { at, state: 'unreachable', message: lost || '' } });
          return true;
        }
        const lastCheck = { at, exitCode: Number.isSafeInteger(result.exitCode) ? result.exitCode : null, timedOut: Boolean(result.timedOut),
          output: String(result.output || '').slice(-1000), ...(result.error ? { error: String(result.error).slice(0, 40), message: String(result.message || '').slice(0, 300) } : {}) };
        const outcome = conditionOutcome(job.schedule.until, result, job.baselineHash);
        if (outcome !== 'wait') return this.#fireCondition({ ...job, checking: null, lastCheck }, now, outcome === 'fire' ? 'condition' : 'condition_error', lastCheck);
        const baselineHash = job.baselineHash || (job.schedule.until === 'change' && !result.timedOut && result.exitCode === 0 && typeof result.outputHash === 'string' ? result.outputHash : null);
        this.db.put('scheduledJobs', { ...job, checking: null, nextRunAt: next, lastCheck, baselineHash });
        return true;
      });
    } catch (error) { console.error(tr('scheduledJobs.conditionCheckFailed'), error instanceof Error ? error.message : String(error)); }
    if (changed) this.change();
  }

  /** Wakes the role once with what happened, then the timer is gone (its occurrence and message stay in the history). */
  #fireCondition(job, now, kind, lastCheck) {
    const at = iso(now), id = `${job.id}:${at}`, command = commandKey(job.schedule.command);
    // The command is shown inline: backticks and line breaks would break the message's formatting.
    const shown = job.schedule.command.replace(/`/g, "'").replace(/\s+/g, ' ');
    const condition = tr('scheduledJobs.conditionPhrase', { command: shown, until: tr(`scheduledJobs.conditionUntil.${job.schedule.until}`) });
    const output = lastCheck?.output ? tr('scheduledJobs.conditionOutput', { output: lastCheck.output.replace(/\s+$/, '').replace(/`{3,}/g, "'''") }) : '';
    const text = tr({ condition: 'scheduledJobs.conditionMetText', condition_expired: 'scheduledJobs.conditionExpiredText', condition_error: 'scheduledJobs.conditionErrorText' }[kind],
      { name: job.name, condition, result: checkSummary(lastCheck), output, text: job.description }).slice(0, 12000);
    try { this.#dispatch(job, at, { id, dueAt: at, kind, command, text }); }
    catch (error) {
      this.db.put('scheduledOccurrences', { id, projectId: job.projectId, conversationId: conversationIdOf(job), jobId: job.id, jobRevision: job.revision, jobName: job.name,
        dueAt: at, kind, command, roleId: job.roleId, roleSnapshot: conversationRole(this.db, conversationIdOf(job), this.db.get('roles', job.roleId)) || null, messageId: `timer-${job.id}-${Date.parse(at)}`,
        status: 'failed', error: String(error instanceof Error ? error.message : error).slice(0, 2000), createdAt: at });
    }
    this.db.remove('scheduledJobs', job.id);
    return true;
  }

  /** The last three runs of a repeating timer (since it was last resumed) all failed. */
  #failedInARow(job) {
    const recent = this.db.listProject('scheduledOccurrences', job.projectId)
      .filter(item => item.jobId === job.id && (!job.resumedAt || String(item.createdAt) > job.resumedAt))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3);
    return recent.length === 3 && recent.every(item => this.#withStatus(item).status === 'failed');
  }

  /** Pauses the timer and says so in its chat; the notice wakes nobody, and Resume on the page starts it again. */
  #autoPause(job, now) {
    const at = iso(now), conversationId = conversationIdOf(job);
    const updated = this.db.put('scheduledJobs', { ...job, enabled: false, autoPausedAt: at, revision: job.revision + 1, updatedAt: at });
    this.db.put('roomMessages', { id: `timer-paused-${job.id}-${Date.parse(at)}`, projectId: job.projectId, conversationId, sender: 'system', senderName: 'Workbench',
      kind: 'timer_paused', text: tr('scheduledJobs.autoPausedNotice', { name: job.name, count: 3 }), taskIds: [], createdAt: at });
    this.rooms?.touch?.(job.projectId, conversationId);
    return updated;
  }

  #withStatus(item) {
    if (item.status === 'cancelled') return item;
    const tasks = (item.taskIds || []).map(id => this.db.get('tasks', id)).filter(Boolean);
    const calls = this.db.callStatusesForSourceMessage(item.messageId);
    if(tasks.length && tasks.every(task=>task.status==='ready'&&!task.currentRunId) && calls.every(call=>['queued','waiting_delivery'].includes(call.status))) return {...item,status:'queued'};
    if (tasks.some(task => TASK_ACTIVE.has(task.status)) || calls.some(call => !CALL_TERMINAL.has(call.status))) return { ...item, status: 'running' };
    if (tasks.some(task => task.status === 'blocked') || calls.some(call => call.status === 'failed')) return { ...item, status: 'failed' };
    if (tasks.length && tasks.every(task => ['completed', 'done', 'succeeded', 'cancelled'].includes(task.status))) {
      if (tasks.every(task => task.status === 'cancelled')) return { ...item, status: 'cancelled' };
      // Without reports a finished job is simply done; the creator judges what the reply says.
      return { ...item, status: calls.every(call => call.status === 'succeeded') ? 'succeeded' : 'unverified' };
    }
    return item;
  }

  #hasActive(jobId) {
    return this.db.list('scheduledOccurrences').filter(item => item.jobId === jobId).some(item => ['dispatching', 'queued', 'running'].includes(this.#withStatus(item).status));
  }

  #cancelPending(jobId) {
    for (const item of this.db.list('scheduledOccurrences').filter(item => item.jobId === jobId)) {
      let cancelled = false;
      for (const taskId of item.taskIds || []) {
        const task = this.db.get('tasks', taskId);
        if (task?.status === 'ready' && !task.currentRunId) {
          this.rooms.cancel(taskId); cancelled = true;
          // Calls of this occurrence only: by its task, or by its own message when it has one (never every call without a source message).
          for (const request of this.db.list('coordinationRequests').filter(request => request.taskId === taskId || typeof item.messageId === 'string' && item.messageId && request.sourceMessageId === item.messageId)) {
            if (!request.currentRunId && ['queued', 'waiting_delivery'].includes(request.status)) {
              this.db.put('coordinationRequests', { ...request, status: 'cancelled', updatedAt: iso(this.#now()) });
            }
          }
        }
      }
      if (cancelled) this.db.put('scheduledOccurrences', { ...item, status: 'cancelled', cancelledAt: iso(this.#now()) });
    }
  }

  #project(projectId) {
    const project = this.db.get('projects', projectId);
    if (!project) throw new Error(tr('scheduledJobs.projectNotFound'));
    return project;
  }

  #job(projectId, id) {
    const job = this.db.get('scheduledJobs', id);
    if (!job || job.projectId !== projectId) throw new Error(tr('scheduledJobs.scheduledJobNotFound'));
    return job;
  }

  #role(projectId, roleId) {
    const role = this.db.get('roles', roleId);
    if (!role || role.projectId !== projectId || role.archivedAt) throw new Error(tr('scheduledJobs.scheduledJobRoleNotFound'));
    if (!role.enabled || role.configured === false) throw new Error(tr('scheduledJobs.scheduledJobRoleNotEnabled'));
    return role;
  }

  #now() {
    const value = this.clock();
    const date = value instanceof Date ? new Date(value) : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(tr('scheduledJobs.clockReturnedInvalidTime'));
    return date;
  }
}
