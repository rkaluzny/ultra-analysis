/*
 * Worker adapter for the prebuilt stockfish.js UCI builds.  Their glue
 * auto-instantiates on the worker global scope, turns every incoming string
 * into a UCI command and forwards every output line back with postMessage.
 *
 * Two subtleties:
 *  1. The glue derives the location of its .wasm file from location.pathname.
 *     This worker is only a thin loader, so we patch the glue source with the
 *     real engine URL before importing it.
 *  2. The glue installs its own message handler only when `onmessage` is
 *     unset, therefore we register our boot handler with addEventListener
 *     instead of assigning self.onmessage.
 */
'use strict';

async function boot(glueUrl) {
  try {
    const absolute = new URL(glueUrl, self.location.href).href;
    const response = await fetch(absolute);
    if (!response.ok) throw new Error('Stockfish-Glue nicht verfügbar: ' + absolute);
    let source = await response.text();
    source = source.replace(/self\.location\.href/g, JSON.stringify(absolute));
    source = source.replace(/location\.pathname/g, JSON.stringify(new URL(absolute).pathname));
    const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    importScripts(blobUrl);
    URL.revokeObjectURL(blobUrl);
    self.postMessage({ type: 'ready' });
  } catch (e) {
    self.postMessage({ type: 'error', error: String(e && e.stack || e) });
  }
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'boot') {
    boot(data.glueUrl);
    return;
  }
  if (data && data.type === 'stop') {
    self.close();
  }
  // All other messages are UCI command strings handled by the glue's own
  // onmessage handler after boot.
});
