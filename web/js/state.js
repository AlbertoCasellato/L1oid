// Shared state and the small pieces every view needs.
import { h, api, fileUrl, initial, iconBtn } from './dom.js';
import { applyLook, themeById } from './themes.js';
import { TEMPLATES } from './templates.js';

export const S = {
  app: null,
  users: [],
  me: null,
  firstRun: false,
  personas: [],
  folders: [],
  chats: [],
  templates: [], // your own templates for new models
  themes: [], // theme files from the themes folder
  fonts: [], // font files from the fonts folder
  ollama: { ok: null, models: [], error: null, url: '' },
  chat: null, // the open chat, with messages. A chat that has no message yet is a draft: { id: 'draft', draft: true }
  route: { name: 'new' },
  drafts: {},
  dirty: false, // unsaved edits in an editor
  selecting: null, // a Set of chat ids while several chats are being selected
  trash: 0, // how many chats are in the trash
  chatTheme: null, // the theme of the model whose chat is open, if it has one
  busyElsewhere: new Set(), // chats whose reply is being written without this tab watching (after a reload)
  extras: [], // optional pages from the extras/ folder
  chatHooks: [], // optional UI/feature hooks registered by installed tools
};

// filled in by app.js so views can ask the shell to redraw without importing it
export const ui = { renderSidebar() {}, renderMain() {}, toggleSidebar() {}, signedOut() {}, adoptHash() {}, reloadData() {}, toggleZen() {}, openTrash() {},
  registerChatHook(hook) {
    if (!hook) return () => {};
    S.chatHooks.push(hook);
    return () => { const i = S.chatHooks.indexOf(hook); if (i >= 0) S.chatHooks.splice(i, 1); };
  },
};

export const personaById = (id) => S.personas.find((p) => p.id === id) || null;
export const folderById = (id) => S.folders.find((f) => f.id === id) || null;
export const chatById = (id) => S.chats.find((c) => c.id === id) || null;
export const appName = () => (S.app && S.app.name) || 'Chat';

/** Built-in and own templates, in one shape. */
export const allTemplates = () => [...TEMPLATES, ...S.templates.map((t) => ({ icon: 'feather', ...t, own: true }))];
export const templateById = (id) => allTemplates().find((t) => t.id === id) || null;

export function chatEntity(chat) {
  const p = chat && chat.persona_id ? personaById(chat.persona_id) : null;
  if (p) return withScenario(p, chat.overrides); // [scenarios]
  const model = (chat && chat.model) || 'No model';
  return rawEntity(model);
}

/** [scenarios] The model as a chat sees it: the parts its scenario rewrites (same as with_scenario in server.py). */
export function withScenario(p, overrides) {
  const id = overrides && overrides.scenario;
  const sc = id ? (p.scenarios || []).find((x) => x.id === id) : null;
  return sc ? { ...p, ...sc.fields, scenario: { id: sc.id, name: sc.name, you: sc.you } } : p;
}

const RAW_COLORS = ['#5b7cfa', '#3fae7c', '#e5735c', '#a66bf2', '#f2b84b', '#3ab7c9', '#d6336c', '#9aa35b'];

/** The name you gave an Ollama model in the app (its icon dialog), or Ollama's own. */
export function modelName(model) {
  const mine = ((S.me && S.me.settings && S.me.settings.modelLooks) || {})[model];
  if (mine && mine.label) return mine.label;
  if (model === 'auto') return appName();
  const cloud = /^(.+)@([a-z0-9][a-z0-9-]*)$/.exec(model || ''); // a cloud model, "gemini-3.5-flash@gemini": the service is said next to it
  return cloud && isCloud(model) ? cloud[1].replace(/^[\w.-]+\//, '') : model;
}

/** A model that runs at a cloud service (Settings > Cloud models), not in Ollama. */
export function isCloud(name) {
  return !!(S.ollama && (S.ollama.models || []).some((m) => m.name === name && m.cloud));
}
/** The service of a cloud model ("Google Gemini"), or ''. */
export function cloudOf(name) {
  const m = S.ollama && (S.ollama.models || []).find((x) => x.name === name && x.cloud);
  return m ? m.cloud : '';
}

// The icon of a plain Ollama model, drawn from its name, like an app icon: a rounded tile in the colour of its family
// (every Gemma blue, every Qwen purple, every Llama teal), its size big inside (E2B, 0.6B, 8B), and a glow of another
// colour from the lower right corner for the special kinds (red uncensored, green coder, yellow vision, lilac reasoning). Embedding models, which do not
// chat, are only outlined. Families not listed here get a colour from their name.
const FAMILIES = [ // finetunes first: dolphin-mistral is a Dolphin, hermes3-llama a Hermes
  ['dolphin', '#1fa9b8'], ['hermes', '#a35ee0'], ['deepseek', '#4d5bd6'], ['gemma', '#2f74f0'], ['qwen', '#9b3fe0'],
  ['mixtral', '#f07a33'], ['ministral', '#f07a33'], ['mistral', '#f07a33'], ['llama', '#0f9fae'], ['phi', '#2fb37a'],
  ['granite', '#64748b'], ['smollm', '#e3ad2f'], ['olmo', '#d9537b'], ['cogito', '#c2603c'], ['exaone', '#c93a6a'],
  ['falcon', '#8c6d4f'], ['lfm', '#d9785f'], ['nemotron', '#76b041']];
const KINDS = [[/abliterat|uncensor|heretic|unfilter/, '#ff4d6d'], [/coder|code\b|starcoder|codestral/, '#2fd18a'], [/vl\b|vision|llava/, '#ffc23d'], [/r1\b|think|reason/, '#b993ff']];

export function modelLogo(model) {
  const low = model.toLowerCase();
  const [path, tag = ''] = low.split(':');
  const short = path.split('/').pop();
  const known = FAMILIES.find(([k]) => short.includes(k));
  let sum = 0;
  for (const ch of short.replace(/[\d._-]+/g, '')) sum = (sum * 31 + ch.charCodeAt(0)) % 9973;
  const family = known ? known[0] : (short.split(/[-_.\d]/).find(Boolean) || short);
  const version = (known && new RegExp(`${known[0]}[-_]?(\\d+(?:\\.\\d+)?)(?![\\d.]*[bm](?:$|[-_]))`).exec(short) || [])[1] || '';
  const size = /^(e?\d+(?:\.\d+)?[bm])(?![a-z])/.exec(tag) || /(?:^|[-_])(e?\d+(?:\.\d+)?[bm])(?=$|[-_])/.exec(short) || /(e?\d+(?:\.\d+)?[bm])\b/.exec(tag);
  const label = size ? size[1].toUpperCase() : `${family[0].toUpperCase()}${version.split('.')[0]}`;
  const accent = (KINDS.find(([re]) => re.test(low)) || [])[1] || null;
  return { color: known ? known[1] : RAW_COLORS[sum % RAW_COLORS.length], label, accent,
    embed: /embed|bge|minilm|nomic|snowflake-arctic|mxbai|\be5\b|gte/.test(low), family: `${family}${version ? ` ${version}` : ''}` };
}

const mix = (hex, to, k) => { // hex colour k of the way to white (to = 255) or black (to = 0)
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return hex;
  return `#${m.slice(1).map((x) => Math.round(parseInt(x, 16) + (to - parseInt(x, 16)) * k).toString(16).padStart(2, '0')).join('')}`;
};
function ink(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return '#fff';
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.66 ? '#17181c' : '#fff';
}
/** The logo, drawn with CSS backgrounds (no SVG gradients: they need ids, and some browsers and themes lose them).
 * Layers, top first: a soft light from above, the glow of a special kind from the lower right corner, the family's colour. */
function logoEl(lg, size) {
  const n = lg.label.length;
  const fs = size * (n <= 2 ? 0.39 : n === 3 ? 0.31 : n === 4 ? 0.26 : 0.21);
  const style = { width: `${size / 16}rem`, height: `${size / 16}rem`, fontSize: `${fs / 16}rem` };
  if (lg.embed) Object.assign(style, { background: `${lg.color}1f`, border: `1.5px dashed ${lg.color}b3`, color: mix(lg.color, 255, 0.25) });
  else {
    Object.assign(style, { color: lg.accent ? '#fff' : ink(lg.color), background: [
      'linear-gradient(180deg, rgba(255, 255, 255, .22), rgba(255, 255, 255, 0) 50%)',
      lg.accent ? `radial-gradient(80% 80% at 100% 100%, ${lg.accent}, ${lg.accent}8c 42%, ${lg.accent}00 100%)` : null, // the upper left keeps the family's colour
      `linear-gradient(135deg, ${mix(lg.color, 255, 0.2)}, ${mix(lg.color, 0, 0.2)})`].filter(Boolean).join(', ') });
  }
  return h('span.avatar.logo', { class: lg.embed ? 'embed' : '', title: lg.family, style }, h('span', lg.label));
}

/** A plain Ollama model as something with a face: the look you gave it, or its logo drawn from its name. */
export function rawEntity(model) {
  if (model === 'auto') {
    const mine = ((S.me && S.me.settings && S.me.settings.modelLooks) || {}).auto || {};
    return { raw: true, name: mine.label || appName(), base_model: 'auto', color: mine.color || '#d97757', avatar: mine.avatar || null, glyph: mine.emoji || '⚡', logo: null };
  }
  const mine = ((S.me && S.me.settings && S.me.settings.modelLooks) || {})[model] || {};
  const logo = modelLogo(model);
  if (mine.color) logo.color = mine.color;
  return { raw: true, name: mine.label || model, base_model: model, color: logo.color,
    avatar: mine.avatar || null, glyph: mine.emoji || logo.label, logo: mine.emoji || mine.avatar ? null : logo };
}

export function modelInstalled(name) {
  if (name === 'auto') return true;
  if (!S.ollama.ok) return true; // unknown: don't cry wolf
  return S.ollama.models.some((m) => m.name === name || m.name === `${name}:latest`);
}

/** Light letters on a very dark colour (any colour can be picked now), dark ones on the rest. */
function inkOn(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.2 ? 'rgba(255, 255, 255, .85)' : null;
}

export function avatar(ent, size = 32) {
  if (ent.raw && ent.logo) return logoEl(ent.logo, size);
  return h('span.avatar', { class: ent.raw ? 'raw' : '', style: { '--c': ent.color || '#8d99ae', color: inkOn(ent.color), width: `${size / 16}rem`, height: `${size / 16}rem`, fontSize: `${(size * (ent.raw && (ent.glyph || '').length > 1 ? 0.36 : 0.45)) / 16}rem` } },
    ent.avatar ? h('img', { src: fileUrl(ent.avatar), alt: '', loading: 'lazy', draggable: false}) : ent.glyph || initial(ent.name));
}

export function portrait(ent, { sub, onclick, actions, label } = {}) {
  return h('div.portrait', { style: { '--c': ent.color || '#8d99ae' } },
    h('button.portrait-face', { type: 'button', onclick, 'aria-label': label || `Chat with ${ent.name}` },
      ent.avatar ? h('img', { src: fileUrl(ent.avatar), alt: '', loading: 'lazy', draggable: false })
        : h('span.portrait-letter', { 'aria-hidden': 'true' }, initial(ent.name)),
      h('span.portrait-info', h('strong', ent.name), sub ? h('span', sub) : null)),
    actions ? h('div.portrait-actions', actions) : null);
}

export function go(hash) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

export async function refreshOllama() {
  try {
    const r = await api('GET', '/api/ollama/models');
    S.ollama = { ok: r.ok, models: r.models || [], error: r.error, url: r.url, down: !!r.ollama_down };
  } catch (e) {
    S.ollama = { ok: false, models: [], error: e.message, url: '' };
  }
  return S.ollama;
}

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  theme: 'l1oid-dark', fontUi: 'theme', fontRead: 'serif', size: 'm', showStats: true, warmUp: true, bubbles: true, defaultModel: null,
  themeMode: 'fixed', themeNight: 'l1oid-dark', dayStart: '07:00', nightStart: '19:00', // day and night themes
  aiTitles: true, commands: [], thinkOff: true, doubt: false,
  keepAlive: '', keys: {},
};

// ---------------------------------------------------------------- keyboard shortcuts (yours to change in Settings)
export const SHORTCUTS = [
  { id: 'new', label: 'New chat', keys: 'Ctrl+Shift+O' },
  { id: 'search', label: 'Search chats and commands', keys: 'Ctrl+K' },
  { id: 'models', label: 'Models and Compare', keys: 'Alt+M' },
  { id: 'space', label: 'Switch Workspace Space', keys: 'Alt+S' },
  { id: 'today', label: 'Today: your list for the day', keys: 'Alt+J', extra: 'today' },
  { id: 'projects', label: 'Projects', keys: 'Alt+P', extra: 'projects' },
  { id: 'zen', label: 'Zen mode: only the conversation', keys: 'Alt+Z' },
  { id: 'think', label: 'Thinking on or off in the open chat', keys: 'Alt+T' },
  { id: 'focus', label: 'Back to the message box (or just start typing)', keys: 'Shift+Escape' },
];

/** "Ctrl+Shift+O" for a key press, or '' when it is a modifier on its own. */
export function keyOf(e) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified'].includes(e.key)) return '';
  const k = e.code && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.code && /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', k].filter(Boolean).join('+');
}

export const shortcutKeys = (id) => {
  const mine = (settings().keys || {})[id];
  return mine != null ? mine : (SHORTCUTS.find((s) => s.id === id) || {}).keys || '';
};

const minutes = (hhmm) => { const [h, m] = String(hhmm || '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

/** Which theme applies right now: the open chat's own, else the active Space's, else day/night, else your theme. */
export function themeNow() {
  const s = settings();
  if (S.chatTheme) return S.chatTheme;
  const sp = activeSpace();
  if (sp && sp.theme) return sp.theme;
  if (!s.themeNight || s.themeMode === 'fixed') return s.theme;
  let night;
  if (s.themeMode === 'system') night = window.matchMedia('(prefers-color-scheme: dark)').matches;
  else {
    const now = new Date().getHours() * 60 + new Date().getMinutes();
    const d = minutes(s.dayStart), n = minutes(s.nightStart);
    night = d < n ? !(now >= d && now < n) : (now >= n && now < d);
  }
  return night ? s.themeNight : s.theme;
}

export function settings() {
  const mine = (S.me && S.me.settings) || {};
  const s = { ...DEFAULTS, ...mine };
  if (!mine.fontRead && mine.font) s.fontRead = mine.font; // the name this setting had in version 1.0
  return s;
}

export function applySettings() {
  const s = settings();
  S.themeShown = themeNow();
  applyLook({ theme: themeById(S.themeShown, S.themes), fontUi: s.fontUi, fontRead: s.fontRead, size: s.size, fonts: S.fonts, appName: appName() });
  if (!document.title.startsWith('● ')) document.title = appName();
}

export async function saveSettings(patch) {
  S.me.settings = { ...(S.me.settings || {}), ...patch };
  applySettings();
  try {
    await api('PATCH', '/api/me', { settings: patch });
  } catch { /* cosmetic; will retry on next change */ }
}

// ---------------------------------------------------------------- who a new chat talks to
const sameTarget = (a, b) => !!a && !!b && (a.persona_id ? a.persona_id === b.persona_id : !b.persona_id && a.model === b.model);

export function isDefault(target) {
  return sameTarget(settings().defaultModel, target);
}

export function setDefault(target) {
  return saveSettings({ defaultModel: target.persona_id ? { persona_id: target.persona_id } : { model: target.model } });
}

/** The model a new chat opens with: your default, else whoever you talked to last, else the first one there is. */
export function defaultTarget() {
  const d = settings().defaultModel;
  if (d && d.persona_id && personaById(d.persona_id)) return { persona_id: d.persona_id };
  if (d && d.model && (S.ollama.ok !== true || modelInstalled(d.model))) return { model: d.model };
  for (const c of S.chats) {
    if (c.persona_id && personaById(c.persona_id)) return { persona_id: c.persona_id };
    if (!c.persona_id && c.model) return { model: c.model };
  }
  if (S.personas.length) return { persona_id: S.personas[0].id };
  const chatty = S.ollama.models.find((m) => !/embed|bge|minilm|nomic|snowflake-arctic|mxbai|\be5\b|gte/i.test(m.name)); // not a model that only embeds
  if (chatty) return { model: chatty.name };
  return null;
}

/** Standard header for a page: sidebar toggle, title, optional actions. */
export function viewHead(title, ...actions) {
  return h('header.view-head',
    iconBtn('sidebar', 'Show or hide the sidebar', () => ui.toggleSidebar(), 'side-toggle'),
    typeof title === 'string' ? h('h1', title) : title,
    h('div.view-actions', actions));
}

// ---------------------------------------------------------------- the Models section: assistants, Ollama, Compare
export const HUB = ['models', 'ollama', 'editor', 'template'];
/** A model is a character when it has the tag "character": only split out when the Characters tool is installed. */
export const isCharacter = (p) => (p.tags || []).some((t) => t.toLowerCase() === 'character');
export const hasCharactersTool = () => (S.extras || []).some((x) => x.id === 'characters') && !toolHidden('characters');
/** Where the sidebar's Models link goes: the tab you used last, else your assistants. */
export const hubHash = () => {
  const t = settings().hubTab;
  const extra = /^x\//.test(t || '') && (S.extras || []).some((x) => x.hub && `x/${x.id}` === t);
  if (['models', 'ollama'].includes(t) || extra) return `#/${t}`;
  return S.personas.length ? '#/models' : '#/ollama';
};
/** The head of the pages of Models: Assistants, Ollama, Compare; on the right, New. */
export function hubHead(active, ...actions) {
  if (settings().hubTab !== active) saveSettings({ hubTab: active });
  const tab = (id, label, n) => h('a.hub-tab', { href: `#/${id}`, 'aria-current': id === active ? 'page' : null }, label, n ? h('small', String(n)) : null);
  const count = hasCharactersTool() ? S.personas.filter((p) => !isCharacter(p)).length : S.personas.length;
  return viewHead(h('nav.hub-tabs', { 'aria-label': 'Models' },
    tab('models', 'Assistants', count),
    tab('ollama', 'Ollama', (S.ollama.models || []).length),
    ...(S.extras || []).filter((x) => x.hub).map((x) => tab(`x/${x.id}`, x.label))), ui.helpBtn ? ui.helpBtn(active === 'x/compare' ? 'compare' : 'models') : null, ...actions, ui.hubActions ? ui.hubActions() : null); // extras that belong here (Compare)
}

/** "/remind" words → { at: ms, text } or null. Understands 18:00, 9.30, in 20 min, in 2 h, 45m, tomorrow 9:00.
 * A time already past today means tomorrow. */
export function parseRemind(s) {
  const t = String(s || '').trim();
  let m = /^(?:in)?\s*(\d+(?:[.,]\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)\b\s*(.*)$/i.exec(t);
  if (m) {
    const n = parseFloat(m[1].replace(',', '.')), hrs = /^(h|hr|hrs|hour|hours)$/i.test(m[2]);
    return m[3].trim() ? { at: Date.now() + n * (hrs ? 3600e3 : 60e3), text: m[3].trim() } : null;
  }
  m = /^(tomorrow)?\s*(at)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s+(.+)$/i.exec(t);
  if (!m || !(m[1] || m[2] || m[4] || m[5])) return null; // "3 cats" is not a time; "at 3", "3:00", "3pm", "tomorrow 3" are
  m = [m[0], m[1], m[3], m[4], m[5], m[6]];
  let hh = Number(m[2]);
  const mm = Number(m[3] || 0);
  if (m[4] && /pm/i.test(m[4]) && hh < 12) hh += 12;
  if (m[4] && /am/i.test(m[4]) && hh === 12) hh = 0;
  if (hh > 23 || mm > 59) return null;
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  if (m[1] || d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return { at: d.getTime(), text: m[5].trim() };
}

/** A reminder's moment in words: 18:00, tomorrow 9:00, or Mon 9:00. */
export function remindWhen(ms) {
  const d = new Date(ms), now = new Date(), hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(d.toDateString()) - new Date(now.toDateString())) / 864e5);
  return days === 0 ? hm : days === 1 ? `tomorrow ${hm}` : days === -1 ? `yesterday ${hm}` : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${hm}`;
}

export const MANAGED_TOOL_EXCLUDE = new Set(['projects']);

/** Currently active Workspace Space inside this account, or null when no Spaces exist. */
export const activeSpace = () => {
  const st = settings();
  if (!Array.isArray(st.spaces) || !st.spaces.length) return null;
  return st.spaces.find((x) => x && x.id === st.activeSpace) || st.spaces[0];
};

/** A tool switched off in Settings > Workspace (or hidden by the active Space): not in sidebar, phone Tools, Ctrl+K. */
export const toolHidden = (id) => {
  const ex = (S.extras || []).find((x) => x.id === id);
  if (ex && (ex.top || MANAGED_TOOL_EXCLUDE.has(id))) return false;
  const sp = activeSpace();
  if (sp) return !Array.isArray(sp.tools) || !sp.tools.includes(id);
  const st = (S.me && S.me.settings) || {};
  if (ex && ex.default_off) return !(st.shownTools || []).includes(id);
  return (st.hiddenTools || []).includes(id);
};
