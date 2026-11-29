// Web Worker adapter for the Viridithas wasm build.
//
// Protocol (plain strings over postMessage):
//   host -> worker: { type: 'start' }
//   host writes UCI command lines (terminated by \n) into the SharedArrayBuffer
//                  ring advertised in the worker's 'ready' message
//   worker -> host: { type: 'line', stream: 'stdout', line: <UCI output line> }
//   worker -> host: { type: 'ready', ctl, data } | { type: 'exit' } | { type: 'error', error }
//
// The worker is intentionally blocked inside Engine.start() for the whole UCI
// session; commands are delivered through shared memory + Atomics.notify, so
// no worker event-loop turn is required while the engine is searching.

let init;
let Engine;

const ctl = new Int32Array(new SharedArrayBuffer(8));
const ring = new Uint8Array(new SharedArrayBuffer(1 << 16));
globalThis.__viriCtl = ctl;
globalThis.__viriRing = ring;
globalThis.__viriHead = 0;

const send = (msg) => {
  if (typeof postMessage === 'function') postMessage(msg);
  else if (globalThis.parentPort) globalThis.parentPort.postMessage(msg);
};
globalThis.__viriWriteLine = (line) => {
  send({ type: 'line', stream: 'stdout', line: String(line) });
};

let wasmBytes = globalThis.__viriWasmBytes;
let booted = new Promise(() => {});
async function loadGlue(glueUrl, providedWasm) {
  if (providedWasm) wasmBytes = providedWasm;
  const url = glueUrl || new URL('./viridithas.js', import.meta.url).href;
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
      const engine = new Engine();
      try {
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

