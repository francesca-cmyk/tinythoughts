/**
 * BrainDumpAchievedGroups — pure grouping helper for the Achieved panel.
 *
 * Turns the flat, append-only (oldest → newest) `achieved` list into ordered
 * per-category groups for the browse-mode Achieved panel: iterate the fixed
 * roster in order, bucket every entry under its resolved roster category
 * (off-roster / legacy names land wherever `resolve` sends them — the
 * fallback category, per BrainDumpCategories), skip categories with zero
 * achieved entries, and cap each group at `cap` titles (newest first) with
 * an overflow count for the per-category "+N more" caption.
 *
 * Deliberately dependency-free (no Lens APIs, no cross-module VALUE imports)
 * so it unit-tests under plain `node --test` — same rule as
 * BrainDumpPersistence / BrainDumpSpawnPlanner. The roster order and the
 * resolver are INJECTED (the Lens call site passes `Categories.names()` and
 * `Categories.resolve`; the node tests import the real BrainDumpCategories
 * and pass the same, so grouping is tested against the real roster).
 */

/** Structural subset of PersistedAchievement (kept local — no imports). */
export interface AchievedEntry {
  title: string;
  category: string;
}

export interface AchievedGroup {
  /** Roster category name (normalized). */
  category: string;
  /** Shown titles — newest first, capped at `cap`. */
  titles: string[];
  /** How many additional entries the cap hid ("+N more"); 0 = none. */
  overflow: number;
  /** Total achieved entries in this category (titles.length + overflow). */
  total: number;
}

/** Max titles shown per category before the "+N more" caption. */
export const GROUP_TITLE_CAP = 4;

/**
 * Group achieved entries by category, in roster order.
 *
 * @param achieved append-only achieved list, oldest → newest
 * @param roster   ordered roster category names (Categories.names())
 * @param resolve  category resolver (Categories.resolve) — maps ANY string
 *                 onto a roster name (off-roster → fallback)
 * @param cap      max titles per group (default GROUP_TITLE_CAP)
 */
export function groupAchieved(
  achieved: readonly AchievedEntry[],
  roster: readonly string[],
  resolve: (name: string) => string,
  cap: number = GROUP_TITLE_CAP
): AchievedGroup[] {
  // Bucket newest-first: walk the append-only list from the end.
  const buckets: Record<string, string[]> = {};
  for (let i = achieved.length - 1; i >= 0; i--) {
    const key = resolve(achieved[i].category);
    const bucket = buckets[key] ?? [];
    bucket.push(achieved[i].title);
    buckets[key] = bucket;
  }

  const groups: AchievedGroup[] = [];
  for (const name of roster) {
    const titles = buckets[name];
    if (titles === undefined || titles.length === 0) {
      continue; // zero achieved → the category is skipped entirely
    }
    const overflow = Math.max(0, titles.length - cap);
    groups.push({
      category: name,
      titles: titles.slice(0, cap),
      overflow: overflow,
      total: titles.length,
    });
  }
  return groups;
}
