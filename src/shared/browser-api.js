/**
 * Cross-browser WebExtension API helper.
 * Prefers standard `browser` namespace (Firefox) and falls back to `chrome` (Chromium MV3).
 */

export function getBrowserApi() {
  if (typeof globalThis.browser !== "undefined" && globalThis.browser?.runtime) {
    return globalThis.browser;
  }
  if (typeof globalThis.chrome !== "undefined" && globalThis.chrome?.runtime) {
    return globalThis.chrome;
  }
  return null;
}

/**
 * Detect whether this runtime supports Chromium's native `downloads.onDeterminingFilename`
 * or needs the Firefox `downloads.onCreated` re-download fallback.
 */
export function detectRoutingEngine(api = getBrowserApi()) {
  if (api?.downloads?.onDeterminingFilename) {
    return "chromium-native";
  }
  if (api?.downloads?.onCreated) {
    return "firefox-redownload";
  }
  return "unsupported";
}

/**
 * Promisified storage.local wrapper that works with both callback-based and Promise-based APIs.
 */
export async function storageGet(keys, api = getBrowserApi()) {
  if (!api?.storage?.local) return {};
  const result = api.storage.local.get(keys);
  if (result && typeof result.then === "function") {
    return result;
  }
  return new Promise((resolve, reject) => {
    api.storage.local.get(keys, (items) => {
      const err = api.runtime?.lastError;
      if (err) reject(new Error(err.message));
      else resolve(items || {});
    });
  });
}

export async function storageSet(items, api = getBrowserApi()) {
  if (!api?.storage?.local) return;
  const result = api.storage.local.set(items);
  if (result && typeof result.then === "function") {
    return result;
  }
  return new Promise((resolve, reject) => {
    api.storage.local.set(items, () => {
      const err = api.runtime?.lastError;
      if (err) reject(new Error(err.message));
      else resolve();
    });
  });
}

export function openOptionsPage(api = getBrowserApi()) {
  if (!api?.runtime) return;
  if (typeof api.runtime.openOptionsPage === "function") {
    api.runtime.openOptionsPage();
  } else if (api.tabs?.create && api.runtime.getURL) {
    api.tabs.create({ url: api.runtime.getURL("options/options.html") });
  }
}

export function showDownloadInFolder(downloadId, api = getBrowserApi()) {
  if (!api?.downloads?.show || typeof downloadId !== "number") return;
  try {
    api.downloads.show(downloadId);
  } catch {
    // Ignore if download entry was removed from browser history
  }
}
