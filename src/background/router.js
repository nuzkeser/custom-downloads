/**
 * Core download routing controller supporting both:
 *  - Chromium MV3 (`downloads.onDeterminingFilename`)
 *  - Firefox WebExtensions (`downloads.onCreated` pause -> re-download -> cancel/erase)
 */

import { detectRoutingEngine, getBrowserApi } from "../shared/browser-api.js";
import { resolveDownloadRoute } from "../shared/matcher.js";
import {
  STORAGE_KEYS,
  appendHistoryEntry,
  initializeStorage,
  loadConfig,
} from "../shared/storage.js";

const REDOWNLOAD_GUARD_TTL_MS = 15_000;

function isHttpUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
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
  const ownDownloadIds = new Set();
  // Map<string, number> mapping `${url}::${targetFilename}` -> expiry timestamp
  const pendingRedownloads = new Map();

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
          // Fire-and-forget history logging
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

    // Cold service worker wakeup: load config asynchronously and return true
    getConfig()
      .then(applyRoute)
      .catch(() => suggest());
    return true;
  }

  /**
   * Firefox handler: `downloads.onCreated`.
   * Starts a new download into the target subfolder first (without pausing the original,
   * because Firefox can leave paused downloads stuck when cancel/resume is called on them),
   * then cancels, cleans up any already-finished duplicate file, and erases the original.
   */
  async function handleFirefoxCreated(downloadItem) {
    if (!downloadItem || typeof downloadItem.id !== "number") return;

    // 1. Prevent infinite re-download loops
    if (ownDownloadIds.has(downloadItem.id)) {
      ownDownloadIds.delete(downloadItem.id);
      return;
    }
    if (downloadItem.byExtensionId && downloadItem.byExtensionId === api?.runtime?.id) {
      return;
    }

    const url = downloadItem.finalUrl || downloadItem.url || "";
    prunePendingRedownloads();
    for (const key of pendingRedownloads.keys()) {
      if (key.startsWith(`${url}::`)) {
        pendingRedownloads.delete(key);
        return;
      }
    }

    const config = await getConfig();
    if (!config.settings.enabled) return;

    const route = resolveDownloadRoute(downloadItem, config.rules, config.settings);
    if (!route.matched || !route.targetFilename) return;

    // 2. Skip non-HTTP(S) schemes (Firefox cannot re-download tab-owned blob: or data: URLs)
    if (!isHttpUrl(url)) {
      await recordRouteHistory(config, downloadItem, route, {
        status: "skipped",
        note: "Firefox cannot re-route blob: or data: downloads automatically.",
      });
      return;
    }

    // 3. Avoid re-routing if already targeting the desired subfolder
    const normalizedExisting = normalizePathSlashes(downloadItem.filename || "");
    if (normalizedExisting.endsWith(`/${route.targetFilename}`)) {
      return;
    }

    const guardKey = `${url}::${route.targetFilename}`;
    pendingRedownloads.set(guardKey, Date.now() + REDOWNLOAD_GUARD_TTL_MS);

    const downloadOptions = {
      url,
      filename: route.targetFilename,
      conflictAction: route.conflictAction,
      saveAs: false,
    };

    // Only pass `incognito: true` for private windows; omit `cookieStoreId` since it requires
    // the extra "cookies" permission in Firefox and causes downloads.download() to reject without it.
    if (downloadItem.incognito === true) {
      downloadOptions.incognito = true;
    }

    try {
      const newDownloadId = await api.downloads.download(downloadOptions);
      if (typeof newDownloadId === "number") {
        ownDownloadIds.add(newDownloadId);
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
          const [latest] = await api.downloads.search({ id: downloadItem.id });
          if (latest?.state === "complete") {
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
      });
    } catch (err) {
      pendingRedownloads.delete(guardKey);
      // Original download was never paused, so it continues and finishes normally in Downloads/
      await recordRouteHistory(config, downloadItem, route, {
        downloadId: downloadItem.id,
        status: "error",
        note: `Re-download failed (${err?.message || "unknown error"}); kept original download.`,
      });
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
   * Attach all browser event listeners.
   */
  function start() {
    if (!api) return;

    // Hydrate cache and initialize defaults
    initializeStorage(api)
      .then((config) => {
        cachedConfig = config;
        return updateBadge(config.settings.enabled);
      })
      .catch(() => {});

    // Keep cache and badge synchronized when storage changes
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
    }
  }

  return {
    engine,
    start,
    getConfig,
    handleDeterminingFilename,
    handleFirefoxCreated,
    handleMessage,
    _clearCache() {
      cachedConfig = null;
    },
  };
}
