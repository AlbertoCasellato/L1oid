// Downloading a model from Ollama's library: a small window with the name, a few light suggestions and the progress.
// The download goes on if you close it; the Models page shows how far it has got.
import { h, clear, icon, ndjson, toast, openModal, fmtBytes } from './dom.js';
import { S, refreshOllama, ui } from './state.js';

export const pulling = { cur: null };
const watchers = new Set();
const tell = () => { for (const fn of watchers) fn(); };

// light ones that run on a laptop without a graphics card
const PICKS = [
  ['gemma4:e2b', '~3.2 GB · small and quick, a good everyday chat', 3.2],
  ['gemma4:e4b', '~5.3 GB · better answers, about half as fast', 5.3],
  ['qwen3.5:2b', '~1.9 GB · tiny, good at reasoning and code', 1.9],
  ['embeddinggemma', '~300 MB · for searching by meaning (Projects, Flows)', 0.3],
];

function fitBadge(gb) {
  const ram = S.app && S.app.ram_gb;
  if (!ram || !gb) return '';
  const ratio = gb / ram;
  if (ratio <= 0.28) return '⚡ Instant';
  if (ratio <= 0.55) return '✓ Smooth';
  if (ratio <= 0.78) return `⚠ Tight (${ram} GB)`;
  return `Heavy (${ram} GB)`;
}

export async function startPull(name) {
  if (!name || pulling.cur) return;
  const p = pulling.cur = { name, status: 'Starting…', pct: 0, ctrl: new AbortController() };
  tell();
  let failed = null, ok = false;
  try {
    for await (const ev of ndjson('/api/ollama/pull', { name }, p.ctrl.signal)) {
      if (ev.error) { failed = ev.error; break; }
      if (ev.status === 'success') ok = true;
      if (ev.total) {
        p.pct = Math.min(100, (100 * (ev.completed || 0)) / ev.total);
        p.status = `${fmtBytes(ev.completed || 0)} of ${fmtBytes(ev.total)}`;
      } else if (ev.status) p.status = ev.status[0].toUpperCase() + ev.status.slice(1);
      tell();
    }
  } catch (e) {
    if (e.name !== 'AbortError') failed = e.message;
  }
  const cancelled = p.ctrl.signal.aborted;
  pulling.cur = null;
  if (failed) toast(failed, 'error');
  else if (ok) toast(`${name} is ready`);
  else if (!cancelled) toast(`The download of ${name} stopped before it finished. Start it again to pick up where it left off.`, 'error');
  await refreshOllama();
  tell();
  if (['models', 'ollama', 'new'].includes(S.route.name)) ui.renderMain();
}

/** A live line with the download in progress (or nothing): for the Models page. */
export function pullLine() {
  const el = h('div.pull-line');
  const paint = () => {
    if (!el.isConnected && el.dataset.done) { watchers.delete(paint); return; }
    el.dataset.done = '1';
    const p = pulling.cur;
    el.hidden = !p;
    if (p) clear(el, icon('download', 15), h('b', p.name), h('span.pull-track', h('i', { style: { width: `${p.pct || 0}%` } })), h('span.hint', p.status),
      h('button.link-btn', { type: 'button', onclick: () => p.ctrl.abort() }, 'Cancel'));
  };
  watchers.add(paint);
  paint();
  return el;
}

export function openPull(name = '') {
  const input = h('input.field', { type: 'text', placeholder: 'A name from ollama.com/library, e.g. gemma4:e2b', autocomplete: 'off', spellcheck: 'false' });
  input.value = name;
  const progress = h('div.pull-box');
  const picks = h('div.pull-picks', PICKS.map(([n, why, gb]) => h('button.pull-pick', { type: 'button', onclick: () => { input.value = n; input.focus(); } },
    h('div.inline', h('b', n), fitBadge(gb) ? h('span.tag', fitBadge(gb)) : null), h('small', why))));
  const paint = () => {
    const p = pulling.cur;
    clear(progress, p ? [h('div.progress', h('div.progress-bar', { style: { width: `${p.pct || 0}%` } })), h('p.hint', `${p.name}: ${p.status}`)]
      : h('p.hint', 'Names are listed at ollama.com/library, or copy one from Hugging Face (hf.co/…). A download that stops resumes when you start it again.'));
  };
  watchers.add(paint);
  paint();
  openModal({ title: 'Download a model', wide: true,
    body: h('div.pull-dialog', input, h('p.label', 'Light ones for this computer'), picks, progress),
    onClose: () => watchers.delete(paint),
    actions: [{ label: 'Close' }, { label: 'Download', kind: 'primary', submit: true, onClick: () => { if (!pulling.cur && input.value.trim()) startPull(input.value.trim()); else if (pulling.cur) toast('One download at a time: wait for this one.'); } }] });
}
