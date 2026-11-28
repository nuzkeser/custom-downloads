/**
 * Core download routing controller supporting both:
 *  - Chromium MV3 (`downloads.onDeterminingFilename`)
 *  - Firefox WebExtensions (`downloads.onCreated` + `downloads.onChanged` re-routing)
 */

import { detectRoutingEngine, getBrowserApi } from "../shared/browser-api.js";
import { resolveDownloadRoute } from "../shared/matcher.js";
import {
  STORAGE_KEYS,
  appendHistoryEntry,
  initializeStorage,
  loadConfig,
} from "../shared/storage.js";

const REDOWNLOAD_GUARD_TTL_MS = 20_000;
const SESSION_STATE_KEY = "cd_session_router_state";
const MAX_TRACKED_IDS = 100;

function isHttpUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isDataUrl(url) {
  return typeof url === "string" && /^data:/i.test(url.trim());
}

function normalizePathSlashes(value = "") {
  return String(value).replace(/\\/g, "/");
}

/**
 * Create a self-contained router instance bound to a WebExtension API object.
 * Designing this as a factory makes both Chromium and Firefox paths 100% unit-testable.
 */
export function createDownloadRouter(api = getBrowserApi()) {
  const engine = detectRoutingEngine(api);
  let cachedConfig = null;

  // In-memory mirrors (also persisted to storage.session so MV3 event-page stop/wake keeps state)
  const ownDownloadIds = new Set();
  const handledDownloadIds = new Set();
  const inFlightDownloadIds = new Set();
  // Map<string, number> mapping `${url}::${targetFilename}` -> expiry timestamp
  const pendingRedownloads = new Map();
  let sessionHydrated = false;

  async function hydrateSessionState() {
    if (sessionHydrated) return;
    sessionHydrated = true;
    const sessionApi = api?.storage?.session;
    if (!sessionApi?.get) return;
    try {
      const data = await sessionApi.get(SESSION_STATE_KEY);
      const saved = data?.[SESSION_STATE_KEY];
      if (!saved || typeof saved !== "object") return;
      for (const id of saved.ownIds || []) ownDownloadIds.add(id);
      for (const id of saved.handledIds || []) handledDownloadIds.add(id);
    } catch {
      // Ignore if storage.session is unavailable
    }
  }

  function persistSessionState() {
    const sessionApi = api?.storage?.session;
    if (!sessionApi?.set) return;
    try {
      const ownIds = Array.from(ownDownloadIds).slice(-MAX_TRACKED_IDS);
      const handledIds = Array.from(handledDownloadIds).slice(-MAX_TRACKED_IDS);
      const res = sessionApi.set({
        [SESSION_STATE_KEY]: { ownIds, handledIds },
      });
      if (res && typeof res.catch === "function") res.catch(() => {});
    } catch {
      // Non-critical
    }
  }

  function markOwnDownload(id) {
    if (typeof id !== "number") return;
    ownDownloadIds.add(id);
    handledDownloadIds.add(id);
    persistSessionState();
  }

  function markHandledDownload(id) {
    if (typeof id !== "number") return;
    handledDownloadIds.add(id);
    persistSessionState();
  }

  function prunePendingRedownloads(now = Date.now()) {
    for (const [key, expiresAt] of pendingRedownloads.entries()) {
      if (expiresAt <= now) {
        pendingRedownloads.delete(key);
      }
    }
  }

  async function getConfig() {
    if (cachedConfig) return cachedConfig;
    cachedConfig = await loadConfig(api);
    return cachedConfig;
  }

  async function updateBadge(enabled) {
    const actionApi = api?.action || api?.browserAction;
    if (!actionApi?.setBadgeText) return;
    try {
      await actionApi.setBadgeText({ text: enabled ? "" : "OFF" });
      if (!enabled && actionApi.setBadgeBackgroundColor) {
        await actionApi.setBadgeBackgroundColor({ color: "#64748b" });
      }
    } catch {
      // Non-critical UI badge failure
    }
  }

  async function recordRouteHistory(config, downloadItem, route, extra = {}) {
    if (!config.settings.recordHistory) return;
    try {
      await appendHistoryEntry(
        {
          downloadId: extra.downloadId ?? downloadItem?.id ?? null,
          originalFilename: route.basename || downloadItem?.filename || "",
          targetFilename: route.targetFilename || route.basename || "",
          folder: route.folder || "",
          ruleId: route.rule?.id || null,
          ruleName: route.rule?.name || (route.usedFallback ? "Fallback Folder" : "Default"),
          usedFallback: route.usedFallback,
          reasons: route.reasons,
          mime: downloadItem?.mime || "",
          url: downloadItem?.finalUrl || downloadItem?.url || "",
          status: extra.status || "routed",
          note: extra.note || "",
        },
        config.settings.maxHistoryItems,
        api
      );
    } catch {
      // Never let history logging disrupt a download
    }
  }

  /**
   * Chromium handler: `downloads.onDeterminingFilename`.
   * Returns `true` when handling asynchronously so Chrome waits for `suggest()`.
   */
  function handleDeterminingFilename(downloadItem, suggest) {
    const applyRoute = (config) => {
      try {
        const route = resolveDownloadRoute(downloadItem, config.rules, config.settings);
        if (route.matched && route.targetFilename) {
          suggest({
            filename: route.targetFilename,
            conflictAction: route.conflictAction,
          });
          recordRouteHistory(config, downloadItem, route);
        } else {
          suggest();
        }
      } catch {
        // Always call suggest() so Chrome never stalls the download
        suggest();
      }
    };

    if (cachedConfig) {
      applyRoute(cachedConfig);
      return false;
    }

    getConfig()
      .then(applyRoute)
      .catch(() => suggest());
    return true;
  }

  /**
   * Start a Firefox re-download with container cookieStoreId when applicable,
   * automatically falling back to default cookie store if Firefox rejects cookieStoreId.
   */
  async function startFirefoxDownload(baseOptions, cookieStoreId) {
    if (cookieStoreId && cookieStoreId !== "firefox-default") {
      try {
        return await api.downloads.download({ ...baseOptions, cookieStoreId });
      } catch {
        // Retry without cookieStoreId (e.g., if cookies permission isn't granted)
      }
    }
    return api.downloads.download(baseOptions);
  }

  /**
   * Convert a data: URL to an extension-owned object URL so Firefox downloads.download() can save it.
   */
  async function dataUrlToObjectUrl(dataUrl) {
    if (typeof fetch !== "function" || typeof URL?.createObjectURL !== "function") {
      throw new Error("Blob URL conversion unavailable");
    }
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  }

  /**
   * Core Firefox routing routine invoked from both `onCreated` and `onChanged`
   * (some websites only populate `filename` / `mime` asynchronously via Content-Disposition).
   */
  async function processFirefoxDownload(downloadItem, { fromChanged = false } = {}) {
    if (!downloadItem || typeof downloadItem.id !== "number") return;

    await hydrateSessionState();

    // 1. Prevent infinite re-download loops & duplicate processing
    if (ownDownloadIds.has(downloadItem.id) || handledDownloadIds.has(downloadItem.id)) {
      return;
    }
    if (inFlightDownloadIds.has(downloadItem.id)) {
      return;
    }
    if (downloadItem.byExtensionId && downloadItem.byExtensionId === api?.runtime?.id) {
      markOwnDownload(downloadItem.id);
      return;
    }
    // Never re-route an interrupted/failed download
    if (downloadItem.state === "interrupted") {
      markHandledDownload(downloadItem.id);
      return;
    }

    const url = downloadItem.finalUrl || downloadItem.url || "";
    prunePendingRedownloads();
    for (const key of pendingRedownloads.keys()) {
      if (key.startsWith(`${url}::`)) {
        pendingRedownloads.delete(key);
        markOwnDownload(downloadItem.id);
        return;
      }
    }

    const config = await getConfig();
    if (!config.settings.enabled) return;

    const route = resolveDownloadRoute(downloadItem, config.rules, config.settings);
    if (!route.matched || !route.targetFilename) {
      // Do NOT mark handled yet if filename/mime may still arrive in onChanged
      return;
    }

    // 2. Avoid re-routing if already targeting the desired subfolder
    const normalizedExisting = normalizePathSlashes(downloadItem.filename || "");
    if (normalizedExisting.endsWith(`/${route.targetFilename}`)) {
      markHandledDownload(downloadItem.id);
      return;
    }

    // 3. Determine download URL (HTTP/HTTPS directly, or data: converted to extension Blob URL)
    const isHttp = isHttpUrl(url);
    const isData = !isHttp && isDataUrl(url);

    if (!isHttp && !isData) {
      markHandledDownload(downloadItem.id);
      await recordRouteHistory(config, downloadItem, route, {
        status: "skipped",
        note: "Firefox cannot re-route tab-owned blob: downloads automatically.",
      });
      return;
    }

    inFlightDownloadIds.add(downloadItem.id);
    const guardKey = `${url}::${route.targetFilename}`;
    pendingRedownloads.set(guardKey, Date.now() + REDOWNLOAD_GUARD_TTL_MS);

    let createdObjectUrl = null;
    try {
      const downloadUrl = isData ? (createdObjectUrl = await dataUrlToObjectUrl(url)) : url;
      if (createdObjectUrl) {
        pendingRedownloads.set(
          `${createdObjectUrl}::${route.targetFilename}`,
          Date.now() + REDOWNLOAD_GUARD_TTL_MS
        );
      }

      const downloadOptions = {
        url: downloadUrl,
        filename: route.targetFilename,
        conflictAction: route.conflictAction,
        saveAs: false,
      };

      if (downloadItem.incognito === true) {
        downloadOptions.incognito = true;
      }

      const newDownloadId = await startFirefoxDownload(
        downloadOptions,
        isHttp ? downloadItem.cookieStoreId : null
      );

      markHandledDownload(downloadItem.id);
      if (typeof newDownloadId === "number") {
        markOwnDownload(newDownloadId);
      }

      // Cancel the original active download (never paused, so Firefox cancels it cleanly)
      try {
        if (api.downloads?.cancel) {
          await api.downloads.cancel(downloadItem.id);
        }
      } catch {
        // Original may have already completed (e.g., small files)
      }

      // If the tiny original download already completed before cancel() ran, delete the duplicate file
      try {
        if (api.downloads?.search && api.downloads?.removeFile) {
          const results = await api.downloads.search({ id: downloadItem.id });
          if (results?.[0]?.state === "complete") {
            await api.downloads.removeFile(downloadItem.id);
          }
        }
      } catch {
        // Ignore if file was already removed or never created
      }

      // Remove original entry from the Firefox Downloads list so only the routed download shows
      try {
        if (api.downloads?.erase) {
          await api.downloads.erase({ id: downloadItem.id });
        }
      } catch {
        // Ignore erase failure
      }

      await recordRouteHistory(config, downloadItem, route, {
        downloadId: typeof newDownloadId === "number" ? newDownloadId : downloadItem.id,
        status: "routed",
        note: fromChanged ? "Matched after filename/MIME resolved" : "",
      });
    } catch (err) {
      pendingRedownloads.delete(guardKey);
      markHandledDownload(downloadItem.id);
      // Original download was never paused, so it continues and finishes normally in Downloads/
      await recordRouteHistory(config, downloadItem, route, {
        downloadId: downloadItem.id,
        status: "error",
        note: `Re-download failed (${err?.message || "unknown error"}); kept original download.`,
      });
    } finally {
      inFlightDownloadIds.delete(downloadItem.id);
      if (createdObjectUrl && typeof URL?.revokeObjectURL === "function") {
        const timer = setTimeout(() => {
          try {
            URL.revokeObjectURL(createdObjectUrl);
          } catch {
            // Ignore
          }
        }, 60_000);
        timer?.unref?.();
      }
    }
  }

  async function handleFirefoxCreated(downloadItem) {
    return processFirefoxDownload(downloadItem, { fromChanged: false });
  }

  /**
   * Firefox `downloads.onChanged` handler: catches websites where the real filename
   * (Content-Disposition) or MIME type arrives after `onCreated`.
   */
  async function handleFirefoxChanged(delta) {
    if (!delta || typeof delta.id !== "number") return;
    if (!delta.filename?.current && !delta.mime?.current) return;

    await hydrateSessionState();
    if (
      ownDownloadIds.has(delta.id) ||
      handledDownloadIds.has(delta.id) ||
      inFlightDownloadIds.has(delta.id)
    ) {
      return;
    }

    if (!api.downloads?.search) return;
    try {
      const results = await api.downloads.search({ id: delta.id });
      const item = results?.[0];
      if (!item || item.state === "interrupted") return;
      await processFirefoxDownload(item, { fromChanged: true });
    } catch {
      // Ignore search failures
    }
  }

  /**
   * Handle runtime messages from popup / options pages.
   */
  function handleMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== "object") return false;

    if (message.type === "GET_STATUS") {
      getConfig()
        .then((config) => {
          sendResponse({
            engine,
            enabled: config.settings.enabled,
            activeRuleCount: config.rules.filter((r) => r.enabled).length,
            totalRuleCount: config.rules.length,
          });
        })
        .catch(() => sendResponse({ engine, enabled: true }));
      return true;
    }

    return false;
  }

  /**
   * Attach all browser event listeners SYNCHRONOUSLY at top level
   * (critical for MV3 service worker and Firefox event-page wakeups).
   */
  function start() {
    if (!api) return;

    if (api.storage?.onChanged) {
      api.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        if (changes[STORAGE_KEYS.SETTINGS] || changes[STORAGE_KEYS.RULES]) {
          loadConfig(api)
            .then((config) => {
              cachedConfig = config;
              return updateBadge(config.settings.enabled);
            })
            .catch(() => {});
        }
      });
    }

    if (api.runtime?.onInstalled) {
      api.runtime.onInstalled.addListener(() => {
        initializeStorage(api)
          .then((config) => {
            cachedConfig = config;
            return updateBadge(config.settings.enabled);
          })
          .catch(() => {});
      });
    }

    if (api.runtime?.onMessage) {
      api.runtime.onMessage.addListener(handleMessage);
    }

    if (engine === "chromium-native") {
      api.downloads.onDeterminingFilename.addListener(handleDeterminingFilename);
    } else if (engine === "firefox-redownload") {
      api.downloads.onCreated.addListener((item) => {
        handleFirefoxCreated(item).catch(() => {});
      });
      if (api.downloads?.onChanged) {
        api.downloads.onChanged.addListener((delta) => {
          handleFirefoxChanged(delta).catch(() => {});
        });
      }
    }

    // Hydrate cache and initialize defaults asynchronously (after listeners are bound)
    initializeStorage(api)
      .then((config) => {
        cachedConfig = config;
        return updateBadge(config.settings.enabled);
      })
      .catch(() => {});
  }

  return {
    engine,
    start,
    getConfig,
    handleDeterminingFilename,
    handleFirefoxCreated,
    handleFirefoxChanged,
    handleMessage,
    _clearCache() {
      cachedConfig = null;
    },
  };
}
