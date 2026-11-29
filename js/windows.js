/*
 * windows.js - free-floating, draggable and resizable analysis windows.
 *
 * Each .panel inside .workspace gets a position/size (persisted in
 * localStorage).  The header is the drag handle; eight edge/corner grips
 * resize the window.  On narrow screens CSS turns the panels back into a
 * normal stacked flow and this module leaves them alone.
 */
'use strict';

const STORAGE_KEY = 'ultra-analysis-windows-v1';
const DIRS = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

function loadLayout() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); }
  catch (_) { return null; }
}

let saveLayout = () => {};
let applyLayout = () => {};
let resetLayout = () => {};

export function initWindows({ onChange } = {}) {
  const workspace = document.querySelector('.workspace');
  if (!workspace) return { reset: () => {} };
  const panels = [...workspace.querySelectorAll('.panel')];
  const isMobile = () => window.matchMedia('(max-width: 980px)').matches;

  saveLayout = (layout) => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)); } catch (_) { /* ignore */ }
  };
  const stored = loadLayout();
  // Layouts saved before the FEN/PGN window existed lack the `tools` entry.
  let layout = stored && stored.tools ? stored : defaultLayout();

  function defaultLayout() {
    const w = workspace.clientWidth || 1600;
    const h = workspace.clientHeight || 800;
    const boardW = Math.round(Math.min(700, Math.max(430, w * 0.40)));
    const movesW = Math.round(Math.min(340, Math.max(260, w * 0.18)));
    const analysisW = Math.max(380, w - boardW - movesW - 36);
    const top = 10;
    const fullH = Math.max(260, h - 20);
    const toolsH = Math.min(300, Math.max(220, Math.round(h * 0.28)));
    const boardH = Math.max(320, fullH - toolsH - 12);
    return {
      board: { x: 10, y: top, w: boardW, h: boardH },
      tools: { x: 10, y: top + boardH + 12, w: boardW, h: toolsH },
      analysis: { x: 10 + boardW + 12, y: top, w: analysisW, h: fullH },
      moves: { x: 10 + boardW + analysisW + 24, y: top, w: movesW, h: fullH },
    };
  }

  const keyOf = (panel) => panel.classList.contains('board-panel') ? 'board'
    : panel.classList.contains('tools-panel') ? 'tools'
      : panel.classList.contains('analysis-panel') ? 'analysis' : 'moves';

  function geometry(panel) {
    const g = layout[keyOf(panel)] || { x: 10, y: 10, w: 500, h: 400 };
    const maxW = workspace.clientWidth - 8;
    const maxH = workspace.clientHeight - 8;
    return {
      x: Math.max(0, Math.min(g.x, Math.max(0, maxW - 260))),
      y: Math.max(0, Math.min(g.y, Math.max(0, maxH - 160))),
      w: Math.max(260, Math.min(g.w, Math.max(260, maxW))),
      h: Math.max(220, Math.min(g.h, Math.max(220, maxH))),
    };
  }

  function fitBoard() {
    const panel = workspace.querySelector('.board-panel');
    if (!panel || !panel.querySelector('.stage')) return;
    const stage = panel.querySelector('.stage');
    const setSize = (value) => stage.style.setProperty('--board-size', Math.round(value) + 'px');
    const reserved = () => ['wdl-panel', 'stage-status', 'nav-bar', 'tools', 'panel-head']
      .reduce((sum, cls) => sum + (panel.querySelector('.' + cls)?.offsetHeight || 0), 0);

    // Start small so the surrounding blocks settle, then grow until the
    // available height is exhausted.  This keeps the board bottom visible.
    setSize(140);
    let size = Math.max(140, panel.clientWidth - 28 - 53);
    for (let i = 0; i < 6; i++) {
      setSize(size);
      const availableH = panel.clientHeight - reserved() - 24;
      const next = Math.max(140, Math.min(size, availableH));
      if (next >= size - 2) { size = next; break; }
      size = next;
    }
    setSize(size);
    const overflow = panel.scrollHeight - panel.clientHeight;
    if (overflow > 0) setSize(Math.max(140, size - overflow));
  }

  applyLayout = () => {
    if (isMobile()) {
      panels.forEach((panel) => {
        panel.style.left = ''; panel.style.top = '';
        panel.style.width = ''; panel.style.height = '';
      });
      requestAnimationFrame(() => { fitBoard(); onChange?.(); });
      return;
    }
    panels.forEach((panel) => {
      const g = geometry(panel);
      panel.style.left = g.x + 'px';
      panel.style.top = g.y + 'px';
      panel.style.width = g.w + 'px';
      panel.style.height = g.h + 'px';
    });
    layout = Object.fromEntries(panels.map((panel) => {
      const key = keyOf(panel);
      return [key, geometry(panel)];
    }));
    requestAnimationFrame(() => { fitBoard(); onChange?.(); });
  };

  const intersects = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x
    && a.y < b.y + b.h && a.y + a.h > b.y;

  /** Push neighbouring windows out of the moved/resized window's way. */
  function resolveOverlaps(sourceKey) {
    const source = layout[sourceKey];
    if (!source) return;
    const maxW = workspace.clientWidth;
    const maxH = workspace.clientHeight;
    for (const key of Object.keys(layout)) {
      if (key === sourceKey) continue;
      const other = layout[key];
      if (!intersects(source, other)) continue;
      const ox = Math.min(source.x + source.w, other.x + other.w) - Math.max(source.x, other.x);
      const oy = Math.min(source.y + source.h, other.y + other.h) - Math.max(source.y, other.y);
      if (ox > 0 && ox <= oy) {
        if (source.x + source.w / 2 <= other.x + other.w / 2) {
          const shift = Math.min(ox, Math.max(0, maxW - (other.x + other.w)));
          other.x += shift;
          other.w = Math.max(260, other.w - shift - (ox - shift));
        } else {
          other.w = Math.max(260, other.w - ox);
        }
      } else if (oy > 0) {
        if (source.y + source.h / 2 <= other.y + other.h / 2) {
          const shift = Math.min(oy, Math.max(0, maxH - (other.y + other.h)));
          other.y += shift;
          other.h = Math.max(220, other.h - shift - (oy - shift));
        } else {
          other.h = Math.max(220, other.h - oy);
        }
      }
      other.x = Math.max(0, Math.min(other.x, maxW - 260));
      other.y = Math.max(0, Math.min(other.y, maxH - 220));
    }
  }

  function startDrag(event, panel, mode) {
    if (isMobile() || event.button !== 0) return;
    const target = event.target;
    if (mode === 'move' && target.closest('button,input,select,textarea,a,summary,.tool-tab')) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const box = geometry(panel);
    const start = { px: event.clientX, py: event.clientY, gx: box.x, gy: box.y, gw: box.w, gh: box.h };
    panel.classList.add(mode === 'move' ? 'dragging' : 'resizing');
    handle.setPointerCapture?.(event.pointerId);

    const maxW = workspace.clientWidth;
    const maxH = workspace.clientHeight;
    const onMove = (e) => {
      const dx = e.clientX - start.px;
      const dy = e.clientY - start.py;
      let x = start.gx; let y = start.gy; let w = start.gw; let h = start.gh;
      if (mode === 'move') {
        x = Math.max(0, Math.min(maxW - w, start.gx + dx));
        y = Math.max(0, Math.min(maxH - h, start.gy + dy));
      } else {
        if (mode.includes('e')) w = Math.max(260, Math.min(maxW - x, start.gw + dx));
        if (mode.includes('s')) h = Math.max(220, Math.min(maxH - y, start.gh + dy));
        if (mode.includes('w')) {
          const nx = Math.max(0, Math.min(start.gx + start.gw - 260, start.gx + dx));
          w = start.gw + (start.gx - nx); x = nx;
        }
        if (mode.includes('n')) {
          const ny = Math.max(0, Math.min(start.gy + start.gh - 220, start.gy + dy));
          h = start.gh + (start.gy - ny); y = ny;
        }
      }
      const key = keyOf(panel);
      Object.assign(layout[key], { x, y, w, h });
      resolveOverlaps(key);
      applyLayout();
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      panel.classList.remove('dragging', 'resizing');
      saveLayout(layout);
      fitBoard(); onChange?.();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  panels.forEach((panel) => {
    const head = panel.querySelector('.panel-head');
    if (head) head.addEventListener('pointerdown', (e) => startDrag(e, panel, 'move'));
    DIRS.forEach((dir) => {
      const grip = document.createElement('div');
      grip.className = 'win-resize';
      grip.dataset.dir = dir;
      panel.appendChild(grip);
      grip.addEventListener('pointerdown', (e) => startDrag(e, panel, dir));
    });
  });

  resetLayout = () => { layout = defaultLayout(); applyLayout(); saveLayout(layout); };
  window.addEventListener('resize', applyLayout);
  applyLayout();

  return { reset: () => resetLayout() };
}

export { resetLayout };
