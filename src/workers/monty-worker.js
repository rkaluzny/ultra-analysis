// Web Worker adapter for the Monty wasm build.
//
// Protocol (plain strings over postMessage), identical to the other module
// engines:
//   host -> worker: { type: 'start' }
//   host writes UCI command lines (terminated by \n) into the SharedArrayBuffer
//                  ring advertised in the worker's 'ready' message
//   worker -> host: { type: 'line', stream: 'stdout', line: <UCI output line> }
//   worker -> host: { type: 'ready', ctl, data } | { type: 'exit' } | { type: 'error', error }
//
// Monty's two large zstd networks are fetched (and browser-cached) here and
// handed to the Rust module.  `Engine.start()` then blocks in the engine's
// original UCI loop; read_line waits on Atomics so no event-loop turn is
// needed while the worker is searching.

let init;
let Engine;

const ctl = new Int32Array(new SharedArrayBuffer(8));
const ring = new Uint8Array(new SharedArrayBuffer(1 << 16));
globalThis.__montyCtl = ctl;
globalThis.__montyRing = ring;
globalThis.__montyHead = 0;

const send = (msg) => {
  if (typeof postMessage === 'function') postMessage(msg);
  else if (globalThis.parentPort) globalThis.parentPort.postMessage(msg);
};

// Monty builds `info` lines with a series of print! calls and finishes them
// with println!().  Buffer the parts here and emit one UCI line per flush.
let partial = '';
// Older release binaries still print German status lines; normalise them here
// so no rebuild is required just to change the language.
const LEGACY_LINES = {
  'monty: Value-Netzwerk dekomprimieren …': 'monty: Decompressing value network …',
  'monty: Policy-Netzwerk dekomprimieren …': 'monty: Decompressing policy network …',
  'monty: Netwerke bereit': 'monty: Networks ready',
};
globalThis.__montyWritePart = (text) => { partial += String(text); };
globalThis.__montyWriteLine = (text) => {
  const line = partial + String(text);
  partial = '';
  send({ type: 'line', stream: 'stdout', line: LEGACY_LINES[line] || line });
};

globalThis.__montyReadLine = () => {
  const control = globalThis.__montyCtl;
  const buffer = globalThis.__montyRing;
  if (!control || !buffer) return 'quit';
  let head = globalThis.__montyHead | 0;
  for (;;) {
    const tail = Atomics.load(control, 1);
    if (head < tail) {
      let end = head;
      while (end < tail && buffer[end % buffer.length] !== 10) end++;
      if (end >= tail) {
        Atomics.wait(control, 1, tail);
        continue;
      }
      let line = '';
      for (let i = head; i < end; i++) line += String.fromCharCode(buffer[i % buffer.length]);
      globalThis.__montyHead = end + 1;
      return line.trim();
    }
    Atomics.wait(control, 1, tail);
  }
};

let wasmBytes = globalThis.__montyWasmBytes;
let booted = new Promise(() => {});
async function loadGlue(glueUrl, providedWasm) {
  if (providedWasm) wasmBytes = providedWasm;
  const url = glueUrl || new URL('./monty.js', import.meta.url).href;
  globalThis.__montyGlueBase = new URL('.', url).href;
  const module = await import(/* @vite-ignore */ url);
  init = module.default;
  Engine = module.Engine;
  await init(wasmBytes || undefined);
}


async function cachedNetwork(name) {
  if (typeof globalThis.__montyNetProvider === 'function') {
    return await globalThis.__montyNetProvider(name);
  }
  const base = globalThis.__montyGlueBase || new URL('.', import.meta.url).href;
  const url = new URL(name, base).href;
  try {
    if ('caches' in globalThis) {
      const cache = await caches.open('ultra-analysis-wasm-v3');
      const hit = await cache.match(url);
      if (hit) return await hit.arrayBuffer();
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      await cache.put(url, response.clone());
      return await response.arrayBuffer();
    }
  } catch (_) { /* fall back to a plain fetch */ }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return await response.arrayBuffer();
}

function onMessage(event) {
  const msg = event && (event.data !== undefined ? event.data : event);
  if (msg.type === 'boot') {
    booted = loadGlue(msg.glueUrl, msg.wasm)
      .then(() => send({ type: 'ready', ctl: ctl.buffer, data: ring.buffer }))
      .catch((e) => send({ type: 'error', error: String(e && e.stack ? e.stack : e) }));
    return;
  }
  if (!msg || msg.type !== 'start') return;
  booted
    .then(async () => {
      try {
        send({ type: 'line', stream: 'stdout', line: 'monty: Loading networks …' });
        const [policy, value] = await Promise.all([
          cachedNetwork('policy.network.zst'),
          cachedNetwork('value.network.zst'),
        ]);
        send({ type: 'line', stream: 'stdout', line: 'monty: Networks loaded, starting UCI' });
        const engine = new Engine();
        engine.start(new Uint8Array(policy), new Uint8Array(value));
        send({ type: 'exit' });
      } catch (e) {
        send({ type: 'error', error: String(e && e.stack ? e.stack : e) });
      }
    })
    .catch((e) => send({ type: 'error', error: String(e && e.stack ? e.stack : e) }));
}

if (typeof globalThis.parentPort !== 'undefined') {
  globalThis.parentPort.on('message', onMessage);
} else {
  self.onmessage = onMessage;
}

