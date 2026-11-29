/*
 * engine.js - unified engine manager.
 *
 * Every engine runs in its own Web Worker.  Three worker flavours are
 * supported:
 *   emscripten - Emscripten modules driven through a SharedArrayBuffer stdin
 *                ring (the engine's original UCI loop is untouched)
 *   stockfish  - prebuilt stockfish.js worker (plain UCI strings)
 *   module     - wasm-bindgen / custom module worker (plain UCI strings)
 */
'use strict';

import { parseIdName, parseInfo, parseOption } from './uci.js';
import { START_FEN } from './chess.js';
import { fetchAsset } from './assets.js';
import { releaseUrl, sourceFor } from './sources.js';

export const ENGINE_REGISTRY = [
  { id: 'stockfish', name: 'Stockfish 19', group: 'Stockfish', worker: 'stockfish', file: 'wasm/stockfish/engine.js',
    license: 'GPL-3.0', note: 'Official WASM build, full NNUE (~95 MB), single-threaded.' },
  { id: 'stockfish-lite', name: 'Stockfish 19 Lite', group: 'Stockfish', worker: 'stockfish', file: 'wasm/stockfish-lite/engine.js',
    license: 'GPL-3.0', note: 'Small NNUE (~1.8 MB), ideal for quick analysis.' },
  { id: 'berserk', name: 'Berserk', group: 'C', worker: 'emscripten', uciMode: 'command', file: 'wasm/berserk/engine.js', license: 'GPL-3.0+' },
  { id: 'caissa', name: 'Caissa', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/caissa/engine.js', license: 'MIT' },
  { id: 'clarity', name: 'Clarity', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/clarity/engine.js', license: 'GPL-3.0+',
    note: 'Note: movetime is not fully supported by this engine (engine limitation).' },
  { id: 'clockwork', name: 'Clockwork', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/clockwork/engine.js', license: 'AGPL-3.0' },
  { id: 'clover', name: 'Clover', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/clover/engine.js', license: 'GPL-3.0+' },
  { id: 'ethereal', name: 'Ethereal', group: 'C', worker: 'emscripten', file: 'wasm/ethereal/engine.js', license: 'GPL-3.0' },
  { id: 'integral', name: 'integral', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/integral/engine.js', license: 'unspecified', restartPerSearch: true },
  { id: 'koivisto', name: 'Koivisto', group: 'C++', worker: 'emscripten', file: 'wasm/koivisto/engine.js', license: 'GPL-3.0', restartPerSearch: true },
  { id: 'patricia', name: 'Patricia', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/patricia/engine.js', license: 'MIT' },
  { id: 'plentychess', name: 'PlentyChess', group: 'C++', worker: 'emscripten', uciMode: 'command', file: 'wasm/plentychess/engine.js', license: 'GPL-3.0' },
  { id: 'quanticade', name: 'Quanticade', group: 'C', worker: 'emscripten', uciMode: 'command', file: 'wasm/quanticade/engine.js', license: 'GPL-3.0+' },
  { id: 'reckless', name: 'Reckless', group: 'Rust', worker: 'module', workerUrl: 'src/workers/reckless-worker.js', file: 'wasm/reckless/engine.js', license: 'AGPL-3.0', note: 'Single-threaded, Syzygy off; UCI adapter via wasm-bindgen.' },
  { id: 'viridithas', name: 'Viridithas', group: 'Rust', worker: 'module', workerUrl: 'src/workers/viridithas-worker.js', file: 'wasm/viridithas/engine.js', externalRing: true, license: 'AGPL-3.0' },
  { id: 'pawnocchio', name: 'Pawnocchio', group: 'Zig', worker: 'module', workerUrl: 'src/workers/pawnocchio-worker.js', file: 'wasm/pawnocchio/engine.js', externalRing: true, license: 'GPL-3.0+' },
  { id: 'monty', name: 'Monty', group: 'Rust', worker: 'module', workerUrl: 'src/workers/monty-worker.js', file: 'wasm/monty/engine.js', externalRing: true, license: 'AGPL-3.0', note: 'CPU MCTS; single-threaded, two networks (~480 MB, cached).' },
  { id: 'princhess', name: 'Princhess', group: 'Rust', worker: 'module', workerUrl: 'src/workers/princhess-worker.js', file: 'wasm/princhess/engine.js', externalRing: true, license: 'GPL-3.0', note: 'CPU MCTS; single-threaded, networks embedded (~48 MB).' },
  { id: 'halogen', name: 'Halogen', group: 'C++', worker: 'emscripten', file: 'wasm/halogen/engine.js', license: 'GPL-3.0', restartPerSearch: true, note: 'Embedded NNUE; aborts when reused after a search.' },
  { id: 'obsidian', name: 'Obsidian', group: 'C++', worker: 'emscripten', file: 'wasm/obsidian/engine.js', license: 'GPL-3.0', note: 'Embedded NNUE; scalar wasm fallback.' },
  { id: 'rubichess', name: 'RubiChess', group: 'C++', worker: 'emscripten', file: 'wasm/rubichess/engine.js', license: 'GPL-3.0', note: 'Embedded NNUE; scalar wasm build.' },
  { id: 'tarnished', name: 'Tarnished', group: 'C++', worker: 'emscripten', file: 'wasm/tarnished/engine.js', license: 'GPL-3.0', note: 'Embedded NNUE; single-threaded stdin bridge.' },
];

const RING_CAPACITY = 1 << 16;

/** Apply the GitHub-release source map to an engine specification. */
function remoteSpec(spec) {
  const source = sourceFor(spec.id);
  if (!source) return spec;
  const resolved = { ...spec };
  if (source.js) resolved.file = releaseUrl(spec.id, source.js);
  if (source.wasm) resolved.wasmFile = releaseUrl(spec.id, source.wasm);
  resolved.extraAssets = (source.extra || []).map((file) => releaseUrl(spec.id, file));
  return resolved;
}

async function cachedWasm(url, client) {
  try {
    return await fetchAsset(url, (loaded, total) => {
      client?.emit('download', { loaded, total, url });
    });
  } catch (e) {
    client?.emit('engine-error', { line: 'Asset download failed: ' + e.message });
    return null;
  }
}

class CommandRing {
  constructor(ctlBuffer, dataBuffer) {
    this.ctl = ctlBuffer ? new Int32Array(ctlBuffer) : new Int32Array(new SharedArrayBuffer(8));
    this.ring = dataBuffer ? new Uint8Array(dataBuffer) : new Uint8Array(new SharedArrayBuffer(RING_CAPACITY));
    this.pending = [];
    this.flushing = false;
  }

  write(text) {
    this.pending.push(String(text));
    this.flush();
  }

  flush() {
    if (this.flushing) return;
    this.flushing = true;
    while (this.pending.length) {
      const bytes = new TextEncoder().encode(this.pending[0] + '\n');
      const head = Atomics.load(this.ctl, 0);
      const tail = Atomics.load(this.ctl, 1);
      const used = tail - head;
      if (used + bytes.length > this.ring.length) {
        // Producer side must never block the UI thread; retry on next tick.
        this.flushing = false;
        setTimeout(() => this.flush(), 10);
        return;
      }
      for (let i = 0; i < bytes.length; i++) this.ring[(tail + i) % this.ring.length] = bytes[i];
      Atomics.store(this.ctl, 1, tail + bytes.length);
      Atomics.notify(this.ctl, 1);
      this.pending.shift();
    }
    this.flushing = false;
  }
}

let clientCounter = 0;

export class EngineClient extends EventTarget {
  constructor(spec, manager) {
    super();
    this.spec = spec;
    this.manager = manager;
    this.id = `${spec.id}-${++clientCounter}`;
    this.worker = null;
    this.ring = null;
    this.status = 'idle';
    this.ready = false;
    this.searching = false;
    this.options = {};
    this.info = {}; // multipv -> last complete info line
    this.progress = {}; // multipv -> { depth, currmove, currmovenumber }
    this.bestmove = null;
    this.lastLine = '';
    this.error = null;
    this.lastInfoAt = 0;
    this.limits = null;
    this.pendingCommands = [];
    this.needsRestart = false;
    this.resetting = false;
    this.hasSearched = false;
    this.lastSettings = null;
    this.restartPromise = null;
    this.crashWatcher = null;
    this.crashOnReuse = false;
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /**
   * The single view of an engine's data used by the whole UI.
   *
   * Statistics (score, WDL, nodes, NPS, hash, PV, ...) always come from the
   * last *complete* info line.  Only depth and the current move / move number
   * are taken from the newest `currmove` progress line.  This way a stream of
   * `info depth N currmove ...` lines never blanks or overwrites the search
   * information that was reported for the last finished depth.
   */
  infoFor(slot = '1') {
    const complete = this.info[slot] || {};
    const progress = this.progress[slot] || {};
    const merged = { ...complete };
    if (progress.depth != null) merged.depth = progress.depth;
    if (progress.currmove != null) merged.currmove = progress.currmove;
    if (progress.currmovenumber != null) merged.currmovenumber = progress.currmovenumber;
    return merged;
  }

  /** All slots, each as a merged info object (includes progress-only slots). */
  allInfo() {
    const slots = new Set([...Object.keys(this.info), ...Object.keys(this.progress)]);
    return Object.fromEntries([...slots]
      .sort((a, b) => Number(a) - Number(b))
      .map((slot) => [slot, this.infoFor(slot)]));
  }

  setStatus(status) {
    if (this.status !== status) {
      this.status = status;
      this.emit('status', { status });
    }
  }

  handleLine(raw, stream = 'stdout') {
    const line = String(raw).trim();
    if (!line) return;
    this.lastLine = line;
    this.lastInfoAt = Date.now();
    this.emit('line', { line, stream });

    if (line.startsWith('option name ')) {
      const option = parseOption(line);
      if (option) {
        this.options[option.name] = option;
        this.emit('options', { options: this.options });
      }
      return;
    }
    if (line.startsWith('id name ')) {
      const identity = parseIdName(line);
      if (identity) {
        this.idName = identity.name;
        this.version = identity.version;
        this.emit('identity', identity);
      }
      return;
    }
    // The prebuilt Stockfish workers print a banner instead of `id name` on
    // their first UCI handshake; use it as the identity if nothing better has
    // arrived yet (a later, proper `id name` still wins).
    if (!this.idName && this.spec.group === 'Stockfish' && /WASM by/i.test(line)) {
      const banner = line.split(/\s+WASM\s+by\s+/i)[0].trim();
      const identity = parseIdName('id name ' + banner);
      if (identity) {
        this.idName = identity.name;
        this.version = identity.version;
        this.emit('identity', identity);
      }
      return;
    }
    if (line === 'uciok') { this.emit('uciok', {}); return; }
    if (line === 'readyok') {
      this.ready = true;
      if (!this.searching && !this.resetting) this.setStatus('ready');
      this.emit('ready', {});
      return;
    }
    if (line.startsWith('bestmove')) {
      const tokens = line.split(/\s+/);
      this.bestmove = tokens[1] && tokens[1] !== '(none)' ? tokens[1] : null;
      this.progress = {};
      this.searching = false;
      this.hasSearched = true;
      this.setStatus('ready');
      this.emit('bestmove', { bestmove: this.bestmove, ponder: tokens[3] || null });
      return;
    }
    if (line.startsWith('info ')) {
      const info = parseInfo(line);
      if (!info || !(info.depth != null || info.score != null || info.mate != null || info.currmove)) {
        return;
      }
      const slot = info.multipv || 1;
      if (info.currmove) {
        // `info depth N currmove ... currmovenumber M` is progress, not a
        // completed search result.  Keep the last complete info untouched and
        // only expose the current move / depth to the UI.
        const previous = this.progress[slot] || {};
        this.progress[slot] = {
          depth: info.depth != null ? info.depth : previous.depth,
          currmove: info.currmove,
          currmovenumber: info.currmovenumber != null ? info.currmovenumber : previous.currmovenumber,
        };
        // Notify through the same `info` channel so every consumer (engine
        // card, eval bar, arrows) refreshes with the merged view.  The old
        // `progress` event is kept as an alias for external listeners.
        const merged = this.infoFor(slot);
        this.emit('info', { info: merged, slot, all: this.allInfo(), progress: true });
        this.emit('progress', { progress: this.progress[slot], slot });
        return;
      }
      // A complete info line is also partial in the UCI sense: absent fields
      // (null / empty PV in the parser) must not wipe out earlier valid values.
      const merged = { ...(this.info[slot] || {}) };
      for (const [key, value] of Object.entries(info)) {
        if (value === null || value === undefined) continue;
        if (Array.isArray(value) && value.length === 0) continue;
        merged[key] = value;
      }
      this.info[slot] = merged;
      this.emit('info', { info: merged, slot, all: this.allInfo() });
      return;
    }
    if (line.startsWith('error') || line.toLowerCase().includes('abort')) {
      this.error = line;
      this.emit('engine-error', { line });
    }
  }

  async start() {
    if (this.worker) return;
    const glueUrl = new URL(this.spec.file, document.baseURI).href;
    if (!this.resetting) this.setStatus('loading');
    this.error = null;
    const spec = this.spec;
    const workerUrl = spec.worker === 'emscripten'
      ? 'src/workers/emscripten-worker.js'
      : spec.worker === 'stockfish'
        ? 'src/workers/stockfish-worker.js'
        : spec.workerUrl || 'src/workers/module-worker.js';

    try {
      const options = spec.worker === 'module' ? { type: 'module' } : {};
      this.worker = new Worker(new URL(workerUrl, document.baseURI), options);
    } catch (e) {
      this.error = 'Could not start worker: ' + e.message;
      this.setStatus('error');
      this.emit('engine-error', { line: this.error });
      return;
    }

    this.worker.onerror = (e) => {
      this.error = e.message || 'Worker error';
      this.setStatus('error');
      this.emit('engine-error', { line: this.error });
    };

    this.worker.onmessage = (event) => this.onWorkerMessage(event.data);

    if (spec.worker === 'emscripten') {
      this.ring = new CommandRing();
      // Cache the WASM binary on the main thread before booting the worker so
      // repeated analyses never download it twice.
      const wasmUrl = spec.wasmFile || spec.file.replace(/\.js$/, '.wasm');
      const binary = await cachedWasm(wasmUrl, this);
      this.worker.postMessage({
        type: 'init',
        ctl: this.ring.ctl.buffer,
        data: this.ring.ring.buffer,
        glueUrl,
        wasmBinary: binary,
        commandMode: this.spec.uciMode === 'command',
      });
    } else {
      const boot = { type: 'boot', glueUrl };
      // Module workers normally fetch their WASM themselves from the glue URL.
      // Send the cached bytes instead so the proxy only has to serve the glue.
      if (spec.wasmFile) {
        const binary = await cachedWasm(spec.wasmFile, this);
        if (binary) { boot.wasm = binary; boot.wasmUrl = spec.wasmFile; }
      }
      if (boot.wasm) this.worker.postMessage(boot, [boot.wasm]);
      else this.worker.postMessage(boot);
    }
  }

  onWorkerMessage(data) {
    if (!data) return;
    if (typeof data === 'string') { this.handleLine(data); return; }
    switch (data.type) {
      case 'line': this.handleLine(data.line, data.stream); break;
      case 'ready':
        if (data.ctl && data.data) {
          // Worker-created ring (viridithas / pawnocchio adapters).
          this.ring = new CommandRing(data.ctl, data.data);
          for (const command of this.pendingCommands.splice(0)) this.ring.write(command);
        }
        if (data.ctl || (this.spec.worker === 'emscripten' && this.spec.uciMode !== 'command')) {
          this.worker.postMessage({ type: 'start' });
          if (!this.resetting) this.setStatus('starting');
        } else {
          this.ready = true;
          if (!this.searching && !this.resetting) this.setStatus('ready');
        }
        break;
      case 'error':
        this.error = data.error;
        this.setStatus('error');
        this.emit('engine-error', { line: data.error });
        // An aborted WASM engine can no longer be used; let analyse() retry
        // the same request in a fresh worker instead of surfacing the crash.
        if (this.crashWatcher) {
          const watcher = this.crashWatcher;
          this.crashWatcher = null;
          watcher();
        }
        break;
      case 'exit':
        this.searching = false;
        if (!this.resetting) this.setStatus('ready');
        break;
      case 'module-ready':
        this.ready = true;
        if (!this.searching && !this.resetting) this.setStatus('ready');
        break;
      default: break;
    }
  }

  send(command) {
    if (!this.worker) {
      this.start().then(() => this.send(command));
      return;
    }
    if (this.spec.worker === 'emscripten' && this.spec.uciMode === 'command') {
      this.worker.postMessage({ type: 'command', text: command });
    } else if (this.spec.externalRing || this.spec.worker === 'emscripten') {
      if (this.ring) this.ring.write(command);
      else if (this.spec.externalRing) {
        this.pendingCommands.push(command);
        this.start();
      } else {
        this.start().then(() => this.ring && this.ring.write(command));
      }
    } else {
      this.worker.postMessage(command);
    }
  }

  configure(settings) {
    const hash = Math.max(1, Math.min(4096, Number(settings.hash) || 32));
    const multipv = Math.max(1, Math.min(8, Number(settings.multipv) || 1));
    this.send(`setoption name Hash value ${hash}`);
    // Kein Threads-Handling: alle wasm-Builds laufen effektiv single-threaded.
    if ('MultiPV' in this.options || multipv > 1) {
      this.send(`setoption name MultiPV value ${multipv}`);
    }
    if (settings.options) {
      for (const [name, value] of Object.entries(settings.options)) {
        const option = this.options[name];
        if (!option) continue;
        if (option.type === 'button') this.send(`setoption name ${name}`);
        else this.send(`setoption name ${name} value ${value}`);
      }
    }
    this.send('isready');
  }

  /** Kill the worker outright: the only reliable stop for synchronous wasm searches. */
  killWorker() {
    if (this.worker) {
      try { this.worker.terminate(); } catch (_) { /* ignore */ }
    }
    this.worker = null;
    this.ring = null;
    this.ready = false;
    this.searching = false;
    this.pendingCommands = [];
    this.needsRestart = true;
    this.hasSearched = false;
  }

  /** Terminate and boot a fresh engine process, then re-apply UCI settings. */
  async hardReset(settings) {
    this.killWorker();
    this.resetting = true;
    this.info = {};
    this.progress = {};
    this.bestmove = null;
    this.emit('reset', {});
    // Keep the UI in "searching" state while the fresh worker boots.
    this.setStatus('searching');
    if (settings) this.lastSettings = settings;
    await new Promise((resolve) => {
      let done = false;
      let timer;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.removeEventListener('ready', finish);
        this.removeEventListener('engine-error', finish);
        resolve();
      };
      timer = setTimeout(finish, 12000);
      this.addEventListener('ready', finish);
      this.addEventListener('engine-error', finish);
      this.initialise().catch(finish);
    });
    this.needsRestart = false;
    this.resetting = false;
    if (this.lastSettings) this.configure(this.lastSettings);
  }

  /** Resolve true if the worker aborts within `ms`, false on timeout. */
  watchCrash(ms = 1200) {
    if (this.crashWatcher) this.crashWatcher(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.crashWatcher === onCrash) this.crashWatcher = null;
        resolve(false);
      }, ms);
      const onCrash = () => { clearTimeout(timer); resolve(true); };
      this.crashWatcher = onCrash;
    });
  }

  /** Ask the engine to stop via UCI; resolve true when bestmove arrives. */
  softStop(timeout = 1200) {
    if (!this.searching || !this.worker) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      let timer;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.removeEventListener('bestmove', onBestmove);
        resolve(ok);
      };
      const onBestmove = () => finish(true);
      this.addEventListener('bestmove', onBestmove);
      timer = setTimeout(() => finish(false), timeout);
      try { this.send('stop'); } catch (_) { finish(false); }
    });
  }

  analyse(fen, moves, goCommand, settings) {
    this.pendingAnalyse = { fen, moves, goCommand, settings };
    if (this.restartPromise) return this.restartPromise;

    let resolveRestart;
    const done = new Promise((resolve) => { resolveRestart = resolve; });
    this.restartPromise = done;

    let pump;
    pump = async () => {
      const request = this.pendingAnalyse;
      this.pendingAnalyse = null;
      if (!request) return;
      const run = () => {
        const { fen: f, moves: ms, settings: cfg } = request;
        let go = request.goCommand;
        if (this.spec.worker === 'emscripten' && /\binfinite\b/.test(go)) go = 'go depth 20';
        this.info = {};
        this.progress = {};
        this.bestmove = null;
        this.searching = true;
        this.setStatus('searching');
        this.configure(cfg);
        // `ucinewgame` starts a new game, not a new position in the same game.
        // Several engines abort if it follows a finished search, so only send
        // it on the first search of a fresh worker.
        if (!this.hasSearched) this.send('ucinewgame');
        this.send('position ' + (!f || f === START_FEN ? 'startpos' : 'fen ' + f) +
          (ms && ms.length ? ' moves ' + ms.join(' ') : ''));
        this.send('isready');
        this.lastGoCommand = go;
        this.send(go);
      };

      const execute = async (allowRetry) => {
        const restartNext = this.spec.restartPerSearch || this.crashOnReuse;
        if (this.searching) {
          // Prefer a normal UCI stop: the worker stays alive and the new
          // search starts at once.  Only restart when the engine never
          // reports bestmove, or when it is known to crash on reuse.
          if (restartNext) {
            await this.hardReset(request.settings);
          } else if (!(await this.softStop(1200))) {
            await this.hardReset(request.settings);
          }
        } else if (this.needsRestart || !this.worker
          || (restartNext && this.hasSearched)
          || (this.lastGoCommand && !this.bestmove)) {
          await this.hardReset(request.settings);
        }

        const crashed = this.watchCrash(1200);
        run();
        if (await crashed && allowRetry) {
          // The engine aborted on a reused process.  Remember that and replay
          // the exact same request once in a fresh worker.
          this.crashOnReuse = true;
          await this.hardReset(request.settings);
          await execute(false);
        }
      };

      try {
        await execute(true);
      } finally {
        if (this.pendingAnalyse) {
          pump(); // keep the promise pending for the queued request
          return;
        }
        this.restartPromise = null;
        resolveRestart();
      }
    };

    pump().catch((e) => {
      this.error = String(e);
      this.restartPromise = null;
      resolveRestart();
    });
    return done;
  }

  async stop() {
    if (!this.worker) return;
    if (await this.softStop(1200)) {
      this.setStatus('ready');
      return;
    }
    this.killWorker();
    this.resetting = false;
    this.info = {};
    this.progress = {};
    this.setStatus('ready');
  }

  restart() { return this.stop(); }

  terminate() {
    this.killWorker();
    this.setStatus('idle');
  }

  async initialise() {
    await this.start();
    this.send('uci');
    this.send('isready');
  }
}

export class EngineManager {
  constructor() {
    this.clients = new Map();
  }

  get(id, spec) {
    if (!this.clients.has(id)) {
      const found = spec || ENGINE_REGISTRY.find((e) => e.id === id);
      if (!found) throw new Error('Unbekannter Engine-Typ: ' + id);
      this.clients.set(id, new EngineClient(remoteSpec(found), this));
    }
    return this.clients.get(id);
  }

  remove(id) {
    const client = this.clients.get(id);
    if (client) client.terminate();
    this.clients.delete(id);
  }

  stopAll() {
    for (const client of this.clients.values()) client.stop();
  }

  terminateAll() {
    for (const client of this.clients.values()) client.terminate();
    this.clients.clear();
  }
}
