import { runProgressText, stepLine } from './run-progress.mjs';
import { maskSecrets } from './history-index.mjs';
import { createHash } from 'node:crypto';
import { tr } from './i18n.mjs';
import {conversationIdOf,resolveConversationId,assertConversationRecord} from './group-conversations.mjs';
import OpenCC from 'opencc-js';
const toSimplified=OpenCC.Converter({from:'t',to:'cn'});
const foldScript=value=>/\p{Script=Han}/u.test(value)?toSimplified(value):value;
/** The fence (``` or ~~~, as written) of a code block still open at the end of the text, or null. */
function openFence(text){let fence=null;for(const line of text.split('\n')){const marker=line.match(/^\s{0,3}(`{3,}|~{3,})/);if(!marker)continue;if(!fence)fence=marker[1];else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length)fence=null;}return fence;}
import { isSupervisorName } from './default-roles.mjs';

const MAX_SEARCH_LIMIT = 100;
const MAX_READ_LIMIT = 20000;
const DEFAULT_SEARCH_LIMIT = 30;
const DEFAULT_READ_LIMIT = 4000;

function positiveLimit(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(tr('history.limitMustBeIntegerFrom', { maximum }));
  return value;
}

function offsetValue(value) {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(tr('history.offsetMustBeNonNegative'));
  return value;
}

function graphemes(text) {
  return [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(String(text || ''))].map(item => item.segment);
}

function clipped(text, maximum = 180) {
  // Only the beginning is segmented: no character people write takes 20 code units, and whole messages are slow to segment.
  const parts = graphemes(String(text || '').replace(/\s+/g, ' ').trim().slice(0, maximum * 20));
  return parts.length <= maximum ? parts.join('') : `${parts.slice(0, maximum).join('')}…`;
}

function versionOf(identity, content) {
  return createHash('sha256').update(identity).update('\0').update(content).digest('hex');
}

function encodeCursor(item) {
  return Buffer.from(JSON.stringify([item.createdAt, item.source, item.id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(value) || value.length !== 3 || value.some(part => typeof part !== 'string')) throw new Error();
    return value;
  } catch {
    throw new Error(tr('history.invalidCursor'));
  }
}

function compareKey(a, b) {
  return b.createdAt.localeCompare(a.createdAt) || b.source.localeCompare(a.source) || b.id.localeCompare(a.id);
}

function isAfterCursor(item, cursor) {
  if (!cursor) return true;
  return compareKey(item, { createdAt: cursor[0], source: cursor[1], id: cursor[2] }) > 0;
}

const HUMAN_NAMES = new Set(['user', 'human', 'me', '\u6211', '\u7528\u6237', '\u7528\u6236']);
const lower = value => String(value || '').trim().toLocaleLowerCase('zh');

/** Optional search scopes, checked before paging: who said or did it (role names or ids, the supervisor by either default name,
 *  "me"/"user" for the human), a file it names, and a time window (ISO times; the wb CLI turns 2h / 3d / today / a date into these).
 *  An unknown role is an error, never an empty result. */
export function searchScope(db, projectId, { role, file, since, until } = {}) {
  const names = role === undefined || role === null || role === '' ? [] : [].concat(role);
  if (names.length > 8 || names.some(name => typeof name !== 'string' || !name.trim() || name.length > 64)) throw new Error(tr('history.invalidRoleScope'));
  const project = db.get('projects', projectId), roles = db.list('roles').filter(r => r.projectId === projectId);
  const ids = new Set(), labels = [];
  let human = false;
  for (const raw of names) {
    const name = raw.trim();
    if (HUMAN_NAMES.has(lower(name))) { human = true; labels.push(name); continue; }
    const match = roles.find(r => r.id === name) || roles.find(r => lower(r.name) === lower(name))
      || (isSupervisorName(name) && project?.supervisorRoleId ? roles.find(r => r.id === project.supervisorRoleId) : null);
    if (!match) throw new Error(tr('history.roleNotFound', { name }));
    ids.add(match.id); labels.push(match.name);
  }
  if (file !== undefined && file !== null && file !== '' && (typeof file !== 'string' || file.length > 500)) throw new Error(tr('history.invalidFileScope'));
  const path = typeof file === 'string' ? file.trim().replace(/^\.\//, '') : '';
  const time = (value, label) => {
    if (value === undefined || value === null || value === '') return null;
    const ms = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms)) throw new Error(tr('history.invalidTimeScope', { label }));
    return ms;
  };
  const from = time(since, 'since'), to = time(until, 'until');
  if (from !== null && to !== null && from > to) throw new Error(tr('history.timeScopeReversed'));
  const roleOf = id => roles.find(r => r.id === id) || null;
  return {
    names: names.length ? { ids, human, labels } : null, path, from, to, roleOf,
    /** Whether a message is by someone the role scope names; an agent's message without a role ID counts by its name. */
    saidBy: message => !names.length || message.sender === 'human' && human
      || ids.has(message.roleId || (message.sender === 'agent' ? [...ids].find(id => roleOf(id)?.name === message.senderName) : null)),
    applied: { ...(labels.length ? { roles: labels } : {}), ...(path ? { file: path } : {}), ...(from !== null ? { since: new Date(from).toISOString() } : {}), ...(to !== null ? { until: new Date(to).toISOString() } : {}) },
    when: value => { const ms = Date.parse(value || ''); return (from === null || ms >= from) && (to === null || ms <= to); },
    mentions: text => !path || String(text || '').includes(path)
  };
}

/** A step a role took during its turn, as one searchable line: its message, or the tool and what it was about (never output). */
export function stepText(event, limit = 2000) {
  if (event?.type === 'message' && event.payload?.phase !== 'final_answer') return maskSecrets(typeof event.payload?.text === 'string' ? event.payload.text : '');
  if (event?.type === 'tool' && !['reasoning', 'userMessage', 'contextCompaction', 'tool_result'].includes(event.payload?.item?.type)) return maskSecrets(stepLine(event.payload, limit));
  return '';
}

/**
 * Read-only view of Home history. Search covers records (messages, run results, call results); with `steps` it also covers
 * what roles said and did during their turns (one line per step, from the history index; tool output is never included).
 * An index, when given, narrows the records to read; every hit is still read through this view and checked again.
 */
export class History {
  constructor(db, { index = null } = {}) { this.db = db; this.index = index; }

  /** A turn whose steps this reader may see: in this chat, not hidden by review isolation, not a private discussion. */
  #stepsRun(projectId, conversationId, runId) {
    const run = runId ? this.db.get('runs', runId) : null;
    if (!run || run.projectId !== projectId || conversationIdOf(run) !== conversationId || run.reviewRedacted || run.discussionDeliveryId) return null;
    return run;
  }

  search(projectId, { query = '', cursor = null, limit, conversationId, role, file, since, until, steps = false } = {}) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if (!this.db.get('projects', projectId)) throw new Error(tr('history.projectNotFound'));
    if (typeof query !== 'string') throw new Error(tr('history.queryMustBeString'));
    if (query.length > 1000) throw new Error(tr('history.queryMustBeAtMost'));
    query = query.replace(/\0/g, '');
    const pageLimit = positiveLimit(limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
    const after = decodeCursor(cursor);
    if(after){
      if(after[1]==='step'){const event=this.db.eventById?.(after[2]);if(!event||!this.#stepsRun(projectId,conversationId,event.runId))throw new Error(tr('conversations.recordMismatch'));}
      else{const kind={message:'roomMessages',run:'runs',request:'coordinationRequests'}[after[1]];
        assertConversationRecord({projectId,conversationId},kind?this.db.get(kind,after[2]):null);}
    }
    // Models search in Traditional, people write in Simplified: both sides are compared in Simplified.
    // Folding depends on context (a character can fold differently inside a word), so a literal match counts as well.
    const raw = query.trim().toLocaleLowerCase('zh'), needle = foldScript(raw);
    const includes = value => { if (!raw) return true; const text = String(value || '').toLocaleLowerCase('zh'); return text.includes(raw) || /\p{Script=Han}/u.test(raw) && foldScript(text).includes(needle); };
    const scope = searchScope(this.db, projectId, { role, file, since, until });
    const byRole = (...roleIds) => !scope.names || roleIds.some(id => id && scope.names.ids.has(id));
    const named = id => scope.roleOf(id)?.name || null;
    const items = [];

    const messageItem = message => {
      if (!message || message.projectId !== projectId || conversationIdOf(message)!==conversationId || !includes(message.text) || !scope.mentions(message.text)) return;
      if (!scope.saidBy(message)) return;
      items.push({ id: message.id, projectId, kind: 'message', messageId: message.id, runId: message.runId || null,
        ...(message.roleId ? { roleId: message.roleId } : {}), author: message.senderName || message.sender || null,
        summary: message.text, source: 'message', createdAt: message.createdAt || '' });
    };
    const runItem = run => {
      const content = run?.result || run?.error || '';
      if (!run || run.projectId !== projectId || conversationIdOf(run)!==conversationId || !content || !includes(content) || !byRole(run.roleId)) return;
      // A file counts when the result names it or the role's report attached it.
      if (scope.path && !scope.mentions(content) && !(this.db.get('runReports', run.id)?.files || []).some(f => String(f.path || '').includes(scope.path))) return;
      items.push({ id: run.id, projectId, kind: 'result', messageId: null, runId: run.id, requestId: run.requestId || null,
        ...(run.roleId ? { roleId: run.roleId, author: run.roleSnapshot?.name || named(run.roleId) } : {}),
        summary: content, source: 'run', createdAt: run.updatedAt || run.createdAt || '' });
    };
    const requestItem = request => {
      const searchable = [request?.summary, request?.result].filter(Boolean).join('\n');
      if (!request || request.projectId !== projectId || conversationIdOf(request)!==conversationId || !searchable || !includes(searchable) || !scope.mentions(searchable)) return;
      // A call involves two roles: the one it was sent to and the one whose run sent it.
      const sourceRole = request.sourceRunId ? this.db.get('runs', request.sourceRunId)?.roleId : null;
      if (!byRole(request.targetRoleId, sourceRole)) return;
      items.push({ id: request.id, projectId, kind: 'result', messageId: request.sourceMessageId || null,
        runId: request.currentRunId || null, requestId: request.id,
        ...(request.targetRoleId ? { roleId: request.targetRoleId, author: named(request.targetRoleId) } : {}),
        summary: searchable, source: 'request', createdAt: request.updatedAt || request.createdAt || '' });
    };
    const handlers = { roomMessages: messageItem, runs: runItem, coordinationRequests: requestItem };
    // While the reader is under independent review, steps (which may quote a protected opinion) are not searched at all.
    const guarded = this.db.reviewGuarded === true, wantSteps = steps && !guarded;
    let candidates = null;
    try { candidates = this.index?.candidates({ projectId, conversationId, query: raw, steps: wantSteps, from: scope.from === null ? null : new Date(scope.from).toISOString(), to: scope.to === null ? null : new Date(scope.to).toISOString() }) || null; }
    catch { candidates = null; /* a broken index never breaks search: scan instead */ }
    if (candidates?.records) for (const { kind, id } of candidates.records) handlers[kind]?.(this.db.get(kind, id));
    else {
      for (const message of this.db.list('roomMessages')) messageItem(message);
      for (const run of this.db.list('runs')) runItem(run);
      for (const request of this.db.list('coordinationRequests')) requestItem(request);
    }
    let note = null;
    if (steps) {
      if (!raw) throw new Error(tr('history.stepsNeedTerms'));
      if (guarded) note = tr('history.stepsGuarded');
      else if (!this.index?.available?.()) note = tr('history.stepsUnavailable');
      else {
        const progress = this.index.stepsProgress();
        if (progress < 1) note = tr('history.stepsIndexing', { percent: Math.floor(progress * 100) });
        if (candidates?.stepsFull) note = tr('history.stepsTooMany');
        for (const hit of candidates?.steps || []) {
          const run = this.#stepsRun(projectId, conversationId, hit.runId);
          if (!run || !byRole(run.roleId)) continue;
          const event = this.db.eventById?.(hit.eventId);
          if (!event || event.runId !== run.id) continue;
          const text = stepText(event);
          if (!text || !includes(text) || !scope.mentions(text)) continue;
          // A turn's last message is also its result (found as a result already).
          if (hit.type === 'message' && typeof run.result === 'string' && run.result.trim() === text.trim()) continue;
          items.push({ id: hit.eventId, projectId, kind: 'step', step: hit.type, runId: run.id, at: hit.seq,
            ...(run.roleId ? { roleId: run.roleId, author: run.roleSnapshot?.name || named(run.roleId) } : {}),
            line: text, source: 'step', createdAt: event.createdAt || '' });
        }
      }
    }
    const remaining = items.filter(item => scope.when(item.createdAt)).sort(compareKey).filter(item => isAfterCursor(item, after));
    // Shortened only now: a common word has thousands of hits, and one page is shown.
    const page = remaining.slice(0, pageLimit).map(item => item.kind === 'step' ? { ...item, line: clipped(item.line, 300) } : { ...item, summary: clipped(item.summary) });
    // Few hits without --steps: say once that what roles did during their turns can be searched too.
    const hint = !steps && raw && !after && remaining.length < 3 ? tr('history.stepsHint') : null;
    return { ...(Object.keys(scope.applied).length ? { scope: { ...scope.applied, ...(steps ? { steps: true } : {}) } } : steps ? { scope: { steps: true } } : {}), items: page,
      nextCursor: remaining.length > page.length && page.length ? encodeCursor(page.at(-1)) : null, ...(note ? { note } : {}), ...(hint ? { hint } : {}) };
  }

  read(projectId, { kind, id, offset, limit, version, conversationId, at } = {}) {
    conversationId=resolveConversationId(this.db,projectId,conversationId);
    if (!this.db.get('projects', projectId)) throw new Error(tr('history.projectNotFound2'));
    if (at !== undefined) return this.#steps(projectId, conversationId, id, at);
    if (!['message', 'result', 'auto'].includes(kind)) throw new Error(tr('history.kindMustBeMessageResult'));
    if (typeof id !== 'string' || !id) throw new Error(tr('history.idRequired'));
    // One read command for both: a stored message ID reads the message, anything else a run or call result.
    if (kind === 'auto') kind = this.db.get('roomMessages', id)?.projectId === projectId ? 'message' : 'result';
    const start = offsetValue(offset);
    const pageLimit = positiveLimit(limit, DEFAULT_READ_LIMIT, MAX_READ_LIMIT);
    if (start && !version) throw new Error(tr('history.versionRequiredWhenOffsetGreater'));
    const resolved = kind === 'message' ? this.#message(projectId, id, conversationId) : this.#result(projectId, id, conversationId);
    const content = String(resolved.content || '');
    const currentVersion = versionOf(`${kind}:${resolved.identity}`, content);
    if (version && version !== currentVersion) throw new Error(tr('history.sourceTextVersionHasChanged'));
    const parts = graphemes(content);
    const end = Math.min(parts.length, start + pageLimit);
    // A later page may begin inside a fenced code block; the reader is told which fence is open there, so text sent on to a
    // CLI keeps that code as it is (wb converts prose only).
    const codeFence = start ? openFence(parts.slice(0, start).join('')) : null;
    return { kind, id, messageId: resolved.messageId || null, runId: resolved.runId || null, ...(codeFence ? { codeFence } : {}),
      requestId: resolved.requestId || null, content: parts.slice(start, end).join(''), totalLength: parts.length,
      nextOffset: end < parts.length ? end : null, complete: end >= parts.length, version: currentVersion };
  }

  /** What a turn did around one step (wb history read RUN --at STEP): the steps before and after it, the target marked. */
  #steps(projectId, conversationId, runId, at) {
    if (!Number.isSafeInteger(at) || at < 1) throw new Error(tr('history.atMustBeStep'));
    const run = this.db.reviewGuarded === true ? null : this.#stepsRun(projectId, conversationId, typeof runId === 'string' ? runId : '');
    if (!run) throw new Error(tr('history.stepsNotReadable'));
    const rows = [], events = this.db.eventsBetween(run.id, Math.max(1, at - 400), at + 400);
    // A CLI reports one call several times (started, output so far, finished): each call is shown once, as the target when
    // the target is one of its reports.
    const callOf = event => event.type === 'tool' ? event.payload?.item?.id || null : null;
    const targetCall = callOf(events.find(event => event.seq === at) || {});
    let before = 0, after = 0, previous = null;
    for (const event of events) {
      const text = stepText(event, 600), callId = callOf(event);
      if (!text) continue;
      if (event.seq !== at && (callId && callId === targetCall || previous && (callId ? previous.callId === callId : previous.text === text))) { previous = { callId, text }; continue; }
      previous = { callId, text };
      if (event.seq < at) { rows.push({ seq: event.seq, text }); before++; }
      else if (event.seq === at) rows.push({ seq: event.seq, text, target: true });
      else if (after < 15) { rows.push({ seq: event.seq, text }); after++; }
    }
    const shown = rows.slice(Math.max(0, rows.findIndex(row => row.seq >= at) - 15));
    // `lines`, not `content`: commands and paths are shown as written (never converted to Traditional Chinese).
    const lines = shown.map(row => `${row.target ? '→ ' : '  '}${row.seq} ${row.text.replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
    return { kind: 'steps', id: run.id, runId: run.id, at, author: run.roleSnapshot?.name || null, lines, complete: true,
      ...(before > shown.filter(row => row.seq < at).length ? { earlier: true } : {}) };
  }

  #message(projectId, id, conversationId) {
    const message = this.db.get('roomMessages', id);
    assertConversationRecord({projectId,conversationId},message);
    if (!message || message.projectId !== projectId) throw new Error(tr('history.contentDoesNotExistDoes'));
    return { identity: message.id, messageId: message.id, runId: message.runId || null, content: message.text || '' };
  }

  #result(projectId, id, conversationId) {
    let run = this.db.get('runs', id), request = this.db.get('coordinationRequests', id);
    const check=record=>record&&assertConversationRecord({projectId,conversationId},record);
    check(run);check(request);
    if (run && run.projectId !== projectId || request && request.projectId !== projectId) throw new Error(tr('history.contentDoesNotExistDoes2'));
    // An explicit Run is an immutable historical reference; only a request ID means reading the final result of the whole continuation chain.
    // A run still going reads as what it has done so far, so a teammate can follow a long turn; a run hidden by review
    // isolation shows nothing of it.
    const live = run => run && !run.reviewRedacted ? runProgressText(this.db, run) : '';
    if (run) return { identity: run.id, requestId: run.requestId || null, runId: run.id, content: live(run) || (run.result ?? run.error ?? '') };
    if (!run && request?.currentRunId) run = this.db.get('runs', request.currentRunId);
    check(run);
    if (!run && !request) throw new Error(tr('history.contentDoesNotExistDoes3'));
    if ((run && run.projectId !== projectId) || (request && request.projectId !== projectId)) throw new Error(tr('history.contentDoesNotExistDoes4'));

    const seen = new Set();
    while (request?.continuationRequestId) {
      if (seen.has(request.id) || seen.size >= 20) throw new Error(tr('history.invalidContinuationChain'));
      seen.add(request.id);
      const next = this.db.get('coordinationRequests', request.continuationRequestId);
      check(next);
      if (!next || next.projectId !== projectId) throw new Error(tr('history.contentDoesNotExistDoes5'));
      request = next;
    }
    if (request?.currentRunId) {
      const finalRun = this.db.get('runs', request.currentRunId);
      check(finalRun);
      if (finalRun) {
        if (finalRun.projectId !== projectId) throw new Error(tr('history.contentDoesNotExistDoes6'));
        run = finalRun;
      }
    }
    const content = request?.result ?? (live(run) || (run?.result ?? run?.error ?? ''));
    return { identity: `${request?.id || ''}:${run?.id || ''}`, requestId: request?.id || run?.requestId || null,
      runId: run?.id || request?.currentRunId || null, content };
  }
}
