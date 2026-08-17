/**
 * BrainDumpCreatures — creature registry (pure module, no Lens/SIK imports).
 *
 * Maps an animal name (from a category's `animal` field in BrainDumpCategories)
 * to the hand-authored creature that represents it: which mesh asset key to
 * instantiate and how it dwells in space (floor-dwellers walk, air-dwellers
 * drift at eye level).
 *
 * Stage 3.0 fixed roster (dwell updated in the bucketlist pass):
 *   leopard → AlebrijeJaguar (floor) · bunny → AlebrijeRabbit (floor)
 *   hummingbird → AlebrijeHummingbird (air) · dog → AlebrijeDog (floor)
 *   axolotl → AlebrijeAxolotl (floor — it shuffles along the ground).
 * (AlebrijeBee / AlebrijeRaven remain on disk but are no longer wired.)
 *
 * Unknown animals fall back to DEFAULT_CREATURE (leopard) — with the fixed
 * roster this only happens for garbage input, but the guarantee stays.
 *
 * Asset keys deliberately stay strings here (not requireAsset calls) so this
 * module unit-tests under Node; BrainDumpBestiary owns the literal
 * requireAsset() paths (Lens requires string literals at the call site).
 */

export type DwellType = "floor" | "air";

/** The five wired hand-authored creature meshes. */
export type CreatureKey = "rabbit" | "jaguar" | "dog" | "hummingbird" | "axolotl";

export interface CreatureSpec {
  key: CreatureKey;
  dwell: DwellType;
}

const HAND_AUTHORED: Record<string, CreatureSpec> = {
  leopard: { key: "jaguar", dwell: "floor" },
  bunny: { key: "rabbit", dwell: "floor" },
  dog: { key: "dog", dwell: "floor" },
  hummingbird: { key: "hummingbird", dwell: "air" },
  // The axolotl shuffles on the floor (its origin-centered mesh gets a
  // seat-lift in BrainDumpBestiary so it doesn't sink half-in).
  axolotl: { key: "axolotl", dwell: "floor" },
  // Direct mesh-name aliases (a user typing "jaguar"/"rabbit" gets the mesh).
  jaguar: { key: "jaguar", dwell: "floor" },
  rabbit: { key: "rabbit", dwell: "floor" },
};

/** The designated fallback for unknown animals: the leopard (AlebrijeJaguar). */
export const DEFAULT_CREATURE: CreatureSpec = HAND_AUTHORED["leopard"];

/** All wired keys (for asset-manifest checks / tests). */
export const CREATURE_KEYS: CreatureKey[] = [
  "rabbit",
  "jaguar",
  "dog",
  "hummingbird",
  "axolotl",
];

/**
 * True when the animal has a hand-authored mesh. Case/whitespace-insensitive.
 */
export function hasHandAuthoredMesh(animal: string): boolean {
  const key = (animal || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(HAND_AUTHORED, key);
}

/**
 * Resolve an animal name to its creature spec. Case/whitespace-insensitive.
 * Guarded with hasOwnProperty so inherited Object members ("toString", …)
 * never resolve as creatures.
 */
export function resolveCreature(animal: string): CreatureSpec {
  const key = (animal || "").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(HAND_AUTHORED, key)) {
    return HAND_AUTHORED[key];
  }
  return DEFAULT_CREATURE;
}
