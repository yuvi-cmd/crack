// Bcore admin console. Mounted at /bcore by the main panel router for the
// same main-owner/professor session that already controls the MAK SDK panel.
//
// The console is intentionally independent from MAK: its own tables, key
// namespace (BCORE-*), sidebar and dashboard. It never touches MAK/2 data.

import { html, redir } from '../backend/http.js';
import { formAll, sameOrigin } from '../mak/http.js';
import { verifyCsrf } from '../mak/auth.js';
import { bcoreLayout } from '../frontend/bcore/layout.js';
import {
  bcoreDashboardPage,
  bcoreGeneratePage,
  bcoreKeyDetailPage,
  bcoreKeysPage,
  bcoreLogsPage,
  bcoreServerPage,
} from '../frontend/bcore/pages.js';
import {
  createBcoreKey,
  deleteBcoreKey,
  ensureBcoreDefaults,
  generateBcoreServerKey,
  getActiveBcoreServerKey,
  getBcoreDashboard,
  getBcoreKeyDetail,
  getBcoreSettings,
  getBcoreStats,
  listBcoreKeys,
  listBcoreLogs,
  resetBcoreBindings,
  setBcoreSettings,
  toggleBcoreKey,
} from './store.js';

function flash(path, ok, err) {
  const params = new URLSearchParams();
  if (ok) params.set('ok', ok);
  if (err) params.set('err', err);
  const suffix = params.toString();
  return redir(path + (suffix ? '?' + suffix : ''));
}

function valuesFrom(p) {
  return {
    custom_key: String(p.get('custom_key') || ''),
    label: String(p.get('label') || ''),
    duration: String(p.get('duration') || '30'),
    expires_on: String(p.get('expires_on') || ''),
    max_packages: String(p.get('max_packages') || '1'),
    max_app_names: String(p.get('max_app_names') || '1'),
    notes: String(p.get('notes') || ''),
  };
}

export async function handleBcoreAdmin(request, env, db, options) {
  const { path, session, panelName, panelCode } = options;
  const method = request.method.toUpperCase();

  const render = (route, title, content) => html(bcoreLayout({
    title,
    route,
    username: session.username,
    panelCode,
    panelName,
    content,
  }));

  const guardPost = async () => {
    if (!sameOrigin(request)) return new Response('Cross-site request blocked.', { status: 403 });
    return null;
  };

  await ensureBcoreDefaults(db).catch(() => {});

  if (path === '/bcore' || path === '/bcore/dashboard') {
    const data = await getBcoreDashboard(db);
    return render('bcore', 'Bcore Dashboard', bcoreDashboardPage(data));
  }

  if (path === '/bcore/generate') {
    if (method === 'POST') {
      const blocked = await guardPost();
      if (blocked) return blocked;
      const p = await formAll(request);
      if (!verifyCsrf(session, p.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
      const values = valuesFrom(p);
      const created = await createBcoreKey(db, {
        ...values,
        activation_key: values.custom_key,
      }, session.id);
      if (created.error) {
        return render('bcore/generate', 'Generate Bcore Key', bcoreGeneratePage({
          csrf: session.csrf, values, error: created.error,
        }));
      }
      return render('bcore/generate', 'Generate Bcore Key', bcoreGeneratePage({
        csrf: session.csrf,
        values: { duration: '30', max_packages: '1', max_app_names: '1' },
        success: created.key,
      }));
    }
    return render('bcore/generate', 'Generate Bcore Key', bcoreGeneratePage({
      csrf: session.csrf,
      values: { duration: '30', max_packages: '1', max_app_names: '1' },
    }));
  }

  if (path === '/bcore/keys') {
    if (method === 'POST') {
      const blocked = await guardPost();
      if (blocked) return blocked;
      const p = await formAll(request);
      if (!verifyCsrf(session, p.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
      const action = String(p.get('action') || '');
      const id = Number(p.get('key_id') || 0);
      if (!id) return flash('/bcore/keys', '', 'Missing key id.');
      if (action === 'toggle') {
        const ok = await toggleBcoreKey(db, id);
        return flash('/bcore/keys', ok ? 'Key status updated.' : '', ok ? '' : 'Key not found.');
      }
      if (action === 'delete') {
        await deleteBcoreKey(db, id);
        return flash('/bcore/keys', 'Key and bindings deleted.', '');
      }
      if (action === 'reset_bindings') {
        await resetBcoreBindings(db, id);
        return flash('/bcore/keys/' + id, 'Package/app bindings reset.', '');
      }
      return flash('/bcore/keys', '', 'Unknown action.');
    }
    const q = String(new URL(request.url).searchParams.get('q') || '').trim().slice(0, 120);
    const status = String(new URL(request.url).searchParams.get('status') || 'ALL').toUpperCase();
    const keys = await listBcoreKeys(db, { q, status });
    return render('bcore/keys', 'Bcore Keys', bcoreKeysPage({
      keys,
      csrf: session.csrf,
      q,
      status,
      ok: String(new URL(request.url).searchParams.get('ok') || '').slice(0, 200),
      err: String(new URL(request.url).searchParams.get('err') || '').slice(0, 200),
    }));
  }

  if (path.startsWith('/bcore/keys/')) {
    const id = Number(path.slice('/bcore/keys/'.length));
    if (!Number.isFinite(id) || id <= 0) return redir('/bcore/keys');
    if (method === 'POST') {
      const blocked = await guardPost();
      if (blocked) return blocked;
      const p = await formAll(request);
      if (!verifyCsrf(session, p.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
      const action = String(p.get('action') || '');
      if (action === 'toggle') await toggleBcoreKey(db, id);
      else if (action === 'reset_bindings') return flash('/bcore/keys/' + id, 'Package/app bindings reset.', '');
      return flash('/bcore/keys/' + id, 'Key updated.', '');
    }
    const detail = await getBcoreKeyDetail(db, id);
    if (!detail) return flash('/bcore/keys', '', 'Key not found.');
    return render('bcore/keys', detail.key.label || 'Bcore Key', bcoreKeyDetailPage({
      detail,
      csrf: session.csrf,
      ok: String(new URL(request.url).searchParams.get('ok') || '').slice(0, 200),
      err: String(new URL(request.url).searchParams.get('err') || '').slice(0, 200),
    }));
  }

  if (path === '/bcore/logs') {
    const result = String(new URL(request.url).searchParams.get('result') || 'ALL').toUpperCase();
    const logs = await listBcoreLogs(db, { limit: 200, result });
    return render('bcore/logs', 'Activation Logs', bcoreLogsPage({
      logs,
      result,
      ok: String(new URL(request.url).searchParams.get('ok') || '').slice(0, 200),
      err: String(new URL(request.url).searchParams.get('err') || '').slice(0, 200),
    }));
  }

  if (path === '/bcore/server') {
    if (method === 'POST') {
      const blocked = await guardPost();
      if (blocked) return blocked;
      const p = await formAll(request);
      if (!verifyCsrf(session, p.get('_csrf'))) return new Response('CSRF token rejected.', { status: 403 });
      const action = String(p.get('action') || 'save');
      if (action === 'generate_keys') {
        await generateBcoreServerKey(db, { rotate: true });
        return flash('/bcore/server', 'keys', '');
      }
      await setBcoreSettings(db, {
        server_enabled: p.get('server_enabled') ? '1' : '0',
        maintenance_message: String(p.get('maintenance_message') || '').slice(0, 300),
      });
      return flash('/bcore/server', 'settings', '');
    }
    const [settings, server, stats] = await Promise.all([
      getBcoreSettings(db),
      getActiveBcoreServerKey(db),
      getBcoreStats(db),
    ]);
    const ok = String(new URL(request.url).searchParams.get('ok') || '');
    return render('bcore/server', 'Server & Crypto', bcoreServerPage({
      data: { settings, server, stats },
      csrf: session.csrf,
      ok: ok === 'keys' || ok === 'settings' ? ok : '',
      err: String(new URL(request.url).searchParams.get('err') || '').slice(0, 200),
    }));
  }

  return redir('/bcore');
}
