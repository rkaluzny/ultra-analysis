/*
 * Generic UCI worker for Emscripten-compiled chess engines.
 *
 * The main thread creates a SharedArrayBuffer command ring and transfers the
 * two buffers to this worker via the `init` message.  The libc stdin device is
 * replaced with a reader that pulls bytes directly out of that ring.  Reads
 * block with Atomics.wait (allowed in a worker) so engines can use their
 * original blocking fgets/getline UCI loops unmodified.  Standard output is
 * forwarded line by line back to the main thread.
 */
'use strict';

let ctl = null;
let ring = null;
let head = 0;
let ModuleRef = null;
let started = false;
let wasmBinary = null;
let commandMode = false;
let runtimeReady = false;
const pendingCommands = [];

function readByte() {
  for (;;) {
    const tail = Atomics.load(ctl, 1);
    if (head < tail) {
      const byte = ring[head % ring.length];
      head++;
      Atomics.store(ctl, 0, head); // publish consumer position to the main thread
      return byte;
    }
    Atomics.wait(ctl, 1, head, 25);
  }
}

function sendLine(line, stream) {
  self.postMessage({ type: 'line', stream, line: String(line) });
}

function runCommand(text) {
  if (!ModuleRef || typeof ModuleRef.ccall !== 'function') {
    pendingCommands.push(text);
    return;
  }
  try {
    ModuleRef.ccall('ua_command', null, ['string'], [String(text)]);
  } catch (e) {
    sendLine('UCI command failed: ' + e, 'stderr');
  }
}

async function loadGlue(glueUrl) {
  // Emscripten derives the worker script URL from self.location.href, which in
  // this bridge is the bridge itself, not the engine glue.  Patch that one
  // assignment so pthread workers load the engine JS (and its .wasm sibling).
  const absolute = new URL(glueUrl, self.location.href).href;
  const response = await fetch(absolute);
  if (!response.ok) throw new Error(`Engine glue unavailable (${response.status}): ${absolute}`);
  let source = await response.text();
  source = source.replace(/_scriptName\s*=\s*self\.location\.href/g,
    '_scriptName=' + JSON.stringify(absolute));
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  importScripts(blobUrl);
  URL.revokeObjectURL(blobUrl);
}

async function boot(msg) {
  commandMode = !!msg.commandMode;
  ctl = new Int32Array(msg.ctl);
  ring = new Uint8Array(msg.data);
  head = Atomics.load(ctl, 0);

  const Module = {
    stdin: readByte,
    wasmBinary: wasmBinary || undefined,
    print: (line) => sendLine(line, 'stdout'),
    printErr: (line) => sendLine(line, 'stderr'),
    locateFile: (path, scriptDirectory) => {
      if (msg.files && msg.files[path]) return msg.files[path];
      const base = scriptDirectory || new URL('.', new URL(msg.glueUrl, self.location.href)).href;
      return new URL(path, base).href;
    },
    onRuntimeInitialized() {
      // The custom stdin device created from Module.stdin does not stop at
      // newlines, which would make fgets wait for 8192 bytes.  Override its
      // read() so that one line is returned per read, exactly like a TTY.
      try {
        const stream = this.FS && this.FS.getStream && this.FS.getStream(0);
        if (stream && stream.stream_ops) {
          stream.stream_ops.read = function (_stream, buffer, offset, length) {
            let n = 0;
            const chars = [];
            for (let i = 0; i < length; i++) {
              const c = readByte();
              if (c === undefined || c === null) break;
              buffer[offset + i] = c;
              chars.push(String.fromCharCode(c));
              n++;
              if (c === 10) break;
            }
            // Switch to synchronous search threads exactly when `go` is read,
            // after all engine startup threads have been created normally.
            if (chars.join('').startsWith('go')) {
              if (ModuleRef && typeof ModuleRef._ua_set_sync_threads === 'function') {
                ModuleRef._ua_set_sync_threads(1);
              }
            }
            return n;
          };
        }
      } catch (e) {
        sendLine('stdin patch failed: ' + e, 'stderr');
      }
      if (commandMode && typeof this._ua_init === 'function') {
        try { this._ua_init(); } catch (e) { sendLine('ua_init failed: ' + e, 'stderr'); }
      }
      runtimeReady = true;
      for (const text of pendingCommands.splice(0)) runCommand(text);
      self.postMessage({ type: 'ready' });
    },
  };
  ModuleRef = Module;

  try {
    await loadGlue(msg.glueUrl);
    const factory = self.EngineFactory;
    if (typeof factory !== 'function') {
      throw new Error('EngineFactory not found in ' + msg.glueUrl);
    }
    factory(Module);
  } catch (e) {
    self.postMessage({ type: 'error', error: String(e && e.stack || e) });
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      wasmBinary = msg.wasmBinary || null;
      boot(msg);
      break;
    case 'wasm-binary':
      // Emscripten has already been instantiated in most cases; the binary is
      // kept only as a fallback for engines that load it lazily.
      wasmBinary = msg.wasmBinary || null;
      break;
    case 'command':
      if (!commandMode) break;
      if (runtimeReady) runCommand(msg.text);
      else pendingCommands.push(String(msg.text));
      break;
    case 'start':
      if (!started && ModuleRef && !commandMode) {
        started = true;
        try {
          // Some builds embed large data as a file and expose an init hook
          // that must run before the engine's main loop touches it.
          if (typeof ModuleRef._ua_init_network === 'function') ModuleRef._ua_init_network();
          // argc=1 keeps engines whose main() exits on argc != 1 in UCI mode.
          ModuleRef._main(1, 0);
          self.postMessage({ type: 'exit' });
        } catch (e) {
          // Emscripten's exit() throws an 'unwind' sentinel.
          if (e === 'unwind') self.postMessage({ type: 'exit' });
          else self.postMessage({ type: 'error', error: String(e && e.stack || e) });
        }
      }
      break;
    case 'stop':
      self.close();
      break;
    default:
      break;
  }
};
