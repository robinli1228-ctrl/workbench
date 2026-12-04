/**
 * Composer send lifecycle shared by the group chat and the native takeover. A draft keeps its frozen payload (with
 * its client message/turn id) in `pending` and what is known about it in `sendState`:
 * 'sending' (request in flight), 'checking' (outcome unknown), 'offline' (Home unreachable while checking) or
 * 'failed' (Home reachable and the id is not stored). Only 'failed' re-enables Send, and a retry reuses the same id.
 */
export const SEND_LABELS = Object.freeze({ sending: 'Sending…', checking: 'Checking…', offline: 'Waiting for network…', failed: 'Retry send' });

/** Lost connections, timeouts and server errors leave the outcome unknown; a 4xx rejection stored nothing. */
export const uncertainSend = error => Boolean(error?.isNetworkError || !error?.status || error.status >= 500 || error.status === 408);

/** Older drafts restored without a state, or a restored 'sending' with no request in flight, are treated as unknown. */
export function sendStateOf(draft, inFlight = false) {
  if (!draft?.pending) return null;
  if (inFlight) return 'sending';
  return ['failed', 'offline'].includes(draft.sendState) ? draft.sendState : 'checking';
}

/** Send is usable only with no pending payload or after a confirmed absence. */
export const sendLocked = state => Boolean(state && state !== 'failed');

/** A failed lookup never proves the send is missing: network-level failures read as 'offline', anything else stays 'checking'. */
export const lookupFailureState = error => uncertainSend(error) ? 'offline' : 'checking';

/** After a 4xx, identical content keeps its id and edited content gets a new one; Home rejects one id with different content. */
export const sameSend = (a, b) => Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);

/** Keep sent payloads and issued recall commands across reloads. Ordinary drafts belong to the current page. */
export function createSendRecovery(storageKey) {
  const drafts = Object.create(null), recovery = Object.create(null);
  let saved;
  function persist() {
    try {
      const next = JSON.stringify(recovery);
      if (saved === next) return true;
      if (next === '{}') sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, next);
      saved = next;
      return true;
    } catch { return false; }
  }
  function remember(scope) {
    const d = drafts[scope], sent = d?.pending;
    if (sent) {
      const ids = new Set(sent.attachmentIds || []);
      recovery[scope] = {
        projectId: d.projectId, pending: sent, sendState: d.sendState, sentAt: d.sentAt, waitingFor: d.waitingFor,
        text: sent.text || '', attachments: (d.attachments || []).filter(a => ids.has(a.id)),
        replyToId: sent.replyToId, replyLabel: sent.replyToId ? d.replyLabel : undefined,
        discussion: sent.discussion
      };
    } else if (d?.queueEdit) {
      recovery[scope] = { projectId: d.projectId, queueEdit: d.queueEdit };
    } else delete recovery[scope];
  }
  try {
    saved = sessionStorage.getItem(storageKey) ?? '{}';
    for (const [scope, d] of Object.entries(JSON.parse(saved) || {})) {
      if (!d?.pending?.clientMessageId && !d?.pending?.clientTurnId && !d?.queueEdit?.commandId) continue;
      drafts[scope] = d;
      remember(scope);
      drafts[scope] = { ...recovery[scope] };
    }
    // Upgrade older tabs' storage without ever reviving their unsent drafts.
    persist();
  } catch {
    try { sessionStorage.removeItem(storageKey); } catch {}
  }
  return { drafts, save(...scopes) { scopes.forEach(remember); return persist(); } };
}
