/**
 * BrainDumpCloudSync — lens⇄Supabase sync for Tiny Thoughts.
 *
 * Second ScriptComponent on the `BrainDumpBestiary` scene object (@input
 * bestiary wired to the BrainDumpBestiary COMPONENT via VirtualScene).
 * Talks to the shared `notes` table (tt.raccoonies.studio's backend) over
 * InternetModule.fetch (Support/StudioLib.d.ts:5986 — fetch(url, options);
 * `new Request(...)` is protected in this TS config, so options-object only).
 *
 * Design: CLOUD-AUTHORITATIVE RECONCILE + IMMEDIATE PUSHES.
 *  - ~2 s after start (restore + pairCode settled) → full reconcile, then a
 *    12 s poll loop. Polls skip while a capture is busy, a restore stagger
 *    is still hatching, or a reconcile is already in flight.
 *  - Reconcile = GET all rows for the pair code → BrainDumpSyncPlan.planSync
 *    → apply: INSERT locals without a cloudId, hatch web-added rows (cloud
 *    x/y/z when complete, else the spawn planner — chosen spot PATCHed
 *    back), remove web-deleted, complete web-completed, merge web-achieved.
 *  - Immediate pushes ride the Bestiary's sync events: committed → INSERT,
 *    drag end → PATCH x/y/z, complete → PATCH achieved, delete → DELETE,
 *    resetAll → DELETE all rows for the pair code.
 *
 * Loop prevention: cloud-applied changes go through the Bestiary's
 * applyCloud* methods, which never fire the push events. Insert race: a
 * handle currently being INSERTed is skipped by the next reconcile
 * (pendingInsertHandles); if the creature was deleted before the INSERT
 * returned, assignCloudId returns false and the fresh row is DELETEd.
 *
 * FAILURE-TOLERANT: every request is wrapped — any network/HTTP error just
 * prints and skips. The lens NEVER breaks offline; local persistence stays
 * the source of truth until the cloud is reachable again.
 *
 * Gotchas: Response.ok is documented as status==200 only — Supabase returns
 * 201 (INSERT w/ representation) and 204 (PATCH/DELETE), so success is
 * status 200..299. onAwake stays sync; async work hangs off events.
 */

import { BrainDumpBestiary } from "./BrainDumpBestiary";
import {
  CloudRow,
  SyncActiveIdea,
  planSync,
} from "./BrainDumpSyncPlan";

const TAG = "[CloudSync]";

// --- Supabase project (publishable key — safe to embed; RLS scopes rows). ---
const SUPABASE_URL = "https://dxalzofjebeibgbvjbrp.supabase.co";
const SUPABASE_KEY = "sb_publishable_5oizlRJhey2eon_fr0-kDQ_azI24vgC";
const NOTES_ENDPOINT = SUPABASE_URL + "/rest/v1/notes";
const ROW_SELECT = "id,title,summary,category,achieved,x,y,z";

/** First reconcile delay: restore stagger + pair code settle first. */
const FIRST_SYNC_DELAY_S = 2.0;
/** Poll cadence while the lens runs. */
const POLL_INTERVAL_S = 12.0;

/** DEBUG ONLY — force a pair code override for headless verification.
 *  Ship value: "". Non-empty (e.g. "TST1") reroutes ALL sync traffic to
 *  that code so the user's real rows are never touched. */
const DEBUG_PAIR_CODE_OVERRIDE = "";

@component
export class BrainDumpCloudSync extends BaseScriptComponent {
  @input bestiary!: BrainDumpBestiary;

  private internetModule: InternetModule = require("LensStudio:InternetModule");

  private pollEvent: DelayedCallbackEvent | null = null;
  private reconcileInFlight = false;
  /** Handles whose INSERT is mid-flight — the reconcile skips them. */
  private pendingInsertHandles: number[] = [];

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => {
      this.wireImmediatePushes();
      this.pollEvent = this.createEvent(
        "DelayedCallbackEvent"
      ) as DelayedCallbackEvent;
      this.pollEvent.bind(() => this.onPollTick());
      this.pollEvent.reset(FIRST_SYNC_DELAY_S);
      print(TAG + " armed — first reconcile in " + FIRST_SYNC_DELAY_S + "s");
    });
  }

  private pairCode(): string {
    if (DEBUG_PAIR_CODE_OVERRIDE.length > 0) {
      return DEBUG_PAIR_CODE_OVERRIDE;
    }
    return this.bestiary.getPairCode();
  }

  // ------------------------------------------------------------ poll loop

  private onPollTick(): void {
    const busy =
      this.reconcileInFlight ||
      this.bestiary.isCaptureBusy() ||
      this.bestiary.isRestoreInFlight() ||
      this.pendingInsertHandles.length > 0 ||
      this.pairCode().length === 0;
    if (busy) {
      // Skip this beat; try again next interval.
      if (this.pollEvent !== null) {
        this.pollEvent.reset(POLL_INTERVAL_S);
      }
      return;
    }
    this.reconcile().then(
      () => this.armNextPoll(),
      (e) => {
        print(TAG + " reconcile failed (skipped): " + e);
        this.reconcileInFlight = false;
        this.armNextPoll();
      }
    );
  }

  private armNextPoll(): void {
    if (this.pollEvent !== null) {
      this.pollEvent.reset(POLL_INTERVAL_S);
    }
  }

  // ------------------------------------------------------------ reconcile

  private async reconcile(): Promise<void> {
    this.reconcileInFlight = true;
    const code = this.pairCode();
    const rows = await this.fetchRows(code);
    if (rows === null) {
      this.reconcileInFlight = false;
      return; // offline / HTTP error — try again next poll
    }
    const snapshot = this.bestiary.getSyncSnapshot();
    const plan = planSync(snapshot.active, snapshot.achieved, rows);
    const total =
      plan.toInsert.length +
      plan.toSpawnFromCloud.length +
      plan.toRemoveLocal.length +
      plan.toCompleteLocal.length +
      plan.toAddAchievedLocal.length;
    if (total > 0) {
      print(
        TAG +
          " reconcile (" +
          code +
          "): insert " +
          plan.toInsert.length +
          ", spawn " +
          plan.toSpawnFromCloud.length +
          ", remove " +
          plan.toRemoveLocal.length +
          ", complete " +
          plan.toCompleteLocal.length +
          ", merge-achieved " +
          plan.toAddAchievedLocal.length
      );
    }

    // 1. Push up locals the cloud has never seen.
    for (const idea of plan.toInsert) {
      await this.insertIdea(idea, code);
    }
    // 2. Hatch web-added ideas (position from the cloud when complete).
    for (const row of plan.toSpawnFromCloud) {
      const hasPos = row.x !== null && row.y !== null && row.z !== null;
      const chosen = this.bestiary.spawnFromCloud(
        row.title,
        row.summary,
        row.category,
        hasPos ? { x: row.x as number, y: row.y as number, z: row.z as number } : null,
        row.id
      );
      if (!hasPos) {
        // The planner picked the spot — tell the board where it landed.
        await this.patchRow(row.id, { x: chosen.x, y: chosen.y, z: chosen.z });
      }
    }
    // 3. Web deletes → creatures vanish (no push-back by construction).
    for (const idea of plan.toRemoveLocal) {
      this.bestiary.applyCloudRemoval(idea.cloudId);
    }
    // 4. Web completions → creatures graduate to the trophy shelf.
    for (const idea of plan.toCompleteLocal) {
      this.bestiary.applyCloudComplete(idea.cloudId);
    }
    // 5. Web-side achievements this device never saw.
    for (const row of plan.toAddAchievedLocal) {
      this.bestiary.addAchievedFromCloud(
        row.title,
        row.summary,
        row.category,
        row.id
      );
    }
    this.reconcileInFlight = false;
  }

  // ------------------------------------------------------ immediate pushes

  private wireImmediatePushes(): void {
    this.bestiary.onIdeaAdded.add((idea: SyncActiveIdea) => {
      this.insertIdea(idea, this.pairCode()).then(
        () => {},
        (e) => print(TAG + " insert push failed (will retry on poll): " + e)
      );
    });
    this.bestiary.onIdeaMoved.add((idea: SyncActiveIdea) => {
      if (idea.cloudId.length === 0) {
        return; // insert still in flight — its INSERT carries the position
      }
      this.patchRow(idea.cloudId, { x: idea.x, y: idea.y, z: idea.z }).then(
        () => {},
        (e) => print(TAG + " move push failed (skipped): " + e)
      );
    });
    this.bestiary.onIdeaCompleted.add((cloudId: string) => {
      if (cloudId.length === 0) {
        return; // never reached the cloud — nothing to mark
      }
      this.patchRow(cloudId, { achieved: true }).then(
        () => {},
        (e) => print(TAG + " complete push failed (skipped): " + e)
      );
    });
    this.bestiary.onIdeaDeleted.add((cloudId: string) => {
      if (cloudId.length === 0) {
        return; // insert-in-flight race handled via assignCloudId=false
      }
      this.deleteRow(cloudId).then(
        () => {},
        (e) => print(TAG + " delete push failed (skipped): " + e)
      );
    });
    this.bestiary.onResetAll.add(() => {
      this.deleteAllForPairCode(this.pairCode()).then(
        () => {},
        (e) => print(TAG + " reset push failed (skipped): " + e)
      );
    });
  }

  /** INSERT one idea, then attach the returned row id to its record. */
  private async insertIdea(idea: SyncActiveIdea, code: string): Promise<void> {
    if (this.pendingInsertHandles.indexOf(idea.handle) !== -1) {
      return; // already mid-flight (reconcile + event race)
    }
    this.pendingInsertHandles.push(idea.handle);
    try {
      const response = await this.internetModule.fetch(NOTES_ENDPOINT, {
        method: "POST",
        headers: this.headers({ Prefer: "return=representation" }),
        body: JSON.stringify({
          pair_code: code,
          title: idea.title,
          summary: idea.summary,
          category: idea.category,
          achieved: false,
          x: idea.x,
          y: idea.y,
          z: idea.z,
        }),
      });
      if (response.status < 200 || response.status >= 300) {
        print(
          TAG +
            ' INSERT failed (HTTP ' +
            response.status +
            ') for "' +
            idea.title +
            '" — will retry on a later poll'
        );
        return;
      }
      const rows = (await response.json()) as { id?: string }[];
      const id =
        Array.isArray(rows) && rows.length > 0 && typeof rows[0].id === "string"
          ? rows[0].id
          : "";
      if (id.length === 0) {
        print(TAG + " INSERT returned no id — will retry on a later poll");
        return;
      }
      const attached = this.bestiary.assignCloudId(idea.handle, id);
      if (!attached) {
        // The creature was deleted while the INSERT was in flight — the
        // fresh cloud row is an orphan; remove it.
        print(TAG + " record vanished mid-insert — deleting orphan row " + id);
        await this.deleteRow(id);
        return;
      }
      print(TAG + ' INSERT ok — "' + idea.title + '" → ' + id);
    } catch (e) {
      print(TAG + " INSERT error (offline?): " + e);
    } finally {
      const i = this.pendingInsertHandles.indexOf(idea.handle);
      if (i !== -1) {
        this.pendingInsertHandles.splice(i, 1);
      }
    }
  }

  // --------------------------------------------------------- REST helpers

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + SUPABASE_KEY,
      "Content-Type": "application/json",
    };
    for (const k in extra) {
      h[k] = extra[k];
    }
    return h;
  }

  /** GET all rows for a pair code. null = request failed (offline etc.). */
  private async fetchRows(code: string): Promise<CloudRow[] | null> {
    try {
      const url =
        NOTES_ENDPOINT +
        "?pair_code=eq." +
        encodeURIComponent(code) +
        "&select=" +
        ROW_SELECT;
      const response = await this.internetModule.fetch(url, {
        method: "GET",
        headers: this.headers(),
      });
      if (response.status !== 200) {
        print(TAG + " GET failed: HTTP " + response.status);
        return null;
      }
      const raw = (await response.json()) as unknown;
      if (!Array.isArray(raw)) {
        print(TAG + " GET returned a non-array — skipped");
        return null;
      }
      const rows: CloudRow[] = [];
      for (const r of raw as Record<string, unknown>[]) {
        if (r === null || typeof r !== "object" || typeof r.id !== "string") {
          continue;
        }
        rows.push({
          id: r.id,
          title: typeof r.title === "string" ? r.title : "",
          summary: typeof r.summary === "string" ? r.summary : "",
          category: typeof r.category === "string" ? r.category : "",
          achieved: r.achieved === true,
          x: typeof r.x === "number" ? r.x : null,
          y: typeof r.y === "number" ? r.y : null,
          z: typeof r.z === "number" ? r.z : null,
        });
      }
      return rows;
    } catch (e) {
      print(TAG + " GET error (offline?): " + e);
      return null;
    }
  }

  /** PATCH one row by id. Failure-tolerant. */
  private async patchRow(
    id: string,
    fields: Record<string, unknown>
  ): Promise<void> {
    try {
      const response = await this.internetModule.fetch(
        NOTES_ENDPOINT + "?id=eq." + encodeURIComponent(id),
        {
          method: "PATCH",
          headers: this.headers(),
          body: JSON.stringify(fields),
        }
      );
      if (response.status < 200 || response.status >= 300) {
        print(TAG + " PATCH " + id + " failed: HTTP " + response.status);
      }
    } catch (e) {
      print(TAG + " PATCH error (offline?): " + e);
    }
  }

  /** DELETE one row by id. Failure-tolerant. */
  private async deleteRow(id: string): Promise<void> {
    try {
      const response = await this.internetModule.fetch(
        NOTES_ENDPOINT + "?id=eq." + encodeURIComponent(id),
        { method: "DELETE", headers: this.headers() }
      );
      if (response.status < 200 || response.status >= 300) {
        print(TAG + " DELETE " + id + " failed: HTTP " + response.status);
      }
    } catch (e) {
      print(TAG + " DELETE error (offline?): " + e);
    }
  }

  /** DELETE every row for a pair code (resetAll). Failure-tolerant. */
  private async deleteAllForPairCode(code: string): Promise<void> {
    if (code.length === 0) {
      return;
    }
    try {
      const response = await this.internetModule.fetch(
        NOTES_ENDPOINT + "?pair_code=eq." + encodeURIComponent(code),
        { method: "DELETE", headers: this.headers() }
      );
      if (response.status < 200 || response.status >= 300) {
        print(TAG + " reset DELETE failed: HTTP " + response.status);
      } else {
        print(TAG + " reset — all cloud rows for " + code + " deleted");
      }
    } catch (e) {
      print(TAG + " reset DELETE error (offline?): " + e);
    }
  }
}
