/*
 * board.js - interactive chessboard with SVG pieces, legal-move validation
 * and coloured PV suggestion arrows.
 */
'use strict';

import { FILES, sqName, nameToSq } from './chess.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARROW_COLORS = [
  '#22d3ee', '#f472b6', '#a3e635', '#fbbf24',
  '#c084fc', '#f87171', '#34d399', '#60a5fa',
];

function lighten(hex, amount = 0.35) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(c + (255 - c) * amount);
  return '#' + [mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)]
    .map((c) => c.toString(16).padStart(2, '0')).join('');
}

export class BoardView {
  constructor(element, { onMove } = {}) {
    this.el = element;
    this.onMove = onMove || (() => {});
    this.position = null;
    this.orientation = 'w';
    this.selected = null;
    this.legalTargets = [];
    this.lastMove = null;
    this.promotion = null;
    this.pieceSet = 'classic';
    this.showCoordinates = true;
    this.arrows = [];
    this.options = {};

    this.el.classList.add('board');
    this.arrowLayer = document.createElementNS(SVG_NS, 'svg');
    this.arrowLayer.setAttribute('class', 'pv-arrows');
    this.arrowLayer.setAttribute('viewBox', '0 0 800 800');
    this.arrowLayer.setAttribute('preserveAspectRatio', 'none');
    this.arrowLayer.setAttribute('aria-hidden', 'true');

    this.drag = null;
    this.ghost = null;
    this.suppressClick = false;
    this.spriteCache = null;
    this.lastPointer = { x: 0, y: 0 };

    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.el.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.el.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.el.addEventListener('pointercancel', () => this.onPointerUp(null));
  }

  setOptions({ pieceSet, showCoordinates, pieceScale, boardSize } = {}) {
    if (pieceSet) this.pieceSet = pieceSet;
    if (typeof showCoordinates === 'boolean') this.showCoordinates = showCoordinates;
    if (pieceScale != null) this.el.style.setProperty('--piece-scale', String(pieceScale));
    if (boardSize != null) this.el.style.setProperty('--board-size', boardSize + 'px');
    this.el.classList.toggle('no-coordinates', !this.showCoordinates);
    if (this.position) this.render();
  }

  setPosition(position, { lastMove = null, orientation = this.orientation } = {}) {
    this.position = position;
    this.lastMove = lastMove;
    this.orientation = orientation;
    this.selected = null;
    this.legalTargets = [];
    this.promotion = null;
    this.render();
  }

  flip() {
    this.orientation = this.orientation === 'w' ? 'b' : 'w';
    if (this.position) this.render();
  }

  indexFromDisplay(displayIndex) {
    return this.orientation === 'w' ? displayIndex : 63 - displayIndex;
  }

  pieceNode(piece) {
    const node = document.createElementNS(SVG_NS, 'svg');
    node.setAttribute('class', 'piece ' + piece.color);
    node.setAttribute('viewBox', '0 0 100 100');
    node.setAttribute('aria-label', piece.color + piece.type);
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `assets/pieces/${this.pieceSet}.svg#${piece.color}${piece.type.toUpperCase()}`);
    use.setAttribute('width', '100');
    use.setAttribute('height', '100');
    node.appendChild(use);
    return node;
  }

  render() {
    if (!this.position) return;
    const frag = document.createDocumentFragment();
    for (let display = 0; display < 64; display++) {
      const idx = this.indexFromDisplay(display);
      const r = Math.floor(display / 8);
      const f = display % 8;
      const square = document.createElement('div');
      square.className = 'square ' + ((r + f) % 2 === 0 ? 'light' : 'dark');
      square.dataset.index = String(idx);
      if (f === 0) square.dataset.rankLabel = String(8 - r);
      if (r === 7) square.dataset.fileLabel = FILES[f];
      const piece = this.position.squares[idx];
      if (piece) {
        const node = this.pieceNode(piece);
        node.addEventListener('dragstart', (e) => {
          this.selected = idx;
          this.showTargets(idx);
          e.dataTransfer.setData('text/plain', sqName(idx));
        });
        square.appendChild(node);
      }
      if (this.selected === idx) square.classList.add('selected');
      if (this.legalTargets.includes(idx)) {
        square.classList.add(piece || (this.position.squares[idx] && this.position.squares[idx].color !== this.position.turn)
          ? 'capture-target' : 'move-target');
      }
      if (this.lastMove && (this.lastMove.from === idx || this.lastMove.to === idx)) {
        square.classList.add('last-move');
      }
      if (this.promotion && this.promotion.to === idx) square.classList.add('promotion-square');
      frag.appendChild(square);
    }
    this.el.replaceChildren(frag, this.arrowLayer);
    this.drawArrows();
    if (this.promotion) this.showPromotionDialog();
  }

  /** lines: [{ moves: [{from,to}, ...], color? }, ...] */
  setArrows(lines = []) {
    this.arrows = (lines || []).filter((line) => line && line.moves && line.moves.length);
    this.drawArrows();
  }

  drawArrows() {
    const svg = this.arrowLayer;
    svg.replaceChildren();
    if (!this.arrows.length || !this.position) return;
    const defs = document.createElementNS(SVG_NS, 'defs');
    svg.appendChild(defs);

    this.arrows.forEach((line, lineIndex) => {
      const color = line.color || ARROW_COLORS[lineIndex % ARROW_COLORS.length];
      const gradientId = `pv-grad-${lineIndex}`;
      const markerId = `pv-head-${lineIndex}`;

      // One arrow per PV line, showing only its FIRST move.
      for (const move of line.moves.slice(0, 1)) {
        const fromDisplay = this.orientation === 'w' ? move.from : 63 - move.from;
        const toDisplay = this.orientation === 'w' ? move.to : 63 - move.to;
        const fx = (fromDisplay % 8) * 100 + 50;
        const fy = Math.floor(fromDisplay / 8) * 100 + 50;
        const tx = (toDisplay % 8) * 100 + 50;
        const ty = Math.floor(toDisplay / 8) * 100 + 50;
        const dx = tx - fx; const dy = ty - fy;
        const length = Math.hypot(dx, dy) || 1;
        const ux = dx / length; const uy = dy / length;
        // Keep both piece centres visible.
        const x1 = fx + ux * 26; const y1 = fy + uy * 26;
        const x2 = tx - ux * 26; const y2 = ty - uy * 26;
        const d = `M ${x1} ${y1} L ${x2} ${y2}`;

        // IMPORTANT: userSpaceOnUse is essential here.  With the default
        // objectBoundingBox units a vertical or horizontal arrow has a zero
        // width/height bounding box and the gradient silently disappears —
        // leaving only a tiny floating arrowhead.
        const gradient = document.createElementNS(SVG_NS, 'linearGradient');
        gradient.setAttribute('id', gradientId);
        gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
        gradient.setAttribute('x1', String(x1)); gradient.setAttribute('y1', String(y1));
        gradient.setAttribute('x2', String(x2)); gradient.setAttribute('y2', String(y2));
        for (const [offset, stopColor] of [['0', lighten(color, 0.45)], ['1', color]]) {
          const stop = document.createElementNS(SVG_NS, 'stop');
          stop.setAttribute('offset', offset);
          stop.setAttribute('stop-color', stopColor);
          gradient.appendChild(stop);
        }
        defs.appendChild(gradient);

        const marker = document.createElementNS(SVG_NS, 'marker');
        marker.setAttribute('id', markerId);
        marker.setAttribute('viewBox', '0 0 44 44');
        // The tip sits 26 units ahead of the path end (the line already stops
        // 26 units short of the target centre).  The base is far enough back
        // that the 26-unit-wide round stroke cap cannot swallow the head.
        marker.setAttribute('refX', '16'); marker.setAttribute('refY', '22');
        marker.setAttribute('markerWidth', '44'); marker.setAttribute('markerHeight', '44');
        marker.setAttribute('markerUnits', 'userSpaceOnUse');
        marker.setAttribute('orient', 'auto');
        const head = document.createElementNS(SVG_NS, 'path');
        head.setAttribute('d', 'M2 2 L42 22 L2 42 Z');
        head.setAttribute('fill', color);
        marker.appendChild(head);
        defs.appendChild(marker);

        // Dark outline first so the arrow stays visible on light squares and
        // against the pieces, then the coloured stroke on top.
        const outline = document.createElementNS(SVG_NS, 'path');
        outline.setAttribute('d', d);
        outline.setAttribute('data-dynamic', '1');
        outline.setAttribute('stroke', 'rgba(0,0,0,0.55)');
        outline.setAttribute('stroke-width', '36');
        outline.setAttribute('stroke-linecap', 'round');
        outline.setAttribute('fill', 'none');
        svg.appendChild(outline);

        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        path.setAttribute('data-dynamic', '1');
        path.setAttribute('stroke', `url(#${gradientId})`);
        path.setAttribute('stroke-width', '26');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('fill', 'none');
        path.setAttribute('opacity', '0.95');
        path.setAttribute('marker-end', `url(#${markerId})`);
        svg.appendChild(path);
      }
    });
  }

  /** Load and cache the raw symbols of a sprite sheet for drag ghosts. */
  async ensureSprite(set) {
    if (this.spriteCache && this.spriteCache.set === set) return this.spriteCache;
    const response = await fetch(`assets/pieces/${set}.svg`);
    const text = await response.text();
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const symbols = {};
    for (const symbol of doc.querySelectorAll('symbol')) symbols[symbol.id] = symbol.innerHTML;
    this.spriteCache = { set, symbols };
    return this.spriteCache;
  }

  positionGhost(x, y) {
    if (!this.ghost) return;
    this.ghost.style.left = x + 'px';
    this.ghost.style.top = y + 'px';
  }

  onPointerDown(event) {
    if (!this.position || this.promotion || event.button !== 0) return;
    const squareEl = event.target.closest('.square');
    if (!squareEl) return;
    const idx = Number(squareEl.dataset.index);
    const piece = this.position.squares[idx];
    if (!piece || piece.color !== this.position.turn) return;
    this.drag = { idx, piece, startX: event.clientX, startY: event.clientY, dragging: false };
    this.el.setPointerCapture?.(event.pointerId);
  }

  onPointerMove(event) {
    const drag = this.drag;
    if (!drag) return;
    if (!drag.dragging && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6) {
      drag.dragging = true;
      this.selected = drag.idx;
      this.showTargets(drag.idx);
      this.render();
      const squareSize = this.el.clientWidth / 8;
      // An external <use href="file.svg#id"> does not paint once the SVG is
      // moved out of the board, so build the ghost from the sprite's inline
      // symbol markup instead.
      this.ensureSprite(this.pieceSet).then(({ symbols }) => {
        if (!this.drag || !this.drag.dragging || this.drag !== drag) return;
        const gid = drag.piece.color + drag.piece.type.toUpperCase();
        const ghost = document.createElementNS(SVG_NS, 'svg');
        ghost.setAttribute('class', 'drag-ghost');
        ghost.setAttribute('viewBox', '0 0 45 45');
        ghost.style.width = squareSize + 'px';
        ghost.style.height = squareSize + 'px';
        ghost.innerHTML = symbols[gid] || '';
        document.body.appendChild(ghost);
        this.ghost = ghost;
        this.positionGhost(this.lastPointer.x, this.lastPointer.y);
      });
      this.el.classList.add('dragging-piece');
    }
    this.lastPointer = { x: event.clientX, y: event.clientY };
    if (!drag.dragging || !this.ghost) return;
    this.positionGhost(event.clientX, event.clientY);
    for (const node of this.el.querySelectorAll('.drop-target')) node.classList.remove('drop-target');
    const under = document.elementFromPoint(event.clientX, event.clientY)?.closest('.square');
    if (under && this.el.contains(under)) under.classList.add('drop-target');
  }

  onPointerUp(event) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (!drag.dragging) return; // a plain click is handled by onClick

    this.suppressClick = true;
    setTimeout(() => { this.suppressClick = false; }, 0);
    this.ghost?.remove();
    this.ghost = null;
    this.el.classList.remove('dragging-piece');

    const under = event
      ? document.elementFromPoint(event.clientX, event.clientY)?.closest('.square')
      : null;
    for (const node of this.el.querySelectorAll('.drop-target')) node.classList.remove('drop-target');
    if (under && this.el.contains(under)) {
      const to = Number(under.dataset.index);
      const move = this.position.legalMoves().find((m) => m.from === drag.idx && m.to === to);
      if (move) { this.commitMove(move); return; }
    }
    this.selected = null;
    this.legalTargets = [];
    this.render();
  }

  onClick(event) {
    if (this.suppressClick) { this.suppressClick = false; return; }
    if (!this.position || this.promotion) return;
    const squareEl = event.target.closest('.square');
    if (!squareEl) return;
    const idx = Number(squareEl.dataset.index);
    const piece = this.position.squares[idx];

    if (this.selected !== null) {
      const move = this.position.legalMoves().find((m) => m.from === this.selected && m.to === idx);
      if (move) { this.commitMove(move); return; }
    }
    if (piece && piece.color === this.position.turn) {
      this.selected = idx;
      this.showTargets(idx);
      this.render();
    } else {
      this.selected = null;
      this.legalTargets = [];
      this.render();
    }
  }

  commitMove(move) {
    if (move.promotion) {
      this.promotion = move;
      this.render();
      return;
    }
    this.selected = null;
    this.legalTargets = [];
    this.onMove(move);
  }

  showTargets(idx) {
    this.legalTargets = this.position.legalMoves().filter((m) => m.from === idx).map((m) => m.to);
  }

  showPromotionDialog() {
    const move = this.promotion;
    if (!move) return;
    const overlay = document.createElement('div');
    overlay.className = 'promotion-overlay';
    const title = document.createElement('div');
    title.className = 'promotion-title';
    title.textContent = 'Umwandlung wählen';
    overlay.appendChild(title);
    const row = document.createElement('div');
    row.className = 'promotion-row';
    for (const type of ['q', 'r', 'b', 'n']) {
      const button = document.createElement('button');
      button.className = 'promotion-choice';
      button.appendChild(this.pieceNode({ color: move.color, type }));
      button.title = { q: 'Dame', r: 'Turm', b: 'Läufer', n: 'Springer' }[type];
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        this.commitMove({ ...move, promotion: type });
      });
      row.appendChild(button);
    }
    overlay.appendChild(row);
    const cancel = document.createElement('button');
    cancel.className = 'promotion-cancel';
    cancel.textContent = 'Abbrechen';
    cancel.addEventListener('click', (e) => {
      e.stopPropagation();
      this.promotion = null;
      this.render();
    });
    overlay.appendChild(cancel);
    this.el.appendChild(overlay);
  }

  highlightMove(uci) {
    if (!uci || !this.position) return;
    this.lastMove = { from: nameToSq(uci.slice(0, 2)), to: nameToSq(uci.slice(2, 4)) };
    this.render();
  }
}

export { ARROW_COLORS, lighten };
