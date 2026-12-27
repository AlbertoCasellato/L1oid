// Extras: optional pages that live in extras/<name>/ next to the app. Each one is an ES module with
// render(main, ctx); delete its folder and it is gone from the app. Each extra is listed in the menu under your name
// (and in the search, Ctrl+K), and opens as a page of its own at #/x/<name>.
import * as dom from './dom.js';
import * as state from './state.js';
import { renderMarkdown } from './md.js';

const { h, clear, icon, iconBtn, showError } = dom;
const { S, ui, viewHead, hubHead, toolHidden } = state;

const loaded = new Map(); // id -> module
const preloaded = new Set();
const apiCache = new Map(); // GET /api/x/... -> { at, data, promise }
const API_TTL = 15000;

function invalidateCache(prefix) {
  for (const k of apiCache.keys()) {
    if (k === prefix || k.startsWith(`${prefix}/`) || k.startsWith(`${prefix}?`)) apiCache.delete(k);
  }
}

export function cachedApi(method, path, body) {
  if (method !== 'GET') {
    const m = String(path || '').match(/^\/api\/x\/[^/?]+/);
    if (m) invalidateCache(m[0]);
    return dom.api(method, path, body);
  }
  if (!path.startsWith('/api/x/') || path.includes('fresh=1') || path.includes('warm=1')) {
    return dom.api(method, path, body);
  }
  const hit = apiCache.get(path);
  if (hit && hit.promise) return hit.promise;
  if (hit && Date.now() - hit.at < API_TTL) return Promise.resolve(hit.data);
  const p = dom.api('GET', path).then((d) => {
    if (apiCache.size >= 24) {
      const oldest = apiCache.keys().next().value;
      if (oldest) apiCache.delete(oldest);
    }
    apiCache.set(path, { at: Date.now(), data: d, promise: null });
    return d;
  }, (e) => {
    apiCache.delete(path);
    throw e;
  });
  apiCache.set(path, { at: Date.now(), data: null, promise: p });
  return p;
}

const lazyHelpBtn = (id) => (ui.helpBtn ? ui.helpBtn(id) : null);
const lazyShare = (...a) => import('./share.js').then((m) => m.share(...a));
const lazyImportDialog = (...a) => import('./share.js').then((m) => m.importDialog(...a));

export function preloadExtra(id, { data = true } = {}) {
  const ex = (S.extras || []).find((e) => e.id === id);
  if (!ex) return;
  if (!preloaded.has(id)) {
    preloaded.add(id);
    import(ex.page).then((m) => loaded.set(ex.id, m)).catch(() => { preloaded.delete(id); });
    if (ex.css && !document.getElementById(`${ex.id}-css`) && !document.getElementById(`${ex.id}-css-pre`)) {
      document.head.append(h('link', { id: `${ex.id}-css-pre`, rel: 'preload', as: 'style', href: `/extras/${ex.id}/page.css` }));
    }
  }
  if (data && ex.has_server && id !== 'voice' && id !== 'compare') {
    cachedApi('GET', `/api/x/${ex.id}`).catch(() => {});
  }
}

/** What an extra gets to build its page with: the app's own pieces, so it looks and behaves like the rest. */
export const ctx = { ...dom, ...state, api: cachedApi, renderMarkdown, share: lazyShare, importDialog: lazyImportDialog };

// extras with "global": their global.js starts with the app and lives on every page (start(ctx) returns a stop())
const running = new Map(); // extra id: how to stop its part on every page
export function stopGlobals() {
  for (const [id, stop] of [...running]) {
    running.delete(id);
    try { if (typeof stop === 'function') stop(); } catch { /* gone */ }
  }
}

/** The parts of the extras that live on every page (e.g. Privacy Shield, Radar auto-refresh). fresh: all again (another user). */
export function startGlobals(fresh = true) {
  if (fresh) stopGlobals();
  for (const x of (S.extras || []).filter((e) => e.global)) {
    const want = !toolHidden(x.id);
    if (want && !running.has(x.id)) {
      running.set(x.id, null);
      import(`/extras/${x.id}/global.js`).then((m) => { const stop = m.start(ctx); if (!running.has(x.id)) { if (typeof stop === 'function') stop(); return; } running.set(x.id, typeof stop === 'function' ? stop : null); }).catch(() => {});
    } else if (!want && running.has(x.id)) {
      const stop = running.get(x.id);
      running.delete(x.id);
      try { if (stop) stop(); } catch { /* gone */ }
    }
  }
}

export async function loadExtras(prefetched = null) {
  try { S.extras = (prefetched || await dom.api('GET', '/api/extras')).extras || []; } catch { S.extras = []; }
}

/** Menu entries for the extras that are installed (those that ask for it are in the sidebar instead). */
export const extraItems = (go) => (S.extras || []).filter((x) => x.page && !x.sidebar && !x.hub && !x.settings).map((x) => ({ label: x.label, icon: x.icon || 'spark', onClick: () => go(`#/x/${x.id}`) }));

export async function renderExtra(main, id) {
  const ex = S.extras.find((e) => e.id === id);
  if (!ex) { clear(main, h('section.page', viewHead('Not installed'), h('div.page-body.narrow', h('p.dim', 'This page is not installed.')))); return; }
  const actions = h('div.extra-actions');
  const title = h('div.extra-title', h('h1', ex.label)); // its words are on the page itself (and in Ctrl+K): the bar stays quiet
  const body = h('div.page-body.extra-body', { 'data-extra': ex.id });
  const loadT = setTimeout(() => {
    if (body.isConnected && !body.childElementCount) {
      body.append(h('div.extra-loading', h('span.dots', h('i'), h('i'), h('i'))));
    }
  }, 90);
  clear(main, h('section.page.extra-page', ex.hub ? hubHead(`x/${ex.id}`, actions) : viewHead(title, lazyHelpBtn(ex.id), actions), body));
  try {
    let mod = loaded.get(ex.id);
    if (!mod) { mod = await import(ex.page); loaded.set(ex.id, mod); }
    if (!body.isConnected) { clearTimeout(loadT); return; }
    const res = await mod.render(body, { ...ctx, actions, title, extra: ex });
    clearTimeout(loadT);
    return res;
  } catch (e) {
    clearTimeout(loadT);
    clear(body, h('div.notice.error', icon('warn', 18), h('span', `This page could not open: ${e.message}`)));
    showError(e);
  }
}
