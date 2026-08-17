/**
 * BrainDumpParser — pure JSON extraction / validation for Brain Dump AI responses.
 *
 * DEPENDENCY-FREE ON PURPOSE: no Lens API imports, no package imports.
 * This module is unit-tested under Node (see Tests/BrainDumpParser.test.ts).
 * Keep it that way — anything that touches the Lens runtime belongs in
 * BrainDumpCaptureController.ts.
 */

export interface BrainDumpResult {
  title: string;
  summary: string;
  category: string;
}

/**
 * Plain interface instead of a discriminated union: the Lens Studio TS
 * compiler does not narrow `{ok:true}|{ok:false}` unions, so callers check
 * `ok` and read the optional field. `value` is set iff ok; `error` iff !ok.
 */
export interface ParseOutcome {
  ok: boolean;
  value?: BrainDumpResult;
  error?: string;
}

const MAX_TITLE_WORDS = 5;

/**
 * System prompt demanding ONLY strict JSON. The FIXED category roster is
 * passed in on every call; the model must pick from it — never invent one.
 * (The word "JSON" must appear in the prompt for OpenAI json_object mode.)
 */
export function buildSystemPrompt(categories: string[]): string {
  return (
    "You turn a spoken voice note into ONLY a strict JSON object. " +
    "Respond with nothing but the JSON object itself — no markdown fences, no prose, no explanations.\n" +
    'Shape: {"title": "...", "summary": "...", "category": "..."}\n' +
    "Rules:\n" +
    "- title: 1 to 5 words capturing the note.\n" +
    "- summary: exactly one sentence.\n" +
    "- category: EXACTLY one of the known categories, copied verbatim — " +
    "pick the closest fit; never invent a new category.\n" +
    "Known categories: " +
    categories.join(", ")
  );
}

/**
 * Corrective follow-up used for the single retry after a malformed response.
 */
export function buildCorrectivePrompt(error: string): string {
  return (
    "Your previous reply was not valid (" +
    error +
    "). Reply again with ONLY the strict JSON object " +
    '{"title": "...", "summary": "...", "category": "..."} — ' +
    "no markdown, no extra text. title must be 1-5 words, summary one sentence, " +
    "category copied verbatim from the known categories list."
  );
}

/**
 * Extract every top-level balanced {...} candidate from raw model output.
 * String-aware (braces inside JSON strings and escaped quotes are ignored),
 * so it tolerates markdown fences and leading/trailing prose for free —
 * they are simply text outside the balanced object.
 */
export function extractJsonCandidates(raw: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"' && depth > 0) {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          candidates.push(raw.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

function countWords(s: string): number {
  const trimmed = s.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

/** Validate a parsed object against the Brain Dump contract. */
function validateShape(data: unknown): ParseOutcome {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, error: "parsed value is not a JSON object" };
  }
  const obj = data as Record<string, unknown>;

  const title = obj["title"];
  if (typeof title !== "string" || title.trim().length === 0) {
    return { ok: false, error: "missing or non-string 'title'" };
  }
  const words = countWords(title);
  if (words < 1 || words > MAX_TITLE_WORDS) {
    return {
      ok: false,
      error:
        "'title' must be 1-" + MAX_TITLE_WORDS + " words, got " + words,
    };
  }

  const summary = obj["summary"];
  if (typeof summary !== "string" || summary.trim().length === 0) {
    return { ok: false, error: "missing or non-string 'summary'" };
  }

  const category = obj["category"];
  if (typeof category !== "string" || category.trim().length === 0) {
    return { ok: false, error: "missing or non-string 'category'" };
  }

  return {
    ok: true,
    value: {
      title: title.trim(),
      summary: summary.trim(),
      category: category.trim().toLowerCase(),
    },
  };
}

/**
 * Parse raw model output into a BrainDumpResult.
 * Tolerates markdown fences and surrounding prose; tries every balanced
 * {...} candidate in order and returns the first that parses AND validates.
 * Never throws.
 */
export function parseBrainDump(raw: string): ParseOutcome {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "empty model output" };
  }

  const candidates = extractJsonCandidates(raw);
  if (candidates.length === 0) {
    return { ok: false, error: "no JSON object found in model output" };
  }

  let firstError: string | null = null;
  for (const candidate of candidates) {
    let data: unknown;
    try {
      data = JSON.parse(candidate);
    } catch (e) {
      if (firstError === null) {
        firstError = "JSON.parse failed: " + String(e);
      }
      continue;
    }
    const outcome = validateShape(data);
    if (outcome.ok) {
      return outcome;
    }
    if (firstError === null) {
      firstError = outcome.error ?? "invalid JSON object";
    }
  }
  return { ok: false, error: firstError ?? "no valid JSON object candidate" };
}
