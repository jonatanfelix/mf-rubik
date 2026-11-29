// Self-check: the cube model, the rotation families and the solver, on random scrambles of a known length,
// then two solves of one cube must agree move for move (the run has to be reproducible).
import { applyMoves, initTables, isSolved, moveName, parseCube, solveCube, toFacelets } from './main.ts';

const ident = () => ({
  cp: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), co: new Uint8Array(8),
  ep: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), eo: new Uint8Array(12),
});
const copy = (s) => ({ cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() });

let seed = 20261129;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

function scramble(len) {
  const moves = [];
  let last = -1;
  while (moves.length < len) {
    const m = rnd(18), face = (m / 3) | 0;
    if (face === last || face === last - 3 || face === last + 3) continue;
    moves.push(m);
    last = face;
  }
  return moves;
}

const assert = (ok, what) => { if (!ok) throw new Error(what); };

initTables();
// the facelet string round-trips through the cubie model
for (let i = 0; i < 20; i++) {
  const cube = applyMoves(ident(), scramble(20));
  const back = parseCube(toFacelets(cube).join(''));
  assert(back !== null, 'facelets do not parse');
  assert(Array.from(back.cp).join() === Array.from(cube.cp).join(), 'corner permutation round-trip');
  assert(Array.from(back.co).join() === Array.from(cube.co).join(), 'corner orientation round-trip');
  assert(Array.from(back.ep).join() === Array.from(cube.ep).join(), 'edge permutation round-trip');
  assert(Array.from(back.eo).join() === Array.from(cube.eo).join(), 'edge orientation round-trip');
}

// every fetch of a random 16-18 move scramble is solved, and the total stays two-phase short
for (const len of [16, 17, 18]) {
  for (let i = 0; i < 3; i++) {
    const cube = applyMoves(ident(), scramble(len));
    const { moves } = solveCube(copy(cube), 8000000);
    assert(moves !== null, 'no solution');
    assert(isSolved(applyMoves(copy(cube), Array.from(moves))), `solution of ${len}-move scramble leaves it unsolved`);
    assert(moves.length <= 22, `${len}-move scramble solved in ${moves.length}`);
  }
}

// two runs of one cube are the same run
const cube = applyMoves(ident(), scramble(17));
const a = Array.from(solveCube(copy(cube), 8000000).moves).map(moveName).join(' ');
const b = Array.from(solveCube(copy(cube), 8000000).moves).map(moveName).join(' ');
assert(a === b, 'two runs differ: ' + a + ' / ' + b);
console.log('selftest ok:', a);
