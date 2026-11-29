# Piece set credits

Two of the selectable piece sets use real SVG artwork instead of the
procedurally generated sets:

* **Lichess (`lichess.svg`)** — taken from the Lichess `cburnett` piece set:
  <https://github.com/lichess-org/lila/tree/master/public/piece/cburnett>
* **Wikipedia (`wikipedia.svg`)** — the Cburnett chess pieces from Wikimedia
  Commons, e.g. <https://commons.wikimedia.org/wiki/File:Chess_klt45.svg>.

Both derive from the drawings by **Cburnett**, published on Wikimedia Commons
under **CC BY-SA 3.0** (some files are dual-licensed GFDL). The original SVGs
are vendored unmodified in `assets/pieces/src/{lichess,wikipedia}/`; the sprite
sheets are assembled by `scripts/build-external-piece-sets.py`.

The generated sets (`classic`, `modern`, `neon`, `wood`, `minimal`) were drawn
for this project by `scripts/generate-piece-sets.py`.
