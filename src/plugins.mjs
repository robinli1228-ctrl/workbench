import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { lookup as systemLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tr } from './i18n.mjs';

/**
 * Plugins the owner adds in Settings → Plugins. One kind today: `mcp`, a remote MCP server over HTTP. Roles reach its tools
 * with `wb plugin`; Home makes every call, so the address and token stay in Home's private files and no CLI or device needs a
 * setup of its own. Nothing runs between calls, and without a plugin roles are told nothing.
 */
const PROTOCOL = '2025-06-18', CONNECT_MS = 15000, CALL_MS = 50000, REPLY_BYTES = 4 * 1024 * 1024, TEXT_LIMIT = 200000;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u, PURPOSE_LIMIT = 300, TOOL_LIMIT = 100, FRESH_MS = 600000;
const credentialId = id => `plugin-${id}`;
/** An error of a server that did answer, as opposed to one that could not be reached. */
const answered = text => Object.assign(new Error(text), { answered: true });
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const clip = (value, limit) => { const text = String(value ?? '').trim(); return text.length > limit ? `${text.slice(0, limit)}…` : text; };
const oneLine = (value, limit) => clip(String(value ?? '').replace(/\s+/g, ' '), limit);

/** The configuration as MCP clients write it: {"mcpServers":{"name":{"url","headers"}}}, with or without the outer key. */
export function parseMcpConfig(text) {
  let value;
  try { value = JSON.parse(String(text || '')); } catch { throw new Error(tr('plugins.configInvalid')); }
  const servers = plain(value?.mcpServers) ? value.mcpServers : value;
  if (!plain(servers)) throw new Error(tr('plugins.configInvalid'));
  const entries = Object.entries(servers);
  if (entries.length !== 1 || !plain(entries[0][1])) throw new Error(tr('plugins.configOne'));
  const [name, server] = entries[0];
  if (!NAME.test(name)) throw new Error(tr('plugins.nameInvalid'));
  if (server.command !== undefined || !server.url) throw new Error(tr('plugins.httpOnly'));
  let url;
  try { url = new URL(server.url); } catch { throw new Error(tr('plugins.configInvalid')); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(tr('plugins.httpOnly'));
  const headers = server.headers ?? {};
  if (!plain(headers) || Object.keys(headers).length > 20 || Object.entries(headers).some(([key, item]) => !/^[A-Za-z0-9-]{1,100}$/.test(key) || typeof item !== 'string' || !item || item.length > 4096 || /[^\x20-\x7e]/.test(item)))
    throw new Error(tr('plugins.headersInvalid'));
  return { name, url: url.href, headers };
}

/**
 * How a name is looked up. A tailnet name (….ts.net) is asked of Tailscale's own resolver first: the system one does not know it
 * on a device that keeps its own DNS. Any other name, and one Tailscale does not know, goes to the system.
 */
export function pluginLookup(resolve4 = tailnetAddresses, system = systemLookup) {
  return (host, options, done) => {
    if (!/\.ts\.net\.?$/i.test(host)) return system(host, options, done);
    resolve4(host).then(list => list.map(address => ({ address, family: 4 })), () => []).then(list => {
      if (!list.length) return system(host, options, done);
      return options.all ? done(null, list) : done(null, list[0].address, 4);
    });
  };
}
async function tailnetAddresses(host) {
  const resolver = new Resolver({ timeout: 1500, tries: 2 });
  resolver.setServers(['100.100.100.100']);
  return resolver.resolve4(host);
}

/** The JSON-RPC answer to one request, from a plain JSON body or an event stream; the stream is left once the answer is in. */
async function readReply(response, id) {
  const events = (response.headers['content-type'] || '').includes('text/event-stream'), decoder = new TextDecoder();
  let size = 0, text = '';
  const answer = data => { let message; try { message = JSON.parse(data); } catch { return null; } return (Array.isArray(message) ? message : [message]).find(item => item?.id === id && (item.result !== undefined || item.error)) || null; };
  for await (const chunk of response) {
    size += chunk.length;
    if (size > REPLY_BYTES) throw answered(tr('plugins.replyTooLarge'));
    text += decoder.decode(chunk, { stream: true });
    if (!events) continue;
    const blocks = text.split(/\r?\n\r?\n/); text = blocks.pop();
    for (const block of blocks) {
      const found = answer(block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n'));
      if (found) return found;
    }
  }
  const found = answer(events ? text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n') : text);
  if (!found) throw answered(tr('plugins.replyInvalid'));
  return found;
}

/** One MCP server over HTTP. The connection (protocol version, session) is made on first use and again when the server forgot it. */
export class McpClient {
  constructor({ url, headers }, { lookup = pluginLookup(), version = '0' } = {}) { Object.assign(this, { url: new URL(url), headers, lookup, version }); this.next = 0; this.connection = null; }

  /** Sends one message. A redirect is an error: following it would carry the token to another address. */
  async #post(message, signal, connection) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    const response = await new Promise((resolve, reject) => {
      const request = (this.url.protocol === 'https:' ? httpsRequest : httpRequest)(this.url, { method: 'POST', agent: false, signal, lookup: this.lookup,
        headers: { ...this.headers, 'Content-Type': 'application/json', 'Content-Length': body.length, Accept: 'application/json, text/event-stream',
          ...(connection ? { 'MCP-Protocol-Version': connection.protocol, ...(connection.session ? { 'Mcp-Session-Id': connection.session } : {}) } : {}) } }, resolve);
      request.on('error', reject); request.end(body);
    });
    // Whoever reads the answer sees its errors; one that comes after the reading is done concerns nobody.
    response.on('error', () => {});
    if (response.statusCode >= 200 && response.statusCode < 300) return response;
    response.destroy();
    throw Object.assign(new Error([401, 403].includes(response.statusCode) ? tr('plugins.refused') : tr('plugins.httpStatus', { status: response.statusCode })), { status: response.statusCode, answered: true });
  }
  /** Runs one exchange within its time and names what went wrong in the owner's words. */
  async #exchange(ms, run) {
    const signal = AbortSignal.timeout(ms);
    try { return await run(signal); }
    catch (error) {
      if (signal.aborted) throw new Error(tr('plugins.timedOut'));
      throw error.answered ? error : new Error(tr('plugins.unreachable', { reason: error.code || error.message }));
    }
  }
  #request(method, params, ms, connection) {
    return this.#exchange(ms, async signal => {
      const id = ++this.next, response = await this.#post({ id, method, params }, signal, connection), reply = await readReply(response, id);
      if (reply.error) throw answered(tr('plugins.serverError', { reason: oneLine(reply.error.message, 500) || reply.error.code }));
      return { result: reply.result, response };
    });
  }
  async #connect() {
    const { result, response } = await this.#request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'agent-workbench', version: this.version } }, CONNECT_MS, null);
    const connection = { protocol: String(result.protocolVersion || PROTOCOL), session: response.headers['mcp-session-id'] || null, server: result };
    await this.#exchange(CONNECT_MS, async signal => { (await this.#post({ method: 'notifications/initialized' }, signal, connection)).destroy(); });
    return connection;
  }
  async open() {
    this.connection ||= this.#connect().catch(error => { this.connection = null; throw error; });
    return this.connection;
  }
  async request(method, params, ms = CALL_MS) {
    const connection = await this.open();
    try { return (await this.#request(method, params, ms, connection)).result; }
    catch (error) {
      // 404 on a session: the server ended it and ran nothing, so the same request goes out again on a new one.
      if (error.status !== 404 || !connection.session) throw error;
      this.connection = null;
      return (await this.#request(method, params, ms, await this.open())).result;
    }
  }
  /** What the server says about itself and every tool it offers. */
  async describe() {
    const { server } = await this.open(), tools = [];
    let cursor;
    do {
      const page = await this.request('tools/list', cursor ? { cursor } : {}, CONNECT_MS);
      for (const tool of Array.isArray(page.tools) ? page.tools : []) if (typeof tool?.name === 'string' && /^[A-Za-z0-9_./-]{1,128}$/.test(tool.name))
        tools.push({ name: tool.name, description: clip(tool.description || tool.title, 4000), inputSchema: plain(tool.inputSchema) ? tool.inputSchema : { type: 'object' }, readOnly: tool.annotations?.readOnlyHint === true });
      cursor = typeof page.nextCursor === 'string' && page.nextCursor && tools.length < TOOL_LIMIT ? page.nextCursor : null;
    } while (cursor);
    return { title: oneLine(server.serverInfo?.title || server.serverInfo?.name, 80), instructions: clip(server.instructions, 4000), tools: tools.slice(0, TOOL_LIMIT) };
  }
}

/** One line per parameter: name, type or choices, whether it is required, and the server's words. */
function parameters(schema) {
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const kind = item => Array.isArray(item?.enum) ? item.enum.join('|') : item?.type === 'array' ? `[${kind(item.items) || 'any'}]` : Array.isArray(item?.type) ? item.type.join('|') : item?.type || '';
  return Object.entries(plain(schema.properties) ? schema.properties : {}).map(([name, item]) => `    ${name}${required.has(name) ? '*' : ''} ${kind(item)}${item?.description ? `  ${oneLine(item.description, 600)}` : ''}`);
}

/** Text as it is; a structured answer without text as JSON; pictures and other data only named, since roles read text here. */
function resultText(result) {
  const parts = (Array.isArray(result?.content) ? result.content : []).map(item => item?.type === 'text' ? String(item.text ?? '')
    : item?.type === 'resource' && typeof item.resource?.text === 'string' ? item.resource.text
    : item?.type === 'resource_link' ? String(item.uri || '') : tr('plugins.contentOmitted', { type: item?.mimeType || item?.type || '?' }));
  const text = parts.join('\n') || (result?.structuredContent !== undefined ? JSON.stringify(result.structuredContent, null, 2) : '');
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n${tr('plugins.textCut', { limit: TEXT_LIMIT })}` : text;
}

export class Plugins {
  constructor({ db, credentials, lookup, version = '0', now = () => new Date() }) { Object.assign(this, { db, credentials, lookup, version, now }); this.clients = new Map(); this.writing = Promise.resolve(); }

  #all() { return this.db.list('plugins').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))); }
  #get(id) { const plugin = this.db.get('plugins', id); if (!plugin) throw new Error(tr('plugins.notFound')); return plugin; }
  #view({ id, kind, name, title, purpose, enabled, host, tools, checkedAt, error }) {
    return { id, kind, name, title, purpose, enabled, host, tools: tools.map(({ name: tool, description, readOnly }) => ({ name: tool, description, readOnly })), checkedAt, error: error || null };
  }
  async #client(plugin) {
    if (!this.clients.has(plugin.id)) {
      const saved = await this.credentials.get(credentialId(plugin.id));
      this.#get(plugin.id);
      if (!saved?.url) throw new Error(tr('plugins.credentialMissing'));
      // Another request, or a new configuration, may have made one while the file was read.
      if (!this.clients.has(plugin.id)) this.clients.set(plugin.id, new McpClient(saved, { lookup: this.lookup, version: this.version }));
    }
    return this.clients.get(plugin.id);
  }
  /** Saving and deleting change the record and its private file together, one after another: an edit that was still connecting never brings a deleted plugin's file back. */
  #write(run) {
    const done = this.writing.then(run);
    this.writing = done.catch(() => {});
    return done;
  }

  /** Settings → Plugins; the token and the full address are never part of it. */
  list() { return { items: this.#all().map(plugin => this.#view(plugin)) }; }

  /** Adding, or changing the configuration, connects first: what does not answer is not saved. */
  async save(input = {}) {
    if (!plain(input) || Object.keys(input).some(key => !['id', 'config', 'purpose', 'enabled'].includes(key))) throw new Error(tr('plugins.configInvalid'));
    if (input.purpose !== undefined && (typeof input.purpose !== 'string' || input.purpose.trim().length > PURPOSE_LIMIT)) throw new Error(tr('plugins.purposeLength', { limit: PURPOSE_LIMIT }));
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error(tr('plugins.configInvalid'));
    const previous = input.id ? this.#get(input.id) : null, config = typeof input.config === 'string' && input.config.trim() ? parseMcpConfig(input.config) : null;
    if (!previous && !config) throw new Error(tr('plugins.configInvalid'));
    const id = previous?.id || randomUUID(), client = config ? new McpClient(config, { lookup: this.lookup, version: this.version }) : null;
    const found = client ? await client.describe() : null;
    if (found && !found.tools.length) throw new Error(tr('plugins.noTools'));
    return this.#write(async () => {
      const current = previous ? this.#get(id) : null, time = this.now().toISOString();
      if (config) {
        if (this.#all().some(plugin => plugin.id !== id && plugin.name === config.name)) throw new Error(tr('plugins.nameTaken', { name: config.name }));
        await this.credentials.set(credentialId(id), { url: config.url, headers: config.headers });
        this.clients.set(id, client);
      }
      // The purpose goes into every role's instructions: only the owner changes it after the first time, never the server.
      const purpose = input.purpose !== undefined ? oneLine(input.purpose, PURPOSE_LIMIT) : current?.purpose ?? oneLine(found.instructions || found.title, PURPOSE_LIMIT - 1);
      return this.#view(this.db.put('plugins', { ...(current || { id, kind: 'mcp', enabled: true, createdAt: time }), ...(config ? { name: config.name, host: new URL(config.url).host } : {}),
        ...(found ? { ...found, checkedAt: time, error: null } : {}), purpose, ...(input.enabled === undefined ? {} : { enabled: input.enabled }), updatedAt: time }));
    });
  }

  /** Asks the server again for its tools; the last known ones stay when it does not answer. */
  async check(id) {
    const plugin = this.#get(id);
    let client = null, found = null, error = null;
    this.clients.delete(id);
    try { client = await this.#client(plugin); found = await client.describe(); } catch (failure) { error = failure.message; }
    const current = this.#get(id);
    // A configuration saved meanwhile was read from its own server just now; this answer is about the old one.
    if (client && this.clients.has(id) && this.clients.get(id) !== client) return this.#view(current);
    return this.#view(this.db.put('plugins', { ...current, ...(found?.tools.length ? found : {}), checkedAt: this.now().toISOString(), error: error || (found.tools.length ? null : tr('plugins.noTools')) }));
  }

  remove(id) {
    return this.#write(async () => {
      this.#get(id);
      // The file goes first: were it to stay, the plugin stays as well and can be deleted again.
      await this.credentials.remove(credentialId(id));
      this.db.remove('plugins', id);
      this.clients.delete(id);
      return { id, deleted: true };
    });
  }

  #enabled() { return this.#all().filter(plugin => plugin.enabled); }

  /** wb plugin: what is there. wb plugin NAME: how its tools are called, asked of the server again when last read a while ago. */
  async guide(name) {
    const enabled = this.#enabled();
    if (!enabled.length) throw new Error(tr('plugins.none'));
    if (name === undefined) return `${tr('minimal.plugins')}\n${pluginLines(this.db).map(plugin => `- ${plugin.name}: ${plugin.purpose}`).join('\n')}`;
    let plugin = enabled.find(item => item.name === name);
    if (!plugin) throw new Error(this.#unknown());
    if (plugin.error || this.now() - Date.parse(plugin.checkedAt) > FRESH_MS) {
      const { error } = await this.check(plugin.id);
      if (error) throw new Error(error);
      plugin = this.#get(plugin.id);
    }
    return [`${plugin.name}${plugin.title && plugin.title !== plugin.name ? ` (${plugin.title})` : ''}`, plugin.instructions || plugin.purpose, tr('plugins.usage', { name }),
      ...plugin.tools.map(tool => [`- ${tool.name}  ${tool.description}`, ...parameters(tool.inputSchema)].join('\n'))].filter(Boolean).join('\n');
  }
  #unknown() { return tr('plugins.unknown', { names: this.#enabled().map(plugin => plugin.name).join(', ') }); }

  /** wb plugin NAME TOOL '{JSON}'. */
  async call({ name, tool, input = {} } = {}) {
    const plugin = this.#enabled().find(item => item.name === name);
    if (!plugin) throw new Error(this.#enabled().length ? this.#unknown() : tr('plugins.none'));
    if (!plugin.tools.some(item => item.name === tool)) throw new Error(tr('plugins.unknownTool', { tools: plugin.tools.map(item => item.name).join(', ') }));
    if (!plain(input)) throw new Error(tr('plugins.usage', { name: plugin.name }));
    const result = await (await this.#client(plugin)).request('tools/call', { name: tool, arguments: input });
    return { text: resultText(result), ...(result?.isError ? { failed: true } : {}) };
  }
}

/** What every role's instructions say while a plugin is on: its name and what it is for. Null without one. */
export function pluginLines(db) {
  const plugins = db.list('plugins').filter(plugin => plugin.enabled).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return plugins.length ? plugins.map(({ name, purpose }) => ({ name, purpose })) : null;
}
