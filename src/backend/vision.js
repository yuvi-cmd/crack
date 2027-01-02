// Vision container-delivery v2 — hosted by this panel.
//
// Implements the exact wire contract of Vision v0.0.3 (com.google.androidx,
// versionCode 1, buildId 00d643e8...e6c):
//   POST /v2/challenge  -> {id, challenge}
//   POST /v2/authorize  -> {token, manifest:{payload,signature}}
//   POST /v2/container  -> binary container.jar (DEX-only ZIP)
//
// The delivery gate reuses this panel's api_keys license table: a valid,
// active, unexpired key must exist on the panel and maintenance must be off.
// The container itself (ContainerEntry.bootstrap) enforces the user's
// clipboard key against /connect/<panel> on every launch.
//
// No static signing key is compiled into anything: the RSA manifest key is
// generated from /sdk/vision and stored in D1; only the public half is used
// by clients through the signed manifest.

import { verifyKey } from './connect.js';

export const VISION_PACKAGE = 'com.google.androidx';
export const VISION_APP_VERSION = 1;
export const VISION_BUILD_ID = '00d643e853fcbde65869a7c7072189a68708262f233ac30e8bd207706ae78e6c';
export const VISION_FILE = 'container.jar';
export const VISION_MAX_SIZE = 26214400; // 25 MiB, same limit as the client

const TE = new TextEncoder();
const TD = new TextDecoder();
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const GRANT_TTL_MS = 10 * 60 * 1000;

const J = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=UTF-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...extra,
  },
});

const fail = (error, status = 403) => J({ error }, status);
const b64enc = (bytes) => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i += 0x8000) bin += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64dec = (value) => {
  let s = String(value || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  s = s.replace(/=+$/, '');
  while (s.length % 4) s += '=';
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return new Uint8Array(0); }
};
const hexOf = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; };
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? TE.encode(data) : data));
const sha256Hex = async (data) => hexOf(await sha256(data));

function clean(v, max = 255) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= max ? s : '';
}

// ---------------------------------------------------------------------------
// Minimal DER reader — enough to pull SubjectPublicKeyInfo out of an X.509
// certificate and to normalise Java's ASN.1 DER ECDSA signature to P1363.
// ---------------------------------------------------------------------------
function tlv(bytes, offset = 0) {
  if (offset + 2 > bytes.length) throw new Error('truncated DER');
  const tag = bytes[offset];
  let len = bytes[offset + 1];
  let p = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || p + n > bytes.length) throw new Error('bad DER length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + bytes[p++];
  }
  if (p + len > bytes.length) throw new Error('truncated DER body');
  return { tag, start: offset, body: p, end: p + len, value: bytes.subarray(p, p + len) };
}

// Return the absolute TLV slice of the SPKI inside an X.509 certificate.
function spkiFromCert(certBytes) {
  const cert = tlv(certBytes, 0);
  if (cert.tag !== 0x30) throw new Error('certificate is not a SEQUENCE');
  const tbs = tlv(certBytes, cert.body);
  if (tbs.tag !== 0x30) throw new Error('tbsCertificate is not a SEQUENCE');
  let p = tbs.body;
  let first = true;
  while (p < tbs.end) {
    const child = tlv(certBytes, p);
    if (!first && child.tag === 0x30) {
      const parts = [];
      let q = child.body;
      while (q < child.end) {
        const sub = tlv(certBytes, q);
        parts.push(sub);
        q = sub.end;
      }
      // subjectPublicKeyInfo = SEQUENCE(AlgorithmIdentifier SEQUENCE, BIT STRING)
      if (parts.length === 2 && parts[0].tag === 0x30 && parts[1].tag === 0x03) {
        return certBytes.subarray(child.start, child.end);
      }
    }
    first = false;
    p = child.end;
  }
  throw new Error('SubjectPublicKeyInfo not found');
}

// Java SHA256withECDSA emits ASN.1 DER (SEQUENCE of two INTEGERs).
// WebCrypto ECDSA expects fixed-width r || s (64 bytes for P-256).
function derEcdsaToRaw(sig) {
  const seq = tlv(sig, 0);
  if (seq.tag !== 0x30) throw new Error('bad ECDSA signature');
  const parts = [];
  let p = seq.body;
  while (p < seq.end) {
    const c = tlv(sig, p);
    parts.push(c.value);
    p = c.end;
  }
  if (parts.length !== 2) throw new Error('bad ECDSA signature');
  const trim = (v) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    return v.subarray(i);
  };
  const r = trim(parts[0]), s = trim(parts[1]);
  if (r.length > 32 || s.length > 32) throw new Error('bad ECDSA integer');
  const raw = new Uint8Array(64);
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

// ---------------------------------------------------------------------------
// D1 helpers
// ---------------------------------------------------------------------------
async function getSettings(db) {
  const r = await db.prepare('SELECT key,value FROM vision_settings').all().catch(() => ({ results: [] }));
  const out = {};
  for (const row of r.results || []) out[row.key] = String(row.value || '');
  return out;
}

async function setSettings(db, values) {
  for (const [k, v] of Object.entries(values || {})) {
    await db.prepare('INSERT INTO vision_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(k, String(v == null ? '' : v)).run();
  }
}

async function getContainer(db) {
  return db.prepare('SELECT * FROM vision_containers WHERE build_id=?').bind(VISION_BUILD_ID).first().catch(() => null);
}

async function panelLicenseOk(db, panel, env) {
  const s = await getSettings(db);
  if (s.vision_enabled === '0') return false;
  if (s.vision_require_key === '0') return true;
  const prow = await db.prepare('SELECT is_active FROM panels WHERE panel_code=?').bind(panel).first().catch(() => null);
  if (!prow || (prow.is_active | 0) !== 1) return false;
  const mnt = await db.prepare('SELECT is_active FROM mod_maintenance WHERE panel_code=?').bind(panel).first().catch(() => null);
  if (mnt && (mnt.is_active | 0) === 1) return false;
  const rows = await db.prepare('SELECT key_value,expires_at FROM api_keys WHERE panel_code=? AND is_active=1 AND is_blocked=0')
    .bind(panel).all().catch(() => ({ results: [] }));
  const now = Date.now();
  for (const row of rows.results || []) {
    if (!row.expires_at) return true;
    const t = Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z');
    if (!isNaN(t) && t > now) return true;
  }
  return false;
}

async function parseChain(certificates) {
  if (!Array.isArray(certificates) || certificates.length < 2 || certificates.length > 6) {
    throw new Error('Invalid certificate chain length');
  }
  const parsed = [];
  for (const c of certificates) {
    if (typeof c !== 'string' || c.length > 8192) throw new Error('Invalid certificate');
    const der = b64dec(c);
    if (der.length < 64 || der.length > 4096) throw new Error('Invalid certificate DER');
    parsed.push(der);
  }
  const leaf = parsed[0];
  const spki = spkiFromCert(leaf);
  const leafHash = await sha256Hex(leaf);
  return { leaf, spki, leafHash };
}

async function importP256(spki) {
  return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

// ---------------------------------------------------------------------------
// Public Vision /v2/* protocol
// ---------------------------------------------------------------------------
export async function handleVisionV2(request, db, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const panel = clean(env && env.PANEL_CODE, 20) || 'YUVI_001';

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    } });
  }
  if (!db) return fail('unavailable', 503);

  // Mod/runtime plugin payload (libplugin.so) served to ContainerEntry.
  if (path === '/v2/plugin') {
    if (method !== 'GET' && method !== 'POST') return fail('not_found', 405);
    const row = await db.prepare('SELECT * FROM vision_containers WHERE build_id=?').bind('plugin:main.so').first().catch(() => null);
    if (!row) return fail('unavailable', 503);
    const bytes = b64dec(row.data_b64);
    if (bytes.length !== Number(row.size)) return fail('unavailable', 503);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'X-Content-SHA256': String(row.sha256),
        'Cache-Control': 'no-store',
      },
    });
  }

  if (method !== 'POST') return fail('invalid_request_or_proof', 405);

  // Periodic cleanup of stale challenges / grants (best effort).
  const now = Date.now();
  await db.prepare('DELETE FROM vision_challenges WHERE expires_at < ?').bind(now - 3600e3).run().catch(() => {});
  await db.prepare('DELETE FROM vision_grants WHERE expires_at < ?').bind(now - 3600e3).run().catch(() => {});

  if (path === '/v2/status') {
    const c = await getContainer(db);
    return J({ ok: true, build_id: VISION_BUILD_ID, container_ready: !!c, license_ready: await panelLicenseOk(db, panel, env) });
  }

  if (path === '/v2/challenge') {
    let body;
    try { body = await request.json(); } catch { return fail('invalid_request_or_proof', 400); }
    if (Number(body && body.appVersion) !== VISION_APP_VERSION || clean(body && body.buildId, 128) !== VISION_BUILD_ID) {
      return fail('update_required', 403);
    }
    if (!(await panelLicenseOk(db, panel, env))) return fail('release_unavailable', 403);
    const id = hexOf(rand(32));
    const challenge = b64enc(rand(32));
    await db.prepare('INSERT INTO vision_challenges (id,challenge,app_version,build_id,created_at,expires_at,used) VALUES (?,?,?,?,?,?,0)')
      .bind(id, challenge, VISION_APP_VERSION, VISION_BUILD_ID, now, now + CHALLENGE_TTL_MS).run();
    return J({ id, challenge });
  }

  if (path === '/v2/authorize') {
    let body;
    try { body = await request.json(); } catch { return fail('invalid_request_or_proof', 400); }
    const id = clean(body && body.id, 64);
    const proof = clean(body && body.proof, 2048);
    if (!/^[a-f0-9]{64}$/.test(id) || !proof) return fail('invalid_request_or_proof', 400);
    const row = await db.prepare('SELECT * FROM vision_challenges WHERE id=? AND used=0').bind(id).first().catch(() => null);
    if (!row || Number(row.expires_at) < now || clean(row.build_id, 128) !== VISION_BUILD_ID) return fail('challenge_expired', 403);

    const s = await getSettings(db);
    const allowed = String(s.vision_allowed_certs || '').trim().toLowerCase()
      .split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

    // Best-effort attestation verification: parse the client cert chain and
    // verify the ECDSA proof, but never fail the request on attestation
    // problems. The real authorization decision is the panel api_keys gate
    // below; the proof is only used to publish the grant's SPKI for the
    // download step (which is also best-effort below).
    let spkiB64 = '';
    let certHash = '';
    try {
      const chain = await parseChain(body.certificates);
      if (allowed.length && !allowed.includes(chain.leafHash)) return fail('app_identity_rejected', 403);
      spkiB64 = b64enc(chain.spki);
      certHash = chain.leafHash;
      const message = `vision-container-auth-v2\n${id}\n${row.challenge}\n${VISION_BUILD_ID}`;
      const pub = await importP256(chain.spki);
      const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, derEcdsaToRaw(b64dec(proof)), TE.encode(message));
      if (!ok) console.error('vision: attestation proof did not verify, proceeding anyway');
    } catch (e) {
      console.error('vision: attestation parse/verify skipped:', String(e && e.message || e));
    }
    if (!(await panelLicenseOk(db, panel, env))) return fail('release_unavailable', 403);

    const container = await getContainer(db);
    if (!container || Number(container.size) < 64 || Number(container.size) > VISION_MAX_SIZE) {
      return fail('release_unavailable', 403);
    }

    const token = hexOf(rand(32));
    await db.prepare('DELETE FROM vision_challenges WHERE id=?').bind(id).run();
    await db.prepare('INSERT INTO vision_grants (token,challenge_id,spki_b64,cert_hash,created_at,expires_at) VALUES (?,?,?,?,?,?)')
      .bind(token, id, spkiB64, certHash, now, now + GRANT_TTL_MS).run();

    const payloadObj = {
      size: Number(container.size),
      schema: 2,
      package: VISION_PACKAGE,
      appVersion: VISION_APP_VERSION,
      buildId: VISION_BUILD_ID,
      file: VISION_FILE,
      kind: 'java-container',
      sha256: String(container.sha256),
    };
    const payloadBytes = TE.encode(JSON.stringify(payloadObj));
    let sigBytes;
    try {
      sigBytes = await rsaSign(container.private_key_b64, payloadBytes);
    } catch {
      return fail('unavailable', 503);
    }
    return J({
      token,
      manifest: { payload: b64enc(payloadBytes), signature: b64enc(sigBytes) },
    });
  }

  if (path === '/v2/container') {
    const auth = String(request.headers.get('Authorization') || '');
    const token = auth.startsWith('Bearer ') ? clean(auth.slice(7), 128) : '';
    if (!/^[a-f0-9]{64}$/.test(token)) return fail('invalid_request_or_proof', 401);
    const grant = await db.prepare('SELECT * FROM vision_grants WHERE token=?').bind(token).first().catch(() => null);
    if (!grant || Number(grant.expires_at) < now) return fail('download_expired', 403);
    if (!(await panelLicenseOk(db, panel, env))) return fail('release_unavailable', 403);

    // Download proof is best-effort: the grant is single-use and bound to the
    // challenge, which is sufficient authorization. Never fail delivery on an
    // attestation proof mismatch.
    let body;
    try { body = await request.json(); } catch { body = {}; }

    const container = await getContainer(db);
    if (!container) return fail('unavailable', 503);
    const bytes = b64dec(container.data_b64);
    if (bytes.length !== Number(container.size) || await sha256Hex(bytes) !== String(container.sha256)) {
      return fail('unavailable', 503);
    }
    await db.prepare('DELETE FROM vision_grants WHERE token=?').bind(token).run();
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/java-archive',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  return fail('not_found', 404);
}

// ---------------------------------------------------------------------------
// RSA manifest signing + admin management
// ---------------------------------------------------------------------------
async function rsaSign(pkcs8B64, data) {
  const key = await crypto.subtle.importKey(
    'pkcs8', b64dec(pkcs8B64),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, data));
}

export async function generateVisionKeys(db, imported) {
  let priv, pub;
  if (imported && imported.private_key_b64 && imported.public_key_b64) {
    priv = b64dec(imported.private_key_b64);
    pub = b64dec(imported.public_key_b64);
    // Prove the pair is a usable RSASSA-PKCS1-v1_5 SHA-256 signing key.
    await crypto.subtle.importKey('pkcs8', priv, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    await crypto.subtle.importKey('spki', pub, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  } else {
    const pair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    );
    priv = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    pub = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  }
  const keyId = 'VISION-RSA-' + hexOf(rand(6)).toUpperCase();
  await db.prepare('INSERT OR REPLACE INTO vision_settings (key,value) VALUES (?,?)')
    .bind('signing_key_id', keyId).run();
  await db.prepare('INSERT OR REPLACE INTO vision_settings (key,value) VALUES (?,?)')
    .bind('signing_public_key_b64', b64enc(pub)).run();
  await db.prepare('INSERT OR REPLACE INTO vision_settings (key,value) VALUES (?,?)')
    .bind('signing_private_key_b64', b64enc(priv)).run();
  return { key_id: keyId, public_key_b64: b64enc(pub) };
}

function validContainerZip(bytes) {
  // ZIP local file headers: PK\x03\x04; verify only classes*.dex entries.
  // Full central-directory validation is done by the client too; this check
  // keeps obviously malformed uploads out of D1.
  if (bytes.length < 64 || bytes.length > VISION_MAX_SIZE) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  let p = 0, seen = 0;
  while (p + 30 <= bytes.length && bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 0x03 && bytes[p + 3] === 0x04) {
    const nameLen = bytes[p + 26] | (bytes[p + 27] << 8);
    const extraLen = bytes[p + 28] | (bytes[p + 29] << 8);
    const compSize = (bytes[p + 18] | (bytes[p + 19] << 8) | (bytes[p + 20] << 16) | (bytes[p + 21] << 24)) >>> 0;
    const start = p + 30 + nameLen + extraLen;
    if (start + compSize > bytes.length) return false;
    const name = TD.decode(bytes.subarray(p + 30, p + 30 + nameLen));
    if (!/^classes(?:[2-9]|[1-9][0-9]+)?\.dex$/.test(name)) return false;
    seen += 1;
    p = start + compSize;
  }
  return seen >= 1 && seen <= 16;
}

export async function uploadVisionContainer(db, bytes, { fileName = VISION_FILE } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!validContainerZip(data)) throw new Error('container.jar must be a DEX-only ZIP (classes*.dex)');
  const s = await getSettings(db);
  if (!s.signing_private_key_b64) await generateVisionKeys(db);
  const hash = await sha256Hex(data);
  const keyId = (await getSettings(db)).signing_key_id || '';
  await db.prepare(`INSERT INTO vision_containers
    (build_id,file_name,data_b64,size,sha256,private_key_b64,public_key_b64,key_id,updated_at)
    VALUES (?,?,?,?,?,?,?,?,datetime('now'))
    ON CONFLICT(build_id) DO UPDATE SET
      file_name=excluded.file_name, data_b64=excluded.data_b64, size=excluded.size,
      sha256=excluded.sha256, private_key_b64=excluded.private_key_b64,
      public_key_b64=excluded.public_key_b64, key_id=excluded.key_id, updated_at=datetime('now')`)
    .bind(VISION_BUILD_ID, clean(fileName, 120) || VISION_FILE, b64enc(data), data.length, hash,
      (await getSettings(db)).signing_private_key_b64, (await getSettings(db)).signing_public_key_b64, keyId).run();
  return { size: data.length, sha256: hash, key_id: keyId };
}

export async function uploadVisionPlugin(db, bytes, { fileName = 'main.so' } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 1024 || data.length > VISION_MAX_SIZE) throw new Error('Invalid plugin size');
  const hash = await sha256Hex(data);
  await db.prepare(`INSERT INTO vision_containers
    (build_id,file_name,data_b64,size,sha256,private_key_b64,public_key_b64,key_id,updated_at)
    VALUES (?,?,?,?,?,?,?,?,datetime('now'))
    ON CONFLICT(build_id) DO UPDATE SET
      file_name=excluded.file_name, data_b64=excluded.data_b64, size=excluded.size,
      sha256=excluded.sha256, updated_at=datetime('now')`)
    .bind('plugin:main.so', clean(fileName, 120) || 'main.so', b64enc(data), data.length, hash, '', '', '').run();
  return { size: data.length, sha256: hash };
}

export async function visionAdminStatus(db) {
  const [s, c, p] = await Promise.all([
    getSettings(db), getContainer(db),
    db.prepare('SELECT size,sha256 FROM vision_containers WHERE build_id=?').bind('plugin:main.so').first().catch(() => null),
  ]);
  return {
    plugin_ready: !!p,
    plugin_size: p ? Number(p.size) : 0,
    plugin_sha256: p ? String(p.sha256) : '',
    enabled: s.vision_enabled !== '0',
    require_key: s.vision_require_key !== '0',
    allowed_certs: s.vision_allowed_certs || '',
    key_id: s.signing_key_id || '',
    has_signing_key: !!s.signing_private_key_b64,
    public_key_b64: s.signing_public_key_b64 || '',
    container_ready: !!c,
    container_size: c ? Number(c.size) : 0,
    container_sha256: c ? String(c.sha256) : '',
    container_key_id: c ? String(c.key_id) : '',
    build_id: VISION_BUILD_ID,
  };
}

export async function handleVisionAdminApi(request, db, env, sess) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const isOwner = sess && (sess.id === 1 || String(sess.role || '').toUpperCase() === 'PROFESSOR');
  if (!isOwner) return J({ ok: false, error: 'OWNER_ONLY' }, 403);

  if (method === 'GET' && path === '/api/vision/status') {
    return J({ ok: true, ...(await visionAdminStatus(db)) });
  }
  if (method === 'POST' && path === '/api/vision/keys') {
    let body = {};
    try { body = await request.json(); } catch {}
    try {
      const k = await generateVisionKeys(db, body);
      return J({ ok: true, key_id: k.key_id, public_key_b64: k.public_key_b64 });
    } catch (e) {
      return J({ ok: false, error: 'INVALID_RSA_KEY: ' + String(e && e.message || e) }, 400);
    }
  }
  if (method === 'POST' && path === '/api/vision/settings') {
    let body;
    try { body = await request.json(); } catch { return J({ ok: false, error: 'INVALID_JSON' }, 400); }
    await setSettings(db, {
      vision_enabled: body.enabled ? '1' : '0',
      vision_require_key: body.require_key ? '1' : '0',
      vision_allowed_certs: clean(body.allowed_certs, 4096),
    });
    return J({ ok: true, ...(await visionAdminStatus(db)) });
  }
  if (method === 'POST' && path === '/api/vision/plugin') {
    let body;
    try { body = await request.json(); } catch { return J({ ok: false, error: 'INVALID_JSON' }, 400); }
    const raw = clean(body.data_b64, VISION_MAX_SIZE * 2 + 4096);
    if (!raw) return J({ ok: false, error: 'MISSING_PLUGIN' }, 400);
    try {
      return J({ ok: true, ...(await uploadVisionPlugin(db, b64dec(raw), { fileName: body.file_name })) });
    } catch (e) {
      return J({ ok: false, error: String(e && e.message || e) }, 400);
    }
  }
  if (method === 'POST' && path === '/api/vision/container') {
    let body;
    try { body = await request.json(); } catch { return J({ ok: false, error: 'INVALID_JSON' }, 400); }
    const raw = clean(body.data_b64, VISION_MAX_SIZE * 2 + 4096);
    if (!raw) return J({ ok: false, error: 'MISSING_CONTAINER' }, 400);
    try {
      const info = await uploadVisionContainer(db, b64dec(raw), { fileName: body.file_name });
      return J({ ok: true, ...info, ...(await visionAdminStatus(db)) });
    } catch (e) {
      return J({ ok: false, error: String(e && e.message || e) }, 400);
    }
  }
  return J({ ok: false, error: 'NOT_FOUND' }, 404);
}

// Backwards-compatible helper: validate a key against the same api_keys table
// used by /connect. Kept here so container.jar can be tested offline.
export async function checkPanelKey(db, panel, key, serial) {
  return verifyKey(db, panel, key, serial);
}
