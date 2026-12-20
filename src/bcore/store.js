// Bcore persistence: settings, server keyring, activation keys, bindings,
// audit logs and dashboard aggregates. All timestamps are Unix seconds.

import nacl from 'tweetnacl';
import {
  b64encode,
  keyHint,
  nowS,
  randomBytes,
  randomHex,
} from './crypto.js';

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomActivationKey() {
  const groups = [];
  for (let g = 0; g < 4; g++) {
    const bytes = randomBytes(4);
    let part = '';
    for (let i = 0; i < 4; i++) part += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
    groups.push(part);
  }
  return 'BCORE-' + groups.join('-');
}

export async function getBcoreSettings(db) {
  const rows = await db.prepare('SELECT setting_key,setting_value FROM bcore_settings')
    .all().catch(() => ({ results: [] }));
  const out = {
    server_enabled: '1',
    maintenance_message: '',
  };
  for (const row of rows.results || []) out[String(row.setting_key)] = String(row.setting_value ?? '');
  return out;
}

export async function setBcoreSettings(db, values) {
  const now = nowS();
  for (const [key, value] of Object.entries(values || {})) {
    await db.prepare(
      'INSERT INTO bcore_settings (setting_key,setting_value,updated_at) VALUES (?,?,?) '
      + 'ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at',
    ).bind(String(key), String(value ?? ''), now).run();
  }
}

// Bootstrap seed so the key compiled into ArcX JNI (oxorany("HASAN")) always
// works. INSERT OR IGNORE keeps it idempotent, repairs a D1 that was flagged
// as seeded without a key row, and does not disturb other keys. Suspend the
// key from /bcore/keys to disable it; deleting it only makes it reappear.
export async function ensureBcoreDefaults(db) {
  await db.prepare(
    "INSERT OR IGNORE INTO bcore_settings (setting_key,setting_value,updated_at) VALUES ('server_enabled','1',?)",
  ).bind(nowS()).run().catch(() => {});
  await db.prepare(
    "INSERT OR IGNORE INTO bcore_settings (setting_key,setting_value,updated_at) VALUES ('maintenance_message','',?)",
  ).bind(nowS()).run().catch(() => {});

  await db.prepare(
    'INSERT OR IGNORE INTO bcore_keys '
    + '(activation_key,label,status,duration_days,expires_at,max_packages,max_app_names,signature_bind,notes,created_by,created_at,updated_at) '
    + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(
    'HASAN', 'ArcX bootstrap key', 'ACTIVE', null, null, 1, 1, 1,
    'Seeded to match oxorany("HASAN") in ArcX app JNI. Suspend it instead of deleting; rebuild the APK before rotating.',
    null, nowS(), nowS(),
  ).run().catch(() => {});
  await setBcoreSettings(db, { bootstrap_key_seeded: '1' }).catch(() => {});
}

export async function getActiveBcoreServerKey(db) {
  let row = await db.prepare(
    "SELECT * FROM bcore_server_keys WHERE status='ACTIVE' ORDER BY created_at DESC LIMIT 1",
  ).first().catch(() => null);
  if (row) return row;
  row = await generateBcoreServerKey(db, { rotate: false });
  return row;
}

export async function generateBcoreServerKey(db, { rotate = true } = {}) {
  const box = nacl.box.keyPair();
  const sign = nacl.sign.keyPair();
  const keyId = 'BCORE-' + randomHex(6).toUpperCase();
  const now = nowS();
  await db.prepare(
    'INSERT INTO bcore_server_keys '
    + '(key_id,algorithm,public_key,secret_key,sign_public_key,sign_secret_key,status,created_at) '
    + 'VALUES (?,?,?,?,?,?,?,?)',
  ).bind(
    keyId,
    'X25519+ED25519',
    b64encode(box.publicKey),
    b64encode(box.secretKey),
    b64encode(sign.publicKey),
    b64encode(sign.secretKey),
    'ACTIVE',
    now,
  ).run();
  if (rotate) {
    await db.prepare(
      "UPDATE bcore_server_keys SET status='RETIRED', retired_at=? WHERE key_id<>? AND status='ACTIVE'",
    ).bind(now, keyId).run().catch(() => {});
  }
  return db.prepare('SELECT * FROM bcore_server_keys WHERE key_id=?').bind(keyId).first();
}

function cleanKey(value) {
  return String(value ?? '').trim();
}

function validKey(value) {
  const key = cleanKey(value);
  if (key.length < 1 || key.length > 200) return false;
  return !/[\u0000-\u001f\u007f]/.test(key);
}

function validPackage(value) {
  return /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(String(value ?? '')) && String(value).length <= 200;
}

function expiryFromInput({ duration, expiresOn }) {
  const mode = String(duration ?? '30');
  if (mode === 'lifetime') return { duration_days: null, expires_at: null };
  if (mode === 'custom') {
    const raw = String(expiresOn ?? '').trim();
    const ms = Date.parse(raw + (raw.length === 10 ? 'T23:59:59Z' : ''));
    if (!Number.isFinite(ms)) return { error: 'Custom expiry date is invalid.' };
    return { duration_days: null, expires_at: Math.floor(ms / 1000) };
  }
  const days = Math.max(1, Math.min(3650, parseInt(mode, 10) || 30));
  return { duration_days: days, expires_at: nowS() + days * 86400 };
}

export async function createBcoreKey(db, input, actorId = null) {
  const label = String(input.label ?? '').trim();
  if (!label || label.length > 80) return { error: 'Label is required (max 80 characters).' };
  let activationKey = cleanKey(input.activation_key || input.custom_key);
  if (!activationKey) activationKey = randomActivationKey();
  if (!validKey(activationKey)) return { error: 'Activation key must be 1–200 printable characters.' };

  const maxPackages = Math.max(1, Math.min(100, parseInt(input.max_packages, 10) || 1));
  const maxAppNames = Math.max(1, Math.min(100, parseInt(input.max_app_names, 10) || 1));
  const expiry = expiryFromInput(input);
  if (expiry.error) return { error: expiry.error };
  const notes = String(input.notes ?? '').slice(0, 1000);
  const now = nowS();

  try {
    const result = await db.prepare(
      'INSERT INTO bcore_keys '
      + '(activation_key,label,status,duration_days,expires_at,max_packages,max_app_names,signature_bind,notes,created_by,created_at,updated_at) '
      + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      activationKey, label, 'ACTIVE', expiry.duration_days, expiry.expires_at,
      maxPackages, maxAppNames, 1, notes, actorId, now, now,
    ).run();
    const row = await db.prepare('SELECT * FROM bcore_keys WHERE id=?')
      .bind(result.meta?.last_row_id).first();
    return { ok: true, key: row };
  } catch (error) {
    if (/UNIQUE/i.test(String(error?.message || error))) {
      return { error: 'That activation key already exists. Choose another value.' };
    }
    console.error('bcore_key_create_failed', String(error?.stack || error));
    return { error: 'Could not create the Bcore key. Try again.' };
  }
}

export async function listBcoreKeys(db, { q = '', status = 'ALL' } = {}) {
  let sql = 'SELECT k.*, '
    + '(SELECT COUNT(*) FROM bcore_bindings b WHERE b.key_id=k.id) bindings, '
    + '(SELECT COUNT(DISTINCT b.package_name) FROM bcore_bindings b WHERE b.key_id=k.id) packages, '
    + '(SELECT COUNT(DISTINCT b.app_name) FROM bcore_bindings b WHERE b.key_id=k.id) apps '
    + 'FROM bcore_keys k WHERE 1=1 ';
  const args = [];
  if (q) {
    sql += 'AND (k.activation_key LIKE ? OR k.label LIKE ? OR k.notes LIKE ?) ';
    const like = '%' + String(q).slice(0, 120) + '%';
    args.push(like, like, like);
  }
  if (status && status !== 'ALL') {
    sql += 'AND k.status=? ';
    args.push(String(status));
  }
  sql += 'ORDER BY k.id DESC LIMIT 200';
  const rows = await db.prepare(sql).bind(...args).all().catch(() => ({ results: [] }));
  return rows.results || [];
}

export async function getBcoreKeyDetail(db, id) {
  const key = await db.prepare('SELECT * FROM bcore_keys WHERE id=?').bind(Number(id)).first().catch(() => null);
  if (!key) return null;
  const bindings = await db.prepare(
    'SELECT * FROM bcore_bindings WHERE key_id=? ORDER BY first_seen DESC',
  ).bind(key.id).all().catch(() => ({ results: [] }));
  const logs = await db.prepare(
    'SELECT * FROM bcore_logs WHERE key_id=? ORDER BY id DESC LIMIT 50',
  ).bind(key.id).all().catch(() => ({ results: [] }));
  return { key, bindings: bindings.results || [], logs: logs.results || [] };
}

export async function toggleBcoreKey(db, id) {
  const key = await db.prepare('SELECT id,status FROM bcore_keys WHERE id=?').bind(Number(id)).first().catch(() => null);
  if (!key) return false;
  const next = String(key.status).toUpperCase() === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  await db.prepare('UPDATE bcore_keys SET status=?,updated_at=? WHERE id=?')
    .bind(next, nowS(), key.id).run();
  return true;
}

export async function deleteBcoreKey(db, id) {
  await db.prepare('DELETE FROM bcore_bindings WHERE key_id=?').bind(Number(id)).run().catch(() => {});
  await db.prepare('DELETE FROM bcore_keys WHERE id=?').bind(Number(id)).run().catch(() => {});
}

export async function resetBcoreBindings(db, id) {
  await db.prepare('DELETE FROM bcore_bindings WHERE key_id=?').bind(Number(id)).run().catch(() => {});
}

export async function recordBcoreLog(db, entry) {
  try {
    await db.prepare(
      'INSERT INTO bcore_logs '
      + '(key_id,key_hint,package_name,app_name,cert_sha256,result,code,message,ip_hash,created_at) '
      + 'VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      entry.key_id == null ? null : Number(entry.key_id),
      String(entry.key_hint || '').slice(0, 80),
      String(entry.package_name || '').slice(0, 200),
      String(entry.app_name || '').slice(0, 120),
      String(entry.cert_sha256 || '').slice(0, 80),
      String(entry.result || 'INFO').slice(0, 20),
      String(entry.code || '').slice(0, 60),
      String(entry.message || '').slice(0, 300),
      String(entry.ip_hash || '').slice(0, 80),
      nowS(),
    ).run();
  } catch (error) {
    console.error('bcore_log_failed', String(error?.message || error));
  }
}

export async function listBcoreLogs(db, { limit = 100, result = 'ALL' } = {}) {
  let sql = 'SELECT * FROM bcore_logs WHERE 1=1 ';
  const args = [];
  if (result && result !== 'ALL') {
    sql += 'AND result=? ';
    args.push(String(result));
  }
  sql += 'ORDER BY id DESC LIMIT ?';
  args.push(Math.max(1, Math.min(500, Number(limit) || 100)));
  const rows = await db.prepare(sql).bind(...args).all().catch(() => ({ results: [] }));
  return rows.results || [];
}

export async function getBcoreStats(db) {
  const since = nowS() - 86400;
  const row = await db.prepare(
    'SELECT '
    + '(SELECT COUNT(*) FROM bcore_keys) total, '
    + "(SELECT COUNT(*) FROM bcore_keys WHERE status='ACTIVE') active, "
    + '(SELECT COUNT(DISTINCT package_name) FROM bcore_bindings) packages, '
    + '(SELECT COUNT(DISTINCT app_name) FROM bcore_bindings) app_names, '
    + '(SELECT COUNT(*) FROM bcore_bindings) bindings, '
    + '(SELECT COALESCE(SUM(activation_count),0) FROM bcore_keys) activations, '
    + '(SELECT COUNT(*) FROM bcore_logs WHERE created_at>=?) logs_24h',
  ).bind(since).first().catch(() => ({}));
  return {
    total: Number(row?.total || 0),
    active: Number(row?.active || 0),
    packages: Number(row?.packages || 0),
    app_names: Number(row?.app_names || 0),
    bindings: Number(row?.bindings || 0),
    activations: Number(row?.activations || 0),
    logs_24h: Number(row?.logs_24h || 0),
  };
}

export async function getBcoreDashboard(db) {
  const [settings, server, stats, keys, logs] = await Promise.all([
    getBcoreSettings(db),
    getActiveBcoreServerKey(db),
    getBcoreStats(db),
    listBcoreKeys(db, { q: '', status: 'ALL' }),
    listBcoreLogs(db, { limit: 8 }),
  ]);
  return {
    settings,
    server,
    stats,
    recentKeys: keys.slice(0, 6),
    logs,
  };
}

export { keyHint, validPackage };
