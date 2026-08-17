/**
 * BrainDumpSyncPlan — pure cloud⇄local reconcile planner (dependency-free).
 *
 * Given the lens's local state (active creatures + achieved list, each
 * carrying a `cloudId` that is "" until the row exists in Supabase) and the
 * cloud rows for this pair code, planSync() computes the exact set of
 * actions that makes both sides converge. The CLOUD IS AUTHORITATIVE for
 * anything that already has a cloudId; locals without a cloudId are new and
 * get pushed up.
 *
 * The planner only PLANS — it performs no I/O and mutates nothing, so it
 * unit-tests under plain `node --test` (same rule as BrainDumpPersistence).
 *
 * Matching rules:
 *  - Active locals ↔ cloud rows: by cloudId only ("" never matches).
 *  - Achieved locals ↔ cloud achieved rows: by cloudId when the local has
 *    one, else by trimmed title + normalized category (covers achievements
 *    recorded before sync existed).
 *
 * Loop safety: a cloud row that matches a local ACHIEVED entry is never
 *  respawned (the idea was completed locally — possibly offline); a cloud
 *  achieved=true row matched to a local ACTIVE record goes to
 *  toCompleteLocal only (the completion itself appends to achieved), never
 *  also to toAddAchievedLocal.
 */

/** An active (creature-backed) local idea, as exposed by the Bestiary. */
export interface SyncActiveIdea {
  /** Opaque Bestiary handle — pass back to assignCloudId(). */
  handle: number;
  /** Supabase row uuid; "" = not yet in the cloud. */
  cloudId: string;
  title: string;
  summary: string;
  category: string;
  x: number;
  y: number;
  z: number;
}

/** A completed local idea (trophy shelf entry). */
export interface SyncAchievedIdea {
  cloudId: string;
  title: string;
  summary: string;
  category: string;
}

/** One row of the Supabase `notes` table (the columns sync cares about). */
export interface CloudRow {
  id: string;
  title: string;
  summary: string;
  category: string;
  achieved: boolean;
  x: number | null;
  y: number | null;
  z: number | null;
}

export interface SyncPlan {
  /** Local active ideas with no cloudId → INSERT, then assign the new id. */
  toInsert: SyncActiveIdea[];
  /** Cloud rows (achieved=false) unknown locally → hatch a creature. */
  toSpawnFromCloud: CloudRow[];
  /** Local records whose cloud row vanished (web delete) → remove locally. */
  toRemoveLocal: SyncActiveIdea[];
  /** Local records whose cloud row says achieved=true → complete locally. */
  toCompleteLocal: SyncActiveIdea[];
  /** Cloud achieved rows missing from the local trophy shelf → merge in. */
  toAddAchievedLocal: CloudRow[];
}

function normTitle(t: string): string {
  return typeof t === "string" ? t.trim() : "";
}

function normCategory(c: string): string {
  return typeof c === "string" ? c.trim().toLowerCase() : "";
}

/**
 * Compute the reconcile plan. Deterministic: output arrays preserve input
 * order (locals in local order, cloud rows in cloud order).
 */
export function planSync(
  localActive: SyncActiveIdea[],
  localAchieved: SyncAchievedIdea[],
  cloudRows: CloudRow[]
): SyncPlan {
  const plan: SyncPlan = {
    toInsert: [],
    toSpawnFromCloud: [],
    toRemoveLocal: [],
    toCompleteLocal: [],
    toAddAchievedLocal: [],
  };

  // Index the cloud rows by id.
  const cloudById: Record<string, CloudRow> = {};
  for (const row of cloudRows) {
    if (typeof row.id === "string" && row.id.length > 0) {
      cloudById[row.id] = row;
    }
  }

  // Index local ids for the cloud-side passes.
  const activeByCloudId: Record<string, SyncActiveIdea> = {};
  for (const l of localActive) {
    if (l.cloudId.length > 0) {
      activeByCloudId[l.cloudId] = l;
    }
  }
  const achievedCloudIds: Record<string, boolean> = {};
  const achievedTitleCat: Record<string, boolean> = {};
  for (const a of localAchieved) {
    if (a.cloudId.length > 0) {
      achievedCloudIds[a.cloudId] = true;
    }
    achievedTitleCat[normTitle(a.title) + "|" + normCategory(a.category)] =
      true;
  }

  // ---- local-active pass: push new, follow the cloud on the rest.
  for (const l of localActive) {
    if (l.cloudId.length === 0) {
      plan.toInsert.push(l); // never seen by the cloud → push up
      continue;
    }
    const row = cloudById[l.cloudId];
    if (row === undefined) {
      plan.toRemoveLocal.push(l); // deleted on the web → vanish locally
    } else if (row.achieved === true) {
      plan.toCompleteLocal.push(l); // completed on the web → complete locally
    }
    // else: both sides agree the idea is alive — nothing to do. Positions
    // are NOT reconciled here: the lens pushes drags immediately, and the
    // web board's 2D coords live in separate web_x/web_y columns.
  }

  // ---- cloud pass: hatch web-added ideas, merge web-side achievements.
  for (const row of cloudRows) {
    if (typeof row.id !== "string" || row.id.length === 0) {
      continue; // defensive: a row without an id can't be tracked
    }
    const matchedActive = activeByCloudId[row.id] !== undefined;
    if (row.achieved !== true) {
      // Alive in the cloud: spawn unless some local record already owns it
      // (active match) or the idea was completed locally (achieved match —
      // possibly offline; the local completion will win via its own PATCH
      // or simply stay local until the user resets).
      const matchedAchieved =
        achievedCloudIds[row.id] === true ||
        achievedTitleCat[
          normTitle(row.title) + "|" + normCategory(row.category)
        ] === true;
      if (!matchedActive && !matchedAchieved) {
        plan.toSpawnFromCloud.push(row);
      }
    } else {
      // Achieved in the cloud: if it matches a local ACTIVE record the
      // toCompleteLocal entry (added above) will append it to the shelf —
      // adding it here too would duplicate it.
      if (matchedActive) {
        continue;
      }
      const matched =
        achievedCloudIds[row.id] === true ||
        achievedTitleCat[
          normTitle(row.title) + "|" + normCategory(row.category)
        ] === true;
      if (!matched) {
        plan.toAddAchievedLocal.push(row);
      }
    }
  }

  return plan;
}
