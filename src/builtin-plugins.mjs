import { tr } from './i18n.mjs';

/**
 * Parts of Workbench the owner may leave out, listed in Settings → Plugins above the MCP servers. Their code stays where it
 * is; one that is off does nothing in the background and shows nothing on the page. They are kept apart from the `plugins`
 * records: those are told to every role.
 */
export const BUILTIN_PLUGINS = Object.freeze(['remote-access', 'wechat', 'push', 'remote-desktop']);

export class BuiltinPlugins {
  /** `features[id]`: `used()` tells whether it was in use before there was a switch; `switching(on)` runs while the old state still holds, `switched(on)` once the new one does. */
  constructor({ db, features = {}, log = console }) { Object.assign(this, { db, features, log }); this.enabled = new Set(); }

  /** Asked every few seconds and for every page state, so it is answered from memory. */
  on(id) { return this.enabled.has(id); }
  list() { return BUILTIN_PLUGINS.map(id => ({ id, enabled: this.on(id) })); }

  /** Once per feature: what is in use when the switch first appears stays on, everything else starts off. */
  async start() {
    for (const id of BUILTIN_PLUGINS) {
      // What cannot be read now is asked again at the next start, not taken for unused.
      try { if ((this.db.get('builtinPlugins', id) || this.#keep(id, Boolean(await this.features[id]?.used?.()))).enabled) this.enabled.add(id); }
      catch (error) { this.log.error?.(tr('plugins.builtinUnread', { id, reason: error.message })); }
    }
  }
  #keep(id, enabled) { return this.db.put('builtinPlugins', { id, enabled }); }
  set(id, enabled) {
    if (!BUILTIN_PLUGINS.includes(id)) throw new Error(tr('plugins.notFound'));
    if (typeof enabled !== 'boolean') throw new Error(tr('plugins.switchInvalid'));
    if (this.on(id) !== enabled) {
      this.features[id]?.switching?.(enabled); this.#keep(id, enabled);
      if (enabled) this.enabled.add(id); else this.enabled.delete(id);
      this.features[id]?.switched?.(enabled);
    }
    return { id, enabled };
  }
}
