// Reference designs used by the hidden test hook (?test=1) and the demo mode.
// A design is { members: [[i1, j1, i2, j2, type], ...] } in grid units.

import { GRID } from './config.js';

const S = (a, b, c, d) => [a, b, c, d, 'steel'];

// Warren truss with verticals, one grid cell deep, above the deck.
function warren(n) {
  const M = [];
  for (let i = 0; i < n; i++) M.push([i, 0, i + 1, 0, 'road']);
  for (let i = 1; i < n; i++) M.push(S(i, 0, i, 1));
  for (let i = 1; i < n - 1; i++) M.push(S(i, 1, i + 1, 1));
  for (let i = 0; i < n; i++) M.push(i % 2 === 0 ? S(i, 0, i + 1, 1) : S(i, 1, i + 1, 0));
  return M;
}

// Knee braces from the lower anchors on both banks.
function knee(n) {
  return [
    S(0, -2, 1, -1), S(1, -1, 2, 0), S(1, -1, 1, 0), S(0, 0, 1, -1),
    S(n, -2, n - 1, -1), S(n - 1, -1, n - 2, 0), S(n - 1, -1, n - 1, 0), S(n, 0, n - 1, -1),
  ];
}

// Triangulated fan rising from a mid-river pier at column c, d cells below the deck.
function pierFan(c, d) {
  const M = [];
  for (let k = 0; k < d; k++) {
    const j = -d + k;
    for (let i = c - k; i <= c + k; i++) {
      M.push(S(i, j, i, j + 1));
      if (i <= c) M.push(S(i, j, i - 1, j + 1));
      if (i >= c) M.push(S(i, j, i + 1, j + 1));
      if (i < c + k) M.push(S(i, j, i + 1, j));
    }
  }
  return M;
}

export function strongDesign(level) {
  const n = Math.round(level.gap / GRID);
  let M = warren(n);
  if (n > 8) M = M.concat(knee(n));
  if (level.pier) M = M.concat(pierFan(level.pier[0], -level.pier[1]));
  return { members: M };
}

// Looks plausible, stands under its own weight, and fails once the truck is well onto the span.
export function weakDesign(level) {
  const n = Math.round(level.gap / GRID);
  if (level.pier) return { members: warren(n).concat(knee(n)) };       // forgot to use the pier
  if (n > 8) return { members: warren(n) };                            // forgot the lower anchors
  const deck = [];
  for (let i = 0; i < n; i++) deck.push([i, 0, i + 1, 0, 'road']);
  return { members: deck.concat(knee(n)) };                            // nothing holds up the middle
}
