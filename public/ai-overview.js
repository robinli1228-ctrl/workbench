import { t } from './i18n.js';
import { clockText as hourText, dayText, timeText } from './time-text.js';

/**
 * The phone's AI overview: how many sessions work, how many ended today, and the newest eight, in Workbench and outside it.
 * It only shows; nothing in the list can be tapped. Its entry takes the remote desktop button's place in the left panel's
 * bottom bar on a phone and counts from the marks the page already has. Home is asked only while the overview is open and
 * on screen: when it opens, when Workbench's own work changes, and every 15 seconds for the sessions outside.
 */
/** An end is cheered when it is this fresh; one that happened long before the page was opened again is simply shown. */
const NEWS = 10 * 60_000;
const EVERY = 15_000, SIZE = 8, WIDE = '(min-width: 761px)';
const VIA = { codex: 'Codex', claude: 'Claude Code', grok: 'Grok', agy: 'Agy' }, OUTSIDE = { 'codex-desktop': 'Codex app', 'codex-cli': 'Codex CLI', workbuddy: 'WorkBuddy' };
const el = (tag, className = '', text) => { const e = document.createElement(tag); if (className) e.className = className; if (text !== undefined) e.textContent = text; return e; };
const wait = ms => new Promise(done => setTimeout(done, ms));
const busy = item => item.state !== 'done';

/** Chats and sessions with work now, from the marks behind the left lists; a run belongs to its chat, a page turn to its session. */
export const workingCount = executions => new Set((executions || []).flatMap(item => item.id.startsWith('native:') && !item.conversationIds?.length ? [JSON.stringify([item.nodeId, item.runtime, item.sessionId])] : item.conversationIds || item.projectIds || [])).size;
/** "4:05", "1:04:05": time spent so far. */
export function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000)), two = n => String(n).padStart(2, '0'), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60;
  return `${h ? `${h}:${two(m)}` : m}:${two(total % 60)}`;
}
export function agoText(at, now) {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000); if (Number.isNaN(minutes)) return '';
  return minutes < 1 ? t('Just now') : minutes < 60 ? t('{n} min ago', { n: minutes }) : minutes < 1440 ? t('{n} h ago', { n: Math.floor(minutes / 60) }) : timeText(at);
}
/** A number of its own for every session. */
const number = id => [...String(id)].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7);

/** The entry: a line-drawn robot face, awake with the number working, asleep when nothing runs. */
const face = working => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g class="entry-head">${working
  ? '<path d="M12 8V5.4"/><circle cx="12" cy="3.6" r="1.7" fill="currentColor" stroke="none"/>' : '<path d="M12 8V6"/>'}<rect x="4.2" y="8" width="15.6" height="12" rx="4.6"/><path d="M1.8 12.6v3M22.2 12.6v3"/>${working
  ? '<g class="entry-scan"><path class="entry-blink" d="M9.3 13v2.2M14.7 13v2.2" stroke-width="2.3"/></g>' : '<path d="M7.9 14q1.3 1.3 2.6 0M13.5 14q1.3 1.3 2.6 0" stroke-width="1.6"/>'}</g>${working
  ? '' : '<g class="entry-snore" stroke-width="1.5"><path d="M16.6 5h2.8l-2.8 3.2h2.8"/><path d="M16.6 5h2.8l-2.8 3.2h2.8"/></g>'}</svg>`;
const BUDDY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="4.5" fill="#13b983"/><path d="M3.6 5.2l2 5.8L8 6.4l2.4 4.6 2-5.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BOLT = '<path d="M4 13l5.4 5.4L20 6.5" pathLength="1"/>';

export function createAiOverview({ api, getData, agentIcon, onError = () => {}, button = document.querySelector('#show-ai-overview') }) {
  let dialog = null, robots = null, open = false, timer = 0, ticker = 0, signature = '', skew = 0, asking = null, again = false, latest = null, playing = null, shown = false, lost = false;
  const rows = new Map(), $ = selector => dialog.querySelector(selector);
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => motionPreference.matches;
  const move = (target, frames, options) => target.animate(frames, { easing: 'cubic-bezier(.22,1,.36,1)', ...options, duration: calm() ? 1 : options.duration });

  const chanceInterval = 12000, stuntChance = .18;
  // Keep the lane clock and the sprite together. Don't decode a strip until the card is visible.
  const cards = new WeakMap();
  let observer, flight = null, nextChance = 0, lastScroll = 0;
  function loadStrips(node) {
    if (!open || document.hidden || !node.classList.contains('in-view')) return;
    for (const image of node.querySelectorAll('img[data-strip]:not([src])')) {
      // A slow first download must not send a footprint across an empty card.
      if (image.closest('.ai-robot')) node.classList.add('awaiting-robot');
      image.src = image.dataset.strip;
    }
  }
  function watch(card) {
    if (observer) observer.observe(card);
    else { card.classList.add('in-view'); loadStrips(card); }
  }
  function visibility() {
    if (!open) return;
    dialog.classList.toggle('is-background', document.hidden);
    for (const row of rows.values()) syncMotion(row);
    if (document.hidden) { land(); return; }
    nextChance = performance.now() + chanceInterval;
    for (const node of dialog.querySelectorAll('.in-view')) loadStrips(node);
  }
  function land() {
    if (!flight) return;
    const { row, layer, animation, reactions } = flight;
    flight = null;
    animation?.cancel(); reactions?.forEach(effect => effect.cancel()); layer.remove(); row.node.classList.remove('is-airborne');
  }
  /** Keep the title and time above the run. Frame 14 hits the timer and frame 15 tosses it up. */
  function charge(current, bounds) {
    const { row, layer } = current, state = row.node.querySelector('.ai-state');
    const target = state.getBoundingClientRect(), distance = target.right - 32 - (bounds.left + bounds.width / 2);
    const options = { duration: 2560, easing: 'linear' };
    const clear = { transform: 'translateY(-13px)' }, rest = { transform: 'none' };
    const lift = [rest, { ...clear, offset: .16 }], settle = [{ ...clear, offset: .84 }, rest];
    current.reactions = [
      move(row.node.querySelector('.ai-text'), [rest, { transform: 'translateY(-19px)', offset: .16 },
        { transform: 'translateY(-19px)', offset: .84 }, rest], options),
      move(state, [...lift, { ...clear, offset: .4375 },
        { transform: 'translate(4px,-18px) rotate(7deg)', offset: .48 },
        { transform: 'translate(-2px,-11px) rotate(-4deg)', offset: .54 },
        { ...clear, offset: .60 }, ...settle], options)
    ];
    const at = (offset, x, y, scale, easing = 'linear') => ({
      offset, transform: `translate(${x}px,${y}px) scale(${scale})`, easing
    });
    return move(layer, [
      rest, at(.12, -4, 0, .96, 'ease-in'), at(.20, 23, 10, .42),
      at(.4375, distance, 10, .42), at(.47, distance, 9, .44, 'ease-out'),
      at(.57, distance - 12, 10, .42, 'ease-in'), at(.65, distance - 30, 10, .42),
      at(.85, 23, 10, .42, 'ease-out'), at(.96, 0, 0, 1.03), rest
    ], options);
  }
  // Both occasional actions share a single layer and the same scroll, visibility and cancellation guards.
  async function stunt(row, action) {
    if (!open || flight || calm() || document.hidden || row.item.state !== 'running') return;
    const layer = el('span', 'crew-flight');
    layer.innerHTML = robots.strip(action, row.model);
    const image = layer.querySelector('img');
    const current = { row, layer };
    flight = current;
    image.src = image.dataset.strip;
    try {
      await image.decode();
      if (current !== flight || !row.node.isConnected || row.item.state !== 'running' || !open || document.hidden || calm()) return;
      const bounds = row.robot.getBoundingClientRect(), field = $('.ai-sparks').getBoundingClientRect();
      // The jet pack already flies over to the status. Wait until it has landed.
      if (row.pose === 'rocket' && row.robot.querySelector('.robot-lift').getBoundingClientRect().bottom < bounds.bottom - 4) return;
      const rise = action === 'charge' ? 0 : row.node === $('.ai-rows').firstElementChild ? 41 : 23;
      if (bounds.top - rise < $('header').getBoundingClientRect().bottom || bounds.bottom > dialog.getBoundingClientRect().bottom) return;
      layer.style.left = (bounds.left - field.left) + 'px'; layer.style.top = (bounds.top - field.top) + 'px';
      $('.ai-sparks').append(layer); row.node.classList.add('is-airborne');
      current.animation = action === 'charge' ? charge(current, bounds) : move(layer, [
        { transform: 'none' },
        { transform: 'translateY(2px) scale(1.04,.91)', offset: .15, easing: 'ease-out' },
        { transform: `translate(3px,-${rise}px) rotate(-3deg) scale(1.03)`, offset: .43 },
        { transform: `translate(-1px,-${rise - 3}px) rotate(3deg) scale(1.02)`, offset: .60, easing: 'ease-in' },
        { transform: 'translateY(2px) scale(1.06,.90)', offset: .81, easing: 'ease-out' },
        { transform: 'none' }
      ], { duration: 1500, easing: 'linear' });
      await current.animation.finished;
    } catch { /* A cancelled stunt or missing optional strip never interrupts the session. */ }
    finally { if (current === flight) land(); }
  }
  function tick() {
    times();
    const now = performance.now();
    if (now < nextChance || document.hidden) return;
    nextChance = now + chanceInterval;
    if (playing || flight || calm() || now - lastScroll < 1500 || Math.random() >= stuntChance) return;
    const ready = [...rows.values()].filter(row => !row.bridge && row.item.state === 'running' && row.node.classList.contains('in-view')
      && row.robot.querySelector('img')?.naturalWidth);
    if (!ready.length) return;
    const row = ready[Math.floor(Math.random() * ready.length)];
    row.stunt = row.model === 'ox' && Math.random() < .5 ? 'charge' : 'leap';
  }

  function renderEntry() {
    const n = workingCount(getData().sidebarExecutions), title = n ? `${t('AI overview')} · ${t(n === 1 ? '{n} session working' : '{n} sessions working', { n })}` : t('AI overview');
    if (button.dataset.working === String(n) && button.title === title) return;
    // The ring is an element of its own: drawn inside the picture it would lay the page out again on every frame.
    button.dataset.working = n; button.innerHTML = face(n > 0); if (n) button.append(el('i', 'entry-wave'), el('b', '', n > 99 ? '99+' : n));
    button.title = title; button.setAttribute('aria-label', title);
  }

  function build() {
    dialog = el('dialog', 'ai-overview'); dialog.id = 'ai-overview'; dialog.tabIndex = -1; // Takes the focus itself: on the close button WebKit draws a ring after a tap.
    dialog.innerHTML = `${robots.robotColors()}<header><h2></h2><button type="button" class="ai-overview-close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
      <div class="ai-overview-body"><section class="ai-sky"><i></i><i></i><i></i><b></b><b></b><b></b><b></b><p class="ai-devices"><span class="ai-live"></span><span class="ai-online"></span><time translate="no"><span></span><b></b></time></p>
      <div class="ai-count" data-count="running"><div class="ai-scene"></div><div><strong></strong><span></span></div></div><div class="ai-count" data-count="done"><div class="ai-scene">${robots.robot('moon', 'rest')}</div><div><strong></strong><span></span></div></div></section>
      <div class="ai-rows" role="list"></div><p class="ai-empty" hidden></p><div class="ai-sparks" aria-hidden="true"></div></div>`;
    $('h2').textContent = t('AI overview'); $('.ai-overview-close').title = t('Close'); $('.ai-overview-close').setAttribute('aria-label', t('Close'));
    $('[data-count="running"] strong + span').textContent = t('Working'); $('[data-count="done"] strong + span').textContent = t('Done today');
    dialog.setAttribute('aria-label', t('AI overview')); $('.ai-overview-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    // Retain a static face when a strip cannot be loaded on a weak connection.
    dialog.addEventListener('error', event => {
      const image = event.target;
      if (!image.matches?.('img[data-strip]')) return;
      image.removeAttribute('src');
      image.closest('.crew-strip').classList.add('unavailable');
    }, true);
    dialog.addEventListener('load', event => {
      const image = event.target;
      if (!image.matches?.('img[data-strip]')) return;
      image.closest('.crew-strip').classList.remove('unavailable');
      const row = cards.get(image.closest('.ai-robot')?.closest('.ai-row'));
      if (row) { row.node.classList.remove('awaiting-robot'); syncMotion(row); }
    }, true);
    document.body.append(dialog);
    matchMedia(WIDE).addEventListener('change', event => { if (event.matches && open) close(); });
    if ('IntersectionObserver' in window) observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        target.classList.toggle('in-view', isIntersecting);
        if (isIntersecting) loadStrips(target);
        const row = cards.get(target);
        if (row) syncMotion(row);
      }
    }, { root: dialog });
    watch($('.ai-sky'));
    let lastWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width || width === lastWidth) return;
      if (lastWidth) for (const row of rows.values()) {
        if (row.props?.length) { clearBridge(row); row.next = null; detachProps(row); syncMotion(row); }
      }
      lastWidth = width;
    }).observe($('.ai-rows'));
    window.addEventListener('resize', land);
    dialog.addEventListener('scroll', () => { lastScroll = performance.now(); land(); }, { passive: true });
    motionPreference.addEventListener('change', () => {
      land();
      for (const row of rows.values()) { clearBridge(row); setLoop(row); syncMotion(row); }
    });
    document.addEventListener('visibilitychange', () => { visibility(); if (open && !document.hidden) void load(); });
  }

  /** The page grows out of the entry and goes back into it. */
  function grow(opening) {
    const from = button.getBoundingClientRect(), x = from.left + from.width / 2, y = from.top + from.height / 2, far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const circle = r => ({ clipPath: `circle(${r}px at ${x}px ${y}px)` });
    return move(dialog, opening ? [circle(14), circle(far)] : [circle(far), circle(0)], { duration: opening ? 560 : 360, fill: 'forwards', easing: opening ? 'cubic-bezier(.3,0,.2,1)' : 'cubic-bezier(.4,0,.6,1)' });
  }
  async function show() {
    if (open) return; open = true;
    try { robots ||= await import('./ai-robots.js'); } catch (error) { open = false; throw error; }
    if (!open) return;
    if (!dialog) build();
    // What was last seen stays until the first answer, so a second opening is not empty.
    devices(); times(); dialog.showModal(); visibility(); dialog.focus(); dialog.scrollTop = 0; const growing = grow(true); growing.finished.then(() => growing.cancel(), () => {});
    signature = marks(); timer = setInterval(() => { if (!document.hidden) void load(); }, EVERY); ticker = setInterval(tick, 1000);
    await load();
  }
  function close() {
    if (!open) return; open = false; clearInterval(timer); clearInterval(ticker); land();
    if (!dialog) return;
    for (const row of rows.values()) { clearBridge(row); syncMotion(row); }
    const shrinking = grow(false); // Opened again meanwhile (the browser may close a dialog by itself): then it stays.
    const over = () => {
      if (open) return;
      dialog.close();
      for (const image of dialog.querySelectorAll('img[data-strip]')) image.removeAttribute('src');
    };
    shrinking.finished.then(() => { over(); shrinking.cancel(); }, over);
  }

  const marks = () => JSON.stringify((getData().sidebarExecutions || []).map(item => [item.id, item.waiting === true]));
  function devices() {
    const n = (getData().workers || []).filter(worker => worker.online).length;
    $('.ai-online').textContent = lost ? t('Connection interrupted') : n ? t(n === 1 ? '{count} device online' : '{count} devices online', { count: n }) : t('No devices online'); $('.ai-devices').classList.toggle('is-off', lost || !n);
  }
  /** With every state the page gets: the entry's number, and a new read when Workbench's own work changed. */
  function update() { renderEntry(); if (!open || !dialog) return; devices(); const now = marks(); if (now !== signature && !document.hidden) { signature = now; void load(); } }

  async function load() {
    // One question at a time; a change that comes meanwhile asks once more afterwards.
    if (asking) { again = true; return asking; }
    asking = api('/api/ai-overview').then(view => { if (!open) return; skew = Date.parse(view.now) - Date.now() || 0; latest = view; if (lost) { lost = false; devices(); } if (!playing) playing = play().finally(() => { playing = null; }); },
      error => { if (!shown) return empty(t('Load failed: {v}', { v: error.message })); lost = true; devices(); }).finally(() => { asking = null; if (again) { again = false; if (open) void load(); } });
    return asking;
  }
  const empty = text => { const note = $('.ai-empty'); note.hidden = !text; note.textContent = text || ''; };

  const time = row => { const now = Date.now() + skew, { item } = row, text = busy(item) ? (item.startedAt ? clockText(now - Date.parse(item.startedAt)) : '') : agoText(item.endedAt, now); put(row.time, text); };
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  /** Once a second while the page is open and on screen: the clock in the top line and the times in the rows. */
  function times() { if (document.hidden) return; const now = new Date(); put($('.ai-devices time span'), dayText(now)); put($('.ai-devices time b'), hourText(now)); for (const row of rows.values()) time(row); }
  // Count the choreography, not the faster flame or jet pack strip. Only visible cycles count.
  const cycleClock = { type: 'crew-frames', portal: 'crew-pat', rocket: 'robot-lift', ask: 'crew-knock',
    sleep: 'crew-frames', coffee: 'crew-frames', music: 'robot-dance', fish: 'crew-frames', bubble: 'crew-frames' };
  const roll = values => values[Math.floor(Math.random() * values.length)];
  const deck = row => row.item.state === 'waiting' ? ['ask', 'portal'] : busy(row.item) ? robots.WORKING : robots.resting(row.model);
  const visible = row => open && !document.hidden && row.node.classList.contains('in-view') && !calm();
  function setLoop(row) {
    row.round = 1; row.rounds = roll([2, 3]); row.next = null;
  }
  function finishedCycle(row, event) {
    const clock = row.pose === 'coffee' && !robots.quadruped(row.model) ? 'crew-grip' : cycleClock[row.pose];
    if (event.animationName !== clock || row.bridge || !visible(row)) return;
    if (row.next?.failed) setLoop(row);
    if (row.round < row.rounds) row.round++;
    else if (row.next?.images) { void changeAction(row, row.next); return; }
    if (row.round === row.rounds && !row.next) row.next = robots.prepare(row, roll(deck(row)));
  }

  function detachProps(row) {
    if (!row.props) return;
    for (const effect of row.props) effect.cancel();
    row.props = null;
    row.gear.replaceChildren();
  }
  /** The sprite uses CSS pause rules. Keep only visible, loaded rows' prop tracks in memory. */
  function syncMotion(row) {
    const active = visible(row);
    if (row.bridge) {
      for (const effect of row.bridge.effects) {
        if (!active && effect.playState === 'running') effect.pause();
        else if (active && effect.playState === 'paused') effect.play();
      }
    } else if (!active) {
      row.next = null; row.stunt = null; detachProps(row);
    } else if (!row.props && !row.node.classList.contains('awaiting-robot')) {
      row.props = robots.attachProps(row);
    }
  }
  function clearBridge(row) {
    if (!row.bridge) return;
    for (const effect of row.bridge.effects) effect.cancel();
    row.bridge.layer.remove(); row.bridge = null;
    delete row.node.dataset.bridge;
    row.node.dataset.pose = row.pose;
  }
  /** Return to the same standing pose and breathe before each new action, including consecutive repeats. */
  async function changeAction(row, plan) {
    const bridge = row.bridge = { layer: el('span', 'turn-strip'), effects: [] };
    const [out, ready, into] = plan.images;
    for (const effect of row.props || []) { effect.pause(); effect.currentTime = 0; }
    try {
      const { stage, alignment, neutral } = robots.transition(row, () => visible(row));
      await stage('out', out, 9, 480, alignment(), neutral, true);
      if (row.bridge !== bridge) return;
      row.node.removeAttribute('data-pose');
      await stage('ready', ready, 12, 780, neutral, neutral);
      if (row.bridge !== bridge) return;
      if (row.stunt && row.item.state === 'running' && visible(row)) {
        await stunt(row, row.stunt);
        if (row.bridge !== bridge) return;
      }
      row.stunt = null;
      pose(row, plan.to, true);
      row.props = robots.attachProps(row);
      for (const effect of row.props) { effect.pause(); effect.currentTime = 0; }
      await stage('in', into, 9, 480, neutral, alignment());
    } catch (error) {
      if (error.name !== 'AbortError') console.warn('Robot transition failed', error.name);
    } finally {
      if (row.bridge === bridge) {
        clearBridge(row); setLoop(row);
        for (const effect of row.props || []) effect.play();
        syncMotion(row);
      }
    }
  }

  /** Robot, lane and state start together, so what the robot sends arrives when the state moves. */
  function pose(row, name, entering=false) {
    if (!entering) {
      clearBridge(row); row.stunt = null;
      if (row.pose === name) return;
    }
    detachProps(row);
    if (flight?.row === row) land();
    row.pose = name;
    const tone = row.item.app === 'workbench' ? 'bench' : row.item.app === 'workbuddy' ? 'buddy' : 'codex';
    row.robot.innerHTML = robots.robot(name, tone, row.model);
    row.lane.innerHTML = robots.lane(name);
    row.end.innerHTML = robots.end(name, tone, row.model);
    row.node.dataset.pose = name;
    loadStrips(row.node);
    if (!entering) setLoop(row);
  }
  /** What the robot does now. Of the poses that fit, the one fewest others have, so a list of eight is not all sleepers. */
  function settle(row) {
    if (row.item.state === 'waiting') return pose(row, 'ask');
    const fits = deck(row), used = name => [...rows.values()].filter(other => other !== row && other.pose === name).length, first = number(row.item.id) % fits.length;
    pose(row, [...fits.slice(first), ...fits.slice(0, first)].reduce((best, name) => used(name) < used(best) ? name : best));
  }
  function icon(app) {
    const holder = el('span', 'ai-app');
    if (app === 'workbench') { const image = el('img'); image.src = document.querySelector('.brand-icon')?.src || '/app-icon.png'; image.alt = ''; holder.append(image); }
    else if (app === 'workbuddy') holder.innerHTML = BUDDY; else {
      // Several icons sharing clip ids blink in WebKit when a row moves; the shape needs none.
      const mark = agentIcon('codex').querySelector('svg'); for (const part of mark.querySelectorAll('[clip-path]')) part.removeAttribute('clip-path');
      holder.append(mark); holder.classList.add('is-codex');
    }
    return holder;
  }
  function paint(row, item) {
    row.item = item; const { node } = row, state = item.state === 'running' ? t('Working') : item.state === 'waiting' ? t('Needs you') : t('Completed');
    node.classList.toggle('is-working', busy(item)); node.classList.toggle('is-asking', item.state === 'waiting');
    row.title.textContent = item.title; row.state.textContent = state;
    row.where.textContent = item.app === 'workbench' ? ['Workbench', item.via.map(name => VIA[name] || name).join(', ')].filter(Boolean).join(' · ') : t(OUTSIDE[item.app] || item.app); time(row);
  }
  function add(item) {
    const node = el('div', 'ai-row'); node.setAttribute('role', 'listitem');
    node.innerHTML = `<span class="ai-robot"></span><div class="ai-frame"><div class="ai-card"><div class="ai-text"><strong translate="no"></strong><small><span class="ai-where" translate="no"></span></small></div><div class="ai-lane" translate="no" aria-hidden="true"></div><div class="ai-state"><span class="ai-spot"><span class="ai-mark"><i class="ai-hit"></i><svg class="ai-check" viewBox="0 0 24 24" aria-hidden="true">${BOLT}</svg><span class="ai-word"></span></span><span class="ai-end" translate="no" aria-hidden="true"></span></span><small></small></div><div class="ai-sweep"></div></div></div>`;
    const row = { node, model: robots.robotFor(item.id), robot: node.querySelector('.ai-robot'), lane: node.querySelector('.ai-lane'), end: node.querySelector('.ai-end'), mark: node.querySelector('.ai-mark'), title: node.querySelector('.ai-text strong'), where: node.querySelector('.ai-where'), state: node.querySelector('.ai-word'), time: node.querySelector('.ai-state small') };
    row.gear = el('span', 'hand-props'); row.gear.setAttribute('aria-hidden','true'); node.append(row.gear);
    cards.set(node, row);
    row.robot.addEventListener('animationiteration', event => finishedCycle(row, event));
    row.where.before(icon(item.app)); rows.set(item.id, row); paint(row, item); settle(row); watch(node); return row;
  }

  function count(which, value) {
    const box = $(`[data-count="${which}"] strong`), old = box.lastElementChild; if (old?.textContent === String(value)) return;
    const next = el('span', '', value); box.append(next); if (!old) return;
    const up = value > Number(old.textContent) ? 1 : -1; for (const other of [...box.children].slice(0, -1)) { other.classList.add('is-old'); move(other, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${-100 * up}%)`, opacity: 0 }], { duration: 520, fill: 'forwards' }).onfinish = () => other.remove(); }
    move(next, [{ transform: `translateY(${100 * up}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520 });
  }
  function working(n) {
    count('running', n);
    const scene = $('[data-count="running"] .ai-scene'), name = n ? 'type' : 'ready';
    if (scene.dataset.pose === name) return;
    scene.dataset.pose = name;
    scene.innerHTML = `${robots.robot(name, 'hero', 'ox')}<div class="ai-lane">${n ? robots.lane(name) : ''}</div>`;
    loadStrips($('.ai-sky'));
  }

  /** Rows glide to their new places; new ones drop in on top, those past the eighth fade out. */
  function arrange(items, done = new Set()) {
    if (flight && items.findIndex(item => item.id === flight.row.item.id) !== [...$('.ai-rows').children].indexOf(flight.row.node)) land();
    const list = $('.ai-rows'), before = new Map([...rows.values()].map(row => [row, row.node.isConnected ? row.node.getBoundingClientRect().top : null])), top = list.getBoundingClientRect().top, wanted = new Set(items.map(item => item.id));
    for (const [id, row] of rows) if (!wanted.has(id)) {
      if (flight?.row === row) land();
      clearBridge(row); detachProps(row); cards.delete(row.node); observer?.unobserve(row.node); row.node.classList.remove('in-view');
      rows.delete(id); if (!shown) { row.node.remove(); continue; }
      row.node.style.top = `${before.get(row) - top}px`; row.node.classList.add('is-leaving'); move(row.node, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(30px) scale(.94)' }], { duration: 480, fill: 'forwards' }).onfinish = () => row.node.remove();
    }
    for (const item of items) { let row = rows.get(item.id); if (!row) row = add(item); else if (!done.has(item.id)) { const was = row.item.state; paint(row, item); if (was !== item.state) settle(row); } }
    // A row that is already in place is not touched: moving it would start its animations over.
    let place = list.firstElementChild; const skip = () => { while (place?.classList.contains('is-leaving')) place = place.nextElementSibling; };
    for (const item of items) { const { node } = rows.get(item.id); skip(); if (place === node) place = node.nextElementSibling; else list.insertBefore(node, place); }
    if (!shown) return;
    for (const item of items) {
      const row = rows.get(item.id), from = before.get(row), to = row.node.getBoundingClientRect().top, lead = done.has(item.id);
      if (from == null) { move(row.node, [{ opacity: 0, transform: 'translateY(-34px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 640 }); continue; }
      if (Math.abs(from - to) < 1) continue;
      row.node.style.zIndex = lead ? 2 : 1;
      move(row.node, lead ? [{ transform: `translateY(${from - to}px)` }, { transform: `translateY(${(from - to) / 2}px) scale(1.035)`, offset: .42 }, { transform: 'none' }] : [{ transform: `translateY(${from - to}px)` }, { transform: 'none' }], { duration: lead ? 840 : 640 }).onfinish = () => { row.node.style.zIndex = ''; };
    }
  }

  const middle = node => { const a = node.getBoundingClientRect(), b = $('.ai-sparks').getBoundingClientRect(); return [a.left - b.left + a.width / 2, a.top - b.top + a.height / 2]; };
  function spark(x, y, size, color, frames, options) {
    const dot = el('i'); dot.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px;background:${color}`; $('.ai-sparks').append(dot);
    move(dot, frames, { fill: 'both', ...options }).onfinish = () => dot.remove();
  }
  function burst([x, y]) {
    for (let i = 0; i < 16; i++) {
      const angle = i / 16 * 2 * Math.PI + .2, far = 34 + i % 3 * 13, dx = Math.cos(angle) * far, dy = Math.sin(angle) * far;
      spark(x, y, 3.4 + i % 3 * 1.5, ['#23c08c', '#ffb877', '#59d8ff', '#7b88f5'][i % 4], [{ transform: 'scale(.4)', opacity: 1 }, { transform: `translate(${dx}px,${dy}px)`, opacity: 1, offset: .5 }, { transform: `translate(${dx * 1.25}px,${dy * 1.25 + 12}px) scale(0)`, opacity: 0 }], { duration: 900 });
    }
  }
  function fly([x, y], [u, v]) {
    const path = Array.from({ length: 15 }, (_, k) => ({ transform: `translate(${(u - x) * k / 14 - 50 * Math.sin(k / 14 * Math.PI)}px,${(v - y) * k / 14}px)`, opacity: k > 13 ? 0 : 1 }));
    for (let i = 0; i < 8; i++) spark(x, y, 10 - i, i ? `rgb(125 245 204 / ${84 - i * 10}%)` : '#d9fff0', path, { duration: 680, delay: i * 24, easing: 'cubic-bezier(.5,0,.4,1)' });
  }
  /** A session that has just finished: its robot throws the check over, the state turns where it lands, and the robot jumps for joy. */
  async function cheer(row, item) {
    const done = () => { paint(row, item); pose(row, 'cheer'); }; if (calm()) return done();
    pose(row, 'throw');
    const [x, y] = middle(row.robot), [u, v] = middle(row.mark), origin = robots.quadruped(row.model) ? [x + 43, y + 4] : [x + 30, y - 5], check = el('i', 'ai-thrown'), at = (dx, dy, rest) => ({ transform: `translate(${dx}px,${dy}px) ${rest}` });
    check.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">${BOLT}</svg>`;
    check.style.cssText = `left:${origin[0] - 13}px;top:${origin[1] - 13}px;width:26px;height:26px`; $('.ai-sparks').append(check);
    const way = Array.from({ length: 11 }, (_, k) => ({ ...at((u - origin[0]) * k / 10, (v - origin[1]) * k / 10 - 30 * Math.sin(k / 10 * Math.PI), `rotate(${72 * k}deg) scale(${1.15 - k * .03})`), offset: .55 + k * .045 }));
    move(check, [at(4, 24, 'scale(0)'), { ...at(1, 25, 'rotate(-30deg) scale(1.15)'), offset: .42 }, ...way], { duration: 900, easing: 'linear', fill: 'both' });
    await wait(900); check.remove(); done(); burst(middle(row.mark));
    move(row.mark, [{ transform: 'scale(.4) rotate(-14deg)' }, { transform: 'scale(1.35) rotate(5deg)', offset: .4 }, { transform: 'scale(.94)', offset: .7 }, { transform: 'none' }], { duration: 620 });
    move(row.node.querySelector('.ai-hit'), [{ opacity: .8, transform: 'scale(.8)' }, { opacity: 0, transform: 'scale(1.5,2.4)' }], { duration: 700 });
    // The new ground spreads from the state back to the robot.
    move(row.node.querySelector('.ai-sweep'), [{ transform: 'translateX(110%)' }, { transform: 'translateX(-110%)' }], { duration: 800, easing: 'ease-out' });
  }
  /** Shows the latest answer; one that comes while something still plays is shown after it. */
  async function play() {
    while (latest) {
      const { items: all, running, doneToday, now } = latest, items = all.slice(0, SIZE); latest = null; empty(items.length ? '' : t('No sessions yet'));
      const ended = shown && open && !document.hidden ? items.filter(item => !busy(item) && rows.has(item.id) && busy(rows.get(item.id).item) && Date.parse(now) - Date.parse(item.endedAt) < NEWS) : [], done = new Set(ended.map(item => item.id));
      await Promise.all(ended.map(item => cheer(rows.get(item.id), item)));
      working(running);
      if (ended.length && !calm()) {
        await wait(750); const moon = $('[data-count="done"] .ai-scene'); for (const item of ended) fly(middle(rows.get(item.id).mark), middle(moon));
        await wait(600); count('done', doneToday); move(moon, [{ transform: 'none' }, { transform: 'scale(1.16)', offset: .35 }, { transform: 'none' }], { duration: 760 }); await wait(220);
      } else count('done', doneToday);
      arrange(items, done); shown = true;
      if (ended.length) { if (!calm()) await wait(950); for (const item of ended) { const row = rows.get(item.id); if (row && !busy(row.item)) settle(row); } }
    }
  }

  button.addEventListener('click', () => { void show().catch(error => onError(error.message)); });
  renderEntry();
  return { update, close, isOpen: () => open };
}
