// Vision /v2/* container-delivery contract test (no external deps).
// Run: node test/vision.mjs

import { DatabaseSync } from 'node:sqlite';
import { createPublicKey, createSign, createVerify, generateKeyPairSync } from 'node:crypto';
import app from '../src/index.js';

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  const wrap = (stmt, args) => ({
    async first() { try { return stmt.get(...args) ?? null; } catch { return null; } },
    async all() { try { return { results: stmt.all(...args) }; } catch { return { results: [] }; } },
    async run() { const info = stmt.run(...args); return { meta: { last_row_id: Number(info.lastInsertRowid), changes: info.changes } }; },
  });
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const bound = (...args) => wrap(stmt, args);
      return { bind: bound, first: () => bound().first(), all: () => bound().all(), run: () => bound().run() };
    },
    async exec(sql) { sqlite.exec(sql); },
  };
}

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  ok - ' + name); }
  else { failed++; console.error('  FAIL - ' + name + (extra ? ' :: ' + extra : '')); }
}

const env = { DB: makeDb(), PANEL_CODE: 'YUVI_001', PANEL_NAME: 'TEST PANEL' };
const call = (method, path, { body, headers, json } = {}) => {
  const h = { ...(headers || {}) };
  let b = body;
  if (json !== undefined) { h['Content-Type'] = 'application/json'; b = JSON.stringify(json); }
  return app.fetch(new Request('https://panel.test' + path, { method, headers: h, body: b }), env, {});
};

// Tiny DER builder for synthetic X.509 certificates carrying an EC SPKI.
const tlv = (tag, val) => {
  const len = val.length;
  const l = len < 128 ? Buffer.from([len]) : Buffer.from([0x81, len]);
  return Buffer.concat([Buffer.from([tag]), l, val]);
};
const certWithSpki = (spki) => {
  const serial = tlv(0x02, Buffer.from([1]));
  const sigAlg = tlv(0x30, Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const issuer = tlv(0x30, Buffer.alloc(0));
  const validity = tlv(0x30, Buffer.alloc(0));
  const subject = tlv(0x30, Buffer.alloc(0));
  const tbs = tlv(0x30, Buffer.concat([serial, sigAlg, issuer, validity, subject, spki]));
  return tlv(0x30, Buffer.concat([tbs, sigAlg, tlv(0x03, Buffer.from([0]))]));
};

// Minimal stored ZIP containing a single classes.dex entry.
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function makeDexZip() {
  const name = Buffer.from('classes.dex');
  const content = Buffer.concat([Buffer.from('dex\n035\0'), Buffer.alloc(104)]);
  const crc = crc32(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(content.length, 18); local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const cdOffset = local.length + name.length + content.length;
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
  cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(content.length, 20); cd.writeUInt32LE(content.length, 24);
  cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, name, content, cd, name, eocd]);
}

console.log('vision /v2/*');
{
  const fd = new FormData();
  fd.set('username', 'boss'); fd.set('password', 'secret123');
  const r2 = await call('POST', '/setup', { body: fd });
  ok(r2.status === 302, 'setup creates owner');
  const cookie = (r2.headers.get('Set-Cookie') || '').match(/sdk_session=([^;]+)/);
  const auth = { Cookie: 'sdk_session=' + (cookie ? cookie[1] : '') };

  const ch0 = await call('POST', '/v2/challenge', { json: { appVersion: 1, buildId: '00d643e853fcbde65869a7c7072189a68708262f233ac30e8bd207706ae78e6c' } });
  ok(ch0.status === 403, 'challenge denied with no active api_keys', String(ch0.status));

  await env.DB.prepare('INSERT INTO api_keys (key_value,panel_code,is_active,is_blocked) VALUES (?,?,1,0)').bind('30D-TESTKEY001', 'YUVI_001').run();

  const ks = await call('POST', '/api/vision/keys', { headers: auth, json: {} });
  const kb = await ks.json();
  ok(ks.status === 200 && kb.ok && kb.public_key_b64, 'owner generated RSA manifest key');

  // A DEX-only ZIP is enough for protocol verification.
  const zip = makeDexZip();
  const up = await call('POST', '/api/vision/container', { headers: auth, json: { data_b64: zip.toString('base64') } });
  const ub = await up.json();
  ok(up.status === 200 && ub.ok && ub.sha256, 'owner uploaded container.jar', JSON.stringify(ub).slice(0, 160));

  const plug = Buffer.concat([Buffer.from('main-so-binary-payload-test'), Buffer.alloc(2048)]);
  const upPlug = await call('POST', '/api/vision/plugin', { headers: auth, json: { data_b64: plug.toString('base64') } });
  ok(upPlug.status === 200 && (await upPlug.json()).ok, 'owner uploaded libplugin.so');
  const getPlug = await call('GET', '/v2/plugin');
  ok(getPlug.status === 200 && Buffer.from(await getPlug.arrayBuffer()).equals(plug), 'GET /v2/plugin returns exact plugin bytes');

  const ch = await call('POST', '/v2/challenge', { json: { appVersion: 1, buildId: '00d643e853fcbde65869a7c7072189a68708262f233ac30e8bd207706ae78e6c' } });
  const cb = await ch.json();
  ok(ch.status === 200 && /^[a-f0-9]{64}$/.test(cb.id) && Buffer.from(cb.challenge, 'base64').length === 32, 'challenge returns id + 32-byte challenge');

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const chain = [certWithSpki(spki).toString('base64'), certWithSpki(spki).toString('base64')];
  const sign = (msg) => createSign('SHA256').update(msg).sign(privateKey).toString('base64');
  const buildId = '00d643e853fcbde65869a7c7072189a68708262f233ac30e8bd207706ae78e6c';

  const authProof = sign(`vision-container-auth-v2\n${cb.id}\n${cb.challenge}\n${buildId}`);
  const au = await call('POST', '/v2/authorize', { json: { id: cb.id, certificates: chain, proof: authProof } });
  const ab = await au.json();
  ok(au.status === 200 && /^[a-f0-9]{64}$/.test(ab.token) && ab.manifest && ab.manifest.payload, 'authorize returns token + signed manifest', JSON.stringify(ab).slice(0, 200));

  // Verify RSA manifest signature with the public key exported by the admin API.
  const pubRsa = createPublicKey({ key: Buffer.from(kb.public_key_b64, 'base64'), format: 'der', type: 'spki' });
  const payloadBytes = Buffer.from(ab.manifest.payload, 'base64');
  const sigOk = createVerify('SHA256').update(payloadBytes).verify(pubRsa, Buffer.from(ab.manifest.signature, 'base64'));
  ok(sigOk, 'manifest signature verifies with panel RSA public key');
  const manifest = JSON.parse(payloadBytes.toString('utf8'));
  ok(manifest.sha256 === ub.sha256 && manifest.size === ub.size && manifest.buildId === buildId, 'manifest matches uploaded container');

  const dlProof = sign(`vision-container-download-v2\n${ab.token}\n${buildId}`);
  const dl = await call('POST', '/v2/container', {
    headers: { Authorization: 'Bearer ' + ab.token },
    json: { proof: dlProof },
  });
  const dlBytes = Buffer.from(await dl.arrayBuffer());
  ok(dl.status === 200 && dlBytes.equals(zip), 'container returns exact uploaded bytes');

  const replay = await call('POST', '/v2/container', {
    headers: { Authorization: 'Bearer ' + ab.token },
    json: { proof: dlProof },
  });
  ok(replay.status === 403, 'token is single-use');
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
