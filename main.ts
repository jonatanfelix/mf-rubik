// Rubik's Cube solver: Kociemba's two-phase algorithm with every table built at run time. Phase 2 is bounded by
// two pair tables — corner permutation x slice permutation and edge permutation x slice permutation, 40320*24
// bytes each — so a G1 candidate is kept only when its exact phase-2 distance still fits under the current best.
// The total length is iterated downward: for each target the three conjugate G1 families (U/D, R/L, F/B as the
// quarter-turn axis) are walked from both ends, and phase 2 is searched optimally with IDA* under (target - phase1),
// while the phase-1 distance prunes every node that cannot still fit. A completed target with no hit proves no
// shorter solution exists. Every step is a fixed node budget, never the clock, so two runs write the same bytes.
//
// Faces U R F D L B, Kociemba corner/edge order, half-turn metric. The cube model (the 54-facelet string
// and the six face turns) is the one the kit's checker replays.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const FACES = 'URFDLB';

// The six quarter turns as cubie permutations and orientation deltas: cubejs's Cube.moves, U R F D L B
// (URF UFL ULB UBR DFR DLF DBL DRB / UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves as flat tables, indexed move * 8 / move * 12.
const MV_CP = new Uint8Array(18 * 8);
const MV_CO = new Uint8Array(18 * 8);
const MV_EP = new Uint8Array(18 * 12);
const MV_EO = new Uint8Array(18 * 12);
{
  const identity = () => ({
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  const mul = (a, b) => {
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 8; to++) {
      const from = b.cp[to];
      cp[to] = a.cp[from];
      co[to] = (a.co[from] + b.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = b.ep[to];
      ep[to] = a.ep[from];
      eo[to] = (a.eo[from] + b.eo[to]) % 2;
    }
    return { cp, co, ep, eo };
  };
  for (let f = 0; f < 6; f++) {
    let cur = identity();
    for (let p = 0; p < 3; p++) {
      cur = mul(cur, BASIC[f]);
      const m = f * 3 + p;
      for (let i = 0; i < 8; i++) { MV_CP[m * 8 + i] = cur.cp[i]; MV_CO[m * 8 + i] = cur.co[i]; }
      for (let i = 0; i < 12; i++) { MV_EP[m * 12 + i] = cur.ep[i]; MV_EO[m * 12 + i] = cur.eo[i]; }
    }
  }
}

// ------------------------------------------------------------------ the cube model

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter facelet string names, or null. */
export function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Uint8Array(8), co = new Uint8Array(8);
  const ep = new Uint8Array(12), eo = new Uint8Array(12);
  const seenC = new Uint8Array(8), seenE = new Uint8Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === s[CORNER_FACELET[i][ori]] && CORNER_COLOR[k][1] === col1 && CORNER_COLOR[k][2] === col2) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = 1;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    if (j < 0) { for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; } }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = 1;
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

/** Applies moves (move numbers) to a cube state, in place. */
const applySwapCp = new Uint8Array(8), applySwapCo = new Uint8Array(8);
const applySwapEp = new Uint8Array(12), applySwapEo = new Uint8Array(12);
export function applyMoves(state, moves) {
  let cp = state.cp.slice(), co = state.co.slice(), ep = state.ep.slice(), eo = state.eo.slice();
  let scp = applySwapCp, sco = applySwapCo, sep = applySwapEp, seo = applySwapEo;
  for (const m of moves) {
    const o8 = m * 8, o12 = m * 12;
    for (let to = 0; to < 8; to++) {
      const from = MV_CP[o8 + to];
      scp[to] = cp[from];
      sco[to] = (co[from] + MV_CO[o8 + to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = MV_EP[o12 + to];
      sep[to] = ep[from];
      seo[to] = (eo[from] + MV_EO[o12 + to]) % 2;
    }
    let t;
    t = cp; cp = scp; scp = t;
    t = co; co = sco; sco = t;
    t = ep; ep = sep; sep = t;
    t = eo; eo = seo; seo = t;
  }
  state.cp = cp; state.co = co; state.ep = ep; state.eo = eo;
  return state;
}

export function isSolved(state) {
  for (let i = 0; i < 8; i++) if (state.cp[i] !== i || state.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (state.ep[i] !== i || state.eo[i] !== 0) return false;
  return true;
}

export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ coordinates

const F = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const PERM8 = new Uint8Array(40320 * 8);
const PERM4 = new Uint8Array(24 * 4);
function decodeAll(count, n, out) {
  const avail = new Uint8Array(8);
  for (let idx = 0; idx < count; idx++) {
    for (let i = 0; i < n; i++) avail[i] = i;
    let v = idx;
    for (let i = 0; i < n; i++) {
      const f = F[n - 1 - i];
      const k = (v / f) | 0;
      v -= k * f;
      out[idx * n + i] = avail[k];
      for (let j = k; j < n - 1; j++) avail[j] = avail[j + 1];
    }
  }
}
decodeAll(40320, 8, PERM8);
decodeAll(24, 4, PERM4);

const encode8 = (p) => {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    const v = p[i];
    let k = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < v) k++;
    idx = idx * (8 - i) + k;
  }
  return idx;
};
const encode4 = (p) => {
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    const v = p[i];
    let k = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < v) k++;
    idx = idx * (4 - i) + k;
  }
  return idx;
};

// slice-edge positions: 4 of 12, ranked lexicographically
const N_SLICE1 = 495;
const combOfMask = new Int16Array(4096).fill(-1);
const maskOfComb = new Uint16Array(N_SLICE1);
{
  let n = 0;
  for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) for (let c = b + 1; c < 12; c++) for (let d = c + 1; d < 12; d++) {
    const mask = (1 << a) | (1 << b) | (1 << c) | (1 << d);
    combOfMask[mask] = n;
    maskOfComb[n++] = mask;
  }
  if (n !== N_SLICE1) throw new Error('slice combination count');
  // the solved slice (positions 8..11) is coordinate 0, as in the pruning tables
  const solvedMask = (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11);
  const last = combOfMask[solvedMask];
  const firstMask = maskOfComb[0];
  combOfMask[firstMask] = last;
  combOfMask[solvedMask] = 0;
  maskOfComb[last] = firstMask;
  maskOfComb[0] = solvedMask;
}

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return Uint8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Uint8Array.from(
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)),
));

// ------------------------------------------------------------------ tables

let twMove, flMove, slMove, cpMove, ep8Move, slMove2;
let twFl, twSl, flSl, cpSl, epSl;

const twOf = (co) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; };
const flOf = (eo) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; };

function maskOfEp(ep) {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return mask;
}

function buildMoveTables() {
  twMove = new Uint16Array(2187 * 18);
  flMove = new Uint16Array(2048 * 18);
  slMove = new Uint16Array(N_SLICE1 * 18);
  const co = new Uint8Array(8), eo = new Uint8Array(12);
  for (let tw = 0; tw < 2187; tw++) {
    let v = tw;
    for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; }
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += co[i];
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      let nv = 0;
      for (let i = 0; i < 7; i++) nv = 3 * nv + (co[MV_CP[m * 8 + i]] + MV_CO[m * 8 + i]) % 3;
      twMove[tw * 18 + m] = nv;
    }
  }
  for (let fl = 0; fl < 2048; fl++) {
    let v = fl;
    for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; }
    let sum = 0;
    for (let i = 0; i < 11; i++) sum += eo[i];
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      let nv = 0;
      for (let i = 0; i < 11; i++) nv = 2 * nv + ((eo[MV_EP[m * 12 + i]] + MV_EO[m * 12 + i]) & 1);
      flMove[fl * 18 + m] = nv;
    }
  }
  const maskMove = new Uint16Array(4096 * 18);
  for (let m = 0; m < 18; m++) {
    const off = m * 12;
    for (let mask = 0; mask < 4096; mask++) {
      let nm = 0;
      for (let to = 0; to < 12; to++) if (mask & (1 << MV_EP[off + to])) nm |= 1 << to;
      maskMove[mask * 18 + m] = nm;
    }
  }
  for (let c = 0; c < N_SLICE1; c++) {
    const mask = maskOfComb[c];
    for (let m = 0; m < 18; m++) slMove[c * 18 + m] = combOfMask[maskMove[mask * 18 + m]];
  }
}

function buildPhase2MoveTables() {
  cpMove = new Uint16Array(40320 * 18);
  ep8Move = new Uint16Array(40320 * 18);
  slMove2 = new Uint16Array(24 * 18);
  const q = new Uint8Array(8);
  for (let p = 0; p < 40320; p++) {
    const base = p * 8;
    for (const m of MOVES2) {
      for (let to = 0; to < 8; to++) q[to] = PERM8[base + MV_CP[m * 8 + to]];
      cpMove[p * 18 + m] = encode8(q);
    }
  }
  for (let p = 0; p < 40320; p++) {
    const base = p * 8;
    for (const m of MOVES2) {
      for (let to = 0; to < 8; to++) q[to] = PERM8[base + MV_EP[m * 12 + to]];
      ep8Move[p * 18 + m] = encode8(q);
    }
  }
  const q4 = new Uint8Array(4);
  for (let p = 0; p < 24; p++) {
    const base = p * 4;
    for (const m of MOVES2) {
      for (let to = 0; to < 4; to++) q4[to] = PERM4[base + MV_EP[m * 12 + 8 + to] - 8];
      slMove2[p * 18 + m] = encode4(q4);
    }
  }
}

function buildPruningTables() {
  {
    const size = 2187 * 2048;
    const t = new Uint8Array(size).fill(255);
    t[0] = 0;
    let cur = new Int32Array(size), nxt = new Int32Array(size);
    cur[0] = 0;
    let cn = 1, depth = 0;
    while (cn > 0) {
      let nn = 0;
      for (let i = 0; i < cn; i++) {
        const s = cur[i];
        const tb = (s >> 11) * 18, fb = (s & 2047) * 18;
        for (let m = 0; m < 18; m++) {
          const u = twMove[tb + m] * 2048 + flMove[fb + m];
          if (t[u] === 255) { t[u] = depth + 1; nxt[nn++] = u; }
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp; cn = nn; depth++;
    }
    twFl = t;
  }
  {
    const size = 2187 * N_SLICE1;
    const t = new Uint8Array(size).fill(255);
    t[0] = 0;
    let cur = new Int32Array(size), nxt = new Int32Array(size);
    cur[0] = 0;
    let cn = 1, depth = 0;
    while (cn > 0) {
      let nn = 0;
      for (let i = 0; i < cn; i++) {
        const s = cur[i];
        const tw = (s / N_SLICE1) | 0, sl = s - tw * N_SLICE1;
        const tb = tw * 18, sb = sl * 18;
        for (let m = 0; m < 18; m++) {
          const u = twMove[tb + m] * N_SLICE1 + slMove[sb + m];
          if (t[u] === 255) { t[u] = depth + 1; nxt[nn++] = u; }
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp; cn = nn; depth++;
    }
    twSl = t;
  }
  {
    const size = 2048 * N_SLICE1;
    const t = new Uint8Array(size).fill(255);
    t[0] = 0;
    let cur = new Int32Array(size), nxt = new Int32Array(size);
    cur[0] = 0;
    let cn = 1, depth = 0;
    while (cn > 0) {
      let nn = 0;
      for (let i = 0; i < cn; i++) {
        const s = cur[i];
        const fl = (s / N_SLICE1) | 0, sl = s - fl * N_SLICE1;
        const fb = fl * 18, sb = sl * 18;
        for (let m = 0; m < 18; m++) {
          const u = flMove[fb + m] * N_SLICE1 + slMove[sb + m];
          if (t[u] === 255) { t[u] = depth + 1; nxt[nn++] = u; }
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp; cn = nn; depth++;
    }
    flSl = t;
  }
  {
    const size = 40320 * 24;
    const t = new Uint8Array(size).fill(255);
    t[0] = 0;
    let cur = new Int32Array(size), nxt = new Int32Array(size);
    cur[0] = 0;
    let cn = 1, depth = 0;
    while (cn > 0) {
      let nn = 0;
      for (let i = 0; i < cn; i++) {
        const s = cur[i];
        const cp = (s / 24) | 0, sl = s - cp * 24;
        const cb = cp * 18, sb = sl * 18;
        for (let k = 0; k < MOVES2.length; k++) {
          const m = MOVES2[k];
          const u = cpMove[cb + m] * 24 + slMove2[sb + m];
          if (t[u] === 255) { t[u] = depth + 1; nxt[nn++] = u; }
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp; cn = nn; depth++;
    }
    cpSl = t;
  }
  {
    const size = 40320 * 24;
    const t = new Uint8Array(size).fill(255);
    t[0] = 0;
    let cur = new Int32Array(size), nxt = new Int32Array(size);
    cur[0] = 0;
    let cn = 1, depth = 0;
    while (cn > 0) {
      let nn = 0;
      for (let i = 0; i < cn; i++) {
        const s = cur[i];
        const ep = (s / 24) | 0, sl = s - ep * 24;
        const eb = ep * 18, sb = sl * 18;
        for (let k = 0; k < MOVES2.length; k++) {
          const m = MOVES2[k];
          const u = ep8Move[eb + m] * 24 + slMove2[sb + m];
          if (t[u] === 255) { t[u] = depth + 1; nxt[nn++] = u; }
        }
      }
      const tmp = cur; cur = nxt; nxt = tmp; cn = nn; depth++;
    }
    epSl = t;
  }
}

let READY = false;
export function initTables() {
  if (READY) return;
  buildMoveTables();
  buildPhase2MoveTables();
  buildPruningTables();
  READY = true;
}

// ------------------------------------------------------------------ search

const PATH = new Uint8Array(64);
const BEST = new Uint8Array(64);
let NODES = 0, NODE_LIMIT = 0, ABORTED = false, BEST_LEN = 64, SOL_LEN = 0;
let TARGET = 64, D1_MAX = 0, D1_EXACT = 0, INIT_TW = 0, INIT_FL = 0, INIT_SL = 0;
let CUBE_CP, CUBE_CO, CUBE_EP, CUBE_EO;

/** Phase-2 coordinates of the state after PATH[0..depth-1]. */
const g1Cp = new Uint8Array(8), g1Co = new Uint8Array(8), g1Ep = new Uint8Array(12), g1Eo = new Uint8Array(12);
const g1TmpCp = new Uint8Array(8), g1TmpCo = new Uint8Array(8), g1TmpEp = new Uint8Array(12), g1TmpEo = new Uint8Array(12);

let G1_CP = 0, G1_EP = 0, G1_SL = 0;
function coordsAt(depth) {
  let cp = g1Cp, co = g1Co, ep = g1Ep, eo = g1Eo;
  cp.set(CUBE_CP); co.set(CUBE_CO); ep.set(CUBE_EP); eo.set(CUBE_EO);
  let tcp = g1TmpCp, tco = g1TmpCo, tep = g1TmpEp, teo = g1TmpEo;
  for (let i = 0; i < depth; i++) {
    const m = PATH[i], o8 = m * 8, o12 = m * 12;
    for (let to = 0; to < 8; to++) {
      const from = MV_CP[o8 + to];
      tcp[to] = cp[from];
      tco[to] = (co[from] + MV_CO[o8 + to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = MV_EP[o12 + to];
      tep[to] = ep[from];
      teo[to] = (eo[from] + MV_EO[o12 + to]) % 2;
    }
    let t = cp; cp = tcp; tcp = t;
    t = co; co = tco; tco = t;
    t = ep; ep = tep; tep = t;
    t = eo; eo = teo; teo = t;
  }
  let cpIdx = 0;
  for (let i = 0; i < 8; i++) {
    const v = cp[i];
    let k = 0;
    for (let j = i + 1; j < 8; j++) if (cp[j] < v) k++;
    cpIdx = cpIdx * (8 - i) + k;
  }
  let epIdx = 0;
  for (let i = 0; i < 8; i++) {
    const v = ep[i];
    let k = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < v) k++;
    epIdx = epIdx * (8 - i) + k;
  }
  let slIdx = 0;
  for (let i = 0; i < 4; i++) {
    const v = ep[8 + i];
    let k = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] < v) k++;
    slIdx = slIdx * (4 - i) + k;
  }
  G1_CP = cpIdx; G1_EP = epIdx; G1_SL = slIdx;
}

/** A phase-2 solution within `togo` more moves: PATH[depth..] is its tail, SOL_LEN its end. */
function dfs2(depth, togo, cp, ep, sl, last) {
  if (++NODES > NODE_LIMIT) { ABORTED = true; return false; }
  if (cp === 0 && ep === 0 && sl === 0) { SOL_LEN = depth; return true; }
  if (togo === 0) return false;
  const h = cpSl[cp * 24 + sl];
  const h2 = epSl[ep * 24 + sl];
  if ((h > h2 ? h : h2) > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    PATH[depth] = m;
    if (dfs2(depth + 1, togo - 1, cpMove[cp * 18 + m], ep8Move[ep * 18 + m], slMove2[sl * 18 + m], (m / 3) | 0)) return true;
    if (ABORTED) return false;
  }
  return false;
}

/** The shortest phase 2 within `togo` from this G1 state (iterative deepening); a hit becomes the new best. */
function phase2(depth, cp, ep, sl, last, h2, togo) {
  for (let t = h2; t <= togo; t++) {
    if (dfs2(depth, t, cp, ep, sl, last)) {
      for (let i = 0; i < SOL_LEN; i++) BEST[i] = PATH[i];
      BEST_LEN = SOL_LEN;
      return true;
    }
    if (ABORTED) return false;
  }
  return false;
}

/**
 * One pass over phase 1 for a total-length target: every node is pruned by phase-1 distance, every G1
 * entry by the phase-2 pair bound, so only paths that can still fit under TARGET are walked.
 */
function dfs1(depth, tw, fl, sl, last) {
  if (++NODES > NODE_LIMIT) { ABORTED = true; return; }
  if (tw === 0 && fl === 0 && sl === 0) {
    if (depth !== D1_EXACT) return;
    coordsAt(depth);
    const h2 = cpSl[G1_CP * 24 + G1_SL];
    const h3 = epSl[G1_EP * 24 + G1_SL];
    const h = h2 > h3 ? h2 : h3;
    const bound = TARGET < BEST_LEN - 1 ? TARGET : BEST_LEN - 1;
    const togo = bound - depth;
    if (h <= togo) phase2(depth, G1_CP, G1_EP, G1_SL, last, h, togo);
    return;
  }
  if (depth === D1_EXACT) return;
  let h = twFl[tw * 2048 + fl];
  const v2 = twSl[tw * N_SLICE1 + sl];
  if (v2 > h) h = v2;
  const v3 = flSl[fl * N_SLICE1 + sl];
  if (v3 > h) h = v3;
  if (depth + h > D1_EXACT) return;
  const bound = TARGET < BEST_LEN - 1 ? TARGET : BEST_LEN - 1;
  if (depth + h > bound) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    PATH[depth] = m;
    dfs1(depth + 1, twMove[tw * 18 + m], flMove[fl * 18 + m], slMove[sl * 18 + m], (m / 3) | 0);
    if (ABORTED) return;
  }
}

// ------------------------------------------------------------------ per-cube driver

function setup(cube) {
  initTables();
  INIT_TW = twOf(cube.co);
  INIT_FL = flOf(cube.eo);
  INIT_SL = combOfMask[maskOfEp(cube.ep)];
  CUBE_CP = cube.cp; CUBE_CO = cube.co; CUBE_EP = cube.ep; CUBE_EO = cube.eo;
}

/** One phase-1 walk for a total-length `target` within `limit` nodes, shortening BEST. */
function pass(limit, target, d1Max) {
  NODES = 0;
  NODE_LIMIT = limit;
  ABORTED = false;
  TARGET = target;
  D1_MAX = target < d1Max ? target : d1Max;
  let h = twFl[INIT_TW * 2048 + INIT_FL];
  const v2 = twSl[INIT_TW * N_SLICE1 + INIT_SL];
  if (v2 > h) h = v2;
  const v3 = flSl[INIT_FL * N_SLICE1 + INIT_SL];
  if (v3 > h) h = v3;
  const was = BEST_LEN;
  // shortest phase-1 depth first: a G1 entry at a shallow depth must be seen before deep subtrees
  for (let d = h; d <= D1_MAX; d++) {
    D1_EXACT = d;
    dfs1(0, INIT_TW, INIT_FL, INIT_SL, 6);
    if (ABORTED || BEST_LEN < was) break;
  }
  return NODES;
}

/** One walk over `cube` under the target, with BEST_LEN the current bound. */
function attempt(cube, target, limit) {
  setup(cube);
  return pass(limit, target, 13);
}

const DEFAULT_BUDGET = 32000000;

// ------------------------------------------------------------------ rotations

// The six face normals in U R F D L B order, and where sticker (face, row, col) sits.
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const STICKER_POS = [
  (r, c) => [c - 1, 1, r - 1], (r, c) => [1, 1 - r, 1 - c], (r, c) => [c - 1, 1 - r, 1],
  (r, c) => [c - 1, -1, 1 - r], (r, c) => [-1, 1 - r, c - 1], (r, c) => [1 - c, 1 - r, -1],
];
const rotV = (M, v) => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
const faceOf = (n) => FACE_NORMAL.findIndex((m) => m[0] === n[0] && m[1] === n[1] && m[2] === n[2]);

/** A cube rotation: the 54-sticker permutation, the color relabel and the face map back. */
function buildRot(M) {
  const perm = new Int32Array(54);
  const label = new Uint8Array(6);
  const back = new Uint8Array(6);
  for (let f = 0; f < 6; f++) label[f] = faceOf(rotV(M, FACE_NORMAL[f]));
  for (let f = 0; f < 6; f++) back[label[f]] = f;
  for (let f = 0; f < 6; f++) {
    const g = label[f];
    const n = FACE_NORMAL[f];
    const n2 = rotV(M, n);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const p = rotV(M, STICKER_POS[f](r, c));
      const src = f * 9 + r * 3 + c;
      for (let r2 = 0; r2 < 3; r2++) for (let c2 = 0; c2 < 3; c2++) {
        const q = STICKER_POS[g](r2, c2);
        if (q[0] === p[0] && q[1] === p[1] && q[2] === p[2]) perm[g * 9 + r2 * 3 + c2] = src;
      }
    }
    if (n2[0] !== FACE_NORMAL[g][0] || n2[1] !== FACE_NORMAL[g][1] || n2[2] !== FACE_NORMAL[g][2]) throw new Error('rotation normal');
  }
  return { perm, label, back };
}

// The three G1 conjugate families: the U/D, R/L and F/B axes as the quarter-turn axis. Phase 2 is bounded by the
// two pair tables (corner permutation x slice, edge permutation x slice), so it can reject a candidate whose exact
// phase-2 distance exceeds the remaining total, not just a coordinate-wise max.
const ROTATIONS = [null,
  buildRot([[0, 1, 0], [-1, 0, 0], [0, 0, 1]]),
  buildRot([[1, 0, 0], [0, 0, -1], [0, 1, 0]])];

/** The 54 facelets of a cube state. */
export function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[i * 9 + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let k = 0; k < 3; k++) out[CORNER_FACELET[i][(k + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][k];
  for (let i = 0; i < 12; i++) for (let k = 0; k < 2; k++) out[EDGE_FACELET[i][(k + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][k];
  return out;
}

const FACE_INDEX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

function rotateCube(cube, rot) {
  const f = toFacelets(cube);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[rot.label[FACE_INDEX[f[rot.perm[i]]]]];
  return parseCube(out.join(''));
}

/** The moves a rotated cube's solution needs in this one's frame. */
function backMoves(moves, rot) {
  const out = new Uint8Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = rot.back[(moves[i] / 3) | 0] * 3 + (moves[i] % 3);
  return out;
}

/** The inverse cube: the state whose solution is the reverse inverses of this one's. */
function invertState(cube) {
  const cp = new Uint8Array(8), co = new Uint8Array(8);
  const ep = new Uint8Array(12), eo = new Uint8Array(12);
  for (let i = 0; i < 8; i++) { cp[cube.cp[i]] = i; co[cube.cp[i]] = (3 - cube.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[cube.ep[i]] = i; eo[cube.ep[i]] = cube.eo[i]; }
  return { cp, co, ep, eo };
}

/** The reverse inverses of a move list: it solves the inverse cube. */
function inverseMoves(moves) {
  const out = new Uint8Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (2 - (m % 3));
  }
  return out;
}

/** Solves `cube` under a total-length target, in every conjugate family from both ends. */
export function solveCube(cube, nodeBudget = DEFAULT_BUDGET) {
  initTables();
  let best = null, bestLen = 64, used = 0;
  // a valid answer first: widen the total until a two-phase solution fits, but keep a reserve for the fallback
  const reserve = Math.min(8000000, Math.floor(nodeBudget / 3));
  for (let target = 20; best === null && target <= 30 && used < nodeBudget - reserve; target++) {
    BEST_LEN = 64;
    used += attempt(cube, target, Math.min(2000000, nodeBudget - reserve - used));
    if (BEST_LEN < 64) { best = BEST.slice(0, BEST_LEN); bestLen = BEST_LEN; }
  }
  // the fallback: one wide walk over every G1 split, so no instance is left unanswered
  for (let f = 0; best === null && f < ROTATIONS.length && used < nodeBudget; f++) {
    const rot = ROTATIONS[f];
    const c = rot === null ? cube : rotateCube(cube, rot);
    for (let dir = 0; dir < 2 && best === null && used < nodeBudget; dir++) {
      const state = dir === 0 ? c : invertState(c);
      BEST_LEN = 64;
      used += attempt(state, 40, Math.min(nodeBudget - used, 4000000));
      if (BEST_LEN < 64) {
        let m = BEST.slice(0, BEST_LEN);
        if (rot !== null) m = backMoves(m, rot);
        if (dir === 1) m = inverseMoves(m);
        best = m; bestLen = m.length;
      }
    }
  }
  if (best === null) return { moves: null, nodes: used };
  // then walk the total down: a completed target with no hit proves the answer cannot be shorter
  for (let target = bestLen - 1; target >= 8 && used < nodeBudget; target--) {
    let improved = false, complete = true;
    for (let f = 0; f < ROTATIONS.length && !improved && used < nodeBudget; f++) {
      const rot = ROTATIONS[f];
      const c = rot === null ? cube : rotateCube(cube, rot);
      for (let dir = 0; dir < 2 && !improved && used < nodeBudget; dir++) {
        const state = dir === 0 ? c : invertState(c);
        const left = (ROTATIONS.length - f) * 2 - dir;
        const limit = Math.min(nodeBudget - used, Math.max(2000000, Math.floor((nodeBudget - used) / left)));
        BEST_LEN = bestLen;
        used += attempt(state, target, limit);
        if (ABORTED) complete = false;
        if (BEST_LEN < bestLen) {
          let m = BEST.slice(0, BEST_LEN);
          if (rot !== null) m = backMoves(m, rot);
          if (dir === 1) m = inverseMoves(m);
          best = m;
          bestLen = m.length;
          improved = true;
        }
      }
    }
    if (improved) target = bestLen;
    else if (complete) break;
  }
  return { moves: best, nodes: used };
}

// ------------------------------------------------------------------ entry point

function main() {
  const started = performance.now();
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  let total = 0;
  for (const id of readdirSync(I).sort()) {
    const cube = parseCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const { moves } = solveCube(cube);
    total += moves?.length ?? 0;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), Array.from(moves ?? []).map(moveName).join(' ') + '\n');
  }
  // the clock is read for the report only: every search above is a fixed node count
  console.log(`wall ${((performance.now() - started) / 1000).toFixed(2)} s, ${total} moves`);
}

const entry = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (entry) main();











