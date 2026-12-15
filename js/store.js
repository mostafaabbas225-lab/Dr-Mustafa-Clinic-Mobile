// Offline encrypted store. Every record is kept in IndexedDB only as ciphertext (the same
// encrypted envelope that is sent to the relay); decrypted copies live in memory while unlocked.
import { TABLES, FKS, TABLE_NAMES } from './schema.js';
import { encryptJson, decryptJson, importSyncKey, wrapKey, unwrapKey, randomHex, nowIso, b64d } from './crypto.js';

const DB_NAME = 'clinic-mobile';
let idb = null;

function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

export async function openIdb() {
  if (idb) return idb;
  idb = await new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('kv');
      db.createObjectStore('records', { keyPath: 'u' });
      db.createObjectStore('outbox', { keyPath: 'u' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return idb;
}
function tx(stores, mode = 'readonly') { return idb.transaction(stores, mode); }
export async function kvGet(k) { await openIdb(); return req(tx('kv').objectStore('kv').get(k)); }
export async function kvSet(k, v) { await openIdb(); return req(tx('kv', 'readwrite').objectStore('kv').put(v, k)); }

// ------------------------------------------------------------------ state
export const S = { key: null, dev: null, tables: {}, meta: new Map(), outboxCount: 0, listeners: new Set() };
for (const t of TABLE_NAMES) S.tables[t] = new Map();
export function onChange(fn) { S.listeners.add(fn); return () => S.listeners.delete(fn); }
function changed(kind) { for (const fn of S.listeners) { try { fn(kind); } catch (e) { console.error(e); } } }

export async function isPaired() { return !!(await kvGet('wrap')); }

export function parsePairingCode(code) {
  const s = String(code || '').trim();
  if (!s.startsWith('CLINICSYNC1:')) throw new Error('This is not a clinic pairing code.');
  let b = s.slice(12).replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  const p = JSON.parse(new TextDecoder().decode(b64d(b)));
  if (!p.key || !p.token) throw new Error('Pairing code is incomplete.');
  return p;
}

export async function pair(code, password) {
  const p = parsePairingCode(code);
  const raw = b64d(p.key);
  if (raw.length !== 32) throw new Error('Invalid key in pairing code.');
  await kvSet('wrap', await wrapKey(raw, password));
  await kvSet('cfg', { url: p.url, token: p.token, desk: p.desk || '', dev: 'phone-' + randomHex(4), since: 0, paired: nowIso() });
  return unlock(password);
}

export async function getCfg() { return (await kvGet('cfg')) || {}; }
export async function setCfg(patch) { const c = await getCfg(); Object.assign(c, patch); await kvSet('cfg', c); return c; }

export async function unlock(password) {
  const rec = await kvGet('wrap');
  if (!rec) throw new Error('Not paired.');
  let raw;
  try { raw = await unwrapKey(rec, password); } catch (e) { throw new Error('Wrong password.'); }
  S.key = await importSyncKey(raw);
  raw.fill(0);
  S.dev = (await getCfg()).dev;
  await loadAll();
  return true;
}

export function lock() {
  S.key = null;
  for (const t of TABLE_NAMES) S.tables[t] = new Map();
  S.meta = new Map();
}

async function loadAll() {
  await openIdb();
  const all = await req(tx('records').objectStore('records').getAll());
  for (const t of TABLE_NAMES) S.tables[t] = new Map();
  S.meta = new Map();
  for (const r of all) {
    S.meta.set(r.u, { ts: r.ts, dev: r.dev, del: r.del, t: r.t });
    if (r.del) continue;
    try {
      const env = await decryptJson(S.key, r.ct);
      putMemory(env);
    } catch (e) { console.warn('Undecryptable record', r.u); }
  }
  S.outboxCount = await req(tx('outbox').objectStore('outbox').count());
}

function putMemory(env) {
  if (!S.tables[env.t]) return;
  if (env.del) { S.tables[env.t].delete(env.u); return; }
  S.tables[env.t].set(env.u, Object.assign({}, env.d, { uuid: env.u, _ts: env.ts, _dev: env.dev }));
}

// ------------------------------------------------------------------ queries
export function all(t) { return Array.from(S.tables[t].values()); }
export function get(t, u) { return u ? S.tables[t].get(u) || null : null; }
export function where(t, field, value) { return all(t).filter((r) => r[field] === value); }

export function newUuid(t, data) {
  if (t === 'ob_history') return 'ob-' + data.patient_id;
  if (t === 'deliveries') return 'del-' + data.pregnancy_id;
  if (t === 'rx_templates') return 'rx-' + data.key;
  return randomHex(16);
}
function sqliteNow() { return nowIso().replace('T', ' ').slice(0, 19); }

// ------------------------------------------------------------------ local writes
async function writeEnvelopes(envs) {
  const enc = [];
  for (const env of envs) enc.push([env, await encryptJson(S.key, env)]);
  await new Promise((res, rej) => {
    const t = tx(['records', 'outbox'], 'readwrite');
    for (const [env, ct] of enc) {
      t.objectStore('records').put({ u: env.u, t: env.t, ts: env.ts, dev: env.dev, del: env.del, ct });
      t.objectStore('outbox').put({ u: env.u, ct, ts: env.ts });
    }
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
  for (const [env] of enc) { S.meta.set(env.u, { ts: env.ts, dev: env.dev, del: env.del, t: env.t }); putMemory(env); }
  S.outboxCount = await req(tx('outbox').objectStore('outbox').count());
  changed('local');
}

/** Create or update a record. Returns its uuid. */
export async function save(t, data, uuid = null) {
  const existing = uuid ? get(t, uuid) : null;
  const d = {};
  if (existing) for (const [k, v] of Object.entries(existing)) if (!k.startsWith('_') && k !== 'uuid') d[k] = v;
  Object.assign(d, data);
  if (!existing && !('created_at' in d) && t !== 'ob_history' && t !== 'deliveries') d.created_at = sqliteNow();
  const u = uuid || newUuid(t, d);
  const env = { v: 1, t, u, ts: nowIso(), dev: S.dev, del: 0, d };
  await writeEnvelopes([env]);
  return u;
}

export function children(t, u) {
  const out = [];
  for (const [child, fks] of Object.entries(FKS)) {
    for (const [col, parent, onDel] of fks) {
      if (parent !== t) continue;
      for (const r of all(child)) if (r[col] === u) out.push([child, r.uuid, col, onDel]);
    }
  }
  return out;
}

/** Delete a record and everything that belongs to it (like the desktop cascade). */
export async function remove(t, u) {
  const ts = nowIso();
  const envs = [];
  const seen = new Set();
  const walk = (tt, uu) => {
    if (seen.has(uu)) return;
    seen.add(uu);
    for (const [ct, cu, col, onDel] of children(tt, uu)) {
      if (onDel === 'CASCADE') walk(ct, cu);
      else if (!seen.has(cu)) {
        const rec = get(ct, cu);
        const d = {};
        for (const [k, v] of Object.entries(rec)) if (!k.startsWith('_') && k !== 'uuid') d[k] = v;
        d[col] = null;
        envs.push({ v: 1, t: ct, u: cu, ts, dev: S.dev, del: 0, d });
      }
    }
    envs.push({ v: 1, t: tt, u: uu, ts, dev: S.dev, del: 1, d: {} });
  };
  walk(t, u);
  await writeEnvelopes(envs);
  return envs.filter((e) => e.del).length;
}

// ------------------------------------------------------------------ sync side
function newer(aTs, aDev, bTs, bDev) {
  if (!bTs) return true;
  if (aTs !== bTs) return aTs > bTs;
  return (aDev || '') > (bDev || '');
}

export async function outboxItems() {
  await openIdb();
  return req(tx('outbox').objectStore('outbox').getAll());
}
export async function outboxDone(items) {
  await new Promise((res, rej) => {
    const t = tx('outbox', 'readwrite');
    const os = t.objectStore('outbox');
    for (const it of items) {
      const g = os.get(it.u);
      g.onsuccess = () => { if (g.result && g.result.ct === it.ct) os.delete(it.u); };
    }
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
  S.outboxCount = await req(tx('outbox').objectStore('outbox').count());
}

/** Apply records pulled from the relay. items: [[seq, ct], ...]. Newest edit wins. */
export async function applyRemote(items) {
  const pending = new Map((await outboxItems()).map((o) => [o.u, o.ts]));
  const toStore = [];
  let applied = 0;
  for (const [, ct] of items) {
    let env;
    try { env = await decryptJson(S.key, ct); } catch (e) { continue; }
    if (!env || !TABLES[env.t] || env.dev === S.dev) continue;
    const m = S.meta.get(env.u);
    if (m && !newer(env.ts, env.dev, m.ts, m.dev)) continue;
    const p = pending.get(env.u);
    if (p && p >= env.ts) continue;
    toStore.push([env, ct]);
    S.meta.set(env.u, { ts: env.ts, dev: env.dev, del: env.del, t: env.t });
    putMemory(env);
    applied++;
  }
  if (toStore.length) {
    await new Promise((res, rej) => {
      const t = tx('records', 'readwrite');
      for (const [env, ct] of toStore) t.objectStore('records').put({ u: env.u, t: env.t, ts: env.ts, dev: env.dev, del: env.del, ct });
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
    changed('remote');
  }
  return applied;
}

/** Remove everything from this phone (records, keys, settings). */
export async function wipe() {
  lock();
  if (idb) { idb.close(); idb = null; }
  await new Promise((res) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
}
