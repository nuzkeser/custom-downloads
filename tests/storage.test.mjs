import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendHistoryEntry,
  buildExportPayload,
  clearHistory,
  initializeStorage,
  loadConfig,
  loadHistory,
  mergeImportedRules,
  parseImportPayload,
  saveRules,
} from "../src/shared/storage.js";

function createMockApi() {
  const store = {};
  return {
    runtime: { id: "test-ext" },
    storage: {
      local: {
        async get(keys) {
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) {
              if (k in store) out[k] = structuredClone(store[k]);
            }
            return out;
          }
          return structuredClone(store);
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            store[k] = structuredClone(v);
          }
        },
      },
    },
  };
}

describe("storage and import/export", () => {
  it("initializes preset defaults once and preserves user changes", async () => {
    const api = createMockApi();
    const initial = await initializeStorage(api);
    assert.ok(initial.rules.length >= 6);
    assert.equal(initial.settings.enabled, true);

    await saveRules([initial.rules[0]], api);
    const reloaded = await initializeStorage(api);
    assert.equal(reloaded.rules.length, 1);
  });

  it("caps history length and clears cleanly", async () => {
    const api = createMockApi();
    await initializeStorage(api);

    for (let i = 0; i < 15; i++) {
      await appendHistoryEntry(
        { originalFilename: `file-${i}.pdf`, targetFilename: `Documents/file-${i}.pdf` },
        10,
        api
      );
    }

    const hist = await loadHistory(api);
    assert.equal(hist.length, 10);
    assert.equal(hist[0].originalFilename, "file-14.pdf");

    await clearHistory(api);
    assert.deepEqual(await loadHistory(api), []);
  });

  it("exports and imports valid JSON payloads and rejects invalid JSON", async () => {
    const api = createMockApi();
    const config = await initializeStorage(api);
    const exported = buildExportPayload(config);
    const jsonStr = JSON.stringify(exported);

    const parsed = parseImportPayload(jsonStr);
    assert.equal(parsed.rules.length, config.rules.length);
    assert.equal(parsed.settings.conflictAction, "uniquify");

    // Bare array import also supported
    const bare = parseImportPayload(JSON.stringify([{ name: "Books", folder: "Books", extensions: ["epub"] }]));
    assert.equal(bare.rules.length, 1);
    assert.equal(bare.settings, null);

    // Merge avoids ID collisions
    const merged = mergeImportedRules(config.rules, [config.rules[0]]);
    assert.equal(merged.length, config.rules.length + 1);
    assert.notEqual(merged[merged.length - 1].id, config.rules[0].id);

    // Invalid payloads throw descriptive errors
    assert.throws(() => parseImportPayload("{not json"), /Invalid JSON/);
    assert.throws(() => parseImportPayload("{}"), /rules/);

    // Verify loadConfig works
    const loaded = await loadConfig(api);
    assert.equal(loaded.rules.length, config.rules.length);
  });
});
