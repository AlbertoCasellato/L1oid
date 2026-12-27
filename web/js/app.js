// Entry point: log-in screens, the shell (sidebar + main area), search and routing.
import {
  h, clear, icon, iconBtn, api, toast, showError, confirmDialog, openMenu, openModal, pointAnchor, setAuthLostHandler, debounce, anyColour, setColourStore, rightClicks,
} from './dom.js';
import {
  S, ui, folderById, chatById, chatEntity, avatar, go, refreshOllama, applySettings, appName, modelInstalled, settings, saveSettings, themeNow, SHORTCUTS, keyOf, shortcutKeys, HUB, hubHash,
  toolHidden, activeSpace, hasCharactersTool,
} from './state.js';

import { markSvg } from './themes.js';
import { loadExtras, renderExtra, preloadExtra, startGlobals, stopGlobals } from './extras.js';
import { renderChat, renderNew, gens, chatMenu, moveChats, moveDialog, exportDialog, importChats, deleteChats, leaveTemp } from './chat.js';
import { memChip, stopMemChip } from './memchip.js';

const COLORS = ['#f2b84b', '#e5735c', '#d6336c', '#a66bf2', '#5b7cfa', '#3ab7c9', '#3fae7c', '#9aa35b', '#8d99ae'];
const lazyMod = (path) => { let p = null; return () => (p || (p = import(path))); };
const getModels = lazyMod('./models.js');
const getOther = lazyMod('./other.js');
const getGuide = lazyMod('./guide.js');
const getPull = lazyMod('./pull.js');
const getShare = lazyMod('./share.js');
const getTutorials = lazyMod('./tutorials.js');

const TUTORIAL_TITLES = {
  chat: 'Chat', today: 'Today', projects: 'Projects', models: 'Models', compare: 'Compare',
  ghost: 'Quick Bar', glide: 'Glide', shield: 'Privacy Shield', hands: 'Actions', folio: 'Notebooks',
  books: 'Books', transcribe: 'Transcribe', radar: 'Radar', settings: 'Settings', flows: 'Flows',
  forge: 'Forge', knobs: 'Knobs', lab: 'Lab',
};
function helpBtn(id) {
  const t = TUTORIAL_TITLES[id];
  if (!t) return null;
  return iconBtn('help', `How ${t} works`, () => getTutorials().then((m) => m.openTutorial(id)), 'help-btn');
}

let dropsWired = false;
function watchDrops() {
  if (dropsWired) return;
  dropsWired = true;
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', async (e) => {
    if (!S.me) return;
    const f = [...(e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files : [])].find((x) => /\.l1oid$/i.test(x.name));
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    const txt = await f.text();
    getShare().then((m) => m.importDialog(txt));
  }, true);
}

const root = document.getElementById('app');
const wide = () => window.matchMedia('(min-width: 861px)').matches;

function brand(size = 26) {
  return h('span.brand', h('span.brand-mark', { html: markSvg(appName(), size) }), h('span.brand-name', appName()));
}

let globalsT = 0;
let warmT = 0;

// ---------------------------------------------------------------- boot
async function boot() {
  watchDrops(); // a .l1oid file dropped anywhere: Import
  rightClicks(); // a right click on a row: its ⋯ menu, at the pointer
  ui.helpBtn = helpBtn;
  let st, preBoot, preExtras;
  try {
    [st, preBoot, preExtras] = await Promise.all([
      api('GET', '/api/state'),
      api('GET', '/api/bootstrap').catch(() => null),
      api('GET', '/api/extras').catch(() => null),
    ]);
    S.app = st.app;
    S.users = st.users;
    S.me = st.me;
    S.firstRun = st.first_run;
    document.title = appName();
  } catch (e) {
    clear(root, h('div.auth', h('div.auth-inner', h('p.lede', e.message),
      h('button.btn.primary', { type: 'button', onclick: boot }, 'Try again'))));
    return;
  }
  if (S.me) await enter(preBoot, preExtras); else renderAuth();
}

async function loadData(preBoot = null, preExtras = null) {
  const [b] = await Promise.all([preBoot ? Promise.resolve(preBoot) : api('GET', '/api/bootstrap'), loadExtras(preExtras)]);
  S.personas = b.personas;
  S.folders = b.folders;
  S.chats = b.chats;
  S.templates = b.templates || [];
  S.themes = b.themes || [];
  S.fonts = b.fonts || [];
  S.libraryCount = b.library || 0;
  S.trash = b.trash || 0;
  S.busyElsewhere = new Set(b.generating || []);
}

async function enter(preBoot = null, preExtras = null) {
  try { await loadData(preBoot, preExtras); } catch (e) { showError(e); return; }
  S.chat = null;
  S.drafts = {};
  S.selecting = null;
  setColourStore({ get: () => settings().myColours || [], set: (list) => saveSettings({ myColours: list }) });
  applySettings();
  renderShell();
  route();
  clearTimeout(globalsT);
  globalsT = setTimeout(() => { if (S.me) startGlobals(); }, 350);
  clearTimeout(warmT);
  warmT = setTimeout(() => {
    if (!S.me || document.hidden) return;
    const ids = (S.extras || []).filter((x) => x.page && x.sidebar && !x.hub && !toolHidden(x.id)).map((x) => x.id);
    ids.forEach((id, i) => setTimeout(() => { if (S.me && !document.hidden) preloadExtra(id, { data: false }); }, i * 180));
  }, 1200);
  if (!settings().welcomed && (!S.chats || S.chats.length === 0)) {
    setTimeout(() => {
      if (S.me && !settings().welcomed) getTutorials().then((m) => m.openWelcomeTour({ onFinish: () => saveSettings({ welcomed: true }) }));
    }, 260);
  }
  refreshOllama().then(() => {
    const r = S.route.name;
    if (r === 'new') {
      const d = S.chat && S.chat.draft ? S.chat : null;
      const ready = d && (d.persona_id || d.model) && modelInstalled(d.model);
      if (!ready) renderMain();
    } else if (['models'].includes(r) || (r === 'editor' && !S.dirty)) renderMain();
    if ((r === 'new' || r === 'chat') && ui.refreshChatShield) ui.refreshChatShield();
  });
}

/** After an import: fetch the lists again and redraw. */
ui.reloadData = async () => {
  try { await loadData(); } catch (e) { showError(e); return; }
  renderSidebar();
  if (['models', 'new'].includes(S.route.name)) renderMain();
};

let unmountView = null;
let renderSeq = 0;
function leaveCurrentView() {
  renderSeq += 1;
  document.body.classList.remove('l1oid-fullscreen');
  if (typeof unmountView === 'function') {
    const fn = unmountView;
    unmountView = null;
    try { fn(); } catch { /* ignore */ }
  }
}

function signedOut() {
  leaveCurrentView();
  clearTimeout(globalsT);
  clearTimeout(warmT);
  stopGlobals();
  clearTimeout(remindT);
  todayAsked = false;
  for (const g of gens.values()) g.ctrl.abort();
  gens.clear();
  stopMemChip();
  S.me = null;
  S.chat = null;
  S.chatTheme = null;
  S.dirty = false;
  history.replaceState(null, '', location.pathname);
  boot();
}
ui.signedOut = signedOut;
setAuthLostHandler(() => { if (S.me) signedOut(); });

// ---------------------------------------------------------------- log-in
function renderAuth(mode) {
  const inner = h('div.auth-inner');
  clear(root, h('div.auth', inner));
  if (S.firstRun || mode === 'create') return createForm(inner, S.firstRun);
  if (mode && mode.user) return passwordForm(inner, mode.user);

  const login = async (u) => {
    if (u.has_password) return renderAuth({ user: u });
    try {
      const r = await api('POST', '/api/login', { user_id: u.id });
      S.me = r.me;
      enter();
    } catch (e) { showError(e); }
  };
  clear(inner, brand(34),
    h('h1.display', S.users.length ? 'Who’s chatting?' : 'No account can log in from here yet'),
    S.users.length ? null : h('p.lede', `From another device you can only open accounts that have a password. On the computer running ${appName()}, open Settings and set one.`),
    h('div.who-grid',
      S.users.map((u) => h('button.who', { type: 'button', onclick: () => login(u) },
        avatar(u, 96), h('span.who-name', u.name, u.has_password ? icon('lock', 14) : null))),
      S.app.remote ? null : h('button.who.add', { type: 'button', onclick: () => renderAuth('create') },
        h('span.avatar.plus', icon('plus', 30)), h('span.who-name', 'Add account'))));
}

function passwordForm(inner, u) {
  const pw = h('input.field', { type: 'password', placeholder: 'Password', autocomplete: 'current-password', 'aria-label': 'Password' });
  const msg = h('p.form-error', { role: 'alert' });
  const btn = h('button.btn.primary', { type: 'submit' }, 'Log in');
  clear(inner, brand(34), avatar(u, 96), h('h1.display', u.name),
    h('form.auth-form', { onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.textContent = '';
      try {
        const r = await api('POST', '/api/login', { user_id: u.id, password: pw.value });
        S.me = r.me;
        enter();
      } catch (err) {
        msg.textContent = err.message;
        btn.disabled = false;
        pw.select();
      }
    } }, pw, msg, h('div.inline.end', h('button.btn.ghost', { type: 'button', onclick: () => renderAuth() }, 'Back'), btn)));
  pw.focus();
}

function createForm(inner, first) {
  let color = COLORS[Math.floor(Math.random() * COLORS.length)];
  const name = h('input.field', { type: 'text', placeholder: 'Your name', maxlength: '40', autocomplete: 'off', 'aria-label': 'Your name' });
  const pw = h('input.field', { type: 'password', placeholder: 'Password (optional)', autocomplete: 'new-password', 'aria-label': 'Password, optional' });
  const msg = h('p.form-error', { role: 'alert' });
  const sw = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
  const paint = () => clear(sw, COLORS.map((c) => h('button.swatch', { type: 'button', role: 'radio', 'aria-checked': String(c === color), 'aria-label': c, style: { '--c': c },
    onclick: () => { color = c; paint(); } })), anyColour(color, COLORS, (c) => { color = c; paint(); }));
  paint();
  const btn = h('button.btn.primary', { type: 'submit' }, 'Create account');
  if (S.app.remote) {
    clear(inner, brand(34), h('h1.display', 'Almost there'),
      h('p.lede', `${appName()} has no accounts yet. Create the first one on the computer that runs it, give it a password, then come back here.`));
    return;
  }
  clear(inner, brand(34),
    h('h1.display', first ? 'Welcome. Let’s set up your corner.' : 'Add an account'),
    h('p.lede', first
      ? 'An account keeps your chats and models together. Everything is stored on this computer and nothing leaves it.'
      : 'Each account has its own chats and models. The others cannot see them.'),
    h('form.auth-form', { onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.textContent = '';
      try {
        const r = await api('POST', '/api/users', { name: name.value, password: pw.value, color });
        S.me = r.me;
        S.firstRun = false;
        enter();
      } catch (err) {
        msg.textContent = err.message;
        btn.disabled = false;
      }
    } },
    name, sw, pw,
    h('p.hint', 'Leave the password empty to open the account with one click. You need one only to use the app from your phone, or to keep others on this computer out.'),
    msg,
    h('div.inline.end', first ? null : h('button.btn.ghost', { type: 'button', onclick: () => renderAuth() }, 'Back'), btn)));
  name.focus();
}

// ---------------------------------------------------------------- shell
let shell = null;

function renderShell() {
  const side = h('aside.sidebar', { 'aria-label': 'Chats and navigation' });
  const main = h('main.main', { id: 'main' });
  let hidden = false;
  try { hidden = localStorage.getItem('l1oid.sidebar') === 'hidden'; } catch { /* ignore */ }
  // the sidebar's width: drag its edge (double-click to go back to the usual one); kept on this device, in rem so it follows the size setting
  const handle = h('div.side-resize', { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the sidebar', title: 'Drag to resize, double-click to reset' });
  const bar = h('nav.mobar', { 'aria-label': 'Main' });
  const el = h('div.shell', { class: hidden ? 'side-hidden' : '' }, side, handle, h('div.scrim', { onclick: () => el.classList.remove('side-open') }), main, bar,
    h('button.zen-exit', { type: 'button', title: 'Leave zen mode (Esc)', 'aria-label': 'Leave zen mode', onclick: () => ui.toggleZen(false) }, icon('x', 16)));
  const setWidth = (rem) => {
    if (rem) el.style.setProperty('--side-w', `${Math.min(30, Math.max(13, rem)).toFixed(2)}rem`); else el.style.removeProperty('--side-w');
  };
  try { setWidth(parseFloat(localStorage.getItem('l1oid.sideWidth')) || 0); } catch { /* ignore */ }
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    el.classList.add('resizing');
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const move = (ev) => setWidth(ev.clientX / rootPx);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      el.classList.remove('resizing');
      try { localStorage.setItem('l1oid.sideWidth', String(side.getBoundingClientRect().width / rootPx)); } catch { /* ignore */ }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
    handle.addEventListener('pointercancel', up, { once: true });
  });
  handle.addEventListener('dblclick', () => { setWidth(0); try { localStorage.removeItem('l1oid.sideWidth'); } catch { /* ignore */ } });
  shell = { el, side, main, bar };
  clear(root, el);
  renderSidebar();
  // on a phone the keyboard needs the room: the bar steps aside while you type
  if (!window._l1oidFocusWired) {
    window._l1oidFocusWired = true;
    document.addEventListener('focusin', (e) => { if (shell && e.target.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]), [contenteditable]')) shell.el.classList.add('typing'); });
    document.addEventListener('focusout', () => setTimeout(() => { if (shell && (!document.activeElement || !document.activeElement.matches('textarea, input, [contenteditable]'))) shell.el.classList.remove('typing'); }, 60));
  }
}

// ---------------------------------------------------------------- on a phone: a bar at the bottom
// Today · Chats · New · Tools · You. The sidebar stays (Chats opens it), and Tools opens a sheet with every tool.
function renderTabbar() {
  if (!shell) return;
  const r = S.route;
  const tools = (S.extras || []).filter((x) => x.sidebar && x.id !== 'today' && !toolHidden(x.id));
  const today = (S.extras || []).find((x) => x.id === 'today' && !toolHidden('today'));
  const onTool = r.name === 'extra' && r.id !== 'today' || ['models', 'contacts', 'ollama', 'editor'].includes(r.name);
  const tab = (label, ic, active, onclick, extra) => h('button.tab', { type: 'button', class: active ? 'active' : '', 'aria-current': active ? 'page' : null, onclick },
    h('span.tab-ic', icon(ic, 21), extra || null), h('span.tab-label', label));
  clear(shell.bar,
    today ? tab('Today', today.icon || 'list', r.name === 'extra' && r.id === 'today', () => go('#/x/today'),
      h('span.nav-badge.today', { hidden: !S.todayOpen }, S.todayOpen ? String(S.todayOpen) : '')) : null,
    tab('Chats', 'chat', r.name === 'chat', () => shell.el.classList.add('side-open')),
    h('button.tab.tab-new', { type: 'button', 'aria-label': 'New chat', onclick: () => go('#/new') }, h('span.tab-plus', icon('plus', 22))),
    tab('Tools', 'box', onTool, () => toolSheet(tools)),
    tab('You', 'person', r.name === 'settings' || r.name === 'guide', (e) => accountMenu(e.currentTarget)));
}
ui.renderTabbar = renderTabbar;

function toolSheet(tools) {
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const close = () => { document.removeEventListener('keydown', esc); scrim.remove(); };
  const pick = (href) => { close(); go(href); };
  const tile = (href, ic, label) => h('button.sheet-tile', { type: 'button', onclick: () => pick(href) }, h('span.sheet-ic', icon(ic, 20)), h('span', label));
  const scrim = h('div.sheet-scrim', { onclick: (e) => { if (e.target === scrim) close(); } },
    h('div.sheet', { role: 'dialog', 'aria-label': 'Tools' }, h('div.sheet-grip'),
      h('div.sheet-grid',
        tools.map((x) => tile(`#/x/${x.id}`, x.icon || 'spark', x.label)),
        tile(hubHash(), 'cast', 'Models'),
        ...(S.extras || []).filter((x) => x.page && !x.sidebar && !x.hub && !x.settings && !x.global).map((x) => tile(`#/x/${x.id}`, x.icon || 'spark', x.label)))));
  document.addEventListener('keydown', esc);
  document.body.append(scrim);
}

ui.toggleSidebar = () => {
  if (!shell) return;
  if (wide()) {
    if (shell.el.classList.contains('side-away')) { // shown again for now, on a page that put it away
      shell.el.classList.remove('side-away');
      if (!shell.el.classList.contains('side-hidden')) return;
    }
    const hidden = shell.el.classList.toggle('side-hidden');
    try { localStorage.setItem('l1oid.sidebar', hidden ? 'hidden' : 'shown'); } catch { /* ignore */ }
  } else shell.el.classList.toggle('side-open');
};

// The page itself never scrolls, only its lists do. If something moves it anyway (a focus, a jump to a message), it goes
// back at once: otherwise the sidebar and the header slide out of sight with no way to bring them back.
window.addEventListener('scroll', () => { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); });
document.addEventListener('scroll', (e) => {
  const t = e.target;
  if (t && t.nodeType === 1 && t.matches('#app, .shell, .main, .chat, .chat-main, .chat-body') && (t.scrollTop || t.scrollLeft)) { t.scrollTop = 0; t.scrollLeft = 0; }
}, true);

// -- selecting several chats
let lastPicked = null;

/** Chat ids in the order the sidebar shows them. */
function visibleOrder() {
  const out = [];
  const pinnedFolders = (settings().pins || {}).folders || [];
  for (const f of S.folders) if (pinnedFolders.includes(f.id) && !f.collapsed) out.push(...S.chats.filter((c) => c.folder_id === f.id).map((c) => c.id));
  out.push(...S.chats.filter((c) => !c.folder_id || !folderById(c.folder_id)).map((c) => c.id));
  return out;
}

function pick(id, range) {
  const sel = S.selecting;
  if (range && lastPicked && lastPicked !== id) {
    const order = visibleOrder();
    const a = order.indexOf(lastPicked), b = order.indexOf(id);
    if (a >= 0 && b >= 0) for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) sel.add(x);
  } else if (sel.has(id)) sel.delete(id);
  else sel.add(id);
  lastPicked = id;
  renderSidebar();
}

function startSelecting(ids = []) {
  S.selecting = new Set(ids);
  lastPicked = ids[ids.length - 1] || null;
  renderSidebar();
}

function stopSelecting() {
  S.selecting = null;
  lastPicked = null;
  renderSidebar();
}

function chatRow(c) {
  const ent = chatEntity(c);
  const sel = S.selecting;
  const active = S.route.name === 'chat' && S.route.id === c.id;
  const picked = !!sel && sel.has(c.id);
  const drag = (e) => {
    const ids = picked ? [...sel] : [c.id];
    e.dataTransfer.setData('text/x-l1oid-chat', ids.join(','));
    e.dataTransfer.effectAllowed = 'move';
  };
  if (sel) {
    return h('div.chat-row', { class: picked ? 'picked' : '', draggable: true, ondragstart: drag },
      h('button.chat-link', { type: 'button', role: 'checkbox', 'aria-checked': String(picked), title: c.title, onclick: (e) => pick(c.id, e.shiftKey) },
        icon(picked ? 'checked' : 'unchecked', 20), h('span.chat-row-title', c.title)));
  }
  return h('div.chat-row', { class: active ? 'active' : '', draggable: true, ondragstart: drag,
    oncontextmenu: (e) => { if (e.shiftKey) return; e.preventDefault(); e.stopPropagation(); chatMenu(pointAnchor(e.clientX, e.clientY), c); } },
    h('a.chat-link', { href: `#/c/${c.id}`, title: c.title, draggable: false, 'aria-current': active ? 'page' : null,
      onclick: (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); startSelecting([c.id]); } } },
    avatar(ent, 22), h('span.chat-row-title', c.title), gens.has(c.id) || S.busyElsewhere.has(c.id) ? h('span.pulse', { title: 'Writing a reply' }) : null),
    iconBtn('more', 'Chat options', (e) => chatMenu(e.currentTarget, c), 'tiny row-more'));
}

function dropTarget(el, folderId) {
  el.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('text/x-l1oid-chat')) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
  el.addEventListener('drop', (e) => {
    const raw = e.dataTransfer.getData('text/x-l1oid-chat');
    el.classList.remove('drop');
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = raw.split(',').filter((id) => { const c = chatById(id); return c && (c.folder_id || null) !== folderId; });
    if (ids.length) moveChats(ids, folderId);
  });
}

/** Name, colour and an optional emoji for a folder (f = null makes a new one). */
function folderDialog(f) {
  let color = f ? f.color : null;
  const name = h('input.field', { type: 'text', value: f ? f.name : '', placeholder: 'Work notes, Study guide, Side project…', maxlength: '60', autocomplete: 'off' });
  const emoji = h('input.field.emoji-input', { type: 'text', value: f ? f.emoji : '', maxlength: '8', placeholder: '🎲', 'aria-label': 'Emoji', autocomplete: 'off' });
  const sw = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
  const paint = () => clear(sw,
    h('button.swatch.none', { type: 'button', role: 'radio', 'aria-checked': String(!color), 'aria-label': 'No colour', title: 'No colour', onclick: () => { color = null; paint(); } }),
    COLORS.map((c) => h('button.swatch', { type: 'button', role: 'radio', 'aria-checked': String(c === color), 'aria-label': c, style: { '--c': c }, onclick: () => { color = c; paint(); } })),
    anyColour(color, COLORS, (c) => { color = c; paint(); }));
  paint();
  openModal({
    title: f ? 'Project' : 'New project',
    body: h('div',
      h('label.form-row', h('span.label', 'Name'), name),
      h('div.form-row', h('span.label', 'Colour'), sw),
      h('label.form-row', h('span.label', 'Icon'), emoji, h('span.hint', 'Optional: one emoji shown instead of the book.'))),
    actions: [{ label: 'Cancel' }, { label: f ? 'Save' : 'Create', kind: 'primary', submit: true, onClick: async (close) => {
      if (!name.value.trim()) { name.focus(); return; }
      try {
        const body = { name: name.value, color, emoji: emoji.value.trim() };
        const r = f ? await api('PATCH', `/api/folders/${f.id}`, body) : await api('POST', '/api/folders', body);
        if (f) Object.assign(f, r.folder); else S.folders.push(r.folder);
        close();
        renderSidebar();
      } catch (e) { showError(e); }
    } }],
  });
}

const newFolder = () => folderDialog(null);

/** Deleted chats wait here for three days. */
ui.openTrash = async () => {
  let data;
  try { data = await api('GET', '/api/trash'); } catch (e) { showError(e); return; }
  const box = h('div');
  const act = async (action, ids) => {
    try {
      const r = await api('POST', '/api/trash', ids ? { action, ids } : { action, all: true });
      data.chats = data.chats.filter((c) => (ids ? !ids.includes(c.id) : false));
      S.trash = data.chats.length;
      if (r.restored.length) { S.chats.push(...r.restored); S.chats.sort((a, b) => b.updated - a.updated); }
      renderSidebar();
      paint();
    } catch (e) { showError(e); }
  };
  const left = (c) => {
    const hours = Math.max(1, Math.round((c.deleted + data.days * 86400 - Date.now() / 1000) / 3600));
    return hours >= 48 ? `${Math.round(hours / 24)} days left` : `${hours} hour${hours === 1 ? '' : 's'} left`;
  };
  const paint = () => clear(box, data.chats.length
    ? data.chats.map((c) => h('div.trash-row', avatar(chatEntity(c), 26),
      h('span.trash-text', h('strong', c.title), h('span.hint', left(c))),
      h('button.btn.small', { type: 'button', onclick: () => act('restore', [c.id]) }, icon('undo', 15), 'Restore'),
      iconBtn('trash', 'Delete for good', () => act('purge', [c.id]), 'tiny')))
    : h('p.dim', `The trash is empty. Deleted chats stay here for ${data.days} days.`));
  paint();
  openModal({ title: 'Trash', wide: true, body: box, actions: [
    { label: 'Empty the trash', kind: 'danger', onClick: async () => {
      if (data.chats.length && await confirmDialog({ title: 'Empty the trash?', message: `${data.chats.length} chat${data.chats.length === 1 ? '' : 's'} will be removed for good.`, confirm: 'Empty the trash', danger: true })) act('purge');
    } },
    { label: 'Done', kind: 'primary', submit: true }] });
};

ui.toggleZen = (on) => {
  if (!shell) return;
  shell.el.classList.toggle('zen', on === undefined ? !shell.el.classList.contains('zen') : !!on); // no argument: switch it
};

/** Pin a chat or a project to the top of the sidebar (kept with your settings). */
export function pinItem(kind, id) {
  const pins = settings().pins || {};
  const on = (pins[kind] || []).includes(id);
  return { label: on ? 'Unpin' : 'Pin to the top', icon: 'pin', onClick: () => {
    saveSettings({ pins: { ...pins, [kind]: on ? (pins[kind] || []).filter((x) => x !== id) : [id, ...(pins[kind] || [])].slice(0, 30) } });
    renderSidebar();
  } };
}
ui.pinItem = pinItem;

function folderMenu(anchor, f) {
  const inside = S.chats.filter((c) => c.folder_id === f.id);
  const n = inside.length;
  openMenu(anchor, [
    { label: 'New chat here', icon: 'compose', onClick: () => go(`#/new?folder=${f.id}`) },
    (S.extras || []).some((x) => x.id === 'projects') // [projects] what every chat in it knows, and its files
      ? { label: 'Instructions and files', icon: 'book', onClick: () => go(`#/x/projects?f=${f.id}`) } : null,
    { label: 'Name, colour, icon', icon: 'edit', onClick: () => folderDialog(f) },
    pinItem('folders', f.id),
    'sep',
    { label: 'Delete project', icon: 'trash', danger: true, onClick: () => {
      const del = async (withChats) => {
        try {
          await api('DELETE', `/api/folders/${f.id}${withChats ? '?chats=delete' : ''}`);
          S.folders = S.folders.filter((x) => x.id !== f.id);
          if (withChats) {
            const gone = S.chats.filter((c) => c.folder_id === f.id).map((c) => c.id);
            S.chats = S.chats.filter((c) => c.folder_id !== f.id);
            if (S.chat && gone.includes(S.chat.id)) { S.chat = null; go('#/new'); }
          } else S.chats.forEach((c) => { if (c.folder_id === f.id) c.folder_id = null; });
          renderSidebar();
        } catch (e) { showError(e); }
      };
      if (!n) return del(false);
      openModal({
        title: `Delete the project “${f.name}”?`,
        body: h('p.modal-text', `It holds ${n} chat${n === 1 ? '' : 's'}. You can keep them (they move out of the project) or delete them with it. Its instructions and files go.`),
        actions: [
          { label: 'Cancel' },
          { label: 'Delete chats too', kind: 'danger', onClick: (close) => { close(); del(true); } },
          { label: 'Keep the chats', kind: 'primary', submit: true, onClick: (close) => { close(); del(false); } },
        ],
      });
    } },
  ]);
}

function folderEl(f) {
  const chats = S.chats.filter((c) => c.folder_id === f.id);
  const sel = S.selecting;
  const toggle = async () => {
    f.collapsed = !f.collapsed;
    renderSidebar();
    try { await api('PATCH', `/api/folders/${f.id}`, { collapsed: f.collapsed }); } catch { /* cosmetic */ }
  };
  const allPicked = !!sel && chats.length > 0 && chats.every((c) => sel.has(c.id));
  const el = h('div.folder', { class: f.collapsed ? 'collapsed' : '' },
    h('div.folder-head', { oncontextmenu: (e) => { if (e.shiftKey || S.selecting) return; e.preventDefault(); e.stopPropagation(); folderMenu(pointAnchor(e.clientX, e.clientY), f); } },
      h('button.folder-toggle', { type: 'button', 'aria-expanded': String(!f.collapsed), onclick: toggle, style: { '--fc': f.color || null } },
        icon(f.collapsed ? 'right' : 'down', 14), f.emoji ? h('span.folder-emoji', f.emoji) : icon('book', 16),
        h('span.folder-name', f.name), h('span.count', String(chats.length))),
      sel
        ? (chats.length ? iconBtn(allPicked ? 'checked' : 'unchecked', allPicked ? `Unselect the chats in ${f.name}` : `Select every chat in ${f.name}`, () => {
          for (const c of chats) if (allPicked) sel.delete(c.id); else sel.add(c.id);
          renderSidebar();
        }, 'tiny') : null)
        : [iconBtn('plus', `New chat in ${f.name}`, () => go(`#/new?folder=${f.id}`), 'tiny row-more'),
          iconBtn('more', 'Project options', (e) => folderMenu(e.currentTarget, f), 'tiny row-more')]),
    f.collapsed ? null : h('div.folder-chats', chats.length ? chats.map(chatRow) : h('p.folder-empty', 'Empty. Drag a chat here.')));
  dropTarget(el, f.id);
  return el;
}

function selectBar() {
  const ids = [...S.selecting].filter((id) => chatById(id));
  const n = ids.length;
  const all = visibleOrder();
  const btn = (ic, label, fn, extra = '') => h('button.select-act', { type: 'button', class: extra, disabled: !n, onclick: fn }, icon(ic, 17), h('span', label));
  return h('div.select-bar',
    h('div.select-count',
      h('strong', n ? `${n} selected` : 'Select chats'),
      h('button.link-btn', { type: 'button', onclick: () => { if (n === all.length) S.selecting.clear(); else all.forEach((id) => S.selecting.add(id)); renderSidebar(); } }, n === all.length && n ? 'None' : 'All'),
      iconBtn('x', 'Stop selecting', stopSelecting, 'tiny')),
    h('div.select-acts',
      btn('folder', 'Move', () => moveDialog(ids, stopSelecting)),
      btn('download', 'Export', () => exportDialog({ ids }, n === 1 ? 'this chat' : `${n} chats`, n)),
      btn('trash', 'Delete', () => deleteChats(ids, stopSelecting), 'danger')));
}

/** The extras with a place in the sidebar: Projects before Models (where your work is), the tools after. */
/** The places of the app, as a short list under the name: Today, Projects, Models, and the Tools (Flows, Hands,
 * Voice… every extra that asks for the sidebar), folded into one group that opens in place. */
let todayAsked = false;
ui.setTodayCount = (n) => { // Today and /todo say how many tasks are open; the badge follows at once
  S.todayOpen = n;
  for (const b of document.querySelectorAll('.nav-badge.today')) { b.textContent = n ? String(n) : ''; b.hidden = !n; }
  for (const a of document.querySelectorAll('.hero-todo')) { a.textContent = `${n} to do`; a.parentElement.hidden = !n; } // next to the date of a new chat
};
// reminders (/remind, or a time on a task of Today): one timer for the next one, nothing else running. When it comes
// a notice stays on screen ; the computer's own notification comes from the app's server.
let remindT = 0;
ui.armReminders = (tasks) => {
  clearTimeout(remindT);
  const next = (tasks || []).filter((t) => t.at && !t.rung && !t.done && t.at * 1000 > Date.now() - 1000).sort((a, b) => a.at - b.at)[0];
  if (!next) return;
  const wait = next.at * 1000 - Date.now();
  const MAX_DELAY = 2 ** 31 - 1;
  if (wait > MAX_DELAY) {
    remindT = setTimeout(() => ui.armReminders(tasks), MAX_DELAY);
    return;
  }
  remindT = setTimeout(() => {
    toast(`⏰ ${next.t}`, 'info', 60000);
    window.dispatchEvent(new window.CustomEvent('reminder', { detail: { text: next.t } }));
    setTimeout(() => api('GET', '/api/x/today').then((d) => ui.armReminders(d.tasks)).catch(() => {}), 3000);
  }, Math.max(0, wait));
};
function accountMenu(anchor) {
  openMenu(anchor, [
      { label: 'My account', icon: 'person', onClick: () => go('#/settings?tab=Account') },
      { label: 'Change theme', icon: 'palette', onClick: () => getOther().then((m) => m.themePicker(() => { if (S.route.name === 'settings') ui.renderMain(); })) },
      { label: 'Back up my chats', icon: 'download', onClick: () => exportDialog({ all: true }, 'all chats', S.chats.length) },
      { label: 'Import something shared', desc: 'A model, a notebook, or a backup', icon: 'upload', onClick: () => getShare().then((m) => m.importDialog()) },
      { label: 'How it works', icon: 'book', onClick: () => go('#/guide') },
      'sep',
      { label: 'Log out', icon: 'logout', onClick: () => getOther().then((m) => m.signOut()) },
  ]);
}

function sideNav() {
  const tip = (label, id) => { const k = shortcutKeys(id); return k ? `${label} (${k})` : label; };
  const item = (href, ic, label, active, id, after, onPreload) => h('a.nav-item', {
    href, class: active ? 'active' : '', title: tip(label, id), 'aria-current': active ? 'page' : null,
    onpointerenter: onPreload || null, onfocus: onPreload || null,
  }, icon(ic, 17), h('span.nav-label', label), after || null);
  const on = (x) => S.route.name === 'extra' && S.route.id === x.id;
  const extra = (x) => item(`#/x/${x.id}`, x.icon || 'spark', x.label, on(x), x.id,
    x.id === 'today' ? h('span.nav-badge.today', { hidden: !S.todayOpen }, S.todayOpen ? String(S.todayOpen) : '') : null,
    () => preloadExtra(x.id));
  const side = (S.extras || []).filter((x) => x.sidebar && !toolHidden(x.id));
  const first = side.filter((x) => x.id === 'projects' || x.top);
  let order = [];
  try { order = JSON.parse(localStorage.getItem('side.order') || '[]'); } catch { order = []; }
  const rank = (x) => { const i = order.indexOf(x.id); return i < 0 ? 1000 + (x.order || 0) : i; };
  const tools = side.filter((x) => !first.includes(x)).sort((a, b) => rank(a) - rank(b));
  if (!todayAsked && side.some((x) => x.id === 'today')) {
    todayAsked = true;
    api('GET', '/api/x/today').then((d) => { ui.setTodayCount((d.tasks || []).filter((t) => t.list === 'today' && !t.done).length); ui.armReminders(d.tasks); }).catch(() => {});
  }
  let open = localStorage.getItem('side.tools') === 'open' || tools.some(on);
  const sub = h('div.nav-sub', { hidden: !open, role: 'group', 'aria-label': 'Tools' }, tools.map(extra));
  // the tools in the order you like: drag one above or below another
  let dragged = null;
  for (const a of sub.children) {
    a.draggable = true;
    a.addEventListener('dragstart', (e) => { dragged = a; a.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.getAttribute('href')); });
    a.addEventListener('dragend', () => {
      a.classList.remove('dragging'); dragged = null;
      const ids = [...sub.children].map((x) => x.getAttribute('href').replace('#/x/', ''));
      localStorage.setItem('side.order', JSON.stringify(ids));
    });
    a.addEventListener('dragover', (e) => {
      if (!dragged || dragged === a) return;
      e.preventDefault();
      const r = a.getBoundingClientRect();
      sub.insertBefore(dragged, e.clientY < r.top + r.height / 2 ? a : a.nextSibling);
    });
    a.addEventListener('drop', (e) => e.preventDefault());
  }
  const group = h('div.nav-group-row',
    h('button.nav-item.nav-group', { type: 'button', 'aria-expanded': String(open), onclick: (e) => {
      open = !open;
      localStorage.setItem('side.tools', open ? 'open' : 'closed');
      sub.hidden = !open; e.currentTarget.setAttribute('aria-expanded', String(open));
    } }, icon('box', 17), h('span.nav-label', 'Tools'), h('span.nav-count', String(tools.length)), h('span.nav-chev', icon('down', 13))),
    h('a.nav-group-gear', {
      href: '#/settings?tab=Workspace',
      title: 'Tools & extensions',
      'aria-label': 'Tools & extensions',
      class: S.route.name === 'settings' && S.route.query && S.route.query.tab === 'Workspace' ? 'active' : '',
    }, icon('sliders', 13)));
  return h('nav.side-nav', { 'aria-label': 'Places' },
    first.map(extra),
    item(hubHash(), 'cast', 'Models', HUB.includes(S.route.name) || (S.route.name === 'extra' && (S.extras || []).some((x) => x.hub && x.id === S.route.id)), 'models'),
    tools.length ? [group, sub] : null);
}

/** "New chat": always the model new chats open with, even after you switched in the last new chat. */
ui.newChat = () => {
  S.freshDraft = true;
  if (S.route.name === 'new' && !location.hash.includes('?')) renderMain(); else go('#/new');
};

function renderSidebar() {
  if (!shell) return;
  const sel = S.selecting;
  const pins = settings().pins || {};
  const pinnedChats = (pins.chats || []).map((id) => chatById(id)).filter(Boolean);
  const loose = S.chats.filter((c) => (!c.folder_id || !folderById(c.folder_id)) && !pinnedChats.includes(c));
  const pinnedFolderIds = pins.folders || [];
  const folders = S.folders.filter((f) => pinnedFolderIds.includes(f.id));
  const list = h('nav.chat-list', { 'aria-label': 'Chats' },
    pinnedChats.length ? h('div.pinned', h('div.pinned-head', icon('pin', 13), 'Pinned'), pinnedChats.map(chatRow)) : null,
    folders.map(folderEl), h('div.loose', loose.map(chatRow)),
    !S.chats.length && !folders.length ? h('p.list-empty', 'Your chats will be listed here once you send a first message.') : null);
  dropTarget(list, null);

  const keep = shell.side.querySelector('.chat-list');
  const scroll = keep ? keep.scrollTop : 0;

  const tipKeys = (label, id) => { const k = shortcutKeys(id); return k ? `${label} (${k})` : label; };
  const spaces = Array.isArray(settings().spaces) ? settings().spaces : [];
  const curSpace = activeSpace();
  const switchSpace = async (id) => {
    await saveSettings({ activeSpace: id || '' });
    renderSidebar();
    if (ui.renderTabbar) ui.renderTabbar();
    if (ui.startGlobals) ui.startGlobals(false);
    if (S.route.name === 'settings') ui.renderMain();
  };
  const spaceBtn = spaces.length ? h('button.space-switch', {
    type: 'button',
    title: tipKeys('Switch Workspace Space', 'space'),
    onclick: (e) => openMenu(e.currentTarget, [
      ...spaces.map((sp) => ({
        label: `${sp.icon || '✨'} ${sp.name}`,
        hint: curSpace && curSpace.id === sp.id ? 'active' : `${(sp.tools || []).length} tools`,
        onClick: () => switchSpace(sp.id),
      })),
      'sep',
      { label: 'Manage spaces…', icon: 'sliders', onClick: () => go('#/settings?tab=Workspace') },
    ]),
  }, h('span.space-switch-ic', curSpace.icon || '✨'),
    h('span.space-switch-name', curSpace.name),
    icon('down', 12)) : null;

  clear(shell.side,
    h('div.side-top', h('a.brand-link', { href: '#/new', 'aria-label': `${appName()}, new chat` }, brand(24)),
      h('div.side-top-actions',
        iconBtn('search', tipKeys('Search chats and commands', 'search'), openSearch, 'side-search'),
        iconBtn('compose', tipKeys('New chat', 'new'), () => ui.newChat(), 'side-new'),
        iconBtn('x', 'Close sidebar', () => shell.el.classList.remove('side-open'), 'side-close'))),
    spaceBtn,
    sideNav(),
    h('div.list-head', h('span', 'Chats'),
      sel ? h('button.list-done', { type: 'button', onclick: stopSelecting }, 'Done') : null,
      iconBtn('more', 'Projects, selection, import and export', (e) => openMenu(e.currentTarget, [
        { label: 'New project', icon: 'plus', onClick: newFolder },
        S.chats.length ? { label: 'Select several', icon: 'select', onClick: startSelecting } : null,
        'sep',
        { label: 'Import chats', icon: 'upload', onClick: () => importChats() },
        S.chats.length ? { label: 'Export all chats', icon: 'download', onClick: () => exportDialog({ all: true }, 'all chats', S.chats.length) } : null,
        'sep',
        { label: 'Trash', icon: 'trash', hint: S.trash ? String(S.trash) : '', onClick: ui.openTrash },
      ]), 'tiny')),
    list,
    sel ? selectBar() : null,
    h('div.side-foot', h('button.account', { type: 'button', onclick: (e) => accountMenu(e.currentTarget) }, avatar(S.me, 30), h('span.account-name', S.me.name)),
    memChip(),
    h('a.side-gear', { href: '#/settings', class: S.route.name === 'settings' ? 'active' : '', title: 'Settings', 'aria-label': 'Settings' }, icon('sliders', 18))));
  list.scrollTop = scroll;
}
ui.renderSidebar = renderSidebar;
ui.startGlobals = startGlobals;

// ---------------------------------------------------------------- search: titles and every message
function marked(text, q) {
  const out = [];
  const low = text.toLowerCase(), needle = q.toLowerCase();
  let i = 0;
  for (;;) {
    const at = needle ? low.indexOf(needle, i) : -1;
    if (at < 0) { out.push(text.slice(i)); break; }
    out.push(text.slice(i, at), h('mark', text.slice(at, at + q.length)));
    i = at + q.length;
  }
  return out;
}

function paletteActions() {
  const a = (label, ic, run, words = '') => ({ action: true, title: label, icon: ic, run, words: `${label} ${words}`.toLowerCase() });
  return [
    a('New chat', 'compose', () => ui.newChat()),
    a('Zen mode: only the conversation', 'zen', () => ui.toggleZen(), 'focus fullscreen hide'),
    a('Show or hide the sidebar', 'sidebar', () => ui.toggleSidebar()),
    a('Models', 'cast', () => go('#/models'), 'assistants models'),
    a('Ollama models', 'cpu', () => go('#/ollama'), 'installed download plain'),
    a('New model', 'plus', () => go('#/models/new'), 'create character template'),
    a('Download a model', 'download', () => getPull().then((m) => m.openPull()), 'ollama library pull install'),
    a('Settings', 'sliders', () => go('#/settings'), 'theme font name phone'),
    a('How it works', 'book', () => go('#/guide'), 'help guide tutorial manual'),
    ...(S.extras || []).filter((x) => x.page && !toolHidden(x.id)).map((x) => a(x.label, x.icon || 'spark', () => go(`#/x/${x.id}`), x.blurb || '')),
    ...S.folders.map((f) => a(`Project: ${f.name}`, 'book', () => go(`#/x/projects?f=${f.id}`), 'project folder files')),
    a('Select several chats', 'select', () => startSelecting()),
    a('Trash', 'trash', () => ui.openTrash(), 'deleted restore'),
    a('Import chats', 'upload', () => importChats()),
    a('Export all chats', 'download', () => exportDialog({ all: true }, 'all chats', S.chats.length), 'backup'),
    a('New project', 'book', () => newFolder()),
    a('Log out', 'logout', () => getOther().then((m) => m.signOut()), 'switch account'),
  ];
}

function openSearch() {
  if (document.querySelector('.palette')) return;
  const actions = paletteActions();
  let q = '', items = [], active = 0, pending = false, ticket = 0;
  const input = h('input.palette-input', { type: 'search', placeholder: 'Search chats, projects, Notebooks, transcripts, Today…', 'aria-label': 'Search workspace', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div.palette-list', { role: 'listbox' });
  const open = (it) => { m.close(); if (it.hash) go(it.hash); else if (it.action) it.run(); else go(it.message_id ? `#/c/${it.chat_id}?m=${it.message_id}` : `#/c/${it.chat_id}`); };
  const recent = () => [...S.chats.slice(0, 6).map((c) => ({ chat_id: c.id, title: c.title })), ...actions.slice(0, 8)];
  const matching = (low) => actions.filter((x) => x.words.includes(low));
  const paint = () => {
    active = Math.max(0, Math.min(active, items.length - 1));
    clear(list,
      items.map((it, i) => h('button.palette-item', { type: 'button', role: 'option', class: i === active ? 'active' : '', 'aria-selected': String(i === active), onclick: () => open(it) },
        (it.action || it.hash) ? h('span.palette-icon', icon(it.icon || 'spark', 18)) : avatar(chatEntity(chatById(it.chat_id) || {}), 26),
        h('span.palette-text', h('strong', marked(it.title, it.snippet ? '' : q)), it.snippet ? h('span.palette-snippet', marked(it.snippet, q)) : null),
        it.hash ? h('span.tag', it.kind || 'workspace') : it.action ? h('span.tag', 'action') : it.role ? h('span.tag', it.role === 'user' ? 'you' : 'reply') : null)),
      items.length ? null : h('p.dim.palette-empty', pending ? 'Searching…' : 'Nothing found. Search looks across chats, projects, Notebooks, transcripts, Books, and Today.'));
    const el = list.querySelector('.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  };
  const look = debounce(async () => {
    const asked = q;
    if (asked.length < 2) return;
    const mine = ++ticket;
    try {
      const r = await api('GET', `/api/search?q=${encodeURIComponent(asked)}`);
      if (mine !== ticket) return;
      items = [...matching(asked.toLowerCase()), ...r.results];
    } catch { if (mine !== ticket) return; }
    pending = false;
    paint();
  }, 170);
  input.addEventListener('input', () => {
    q = input.value.trim();
    active = 0;
    const low = q.toLowerCase();
    if (q.length < 2) { ticket++; pending = false; items = q ? matching(low) : recent(); paint(); return; }
    items = [...matching(low), ...S.chats.filter((c) => c.title.toLowerCase().includes(low)).slice(0, 15).map((c) => ({ chat_id: c.id, title: c.title }))];
    pending = true;
    paint();
    look();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active += e.key === 'ArrowDown' ? 1 : -1; if (active < 0) active = items.length - 1; if (active >= items.length) active = 0; paint(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) open(items[active]); }
  });
  items = recent();
  paint();
  const m = openModal({ title: 'Search chats', bare: true, top: true, cls: 'palette',
    body: h('div', h('label.palette-box', icon('search', 18), input, h('kbd', 'Esc')), list) });
  input.focus();
}

// ---------------------------------------------------------------- routing
function parseHash(hash) {
  const raw = hash.replace(/^#\/?/, '');
  const cut = raw.indexOf('?');
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const query = Object.fromEntries(new URLSearchParams(cut < 0 ? '' : raw.slice(cut + 1)));
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'c' && parts[1]) return { name: 'chat', id: parts[1], query };
  if (parts[0] === 'models') return parts[1] ? { name: 'editor', id: parts[1], query } : { name: 'models', query };
  if (parts[0] === 'templates' && parts[1]) return { name: 'template', id: parts[1], query };
  if (parts[0] === 'library' || parts[0] === 'ollama') return { name: 'ollama', query };
  if (parts[0] === 'settings') return { name: 'settings', query };
  if (parts[0] === 'guide') return { name: 'guide', query };
  if (parts[0] === 'contacts') return { name: 'contacts', query };
  if (parts[0] === 'x') return { name: 'extra', id: parts[1] || '', query };
  return { name: 'new', query };
}

let currentHash = location.hash;

/** Change the address without redrawing the page (a draft that just became a real chat, a search hit that was shown). */
ui.adoptHash = (hash) => {
  history.replaceState(null, '', hash);
  currentHash = hash;
  S.route = parseHash(hash);
  renderSidebar();
};

async function route() {
  if (!S.me || !shell) return;
  if (!/^#\/(c\/|new)/.test(location.hash || '#/new') && location.hash) ui.toggleZen(false); // zen is for a conversation: another page comes with the sidebar
  if (S.dirty && location.hash !== currentHash) {
    const target = location.hash;
    history.replaceState(null, '', currentHash || '#/new');
    const leave = await confirmDialog({ title: 'Leave without saving?', message: 'Your changes on this page have not been saved.', confirm: 'Discard changes', danger: true });
    if (!leave) return;
    S.dirty = false;
    location.hash = target;
    return;
  }
  currentHash = location.hash;
  S.route = parseHash(location.hash);
  if (!(S.route.name === 'extra' && ['reel', 'vinyl'].includes(S.route.id))) {
    S.returnHash = location.hash || '#/new';
  }
  leaveTemp(S.route);
  if (!['chat', 'new'].includes(S.route.name) && S.chatTheme) { S.chatTheme = null; applySettings(); }
  shell.el.classList.remove('side-open');
  renderSidebar();
  renderTabbar();
  renderMain();
}

function renderMain() {
  if (!shell) return;
  leaveCurrentView();
  const m = shell.main;
  const r = S.route;
  // a page that needs the whole width (Flows) opens with the sidebar out of the way; the menu button brings it back
  shell.el.classList.remove('side-away'); // wide tools keep the sidebar: it is how you move around
  const seq = ++renderSeq;
  let res = null;
  if (r.name === 'chat') res = renderChat(m, r.id);
  else if (r.name === 'models') res = getModels().then((mod) => (seq === renderSeq ? mod.renderModels(m) : null));
  else if (r.name === 'ollama') res = getModels().then((mod) => (seq === renderSeq ? mod.renderOllama(m) : null));
  else if (r.name === 'editor') res = getModels().then((mod) => (seq === renderSeq ? mod.renderEditor(m, r.id) : null));
  else if (r.name === 'template') res = getModels().then((mod) => (seq === renderSeq ? mod.renderTemplateEditor(m, r.id) : null));
  else if (r.name === 'settings') res = getOther().then((mod) => (seq === renderSeq ? mod.renderSettings(m) : null));
  else if (r.name === 'guide') res = getGuide().then((mod) => (seq === renderSeq ? mod.renderGuide(m) : null));
  else if (r.name === 'contacts') { go(hasCharactersTool() ? '#/x/characters' : '#/models', true); return; }
  else if (r.name === 'extra') res = renderExtra(m, r.id);
  else res = renderNew(m);
  if (typeof res === 'function') unmountView = res;
  else if (res && typeof res.then === 'function') {
    res.then((fn) => { if (typeof fn === 'function') { if (seq === renderSeq) unmountView = fn; else fn(); } }).catch(() => {});
  }
}
ui.renderMain = renderMain;

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('keydown', (e) => {
  if (!S.me || !shell) return;
  const pressed = (e.ctrlKey || e.metaKey || e.altKey || (e.shiftKey && e.key === 'Escape')) && !document.querySelector('.key-listening') ? keyOf(e) : '';
  const hit = pressed ? SHORTCUTS.find((sc) => shortcutKeys(sc.id) === pressed) : null;
  if (hit) {
    e.preventDefault();
    const inChat = S.route.name === 'chat' || S.route.name === 'new';
    if (hit.id === 'new') ui.newChat();
    else if (hit.id === 'focus') { const box = document.querySelector('.composer-input'); if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } }
    else if (hit.id === 'search') openSearch();
    else if (hit.id === 'models') go(hubHash());
    else if (hit.id === 'space') {
      const list = Array.isArray(settings().spaces) ? settings().spaces : [];
      if (list.length > 1) {
        const cur = settings().activeSpace || (list[0] && list[0].id) || '';
        const idx = list.findIndex((x) => x.id === cur);
        const nextSp = list[(idx + 1) % list.length];
        saveSettings({ activeSpace: nextSp.id }).then(() => {
          renderSidebar();
          if (ui.renderTabbar) ui.renderTabbar();
          if (ui.startGlobals) ui.startGlobals(false);
          if (S.route.name === 'settings') ui.renderMain();
          toast(`Space: ${nextSp.icon || '✨'} ${nextSp.name}`);
        }).catch(() => {});
      }
    }
    else if (hit.extra && (S.extras || []).some((x) => x.id === hit.extra) && !toolHidden(hit.extra)) go(`#/x/${hit.extra}`);
    else if (hit.id === 'zen') ui.toggleZen();
    else if (hit.id === 'think' && inChat && ui.chatThink) ui.chatThink();
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && ['chat', 'new'].includes(S.route.name)
    && !e.target.closest('input, textarea, select, [contenteditable="true"], .modal-wrap, .menu, .palette') && !document.querySelector('.modal-wrap, .menu, .palette')) {
    const box = document.querySelector('.composer-input'); // start typing anywhere in a chat: it goes into the box
    if (box && !box.disabled) box.focus();
  } else if (e.key === 'Escape' && !document.querySelector('.modal-wrap, .menu')) {
    if (S.selecting) stopSelecting();
    else if (shell.el.classList.contains('zen') && !document.querySelector('.msg.editing')) ui.toggleZen(false);
  }
});

// day and night themes: follow the system switch, or the clock
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S.me) applySettings(); });
setInterval(() => { if (S.me && settings().themeMode === 'clock' && themeNow() !== S.themeShown) applySettings(); }, 60000);

// "Install as an app": the browser needs a service worker to offer it (ours does nothing else)
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });
window.addEventListener('appinstalled', () => { S.installPrompt = null; });
window.addEventListener('l1oid-toast', (e) => { if (e && e.detail) toast(String(e.detail)); });

boot().catch((e) => toast(e.message, 'error'));
