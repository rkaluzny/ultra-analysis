// Web Worker adapter for the Princhess wasm build.
//
// Same protocol as the other module engines:
//   host -> worker: { type: 'start' }
//   host writes UCI command lines into the SharedArrayBuffer ring advertised
//                  in the worker's 'ready' message
//   worker -> host: { type: 'line', ... } | { type: 'ready', ctl, data }
//                 | { type: 'exit' } | { type: 'error', error }
//
// Princhess embeds its networks in the wasm binary, so no files are fetched.

let init;
let Engine;

const ctl = new Int32Array(new SharedArrayBuffer(8));
const ring = new Uint8Array(new SharedArrayBuffer(1 << 16));
globalThis.__princhessCtl = ctl;
globalThis.__princhessRing = ring;
globalThis.__princhessHead = 0;

const send = (msg) => {
  if (typeof postMessage === 'function') postMessage(msg);
  else if (globalThis.parentPort) globalThis.parentPort.postMessage(msg);
};

globalThis.__princhessWritePart = (text) => {
  // Princhess emits complete lines; keep a buffer for partial writes anyway.
  globalThis.__princhessPartial = (globalThis.__princhessPartial || '') + String(text);
};
globalThis.__princhessWriteLine = (text) => {
  const line = (globalThis.__princhessPartial || '') + String(text);
  globalThis.__princhessPartial = '';
  send({ type: 'line', stream: 'stdout', line });
};

globalThis.__princhessReadLine = () => {
  const control = globalThis.__princhessCtl;
  const buffer = globalThis.__princhessRing;
  if (!control || !buffer) return 'quit';
  let head = globalThis.__princhessHead | 0;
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
      globalThis.__princhessHead = end + 1;
      return line.trim();
    }
    Atomics.wait(control, 1, tail);
  }
};

let wasmBytes = globalThis.__princhessWasmBytes;
let booted = new Promise(() => {});
async function loadGlue(glueUrl, providedWasm) {
  if (providedWasm) wasmBytes = providedWasm;
  const url = glueUrl || new URL('./princhess.js', import.meta.url).href;
  const module = await import(/* @vite-ignore */ url);
  init = module.default;
  Engine = module.Engine;
  await init(wasmBytes || undefined);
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
    .then(() => {
      try {
        const engine = new Engine();
        engine.start();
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

