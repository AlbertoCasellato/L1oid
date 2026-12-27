// Themes and fonts.
// A theme is a small object: a name, fifteen colours, an interface font and a corner style.
// The built-in ones live here; your own are JSON files in the "themes" folder next to server.py
// (made with the theme editor in Settings, or written by hand: same shape as the entries below).
import { esc } from './dom.js';

export const THEME_KEYS = ['bg', 'panel', 'surface', 'raise', 'line', 'text', 'dim', 'accent', 'on-accent',
  'user', 'on-user', 'em', 'danger', 'ok', 'code'];

// What each colour is used for, in the order the editor shows them.
export const COLOR_LABELS = {
  bg: ['Background', 'Behind the conversation'],
  text: ['Text', 'Everything you read'],
  accent: ['Accent', 'Buttons, links, the send button'],
  panel: ['Sidebar', 'The column with your chats'],
  surface: ['Cards and fields', 'Input boxes, menus, cards'],
  raise: ['Hover and selection', 'A step lighter or darker than cards'],
  line: ['Lines', 'Borders and dividers'],
  dim: ['Quiet text', 'Hints, dates, secondary labels'],
  'on-accent': ['Text on accent', 'Labels on coloured buttons'],
  user: ['Your bubble', 'Behind your own messages'],
  'on-user': ['Your bubble text', 'Text inside your messages'],
  em: ['Italic text', 'Italic and emphasized text'],
  code: ['Code blocks', 'Behind code and file previews'],
  danger: ['Warnings', 'Errors and delete buttons'],
  ok: ['Success', 'The “connected” dot'],
};

const t = (id, name, dark, c, extra = {}) => ({ id, name, dark, font: 'sans', corners: 'round', builtin: true, colors: c, ...extra });

export const BUILTIN_THEMES = [
  t('l1oid-dark', 'L1øıd Dark', true, { bg: '#17171a', panel: '#111114', surface: '#212126', raise: '#2c2c33', line: '#3b3b44', text: '#f1f0ee', dim: '#9696a0', accent: '#f26b7a', 'on-accent': '#1d070a', user: '#2d2024', 'on-user': '#f6eff0', em: '#78d1c2', danger: '#ff6b6b', ok: '#9ed477', code: '#0e0e11' }),
  t('l1oid-light', 'L1øıd Light', false, { bg: '#f6f6f8', panel: '#ececef', surface: '#ffffff', raise: '#e1e1e7', line: '#ceced7', text: '#1e1e26', dim: '#646472', accent: '#bf3048', 'on-accent': '#ffffff', user: '#f5e3e6', 'on-user': '#331018', em: '#1a756a', danger: '#c22b3d', ok: '#427d2e', code: '#ececef' }),
];

// ---------------------------------------------------------------- colour maths
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
export const validHex = (v) => /^#[0-9a-f]{6}$/i.test(v || '');

/** a moved towards b by t (0..1) */
export function mix(a, b, amount) {
  const x = rgb(a), y = rgb(b);
  return hex(x.map((v, i) => v + (y[i] - v) * amount));
}

/** perceived brightness, 0 (black) to 1 (white) */
export function lum(c) {
  const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Fifteen colours that work together, from the three that matter. */
export function deriveColors(bg, text, accent) {
  const dark = lum(bg) < 0.3;
  return {
    dark,
    colors: {
      bg, text, accent,
      panel: dark ? mix(bg, '#000000', 0.28) : mix(bg, text, 0.055),
      surface: dark ? mix(bg, text, 0.06) : mix(bg, '#ffffff', 0.75),
      raise: mix(bg, text, dark ? 0.13 : 0.1),
      line: mix(bg, text, dark ? 0.2 : 0.18),
      dim: mix(text, bg, 0.38),
      'on-accent': lum(accent) > 0.4 ? mix(accent, '#000000', 0.86) : '#ffffff',
      user: mix(bg, accent, dark ? 0.2 : 0.18),
      'on-user': text,
      em: mix(text, accent, 0.45),
      danger: dark ? '#ff7a7a' : '#c62f3b',
      ok: dark ? '#7fd6a0' : '#1f8a55',
      code: dark ? mix(bg, '#000000', 0.35) : mix(bg, text, 0.05),
    },
  };
}

// ---------------------------------------------------------------- fonts
const STACKS = {
  sans: '"Bricolage Grotesque", system-ui, -apple-system, "Segoe UI", sans-serif',
  serif: '"Newsreader", Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, "JetBrains Mono", "Fira Code", "DejaVu Sans Mono", Menlo, Consolas, monospace',
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};
export const FONT_CHOICES = [['sans', 'Bricolage Grotesque (sans)'], ['serif', 'Newsreader (serif)'], ['mono', 'Monospace'], ['system', 'Your system font']];

const loaded = new Set();

/** Registers the files of one family from the fonts folder; the browser fetches them only when they are used. */
function loadFamily(family, files) {
  for (const f of files) {
    if (f.family !== family || loaded.has(f.file)) continue;
    loaded.add(f.file);
    try {
      const face = new FontFace(family, `url("/user-fonts/${encodeURIComponent(f.file)}")`, { weight: f.weight, style: f.style });
      document.fonts.add(face);
    } catch { /* an unreadable file is simply skipped */ }
  }
}

/** A setting value ('sans', 'serif', 'mono', 'system' or 'f:Family Name') to a CSS font stack. */
function stack(choice, files) {
  if (choice && choice.startsWith('f:')) {
    const family = choice.slice(2);
    if (files.some((f) => f.family === family)) {
      loadFamily(family, files);
      return { css: `"${family.replace(/["\\]/g, '')}", ${STACKS.system}`, kind: 'custom' };
    }
    return null; // the file was removed
  }
  return STACKS[choice] ? { css: STACKS[choice], kind: choice } : null;
}

const READ_METRICS = { serif: ['1.125rem', '1.6'], sans: ['1.0625rem', '1.55'], system: ['1.0625rem', '1.55'], custom: ['1.0625rem', '1.55'], mono: ['0.9375rem', '1.6'] };
const SIZES = { s: '15px', m: '16px', l: '17.5px', xl: '19.5px' };
/** The text size of the whole interface: one of the old names, or a number of pixels (14 to 26). */
const sizeOf = (v) => (SIZES[v] || (Number(v) >= 12 && Number(v) <= 30 ? `${Number(v)}px` : SIZES.m));

// ---------------------------------------------------------------- applying a look
export function allThemes(custom = []) {
  const own = custom.filter((x) => !x.error);
  const ids = new Set(own.map((x) => x.id));
  return [...BUILTIN_THEMES.filter((x) => !ids.has(x.id)), ...own];
}

export function themeById(id, custom = []) {
  const all = allThemes(custom);
  return all.find((x) => x.id === id) || all[0];
}

/** Paints the whole app: colours, corners, fonts, text size, tab icon. Remembers it for the next page load. */
export function applyLook({ theme, fontUi = 'theme', fontRead = 'serif', size = 'm', fonts = [], appName = '' }) {
  const root = document.documentElement;
  const vars = {};
  for (const k of THEME_KEYS) vars[`--${k}`] = theme.colors[k];
  const ui = (fontUi !== 'theme' && stack(fontUi, fonts)) || stack(theme.font || 'sans', fonts) || { css: STACKS.sans, kind: 'sans' };
  let read = fontRead === 'theme' ? ui : stack(fontRead, fonts) || stack('serif', fonts);
  // a monospace theme (Terminal) keeps its look unless you picked a font file of your own
  if (theme.font === 'mono' && read.kind !== 'custom' && fontUi === 'theme') read = { css: STACKS.mono, kind: 'mono' };
  vars['--font-ui'] = ui.css;
  vars['--font-read'] = read.css;
  [vars['--read-size'], vars['--read-lh']] = READ_METRICS[read.kind] || READ_METRICS.sans;
  const look = { vars, scheme: theme.dark ? 'dark' : 'light', corners: theme.corners === 'sharp' ? 'sharp' : 'round', size: sizeOf(size), name: appName };
  paint(root, look);
  setFavicon(appName, theme.colors);
  // the installed app (and the phone's status bar) take the theme's colours too
  const hex6 = (c) => c.slice(1);
  const manifest = document.querySelector('link[rel="manifest"]');
  if (manifest) manifest.href = `/manifest.webmanifest?bg=${hex6(theme.colors.bg)}&fg=${hex6(theme.colors.accent)}`;
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.content = theme.colors.bg;
  try { localStorage.setItem('l1oid.look', JSON.stringify(look)); } catch { /* private mode */ }
}

function paint(root, look) {
  for (const [k, v] of Object.entries(look.vars)) root.style.setProperty(k, v);
  root.style.colorScheme = look.scheme;
  root.style.fontSize = look.size;
  root.dataset.corners = look.corners;
}

/** Only the colours, live, while a theme is being edited. */
export function previewColors(colors, dark) {
  const root = document.documentElement;
  for (const k of THEME_KEYS) if (validHex(colors[k])) root.style.setProperty(`--${k}`, colors[k]);
  root.style.colorScheme = dark ? 'dark' : 'light';
}

// ---------------------------------------------------------------- the mark: two discs and the app's initial
const letter = (name) => esc(((name || '').trim()[0] || '•').toUpperCase());

export function markSvg(name, size) {
  return `<svg viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true"><circle cx="10" cy="20" r="9" fill="currentColor" opacity=".42"/><circle cx="19" cy="14" r="11.5" fill="currentColor"/><text x="19" y="18.9" text-anchor="middle" font-size="14" font-weight="800" fill="var(--on-accent)" style="font-family:var(--font-ui)">${letter(name)}</text></svg>`;
}

function setFavicon(name, c) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${c.bg}"/><circle cx="10" cy="21" r="8" fill="${c.accent}" opacity=".45"/><circle cx="19" cy="14" r="10.5" fill="${c.accent}"/><text x="19" y="19" text-anchor="middle" font-size="14" font-weight="800" font-family="system-ui,sans-serif" fill="${c['on-accent']}">${letter(name)}</text></svg>`;
  let link = document.querySelector('link[rel="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.append(link); }
  link.type = 'image/svg+xml';
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
