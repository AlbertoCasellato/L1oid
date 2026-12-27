// Morning auto-refresh for Radar (and optional Daily Briefing + weather warm-up).
// Runs at most once per calendar day per browser session when enabled in Radar or Today.

export function start(ctx) {
  const { api } = ctx;
  let stopped = false;

  const todayLocal = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const timer = setTimeout(async () => {
    if (stopped) return;
    const todayStr = todayLocal();
    try {
      if (sessionStorage.getItem('radar.autoRan') === todayStr) return;
    } catch { /* ignore */ }

    let data;
    try {
      data = await api('GET', '/api/x/radar/today?fresh=1');
    } catch {
      return;
    }
    if (stopped || !data || !data.prefs || !data.prefs.auto_refresh) return;
    const enabled = (data.sources || []).some((s) => s && s.enabled !== false);
    if (!enabled) return;

    const updatedMs = data.updated_at ? Date.parse(data.updated_at) : 0;
    const stale = !updatedMs || Number.isNaN(updatedMs) || (Date.now() - updatedMs > 2 * 3600 * 1000);
    if (!stale) {
      try { sessionStorage.setItem('radar.autoRan', todayStr); } catch { /* ignore */ }
      return;
    }

    try { sessionStorage.setItem('radar.autoRan', todayStr); } catch { /* ignore */ }
    api('GET', '/api/weather?fresh=1').catch(() => {});

    let refreshed;
    try {
      refreshed = await api('POST', '/api/x/radar/refresh', {});
    } catch {
      return;
    }
    if (stopped) return;
    window.dispatchEvent(new CustomEvent('radar:updated', { detail: { refreshed: true } }));

    if (data.prefs.auto_briefing && refreshed && !refreshed.digest && (refreshed.items || []).length) {
      try {
        await api('POST', '/api/x/radar/digest', { date: refreshed.date });
        if (!stopped) window.dispatchEvent(new CustomEvent('radar:updated', { detail: { digest: true } }));
      } catch { /* silent background attempt */ }
    }
  }, 1800);

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
