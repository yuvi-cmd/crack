// Bcore/1 public activation protocol.
//
// Request  : {"c":box_cipher,"e":client_eph_pub,"n":nonce,"v":1}
// Response : {"c":box_cipher,"e":server_eph_pub,"n":nonce,"s":ed25519_sig,"v":1}
//
// The response ciphertext opens to canonical JSON:
//   {"ic":inner_secretbox_cipher,"in":inner_nonce,"sk":random_secret,"st":bool}
// `sk` decrypts the inner payload:
//   {"code":"OK","exp":...,"key":"...","pkg":"...","sig":"...","st":true,"v":1}
//
// Every layer is strict canonical JSON: one extra space, an unsorted key, a
// duplicate key, a shortened escape or a non-integer number is rejected.

import nacl from 'tweetnacl';
import { clientIp, readBody, SECURITY_HEADERS } from '../mak/http.js';
import {
  BCORE_PROTOCOL,
  b64decodeStrict,
  b64encode,
  canonicalBcore,
  nowS,
  parseBcoreCanonical,
  randomBytes,
  sha256Hex,
  utf8,
} from './crypto.js';
import {
  getActiveBcoreServerKey,
  getBcoreSettings,
  keyHint,
  recordBcoreLog,
  validPackage,
} from './store.js';

function jsonResponse(text, status = 200) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      'Access-Control-Allow-Origin': '*',
    },
  });
}

function plainError(status, code) {
  return jsonResponse(canonicalBcore({ code: String(code), st: false, v: BCORE_PROTOCOL }), status);
}

function exactKeys(object, expected) {
  const keys = Object.keys(object).sort();
  const want = [...expected].sort();
  return keys.length === want.length && keys.every((key, i) => key === want[i]);
}

// Request envelope: {"c":box_cipher,"e":client_eph_pub,"n":nonce,"v":1}
// (no `s`: only responses are signed).
function decodeEnvelope(raw) {
  const envelope = parseBcoreCanonical(raw);
  if (!exactKeys(envelope, ['c', 'e', 'n', 'v'])) throw new Error('ENVELOPE_KEYS');
  if (envelope.v !== BCORE_PROTOCOL) throw new Error('PROTOCOL_MISMATCH');
  const cipher = b64decodeStrict(envelope.c);
  const ephemeral = b64decodeStrict(envelope.e);
  const nonce = b64decodeStrict(envelope.n);
  if (ephemeral.length !== 32) throw new Error('BAD_EPHEMERAL_KEY');
  if (nonce.length !== 24) throw new Error('BAD_NONCE');
  if (cipher.length < 16) throw new Error('BAD_CIPHER');
  return { cipher, ephemeral, nonce };
}

function parseRequest(raw) {
  const request = parseBcoreCanonical(raw);
  if (!exactKeys(request, ['app', 'key', 'pkg', 'sig', 'v'])) throw new Error('REQUEST_KEYS');
  if (request.v !== BCORE_PROTOCOL) throw new Error('PROTOCOL_MISMATCH');
  if (typeof request.app !== 'string' || request.app.length < 1 || request.app.length > 120) throw new Error('BAD_APP');
  if (typeof request.key !== 'string' || request.key.length < 1 || request.key.length > 200) throw new Error('BAD_KEY');
  if (typeof request.pkg !== 'string' || !validPackage(request.pkg)) throw new Error('BAD_PACKAGE');
  if (typeof request.sig !== 'string' || !/^[0-9a-f]{64}$/.test(request.sig)) throw new Error('BAD_SIGNATURE');
  return request;
}

function innerPayload({ code, exp = 0, key, pkg, sig, st }) {
  return {
    code: String(code),
    exp: st ? Math.max(0, Number(exp) || 0) : 0,
    key: String(key),
    pkg: String(pkg),
    sig: String(sig),
    st: !!st,
    v: BCORE_PROTOCOL,
  };
}

function sealResponse({ clientPublicKey, serverKey, st, inner }) {
  const sk = randomBytes(32);
  const innerNonce = randomBytes(24);
  const innerPlain = canonicalBcore(inner);
  const innerCipher = nacl.secretbox(utf8(innerPlain), innerNonce, sk);

  const outer = {
    ic: b64encode(innerCipher),
    in: b64encode(innerNonce),
    sk: b64encode(sk),
    st: !!st,
  };
  const outerPlain = canonicalBcore(outer);
  const ephemeral = nacl.box.keyPair();
  const outerNonce = randomBytes(24);
  const outerCipher = nacl.box(utf8(outerPlain), outerNonce, clientPublicKey, ephemeral.secretKey);

  const header = canonicalBcore({
    c: b64encode(outerCipher),
    e: b64encode(ephemeral.publicKey),
    n: b64encode(outerNonce),
    v: BCORE_PROTOCOL,
  });
  const signature = nacl.sign.detached(utf8(header), b64decodeStrict(serverKey.sign_secret_key));

  return canonicalBcore({
    c: b64encode(outerCipher),
    e: b64encode(ephemeral.publicKey),
    n: b64encode(outerNonce),
    s: b64encode(signature),
    v: BCORE_PROTOCOL,
  });
}

async function logActivation(db, env, request, keyRow, result, code, message) {
  const ipHash = await sha256Hex((env.IP_HASH_SALT || 'bcore') + '|' + clientIp(request.rawRequest));
  await recordBcoreLog(db, {
    key_id: keyRow ? keyRow.id : null,
    key_hint: keyHint(request.key),
    package_name: request.pkg,
    app_name: request.app,
    cert_sha256: request.sig,
    result,
    code,
    message,
    ip_hash: ipHash,
  });
}

async function activationDenied(db, env, rawRequest, request, keyRow, serverKey, clientPublicKey, code, message) {
  const inner = innerPayload({
    code, key: request.key, pkg: request.pkg, sig: request.sig, st: false,
  });
  await logActivation(db, env, { ...request, rawRequest }, keyRow, 'DENY', code, message).catch(() => {});
  return jsonResponse(sealResponse({ clientPublicKey, serverKey, st: false, inner }), 200);
}

async function handleActivate(request, env, db) {
  if (request.method !== 'POST') return plainError(405, 'METHOD_NOT_ALLOWED');
  let raw;
  try {
    raw = await readBody(request);
  } catch {
    return plainError(413, 'BODY_TOO_LARGE');
  }

  let envelope;
  try {
    envelope = decodeEnvelope(raw);
  } catch {
    return plainError(400, 'BAD_ENVELOPE');
  }

  const settings = await getBcoreSettings(db);
  const serverKey = await getActiveBcoreServerKey(db);
  const clientPublicKey = envelope.ephemeral;

  const denyBeforeParse = async (code, message) => {
    const inner = innerPayload({
      code, key: '', pkg: '', sig: '', st: false,
    });
    await recordBcoreLog(db, {
      key_id: null,
      key_hint: '',
      package_name: '',
      app_name: '',
      cert_sha256: '',
      result: 'DENY',
      code,
      message,
      ip_hash: await sha256Hex((env.IP_HASH_SALT || 'bcore') + '|' + clientIp(request)),
    }).catch(() => {});
    return jsonResponse(sealResponse({ clientPublicKey, serverKey, st: false, inner }), 200);
  };

  if (settings.server_enabled !== '1') {
    return denyBeforeParse('SERVER_OFF', 'Bcore activation server is disabled');
  }

  let plaintext;
  try {
    const opened = nacl.box.open(
      envelope.cipher,
      envelope.nonce,
      clientPublicKey,
      b64decodeStrict(serverKey.secret_key),
    );
    if (!opened) throw new Error('BOX_OPEN_FAILED');
    plaintext = new TextDecoder().decode(opened);
  } catch {
    return denyBeforeParse('BAD_ENVELOPE', 'Request envelope could not be opened');
  }

  let parsed;
  try {
    parsed = parseRequest(plaintext);
  } catch {
    return denyBeforeParse('BAD_REQUEST', 'Request payload is not canonical or is incomplete');
  }
  const requestData = { ...parsed, rawRequest: request };

  const keyRow = await db.prepare('SELECT * FROM bcore_keys WHERE activation_key=?')
    .bind(parsed.key).first().catch(() => null);
  if (!keyRow) {
    return activationDenied(db, env, request, requestData, null, serverKey, clientPublicKey, 'KEY_INVALID', 'Activation key not found');
  }
  if (String(keyRow.status).toUpperCase() !== 'ACTIVE') {
    return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'KEY_SUSPENDED', 'Activation key is suspended');
  }
  if (keyRow.expires_at && Number(keyRow.expires_at) <= nowS()) {
    return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'KEY_EXPIRED', 'Activation key has expired');
  }

  const existing = await db.prepare(
    'SELECT * FROM bcore_bindings WHERE key_id=? AND package_name=? AND app_name=?',
  ).bind(keyRow.id, parsed.pkg, parsed.app).first().catch(() => null);

  if (existing) {
    if (Number(keyRow.signature_bind) !== 0 && existing.cert_sha256 && existing.cert_sha256 !== parsed.sig) {
      return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'SIGNATURE_MISMATCH', 'APK signature changed for a bound app');
    }
    await db.prepare('UPDATE bcore_bindings SET last_seen=?,cert_sha256=? WHERE id=?')
      .bind(nowS(), parsed.sig, existing.id).run().catch(() => {});
  } else {
    const packageCount = await db.prepare(
      'SELECT COUNT(DISTINCT package_name) c FROM bcore_bindings WHERE key_id=?',
    ).bind(keyRow.id).first().catch(() => ({ c: 0 }));
    const appCount = await db.prepare(
      'SELECT COUNT(DISTINCT app_name) c FROM bcore_bindings WHERE key_id=?',
    ).bind(keyRow.id).first().catch(() => ({ c: 0 }));
    const packageExists = await db.prepare(
      'SELECT 1 x FROM bcore_bindings WHERE key_id=? AND package_name=? LIMIT 1',
    ).bind(keyRow.id, parsed.pkg).first().catch(() => null);

    if (!packageExists && Number(packageCount?.c || 0) >= Number(keyRow.max_packages || 1)) {
      return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'PACKAGE_LIMIT', 'Package limit reached');
    }
    if (Number(appCount?.c || 0) >= Number(keyRow.max_app_names || 1)) {
      return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'APP_LIMIT', 'App name limit reached');
    }

    try {
      await db.prepare(
        'INSERT INTO bcore_bindings (key_id,package_name,app_name,cert_sha256,first_seen,last_seen) VALUES (?,?,?,?,?,?)',
      ).bind(keyRow.id, parsed.pkg, parsed.app, parsed.sig, nowS(), nowS()).run();
    } catch {
      const raced = await db.prepare(
        'SELECT * FROM bcore_bindings WHERE key_id=? AND package_name=? AND app_name=?',
      ).bind(keyRow.id, parsed.pkg, parsed.app).first().catch(() => null);
      if (!raced) {
        return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'BIND_FAILED', 'Could not bind package/app');
      }
      if (Number(keyRow.signature_bind) !== 0 && raced.cert_sha256 && raced.cert_sha256 !== parsed.sig) {
        return activationDenied(db, env, request, requestData, keyRow, serverKey, clientPublicKey, 'SIGNATURE_MISMATCH', 'APK signature changed for a bound app');
      }
    }
  }

  await db.prepare(
    'UPDATE bcore_keys SET activation_count=activation_count+1,last_used_at=?,updated_at=? WHERE id=?',
  ).bind(nowS(), nowS(), keyRow.id).run().catch(() => {});

  const inner = innerPayload({
    code: 'OK',
    exp: keyRow.expires_at || 0,
    key: parsed.key,
    pkg: parsed.pkg,
    sig: parsed.sig,
    st: true,
  });
  await logActivation(db, env, requestData, keyRow, 'ALLOW', 'OK', 'Activation accepted').catch(() => {});
  return jsonResponse(sealResponse({ clientPublicKey, serverKey, st: true, inner }), 200);
}

async function handleStatus(request, env, db) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plainError(405, 'METHOD_NOT_ALLOWED');
  const [settings, serverKey] = await Promise.all([
    getBcoreSettings(db),
    getActiveBcoreServerKey(db),
  ]);
  const payload = {
    enabled: settings.server_enabled === '1',
    key: serverKey.public_key,
    key_id: serverKey.key_id,
    protocol: BCORE_PROTOCOL,
    server_time: nowS(),
    sign_key: serverKey.sign_public_key,
  };
  return jsonResponse(canonicalBcore(payload), 200);
}

export async function handleBcoreV1(request, env, db) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (path === '/bcore/v1/status') return handleStatus(request, env, db);
  if (path === '/bcore/v1/activate') return handleActivate(request, env, db);
  if (path === '/bcore/v1') {
    return jsonResponse(canonicalBcore({
      protocol: BCORE_PROTOCOL,
      service: 'BCORE',
      status: true,
    }), 200);
  }
  return plainError(404, 'NOT_FOUND');
}
