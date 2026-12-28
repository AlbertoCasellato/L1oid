// Radar: calm daily feed reader with local AI briefings, deep summaries, and L1øıd integration.

const EMBED_RE = /embed|bge|minilm|nomic|snowflake-arctic|mxbai|\be5\b|gte/i;

function relTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  const days = Math.floor(diff / 86400);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function chatModels(c) {
  const list = (c.S && c.S.ollama && c.S.ollama.models) || [];
  return list
    .map((m) => (typeof m === 'string' ? m : m.name || m.model))
    .filter((name) => name && !EMBED_RE.test(name));
}

function topicTone(topic) {
  const s = String(topic || '').toLowerCase();
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) % 5;
  return `tone-${hash}`;
}

export function render(body, c) {
  const { h, clear, icon, iconBtn, api, toast, showError, openModal, openMenu, renderMarkdown, copyText, go, downloadText, modelName, S } = c;

  if (!document.getElementById('radar-css')) {
    document.head.append(h('link', { id: 'radar-css', rel: 'stylesheet', href: '/extras/radar/page.css' }));
  }

  const models = chatModels(c);
  const labelForModel = (m) => (modelName ? modelName(m) : m);
  const st = {
    date: '',
    today: '',
    availableDates: [],
    updatedAt: null,
    items: [],
    savedItems: [],
    savedIds: new Set(),
    readIds: new Set(),
    sources: [],
    sourcesStatus: [],
    packs: [],
    digest: null,
    topic: 'All',
    query: '',
    unreadOnly: false,
    view: 'cards', // 'cards' | 'list'
    model: models[0] || '',
    briefFocus: '',
    autoRefresh: false,
    autoBriefing: false,
    hasProjects: false,
    hasFolio: false,
    showFocusBar: false,
    briefCollapsed: false,
    loading: true,
    refreshing: false,
    digesting: false,
    hideErrors: false,
    summaries: new Map(), // id -> { loading, summary, model, full_article, error }
  };

  const controlsBox = h('div.rd-controls');
  const errorBox = h('div.rd-errors-slot');
  const digestBox = h('div.rd-digest-slot');
  const feedBox = h('div.rd-feed-slot');
  const root = h('div.rd-page', controlsBox, errorBox, digestBox, feedBox);
  clear(body, root);

  // Minimal header controls (no duplicate Briefing trigger here)
  const modelSelect = h(
    'select.field.rd-model-select',
    {
      title: 'Model for briefings and summaries',
      'aria-label': 'Model for briefings and summaries',
      onchange: (e) => {
        st.model = e.target.value;
        api('POST', '/api/x/radar/prefs', { model: st.model }).catch(() => {});
      },
    },
    models.length
      ? models.map((m) => h('option', { value: m, selected: m === st.model }, labelForModel(m)))
      : h('option', { value: '' }, 'Auto model'),
  );

  const sourcesBtn = h(
    'button.btn.rd-head-btn',
    { type: 'button', onclick: () => openSourcesModal() },
    icon('sliders', 15),
    h('span', 'Sources'),
  );

  const refreshBtn = h(
    'button.btn.rd-head-btn',
    { type: 'button', onclick: () => doRefresh() },
    icon('refresh', 15),
    h('span', 'Refresh'),
  );

  if (c.actions) {
    clear(c.actions, modelSelect, sourcesBtn, refreshBtn);
  }

  function syncButtons() {
    const hasSources = st.sources.some((s) => s.enabled !== false);
    refreshBtn.disabled = st.refreshing || !hasSources;
    refreshBtn.classList.toggle('is-busy', st.refreshing);
    refreshBtn.classList.toggle('primary', hasSources && !st.items.length && !st.loading);
  }

  function applyPayload(data) {
    st.date = data.date || st.date;
    st.today = data.today || st.today;
    st.availableDates = Array.isArray(data.available_dates) ? data.available_dates : [];
    st.updatedAt = data.updated_at || null;
    st.items = Array.isArray(data.items) ? data.items : [];
    st.savedItems = Array.isArray(data.saved_items) ? data.saved_items : [];
    st.savedIds = new Set(Array.isArray(data.saved_ids) ? data.saved_ids : []);
    st.readIds = new Set(Array.isArray(data.read_ids) ? data.read_ids : []);
    st.sources = Array.isArray(data.sources) ? data.sources : st.sources;
    st.sourcesStatus = Array.isArray(data.sources_status) ? data.sources_status : [];
    st.packs = Array.isArray(data.packs) ? data.packs : st.packs;
    st.digest = data.digest || null;
    if (typeof data.has_projects === 'boolean') st.hasProjects = data.has_projects;
    if (typeof data.has_folio === 'boolean') st.hasFolio = data.has_folio && (S && S.extras ? S.extras : []).some((x) => x.id === 'folio') && !(c.toolHidden && c.toolHidden('folio'));

    if (data.prefs) {
      if (typeof data.prefs.focus === 'string') st.briefFocus = data.prefs.focus;
      if (data.prefs.view === 'list' || data.prefs.view === 'cards') st.view = data.prefs.view;
      if (typeof data.prefs.auto_refresh === 'boolean') st.autoRefresh = data.prefs.auto_refresh;
      if (typeof data.prefs.auto_briefing === 'boolean') st.autoBriefing = data.prefs.auto_briefing;
      if (data.prefs.model && models.includes(data.prefs.model)) {
        st.model = data.prefs.model;
        modelSelect.value = st.model;
      }
    }

    for (const it of [...st.items, ...st.savedItems]) {
      if (it.summary && !st.summaries.has(it.id)) {
        st.summaries.set(it.id, { loading: false, ...it.summary });
      }
    }
  }

  function availableTopics() {
    const set = new Set();
    for (const s of st.sources) {
      if (s.enabled !== false && s.topic) set.add(s.topic);
    }
    for (const it of st.items) {
      if (it.topic) set.add(it.topic);
    }
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b)), 'Saved'];
  }

  function filteredItems() {
    let base = st.topic === 'Saved'
      ? st.savedItems
      : st.items.filter((it) => st.topic === 'All' || it.topic === st.topic);
    if (st.unreadOnly && st.topic !== 'Saved') {
      base = base.filter((it) => !st.readIds.has(it.id));
    }
    const q = st.query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((it) =>
      `${it.title || ''} ${it.snippet || ''} ${it.source || ''} ${it.topic || ''}`.toLowerCase().includes(q),
    );
  }

  function countFor(topic) {
    if (topic === 'Saved') return st.savedItems.length;
    const pool = st.unreadOnly ? st.items.filter((it) => !st.readIds.has(it.id)) : st.items;
    if (topic === 'All') return pool.length;
    return pool.filter((it) => it.topic === topic).length;
  }

  function renderOnboarding() {
    clear(controlsBox);
    clear(errorBox);
    clear(digestBox);

    const quickIn = h('input.field.rd-onboard-input', {
      placeholder: 'Paste any website, RSS link, r/subreddit, or arxiv:cs.AI…',
      'aria-label': 'Add a feed URL',
    });
    const quickBtn = h(
      'button.btn.primary',
      {
        type: 'button',
        onclick: async () => {
          const val = quickIn.value.trim();
          if (!val) return;
          quickBtn.disabled = true;
          try {
            const res = await api('POST', '/api/x/radar/discover', { input: val });
            const feed = res.feed;
            await api('POST', '/api/x/radar/sources', { sources: [feed] });
            toast(`Added ${feed.name}.`);
            await doRefresh();
          } catch (e) {
            showError(e);
            quickBtn.disabled = false;
          }
        },
      },
      icon('plus', 15),
      h('span', 'Add feed'),
    );
    quickIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); quickBtn.click(); }
    });

    const packCards = st.packs.map((p) =>
      h(
        'button.rd-pack-card',
        {
          type: 'button',
          onclick: async () => {
            try {
              await api('POST', '/api/x/radar/sources', { pack: p.id });
              toast(`Added ${p.name} (${p.count} feeds).`);
              await doRefresh();
            } catch (e) {
              showError(e);
            }
          },
        },
        h('div.rd-pack-top', h('strong', p.name), h('span.rd-pack-count', `${p.count} feeds`)),
        h('p', p.description),
      ),
    );

    clear(
      feedBox,
      h(
        'section.rd-onboard',
        h('div.rd-onboard-icon', icon('rss', 26)),
        h('h2', 'Follow what matters, quietly.'),
        h('p.rd-onboard-lead', 'Pick a starter pack below or add any website, RSS feed, subreddit, or arXiv topic. Radar caches stories locally and writes daily briefings with your model.'),
        h('div.rd-pack-grid', packCards),
        h('div.rd-onboard-or', 'or start with your own link'),
        h('div.rd-onboard-form', quickIn, quickBtn),
      ),
    );
  }

  function renderControls() {
    if (!st.sources.length) {
      clear(controlsBox);
      return;
    }

    const topics = availableTopics();
    if (!topics.includes(st.topic)) st.topic = 'All';

    const dates = st.availableDates.length ? st.availableDates : (st.date ? [st.date] : []);
    const dateSelect = h(
      'select.field.rd-date-select',
      {
        'aria-label': 'Select date',
        onchange: (e) => loadDate(e.target.value),
      },
      dates.map((d) =>
        h('option', { value: d, selected: d === st.date }, d === st.today ? `${d} · Today` : d),
      ),
    );

    const searchInput = h('input.field.rd-search', {
      type: 'search',
      placeholder: 'Filter headlines, sources, topics…',
      value: st.query,
      'aria-label': 'Filter stories',
      oninput: (e) => {
        st.query = e.target.value;
        renderFeed();
      },
    });

    const unreadBtn = h(
      'button.rd-seg-btn',
      {
        type: 'button',
        class: st.unreadOnly ? 'active' : '',
        title: 'Show only unread stories',
        onclick: () => {
          st.unreadOnly = !st.unreadOnly;
          renderControls();
          renderFeed();
        },
      },
      'Unread',
    );

    const viewSwitch = h(
      'div.rd-seg-group',
      { role: 'group', 'aria-label': 'Layout mode' },
      ['cards', 'list'].map((mode) =>
        h(
          'button.rd-seg-btn',
          {
            type: 'button',
            class: st.view === mode ? 'active' : '',
            title: mode === 'cards' ? 'Card grid' : 'Compact reader list',
            onclick: () => {
              st.view = mode;
              api('POST', '/api/x/radar/prefs', { view: mode }).catch(() => {});
              renderControls();
              renderFeed();
            },
          },
          mode === 'cards' ? 'Cards' : 'List',
        ),
      ),
    );

    const unreadCount = st.items.filter((it) => !st.readIds.has(it.id)).length;
    const markAllBtn = unreadCount > 0 && st.topic !== 'Saved'
      ? h(
          'button.rd-text-btn',
          {
            type: 'button',
            onclick: () => doMarkAllRead(),
          },
          `Mark ${unreadCount} read`,
        )
      : null;

    const meta = h(
      'div.rd-meta-line',
      st.updatedAt ? `Updated ${relTime(st.updatedAt)}` : 'Not refreshed yet',
      st.items.length ? ` · ${st.items.length}` : '',
    );

    const pills = h(
      'div.rd-pills-row',
      h(
        'div.rd-pills',
        { role: 'tablist', 'aria-label': 'Topic filter' },
        topics.map((topic) => {
          const active = st.topic === topic;
          const n = countFor(topic);
          return h(
            'button.rd-pill',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': active ? 'true' : 'false',
              class: active ? 'active' : '',
              onclick: () => {
                st.topic = topic;
                renderControls();
                renderFeed();
              },
            },
            h('span', topic),
            h('span.rd-pill-count', String(n)),
          );
        }),
      ),
      markAllBtn,
    );

    clear(
      controlsBox,
      h(
        'div.rd-top-row',
        dateSelect,
        h('div.rd-search-wrap', icon('search', 15), searchInput),
        h('div.rd-top-right', unreadBtn, viewSwitch, meta),
      ),
      pills,
    );
  }

  function renderErrors() {
    const failed = st.sourcesStatus.filter((s) => s && s.ok === false);
    if (!failed.length || st.hideErrors) {
      clear(errorBox);
      return;
    }
    const detail = failed.map((f) => `${f.name} (${f.error || 'failed'})`).join(' · ');
    clear(
      errorBox,
      h(
        'div.rd-warn-banner',
        { role: 'status' },
        icon('warn', 15),
        h('div.rd-warn-text', h('strong', `${failed.length} source${failed.length > 1 ? 's' : ''} unavailable: `), detail),
        iconBtn('x', 'Dismiss', () => {
          st.hideErrors = true;
          renderErrors();
        }),
      ),
    );
  }

  function renderDigest() {
    if (!st.sources.length) {
      clear(digestBox);
      return;
    }

    const hasDigest = !!(st.digest && st.digest.markdown);
    const focusBtn = h(
      'button.rd-ghost-btn',
      {
        type: 'button',
        class: st.briefFocus ? 'has-focus' : '',
        title: 'Steer what the briefing emphasizes',
        onclick: () => {
          st.showFocusBar = !st.showFocusBar;
          renderDigest();
        },
      },
      icon('funnel', 14),
      h('span', st.briefFocus ? 'Focused' : 'Focus'),
    );

    const saveDigestBtn = (st.hasProjects || st.hasFolio) ? h(
      'button.rd-ghost-btn',
      {
        type: 'button',
        title: 'Save Daily Briefing to Project or Notebook',
        onclick: (e) => openSendMenu(e.currentTarget, { kind: 'digest', date: st.date, label: `Radar Briefing ${st.date}` }),
      },
      icon('folderPlus', 14),
      h('span', 'Save to…'),
    ) : null;

    const headRight = hasDigest
      ? h(
          'div.rd-digest-actions',
          saveDigestBtn,
          focusBtn,
          iconBtn('copy', 'Copy briefing Markdown', async () => {
            const ok = await copyText(st.digest.markdown);
            toast(ok ? 'Briefing copied.' : 'Copy failed.');
          }),
          iconBtn('refresh', 'Regenerate briefing', () => {
            if (!st.digesting && st.items.length) doDigest();
          }),
          iconBtn(
            st.briefCollapsed ? 'down' : 'up',
            st.briefCollapsed ? 'Expand briefing' : 'Collapse briefing',
            () => {
              st.briefCollapsed = !st.briefCollapsed;
              renderDigest();
            },
          ),
        )
      : h(
          'div.rd-digest-actions',
          focusBtn,
          h(
            'button.btn.primary.rd-mini-btn',
            {
              type: 'button',
              disabled: st.digesting || st.refreshing || !st.items.length,
              class: st.digesting ? 'is-busy' : '',
              onclick: () => doDigest(),
            },
            icon('spark', 14),
            h('span', st.digesting ? 'Generating…' : 'Generate Briefing'),
          ),
        );

    const subtitle = st.digesting
      ? `Synthesizing top stories with ${labelForModel(st.model) || 'your model'}…`
      : hasDigest
        ? `${labelForModel(st.digest.model || 'Ollama')} · ${relTime(st.digest.generated_at)} · ${st.digest.item_count || 0} stories`
        : st.items.length
          ? `Ready to synthesize today’s ${Math.min(st.items.length, 24)} top stories across your sources`
          : 'Refresh your feeds first to generate today’s briefing';

    const showBody = st.digesting || (hasDigest && !st.briefCollapsed);
    const cardHead = h(
      'div.rd-digest-head',
      { class: showBody || st.showFocusBar ? '' : 'is-compact' },
      h(
        'div.rd-digest-title',
        icon('spark', 16),
        h('div', h('h2', 'Daily Briefing'), h('span.rd-digest-sub', subtitle)),
      ),
      headRight,
    );

    let focusBar = null;
    if (st.showFocusBar) {
      const fInput = h('input.field.rd-focus-input', {
        value: st.briefFocus,
        placeholder: 'Optional focus, e.g. "open-weights models, local tools, skip funding news"',
        'aria-label': 'Briefing focus instructions',
      });
      const saveFocus = () => {
        st.briefFocus = fInput.value.trim();
        api('POST', '/api/x/radar/prefs', { focus: st.briefFocus }).catch(() => {});
        st.showFocusBar = false;
        toast(st.briefFocus ? 'Briefing focus saved.' : 'Briefing focus cleared.');
        renderDigest();
      };
      fInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); saveFocus(); }
      });
      focusBar = h(
        'div.rd-focus-bar',
        { class: showBody ? '' : 'is-bottom' },
        fInput,
        h('button.btn.rd-mini-btn', { type: 'button', onclick: saveFocus }, 'Save'),
      );
    }

    let cardBody = null;
    if (st.digesting) {
      cardBody = h(
        'div.rd-digest-body',
        h('div.rd-skel-line.w45'),
        h('div.rd-skel-line.w90'),
        h('div.rd-skel-line.w85'),
        h('div.rd-skel-line.w70'),
      );
    } else if (hasDigest && !st.briefCollapsed) {
      cardBody = h('div.rd-digest-body.md.rd-digest-md', { html: renderMarkdown(st.digest.markdown) });
    }

    clear(digestBox, h('section.rd-digest-card', cardHead, focusBar, cardBody));
  }

  function openSummaryModal(item, regenerate = false) {
    const bodyEl = h('div.rd-sum-modal');
    const subEl = h('div.rd-sum-meta');
    const wrap = h(
      'div.rd-sum-wrap',
      h(
        'div.rd-sum-top',
        h('span.rd-dot', { class: topicTone(item.topic || 'General') }),
        h('span.rd-sum-source', item.source || 'Feed'),
        item.published ? h('span.rd-sep', '·') : null,
        item.published ? h('span', relTime(item.published)) : null,
      ),
      subEl,
      bodyEl,
    );

    function drawContent() {
      const s = st.summaries.get(item.id);
      if (!s || s.loading) {
        clear(subEl, h('span', `Reading article & summarizing with ${labelForModel(st.model) || 'your model'}…`));
        clear(
          bodyEl,
          h('div.rd-skel-line.w90'),
          h('div.rd-skel-line.w85'),
          h('div.rd-skel-line.w70'),
          h('div.rd-skel-line.w60'),
        );
        return;
      }
      if (s.error) {
        clear(subEl, h('span', 'Could not generate summary'));
        clear(bodyEl, h('div.rd-summary-box.error', s.error));
        return;
      }
      clear(
        subEl,
        h(
          'span.rd-sum-badge',
          s.full_article ? 'Full article summary' : 'Excerpt summary',
        ),
        s.model ? h('span', ` · ${labelForModel(s.model)}`) : null,
        s.at ? h('span', ` · ${relTime(s.at)}`) : null,
      );
      clear(bodyEl, h('div.md.rd-sum-md', { html: renderMarkdown(s.summary) }));
    }

    async function runFetch() {
      st.summaries.set(item.id, { loading: true });
      drawContent();
      renderFeed();
      try {
        const res = await api('POST', '/api/x/radar/summarize', {
          id: item.id,
          title: item.title,
          url: item.url,
          snippet: item.snippet,
          model: st.model || undefined,
        });
        st.summaries.set(item.id, {
          loading: false,
          summary: res.summary,
          model: res.model,
          full_article: !!res.full_article,
          at: res.at || new Date().toISOString(),
        });
      } catch (e) {
        st.summaries.set(item.id, { loading: false, error: e.message || 'Summary failed.' });
        showError(e);
      }
      if (wrap.isConnected) drawContent();
      renderFeed();
    }

    const existing = st.summaries.get(item.id);
    if (!regenerate && existing && existing.summary) {
      drawContent();
    } else {
      runFetch();
    }

    openModal({
      title: item.title || 'Article Summary',
      body: wrap,
      wide: true,
      actions: [
        {
          label: 'Re-summarize',
          onClick: () => runFetch(),
        },
        {
          label: 'Copy',
          onClick: async () => {
            const s = st.summaries.get(item.id);
            if (!s || !s.summary) return;
            const ok = await copyText(`${item.title}\n${item.url}\n\n${s.summary}`);
            toast(ok ? 'Summary copied.' : 'Copy failed.');
          },
        },
        {
          label: 'Save to…',
          onClick: () => {
            openSaveToProjectModal({ kind: 'item', item });
          },
        },
        {
          label: 'Chat',
          onClick: (close) => {
            close();
            openInChat(item);
          },
        },
        {
          label: 'Open article',
          onClick: () => {
            markRead(item.id);
            window.open(item.url, '_blank', 'noopener,noreferrer');
          },
        },
        { label: 'Close', kind: 'primary', submit: true },
      ],
    });
  }

  function itemActions(item, compact = false) {
    const isSaved = st.savedIds.has(item.id) || !!item.saved;
    const isRead = st.readIds.has(item.id);
    const sumState = st.summaries.get(item.id);
    const hasSum = !!(sumState && sumState.summary);
    const isSumLoading = !!(sumState && sumState.loading);

    const summarizeBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        class: hasSum ? 'has-sum' : '',
        disabled: isSumLoading,
        title: hasSum ? 'Open saved summary' : 'Summarize article (reads full page when available)',
        onclick: () => openSummaryModal(item, false),
      },
      icon('spark', 14),
      compact ? null : h('span', isSumLoading ? 'Summarizing…' : (hasSum ? 'Summary' : 'Summarize')),
    );

    const chatBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        title: 'Discuss this article in a new chat',
        onclick: () => openInChat(item),
      },
      icon('chat', 14),
      compact ? null : h('span', 'Chat'),
    );

    const readBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        class: isRead ? 'is-checked' : '',
        title: isRead ? 'Mark as unread' : 'Mark as read',
        onclick: () => toggleRead(item.id),
      },
      icon('check', 14),
    );

    const sendToBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        title: 'Send to Project, Notebook, or Today',
        onclick: (e) => openSendMenu(e.currentTarget, { kind: 'item', item, label: item.title }),
      },
      icon('folderPlus', 14),
    );

    const saveBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        class: isSaved ? 'saved' : '',
        title: isSaved ? 'Remove bookmark' : 'Bookmark article',
        onclick: () => doToggleSave(item),
      },
      icon(isSaved ? 'starFill' : 'star', 14),
    );

    const copyBtn = h(
      'button.rd-act-btn',
      {
        type: 'button',
        title: 'Copy title & URL',
        onclick: async () => {
          const ok = await copyText(`${item.title}\n${item.url}`);
          toast(ok ? 'Link copied.' : 'Copy failed.');
        },
      },
      icon('copy', 14),
    );

    return h('div.rd-card-actions', summarizeBtn, chatBtn, h('span.rd-act-spacer'), readBtn, sendToBtn, saveBtn, copyBtn);
  }

  function renderCard(item) {
    const isRead = st.readIds.has(item.id);
    const topic = item.topic || 'General';
    return h(
      'article.rd-card',
      { class: isRead ? 'is-read' : '' },
      h(
        'div.rd-card-meta',
        h('span.rd-dot', { class: topicTone(topic) }),
        h('span.rd-source-name', item.source || 'Feed'),
        h('span.rd-topic-tag', { class: topicTone(topic) }, topic),
        h('span.rd-time', relTime(item.published)),
      ),
      h(
        'h3.rd-card-title',
        h(
          'a',
          {
            href: item.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            onclick: () => markRead(item.id),
          },
          item.title || 'Untitled',
        ),
      ),
      item.snippet ? h('p.rd-card-snippet', item.snippet) : null,
      itemActions(item, false),
    );
  }

  function renderListRow(item) {
    const isRead = st.readIds.has(item.id);
    const topic = item.topic || 'General';
    return h(
      'article.rd-row',
      { class: isRead ? 'is-read' : '' },
      h(
        'div.rd-row-main',
        h('span.rd-dot', { class: topicTone(topic) }),
        h(
          'div.rd-row-text',
          h(
            'a.rd-row-title',
            {
              href: item.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              onclick: () => markRead(item.id),
            },
            item.title || 'Untitled',
          ),
          h(
            'div.rd-row-sub',
            h('span', item.source || 'Feed'),
            h('span.rd-sep', '·'),
            h('span.rd-topic-inline', topic),
            h('span.rd-sep', '·'),
            h('span', relTime(item.published)),
          ),
        ),
        h('div.rd-row-acts', itemActions(item, true)),
      ),
    );
  }

  function renderSkeletons() {
    const cards = Array.from({ length: 6 }, () =>
      h(
        'div.rd-card.rd-skel-card',
        h('div.rd-skel-line.w45'),
        h('div.rd-skel-line.w90'),
        h('div.rd-skel-line.w85'),
        h('div.rd-skel-line.w60'),
      ),
    );
    clear(feedBox, h('div.rd-grid', cards));
  }

  function renderFeed() {
    if (st.loading && !st.sources.length) {
      clear(feedBox);
      return;
    }
    if (st.loading || (st.refreshing && !st.items.length)) {
      renderSkeletons();
      return;
    }
    if (!st.sources.length) {
      renderOnboarding();
      return;
    }
    const list = filteredItems();
    if (!list.length) {
      const msg = st.topic === 'Saved'
        ? 'No bookmarked stories yet. Click the star on any article to keep it here.'
        : st.unreadOnly
          ? 'You’re all caught up on unread stories.'
          : st.query.trim()
            ? 'No stories match that search.'
            : 'No cached stories for this date yet. Click Refresh to pull your feeds.';
      clear(
        feedBox,
        h(
          'div.rd-empty',
          icon('rss', 26),
          h('p', msg),
          !st.items.length && st.topic !== 'Saved'
            ? h('button.btn.primary', { type: 'button', onclick: () => doRefresh() }, icon('refresh', 15), h('span', 'Refresh feeds'))
            : st.unreadOnly
              ? h('button.btn', { type: 'button', onclick: () => { st.unreadOnly = false; renderControls(); renderFeed(); } }, 'Show read stories')
              : null,
        ),
      );
      return;
    }

    if (st.view === 'list') {
      clear(feedBox, h('div.rd-list', list.map(renderListRow)));
    } else {
      clear(feedBox, h('div.rd-grid', list.map(renderCard)));
    }
  }

  function renderAll() {
    syncButtons();
    if (!st.loading && !st.sources.length) {
      renderOnboarding();
      return;
    }
    renderControls();
    renderErrors();
    renderDigest();
    renderFeed();
  }

  async function loadDate(dateStr = '') {
    st.loading = true;
    st.hideErrors = false;
    renderAll();
    try {
      const q = dateStr ? `?date=${encodeURIComponent(dateStr)}&fresh=1` : '?fresh=1';
      const data = await api('GET', `/api/x/radar/today${q}`);
      applyPayload(data);
    } catch (e) {
      showError(e);
    } finally {
      st.loading = false;
      renderAll();
    }
  }

  async function doRefresh() {
    if (st.refreshing) return;
    st.refreshing = true;
    st.hideErrors = false;
    renderAll();
    try {
      const data = await api('POST', '/api/x/radar/refresh', {});
      applyPayload(data);
      const okCount = st.sourcesStatus.filter((s) => s.ok).length;
      const tot = st.sourcesStatus.length;
      toast(`Refreshed ${okCount}/${tot} feeds (${data.new_count || 0} new).`);
    } catch (e) {
      showError(e);
    } finally {
      st.refreshing = false;
      renderAll();
    }
  }

  async function doDigest() {
    if (st.digesting) return;
    st.digesting = true;
    st.briefCollapsed = false;
    renderAll();
    try {
      const res = await api('POST', '/api/x/radar/digest', {
        date: st.date,
        model: st.model || undefined,
        focus: st.briefFocus,
      });
      st.digest = res.digest || null;
      toast('Daily briefing ready.');
    } catch (e) {
      showError(e);
    } finally {
      st.digesting = false;
      renderAll();
    }
  }

  async function doToggleSave(item) {
    try {
      const res = await api('POST', '/api/x/radar/save', { id: item.id, date: st.date, item });
      st.savedIds = new Set(res.saved_ids || []);
      st.savedItems = res.saved_items || [];
      for (const it of st.items) {
        if (it.id === item.id) it.saved = !!res.saved;
      }
      toast(res.saved ? 'Saved to bookmarks.' : 'Removed from Saved.');
      renderControls();
      renderFeed();
    } catch (e) {
      showError(e);
    }
  }

  function markRead(id) {
    if (!id || st.readIds.has(id)) return;
    st.readIds.add(id);
    api('POST', '/api/x/radar/read', { id }).catch(() => {});
    renderControls();
    renderFeed();
  }

  function toggleRead(id) {
    if (!id) return;
    const willBeUnread = st.readIds.has(id);
    if (willBeUnread) st.readIds.delete(id);
    else st.readIds.add(id);
    api('POST', '/api/x/radar/read', { id, unread: willBeUnread }).catch(() => {});
    renderControls();
    renderFeed();
  }

  async function doMarkAllRead() {
    const ids = filteredItems().filter((it) => !st.readIds.has(it.id)).map((it) => it.id);
    if (!ids.length) return;
    for (const id of ids) st.readIds.add(id);
    renderControls();
    renderFeed();
    try {
      await api('POST', '/api/x/radar/read', { ids });
      toast(`Marked ${ids.length} stories as read.`);
    } catch (e) {
      showError(e);
    }
  }

  function openInChat(item) {
    const sum = st.summaries.get(item.id);
    const extra = sum && sum.summary ? `\n\nSummary:\n${sum.summary}` : (item.snippet ? `\n\nExcerpt: ${item.snippet}` : '');
    const prompt = `Let's discuss this article from ${item.source}:\n**${item.title}**\n${item.url}${extra}\n\nWhat are the key takeaways and implications?`;
    if (go) go(`#/new?text=${encodeURIComponent(prompt)}`);
  }

  function openSendMenu(anchor, payload) {
    const hasToday = (S && S.extras ? S.extras : []).some((x) => x.id === 'today') && !(c.toolHidden && c.toolHidden('today'));
    const items = [];
    if (st.hasProjects) {
      items.push({ label: 'Save to Project…', icon: 'book', onClick: () => openSaveToProjectModal(payload) });
    }
    if (st.hasFolio) {
      items.push({ label: 'Add to Notebook…', icon: 'feather', onClick: () => openSaveToNotebookModal(payload) });
    }
    if (payload.kind === 'item' && hasToday) {
      if (items.length) items.push('sep');
      items.push({ label: 'Send to Today', icon: 'tasks', onClick: () => sendToToday(payload.item) });
    }
    if (!items.length) {
      toast('Enable Projects, Notebooks, or Today to save items.', 'error');
      return;
    }
    openMenu(anchor, items, { align: 'right' });
  }

  function openSaveToProjectModal(payload) {
    const folders = (S && Array.isArray(S.folders)) ? S.folders : [];
    let lastFid = '';
    try { lastFid = localStorage.getItem('radar.lastProject') || ''; } catch { /* ignore */ }
    const defaultFid = folders.some((f) => f.id === lastFid) ? lastFid : (folders[0] ? folders[0].id : '');
    const sel = folders.length ? h('select.field', { 'aria-label': 'Existing project' },
      h('option', { value: '' }, 'Create a new project…'),
      folders.map((f) => h('option', { value: f.id, selected: f.id === defaultFid }, `${f.emoji ? `${f.emoji} ` : ''}${f.name}`))) : null;
    const newIn = h('input.field', {
      type: 'text',
      placeholder: folders.length ? 'Or create new project (e.g. AI Research)' : 'Project name (e.g. AI Research)',
      maxlength: '60',
      autocomplete: 'off',
    });
    const doSave = async (close, openAfter) => {
      const typed = newIn.value.trim();
      const folderId = typed ? '' : (sel ? sel.value : '');
      if (!folderId && !typed) {
        toast('Choose a project or enter a name for a new one.', 'error');
        newIn.focus();
        return;
      }
      try {
        const bodyReq = payload.kind === 'digest'
          ? { kind: 'digest', date: payload.date || st.date, folder_id: folderId, new_project: typed }
          : { kind: 'item', id: payload.item.id, item: payload.item, date: st.date, folder_id: folderId, new_project: typed, fetch_full: true };
        const res = await api('POST', '/api/x/radar/to-project', bodyReq);
        if (res.created_folder && S && Array.isArray(S.folders)) {
          S.folders.push(res.created_folder);
          if (c.ui && c.ui.renderSidebar) c.ui.renderSidebar();
        }
        try { localStorage.setItem('radar.lastProject', res.folder_id); } catch { /* ignore */ }
        close();
        toast(`Saved to “${res.folder_name}”${res.full_article ? ' (full article)' : ''}.`);
        if (openAfter && go) go(`#/x/projects?f=${res.folder_id}`);
      } catch (e) { showError(e); }
    };
    openModal({
      title: payload.kind === 'digest' ? 'Save briefing to Project' : 'Save article to Project',
      body: h('div.rd-save-modal',
        h('p.hint', payload.kind === 'digest'
          ? `Adds the Daily Briefing for ${payload.date || st.date} as a searchable RAG source.`
          : `Saves “${payload.item.title}” as Markdown for cited Q&A in your Project.`),
        sel ? h('label.form-row', h('span.label', 'Project'), sel) : null,
        h('label.form-row', h('span.label', sel ? 'Or create new' : 'New project name'), newIn)),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: 'Save & open', onClick: (close) => doSave(close, true) },
        { label: 'Save', kind: 'primary', submit: true, onClick: (close) => doSave(close, false) },
      ],
    });
  }

  async function openSaveToNotebookModal(payload) {
    let books = [];
    try {
      const r = await api('GET', '/api/x/folio?fresh=1');
      books = (r && Array.isArray(r.books)) ? r.books : [];
    } catch (e) { showError(e); return; }
    let lastBid = '';
    try { lastBid = localStorage.getItem('radar.lastNotebook') || ''; } catch { /* ignore */ }
    const defaultBid = books.some((b) => b.id === lastBid) ? lastBid : (books[0] ? books[0].id : '');
    const sel = books.length ? h('select.field', { 'aria-label': 'Existing notebook' },
      h('option', { value: '' }, 'Create a new notebook…'),
      books.map((b) => h('option', { value: b.id, selected: b.id === defaultBid }, b.title))) : null;
    const newIn = h('input.field', {
      type: 'text',
      placeholder: books.length ? 'Or create new notebook (e.g. Radar Notes)' : 'Notebook name (e.g. Radar Notes)',
      maxlength: '120',
      autocomplete: 'off',
    });
    const doSave = async (close, openAfter) => {
      const typed = newIn.value.trim();
      const bookId = typed ? '' : (sel ? sel.value : '');
      if (!bookId && !typed) {
        toast('Choose a notebook or enter a name for a new one.', 'error');
        newIn.focus();
        return;
      }
      try {
        const bodyReq = payload.kind === 'digest'
          ? { kind: 'digest', date: payload.date || st.date, book_id: bookId, new_notebook: typed }
          : { kind: 'item', id: payload.item.id, item: payload.item, date: st.date, book_id: bookId, new_notebook: typed, fetch_full: true };
        const res = await api('POST', '/api/x/radar/to-notebook', bodyReq);
        try { localStorage.setItem('radar.lastNotebook', res.book_id); } catch { /* ignore */ }
        close();
        toast(`Added to “${res.book_title}”.`);
        if (openAfter && go) go(`#/x/folio?b=${res.book_id}`);
      } catch (e) { showError(e); }
    };
    openModal({
      title: payload.kind === 'digest' ? 'Add briefing to Notebook' : 'Add article to Notebook',
      body: h('div.rd-save-modal',
        h('p.hint', payload.kind === 'digest'
          ? `Appends the Daily Briefing for ${payload.date || st.date} as a new chapter.`
          : `Appends “${payload.item.title}” as a new chapter in your Notebook.`),
        sel ? h('label.form-row', h('span.label', 'Notebook'), sel) : null,
        h('label.form-row', h('span.label', sel ? 'Or create new' : 'New notebook name'), newIn)),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: 'Add & open', onClick: (close) => doSave(close, true) },
        { label: 'Add', kind: 'primary', submit: true, onClick: (close) => doSave(close, false) },
      ],
    });
  }

  async function sendToToday(item) {
    try {
      const r = await api('POST', '/api/x/today/add', { t: `Read: ${item.title} (${item.url})` });
      if (r && typeof r.open === 'number' && c.ui && c.ui.setTodayCount) c.ui.setTodayCount(r.open);
      toast('Added to Today.');
    } catch (e) {
      showError(e);
    }
  }

  async function openSourcesModal() {
    let list = [];
    let packs = st.packs;
    try {
      const res = await api('GET', '/api/x/radar/sources?fresh=1');
      list = (res.sources || []).map((s) => ({ ...s, keywords: Array.isArray(s.keywords) ? [...s.keywords] : [] }));
      if (Array.isArray(res.packs)) packs = res.packs;
    } catch (e) {
      showError(e);
      return;
    }

    const listEl = h('div.rd-src-list');
    const urlIn = h('input.field', { placeholder: 'Website URL, RSS/Atom/JSON feed, r/subreddit, or arxiv:cs.AI' });
    const topicIn = h('input.field', { placeholder: 'Topic (e.g. Tech, AI, Design)' });
    const kwIn = h('input.field', { placeholder: 'Optional keywords (comma-separated)' });

    function drawList() {
      if (!list.length) {
        clear(listEl, h('p.rd-src-empty', 'No feeds configured yet. Add one above or pick a starter pack below.'));
        return;
      }
      clear(
        listEl,
        list.map((src, idx) =>
          h(
            'div.rd-src-row',
            h('input', {
              type: 'checkbox',
              checked: src.enabled !== false,
              'aria-label': `Enable ${src.name}`,
              onchange: (e) => { src.enabled = e.target.checked; },
            }),
            h(
              'div.rd-src-info',
              h(
                'div.rd-src-name',
                h('span', src.name),
                h('input.rd-src-topic-in', {
                  value: src.topic || 'General',
                  'aria-label': `Topic for ${src.name}`,
                  title: 'Topic label',
                  onchange: (e) => { src.topic = e.target.value.trim() || 'General'; },
                }),
              ),
              h('div.rd-src-url', src.url),
              src.keywords && src.keywords.length
                ? h('div.rd-src-kws', `Filter: ${src.keywords.join(', ')}`)
                : null,
            ),
            iconBtn('trash', 'Remove source', () => {
              list.splice(idx, 1);
              drawList();
            }),
          ),
        ),
      );
    }

    const discoverBtn = h(
      'button.btn.primary',
      {
        type: 'button',
        onclick: async () => {
          const raw = urlIn.value.trim();
          if (!raw) {
            toast('Enter a website URL, feed link, or r/subreddit.', 'error');
            return;
          }
          discoverBtn.disabled = true;
          try {
            const res = await api('POST', '/api/x/radar/discover', { input: raw });
            const feed = res.feed;
            const customTopic = topicIn.value.trim();
            const kws = kwIn.value.split(',').map((x) => x.trim()).filter(Boolean);
            list.push({
              id: (feed.name || 'feed').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) || `feed-${Date.now()}`,
              name: feed.name,
              url: feed.url,
              type: feed.type || 'rss',
              topic: customTopic || feed.topic || 'General',
              keywords: kws,
              enabled: true,
            });
            urlIn.value = '';
            topicIn.value = '';
            kwIn.value = '';
            drawList();
            toast(`Found ${feed.name}. Click Save to apply.`);
          } catch (e) {
            showError(e);
          } finally {
            discoverBtn.disabled = false;
          }
        },
      },
      icon('plus', 15),
      h('span', 'Add'),
    );

    const packStrip = h(
      'div.rd-modal-packs',
      h('span.rd-modal-lbl', 'Add a starter pack:'),
      packs.map((p) =>
        h(
          'button.rd-pack-chip',
          {
            type: 'button',
            onclick: async () => {
              try {
                const res = await api('POST', '/api/x/radar/sources', { pack: p.id });
                list = (res.sources || []).map((s) => ({ ...s, keywords: Array.isArray(s.keywords) ? [...s.keywords] : [] }));
                st.sources = list;
                drawList();
                toast(`Added ${p.name}.`);
              } catch (e) {
                showError(e);
              }
            },
          },
          `+ ${p.name}`,
        ),
      ),
    );

    const fileInput = h('input', {
      type: 'file',
      accept: '.opml,.xml',
      hidden: true,
      onchange: async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        try {
          const xml = await file.text();
          const res = await api('POST', '/api/x/radar/opml', { xml });
          list = (res.sources || []).map((s) => ({ ...s }));
          st.sources = list;
          drawList();
          toast(`Imported ${res.added || 0} feeds from OPML.`);
        } catch (e) {
          showError(e);
        }
        fileInput.value = '';
      },
    });

    drawList();

    const autoRefreshChk = h('input', {
      type: 'checkbox',
      checked: st.autoRefresh,
      onchange: async () => {
        st.autoRefresh = autoRefreshChk.checked;
        autoBriefChk.disabled = !st.autoRefresh;
        try {
          await api('POST', '/api/x/radar/prefs', { auto_refresh: st.autoRefresh });
        } catch (e) { showError(e); }
      },
    });
    const autoBriefChk = h('input', {
      type: 'checkbox',
      checked: st.autoBriefing,
      disabled: !st.autoRefresh,
      onchange: async () => {
        st.autoBriefing = autoBriefChk.checked;
        try {
          await api('POST', '/api/x/radar/prefs', { auto_briefing: st.autoBriefing });
        } catch (e) { showError(e); }
      },
    });
    const morningBox = h('div.rd-auto-box',
      h('label.rd-auto-row', autoRefreshChk, h('span', 'Auto-refresh feeds & weather when L1øıd opens')),
      h('label.rd-auto-row.is-sub', autoBriefChk, h('span', 'Also generate today’s Daily Briefing automatically')));

    const modalBody = h(
      'div.rd-src-modal',
      h(
        'div.rd-src-add',
        h('div.rd-src-add-row', urlIn, discoverBtn),
        h('div.rd-src-add-sub', topicIn, kwIn),
      ),
      packStrip,
      listEl,
      morningBox,
      fileInput,
    );

    openModal({
      title: 'Sources',
      body: modalBody,
      wide: true,
      actions: [
        {
          label: 'Import OPML',
          onClick: () => fileInput.click(),
        },
        {
          label: 'Export OPML',
          onClick: async () => {
            try {
              const resp = await fetch('/api/x/radar/opml', { credentials: 'same-origin' });
              if (!resp.ok) throw new Error('Export failed.');
              const txt = await resp.text();
              if (downloadText) downloadText('radar-feeds.opml', txt, 'application/xml');
              toast('Exported radar-feeds.opml');
            } catch (e) {
              showError(e);
            }
          },
        },
        { label: 'Cancel' },
        {
          label: 'Save',
          kind: 'primary',
          submit: true,
          onClick: async (close) => {
            try {
              const res = await api('POST', '/api/x/radar/sources', { sources: list });
              st.sources = res.sources || [];
              toast('Sources saved.');
              close();
              if (st.sources.length) doRefresh();
              else renderAll();
            } catch (e) {
              showError(e);
            }
          },
        },
      ],
    });
  }

  const onAutoUpdated = () => {
    if (body.isConnected && !st.refreshing && !st.digesting) loadDate(st.date);
  };
  window.addEventListener('radar:updated', onAutoUpdated);

  loadDate();
  return () => {
    window.removeEventListener('radar:updated', onAutoUpdated);
  };
}
