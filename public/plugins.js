import { t } from './i18n.js';
import { timeText } from './time-text.js';
import { setActionIcon, stateBlock, UI_ICON } from './role-icons.js';

/** The line under a plugin's name: whether it answers, first, since a phone cuts the end off; then its tools and where it runs. */
export function pluginSummary(plugin, formatTime = timeText) {
  return [t(plugin.error ? 'Not answering at {time}: {error}' : 'Answered {time}', { time: formatTime(plugin.checkedAt), error: plugin.error || '' }),
    t('{count} tools: {names}', { count: plugin.tools.length, names: plugin.tools.map(tool => tool.name).join(', ') }), plugin.host].join(' · ');
}

/** Settings → Plugins: read when the tab opens; adding or changing a configuration connects before it is saved. */
export function pluginsUI({ api, create, formatTime = timeText }) {
  const $ = id => document.querySelector(id), rows = $('#plugin-rows'), feedback = $('#plugin-feedback'), add = $('#add-plugin');
  const dialog = $('#plugin-dialog'), form = $('#plugin-form'), dialogFeedback = $('#plugin-dialog-feedback');
  if (!rows) return { load: async () => {} };
  setActionIcon(add, 'plus', t('Add plugin'));
  const closers = ['#close-plugin', '#cancel-plugin'].map($);
  let items = null, editing = null, saving = false, version = 0;
  const show = (node, text) => { node.textContent = text || ''; node.hidden = !text; };
  // Names, purposes and tools are the server's or the owner's words: the page translator must leave them alone.
  const raw = node => { node.setAttribute('translate', 'no'); return node; };
  const path = plugin => `/api/plugins/${encodeURIComponent(plugin.id)}`;

  async function load() {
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
  function render() {
    rows.replaceChildren(...items.map(row));
    if (!items.length) rows.append(stateBlock('plugin', 'No plugin yet'));
  }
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
  return { load };
}
