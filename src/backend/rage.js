// Rage loader login protocol (POST /rage[/:panel]).
//
// The Rage APK (com.google.rage, RageSafeV6) speaks a fixed private
// protocol, reverse-engineered from MainActivity.performLicenceRequest():
//
//   request : {"message": "<base64 AES-128-CBC(inner JSON)>"}   (PKCS5Padding)
//   inner   : {sourceDir, sourceSize, sourceCrc, sourceRan, licence, licenceid}
//             sourceSize = (long)(apkFile.length() * 4.464)
//             sourceCrc  = CRC32(apkFile) formatted "%08X"
//             licenceid  = UUID.nameUUIDFromBytes(licence + ANDROID_ID
//                          + Build.MODEL + Build.BRAND)  -> stable device serial
//             sourceRan  = random 7-digit string, must be echoed as rng2
//   response: {"message": "<base64 AES-128-CBC(inner JSON)>"}   (same key/IV)
//   inner   : {status:"success"|"false"|"danger", message, rng2, user_key,
//              expire_date, rng, app_name, apk_url, last_apk_updated, ...}
//
// Licence checks reuse verifyKey() from connect.js, i.e. the SAME api_keys
// rows that /generate issues (device binding uses licenceid as the serial).
// APK fingerprint values default to the bundled patched Rage build and can
// be overridden per-panel from the Loader tab (mod_settings rage_* keys);
// clearing a setting in that tab disables that single check.

import { verifyKey, ensureApkBootstrapKey } from './connect.js';

// Hardcoded in the Rage APK (MainActivity.encrypt()/decrypt()). Changing
// these requires patching/rebuilding the APK, exactly like the login URL.
export const RAGE_AES_KEY = 'gd5fhd5yf6abydti';
export const RAGE_AES_IV = 'hs7db9ufgr4hcg3u';
export const RAGE_LOGIN_PATH = '/rage';

// Fingerprint of the patched Rage build shipped with this integration
// (see README "Rage loader"). sourceSize = int(fileSize * 4.464),
// sourceCrc = CRC32(file) as %08X. Filled in after the APK build.
export const RAGE_DEFAULT_APK_CRC = 'E5B19732';
export const RAGE_DEFAULT_SOURCE_SIZE = '25191204';
export const RAGE_DEFAULT_VERSION_NAME = 'RageSafeV6';
export const RAGE_DEFAULT_APP_NAME = 'com.pubg.imobile';

export function rageDefaults() {
  return {
    apk_crc: RAGE_DEFAULT_APK_CRC,
    source_size: RAGE_DEFAULT_SOURCE_SIZE,
    version_name: RAGE_DEFAULT_VERSION_NAME,
    app_name: RAGE_DEFAULT_APP_NAME,
  };
}

const te = new TextEncoder();
const td = new TextDecoder();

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

async function rageKey() {
  return crypto.subtle.importKey('raw', te.encode(RAGE_AES_KEY), { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
}

export async function rageEncrypt(plain) {
  const key = await rageKey();
  const ct = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: te.encode(RAGE_AES_IV) }, key, te.encode(String(plain)));
  return bytesToB64(new Uint8Array(ct));
}

export async function rageDecrypt(b64) {
  const key = await rageKey();
  const pt = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: te.encode(RAGE_AES_IV) }, key, b64ToBytes(b64));
  return td.decode(pt);
}

const clean = (v, max = 255) => (typeof v === 'string' && v.trim() !== '' && v.trim().length <= max) ? v.trim() : (v != null && String(v).trim() !== '' && String(v).length <= max ? String(v).trim() : '');

export async function getRageSettings(db, panel) {
  const r = await db.prepare('SELECT setting_name,setting_value FROM mod_settings WHERE panel_code=?').bind(panel).all().catch(() => ({ results: [] }));
  const m = {};
  for (const row of r.results || []) {
    if (String(row.setting_name || '').startsWith('rage_')) m[row.setting_name] = row.setting_value;
  }
  return m;
}

export async function saveRageSettings(db, panel, values) {
  for (const [k, v] of Object.entries(values || {})) {
    await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value')
      .bind(k, String(v == null ? '' : v), panel).run();
  }
}

// A setting present in the DB (even empty) wins over the built-in default,
// so clearing a field in the Loader tab disables that check.
function pick(settings, key, fallback) {
  return key in settings ? String(settings[key] == null ? '' : settings[key]).trim() : fallback;
}

function failMessage(err) {
  const e = String(err || '');
  if (e === 'USER OR GAME NOT REGISTERED') return 'Please enter a valid licence';
  if (e === 'USER BLOCKED') return 'Licence blocked';
  if (e === 'EXPIRED KEY') return 'Licence expired';
  if (e === 'MAX DEVICE REACHED') return 'Max device reached — key pehle se bound hai';
  return e || 'Please enter a valid licence';
}

export async function handleRageLicence(request, db, env, panelArg) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const J = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
  const enc = async (inner, code = 200) => J({ message: await rageEncrypt(JSON.stringify(inner)) }, code);

  if (request.method.toUpperCase() !== 'POST') return J({ ok: false, error: 'METHOD NOT ALLOWED' }, 405);
  const panel = clean(panelArg, 20) || clean(env && env.PANEL_CODE, 20) || 'YUVI_001';

  let outer;
  try { outer = await request.json(); } catch { return enc({ status: 'false', message: 'Invalid request' }); }
  let inner;
  try { inner = JSON.parse(await rageDecrypt(outer && outer.message)); }
  catch { return enc({ status: 'false', message: 'Invalid request' }); }

  const licence = clean(inner && inner.licence, 100);
  const serial = clean(inner && inner.licenceid, 100);
  const sourceRan = String((inner && inner.sourceRan) || '');
  if (!licence || !serial) return enc({ status: 'false', message: 'Please enter a valid licence' });

  try {
    if (licence === panel) await ensureApkBootstrapKey(db, panel, env);
    const prow = await db.prepare('SELECT is_active FROM panels WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (!prow || (prow.is_active | 0) !== 1) return enc({ status: 'false', message: 'Please enter a valid licence' });

    const mnt = await db.prepare('SELECT is_active,reason FROM mod_maintenance WHERE panel_code=?').bind(panel).first().catch(() => null);
    if (mnt && (mnt.is_active | 0) === 1) return enc({ status: 'false', message: clean(mnt.reason, 255) || 'SERVER UNDER MAINTENANCE' });

    const s = await getRageSettings(db, panel);

    // APK fingerprint gate (mirrors the original ragekey.top behaviour:
    // wrong APK -> status "danger" / "Apk Verification Failed").
    const expectedCrc = pick(s, 'rage_apk_crc', RAGE_DEFAULT_APK_CRC).toUpperCase();
    const expectedSize = pick(s, 'rage_source_size', RAGE_DEFAULT_SOURCE_SIZE);
    const srcCrc = String((inner && inner.sourceCrc) || '').trim().toUpperCase();
    const srcSize = String((inner && inner.sourceSize) || '').trim();
    if ((expectedCrc && srcCrc !== expectedCrc) || (expectedSize && srcSize !== expectedSize)) {
      return enc({ status: 'danger', message: 'Apk Verification Failed' });
    }

    const v = await verifyKey(db, panel, licence, serial);
    if (v.err) return enc({ status: 'false', message: failMessage(v.err) });

    const apkUrl = pick(s, 'rage_apk_url', '');
    const resp = {
      status: 'success',
      message: 'Login successful',
      rng2: sourceRan,
      user_key: licence,
      expire_date: v.expiry || '',
      EXP: v.expiry || '',
      rng: String(Math.floor(Date.now() / 1000)),
      app_name: pick(s, 'rage_app_name', RAGE_DEFAULT_APP_NAME) || RAGE_DEFAULT_APP_NAME,
      apk_url: apkUrl,
      last_apk_updated: pick(s, 'rage_last_updated', RAGE_DEFAULT_VERSION_NAME) || RAGE_DEFAULT_VERSION_NAME,
    };
    if (apkUrl) {
      const dlCrc = pick(s, 'rage_download_crc', '');
      const dlSha = pick(s, 'rage_download_sha256', '');
      if (dlCrc) resp.apk_crc = dlCrc;
      if (dlSha) resp.apk_sha256 = dlSha;
    }
    return enc(resp);
  } catch (e) {
    try { console.error('rage licence error:', (e && e.stack) || e); } catch {}
    return enc({ status: 'false', message: 'Server error' });
  }
}
