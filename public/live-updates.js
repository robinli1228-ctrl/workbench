// Home's live update stream (server-sent events), read with fetch: EventSource cannot send the access token, so a page signed in
// with one used to re-read everything every ten seconds instead. The token travels in the request header only, never in the URL.

/** Wait before each new attempt; the last one repeats. */
export const RETRY_DELAYS = [1000, 2000, 5000, 15000];
/** Home sends at least a comment every 15 s; a stream silent for longer than two of them is dead, whatever the socket says. */
export const SILENT_MS = 40000;
/** A page coming back does not trust a stream that missed one of those comments: a sleeping phone may have lost it unnoticed. */
const FRESH_MS = 20000;
/** A connection that lasted this long starts the delays over; one that ends at once keeps backing off. */
const STEADY_MS = 10000;

/** Turns stream text, cut anywhere, into {event, data}. Comments and events without data are dropped. */
export function eventParser(onEvent) {
  let buffer = '';
  return text => {
    buffer += text;
    for (let end; (end = buffer.search(/\r?\n\r?\n/)) >= 0;) {
      const block = buffer.slice(0, end); buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, '');
      let event = 'message'; const data = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length) onEvent({ event, data: data.join('\n') });
    }
  };
}

/** One connection, kept up until stop(). onDown gets the number of attempts that failed in a row (0: replaced by wake()). */
export function createLiveUpdates({ url = '/api/events', token = () => '', onOpen = () => {}, onEvent = () => {}, onDown = () => {}, request = (...args) => fetch(...args) }) {
  let running = false, current = null, open = false, failures = 0, heardAt = 0, retryTimer = null, watch = null;
  async function connect() {
    const mine = current = new AbortController(); let openedAt = 0, refused = false;
    heardAt = Date.now();
    try {
      const response = await request(url, { headers: { Accept: 'text/event-stream', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) }, cache: 'no-store', signal: mine.signal });
      if (current !== mine) return void response.body?.cancel().catch(() => {});
      if (!response.ok || !response.body) { refused = [401, 403, 410].includes(response.status); throw new Error(`HTTP ${response.status}`); }
      open = true; openedAt = heardAt = Date.now(); onOpen();
      const reader = response.body.getReader(), decoder = new TextDecoder(), feed = eventParser(event => {
        if (current !== mine) return;
        // A fault in the page's own handling must neither end the stream nor go unnoticed.
        try { onEvent(event); } catch (error) { console.error('Live update failed:', error); }
      });
      for (;;) {
        const { value, done } = await reader.read();
        if (done || current !== mine) break;
        heardAt = Date.now(); feed(decoder.decode(value, { stream: true }));
      }
    } catch { /* A lost, refused or aborted connection is handled below like a finished one. */ }
    if (current !== mine) return;
    mine.abort(); current = null; open = false;
    failures = openedAt && Date.now() - openedAt >= STEADY_MS ? 1 : failures + 1;
    // An access refusal does not change by asking again soon; a new token starts over through stop() and start(). Anything else
    // (a gateway's 502 while Home restarts) is a drop like any other.
    retryTimer = setTimeout(connect, RETRY_DELAYS[refused ? RETRY_DELAYS.length - 1 : Math.min(failures, RETRY_DELAYS.length) - 1]);
    onDown(failures);
  }
  function drop() { clearTimeout(retryTimer); retryTimer = null; const old = current; current = null; open = false; old?.abort(); }
  return {
    connected: () => open,
    start() {
      if (running) return;
      running = true; failures = 0;
      watch = setInterval(() => { if (current && Date.now() - heardAt > SILENT_MS) current.abort(); }, 5000);
      void connect();
    },
    stop() { running = false; clearInterval(watch); drop(); },
    /** The page is back or the network returned: do not sit out a delay, or trust a stream that went silent meanwhile. */
    wake() {
      if (!running || current && Date.now() - heardAt <= FRESH_MS) return;
      const lost = open;
      drop(); failures = 0; if (lost) onDown(0); void connect();
    }
  };
}

/**
 * A browser opens at most six connections per address, so every open tab cannot hold a stream. Tabs in view always do; of the
 * hidden ones a single tab does, chosen by a browser-wide lock they queue for: when that tab is shown or closed, the next one
 * gets its turn. The others keep the slow re-read.
 */
export function createHiddenTurn(onTurn, locks = globalThis.navigator?.locks) {
  let waiting = null, release = null;
  return {
    mine: () => Boolean(release),
    wait() {
      if (waiting || !locks?.request) return;
      const mine = waiting = new AbortController();
      Promise.resolve(locks.request('agent-workbench.hidden-live', { signal: mine.signal }, () => {
        if (waiting !== mine) return;
        return new Promise(done => { release = done; onTurn(); });
      })).catch(() => { /* Aborted by end(). */ });
    },
    /** Shown again: give the turn back, or leave the queue. */
    end() { waiting?.abort(); waiting = null; release?.(); release = null; }
  };
}
