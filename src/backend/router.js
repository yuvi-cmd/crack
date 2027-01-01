// Backend router — every HTTP route of the Worker.
// Backend modules ./ (crypto, api, security, db, connect, opencode…),
// frontend page renderers ../frontend/*.

// ---- backend ----
import { hashPassword, verifyPassword, randomHexKey } from './crypto.js';
import { handleApi } from './api.js';
import { clientIp, hitRate, isProfessor } from './security.js';
import { handleConnect, handleEncrypt, handleOneCoreShield, handleOneCoreLogs, ONECORE_SLOT_PATH, ensureModVersions, libUrlOk } from './connect.js';
import { handleRageLicence, getRageSettings, saveRageSettings, rageDefaults } from './rage.js';
import { handleVisionAdminApi, visionAdminStatus } from './vision.js';
import { ensureDB } from './db.js';
import { html, redir, parseCookies, formParams, tsMs, deny } from './http.js';
import { assetResponse } from './assets.js';
import { getSession, sessCookie, clearCookie } from './session.js';
import { THEMES, HEX6, getTheme, getAccent, panelName } from './theme.js';
import { deviceFingerprint } from './device.js';
import { handleOpenCodeApi, getOpenCodeAdminData, applyOpenCodeAdminAction, opencodeKeyStatus } from './opencode.js';
import {
  adminCookie,
  adminLoginRate,
  adminPasswordConfigured,
  adminPasswordSource,
  clearAdminCookie,
  createOpenCodeAdminSession,
  destroyOpenCodeAdminSession,
  getOpenCodeAdminSession,
  verifyAdminPassword,
} from './opencode-admin.js';

// ---- frontend ----
import { layout, authPage, esc } from '../frontend/ui.js';
import { panelLayout } from '../frontend/panel-ui.js';
import { loginPage, registerPage, resetPage, joinPage } from '../frontend/auth.js';
import { dashboardPage, generatePage } from '../frontend/sdk/dash.js';
import { keysPage } from '../frontend/sdk/keys.js';
import { settingsPage as sdkSettingsPage } from '../frontend/sdk/settings.js';
import { serverPage as sdkServerPage, hashPage } from '../frontend/sdk/server.js';
import { panelDashboard, panelGenerate, panelKeyList, KEY_PRICING, KEY_DURATIONS, arcxRand } from '../frontend/panel/dash.js';
import { usersPage, adminsPage, permissionsPage, referralPage } from '../frontend/panel/users.js';
import { serverPage, settingsPage, aesPage, apiTestPage, createPanelPage, loaderPage, MOD_FIELDS } from '../frontend/panel/system.js';
import { professorDashboard } from '../frontend/panel/professor.js';
import { getProfessorData } from './professor.js';
import { opencodeLoginPage, opencodeAdminLayout, opencodeOverview, opencodeUsersPage, opencodeNoticesPage, opencodeSettingsPage } from '../frontend/opencode-admin.js';
import { getAdminSession, verifyCsrf } from '../mak/auth.js';
import {
  generateServerKeys, loadKeyConfig, publicKeyFingerprint, publicKeysView,
} from '../mak/keystore.js';
import { logEvent } from '../mak/events.js';
import { formAll as readFormAll, sameOrigin } from '../mak/http.js';
import { defaultExpiryDate, issueMak } from '../mak/issue.js';
import { getSettings, setSettings } from '../mak/settings.js';
import { handleMakAdmin } from '../mak/admin.js';
import { handleBcoreAdmin } from '../bcore/admin.js';
import { dashboardStats, getLicenseById, licenseCounts, listAllActiveGuests, listHosts, listLicenses } from '../mak/store.js';


export default {
  async fetch(request, env, ctx) {
    const db = env.DB;
    const mainPanel = env.PANEL_CODE || 'YUVI_001';
    const envName = env.PANEL_NAME || 'YUVI PANEL';
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    // Self-hosted CSS + icon font. Public and cacheable; no DB/auth needed.
    if (method === 'GET' || method === 'HEAD') {
      const asset = assetResponse(path);
      if (asset) return asset;
    }

    await ensureDB(db, mainPanel);

    if (method === 'OPTIONS' && (path.startsWith('/sdk/') || path.startsWith('/connect/') || path.startsWith('/apk/connect/') || path.startsWith('/encrypt/') || path.startsWith('/s/') || path.startsWith('/api/') || path === '/rage' || path.startsWith('/rage/')))
      return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
    // Dedicated login route for the Admin Server APK. It signs the token with
    // the APK's fixed salt; the legacy /connect route below stays unchanged.
    if (path.startsWith('/apk/connect/')) return handleConnect(request, db, decodeURIComponent(path.split('/')[3] || ''), env, { apkSalt: true });
    if (path.startsWith('/connect/')) return handleConnect(request, db, decodeURIComponent(path.split('/')[2] || ''), env);
    if (path === '/connect') return handleConnect(request, db, url.searchParams.get('panel_code') || mainPanel, env);
    // Rage loader login (POST /rage or /rage/:panel) — AES message protocol,
    // licence check reuses the panel api_keys (see backend/rage.js).
    if (path === '/rage') return handleRageLicence(request, db, env, mainPanel);
    if (path.startsWith('/rage/')) return handleRageLicence(request, db, env, decodeURIComponent(path.split('/')[2] || mainPanel));
    if (path === '/health') {
      return new Response(JSON.stringify({ ok: true, build: '2026-11-17-connect-only', panel: mainPanel }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
    }
    if (path.startsWith('/encrypt/')) return handleEncrypt(request, db, decodeURIComponent(path.split('/')[2] || ''), env);
    // OneCore loader gateway — exact slot path the APK POSTs to (oj.a()).
    if (path === ONECORE_SLOT_PATH) return handleOneCoreShield(request, db, env);
    if (path === ONECORE_SLOT_PATH + '/logs') return handleOneCoreLogs(request, db, env);
    if (path.startsWith('/api/vision/')) {
      const vs = await getSession(db, request);
      if (!vs) return new Response(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
      return handleVisionAdminApi(request, db, env, vs);
    }
    if (path.startsWith('/api/opencode/')) return handleOpenCodeApi(request, db, env);
    if (path.startsWith('/api/')) {
      const r = await handleApi(request, db, env);
      if (r) return r;
    }

    // ---------- OPENCODE STANDALONE CONTROL PANEL ----------
    // Separate from the SDK login. Admin password -> oc_admin cookie; panel
    // user id 1 can also enter directly from the main panel.
    if (path === '/opencode/login') {
      if (method === 'POST') {
        const rl = adminLoginRate(request);
        if (!rl.allowed) {
          return html(opencodeLoginPage({
            error: 'Too many attempts. Try again in a minute.',
            configured: adminPasswordConfigured(env),
          }), 429);
        }
        const p = await formParams(request);
        const check = await verifyAdminPassword(env, String(p.password || ''));
        if (!check.configured) {
          return html(opencodeLoginPage({
            error: 'Admin password is not configured. Set OPENCODE_ADMIN_PASSWORD on the Worker, or login to the main panel as owner.',
            configured: false,
          }));
        }
        if (!check.ok) {
          return html(opencodeLoginPage({
            error: 'Invalid admin password.',
            configured: true,
          }));
        }
        const token = await createOpenCodeAdminSession(db, request);
        return redir('/opencode', adminCookie(token, request));
      }
      if (await getOpenCodeAdminSession(db, request)) return redir('/opencode');
      return html(opencodeLoginPage({
        configured: adminPasswordConfigured(env),
        msg: url.searchParams.get('msg') || '',
      }));
    }
    if (path === '/opencode/logout') {
      await destroyOpenCodeAdminSession(db, request);
      return redir('/opencode/login?msg=' + encodeURIComponent('Signed out of the OpenCode control plane.'), clearAdminCookie(request));
    }
    const OC_PAGES = {
      '/opencode': { route: 'overview', title: 'Overview' },
      '/opencode/users': { route: 'users', title: 'App accounts' },
      '/opencode/notices': { route: 'notices', title: 'Notices' },
      '/opencode/settings': { route: 'settings', title: 'Settings' },
    };
    if (OC_PAGES[path]) {
      let actor = 'admin';
      const adminSession = await getOpenCodeAdminSession(db, request);
      if (!adminSession) {
        const sdkSession = await getSession(db, request);
        if (sdkSession && sdkSession.id === 1 && (sdkSession.is_blocked | 0) !== 1) actor = 'owner';
        else return redir('/opencode/login');
      }
      const page = OC_PAGES[path];
      if (method === 'POST') {
        const p = await formParams(request);
        const result = await applyOpenCodeAdminAction(db, p);
        const qs = new URLSearchParams();
        if (result.ok) qs.set('ok', result.ok);
        else qs.set('error', result.error || 'Action failed');
        if (page.route === 'users' && p.q) qs.set('q', String(p.q).slice(0, 80));
        return redir(path + '?' + qs.toString());
      }
      let data;
      let adminError = '';
      try {
        data = await getOpenCodeAdminData(db, url.searchParams.get('q') || '');
      } catch (e) {
        console.error('opencode admin data failed:', String(e?.message || e));
        data = { settings: {}, notices: [], users: [], stats: {} };
        adminError = 'OpenCode database is not ready: ' + String(e?.message || e).slice(0, 200);
      }
      const keyStatus = await opencodeKeyStatus(db, env).catch(() => ({ configured: true, source: 'default' }));
      const common = {
        ok: url.searchParams.get('ok') || '',
        error: adminError || url.searchParams.get('error') || '',
        q: url.searchParams.get('q') || '',
        actor,
        encOk: keyStatus.configured,
        encSource: keyStatus.source,
        adminSource: adminPasswordSource(env),
      };
      const content = page.route === 'users' ? opencodeUsersPage(data, common)
        : page.route === 'notices' ? opencodeNoticesPage(data, common)
          : page.route === 'settings' ? opencodeSettingsPage(data, common)
            : opencodeOverview(data, common);
      return html(opencodeAdminLayout({
        title: page.title,
        route: page.route,
        content,
        ok: common.ok,
        error: common.error,
        actor,
        encOk: common.encOk,
        encSource: common.encSource,
      }));
    }

    const uc = await db.prepare('SELECT COUNT(*) c FROM users').first().catch(() => ({ c: 1 }));
    if ((uc?.c || 0) === 0 && path !== '/setup') return redir('/setup');

    if (path === '/setup') {
      if ((uc?.c || 0) > 0) return redir('/login');
      if (method === 'POST') {
        const p = await formParams(request);
        const u = String(p.username || '').trim(), pw = String(p.password || '');
        if (u.length < 3 || pw.length < 4) return html(authPage({ mode: 'setup', error: 'Username min 3, password min 4.', panelName: envName }));
        if (await db.prepare('SELECT id FROM users WHERE username=?').bind(u).first().catch(() => null)) return html(authPage({ mode: 'setup', error: 'Username already hai.', panelName: envName }));
        const r = await db.prepare('INSERT INTO users (full_name,username,password_hash,role,panel_code,balance) VALUES (?,?,?,?,?,?)').bind('Setup Admin', u, await hashPassword(pw), 'PROFESSOR', mainPanel, 0).run();
        const t = crypto.randomUUID();
        await db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(t, r.meta.last_row_id, Date.now() + 6048e5).run();
        return redir('/dashboard', sessCookie(t, request));
      }
      return html(authPage({ mode: 'setup', panelName: envName }));
    }
    if (path === '/login') {
      if (method === 'POST') {
        // FIX (brute-force): best-effort per-isolate throttle. Production must
        // also enable Cloudflare Rate Limiting on /login.
        const rl = hitRate('html-login:' + clientIp(request), 20, 60e3);
        if (!rl.allowed) return html(loginPage({ error: 'Too many attempts. Retry in a minute.', panelName: envName }));
        const p = await formParams(request);
        const u = String(p.username || '').trim(), pw = String(p.password || '');
        const row = await db.prepare('SELECT * FROM users WHERE username=?').bind(u).first().catch(() => null);
        if (!row || !(await verifyPassword(pw, row.password_hash))) return html(loginPage({ error: 'Invalid username or password', panelName: envName }));
        if ((row.is_blocked | 0) === 1) return html(loginPage({ error: 'Account suspended by Admin/Owner.', panelName: envName }));
        if (row.id === 1 || isProfessor(row)) {
          await db.prepare("UPDATE users SET device_fingerprint=?,last_login=datetime('now') WHERE id=?").bind(await deviceFingerprint(String(p.device_info || '{}'), request.headers.get('User-Agent'), request.headers.get('Accept-Language')), row.id).run();
        } else {
          const fp = await deviceFingerprint(String(p.device_info || '{}'), request.headers.get('User-Agent'), request.headers.get('Accept-Language'));
          if (!row.device_fingerprint) {
            await db.prepare("UPDATE users SET device_fingerprint=?,last_login=datetime('now') WHERE id=?").bind(fp, row.id).run();
          } else if (row.device_fingerprint !== fp) {
            return html(loginPage({ error: 'Account locked on another device.', errorLink: 'reset', panelName: envName }));
          } else {
            await db.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?").bind(row.id).run();
          }
        }
        const t = crypto.randomUUID();
        await db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(t, row.id, Date.now() + 6048e5).run();
        return redir('/dashboard', sessCookie(t, request));
      }
      return html(loginPage({ msg: url.searchParams.get('msg') || '', panelName: envName }));
    }
    if (path === '/register') {
      if (method === 'POST') {
        const p = await formParams(request);
        const fn = String(p.full_name || '').trim(), u = String(p.username || '').trim(), pw = String(p.password || '');
        const code = String(p.referral_code || '').toUpperCase().replace(/\s+/g, '');
        if (!fn || u.length < 3 || pw.length < 4 || !code) return html(registerPage({ error: 'Saare fields sahi bharo (password min 4).', panelName: envName }));
        const ref = await db.prepare('SELECT * FROM referrals WHERE code=? AND used=0').bind(code).first().catch(() => null);
        if (!ref) return html(registerPage({ error: 'Invalid ya used referral code.', panelName: envName }));
        if (await db.prepare('SELECT id FROM users WHERE username=?').bind(u).first().catch(() => null)) return html(registerPage({ error: 'Username already taken.', panelName: envName }));
        const plim = (((await db.prepare('SELECT account_limit FROM panels WHERE panel_code=?').bind(ref.panel_code).first().catch(() => null)) || {}).account_limit) | 0;
        if (plim > 0) {
          const pcnt = ((await db.prepare('SELECT COUNT(*) c FROM users WHERE panel_code=?').bind(ref.panel_code).first().catch(() => ({ c: 0 }))).c) | 0;
          if (pcnt >= plim) return html(registerPage({ error: 'Tenant account limit full (' + pcnt + '/' + plim + ').', panelName: envName }));
        }
        const validity = new Date(Date.now() + (ref.duration | 0) * 864e5).toISOString().slice(0, 19).replace('T', ' ');
        // v1.3 single-professor policy: PROFESSOR is never mintable via
        // referral. OWNER/ADMIN/RESELLER codes are honoured only when the
        // minter is OWNER/PROFESSOR; ADMIN-minted + legacy codes stay
        // RESELLER-only so a leaked code can't escalate.
        const minter = ref.created_by ? await db.prepare('SELECT role FROM users WHERE id=?').bind(ref.created_by).first().catch(() => null) : null;
        const minterOwner = !!(minter && (minter.role === 'OWNER' || minter.role === 'PROFESSOR'));
        const wantRole = String(ref.role || '').toUpperCase();
        const regRole = minterOwner && ['OWNER', 'ADMIN', 'RESELLER'].includes(wantRole) ? wantRole : 'RESELLER';
        await db.prepare('INSERT INTO users (full_name,username,password_hash,role,invited_by,balance,validity,panel_code) VALUES (?,?,?,?,?,?,?,?)').bind(fn, u, await hashPassword(pw), regRole, ref.created_by || null, ref.balance | 0, validity, ref.panel_code).run();
        await db.prepare('UPDATE referrals SET used=1 WHERE code=?').bind(code).run();
        return redir('/login?msg=' + encodeURIComponent('Account created! Please login.'));
      }
      return html(registerPage({ panelName: envName }));
    }
    if (path === '/reset-device') {
      if (method === 'POST') {
        const p = await formParams(request);
        const u = String(p.username || '').trim(), pw = String(p.password || '');
        const row = await db.prepare('SELECT * FROM users WHERE username=?').bind(u).first().catch(() => null);
        if (!row || !(await verifyPassword(pw, row.password_hash))) return html(resetPage({ error: 'Invalid username or password', panelName: envName }));
        if ((row.is_blocked | 0) === 1) return html(resetPage({ error: 'Account suspended.', panelName: envName }));
        if (row.last_reset && tsMs(row.last_reset) + 864e5 > Date.now()) {
          const next = new Date(tsMs(row.last_reset) + 864e5 + 19800e3).toISOString().slice(0, 19).replace('T', ' ');
          return html(resetPage({ error: '24h me 1 baar hi reset. Next slot: ' + next + ' IST', panelName: envName }));
        }
        await db.prepare("UPDATE users SET device_fingerprint=NULL,last_reset=datetime('now') WHERE id=?").bind(row.id).run();
        return redir('/login?msg=' + encodeURIComponent('Device reset successful! You can now login on new device.'));
      }
      return html(resetPage({ panelName: envName }));
    }
    if (path === '/join-panel') {
      if (method === 'POST') {
        const p = await formParams(request);
        const pc = String(p.panel_code || '').toUpperCase().replace(/\s+/g, '');
        const u = String(p.username || '').trim(), pw = String(p.password || '');
        if (!pc || u.length < 3 || pw.length < 4) return html(joinPage({ error: 'Sahi panel code / username / password (min 4) do.', panelName: envName, keepCode: pc }));
        const prow = await db.prepare('SELECT * FROM panels WHERE panel_code=?').bind(pc).first().catch(() => null);
        if (!prow) return html(joinPage({ error: 'Panel not found.', panelName: envName, keepCode: pc }));
        const own = await db.prepare("SELECT id FROM users WHERE panel_code=? AND role IN ('OWNER','PROFESSOR')").bind(pc).first().catch(() => null);
        if (own) return html(joinPage({ error: 'Panel already claimed hai.', panelName: envName, keepCode: pc }));
        if (await db.prepare('SELECT id FROM users WHERE username=?').bind(u).first().catch(() => null)) return html(joinPage({ error: 'Username taken.', panelName: envName, keepCode: pc }));
        const lim = prow.account_limit | 0;
        if (lim > 0) {
          const cnt = ((await db.prepare('SELECT COUNT(*) c FROM users WHERE panel_code=?').bind(pc).first().catch(() => ({ c: 0 }))).c) | 0;
          if (cnt >= lim) return html(joinPage({ error: 'Tenant account limit full (' + cnt + '/' + lim + ').', panelName: envName, keepCode: pc }));
        }
        await db.prepare('INSERT INTO users (full_name,username,password_hash,role,balance,validity,panel_code) VALUES (?,?,?,?,?,?,?)').bind(pc + ' Admin', u, await hashPassword(pw), 'OWNER', 999999, prow.expires_at || null, pc).run();
        // Owner panel default: exactly one account (the owner). Admin can raise
        // the limit from the Tenants page; a pre-set limit is respected.
        await db.prepare('UPDATE panels SET account_limit=1 WHERE panel_code=? AND (account_limit IS NULL OR account_limit=0)').bind(pc).run().catch(() => {});
        return redir('/login?msg=' + encodeURIComponent('Panel claimed! Please login.'));
      }
      const defRow = await db.prepare('SELECT panel_code FROM panels WHERE auto_join=1 LIMIT 1').first().catch(() => null);
      return html(joinPage({ panelName: envName, defaultCode: (defRow && defRow.panel_code) || '' }));
    }
    if (path === '/logout') {
      const t = parseCookies(request)['sdk_session'];
      if (t) await db.prepare('DELETE FROM sessions WHERE token=?').bind(t).run().catch(() => {});
      return redir('/login', clearCookie());
    }

    const sess = await getSession(db, request);
    if (!sess) return redir('/login');
    if ((sess.is_blocked | 0) === 1) {
      const t = parseCookies(request)['sdk_session'];
      if (t) await db.prepare('DELETE FROM sessions WHERE token=?').bind(t).run().catch(() => {});
      return redir('/login?msg=' + encodeURIComponent('You have been logged out. Account is Blocked.'), clearCookie());
    }
    const myPanel = sess.panel_code || mainPanel;
    const myId = sess.id, myRole = sess.role;
    // Role hierarchy: PROFESSOR > OWNER > ADMIN > RESELLER.
    const isOA = myRole === 'OWNER' || myRole === 'ADMIN' || myRole === 'PROFESSOR';
    const isOwnerLike = myRole === 'OWNER' || myRole === 'PROFESSOR';
    const P = async (route, title, content) => html(panelLayout({ title, route, sess, panelName: await panelName(db, myPanel, envName), content, theme: await getTheme(db, myPanel), accent: await getAccent(db, myPanel) }));
    const S = async (route, title, content) => html(layout({ title, route, username: sess.username, panelCode: myPanel, panelName: envName, content, theme: 'emerald', accent: null }));
    const needOA = () => { if (!isOA) return deny(); return null; };
    const needOwner = () => { if (!isOwnerLike) return deny(); return null; };

    // ---------- VISION CONTAINER DELIVERY (owner only) ----------
    if (path === '/sdk/vision') {
      const g = needOwner(); if (g) return g;
      const st = await visionAdminStatus(db);
      return S('sdk/vision', 'Vision Container', `<div class="glass-card p-6 max-w-3xl mx-auto space-y-6">
        <div><h2 class="text-xl font-bold">Vision v0.0.3 — Container Delivery</h2>
        <p class="text-sm opacity-75 mt-1">Serves the signed container.jar to Vision via <code>/v2/challenge</code>, <code>/v2/authorize</code>, <code>/v2/container</code>. Licenses come from this panel's <code>api_keys</code>.</p></div>
        <div class="grid grid-cols-2 gap-3 text-sm">
          <div class="p-3 rounded-xl bg-black/20">Manifest key: <b>${esc(st.key_id || 'NOT GENERATED')}</b></div>
          <div class="p-3 rounded-xl bg-black/20">Container: <b>${st.container_ready ? esc(st.container_size + ' bytes') : 'NOT UPLOADED'}</b></div>
          <div class="p-3 rounded-xl bg-black/20 col-span-2 break-all">SHA-256: <code>${esc(st.container_sha256 || '-')}</code></div>
        </div>
        <div class="flex flex-wrap gap-3">
          <button class="btn-premium px-4 py-2 text-sm font-bold" onclick="visionPost('/api/vision/keys',{})">Generate / Rotate RSA Key</button>
          <label class="btn-premium px-4 py-2 text-sm font-bold cursor-pointer">Upload container.jar
            <input type="file" accept=".jar,.zip" class="hidden" onchange="visionUpload(this)"></label>
        </div>
        <form id="vision-settings" class="space-y-3 border-t border-white/10 pt-4">
          <label class="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}> Vision delivery enabled</label>
          <label class="flex items-center gap-2 text-sm"><input type="checkbox" name="require_key" ${st.require_key ? 'checked' : ''}> Require active panel api_keys</label>
          <label class="block text-sm">Allowed APK cert SHA-256 (optional, newline/comma separated)<textarea name="allowed_certs" rows="2" class="w-full mt-1 p-2 rounded-lg bg-black/30 border border-white/10 font-mono text-xs">${esc(st.allowed_certs)}</textarea></label>
          <button type="submit" class="btn-premium px-4 py-2 text-sm font-bold">Save Settings</button>
        </form>
        <div id="vision-out" class="text-xs font-mono opacity-80 break-all"></div>
      </div><script>
      async function visionPost(url,body){const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();document.getElementById('vision-out').textContent=JSON.stringify(j);if(j.ok)location.reload();}
      async function visionUpload(input){const f=input.files&&input.files[0];if(!f)return;const buf=await f.arrayBuffer();let bin='';const b=new Uint8Array(buf);for(let i=0;i<b.length;i+=0x8000)bin+=String.fromCharCode.apply(null,b.subarray(i,i+0x8000));visionPost('/api/vision/container',{file_name:f.name,data_b64:btoa(bin)});}
      document.getElementById('vision-settings').addEventListener('submit',function(e){e.preventDefault();const fd=new FormData(e.target);visionPost('/api/vision/settings',{enabled:fd.has('enabled'),require_key:fd.has('require_key'),allowed_certs:fd.get('allowed_certs')||''});});
      </script>`);
    }

    // ---------- PROFESSOR CONSOLE (PROFESSOR only) ----------
    if (path === '/professor') {
      if (!isProfessor(sess)) return redir('/dashboard');
      const data = await getProfessorData(db);
      return P('professor', 'Professor Console', professorDashboard(sess, data));
    }

    // ---------- PANEL DASHBOARD ----------
    if (path === '/' || path === '/dashboard') {
      const me = await db.prepare('SELECT balance FROM users WHERE id=?').bind(myId).first().catch(() => ({}));
      const balanceText = isOwnerLike ? 'UNLIMITED' : Number(me?.balance || 0).toLocaleString('en-IN');
      let stats = {};
      if (isOwnerLike) {
        const r = await db.prepare("SELECT (SELECT COUNT(*) FROM users WHERE panel_code=? AND role='ADMIN') a,(SELECT COUNT(*) FROM users WHERE panel_code=? AND role='RESELLER') r,(SELECT COUNT(*) FROM api_keys WHERE panel_code=?) t,(SELECT COUNT(*) FROM api_keys k JOIN users u ON k.created_by=u.id WHERE k.panel_code=? AND u.role='ADMIN') ak,(SELECT COUNT(*) FROM api_keys k JOIN users u ON k.created_by=u.id WHERE k.panel_code=? AND u.role='RESELLER') rk,(SELECT COUNT(*) FROM api_keys WHERE panel_code=? AND is_blocked=0) ac").bind(myPanel, myPanel, myPanel, myPanel, myPanel, myPanel).first().catch(() => ({}));
        stats = { total_admins: r?.a || 0, total_resellers: r?.r || 0, total_keys: r?.t || 0, admin_keys: r?.ak || 0, reseller_keys: r?.rk || 0, active_keys: r?.ac || 0 };
      } else if (myRole === 'ADMIN') {
        const r = await db.prepare("SELECT (SELECT COUNT(*) FROM users WHERE panel_code=? AND role='RESELLER' AND invited_by=?) a,(SELECT COUNT(*) FROM api_keys WHERE panel_code=? AND created_by=?) b,(SELECT COUNT(*) FROM api_keys k JOIN users u ON k.created_by=u.id WHERE k.panel_code=? AND u.role='RESELLER' AND u.invited_by=?) c,(SELECT COUNT(*) FROM api_keys WHERE panel_code=? AND created_by=? AND is_blocked=0) d").bind(myPanel, myId, myPanel, myId, myPanel, myId, myPanel, myId).first().catch(() => ({}));
        stats = { my_resellers: r?.a || 0, my_keys: r?.b || 0, my_reseller_keys: r?.c || 0, my_active_keys: r?.d || 0, team_keys: (r?.b || 0) + (r?.c || 0) };
      } else {
        const r = await db.prepare('SELECT (SELECT COUNT(*) FROM api_keys WHERE panel_code=? AND created_by=?) a,(SELECT COUNT(*) FROM api_keys WHERE panel_code=? AND created_by=? AND is_blocked=0) b').bind(myPanel, myId, myPanel, myId).first().catch(() => ({}));
        stats = { my_keys: r?.a || 0, my_active_keys: r?.b || 0 };
      }
      return P('dashboard', 'Dashboard', panelDashboard(sess, stats, balanceText));
    }

    // ---------- PANEL GENERATE ----------
    if (path === '/generate') {
      let ok = '', error = '', keys = [];
      if (method === 'POST') {
        const p = await formParams(request);
        const dur = String(p.duration || '');
        const limit = Math.min(10000, Math.max(1, parseInt(p.device_limit, 10) || 1));
        let amount = Math.min(500, Math.max(1, parseInt(p.bulk_amount, 10) || 1));
        if (p.is_bulk == null && amount <= 1) amount = 1;
        let custom = String(p.custom_key || '').trim();
        let server = 'PRIVATE';
        if (isOwnerLike) {
          const s = String(p.server_type || 'PRIVATE').toUpperCase();
          if (/^[A-Z0-9 _.-]{1,30}$/.test(s)) {
            if (['ADMIN', 'SAFE', 'PRIVATE', 'PUBLIC'].includes(s)) server = s;
            else if (await db.prepare('SELECT id FROM mod_versions WHERE panel_code=? AND UPPER(name)=?').bind(myPanel, s).first().catch(() => null)) server = s;
          }
        }
        if (!KEY_DURATIONS.includes(dur)) error = 'Invalid duration.';
        else if (amount === 1 && custom && custom.length > 50) error = 'Custom key max 50 chars.';
        else {
          const prow = await db.prepare('SELECT panel_code FROM panels WHERE panel_code=?').bind(myPanel).first().catch(() => null);
          if (!prow) error = "Panel '" + myPanel + "' database me nahi mila. Owner se panel create karwao.";
          else {
            const total = (KEY_PRICING[dur] || 10) * limit * amount;
            if (!isOwnerLike) {
              const me = await db.prepare('SELECT balance FROM users WHERE id=?').bind(myId).first().catch(() => ({}));
              if ((me?.balance | 0) < total) error = 'Insufficient balance! Need Rs ' + total + ' for ' + amount + ' key(s).';
            }
            if (!error) {
              if (!isOwnerLike) await db.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').bind(total, myId, total).run();
              const mkStmt = (kv) => db.prepare('INSERT INTO api_keys (key_value,duration,device_limit,panel_code,created_by,server_type) VALUES (?,?,?,?,?,?)').bind(kv, dur, limit, myPanel, myId, server);
              if (amount === 1 && custom) {
                try { await mkStmt(custom).run(); keys.push(custom); }
                catch (e) { error = 'Duplicate key. Try another custom key.'; }
              } else {
                const seen = new Set(), cands = [];
                for (let i = 0; i < amount; i++) { let kv; do { kv = dur + '-' + arcxRand(12); } while (seen.has(kv)); seen.add(kv); cands.push(kv); }
                const put = async (list) => {
                  const res = await Promise.allSettled(list.map(kv => mkStmt(kv).run()));
                  const failed = [];
                  res.forEach((r, j) => { if (r.status === 'fulfilled') keys.push(list[j]); else failed.push(list[j]); });
                  return failed;
                };
                let failed = [];
                for (let i = 0; i < cands.length; i += 50) failed = failed.concat(await put(cands.slice(i, i + 50)));
                if (failed.length) {
                  const retry = [];
                  for (let i = 0; i < failed.length; i++) { let kv; do { kv = dur + '-' + arcxRand(12); } while (seen.has(kv)); seen.add(kv); retry.push(kv); }
                  failed = await put(retry);
                }
                if (failed.length) error = failed.length + ' keys failed (duplicate), baaki ban gayi.';
              }
              if (keys.length && !error) ok = keys.length + ' key(s) generated (' + dur + ', ' + limit + ' device).';
              else if (keys.length && error) ok = keys.length + ' key(s) generated (' + dur + ', ' + limit + ' device).';
            }
          }
        }
      }
      await ensureModVersions(db, myPanel);
      const gvers = await db.prepare('SELECT name,tag FROM mod_versions WHERE panel_code=? ORDER BY sort ASC, id ASC').bind(myPanel).all().then(r => r.results || []).catch(() => []);
      return P('generate', 'Generate Keys', panelGenerate(sess, { ok, error, keys, versions: gvers }));
    }

    // ---------- PANEL KEY LIST ----------
    if (path === '/keys') {
      let ok = '', error = '';
      const canMod = async (kid) => {
        const k = await db.prepare('SELECT * FROM api_keys WHERE id=? AND panel_code=?').bind(kid, myPanel).first().catch(() => null);
        if (!k) return null;
        if (isOwnerLike) return k;
        if (k.created_by === myId) return k;
        if (myRole === 'ADMIN') { const c = await db.prepare('SELECT invited_by FROM users WHERE id=?').bind(k.created_by).first().catch(() => null); if (c && (c.invited_by | 0) === myId) return k; }
        return null;
      };
      if (method === 'POST') {
        const p = await formParams(request);
        const a = p.action;
        if (p.bulk && isOwnerLike) {
          if (a === 'delete_all') { await db.prepare('DELETE FROM api_keys WHERE panel_code=?').bind(myPanel).run(); ok = 'All panel keys deleted.'; }
          else if (a === 'delete_expired') { await db.prepare("DELETE FROM api_keys WHERE panel_code=? AND expires_at IS NOT NULL AND expires_at<datetime('now')").bind(myPanel).run(); ok = 'Expired keys deleted.'; }
          else if (a === 'extend_all') {
            const v = parseInt(p.extend_val, 10) || 0, u = String(p.extend_unit || 'D').toUpperCase() === 'H' ? 'hours' : 'days';
            if (v > 0) { await db.prepare("UPDATE api_keys SET expires_at=datetime(COALESCE(expires_at,'now'),?) WHERE panel_code=?").bind('+' + v + ' ' + u, myPanel).run(); ok = 'All keys extended +' + v + u[0] + '.'; }
          }
        } else if (a === 'reset_device' && p.key_id) {
          if (await canMod(+p.key_id)) { await db.prepare('DELETE FROM key_devices WHERE key_id=?').bind(+p.key_id).run(); ok = 'Devices reset.'; } else error = 'Not allowed.';
        } else if (a === 'delete_key' && p.key_id) {
          if (await canMod(+p.key_id)) { await db.prepare('DELETE FROM api_keys WHERE id=?').bind(+p.key_id).run(); ok = 'Key deleted.'; } else error = 'Not allowed.';
        } else if (a === 'edit_key' && p.key_id) {
          const k = await canMod(+p.key_id);
          if (!k) error = 'Not allowed.';
          else {
            const blk = String(p.edit_status) === '0' ? 1 : 0;
            const ev = parseInt(p.extend_val, 10) || 0, eu = String(p.extend_unit || 'D').toUpperCase() === 'H' ? 'hours' : 'days';
            await db.prepare('UPDATE api_keys SET is_blocked=? WHERE id=?').bind(blk, k.id).run();
            if (ev > 0) {
              // FIX: never mangle duration on pending keys ('30D+5D' fails the
              // first-use parser -> 500). Materialise a real expires_at instead.
              if (!k.expires_at) {
                const dm = String(k.duration || '').toUpperCase().match(/^(\d+)([DH])$/);
                const base = dm ? (dm[2] === 'D' ? (+dm[1]) * 864e5 : (+dm[1]) * 36e5) : 0;
                const exp = new Date(Date.now() + base + (eu === 'hours' ? ev * 36e5 : ev * 864e5)).toISOString().slice(0, 19).replace('T', ' ');
                await db.prepare('UPDATE api_keys SET expires_at=? WHERE id=?').bind(exp, k.id).run();
              } else await db.prepare("UPDATE api_keys SET expires_at=datetime(expires_at,?) WHERE id=?").bind('+' + ev + ' ' + eu, k.id).run();
            }
            if (isOwnerLike && p.edit_server) {
              const es = String(p.edit_server).toUpperCase();
              if (/^[A-Z0-9 _.-]{1,30}$/.test(es) && (['PRIVATE', 'PUBLIC', 'ADMIN', 'SAFE'].includes(es) || await db.prepare('SELECT id FROM mod_versions WHERE panel_code=? AND UPPER(name)=?').bind(myPanel, es).first().catch(() => null))) await db.prepare('UPDATE api_keys SET server_type=? WHERE id=?').bind(es, k.id).run();
            }
            ok = 'Key updated.';
          }
        }
      }
      let q = 'SELECT k.*,(SELECT COUNT(*) FROM key_devices d WHERE d.key_id=k.id) dev_count,(SELECT username FROM users WHERE id=k.created_by) creator FROM api_keys k WHERE k.panel_code=? ';
      const args = [myPanel];
      if (myRole === 'ADMIN') { q += 'AND (k.created_by=? OR k.created_by IN (SELECT id FROM users WHERE invited_by=?)) '; args.push(myId, myId); }
      else if (myRole === 'RESELLER') { q += 'AND k.created_by=? '; args.push(myId); }
      q += 'ORDER BY k.id DESC LIMIT 200';
      const rows = (await db.prepare(q).bind(...args).all().catch(() => ({ results: [] }))).results || [];
      const kvers = await db.prepare('SELECT name,tag FROM mod_versions WHERE panel_code=? ORDER BY sort ASC, id ASC').bind(myPanel).all().then(r => r.results || []).catch(() => []);
      return P('keys', 'Key Manager', panelKeyList(sess, rows, { ok, error, versions: kvers }));
    }

    // ---------- USERS ----------
    if (path === '/users') {
      if (needOA()) return deny();
      let ok = '', error = '';
      if (method === 'POST') {
        const p = await formParams(request);
        const tid = parseInt(p.target_id, 10) || 0, amt = Math.abs(parseInt(p.amount, 10) || 0);
        const t = tid ? await db.prepare('SELECT * FROM users WHERE id=? AND panel_code=?').bind(tid, myPanel).first().catch(() => null) : null;
        const tIsOwnReseller = t && t.role === 'RESELLER' && (t.invited_by | 0) === myId;
        if (!t) error = 'User not found.';
        // FIX: ReferenceError `allowed` removed (crashed every POST). Role
        // hierarchy: PROFESSOR > OWNER > ADMIN > RESELLER. Nobody below
        // PROFESSOR may mutate a PROFESSOR account.
        else if (t.role === 'PROFESSOR' && !isProfessor(sess)) error = 'Not allowed.';
        else if (myRole === 'ADMIN' && (t.role === 'OWNER' || t.role === 'PROFESSOR' || (t.id !== myId && !tIsOwnReseller))) error = 'Not allowed.';
        else if (p.action === 'toggle_block') {
          if (t.id === myId) error = 'Self block nahi.';
          else { await db.prepare('UPDATE users SET is_blocked=1-is_blocked WHERE id=?').bind(tid).run(); ok = 'Block toggled.'; }
        } else if ((p.action === 'add_balance' || p.action === 'deduct_balance') && amt > 0) {
          await db.prepare(p.action === 'add_balance' ? 'UPDATE users SET balance=balance+? WHERE id=?' : 'UPDATE users SET balance=CASE WHEN balance-?<0 THEN 0 ELSE balance-? END WHERE id=?').bind(...(p.action === 'add_balance' ? [amt, tid] : [amt, amt, tid])).run(); ok = 'Balance updated.';
        }
      }
      let list;
      if (myRole === 'OWNER' || myRole === 'PROFESSOR') list = (await db.prepare("SELECT u.*,(SELECT username FROM users WHERE id=u.invited_by) invited FROM users u WHERE u.panel_code=? ORDER BY u.id DESC LIMIT 200").bind(myPanel).all().catch(() => ({ results: [] }))).results || [];
      else list = (await db.prepare("SELECT u.*,(SELECT username FROM users WHERE id=u.invited_by) invited FROM users u WHERE u.panel_code=? AND (u.id=? OR (u.role='RESELLER' AND u.invited_by=?)) ORDER BY u.id DESC").bind(myPanel, myId, myId).all().catch(() => ({ results: [] }))).results || [];
      return P('users', 'User Management', usersPage(sess, list, { ok, error }));
    }

    // ---------- ADMINS ----------
    if (path === '/admins') {
      if (needOwner()) return deny();
      let ok = '';
      if (method === 'POST') {
        const p = await formParams(request);
        const vk = await db.prepare('SELECT id FROM api_keys WHERE id=? AND panel_code=?').bind(parseInt(p.key_id, 10) || 0, myPanel).first().catch(() => null);
        if (vk) {
          if (p.action === 'toggle_key_block') await db.prepare('UPDATE api_keys SET is_blocked=1-is_blocked WHERE id=?').bind(vk.id).run();
          else if (p.action === 'delete_key') await db.prepare('DELETE FROM api_keys WHERE id=?').bind(vk.id).run();
          ok = 'Done.';
        }
        if (p.target_user_id) return redir('/admins?view_keys=' + encodeURIComponent(p.target_user_id));
      }
      const vid = parseInt(url.searchParams.get('view_keys') || '0', 10);
      if (vid) {
        const vu = await db.prepare("SELECT * FROM users WHERE id=? AND panel_code=? AND role IN ('ADMIN','RESELLER')").bind(vid, myPanel).first().catch(() => null);
        if (!vu) return redir('/admins');
        const vks = (await db.prepare('SELECT * FROM api_keys WHERE created_by=? AND panel_code=? ORDER BY id DESC LIMIT 200').bind(vid, myPanel).all().catch(() => ({ results: [] }))).results || [];
        return P('admins', 'Admin Manager', adminsPage([], vu, vks, { ok }));
      }
      const list = (await db.prepare("SELECT u.*,(SELECT COUNT(*) FROM api_keys WHERE created_by=u.id) total_keys FROM users u WHERE u.panel_code=? AND u.role IN ('ADMIN','RESELLER') AND u.id!=? ORDER BY u.id DESC").bind(myPanel, myId).all().catch(() => ({ results: [] }))).results || [];
      return P('admins', 'Admin Manager', adminsPage(list, null, [], { ok }));
    }

    // ---------- PERMISSIONS ----------
    if (path === '/permissions') {
      if (needOwner()) return deny();
      let ok = '';
      if (method === 'POST') {
        const p = await formParams(request);
        const tid = parseInt(p.target_id, 10) || 0;
        if (tid && tid !== myId) {
          if (p.action === 'toggle_ref') await db.prepare('UPDATE users SET can_generate_referral=1-can_generate_referral WHERE id=? AND panel_code=?').bind(tid, myPanel).run();
          else if (p.action === 'update_limit') await db.prepare('UPDATE users SET referral_limit=? WHERE id=? AND panel_code=?').bind(Math.max(0, parseInt(p.ref_limit, 10) || 0), tid, myPanel).run();
          ok = 'Saved.';
        }
      }
      const list = (await db.prepare("SELECT * FROM users WHERE panel_code=? AND role IN ('ADMIN','RESELLER') AND id!=? ORDER BY id DESC").bind(myPanel, myId).all().catch(() => ({ results: [] }))).results || [];
      return P('permissions', 'Permission', permissionsPage(list, { ok }));
    }

    // ---------- REFERRAL ----------
    if (path === '/referral') {
      if (needOA()) return deny();
      let ok = '', error = '';
      // Admin referral quota (owner-set): fetched once per request, reused by
      // both the generate action and the page banner.
      let me = null, used = 0;
      if (!isOwnerLike) {
        me = await db.prepare('SELECT can_generate_referral,referral_limit FROM users WHERE id=?').bind(myId).first().catch(() => ({}));
        used = ((await db.prepare('SELECT COUNT(*) c FROM referrals WHERE created_by=?').bind(myId).first().catch(() => ({ c: 0 }))).c) | 0;
      }
      if (method === 'POST') {
        const p = await formParams(request);
        if (p.action === 'generate') {
          const rr = String(p.role || 'RESELLER').toUpperCase();
          // v1.3: owner/professor may mint OWNER/ADMIN/RESELLER codes; admin
          // only RESELLER. PROFESSOR is never mintable (single professor).
          const role = (isOwnerLike && ['OWNER', 'ADMIN', 'RESELLER'].includes(rr)) ? rr : 'RESELLER';
          const dur = Math.max(1, parseInt(p.duration, 10) || 30), bal = Math.max(0, parseInt(p.balance, 10) || 0);
          if (!isOwnerLike) {
            if (!(me?.can_generate_referral | 0)) error = 'Referral generation disabled for you.';
            else if ((me?.referral_limit | 0) > 0 && used >= (me.referral_limit | 0)) error = 'Referral limit reached.';
          }
          if (!error) {
            const rb = new Uint8Array(4); crypto.getRandomValues(rb);
            const code = 'REF-' + [...rb].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
            await db.prepare('INSERT INTO referrals (code,role,duration,balance,panel_code,created_by) VALUES (?,?,?,?,?,?)').bind(code, role, dur, bal, myPanel, myId).run();
            ok = code;
          }
        } else if (p.action === 'delete_ref' && p.del_code) {
          if (isOwnerLike) await db.prepare('DELETE FROM referrals WHERE code=? AND panel_code=?').bind(String(p.del_code), myPanel).run();
          else await db.prepare('DELETE FROM referrals WHERE code=? AND created_by=?').bind(String(p.del_code), myId).run();
          return redir('/referral');
        } else if ((p.action === 'toggle_ref' || p.action === 'update_limit') && isOwnerLike) {
          // Owner controls how many resellers an Admin may mint (0 = ∞).
          const tid = parseInt(p.target_id, 10) || 0;
          if (tid && tid !== myId) {
            if (p.action === 'toggle_ref') await db.prepare('UPDATE users SET can_generate_referral=1-can_generate_referral WHERE id=? AND panel_code=?').bind(tid, myPanel).run();
            else await db.prepare('UPDATE users SET referral_limit=? WHERE id=? AND panel_code=?').bind(Math.max(0, parseInt(p.ref_limit, 10) || 0), tid, myPanel).run();
            ok = 'Saved.';
          }
        }
      }
      const list = isOwnerLike
        ? (await db.prepare('SELECT * FROM referrals WHERE panel_code=? ORDER BY rowid DESC LIMIT 200').bind(myPanel).all().catch(() => ({ results: [] }))).results || []
        : (await db.prepare('SELECT * FROM referrals WHERE created_by=? ORDER BY rowid DESC LIMIT 200').bind(myId).all().catch(() => ({ results: [] }))).results || [];
      const admins = isOwnerLike
        ? (await db.prepare("SELECT id,username,role,can_generate_referral,referral_limit FROM users WHERE panel_code=? AND role='ADMIN' AND id!=? ORDER BY id DESC LIMIT 50").bind(myPanel, myId).all().catch(() => ({ results: [] }))).results || []
        : [];
      const quota = isOwnerLike ? null : { can: !!(me?.can_generate_referral | 0), limit: me?.referral_limit | 0, used };
      return P('referral', 'Referrals', referralPage(sess, list, { ok, error, quota, admins }));
    }

    // ---------- AES ----------
    if (path === '/aes') {
      if (needOwner()) return deny();
      let ok = '', error = '';
      if (method === 'POST') {
        const p = await formParams(request);
        if (p.action === 'generate_apk_keys') {
          if (myId !== 1 && !isProfessor(sess)) error = 'Only main owner.';
          else {
            const makeKey = (len) => {
              const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
              const rb = new Uint8Array(len); crypto.getRandomValues(rb);
              let s = '';
              for (let i = 0; i < len; i++) s += chars[rb[i] % chars.length];
              return s;
            };
            const l1 = makeKey(32);
            const l2 = makeKey(32);
            await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('aes_key_l1', l1, myPanel).run();
            await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('aes_key_l2', l2, myPanel).run();
            ok = 'APK AES keys generated. Copy L1 and L2 into C++ main.cpp (AES_KEY_L1 / AES_KEY_L2) and rebuild: <br><b>L1:</b> ' + l1 + ' <br><b>L2:</b> ' + l2;
          }
        } else if (p.action === 'generate_activation') {
          if (myId !== 1 && !isProfessor(sess)) error = 'Only main owner.';
          else {
            const key = arcxRand(14), months = Math.min(120, Math.max(1, parseInt(p.duration, 10) || 1));
            const exp = new Date(Date.now() + months * 30 * 864e5).toISOString().slice(0, 19).replace('T', ' ');
            await db.prepare('INSERT INTO activation_keys (activation_key,panel_code,name,duration_months,expires_at) VALUES (?,?,?,?,?)').bind(key, myPanel, String(p.key_name || '').slice(0, 50), months, exp).run();
            ok = key;
          }
        } else if (p.action === 'delete_activation') {
          if (myId !== 1 && !isProfessor(sess)) error = 'Only main owner.';
          else { await db.prepare('DELETE FROM activation_keys WHERE activation_key=?').bind(String(p.del_key || '').trim().toUpperCase()).run(); ok = 'Activation key deleted.'; }
        } else if (p.action === 'redeem_activation') {
          const k = String(p.activation_key || '').trim().toUpperCase();
          const row = await db.prepare('SELECT * FROM activation_keys WHERE activation_key=? AND is_used=0').bind(k).first().catch(() => null);
          if (!row) error = 'Invalid / used key.';
          else {
            await db.prepare("UPDATE activation_keys SET is_used=1,used_by=?,used_at=datetime('now') WHERE activation_key=?").bind(myPanel, k).run();
            await db.prepare('UPDATE users SET panel_expiry=? WHERE panel_code=?').bind(row.expires_at, myPanel).run();
            ok = 'Panel activated till ' + row.expires_at;
          }
        }
      }
      const s = await db.prepare('SELECT setting_name,setting_value FROM mod_settings WHERE panel_code=? AND setting_name IN (?,?)').bind(myPanel, 'aes_key_l1', 'aes_key_l2').all().then(r => Object.fromEntries((r.results || []).map(x => [x.setting_name, x.setting_value]))).catch(() => ({}));
      const me = await db.prepare('SELECT panel_expiry FROM users WHERE id=?').bind(myId).first().catch(() => ({}));
      const canSeeActivations = myId === 1 || isProfessor(sess);
      const recent = canSeeActivations ? (await db.prepare('SELECT * FROM activation_keys ORDER BY id DESC LIMIT 10').all().catch(() => ({ results: [] }))).results || [] : [];
      return P('aes', 'API Encryption', aesPage({ ok, error, aesKeyL1: s.aes_key_l1, aesKeyL2: s.aes_key_l2, expiry: me?.panel_expiry, recent }, canSeeActivations));
    }

    // ---------- API TEST ----------
    if (path === '/api-test') {
      if (needOA()) return deny();
      const base = 'https://' + url.host;
      return P('api-test', 'Live API Tester', apiTestPage({ connect: base + '/connect/' + myPanel, encrypt: base + '/encrypt/' + myPanel }));
    }

    // ---------- SERVER ----------
    if (path === '/server') {
      if (needOA()) return deny();
      let ok = '';
      if (method === 'POST') {
        const p = await formParams(request);
        const on = p.maintenance_mode != null ? 1 : 0;
        await db.prepare('INSERT INTO mod_maintenance (panel_code,is_active,reason) VALUES (?,?,?) ON CONFLICT(panel_code) DO UPDATE SET is_active=excluded.is_active,reason=excluded.reason').bind(myPanel, on, String(p.maintenance_reason || '').slice(0, 255)).run();
        for (const k of MOD_FIELDS) {
          const v = ['ESP', 'Item', 'AIM', 'SilentAim', 'BulletTrack', 'Floating', 'Memory', 'Setting'].includes(k) ? (p[k] != null ? 'on' : 'off') : String(p[k] ?? '').slice(0, 255);
          if (p[k] !== undefined || ['ESP', 'Item', 'AIM', 'SilentAim', 'BulletTrack', 'Floating', 'Memory', 'Setting'].includes(k))
            await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind(k, v, myPanel).run();
        }
        ok = 'Server config saved.';
      }
      const s = await db.prepare('SELECT setting_name,setting_value FROM mod_settings WHERE panel_code=?').bind(myPanel).all().then(r => Object.fromEntries((r.results || []).map(x => [x.setting_name, x.setting_value]))).catch(() => ({}));
      const m = await db.prepare('SELECT * FROM mod_maintenance WHERE panel_code=?').bind(myPanel).first().catch(() => null);
      return P('server', 'Server & Mod', serverPage(s, { on: m ? (m.is_active | 0) : 0, reason: m?.reason || '' }, { ok }));
    }

    // ---------- SETTINGS ----------
    if (path === '/settings') {
      let ok = '', error = '';
      if (method === 'POST') {
        const p = await formParams(request);
        if (p.action === 'update_password') {
          const me = await db.prepare('SELECT password_hash FROM users WHERE id=?').bind(myId).first().catch(() => null);
          if (!me || !(await verifyPassword(String(p.current_password || ''), me.password_hash))) error = 'Current password galat.';
          else if (String(p.new_password || '').length < 4) error = 'New password min 4.';
          else { await db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(String(p.new_password)), myId).run(); ok = 'Password updated.'; }
        } else if (p.action === 'update_branding' && isOwnerLike) {
          await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('panel_name', String(p.panel_name || '').slice(0, 50), myPanel).run(); ok = 'Panel name saved.';
        } else if (p.action === 'update_theme' && isOwnerLike) {
          const t = String(p.ui_theme || 'blue');
          if (t === 'custom') {
            const hx = String(p.ui_accent || '').trim().toLowerCase();
            if (!HEX6.test(hx)) error = 'Invalid color. Picker se dobara chuno (#RRGGBB).';
            else {
              await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('ui_theme', 'custom', myPanel).run();
              await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('ui_accent', hx, myPanel).run();
              ok = 'Custom color applied.';
            }
          } else if (!THEMES.includes(t)) error = 'Invalid theme.';
          else { await db.prepare('INSERT INTO mod_settings (setting_name,setting_value,panel_code) VALUES (?,?,?) ON CONFLICT(setting_name,panel_code) DO UPDATE SET setting_value=excluded.setting_value').bind('ui_theme', t, myPanel).run(); ok = 'Theme applied.'; }
        }
      }
      const base = 'https://' + url.host;
      const pn = await panelName(db, myPanel, envName);
      const thName = await getTheme(db, myPanel);
      const thAcc = await getAccent(db, myPanel);
      return P('settings', 'Settings', settingsPage(sess, { ok, error, panelName: pn }, { connect: base + '/connect/' + myPanel, encrypt: base + '/encrypt/' + myPanel }, { name: thName, accent: thAcc ? thAcc.acc : null }));
    }

    // ---------- LOADER / MOD VERSIONS ----------
    if (path === '/loader-manager') {
      if (needOA()) return deny();
      let ok = '', error = '';
      const nameOk = (s) => /^[A-Z0-9][A-Z0-9 _.-]{0,29}$/.test(s);
      const tagOk = (s) => s === '' || /^[A-Z0-9 _.-]{1,20}$/.test(s);
      const urlOk = (s) => libUrlOk(s, { allowEmpty: true });
      const vTaken = async (nm, exId) => !!(await db.prepare('SELECT id FROM mod_versions WHERE panel_code=? AND UPPER(name)=UPPER(?)' + (exId ? ' AND id<>?' : '')).bind(...(exId ? [myPanel, nm, exId] : [myPanel, nm])).first().catch(() => null));
      await ensureModVersions(db, myPanel);
      if (method === 'POST') {
        const p = await formParams(request);
        if (p.form_type === 'rage_config') {
          await saveRageSettings(db, myPanel, {
            rage_apk_crc: String(p.rage_apk_crc || '').trim().toUpperCase().slice(0, 16),
            rage_source_size: String(p.rage_source_size || '').trim().slice(0, 20),
            rage_app_name: String(p.rage_app_name || '').trim().slice(0, 100),
            rage_last_updated: String(p.rage_last_updated || '').trim().slice(0, 50),
            rage_apk_url: String(p.rage_apk_url || '').trim().slice(0, 500),
            rage_download_crc: String(p.rage_download_crc || '').trim().slice(0, 32),
            rage_download_sha256: String(p.rage_download_sha256 || '').trim().toLowerCase().slice(0, 64),
          });
          ok = 'Rage loader saved — keys /generate se bane hue Rage APK me chalenge.';
        } else if (p.form_type === 'loader_config') {
          const v = Math.max(1.0, parseFloat(p.version) || 1.0);
          await db.prepare('INSERT INTO loader_config (panel_code,version) VALUES (?,?) ON CONFLICT(panel_code) DO UPDATE SET version=excluded.version').bind(myPanel, v).run(); ok = 'Version saved.';
        } else if (p.form_type === 'version_add') {
          const nm = String(p.name || '').trim().toUpperCase().slice(0, 30);
          const tg = String(p.tag || '').trim().toUpperCase().slice(0, 20);
          if (!nameOk(nm)) error = 'Name 1-30: letters/numbers/space . _ -';
          else if (!tagOk(tg)) error = 'Tag max 20: letters/numbers/space . _ -';
          else if (await vTaken(nm)) error = 'Version "' + nm + '" already exists.';
          else {
            const mx = await db.prepare('SELECT COALESCE(MAX(sort),-1) m FROM mod_versions WHERE panel_code=?').bind(myPanel).first().catch(() => ({}));
            await db.prepare('INSERT INTO mod_versions (panel_code,name,tag,url,sort) VALUES (?,?,?,?,?)').bind(myPanel, nm, tg, '', (mx?.m | 0) + 1).run();
            ok = nm + ' added — URL Mod URL tab me set karo.';
          }
        } else if (p.form_type === 'version_save') {
          const id = parseInt(p.id, 10) || 0;
          const row = await db.prepare('SELECT id FROM mod_versions WHERE id=? AND panel_code=?').bind(id, myPanel).first().catch(() => null);
          const nm = String(p.name || '').trim().toUpperCase().slice(0, 30);
          const tg = String(p.tag || '').trim().toUpperCase().slice(0, 20);
          const u = String(p.url || '').trim().slice(0, 500);
          if (!row) error = 'Version nahi mila.';
          else if (!nameOk(nm)) error = 'Name 1-30: letters/numbers/space . _ -';
          else if (!tagOk(tg)) error = 'Tag max 20: letters/numbers/space . _ -';
          else if (!urlOk(u)) error = 'Valid https:// URL do (public host, jaise https://cdn.example.com/lib.zip).';
          else if (await vTaken(nm, id)) error = 'Version "' + nm + '" already exists.';
          else {
            await db.prepare('UPDATE mod_versions SET name=?,tag=?,url=? WHERE id=? AND panel_code=?').bind(nm, tg, u, id, myPanel).run();
            ok = nm + ' saved.';
          }
        } else if (p.form_type === 'version_del') {
          const id = parseInt(p.id, 10) || 0;
          await db.prepare('DELETE FROM mod_versions WHERE id=? AND panel_code=?').bind(id, myPanel).run();
          ok = 'Version deleted.';
        } else if (p.form_type === 'tag_add') {
          const nm = String(p.name || '').trim().toUpperCase().slice(0, 20);
          if (!/^[A-Z0-9][A-Z0-9 _.-]{0,19}$/.test(nm)) error = 'Tag 1-20: letters/numbers/space . _ -';
          else {
            const ex = await db.prepare('SELECT id FROM mod_tags WHERE panel_code=? AND UPPER(name)=UPPER(?)').bind(myPanel, nm).first().catch(() => null);
            if (ex) error = 'Tag "' + nm + '" already exists.';
            else {
              const mx = await db.prepare('SELECT COALESCE(MAX(sort),-1) m FROM mod_tags WHERE panel_code=?').bind(myPanel).first().catch(() => ({}));
              await db.prepare('INSERT INTO mod_tags (panel_code,name,sort) VALUES (?,?,?)').bind(myPanel, nm, (mx?.m | 0) + 1).run();
              ok = 'Tag ' + nm + ' added.';
            }
          }
        } else if (p.form_type === 'tag_del') {
          const nm = String(p.name || '').trim().toUpperCase().slice(0, 20);
          await db.prepare('DELETE FROM mod_tags WHERE panel_code=? AND UPPER(name)=UPPER(?)').bind(myPanel, nm).run();
          await db.prepare("UPDATE mod_versions SET tag='' WHERE panel_code=? AND UPPER(tag)=UPPER(?)").bind(myPanel, nm).run();
          ok = 'Tag ' + nm + ' removed (versions se bhi hat gaya).';
        }
      }
      const versions = await db.prepare('SELECT id,name,tag,url FROM mod_versions WHERE panel_code=? ORDER BY sort ASC, id ASC').bind(myPanel).all().then(r => r.results || []).catch(() => []);
      const ver = await db.prepare('SELECT version FROM loader_config WHERE panel_code=?').bind(myPanel).first().catch(() => null);
      const tags = await db.prepare('SELECT name FROM mod_tags WHERE panel_code=? ORDER BY sort ASC, name ASC').bind(myPanel).all().then(r => (r.results || []).map(x => x.name)).catch(() => []);
      const rageSettings = await getRageSettings(db, myPanel).catch(() => ({}));
      return P('loader-manager', 'Set Mod/Loader', loaderPage({ ok, error, version: ver?.version || '1.0', versions, tags, rage: { url: 'https://' + url.host + '/rage', settings: rageSettings, defaults: rageDefaults() } }));
    }

    // ---------- CREATE PANEL ----------
    if (path === '/create-panel') {
      if (myId !== 1 && !isProfessor(sess)) return deny();
      let ok = '', error = '';
      if (method === 'POST') {
        const p = await formParams(request);
        if (p.action === 'create') {
          let code = String(p.custom_code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 15);
          if (!code) { const rb = new Uint8Array(3); crypto.getRandomValues(rb); code = 'PNL' + [...rb].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(); }
          const dur = Math.max(1, parseInt(p.duration, 10) || 30);
          const lim = Math.max(0, Math.min(100000, parseInt(p.account_limit, 10) || 0));
          if (await db.prepare('SELECT panel_code FROM panels WHERE panel_code=?').bind(code).first().catch(() => null)) error = 'Panel code exists.';
          else {
            const exp = new Date(Date.now() + dur * 864e5).toISOString().slice(0, 19).replace('T', ' ');
            await db.prepare('INSERT INTO panels (panel_code,duration,expires_at,is_active,account_limit) VALUES (?,?,?,1,?)').bind(code, dur, exp, lim).run();
            ok = 'Panel ' + code + ' created (acct limit: ' + (lim === 0 ? 'unlimited' : lim) + ').';
          }
        } else if (p.action === 'toggle_status' && p.target_panel) {
          if (String(p.target_panel) === 'YUVI_001' && mainPanel === 'YUVI_001') error = 'Main panel protected.';
          else { await db.prepare('UPDATE panels SET is_active=1-is_active WHERE panel_code=?').bind(String(p.target_panel)).run(); ok = 'Status toggled.'; }
        } else if (p.action === 'set_limit' && p.target_panel) {
          const lim = Math.max(0, Math.min(100000, parseInt(p.account_limit, 10) || 0));
          await db.prepare('UPDATE panels SET account_limit=? WHERE panel_code=?').bind(lim, String(p.target_panel)).run();
          ok = String(p.target_panel) + ' account limit: ' + (lim === 0 ? 'unlimited' : lim) + '.';
        } else if (p.action === 'auto_join' && p.target_panel) {
          const t = String(p.target_panel);
          const cur = await db.prepare('SELECT auto_join FROM panels WHERE panel_code=?').bind(t).first().catch(() => null);
          if (cur && (cur.auto_join | 0) === 1) { await db.prepare('UPDATE panels SET auto_join=0').run(); ok = 'Auto-join OFF.'; }
          else { await db.prepare('UPDATE panels SET auto_join=CASE WHEN panel_code=? THEN 1 ELSE 0 END').bind(t).run(); ok = 'Auto-join ON: ' + t + ' (join page default).'; }
        } else if (p.action === 'delete_panel' && p.target_panel) {
          const t = String(p.target_panel);
          if (t === myPanel) error = 'Own panel delete nahi.';
          else {
            await db.prepare('DELETE FROM key_devices WHERE panel_code=?').bind(t).run().catch(() => {});
            await db.prepare('DELETE FROM api_keys WHERE panel_code=?').bind(t).run().catch(() => {});
            await db.prepare('DELETE FROM users WHERE panel_code=?').bind(t).run().catch(() => {});
            await db.prepare('DELETE FROM panels WHERE panel_code=?').bind(t).run();
            ok = 'Panel ' + t + ' deleted.';
          }
        }
      }
      const list = (await db.prepare('SELECT p.*,(SELECT COUNT(*) FROM users WHERE panel_code=p.panel_code) total_users,(SELECT COUNT(*) FROM api_keys WHERE panel_code=p.panel_code) total_keys FROM panels p ORDER BY p.panel_code').all().catch(() => ({ results: [] }))).results || [];
      return P('create-panel', 'New Tenant', createPanelPage(list, { ok, error }));
    }

    // ---------- SDK Panel / MAK (main-owner only) ----------
    const sdkGate = () => (myId === 1 || isProfessor(sess) ? null : redir('/dashboard'));
    const sdkAdmin = async () => {
      const admin = await getAdminSession(db, request);
      return admin && (Number(admin.id) === 1 || isProfessor(admin)) ? admin : null;
    };

    // ---------- BCORE ACTIVATION CONSOLE (main owner only) ----------
    // Completely separate from MAK: own tables, sidebar and dashboard. The
    // MAK panel at /sdk remains untouched.
    if (path === '/bcore' || path.startsWith('/bcore/')) {
      if (!(myId === 1 || isProfessor(sess))) return redir('/dashboard');
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent(path));
      return handleBcoreAdmin(request, env, db, {
        path,
        session: admin,
        panelCode: myPanel,
        panelName: await panelName(db, myPanel, envName),
      });
    }

    if (path === '/sdk') {
      const g = sdkGate(); if (g) return g;
      const [stats, licenses, settings, keys] = await Promise.all([
        dashboardStats(db),
        listLicenses(db, { q: '', status: 'ALL' }),
        getSettings(db),
        loadKeyConfig(db, env),
      ]);
      const config = keys.signing;
      return S('sdk', 'MAK Dashboard', dashboardPage({
        stats,
        recent: licenses.slice(0, 5),
        server: {
          enabled: settings.server_enabled,
          signingReady: config.ok,
          keyId: config.ok ? config.active.key_id : '',
        },
      }));
    }

    if (path === '/sdk/generate') {
      const g = sdkGate(); if (g) return g;
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent('/sdk/generate'));
      const settings = await getSettings(db);
      const keys = await loadKeyConfig(db, env);
      const server = { enabled: settings.server_enabled, signingReady: keys.signing.ok };
      const guests = await listAllActiveGuests(db);

      if (method === 'GET') {
        return S('sdk/generate', 'Generate MAK', generatePage({
          csrf: admin.csrf, guests, defaultExpiry: defaultExpiryDate(), server,
        }));
      }
      if (method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
      if (!sameOrigin(request)) return new Response('Cross-site request blocked.', { status: 403 });
      const sp = await readFormAll(request);
      if (!verifyCsrf(admin, sp.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });

      const guestPackages = sp.getAll('guest_package');
      const guestNames = sp.getAll('guest_app_name');
      const guestCerts = sp.getAll('guest_cert');
      const guestRowCount = Math.max(guestPackages.length, guestNames.length, guestCerts.length);
      const guestRows = Array.from({ length: guestRowCount }, (_, i) => ({
        package_name: String(guestPackages[i] || ''),
        app_name: String(guestNames[i] || ''),
        cert_sha256: String(guestCerts[i] || ''),
      }));
      const values = {
        custom_key: String(sp.get('custom_key') || ''),
        label: String(sp.get('label') || ''),
        user_ref: String(sp.get('user_ref') || ''),
        duration: String(sp.get('duration') || '30'),
        expires_on: String(sp.get('expires_on') || ''),
        max_devices: String(sp.get('max_devices') || '1'),
        max_activations: String(sp.get('max_activations') || '1'),
        session_ttl: String(sp.get('session_ttl') || '3600'),
        max_packages: String(sp.get('max_packages') || '1'),
        host_app_limit: String(sp.get('host_app_limit') || '1'),
        guest_app_limit: String(sp.get('guest_app_limit') ?? ''),
        signature_bind: String(sp.get('signature_bind') ?? '1'),
        host_package: String(sp.get('host_package') || ''),
        host_app_name: String(sp.get('host_app_name') || ''),
        host_cert: String(sp.get('host_cert') || ''),
        host_bind_mode: String(sp.get('manual_bind') ? 'MANUAL' : (sp.get('host_bind_mode') || 'AUTO')),
        notes: String(sp.get('notes') || ''),
        guest_ids: sp.getAll('guest_ids'),
        guest_rows: guestRows,
      };

      let issued;
      try {
        issued = await issueMak(db, sp, myId);
      } catch (err) {
        return S('sdk/generate', 'Generate MAK', generatePage({
          csrf: admin.csrf, guests, values, error: 'Could not persist the MAK. Try again.',
          defaultExpiry: defaultExpiryDate(), server,
        }));
      }
      if (issued.error) {
        const page = await S('sdk/generate', 'Generate MAK', generatePage({
          csrf: admin.csrf, guests, values, error: issued.error,
          defaultExpiry: defaultExpiryDate(), server,
        }));
        return new Response(await page.text(), { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }

      const license = await getLicenseById(db, issued.licenseId);
      await logEvent(db, {
        license_id: issued.licenseId,
        event_type: 'LICENSE_ISSUED',
        result: 'SUCCESS',
        actor: sess.username,
        detail: 'MAK issued from the SDK Panel',
      }).catch(() => {});
      return S('sdk/generate', 'MAK issued', generatePage({
        csrf: admin.csrf, guests,
        success: { credential: issued.credential, licenseId: issued.licenseId, license },
        defaultExpiry: defaultExpiryDate(), server,
      }));
    }

    if (path === '/sdk/keys') {
      const g = sdkGate(); if (g) return g;
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent('/sdk/keys'));
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 120);
      const status = String(url.searchParams.get('status') || 'ALL').toUpperCase();
      const [licenses, counts, hosts] = await Promise.all([listLicenses(db, { q, status }), licenseCounts(db), listHosts(db)]);
      return S('sdk/keys', 'MAK Keys', keysPage({ licenses, counts, hosts, q, status, csrf: admin.csrf }));
    }

    if (path === '/sdk/keys/new') return redir('/sdk/generate');
    if (path === '/sdk/dashboard') return redir('/sdk');

    if (path === '/sdk/settings' && method === 'GET') {
      const g = sdkGate(); if (g) return g;
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent('/sdk/settings'));
      const [settings, keys] = await Promise.all([getSettings(db), loadKeyConfig(db, env)]);
      const signing = keys.signing;
      const encryption = keys.encryption;
      const signingPublic = signing.ok ? signing.active.public_key : '';
      const encryptionPublic = encryption.ok ? encryption.public_key : '';
      return S('sdk/settings', 'MAK Settings', sdkSettingsPage({
        csrf: admin.csrf,
        admin,
        settings,
        signing: {
          ok: signing.ok,
          reason: signing.reason,
          keyId: signing.ok ? signing.active.key_id : '',
          fingerprint: signingPublic ? await publicKeyFingerprint(signingPublic) : '',
        },
        encryption: {
          ok: encryption.ok,
          reason: encryption.reason,
          keyId: encryption.key_id,
          fingerprint: encryptionPublic ? await publicKeyFingerprint(encryptionPublic) : '',
        },
        ok: String(url.searchParams.get('ok') || '').slice(0, 200),
        err: String(url.searchParams.get('err') || '').slice(0, 200),
      }));
    }

    // Full MAK management lives inside the SDK Panel. The MAK admin module is
    // reused with an internal path mapping so there is no second console at
    // /mak and no duplicate license detail page.
    if (path.startsWith('/sdk/keys/')) {
      const g = sdkGate(); if (g) return g;
      return handleMakAdmin(request, env, db, {
        mount: '/sdk',
        internalPath: '/licenses' + path.slice('/sdk/keys'.length),
      });
    }

    // MAK/2 has no device_id or long-lived session. The old MAK/1 pages are
    // retired from the SDK panel; keep the URLs harmless for old bookmarks.
    if (path === '/sdk/devices' || path.startsWith('/sdk/devices/')
      || path === '/sdk/sessions' || path.startsWith('/sdk/sessions/')) {
      const g = sdkGate(); if (g) return g;
      return redir('/sdk/keys');
    }

    if (path === '/sdk/guests' || path.startsWith('/sdk/guests/')
      || path === '/sdk/hosts' || path.startsWith('/sdk/hosts/')
      || path === '/sdk/logs' || path.startsWith('/sdk/logs/')
      || path === '/sdk/settings' || path.startsWith('/sdk/settings/')) {
      const g = sdkGate(); if (g) return g;
      return handleMakAdmin(request, env, db, {
        mount: '/sdk',
        internalPath: path.slice('/sdk'.length),
      });
    }

    if (path === '/sdk/licenses' || path.startsWith('/sdk/licenses/')) {
      const g = sdkGate(); if (g) return g;
      const rest = path.slice('/sdk/licenses'.length);
      return redir('/sdk/keys' + rest + (url.search || ''));
    }

    if (path === '/sdk/manage') return redir('/sdk');

    if (path === '/sdk/server') {
      const g = sdkGate(); if (g) return g;
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent('/sdk/server'));

      if (method === 'POST') {
        if (!sameOrigin(request)) return new Response('Cross-site request blocked.', { status: 403 });
        const sp = await readFormAll(request);
        if (!verifyCsrf(admin, sp.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
        const action = String(sp.get('action') || '');
        if (action === 'save') {
          await setSettings(db, {
            server_enabled: sp.has('server_enabled') ? '1' : '0',
            maintenance_message: String(sp.get('maintenance_message') || '').slice(0, 300),
          });
          return redir('/sdk/server?ok=1');
        }
        if (action === 'generate_keys') {
          const generated = await generateServerKeys(db, { actor: admin.username || ('ADMIN-' + admin.id) });
          await logEvent(db, {
            event_type: 'SERVER_KEYS_GENERATED',
            result: 'SUCCESS',
            actor: 'ADMIN',
            detail: 'Rotated MAK/2 keys: ' + generated.signing_key_id
              + ' / ' + generated.encryption_key_id
              + (generated.rotated_from ? ' (from ' + generated.rotated_from + ')' : ' (initial)'),
          }).catch(() => {});
          return redir('/sdk/server?ok=keys');
        }
        return redir('/sdk/server');
      }

      const [settings, stats, keys] = await Promise.all([
        getSettings(db), dashboardStats(db), loadKeyConfig(db, env),
      ]);
      const config = keys.signing;
      const encryption = keys.encryption;
      const activeSigning = config.ok ? config.active : null;
      const signingPublic = activeSigning ? activeSigning.public_key : '';
      const encryptionPublic = encryption.ok ? encryption.public_key : '';
      return S('sdk/server', 'Server & API', sdkServerPage({
        enabled: settings.server_enabled,
        settings,
        stats,
        signing: {
          ok: config.ok,
          reason: config.reason,
          keyId: config.ok ? config.active.key_id : '',
          fingerprint: signingPublic ? await publicKeyFingerprint(signingPublic) : '',
          keys: publicKeysView(config),
        },
        encryption: {
          ok: encryption.ok,
          reason: encryption.reason,
          keyId: encryption.key_id,
          fingerprint: encryptionPublic ? await publicKeyFingerprint(encryptionPublic) : '',
        },
        keySource: keys.source,
        rotations: keys.rotations.length,
        host: url.host,
        csrf: admin.csrf,
        ok: url.searchParams.get('ok') === '1',
        keysGenerated: url.searchParams.get('ok') === 'keys',
      }));
    }

    if (path === '/sdk/hash') {
      const g = sdkGate(); if (g) return g;
      const admin = await sdkAdmin();
      if (!admin) return redir('/login?next=' + encodeURIComponent('/sdk/hash'));

      if (method === 'POST') {
        if (!sameOrigin(request)) return new Response('Cross-site request blocked.', { status: 403 });
        const sp = await readFormAll(request);
        if (!verifyCsrf(admin, sp.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
        const action = String(sp.get('action') || '');
        if (action === 'add_hash') {
          const label = String(sp.get('hash_label') || '').trim().slice(0, 100);
          const value = String(sp.get('hash_value') || '').trim().toLowerCase();
          if (label && /^[a-f0-9]{64}$/.test(value)) {
            await db.prepare('INSERT INTO sdk_hash_vault (panel_code,engine,hash_type,hash_label,hash_value) VALUES (?,?,?,?,?)')
              .bind(myPanel, 'GENERAL', 'lib_signature', label, value).run();
          }
          return redir('/sdk/hash?ok=1');
        }
        if (action === 'delete_hash') {
          await db.prepare('DELETE FROM sdk_hash_vault WHERE id=? AND panel_code=?')
            .bind(parseInt(sp.get('hash_id'), 10) || 0, myPanel).run();
          return redir('/sdk/hash?ok=1');
        }
        if (action === 'toggle_hash') {
          await db.prepare('UPDATE sdk_hash_vault SET is_active=1-is_active WHERE id=? AND panel_code=?')
            .bind(parseInt(sp.get('hash_id'), 10) || 0, myPanel).run();
          return redir('/sdk/hash?ok=1');
        }
        return redir('/sdk/hash');
      }

      const hashes = (await db.prepare('SELECT * FROM sdk_hash_vault WHERE panel_code=? ORDER BY is_active DESC, id DESC')
        .bind(myPanel).all().catch(() => ({ results: [] }))).results || [];
      return S('sdk/hash', 'Hash Vault', hashPage({
        hashes,
        csrf: admin.csrf,
        ok: url.searchParams.get('ok') === '1' ? 'Hash vault updated.' : '',
      }));
    }

    // ---------- OPENCODE APP ----------
    // The standalone control plane is handled before the SDK session gate
    // above (/opencode, /opencode/users, /opencode/notices, /opencode/settings).

    return new Response('404 - Page Not Found', { status: 404 });
  }
};

