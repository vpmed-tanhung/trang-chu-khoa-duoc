'use strict';

const APP_VERSION = '2026.12.10.1';
const NAVIGATION_CACHE_RECOVERY_BUILD = '2026.11.18.82';
const CLINICAL_DATA_VERSION = 'sha256-44a28a13708ac571934c11ee';
const APP_SHELL_CACHE = `vpmed-shell-${APP_VERSION}`;
const RUNTIME_CACHE = `vpmed-runtime-${APP_VERSION}`;
const CLINICAL_WEB_CACHE_PREFIX = 'vpmed-clinical-web-';
const CLINICAL_INSTALLED_CACHE_PREFIX = 'vpmed-clinical-installed-';
const META_CACHE = 'vpmed-metadata';
const DATA_VERSION_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const VERSION_URL = new URL('assets/app-version.json', self.registration.scope).href;
const STORED_DATA_VERSION_URL = new URL('__vpmed_data_version__', self.registration.scope).href;
const STORED_INSTALLED_DATA_VERSION_URL = new URL('__vpmed_installed_data_version__', self.registration.scope).href;

const APP_SHELL = [
  './',
  './index.html',
  './xem-pdf.html',
  './cap-nhat-du-lieu.html',
  './cong-cu-duoc-lam-sang.html',
  './petct-dose-tool.html',
  './phieu-danh-gia.html',
  './tai-khoan.html',
  './manifest.json',
  './assets/style.css?v=20261121-navbar-fit',
  './assets/disclaimer-gate.css?v=20260822-disclaimer-gate-v1',
  './assets/vpmed-access.css?v=20261118-public-layout',
  './assets/responsive-polish.css?v=20261210-mobile-viewport',
  './assets/platform-shell.css?v=20261201-shared-header',
  './assets/navy-theme.css?v=20260828-original-colors-pulse-v2',
  './assets/vpmed-access.js?v=20261118-guest-logout',
  './assets/vpmed-access.js?v=20261210-mobile-pdf',
  './assets/platform-shell.js?v=20261210-mobile-pdf',
  './assets/pharmacy-library.css?v=20261202-bulletin-sync',
  './assets/pharmacy-library.js?v=20261210-mobile-pdf',
  './assets/pharmacy-pdf.js?v=20261210-mobile-pdf',
  './assets/pharmacy-home.js?v=20261201-portal',
  './assets/pharmacy-home.css?v=20261201-shared-header',
  './assets/pharmacy-admin-guard.js?v=20261117-permissions-v1',
  './assets/disclaimer-gate.js?v=20260822-disclaimer-gate-v1',
  './assets/update-notifier.js?v=20261118-major-only',
  './assets/logo-vpmed.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './assets/app-version.json',
  './assets/vpmed-tool-entry.js?v=20261118-tool-access',
  './cap-cuu-phan-ve.html?v=20261118-tool-access'
];
const OLD_PDF_SHELL_SCRIPTS = [
  './assets/pharmacy-library.js?v=20261118-public-guides',
  './assets/pharmacy-library.js?v=20261120-pdf-tab',
  './assets/pharmacy-library.js?v=20261120-pdf-recovery'
];

const CLINICAL_PATH_PATTERN = /(?:^|\/)(?:data|sources)\/|\/assets\/(?:.*(?:data|database|profile|medicine|alert|icd10|disease|contra|renal|infusion|clinical|dosing|interaction|antibiotic|pharmacovigilance|pregnancy|hepatotoxicity|injectable|stock|source).*)\.(?:js|json|csv)$/i;
const ADVISORY_FEED_PATH_PATTERN = /\/assets\/pharmacovigilance_auto(?:\.json|_data\.js)$/;
const AUTH_PATH_PATTERN = /(?:supabase|auth|token|session|login|logout)/i;
let currentDataVersion = '';
let currentInstalledDataVersion = '';
let dataVersionHydrationPromise = null;
let installedDataVersionHydrationPromise = null;
const dataVersionCheckPromises = {web: null, installed: null};
const pendingDataVersionNotifications = {web: false, installed: false};
const lastDataVersionCheckAt = {web: 0, installed: 0};
const clientModes = new Map();

const OFFLINE_PAGE = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Không có kết nối — VPMED</title></head>
<body style="font-family:system-ui,sans-serif;background:#f6f8fb;color:#15384f;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center">
<main><h1 style="font-size:22px">Không có kết nối mạng</h1>
<p>Trang này chưa được lưu trên thiết bị. Hãy kết nối mạng rồi thử lại.</p>
<a href="./index.html" style="color:#075f9f;font-weight:800">Về trang chủ ngoại tuyến</a></main></body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_SHELL_CACHE);
    const previousPdfScripts = await Promise.all(OLD_PDF_SHELL_SCRIPTS.map((path) =>
      cache.match(new URL(path, self.registration.scope).href)
    ));
    const requests = APP_SHELL.map((path) =>
      new Request(new URL(path, self.registration.scope), {cache: 'reload'})
    );
    await cache.addAll(requests);

    // Activate silently after replacing a cached PDF viewer that could open a blocked popup.
    if (APP_VERSION === NAVIGATION_CACHE_RECOVERY_BUILD || previousPdfScripts.some(Boolean)) {
      await self.skipWaiting();
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(APP_SHELL_CACHE);
    await Promise.all(OLD_PDF_SHELL_SCRIPTS.map((path) =>
      shell.delete(new URL(path, self.registration.scope).href)
    ));
    const names = await caches.keys();
    await Promise.all(names.map((name) => {
      const isOldShell = name.startsWith('vpmed-shell-') && name !== APP_SHELL_CACHE;
      const isOldRuntime = name.startsWith('vpmed-runtime-') && name !== RUNTIME_CACHE;
      return isOldShell || isOldRuntime ? caches.delete(name) : Promise.resolve(false);
    }));
    await checkDataVersion({notify: false, force: true, clientMode: 'web'});
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const message = event.data || {};
  const clientMode = normalizeClientMode(message.clientMode);
  if (message.type === 'SKIP_WAITING') self.skipWaiting();
  if (message.type === 'REGISTER_CLIENT_MODE' && event.source?.id) {
    clientModes.set(event.source.id, clientMode);
  }
  if (message.type === 'CHECK_DATA_VERSION') {
    event.waitUntil(checkDataVersion({notify: true, force: true, clientMode}));
  }
  if (message.type === 'APPLY_DATA_VERSION' && clientMode === 'installed') {
    event.waitUntil(applyInstalledDataVersion(String(message.version || ''), event.source));
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (AUTH_PATH_PATTERN.test(url.pathname)) return;

  if (url.href === VERSION_URL || url.pathname.endsWith('/assets/app-version.json')) {
    event.respondWith(resolveClientMode(event, url).then((clientMode) => networkOnlyVersioned(request, clientMode)));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (isAppShellRequest(request, url)) {
    event.respondWith(cacheFirst(request, APP_SHELL_CACHE));
    return;
  }
  if (ADVISORY_FEED_PATH_PATTERN.test(url.pathname)) {
    event.respondWith(networkFirstRuntime(request, {fresh: true}));
    return;
  }
  if (CLINICAL_PATH_PATTERN.test(url.pathname)) {
    event.respondWith(resolveClientMode(event, url).then((clientMode) => clientMode === 'installed'
      ? cacheFirstInstalledClinical(request)
      : networkFirstClinical(request)));
    return;
  }
  event.respondWith(networkFirstRuntime(request));
});

function normalizeClientMode(value) {
  return value === 'installed' ? 'installed' : 'web';
}

async function resolveClientMode(event, url) {
  if (url.searchParams.get('vpmed_client') === 'installed') return 'installed';
  if (clientModes.has(event.clientId)) return normalizeClientMode(clientModes.get(event.clientId));
  if (event.clientId && typeof self.clients.get === 'function') {
    const client = await self.clients.get(event.clientId).catch(() => null);
    if (client?.url) {
      const mode = new URL(client.url).searchParams.get('vpmed_app') === 'installed' ? 'installed' : 'web';
      clientModes.set(event.clientId, mode);
      return mode;
    }
  }
  return 'web';
}

function isAppShellRequest(request, url) {
  const candidates = APP_SHELL.map((item) => new URL(item, self.registration.scope));
  return candidates.some((candidate) => candidate.pathname === url.pathname) ||
    (request.mode === 'navigate' && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')));
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const fallback = await cache.match(request, {ignoreSearch: true});
    if (fallback) return fallback;
    throw error;
  }
}

async function networkOnlyVersioned(request, clientMode = 'web') {
  const response = await fetch(new Request(request, {cache: 'no-store'}));
  if (response.ok) {
    const clone = response.clone();
    const payload = await clone.json().catch(() => null);
    const dataVersion = payload?.clinicalDataVersion || payload?.version;
    if (dataVersion) await observeServerDataVersion(String(dataVersion), clientMode);
  }
  return response;
}

async function observeServerDataVersion(version, clientMode) {
  clientMode = normalizeClientMode(clientMode);
  lastDataVersionCheckAt[clientMode] = Date.now();
  if (clientMode === 'installed') {
    await hydrateInstalledDataVersion();
    if (version !== currentInstalledDataVersion) await applyInstalledDataVersion(version);
    return version;
  }
  await hydrateDataVersion();
  if (version !== currentDataVersion) await switchClinicalVersion(version, true);
  return version;
}

async function fetchServerDataVersion() {
  const response = await fetch(`${VERSION_URL}?sw-check=${Date.now()}`, {cache: 'no-store'});
  if (!response.ok) throw new Error(`Version HTTP ${response.status}`);
  const payload = await response.json();
  const version = payload?.clinicalDataVersion || payload?.version;
  if (!version) throw new Error('Version payload is invalid');
  return String(version);
}

async function hydrateDataVersion() {
  if (currentDataVersion) return currentDataVersion;
  if (!dataVersionHydrationPromise) {
    dataVersionHydrationPromise = readStoredDataVersion()
      .then((storedVersion) => {
        currentDataVersion = storedVersion || CLINICAL_DATA_VERSION;
        return currentDataVersion;
      })
      .catch(() => {
        currentDataVersion = CLINICAL_DATA_VERSION;
        return currentDataVersion;
      });
  }
  return dataVersionHydrationPromise;
}

async function hydrateInstalledDataVersion() {
  if (currentInstalledDataVersion) return currentInstalledDataVersion;
  if (!installedDataVersionHydrationPromise) {
    installedDataVersionHydrationPromise = readStoredDataVersion(STORED_INSTALLED_DATA_VERSION_URL)
      .then((storedVersion) => {
        currentInstalledDataVersion = storedVersion || CLINICAL_DATA_VERSION;
        return currentInstalledDataVersion;
      })
      .catch(() => {
        currentInstalledDataVersion = CLINICAL_DATA_VERSION;
        return currentInstalledDataVersion;
      });
  }
  return installedDataVersionHydrationPromise;
}

async function checkDataVersion({notify = true, force = false, clientMode = 'web'} = {}) {
  clientMode = normalizeClientMode(clientMode);
  const currentVersion = clientMode === 'installed'
    ? await hydrateInstalledDataVersion()
    : await hydrateDataVersion();
  pendingDataVersionNotifications[clientMode] = pendingDataVersionNotifications[clientMode] || notify;
  if (dataVersionCheckPromises[clientMode]) return dataVersionCheckPromises[clientMode];
  if (!force && Date.now() - lastDataVersionCheckAt[clientMode] < DATA_VERSION_CHECK_INTERVAL_MS) {
    pendingDataVersionNotifications[clientMode] = false;
    return currentVersion;
  }

  lastDataVersionCheckAt[clientMode] = Date.now();
  dataVersionCheckPromises[clientMode] = (async () => {
    try {
      const version = await fetchServerDataVersion();
      const shouldNotify = pendingDataVersionNotifications[clientMode];
      if (clientMode === 'installed') {
        if (version !== currentInstalledDataVersion) await applyInstalledDataVersion(version);
      } else if (version !== currentDataVersion) {
        await switchClinicalVersion(version, shouldNotify);
      }
      return version;
    } catch (error) {
      return currentVersion;
    } finally {
      pendingDataVersionNotifications[clientMode] = false;
      dataVersionCheckPromises[clientMode] = null;
    }
  })();
  return dataVersionCheckPromises[clientMode];
}

async function switchClinicalVersion(version, notify) {
  const previousVersion = currentDataVersion;
  currentDataVersion = version;
  await storeDataVersion(STORED_DATA_VERSION_URL, currentDataVersion);
  const keep = `${CLINICAL_WEB_CACHE_PREFIX}${currentDataVersion}`;
  const names = await caches.keys();
  await Promise.all(names.map((name) => name.startsWith(CLINICAL_WEB_CACHE_PREFIX) && name !== keep ? caches.delete(name) : Promise.resolve(false)));
  if (notify) await notifyClients({type: 'VPMED_DATA_VERSION_CHANGED', targetMode: 'web', previousVersion, version: currentDataVersion});
}

async function applyInstalledDataVersion(version, source) {
  version = String(version || '').trim();
  if (!/^[0-9A-Za-z._-]{1,80}$/.test(version)) return false;
  const previousVersion = await hydrateInstalledDataVersion();
  if (version === previousVersion) return true;
  currentInstalledDataVersion = version;
  await storeDataVersion(STORED_INSTALLED_DATA_VERSION_URL, currentInstalledDataVersion);
  const keep = `${CLINICAL_INSTALLED_CACHE_PREFIX}${currentInstalledDataVersion}`;
  const names = await caches.keys();
  await Promise.all(names.map((name) => name.startsWith(CLINICAL_INSTALLED_CACHE_PREFIX) && name !== keep ? caches.delete(name) : Promise.resolve(false)));
  const message = {
    type: 'VPMED_DATA_VERSION_APPLIED',
    targetMode: 'installed',
    previousVersion,
    version: currentInstalledDataVersion
  };
  if (source) source.postMessage(message);
  else await notifyClients(message);
  return true;
}

async function readStoredDataVersion(storageUrl = STORED_DATA_VERSION_URL) {
  const cache = await caches.open(META_CACHE);
  const response = await cache.match(storageUrl);
  return response ? String(await response.text()).trim() : '';
}

async function storeDataVersion(storageUrl, version) {
  const cache = await caches.open(META_CACHE);
  await cache.put(storageUrl, new Response(version, {
    headers: {'Content-Type': 'text/plain;charset=utf-8'}
  }));
}

async function networkFirstClinical(request) {
  await checkDataVersion({notify: true, clientMode: 'web'});
  const cacheName = `${CLINICAL_WEB_CACHE_PREFIX}${currentDataVersion}`;
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(new Request(request, {cache: 'no-store'}));
    if (!response.ok) throw new Error(`Clinical HTTP ${response.status}`);
    const stored = withCacheMetadata(response.clone(), currentDataVersion);
    await cache.put(request, stored);
    return response;
  } catch (error) {
    const cached = await cache.match(request, {ignoreSearch: true});
    if (!cached) throw error;
    await notifyClients({
      type: 'VPMED_OFFLINE_DATA_FALLBACK',
      url: request.url,
      version: cached.headers.get('X-VPMED-Data-Version') || currentDataVersion,
      cachedAt: cached.headers.get('X-VPMED-Cached-At') || ''
    });
    return cached;
  }
}

async function cacheFirstInstalledClinical(request) {
  await hydrateInstalledDataVersion();
  const cacheName = `${CLINICAL_INSTALLED_CACHE_PREFIX}${currentInstalledDataVersion}`;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(new Request(request, {cache: 'no-store'}));
    if (!response.ok) throw new Error(`Clinical HTTP ${response.status}`);
    const stored = withCacheMetadata(response.clone(), currentInstalledDataVersion);
    await cache.put(request, stored);
    return response;
  } catch (error) {
    const fallback = await cache.match(request, {ignoreSearch: true});
    if (!fallback) throw error;
    await notifyClients({
      type: 'VPMED_OFFLINE_DATA_FALLBACK',
      targetMode: 'installed',
      url: request.url,
      version: fallback.headers.get('X-VPMED-Data-Version') || currentInstalledDataVersion,
      cachedAt: fallback.headers.get('X-VPMED-Cached-At') || ''
    });
    return fallback;
  }
}

function withCacheMetadata(response, version) {
  const headers = new Headers(response.headers);
  headers.set('X-VPMED-Data-Version', version);
  headers.set('X-VPMED-Cached-At', new Date().toISOString());
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function networkFirstNavigation(request) {
  const url = new URL(request.url);
  const updateRequested = Boolean(url.searchParams.get('vpmed_update'));
  const isInstalled = url.searchParams.get('vpmed_app') === 'installed';
  const shell = await caches.open(APP_SHELL_CACHE);
  const runtime = await caches.open(RUNTIME_CACHE);

  // Ứng dụng đã cài tiếp tục dùng bản lưu. Trình duyệt kiểm tra HTML khi người dùng mở trang.
  if (isInstalled && !updateRequested) {
    const cachedShellPage = await shell.match(request, {ignoreSearch: true});
    if (cachedShellPage) return cachedShellPage;
    const cachedRuntimePage = await runtime.match(request, {ignoreSearch: true});
    if (cachedRuntimePage) return cachedRuntimePage;
  }

  try {
    const response = await fetch(new Request(request, {
      cache: updateRequested ? 'reload' : 'no-cache'
    }));
    if (response.ok) await runtime.put(request, response.clone());
    return response;
  } catch (error) {
    const exact = await runtime.match(request, {ignoreSearch: true});
    if (exact) return exact;
    const cachedShellPage = await shell.match(request, {ignoreSearch: true});
    if (cachedShellPage) return cachedShellPage;
    const scopePath = new URL('./', self.registration.scope).pathname;
    const isHome = url.pathname === scopePath || url.pathname === `${scopePath}index.html`;
    if (isHome) {
      const index = await shell.match('./index.html', {ignoreSearch: true});
      if (index) return index;
    }
    return new Response(OFFLINE_PAGE, {
      status: 503,
      headers: {'Content-Type': 'text/html; charset=utf-8'}
    });
  }
}

async function networkFirstRuntime(request, {fresh = false} = {}) {
  const cache = await caches.open(RUNTIME_CACHE);
  const url = new URL(request.url);
  const cacheKey = fresh ? url.origin + url.pathname : request;
  try {
    const response = await fetch(fresh ? new Request(request, {cache: 'no-store'}) : request);
    if (fresh && !response.ok) throw new Error(`Advisory HTTP ${response.status}`);
    if (response.ok) await cache.put(cacheKey, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKey, {ignoreSearch: true});
    if (cached) return cached;
    throw error;
  }
}

async function notifyClients(message) {
  const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
  clients.forEach((client) => client.postMessage(message));
}
