// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from scratch.
// Public entry: jq-style main that reads /input/i001..i010/cube.txt and writes
// /output/<id>/solution.txt. Deterministic: all work is budgeted by fixed node
// counts, never by the wall clock; no randomness, no clock reads.
//
// Two views are searched (the cube and its inverse) and the shorter solution is
// kept. Each view runs the same two-phase IDA* with a fixed node budget.
//
// Coordinates (standard Kociemba): phase 1 orients corners (twist, 2187) and
// edges (flip, 2048) and puts the slice edges in the slice (FRtoBR/24, 495);
// phase 2 permutes corners (URFtoDLF, 20160) and the six non-slice edges
// (URtoDF, 20160, reached through the URtoUL+UBtoDF merge) with corner parity.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

const FACES = 'URFDLB';
// The six face turns as cubie permutations + orientation deltas (standard cubejs
// move definitions: corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice();
    c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  /** The 54-letter facelet string (Kociemba order). */
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j; c.eo[i] = o;
    }
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1); };
const invMoves = (ms) => ms.map(invMove).reverse();

function inverseCube(c) {
  const d = new Cube();
  for (let i = 0; i < 8; i++) { d.cp[c.cp[i]] = i; d.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { d.ep[c.ep[i]] = i; d.eo[c.ep[i]] = c.eo[i]; }
  return d;
}

// ------------------------------------------------------------------ coordinates

const Cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };

// Permutation coordinate of the cubies [start..end] inside permutation P (length n):
// index = combination-rank * (k+1)! + Lehmer code of the cubies in position order.
function permGet(P, start, end, n) {
  const k = end - start;
  const our = new Array(k + 1);
  let a = 0, x = 0;
  for (let j = 0; j < n; j++) {
    if (start <= P[j] && P[j] <= end) { a += Cnk(j, x + 1); our[x] = P[j]; x++; }
  }
  let b = 0;
  for (let j = 0; j <= k; j++) {
    let c = 0;
    for (let i = j + 1; i <= k; i++) if (our[i] < our[j]) c++;
    b += c * fact(k - j);
  }
  return a * fact(k + 1) + b;
}
function permSet(idx, start, end, n) {
  const k = end - start;
  const F = fact(k + 1);
  let b = idx % F;
  let a = (idx / F) | 0;
  const pos = [];
  let x = k;
  for (let j = n - 1; j >= 0; j--) {
    const c = Cnk(j, x + 1);
    if (a >= c) { pos.push(j); a -= c; x--; if (x < 0) break; }
  }
  pos.reverse();
  const pool = [];
  for (let v = start; v <= end; v++) pool.push(v);
  const our = new Array(k + 1);
  for (let j = 0; j <= k; j++) {
    const f = fact(k - j);
    const c = (b / f) | 0;
    b %= f;
    our[j] = pool.splice(c, 1)[0];
  }
  const P = new Array(n).fill(-1);
  for (let j = 0; j <= k; j++) P[pos[j]] = our[j];
  return P;
}
// Mirrored permutation coordinate (combination ranked from the end of the
// positions, cubie order kept in increasing position order): the solved state
// is 0. Used for FRtoBR, whose slice part must be 0 when the slice edges sit
// in the slice (the phase-2 subgroup).
function permGetEnd(P, start, end, n) {
  const k = end - start;
  const our = new Array(k + 1);
  let a = 0, x = 0;
  for (let j = n - 1; j >= 0; j--) {
    if (start <= P[j] && P[j] <= end) { a += Cnk(n - 1 - j, x + 1); our[k - x] = P[j]; x++; }
  }
  let b = 0;
  for (let j = 0; j <= k; j++) {
    let c = 0;
    for (let i = j + 1; i <= k; i++) if (our[i] < our[j]) c++;
    b += c * fact(k - j);
  }
  return a * fact(k + 1) + b;
}
function permSetEnd(idx, start, end, n) {
  const k = end - start;
  const F = fact(k + 1);
  let b = idx % F;
  let a = (idx / F) | 0;
  // Unrank the combination rank a over reversed positions q = n-1-j.
  const qpos = [];
  let x = k;
  for (let q = n - 1; q >= 0; q--) {
    const c = Cnk(q, x + 1);
    if (a >= c) { qpos.push(q); a -= c; x--; if (x < 0) break; }
  }
  qpos.reverse();
  const pos = qpos.map((q) => n - 1 - q).sort((p, r) => p - r);
  const pool = [];
  for (let v = start; v <= end; v++) pool.push(v);
  const our = new Array(k + 1);
  for (let j = 0; j <= k; j++) {
    const f = fact(k - j);
    const c = (b / f) | 0;
    b %= f;
    our[j] = pool.splice(c, 1)[0];
  }
  const P = new Array(n).fill(-1);
  for (let j = 0; j <= k; j++) P[pos[j]] = our[j];
  return P;
}
const twistGet = (co) => { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + co[i]; return v; };
const twistSet = (v) => {
  const co = new Array(8); let p = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; p += co[i]; }
  co[7] = (3 - (p % 3)) % 3;
  return co;
};
const flipGet = (eo) => { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + eo[i]; return v; };
const flipSet = (v) => {
  const eo = new Array(12); let p = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; p += eo[i]; }
  eo[11] = (2 - (p % 2)) % 2;
  return eo;
};
const cornerParity = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables

const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE1 = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Moves allowed after a move of face f (no face twice running, opposite faces only U D, R L, F B).
const NEXT1 = [];
for (let last = 0; last < 7; last++) {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  NEXT1.push(out);
}
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  NEXT2.push(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
}

const T = {};

function moveTableCO(size, get, set) {
  // Corner orientation (twist): set co, keep cp identity, apply corner moves, read co.
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    cube.co = set(i);
    cube.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube.cornerMultiply(BASIC[j]); table[i * 18 + j * 3 + k] = get(cube.co); }
      cube.cornerMultiply(BASIC[j]);
    }
  }
  return table;
}
function moveTableCP(size, get, set) {
  // Corner permutation: set cp, keep co zero, apply corner moves, read cp.
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    cube.cp = set(i);
    cube.co = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube.cornerMultiply(BASIC[j]); table[i * 18 + j * 3 + k] = get(cube.cp); }
      cube.cornerMultiply(BASIC[j]);
    }
  }
  return table;
}
function moveTableEO(size, get, set) {
  // Edge orientation (flip): set eo, keep ep identity, apply edge moves, read eo.
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    cube.eo = set(i);
    cube.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube.edgeMultiply(BASIC[j]); table[i * 18 + j * 3 + k] = get(cube.eo); }
      cube.edgeMultiply(BASIC[j]);
    }
  }
  return table;
}
function moveTableEP(size, get, set) {
  // Edge permutation: set ep, keep eo zero, apply edge moves, read ep.
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    cube.ep = set(i);
    cube.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube.edgeMultiply(BASIC[j]); table[i * 18 + j * 3 + k] = get(cube.ep); }
      cube.edgeMultiply(BASIC[j]);
    }
  }
  return table;
}

function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = [0];
  let head = 0;
  while (head < queue.length) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let q = 0; q < moves.length; q++) {
      const j = next(i, moves[q]);
      if (table[j] === 255) { table[j] = d; queue.push(j); }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTableCO(N_TWIST, twistGet, twistSet);
  T.flip = moveTableEO(N_FLIP, flipGet, flipSet);
  T.FRtoBR = moveTableEP(N_FRtoBR, (ep) => permGetEnd(ep, 8, 11, 12), (i) => permSetEnd(i, 8, 11, 12));
  T.URFtoDLF = moveTableCP(N_URFtoDLF, (cp) => permGet(cp, 0, 5, 8), (i) => permSet(i, 0, 5, 8));
  T.URtoDF = moveTableEP(N_URtoDF, (ep) => permGet(ep, 0, 5, 12), (i) => permSet(i, 0, 5, 12));
  T.URtoUL = moveTableEP(N_URtoUL, (ep) => permGet(ep, 0, 2, 12), (i) => permSet(i, 0, 2, 12));
  T.UBtoDF = moveTableEP(N_UBtoDF, (ep) => permGet(ep, 3, 5, 12), (i) => permSet(i, 3, 5, 12));
  // merge (URtoUL, UBtoDF) -> URtoDF, valid only inside the phase-2 subgroup
  T.merge = new Int32Array(336 * 336);
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      const a = permSet(x, 0, 2, 12);
      const b = permSet(y, 3, 5, 12);
      let v = -1;
      let ok = true;
      for (let i = 0; i < 12; i++) if (a[i] !== -1) { if (b[i] !== -1) { ok = false; break; } b[i] = a[i]; }
      if (ok) v = permGet(b, 0, 5, 12);
      T.merge[x * 336 + y] = v;
    }
  }
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const twist = T.twist, flip = T.flip, frtobr = T.FRtoBR;
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const tw = (i / N_SLICE1) | 0;
    return twist[tw * 18 + m] * N_SLICE1 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const fl = (i / N_SLICE1) | 0;
    return flip[fl * 18 + m] * N_SLICE1 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  const urftodlf = T.URFtoDLF, urtodf = T.URtoDF;
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urtodf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search

function solve(cube, maxLength, nodes) {
  initTables();
  const twist = T.twist, flip = T.flip, frtobrT = T.FRtoBR;
  const urftodlfT = T.URFtoDLF, urtodfT = T.URtoDF, urtoulT = T.URtoUL, ubtodfT = T.UBtoDF;
  const merge = T.merge, sFlip = T.sliceFlip, sTwist = T.sliceTwist;
  const sUrf = T.sliceURFtoDLFParity, sUrd = T.sliceURtoDFParity;
  const flip0 = flipGet(cube.eo);
  const twist0 = twistGet(cube.co);
  const frtobr0 = permGetEnd(cube.ep, 8, 11, 12);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube.cp);
  const urftodlf0 = permGet(cube.cp, 0, 5, 8);
  const urtoul0 = permGet(cube.ep, 0, 2, 12);
  const ubtodf0 = permGet(cube.ep, 3, 5, 12);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    const a = sUrd[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = sUrf[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    if ((a > b ? a : b) > togo) return false;
    if (togo === 0) return true;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodfT[urtodf * 18 + m], urftodlfT[urftodlf * 18 + m], frtobrT[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      frtobr = frtobrT[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
    }
    const urtodf = merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const a = sUrd[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = sUrf[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    const d2min = a > b ? a : b;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, fl, tw, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      const a = sFlip[N_SLICE1 * fl + slice];
      const b = sTwist[N_SLICE1 * tw + slice];
      // In the subgroup only when both distances are 0; skip when the last
      // phase-1 move is already a phase-2 move (that solution is found again
      // at a smaller phase-1 depth).
      if (a === 0 && b === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    const a = sFlip[N_SLICE1 * fl + slice];
    const b = sTwist[N_SLICE1 * tw + slice];
    if ((a > b ? a : b) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (frtobrT[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// Each facelet is identified by (3D position, outward normal): corners share a
// position across 3 faces, so the normal is what makes a facelet unique.
// Kociemba order U R F D L B, row-major within a face.
const NORMALS = [[0,1,0],[1,0,0],[0,0,1],[0,-1,0],[-1,0,0],[0,0,-1]];
const POS = [];
{
  const faceCoord = (f, r, c) => { // f: 0 U,1 R,2 F,3 D,4 L,5 B ; r,c 0..2
    if (f === 0) return [-1 + c, 1, -1 + r];          // U: r->z (F at bottom), c->x
    if (f === 1) return [1, 1 - r, 1 - c];            // R: r->y, c->z (F on left)
    if (f === 2) return [-1 + c, 1 - r, 1];          // F: r->y, c->x
    if (f === 3) return [-1 + c, -1, 1 - r];         // D: r->z (F at top), c->x
    if (f === 4) return [-1, 1 - r, -1 + c];         // L: r->y, c->z (B on left)
    return [1 - c, 1 - r, -1];                        // B: r->y, c->x (R on left)
  };
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
    POS.push({ p: faceCoord(f, r, c), n: NORMALS[f] });
}
const key = (o) => o.p.join(',') + '|' + o.n.join(',');
const POSMAP = new Map(POS.map((o, i) => [key(o), i]));
const mul = (M, v) => [M[0][0]*v[0]+M[0][1]*v[1]+M[0][2]*v[2], M[1][0]*v[0]+M[1][1]*v[1]+M[1][2]*v[2], M[2][0]*v[0]+M[2][1]*v[1]+M[2][2]*v[2]];
const matMul = (A, B) => { const C = [[0,0,0],[0,0,0],[0,0,0]]; for (let i=0;i<3;i++) for (let j=0;j<3;j++) for (let k=0;k<3;k++) C[i][j]+=A[i][k]*B[k][j]; return C; };
const matKey = (M) => M.flat().join(',');
const MX = [[1,0,0],[0,0,-1],[0,1,0]];   // x-rot: U->F
const MY = [[0,0,1],[0,1,0],[-1,0,0]];   // y-rot: F->R
// BFS the 24 rotations
const rots = [];
{
  const seen = new Set();
  const q = [[[1,0,0],[0,1,0],[0,0,1]]];
  seen.add(matKey(q[0]));
  while (q.length) {
    const M = q.shift(); rots.push(M);
    for (const G of [MX, MY]) {
      const N = matMul(G, M);
      if (!seen.has(matKey(N))) { seen.add(matKey(N)); q.push(N); }
    }
  }
}
// For each rotation, position permutation pi (p -> q) and face permutation piF (face G -> face F)
function rotInfo(M) {
  const pi = new Array(54);
  for (let p = 0; p < 54; p++) pi[p] = POSMAP.get(key({ p: mul(M, POS[p].p), n: mul(M, POS[p].n) }));
  const piF = new Array(6);
  for (let g = 0; g < 6; g++) piF[g] = (pi[g*9] / 9) | 0;
  const invF = new Array(6);
  for (let g = 0; g < 6; g++) invF[piF[g]] = g;
  return { pi, piF, invF };
}
const INFOS = rots.map(rotInfo);
// Relabel facelet string S by rotation info: the facelet at p moves to pi(p)
// AND its colour letter is renamed by the same face permutation (so the
// centres stay consistent: new centre of face piF[F] is piF[F]).
function relabel(S, info) {
  const out = new Array(54);
  for (let p = 0; p < 54; p++) {
    const c = S[p];
    out[info.pi[p]] = FACES[info.piF[FACES.indexOf(c)]];
  }
  return out.join('');
}
// map a move (face f, power pw) back: face -> invF[f], same power
function mapBackMove(m, info) { return info.invF[(m / 3) | 0] * 3 + (m % 3); }


// ------------------------------------------------------------------ driver

const NODES_PER_VIEW = 7000000;
const MAX_LEN = 22;

// Orientation views: two non-identity rotations (U->F and U->R). Solving the
// relabelled cube and mapping the moves back gives an independent search.
const ORIENT_IDX = [1, 4, 5, 9];
function solveCube(cube) {
  let best = solve(cube, MAX_LEN, NODES_PER_VIEW);
  const inv = inverseCube(cube);
  const r2 = solve(inv, MAX_LEN, NODES_PER_VIEW);
  if (r2 !== null) {
    const s2 = invMoves(r2);
    if (best === null || s2.length < best.length) best = s2;
  }
  const S = cube.toFacelets();
  for (const ri of ORIENT_IDX) {
    const info = INFOS[ri];
    const c2 = Cube.fromFacelets(relabel(S, info));
    if (!c2) continue;
    const sol = solve(c2, MAX_LEN, NODES_PER_VIEW);
    if (sol !== null) {
      const back = sol.map((m) => mapBackMove(m, info));
      if (best === null || back.length < best.length) best = back;
    }
  }
  return best;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
