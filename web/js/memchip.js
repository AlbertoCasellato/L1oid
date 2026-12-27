// What Ollama (and the app's own voice models) hold in memory, at the foot of the sidebar: a small chip with the gigabytes in use. Click it to let a
// model go (or all of them), from any page. It asks Ollama every few seconds, and only while the app is in view.
import { h, clear, icon, api, toast, showError, fmtBytes } from './dom.js';
import { S } from './state.js';

let el = null, models = [], jobs = [], hw = null, timer = 0, pop = null, popArmT = 0, active = false;
const voiceLoaded = () => (S.extras || []).some((x) => x.id === 'voice');

async function check() {
  clearTimeout(timer);
  if (!active || document.hidden) return;
  if (document.body.classList.contains('l1oid-fullscreen')) {
    timer = setTimeout(check, 30000);
    return;
  }
  const hasVoice = voiceLoaded();
  const [psRes, voiceRes, jobsRes] = await Promise.all([
    api('GET', '/api/ollama/ps').catch(() => ({ models: [] })),
    hasVoice ? api('GET', '/api/x/voice/loaded').catch(() => ({ loaded: [] })) : Promise.resolve({ loaded: [] }),
    api('GET', '/api/jobs').catch(() => ({ jobs: [], hw: null })),
  ]);
  if (!active) return;
  models = (psRes && psRes.models) || [];
  if (hasVoice && voiceRes && voiceRes.loaded) {
    models = models.concat(voiceRes.loaded.map((m) => ({ name: m.label, size: m.size, key: m.key, app: true })));
  }
  jobs = (jobsRes && jobsRes.jobs) || [];
  hw = (jobsRes && jobsRes.hw) || null;
  paint();
  if (pop) paintPop();
  if (!document.hidden) timer = setTimeout(check, (models.length || jobs.length) ? 20000 : 60000);
}

function paint() {
  if (!el) return;
  const total = models.reduce((a, m) => a + (m.size || 0), 0);
  el.classList.toggle('on', models.length > 0 || jobs.length > 0);
  const jobTxt = jobs.length ? `${jobs.length} active ${jobs.length === 1 ? 'job' : 'jobs'}` : '';
  const memTxt = models.length ? `${(total / 1e9).toFixed(1)} GB` : '';
  el.title = [
    models.length ? `In memory: ${models.map((m) => `${m.name} (${fmtBytes(m.size)})`).join(', ')}` : 'No model in memory',
    jobTxt,
  ].filter(Boolean).join(' · ');
  el.setAttribute('aria-label', el.title);
  const label = [memTxt, jobs.length ? `${jobs.length} job${jobs.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  clear(el, icon('ram', 17), label ? h('span.mem-gb', label) : null);
}

const cancelJob = async (id) => {
  try {
    await api('POST', `/api/jobs/${encodeURIComponent(id)}/cancel`);
    toast('Stopping job…');
  } catch (e) { showError(e); }
  check();
};

const free = async (names) => {
  try {
    const mine = models.filter((m) => m.app && names.includes(m.name));
    if (mine.length) await api('POST', '/api/x/voice/free', { keys: mine.map((m) => m.key) });
    for (const name of names) if (!mine.some((m) => m.name === name)) await api('POST', '/api/ollama/unload', { name });
    toast(names.length === 1 ? `${parts(names[0]).base} left the memory` : 'Every model left the memory');
  } catch (e) { showError(e); }
  check();
};

/** "huihui_ai/gemma-4-abliterated:E4B-qat" → who made it, the name, the version: the name stays readable however long. */
function parts(name) {
  const [path, tag = ''] = name.split(':');
  const cut = path.lastIndexOf('/');
  return { from: cut >= 0 ? path.slice(0, cut).replace(/^(registry\.ollama\.ai|hf\.co)\//, '') : '', base: path.slice(cut + 1), tag: tag === 'latest' ? '' : tag };
}

/** How long Ollama keeps it: "for 4 min", "until you let it go". */
function stays(m) {
  if (!m.expires) return '';
  const t = Date.parse(m.expires);
  if (!Number.isFinite(t)) return '';
  const left = (t - Date.now()) / 1000;
  if (left > 86400 * 30) return 'stays';
  if (left <= 60) return 'leaving';
  return left < 3600 ? `${Math.round(left / 60)} min more` : `${Math.round(left / 3600)} h more`;
}

function paintPop() {
  const total = models.reduce((a, m) => a + (m.size || 0), 0);
  const hwBits = hw ? [
    hw.ram_avail_gb != null ? `${hw.ram_avail_gb} GB free` : null,
    hw.cpu_temp_c != null ? `${hw.cpu_temp_c}°C` : null,
    hw.battery_pct != null ? `${hw.battery_pct}%${hw.battery_status === 'Charging' ? ' ⚡' : ''}` : null,
  ].filter(Boolean).join(' · ') : '';
  clear(pop,
    h('div.mem-pop-head', h('strong', 'In memory'), h('span.grow'), models.length ? h('span.mem-pop-total', fmtBytes(total)) : null),
    models.length ? h('ul.mem-pop-list', models.map((m) => {
      const p = m.app ? { base: m.name, tag: '', from: 'voice, in this app' } : parts(m.name);
      return h('li.mem-pop-row', { title: m.name },
        h('span.mem-pop-icon', icon(m.app ? 'mic' : 'cpu', 15)),
        h('span.mem-pop-name',
          h('span.mem-pop-base', h('span.mem-pop-b', p.base), p.tag ? h('span.mem-pop-tag', p.tag) : null),
          h('small', [p.from, fmtBytes(m.size), m.app ? 'goes when idle' : stays(m)].filter(Boolean).join(' · '))),
        h('button.btn.small.ghost.mem-pop-go', { type: 'button', 'aria-label': `Let ${m.name} go`, onclick: () => free([m.name]) }, 'Let go'));
    })) : h('p.mem-pop-empty', icon('check', 15), 'No model in memory. The next reply loads its own.'),
    models.length > 1 ? h('button.mem-pop-all', { type: 'button', onclick: () => { closePop(); free(models.map((m) => m.name)); } }, icon('x', 14), 'Let every model go') : null,
    jobs.length ? [
      h('div.mem-pop-head.mem-pop-sub', h('strong', 'Active jobs'), h('span.grow'), h('span.mem-pop-total', String(jobs.length))),
      h('ul.mem-pop-list', jobs.map((j) => h('li.mem-pop-row',
        h('span.mem-pop-icon', icon('spark', 14)),
        h('span.mem-pop-name',
          h('span.mem-pop-base', h('span.mem-pop-b', j.label)),
          h('small', [j.extra, j.status, j.progress != null ? `${Math.round(j.progress * 100)}%` : ''].filter(Boolean).join(' · '))),
        j.can_cancel ? h('button.btn.small.ghost.mem-pop-go', { type: 'button', onclick: () => cancelJob(j.id) }, 'Stop') : null))),
    ] : null,
    hwBits ? h('div.mem-pop-hw', hwBits) : null);
}

function closePop() {
  if (!pop) return;
  clearTimeout(popArmT);
  pop.remove();
  pop = null;
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('keydown', onKey, true);
  if (el) el.setAttribute('aria-expanded', 'false');
}
const outside = (e) => { if (pop && !pop.contains(e.target) && !el.contains(e.target)) closePop(); };
const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(); el.focus(); } };

function openPop() {
  pop = h('div.mem-pop', { role: 'dialog', 'aria-label': 'Models in memory' });
  paintPop();
  (document.getElementById('layer') || document.body).append(pop);
  const r = el.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.bottom = `${Math.max(8, window.innerHeight - r.top + 8)}px`; // the chip sits at the foot of the sidebar: it grows upwards
  el.setAttribute('aria-expanded', 'true');
  const cur = pop;
  popArmT = setTimeout(() => { if (pop !== cur) return; document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true); }, 0);
}

/** The chip (the same element every time the sidebar is drawn). */
export function memChip() {
  active = true;
  if (!el) {
    el = h('button.mem-chip', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: async () => {
      if (pop) { closePop(); return; }
      openPop();
      await check();
    } });
    paint();
    document.addEventListener('visibilitychange', () => { if (active && !document.hidden) check(); });
  }
  clearTimeout(timer);
  timer = setTimeout(check, 1200);
  return el;
}

export function stopMemChip() {
  active = false;
  clearTimeout(timer);
  closePop();
}

/** Look again now (a reply just finished, a model was loaded). */
export const recheckMemory = () => { if (el) setTimeout(check, 400); };
