/*
 * assets.js - cached download of engine release assets.
 *
 * Assets are fetched through the same-origin GitHub release proxy so that
 * cross-origin isolation (and therefore SharedArrayBuffer) keeps working.
 * A cached copy is reused for two days; after that a HEAD request checks the
 * ETag/content-length of the latest release before re-downloading.
 */
'use strict';

const CACHE_NAME = 'ultra-analysis-assets-v3';
const META_KEY = 'ultra-analysis-assets-meta-v3';
const MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

function readMeta() {
  try { return JSON.parse(localStorage.getItem(META_KEY) || '{}'); }
  catch (_) { return {}; }
}

function writeMeta(meta) {
  try { localStorage.setItem(META_KEY, JSON.stringify(meta)); }
  catch (_) { /* ignore quota errors */ }
}

function contentType(url) {
  if (url.endsWith('.wasm')) return 'application/wasm';
  if (url.endsWith('.js') || url.endsWith('.mjs')) return 'text/javascript';
  if (url.endsWith('.zst')) return 'application/zstd';
  return 'application/octet-stream';
}

/** Retry once with a cache-buster if an edge returns a transient error. */
async function fetchWithRetry(url, init = {}) {
  let response = await fetch(url, init);
  if (!response.ok && response.status >= 500) {
    const sep = url.includes('?') ? '&' : '?';
    response = await fetch(`${url}${sep}_ua=${Date.now()}`, init);
  }
  return response;
}

/** Fetch an asset, reporting (loaded, total) bytes, and cache it locally. */
export async function fetchAsset(url, onProgress) {
  const cache = await caches.open(CACHE_NAME);
  const meta = readMeta();
  const cached = await cache.match(url);
  const info = meta[url];
  const fresh = info && Date.now() - info.ts < MAX_AGE_MS;
  let reusable = false;

  if (cached && fresh) {
    reusable = true;
  } else if (cached) {
    try {
      const head = await fetchWithRetry(url, { method: 'HEAD' });
      const etag = head.headers.get('etag');
      const length = head.headers.get('content-length');
      if (head.ok && (!info || (etag === info.etag && length === info.length))) {
        reusable = true;
      }
    } catch (_) { /* fall through to a full fetch */ }
  }

  if (reusable) {
    if (info) { info.ts = Date.now(); writeMeta(meta); }
    const bytes = await cached.arrayBuffer();
    onProgress?.(bytes.byteLength, bytes.byteLength);
    return bytes;
  }

  const response = await fetchWithRetry(url);
  if (!response.ok) throw new Error(`Asset download failed (${response.status}): ${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let loaded = 0;

  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      onProgress?.(loaded, total || loaded);
    }
  } else {
    const buffer = await response.arrayBuffer();
    chunks.push(buffer);
    loaded = buffer.byteLength;
    onProgress?.(loaded, total || loaded);
  }

  const blob = new Blob(chunks, { type: contentType(url) });
  try {
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': contentType(url) } }));
    meta[url] = { ts: Date.now(), etag: response.headers.get('etag'), length: String(loaded) };
    writeMeta(meta);
  } catch (_) { /* caching is best-effort */ }
  return await blob.arrayBuffer();
}
