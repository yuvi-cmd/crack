import { aes256CbcEncrypt } from './crypto.js';
import { md5hex } from './crypto.js';

// Client downloads `lib_url` verbatim. Reject malformed hosts such as
// "https://storage/..." here so a successful login never turns into
// "Unable to resolve host \"storage\"" on the device.
export function libUrlOk(value, { allowEmpty = true } = {}) {
  const s = String(value == null ? '' : value).trim();
  if (s === '') return allowEmpty;
  if (s.length > 500 || /\s/.test(s)) return false;
  let u;
  try { u = new URL(s); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname;
  if (!host || host.length > 253) return false;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function safeLibUrl(value) {
  const s = String(value == null ? '' : value).trim();
  return libUrlOk(s, { allowEmpty: false }) ? s : '';
}

// One-time per panel: seed 4 starter versions with EMPTY tags/URLs
export async function ensureModVersions(db, panel) {
  try {
    const marker = await db.prepare("SELECT setting_value FROM mod_settings WHERE panel_code=? AND setting_name='modvers_seeded'").bind(panel).first().catch(() => null);
    if (marker) return;
    const n = await db.prepare('SELECT COUNT(*) n FROM mod_versions WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (!n || (n.n | 0) === 0) {
      const r = await db.prepare('SELECT server_type,file_path FROM loader_files WHERE panel_code=?').bind(panel).all().catch(() => ({ results: [] }));
      const libs = {};
      for (const row of r.results || []) libs[String(row.server_type || '').toUpperCase()] = String(row.file_path || '');
      const seed = ['PRIVATE', 'PUBLIC', 'ADMIN', 'SAFE'];
      for (let i = 0; i < seed.length; i++) {
        const nm = seed[i];
        const u = safeLibUrl(libs[nm] || '');
        await db.prepare('INSERT INTO mod_versions (panel_code,name,tag,url,sort) VALUES (?,?,?,?,?)').bind(panel, nm, '', u, i).run().catch(() => {});
      }
    }
    await db.prepare("INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('modvers_seeded','1',?) ON CONFLICT(setting_name,panel_code) DO NOTHING").bind(panel).run().catch(() => {});
  } catch {}
}

// One-time, marker-gated APK bootstrap for the panel's own tenant.
//
// A legacy/fresh D1 can be fully migrated and still have zero api_keys: the
// panel UI is then the only way to create the first key, so the APK can never
// log in. Seed a key equal to the panel code once (the URL already carries
// `/connect/YUVI_001`, so the app can use `YUVI_001` as user_key). The marker
// keeps this one-time: an admin can delete/rotate the key later without the
// next connect silently recreating it.
export async function ensureApkBootstrapKey(db, panel, env) {
  const mainPanel = clean(env && env.PANEL_CODE, 20) || 'YUVI_001';
  if (!panel || panel !== mainPanel) return;
  try {
    const marker = await db.prepare("SELECT setting_value FROM mod_settings WHERE panel_code=? AND setting_name='apk_bootstrap_seeded'").bind(panel).first().catch(() => null);
    if (marker) return;
    await db.prepare('INSERT OR IGNORE INTO panels (panel_code,is_active) VALUES (?,1)').bind(panel).run().catch(() => {});
    await db.prepare('UPDATE panels SET is_active=1 WHERE panel_code=?').bind(panel).run().catch(() => {});
    const owner = await db.prepare("SELECT id FROM users WHERE panel_code=? ORDER BY CASE role WHEN 'PROFESSOR' THEN 0 WHEN 'OWNER' THEN 1 WHEN 'ADMIN' THEN 2 ELSE 3 END, id ASC LIMIT 1").bind(panel).first().catch(() => null);
    const creator = (owner && owner.id) || 1;
    const expires = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 19).replace('T', ' ');
    await db.prepare('INSERT OR IGNORE INTO api_keys (key_value,duration,device_limit,expires_at,panel_code,is_active,is_blocked,created_by,server_type) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(panel, '30D', 1, expires, panel, 1, 0, creator, 'PRIVATE').run().catch(() => {});
    await ensureModVersions(db, panel);
    await db.prepare("INSERT OR IGNORE INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('apk_bootstrap_seeded','1',?)").bind(panel).run().catch(() => {});
  } catch (e) {
    try { console.error('apk bootstrap failed:', String((e && e.message) || e)); } catch {}
  }
}

const md5 = s => md5hex(s);
const clean = (v, max = 255) => (typeof v === 'string' && v.trim() !== '' && v.trim().length <= max) ? v.trim() : '';

// FIX (info-leak): never echo DB exception text to clients. Log server-side.
async function errDetail(db, request, e, env) {
  try { console.error('connect/encrypt error:', (e && e.stack) || e); } catch {}
  try {
    if (env && env.DEBUG_ERRORS === '1') {
      const m = String((e && e.message) || e).slice(0, 200);
      if (m) return ' [debug] ' + m;
    }
  } catch {}
  return '';
}

// Token salt used by the Admin Server APK. The client computes
// MD5("PUBG-" + user_key + "-" + serial + "-" + salt) locally and rejects
// the login when the endpoint returns any other token. Served only by the
// dedicated /apk/connect/:panel route; legacy /connect keeps its old salt.
export const APK_TOKEN_SALT = 'OT5A4FX3TC4NLXYR';

// Legacy /connect token salt: kept unchanged so existing clients keep working.
// Override via `ARCX_TOKEN_SALT` secret.
export function arcxSaltFromEnv(env) {
  const v = env && typeof env.ARCX_TOKEN_SALT === 'string' ? env.ARCX_TOKEN_SALT : '';
  return v || 'Vm8Lk7Uj2JmsjCPVPVjrLa7zgfx3uz9E';
}

export function aes256CbcEnc(json, keyHex, ivHex) {
  return aes256CbcEncrypt(json, keyHex, ivHex);
}

// ============================================================
// APK-compatible double AES-256-CBC (matches native main.cpp)
// Keys come from panel DB settings (aes_key_l1, aes_key_l2) —
// generate from /aes page, copy to C++ APK, rebuild.
// Fallback defaults below match the C++ strings in main.cpp.
// ============================================================
const DEFAULT_AES_KEY_L1 = 'ARCX2026LAYERONEKEY32BYTESKEY001';
const DEFAULT_AES_KEY_L2 = 'ARCX2026LAYERTWOKEY32BYTESKEY002';

async function deriveAesKey(keyStr) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keyStr));
  return new Uint8Array(buf);
}

function b64ToBytes(b64) {
  const bin = atob(String(b64 || '').trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Read both AES key strings from panel DB settings.
async function getAesKeyStrings(db, panel) {
  const s = await loadSettings(db, panel);
  return {
    l1: String(s.aes_key_l1 || DEFAULT_AES_KEY_L1).trim(),
    l2: String(s.aes_key_l2 || DEFAULT_AES_KEY_L2).trim(),
  };
}

// Decrypt: base64 -> AES-CBC L2 -> AES-CBC L1 -> plaintext string
export async function apkDoubleDecrypt(db, panel, b64Data) {
  const raw = b64ToBytes(b64Data);
  if (raw.length < 32) return '';

  const { l1, l2 } = await getAesKeyStrings(db, panel);
  const keyL2 = await deriveAesKey(l2);
  const keyL1 = await deriveAesKey(l1);

  const iv2 = raw.subarray(0, 16);
  const ct2 = raw.subarray(16);
  const k2 = await crypto.subtle.importKey('raw', keyL2, { name: 'AES-CBC' }, false, ['decrypt']);
  const pt2 = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv2 }, k2, ct2);

  const d2 = new Uint8Array(pt2);
  const iv1 = d2.subarray(0, 16);
  const ct1 = d2.subarray(16);
  const k1 = await crypto.subtle.importKey('raw', keyL1, { name: 'AES-CBC' }, false, ['decrypt']);
  const pt1 = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv1 }, k1, ct1);

  return new TextDecoder().decode(pt1);
}

// Encrypt: plaintext -> AES-CBC L1 -> AES-CBC L2 -> base64
export async function apkDoubleEncrypt(db, panel, plaintext) {
  const { l1, l2 } = await getAesKeyStrings(db, panel);
  const keyL1 = await deriveAesKey(l1);
  const keyL2 = await deriveAesKey(l2);
  const enc = new TextEncoder().encode(plaintext);

  const iv1 = crypto.getRandomValues(new Uint8Array(16));
  const k1 = await crypto.subtle.importKey('raw', keyL1, { name: 'AES-CBC' }, false, ['encrypt']);
  const ct1 = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv1 }, k1, enc);

  const d1 = new Uint8Array(iv1.length + ct1.byteLength);
  d1.set(iv1, 0);
  d1.set(new Uint8Array(ct1), iv1.length);

  const iv2 = crypto.getRandomValues(new Uint8Array(16));
  const k2 = await crypto.subtle.importKey('raw', keyL2, { name: 'AES-CBC' }, false, ['encrypt']);
  const ct2 = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv2 }, k2, d1);

  const d2 = new Uint8Array(iv2.length + ct2.byteLength);
  d2.set(iv2, 0);
  d2.set(new Uint8Array(ct2), iv2.length);

  return bytesToB64(d2);
}

// Parse "H1=...&H2=...&H3=...&user_key=...&hwid=..." into an object
function parsePostBody(text) {
  const out = {};
  for (const part of String(text || '').split('&')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    out[part.slice(0, eq)] = decodeURIComponent(part.slice(eq + 1));
  }
  return out;
}

// Simple djb2 hash — must match C++ simpleHash in native main.cpp.
// C++ uses `unsigned long`, which is 64-bit on arm64 (LP64), so all
// arithmetic wraps modulo 2^64. BigInt keeps the exact same values.
const U64 = 0xFFFFFFFFFFFFFFFFn;
export function simpleHash(s) {
  const bytes = new TextEncoder().encode(String(s));
  let hash = 5381n;
  for (let i = 0; i < bytes.length; i++) hash = (hash * 33n + BigInt(bytes[i])) & U64;
  return hash;
}
// H1/H2/H3 in C++: unsigned long arithmetic, wrapping mod 2^64.
export function hashTriple(userKey, hwid) {
  const uk = simpleHash(userKey), hw = simpleHash(hwid);
  const h1 = (2n * uk + 10n * hw) & U64;
  const h2 = (hw * hw + 12n * h1) & U64;
  const h3 = (25n * (h1 + h2)) & U64;
  return { H1: h1, H2: h2, H3: h3 };
}

async function loadSettings(db, panel) {
  const r = await db.prepare('SELECT setting_name,setting_value FROM mod_settings WHERE panel_code=?').bind(panel).all().catch(() => ({ results: [] }));
  const m = {};
  for (const row of r.results || []) m[row.setting_name] = row.setting_value;
  return m;
}

// Nonce replay protection for /encrypt (anti MITM / HttpCanary replay — same response repeat nahi ho sakta)
const encryptUsedNonces = new Map();
const encryptNonceTtlMs = 5 * 60 * 1000;
const encryptRequestWindowMs = 10 * 60 * 1000;
function encryptCleanupNonces() {
  const now = Date.now();
  for (const [n, t] of encryptUsedNonces) if (now - t > encryptNonceTtlMs) encryptUsedNonces.delete(n);
}
function encryptRandomHex(n) {
  const buf = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function versionFor(db, panel, st) {
  const pick = (sql, binds) => db.prepare(sql).bind(...binds).first().catch(() => null);
  let r = await pick('SELECT id,name,tag,url FROM mod_versions WHERE panel_code=? AND UPPER(name)=? LIMIT 1', [panel, st]);
  if (!r) r = await pick("SELECT id,name,tag,url FROM mod_versions WHERE panel_code=? AND UPPER(name)='PRIVATE' LIMIT 1", [panel]);
  if (!r) r = await pick('SELECT id,name,tag,url FROM mod_versions WHERE panel_code=? ORDER BY sort ASC, id ASC LIMIT 1', [panel]);
  return r || null;
}

async function libUrlFor(db, panel, st, ver) {
  const stored = String(ver && ver.url ? ver.url : '').trim();
  const direct = safeLibUrl(stored);
  if (direct || stored === '') return direct;
  const r = await db.prepare('SELECT server_type,file_path FROM loader_files WHERE panel_code=?').bind(panel).all().catch(() => ({ results: [] }));
  const rows = r.results || [];
  const pick = rows.find((row) => String(row.server_type || '').toUpperCase() === st)
    || rows.find((row) => String(row.server_type || '').toUpperCase() === 'PRIVATE')
    || rows.find((row) => safeLibUrl(row.file_path));
  return pick ? safeLibUrl(pick.file_path) : '';
}

export async function verifyKey(db, panel, userKey, serial, dryRun = false) {
  const key = await db.prepare('SELECT * FROM api_keys WHERE key_value=? AND panel_code=? AND is_active=1 LIMIT 1').bind(userKey, panel).first().catch(() => null);
  if (!key) return { err: 'USER OR GAME NOT REGISTERED', code: 403 };
  if ((key.is_blocked | 0) === 1) return { err: 'USER BLOCKED', code: 403 };
  if (key.expires_at && Date.parse(String(key.expires_at).replace(' ', 'T') + 'Z') < Date.now()) return { err: 'EXPIRED KEY', code: 403 };
  const devs = (await db.prepare('SELECT device_uuid FROM key_devices WHERE key_id=?').bind(key.id).all().catch(() => ({ results: [] }))).results.map(d => d.device_uuid);
  if (!devs.includes(serial)) {
    if (devs.length >= Math.max(0, key.device_limit | 0)) return { err: 'MAX DEVICE REACHED', code: 403 };
    if (!dryRun) await db.prepare('INSERT INTO key_devices (key_id,device_uuid,panel_code) VALUES (?,?,?)').bind(key.id, serial, panel).run();
  } else if (!dryRun) {
    await db.prepare("UPDATE key_devices SET last_seen=datetime('now') WHERE key_id=? AND device_uuid=?").bind(key.id, serial).run();
  }
  let expiry = key.expires_at;
  if (!expiry) {
    const dur = String(key.duration || '').toUpperCase().trim();
    const m = dur.match(/^(\d+)([DH])$/);
    if (!m) return { err: 'INVALID KEY DURATION', code: 500 };
    const ms = m[2] === 'D' ? (+m[1]) * 864e5 : (+m[1]) * 36e5;
    expiry = new Date(Date.now() + ms).toISOString().slice(0, 19).replace('T', ' ');
    if (!dryRun) await db.prepare('UPDATE api_keys SET expires_at=?,uses=uses+1 WHERE id=?').bind(expiry, key.id).run();
  } else if (!dryRun) {
    await db.prepare('UPDATE api_keys SET uses=uses+1 WHERE id=?').bind(key.id).run();
  }
  return { key, expiry };
}

export async function handleConnect(request, db, panel, env, opts = {}) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const J = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
  if (request.method.toUpperCase() !== 'POST') return J({ status: false, reason: 'METHOD NOT ALLOWED' }, 405);
  panel = clean(panel, 20);
  if (!panel) return J({ status: false, reason: 'PANEL CODE MISSING' }, 400);
  let fd;
  try { fd = await request.formData(); } catch { return J({ status: false, reason: 'INVALID PARAMETER' }, 400); }
  const game = clean(fd.get('game'), 50), userKey = clean(fd.get('user_key'), 50), serial = clean(fd.get('serial'), 100);
  if (!game || !userKey || !serial || game !== 'PUBG') return J({ status: false, reason: game !== 'PUBG' && game ? 'USER OR GAME NOT REGISTERED' : 'INVALID PARAMETER' }, game && game !== 'PUBG' ? 403 : 400);
  try {
    if (userKey === panel) await ensureApkBootstrapKey(db, panel, env);
    const prow = await db.prepare('SELECT is_active FROM panels WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (!prow || (prow.is_active | 0) !== 1) return J({ status: false, reason: 'USER OR GAME NOT REGISTERED' }, 403);
    const mnt = await db.prepare('SELECT is_active,reason FROM mod_maintenance WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (mnt && (mnt.is_active | 0) === 1) return J({ status: false, reason: clean(mnt.reason, 255) || 'SERVER UNDER MAINTENANCE' }, 503);
    const v = await verifyKey(db, panel, userKey, serial);
    if (v.err) return J({ status: false, reason: v.err }, v.code);
    const s = await loadSettings(db, panel);
    const get = (k, d) => (k in s && s[k] != null ? String(s[k]) : d);
    const salt = opts.apkSalt ? APK_TOKEN_SALT : arcxSaltFromEnv(env);
    const real = 'PUBG-' + userKey + '-' + serial + '-' + salt;
    const token = md5(real), enc = md5(token + 'VIPENC');
    const st = (String(v.key.server_type || 'PRIVATE').toUpperCase().replace(/[^A-Z0-9 _.-]/g, '').slice(0, 30)) || 'PRIVATE';
    let ver = await versionFor(db, panel, st);
    if (!ver) { await ensureModVersions(db, panel); ver = await versionFor(db, panel, st); }
    const lib = await libUrlFor(db, panel, st, ver);
    const label = ver ? (String(ver.name) + (ver.tag ? ' ' + String(ver.tag) : '')).toUpperCase() : st;
    const plan = ver && ver.tag ? String(ver.tag).toUpperCase() : (st === 'PUBLIC' || st === 'SAFE' ? 'FREE' : 'PAID');
    // Response contract follows the classic mod/key panel format:
    // real, token, modname, mod_status, credit, feature switches,
    // expired_date/EXP/exdate, Enc, device, rng. Extra fields below keep
    // loader/lib delivery working for existing clients.
    return J({
      status: true, data: {
        real, token,
        modname: get('modname', 'Infinite '), mod_status: get('mod_status', 'Safe'), credit: get('credit', 'MOD STATUS :- 100% SAFE'),
        ESP: get('ESP', 'on'), Item: get('Item', 'on'), AIM: get('AIM', 'on'), SilentAim: get('SilentAim', 'on'), BulletTrack: get('BulletTrack', 'on'),
        Floating: get('Floating', 'on'), Memory: get('Memory', 'on'), Setting: get('Setting', 'on'),
        expired_date: v.expiry, EXP: v.expiry, Enc: get('enc_label', 'List Of Games'), exdate: v.expiry,
        device: (v.key.device_limit | 0), rng: Math.floor(Date.now() / 1000),
        server_type: st, key_mode: st, mode: st === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
        version: label, version_label: label, plan,
        lib_url: lib, lib,
        enc,
        device_limit: String(v.key.device_limit | 0),
      }
    });
  } catch (e) { return J({ status: false, reason: 'SERVER ERROR' + await errDetail(db, request, e, env) }, 500); }
}

export async function handleEncrypt(request, db, panel, env, opts = {}) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const J = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
  if (request.method.toUpperCase() !== 'POST') return J({ status: false, reason: 'METHOD NOT ALLOWED' }, 405);
  panel = clean(panel, 20);
  if (!panel) return J({ status: false, reason: 'PANEL CODE MISSING' }, 400);

  // APK flow only: read raw encrypted body (base64 double-AES encrypted post body).
  // No FormData fallback — plaintext requests must never bypass the H1/H2/H3 gate.
  let bodyText;
  try { bodyText = await request.text(); } catch { return J({ status: false, reason: 'INVALID PARAMETER' }, 400); }
  const encryptedPayload = bodyText.trim();
  if (!encryptedPayload) return J({ status: false, reason: 'EMPTY PAYLOAD' }, 400);

  // Double-decrypt: base64 -> AES-CBC L2 -> AES-CBC L1 -> plaintext
  let decrypted;
  try { decrypted = await apkDoubleDecrypt(db, panel, encryptedPayload); } catch { return J({ status: false, reason: 'DECRYPTION FAILED' }, 403); }
  if (!decrypted) return J({ status: false, reason: 'DECRYPTION FAILED' }, 403);

  const params = parsePostBody(decrypted);
  const H1 = params.H1, H2 = params.H2, H3 = params.H3;
  const userKey = params.user_key;
  const hwid = params.hwid;

  if (!H1 || !H2 || !H3 || !userKey || !hwid) {
    return J({ status: false, reason: 'MISSING PARAMETERS' }, 400);
  }

  // Verify H1/H2/H3 against the same 64-bit djb2 arithmetic as C++.
  const { H1: calcH1, H2: calcH2, H3: calcH3 } = hashTriple(userKey, hwid);

  if (String(H1) !== String(calcH1) || String(H2) !== String(calcH2) || String(H3) !== String(calcH3)) {
    return J({ status: false, reason: 'HASH MISMATCH' }, 403);
  }

  // Validate panel active (common for both flows)
  try {
    const prow = await db.prepare('SELECT is_active,expires_at FROM panels WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (!prow || (prow.is_active | 0) !== 1) return J({ status: false, reason: 'USER OR GAME NOT REGISTERED' }, 403);

    const notPast = (s) => { const ms = Date.parse(String(s || '').replace(' ', 'T') + 'Z'); return !isNaN(ms) && ms > Date.now(); };
    const owner = await db.prepare("SELECT panel_expiry FROM users WHERE panel_code=? AND role IN ('OWNER','PROFESSOR') ORDER BY id ASC LIMIT 1").bind(panel).first().catch(() => null);
    if (!notPast(owner?.panel_expiry) && !notPast(prow.expires_at)) return J({ status: false, reason: 'PANEL NOT ACTIVATED' }, 403);

    const mnt = await db.prepare('SELECT is_active,reason FROM mod_maintenance WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (mnt && (mnt.is_active | 0) === 1) return J({ status: false, reason: clean(mnt.reason, 255) || 'SERVER UNDER MAINTENANCE' }, 503);

    const clientNonce = String(params.nonce || '');
    const clientTs = Number(params.ts || '');
    if (opts.dryRun !== true && clientNonce) {
      if (!Number.isFinite(clientTs) || Math.abs(Date.now() - clientTs) > encryptRequestWindowMs) {
        return J({ status: false, reason: 'STALE REQUEST' }, 403);
      }
      if (encryptUsedNonces.has(clientNonce)) return J({ status: false, reason: 'REPLAY DETECTED' }, 403);
      encryptUsedNonces.set(clientNonce, Date.now());
      encryptCleanupNonces();
    }

    const v = await verifyKey(db, panel, userKey, hwid, opts.dryRun === true);
    if (v.err) return J({ status: false, reason: v.err }, v.code);

    // Build encrypted response: R1 = user_key+hwid=true, D = 1 (device limit)
    const R1 = userKey + '+' + hwid + '=true';
    const D = 1;

    // Download URL comes from THIS panel's mod_versions (panel_code scoped),
    // selected by the key's server_type, then loader_files fallback.
    const st = (String(v.key.server_type || 'PRIVATE').toUpperCase().replace(/[^A-Z0-9 _.-]/g, '').slice(0, 30)) || 'PRIVATE';
    let ver = await versionFor(db, panel, st);
    if (!ver) { await ensureModVersions(db, panel); ver = await versionFor(db, panel, st); }
    const lib = await libUrlFor(db, panel, st, ver);

    const serverNonce = encryptRandomHex(8);
    const nowTs = Math.floor(Date.now() / 1000);

    const inner = {
      status: true,
      R1: R1,
      D: D,
      EXP: v.expiry,
      rng: nowTs,
      device: String(v.key.device_limit | 0),
      URL: lib,
      nonce: clientNonce || '',
      server_nonce: serverNonce,
      server_ts: nowTs,
    };

    const encryptedResponse = await apkDoubleEncrypt(db, panel, JSON.stringify(inner));
    return new Response(encryptedResponse, {
      status: 200,
      headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...cors },
    });
  } catch (e) { return J({ status: false, reason: 'SERVER ERROR' + await errDetail(db, request, e, env) }, 500); }
}

// ============================================================
// OneCore loader gateway (POST /s/cKQIENcUVWOkuhlW)
// Mirrors the Featurestic shield-panel contract the OneCore APK speaks:
//   request : {key, package_name, hwid, device_id, cdn_capable, client_pubkey?}
//             + header "x-device-id: <android_id>"
//   response: {ok, code, slot_id, loader_name, package_name, session_ticket,
//              expires_at, payloads:{so_url, aar_url, algorithm, key_version,
//              delivery, wrapped_key|decryption_key}, vendor_meta, vendor_raw}
// The APK (defpackage/oj.java a()) only reads: ok, error, payloads.so_url,
// payloads.aar_url, payloads.wrapped_key.{srv_pubkey,iv_hex,ct_hex,tag_hex}
// and session_ticket. Key/device checks reuse verifyKey() above, so the
// SAME api_keys rows (incl. custom keys like "PERSONAL KEY") work here.
//
// Session-key wrapping (when the client sends a 64-hex client_pubkey):
//   ephemeral X25519 server keypair -> shared secret
//   wrapKey = SHA256(shared || "fgw-wrap-v1" || session_ticket)
//   AES-256-GCM(wrapKey, iv=random12, AAD=session_ticket) over the session key
// (Exact scheme of libcore_rt.so nativeUnwrapSessionKey @0x154cc: it builds
//  shared||label||ticket, SHA-256s it (fn @0x17e58), then AES-GCM-decrypts
//  with the ticket as AAD (fn @0x182ac). Verified against a live gateway
//  capture: the wrapped plaintext equals the no-pubkey decryption_key.)
// Without a client_pubkey the plain decryption_key is returned, exactly
// like the live gateway fallback. Payload URLs come from mod_settings
// onecore_so_url / onecore_aar_url (fallback: the key's mod_versions lib URL).
// ============================================================
export const ONECORE_SLOT_PATH = '/s/cKQIENcUVWOkuhlW';
const ONECORE_WRAP_LABEL = 'fgw-wrap-v1';
const ONECORE_TICKET_TTL_MS = 120000;

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function b64urlEncode(bytes) {
  return bytesToB64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
const utf8 = (s) => new TextEncoder().encode(String(s));

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}
// X25519 Montgomery ladder (RFC 7748), BigInt port — portable to Workers,
// where crypto.subtle X25519 support varies by runtime.
const X25519_P = (1n << 255n) - 19n;
const xMod = (x) => { const r = x % X25519_P; return r < 0n ? r + X25519_P : r; };
function xModPow(b, e) {
  let r = 1n; let base = xMod(b);
  while (e > 0n) { if (e & 1n) r = r * base % X25519_P; base = base * base % X25519_P; e >>= 1n; }
  return r;
}
export function x25519Bytes(scalar, uBytes) {
  const k = Uint8Array.from(scalar);
  k[0] &= 248; k[31] &= 127; k[31] |= 64;
  let n = 0n;
  for (let i = 31; i >= 0; i--) n = (n << 8n) | BigInt(k[i]);
  let x1 = 0n;
  for (let i = 31; i >= 0; i--) x1 = (x1 << 8n) | BigInt(uBytes[i]);
  x1 &= (1n << 255n) - 1n;
  let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
  for (let t = 254; t >= 0; t--) {
    const kt = (n >> BigInt(t)) & 1n;
    swap ^= kt;
    if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    swap = kt;
    const A = xMod(x2 + z2), AA = A * A % X25519_P;
    const B = xMod(x2 - z2), BB = B * B % X25519_P;
    const E = xMod(AA - BB);
    const C = xMod(x3 + z3), D = xMod(x3 - z3);
    const DA = D * A % X25519_P, CB = C * B % X25519_P;
    const x3new = xMod(DA + CB) ** 2n % X25519_P;
    const z3new = x1 * (xMod(DA - CB) ** 2n % X25519_P) % X25519_P;
    x3 = x3new; z3 = z3new;
    x2 = AA * BB % X25519_P;
    z2 = E * ((AA + 121665n * E) % X25519_P) % X25519_P;
  }
  if (swap) { [x2, z2] = [x3, z3]; }
  let res = x2 * xModPow(z2, X25519_P - 2n) % X25519_P;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) { out[i] = Number(res & 0xffn); res >>= 8n; }
  return out;
}
const X25519_BASE = new Uint8Array(32); X25519_BASE[0] = 9;

async function oneCoreTicketSecret(env, panel) {
  const s = env && typeof env.ONECORE_TICKET_SECRET === 'string' ? env.ONECORE_TICKET_SECRET : '';
  if (s) return utf8(s);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', utf8('onecore-ticket:' + panel)));
}

export async function handleOneCoreShield(request, db, env) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const J = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
  if (request.method.toUpperCase() !== 'POST') return J({ ok: false, error: 'METHOD NOT ALLOWED' }, 405);
  const panel = clean(env && env.PANEL_CODE, 20) || 'YUVI_001';
  let body;
  try { body = await request.json(); } catch { return J({ ok: false, error: 'INVALID JSON' }, 400); }
  const keyStr = clean(body && body.key, 50);
  if (!keyStr) return J({ ok: false, error: 'KEY MISSING' }, 400);
  const serial = clean((body && body.hwid) || (body && body.device_id) || request.headers.get('x-device-id') || '', 100) || 'unknown';
  const pkg = clean(body && body.package_name, 255) || 'com.onecore.loader';
  const clientPubHex = String((body && body.client_pubkey) || '').trim().toLowerCase();
  const hasPub = /^[0-9a-f]{64}$/.test(clientPubHex);
  try {
    if (keyStr === panel) await ensureApkBootstrapKey(db, panel, env);
    const prow = await db.prepare('SELECT is_active FROM panels WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (!prow || (prow.is_active | 0) !== 1) return J({ ok: false, error: 'USER OR GAME NOT REGISTERED' }, 403);
    const mnt = await db.prepare('SELECT is_active,reason FROM mod_maintenance WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (mnt && (mnt.is_active | 0) === 1) return J({ ok: false, error: clean(mnt.reason, 255) || 'SERVER UNDER MAINTENANCE' }, 503);
    const v = await verifyKey(db, panel, keyStr, serial);
    if (v.err) return J({ ok: false, error: v.err }, 200);

    const s = await loadSettings(db, panel);
    const get = (k, d) => (k in s && s[k] != null && String(s[k]).trim() !== '' ? String(s[k]) : d);
    const slotId = get('onecore_slot_id', 'onecore').slice(0, 50);
    const loaderName = get('onecore_loader_name', 'OneCore').slice(0, 50);
    const st = (String(v.key.server_type || 'PRIVATE').toUpperCase().replace(/[^A-Z0-9 _.-]/g, '').slice(0, 30)) || 'PRIVATE';
    let ver = await versionFor(db, panel, st);
    if (!ver) { await ensureModVersions(db, panel); ver = await versionFor(db, panel, st); }
    const lib = await libUrlFor(db, panel, st, ver);
    let soUrl = safeLibUrl(get('onecore_so_url', '')) || lib;
    let aarUrl = safeLibUrl(get('onecore_aar_url', ''));

    const expMs = Date.now() + ONECORE_TICKET_TTL_MS;
    const jti = bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
    const ticketPayload = { k: 'gw', jti, s: slotId, p: pkg, d: serial, ek: '', exp: expMs };
    const seg = b64urlEncode(utf8(JSON.stringify(ticketPayload)));
    const sig = await hmacSha256(await oneCoreTicketSecret(env, panel), utf8(seg));
    const ticket = seg + '.' + b64urlEncode(sig);
    const ticketBytes = utf8(ticket);

    // Fixed session key (mod_settings.onecore_session_key_hex) lets a panel
    // serve pre-encrypted FGPK payloads (mundo.aar / main.so) that were
    // encrypted under one known key; otherwise a fresh key is minted per login.
    const fixedKeyHex = get('onecore_session_key_hex', '').trim().toLowerCase();
    let sessionKey = /^[0-9a-f]{64}$/.test(fixedKeyHex) ? hexToBytes(fixedKeyHex) : crypto.getRandomValues(new Uint8Array(32));
    // Upstream gateway mode (onecore_upstream_key set): log in to the ORIGINAL
    // panel server-side, then hand the APK its fresh signed so/aar URLs so the
    // payloads download from the original CDN, not from this panel. The
    // upstream decryption_key becomes our session key and is re-wrapped for
    // the APK client_pubkey below (never forwarded: upstream would wrap it
    // for a key only it knows, and under its own ticket as AAD).
    // DB setting wins; wrangler [vars] (GitHub) is the auto-deployed default,
    // so no manual SQL is needed after a deploy.
    const upstreamKey = get('onecore_upstream_key', '').trim() || clean(env && env.ONECORE_UPSTREAM_KEY, 255);
    if (upstreamKey) {
      const upDevice = get('onecore_upstream_device', '').trim().slice(0, 100) || clean(env && env.ONECORE_UPSTREAM_DEVICE, 100) || 'c43c546e9574f773';
      const upUrl = (get('onecore_upstream_url', '').trim() || clean(env && env.ONECORE_UPSTREAM_URL, 500) || 'https://featurestic-shield-panel.vercel.app/s/cKQIENcUVWOkuhlW').trim();
      let up = null;
      try {
        const upResp = await fetch(upUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-device-id': upDevice, 'User-Agent': 'okhttp/4.12.0' },
          body: JSON.stringify({ key: upstreamKey, package_name: pkg, hwid: upDevice, device_id: upDevice, cdn_capable: true }),
        });
        up = await upResp.json().catch(() => null);
      } catch {}
      const upDec = up && up.payloads && String(up.payloads.decryption_key || '').toLowerCase();
      if (up && up.ok && upDec && /^[0-9a-f]{64}$/.test(upDec)) {
        sessionKey = hexToBytes(upDec);
        soUrl = String(up.payloads.so_url || '');
        aarUrl = String(up.payloads.aar_url || '');
      } else if (get('onecore_upstream_required', '1') !== '0') {
        return J({ ok: false, error: (up && up.error) || 'UPSTREAM AUTH FAILED' }, 200);
      }
    }
    const payloads = { so_url: soUrl, aar_url: aarUrl, algorithm: 'AES-256-GCM', key_version: 1, delivery: 'edge-cdn' };
    if (hasPub) {
      const srvPriv = crypto.getRandomValues(new Uint8Array(32));
      const srvPub = x25519Bytes(srvPriv, X25519_BASE);
      const shared = x25519Bytes(srvPriv, hexToBytes(clientPubHex));
      if (shared.every((b) => b === 0)) return J({ ok: false, error: 'INVALID CLIENT PUBKEY' }, 400);
      const wrapKeyInput = new Uint8Array(shared.length + utf8(ONECORE_WRAP_LABEL).length + ticketBytes.length);
      wrapKeyInput.set(shared, 0);
      wrapKeyInput.set(utf8(ONECORE_WRAP_LABEL), shared.length);
      wrapKeyInput.set(ticketBytes, shared.length + utf8(ONECORE_WRAP_LABEL).length);
      const wrapKeyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', wrapKeyInput));
      const wrapKey = await crypto.subtle.importKey('raw', wrapKeyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ctTag = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ticketBytes, tagLength: 128 }, wrapKey, sessionKey));
      payloads.wrapped_key = {
        srv_pubkey: bytesToHex(srvPub),
        iv_hex: bytesToHex(iv),
        ct_hex: bytesToHex(ctTag.subarray(0, ctTag.length - 16)),
        tag_hex: bytesToHex(ctTag.subarray(ctTag.length - 16)),
      };
    } else {
      payloads.decryption_key = bytesToHex(sessionKey);
    }

    const plan = ver && ver.tag ? String(ver.tag).toUpperCase() : (st === 'PUBLIC' || st === 'SAFE' ? 'FREE' : 'PAID');
    const vendorRaw = JSON.stringify({
      status: true,
      data: {
        token: md5('PUBG-' + keyStr + '-' + serial + '-' + APK_TOKEN_SALT),
        rng: Math.floor(Date.now() / 1000),
        expired_date: v.expiry, exdate: v.expiry, EXP: v.expiry,
      },
    });
    return J({
      ok: true,
      code: 'GW_AUTH_APPROVED',
      slot_id: slotId,
      loader_name: loaderName,
      package_name: pkg,
      session_ticket: ticket,
      expires_at: new Date(expMs).toISOString(),
      payloads,
      vendor_meta: { raw_status: 200, expiry: v.expiry, plan },
      vendor_raw: vendorRaw,
    });
  } catch (e) { return J({ ok: false, error: 'SERVER ERROR' + await errDetail(db, request, e, env) }, 500); }
}

// OneCore fire-and-forget client logs: POST {pkg, deviceId, level, source, message}
export async function handleOneCoreLogs(request, db, env) {
  const J = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (request.method.toUpperCase() !== 'POST') return J({ ok: false, error: 'METHOD NOT ALLOWED' }, 405);
  try {
    const b = await request.json().catch(() => ({}));
    try { console.log('onecore-log', JSON.stringify({ pkg: b.pkg || '', deviceId: b.deviceId || '', level: b.level || '', source: b.source || '', message: String(b.message || '').slice(0, 500) })); } catch {}
  } catch {}
  return J({ ok: true });
}
