/**
 * BrainDumpPersistence — versioned save-state codec (pure module).
 *
 * Encodes/decodes the bestiary's persisted state (notes with their spawn
 * positions + the "achieved" bucket list) to/from the JSON string stored
 * under STORAGE_KEY in global.persistentStorageSystem.store
 * (GeneralDataStore.putString/getString — Support/StudioLib.d.ts:17645/17545).
 *
 * Schema v3 (web pairing + onboarding): {version: 3, notes: [...],
 * achieved: [{title, summary, category}], pairCode: "XXX-XXX",
 * hintsSeen: ["welcome", ...]}. decode tolerates v2 (no pairCode/hintsSeen
 * → "" / []), v1 (no `achieved` → []), and still ignores the legacy
 * pre-3.0 `categories` array.
 *
 * Cloud sync (additive, still v3): notes and achieved entries carry an
 * OPTIONAL `cloudId` — the Supabase row uuid ("" = not yet in the cloud).
 * encode writes the key only when non-empty; decode defaults it to "".
 * Purely additive optional field → no version bump (decode was already
 * tolerant of missing fields by contract).
 *
 * Deliberately dependency-free (no Lens APIs, no cross-module imports) so it
 * unit-tests under plain `node --test` — same rule as BrainDumpSpawnPlanner.
 *
 * decode contract: NEVER throws. Garbage / non-JSON / non-object input → null.
 * A parseable object is salvaged best-effort — invalid entries are skipped,
 * missing fields defaulted, unknown fields and unknown versions tolerated.
 */

export const SCHEMA_VERSION = 3;

/** GeneralDataStore key holding the encoded state blob. */
export const STORAGE_KEY = "brainDump.bestiary";

export interface PersistedNote {
  title: string;
  summary: string;
  category: string;
  /** World-space spawn position (cm) — the creature's EXACT saved spot. */
  x: number;
  y: number;
  z: number;
  /** Supabase row uuid ("" / absent = not yet in the cloud). */
  cloudId?: string;
}

/** A completed ("achieved") idea — no creature, no position, just the note. */
export interface PersistedAchievement {
  title: string;
  summary: string;
  category: string;
  /** Supabase row uuid ("" / absent = not yet in the cloud). */
  cloudId?: string;
}

export interface PersistedState {
  version: number;
  notes: PersistedNote[];
  achieved: PersistedAchievement[];
  /** Web pairing code (schema v3) — "" until generated; survives resets. */
  pairCode: string;
  /** Onboarding hint ids already shown (schema v3). */
  hintsSeen: string[];
}

/** Round to 2 decimals — keeps the blob compact (store has a size cap). */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isFiniteNumber(v: unknown): boolean {
  return typeof v === "number" && isFinite(v);
}

/**
 * Serialize state to the stored JSON string. Fields are mapped explicitly so
 * extra properties on the input objects never leak into storage.
 */
export function encodeState(state: PersistedState): string {
  const notes: PersistedNote[] = [];
  for (const n of state.notes) {
    const note: PersistedNote = {
      title: n.title,
      summary: n.summary,
      category: n.category,
      x: round2(n.x),
      y: round2(n.y),
      z: round2(n.z),
    };
    if (typeof n.cloudId === "string" && n.cloudId.length > 0) {
      note.cloudId = n.cloudId;
    }
    notes.push(note);
  }
  const achieved: PersistedAchievement[] = [];
  for (const a of state.achieved) {
    const entry: PersistedAchievement = {
      title: a.title,
      summary: a.summary,
      category: a.category,
    };
    if (typeof a.cloudId === "string" && a.cloudId.length > 0) {
      entry.cloudId = a.cloudId;
    }
    achieved.push(entry);
  }
  // Tolerate pre-v3 callers that omit the new fields (same philosophy as
  // decode: never throw over migration gaps).
  const hintsSrc: unknown = (state as { hintsSeen?: unknown }).hintsSeen;
  const hintsSeen: string[] = [];
  for (const h of Array.isArray(hintsSrc) ? (hintsSrc as string[]) : []) {
    if (typeof h === "string" && h.length > 0) {
      hintsSeen.push(h);
    }
  }
  return JSON.stringify({
    version: SCHEMA_VERSION,
    notes: notes,
    achieved: achieved,
    pairCode: typeof state.pairCode === "string" ? state.pairCode : "",
    hintsSeen: hintsSeen,
  });
}

/**
 * Parse a stored blob. Returns null for garbage (empty string, corrupt JSON,
 * non-object roots); otherwise a sanitized best-effort state — entries that
 * fail validation are skipped, never thrown on. v1 blobs (no `achieved`)
 * decode with achieved=[]; old blobs with a `categories` array decode fine —
 * the array is ignored. The LS TS compiler doesn't narrow well, so field
 * checks use a plain `any` cursor.
 */
export function decodeState(raw: string): PersistedState | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  let parsed: any = null;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const notes: PersistedNote[] = [];
  const rawNotes: any = parsed.notes;
  if (Array.isArray(rawNotes)) {
    for (const n of rawNotes) {
      if (n === null || typeof n !== "object") {
        continue;
      }
      const title = typeof n.title === "string" ? n.title.trim() : "";
      if (title.length === 0) {
        continue; // the title IS the idea — untitled entries are garbage
      }
      if (!isFiniteNumber(n.x) || !isFiniteNumber(n.y) || !isFiniteNumber(n.z)) {
        continue; // no valid position → nothing to restore in place
      }
      notes.push({
        title: title,
        summary: typeof n.summary === "string" ? n.summary : "",
        category: typeof n.category === "string" ? n.category : "",
        x: n.x,
        y: n.y,
        z: n.z,
        cloudId: typeof n.cloudId === "string" ? n.cloudId.trim() : "",
      });
    }
  }

  const achieved: PersistedAchievement[] = [];
  const rawAchieved: any = parsed.achieved;
  if (Array.isArray(rawAchieved)) {
    for (const a of rawAchieved) {
      if (a === null || typeof a !== "object") {
        continue;
      }
      const title = typeof a.title === "string" ? a.title.trim() : "";
      if (title.length === 0) {
        continue; // same rule as notes — untitled achievements are garbage
      }
      achieved.push({
        title: title,
        summary: typeof a.summary === "string" ? a.summary : "",
        category: typeof a.category === "string" ? a.category : "",
        cloudId: typeof a.cloudId === "string" ? a.cloudId.trim() : "",
      });
    }
  }

  const pairCode =
    typeof parsed.pairCode === "string" ? parsed.pairCode.trim() : "";

  const hintsSeen: string[] = [];
  const rawHints: any = parsed.hintsSeen;
  if (Array.isArray(rawHints)) {
    for (const h of rawHints) {
      if (typeof h === "string" && h.length > 0 && hintsSeen.indexOf(h) === -1) {
        hintsSeen.push(h);
      }
    }
  }

  return {
    version: SCHEMA_VERSION,
    notes: notes,
    achieved: achieved,
    pairCode: pairCode,
    hintsSeen: hintsSeen,
  };
}
