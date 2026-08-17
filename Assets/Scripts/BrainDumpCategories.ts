/**
 * BrainDumpCategories — the bestiary's FIXED category roster (pure module).
 *
 * Stage 3.0 redesign: categories are fixed — no user creation, no runtime
 * growth, no persistence of the roster. Every category is a species: a name
 * plus the hand-authored alebrije that represents it. The icon is a
 * transparent-background render of that very creature
 * (Assets/Icons/animal_<animal>.png — see Stage 3.0 icon pipeline).
 *
 * The registry is dependency-free (no Lens/SIK imports) so it unit-tests
 * under Node, and a module-level singleton so the controller and every UI
 * module share one instance.
 *
 * Unknown categories (legacy persisted notes, off-roster AI output) are
 * remapped to FALLBACK_CATEGORY via resolve() — an idea is never lost.
 */

export interface CategoryInfo {
  name: string;
  animal: string;
  /** Assets/Icons/<icon>.png basename — a render of the assigned creature. */
  icon: string;
}

/** Where off-roster / legacy categories land. Never lose an idea. */
export const FALLBACK_CATEGORY = "random ideas";

const FIXED_CATEGORIES: CategoryInfo[] = [
  { name: "random ideas", animal: "bunny", icon: "animal_bunny" },
  { name: "creative projects", animal: "leopard", icon: "animal_leopard" },
  { name: "plans", animal: "hummingbird", icon: "animal_hummingbird" },
  { name: "to do", animal: "dog", icon: "animal_dog" },
  { name: "dreams", animal: "axolotl", icon: "animal_axolotl" },
];

export function normalizeCategoryName(name: string): string {
  return name.trim().toLowerCase();
}

class CategoryRegistry {
  /** Immutable snapshot of the fixed roster (callers may not mutate it). */
  list(): CategoryInfo[] {
    return FIXED_CATEGORIES.slice();
  }

  names(): string[] {
    return FIXED_CATEGORIES.map((c) => c.name);
  }

  has(name: string): boolean {
    return this.get(name) !== null;
  }

  get(name: string): CategoryInfo | null {
    const normalized = normalizeCategoryName(name);
    for (const c of FIXED_CATEGORIES) {
      if (c.name === normalized) {
        return c;
      }
    }
    return null;
  }

  /**
   * Map ANY category string onto the fixed roster: a known name comes back
   * normalized; anything else (legacy custom categories, off-roster AI
   * output, garbage) becomes FALLBACK_CATEGORY.
   */
  resolve(name: string): string {
    const normalized = normalizeCategoryName(name);
    return this.has(normalized) ? normalized : FALLBACK_CATEGORY;
  }
}

/** Shared singleton — the controller and UI modules all import this. */
export const Categories = new CategoryRegistry();
