/*
 * chess.js - self-contained chess rules, FEN/PGN handling and SAN conversion.
 * No dependencies. Board index 0 = a8, 63 = h1.
 */
'use strict';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const FILES = 'abcdefgh';
export const COLORS = { WHITE: 'w', BLACK: 'b' };

const KNIGHT_DELTAS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_DELTAS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export function sqName(idx) {
  if (idx == null || idx < 0 || idx > 63) return '-';
  return FILES[idx % 8] + (8 - Math.floor(idx / 8));
}

export function nameToSq(name) {
  if (typeof name !== 'string' || name.length !== 2) return -1;
  const f = FILES.indexOf(name[0]);
  const r = parseInt(name[1], 10);
  if (f < 0 || r < 1 || r > 8) return -1;
  return (8 - r) * 8 + f;
}

function opposite(color) { return color === 'w' ? 'b' : 'w'; }
function onBoard(r, f) { return r >= 0 && r < 8 && f >= 0 && f < 8; }

export class Position {
  constructor(fen = START_FEN) {
    this.loadFen(fen);
  }

  loadFen(fen) {
    const parts = String(fen || '').trim().split(/\s+/);
    if (parts.length < 4) throw new Error('Ungültiges FEN: zu wenige Felder');
    const rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Ungültiges FEN: 8 Reihen erwartet');
    const squares = new Array(64).fill(null);
    for (let r = 0; r < 8; r++) {
      let f = 0;
      for (const ch of rows[r]) {
        if (/\d/.test(ch)) { f += parseInt(ch, 10); continue; }
        const color = ch === ch.toUpperCase() ? 'w' : 'b';
        if (!'pnbrqkPNBRQK'.includes(ch)) throw new Error('Ungültiges FEN: Figur ' + ch);
        if (f > 7) throw new Error('Ungültiges FEN: Reihe zu lang');
        squares[r * 8 + f] = { type: ch.toLowerCase(), color };
        f++;
      }
      if (f !== 8) throw new Error('Ungültiges FEN: Reihe ' + r + ' hat ' + f + ' Felder');
    }
    if (parts[1] !== 'w' && parts[1] !== 'b') throw new Error('Ungültiges FEN: Zugfarbe');
    const rights = parts[2] === '-' ? '' : parts[2];
    for (const c of rights) {
      if (!'KQkq'.includes(c)) throw new Error('Ungültiges FEN: Rochaderecht ' + c);
    }
    this.squares = squares;
    this.turn = parts[1];
    this.castling = { K: rights.includes('K'), Q: rights.includes('Q'), k: rights.includes('k'), q: rights.includes('q') };
    this.ep = parts[3] === '-' ? null : nameToSq(parts[3]);
    if (this.ep !== null && this.ep < 0) throw new Error('Ungültiges FEN: en-passant');
    this.halfmove = parts[4] !== undefined ? Math.max(0, parseInt(parts[4], 10) || 0) : 0;
    this.fullmove = parts[5] !== undefined ? Math.max(1, parseInt(parts[5], 10) || 1) : 1;
    return this;
  }

  fen() {
    let out = '';
    for (let r = 0; r < 8; r++) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = this.squares[r * 8 + f];
        if (!p) { empty++; continue; }
        if (empty) { out += empty; empty = 0; }
        out += p.color === 'w' ? p.type.toUpperCase() : p.type;
      }
      if (empty) out += empty;
      if (r < 7) out += '/';
    }
    let rights = '';
    if (this.castling.K) rights += 'K';
    if (this.castling.Q) rights += 'Q';
    if (this.castling.k) rights += 'k';
    if (this.castling.q) rights += 'q';
    if (!rights) rights = '-';
    return `${out} ${this.turn} ${rights} ${this.ep == null ? '-' : sqName(this.ep)} ${this.halfmove} ${this.fullmove}`;
  }

  clone() {
    const p = new Position();
    p.squares = this.squares.map((s) => (s ? { type: s.type, color: s.color } : null));
    p.turn = this.turn;
    p.castling = { ...this.castling };
    p.ep = this.ep;
    p.halfmove = this.halfmove;
    p.fullmove = this.fullmove;
    return p;
  }

  kingSquare(color) {
    for (let i = 0; i < 64; i++) {
      const p = this.squares[i];
      if (p && p.type === 'k' && p.color === color) return i;
    }
    return -1;
  }

  isAttacked(square, byColor) {
    if (square < 0) return false;
    const r = Math.floor(square / 8);
    const f = square % 8;
    const enemy = byColor;
    // Pawns
    // White pawns capture toward lower row indices (rank 8), black pawns
    // toward higher row indices, so the attacking pawn sits on the opposite side.
    const pawnRank = enemy === 'w' ? r + 1 : r - 1;
    for (const df of [-1, 1]) {
      const pf = f + df;
      if (onBoard(pawnRank, pf)) {
        const p = this.squares[pawnRank * 8 + pf];
        if (p && p.color === enemy && p.type === 'p') return true;
      }
    }
    // Knights
    for (const [dr, df] of KNIGHT_DELTAS) {
      const nr = r + dr; const nf = f + df;
      if (!onBoard(nr, nf)) continue;
      const p = this.squares[nr * 8 + nf];
      if (p && p.color === enemy && p.type === 'n') return true;
    }
    // King
    for (const [dr, df] of KING_DELTAS) {
      const nr = r + dr; const nf = f + df;
      if (!onBoard(nr, nf)) continue;
      const p = this.squares[nr * 8 + nf];
      if (p && p.color === enemy && p.type === 'k') return true;
    }
    // Sliding pieces
    for (const [dirs, types] of [[BISHOP_DIRS, 'bq'], [ROOK_DIRS, 'rq']]) {
      for (const [dr, df] of dirs) {
        let nr = r + dr; let nf = f + df;
        while (onBoard(nr, nf)) {
          const p = this.squares[nr * 8 + nf];
          if (p) {
            if (p.color === enemy && types.includes(p.type)) return true;
            break;
          }
          nr += dr; nf += df;
        }
      }
    }
    return false;
  }

  inCheck(color = this.turn) { return this.isAttacked(this.kingSquare(color), opposite(color)); }

  pseudoMoves() {
    const moves = [];
    const us = this.turn;
    const them = opposite(us);
    for (let from = 0; from < 64; from++) {
      const p = this.squares[from];
      if (!p || p.color !== us) continue;
      const r = Math.floor(from / 8);
      const f = from % 8;
      const push = (to, flags = 'n', promo = null) => {
        if (to < 0 || to > 63) return;
        const target = this.squares[to];
        if (target && target.color === us) return;
        moves.push({ from, to, piece: p.type, color: us, captured: target ? target.type : null, promotion: promo, flags });
      };
      switch (p.type) {
        case 'p': {
          const dir = us === 'w' ? -1 : 1;
          const startRank = us === 'w' ? 6 : 1;
          const promoRank = us === 'w' ? 0 : 7;
          const one = (r + dir) * 8 + f;
          if (onBoard(r + dir, f) && !this.squares[one]) {
            if (r + dir === promoRank) {
              for (const q of ['q', 'r', 'b', 'n']) push(one, 'n', q);
            } else {
              push(one);
              const two = (r + 2 * dir) * 8 + f;
              if (r === startRank && !this.squares[two]) push(two, 'b');
            }
          }
          for (const df of [-1, 1]) {
            const nr = r + dir; const nf = f + df;
            if (!onBoard(nr, nf)) continue;
            const to = nr * 8 + nf;
            const target = this.squares[to];
            if (target && target.color === them) {
              if (nr === promoRank) for (const q of ['q', 'r', 'b', 'n']) push(to, 'c', q);
              else push(to, 'c');
            } else if (this.ep === to) {
              push(to, 'e');
            }
          }
          break;
        }
        case 'n':
          for (const [dr, df] of KNIGHT_DELTAS) {
            const nr = r + dr; const nf = f + df;
            if (onBoard(nr, nf)) push(nr * 8 + nf);
          }
          break;
        case 'k':
          for (const [dr, df] of KING_DELTAS) {
            const nr = r + dr; const nf = f + df;
            if (onBoard(nr, nf)) push(nr * 8 + nf);
          }
          if (r === (us === 'w' ? 7 : 0) && f === 4 && !this.inCheck(us)) {
            const rightsK = us === 'w' ? this.castling.K : this.castling.k;
            const rightsQ = us === 'w' ? this.castling.Q : this.castling.q;
            if (rightsK && !this.squares[r * 8 + 5] && !this.squares[r * 8 + 6] &&
                this.squares[r * 8 + 7] && this.squares[r * 8 + 7].type === 'r' && this.squares[r * 8 + 7].color === us &&
                !this.isAttacked(r * 8 + 5, them) && !this.isAttacked(r * 8 + 6, them)) {
              push(r * 8 + 6, 'k');
            }
            if (rightsQ && !this.squares[r * 8 + 3] && !this.squares[r * 8 + 2] && !this.squares[r * 8 + 1] &&
                this.squares[r * 8] && this.squares[r * 8].type === 'r' && this.squares[r * 8].color === us &&
                !this.isAttacked(r * 8 + 3, them) && !this.isAttacked(r * 8 + 2, them)) {
              push(r * 8 + 2, 'q');
            }
          }
          break;
        default: {
          const dirs = p.type === 'b' ? BISHOP_DIRS : p.type === 'r' ? ROOK_DIRS : [...BISHOP_DIRS, ...ROOK_DIRS];
          for (const [dr, df] of dirs) {
            let nr = r + dr; let nf = f + df;
            while (onBoard(nr, nf)) {
              const to = nr * 8 + nf;
              const target = this.squares[to];
              if (!target) push(to);
              else { if (target.color === them) push(to, 'c'); break; }
              nr += dr; nf += df;
            }
          }
        }
      }
    }
    return moves;
  }

  legalMoves() {
    const result = [];
    for (const move of this.pseudoMoves()) {
      const next = this.clone();
      next.apply(move);
      if (!next.inCheck(this.turn)) result.push(move);
    }
    return result;
  }

  apply(move) {
    const p = this.squares[move.from];
    if (!p) throw new Error('Keine Figur auf ' + sqName(move.from));
    const us = p.color;
    const them = opposite(us);
    this.squares[move.from] = null;

    if (move.flags === 'e') {
      const capSq = move.to + (us === 'w' ? 8 : -8);
      this.squares[capSq] = null;
    }
    if (move.flags === 'k') {
      const rank = Math.floor(move.from / 8);
      this.squares[rank * 8 + 7] = null;
      this.squares[rank * 8 + 5] = { type: 'r', color: us };
    } else if (move.flags === 'q') {
      const rank = Math.floor(move.from / 8);
      this.squares[rank * 8] = null;
      this.squares[rank * 8 + 3] = { type: 'r', color: us };
    }
    this.squares[move.to] = move.promotion ? { type: move.promotion, color: us } : p;

    if (p.type === 'k') {
      this.castling[us === 'w' ? 'K' : 'k'] = false;
      this.castling[us === 'w' ? 'Q' : 'q'] = false;
    }
    if (move.from === 63 || move.to === 63) this.castling.K = false;
    if (move.from === 56 || move.to === 56) this.castling.Q = false;
    if (move.from === 7 || move.to === 7) this.castling.k = false;
    if (move.from === 0 || move.to === 0) this.castling.q = false;

    this.ep = p.type === 'p' && Math.abs(move.to - move.from) === 16 ? (move.from + move.to) / 2 : null;
    this.halfmove = p.type === 'p' || move.captured || move.flags === 'e' ? 0 : this.halfmove + 1;
    if (us === 'b') this.fullmove++;
    this.turn = them;
    return this;
  }

  moveFromUci(uci) {
    if (typeof uci !== 'string' || uci.length < 4) return null;
    const from = nameToSq(uci.slice(0, 2));
    const to = nameToSq(uci.slice(2, 4));
    if (from < 0 || to < 0) return null;
    const piece = this.squares[from];
    if (!piece) return null;
    let flags = 'n';
    if (this.squares[to]) flags = 'c';
    if (piece.type === 'p' && this.ep === to) flags = 'e';
    if (piece.type === 'k' && Math.abs(to - from) === 2) flags = from > to ? 'q' : 'k';
    const promo = uci.length >= 5 ? uci[4].toLowerCase() : null;
    if (promo && !'qrbn'.includes(promo)) return null;
    const move = { from, to, piece: piece.type, color: piece.color, captured: this.squares[to] ? this.squares[to].type : null, promotion: promo, flags };
    const legal = this.legalMoves().find((m) => m.from === from && m.to === to && m.promotion === promo);
    return legal || null;
  }

  toUci(move) {
    return sqName(move.from) + sqName(move.to) + (move.promotion || '');
  }

  toSan(move) {
    if (move.flags === 'k') return 'O-O';
    if (move.flags === 'q') return 'O-O-O';
    const pieceChar = move.piece === 'p' ? '' : move.piece.toUpperCase();
    let disambiguation = '';
    if (move.piece !== 'p' && move.piece !== 'k') {
      const rivals = this.legalMoves().filter((m) => m.to === move.to && m.from !== move.from && m.piece === move.piece);
      if (rivals.length) {
        const sameFile = rivals.some((m) => m.from % 8 === move.from % 8);
        const sameRank = rivals.some((m) => Math.floor(m.from / 8) === Math.floor(move.from / 8));
        if (!sameFile) disambiguation = FILES[move.from % 8];
        else if (!sameRank) disambiguation = String(8 - Math.floor(move.from / 8));
        else disambiguation = sqName(move.from);
      }
    }
    const capture = move.captured || move.flags === 'e' ? 'x' : '';
    const target = move.piece === 'p' && capture ? FILES[move.from % 8] : '';
    const promo = move.promotion ? '=' + move.promotion.toUpperCase() : '';
    const next = this.clone();
    next.apply(move);
    let suffix = '';
    if (next.inCheck()) suffix = next.legalMoves().length === 0 ? '#' : '+';
    return pieceChar + disambiguation + target + capture + sqName(move.to) + promo + suffix;
  }

  isGameOver() {
    const moves = this.legalMoves();
    if (!moves.length) return { over: true, reason: this.inCheck() ? 'checkmate' : 'stalemate' };
    if (this.halfmove >= 100) return { over: true, reason: 'fifty-move' };
    return { over: false, reason: null };
  }
}

/* ---------- PGN ---------- */

export function parsePgn(pgn, startFen = START_FEN) {
  const text = String(pgn || '').replace(/\r/g, '');
  const headers = {};
  for (const m of text.matchAll(/\[\s*(\w+)\s+"([^"]*)"\s*\]/g)) headers[m[1]] = m[2];
  let body = text.replace(/\[[^\]]*\]/g, ' ');
  // Remove comments, NAGs and variations (one nesting level at a time).
  let previous;
  do {
    previous = body;
    body = body.replace(/\{[^}]*\}/g, ' ')
      .replace(/;[^\n]*/g, ' ')
      .replace(/\([^()]*\)/g, ' ')
      .replace(/\$\d+/g, ' ');
  } while (body !== previous);
  body = body.replace(/\b(?:1-0|0-1|1\/2-1\/2|\*)\b/g, ' ')
    .replace(/\b\d+\s*\.\.\./g, ' ')
    .replace(/\b\d+\s*\./g, ' ')
    .replace(/[!?]+/g, '');

  const fen = headers.FEN || startFen;
  const pos = new Position(fen);
  const game = { headers, startFen: fen, moves: [], positions: [pos.clone()], fenList: [pos.fen()] };
  const tokens = body.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (/^\d+$/.test(token)) continue;
    const move = parseSan(pos, token);
    if (!move) throw new Error('PGN-Zug nicht erkannt: ' + token);
    game.moves.push({ uci: pos.toUci(move), san: pos.toSan(move), fenBefore: pos.fen() });
    pos.apply(move);
    game.positions.push(pos.clone());
    game.fenList.push(pos.fen());
  }
  return game;
}

export function parseSan(pos, san) {
  if (!san) return null;
  let token = san.trim().replace(/[!?+#]+$/, '');
  if (token === 'O-O' || token === '0-0') token = 'O-O';
  if (token === 'O-O-O' || token === '0-0-0') token = 'O-O-O';
  const legal = pos.legalMoves();
  if (token === 'O-O') return legal.find((m) => m.flags === 'k') || null;
  if (token === 'O-O-O') return legal.find((m) => m.flags === 'q') || null;

  let promo = null;
  let body = token;
  const eq = token.indexOf('=');
  if (eq >= 0) { promo = token[eq + 1].toLowerCase(); body = token.slice(0, eq); }
  else if (/[qrbn]$/.test(token) && /[a-h][1-8][qrbn]$/.test(token)) {
    promo = token[token.length - 1].toLowerCase(); body = token.slice(0, -1);
  }
  const m = body.match(/^([KQRBN]?)([a-h]?)([1-8]?)(x?)([a-h][1-8])$/);
  if (!m) return null;
  const [, pieceChar, fileHint, rankHint, , targetName] = m;
  const piece = pieceChar ? pieceChar.toLowerCase() : 'p';
  const to = nameToSq(targetName);
  return legal.find((move) => {
    if (move.to !== to || move.piece !== piece || (move.promotion || null) !== promo) return false;
    if (fileHint && sqName(move.from)[0] !== fileHint) return false;
    if (rankHint && sqName(move.from)[1] !== rankHint) return false;
    return true;
  }) || null;
}

export function buildGameFromUci(uciMoves, startFen = START_FEN) {
  const pos = new Position(startFen);
  const game = { headers: {}, startFen, moves: [], positions: [pos.clone()], fenList: [pos.fen()] };
  for (const uci of uciMoves) {
    const move = pos.moveFromUci(uci);
    if (!move) throw new Error('Illegaler Zug: ' + uci);
    game.moves.push({ uci, san: pos.toSan(move), fenBefore: pos.fen() });
    pos.apply(move);
    game.positions.push(pos.clone());
    game.fenList.push(pos.fen());
  }
  return game;
}
