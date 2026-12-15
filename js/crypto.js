// Encryption: same envelope format as sync_engine.py (AES-256-GCM, 12-byte nonce, AAD "clinic-sync-v1").
const enc = new TextEncoder();
const dec = new TextDecoder();
const AAD = enc.encode('clinic-sync-v1');
const WRAP_AAD = enc.encode('clinic-phone-key-v1');
export const PBKDF2_ITER = 600000;

export function b64e(bytes) {
  let s = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64d(str) {
  const s = atob(str);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
export function randomBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }
export function randomHex(n = 16) { return Array.from(randomBytes(n), (x) => x.toString(16).padStart(2, '0')).join(''); }

export async function importSyncKey(raw) {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptJson(key, obj) {
  const nonce = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: AAD }, key, enc.encode(JSON.stringify(obj)));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(nonce, 0); out.set(new Uint8Array(ct), 12);
  return b64e(out);
}

export async function decryptJson(key, token) {
  const raw = b64d(token);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: AAD }, key, raw.subarray(12));
  return JSON.parse(dec.decode(pt));
}

async function passwordKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Wrap the 32-byte sync key with the phone password. */
export async function wrapKey(rawKey, password) {
  const salt = randomBytes(16), nonce = randomBytes(12);
  const k = await passwordKey(password, salt, PBKDF2_ITER);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: WRAP_AAD }, k, rawKey);
  return { salt: b64e(salt), nonce: b64e(nonce), wrapped: b64e(new Uint8Array(ct)), iter: PBKDF2_ITER };
}

export async function unwrapKey(rec, password) {
  const k = await passwordKey(password, b64d(rec.salt), rec.iter || PBKDF2_ITER);
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(rec.nonce), additionalData: WRAP_AAD }, k, b64d(rec.wrapped));
  return new Uint8Array(raw);
}

export function nowIso() { return new Date().toISOString(); }
