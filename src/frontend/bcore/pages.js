// Bcore console pages. Styling follows the existing SDK panel (same clay /
// glass cards), with package and app-name limits front and centre.

import { esc } from '../ui.js';
import { bcoreAlert, bcorePageHead } from './layout.js';

function fmtDate(seconds) {
  const n = Number(seconds) || 0;
  if (!n) return 'Never';
  return new Date(n * 1000).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(seconds) {
  const n = Number(seconds) || 0;
  if (!n) return 'Never';
  return new Date(n * 1000).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function statusChip(status) {
  const s = String(status || '').toUpperCase();
  const cls = s === 'ACTIVE' ? 'bg-emerald-50 text-emerald-600'
    : s === 'SUSPENDED' ? 'bg-amber-50 text-amber-600'
      : s === 'ALLOW' ? 'bg-emerald-50 text-emerald-600'
        : s === 'DENY' ? 'bg-red-50 text-red-600'
          : 'bg-slate-100 text-slate-600';
  return '<span class="text-[10px] font-extrabold px-2 py-1 rounded-lg uppercase ' + cls + '">' + esc(s || 'UNKNOWN') + '</span>';
}

function statCard(label, value, sub, icon, tone) {
  return '<div class="glass-card p-4 md:p-5"><div class="flex items-center justify-between mb-3">'
    + '<div class="w-10 h-10 rounded-xl ' + tone + ' flex items-center justify-center text-white shadow-lg"><i class="bi ' + icon + '"></i></div>'
    + '<span class="text-[10px] font-extrabold px-2 py-1 rounded-lg uppercase bg-slate-50 text-slate-500">' + esc(label) + '</span></div>'
    + '<p class="text-2xl md:text-3xl font-black text-slate-800">' + esc(String(value)) + '</p>'
    + '<p class="text-[11px] text-slate-500 font-medium mt-1">' + esc(sub) + '</p></div>';
}

function pill(label, value, tone) {
  return '<div class="glass-card p-4"><p class="text-[10px] font-extrabold text-slate-400 uppercase">' + esc(label) + '</p><p class="text-lg font-black ' + tone + '">' + esc(value) + '</p></div>';
}

function field(label, input, hint) {
  return '<div><label class="block text-xs font-extrabold text-slate-500 uppercase tracking-wider mb-2">' + label + '</label>'
    + input + (hint ? '<p class="text-[10px] text-slate-400 mt-1">' + hint + '</p>' : '') + '</div>';
}

function input(name, value, attrs = '') {
  return '<input name="' + name + '" value="' + esc(value || '') + '" ' + attrs + ' class="w-full clay-card px-4 py-3 text-sm rounded-2xl">';
}

function keyCell(key) {
  const id = 'bcore-key-' + Number(key.id);
  return '<code id="' + id + '" data-key="' + esc(key.activation_key) + '" data-shown="0" class="text-xs font-mono font-bold text-slate-700 break-all">••••••••</code>';
}

function keyActions(key, csrf) {
  const action = (name, label, icon, tone, confirmText, extra = '') =>
    '<form method="POST" action="/bcore/keys"' + (confirmText ? ' onsubmit="return confirm(\'' + confirmText + '\')"' : '') + '>'
    + '<input type="hidden" name="_csrf" value="' + esc(csrf) + '">'
    + '<input type="hidden" name="action" value="' + name + '">'
    + '<input type="hidden" name="key_id" value="' + Number(key.id) + '">' + extra
    + '<button class="w-8 h-8 ' + tone + '" title="' + esc(label) + '"><i class="bi ' + icon + '"></i></button></form>';
  return '<div class="flex items-center gap-1">'
    + '<button type="button" onclick="bcoreToggleReveal(\'bcore-key-' + Number(key.id) + '\')" class="w-8 h-8 text-slate-500" title="Show / hide key"><i class="bi bi-eye"></i></button>'
    + '<button type="button" onclick="bcoreCopyKey(\'bcore-key-' + Number(key.id) + '\')" class="w-8 h-8 text-slate-500" title="Copy key"><i class="bi bi-clipboard"></i></button>'
    + keyActionsForm(key, csrf)
    + '</div>';
}

function keyActionsForm(key, csrf) {
  return '<form method="POST" action="/bcore/keys" onsubmit="return confirm(\'Suspend or reactivate this key?\')">'
    + '<input type="hidden" name="_csrf" value="' + esc(csrf) + '">'
    + '<input type="hidden" name="action" value="toggle">'
    + '<input type="hidden" name="key_id" value="' + Number(key.id) + '">'
    + '<button class="w-8 h-8 ' + (String(key.status).toUpperCase() === 'ACTIVE' ? 'text-amber-600' : 'text-emerald-600') + '" title="Toggle status"><i class="bi ' + (String(key.status).toUpperCase() === 'ACTIVE' ? 'bi-pause-circle' : 'bi-play-circle') + '"></i></button></form>'
    + '<form method="POST" action="/bcore/keys" onsubmit="return confirm(\'Delete this key and all its bindings?\')">'
    + '<input type="hidden" name="_csrf" value="' + esc(csrf) + '">'
    + '<input type="hidden" name="action" value="delete">'
    + '<input type="hidden" name="key_id" value="' + Number(key.id) + '">'
    + '<button class="w-8 h-8 text-red-500" title="Delete key"><i class="bi bi-trash text-xs"></i></button></form>';
}

function keyRow(key, csrf) {
  const active = String(key.status).toUpperCase() === 'ACTIVE';
  return '<div class="clay-card p-3 rounded-2xl">'
    + '<div class="flex flex-wrap items-center gap-3">'
    + statusChip(key.status)
    + '<div class="flex-1 min-w-0"><p class="text-sm font-bold text-slate-800 truncate">' + esc(key.label || 'Untitled Bcore key') + '</p>'
    + '<div class="mt-1 flex flex-wrap items-center gap-2">' + keyCell(key)
    + '<span class="text-[10px] font-mono text-slate-400">' + esc(keyHintText(key.activation_key)) + '</span></div></div>'
    + '<div class="grid grid-cols-3 gap-3 text-center">'
    + '<div><p class="text-[9px] uppercase font-extrabold text-slate-400">Packages</p><p class="text-sm font-black">' + Number(key.packages || 0) + '/' + Number(key.max_packages || 1) + '</p></div>'
    + '<div><p class="text-[9px] uppercase font-extrabold text-slate-400">Apps</p><p class="text-sm font-black">' + Number(key.apps || 0) + '/' + Number(key.max_app_names || 1) + '</p></div>'
    + '<div><p class="text-[9px] uppercase font-extrabold text-slate-400">Uses</p><p class="text-sm font-black">' + Number(key.activation_count || 0) + '</p></div>'
    + '</div>'
    + keyActions(key, csrf)
    + '<a href="/bcore/keys/' + Number(key.id) + '" class="clay-card px-3 py-2 text-xs font-bold text-violet-600 rounded-xl">Details</a>'
    + '</div>'
    + '<div class="flex flex-wrap items-center gap-3 mt-2 text-[10px] text-slate-400">'
    + '<span>Expiry: ' + esc(fmtDate(key.expires_at)) + '</span><span>Created: ' + esc(fmtDate(key.created_at)) + '</span>'
    + '<span>Last use: ' + esc(fmtDateTime(key.last_used_at)) + '</span>'
    + '<span class="' + (active ? 'text-emerald-500' : 'text-amber-500') + '">' + (active ? 'Ready for activation' : 'Suspended') + '</span>'
    + '</div></div>';
}

function keyHintText(value) {
  const text = String(value || '');
  if (text.length <= 10) return text;
  return text.slice(0, 4) + '…' + text.slice(-4);
}

const KEY_JS = `
function bcoreToggleReveal(id){var el=document.getElementById(id);if(!el)return;var shown=el.getAttribute('data-shown')==='1';el.textContent=shown?'••••••••':(el.getAttribute('data-key')||'');el.setAttribute('data-shown',shown?'0':'1');}
function bcoreCopyKey(id){var el=document.getElementById(id);if(!el)return;bcoreCopy(el.getAttribute('data-key')||'');}
function bcoreCopy(text){if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(text).then(function(){alert('Copied');}).catch(function(){bcoreFallbackCopy(text);});}else{bcoreFallbackCopy(text);}}
function bcoreFallbackCopy(text){var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');alert('Copied');}catch(e){}document.body.removeChild(ta);}
function bcoreToggleDuration(){var d=document.getElementById('bcore-duration');var box=document.getElementById('bcore-custom-expiry');if(!d||!box)return;box.style.display=d.value==='custom'?'block':'none';}
document.addEventListener('DOMContentLoaded',function(){bcoreToggleDuration();});
`;

export function bcoreDashboardPage(data) {
  const settings = data.settings || {};
  const server = data.server || {};
  const stats = data.stats || {};
  const recentKeys = data.recentKeys || [];
  const logs = data.logs || [];
  const enabled = settings.server_enabled === '1';
  const keyReady = !!server.key_id;

  const warnings = [];
  if (!enabled) {
    warnings.push(bcoreAlert('error', 'Bcore activation server is OFF', 'Every /bcore/v1/activate request is denied. Turn it on from <a class="underline font-bold" href="/bcore/server">Server &amp; Crypto</a>.'));
  }
  if (!keyReady) {
    warnings.push(bcoreAlert('warn', 'Bcore crypto keys are not ready', 'Open <a class="underline font-bold" href="/bcore/server">Server &amp; Crypto</a> to generate the X25519 + Ed25519 keyring.'));
  }

  const recentHtml = recentKeys.length ? recentKeys.map((key) =>
    '<div class="clay-card p-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl">'
    + '<div class="min-w-0 flex-1"><p class="text-sm font-bold text-slate-800 truncate">' + esc(key.label || key.activation_key) + '</p>'
    + '<p class="text-[10px] font-mono text-slate-400 mt-0.5">' + esc(keyHintText(key.activation_key)) + ' · ' + Number(key.packages || 0) + ' pkg / ' + Number(key.apps || 0) + ' app</p></div>'
    + '<div class="flex items-center gap-2">' + statusChip(key.status) + '<a href="/bcore/keys/' + Number(key.id) + '" class="clay-card px-3 py-1.5 text-xs font-bold text-slate-600 rounded-xl">Open</a></div></div>'
  ).join('') : '<div class="text-center py-8 text-slate-400"><i class="bi bi-inbox text-4xl mb-2 opacity-40"></i><p class="text-sm">No Bcore key issued yet</p><a href="/bcore/generate" class="inline-block mt-2 text-xs font-bold text-violet-600 hover:underline">Generate the first Bcore key →</a></div>';

  const logHtml = logs.length ? logs.map((log) =>
    '<div class="clay-card p-3 rounded-2xl flex flex-wrap items-center gap-3">'
    + statusChip(log.result)
    + '<div class="flex-1 min-w-0"><p class="text-xs font-bold text-slate-800 truncate">' + esc(log.package_name || 'unknown package') + ' · ' + esc(log.app_name || 'unknown app') + '</p>'
    + '<p class="text-[10px] text-slate-400">' + esc(log.code || '') + ' · ' + esc(fmtDateTime(log.created_at)) + '</p></div>'
    + '<span class="text-[10px] font-mono text-slate-400">' + esc(log.key_hint || '') + '</span></div>'
  ).join('') : '<div class="text-center py-6 text-slate-400 text-xs">No activation attempts yet</div>';

  return warnings.join('')
    + bcorePageHead('Bcore Dashboard', 'bi-speedometer2', 'Bcore/1 activation keys, package/app bindings and strict response traffic')
    + '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 mb-6">'
    + statCard('Total', stats.total || 0, 'Bcore keys issued', 'bi-key-fill', 'bg-violet-500')
    + statCard('Active', stats.active || 0, 'Ready for activation', 'bi-check-circle-fill', 'bg-emerald-500')
    + statCard('Packages', stats.packages || 0, 'Bound package identities', 'bi-hdd-stack-fill', 'bg-blue-500')
    + statCard('Activations', stats.activations || 0, 'Successful server accepts', 'bi-lightning-charge-fill', 'bg-amber-500')
    + '</div>'
    + '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">'
    + pill('Activation server', enabled ? 'ONLINE' : 'OFFLINE', enabled ? 'text-emerald-600' : 'text-red-600')
    + pill('Crypto', keyReady ? 'X25519 + Ed25519' : 'Missing key', keyReady ? 'text-emerald-600' : 'text-amber-600')
    + pill('App names', String(stats.app_names || 0), 'text-slate-800')
    + pill('Logs (24h)', String(stats.logs_24h || 0), 'text-slate-800')
    + '</div>'
    + '<div class="grid lg:grid-cols-3 gap-4 mb-6">'
    + '<div class="glass-card p-5 lg:col-span-2"><div class="flex items-center justify-between mb-4"><h3 class="font-bold text-slate-800"><i class="bi bi-clock-history text-violet-500"></i> Recent Bcore keys</h3><a href="/bcore/keys" class="text-xs font-bold text-violet-600">View all →</a></div>' + recentHtml + '</div>'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-4"><i class="bi bi-lightning-charge-fill text-amber-500"></i> Quick actions</h3>'
    + '<div class="space-y-2">'
    + '<a href="/bcore/generate" class="clay-card p-3 rounded-2xl flex items-center gap-3"><i class="bi bi-key-fill text-violet-500"></i><span class="text-sm font-bold flex-1">Generate Bcore key</span><i class="bi bi-chevron-right text-slate-400"></i></a>'
    + '<a href="/bcore/keys" class="clay-card p-3 rounded-2xl flex items-center gap-3"><i class="bi bi-view-list text-blue-500"></i><span class="text-sm font-bold flex-1">Bcore keys</span><i class="bi bi-chevron-right text-slate-400"></i></a>'
    + '<a href="/bcore/logs" class="clay-card p-3 rounded-2xl flex items-center gap-3"><i class="bi bi-activity text-emerald-500"></i><span class="text-sm font-bold flex-1">Activation logs</span><i class="bi bi-chevron-right text-slate-400"></i></a>'
    + '<a href="/bcore/server" class="clay-card p-3 rounded-2xl flex items-center gap-3"><i class="bi bi-hdd-network-fill text-amber-500"></i><span class="text-sm font-bold flex-1">Server &amp; crypto</span><i class="bi bi-chevron-right text-slate-400"></i></a>'
    + '</div></div></div>'
    + '<div class="grid lg:grid-cols-2 gap-4">'
    + '<div class="glass-card p-5"><div class="flex items-center justify-between mb-3"><h3 class="font-bold text-slate-800"><i class="bi bi-activity text-emerald-500"></i> Recent activation traffic</h3><a href="/bcore/logs" class="text-xs font-bold text-violet-600">All logs →</a></div>' + logHtml + '</div>'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-terminal text-blue-500"></i> Native endpoint</h3>'
    + '<div class="clay-card p-3 rounded-2xl"><p class="text-[10px] font-extrabold uppercase text-slate-400">Activation URL</p><code class="text-xs font-mono font-bold break-all text-slate-700">/bcore/v1/activate</code></div>'
    + '<div class="clay-card p-3 rounded-2xl mt-2"><p class="text-[10px] font-extrabold uppercase text-slate-400">Protocol</p><p class="text-xs text-slate-600 mt-1">NaCl box request → Ed25519-signed outer response → random <code>sk</code> secretbox inner response → exact canonical JSON check.</p></div>'
    + '<div class="clay-card p-3 rounded-2xl mt-2"><p class="text-[10px] font-extrabold uppercase text-slate-400">Failure policy</p><p class="text-xs text-slate-600 mt-1">Any malformed or mismatched response triggers a silent process exit after 30 seconds.</p></div>'
    + '</div></div>'
    + '<script>' + KEY_JS + '</script>';
}

export function bcoreGeneratePage(o) {
  const values = o.values || {};
  const success = o.success || null;
  let notice = '';
  if (o.error) notice += bcoreAlert('error', 'Could not create Bcore key', esc(o.error));
  if (success) {
    notice += '<div class="glass-card p-5 mb-6" style="border-left:4px solid #10b981">'
      + '<p class="text-xs font-extrabold uppercase tracking-wider text-emerald-600">Bcore key created</p>'
      + '<p class="text-sm font-bold text-slate-800 mt-1">' + esc(success.label) + '</p>'
      + '<div class="clay-card p-3 flex items-center gap-2 mt-3 rounded-2xl"><code id="new-bcore-key" class="flex-1 text-sm md:text-base font-mono font-bold text-slate-800 break-all">' + esc(success.activation_key) + '</code>'
      + '<button type="button" onclick="bcoreCopyKey(\'new-bcore-key\')" class="btn-premium px-3 py-2 rounded-xl text-xs font-bold"><i class="bi bi-clipboard"></i> Copy</button></div>'
      + '<p class="text-[11px] text-amber-700 mt-2"><i class="bi bi-exclamation-triangle-fill"></i> Use this exact key in the app JNI (<code>oxorany("' + esc(success.activation_key) + '")</code>) or keep the existing HASAN bootstrap key.</p>'
      + '<div class="flex flex-wrap gap-2 mt-3"><a href="/bcore/keys" class="clay-card px-3 py-2 text-xs font-bold rounded-xl">Open keys</a><a href="/bcore/generate" class="btn-premium px-3 py-2 text-xs font-bold rounded-xl">Issue another</a></div></div>';
  }

  const durationOptions = [
    ['1', '1 day'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days'],
    ['180', '180 days'], ['365', '1 year'], ['lifetime', 'Lifetime (no expiry)'],
    ['custom', 'Custom date…'],
  ];
  const durationSelect = '<select name="duration" id="bcore-duration" onchange="bcoreToggleDuration()" class="w-full clay-card custom-select px-4 py-3 text-sm font-semibold rounded-2xl">'
    + durationOptions.map(([v, label]) => '<option value="' + v + '"' + (String(values.duration || '30') === v ? ' selected' : '') + '>' + label + '</option>').join('')
    + '</select>';

  return notice
    + bcorePageHead('Generate Bcore Key', 'bi-key-fill', 'Create an app-locked Bcore/1 activation key with package and app-name limits')
    + '<form method="POST" action="/bcore/generate" class="glass-card p-5 md:p-7" id="bcore-form">'
    + '<input type="hidden" name="_csrf" value="' + esc(o.csrf || '') + '">'
    + '<div class="flex items-center gap-3 mb-6 pb-4 border-b border-slate-200"><div class="w-12 h-12 rounded-2xl avatar-premium flex items-center justify-center text-white shadow-lg"><i class="bi bi-shield-lock-fill text-xl"></i></div><div><h3 class="font-black text-slate-800">Bcore /1 Key</h3><p class="text-xs text-slate-500">First successful activation binds the package + app name. Signature is pinned to that binding.</p></div></div>'
    + '<div class="grid lg:grid-cols-2 gap-5">'
    + '<div class="space-y-4">'
    + field('Custom key', input('custom_key', values.custom_key, 'maxlength="200" placeholder="Koi bhi key — blank = random"'), 'Exact value, case-sensitive. Blank generates BCORE-XXXX-XXXX-XXXX-XXXX.')
    + field('Label <span class="text-red-500">*</span>', input('label', values.label, 'required maxlength="80" placeholder="e.g. ArcX monthly"'))
    + field('Duration', durationSelect, 'Expiry is returned in the signed inner response; the native gate can enforce it.')
    + '<div id="bcore-custom-expiry" style="display:' + (String(values.duration || '30') === 'custom' ? 'block' : 'none') + '"><label class="block text-xs font-extrabold text-slate-500 uppercase tracking-wider mb-2">Custom expiry date</label><input type="date" name="expires_on" value="' + esc(values.expires_on || '') + '" class="w-full clay-card px-4 py-3 text-sm rounded-2xl"></div>'
    + '</div>'
    + '<div class="space-y-4">'
    + '<div class="grid grid-cols-2 gap-3">'
    + field('Package limit', '<input type="number" name="max_packages" min="1" max="100" value="' + esc(values.max_packages || 1) + '" required class="w-full clay-card px-4 py-3 text-sm rounded-2xl">', 'How many distinct host APK packages may bind.')
    + field('App name limit', '<input type="number" name="max_app_names" min="1" max="100" value="' + esc(values.max_app_names || 1) + '" required class="w-full clay-card px-4 py-3 text-sm rounded-2xl">', 'How many distinct app names may bind across those packages.')
    + '</div>'
    + '<div class="clay-card p-4 rounded-2xl text-[11px] text-slate-600"><p class="font-bold text-slate-800 mb-1"><i class="bi bi-info-circle-fill text-violet-500"></i> Binding policy</p><p>• Same package + same app name reuses the binding.</p><p>• A changed APK signature is rejected.</p><p>• New combinations consume one package and/or app-name slot.</p></div>'
    + '</div>'
    + '</div>'
    + '<div class="mt-5"><label class="block text-xs font-extrabold text-slate-500 uppercase tracking-wider mb-2">Notes</label><textarea name="notes" maxlength="1000" placeholder="Internal note (never sent to the client)" class="w-full clay-card px-4 py-3 text-sm rounded-2xl">' + esc(values.notes || '') + '</textarea></div>'
    + '<button type="submit" class="btn-premium w-full py-4 rounded-2xl font-extrabold text-sm uppercase tracking-wider mt-6"><i class="bi bi-magic"></i> Generate Bcore Key</button>'
    + '</form>'
    + '<script>' + KEY_JS + '</script>';
}

export function bcoreKeysPage(o) {
  const keys = o.keys || [];
  const csrf = o.csrf || '';
  const ok = o.ok ? bcoreAlert('ok', 'Saved', esc(o.ok)) : '';
  const err = o.err ? bcoreAlert('error', 'Action failed', esc(o.err)) : '';
  const rows = keys.length ? keys.map((key) => keyRow(key, csrf)).join('')
    : '<div class="glass-card p-8 text-center text-slate-400"><i class="bi bi-inbox text-4xl mb-2 opacity-40"></i><p class="text-sm">No Bcore keys found</p><a href="/bcore/generate" class="inline-block mt-2 text-xs font-bold text-violet-600 hover:underline">Generate the first Bcore key →</a></div>';

  return ok + err
    + bcorePageHead('Bcore Keys', 'bi-view-list', 'Manage activation keys, package/app limits and bindings')
    + '<div class="glass-card p-4 mb-5"><form method="GET" action="/bcore/keys" class="flex flex-wrap items-end gap-3">'
    + '<div class="flex-1 min-w-[180px]"><label class="block text-[10px] font-extrabold text-slate-400 uppercase mb-1">Search</label><input name="q" value="' + esc(o.q || '') + '" placeholder="key, label or note" class="w-full clay-card px-4 py-2.5 text-sm rounded-xl"></div>'
    + '<div><label class="block text-[10px] font-extrabold text-slate-400 uppercase mb-1">Status</label><select name="status" class="clay-card custom-select px-4 py-2.5 text-sm rounded-xl"><option value="ALL"' + (o.status === 'ALL' ? ' selected' : '') + '>All</option><option value="ACTIVE"' + (o.status === 'ACTIVE' ? ' selected' : '') + '>Active</option><option value="SUSPENDED"' + (o.status === 'SUSPENDED' ? ' selected' : '') + '>Suspended</option></select></div>'
    + '<button class="btn-premium px-5 py-2.5 rounded-xl text-xs font-bold"><i class="bi bi-search"></i> Filter</button>'
    + '<a href="/bcore/generate" class="clay-card px-4 py-2.5 rounded-xl text-xs font-bold text-violet-600"><i class="bi bi-plus-lg"></i> New key</a>'
    + '</form></div>'
    + '<div class="space-y-3">' + rows + '</div>'
    + '<script>' + KEY_JS + '</script>';
}

export function bcoreKeyDetailPage(o) {
  const detail = o.detail || {};
  const key = detail.key || {};
  const bindings = detail.bindings || [];
  const logs = detail.logs || [];
  const csrf = o.csrf || '';
  const ok = o.ok ? bcoreAlert('ok', 'Saved', esc(o.ok)) : '';
  const err = o.err ? bcoreAlert('error', 'Action failed', esc(o.err)) : '';
  const bindingRows = bindings.length ? bindings.map((b) =>
    '<tr><td class="px-3 py-2"><code class="text-[11px] font-mono">' + esc(b.package_name) + '</code></td>'
    + '<td class="px-3 py-2 text-xs">' + esc(b.app_name) + '</td>'
    + '<td class="px-3 py-2 text-[10px] font-mono break-all">' + esc(b.cert_sha256 || '—') + '</td>'
    + '<td class="px-3 py-2 text-[10px] text-slate-400">' + esc(fmtDateTime(b.last_seen)) + '</td></tr>'
  ).join('') : '<tr><td colspan="4" class="px-3 py-6 text-center text-xs text-slate-400">No bindings yet — first successful activation will create one.</td></tr>';
  const logRows = logs.length ? logs.map((log) =>
    '<div class="clay-card p-3 rounded-2xl flex flex-wrap items-center gap-3">' + statusChip(log.result)
    + '<span class="text-xs font-bold">' + esc(log.package_name || '—') + ' · ' + esc(log.app_name || '—') + '</span>'
    + '<span class="text-[10px] font-mono text-slate-400 flex-1">' + esc(log.code || '') + '</span>'
    + '<span class="text-[10px] text-slate-400">' + esc(fmtDateTime(log.created_at)) + '</span></div>'
  ).join('') : '<div class="text-center py-6 text-slate-400 text-xs">No logs for this key</div>';

  return ok + err
    + bcorePageHead(key.label || 'Bcore Key', 'bi-key-fill', 'Key details, package/app bindings and recent decisions')
    + '<div class="glass-card p-5 mb-5">'
    + '<div class="flex flex-wrap items-center gap-3 mb-4">' + statusChip(key.status)
    + '<code id="bcore-detail-key" data-key="' + esc(key.activation_key) + '" data-shown="0" class="text-sm font-mono font-bold break-all">••••••••</code>'
    + '<button type="button" onclick="bcoreToggleReveal(\'bcore-detail-key\')" class="clay-card w-9 h-9 rounded-xl text-slate-600"><i class="bi bi-eye"></i></button>'
    + '<button type="button" onclick="bcoreCopyKey(\'bcore-detail-key\')" class="clay-card w-9 h-9 rounded-xl text-slate-600"><i class="bi bi-clipboard"></i></button></div>'
    + '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">'
    + pill('Packages', Number(key.packages || 0) + ' / ' + Number(key.max_packages || 1), 'text-slate-800')
    + pill('App names', Number(key.apps || 0) + ' / ' + Number(key.max_app_names || 1), 'text-slate-800')
    + pill('Activations', String(key.activation_count || 0), 'text-slate-800')
    + pill('Expiry', fmtDate(key.expires_at), 'text-slate-800')
    + '</div>'
    + '<div class="flex flex-wrap gap-2 mt-4">'
    + '<form method="POST" action="/bcore/keys"><input type="hidden" name="_csrf" value="' + esc(csrf) + '"><input type="hidden" name="action" value="toggle"><input type="hidden" name="key_id" value="' + Number(key.id) + '"><button class="clay-card px-4 py-2 text-xs font-bold rounded-xl"><i class="bi bi-arrow-repeat"></i> Toggle status</button></form>'
    + '<form method="POST" action="/bcore/keys" onsubmit="return confirm(\'Reset all package/app bindings for this key?\')"><input type="hidden" name="_csrf" value="' + esc(csrf) + '"><input type="hidden" name="action" value="reset_bindings"><input type="hidden" name="key_id" value="' + Number(key.id) + '"><button class="clay-card px-4 py-2 text-xs font-bold rounded-xl text-amber-600"><i class="bi bi-eraser"></i> Reset bindings</button></form>'
    + '<a href="/bcore/keys" class="clay-card px-4 py-2 text-xs font-bold rounded-xl">Back to keys</a>'
    + '</div></div>'
    + '<div class="glass-card p-5 mb-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-hdd-stack-fill text-blue-500"></i> Bindings</h3>'
    + '<div class="overflow-x-auto"><table class="tbl w-full text-left"><thead><tr class="text-[10px] uppercase text-slate-400"><th class="px-3 py-2">Package</th><th class="px-3 py-2">App name</th><th class="px-3 py-2">Cert SHA-256</th><th class="px-3 py-2">Last seen</th></tr></thead><tbody>' + bindingRows + '</tbody></table></div></div>'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-activity text-emerald-500"></i> Recent decisions</h3>' + logRows + '</div>'
    + '<script>' + KEY_JS + '</script>';
}

export function bcoreLogsPage(o) {
  const logs = o.logs || [];
  const ok = o.ok ? bcoreAlert('ok', 'Saved', esc(o.ok)) : '';
  const err = o.err ? bcoreAlert('error', 'Action failed', esc(o.err)) : '';
  const rows = logs.length ? logs.map((log) =>
    '<div class="clay-card p-3 rounded-2xl flex flex-wrap items-center gap-3">'
    + statusChip(log.result)
    + '<div class="flex-1 min-w-0"><p class="text-xs font-bold text-slate-800 truncate">' + esc(log.package_name || 'unknown') + ' · ' + esc(log.app_name || 'unknown') + '</p>'
    + '<p class="text-[10px] text-slate-400 font-mono truncate">' + esc(log.code || '') + ' · ' + esc(log.key_hint || '') + ' · ' + esc(log.cert_sha256 || '') + '</p></div>'
    + '<span class="text-[10px] text-slate-400">' + esc(fmtDateTime(log.created_at)) + '</span></div>'
  ).join('') : '<div class="glass-card p-8 text-center text-slate-400"><i class="bi bi-inbox text-4xl mb-2 opacity-40"></i><p class="text-sm">No activation logs yet</p></div>';

  return ok + err
    + bcorePageHead('Activation Logs', 'bi-activity', 'Bcore/1 activation decisions, package/app identity and failure codes')
    + '<div class="glass-card p-4 mb-5"><form method="GET" action="/bcore/logs" class="flex flex-wrap items-end gap-3">'
    + '<div><label class="block text-[10px] font-extrabold text-slate-400 uppercase mb-1">Result</label><select name="result" class="clay-card custom-select px-4 py-2.5 text-sm rounded-xl"><option value="ALL"' + (o.result === 'ALL' ? ' selected' : '') + '>All</option><option value="ALLOW"' + (o.result === 'ALLOW' ? ' selected' : '') + '>Allow</option><option value="DENY"' + (o.result === 'DENY' ? ' selected' : '') + '>Deny</option></select></div>'
    + '<button class="btn-premium px-5 py-2.5 rounded-xl text-xs font-bold"><i class="bi bi-search"></i> Filter</button>'
    + '<span class="text-[10px] text-slate-400">Showing latest ' + Number(logs.length) + ' entries</span>'
    + '</form></div>'
    + '<div class="space-y-2">' + rows + '</div>';
}

export function bcoreServerPage(o) {
  const data = o.data || {};
  const settings = data.settings || {};
  const server = data.server || {};
  const stats = data.stats || {};
  const csrf = o.csrf || '';
  const enabled = settings.server_enabled === '1';
  const keyReady = !!server.key_id;
  const ok = o.ok === 'keys'
    ? bcoreAlert('ok', 'New Bcore crypto keyring generated', 'The public keys below are live at <code>/bcore/v1/status</code>. Unpinned native clients pick them up automatically; pinned clients need a rebuild.')
    : o.ok ? bcoreAlert('ok', 'Server settings saved', 'Bcore activation server is now ' + (enabled ? 'ONLINE' : 'OFFLINE') + '.') : '';
  const err = o.err ? bcoreAlert('error', 'Action failed', esc(o.err)) : '';

  const endpoints = [
    ['GET', '/bcore/v1/status', 'Public X25519 + Ed25519 key status'],
    ['POST', '/bcore/v1/activate', 'Encrypted activation request → signed double-layer response'],
  ];
  const endpointRows = endpoints.map(([method, path, desc]) =>
    '<div class="clay-card p-3 rounded-2xl flex flex-wrap items-center gap-2"><span class="text-[10px] font-extrabold px-2 py-1 rounded-lg ' + (method === 'GET' ? 'bg-emerald-50 text-emerald-600' : 'bg-blue-50 text-blue-600') + '">' + method + '</span><code class="text-xs font-mono font-bold text-slate-700 flex-1 break-all">' + esc(path) + '</code><span class="text-[10px] text-slate-400">' + esc(desc) + '</span></div>'
  ).join('');

  return ok + err
    + bcorePageHead('Server & Crypto', 'bi-hdd-network-fill', 'Bcore/1 kill switch, X25519 envelope key, Ed25519 response signing key')
    + '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">'
    + pill('Activation server', enabled ? 'ONLINE' : 'OFFLINE', enabled ? 'text-emerald-600' : 'text-red-600')
    + pill('Envelope', keyReady ? 'X25519 ready' : 'Missing key', keyReady ? 'text-emerald-600' : 'text-amber-600')
    + pill('Signing', keyReady ? 'Ed25519 ready' : 'Missing key', keyReady ? 'text-emerald-600' : 'text-amber-600')
    + pill('Keys / activations', Number(stats.total || 0) + ' / ' + Number(stats.activations || 0), 'text-slate-800')
    + '</div>'
    + '<div class="grid lg:grid-cols-2 gap-4 mb-5">'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-toggles text-violet-500"></i> Kill switch</h3>'
    + '<form method="POST" action="/bcore/server" class="space-y-3"><input type="hidden" name="_csrf" value="' + esc(csrf) + '"><input type="hidden" name="action" value="save">'
    + '<label class="clay-card p-4 rounded-2xl flex items-center gap-3 cursor-pointer"><input type="checkbox" name="server_enabled" value="1" ' + (enabled ? 'checked' : '') + ' class="w-6 h-6" style="accent-color:#7c3aed"><span class="text-sm font-black flex-1">Bcore activation decisions enabled</span><span class="text-[10px] font-extrabold ' + (enabled ? 'text-emerald-600' : 'text-red-600') + '">' + (enabled ? 'ON' : 'OFF') + '</span></label>'
    + '<div><label class="block text-xs font-extrabold text-slate-500 uppercase mb-2">Maintenance message</label><input name="maintenance_message" value="' + esc(settings.maintenance_message || '') + '" maxlength="300" class="w-full clay-card px-4 py-3 text-sm rounded-2xl"></div>'
    + '<p class="text-[11px] text-slate-500">OFF immediately denies every Bcore activation. The panel stays available.</p>'
    + '<button class="btn-premium w-full py-3 rounded-xl text-xs font-bold uppercase">Save server status</button></form></div>'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-shield-lock-fill text-violet-500"></i> Crypto keyring</h3>'
    + '<div class="space-y-2 text-xs text-slate-600">'
    + '<p><b>Key ID:</b> ' + esc(server.key_id || 'not generated') + '</p>'
    + '<p><b>Algorithm:</b> X25519 box + Ed25519 signature + XSalsa20-Poly1305</p>'
    + '<p><b>Created:</b> ' + esc(fmtDate(server.created_at)) + '</p>'
    + '</div>'
    + '<div class="clay-card p-3 rounded-2xl mt-3"><p class="text-[10px] font-extrabold text-slate-400 uppercase">X25519 public key</p><code class="text-[10px] font-mono break-all">' + esc(server.public_key || '—') + '</code></div>'
    + '<div class="clay-card p-3 rounded-2xl mt-2"><p class="text-[10px] font-extrabold text-slate-400 uppercase">Ed25519 signing public key</p><code class="text-[10px] font-mono break-all">' + esc(server.sign_public_key || '—') + '</code></div>'
    + '<form method="POST" action="/bcore/server" onsubmit="return confirm(\'Generate a new X25519 + Ed25519 Bcore keyring and retire the old one?\')" class="mt-3"><input type="hidden" name="_csrf" value="' + esc(csrf) + '"><input type="hidden" name="action" value="generate_keys"><button class="btn-premium w-full py-3 rounded-xl text-xs font-bold uppercase"><i class="bi bi-arrow-repeat mr-1"></i> ' + (keyReady ? 'Rotate Bcore keys' : 'Generate Bcore keys') + '</button></form>'
    + '<p class="text-[10px] text-slate-400 mt-2">Unpinned clients fetch the public keys from <code>/bcore/v1/status</code> over TLS on every activation. For strict pinning, place these values in <code>bcore_config.h</code> and rebuild.</p>'
    + '</div></div>'
    + '<div class="glass-card p-5 mb-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-terminal text-blue-500"></i> Bcore/1 endpoints</h3><div class="space-y-2">' + endpointRows + '</div></div>'
    + '<div class="glass-card p-5"><h3 class="font-bold text-slate-800 mb-3"><i class="bi bi-code-slash text-violet-500"></i> Native pin block</h3>'
    + '<p class="text-xs text-slate-600 mb-3">Optional. Leave blank to trust the TLS-delivered status key. Paste both public values into <code>Bcore-Sdk/src/main/cpp/activation/bcore_config.h</code>.</p>'
    + '<pre class="clay-card p-4 rounded-2xl text-[10px] leading-relaxed overflow-x-auto"><code>#define BCORE_PINNED_SERVER_PUBLIC_KEY "' + esc(server.public_key || '') + '"\n#define BCORE_PINNED_SIGNING_PUBLIC_KEY "' + esc(server.sign_public_key || '') + '"</code></pre>'
    + '<button type="button" onclick="bcoreCopy(\'#define BCORE_PINNED_SERVER_PUBLIC_KEY &quot;' + esc(server.public_key || '') + '&quot;\\n#define BCORE_PINNED_SIGNING_PUBLIC_KEY &quot;' + esc(server.sign_public_key || '') + '&quot;\')" class="clay-card px-4 py-2 mt-3 text-xs font-bold rounded-xl"><i class="bi bi-clipboard"></i> Copy pin block</button>'
    + '<p class="text-[10px] text-slate-400 mt-2">Response protection: Ed25519 signature is verified before the NaCl box is opened; the inner payload is then decrypted with the random <code>sk</code> and validated as exact canonical JSON.</p>'
    + '</div>'
    + '<script>' + KEY_JS + '</script>';
}
