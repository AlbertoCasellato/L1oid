// Privacy Shield: Redact & Burst for cloud models. Keeps sensitive data on this PC while letting
// stronger cloud models help on the anonymized structure, restoring real values in real time.

const CATS = [
  ['person_name', 'People’s names'],
  ['org', 'Companies & orgs'],
  ['address', 'Street addresses'],
  ['path', 'Local file paths (/home/user)'],
  ['email', 'Email addresses'],
  ['phone', 'Phone numbers'],
  ['iban', 'IBANs'],
  ['tax_id', 'Tax IDs / VAT'],
  ['card', 'Credit cards (Luhn)'],
  ['secret', 'API keys & tokens'],
  ['ip', 'Private IP addresses'],
  ['amount', 'Currency amounts'],
  ['date', 'Dates (DD/MM/YYYY)'],
];

const SAFEGUARDS = [
  ['fail_closed', 'Fail-closed', 'Block cloud request if local detector fails'],
  ['block_images', 'Block images on cloud', 'Prevent unredacted screenshots from leaving PC'],
  ['protect_profile', 'Auto-protect my profile', 'Mask your account name & town automatically'],
  ['opaque_tags', 'Opaque tags ([ITEM_1])', 'Hide even the category of redacted values'],
  ['review_before_send', 'Review before send', 'Preview & approve redacted text before sending to cloud'],
];

export async function render(body, c) {
  const { h, clear, icon, iconBtn, api, toast, showError, openModal, debounce } = c;
  if (!document.getElementById('shield-css')) {
    document.head.append(h('link', { id: 'shield-css', rel: 'stylesheet', href: '/extras/shield/page.css' }));
  }
  if (c.title) clear(c.title, h('h1', 'Privacy Shield'));

  let st;
  try {
    st = await api('GET', '/api/x/shield');
  } catch (e) {
    if (c.actions) clear(c.actions);
    clear(body, h('div.sh-scroll', h('div.sh-wrap', h('p.warn-text', e.message))));
    return;
  }

  const page = h('div.sh-wrap');
  clear(body, h('div.sh-scroll', page));
  let activeTab = 'shield';
  let sampleDraft = st.sample || '';
  let testSeq = 0;

  async function saveCfg(patch) {
    try {
      const r = await api('PUT', '/api/x/shield', patch);
      st.cfg = r.cfg;
    } catch (e) { showError(e); }
  }

  const tagPreview = (text) => {
    const out = [];
    const re = /\[[A-Za-z][A-Za-z0-9_]{1,36}\]/g;
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(h('mark.sh-tag', m[0]));
      last = m.index + m[0].length;
    }
    out.push(text.slice(last));
    return out;
  };

  function paintTopActions() {
    if (!c.actions) return;
    const cfg = st.cfg;
    const sw = h('button.sh-switch', {
      type: 'button', role: 'switch', 'aria-checked': String(cfg.enabled),
      'aria-label': 'Toggle Privacy Shield',
      onclick: async () => {
        await saveCfg({ enabled: !cfg.enabled });
        paint();
        toast(st.cfg.enabled ? 'Privacy Shield active.' : 'Privacy Shield paused.');
      },
    }, h('i'));
    clear(c.actions, h('div.sh-toggle-box', h('span', cfg.enabled ? 'Active' : 'Paused'), sw));
  }

  function paint() {
    paintTopActions();
    const cfg = st.cfg;

    const hero = h('header.sh-hero',
      h('div.sh-hero-top',
        h('div.sh-hero-text',
          h('h1', 'Privacy Shield'),
          h('p', 'Redact private data locally before calling cloud models, then restore it in real time.'))),
      h('div.sh-stats-bar',
        h('span.tag', `${st.stats.redacted || 0} shielded`),
        h('span.tag', `${st.stats.requests || 0} cloud requests`),
        h('span.tag', cfg.mode === 'hybrid' && cfg.local_model ? `Hybrid · ${cfg.local_model}` : cfg.mode === 'hybrid' ? 'Hybrid · Auto' : 'Rules · 0 MB RAM'),
        cfg.fail_closed !== false ? h('span.tag', 'Fail-closed') : null,
        cfg.review_before_send ? h('span.tag', 'Review before send') : null));

    const tabs = h('div.tabbar.sh-tabbar',
      [['shield', 'Shield'], ['rules', 'Rules & Glossary']].map(([id, lbl]) =>
        h('button', { type: 'button', 'aria-selected': String(activeTab === id), onclick: () => { activeTab = id; paint(); } }, lbl)));

    if (activeTab === 'shield') {
      const inTa = h('textarea.field.sh-ta', { rows: 5, placeholder: 'Paste an email, contract, or prompt to see what leaves your PC…' });
      inTa.value = sampleDraft;
      const outPre = h('pre.sh-out');
      const metaEl = h('div.sh-sandbox-meta');

      const runTest = async (fullMode = false) => {
        const seq = ++testSeq;
        sampleDraft = inTa.value;
        try {
          if (fullMode && cfg.mode === 'hybrid') clear(metaEl, h('span.hint', 'Scanning with local model…'));
          const payload = fullMode ? { text: inTa.value } : { text: inTa.value, mode: 'rules' };
          const r = await api('POST', '/api/x/shield/test', payload);
          if (seq !== testSeq || !outPre.isConnected) return;
          clear(outPre, tagPreview(r.redacted || ''));
          clear(metaEl,
            h('span.sh-ok', icon('check', 13), r.count ? `${r.count} redacted in ${r.ms} ms` : 'Nothing sensitive detected'),
            r.llm_model ? h('span.tag', `Hybrid · ${r.llm_model}`) : h('span.tag', 'Rules'),
            r.roundtrip_ok ? h('span.hint', 'Round-trip verified') : null,
            r.mappings.map((m) => h('span.tag', `${m.tag} (${m.kind})`)));
        } catch (e) { if (seq === testSeq) showError(e); }
      };
      const runDebounced = debounce(() => runTest(false), 220);
      inTa.addEventListener('input', runDebounced);
      inTa.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runTest(true); } });

      const sandbox = h('section.sh-card',
        h('div.sh-card-head',
          h('h2', 'See what leaves your PC'),
          h('span.grow'),
          h('button.btn.small.ghost', { type: 'button', onclick: () => { inTa.value = st.sample || ''; runTest(true); } }, 'Sample'),
          h('button.btn.small', { type: 'button', onclick: () => runTest(true) }, icon('shield', 13), cfg.mode === 'hybrid' ? 'Scan (Hybrid)' : 'Scan')),
        h('div.sh-split-box',
          h('div.sh-col', h('label.sh-col-lbl', 'Stays on this PC'), inTa),
          h('div.sh-col', h('label.sh-col-lbl', 'Sent to cloud'), outPre)),
        metaEl,
        h('p.sh-note', icon('shield', 14), h('span', 'Redacted tokens never leave your PC. Context alone can still identify you — use a local Ollama model for strictly confidential documents.')));

      const evCard = h('section.sh-card',
        h('div.sh-card-head',
          h('h2', 'Recent cloud activity'),
          h('span.hint', 'In-memory only'),
          h('span.grow'),
          st.events.length ? h('button.btn.small.ghost', { type: 'button', onclick: async () => { await api('POST', '/api/x/shield/clear', {}); st.events = []; paint(); } }, 'Clear') : null),
        st.events.length ? h('div.sh-events', st.events.map((ev) => h('button.sh-ev', {
          type: 'button',
          onclick: async () => {
            try {
              const full = await api('GET', `/api/x/shield/events/${encodeURIComponent(ev.id)}`);
              openModal({
                title: `${full.provider} · ${full.model}`, wide: true,
                body: h('div.sh-modal',
                  h('p.hint', `${full.count} item${full.count === 1 ? '' : 's'} replaced locally before leaving your PC.`),
                  h('div.sh-split',
                    h('div.sh-pane', h('h4', 'Stayed on this PC'), h('pre.sh-pre', full.local_preview || '')),
                    h('div.sh-pane', h('h4', 'Sent to cloud'), h('pre.sh-pre', full.outbound_preview || ''))),
                  full.mappings && full.mappings.length ? h('div.sh-maps', full.mappings.map((m) => h('span.tag', `${m.tag} ← ${m.kind}`))) : null),
                actions: [{ label: 'Close', kind: 'primary', submit: true }],
              });
            } catch (e) { showError(e); }
          },
        },
        icon('shield', 14),
        h('b', `${ev.provider} · ${ev.model}`),
        h('span.tag', `${ev.count} redacted`),
        h('span.grow'),
        h('small.dim', new Date(ev.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })))))
          : h('p.hint', 'No cloud requests redacted in this session yet.'));

      clear(page, hero, tabs, sandbox, evCard);
      runTest();
      return;
    }

    // Rules & Glossary tab
    const catGrid = h('div.sh-cats', CATS.map(([k, label]) => {
      const on = !!cfg.categories[k];
      return h('button.sh-cat', {
        type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on),
        onclick: async () => {
          cfg.categories[k] = !on;
          await saveCfg({ categories: cfg.categories });
          paint();
        },
      }, icon(on ? 'check' : 'plus', 13), label);
    }));

    const modeSel = h('div.sh-seg',
      [['rules', 'Rules only', 'Instant regex + Luhn checks (0 MB RAM)'], ['hybrid', 'Hybrid (+ local model)', 'Also detects people, companies & addresses']].map(([v, t, d]) =>
        h('button', {
          type: 'button', class: cfg.mode === v ? 'on' : '',
          onclick: async () => { await saveCfg({ mode: v }); paint(); },
        }, h('b', t), h('small', d))));

    const modelList = st.local_models_info && st.local_models_info.length
      ? st.local_models_info
      : (st.local_models || []).map((name) => ({ name, gb: 0 }));

    const lmSel = cfg.mode === 'hybrid'
      ? h('select.field.sh-lm', {
        'aria-label': 'Local Ollama model for Hybrid mode',
        onchange: async (e) => { await saveCfg({ local_model: e.target.value }); paint(); },
      }, [h('option', { value: '' }, 'Auto (lightest local model)'),
        ...modelList.map((m) => h('option', { value: m.name, selected: m.name === cfg.local_model }, m.gb ? `${m.name} · ${m.gb} GB` : m.name))])
      : null;

    const pickedInfo = cfg.mode === 'hybrid'
      ? (modelList.find((m) => m.name === cfg.local_model) || (!cfg.local_model ? modelList[0] : null))
      : null;
    const ramWarn = pickedInfo && pickedInfo.gb > 2.5
      ? h('div.sh-warn', icon('warn', 15), h('span', `Large model (${pickedInfo.gb} GB) slows down cloud requests and stays in RAM. Pick a tiny 0.3B–2B model or use Rules only.`))
      : null;

    const skipList = new Set(cfg.providers_skip || []);
    const provBlock = (st.providers || []).length
      ? h('div.sh-providers',
        h('h3', 'Skip for specific providers'),
        h('p.hint', 'All cloud providers are protected by default. Click a provider below only if you want to skip redaction for it.'),
        h('div.sh-cats', st.providers.map((p) => {
          const skipped = skipList.has(p.id);
          return h('button.sh-cat', {
            type: 'button',
            class: skipped ? 'skip' : '',
            'aria-pressed': String(skipped),
            title: skipped ? `Privacy Shield is skipped for ${p.label}` : `Privacy Shield protects ${p.label}`,
            onclick: async () => {
              const next = skipped ? [...skipList].filter((x) => x !== p.id) : [...skipList, p.id];
              await saveCfg({ providers_skip: next });
              paint();
            },
          }, icon(skipped ? 'warn' : 'plus', 13), p.label);
        })))
      : null;

    const safeGrid = h('div.sh-safeguards',
      h('h3', 'Protection safeguards'),
      h('div.sh-cats', SAFEGUARDS.map(([k, label, desc]) => {
        const on = cfg[k] !== undefined ? !!cfg[k] : (k === 'fail_closed' || k === 'block_images' || k === 'protect_profile');
        return h('button.sh-cat', {
          type: 'button',
          class: on ? 'on' : '',
          'aria-pressed': String(on),
          title: desc,
          onclick: async () => {
            cfg[k] = !on;
            await saveCfg({ [k]: cfg[k] });
            paint();
          },
        }, icon(on ? 'check' : 'plus', 13), label);
      })));

    const rulesCard = h('section.sh-card',
      h('div.sh-card-head', h('h2', 'Protected categories'), h('span.hint', 'Applies to all remote cloud providers')),
      catGrid,
      safeGrid,
      h('div.sh-engine', h('h3', 'Detection engine'), modeSel, lmSel, ramWarn),
      provBlock);

    const termIn = h('input.field', { placeholder: 'Exact name, client, project code…', maxlength: 120 });
    const lblIn = h('input.field.sh-lbl-in', { placeholder: 'LABEL', value: 'CLIENT', maxlength: 20 });
    const addTerm = async () => {
      const term = termIn.value.trim();
      if (term.length < 2) return;
      const label = (lblIn.value.trim() || 'TERM').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      const next = [...(cfg.custom || []).filter((x) => x.term.toLowerCase() !== term.toLowerCase()), { term, label }];
      await saveCfg({ custom: next });
      termIn.value = '';
      paint();
    };
    termIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTerm(); } });

    const customCard = h('section.sh-card',
      h('div.sh-card-head', h('h2', 'Always redact'), h('span.hint', 'Custom words, clients, or code names')),
      h('div.sh-add-row', termIn, lblIn, h('button.btn.small.primary', { type: 'button', onclick: addTerm }, icon('plus', 13), 'Add')),
      cfg.custom.length
        ? h('div.sh-chips', cfg.custom.map((item, idx) => h('span.sh-chip',
          h('b', item.term), h('small', `[${item.label}]`),
          iconBtn('x', 'Remove', async () => {
            const next = cfg.custom.filter((_, i) => i !== idx);
            await saveCfg({ custom: next });
            paint();
          }, 'tiny'))))
        : h('p.hint', 'No custom terms yet.'));

    clear(page, hero, tabs, rulesCard, customCard);
  }

  paint();
}
