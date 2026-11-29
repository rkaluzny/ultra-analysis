/*
 * uci.js - dynamic parsing of UCI protocol output.
 * Handles engines that emit only a subset of the available info fields.
 */
'use strict';

const INFO_KEYS = new Set([
  'depth', 'seldepth', 'nodes', 'nps', 'score', 'pv', 'hash', 'tbhits', 'time',
  'multipv', 'currmove', 'currmovenumber', 'cpuload', 'refcpu', 'wdl', 'hashfull',
  'lowerbound', 'upperbound', 'string', 'bound',
]);

/** Parse one `info ...` line into a structured object. */
export function parseInfo(line) {
  const tokens = String(line).trim().split(/\s+/);
  if (tokens[0] !== 'info') return null;
  const info = {
    raw: String(line).trim(),
    depth: null, seldepth: null, nodes: null, nps: null,
    score: null, mate: null, scoreBound: null, pv: [],
    hash: null, hashfull: null, tbhits: null, time: null,
    multipv: 1, currmove: null, currmovenumber: null, wdl: null,
  };
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  for (let i = 1; i < tokens.length; i++) {
    switch (tokens[i]) {
      case 'depth': info.depth = num(tokens[++i]); break;
      case 'seldepth': info.seldepth = num(tokens[++i]); break;
      case 'nodes': info.nodes = num(tokens[++i]); break;
      case 'nps': info.nps = num(tokens[++i]); break;
      case 'hash': info.hash = num(tokens[++i]); break;
      case 'hashfull': info.hashfull = num(tokens[++i]); break;
      case 'tbhits': info.tbhits = num(tokens[++i]); break;
      case 'time': info.time = num(tokens[++i]); break;
      case 'multipv': info.multipv = num(tokens[++i]); break;
      case 'currmove': info.currmove = tokens[++i] || null; break;
      case 'currmovenumber': info.currmovenumber = num(tokens[++i]); break;
      case 'lowerbound': info.scoreBound = 'lowerbound'; break;
      case 'upperbound': info.scoreBound = 'upperbound'; break;
      case 'wdl': {
        const w = num(tokens[i + 1]); const d = num(tokens[i + 2]); const l = num(tokens[i + 3]);
        if (w != null && d != null && l != null) info.wdl = [w, d, l];
        i += 3;
        break;
      }
      case 'score': {
        const type = tokens[++i];
        const value = num(tokens[++i]);
        if (type === 'mate') info.mate = value;
        else info.score = value;
        break;
      }
      case 'pv': {
        const pv = [];
        i++;
        while (i < tokens.length && !INFO_KEYS.has(tokens[i])) {
          pv.push(tokens[i]);
          i++;
        }
        i--; // outer loop will advance
        info.pv = pv;
        break;
      }
      case 'string':
        i = tokens.length;
        break;
      default:
        break;
    }
  }
  return info;
}

/**
 * Parse an `id name ...` line into the engine name and a version string.
 * Engines report versions inconsistently: `Princhess 0.0.0-dev`,
 * `Stockfish 19`, or a single token like `Monty-dev-20261128-0950aff1`.
 */
export function parseIdName(line) {
  const name = String(line).replace(/^id\s+name\s+/i, '').trim();
  if (!name) return null;
  const tokens = name.split(/\s+/);
  const versionToken = [...tokens].reverse().find((token) => /^v?\d/.test(token));
  if (versionToken && versionToken !== name) return { name, version: versionToken };
  const match = name.match(/((?:dev[-_])?v?\d[\w.-]*)$/i);
  return { name, version: match ? match[1] : null };
}

/** Parse an `option ...` declaration from the `uci` response. */
export function parseOption(line) {
  const match = String(line).trim().match(/^option\s+name\s+(.+?)\s+type\s+(\S+)(.*)$/i);
  if (!match) return null;
  const [, name, rawType, rest] = match;
  const type = rawType.toLowerCase();
  const option = { name: name.trim(), type, default: null, min: null, max: null, vars: [] };
  const field = (key) => {
    const re = new RegExp('\\b' + key + '\\s+(.+?)(?=\\s+(?:default|min|max|var)\\s+|$)', 'i');
    const m = rest.match(re);
    return m ? m[1].trim() : null;
  };
  option.default = field('default');
  option.min = field('min');
  option.max = field('max');
  const varRe = /(?:^|\s)var\s+([^\s]+)/gi;
  let m;
  while ((m = varRe.exec(rest))) option.vars.push(m[1]);
  return option;
}

/** Format a score for display. */
export function formatScore(info) {
  if (!info) return '–';
  if (info.mate != null) {
    const sign = info.mate < 0 ? '-' : '';
    return 'M' + sign + Math.abs(info.mate);
  }
  if (info.score != null) {
    const sign = info.score > 0 ? '+' : '';
    return sign + (info.score / 100).toFixed(2);
  }
  return '–';
}

/** Score in centipawns, mate converted to a large value (for eval bars). */
export function scoreCp(info) {
  if (!info) return 0;
  if (info.mate != null) return info.mate > 0 ? 30000 - info.mate : -30000 - info.mate;
  return info.score || 0;
}

/** Build a UCI `go` command from UI settings. */
export function buildGoCommand({ limit = 'depth', value = 12, depth = 0, nodes = 0, movetime = 0, infinite = false, searchmoves = [] } = {}) {
  const parts = ['go'];
  if (infinite) parts.push('infinite');
  else if (limit === 'movetime' || limit === 'time') parts.push('movetime', String(Math.max(1, Math.round(value || movetime || 1000))));
  else if (limit === 'nodes') parts.push('nodes', String(Math.max(1, Math.round(value || nodes || 100000))));
  else if (limit === 'depth') parts.push('depth', String(Math.max(1, Math.round(value || depth || 12))));
  else {
    if (depth) parts.push('depth', String(depth));
    if (nodes) parts.push('nodes', String(nodes));
    if (movetime) parts.push('movetime', String(movetime));
    if (!parts.length) parts.push('depth', '12');
  }
  if (searchmoves.length) parts.push('searchmoves', ...searchmoves);
  return parts.join(' ');
}

/** Build a UCI position command. */
export function buildPositionCommand(fen, moves = [], startPosition = START_FEN_FALLBACK) {
  const parts = ['position'];
  if (!fen || fen === startPosition) parts.push('startpos');
  else parts.push('fen', fen);
  if (moves.length) parts.push('moves', ...moves);
  return parts.join(' ');
}
const START_FEN_FALLBACK = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
