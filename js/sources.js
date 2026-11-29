/*
 * sources.js - where engine binaries come from.
 *
 * Every engine lives in its own GitHub repository under the `rkaluzny`
 * account.  The release assets are fetched through a same-origin proxy path
 * (see serve.py for the development implementation).  A deployed static site
 * must provide the same proxy route so COOP/COEF-compatible headers can be
 * added and cross-origin isolation keeps working.
 */

const OWNER = 'rkaluzny';
const PROXY = '/gh';

// The `wasm/` build folder is not deployed; every engine must resolve to its
// GitHub release assets.  These defaults cover the classic `engine.js` +
// `engine.wasm` builds; the wasm-bindgen entries below override them.
const own = (id, files, extra = []) => ({
  owner: OWNER, repo: `${id}-wasm`, files, extra,
  js: 'engine.js', wasm: 'engine.wasm',
});

export const ENGINE_SOURCES = {
  // Stockfish is a prebuilt release from nmrugg, with explicit file names.
  'stockfish': {
    owner: 'nmrugg', repo: 'stockfish.js',
    files: ['stockfish-19-single.js', 'stockfish-19-single.wasm'],
    js: 'stockfish-19-single.js', wasm: 'stockfish-19-single.wasm',
  },
  'stockfish-lite': {
    owner: 'nmrugg', repo: 'stockfish.js',
    files: ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'],
    js: 'stockfish-19-lite-single.js', wasm: 'stockfish-19-lite-single.wasm',
  },
  berserk: own('berserk', ['engine.js', 'engine.wasm']),
  caissa: own('caissa', ['engine.js', 'engine.wasm']),
  clarity: own('clarity', ['engine.js', 'engine.wasm']),
  clockwork: own('clockwork', ['engine.js', 'engine.wasm']),
  clover: own('clover', ['engine.js', 'engine.wasm']),
  ethereal: own('ethereal', ['engine.js', 'engine.wasm']),
  halogen: own('halogen', ['engine.js', 'engine.wasm']),
  integral: own('integral', ['engine.js', 'engine.wasm']),
  koivisto: own('koivisto', ['engine.js', 'engine.wasm']),
  obsidian: own('obsidian', ['engine.js', 'engine.wasm']),
  patricia: own('patricia', ['engine.js', 'engine.wasm']),
  plentychess: own('plentychess', ['engine.js', 'engine.wasm']),
  quanticade: own('quanticade', ['engine.js', 'engine.wasm']),
  rubichess: own('rubichess', ['engine.js', 'engine.wasm']),
  tarnished: own('tarnished', ['engine.js', 'engine.wasm']),
  reckless: { ...own('reckless', ['engine.js', 'engine_bg.wasm']), js: 'engine.js', wasm: 'engine_bg.wasm' },
  // Viridithas will be published once the upstream rate limit clears.
  viridithas: { ...own('viridithas', ['viridithas.js', 'viridithas_bg.wasm']), js: 'viridithas.js', wasm: 'viridithas_bg.wasm' },
  pawnocchio: { ...own('pawnocchio', ['pawnocchio.wasm']), js: 'pawnocchio.wasm', wasm: 'pawnocchio.wasm' },
  monty: {
    ...own('monty', ['monty.js', 'monty_bg.wasm'], ['policy.network.zst', 'value.network.zst']),
    js: 'monty.js', wasm: 'monty_bg.wasm',
  },
  princhess: { ...own('princhess', ['princhess.js', 'princhess_bg.wasm']), js: 'princhess.js', wasm: 'princhess_bg.wasm' },
};

export function releaseUrl(id, file) {
  const source = ENGINE_SOURCES[id];
  if (!source) return null;
  return `${PROXY}/${source.owner}/${source.repo}/releases/latest/download/${file}`;
}

export function sourceFor(id) {
  return ENGINE_SOURCES[id] || null;
}
