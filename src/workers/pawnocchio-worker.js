// Web Worker adapter for the Zig pawnocchio wasm build.
//
// The wasm module imports four `env` functions from this file. UCI commands
// arrive through a SharedArrayBuffer ring (host writes, worker Atomics.waits),
// output lines are posted back as plain strings. The worker blocks inside the
// exported `uci_loop()` for the whole session.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ctl = new Int32Array(new SharedArrayBuffer(8));
const ring = new Uint8Array(new SharedArrayBuffer(1 << 16));
let head = 0;
let memory = null;

function send(msg) {
  if (typeof postMessage === 'function') postMessage(msg);
  else if (globalThis.parentPort) globalThis.parentPort.postMessage(msg);
}

const imports = {
  env: {
    pawnWriteLine(ptr, len) {
      const bytes = new Uint8Array(memory.buffer, ptr, len);
      const text = decoder.decode(bytes);
      for (const line of text.split('\n')) {
        if (line.length) send({ type: 'line', stream: 'stdout', line });
      }
    },
    pawnLog(ptr, len) {
      const bytes = new Uint8Array(memory.buffer, ptr, len);
      const text = decoder.decode(bytes);
      for (const line of text.split('\n')) {
        if (line.length) send({ type: 'line', stream: 'stderr', line });
      }
    },
    pawnReadLine(ptr, cap) {
      for (;;) {
        const tail = Atomics.load(ctl, 1);
        if (head < tail) {
          const start = head;
          let end = head;
          while (end < tail && ring[end % ring.length] !== 10) end++;
          if (end >= tail) {
            Atomics.wait(ctl, 1, tail);
            continue;
          }
          let s = '';
          for (let i = start; i < end; i++) {
            s += String.fromCharCode(ring[i % ring.length]);
          }
          head = end + 1;
          if (!s.trim()) continue;
          const bytes = encoder.encode(s.trim());
          if (bytes.length >= cap) return 0;
          new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
          return bytes.length;
        }
        Atomics.wait(ctl, 1, tail);
      }
    },
    pawnNowMs() {
      return typeof performance !== 'undefined' ? performance.now() : Date.now();
    },
  },
};

function onMessage(event) {
  const msg = event && (event.data !== undefined ? event.data : event);
  if (msg.type === 'boot') {
    if (msg.glueUrl) wasmUrl = msg.glueUrl;
    if (msg.wasm) globalThis.__pawnWasmBytes = msg.wasm;
    bootWasm()
      .then(() => send({ type: 'ready', ctl: ctl.buffer, data: ring.buffer }))
      .catch((e) => send({ type: 'error', error: String(e && e.stack ? e.stack : e) }));
    return;
  }
  if (!msg || msg.type !== 'start') return;
  booted
    .then((instance) => {
      memory = instance.exports.memory;
      try {
        instance.exports.uci_loop();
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

let wasmUrl = new URL('./pawnocchio.wasm', import.meta.url).href;
let wasmBytes = globalThis.__pawnWasmBytes;
let booted = new Promise(() => {});
function bootWasm() {
  booted = wasmBytes
    ? WebAssembly.instantiate(wasmBytes, imports).then(({ instance }) => instance)
    : fetch(wasmUrl)
        .then((r) => r.arrayBuffer())
        .then((b) => WebAssembly.instantiate(b, imports).then(({ instance }) => instance));
  return booted;
}

