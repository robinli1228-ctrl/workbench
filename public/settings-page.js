import { UI_ICON } from './role-icons.js';

export const desktopSettings = globalThis.matchMedia?.('(min-width: 1001px) and (pointer: fine)');
export const SETTINGS_TABS = Object.freeze(['general', 'assistant', 'devices', 'hosting', 'prompts', 'memory', 'plugins', 'data', 'information']);

/** On a narrow screen the row slides sideways: bring the selected tab fully into it, with its neighbours on both sides. */
export const showSelectedTab = root => {
  const tab = root.querySelector('.settings-tabs:not([hidden]) [aria-selected="true"]');
  if (desktopSettings?.matches) {
    const bar = root.querySelector('.desktop-settings-bar');
    bar.querySelector('h3').textContent = tab?.textContent || '';
    tab?.scrollIntoView({ block: 'nearest' });
    return;
  }
  // A name longer than the row starts at its first letter; centred, both of its ends would be cut off.
  tab?.scrollIntoView?.({ block: 'nearest', inline: tab.offsetWidth > tab.parentElement?.clientWidth - 38 ? 'start' : 'center' });
};

/** 只切换可见性，不重新加载配置或重建表单，保留各分类尚未保存的输入。 */
function selectProjectSettingsTab(root, value) {
  const shared = value === 'shared';
  if (desktopSettings?.matches) {
    root.toggleAttribute('data-project-shared', shared);
    root.querySelector('#shared-project-settings').open = shared;
    root.querySelector('#project-panel-basic').setAttribute('aria-labelledby', shared ? 'project-tab-shared' : 'project-tab-basic');
  }
  root.querySelectorAll('[data-project-settings-tab]').forEach(button => {
    const active = button.dataset.projectSettingsTab === value;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  root.querySelectorAll('[data-project-settings-panel]').forEach(panel => {
    panel.hidden = panel.dataset.projectSettingsPanel !== (shared ? 'basic' : value);
  });
  showSelectedTab(root);
}

/** 项目内分类不走 openSettings，避免切换时触发 prepareSettings 覆盖草稿。 */
export function initProjectSettingsTabs(root,onChange=()=>{}) {
  const tabs = [...root.querySelectorAll('[data-project-settings-tab]')];
  tabs.forEach(button => {
    button.addEventListener('click', () => {
      // Current chat and shared settings are two views of an already loaded form.
      const local = !root.querySelector('#project-panel-basic').hidden && ['basic', 'shared'].includes(button.dataset.projectSettingsTab);
      selectProjectSettingsTab(root, button.dataset.projectSettingsTab);
      root.scrollTop = 0;
      if (!local || !desktopSettings.matches) onChange();
    });
    button.addEventListener('keydown', event => {
      moveTab(event, tabs.filter(tab => !tab.hidden));
    });
  });
}

function moveTab(event, tabs) {
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const vertical = desktopSettings?.matches;
  const forward = event.key === 'ArrowRight' || (vertical && event.key === 'ArrowDown');
  const backward = event.key === 'ArrowLeft' || (vertical && event.key === 'ArrowUp');
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : forward ? (index + 1) % tabs.length : backward ? (index + tabs.length - 1) % tabs.length : null;
  if (next === null) return;
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

/** 手机设置目录和桌面侧栏共用同一组栏目图标。 */
const symbols = { general:'gear', assistant:'headset', devices:'desktop', hosting:'git', prompts:'edit', memory:'memory',
  plugins:'plugin', data:'save', information:'notice', usage:'chart', timers:'history', basic:'replied', shared:'project',
  workspace:'folder', sync:'refresh', coordination:'roles', share:'link', history:'history' };
export const settingsIcon = key => UI_ICON[symbols[key]];

/** Reuse the real tabs and forms so changing width never reloads settings or discards an edit. */
export function layoutSettings(root, view) {
  const desktop = desktopSettings?.matches;
  const global = root.querySelector('#global-settings-tabs');
  const project = root.querySelector('#project-settings-tabs');
  const bar = root.querySelector('.desktop-settings-bar');
  global.hidden = view.scope !== 'global' && !(desktop && ['usage', 'timers'].includes(view.scope));
  project.hidden = view.scope !== 'project';
  bar.hidden = !desktop;
  root.querySelector('#settings-page-title').textContent = desktop && view.scope !== 'project' ? 'Settings' : view.title;
  const basic = root.querySelector('#project-tab-basic');
  basic.querySelector('.tab-title').textContent = desktop ? 'Current group chat' : 'Basic information';
  for (const nav of [global, project]) nav.setAttribute('aria-orientation', desktop ? 'vertical' : 'horizontal');
  for (const tab of global.children) tab.hidden = !desktop && !view.tabs.includes(tab.dataset.settingsTab);
  root.querySelector('#project-tab-shared').hidden = !desktop;
  if (!desktop) {
    if (root.hasAttribute('data-project-shared')) {
      root.removeAttribute('data-project-shared');
      selectProjectSettingsTab(root, 'basic');
    }
    root.querySelector('#project-panel-basic').setAttribute('aria-labelledby', 'project-tab-basic');
    return;
  }
  // The narrow layout uses the same form inside a disclosure. If it is open, keep that field visible.
  if (view.scope === 'project' && root.querySelector('#shared-project-settings').open &&
      !root.querySelector('#project-panel-basic').hidden) selectProjectSettingsTab(root, 'shared');
  if (!bar.querySelector('svg')) {
    const back = bar.querySelector('button');
    back.innerHTML = UI_ICON.back;
    back.addEventListener('click', () => root.querySelector('#close-settings-page').click());
    global.addEventListener('keydown', event => {
      if (desktopSettings.matches) moveTab(event, [...global.children]);
    });
    for (const tab of [...global.children, ...project.children]) {
      const glyph = document.createElement('span');
      glyph.className = 'desktop-tab-icon';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.innerHTML = settingsIcon(tab.dataset.settingsTab || tab.dataset.projectSettingsTab);
      tab.prepend(glyph);
    }
  }
}

export function normalizeSettingsTab(value) {
  if (value === 'connection') return 'general';
  if (value === 'models') return 'devices';
  if (value === 'project') return 'project';
  if (value === 'usage') return 'usage';
  if (value === 'timers') return 'timers';
  return SETTINGS_TABS.includes(value) ? value : 'general';
}

/** Settings, project, usage and scheduled jobs share a full-screen container; standalone pages do not take a basic settings tab. */
export function settingsView(value) {
  const tab = normalizeSettingsTab(value), scope = ['project', 'usage', 'timers'].includes(tab) ? tab : 'global';
  return { tab, scope, title: tab === 'project' ? 'Project Settings' : tab === 'usage' ? 'Token Usage' : tab === 'timers' ? 'Scheduled Jobs' : 'Settings',
    tabs: scope === 'global' ? [...SETTINGS_TABS] : [] };
}

export function activateSettingsTab(root, value) {
  const view = settingsView(value), { tab } = view;
  root.dataset.settingsTab = tab;
  root.dataset.settingsScope = view.scope;
  layoutSettings(root, view);
  if (view.scope === 'project') {
    selectProjectSettingsTab(root, 'basic');
    root.scrollTop = 0;
  }
  root.querySelectorAll('[data-settings-tab]').forEach(button => {
    const active = button.dataset.settingsTab === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  root.querySelectorAll('[data-settings-panel]').forEach(panel => {
    panel.hidden = panel.dataset.settingsPanel !== tab;
  });
  return tab;
}
