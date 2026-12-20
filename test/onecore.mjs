// OneCore gateway tests: POST /s/cKQIENcUVWOkuhlW (+ /logs), same-key flow.
// Run: node test/onecore.mjs   (Node >= 22.5)

import { DatabaseSync } from 'node:sqlite';
import app from '../src/index.js';
import { x25519Bytes } from '../src/backend/connect.js';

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

async function call(env, method, path, o = {}) {
  const h = { ...(o.headers || {}) };
  let body;
  if (o.json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(o.json); }
  else if (o.form !== undefined) body = o.form;
  return app.fetch(new Request('https://panel.test' + path, { method, headers: h, body }), env, {});
}

const env = { DB: makeDb(), PANEL_CODE: 'YUVI_001', PANEL_NAME: 'TEST PANEL' };
const SLOT = '/s/cKQIENcUVWOkuhlW';
const DEV = 'c43c546e9574f773';
const hex = (bytes) => Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
const b64urlDec = (s) => Buffer.from(s.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - s.length % 4) % 4), 'base64').toString();

// setup owner (creates schema via ensureDB on first fetch)
{
  const fd = new FormData(); fd.set('username', 'boss'); fd.set('password', 'secret123');
  const r = await call(env, 'POST', '/setup', { form: fd });
  ok(r.status === 302, 'setup creates owner');
}
// same key as the live OneCore test: a custom api_keys row named "PERSONAL KEY"
await env.DB.prepare("INSERT INTO api_keys (key_value,duration,device_limit,panel_code,created_by,server_type) VALUES ('PERSONAL KEY','30D',1,'YUVI_001',1,'PRIVATE')").run();
await env.DB.prepare("INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('onecore_so_url','https://cdn.example.com/so/onecore/main.so','YUVI_001') ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value").run();
await env.DB.prepare("INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('onecore_aar_url','https://cdn.example.com/so/runtime/mundo.aar','YUVI_001') ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value").run();

const baseBody = { key: 'PERSONAL KEY', package_name: 'com.onecore.loader', hwid: DEV, device_id: DEV, cdn_capable: true };

console.log('onecore shield POST (no client_pubkey)');
{
  const r = await call(env, 'POST', SLOT, { json: baseBody, headers: { 'x-device-id': DEV, Accept: 'application/json' } });
  const b = await r.json();
  ok(r.status === 200 && b.ok === true, 'ok:true for PERSONAL KEY', JSON.stringify(b).slice(0, 200));
  ok(b.code === 'GW_AUTH_APPROVED' && b.slot_id === 'onecore' && b.loader_name === 'OneCore', 'code/slot/loader fields match live gateway');
  ok(b.payloads.so_url === 'https://cdn.example.com/so/onecore/main.so', 'so_url from onecore_so_url setting');
  ok(b.payloads.aar_url === 'https://cdn.example.com/so/runtime/mundo.aar', 'aar_url from onecore_aar_url setting');
  ok(/^[0-9a-f]{64}$/.test(b.payloads.decryption_key || ''), 'decryption_key present in no-pubkey mode');
  ok(!b.payloads.wrapped_key, 'no wrapped_key without client_pubkey');
  const payload = JSON.parse(b64urlDec(b.session_ticket.split('.')[0]));
  ok(payload.k === 'gw' && payload.s === 'onecore' && payload.p === 'com.onecore.loader' && payload.d === DEV, 'ticket payload matches live format');
  ok(payload.exp > Date.now() && payload.exp <= Date.now() + 121000, 'ticket exp ~120s');
  const vr = JSON.parse(b.vendor_raw);
  ok(vr.status === true && /^[0-9a-f]{32}$/.test(vr.data.token) && !!vr.data.expired_date, 'vendor_raw shape matches live');
  var firstDecKey = b.payloads.decryption_key;
}

console.log('onecore shield POST (with X25519 client_pubkey -> wrapped_key)');
{
  const priv = crypto.getRandomValues(new Uint8Array(32));
  const base = new Uint8Array(32); base[0] = 9;
  const pub = x25519Bytes(priv, base);
  const r = await call(env, 'POST', SLOT, { json: { ...baseBody, client_pubkey: hex(pub) }, headers: { 'x-device-id': DEV } });
  const b = await r.json();
  ok(r.status === 200 && b.ok === true, 'ok:true with pubkey');
  const wk = b.payloads.wrapped_key || {};
  ok(/^[0-9a-f]{64}$/.test(wk.srv_pubkey || ''), 'srv_pubkey 64 hex');
  ok(/^[0-9a-f]{24}$/.test(wk.iv_hex || ''), 'iv_hex 24 hex');
  ok(/^[0-9a-f]{64}$/.test(wk.ct_hex || ''), 'ct_hex 64 hex (32-byte session key)');
  ok(/^[0-9a-f]{32}$/.test(wk.tag_hex || ''), 'tag_hex 32 hex');
  ok(!b.payloads.decryption_key, 'no plaintext decryption_key in wrapped mode');
  // unwrap exactly like nativeUnwrapSessionKey: SHA256(shared || "fgw-wrap-v1" || ticket) + AES-GCM AAD=ticket
  const shared = x25519Bytes(priv, unhex(wk.srv_pubkey));
  const ticketB = new TextEncoder().encode(b.session_ticket);
  const labelB = new TextEncoder().encode('fgw-wrap-v1');
  const kdfInput = new Uint8Array(shared.length + labelB.length + ticketB.length);
  kdfInput.set(shared, 0); kdfInput.set(labelB, shared.length); kdfInput.set(ticketB, shared.length + labelB.length);
  const wrapKey = new Uint8Array(await crypto.subtle.digest('SHA-256', kdfInput));
  const key = await crypto.subtle.importKey('raw', wrapKey, { name: 'AES-GCM' }, false, ['decrypt']);
  const ctTag = new Uint8Array([...unhex(wk.ct_hex), ...unhex(wk.tag_hex)]);
  let pt = null;
  try { pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(wk.iv_hex), additionalData: new TextEncoder().encode(b.session_ticket) }, key, ctTag)); } catch {}
  ok(pt && pt.length === 32, 'wrapped_key unwraps to 32-byte session key');
  let badAadFails = false;
  try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(wk.iv_hex), additionalData: new TextEncoder().encode('wrong') }, key, ctTag); } catch { badAadFails = true; }
  ok(badAadFails, 'wrong AAD rejected');
}

console.log('onecore shield POST (same key, device binding + bad key)');
{
  const r2 = await call(env, 'POST', SLOT, { json: { ...baseBody, hwid: 'ffffffffffffffff', device_id: 'ffffffffffffffff' }, headers: { 'x-device-id': 'ffffffffffffffff' } });
  const b2 = await r2.json();
  ok(b2.ok === false && b2.error === 'MAX DEVICE REACHED', 'second device blocked (device_limit=1)', JSON.stringify(b2));
  const r3 = await call(env, 'POST', SLOT, { json: { ...baseBody, key: 'WRONG-KEY' }, headers: { 'x-device-id': DEV } });
  const b3 = await r3.json();
  ok(b3.ok === false && typeof b3.error === 'string' && b3.error.length > 0, 'wrong key -> ok:false + error');
  const r4 = await call(env, 'POST', SLOT, { json: { key: 'YUVI_001', package_name: 'com.onecore.loader', hwid: 'aaaaaaaaaaaaaaaa', device_id: 'aaaaaaaaaaaaaaaa', cdn_capable: true }, headers: { 'x-device-id': 'aaaaaaaaaaaaaaaa' } });
  const b4 = await r4.json();
  ok(b4.ok === true, 'bootstrap key YUVI_001 also works on same endpoint', JSON.stringify(b4).slice(0, 150));
}

console.log('onecore fixed session key setting');
{
  const FIXED = 'b822c290c23aec7141f7a5b3208fd7d6050dfb6edec088468d001f88793e65a9';
  await env.DB.prepare("INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('onecore_session_key_hex',?,'YUVI_001') ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value").bind(FIXED).run();
  const r = await call(env, 'POST', SLOT, { json: baseBody, headers: { 'x-device-id': DEV } });
  const b = await r.json();
  ok(b.ok === true && b.payloads.decryption_key === FIXED, 'onecore_session_key_hex used verbatim as session key');
}

console.log('onecore upstream gateway mode (aar from ORIGINAL server)');
{
  const UPKEY = '22'.repeat(32);
  await env.DB.prepare("INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES ('onecore_upstream_key','PERSONAL KEY','YUVI_001') ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value").run();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    ok(String(url).includes('featurestic-shield-panel.vercel.app/s/cKQIENcUVWOkuhlW'), 'upstream called on original panel URL');
    const b = JSON.parse(init.body);
    ok(b.key === 'PERSONAL KEY' && b.hwid === 'c43c546e9574f773' && !b.client_pubkey, 'upstream login with upstream key + fixed device, no client_pubkey forwarded');
    return new Response(JSON.stringify({ ok: true, payloads: { so_url: 'https://featurestic-b2-cdn.featurestic-cdn.workers.dev/fs?p=so%2Fonecore%2Fmain.so&exp=1&sig=x', aar_url: 'https://featurestic-b2-cdn.featurestic-cdn.workers.dev/fs?p=so%2Fruntime%2Fmundo.aar&exp=1&sig=y', decryption_key: UPKEY } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const priv = crypto.getRandomValues(new Uint8Array(32));
    const base = new Uint8Array(32); base[0] = 9;
    const pub = x25519Bytes(priv, base);
    const r = await call(env, 'POST', SLOT, { json: { ...baseBody, client_pubkey: hex(pub) }, headers: { 'x-device-id': DEV } });
    const b = await r.json();
    ok(b.ok === true, 'upstream mode ok:true');
    ok((b.payloads.so_url || '').includes('featurestic-b2-cdn') && (b.payloads.aar_url || '').includes('featurestic-b2-cdn'), 'so/aar handed through from ORIGINAL cdn');
    const wk = b.payloads.wrapped_key || {};
    const shared = x25519Bytes(priv, unhex(wk.srv_pubkey));
    const ticketB = new TextEncoder().encode(b.session_ticket);
    const labelB = new TextEncoder().encode('fgw-wrap-v1');
    const kdfInput = new Uint8Array(shared.length + labelB.length + ticketB.length);
    kdfInput.set(shared, 0); kdfInput.set(labelB, shared.length); kdfInput.set(ticketB, shared.length + labelB.length);
    const wrapKey = new Uint8Array(await crypto.subtle.digest('SHA-256', kdfInput));
    const key = await crypto.subtle.importKey('raw', wrapKey, { name: 'AES-GCM' }, false, ['decrypt']);
    const ctTag = new Uint8Array([...unhex(wk.ct_hex), ...unhex(wk.tag_hex)]);
    const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(wk.iv_hex), additionalData: ticketB }, key, ctTag));
    ok(hex(pt) === UPKEY, 'upstream session key re-wrapped for APK pubkey (unwrap == upstream key)');
  } finally {
    globalThis.fetch = realFetch;
    await env.DB.prepare("DELETE FROM mod_settings WHERE setting_name='onecore_upstream_key' AND panel_code='YUVI_001'").run();
  }
}

console.log('onecore upstream from wrangler vars (auto SQL/GitHub, no DB row)');
{
  const UPKEY2 = '33'.repeat(32);
  env.ONECORE_UPSTREAM_KEY = 'PERSONAL KEY';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, payloads: { so_url: 'https://featurestic-b2-cdn.example/so', aar_url: 'https://featurestic-b2-cdn.example/aar', decryption_key: UPKEY2 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  try {
    const r = await call(env, 'POST', SLOT, { json: baseBody, headers: { 'x-device-id': DEV } });
    const b = await r.json();
    ok(b.ok === true && b.payloads.decryption_key === UPKEY2, 'ONECORE_UPSTREAM_KEY env activates upstream mode without DB row');
    ok((b.payloads.aar_url || '').includes('featurestic-b2-cdn.example'), 'auto mode hands through original aar_url');
  } finally {
    globalThis.fetch = realFetch;
    delete env.ONECORE_UPSTREAM_KEY;
  }
}

console.log('onecore logs endpoint');
{
  const r = await call(env, 'POST', SLOT + '/logs', { json: { pkg: 'com.onecore.loader', deviceId: DEV, level: 'INFO', source: 'so', message: 'test log' } });
  const b = await r.json();
  ok(r.status === 200 && b.ok === true, 'POST /logs ok:true');
  const g = await call(env, 'GET', SLOT, {});
  ok(g.status === 405, 'GET on slot -> 405');
}

console.log(`\nonecore: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
