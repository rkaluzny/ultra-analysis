/*
 * main.js - application wiring: board, move list, FEN/PGN and engine panels.
 */
'use strict';

import { Position, START_FEN, buildGameFromUci, parsePgn } from './chess.js';
import { BoardView, lighten } from './board.js';
import { EngineManager, ENGINE_REGISTRY } from './engine.js';
import { buildGoCommand, formatScore, scoreCp } from './uci.js';
import { initWindows } from './windows.js';
import { fetchAsset } from './assets.js';
import { releaseUrl, sourceFor } from './sources.js';

const $ = (id) => document.getElementById(id);
const manager = new EngineManager();
const SETTINGS_KEY = 'ultra-analysis-ui-settings';
const DEFAULT_UI = {
  pieceSet: 'lichess', pieceScale: 100,
  showCoordinates: true, showArrows: true, artificialWdl: false,
};
const ENGINE_COLORS = [
  '#22d3ee', '#a78bfa', '#f472b6', '#fbbf24',
  '#34d399', '#fb7185', '#60a5fa', '#f59e0b',
];

function engineColor(client) {
  if (!client.color) {
    let hash = 0;
    for (const char of client.spec.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    client.color = ENGINE_COLORS[hash % ENGINE_COLORS.length];
  }
  return client.color;
}
const state = {
  game: buildGameFromUci([]),
  ply: 0,
  analysisRunning: false,
  active: new Map(),
  engineAvailability: {},
  ui: loadUiSettings(),
};

function loadUiSettings() {
  try {
    return { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch (_) { return { ...DEFAULT_UI }; }
}

function saveUiSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.ui)); } catch (_) { /* ignore */ }
}

function applyUiSettings() {
  const ui = state.ui;
  board.setOptions({
    pieceSet: ui.pieceSet,
    showCoordinates: ui.showCoordinates,
    pieceScale: ui.pieceScale / 100,
  });
  $('pieceSet').value = ui.pieceSet;
  $('pieceScale').value = String(ui.pieceScale);
  $('pieceScaleValue').textContent = ui.pieceScale + ' %';
  $('showCoordinates').checked = !!ui.showCoordinates;
  $('showArrows').checked = !!ui.showArrows;
  $('artificialWdl').checked = !!ui.artificialWdl;
  saveUiSettings();
  updateArrows();
}

/** Drop caches written by older loader versions (stale snippet URLs). */
async function purgeOldCaches() {
  if (!('caches' in globalThis)) return;
  for (const name of ['ultra-analysis-assets-v1', 'ultra-analysis-assets-v2',
                      'ultra-analysis-wasm-v1', 'ultra-analysis-wasm-v2']) {
    try { await caches.delete(name); } catch (_) { /* ignore */ }
  }
  for (const key of ['ultra-analysis-assets-meta', 'ultra-analysis-assets-meta-v2']) {
    try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
  }
}

/** Pre-fetch every release asset of an engine before it is used. */
async function warmEngine(id) {
  const source = sourceFor(id);
  if (!source) return false;
  try {
    for (const file of source.files) await fetchAsset(releaseUrl(id, file));
    return true;
  } catch (e) {
    console.error('Asset download failed', e);
    return false;
  }
}

/* ---------------- formatting helpers ---------------- */

function compactNumber(value) {
  if (value == null || !Number.isFinite(Number(value))) return '–';
  const n = Number(value);
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(abs >= 1e10 ? 0 : 1) + 'G';
  if (abs >= 1e6) return (n / 1e6).toFixed(abs >= 1e7 ? 0 : 1) + 'M';
  if (abs >= 1e3) return (n / 1e3).toFixed(abs >= 1e4 ? 0 : 1) + 'K';
  return String(Math.round(n));
}

function hashPercent(info) {
  if (!info || info.hashfull == null) return null;
  // UCI hashfull is per mille (0..1000), so divide by 10 for percent.
  return Math.max(0, Math.min(100, Number(info.hashfull) / 10));
}

function wdlPercentages(info) {
  if (!info || !Array.isArray(info.wdl) || info.wdl.length < 3) return null;
  const nums = info.wdl.map((v) => Math.max(0, Number(v) || 0));
  const sum = nums[0] + nums[1] + nums[2];
  if (!sum) return null;
  // UCI reports per-mille values; normalising by the sum handles both
  // 0..1000 and already-normalised 0..100 inputs.
  return nums.map((v) => (v / sum) * 100);
}

/**
 * UCI scores and WDL values are always from the side-to-move's point of view.
 * The UI displays everything from White's perspective, so flip the signs /
 * swap W/D/L when Black is to move.
 */
function whiteRelative(info) {
  if (!info) return null;
  if (currentPosition().turn === 'w') return info;
  const converted = { ...info };
  if (info.score != null) converted.score = -info.score;
  if (info.mate != null) converted.mate = -info.mate;
  if (Array.isArray(info.wdl) && info.wdl.length >= 3) {
    converted.wdl = [info.wdl[2], info.wdl[1], info.wdl[0]];
  }
  return converted;
}

/**
 * Estimate WDL from a centipawn/mate score for engines that do not report
 * their own WDL.  Returns side-to-move relative values, like UCI does.
 */
function estimateWdl(info) {
  if (!info || (info.score == null && info.mate == null)) return null;
  const cp = scoreCp(info);
  const winProb = 1 / (1 + Math.exp(-cp / 250));
  const draw = Math.exp(-Math.abs(cp) / 120) * 0.5;
  const win = (1 - draw) * winProb;
  const loss = (1 - draw) * (1 - winProb);
  return [win, draw, loss];
}

/** Apply the White-perspective conversion, optionally estimating missing WDL. */
function displayedRelative(info) {
  if (!info) return null;
  if (info.wdl || !state.ui.artificialWdl) return whiteRelative(info);
  return whiteRelative({ ...info, wdl: estimateWdl(info) });
}

/** UCI score bounds get a compact symbol plus a tooltip instead of long text. */
function boundSymbol(info) {
  if (!info || !info.scoreBound) return '';
  return info.scoreBound === 'lowerbound' ? '≥' : '≤';
}

function boundLabel(info) {
  if (!info || !info.scoreBound) return '';
  return info.scoreBound === 'lowerbound' ? 'Lower bound (lowerbound)' : 'Upper bound (upperbound)';
}

/** All MultiPV slots of a client, each already merged with currmove progress. */
function infoSlots(client) {
  const slots = new Set([...Object.keys(client.info), ...Object.keys(client.progress)]);
  return [...slots]
    .sort((a, b) => Number(a) - Number(b))
    .map((slot) => [slot, client.infoFor(slot)]);
}

/** Round WDL percentages so that they always add up to exactly 100. */
function formatWdl(wdl) {
  if (!wdl) return null;
  const floors = wdl.map((v) => Math.floor(v));
  const remainder = 100 - floors.reduce((a, b) => a + b, 0);
  const order = wdl.map((v, i) => [v - floors[i], i])
    .sort((a, b) => b[0] - a[0]).slice(0, Math.max(0, remainder)).map(([, i]) => i);
  const rounded = floors.slice();
  for (const i of order) rounded[i] += 1;
  return rounded;
}

/* ---------------- board / game state ---------------- */

const board = new BoardView($('board'), { onMove: (move) => applyUserMove(move) });
let layoutManager = null;

function currentPosition() { return state.game.positions[state.ply]; }
function currentMoves() { return state.game.moves.slice(0, state.ply).map((m) => m.uci); }

function applyUserMove(move) {
  const pos = currentPosition();
  const uci = pos.toUci(move);
  const san = pos.toSan(move);
  const fenBefore = pos.fen();
  // Discard future moves when branching from an earlier position.
  state.game.moves.length = state.ply;
  state.game.positions.length = state.ply + 1;
  state.game.fenList.length = state.ply + 1;
  state.game.moves.push({ uci, san, fenBefore });
  const next = pos.clone();
  next.apply(move);
  state.game.positions.push(next);
  state.game.fenList.push(next.fen());
  state.ply++;
  updateBoard();
  updateMoveList();
  updateEval();
  if (state.analysisRunning) startAnalysis();
}

function updateBoard() {
  const last = state.ply > 0 ? state.game.moves[state.ply - 1].uci : null;
  board.setPosition(currentPosition(), { lastMove: last ? {
    from: uciFromSquare(last.slice(0, 2)),
    to: uciFromSquare(last.slice(2, 4)),
  } : null });
  $('plyLabel').textContent = `${state.ply} / ${state.game.moves.length}`;
  $('fenInput').value = currentPosition().fen();
  $('turnIndicator').textContent = currentPosition().turn === 'w' ? 'White to move' : 'Black to move';
  const over = currentPosition().isGameOver();
  $('gameStatus').textContent = over.over
    ? (over.reason === 'checkmate' ? 'Checkmate' : over.reason === 'stalemate' ? 'Stalemate' : 'Draw (50-move rule)')
    : (currentPosition().inCheck() ? 'Check' : 'Game in progress');
  updateArrows();
}

function uciFromSquare(name) {
  // BoardView uses internal indices (0 = a8); convert via a temporaryPos map.
  const file = 'abcdefgh'.indexOf(name[0]);
  const rank = parseInt(name[1], 10);
  return (8 - rank) * 8 + file;
}

function bestMoveUcis() {
  const set = new Set();
  for (const { client } of state.active.values()) {
    if (client.bestmove) set.add(client.bestmove);
  }
  return set;
}

function updateMoveList() {
  const list = $('moveList');
  list.replaceChildren();
  if (!state.game.moves.length) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = 'No moves yet';
    list.appendChild(span);
  } else {
    const best = bestMoveUcis();
    for (let i = 0; i < state.game.moves.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'move-row';
      const number = document.createElement('span');
      number.className = 'move-number';
      number.textContent = String(i / 2 + 1) + '.';
      row.appendChild(number);
      for (let j = 0; j < 2; j++) {
        const index = i + j;
        const cell = document.createElement('span');
        cell.className = 'move-san';
        if (index >= state.game.moves.length) {
          cell.classList.add('empty');
        } else {
          const move = state.game.moves[index];
          cell.textContent = move.san;
          cell.dataset.ply = String(index + 1);
          cell.title = move.uci;
          if (index === state.ply - 1) cell.classList.add('current');
          if (best.has(move.uci)) cell.classList.add('best');
          cell.addEventListener('click', () => navigateTo(index + 1));
        }
        row.appendChild(cell);
      }
      list.appendChild(row);
    }
    const current = list.querySelector('.move-san.current');
    if (current) current.scrollIntoView({ block: 'nearest' });
    else list.scrollTop = list.scrollHeight;
  }
  $('moveCount').textContent = `${state.game.moves.length} moves`;
}

function navigateTo(ply) {
  state.ply = Math.max(0, Math.min(state.game.moves.length, ply));
  updateBoard();
  updateMoveList();
  updateEval();
  if (state.analysisRunning) startAnalysis();
}

function showFenError(message) {
  const el = $('fenError');
  el.hidden = !message;
  el.textContent = message || '';
}

function loadFen(fen) {
  try {
    const position = new Position(fen);
    state.game = buildGameFromUci([], position.fen());
    state.ply = 0;
    $('fenInput').value = position.fen();
    showFenError('');
    updateBoard();
    updateMoveList();
    updateEval();
    if (state.analysisRunning) startAnalysis();
  } catch (e) {
    showFenError(e.message);
  }
}

function loadPgn(text) {
  const error = $('pgnError');
  try {
    const game = parsePgn(text);
    state.game = game;
    state.ply = game.moves.length;
    $('fenInput').value = currentPosition().fen();
    error.hidden = true;
    updateBoard();
    updateMoveList();
    updateEval();
    if (state.analysisRunning) startAnalysis();
  } catch (e) {
    error.hidden = false;
    error.textContent = 'Could not read PGN: ' + e.message;
  }
}

/* ---------------- engine panels ---------------- */

function optionControl(client, option, card) {
  const row = document.createElement('div');
  row.className = 'option-row';
  const label = document.createElement('label');
  label.textContent = option.name;
  label.title = `${option.type}${option.default != null ? ' · Standard: ' + option.default : ''}`;
  const control = document.createElement(option.type === 'combo' ? 'select' : 'input');
  if (option.type === 'combo') {
    for (const value of option.vars) {
      const o = document.createElement('option');
      o.value = value; o.textContent = value;
      control.appendChild(o);
    }
    if (option.default) control.value = option.default;
  } else if (option.type === 'check') {
    control.type = 'checkbox';
    control.checked = String(option.default).toLowerCase() === 'true';
  } else if (option.type === 'button') {
    control.type = 'button';
    control.value = 'Run';
  } else if (option.type === 'spin') {
    control.type = 'number';
    control.min = option.min ?? '';
    control.max = option.max ?? '';
    control.value = option.default ?? '';
  } else {
    control.type = 'text';
    control.value = option.default ?? '';
  }
  const apply = () => {
    const value = control.type === 'checkbox' ? (control.checked ? 'true' : 'false') : control.value;
    if (option.type === 'button') client.send(`setoption name ${option.name}`);
    else client.send(`setoption name ${option.name} value ${value}`);
    // Reinitialise engines that need a fresh game after hash/thread changes.
    if (/hash|threads/i.test(option.name)) client.send('ucinewgame');
  };
  control.addEventListener(option.type === 'check' || option.type === 'button' ? 'click' : 'change', apply);
  row.append(label, control);
  return row;
}

function renderOptions(client, card) {
  const container = card.querySelector('.engine-options');
  container.replaceChildren();
  for (const option of Object.values(client.options)) {
    container.appendChild(optionControl(client, option, card));
  }
  const counter = card.querySelector('[data-options-count]');
  if (counter) counter.textContent = `UCI options (${Object.keys(client.options).length})`;
}

function createCard(client) {
  const card = document.createElement('article');
  card.className = 'engine-card loading';
  const monogram = (client.spec.name.trim()[0] || '?').toUpperCase();
  card.style.setProperty('--engine-color', engineColor(client));
  card.innerHTML = `
    <div class="engine-head">
      <div class="engine-identity">
        <span class="engine-avatar"></span>
        <div class="engine-titles">
          <h3></h3>
          <div class="engine-sub"></div>
        </div>
      </div>
      <div class="engine-head-right">
        <span class="engine-download" data-field="download" hidden><i></i></span>
        <span class="engine-version" data-field="version">–</span>
        <span class="engine-status">idle</span>
        <button class="icon-btn remove-engine" title="Engine entfernen">✕</button>
      </div>
    </div>
    <div class="engine-hero">
      <div class="hero-eval">
        <span class="micro">Evaluation</span>
        <span class="hero-value" data-field="eval">0.00</span>
        <span class="bound-badge" data-field="bound" hidden></span>
      </div>
      <div class="info-grid">
        <div class="info-cell"><span class="label">Depth</span><span class="value" data-field="depth">–</span></div>
        <div class="info-cell"><span class="label">Nodes</span><span class="value" data-field="nodes">–</span></div>
        <div class="info-cell"><span class="label">NPS</span><span class="value" data-field="nps">–</span></div>
        <div class="info-cell"><span class="label">Hash</span><span class="value" data-field="hash">–</span><span class="mini-bar"><i data-field="hashbar"></i></span></div>
        <div class="info-cell"><span class="label">WDL</span><span class="value" data-field="wdl">–</span><span class="wdl-mini" data-field="wdlbar"><i class="w"></i><i class="d"></i><i class="b"></i></span></div>
        <div class="info-cell"><span class="label">Move</span><span class="value" data-field="bestmove">–</span></div>
        <div class="info-cell"><span class="label">TB-Hits</span><span class="value" data-field="tbhits">–</span></div>
        <div class="info-cell"><span class="label">Time</span><span class="value" data-field="time">–</span></div>
      </div>
    </div>
    <div class="pv-line" data-field="pv">No PV yet</div>
    <div class="engine-details">
      <details class="details-block"><summary>Log</summary>
        <div class="raw-log" data-field="log"></div>
      </details>
      <details class="details-block"><summary data-options-count>UCI options</summary>
        <div class="engine-options"></div>
      </details>
    </div>`;
  card.querySelector('.engine-avatar').textContent = monogram;
  card.querySelector('h3').textContent = client.spec.name;
  card.querySelector('.engine-sub').textContent = `${client.spec.group} · ${client.spec.license}${client.spec.note ? ' · ' + client.spec.note : ''}`;

  card.querySelector('.remove-engine').addEventListener('click', () => removeEngine(client.spec.id));

  // Version reported by the engine in its UCI `id name` response.
  const versionNode = card.querySelector('[data-field="version"]');
  const applyIdentity = ({ name, version }) => {
    versionNode.textContent = version || name || '–';
    versionNode.title = name ? `UCI: id name ${name}` : '';
  };
  if (client.idName) applyIdentity({ name: client.idName, version: client.version });
  client.addEventListener('identity', (e) => applyIdentity(e.detail));

  const setField = (field, value) => {
    const node = card.querySelector(`[data-field="${field}"]`);
    if (node) node.textContent = value;
  };

  const updateInfo = () => {
    // Every value shown here comes from the engine client's single merged
    // view: last complete info + currmove depth / move.  Nothing is read from
    // the raw partial lines, so currmove updates cannot blank the statistics.
    const slots = infoSlots(client);
    if (!slots.length) return;
    const latest = slots.find(([slot]) => slot === '1')?.[1] || slots[0][1];
    const shown = whiteRelative(latest);
    const evalText = formatScore(shown);
    setField('eval', evalText === '–' ? '0.00' : evalText);
    const evalNode = card.querySelector('[data-field="eval"]');
    evalNode.classList.toggle('neg', shown != null && scoreCp(shown) < 0);
    evalNode.classList.toggle('neutral', !shown || (shown.score == null && shown.mate == null));
    const boundNode = card.querySelector('[data-field="bound"]');
    const bound = boundSymbol(shown);
    boundNode.textContent = bound;
    boundNode.hidden = !bound;
    boundNode.title = boundLabel(shown);
    setField('depth', `${latest.depth ?? '–'} / ${latest.seldepth ?? '–'}`);
    setField('nodes', compactNumber(latest.nodes));
    setField('nps', compactNumber(latest.nps));
    setField('bestmove', latest.currmove || client.bestmove || '–');
    setField('tbhits', compactNumber(latest.tbhits));
    setField('time', latest.time != null ? (Number(latest.time) / 1000).toFixed(2) + ' s' : '–');

    const hashPct = hashPercent(latest);
    setField('hash', hashPct != null ? hashPct.toFixed(1) + ' %'
      : (latest.hash != null ? compactNumber(latest.hash) + ' KB' : '–'));
    const hashBar = card.querySelector('[data-field="hashbar"]');
    if (hashBar) hashBar.style.width = (hashPct ?? 0) + '%';

    const wdl = wdlPercentages(displayedRelative(latest));
    const wdlCell = card.querySelector('[data-field="wdl"]');
    if (wdlCell) wdlCell.title = wdl && latest.wdl == null && state.ui.artificialWdl
      ? 'Estimated from the evaluation' : '';
    const wdlRounded = formatWdl(wdl);
    setField('wdl', wdlRounded ? wdlRounded.join(' / ') + ' %' : '–');
    const wdlBar = card.querySelector('[data-field="wdlbar"]');
    if (wdlBar) {
      const [w, d, b] = wdl || [0, 100, 0];
      wdlBar.querySelector('.w').style.width = w + '%';
      wdlBar.querySelector('.d').style.width = d + '%';
      wdlBar.querySelector('.b').style.width = b + '%';
    }

    // Additional statistics vary between engines; add cells on demand.
    const grid = card.querySelector('.info-grid');
    const extra = { ...latest };
    const showExtra = (key) => {
      const value = extra[key];
      if (value == null) return false;
      // MultiPV 1 is the default and already shown by the PV rank badge.
      if (key === 'multipv' && Number(value) <= 1) return false;
      return true;
    };
    for (const key of ['currmovenumber', 'multipv', 'cpuload', 'refcpu']) {
      if (!showExtra(key)) continue;
      let cell = grid.querySelector(`[data-extra="${key}"]`);
      if (!cell) {
        cell = document.createElement('div');
        cell.className = 'info-cell';
        cell.dataset.extra = key;
        cell.innerHTML = `<span class="label"></span><span class="value"></span>`;
        cell.querySelector('.label').textContent = key;
        grid.appendChild(cell);
      }
      cell.querySelector('.value').textContent = Array.isArray(extra[key]) ? extra[key].join('/') : String(extra[key]);
    }
    for (const cell of [...grid.querySelectorAll('[data-extra]')]) {
      if (!showExtra(cell.dataset.extra)) cell.remove();
    }

    // One compact row per MultiPV line, colour-matched to its board arrow.
    const pvNode = card.querySelector('[data-field="pv"]');
    pvNode.replaceChildren();
    for (const [slot, info] of slots) {
      const row = document.createElement('div');
      row.className = 'pv-row';
      const slotIndex = slots.findIndex(([key]) => key === slot);
      const color = lighten(engineColor(client), Math.min(0.5, slotIndex * 0.18));
      row.style.setProperty('--pv-color', color);
      const rank = document.createElement('span');
      rank.className = 'pv-rank';
      rank.textContent = (slots.length > 1 || Number(slot) > 1) ? String(slot) : '★';
      const chip = document.createElement('span');
      chip.className = 'pv-eval';
      const rel = whiteRelative(info);
      chip.textContent = formatScore(rel) + (boundSymbol(rel) ? ' ' + boundSymbol(rel) : '');
      chip.title = boundLabel(rel) || '';
      if (rel && scoreCp(rel) < 0) chip.classList.add('neg');
      const moves = document.createElement('span');
      moves.className = 'pv-moves';
      moves.textContent = pvToSan(info.pv);
      row.append(rank, chip, moves);
      pvNode.appendChild(row);
    }
    updateEval();
    updateArrows();
    updateMoveList();
  };

  client.addEventListener('status', (e) => {
    const status = e.detail.status;
    const badge = card.querySelector('.engine-status');
    badge.textContent = status;
    badge.className = 'engine-status ' + status;
    card.classList.toggle('loading', status === 'loading');
    card.classList.toggle('searching', status === 'searching');
    card.classList.toggle('error', status === 'error');
    if (status === 'error' && client.error) setField('log', client.error);
    updateButtons();
  });
  client.addEventListener('line', (e) => {
    const log = card.querySelector('[data-field="log"]');
    const prefix = e.detail.stream === 'stderr' ? '[err] ' : '';
    log.textContent = (log.textContent + prefix + e.detail.line + '\n').split('\n').slice(-60).join('\n');
    log.scrollTop = log.scrollHeight;
  });
  const downloadNode = card.querySelector('[data-field="download"]');
  client.addEventListener('download', (e) => {
    const fraction = e.detail.total ? e.detail.loaded / e.detail.total : 0;
    downloadNode.hidden = false;
    downloadNode.style.setProperty('--dl', Math.round(fraction * 100) + '%');
    downloadNode.title = `Downloading ${e.detail.url.split('/').pop() || 'release asset'}`;
  });
  const hideDownload = () => { downloadNode.hidden = true; };
  client.addEventListener('line', hideDownload);
  client.addEventListener('engine-error', hideDownload);
  client.addEventListener('info', updateInfo);
  client.addEventListener('reset', () => {
    for (const field of ['depth', 'nodes', 'nps', 'bestmove', 'tbhits', 'time', 'hash', 'wdl']) setField(field, '–');
    setField('eval', '0.00');
    const boundNode = card.querySelector('[data-field="bound"]');
    if (boundNode) { boundNode.hidden = true; boundNode.textContent = ''; }
    const hashBar = card.querySelector('[data-field="hashbar"]');
    if (hashBar) hashBar.style.width = '0%';
    const wdlBar = card.querySelector('[data-field="wdlbar"]');
    if (wdlBar) for (const seg of wdlBar.children) seg.style.width = '0%';
    const pvNode = card.querySelector('[data-field="pv"]');
    if (pvNode) pvNode.textContent = 'No PV yet';
    updateEval();
    updateArrows();
  });
  client.addEventListener('bestmove', (e) => {
    setField('bestmove', e.detail.bestmove || '(none)');
    updateInfo();
    updateButtons();
  });
  client.addEventListener('options', () => renderOptions(client, card));
  client.addEventListener('engine-error', (e) => setField('log', e.detail.line));
  client.addEventListener('ready', () => {
    renderOptions(client, card);
    updateEval();
  });

  return card;
}

function pvToSan(pv) {
  if (!pv || !pv.length) return 'No PV yet';
  const pos = currentPosition().clone();
  const sans = [];
  for (const uci of pv) {
    const move = pos.moveFromUci(uci);
    if (!move) { sans.push(uci); break; }
    sans.push(pos.toSan(move));
    pos.apply(move);
  }
  return sans.join(' ');
}

function addEngine(id) {
  const spec = ENGINE_REGISTRY.find((e) => e.id === id);
  if (!spec || state.active.has(id)) return;
  const client = manager.get(id, spec);
  const card = createCard(client);
  $('activeEngines').querySelector('.empty-state')?.remove();
  $('activeEngines').appendChild(card);
  state.active.set(id, { client, card });
  client.initialise();
  $('engineCount').textContent = `${state.active.size} Engine${state.active.size === 1 ? '' : 's'} aktiv`;
  updateButtons();
}

function removeEngine(id) {
  const entry = state.active.get(id);
  if (!entry) return;
  entry.card.remove();
  manager.remove(id);
  state.active.delete(id);
  if (!state.active.size) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No engine at the board yet. Pick one and let it think.';
    $('activeEngines').appendChild(empty);
  }
  $('engineCount').textContent = `${state.active.size} Engine${state.active.size === 1 ? '' : 's'} aktiv`;
  updateEval();
  updateButtons();
}

function updateEval() {
  const first = [...state.active.values()][0];
  let best = first ? (first.client.infoFor('1') || infoSlots(first.client)[0]?.[1] || null) : null;
  if (!best) {
    for (const { client } of state.active.values()) {
      for (const [, info] of infoSlots(client)) {
        if (!best || Math.abs(scoreCp(info)) > Math.abs(scoreCp(best))) best = info;
      }
    }
  }
  const shown = displayedRelative(best);
  const bar = $('evalBar');
  const label = $('evalLabel');
  const boundEl = $('evalBound');
  const bound = boundSymbol(shown);
  boundEl.hidden = !bound;
  boundEl.textContent = bound;
  boundEl.title = boundLabel(shown);

  const hasScore = shown && (shown.score != null || shown.mate != null);
  label.textContent = hasScore ? formatScore(shown) : '0.00';
  // Very gentle tanh curve: +1.00 moves the boundary only slightly away from
  // the centre, while very large advantages and mates still fill the bar.
  let pct = 50;
  if (shown && shown.mate != null) pct = shown.mate > 0 ? 100 : 0;
  else if (shown && shown.score != null) pct = 50 + 50 * Math.tanh(scoreCp(shown) / 800);
  bar.style.setProperty('--white-pct', pct.toFixed(1) + '%');

  const wdl = wdlPercentages(shown);
  document.querySelector('.wdl-panel').title = wdl && !best?.wdl && state.ui.artificialWdl
    ? 'Estimated from the evaluation' : '';
  const parts = wdl || [0, 100, 0];
  $('wdlWhite').style.width = parts[0] + '%';
  $('wdlDraw').style.width = parts[1] + '%';
  $('wdlBlack').style.width = parts[2] + '%';
  const wdlRounded = formatWdl(wdl);
  $('wdlText').textContent = wdlRounded
    ? `W ${wdlRounded[0]} %  ·  D ${wdlRounded[1]} %  ·  S ${wdlRounded[2]} %`
    : 'no WDL data';
}

/** Convert engine PVs into board arrows (validated against the current position). */
function updateArrows() {
  if (!state.ui.showArrows || !state.active.size) {
    board.setArrows([]);
    return;
  }
  const pos = currentPosition();
  const lines = [];
  const seen = new Set();
  for (const { client } of state.active.values()) {
    const slots = infoSlots(client);
    for (const [slot, info] of slots) {
      if (!info.pv || !info.pv.length) continue;
      // Only the first PV move is drawn — the full line quickly becomes an
      // unreadable tangle, especially with multiple engines / MultiPV.
      const move = pos.moveFromUci(info.pv[0]);
      if (!move) continue;
      const key = `${move.from}-${move.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const slotIndex = slots.findIndex(([id]) => id === slot);
      lines.push({
        moves: [{ from: move.from, to: move.to }],
        // Same colour per engine; deeper PV lines are lighter versions of it.
        color: lighten(engineColor(client), Math.min(0.5, slotIndex * 0.18)),
      });
    }
  }
  board.setArrows(lines);
}

/* ---------------- analysis controls ---------------- */

function settings() {
  return {
    hash: Number($('hashSize').value) || 64,
    multipv: Number($('multiPv').value) || 1,
    limit: $('limitSelect').value,
    value: Number($('limitValue').value) || 15,
  };
}

function startAnalysis() {
  if (!state.active.size) return;
  const cfg = settings();
  const go = buildGoCommand({ limit: cfg.limit, value: cfg.value, infinite: cfg.limit === 'infinite' });
  for (const { client } of state.active.values()) {
    client.analyse(currentPosition().fen(), [], go, cfg);
  }
  state.analysisRunning = true;
  updateArrows();
  updateButtons();
}

function stopAnalysis() {
  manager.stopAll();
  state.analysisRunning = false;
  updateButtons();
}

function updateButtons() {
  const anySearching = [...state.active.values()].some(({ client }) => client.searching);
  $('startAnalysis').disabled = !state.active.size;
  $('stopAnalysis').disabled = !anySearching && !state.analysisRunning;
  $('restartAnalysis').disabled = !state.analysisRunning;
}

function buildPgn() {
  const headers = state.game.headers || {};
  const lines = [];
  const result = headers.Result || '*';
  lines.push('[Event "' + (headers.Event || 'Ultra Analysis') + '"]');
  lines.push('[Site "Browser"]');
  lines.push('[Date "' + new Date().toISOString().slice(0, 10) + '"]');
  lines.push('[White "' + (headers.White || '') + '"]');
  lines.push('[Black "' + (headers.Black || '') + '"]');
  lines.push('[Result "' + result + '"]');
  if (state.game.startFen && state.game.startFen !== START_FEN) {
    lines.push('[FEN "' + state.game.startFen + '"]');
  }
  lines.push('');
  let text = '';
  state.game.moves.forEach((move, i) => {
    if (i % 2 === 0) text += (i / 2 + 1) + '. ';
    text += move.san + ' ';
  });
  lines.push(text.trim() + ' ' + result);
  return lines.join('\n');
}

function setupControls() {
  $('flipBoard').addEventListener('click', () => board.flip());
  $('resetBoard').addEventListener('click', () => loadFen(START_FEN));
  $('loadFen').addEventListener('click', () => loadFen($('fenInput').value));
  $('fenInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadFen(e.target.value); });
  $('copyFen').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(currentPosition().fen()); } catch (_) { /* ignore */ }
  });
  $('loadPgn').addEventListener('click', () => loadPgn($('pgnInput').value));
  $('pgnFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (file) $('pgnInput').value = await file.text();
  });
  $('navStart').addEventListener('click', () => navigateTo(0));
  $('navPrev').addEventListener('click', () => navigateTo(state.ply - 1));
  $('navNext').addEventListener('click', () => navigateTo(state.ply + 1));
  $('navEnd').addEventListener('click', () => navigateTo(state.game.moves.length));
  $('clearMoves').addEventListener('click', () => loadFen(START_FEN));
  $('exportPgn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(buildPgn()); } catch (_) { /* ignore */ }
  });
  $('addEngine').addEventListener('click', () => addEngine($('engineSelect').value));
  $('startAnalysis').addEventListener('click', () => {
    if (!state.active.size) addEngine($('engineSelect').value);
    startAnalysis();
  });
  $('stopAnalysis').addEventListener('click', stopAnalysis);
  $('restartAnalysis').addEventListener('click', () => { stopAnalysis(); setTimeout(startAnalysis, 100); });
  $('limitSelect').addEventListener('change', () => {
    $('limitValueLabel').classList.toggle('hidden', $('limitSelect').value === 'infinite');
    const defaults = { depth: 15, movetime: 1000, nodes: 100000 };
    if ($('limitSelect').value !== 'infinite') $('limitValue').value = defaults[$('limitSelect').value];
  });

  // Werkzeug-Tabs (FEN / PGN / Ansicht).
  const toolTabs = [...document.querySelectorAll('.tool-tab')];
  for (const tab of toolTabs) {
    tab.addEventListener('click', () => {
      for (const other of toolTabs) {
        const active = other === tab;
        other.classList.toggle('active', active);
        other.setAttribute('aria-selected', String(active));
      }
      for (const pane of document.querySelectorAll('.tool-pane')) {
        pane.classList.toggle('active', pane.id === 'tool-' + tab.dataset.tool);
      }
    });
  }

  // Settings popup and window layout.
  const settingsDialog = $('settingsDialog');
  $('openSettings').addEventListener('click', () => settingsDialog.showModal());
  $('closeSettings').addEventListener('click', () => settingsDialog.close());
  settingsDialog.addEventListener('click', (e) => { if (e.target === settingsDialog) settingsDialog.close(); });
  $('resetLayout').addEventListener('click', () => layoutManager?.reset());
  $('pieceSet').addEventListener('change', (e) => { state.ui.pieceSet = e.target.value; applyUiSettings(); });
  $('pieceScale').addEventListener('input', (e) => { state.ui.pieceScale = Number(e.target.value); applyUiSettings(); });
  $('showCoordinates').addEventListener('change', (e) => { state.ui.showCoordinates = e.target.checked; applyUiSettings(); });
  $('showArrows').addEventListener('change', (e) => { state.ui.showArrows = e.target.checked; applyUiSettings(); });
  $('artificialWdl').addEventListener('change', (e) => {
    state.ui.artificialWdl = e.target.checked;
    applyUiSettings();
    updateEval();
    for (const { client } of state.active.values()) client.emit('info', { info: client.infoFor('1'), slot: 1 });
  });

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowLeft') navigateTo(state.ply - 1);
    else if (e.key === 'ArrowRight') navigateTo(state.ply + 1);
    else if (e.key === 'Home') navigateTo(0);
    else if (e.key === 'End') navigateTo(state.game.moves.length);
  });
}

async function populateEngines() {
  const select = $('engineSelect');
  select.replaceChildren();

  for (const spec of ENGINE_REGISTRY) {
    const source = sourceFor(spec.id);
    const available = !!source && source.available !== false;
    state.engineAvailability[spec.id] = available;
    const option = document.createElement('option');
    option.value = spec.id;
    option.textContent = spec.name + (available ? '' : ' (release pending)') + ` · ${spec.group}`;
    option.disabled = !available;
    select.appendChild(option);
  }
  const fallback = [...select.options].find((o) => !o.disabled);
  if (!select.value && fallback) select.value = fallback.value;

  // Warm the default engine's assets so the first analysis starts immediately.
  const ready = await warmEngine('stockfish-lite');
  if (ready) addEngine('stockfish-lite');
  else if (select.value) addEngine(select.value);
}

function checkIsolation() {
  const badge = $('isolationBadge');
  if (globalThis.crossOriginIsolated) {
    badge.textContent = 'Isolation aktiv';
    badge.className = 'status-pill badge-ok';
    $('warningBanner').hidden = true;
  } else {
    badge.textContent = 'Keine Cross-Origin-Isolation';
    badge.className = 'status-pill badge-warn';
    $('warningBanner').hidden = false;
  }
}

// Small debugging handle (useful for automated tests and advanced users).
window.ultraAnalysis = { manager, state, board, addEngine, removeEngine, startAnalysis, stopAnalysis };

setupControls();
layoutManager = initWindows({ onChange: () => updateArrows() });
applyUiSettings();
checkIsolation();
updateBoard();
$('fenInput').value = currentPosition().fen();
updateMoveList();
await purgeOldCaches();
populateEngines();
window.addEventListener('beforeunload', () => manager.terminateAll());
