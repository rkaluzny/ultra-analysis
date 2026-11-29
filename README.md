# Ultra Analysis

A browser-based, multi-engine chess analysis interface built with plain HTML, CSS and JavaScript — no frameworks, no frontend build step. Every engine runs in its own Web Worker and is controlled through UCI. Engine binaries are downloaded from GitHub releases and cached in the browser.

## Quick start

```bash
python3 serve.py
# open http://127.0.0.1:8000
```

The server must send these headers for `SharedArrayBuffer` to be available:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The top badge shows **Isolation aktiv** when the page is cross-origin isolated. Without it, the workers cannot run.

## Using the analysis

- **Windows** — the board, analysis and game list are separate windows. Drag a title bar to move one, drag an edge or corner to resize it; other windows move aside instead of overlapping. Layout is saved locally. The reset-layout button in the settings popup restores the default arrangement.
- **Board** — click a piece then a target square, or drag the piece with the mouse/pointer. Illegal moves are rejected; promotions are prompted. Pieces are real SVG sets (Lichess/Cburnett, Wikipedia/Cburnett and five generated styles). `⇅` flips the board.
- **Evaluation** — a vertical bar left of the board shows White at the bottom and Black at the top; the amber centre line stays fixed at 50%. A WDL bar sits underneath. Scores and WDL from side-to-move engines are converted to White's perspective. `lowerbound`/`upperbound` appear as small `≥`/`≤` chips. If **Estimated WDL** is enabled in settings, W/D/L is derived from the evaluation when the engine reports none.
- **PV arrows** — the first move of each PV line is drawn as a thick arrow. Each engine has its own colour; deeper lines use a lighter shade of that colour.
- **FEN / PGN** — import a position or game in its own window, or copy the current FEN/PGN. Variations and comments in PGN are ignored.
- **Move list** — SAN moves with the current move and engine best-move markers; navigate with buttons or arrow keys. Branching discards later moves.
- **Engines** — select one and click **+ Add**. Several engines can analyse the same position at once. Each card shows evaluation, depth, nodes, NPS, hash, time, WDL and one row per PV line, plus live UCI options. The engine version from `id name` appears as a chip in the card header.
- **Analysis controls** — choose a limit (depth, time, nodes, infinite), MultiPV and hash, then **Analyze**, **Stop** or **Restart**. A move made during analysis sends UCI `stop` first and waits briefly for `bestmove`, so the new search usually starts on the same worker; only unresponsive engines are restarted. `ucinewgame` is sent only for the first search of a worker. If an engine aborts when reused, the app automatically retries once in a fresh worker and restarts it before later searches. The small spinner in a card shows asset downloads.
- **Settings** — piece set, piece size, coordinates, PV arrows, estimated WDL and layout reset. All preferences are stored in `localStorage`.

## Engine assets and hosting

Engine binaries are not stored in this repository. Each engine has its own GitHub release repository under `rkaluzny/<engine>-wasm`; the Stockfish builds come from `nmrugg/stockfish.js`. `js/sources.js` maps engines to files, and `js/assets.js` downloads them through a same-origin proxy (`/gh/...`) because GitHub release assets do not send CORS/CORP headers. Downloads are cached for two days and then revalidated by ETag/content-length.

On Render, deploy as a **Web Service**, not a static site: `render.yaml` starts `python3 server.py`, which serves the app and the proxy with the required COOP/COEP headers. Large assets are streamed rather than buffered. If engines fail with a 502 or "unsupported MIME type" error, the deployed `serve.py` is out of date — redeploy and hard-refresh the page.

## Limitations

- All WASM builds run single-threaded; the Threads option is not shown.
- Syzygy tablebases are not bundled.
- Some engines do not fully support `movetime` (notably Clarity); cards show a note.
- MultiPV depends on engine support.
- Koivisto and Integral are restarted before each search because of engine-side issues with a second search in one process.

## Development

```bash
node scripts/test-core.mjs        # chess rules + UCI parser
node scripts/browser-matrix.mjs  # browser smoke test (needs serve.py on :8123)
```

The engine sources, build scripts and per-engine port notes are kept out of this repository. Licences of the individual engines and networks remain those of their upstream projects.
