/**
 * BrainDumpSpawnPlanner — spawn-position picking (pure module, no Lens APIs).
 *
 * Picks a sensible free position near the user for a newly hatched creature:
 * inside the desk-scale spawn volume, outside the UI exclusion zone (capture
 * button + feedback panel), at floor height for floor-dwellers or eye level
 * for air-dwellers, and at least MIN_SPACING_CM from every occupied spot.
 *
 * Deterministic under test: the caller injects the random source.
 * Units: Lens Studio world centimeters. Camera sits at the origin; -Z is
 * forward. The category list lives around x=-21 (outside X_MIN) and the
 * capture button/panel around x=0 at z=-110 (the exclusion box).
 */

/**
 * Structurally identical to BrainDumpCreatures.DwellType. Kept local (no
 * cross-module import) so this file loads under plain `node --test` without
 * TS extension resolution; TypeScript's structural typing keeps the two
 * interchangeable at every call site.
 */
export type DwellType = "floor" | "air";

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
}

// Spawn volume (desk scale, in front of the user).
export const X_MIN = -15;
export const X_MAX = 45;
export const Z_MIN = -160; // far
export const Z_MAX = -80; // near

// UI exclusion box: capture button at (0,-12,-110) + feedback panel above it
// (spans roughly x ±13 at z -110). Padded to ±16 x, ∓15 z.
export const UI_X_MIN = -16;
export const UI_X_MAX = 16;
export const UI_Z_MIN = -125;
export const UI_Z_MAX = -95;

/**
 * Evening Room preview floor. The room's floor plane sits ≈60 cm below the
 * preview camera origin — verified visually in Stage 2 (creatures stand on,
 * not in, the rug). On-device this would come from world query (later stage).
 */
export const FLOOR_Y = -60;

// Air-dwellers drift at eye level.
export const AIR_Y_MIN = -5;
export const AIR_Y_MAX = 10;

/** Minimum XZ spacing between creatures (they are roughly 12-20 cm). */
export const MIN_SPACING_CM = 15;

const MAX_TRIES = 60;

export function isInUIZone(x: number, z: number): boolean {
  return x >= UI_X_MIN && x <= UI_X_MAX && z >= UI_Z_MIN && z <= UI_Z_MAX;
}

function xzDistance(ax: number, az: number, b: SpawnPoint): number {
  const dx = ax - b.x;
  const dz = az - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}

function minDistanceToOccupied(
  x: number,
  z: number,
  occupied: SpawnPoint[]
): number {
  let min = Number.POSITIVE_INFINITY;
  for (const p of occupied) {
    const d = xzDistance(x, z, p);
    if (d < min) {
      min = d;
    }
  }
  return min;
}

function pickY(dwell: DwellType, rand: () => number): number {
  return dwell === "floor" ? FLOOR_Y : AIR_Y_MIN + (AIR_Y_MAX - AIR_Y_MIN) * rand();
}

/**
 * Pick a free spawn position. Rejection-samples the spawn volume; if the space
 * is too crowded to honor MIN_SPACING_CM after MAX_TRIES, degrades gracefully
 * to the sampled non-UI candidate farthest from its nearest neighbor (never
 * returns a UI-zone or out-of-bounds point).
 */
export function pickSpawnPosition(
  dwell: DwellType,
  occupied: SpawnPoint[],
  rand: () => number
): SpawnPoint {
  let bestX = (X_MIN + X_MAX) / 2 + 15; // deterministic non-UI fallback (x=30)
  let bestZ = (Z_MIN + Z_MAX) / 2; // z=-120
  let bestClearance = minDistanceToOccupied(bestX, bestZ, occupied);

  for (let i = 0; i < MAX_TRIES; i++) {
    const x = X_MIN + (X_MAX - X_MIN) * rand();
    const z = Z_MIN + (Z_MAX - Z_MIN) * rand();
    if (isInUIZone(x, z)) {
      continue;
    }
    const clearance = minDistanceToOccupied(x, z, occupied);
    if (clearance >= MIN_SPACING_CM) {
      return { x: x, y: pickY(dwell, rand), z: z };
    }
    if (clearance > bestClearance) {
      bestClearance = clearance;
      bestX = x;
      bestZ = z;
    }
  }
  // Crowded: best-effort spot (still in bounds, still outside the UI zone).
  return { x: bestX, y: pickY(dwell, rand), z: bestZ };
}
