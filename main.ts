// main.ts — Rubik's Cube solver: Herbert Kociemba's two-phase algorithm,
// written from the contest spec (kit's RULES.txt + generator/subject/cube.mjs).
// Node 22, standard library only, no dependencies. Plain JavaScript in a
// .ts file (erasable syntax).
//
// How it beats the house baseline (two-phase 1.0.0, first solution <= 22
// moves): the baseline takes one phase-1 ticket and its first phase-2
// answer. This solver instead
//   * collects a LARGE lottery of phase-1 tickets (tens of thousands of
//     G1 cubes at several phase-1 depths, six rotated move orders,
//     deduplicated by G1 state) — the winning tickets are rare, so the
//     lottery is where the moves are won; and
//   * tries phase 2 on the most promising tickets first, each with a
//     small node cap (a ticket whose phase-2 distance is small is found
//     cheaply; an expensive one is abandoned for the next ticket), always
//     hunting for a total shorter than the best so far, then spends a
//     bigger cap on the top tickets the first pass never reached.
//   * It can also repeat the search with the cube rotated so each of the
//     three axes (U/D, F/B, R/L) plays the role of the oriented axis
//     (RUBIK_AXES=3) — a whole-cube rotation maps moves to moves, so a
//     solution of the rotated cube maps back to a solution of the
//     original. On the practice set the single-axis lottery graded better
//     than splitting the budget across axes, so the default is one axis.
//
// Deterministic: every budget is a node count, never the wall clock, so two
// executions on the same set write byte-identical outputs. All coordinate
// move tables and pruning tables are generated at runtime in memory — the
// repository ships no lookup tables.
//
// Usage: MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
// (defaults /input and /output). Answers every instance <id>/cube.txt with
// <id>/solution.txt, creating each output directory. One run answers the
// whole set of 10 cubes in about 24 seconds, well inside the 60-second
// wall budget.
// Tuning knobs (env, defaults are the graded settings):
//   RUBIK_NODES — total node budget per cube (default 50000000)
//   RUBIK_AXES  — orientations to try, 1 or 3 (default 1)

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- cube model
// Faces U, R, F, D, L, B; facelet string is Kociemba's order (54 letters).
const FACES = 'URFDLB';
const FACE = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
const fidx = (face, n) => 9 * FACE[face] + n - 1;

// Corner positions URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edge positions
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. Each entry lists the
// facelet indices of that cubie, U/D facelet first for corners.
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
// Corner/edge identity by sorted colour key.
const CORNER_KEY = CORNER_COLOR.map((c) => [...c].sort().join(''));
const EDGE_KEY = EDGE_COLOR.map((c) => [...c].sort().join(''));

// The six basic face turns (kit's cube.mjs BASIC, U R F D L B), as cubie
// permutations and orientation changes. A cube is {cp[8], co[8], ep[12],
// eo[12]}; multiplying this * m moves the cubie at m's source position into
// each destination: newCp[to] = this.cp[m.cp[to]],
// newCo[to] = (this.co[m.cp[to]] + m.co[to]) % 3 (same for edges, mod 2).
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// A move is face * 3 + power: power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn (applied as 1, 2, 3 quarter turns).
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFromName = (t) => {
  const f = FACE[t[0]];
  if (f === undefined) return -1;
  return f * 3 + (t.length === 1 ? 0 : t[1] === '2' ? 1 : t[1] === "'" ? 2 : -1);
};

function identityCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
function applyMove(cube, m) {
  const face = BASIC[(m / 3) | 0], times = (m % 3) + 1;
  let c = cube;
  for (let t = 0; t < times; t++) c = multiply(c, face);
  return c;
}
function applyMoves(cube, moves) {
  let c = cube;
  for (const m of moves) c = applyMove(c, m);
  return c;
}
function isSolved(cube) {
  for (let i = 0; i < 8; i++) if (cube.cp[i] !== i || cube.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cube.ep[i] !== i || cube.eo[i] !== 0) return false;
  return true;
}

// Facelet string -> cubie cube. co[i] is the index (0..2) of the facelet
// whose letter is U or D; eo[i] is the index (0..1) of the facelet carrying
// the cubie's primary colour (U/D for the eight UD edges, F/B for the four
// slice edges).
function parseFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const letters = [s[CORNER_FACELET[i][0]], s[CORNER_FACELET[i][1]], s[CORNER_FACELET[i][2]]];
    const key = [...letters].sort().join('');
    let cubie = -1;
    for (let c = 0; c < 8; c++) if (CORNER_KEY[c] === key) { cubie = c; break; }
    if (cubie < 0) throw new Error('bad corner at position ' + i);
    cp[i] = cubie;
    let o = 0;
    for (let n = 0; n < 3; n++) if (letters[n] === 'U' || letters[n] === 'D') { o = n; break; }
    co[i] = o;
  }
  for (let i = 0; i < 12; i++) {
    const letters = [s[EDGE_FACELET[i][0]], s[EDGE_FACELET[i][1]]];
    const key = [...letters].sort().join('');
    let edge = -1;
    for (let e = 0; e < 12; e++) if (EDGE_KEY[e] === key) { edge = e; break; }
    if (edge < 0) throw new Error('bad edge at position ' + i);
    ep[i] = edge;
    let o = 0;
    for (let n = 0; n < 2; n++) {
      const L = letters[n];
      if (edge < 8 ? (L === 'U' || L === 'D') : (L === 'F' || L === 'B')) { o = n; break; }
    }
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}
// Cubie cube -> facelet string (inverse of parseFacelets; self-check).
function faceletsFromCubie(cube) {
  const s = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB'.split('');
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 3; j++) {
      s[CORNER_FACELET[i][j]] = CORNER_COLOR[cube.cp[i]][(j - cube.co[i] + 3) % 3];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 2; j++) {
      s[EDGE_FACELET[i][j]] = EDGE_COLOR[cube.ep[i]][(j - cube.eo[i] + 2) % 2];
    }
  }
  return s.join('');
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Lehmer code of a permutation of 0..n-1.
function permIdx(arr) {
  const n = arr.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIdx(idx, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = Math.floor(idx / f);
    idx %= f;
    out.push(pool.splice(c, 1)[0]);
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
// twist: base-3 index of co[0..6] (co[7] follows from the twist sum).
function twistIdx(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function twistCoFromIdx(v) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// flip: base-2 index of eo[0..10] (eo[11] follows from the flip sum).
function flipIdx(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function flipEoFromIdx(v) {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; v = (v / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// slice: combination index of the 4 positions holding the slice edges
// (ep >= 8), positions sorted ascending p0 < p1 < p2 < p3. Counted from
// the far end so the solved cube (slice edges at 8..11) is index 0:
// with q_k = 11 - p[3-k], idx = C(q0,1) + C(q1,2) + C(q2,3) + C(q3,4).
function sliceIdx(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return choose(11 - pos[3], 1) + choose(11 - pos[2], 2) + choose(11 - pos[1], 3) + choose(11 - pos[0], 4);
}
function slicePositionsFromIdx(v) {
  const q = [];
  let need = 4;
  for (let n = 11; n >= 0 && need > 0; n--) {
    if (choose(n, need) <= v) { q.push(n); v -= choose(n, need); need--; }
  }
  q.reverse();
  return [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
}
const cpIdx = (cp) => permIdx(cp);
const udIdx = (ep) => permIdx(ep.slice(0, 8));
const spIdx = (ep) => permIdx(ep.slice(8, 12).map((v) => v - 8));

// ---------------------------------------------------------------- move + pruning tables
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CP = 40320, N_UD = 40320, N_SP = 24;
// Phase-2 moves only (the subgroup G1): U, U', U2, D, D', D2, R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_M, FLIP_M, SLICE_M, CP_M, UD_M, SP_M;
let TWIST_D, FLIP_D, SLICE_D, CP_D, UD_D, SP_D;
let TF_D, TS_D, FS_D, CPSP_D, UDSP_D;

// The full move m as one cubie (the face turn applied (m % 3) + 1 times).
// Every table below is built by applying this composed move once, so no
// intermediate quarter turn can leave a coordinate's closed set (the UD
// and slice edge sets are closed under G1 moves as a whole, not under
// single quarter turns of R, F, L or B).
function composedMove(m) {
  const face = BASIC[(m / 3) | 0];
  let c = identityCube();
  for (let k = 0; k < (m % 3) + 1; k++) c = multiply(c, face);
  return c;
}

function buildMoveTables() {
  const CM = [];
  for (let m = 0; m < 18; m++) CM.push(composedMove(m));
  TWIST_M = new Int32Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    const co = twistCoFromIdx(t);
    for (let m = 0; m < 18; m++) {
      const cm = CM[m];
      const next = new Array(8);
      for (let i = 0; i < 8; i++) next[i] = (co[cm.cp[i]] + cm.co[i]) % 3;
      TWIST_M[t * 18 + m] = twistIdx(next);
    }
  }
  FLIP_M = new Int32Array(N_FLIP * 18);
  for (let f = 0; f < N_FLIP; f++) {
    const eo = flipEoFromIdx(f);
    for (let m = 0; m < 18; m++) {
      const cm = CM[m];
      const next = new Array(12);
      for (let i = 0; i < 12; i++) next[i] = (eo[cm.ep[i]] + cm.eo[i]) % 2;
      FLIP_M[f * 18 + m] = flipIdx(next);
    }
  }
  SLICE_M = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    const pos = slicePositionsFromIdx(s);
    const inSlice = new Set(pos);
    const rest = [];
    for (let i = 0; i < 12; i++) if (!inSlice.has(i)) rest.push(i);
    const ep = new Array(12);
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    for (let k = 0; k < 8; k++) ep[rest[k]] = k;
    for (let m = 0; m < 18; m++) {
      const cm = CM[m];
      const next = new Array(12);
      for (let i = 0; i < 12; i++) next[i] = ep[cm.ep[i]];
      SLICE_M[s * 18 + m] = sliceIdx(next);
    }
  }
  CP_M = new Int32Array(N_CP * 10);
  UD_M = new Int32Array(N_UD * 10);
  SP_M = new Int32Array(N_SP * 10);
  for (let c = 0; c < N_CP; c++) {
    const cp = permFromIdx(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const cm = CM[P2_MOVES[mi]];
      const next = new Array(8);
      for (let i = 0; i < 8; i++) next[i] = cp[cm.cp[i]];
      CP_M[c * 10 + mi] = permIdx(next);
    }
  }
  for (let e = 0; e < N_UD; e++) {
    const ud = permFromIdx(e, 8);
    for (let mi = 0; mi < 10; mi++) {
      const cm = CM[P2_MOVES[mi]];
      const next = new Array(8);
      for (let i = 0; i < 8; i++) next[i] = ud[cm.ep[i]];
      UD_M[e * 10 + mi] = permIdx(next);
    }
  }
  for (let s = 0; s < N_SP; s++) {
    const sp = permFromIdx(s, 4);
    for (let mi = 0; mi < 10; mi++) {
      const cm = CM[P2_MOVES[mi]];
      // Slice edges live at ep[8..11]; under a G1 move they stay there,
      // so the move's restriction to those positions is the table.
      const next = new Array(4);
      for (let i = 0; i < 4; i++) next[i] = sp[cm.ep[8 + i] - 8];
      SP_M[s * 10 + mi] = permIdx(next);
    }
  }
}

// BFS distance table for one coordinate under its move table.
function bfsDist(moveTable, nStates, nMoves) {
  const dist = new Int8Array(nStates).fill(-1);
  const q = new Int32Array(nStates);
  let head = 0, tail = 0;
  dist[0] = 0; q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
    }
  }
  return dist;
}
// BFS distance table for a PAIR of coordinates (joint distance, tighter
// than the max of the two singles).
function bfsPair(moveA, moveB, nA, nB, nMoves) {
  const total = nA * nB;
  const dist = new Int8Array(total).fill(-1);
  const q = new Int32Array(total);
  let head = 0, tail = 0;
  dist[0] = 0; q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const a = (s / nB) | 0, b = s % nB;
    const d = dist[s] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[ns] < 0) { dist[ns] = d; q[tail++] = ns; }
    }
  }
  return dist;
}

function buildPruningTables() {
  TWIST_D = bfsDist(TWIST_M, N_TWIST, 18);
  FLIP_D = bfsDist(FLIP_M, N_FLIP, 18);
  SLICE_D = bfsDist(SLICE_M, N_SLICE, 18);
  CP_D = bfsDist(CP_M, N_CP, 10);
  UD_D = bfsDist(UD_M, N_UD, 10);
  SP_D = bfsDist(SP_M, N_SP, 10);
  TF_D = bfsPair(TWIST_M, FLIP_M, N_TWIST, N_FLIP, 18);
  TS_D = bfsPair(TWIST_M, SLICE_M, N_TWIST, N_SLICE, 18);
  FS_D = bfsPair(FLIP_M, SLICE_M, N_FLIP, N_SLICE, 18);
  CPSP_D = bfsPair(CP_M, SP_M, N_CP, N_SP, 10);
  UDSP_D = bfsPair(UD_M, SP_M, N_UD, N_SP, 10);
}

// Lower bounds: exact joint distances where a pair table exists.
function phase1Bound(t, f, s) {
  let h = TWIST_D[t];
  if (FLIP_D[f] > h) h = FLIP_D[f];
  if (SLICE_D[s] > h) h = SLICE_D[s];
  const tf = TF_D[t * N_FLIP + f];
  if (tf > h) h = tf;
  const ts = TS_D[t * N_SLICE + s];
  if (ts > h) h = ts;
  const fs = FS_D[f * N_SLICE + s];
  if (fs > h) h = fs;
  return h;
}
function phase2Bound(cpI, udI, spI) {
  let h = CP_D[cpI];
  if (UD_D[udI] > h) h = UD_D[udI];
  if (SP_D[spI] > h) h = SP_D[spI];
  const cs = CPSP_D[cpI * N_SP + spI];
  if (cs > h) h = cs;
  const us = UDSP_D[udI * N_SP + spI];
  if (us > h) h = us;
  return h;
}

// ---------------------------------------------------------------- whole-cube rotations
// Each facelet has a 3D position and an outward normal, from the kit's net
// (U: F at the bottom of its picture; D: F at the top; R, F, L, B: U up).
// A whole-cube rotation permutes positions and normals together; the
// facelet permutation follows by looking the rotated (position, normal)
// pair up again. rotX is +90 deg about the R axis (U -> F -> D -> B);
// rotZ is +90 deg about the F axis (R -> U -> L -> D).
function faceletGeometry() {
  const pos = new Array(54), norm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0, j = i % 9, r = (j / 3) | 0, c = j % 3;
    if (face === 0) { pos[i] = [c - 1, 1, r - 1]; norm[i] = [0, 1, 0]; }
    else if (face === 1) { pos[i] = [1, 1 - r, 1 - c]; norm[i] = [1, 0, 0]; }
    else if (face === 2) { pos[i] = [c - 1, 1 - r, 1]; norm[i] = [0, 0, 1]; }
    else if (face === 3) { pos[i] = [c - 1, -1, 1 - r]; norm[i] = [0, -1, 0]; }
    else if (face === 4) { pos[i] = [-1, 1 - r, c - 1]; norm[i] = [-1, 0, 0]; }
    else { pos[i] = [1 - c, 1 - r, -1]; norm[i] = [0, 0, -1]; }
  }
  return { pos, norm };
}
function rotationPerm(rot) {
  const { pos, norm } = faceletGeometry();
  const lookup = new Map();
  for (let i = 0; i < 54; i++) {
    lookup.set(pos[i].join(',') + '|' + norm[i].join(','), i);
  }
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = rot(pos[i]), n = rot(norm[i]);
    const j = lookup.get(p.join(',') + '|' + n.join(','));
    if (j === undefined) throw new Error('rotation lookup failed');
    perm[i] = j;
  }
  return perm;
}
const ROT_X = (v) => [v[0], -v[2], v[1]];
const ROT_Z = (v) => [-v[1], v[0], v[2]];
const IDENTITY_PERM = Array.from({ length: 54 }, (_, i) => i);
// Face a move on face f' (rotated frame) maps back to, same power:
// rotations preserve clockwise. rotX: U->F, F->D, D->B, B->U; rotZ:
// R->U, U->L, L->D, D->R. (Inverse face maps, indexed by face 0..5.)
const INV_FACE_X = [5, 1, 0, 2, 4, 3];
const INV_FACE_Z = [1, 3, 2, 4, 0, 5];
const IDENTITY_FACE = [0, 1, 2, 3, 4, 5];

function rotateFacelets(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}
function mapMovesBack(moves, invFace) {
  return moves.map((m) => invFace[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- search
// Tunables (env overrides exist only for local experiments; the defaults
// are the graded settings).
const PER_CUBE_NODES = +(process.env.RUBIK_NODES || 50000000);
const N_AXES = +(process.env.RUBIK_AXES || 1);
const envN = (k, d) => +(process.env[k] || d);
const COLLECT_FRAC = envN('RUBIK_COLLECT_FRAC', 0.75);   // collection stops at this budget share once tickets exist
const COLLECT_PER_ROT = envN('RUBIK_COLLECT_PER_ROT', 6000000); // node cap per phase-1 rotation at one depth
const MAX_PER_DEPTH = envN('RUBIK_MAX_PER_DEPTH', 30000); // tickets collected per depth, across rotations
const MAX_CANDIDATES = envN('RUBIK_MAX_CAND', 60000);    // phase-1 tickets tried per cube, at most
const EXTRA_DEPTHS = envN('RUBIK_EXTRA_DEPTHS', 4);      // phase-1 depths beyond the first success
const MAX_D1 = 12;
const ATTEMPT_CAP_1 = envN('RUBIK_CAP1', 500000);        // first pass: node cap per phase-2 attempt
const ATTEMPT_CAP_2 = envN('RUBIK_CAP2', 3000000);       // second pass: node cap per phase-2 attempt
const EARLY_STOP_LEN = 16;      // stop improving a cube once this short

// Six move orders, each starting with a different face, so the collected
// phase-1 tickets sample the whole solution space instead of only the
// corner the plain order reaches first.
const MOVE_ORDERS = [];
for (let r = 0; r < 6; r++) {
  const order = [];
  for (let k = 0; k < 6; k++) {
    const face = (r + k) % 6;
    order.push(face * 3, face * 3 + 1, face * 3 + 2);
  }
  MOVE_ORDERS.push(order);
}

// Phase-1 DFS in coordinate space: collect up to maxOut move sequences of
// exactly `bound` moves that reach G1 (twist/flip/slice all 0).
function dfsP1(t, f, s, depth, bound, prevFace, path, out, maxOut, st, order) {
  if (out.length >= maxOut || st.nodes >= st.end || st.nodes >= st.limit) return;
  st.nodes++;
  const h = phase1Bound(t, f, s);
  if (h > bound - depth) return;
  if (depth === bound) { if (h === 0) out.push(path.slice()); return; }
  for (const m of order) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    path.push(m);
    dfsP1(TWIST_M[t * 18 + m], FLIP_M[f * 18 + m], SLICE_M[s * 18 + m],
      depth + 1, bound, face, path, out, maxOut, st, order);
    path.pop();
    if (out.length >= maxOut || st.nodes >= st.end || st.nodes >= st.limit) return;
  }
}

// Phase-2 DFS in coordinate space (10 allowed moves). Finds a solution of
// length <= maxDepth; returns true and leaves it in path when found.
function dfsP2(cpI, udI, spI, depth, maxDepth, prevFace, path, st) {
  if (st.nodes >= st.end || st.nodes >= st.limit) { st.aborted = true; return false; }
  st.nodes++;
  const h = phase2Bound(cpI, udI, spI);
  if (h === 0) return true;
  if (depth === maxDepth) return false;
  if (h > maxDepth - depth) return false;
  for (let mi = 0; mi < 10; mi++) {
    const m = P2_MOVES[mi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    path.push(m);
    if (dfsP2(CP_M[cpI * 10 + mi], UD_M[udI * 10 + mi], SP_M[spI * 10 + mi],
      depth + 1, maxDepth, face, path, st)) return true;
    path.pop();
    if (st.aborted) return false;
  }
  return false;
}

// Phase-2 IDA*: minimal solution for a G1 cube, up to cap moves.
function solveP2(g1, cap, st) {
  const cpI = cpIdx(g1.cp), udI = udIdx(g1.ep), spI = spIdx(g1.ep);
  const lb2 = phase2Bound(cpI, udI, spI);
  for (let d2 = lb2; d2 <= cap; d2++) {
    const path = [];
    st.aborted = false;
    if (dfsP2(cpI, udI, spI, 0, d2, -1, path, st)) return path;
    if (st.aborted) return null;
  }
  return null;
}

// Merge/cancel adjacent same-face turns (quarter-turn sums mod 4).
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0, q = (m % 3) + 1;
    const last = out[out.length - 1];
    if (last && last.face === face) {
      last.q = (last.q + q) % 4;
      if (last.q === 0) out.pop();
    } else {
      out.push({ face, q });
    }
  }
  return out.map((e) => e.face * 3 + (e.q - 1));
}

function solveCube(cube, nodeBudget) {
  const st = { nodes: 0, limit: nodeBudget, end: Infinity, aborted: false };
  const t0 = twistIdx(cube.co), f0 = flipIdx(cube.eo), s0 = sliceIdx(cube.ep);
  const lb1 = phase1Bound(t0, f0, s0);
  // Collect phase-1 tickets (a lottery of G1 cubes), deduplicated by the
  // G1 cube's phase-2 coordinates — two sequences reaching the same G1 cube
  // are the same ticket twice.
  const candidates = [];
  const seenG1 = new Set();
  // MAX_PER_DEPTH is per depth across all six rotations: collecting a few
  // thousand tickets at the first depth is cheap, which leaves budget to
  // collect the deeper depths too (where the short totals live).
  const perRotation = Math.ceil(MAX_PER_DEPTH / MOVE_ORDERS.length);
  let d1 = lb1, foundDepth = -1;
  while (d1 <= MAX_D1 && candidates.length < MAX_CANDIDATES) {
    if (candidates.length > 0 && st.nodes > nodeBudget * COLLECT_FRAC) break;
    const sols = [];
    for (const order of MOVE_ORDERS) {
      if (sols.length >= MAX_PER_DEPTH) break;
      if (candidates.length > 0 && st.nodes > nodeBudget * COLLECT_FRAC) break;
      const rot = [];
      st.end = Math.min(st.nodes + COLLECT_PER_ROT, nodeBudget);
      st.aborted = false;
      dfsP1(t0, f0, s0, 0, d1, -1, [], rot, perRotation, st, order);
      st.end = Infinity;
      for (const p of rot) sols.push(p);
      if (st.nodes >= nodeBudget) break;
    }
    if (sols.length > 0 && foundDepth < 0) foundDepth = d1;
    for (const p1 of sols) {
      const g1 = applyMoves(cube, p1);
      const key = cpIdx(g1.cp) + ',' + udIdx(g1.ep) + ',' + spIdx(g1.ep);
      if (seenG1.has(key)) continue;
      seenG1.add(key);
      candidates.push({ p1, d1, g1, lb2: phase2Bound(cpIdx(g1.cp), udIdx(g1.ep), spIdx(g1.ep)) });
      if (candidates.length >= MAX_CANDIDATES) break;
    }
    if (st.nodes >= nodeBudget) break;
    if (foundDepth >= 0 && d1 >= foundDepth + EXTRA_DEPTHS) break;
    d1++;
  }
  candidates.sort((a, b) => (a.d1 + a.lb2) - (b.d1 + b.lb2) || a.lb2 - b.lb2);
  let best = null, bestLen = 100;
  // Try phase 2 on the most promising tickets first, each with a node cap;
  // only a total shorter than the best so far is kept. Pass 1 walks the
  // sorted tickets; pass 2 spends a bigger cap on the top tickets pass 1
  // never reached (a retry at the same cap would repeat the same failure).
  if (process.env.RUBIK_DEBUG) {
    const byDepth = {};
    for (const c of candidates) byDepth[c.d1] = (byDepth[c.d1] || 0) + 1;
    console.error(`collect: ${candidates.length} tickets depths ${JSON.stringify(byDepth)} nodes ${st.nodes}`);
  }
  const tried = new Set();
  const attempt = (ci, cap) => {
    const c = candidates[ci];
    const cap2 = Math.min(bestLen - c.d1 - 1, 18);
    if (cap2 < c.lb2) return;
    tried.add(ci);
    const before = st.nodes;
    st.end = Math.min(st.nodes + cap, nodeBudget);
    st.aborted = false;
    const sol2 = solveP2(c.g1, cap2, st);
    st.end = Infinity;
    if (process.env.RUBIK_DEBUG) {
      console.error(`try #${ci} d1=${c.d1} lb2=${c.lb2} cap2=${cap2} -> ${sol2 ? 'd2=' + sol2.length : st.aborted ? 'ABORT' : 'fail'} nodes+${st.nodes - before} best=${bestLen}`);
    }
    if (sol2) {
      const total = simplify(c.p1.concat(sol2));
      if (total.length < bestLen) { bestLen = total.length; best = total; }
    }
  };
  for (let ci = 0; ci < candidates.length; ci++) {
    if (bestLen <= EARLY_STOP_LEN) break;
    if (st.nodes > nodeBudget * 0.75) break;
    attempt(ci, ATTEMPT_CAP_1);
    if (st.nodes >= nodeBudget) break;
  }
  let deep = 0;
  for (let ci = 0; ci < candidates.length && deep < 10; ci++) {
    if (bestLen <= EARLY_STOP_LEN) break;
    if (st.nodes > nodeBudget * 0.95) break;
    if (tried.has(ci)) continue;
    deep++;
    attempt(ci, ATTEMPT_CAP_2);
    if (st.nodes >= nodeBudget) break;
  }
  // Fallback: if no attempt found anything, spend the remaining budget on
  // the most promising tickets with the full phase-2 depth range (a
  // solution within 18 phase-2 moves always exists from G1).
  if (!best) {
    for (const c of candidates) {
      if (st.nodes >= nodeBudget) break;
      st.end = Infinity;
      st.aborted = false;
      const sol2 = solveP2(c.g1, 18, st);
      if (sol2) { best = simplify(c.p1.concat(sol2)); bestLen = best.length; break; }
      if (st.nodes >= nodeBudget) break;
    }
  }
  return best;
}

// Solve in up to N_AXES orientations, splitting the budget across them;
// the shortest mapped-back solution wins. Stops early at EARLY_STOP_LEN.
function solveWithAxes(facelets, totalBudget) {
  const perms = [IDENTITY_PERM, rotationPerm(ROT_X), rotationPerm(ROT_Z)];
  const invFaces = [IDENTITY_FACE, INV_FACE_X, INV_FACE_Z];
  const shares = N_AXES <= 1 ? [1] : [0.5, 0.3, 0.2];
  let best = null, bestLen = 100;
  for (let a = 0; a < Math.min(N_AXES, 3); a++) {
    const rotated = rotateFacelets(facelets, perms[a]);
    const cube = parseFacelets(rotated);
    const sol = solveCube(cube, Math.floor(totalBudget * shares[a]));
    if (!sol) continue;
    const back = simplify(mapMovesBack(sol, invFaces[a]));
    if (back.length < bestLen) { bestLen = back.length; best = back; }
    if (bestLen <= EARLY_STOP_LEN) break;
  }
  return best;
}

// ---------------------------------------------------------------- driver
function main() {
  const t0 = Date.now();
  buildMoveTables();
  buildPruningTables();
  if (process.env.RUBIK_VERBOSE) console.error(`tables built in ${Date.now() - t0} ms`);
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const ids = readdirSync(inputDir)
    .filter((d) => existsSync(join(inputDir, d, 'cube.txt')))
    .sort();
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    if (text.length !== 54) throw new Error(id + ': cube.txt is not 54 chars');
    const cube = parseFacelets(text);
    if (faceletsFromCubie(cube) !== text) throw new Error(id + ': parse round-trip failed');
    let solution = solveWithAxes(text, PER_CUBE_NODES);
    if (!solution) {
      // Retry once with a quadrupled budget; a solution always exists.
      solution = solveWithAxes(text, PER_CUBE_NODES * 4);
    }
    if (!solution) throw new Error(id + ': no solution found');
    const check = applyMoves(cube, solution);
    if (!isSolved(check)) throw new Error(id + ': solution does not solve the cube');
    if (process.env.RUBIK_VERBOSE) console.error(`${id}: ${solution.length} moves`);
    const outDir = join(outputDir, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'solution.txt'), solution.map(moveName).join(' ') + '\n', 'utf8');
  }
  if (process.env.RUBIK_VERBOSE) console.error(`total ${Date.now() - t0} ms`);
}

// ---------------------------------------------------------------- self-test
// node main.ts --selftest — checks coordinates, tables, rotations and solves
// a few random scrambles. Exits non-zero on any failure.
function selftest() {
  const fail = (msg) => { console.error('SELFTEST FAIL: ' + msg); process.exit(1); };
  buildMoveTables();
  buildPruningTables();
  // Coordinate round-trips.
  for (let t = 0; t < N_TWIST; t++) if (twistIdx(twistCoFromIdx(t)) !== t) fail('twist round-trip ' + t);
  for (let f = 0; f < N_FLIP; f++) if (flipIdx(flipEoFromIdx(f)) !== f) fail('flip round-trip ' + f);
  for (let s = 0; s < N_SLICE; s++) if (sliceIdx((() => {
    const pos = slicePositionsFromIdx(s);
    const ep = new Array(12).fill(0);
    const rest = [];
    for (let i = 0; i < 12; i++) if (!pos.includes(i)) rest.push(i);
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    for (let k = 0; k < 8; k++) ep[rest[k]] = k;
    return ep;
  })()) !== s) fail('slice round-trip ' + s);
  for (let c = 0; c < N_CP; c += 37) if (permIdx(permFromIdx(c, 8)) !== c) fail('perm round-trip ' + c);
  // Move tables vs the cubie model on random cubes.
  let rngState = 123456789;
  const rnd = () => (rngState = (rngState * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let trial = 0; trial < 60; trial++) {
    let cube = identityCube();
    const scramble = [];
    for (let k = 0; k < 16; k++) { const m = (rnd() * 18) | 0; scramble.push(m); cube = applyMove(cube, m); }
    for (let m = 0; m < 18; m++) {
      const next = applyMove(cube, m);
      if (TWIST_M[twistIdx(cube.co) * 18 + m] !== twistIdx(next.co)) fail('twist table trial ' + trial + ' m ' + m);
      if (FLIP_M[flipIdx(cube.eo) * 18 + m] !== flipIdx(next.eo)) fail('flip table trial ' + trial + ' m ' + m);
      if (SLICE_M[sliceIdx(cube.ep) * 18 + m] !== sliceIdx(next.ep)) fail('slice table trial ' + trial + ' m ' + m);
    }
    // Bounds stay sane: the phase-1 distance of any cube is at most 12
    // in the half-turn metric, so a bound above that means a bad table.
    const lb = phase1Bound(twistIdx(cube.co), flipIdx(cube.eo), sliceIdx(cube.ep));
    if (lb > 12) fail('phase-1 bound absurd ' + lb);
  }
  // Rotations: four quarter turns are the identity; the solved string is fixed.
  const solved = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
  for (const rot of [ROT_X, ROT_Z]) {
    const perm = rotationPerm(rot);
    let s = solved;
    for (let k = 0; k < 4; k++) s = rotateFacelets(s, perm);
    if (s !== solved) fail('rotation x4 is not identity');
    const r1 = rotateFacelets(solved, perm);
    if (r1 === solved) fail('rotation is trivial');
    const back = parseFacelets(r1);
    // faceletsFromCubie assumes fixed centres (true for face turns, not
    // for whole-cube rotations), so compare every non-centre facelet.
    const rebuilt = faceletsFromCubie(back);
    for (let i = 0; i < 54; i++) {
      if (i % 9 === 4) continue;
      if (rebuilt[i] !== r1[i]) fail('rotated parse round-trip at ' + i);
    }
  }
  // End-to-end: solve a random scramble in all three axes and check the
  // mapped-back solution really solves the original cube.
  let cube = identityCube();
  const scr = [];
  for (let k = 0; k < 17; k++) { const m = (rnd() * 18) | 0; scr.push(m); cube = applyMove(cube, m); }
  const facelets = faceletsFromCubie(cube);
  const sol = solveWithAxes(facelets, 8000000);
  if (!sol) fail('end-to-end: no solution');
  if (!isSolved(applyMoves(cube, sol))) fail('end-to-end: solution does not solve');
  console.error(`SELFTEST OK: random 17-move scramble solved in ${sol.length} moves`);
}

export {
  parseFacelets, faceletsFromCubie, applyMove, applyMoves, moveName, moveFromName,
  isSolved, identityCube, simplify, twistIdx, flipIdx, sliceIdx, cpIdx, udIdx, spIdx,
  twistCoFromIdx, flipEoFromIdx, slicePositionsFromIdx, permFromIdx, permIdx,
  buildMoveTables, buildPruningTables, solveCube, solveWithAxes, P2_MOVES,
  composedMove, rotateFacelets, rotationPerm, ROT_X, ROT_Z, mapMovesBack,
  phase1Bound, phase2Bound,
};
export function getTables() {
  if (!TWIST_M) { buildMoveTables(); buildPruningTables(); }
  return {
    TWIST_M, FLIP_M, SLICE_M, CP_M, UD_M, SP_M,
    TWIST_D, FLIP_D, SLICE_D, CP_D, UD_D, SP_D,
    TF_D, TS_D, FS_D, CPSP_D, UDSP_D,
  };
}

// Run main() only when executed directly (so tests can import the helpers).
const entry = process.argv[1] ? resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) selftest();
  else main();
}
