import { getLanguage, t } from './i18n.js';
import { desktopSettings } from './settings-page.js';
import { timeText } from './time-text.js';
import { setActionIcon, UI_ICON } from './role-icons.js';

/** The parts of Workbench that have a switch, and the settings cards below the list that come and go with it. */
export const BUILTIN = Object.freeze({
  'remote-access': { icon: 'link', name: 'Remote Access', purpose: 'Open this workbench in a browser from outside, through your relay server', cards: ['#remote-access-settings'] },
  // Its cards also depend on the assistant and on the connection itself: assistant.js shows them.
  wechat: { icon: 'replied', name: 'WeChat notifications', purpose: 'Talk to the assistant in WeChat; it tells you there what you should know', cards: [] },
  push: { icon: 'notice', name: 'Phone notifications', purpose: 'Sent to the Android app through your own push server', cards: ['#push-settings'] },
  'remote-desktop': { icon: 'desktop', name: 'Remote desktop', purpose: 'Open a device’s desktop from the left panel or its device card', cards: [] }
});

/** The line under a plugin's name: whether it answers, first, since a phone cuts the end off; then its tools and where it runs. */
export function pluginSummary(plugin, formatTime = timeText) {
  return [t(plugin.error ? 'Not answering at {time}: {error}' : 'Answered {time}', { time: formatTime(plugin.checkedAt), error: plugin.error || '' }),
    t('{count} tools: {names}', { count: plugin.tools.length, names: plugin.tools.map(tool => tool.name).join(', ') }), plugin.host].join(' · ');
}

/**
 * Settings → Plugins: Workbench's own ones as the page state has them, then the MCP servers, read when the tab opens; adding
 * or changing a configuration connects before it is saved. `remoteAccess` switches that plugin, on the Home computer only.
 */
export function pluginsUI({ api, create, getData, refreshState, remoteAccess, visible = () => true, switched = () => {}, formatTime = timeText }) {
  const $ = id => document.querySelector(id), rows = $('#plugin-rows'), own = $('#builtin-plugin-rows'), feedback = $('#plugin-feedback'), add = $('#add-plugin');
  const dialog = $('#plugin-dialog'), form = $('#plugin-form'), dialogFeedback = $('#plugin-dialog-feedback');
  if (!rows) return { load: async () => {}, render: () => {} };
  setActionIcon(add, 'plus', t('Add plugin'));
  const closers = ['#close-plugin', '#cancel-plugin'].map($);
  let items = null, editing = null, saving = false, version = 0;
  const show = (node, text) => { node.textContent = text || ''; node.hidden = !text; };
  // Names, purposes and tools are the server's or the owner's words: the page translator must leave them alone.
  const raw = node => { node.setAttribute('translate', 'no'); return node; };
  const path = plugin => `/api/plugins/${encodeURIComponent(plugin.id)}`;

  // One switch at a time: it stays where the user put it until Home has answered.
  let switching = null, drawn = '';
  async function flip(id, enabled) {
    switching = { id, enabled }; show(feedback, ''); renderOwn();
    try {
      if (id === 'remote-access') await remoteAccess().plugin(enabled);
      else await api(`/api/plugins/builtin/${id}`, { method: 'PUT', json: { enabled } });
    } catch (error) { show(feedback, error.message); }
    await refreshState({ quiet: true }).catch(() => {});
    switching = null; renderOwn(); switched(id);
    // Switched off for the moment, the control lost the keyboard focus.
    if (document.activeElement === document.body) own.querySelector(`[data-builtin-plugin="${id}"]`)?.focus({ preventScroll: true });
  }
  // Keep each settings form (including its live status, QR code and event handlers) as a single node.
  const expanded = new Set();
  const cardsFor = id => id === 'wechat' ? ['#assistant-wechat-card', '#assistant-tell-card'] : BUILTIN[id].cards;
  function renderOwn() {
    if (!visible()) return;
    const data = getData(), on = id => (data.builtinPlugins || []).includes(id);
    for (const [id, plugin] of Object.entries(BUILTIN)) for (const card of plugin.cards) $(card).hidden = !on(id);
    const list = Object.entries(BUILTIN).map(([id, plugin]) => {
      const local = id !== 'remote-access' || remoteAccess().local, waits = id === 'wechat' && on(id) && !data.assistant?.configured;
      return { id, ...plugin, local, checked: switching?.id === id ? switching.enabled : on(id), disabled: Boolean(switching) || !local,
        note: !local ? 'Manage on the Home computer' : waits ? 'Set up the assistant first, on the Assistant tab' : '' };
    });
    // Redrawn only for a change, or a switch would lose the keyboard focus with every refresh of the page.
    const desktop = desktopSettings.matches;
    const key = JSON.stringify([getLanguage(), desktop, list]); if (key === drawn) return; drawn = key;
    const focused = own.contains(document.activeElement) ? document.activeElement.dataset.builtinPlugin : null;
    const content = document.createDocumentFragment();
    for (const plugin of list) {
      const row = ownRow(plugin);
      content.append(row);
      const cards = cardsFor(plugin.id).map($);
      if (!desktop) {
        // Restore the original order when switching to the narrow layout.
        if (cards.length && own.contains(cards[0])) dialog.before(...cards);
        continue;
      }
      row.dataset.plugin = plugin.id;
      if (!cards.length) continue;
      const slot = create('div', 'builtin-options');
      slot.id = 'options-' + plugin.id;
      slot.append(...cards);
      content.append(slot);
      if (!plugin.checked || (plugin.id === 'wechat' && plugin.note)) continue;
      const show = create('button', 'builtin-details');
      show.type = 'button';
      show.setAttribute('aria-controls', slot.id);
      const main = row.querySelector('.settings-row-main');
      main.replaceWith(show);
      show.append(main);
      const setOpen = open => {
        slot.hidden = !open;
        show.setAttribute('aria-expanded', String(open));
      };
      setOpen(expanded.has(plugin.id));
      const arrow = create('span', 'details-chevron');
      arrow.innerHTML = UI_ICON.next;
      show.append(arrow);
      show.addEventListener('click', () => {
        if (slot.hidden) expanded.add(plugin.id); else expanded.delete(plugin.id);
        setOpen(slot.hidden);
      });
    }
    own.replaceChildren(content);
    if (focused) own.querySelector(`[data-builtin-plugin="${focused}"]`)?.focus({ preventScroll: true });
  }
  function ownRow({ id, icon, name, purpose, note, checked, disabled }) {
    const node = create('div', 'settings-row platform-memory-row plugin-row is-builtin'), main = create('span', 'settings-row-main'), glyph = create('span', 'settings-row-icon');
    glyph.innerHTML = UI_ICON[icon];
    main.append(create('strong', '', t(name)), create('small', '', t(purpose)));
    if (note) main.append(create('small', '', t(note)));
    const toggle = create('label', 'settings-switch'), box = create('input'), label = t('Enable plugin {name}', { name: t(name) });
    box.type = 'checkbox'; box.checked = checked; box.disabled = disabled; box.dataset.builtinPlugin = id; box.setAttribute('aria-label', label);
    box.addEventListener('change', () => void flip(id, box.checked));
    toggle.title = label; toggle.append(box, create('span'));
    node.append(glyph, main, toggle);
    return node;
  }

  async function load() {
    renderOwn();
    const mine = ++version;
    try { const value = await api('/api/plugins'); if (mine === version) { items = value.items; render(); } }
    catch (error) { if (mine === version) show(feedback, error.message); }
  }
  async function change(control, request) {
    control.disabled = true; show(feedback, '');
    try { await request(); } catch (error) { show(feedback, error.message); }
    finally { control.disabled = false; await load(); }
  }
  function row(plugin) {
    const node = create('div', 'settings-row platform-memory-row plugin-row'), main = create('span', 'settings-row-main'), glyph = create('span', 'settings-row-icon');
    glyph.innerHTML = UI_ICON.plugin;
    main.append(raw(create('strong', '', plugin.title && plugin.title !== plugin.name ? `${plugin.name} · ${plugin.title}` : plugin.name)));
    if (plugin.purpose) main.append(raw(create('small', '', plugin.purpose)));
    main.append(raw(create('small', '', pluginSummary(plugin, formatTime))));
    main.lastChild.title = plugin.tools.map(tool => tool.name).join(', ');
    const chip = plugin.enabled && plugin.error ? create('span', 'settings-chip bad', t('Unavailable')) : create('span');
    const toggle = create('label', 'settings-switch'), box = create('input');
    box.type = 'checkbox'; box.checked = plugin.enabled; box.setAttribute('aria-label', t('Enable plugin {name}', { name: plugin.name }));
    box.addEventListener('change', () => void change(box, () => api(path(plugin), { method: 'PUT', json: { enabled: box.checked } })));
    toggle.title = t('Enable plugin {name}', { name: plugin.name }); toggle.append(box, create('span'));
    const actions = create('span', 'settings-row-actions');
    const icon = (name, label, run) => { const button = create('button', 'icon-button'); button.type = 'button'; setActionIcon(button, name, t(label)); button.addEventListener('click', () => run(button)); actions.append(button); };
    icon('refresh', 'Check the connection', button => void change(button, () => api(`${path(plugin)}/check`, { method: 'POST', json: {} })));
    icon('edit', 'Edit plugin', () => open(plugin));
    icon('trash', 'Delete plugin', button => { if (confirm(t('Delete this plugin? Roles can no longer use it, and its saved configuration is removed.'))) void change(button, () => api(path(plugin), { method: 'DELETE' })); });
    node.append(glyph, main, chip, toggle, actions);
    return node;
  }
  function render() { rows.replaceChildren(...items.map(row)); }
  function open(plugin = null) {
    if (saving) return;
    editing = plugin; form.reset(); show(dialogFeedback, '');
    $('#plugin-dialog-title').textContent = t(plugin ? 'Edit plugin' : 'Add plugin');
    form.elements.config.required = !plugin;
    form.elements.config.placeholder = plugin ? t('Leave blank to keep the saved configuration') : '{"mcpServers":{"name":{"type":"http","url":"https://…","headers":{"Authorization":"Bearer …"}}}}';
    form.elements.purpose.value = plugin?.purpose || '';
    dialog.showModal();
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]'), config = form.elements.config.value.trim(), purpose = form.elements.purpose.value.trim();
    // Home finishes a save it has begun, so the dialog stays until the answer is in: closing it would look like taking it back.
    saving = true; for (const button of [submit, ...closers]) button.disabled = true;
    show(dialogFeedback, config ? t('Connecting…') : '');
    try {
      // A new plugin without a purpose takes the server's own description.
      await api(editing ? path(editing) : '/api/plugins', { method: editing ? 'PUT' : 'POST', json: { ...(config ? { config } : {}), ...(editing || purpose ? { purpose } : {}) } });
      // The token does not stay in the page.
      form.reset(); dialog.close(); show(feedback, ''); await load();
    } catch (error) { show(dialog.open ? dialogFeedback : feedback, error.message); }
    finally { saving = false; for (const button of [submit, ...closers]) button.disabled = false; }
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => form.reset());
  for (const button of closers) button.addEventListener('click', () => dialog.close());
  add.addEventListener('click', () => open());
  return { load, render: renderOwn };
}
