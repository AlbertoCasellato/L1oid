// Sharing: a flow or tool preset as one small file (name.l1oid) or text, to send to anyone with
// L1øıd. They drop the file on the app, or paste the text in Import (the menu under your name): it is theirs.
import { h, clear, icon, api, toast, showError, openModal, copyText, downloadText } from './dom.js';
import { S, go } from './state.js';

const KINDS = {
  flow: { name: 'flow', where: 'Flows', go: '#/x/flows' },
};
const has = (id) => (S.extras || []).some((x) => x.id === id);
const fileName = (name) => `${String(name || 'shared').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, ' ') || 'shared'}.l1oid`;

/** Share one thing: a file to send, or text to paste. thing = { l1oid: kind, name, ... } */
export function share(thing) {
  const text = JSON.stringify({ ...thing, v: 1 });
  const k = KINDS[thing.l1oid];
  const size = text.length > 1e6 ? `${(text.length / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(text.length / 1024))} KB`;
  openModal({ title: `Share “${thing.name}”`,
    body: h('div.share-box',
      h('p.modal-text', `A ${k.name} in one small file (${size}). Whoever has L1øıd drops it on the app, or pastes the text in Import, under their name: it is theirs, in ${k.where}.`),
      h('div.share-ways',
        h('button.share-way', { type: 'button', onclick: () => { downloadText(fileName(thing.name), text, 'application/json'); toast('Saved: send the file to whoever you like.'); } },
          h('span.share-ic', icon('download', 18)), h('span', h('b', 'Save as a file'), h('small', fileName(thing.name)))),
        h('button.share-way', { type: 'button', onclick: async () => toast(await copyText(text) ? 'Copied: paste it in a message, or in Import on another computer.' : 'Could not copy.') },
          h('span.share-ic', icon('copy', 18)), h('span', h('b', 'Copy as text'), h('small', 'To paste in a chat, a mail, a note'))))),
    actions: [{ label: 'Close' }] });
}

/** What a text or a file holds: { kind, thing } or an error in words. */
function read(text) {
  let o;
  try { o = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*/, '').replace(/```\s*$/, '')); } catch { throw new Error('This is not something shared from L1øıd.'); }
  if (!o || !KINDS[o.l1oid]) throw new Error('This is not something shared from L1øıd.');
  return o;
}

async function add(o) {
  if (o.l1oid === 'flow') {
    if (!has('flows')) throw new Error('Flows is not installed here.');
    const r = await api('POST', '/api/x/flows/code', { code: o.code || o });
    const made = await api('POST', '/api/x/flows', { ...r.flow, on: false }); // paused until you look at it: it may read your folders
    return `#/x/flows?open=${made.flow.id}`;
  }
  if (!has('hands')) throw new Error('Actions is not installed here.');
  const r = await api('POST', '/api/x/hands/import', o);
  return `#/x/hands?bot=${r.slug}`;
}

/** Import: paste the text, or drop / choose the file. */
export function importDialog(start) {
  let found = null;
  const area = h('textarea.field.share-paste', { rows: 6, spellcheck: 'false', placeholder: 'Paste here what was shared with you, or drop the .l1oid file.' });
  const pv = h('div.share-pv');
  const ok = h('button.btn.primary', { type: 'button', disabled: true, onclick: async () => {
    if (!found) return;
    ok.disabled = true;
    try { const where = await add(found); m.close(); toast(`Added: ${found.name}.`); go(where); } catch (e) { showError(e); ok.disabled = false; }
  } }, 'Add it');
  const look = () => {
    found = null; ok.disabled = true;
    if (!area.value.trim()) { clear(pv); return; }
    try {
      found = read(area.value);
      const k = KINDS[found.l1oid];
      clear(pv, h('div.share-found',
        h('span.share-ic', icon(found.l1oid === 'flow' ? 'flow' : 'spark', 18)),
        h('div', h('b', found.name || 'Untitled'), h('small', `A ${k.name}: it goes in ${k.where}${found.l1oid === 'flow' ? ', paused until you turn it on' : ''}.`))));
      ok.disabled = false;
    } catch (e) { clear(pv, h('p.warn-text', e.message)); }
  };
  area.addEventListener('input', look);
  const pick = h('input', { type: 'file', accept: '.l1oid,.json,application/json', hidden: true, onchange: async () => { if (pick.files[0]) { area.value = await pick.files[0].text(); look(); } } });
  const m = openModal({ title: 'Import', body: h('div.share-box', area, h('div.inline', h('button.btn.small', { type: 'button', onclick: () => pick.click() }, icon('upload', 14), 'Choose a file'), pick), pv),
    actions: [{ label: 'Cancel', kind: 'ghost' }] });
  m.el.querySelector('.modal-foot').append(ok);
  area.addEventListener('dragover', (e) => e.preventDefault());
  area.addEventListener('drop', async (e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); area.value = await f.text(); look(); } });
  if (start) { area.value = start; look(); }
  area.focus();
}

/** A .l1oid file dropped anywhere on the app opens Import (other drops, like files for a chat, go on as before). */
let dropsWired = false;
export function watchDrops() {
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
    importDialog(await f.text());
  }, true);
}
