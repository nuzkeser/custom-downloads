import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDownloadRouter } from "../src/background/router.js";
import { initializeStorage, loadHistory } from "../src/shared/storage.js";

function createStorageMock() {
  const store = {};
  const listeners = [];
  return {
    local: {
      async get(keys) {
        const out = {};
        for (const k of Array.isArray(keys) ? keys : Object.keys(store)) {
          if (k in store) out[k] = structuredClone(store[k]);
        }
        return out;
      },
      async set(items) {
        const changes = {};
        for (const [k, v] of Object.entries(items)) {
          changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
          store[k] = structuredClone(v);
        }
        for (const fn of listeners) fn(changes, "local");
      },
    },
    onChanged: {
      addListener(fn) {
        listeners.push(fn);
      },
    },
  };
}

describe("Chromium download router", () => {
  it("routes matching downloads via onDeterminingFilename and logs history", async () => {
    const storage = createStorageMock();
    const api = {
      runtime: { id: "chromium-ext", onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
      storage,
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      downloads: {
        onDeterminingFilename: { addListener() {} },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);
    assert.equal(router.engine, "chromium-native");

    // Cold wakeup returns true and calls suggest asynchronously
    const suggestion = await new Promise((resolve) => {
      const isAsync = router.handleDeterminingFilename(
        { id: 42, filename: "diagram.svg", mime: "image/svg+xml", url: "https://example.com/diagram.svg" },
        (result) => resolve(result)
      );
      assert.equal(isAsync, true);
    });

    assert.deepEqual(suggestion, {
      filename: "Images/diagram.svg",
      conflictAction: "uniquify",
    });

    // Wait microtask tick for fire-and-forget history write
    await new Promise((r) => setTimeout(r, 15));
    const history = await loadHistory(api);
    assert.equal(history.length, 1);
    assert.equal(history[0].targetFilename, "Images/diagram.svg");
    assert.equal(history[0].status, "routed");

    // Unmatched file calls suggest() with no arguments
    const unmatched = await new Promise((resolve) => {
      router.handleDeterminingFilename(
        { id: 43, filename: "unknown.weirdext", mime: "application/octet-stream" },
        (result) => resolve(result)
      );
    });
    assert.equal(unmatched, undefined);
  });
});

describe("Firefox download router", () => {
  it("re-downloads into target subfolder without pausing, cancels original, cleans up duplicates, and prevents loops", async () => {
    const storage = createStorageMock();
    const calls = [];
    let nextId = 100;

    const api = {
      runtime: { id: "firefox-ext", onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
      storage,
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      downloads: {
        onCreated: { addListener() {} },
        async pause(id) {
          calls.push(["pause", id]);
        },
        async cancel(id) {
          calls.push(["cancel", id]);
        },
        async search({ id }) {
          return [{ id, state: "interrupted" }];
        },
        async removeFile(id) {
          calls.push(["removeFile", id]);
        },
        async erase(query) {
          calls.push(["erase", query]);
        },
        async download(opts) {
          calls.push(["download", opts]);
          return nextId++;
        },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);
    assert.equal(router.engine, "firefox-redownload");

    const item = {
      id: 7,
      filename: "/home/user/Downloads/report.pdf",
      mime: "application/pdf",
      url: "https://example.com/report.pdf",
      cookieStoreId: "firefox-default",
      incognito: false,
    };

    await router.handleFirefoxCreated(item);

    // Must NOT call pause() and must NOT pass cookieStoreId or incognito: false
    assert.equal(calls[0][0], "download");
    assert.equal(calls[0][1].filename, "Documents/report.pdf");
    assert.equal("cookieStoreId" in calls[0][1], false);
    assert.equal("incognito" in calls[0][1], false);
    assert.deepEqual(calls[1], ["cancel", 7]);
    assert.deepEqual(calls[2], ["erase", { id: 7 }]);

    // Loop guard: simulated onCreated for our own re-downloaded ID 100 does nothing
    const beforeLen = calls.length;
    await router.handleFirefoxCreated({
      id: 100,
      filename: "/home/user/Downloads/Documents/report.pdf",
      mime: "application/pdf",
      url: "https://example.com/report.pdf",
      byExtensionId: "firefox-ext",
    });
    assert.equal(calls.length, beforeLen);

    // Blob URL is skipped safely with a logged note
    await router.handleFirefoxCreated({
      id: 8,
      filename: "/home/user/Downloads/export.pdf",
      mime: "application/pdf",
      url: "blob:https://example.com/1234",
    });
    const history = await loadHistory(api);
    assert.equal(history[0].status, "skipped");
  });

  it("removes duplicate original file if tiny download completed before cancel()", async () => {
    const storage = createStorageMock();
    const calls = [];

    const api = {
      runtime: { id: "firefox-ext" },
      storage,
      downloads: {
        onCreated: { addListener() {} },
        async download(opts) {
          calls.push(["download", opts.filename]);
          return 201;
        },
        async cancel() {
          throw new Error("Download already complete");
        },
        async search({ id }) {
          return [{ id, state: "complete" }];
        },
        async removeFile(id) {
          calls.push(["removeFile", id]);
        },
        async erase(query) {
          calls.push(["erase", query]);
        },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);

    await router.handleFirefoxCreated({
      id: 9,
      filename: "/home/user/Downloads/tiny.jpg",
      mime: "image/jpeg",
      url: "https://example.com/tiny.jpg",
    });

    assert.deepEqual(calls, [
      ["download", "Images/tiny.jpg"],
      ["removeFile", 9],
      ["erase", { id: 9 }],
    ]);
  });

  it("leaves original download running untouched if re-download fails in Firefox", async () => {
    const storage = createStorageMock();
    const calls = [];

    const api = {
      runtime: { id: "firefox-ext" },
      storage,
      downloads: {
        onCreated: { addListener() {} },
        async pause(id) {
          calls.push(["pause", id]);
        },
        async cancel(id) {
          calls.push(["cancel", id]);
        },
        async download() {
          throw new Error("Network auth failed");
        },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);

    await router.handleFirefoxCreated({
      id: 55,
      filename: "/home/user/Downloads/secret.zip",
      mime: "application/zip",
      url: "https://example.com/secret.zip",
    });

    assert.deepEqual(calls, []);

    const history = await loadHistory(api);
    assert.equal(history[0].status, "error");
    assert.match(history[0].note, /kept original download/);
  });

  it("routes downloads via onChanged when filename or MIME arrives late (Content-Disposition)", async () => {
    const storage = createStorageMock();
    const calls = [];
    const itemsById = new Map();

    const api = {
      runtime: { id: "firefox-ext" },
      storage,
      downloads: {
        onCreated: { addListener() {} },
        onChanged: { addListener() {} },
        async search({ id }) {
          return itemsById.has(id) ? [itemsById.get(id)] : [];
        },
        async download(opts) {
          calls.push(["download", opts]);
          return 301;
        },
        async cancel(id) {
          calls.push(["cancel", id]);
        },
        async erase(query) {
          calls.push(["erase", query]);
        },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);

    // 1. Initially onCreated fires with an extensionless API URL and empty filename/mime
    const initialItem = {
      id: 77,
      filename: "",
      mime: "",
      url: "https://portal.example.com/api/export?id=999",
      state: "in_progress",
      cookieStoreId: "firefox-container-2",
    };
    itemsById.set(77, initialItem);
    await router.handleFirefoxCreated(initialItem);
    assert.equal(calls.length, 0);

    // 2. Later onChanged delivers the resolved Content-Disposition filename
    const updatedItem = {
      ...initialItem,
      filename: "/home/user/Downloads/statement-nov.pdf",
      mime: "application/pdf",
    };
    itemsById.set(77, updatedItem);
    await router.handleFirefoxChanged({
      id: 77,
      filename: { previous: "", current: updatedItem.filename },
    });

    assert.equal(calls[0][0], "download");
    assert.equal(calls[0][1].filename, "Documents/statement-nov.pdf");
    assert.equal(calls[0][1].cookieStoreId, "firefox-container-2");
    assert.deepEqual(calls[1], ["cancel", 77]);
    assert.deepEqual(calls[2], ["erase", { id: 77 }]);
  });

  it("persists ownDownloadIds across event-page restarts via storage.session", async () => {
    const storage = createStorageMock();
    const sessionStore = {};
    storage.session = {
      async get(key) {
        return key in sessionStore ? { [key]: structuredClone(sessionStore[key]) } : {};
      },
      async set(obj) {
        Object.assign(sessionStore, structuredClone(obj));
      },
    };

    const calls = [];
    const api = {
      runtime: { id: "firefox-ext" },
      storage,
      downloads: {
        onCreated: { addListener() {} },
        async download(opts) {
          calls.push(["download", opts.filename]);
          return 404;
        },
        async cancel() {},
        async erase() {},
      },
    };

    await initializeStorage(api);
    const router1 = createDownloadRouter(api);
    await router1.handleFirefoxCreated({
      id: 88,
      filename: "/home/user/Downloads/pic.png",
      mime: "image/png",
      url: "https://example.com/pic.png",
    });
    assert.equal(calls.length, 1);

    // Simulate Firefox stopping and restarting the event page with a brand-new router instance
    const router2 = createDownloadRouter(api);
    await router2.handleFirefoxCreated({
      id: 404,
      filename: "/home/user/Downloads/Images/pic.png",
      mime: "image/png",
      url: "https://example.com/pic.png",
    });
    // Must recognize ID 404 from storage.session and NOT loop!
    assert.equal(calls.length, 1);
  });

  it("routes data: URL downloads in Firefox by converting them to an extension Blob URL", async () => {
    const storage = createStorageMock();
    const calls = [];

    const api = {
      runtime: { id: "firefox-ext" },
      storage,
      downloads: {
        onCreated: { addListener() {} },
        async download(opts) {
          calls.push(["download", opts]);
          return 505;
        },
        async cancel(id) {
          calls.push(["cancel", id]);
        },
        async erase(query) {
          calls.push(["erase", query]);
        },
      },
    };

    await initializeStorage(api);
    const router = createDownloadRouter(api);

    await router.handleFirefoxCreated({
      id: 91,
      filename: "/home/user/Downloads/export.csv",
      mime: "text/csv",
      url: "data:text/csv;charset=utf-8,a,b%0A1,2",
    });

    assert.equal(calls[0][0], "download");
    assert.equal(calls[0][1].filename, "Documents/export.csv");
    assert.match(calls[0][1].url, /^blob:/);
    assert.deepEqual(calls[1], ["cancel", 91]);
    assert.deepEqual(calls[2], ["erase", { id: 91 }]);
  });
});
