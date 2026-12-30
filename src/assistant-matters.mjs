import { createHash } from 'node:crypto';
import { getLanguage, tr } from './i18n.mjs';
import { nativeTurnRows } from './native-turns.mjs';

/** The assistant's own project and role; the project is one no list shows. */
export const ASSISTANT_PROJECT_ID = '00000000-0000-4000-8000-000000000002';
export const ASSISTANT_ROLE_ID = `supervisor-${ASSISTANT_PROJECT_ID}`;
/** The items the assistant tells the user about (assistant-reports.mjs writes them). */
export const MATTERS = 'assistantMatters';
/** Marks a message of the conversation that tells what became of a file on its way to WeChat (assistant-files.mjs). */
export const FILE_NOTICE = 'file';

/** Words from the assistant's CLI, which reads and writes Traditional script, as the page shows them. */
export const pageScript = async text => getLanguage() === 'zh' && typeof text === 'string' && text ? (await import('../public/output-language.js')).simplifiedCliOutput(text) : text;

/** A turn of the assistant that the platform started (a report, a question to read), not something the user said. */
export const isEventTurn = (db, run) => run.projectId === ASSISTANT_PROJECT_ID && db.get('roomMessages', run.sourceMessageId || '')?.sender === 'system';

/** The ID of a relayed message: the same words to the same reader once more in one turn are the message sent already, unless that one was taken back. */
export function relayId(db, parts) {
  for (let n = 0; ; n++) {
    const id = `relay-${createHash('sha256').update([...parts, n].join('\0')).digest('hex').slice(0, 40)}`;
    if (!(db.get('roomMessages', id) || nativeTurnRows(db, { clientTurnId: id, limit: 1 })[0])?.withdrawn) return id;
  }
}

/** The run a message continues after its quota came back; the timer itself is gone once it fired. */
export function continuedRun(db, message) {
  const job = db.get('scheduledJobs', message.scheduledJobId);
  return (job || db.listProject('scheduledOccurrences', message.projectId).find(item => item.messageId === message.id))?.autoContinue?.runId || null;
}
/** What a scheduled task answers when there is nothing worth a message, in either Chinese script or English. */
export const nothingToTell = text => /^[\s*_`"'\u201c\u300c]*(?:[\u65e0\u7121]\u9700\u901a\u77e5|nothing to tell)[\s*_`"'\u201d\u300d.!\u3002\uff01]*$/i.test(String(text || ''));
/** A scheduled job as the assistant names it: what is asked of whom, and when. */
export function timerView(db, { projectId, conversationId, name, roleId, description, jobType, schedule: { anchorAt: _anchor, nodeId: _node, cwd: _cwd, ...schedule } = {}, enabled, nextRunAt }) {
  return { name, chat: conversationId && conversationId !== projectId ? db.get('groupConversations', conversationId)?.title : undefined, for: db.get('roles', roleId)?.name || null, text: description || '',
    ...(jobType === 'monitor' ? { progressCheck: true } : {}), ...schedule, enabled: enabled !== false, nextRunAt: nextRunAt || null };
}
/** The turns of a scheduled task that `run` belongs to, itself first: a quota pause splits one into several. Null for any other turn. */
export function timedRuns(db, run) {
  const ids = [];
  for (let item = run; item && !ids.includes(item.id); ) {
    ids.push(item.id);
    const source = db.get('roomMessages', item.sourceMessageId || ''); if (!source?.scheduledJobId) return null;
    const before = continuedRun(db, source); if (!before) return ids;
    item = db.get('runs', before);
  }
  return null;
}
/** Whether the user added words of their own to one of these turns while it ran. */
export const joinedByUser = (db, projectId, ids) => db.listProject('tasks', projectId).some(task => ids.includes(task.mergedIntoRunId) && !task.scheduledJobId);

/** The messages people (or their scheduled tasks) sent that a turn goes back to, nearest first, through the platform's own links. */
export function* origins(db, record) {
  const pending = [record], seen = new Set();
  const follow = (kind, id) => { if (id && !seen.has(`${kind}:${id}`)) { seen.add(`${kind}:${id}`); pending.push(db.get(kind, id)); } };
  while (pending.length) {
    const item = pending.shift(); if (!item) continue;
    if (item.sender === 'human') { yield item; if (!item.scheduledJobId) continue; }
    follow('roomMessages', item.sourceMessageId);
    // A turn continued after its quota came back belongs to the instruction it was stopped in.
    if (item.scheduledJobId && item.sender) follow('runs', continuedRun(db, item));
    // A turn the platform started so that a role goes on: with what its call brought, with a task that came back, or with one nobody had begun.
    if (item.sender === 'system') { follow('runs', item.source?.runId); follow('coordinationRequests', db.get('resultReceipts', item.source?.receiptId || '')?.requestId); }
    follow('roomMessages', String(item.taskStart?.anchorMessageId || '').split(':tasks:')[0]);
    for (const kind of ['requestId', 'continuationOf', 'parentRequestId', 'transferredFrom', 'reassignedFrom']) follow('coordinationRequests', item[kind]);
    follow('tasks', item.taskId); follow('tasks', item.rootTaskId); follow('runs', item.runId); follow('runs', item.sourceRunId);
    for (const id of (item.proactiveFollowup?.messageIds || []).toReversed()) follow('roomMessages', id);
  }
}
/** The instruction of the user a turn goes back to; null for work nobody asked for here. */
export function originOf(db, record) {
  for (const item of origins(db, record)) if (!item.scheduledJobId) return item.guest ? null : item;
  return null;
}
/**
 * Whether a share-link guest is behind a turn: asked for it, wrote to it while it ran, set the timer that started it, or the
 * same is true of the turn that called for it or that it carries on. Quoting a guest's turn does not make the work theirs.
 */
export function guestTurn(db, run) {
  const runs = [run], seen = new Set(), human = message => message?.sender === 'human' && !message.scheduledJobId;
  const joined = (index, path, id) => db.db.prepare(`SELECT id FROM records INDEXED BY ${index} WHERE kind='tasks' AND json_extract(data,'${path}')=?`).all(id).map(row => db.get('tasks', row.id));
  const timer = message => db.get('scheduledJobs', message.scheduledJobId) || db.listProject('scheduledOccurrences', message.projectId).find(item => item.messageId === message.id);
  while (runs.length) {
    const item = runs.shift(); if (!item || seen.has(item.id)) continue; seen.add(item.id);
    for (const record of [item, ...joined('records_task_supplement', '$.supplementing.runId', item.id), ...joined('records_task_merged', '$.mergedIntoRunId', item.id)]) {
      const source = db.get('roomMessages', record.sourceMessageId || '');
      for (const message of human(source) ? [source] : origins(db, record)) {
        if (message.guest || message.scheduledJobId && timer(message)?.guest) return true;
        if (message.scheduledJobId) runs.push(db.get('runs', continuedRun(db, message) || ''));
      }
    }
    const request = db.get('coordinationRequests', item.requestId || '');
    runs.push(db.get('runs', item.continuationRunId || ''), db.get('runs', request?.sourceRunId || ''));
  }
  return false;
}

/** What becomes of the reply when a scheduled task started the turn. */
export const timedLine = (db, source) => timedRuns(db, { id: null, sourceMessageId: source.id }) ? tr('assistantReports.timed') : null;

/** What became of files since the assistant's last turn ended: it was told of none of it, and the user may mean one. */
export function fileLines(messages, lastRun) {
  const since = lastRun?.finishedAt || lastRun?.createdAt; if (!since) return null;
  const told = messages.filter(m => m.about === FILE_NOTICE && m.createdAt > since).slice(-10).map(m => `- ${m.text.replace(/\s*\n\s*/g, ' | ')}`);
  return told.length ? tr('assistantFiles.since', { files: told.join('\n') }) : null;
}
/** The items the user may refer to, for the assistant's turn: number, place, and what is asked or was told. */
export function matterLines(db) {
  const matters = db.list(MATTERS).filter(m => m.number && m.toldAt).sort((a, b) => String(b.toldAt).localeCompare(String(a.toldAt)));
  const waiting = matters.filter(m => m.status === 'waiting').sort((a, b) => a.number - b.number), used = new Set(waiting.map(m => m.number));
  // A number that was given again means the newer item.
  const told = matters.filter(m => m.status !== 'waiting' && !used.has(m.number) && used.add(m.number)).slice(0, 12);
  if (!waiting.length && !told.length) return null;
  const line = m => `${m.number}. ${m.where}: ${m.kind === 'question' ? m.ask : m.title}${m.kind === 'question' && m.answer ? ` \u2192 ${m.answer}` : ''}`;
  return tr('assistantReports.open', { waiting: waiting.map(line).join('\n') || '-', told: told.map(line).join('\n') || '-' });
}
