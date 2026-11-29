/*
 * Fallback module worker.  Engines using wasm-bindgen ship their own worker
 * adapter (see their build status files) and are configured through the
 * registry's `workerUrl` field.  This file only produces a helpful error.
 */
'use strict';
self.postMessage({
  type: 'error',
  error: 'No module adapter configured for this engine. See build/status-<engine>.md',
});
