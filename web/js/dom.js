// Small DOM toolkit: element builder, icons, API client, dialogs, menus, toasts.

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'open', 'hidden', 'draggable', 'multiple', 'readOnly', 'indeterminate']);

export function h(tag, attrs, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    kids.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style') {
      if (typeof v === 'string') el.style.cssText = v;
      else for (const [p, val] of Object.entries(v)) {
        if (val == null) continue;
        if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val;
      }
    } else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}

function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function clear(el, ...kids) {
  const frag = document.createDocumentFragment();
  add(frag, kids);
  el.replaceChildren(frag);
  return el;
}

// ---------------------------------------------------------------- icons
const I = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  tasks: '<path d="M10 6.5h10M10 12h10M10 17.5h10"/><path d="m3.5 6.5 1.5 1.5 2.5-3"/><path d="m3.5 12 1.5 1.5 2.5-3"/><circle cx="5.25" cy="17.5" r="1.25"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="3.5"/><path d="M9.5 4.5v15"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/>',
  funnel: '<path d="M4 5h16l-6 7.5V18l-4 2v-7.5z"/>',
  merge: '<path d="M5 5c0 6 7 5 7 11v4M19 5c0 6-7 5-7 11"/><path d="M9 17l3 3 3-3"/>',
  table: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M4 14.5h16M10 10v9"/>',
  rss: '<path d="M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8"/><circle cx="6" cy="18" r="1.5" fill="currentColor"/>',
  code: '<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="17.5" cy="6" r="2.5"/><circle cx="17.5" cy="18" r="2.5"/><path d="M8.2 10.8l7.1-3.6M8.2 13.2l7.1 3.6"/>',
  inbox: '<path d="M3 13h5l1.5 2.5h5L16 13h5M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"/>',
  flow: '<path d="M4 6h11a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h10M17 15.5l2.5 2.5-2.5 2.5"/>',
  bun: '<path d="M12 3.5v3M4.5 7h15M8 7c1.2 5.5 4.8 10 11 13M16 7c-1.2 5.5-4.8 10-11 13"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  clip: '<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></g>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .9-1 1.6v.4"/><path d="M12 16.6v.1"/>',
  sliders: '<path d="M4 7h9M19 7h1M4 17h3M13 17h7"/><circle cx="16" cy="7" r="2.5"/><circle cx="10" cy="17" r="2.5"/>',
  person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  cast: '<circle cx="9" cy="9" r="3.2"/><path d="M3 19.5a6 6 0 0 1 12 0"/><path d="M15.5 6.2a3.2 3.2 0 0 1 0 5.6M17.5 14.2a6 6 0 0 1 3.5 5.3"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19h14"/>',
  chat: '<path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/>',
  logout: '<path d="M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4M15 8l4 4-4 4M19 12H9"/>',
  swap: '<path d="M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4"/>',
  file: '<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5"/>',
  box: '<path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>',
  warn: '<path d="M12 4l9 16H3zM12 10v4.5M12 17.5v.5"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><g fill="currentColor" stroke="none"><circle cx="8.6" cy="8.6" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="15.4" cy="15.4" r="1.3"/></g>',
  up: '<path d="M6 15l6-6 6 6"/>',
  thumbUp: '<path d="M7.5 11v8.5H4.5V11zM7.5 11l3.6-6.3c1.2 0 2.1 1 1.9 2.2L12.4 10h5.4a2 2 0 0 1 2 2.4l-1.2 5.6a2 2 0 0 1-2 1.5H7.5"/>',
  thumbDown: '<path d="M7.5 13V4.5H4.5V13zM7.5 13l3.6 6.3c1.2 0 2.1-1 1.9-2.2L12.4 14h5.4a2 2 0 0 0 2-2.4l-1.2-5.6a2 2 0 0 0-2-1.5H7.5"/>',
  cap: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.2c1.6 1.4 3.4 2.1 5.5 2.1s3.9-.7 5.5-2.1v-4.2M21.5 9.5v5"/>',
  compose: '<path d="M12 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/><path d="M17.5 4.5l2 2L12 14l-3 1 1-3z"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  feather: '<path d="M19.5 4.5c-6 0-11 3.5-12 9.5l-2 5.5 5.5-2c6-1 9.5-6 8.5-13zM5.5 19.5l7.5-7.5"/>',
  cloud: '<path d="M7.2 18.5h10.3a3.7 3.7 0 0 0 .5-7.37 5.6 5.6 0 0 0-10.9-1A4.2 4.2 0 0 0 7.2 18.5z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3.2 3 3.2 14 0 17M12 3.5c-3.2 3-3.2 14 0 17"/>',
  spark: '<path d="M11 4l1.9 5.1L18 11l-5.1 1.9L11 18l-1.9-5.1L4 11l5.1-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  star: '<path d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z"/>',
  starFill: '<path fill="currentColor" d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z"/>',
  forward: '<path d="M4 12h11M10.5 6.5L16 12l-5.5 5.5M19.5 5.5v13"/>',
  checked: '<rect x="4" y="4" width="16" height="16" rx="4.5" fill="currentColor"/><path d="M8.3 12.3l2.6 2.6 4.9-5.4" stroke="var(--bg)"/>',
  unchecked: '<rect x="4" y="4" width="16" height="16" rx="4.5"/>',
  select: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M8.3 12.3l2.6 2.6 4.9-5.4"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.5h2"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.6 0 2.2-1.1 1.7-2.3-.6-1.4.2-2.5 1.8-2.5h1.7a3.3 3.3 0 0 0 3.3-3.3c0-4.9-3.8-8.9-8.5-8.9z"/><g fill="currentColor" stroke="none"><circle cx="8" cy="10" r="1.2"/><circle cx="12" cy="7.5" r="1.2"/><circle cx="16" cy="10" r="1.2"/></g>',
  type: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  pause: '<path d="M8.5 6v12M15.5 6v12" stroke-width="2.6"/>',
  skip: '<path d="M6 6.5v11l8.5-5.5z" fill="currentColor"/><path d="M17.5 6v12"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  volume: '<path d="M4 10v4h3.5L12 18V6L7.5 10zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  fork: '<circle cx="7" cy="6" r="2.2"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="9" r="2.2"/><path d="M7 8.2v7.6M17 11.2c0 3.2-4.5 2.6-7.8 4.6"/>',
  temp: '<circle cx="12" cy="12" r="8.5" stroke-dasharray="2.6 3"/><path d="M12 8v4.2l2.6 1.6"/>',
  zen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  undo: '<path d="M8 7L4 11l4 4M4 11h10.5a4.5 4.5 0 0 1 0 9H12"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11"/>',
  note: '<path d="M5 4h14v11l-5 5H5zM14 20v-5h5M8.5 9h7M8.5 12.5h4"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2.5v2.5H14zM18.5 18.5H20V20h-1.5zM18.5 14H20M14 19.5h2"/>',
  ram: '<rect x="3" y="6.5" width="18" height="9.5" rx="1.5"/><path d="M7 9.5v3.5M11 9.5v3.5M15 9.5v3.5M6 16v2.5M9.5 16v2.5M14.5 16v2.5M18 16v2.5"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3"/>',
  command: '<path d="M5 8l4 4-4 4M12 16h7"/>',
  bulb: '<path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
  map: '<path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6zM9 4v14M15 6v14"/>',
  swords: '<path d="M5 4h3l10 10-3 3L5 7zM16.5 18.5l2 2M19 4h-3l-3.5 3.5M6 14l-1.5 1.5 4 4L10 18M4.5 19.5l2-2"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8.5" cy="8.5" r="1.1"/>',
  keyboard: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M7 10.5h.01M10.5 10.5h.01M14 10.5h.01M17.5 10.5h.01M8 14h8"/>',
  camera: '<path d="M4 8h3l1.5-2.2h7L17 8h3v11H4z"/><circle cx="12" cy="13.2" r="3.2"/>',
  pin: '<path d="M8 3.5h8M9.6 3.5v5L7 12.5h10l-2.6-4v-5M12 12.5v8"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5a6.5 6.5 0 0 1-6.5 6.5h-.4a6 6 0 0 1-4.9-2.6L3.4 14a1.5 1.5 0 0 1 2.4-1.8L8 15"/>',
  bolt: '<path d="M13 2.5 4.5 13h6.5l-1 8.5L18.5 11H12z"/>',
  reply: '<path d="M10 8 5 12.5l5 4.5M5.5 12.5H14a5 5 0 0 1 5 5V19"/>',
  film: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17M3.5 15h17M8 4.5v4.5M8 15v4.5M16 4.5v4.5M16 15v4.5"/>',
  gift: '<rect x="4" y="9" width="16" height="11" rx="1.5"/><path d="M3 9h18M12 9v11M12 9c-2-3-5.5-4-6-1.5C5.6 9.6 9 9 12 9zM12 9c2-3 5.5-4 6-1.5.4 2.1-3 1.5-6 1.5z"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8" fill="currentColor"/>',
  music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  'eye-off': '<path d="M3 3l18 18M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 9.5 7 9.5 7a16.6 16.6 0 0 1-3.1 3.9M6.6 6.6C3.9 8.4 2.5 12 2.5 12s3.5 7 9.5 7a9.3 9.3 0 0 0 4.4-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  heart: '<path d="M12 19.5S4.5 15 4.5 9.8A3.8 3.8 0 0 1 12 8a3.8 3.8 0 0 1 7.5 1.8C19.5 15 12 19.5 12 19.5z"/>',
  shield: '<path d="M12 3.5l7.5 3v5.5c0 4.6-3.2 7.8-7.5 9-4.3-1.2-7.5-4.4-7.5-9V6.5z"/>',
  ghost: '<path d="M5 19V10a7 7 0 0 1 14 0v9l-2.3-1.6L14.3 19 12 17.4 9.7 19l-2.4-1.6z"/><circle cx="9.5" cy="10.5" r="1" fill="currentColor"/><circle cx="14.5" cy="10.5" r="1" fill="currentColor"/>',
  glide: '<path d="M3.5 11.5 20.5 4.5l-6 15.5-3.2-5.6-7.8-2.9z"/><path d="M11.3 14.4 20.5 4.5"/>',
};

export function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', `${size / 16}rem`); // in rem: icons grow with the size chosen in Settings
  s.setAttribute('height', `${size / 16}rem`);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('icon');
  s.innerHTML = I[name] || '';
  return s;
}

export function iconBtn(name, label, onclick, extra = '') {
  return h('button.icon-btn', { type: 'button', class: extra, title: label, 'aria-label': label, onclick, 'data-more': name === 'more' ? '' : null }, icon(name));
}

// ---------------------------------------------------------------- API
let onAuthLost = () => {};
export function setAuthLostHandler(fn) { onAuthLost = fn; }

function fail(status, data) {
  const e = new Error((data && data.error) || `Request failed (${status}).`);
  e.status = status;
  if (data && data.auth) onAuthLost();
  return e;
}

export async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof Blob) {
    opt.body = body;
    opt.headers['Content-Type'] = body.type || 'application/octet-stream';
  } else if (body !== undefined) {
    opt.body = JSON.stringify(body);
    opt.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, opt);
  } catch {
    const e = new Error("Can't reach the app. Is its server still running?");
    e.status = 0;
    throw e;
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw fail(res.status, data);
  return data;
}

export async function* ndjson(path, body, signal) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    const e = new Error("Can't reach the app. Is its server still running?");
    e.status = 0;
    throw e;
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    throw fail(res.status, data);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) { try { yield JSON.parse(line); } catch { /* truncated chunk */ } }
      }
    }
    if (buf.trim()) { try { yield JSON.parse(buf); } catch { /* truncated end */ } }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/** For answers that are files (exports, the clean copy). Resolves to { blob, filename }. */
export async function apiBlob(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    const e = new Error("Can't reach the app. Is its server still running?");
    e.status = 0;
    throw e;
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    throw fail(res.status, data);
  }
  return { blob: await res.blob(), filename: decodeURIComponent(res.headers.get('X-Filename') || 'download') };
}

export const fileUrl = (id) => (id ? `/api/files/${id}` : null);

// ---------------------------------------------------------------- formatting
export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtBytes(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

export function fmtCount(n) {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const initial = (name) => ((name || '?').trim()[0] || '?').toUpperCase();

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0', top: '0' } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}

export function downloadText(filename, text, type = 'text/plain') {
  downloadBlob(filename, new Blob([text], { type }));
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------------------------------------------------------------- toasts
const layer = () => document.getElementById('layer');

export function toast(msg, kind = '', ms = 0) {
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); layer().append(box); }
  const t = h('div.toast', { class: kind }, msg);
  const go = () => { t.classList.add('out'); setTimeout(() => t.remove(), 250); };
  if (ms) { t.style.pointerEvents = 'auto'; t.style.cursor = 'pointer'; t.title = 'Click to close'; t.addEventListener('click', go); } // a long one: a click closes it
  box.append(t);
  setTimeout(go, ms || (kind === 'error' ? 6000 : 2600));
}

export function showError(err) {
  if (err && err.name === 'AbortError') return;
  if (err && err.status === 401) return;
  toast((err && err.message) || 'Something went wrong.', 'error');
}

// ---------------------------------------------------------------- modal
const modalStack = [];
export function openModal({ title, body, actions = [], wide = false, onClose, cls = '', top = false, bare = false }) {
  const prev = document.activeElement;
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    const idx = modalStack.indexOf(entry);
    if (idx >= 0) modalStack.splice(idx, 1);
    document.removeEventListener('keydown', onKey, true);
    wrap.remove();
    if (prev && prev.focus && prev.isConnected) prev.focus();
    if (onClose) onClose(result);
  };
  const entry = { close };
  modalStack.push(entry);
  const onKey = (e) => {
    if (e.key === 'Escape' && modalStack[modalStack.length - 1] === entry) {
      e.stopImmediatePropagation();
      e.stopPropagation();
      close();
    }
  };
  const foot = actions.length
    ? h('div.modal-foot', actions.map((a) => h('button.btn', {
      type: a.submit ? 'submit' : 'button', class: a.kind || '',
      onclick: a.submit ? null : () => a.onClick ? a.onClick(close) : close(a.value),
    }, a.label)))
    : null;
  const form = h('form.modal', { class: `${wide ? 'wide' : ''} ${cls}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-label': title,
    onsubmit: (e) => {
      e.preventDefault();
      const s = actions.find((a) => a.submit);
      if (s) s.onClick ? s.onClick(close) : close(s.value);
    } },
    bare ? null : h('div.modal-head', h('h2', title), iconBtn('x', 'Close', () => close())),
    h('div.modal-body', body), foot);
  const wrap = h('div.modal-wrap', { class: top ? 'top' : '', onmousedown: (e) => { if (e.target === wrap) close(); } }, form);
  layer().append(wrap);
  document.addEventListener('keydown', onKey, true);
  const first = form.querySelector('[autofocus], .modal-body input, .modal-body textarea, .modal-body select') || form.querySelector('.modal-foot .btn:last-child');
  if (first) setTimeout(() => { first.focus(); if (first.select && first.type !== 'file') first.select(); }, 30);
  return { close, el: form };
}

export function confirmDialog({ title, message, confirm = 'OK', danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: h('p.modal-text', message),
      actions: [{ label: 'Cancel', value: false }, { label: confirm, kind: danger ? 'danger' : 'primary', value: true, submit: true }],
      onClose: (r) => resolve(!!r),
    });
  });
}

export function promptDialog({ title, label, value = '', confirm = 'Save', placeholder = '', type = 'text', maxlength = null }) {
  return new Promise((resolve) => {
    const input = h('input.field', { type, value, placeholder, 'aria-label': label || title, autocomplete: 'off', maxlength });
    openModal({
      title,
      body: h('div.form-row', label ? h('label.label', label) : null, input),
      actions: [{ label: 'Cancel', value: null }, { label: confirm, kind: 'primary', submit: true, onClick: (close) => close(input.value) }],
      onClose: (r) => resolve(typeof r === 'string' ? r : null),
    });
  });
}

// ---------------------------------------------------------------- popover menu
let closeMenu = null;
let justClosed = { anchor: null, at: 0 };

/** Where a menu opens when it is not under a button: a point (the pointer, for a right click). */
export const pointAnchor = (x, y) => ({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }) });
let menuPoint = null; // a right click on a row: the menu of its ⋯ button opens where the pointer is
/** A menu at the pointer, for a right click. */
export function menuAt(e, items, opts) { e.preventDefault(); openMenu(pointAnchor(e.clientX, e.clientY), items, opts); }

/** Right click anywhere on something that has a ⋯ button (a chat in the list, a flow, a model, a book, a task…):
 * the same menu, where the pointer is. Shift + right click, a text field, or some text selected: the browser's own. */
let rightClicksOn = false;
export function rightClicks() {
  if (rightClicksOn) return;
  rightClicksOn = true;
  document.addEventListener('contextmenu', (e) => {
    const target = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
    if (e.defaultPrevented || e.shiftKey || !target || typeof target.closest !== 'function') return;
    if (target.closest('input, textarea, select, [contenteditable="true"], .menu, img:not(.avatar img), video, audio, canvas, .pip')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim() && sel.containsNode(target, true)) return;
    for (let a = target; a && a !== document.body; a = a.parentElement) {
      const mores = a.querySelectorAll('[data-more]');
      if (mores.length > 1) return; // a whole list, not one thing in it
      if (mores.length === 1) {
        if (mores[0].disabled) return;
        e.preventDefault();
        e.stopPropagation();
        menuPoint = pointAnchor(e.clientX, e.clientY);
        mores[0].click();
        menuPoint = null;
        return;
      }
    }
  });
}

export function openMenu(anchor, items, { align = 'left' } = {}) {
  if (menuPoint) { anchor = menuPoint; menuPoint = null; align = 'left'; }
  // pressing the button of an open menu closes it (and must not open it again straight away)
  if (justClosed.anchor === anchor && Date.now() - justClosed.at < 600) { justClosed = { anchor: null, at: 0 }; return; }
  if (closeMenu) closeMenu();
  const menu = h('div.menu', { role: 'menu', class: items.some((it) => it && it.desc) ? 'wide' : '' }, items.map((it) => {
    if (it === 'sep') return h('div.menu-sep');
    if (!it) return null;
    const cls = [it.danger ? 'danger' : '', it.desc ? 'two' : ''].filter(Boolean).join(' ');
    return h('button.menu-item', { type: 'button', role: 'menuitem', class: cls,
      onclick: () => { done(); it.onClick(); } }, it.icon ? icon(it.icon, 16) : null,
    it.desc ? h('span.menu-text', h('span', it.label), h('small', it.desc)) : h('span', it.label),
    it.hint ? h('span.menu-hint', it.hint) : null);
  }));
  layer().append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let x = Math.min(align === 'right' ? r.right - mw : r.left, window.innerWidth - mw - 8);
  let y = r.bottom + 4;
  if (y + mh > window.innerHeight - 8) y = Math.max(8, r.top - mh - 4);
  menu.style.left = `${Math.max(8, x)}px`;
  menu.style.top = `${y}px`;
  const onDown = (e) => {
    if (menu.contains(e.target)) return;
    if (anchor.contains && anchor.contains(e.target)) justClosed = { anchor, at: Date.now() };
    done();
  };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  let closed = false, armT = 0;
  function done() {
    if (closed) return;
    closed = true;
    clearTimeout(armT);
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('touchstart', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', done);
    menu.remove();
    closeMenu = null;
  }
  closeMenu = done;
  armT = setTimeout(() => {
    if (closed) return;
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', done);
  }, 0);
  const first = menu.querySelector('button');
  if (first) first.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- images
function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
export { pickFile };

export async function shrink(file, { max, square, top, jpeg, aspect }) {
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("That file doesn't look like an image.");
  }
  let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  if (square) {
    const side = Math.min(sw, sh);
    sx = (sw - side) / 2; sy = top ? 0 : (sh - side) / 2; sw = sh = side;
  } else if (aspect) { // e.g. 3:4: the widest part of that shape, from the top when asked
    const w = Math.min(sw, sh * aspect), hh = w / aspect;
    sx = (sw - w) / 2; sy = top ? 0 : (sh - hh) / 2; sw = w; sh = hh;
  }
  const scale = Math.min(1, max / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale)), ht = Math.max(1, Math.round(sh * scale));
  const cv = h('canvas', { width: w, height: ht });
  try {
    cv.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, w, ht);
  } finally {
    if (bmp.close) bmp.close();
  }
  const toBlob = (type, q) => new Promise((r) => cv.toBlob(r, type, q));
  let blob = jpeg ? null : await toBlob('image/webp', 0.86);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.88);
  return blob;
}

/** Lets you choose which part of a picture to keep, in a frame of the given shape (3:4 like a selfie by default):
 * drag to move it, the slider or the wheel to zoom. Resolves to a Blob, or null if you cancel. */
export async function cropDialog(file, { aspect = 3 / 4, width = 600, title = 'Choose the part to show' } = {}) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("That file doesn't look like an image."); }
  const url = URL.createObjectURL(file);
  const img = h('img.crop-img', { src: url, alt: '', draggable: false });
  const frame = h('div.crop-frame', { class: aspect > 1 ? 'wide' : '', style: { aspectRatio: String(aspect) } }, img);
  const zoom = h('input', { type: 'range', min: '1', max: '4', step: '0.01', value: '1', 'aria-label': 'Zoom' });
  let W = 0, H = 0, base = 1, z = 1, x = 0, y = 0;
  const clampXY = () => {
    const s = base * z;
    x = Math.min(0, Math.max(W - bmp.width * s, x));
    y = Math.min(0, Math.max(H - bmp.height * s, y));
  };
  const paint = () => {
    clampXY();
    const s = base * z;
    img.style.width = `${bmp.width * s}px`;
    img.style.height = `${bmp.height * s}px`;
    img.style.transform = `translate(${x}px, ${y}px)`;
  };
  const setZoom = (nz, cx = W / 2, cy = H / 2) => { // zoom around a point of the frame
    nz = Math.min(4, Math.max(1, nz));
    const k = nz / z;
    x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = nz;
    zoom.value = String(z);
    paint();
  };
  zoom.addEventListener('input', () => setZoom(+zoom.value));
  frame.addEventListener('wheel', (e) => { e.preventDefault(); const r = frame.getBoundingClientRect(); setZoom(z * (e.deltaY < 0 ? 1.08 : 1 / 1.08), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  let drag = null;
  frame.addEventListener('pointerdown', (e) => { drag = { px: e.clientX, py: e.clientY, x, y }; frame.setPointerCapture(e.pointerId); frame.classList.add('dragging'); });
  frame.addEventListener('pointermove', (e) => { if (!drag) return; x = drag.x + e.clientX - drag.px; y = drag.y + e.clientY - drag.py; paint(); });
  const end = () => { drag = null; frame.classList.remove('dragging'); };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);
  const result = await new Promise((resolve) => {
    openModal({
      title, cls: 'crop-modal', wide: aspect > 1,
      body: h('div.crop', frame, h('div.crop-zoom', icon('search', 15), zoom), h('p.hint', 'Drag the picture to move it; zoom with the slider or the mouse wheel.')),
      actions: [{ label: 'Cancel', value: null }, { label: 'Use this', kind: 'primary', submit: true, onClick: (close) => close(true) }],
      onClose: (v) => resolve(v === true),
    });
    requestAnimationFrame(() => {
      const r = frame.getBoundingClientRect();
      W = r.width; H = r.height;
      base = Math.max(W / bmp.width, H / bmp.height);
      x = (W - bmp.width * base) / 2; // centred across; a little from the top, where faces usually are
      y = (H - bmp.height * base) * 0.2;
      paint();
    });
  });
  URL.revokeObjectURL(url);
  if (!result) { if (bmp.close) bmp.close(); return null; }
  if (!W || !H) {
    const r = frame.getBoundingClientRect();
    W = r.width || width; H = r.height || Math.round(W / aspect);
    base = Math.max(W / bmp.width, H / bmp.height);
    x = (W - bmp.width * base) / 2; y = (H - bmp.height * base) * 0.2;
  }
  const s = base * z;
  const outW = Math.min(width, Math.round(W / s)) || width;
  const outH = Math.round(outW / aspect);
  const cv = h('canvas', { width: outW, height: outH });
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  try {
    ctx.drawImage(bmp, -x / s, -y / s, W / s, H / s, 0, 0, outW, outH);
  } finally {
    if (bmp.close) bmp.close();
  }
  const toBlob = (type, q) => new Promise((r) => cv.toBlob(r, type, q));
  let blob = await toBlob('image/webp', 0.88);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.9);
  return blob;
}

/** Ask for an image, let you crop it to a shape, upload it. Resolves to a file id (or null if cancelled). */
export async function pickCropUpload(opts = {}) {
  const [file] = await pickFile('image/png,image/jpeg,image/webp,image/gif');
  if (!file) return null;
  const blob = await cropDialog(file, opts);
  if (!blob) return null;
  const { id } = await api('POST', '/api/files', blob);
  return id;
}

/** Ask for an image, shrink it in the browser, upload it. Resolves to a file id (or null if cancelled). */
export async function pickAndUploadImage(opts) {
  const [file] = await pickFile('image/png,image/jpeg,image/webp,image/gif');
  if (!file) return null;
  return uploadImage(file, opts);
}

export async function uploadImage(file, opts) {
  let blob;
  if (file.type === 'image/gif' && file.size < 3 * 1024 * 1024 && opts.square) blob = file; // keep animation
  else blob = await shrink(file, opts);
  const { id } = await api('POST', '/api/files', blob);
  return id;
}

// ---------------------------------------------------------------- tabs and folds: one thing on screen at a time
/** Turns a flat page (h2.section-title, its content, the next h2.section-title…) into tabs. Whatever follows `.tabs-end` stays visible under every tab. */
export function tabify(box, key) {
  const tabs = [];
  const tail = [];
  let cur = null;
  for (const k of [...box.childNodes]) {
    if (k.nodeType === 1 && k.matches('h2.section-title')) { cur = { title: k.textContent, nodes: [] }; tabs.push(cur); k.remove(); }
    else if (tail.length || (k.nodeType === 1 && k.matches('.tabs-end'))) tail.push(k);
    else if (cur) cur.nodes.push(k);
  }
  if (tabs.length < 2) return;
  let at = 0;
  try { at = Math.min(tabs.length - 1, parseInt(sessionStorage.getItem(`l1oid.tab.${key}`) || '0', 10) || 0); } catch { /* private mode */ }
  const panes = tabs.map((t) => h('div.tab-pane', { role: 'tabpanel' }, t.nodes));
  const btns = tabs.map((t, i) => h('button', { type: 'button', role: 'tab', onclick: () => {
    show(i);
    const sc = box.closest('.page-body'); // a new tab starts at its top, never half hidden under the tab bar
    if (sc) sc.scrollTop = 0;
  } }, t.title));
  function show(i) {
    at = i;
    panes.forEach((p, n) => { p.hidden = n !== i; });
    btns.forEach((b, n) => { b.setAttribute('aria-selected', String(n === i)); });
    try { sessionStorage.setItem(`l1oid.tab.${key}`, String(i)); } catch { /* fine */ }
  }
  box.insertBefore(h('div.tabbar', { role: 'tablist' }, btns), tail[0] || null);
  for (const p of panes) box.insertBefore(p, tail[0] || null);
  show(at);
  return { show: (title) => { const i = tabs.findIndex((t) => t.title === title); if (i >= 0) show(i); } };
}

/** A section that stays folded until you want it: title, a few dim words about what is inside, then the content. */
export function fold(key, title, info, content, open = false) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('l1oid.folds') || '{}'); } catch { /* fine */ }
  const d = h('details.fold', { open: key in saved ? !!saved[key] : open },
    h('summary', icon('right', 14), h('span.fold-title', title), info ? h('span.fold-info', info) : null), h('div.fold-body', content));
  d.addEventListener('toggle', () => {
    try {
      const all = JSON.parse(localStorage.getItem('l1oid.folds') || '{}');
      all[key] = d.open;
      localStorage.setItem('l1oid.folds', JSON.stringify(all));
    } catch { /* fine */ }
  });
  return d;
}

/** The last swatch of a row: opens the colour picker, for any colour and not only the ones offered. */
// your own colours, kept with your settings (state.js tells where): they show up next to every row of colours
let colourStore = { get: () => [], set: () => {} };
export function setColourStore(store) { colourStore = store; }

/** The end of a row of colours: your own colours, then the picker for any other; a colour picked there can be kept. */
export function anyColour(current, known, onPick) {
  const cur = (current || '').toLowerCase();
  const mine = (colourStore.get() || []).filter((c) => !known.includes(c));
  const custom = !!cur && !known.includes(cur) && !mine.includes(cur);
  const input = h('input', { type: 'color', value: custom ? cur : '#7a8cff', 'aria-label': 'Any colour' });
  input.addEventListener('change', () => onPick(input.value.toLowerCase())); // when the picker closes
  return [
    mine.map((c) => h('button.swatch.mine', { type: 'button', role: 'radio', 'aria-checked': String(c === cur), 'aria-label': c,
      title: `${c}, one of your colours (right-click to forget it)`, style: { '--c': c }, onclick: () => onPick(c),
      oncontextmenu: (e) => { e.preventDefault(); colourStore.set(colourStore.get().filter((x) => x !== c)); onPick(current); } })),
    h('label.swatch.any', { role: 'radio', 'aria-checked': String(custom), title: 'Any colour', style: custom ? { '--c': cur } : null }, input),
    custom ? h('button.swatch-keep', { type: 'button', title: `Keep ${cur} among your colours`, 'aria-label': 'Keep this colour',
      onclick: () => { colourStore.set([...colourStore.get().filter((x) => x !== cur), cur].slice(-16)); onPick(cur); } }, icon('plus', 13)) : null,
  ];
}
