import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

/**
 * AI sessions the person runs outside Workbench on this device: the Codex app or CLI, and WorkBuddy. Read only when a page
 * asks. A pass looks at file times first and then reads only what matters: the head of a file once, and its end back to
 * the newest line that starts or ends a turn. A file that has not changed is not opened again.
 */
const KB = 1024, HEAD = 16 * KB, CHUNK = 256 * KB, LOOKBACK = 16 * KB * KB, LINE_HEAD = 512, CACHE = 400, PASS = 64 * KB * KB;
/** A turn whose file has been silent this long is no longer counted as working: its app was closed or stopped. */
const SILENT = 30 * 60_000;
/** Workbench's own clients, and scripts that call `codex exec`: not sessions of the person. */
const NOT_THEIRS = new Set(['agent_collaboration_worker', 'agent_workbench_probe', 'codex_exec']);
const markers = list => list.map(([text, ends]) => ({ text: Buffer.from(text), ends }));
const isoOf = line => { const at = Date.parse(/"timestamp":"([^"]{10,40})"/.exec(line)?.[1] || ''); return Number.isFinite(at) ? at : null; };
const msOf = line => Number(/"timestamp":(\d{10,16})[,}]/.exec(line)?.[1]) || null;
const SOURCES = {
  codex: { root: env => join(env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'), depth: 3, at: isoOf,
    marks: markers([['"type":"task_started"', false], ['"type":"task_complete"', true], ['"type":"turn_aborted"', true]]) },
  workbuddy: { root: env => join(env.WORKBUDDY_HOME || join(homedir(), '.workbuddy'), 'projects'), depth: 1, at: msOf,
    marks: markers([['"type":"message","role":"user"', false], ['"type":"acp-terminal-state"', true]]) },
};
const files = new Map(); let bytes = 0, names = { stamp: '', titles: new Map() };

async function read(handle, from, to) {
  const buffer = Buffer.allocUnsafe(Math.max(0, to - from)); let done = 0;
  while (done < buffer.length) { const { bytesRead } = await handle.read(buffer, done, buffer.length - done, from + done); if (!bytesRead) break; done += bytesRead; }
  bytes += done; return buffer.subarray(0, done);
}
const oneLine = text => String(text || '').replace(/<[^>]{1,60}>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** Who made a Codex session, from the first line of its file. null: Workbench's own, a helper of another session, or unreadable. */
function identifyCodex(path, head) {
  const first = head.toString('utf8').split('\n', 1)[0], field = name => new RegExp(`"${name}":"([^"]*)"`).exec(first)?.[1] || '';
  const id = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(path)?.[1], maker = field('originator');
  if (!id || !first.includes('"session_meta"') || NOT_THEIRS.has(maker) || field('thread_source') === 'subagent' || /"source":\{"subagent"/.test(first)) return null;
  return { id, app: maker === 'Codex Desktop' ? 'codex-desktop' : 'codex-cli', title: basename(field('cwd').replaceAll('\\\\', '/')) };
}

/** The newest of the marks in a stretch of the file: its time, whether it ends a turn, and where its line starts. */
function newestMark(marks, at, buffer) {
  for (let end = buffer.length; end > 0;) {
    let found = -1, ends = false;
    for (const mark of marks) { const i = buffer.lastIndexOf(mark.text, end - 1); if (i > found) { found = i; ends = mark.ends; } }
    if (found < 0) return null;
    const line = buffer.lastIndexOf(10, found) + 1, time = found - line < LINE_HEAD ? at(buffer.toString('latin1', line, line + LINE_HEAD)) : null;
    if (time) return { at: time, ends, line };
    end = found;
  }
  return null;
}
/** Backwards from the end of the file to `floor`, a piece at a time; pieces overlap, so a line cut by one is whole in the next. */
async function findMark(marks, at, handle, size, floor) {
  for (let to = size; to > floor;) {
    const from = Math.max(floor, to - CHUNK), mark = newestMark(marks, at, await read(handle, from, Math.min(size, to + LINE_HEAD * 2)));
    if (mark) return { ...mark, line: from + mark.line };
    to = from;
  }
  return null;
}
/** The question in a WorkBuddy user line, as plain text. */
async function askedIn(handle, line, size) {
  const text = (await read(handle, line, Math.min(size, line + 64 * KB))).toString('utf8').split('\n', 1)[0], raw = /<user_query>([\s\S]*?)(?:<\/user_query>|$)/.exec(text)?.[1] ?? /"text":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? '';
  try { return oneLine(JSON.parse(`"${raw}"`)); } catch { return oneLine(raw.replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1')); }
}
/** What a changed file says now. Only what was added since the last look is read, up to the look-back. */
async function look(name, path, size, prior) {
  const source = SOURCES[name], handle = await open(path, 'r');
  try {
    if (prior && size < prior.size) prior = null;
    const head = !prior && name === 'codex' ? await read(handle, 0, Math.min(size, HEAD)) : null;
    if (head && head.length < HEAD && !head.includes(10)) return null; // Its first line is still being written.
    const who = prior ? prior.who : head ? identifyCodex(path, head) : { id: basename(path, '.jsonl'), app: name, title: '' };
    if (!who) return { who };
    const looked = prior ? Math.max(0, prior.size - LINE_HEAD * 2) : 0, floor = Math.max(looked, size - LOOKBACK);
    const mark = await findMark(source.marks, source.at, handle, size, floor);
    // Everything new was read: what was known still holds. Otherwise a turn longer than the look-back works, its start unknown.
    const turn = mark || (floor === looked ? prior?.turn || null : { at: null, ends: false });
    if (name !== 'workbuddy') return { who, turn };
    const asked = mark && !mark.ends ? mark : await findMark(source.marks.filter(m => !m.ends), source.at, handle, mark ? mark.line : size, floor);
    return { who: asked ? { ...who, title: await askedIn(handle, asked.line, size) || who.title } : who, turn };
  } finally { await handle.close(); }
}

async function codexTitles(env) {
  const path = join(env.CODEX_HOME || join(homedir(), '.codex'), 'session_index.jsonl');
  let info; try { info = await stat(path); } catch { return names.titles; }
  const stamp = `${path}:${info.size}:${info.mtimeMs}`; if (stamp === names.stamp) return names.titles;
  const handle = await open(path, 'r');
  try {
    const titles = new Map();
    for (const line of (await read(handle, Math.max(0, info.size - 1024 * KB), info.size)).toString('utf8').split('\n')) {
      try { const row = JSON.parse(line); if (row.id && row.thread_name) titles.set(row.id, oneLine(row.thread_name)); } catch { /* cut or empty line */ }
    }
    names = { stamp, titles };
  } finally { await handle.close(); }
  return names.titles;
}

async function list(root, depth) {
  let entries; try { entries = await readdir(root, { withFileTypes: true }); } catch { return []; }
  const found = (await Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith('.jsonl')).map(async ({ name }) => {
    const path = join(root, name); try { const { size, mtimeMs } = await stat(path); return { path, size, mtimeMs }; } catch { return null; }
  }))).filter(Boolean);
  // One folder after another: thousands of files at once would hold up the device's other work.
  if (depth) for (const entry of entries) if (entry.isDirectory()) found.push(...await list(join(root, entry.name), depth - 1));
  return found;
}

/** Everything changed since `since`, and the newest `limit` sessions in any case. */
export async function outsideSessions({ env = process.env, since = 0, limit = 8, now = Date.now() } = {}) {
  const all = (await Promise.all(Object.entries(SOURCES).map(async ([name, source]) => (await list(source.root(env), source.depth)).map(file => ({ ...file, name }))))).flat()
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const items = [], before = bytes; let titles = null, looked = 0;
  for (const file of all) {
    if (items.length >= limit && file.mtimeMs < since || items.length >= 60 || looked++ >= 200) break;
    let known = files.get(file.path);
    if (!known || known.size !== file.size || known.mtimeMs !== file.mtimeMs) {
      // A growing file of Workbench's own stays skipped without being opened.
      const own = known?.who === null && file.size >= known.size;
      if (!own && bytes - before > PASS) continue; // Enough read for one pass; the next one goes on from here.
      let seen; try { seen = own ? known : await look(file.name, file.path, file.size, known); } catch { continue; }
      if (!seen) continue;
      known = { ...seen, size: file.size, mtimeMs: file.mtimeMs };
      files.delete(file.path); files.set(file.path, known); if (files.size > CACHE) files.delete(files.keys().next().value);
    }
    if (!known.who || !known.turn) continue;
    if (file.name === 'codex') titles ||= await codexTitles(env);
    const { id, app, title } = known.who, silent = now - file.mtimeMs > SILENT, running = !known.turn.ends && !silent;
    items.push({ id, app, title: (file.name === 'codex' && titles.get(id)) || title || id.slice(0, 8),
      startedAt: running && known.turn.at ? new Date(known.turn.at).toISOString() : null,
      endedAt: running ? null : new Date(known.turn.ends ? known.turn.at : file.mtimeMs).toISOString() });
  }
  return { items };
}
