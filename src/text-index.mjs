import { DatabaseSync } from 'node:sqlite';
import OpenCC from 'opencc-js';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const HAN = /\p{Script=Han}/u;

/**
 * A rebuildable full-text index in its own SQLite file (FTS5 with the trigram tokenizer, which Node's built-in SQLite has).
 * Each document has a stable `ref`, a `scope` searches are limited to, a `kind`, a time `at` (newest first) and optional
 * `run`/`extra` data. Text is stored folded to Simplified Chinese, with the original appended when that differs, so a search in
 * either script finds it. A term of three characters or more uses the index; a shorter one (a two-character Chinese word) is
 * matched by scanning only the documents of its scope. Matching is case-insensitive. The index only narrows candidates:
 * callers read the real records and check them again, so a stale entry costs a lookup, never a wrong answer.
 */
export class TextIndex {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL DEFAULT '', run TEXT, extra TEXT, flag INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS docs_scope ON docs(scope, at);
      CREATE INDEX IF NOT EXISTS docs_run ON docs(run) WHERE run IS NOT NULL;
      CREATE INDEX IF NOT EXISTS docs_flag ON docs(scope) WHERE flag=1;
      CREATE VIRTUAL TABLE IF NOT EXISTS body USING fts5(text, tokenize='trigram');
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS pending(ref TEXT PRIMARY KEY);`);
    this.statements = {
      find: this.db.prepare('SELECT id FROM docs WHERE ref=?'),
      insert: this.db.prepare('INSERT INTO docs(ref,scope,kind,at,run,extra,flag) VALUES(?,?,?,?,?,?,?)'),
      update: this.db.prepare('UPDATE docs SET scope=?,kind=?,at=?,run=?,extra=?,flag=? WHERE id=?'),
      flagged: this.db.prepare('SELECT ref,kind,at,run,extra FROM docs WHERE scope=? AND flag=1'),
      clearBody: this.db.prepare('DELETE FROM body WHERE rowid=?'),
      putBody: this.db.prepare('INSERT INTO body(rowid,text) VALUES(?,?)'),
      removeDoc: this.db.prepare('DELETE FROM docs WHERE id=?'),
      byRun: this.db.prepare('SELECT id FROM docs WHERE run=?'),
      getMeta: this.db.prepare('SELECT value FROM meta WHERE key=?'),
      setMeta: this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
      mark: this.db.prepare('INSERT OR IGNORE INTO pending(ref) VALUES(?)'),
      takePending: this.db.prepare('SELECT ref FROM pending LIMIT ?'),
      done: this.db.prepare('DELETE FROM pending WHERE ref=?'),
      pendingCount: this.db.prepare('SELECT COUNT(*) AS n FROM pending')
    };
  }

  /** Writes several changes at once (one transaction). */
  batch(fn) {
    this.db.exec('BEGIN');
    try { const value = fn(); this.db.exec('COMMIT'); return value; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** `flag` marks a document whose text was cut for the index: callers always check those against the real record. */
  put(ref, { scope, kind, at = '', run = null, extra = null, text = '', flag = false }) {
    const body = indexText(text);
    if (!body.trim()) { this.remove(ref); return; }
    const found = this.statements.find.get(ref);
    const extraText = extra == null ? null : JSON.stringify(extra);
    let id;
    if (found) { id = found.id; this.statements.update.run(scope, kind, String(at || ''), run, extraText, flag ? 1 : 0, id); this.statements.clearBody.run(id); }
    else id = Number(this.statements.insert.run(ref, scope, kind, String(at || ''), run, extraText, flag ? 1 : 0).lastInsertRowid);
    this.statements.putBody.run(id, body);
  }

  remove(ref) {
    const found = this.statements.find.get(ref);
    if (!found) return;
    this.statements.clearBody.run(found.id); this.statements.removeDoc.run(found.id);
  }

  /** Every document tied to a run (its steps), e.g. when the run itself is gone. */
  removeRun(run) { for (const { id } of this.statements.byRun.all(run)) { this.statements.clearBody.run(id); this.statements.removeDoc.run(id); } }

  meta(key, value) {
    if (value === undefined) return this.statements.getMeta.get(key)?.value ?? null;
    this.statements.setMeta.run(key, String(value));
    return value;
  }

  /** A small durable queue of refs to (re)index, so a change survives a restart before it was indexed. */
  mark(ref) { this.statements.mark.run(ref); }
  pending(limit) { return this.statements.takePending.all(limit).map(row => row.ref); }
  done(ref) { this.statements.done.run(ref); }
  pendingCount() { return this.statements.pendingCount.get().n; }

  /**
   * Documents of one scope (or of `scopes`) whose text contains the query (as one phrase), newest first: [{ref, kind, at, run, extra}]. At most
   * `limit`; `full` says whether that limit was reached (the caller may then fall back to a full scan).
   */
  search({ query, scope, scopes = null, kinds = null, limit = 5000, from = null, to = null }) {
    const variants = queryVariants(query);
    const scopeList = scopes || [scope];
    if (!variants.length || !scopeList.length) return { hits: [], full: false };
    const kindList = kinds?.length ? kinds : null, seen = new Map();
    // Optional time bounds on `at` (ISO strings compare in time order).
    const where = `d.scope IN (${scopeList.map(() => '?').join(',')})${kindList ? ` AND d.kind IN (${kindList.map(() => '?').join(',')})` : ''}${from ? ' AND d.at>=?' : ''}${to ? ' AND d.at<=?' : ''}`;
    const params = [...scopeList, ...(kindList || []), ...(from ? [from] : []), ...(to ? [to] : [])];
    for (const variant of variants) {
      // The full-text index answers first (a subquery SQLite cannot turn inside out); a short term is checked only against
      // the documents of this scope, each looked up by rowid.
      const rows = [...variant].length >= 3
        ? this.db.prepare(`SELECT d.ref,d.kind,d.at,d.run,d.extra FROM docs d WHERE d.id IN (SELECT rowid FROM body WHERE body MATCH ?) AND ${where} ORDER BY d.at DESC LIMIT ?`)
          .all(`"${variant.replace(/"/g, '""')}"`, ...params, limit)
        : this.db.prepare(`SELECT d.ref,d.kind,d.at,d.run,d.extra FROM docs d WHERE ${where} AND (SELECT text FROM body WHERE rowid=d.id) LIKE ? ESCAPE '\\' ORDER BY d.at DESC LIMIT ?`)
          .all(...params, `%${variant.replace(/[\\%_]/g, '\\$&')}%`, limit);
      for (const row of rows) if (!seen.has(row.ref)) seen.set(row.ref, { ...row, extra: row.extra ? JSON.parse(row.extra) : null });
    }
    const hits = [...seen.values()].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { hits: hits.slice(0, limit), full: hits.length >= limit };
  }

  /** One SQL condition matching any query variant (index for 3+ characters, a per-document check for shorter ones). */
  #matchClause(variants) {
    const parts = [], params = [];
    for (const variant of variants) {
      if ([...variant].length >= 3) { parts.push('d.id IN (SELECT rowid FROM body WHERE body MATCH ?)'); params.push(`"${variant.replace(/"/g, '""')}"`); }
      else { parts.push("(SELECT text FROM body WHERE rowid=d.id) LIKE ? ESCAPE '\\'"); params.push(`%${variant.replace(/[\\%_]/g, '\\$&')}%`); }
    }
    return { clause: `(${parts.join(' OR ')})`, params };
  }

  /** Matching documents counted per `run` (newest hit first), at most `limit` groups; `more` says there were others. */
  groups({ query, scopes, limit = 30 }) {
    const variants = queryVariants(query);
    if (!variants.length || !scopes?.length) return { groups: [], more: false };
    const { clause, params } = this.#matchClause(variants);
    const rows = this.db.prepare(`SELECT d.run AS run, COUNT(*) AS count, MAX(d.at) AS last FROM docs d WHERE d.scope IN (${scopes.map(() => '?').join(',')}) AND ${clause} GROUP BY d.run ORDER BY last DESC LIMIT ?`)
      .all(...scopes, ...params, limit + 1);
    return { groups: rows.slice(0, limit), more: rows.length > limit };
  }

  /** The newest matching documents of one scope. */
  hits({ query, scope, limit = 200 }) {
    const variants = queryVariants(query);
    if (!variants.length) return [];
    const { clause, params } = this.#matchClause(variants);
    return this.db.prepare(`SELECT d.ref,d.kind,d.at,d.extra FROM docs d WHERE d.scope=? AND ${clause} ORDER BY d.at DESC LIMIT ?`).all(scope, ...params, limit)
      .map(row => ({ ...row, extra: row.extra ? JSON.parse(row.extra) : null }));
  }

  /** Documents of a scope whose text was cut for the index. */
  flagged(scope) { return this.statements.flagged.all(scope).map(row => ({ ...row, extra: row.extra ? JSON.parse(row.extra) : null })); }

  close() { this.db.close(); }
}

/** Stored form: lower-cased, Han folded to Simplified, with the original added when folding changed it. */
export function indexText(text) {
  const value = String(text || '').replace(/\0/g, '').toLocaleLowerCase('zh');
  if (!HAN.test(value)) return value;
  const folded = toSimplified(value);
  return folded === value ? value : `${folded}\n${value}`;
}

/** The forms a query is looked up in: as written (a literal match) and folded to Simplified (stored text is folded too). */
export function queryVariants(query) {
  const value = String(query || '').replace(/\0/g, '').trim().toLocaleLowerCase('zh');
  if (!value) return [];
  return [...new Set(HAN.test(value) ? [value, toSimplified(value)] : [value])];
}
