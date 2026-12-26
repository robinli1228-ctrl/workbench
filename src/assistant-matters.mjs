import { tr } from './i18n.mjs';

/** The assistant's own project and role; the project is one no list shows. */
export const ASSISTANT_PROJECT_ID = '00000000-0000-4000-8000-000000000002';
export const ASSISTANT_ROLE_ID = `supervisor-${ASSISTANT_PROJECT_ID}`;
/** The items the assistant tells the user about (assistant-reports.mjs writes them). */
export const MATTERS = 'assistantMatters';

/** A turn of the assistant that the platform started (a report), not something the user said. */
export const isEventTurn = (db, run) => run.projectId === ASSISTANT_PROJECT_ID && db.get('roomMessages', run.sourceMessageId || '')?.sender === 'system';

/** The run a message continues after its quota came back; the timer itself is gone once it fired. */
export function continuedRun(db, message) {
  const job = db.get('scheduledJobs', message.scheduledJobId);
  return (job || db.listProject('scheduledOccurrences', message.projectId).find(item => item.messageId === message.id))?.autoContinue?.runId || null;
}
/** The instruction of the user a turn goes back to, through the platform's own links; null for work nobody asked for here. */
export function originOf(db, record) {
  const pending = [record], seen = new Set();
  const follow = (kind, id) => { if (id && !seen.has(`${kind}:${id}`)) { seen.add(`${kind}:${id}`); pending.push(db.get(kind, id)); } };
  while (pending.length) {
    const item = pending.shift(); if (!item) continue;
    if (item.sender === 'human' && !item.scheduledJobId) return item.guest ? null : item;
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
  return null;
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
