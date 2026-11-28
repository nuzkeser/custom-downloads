/**
 * Background entrypoint (MV3 Service Worker in Chromium, background script in Firefox).
 */

import { createDownloadRouter } from "./router.js";

const router = createDownloadRouter();
router.start();
