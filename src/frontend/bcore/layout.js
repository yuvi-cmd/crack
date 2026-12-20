// Dedicated Bcore console shell. It intentionally has its own sidebar and a
// first-class "Back to Main Panel" button so the MAK SDK panel remains intact.

import {
  BASE_JS,
  CMDK_BTN,
  CSS,
  MODE_BTN,
  MODE_EARLY,
  PAL_SHELL,
  accentStyle,
  esc,
  navClass,
  sideLabel,
} from '../ui.js';
import { assetHead, assetTail } from '../asset-head.js';

export function bcoreLayout(o) {
  const { title, route, username, panelCode, panelName, content } = o;
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
    + '<title>' + esc(title) + ' - Bcore - ' + esc(panelName) + '</title>'
    + assetHead()
    + '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">'
    + '<style>' + CSS + '</style>' + assetTail() + MODE_EARLY + '</head>'
    + '<body class="flex h-screen overflow-hidden relative" data-theme="violet">'
    + '<div class="droplet drop-1"></div><div class="droplet drop-2"></div><div class="droplet drop-3"></div><div class="droplet drop-4"></div><div class="droplet drop-5"></div><div class="droplet drop-6"></div><div class="droplet drop-7"></div><div class="droplet drop-8"></div>'
    + '<div id="sidebar-overlay" onclick="toggleSidebar()" class="fixed inset-0 bg-slate-900/20 backdrop-blur-sm z-40 hidden md:hidden"></div>'
    + '<aside id="sidebar" class="w-[264px] shrink-0 glass-sidebar flex flex-col absolute inset-y-0 left-0 transform -translate-x-full md:relative md:translate-x-0 transition-transform duration-300 z-50">'
    + '<div class="px-5 pt-6 pb-5"><div class="flex items-center gap-3">'
    + '<div class="w-10 h-10 shrink-0 rounded-xl avatar-premium text-white flex items-center justify-center text-lg shadow"><i class="bi bi-shield-lock-fill"></i></div>'
    + '<div class="flex-1 min-w-0"><p class="truncate text-[15px] font-extrabold tracking-tight" style="color:var(--ink)">Bcore Console</p>'
    + '<p class="font-mono text-[11px] truncate" style="color:var(--muted)">' + esc(panelCode) + ' · BCORE/1</p></div>'
    + '<button onclick="toggleSidebar()" class="md:hidden text-2xl" style="color:var(--muted)" aria-label="Close menu"><i class="bi bi-x-lg"></i></button></div></div>'
    + '<nav class="flex-1 px-3 pb-4 overflow-y-auto" aria-label="Bcore">'
    + '<a href="/dashboard" class="back-link"><i class="bi bi-arrow-left-short text-2xl"></i><span>Back to Main Panel</span></a>'
    + sideLabel('Bcore Activation')
    + '<a href="/bcore" class="' + navClass('bcore', route) + '"><i class="bi bi-speedometer2 text-lg w-6 text-center"></i> Bcore Dashboard</a>'
    + '<a href="/bcore/generate" class="' + navClass('bcore/generate', route) + '"><i class="bi bi-key-fill text-lg w-6 text-center"></i> Generate Bcore Key</a>'
    + '<a href="/bcore/keys" class="' + navClass('bcore/keys', route) + '"><i class="bi bi-view-list text-lg w-6 text-center"></i> Bcore Keys</a>'
    + '<a href="/bcore/logs" class="' + navClass('bcore/logs', route) + '"><i class="bi bi-activity text-lg w-6 text-center"></i> Activation Logs</a>'
    + sideLabel('Service')
    + '<a href="/bcore/server" class="' + navClass('bcore/server', route) + '"><i class="bi bi-hdd-network-fill text-lg w-6 text-center"></i> Server &amp; Crypto</a>'
    + '<a href="/sdk" class="' + navClass('bcore/sdk', route) + '"><i class="bi bi-boxes text-lg w-6 text-center"></i> SDK / MAK Panel</a>'
    + '</nav><div class="p-3"><div class="clay-card rounded-xl p-3 flex items-center gap-2.5"><span class="status-dot"></span><div class="min-w-0"><p class="text-xs font-bold" style="color:var(--ink)">Bcore activation</p><p class="text-[11px] truncate" style="color:var(--muted)">X25519 box + Ed25519</p></div></div></div></aside>'
    + '<div class="flex-1 flex flex-col h-screen overflow-y-auto relative w-full z-10">'
    + '<header class="glass-header sticky top-0 z-30"><div class="flex items-center gap-3 px-4 lg:px-8 h-16">'
    + '<button onclick="toggleSidebar()" class="md:hidden mode-btn" aria-label="Open menu"><i class="bi bi-list text-xl"></i></button>'
    + '<div class="min-w-0"><p class="font-mono text-[11px] truncate" style="color:var(--muted)">Bcore Console <span style="color:var(--faint)">/</span> ' + esc(panelCode) + '</p>'
    + '<h1 class="truncate text-base md:text-lg font-extrabold tracking-tight" style="color:var(--ink)">' + esc(title) + '</h1></div>'
    + '<div class="ml-auto hidden md:inline-flex items-center gap-2"><span class="live-pill"><span class="status-dot"></span>Live</span></div><div class="ml-auto md:ml-0 flex items-center gap-2">' + CMDK_BTN + MODE_BTN
    + '<div class="hidden sm:flex flex-col items-end mr-1"><span class="text-sm font-bold" style="color:var(--ink)">' + esc(username) + '</span><span class="text-[10px] font-extrabold tracking-widest uppercase" style="color:var(--p1)">OWNER</span></div>'
    + '<div class="relative group"><div class="w-10 h-10 rounded-xl avatar-premium text-white flex items-center justify-center font-bold text-base cursor-pointer">' + esc(String(username || 'A').substring(0, 1).toUpperCase()) + '</div>'
    + '<div class="absolute right-0 mt-3 w-52 rounded-xl overflow-hidden bg-white border border-slate-200 shadow-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all"><div class="p-3"><a href="/logout" class="flex items-center gap-3 px-4 py-2.5 text-sm text-red-500 hover:bg-red-50 rounded-xl font-medium"><i class="bi bi-box-arrow-right"></i> Sign Out</a></div></div>'
    + '</div></div></div></header>'
    + '<main class="p-4 md:p-8 pb-20 relative z-10"><div class="mx-auto w-full max-w-6xl">' + content + '</div></main></div>'
    + PAL_SHELL + '<script>window.PGS=[["Back to main panel","/dashboard","bi-arrow-left-short"],["Bcore dashboard","/bcore","bi-speedometer2"],["Generate Bcore key","/bcore/generate","bi-key-fill"],["Bcore keys","/bcore/keys","bi-view-list"],["Activation logs","/bcore/logs","bi-activity"],["Bcore server","/bcore/server","bi-hdd-network-fill"],["SDK / MAK panel","/sdk","bi-boxes"]];</script>'
    + '<script>' + BASE_JS + '</script></body></html>';
}

export function bcorePageHead(title, icon, sub) {
  return '<div class="pagehead"><div class="ph-ic"><i class="bi ' + icon + '"></i></div><div class="flex-1 min-w-0"><h1 class="truncate">' + esc(title) + '</h1><p class="truncate">' + esc(sub) + '</p></div></div>';
}

export function bcoreAlert(kind, title, message) {
  const tone = kind === 'ok' ? ['#10b981', 'emerald'] : kind === 'warn' ? ['#f59e0b', 'amber'] : ['#ef4444', 'red'];
  return '<div class="glass-card p-4 mb-4" style="border-left:4px solid ' + tone[0] + '"><p class="text-xs font-bold text-' + tone[1] + '-700"><i class="bi bi-exclamation-circle-fill mr-1"></i> ' + esc(title) + '</p><p class="text-[11px] text-slate-600 mt-1">' + message + '</p></div>';
}

export { accentStyle };
