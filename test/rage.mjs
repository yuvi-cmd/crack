// Rage loader login tests (POST /rage): AES-128-CBC message protocol,
// panel api_keys verification, APK fingerprint gate, Loader-tab settings.
// Uses Node's built-in SQLite behind the same D1 shim as smoke.mjs.
//
// Run:  node test/rage.mjs   (Node >= 22.5)

import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv } from 'node:crypto';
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
async function call(method, path, opts = {}) {
  const h = { ...(opts.headers || {}) };
  let body;
  if (opts.cookie) h.Cookie = opts.cookie;
  if (opts.json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
  else if (opts.form !== undefined) body = opts.form;
  return app.fetch(new Request('https://panel.test' + path, { method, headers: h, body }), env, {});
}
function cookieFrom(res) {
  const m = (res.headers.get('Set-Cookie') || '').match(/sdk_session=([^;]+)/);
  return m ? 'sdk_session=' + m[1] : '';
}

// Rage client crypto (independent implementation: node:crypto AES-128-CBC).
const KEY = Buffer.from('gd5fhd5yf6abydti', 'utf8');
const IV = Buffer.from('hs7db9ufgr4hcg3u', 'utf8');
const enc = (obj) => { const c = createCipheriv('aes-128-cbc', KEY, IV); return Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]).toString('base64'); };
const dec = (b64) => { const d = createDecipheriv('aes-128-cbc', KEY, IV); return JSON.parse(Buffer.concat([d.update(String(b64), 'base64'), d.final()]).toString('utf8')); };

const FP = { sourceCrc: 'E5B19732', sourceSize: '25191204' }; // patched APK defaults in rage.js

async function rageLogin(inner) {
  const r = await call('POST', '/rage', { json: { message: enc(inner) } });
  const body = await r.json().catch(() => ({}));
  return { http: r.status, outer: body, inner: body && body.message ? dec(body.message) : null };
}

// ---------- setup: first owner + panel, then one generated-style key ----------
console.log('rage setup');
let ownerCookie = '';
{
  await call('GET', '/setup');
  const fd = new FormData();
  fd.set('username', 'boss'); fd.set('password', 'secret123');
  const r = await call('POST', '/setup', { form: fd });
  ownerCookie = cookieFrom(r);
  ok(!!ownerCookie, 'setup creates owner session');
  await env.DB.prepare('INSERT OR IGNORE INTO panels (panel_code,is_active) VALUES (?,1)').bind('YUVI_001').run();
  await env.DB.prepare("INSERT INTO api_keys (key_value,duration,device_limit,expires_at,panel_code,is_active,is_blocked,created_by,server_type) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind('RAGE-TEST-KEY1', '30D', 1, '2030-01-01 00:00:00', 'YUVI_001', 1, 0, 1, 'PRIVATE').run();
}

const base = {
  sourceDir: '/data/app/com.google.rage/base.apk',
  licenceid: '11111111-2222-3333-4444-555555555555',
  sourceRan: '7654321',
  licence: 'RAGE-TEST-KEY1',
  ...FP,
};

// ---------- success path ----------
console.log('rage login success');
{
  const r = await rageLogin(base);
  ok(r.http === 200 && !!r.inner, 'POST /rage returns encrypted 200 response');
  ok(r.inner && r.inner.status === 'success', 'status success with panel-generated key', JSON.stringify(r.inner));
  ok(r.inner && r.inner.rng2 === '7654321', 'rng2 echoes sourceRan');
  ok(r.inner && r.inner.user_key === 'RAGE-TEST-KEY1', 'user_key returned');
  ok(r.inner && r.inner.expire_date === '2030-01-01 00:00:00', 'expire_date from key row');
  ok(r.inner && r.inner.app_name === 'com.pubg.imobile', 'app_name default present (client getString)');
  ok(r.inner && r.inner.apk_url === '' && r.inner.last_apk_updated === 'RageSafeV6', 'no forced update by default');
  ok(r.inner && /^\d+$/.test(String(r.inner.rng || '')), 'rng present (client getString)');

  const again = await rageLogin(base); // same device (licenceid) may re-login
  ok(again.inner && again.inner.status === 'success', 'same device re-login ok');

  const other = await rageLogin({ ...base, licenceid: '99999999-8888-7777-6666-555555555555', sourceRan: '1111111' });
  ok(other.inner && other.inner.status === 'false' && /Max device/.test(other.inner.message || ''), 'second device hits device_limit=1', JSON.stringify(other.inner));
}

// ---------- failure paths ----------
console.log('rage login failures');
{
  const badCrc = await rageLogin({ ...base, sourceCrc: '00000000', licenceid: 'aaaaaaaa-0000-0000-0000-000000000001' });
  ok(badCrc.inner && badCrc.inner.status === 'danger' && badCrc.inner.message === 'Apk Verification Failed', 'wrong APK CRC -> danger', JSON.stringify(badCrc.inner));

  const badKey = await rageLogin({ ...base, licence: 'NOPE', licenceid: 'aaaaaaaa-0000-0000-0000-000000000002' });
  ok(badKey.inner && badKey.inner.status === 'false' && badKey.inner.message === 'Please enter a valid licence', 'unknown licence -> false', JSON.stringify(badKey.inner));

  const r = await call('POST', '/rage', { json: { message: 'not-base64-!!!' } });
  const b = await r.json().catch(() => ({}));
  ok(r.status === 200 && b.message && dec(b.message).status === 'false', 'garbage body -> encrypted false (client-safe)');
}

// ---------- loader tab ----------
console.log('rage loader tab');
{
  const page = await call('GET', '/loader-manager', { cookie: ownerCookie });
  const body = await page.text();
  ok(page.status === 200 && body.includes('Rage Loader'), 'loader-manager renders Rage tab');
  ok(body.includes('https://panel.test/rage'), 'loader tab shows baked Rage login URL for this host');
  ok(body.includes('E5B19732'), 'loader tab shows default APK CRC');

  const fd = new FormData();
  fd.set('form_type', 'rage_config');
  fd.set('rage_apk_crc', 'E5B19732');
  fd.set('rage_source_size', '25191204');
  fd.set('rage_app_name', 'com.pubg.imobile');
  fd.set('rage_last_updated', 'RageSafeV6');
  fd.set('rage_apk_url', '');
  fd.set('rage_download_crc', '');
  fd.set('rage_download_sha256', '');
  const saved = await call('POST', '/loader-manager', { cookie: ownerCookie, form: fd });
  const savedBody = await saved.text();
  ok(saved.status === 200 && savedBody.includes('Rage loader saved'), 'rage_config saves from loader tab');

  const row = await env.DB.prepare("SELECT setting_value FROM mod_settings WHERE panel_code='YUVI_001' AND setting_name='rage_apk_crc'").bind().first();
  ok(!!row && row.setting_value === 'E5B19732', 'rage settings persisted in mod_settings');

  const still = await rageLogin({ ...base, licenceid: '11111111-2222-3333-4444-555555555555' });
  ok(still.inner && still.inner.status === 'success', 'login still succeeds after loader-tab save');
}

console.log(`\nrage: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
