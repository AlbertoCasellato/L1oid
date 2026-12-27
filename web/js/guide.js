// In-app guide viewer: reads web/guide/guide.md, supports #/guide?s=<slug> deep links,
// and shows a clean Quick Tour overview at the top.
import { h, clear, icon } from './dom.js';
import { appName, viewHead, S } from './state.js';
import { renderMarkdown } from './md.js';

let cache = null;

const TOUR = [
  { id: 'chatting', icon: 'chat', title: 'Chatting', desc: 'Local & cloud models, modes, files, Zen' },
  { id: 'projects', icon: 'book', title: 'Projects', desc: 'Shared instructions & [1] file citations' },
  { id: 'models', icon: 'cast', title: 'Models', desc: 'Custom assistants & Ollama management' },
  { id: 'today', icon: 'tasks', title: 'Today', desc: 'Tasks, /remind alerts & quick notes' },
  { id: 'radar', icon: 'rss', title: 'Radar', desc: 'Calm feed reader & AI daily briefings' },
  { id: 'privacy-shield', icon: 'shield', title: 'Privacy Shield', desc: 'Local redaction for cloud models' },
  { id: 'community-tools', icon: 'box', title: 'Community Tools', desc: '15 optional .l1oid-tool extensions' },
  { id: 'themes-settings', icon: 'palette', title: 'Themes & Settings', desc: '10 dark + 10 light themes & Spaces' },
];

const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function renderGuide(main) {
  const body = h('div.page-body.guide', h('p.dim', 'Opening the guide…'));
  clear(main, h('section.page',
    viewHead(`How ${appName()} works`),
    body));
  try {
    if (!cache) {
      const res = await fetch('/guide/guide.md', { cache: 'no-cache' });
      if (!res.ok) throw new Error('Could not load guide');
      cache = await res.text();
    }
  } catch { if (body.isConnected) clear(body, h('p.dim', 'The guide could not be opened.')); return; }
  if (!body.isConnected) return;

  const sections = cache.split(/^## /m).filter((x) => x.trim()).map((part) => {
    const nl = part.indexOf('\n');
    const title = part.slice(0, nl).trim();
    return { title, slug: slugOf(title), text: part.slice(nl + 1) };
  });

  const els = sections.map((s) => {
    const kids = [];
    let chunk = [];
    const flush = () => { if (chunk.join('').trim()) kids.push(h('div.md', { html: renderMarkdown(chunk.join('\n')) })); chunk = []; };
    for (const line of s.text.split('\n')) {
      const m = /^@@shot\s+([\w.-]+\.(?:webp|png))\s*\|\s*(.*)$/.exec(line);
      if (m) {
        flush();
        kids.push(h('figure.guide-shot', h('img', { src: `/guide/${m[1]}`, alt: m[2], loading: 'lazy' }), h('figcaption', m[2])));
      } else chunk.push(line);
    }
    flush();
    return h('section.guide-sec', { id: `guide-${s.slug}` }, h('h2', s.title), kids);
  });

  const jumpTo = (slug) => {
    const idx = sections.findIndex((s) => s.slug === slug || s.slug.includes(slug));
    if (idx >= 0 && els[idx]) els[idx].scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const tour = h('div.guide-tour', TOUR.map((t) => h('button.guide-card', { type: 'button', onclick: () => jumpTo(t.id) },
    h('span.guide-card-ic', icon(t.icon, 16)),
    h('span.guide-card-t', h('b', t.title), h('small', t.desc)))));

  const toc = h('nav.guide-toc', { 'aria-label': 'Contents' },
    sections.map((s, i) => h('button', { type: 'button', onclick: () => els[i].scrollIntoView({ behavior: 'smooth', block: 'start' }) }, s.title)));

  clear(body, toc, h('div.guide-text', tour, els));

  const target = (S.route.query || {}).s;
  if (target) setTimeout(() => { if (body.isConnected) jumpTo(slugOf(target)); }, 40);
}
