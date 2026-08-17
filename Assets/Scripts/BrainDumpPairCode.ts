/**
 * BrainDumpPairCode — the user's web pairing code (pure module).
 *
 * A readable 4-character code (XXXX) from an unambiguous alphabet (no
 * I/L/O/0/1) that keys the user's rows in the shared Supabase `notes` table.
 * The Tiny Thoughts website (Assets/Website/) asks for this code; the lens
 * shows it in the 🌐 web panel. Generated once on first launch, persisted in
 * schema v3, and it SURVIVES resetAll — a reset wipes ideas, not identity
 * (documented decision).
 *
 * Dependency-free → node-testable.
 */

/** 31 chars — excludes I, L, O, 0, 1 (easily confused when read aloud). */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const CODE_FORMAT = /^[A-HJ-NP-Z2-9]{4}$/;

/** Generate an XXXX code. `rand` injectable for deterministic tests. */
export function generatePairCode(rand: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < 4; i++) {
    const idx = Math.min(
      Math.floor(rand() * PAIR_CODE_ALPHABET.length),
      PAIR_CODE_ALPHABET.length - 1
    );
    out += PAIR_CODE_ALPHABET.charAt(idx);
  }
  return out;
}

/** True iff `code` is a well-formed pair code (uppercase XXXX). */
export function isValidPairCode(code: string): boolean {
  return typeof code === "string" && CODE_FORMAT.test(code);
}
