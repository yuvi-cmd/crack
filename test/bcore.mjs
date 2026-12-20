// Bcore/1 protocol verification — X25519 request box, Ed25519-signed
// double-layer response, strict canonical JSON, package/app binding, limits,
// suspension and the separate Bcore admin console.
//
// Run with: node test/bcore.mjs

import assert from 'node:assert/strict';
import vm from 'node:vm';
import nacl from 'tweetnacl';
import { MemoryD1 } from './d1.mjs';
import app from '../src/index.js';
import {
  BCORE_PROTOCOL,
  b64decodeStrict,
  b64encode,
  canonicalBcore,
  parseBcoreCanonical,
  signedHeader,
  verifyResponse,
} from '../src/bcore/crypto.js';
import {
  ensureBcoreDefaults,
  setBcoreSettings,
  toggleBcoreKey,
} from '../src/bcore/store.js';
import { SCHEMA as BCORE_SCHEMA, migrateBcoreSchema } from '../src/bcore/schema.js';
import { handleBcoreAdmin } from '../src/bcore/admin.js';

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('  ok  ' + name);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error('FAIL  ' + name);
    console.error(err && err.stack ? err.stack : err);
  }
}

const PANEL = 'YUVI_001';
const PKG = 'com.arc.cheat';
const APP = 'ArcX';
const SIG = '77f05d53ce8bf1855caef38ce87f13a8bb2b1b2cdd2d48da9d3ba897eac4549e';

function makeEnv() {
  return {
    DB: new MemoryD1(),
    PANEL_CODE: PANEL,
    PANEL_NAME: 'Test Panel',
    IP_HASH_SALT: 'bcore-test',
  };
}

function request(path, { method = 'GET', body = '', origin = 'https://panel.test', cookie = '' } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  return new Request('https://panel.test' + path, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
  });
}

async function call(env, path, opts) {
  return app.fetch(request(path, opts), env, {});
}

function b64(bytes) {
  return b64encode(bytes);
}

function buildRequest(serverPublicKey, payload) {
  const client = nacl.box.keyPair();
  const nonce = crypto.getRandomValues(new Uint8Array(24));
  const plaintext = canonicalBcore(payload);
  const cipher = nacl.box(
    new TextEncoder().encode(plaintext),
    nonce,
    b64decodeStrict(serverPublicKey),
    client.secretKey,
  );
  const body = canonicalBcore({
    c: b64(cipher),
    e: b64(client.publicKey),
    n: b64(nonce),
    v: BCORE_PROTOCOL,
  });
  return { body, client, plaintext };
}

function openResponse(text, client, signingPublicKey) {
  const envelope = parseBcoreCanonical(text);
  assert.deepEqual(Object.keys(envelope).sort(), ['c', 'e', 'n', 's', 'v']);
  assert.equal(envelope.v, BCORE_PROTOCOL);

  const cipher = b64decodeStrict(envelope.c);
  const ephemeral = b64decodeStrict(envelope.e);
  const nonce = b64decodeStrict(envelope.n);
  const signature = b64decodeStrict(envelope.s);
  assert.equal(ephemeral.length, 32);
  assert.equal(nonce.length, 24);
  assert.equal(signature.length, 64);

  const header = signedHeader({ cipher, ephemeral, nonce });
  assert.equal(
    verifyResponse(header, signature, b64decodeStrict(signingPublicKey)),
    true,
    'response Ed25519 signature must verify',
  );

  const outerRaw = nacl.box.open(cipher, nonce, ephemeral, client.secretKey);
  assert.ok(outerRaw, 'outer box must open');
  const outerText = new TextDecoder().decode(outerRaw);
  const outer = parseBcoreCanonical(outerText);
  assert.deepEqual(Object.keys(outer).sort(), ['ic', 'in', 'sk', 'st']);

  const innerRaw = nacl.secretbox.open(
    b64decodeStrict(outer.ic),
    b64decodeStrict(outer.in),
    b64decodeStrict(outer.sk),
  );
  assert.ok(innerRaw, 'inner secretbox must open');
  const innerText = new TextDecoder().decode(innerRaw);
  const inner = parseBcoreCanonical(innerText);
  return { envelope, outer, inner };
}

async function status(env) {
  const res = await call(env, '/bcore/v1/status');
  assert.equal(res.status, 200);
  const data = await res.json();
  return data;
}

async function activate(env, payloadOverride = {}) {
  const keys = await status(env);
  const payload = {
    app: APP,
    key: 'HASAN',
    pkg: PKG,
    sig: SIG,
    ...payloadOverride,
    v: BCORE_PROTOCOL,
  };
  const built = buildRequest(keys.key, payload);
  const res = await call(env, '/bcore/v1/activate', { method: 'POST', body: built.body });
  assert.equal(res.status, 200);
  const text = await res.text();
  return { ...openResponse(text, built.client, keys.sign_key), text, keys };
}

async function main() {
  const env = makeEnv();

  await test('health endpoint still serves the panel', async () => {
    const res = await call(env, '/healthz');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.mode, 'sdk-panel+mak');
  });

  await test('bcore status returns X25519 and Ed25519 public keys', async () => {
    const data = await status(env);
    assert.equal(data.protocol, BCORE_PROTOCOL);
    assert.ok(data.enabled === true);
    assert.ok(typeof data.key === 'string' && b64decodeStrict(data.key).length === 32);
    assert.ok(typeof data.sign_key === 'string' && b64decodeStrict(data.sign_key).length === 32);
    assert.ok(typeof data.key_id === 'string' && data.key_id.startsWith('BCORE-'));
  });

  await test('legacy bcore tables are retired before the new schema', async () => {
    const fresh = makeEnv();
    await fresh.DB.exec(
      "CREATE TABLE bcore_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, panel_code TEXT NOT NULL DEFAULT 'YUVI_001', "
      + "sdk_key TEXT NOT NULL, duration_days INTEGER NOT NULL DEFAULT 30, pkg_limit INTEGER NOT NULL DEFAULT 1, "
      + "app_limit INTEGER NOT NULL DEFAULT 1, feature1 INTEGER NOT NULL DEFAULT 0, feature2 INTEGER NOT NULL DEFAULT 0, "
      + "is_blocked INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL DEFAULT 1, "
      + "created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))",
    );
    await fresh.DB.exec("INSERT INTO bcore_keys (sdk_key) VALUES ('OLDKEY')");
    await migrateBcoreSchema(fresh.DB);
    await fresh.DB.exec(BCORE_SCHEMA);
    await ensureBcoreDefaults(fresh.DB);
    const seeded = await fresh.DB.prepare("SELECT activation_key FROM bcore_keys WHERE activation_key='HASAN'").first();
    assert.ok(seeded, 'legacy table must be replaced by the new bcore_keys schema');
    const legacy = await fresh.DB.prepare("SELECT sdk_key FROM bcore_keys_legacy_v1").first();
    assert.equal(legacy.sdk_key, 'OLDKEY', 'old rows must be preserved under the legacy name');
  });

  await test('bootstrap HASAN is restored when the key table is empty', async () => {
    const fresh = makeEnv();
    await fresh.DB.exec(BCORE_SCHEMA);
    await ensureBcoreDefaults(fresh.DB);
    const first = await fresh.DB.prepare("SELECT id FROM bcore_keys WHERE activation_key='HASAN'").first();
    assert.ok(first, 'HASAN must be seeded on an empty panel');
    await fresh.DB.prepare('DELETE FROM bcore_keys').run();
    await ensureBcoreDefaults(fresh.DB);
    const again = await fresh.DB.prepare("SELECT id FROM bcore_keys WHERE activation_key='HASAN'").first();
    assert.ok(again, 'HASAN must be re-seeded even when the old flag is present');
  });

  await test('activation binds the host package and returns strict inner JSON', async () => {
    const { inner, outer, keys } = await activate(env);
    assert.equal(outer.st, true);
    assert.equal(inner.st, true);
    assert.equal(inner.code, 'OK');
    assert.equal(inner.pkg, PKG);
    assert.equal(inner.sig, SIG);
    assert.equal(inner.key, 'HASAN');
    assert.equal(inner.v, BCORE_PROTOCOL);
    // Status key stays stable after the first activation.
    const again = await status(env);
    assert.equal(again.key_id, keys.key_id);
  });

  await test('same package + app reuses the binding and increments activation count', async () => {
    const { inner } = await activate(env);
    assert.equal(inner.st, true);
    assert.equal(inner.code, 'OK');
    const { DB } = env;
    const key = await DB.prepare("SELECT activation_count FROM bcore_keys WHERE activation_key='HASAN'").first();
    assert.ok(Number(key.activation_count) >= 2);
  });

  await test('different app name is rejected by the app-name limit', async () => {
    const { outer, inner } = await activate(env, { app: 'Other App' });
    assert.equal(outer.st, false);
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'APP_LIMIT');
  });

  await test('changed APK signature for a bound app is rejected', async () => {
    const { inner } = await activate(env, { sig: 'a'.repeat(64) });
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'SIGNATURE_MISMATCH');
  });

  await test('new package is rejected by the package limit', async () => {
    const { inner } = await activate(env, { pkg: 'com.example.other' });
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'PACKAGE_LIMIT');
  });

  await test('suspended key is denied', async () => {
    const { DB } = env;
    const row = await DB.prepare("SELECT id FROM bcore_keys WHERE activation_key='HASAN'").first();
    await toggleBcoreKey(DB, row.id);
    const { inner } = await activate(env);
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'KEY_SUSPENDED');
    await toggleBcoreKey(DB, row.id);
  });

  await test('expired key is denied', async () => {
    const { DB } = env;
    const row = await DB.prepare("SELECT id,expires_at FROM bcore_keys WHERE activation_key='HASAN'").first();
    await DB.prepare('UPDATE bcore_keys SET expires_at=? WHERE id=?')
      .bind(Math.floor(Date.now() / 1000) - 60, row.id).run();
    const { outer, inner } = await activate(env);
    assert.equal(outer.st, false);
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'KEY_EXPIRED');
    await DB.prepare('UPDATE bcore_keys SET expires_at=? WHERE id=?')
      .bind(row.expires_at, row.id).run();
  });

  await test('server OFF denies activation without breaking status', async () => {
    const { DB } = env;
    await setBcoreSettings(DB, { server_enabled: '0' });
    const { inner } = await activate(env);
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'SERVER_OFF');
    const keys = await status(env);
    assert.equal(keys.enabled, false);
    await setBcoreSettings(DB, { server_enabled: '1' });
  });

  await test('strict canonical JSON rejects one extra space', async () => {
    const { text } = await activate(env);
    const spaced = text.replace('{', '{ ');
    assert.throws(() => parseBcoreCanonical(spaced), /NON_CANONICAL_JSON/);
    const spacedInner = text.replace('"c":', '"c" :');
    assert.throws(() => parseBcoreCanonical(spacedInner), /NON_CANONICAL_JSON/);
  });

  await test('a non-canonical request envelope is denied at the protocol layer', async () => {
    const keys = await status(env);
    const built = buildRequest(keys.key, {
      app: APP, key: 'HASAN', pkg: PKG, sig: SIG, v: BCORE_PROTOCOL,
    });
    const res = await call(env, '/bcore/v1/activate', {
      method: 'POST',
      body: built.body.replace('{', '{ '),
    });
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.code, 'BAD_ENVELOPE');
    assert.equal(data.st, false);
  });

  await test('wrong server public key cannot open the request and is denied', async () => {
    const bogus = nacl.box.keyPair();
    const built = buildRequest(b64(bogus.publicKey), {
      app: APP, key: 'HASAN', pkg: PKG, sig: SIG, v: BCORE_PROTOCOL,
    });
    const res = await call(env, '/bcore/v1/activate', { method: 'POST', body: built.body });
    assert.equal(res.status, 200);
    const keys = await status(env);
    const { inner } = openResponse(await res.text(), built.client, keys.sign_key);
    assert.equal(inner.st, false);
    assert.equal(inner.code, 'BAD_ENVELOPE');
  });

  await test('bcore admin dashboard renders with its own sidebar and back link', async () => {
    const { DB } = env;
    await ensureBcoreDefaults(DB);
    const res = await handleBcoreAdmin(new Request('https://panel.test/bcore', {
      headers: { Origin: 'https://panel.test' },
    }), env, DB, {
      path: '/bcore',
      session: { id: 1, username: 'owner', role: 'PROFESSOR', csrf: 'a'.repeat(64) },
      panelName: 'Test Panel',
      panelCode: PANEL,
    });
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.ok(page.includes('Bcore Dashboard'));
    assert.ok(page.includes('Back to Main Panel'));
    assert.ok(page.includes('/bcore/generate'));
    assert.ok(page.includes('/bcore/v1/activate'));
  });

  await test('every Bcore console page renders its own sidebar and back link', async () => {
    const { DB } = env;
    const row = await DB.prepare("SELECT id FROM bcore_keys WHERE activation_key='HASAN'").first();
    const pages = ['/bcore', '/bcore/keys', '/bcore/logs', '/bcore/server', '/bcore/keys/' + row.id];
    for (const path of pages) {
      const res = await handleBcoreAdmin(new Request('https://panel.test' + path, {
        headers: { Origin: 'https://panel.test' },
      }), env, DB, {
        path,
        session: { id: 1, username: 'owner', role: 'PROFESSOR', csrf: 'a'.repeat(64) },
        panelName: 'Test Panel',
        panelCode: PANEL,
      });
      assert.equal(res.status, 200, path + ' must render');
      const page = await res.text();
      assert.ok(page.includes('Back to Main Panel'), path + ' back link');
      assert.ok(page.includes('/bcore/generate'), path + ' Bcore sidebar');
      const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];
      for (const [, code] of scripts) {
        assert.doesNotThrow(() => new vm.Script(code), path + ' inline script must parse');
      }
    }
  });

  await test('bcore admin can create a key with package/app limits', async () => {
    const { DB } = env;
    const form = new URLSearchParams();
    form.set('_csrf', 'a'.repeat(64));
    form.set('label', 'Test Bcore key');
    form.set('custom_key', 'BCORE-TEST-KEY-1');
    form.set('duration', '7');
    form.set('max_packages', '2');
    form.set('max_app_names', '3');
    form.set('notes', 'created by test');
    const res = await handleBcoreAdmin(new Request('https://panel.test/bcore/generate', {
      method: 'POST',
      headers: {
        Origin: 'https://panel.test',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    }), env, DB, {
      path: '/bcore/generate',
      session: { id: 1, username: 'owner', role: 'PROFESSOR', csrf: 'a'.repeat(64) },
      panelName: 'Test Panel',
      panelCode: PANEL,
    });
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.ok(page.includes('BCORE-TEST-KEY-1'));
    const row = await DB.prepare("SELECT * FROM bcore_keys WHERE activation_key='BCORE-TEST-KEY-1'").first();
    assert.equal(Number(row.max_packages), 2);
    assert.equal(Number(row.max_app_names), 3);
  });

  await test('MAK/2 status remains reachable after the Bcore mount', async () => {
    const res = await call(env, '/mak/v2/status');
    assert.ok(res.status === 200 || res.status === 400 || res.status === 426);
    const data = await res.json();
    assert.ok(data.protocol === 'MAK/2' || data.code);
  });

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} Bcore tests passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
