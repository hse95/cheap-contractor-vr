// Cheap Contractor VR - shared constants, palette and level data.
// Units: metres, kilograms, seconds, newtons.

export const VERSION = '1.5.0';

// One grid cell is 3.5 m, so a truss one cell tall clears the truck (about 3 m) and its top
// chords can be braced overhead like a real through truss.
export const GRID = 3.5;        // joint snapping grid (m)
export const K = GRID / 2;      // size of the build area relative to a 2 m grid (drawing sizes scale with it)
export const MAX_LEN = 2.25 * GRID;   // longest member allowed (m): two cells, or a 1 x 2 diagonal
export const DECK_W = 4.6;      // distance between the two trusses (m)
export const WATER_Y = -14;     // river surface
export const BED_Y = -15.2;     // river bed
export const G = 9.81;
export const BUCKLE_L = 1.5 * GRID;  // members longer than this lose compression capacity (Euler-style 1/L^2)

// Member types. Stiffness is deliberately soft so sag and wobble are visible.
export const MAT = {
  road:  { name: 'Road',  cost: 180, mass: 240 / GRID, EA: 5.0e7, strength: 158e3 },
  steel: { name: 'Steel', cost: 90,  mass: 70 / GRID,  EA: 0.9e7, strength: 158e3 },
};

// Build-area bounds in grid units, relative to the left anchor (0,0).
export const GRID_MARGIN_X = 2;
export const GRID_MIN_J = -3;
export const GRID_MAX_J = 3;

export const LEVELS = [
  {
    name: 'Creek Crossing',
    blurb: 'A small gap and a light truck. What could go wrong?',
    gap: 8 * GRID,
    budget: 15000,
    stars: [13000, 11500],          // cost for two stars and for three stars
    anchors: [[0, 0], [8, 0], [0, -2], [8, -2]],
    truck: { name: 'Pickup', mass: 4000, wb: 3.2, accel: 3.4, color: 0xe07a5f, cargo: 'crates' },
  },
  {
    name: 'Canyon Road',
    blurb: 'Wider gap, heavier truck. Triangles are your friends.',
    gap: 12 * GRID,
    budget: 27000,
    stars: [23000, 19000],
    needsLow: true,                 // cannot be done without the lower anchors
    anchors: [[0, 0], [12, 0], [0, -2], [12, -2]],
    truck: { name: 'Box truck', mass: 6000, wb: 3.8, accel: 3.0, color: 0xf2cc8f, cargo: 'box' },
  },
  {
    name: 'The Big River',
    blurb: 'A long span with one rock in the middle. Fan your members out from it.',
    gap: 16 * GRID,
    budget: 44000,
    stars: [40000, 34500],
    needsLow: true,
    anchors: [[0, 0], [16, 0], [0, -2], [16, -2], [8, -3]],
    pier: [8, -3],
    truck: { name: 'Dump truck', mass: 11000, wb: 4.2, accel: 2.7, color: 0x81b29a, cargo: 'gravel' },
  },
];

// Colour palette (flat, warm, low-poly friendly).
export const PAL = {
  skyTop: 0x5fa8e0,
  skyMid: 0xbfe1f0,
  horizon: 0xfbe6c8,
  fog: 0xf1e2cc,
  sun: 0xfff3d6,
  waterDeep: 0x2a9d8f,
  waterLight: 0x8ed9c8,
  rockA: 0xcda57f,
  rockB: 0xb98a66,
  rockC: 0x98705a,
  grassA: 0x9ccc7c,
  grassB: 0x86bd6f,
  treeA: 0x4f9d69,
  treeB: 0x3f8a5e,
  trunk: 0x7a5a44,
  road: 0x4a4e5e,
  roadLine: 0xf4f1de,
  concrete: 0xd9d4c7,
  navy: 0x3d405b,
  navyDark: 0x2b2d42,
  cream: 0xf4f1de,
  terracotta: 0xe07a5f,
  sand: 0xf2cc8f,
  sage: 0x81b29a,
  red: 0xe5484d,
  wood: 0xc49a6c,
  woodDark: 0x9c7650,
  steel: 0xf4f1de,
  deck: 0x3d405b,
  white: 0xffffff,
};

export const CSS = {
  navy: '#3d405b', navyDark: '#2b2d42', cream: '#f4f1de', terracotta: '#e07a5f',
  sand: '#f2cc8f', sage: '#81b29a', red: '#e5484d', muted: '#a9abbd',
};

export const FAIL_LINES = [
  'It looked fine on paper.',
  'The river accepts your donation.',
  'Technically, the truck did cross something.',
  'Safety factor: approximately zero.',
  'Gravity wins again.',
  'The invoice has been sent to you.',
  'Good news: the fish have a new reef.',
  'Triangles were optional. So was success.',
  'A deck is not a rope.',
  'Value engineering, taken too far.',
  'Please do not tell the client.',
];

export const WIN_LINES = [
  'Delivered. Nobody look underneath.',
  'It held. Do not ask for how long.',
  'Under budget and above water.',
  'The client is happy. The bridge is nervous.',
  'Cheap, and somehow still standing.',
];

// Rating for a crossing: 1 star for getting across, more for a cheap bridge that stays whole.
export function starsFor(level, cost, broken) {
  if (broken > 0) return 1;
  return cost <= level.stars[1] ? 3 : cost <= level.stars[0] ? 2 : 1;
}

// Member capacity in tension and compression (N).
export function capacity(type, L) {
  const s = MAT[type].strength;
  const k = L > BUCKLE_L ? (BUCKLE_L / L) * (BUCKLE_L / L) : 1;
  return { t: s, c: s * k };
}

export function memberCost(type, L) {
  return Math.round(MAT[type].cost * L);
}
