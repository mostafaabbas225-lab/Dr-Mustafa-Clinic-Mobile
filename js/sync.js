// Automatic sync with the relay on the doctor's Google account (same protocol as sync_engine.py).
import { S, getCfg, setCfg, outboxItems, outboxDone, applyRemote } from './store.js';
import { nowIso } from './crypto.js';

const BATCH = 150;
let running = false;
let timer = null;
let soon = null;
export const status = { state: 'idle', last: null, error: '', listeners: new Set() };
function emit() { for (const f of status.listeners) { try { f(status); } catch (e) { /* ignore */ } } }

async function call(cfg, payload) {
  const r = await fetch(cfg.url, {
    method: 'POST', redirect: 'follow', cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({}, payload, { token: cfg.token })),
  });
  if (!r.ok) throw new Error(`Relay HTTP ${r.status}`);
  const data = await r.json();
  if (!data.ok) throw new Error(`Relay refused: ${data.error}`);
  return data;
}

export async function syncNow() {
  if (running || !S.key) return;
  const cfg = await getCfg();
  if (!cfg.url) { status.state = 'off'; emit(); return; }
  if (!navigator.onLine) { status.state = 'offline'; emit(); return; }
  running = true;
  status.state = 'syncing'; emit();
  try {
    const out = await outboxItems();
    for (let i = 0; i < out.length; i += BATCH) {
      const chunk = out.slice(i, i + BATCH);
      await call(cfg, { action: 'push', device: cfg.dev, items: chunk.map((o) => o.ct) });
      await outboxDone(chunk);
    }
    let since = cfg.since || 0;
    for (;;) {
      const resp = await call(cfg, { action: 'pull', since });
      const items = resp.items || [];
      if (!items.length) break;
      await applyRemote(items);
      since = items[items.length - 1][0];
      await setCfg({ since });
    }
    status.last = nowIso();
    status.error = '';
    status.state = 'ok';
    await setCfg({ lastSync: status.last });
  } catch (e) {
    status.error = String(e.message || e);
    status.state = navigator.onLine ? 'error' : 'offline';
  } finally {
    running = false;
    emit();
  }
}

/** Sync soon after a local change (debounced). */
export function syncSoon(ms = 2500) {
  clearTimeout(soon);
  soon = setTimeout(syncNow, ms);
}

export async function startAutoSync() {
  const cfg = await getCfg();
  status.last = cfg.lastSync || null;
  clearInterval(timer);
  timer = setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);
  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => { status.state = 'offline'; emit(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  syncNow();
}

export function stopAutoSync() { clearInterval(timer); clearTimeout(soon); }
