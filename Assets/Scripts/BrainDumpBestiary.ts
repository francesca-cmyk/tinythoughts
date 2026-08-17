/**
 * BrainDumpBestiary — creature spawn manager + creature interactions.
 *
 * Subscribes to BrainDumpCaptureController.onNoteCommitted (the FINAL note,
 * fired when the user confirms the category via OK / capture button). On each
 * committed note it hatches the category's alebrije creature at a free spot
 * near the user: floor-dwellers on the floor, air-dwellers at eye level,
 * never inside the UI zones, ≥15 cm apart. Every note is its own creature.
 *
 * Stage 3.0 fixed roster: all creatures are hand-authored prefabs — the
 * runtime Snap3D generation path is gone. Roster: leopard→jaguar (floor),
 * bunny→rabbit (floor), hummingbird→hummingbird (air), dog→dog (floor),
 * axolotl→axolotl (floor — its origin-centered mesh gets a generic
 * seat-lift so the mesh bottom rests ON the floor instead of sinking in).
 *
 * Bucketlist (schema v2): the idea panel's COMPLETE button calls
 * completeIdea(record) — the creature and its note are removed exactly like
 * delete, but the note is appended to a persisted `achieved` list
 * (getAchieved() / onAchievedChanged feed the browse-mode Achieved panel).
 *
 * resetAll() (hand-anchored reset button, via confirmation): destroys every
 * creature (ephemeral included), clears notes/achieved/occupied/filter and
 * wipes the persisted storage key. Capture keeps working afterwards.
 *
 * Composition per creature (all built here; BrainDumpCreature animates + owns
 * hover/pinch feedback):
 *   Creature_<key> (root, identity rotation, world pos from the spawn planner)
 *   ├─ HatchWrapper (scale 0→1 hatch pop + idle motion; rotations live here)
 *   │  └─ <prefab instance at authored 100× — prefab-scale-trap wrapper>
 *   ├─ Hitbox (unit scale, identity rotation — ColliderComponent BoxShape
 *   │  sized from the mesh AABB + idle-motion padding, + SIK Interactable;
 *   │  Hard Rule 6: colliders never live on scaled/rotated nodes)
 *   └─ TitleLabel (raw Text, white, depthTest, yaw-billboarded)
 *
 * Pinching a creature (near poke or far ray — Interactable targetingMode
 * default 3 = Both) opens the shared BrainDumpIdeaPanel (title, summary,
 * category · animal, Close / Delete). Delete removes the creature AND its
 * note record.
 *
 * Category filter (Stage 3.0 categories mode; Stage 4 voice reuses this):
 * setCategoryFilter("plans") hides every creature whose note isn't filed
 * under "plans" (root.enabled toggle); setCategoryFilter(null) shows all.
 * The filter also applies to creatures that hatch while it is active
 * (restore stagger).
 *
 * Persistence (Stage 5, Stage 3.0 schema): every non-ephemeral mutation
 * (note committed, idea deleted, creature dragged) re-serializes the notes
 * (title/summary/category + exact world position) via BrainDumpPersistence
 * into global.persistentStorageSystem.store under STORAGE_KEY. Categories are
 * NOT persisted (fixed roster). On launch the store is decoded, off-roster
 * note categories are remapped to the fallback (never lose an idea), and each
 * saved note re-hatches at its EXACT saved position — one every
 * RESTORE_STAGGER_S via a DelayedCallbackEvent chain. Debug spawns are
 * ephemeral and never touch storage; debugClearStorageOnStart wipes the key.
 *
 * Cloud sync (Stage 4.5): BrainDumpCloudSync (second ScriptComponent on this
 * same scene object) reconciles records/achieved with Supabase. The seam:
 * lens-side mutations fire onIdeaAdded/Moved/Completed/Deleted/onResetAll
 * (push up); cloud-side changes arrive through applyCloudRemoval /
 * applyCloudComplete / spawnFromCloud / addAchievedFromCloud, which mutate
 * WITHOUT firing those events (loop prevention). Records carry a cloudId
 * ("" = not yet inserted; assignCloudId attaches it post-INSERT and returns
 * false if the record died mid-flight). Ephemeral records are invisible to
 * sync.
 *
 * Mesh AABBs (from /build-mesh, verified):
 *   rabbit       7.8×14.0×11.0 grounded · jaguar 8.5×16.4×20.0 grounded
 *   dog         11.5×15.7×18.0 grounded
 *   hummingbird  9.9×11.0×13.0 origin-centered (air)
 *   axolotl     15.0×11.9×15.0 origin-centered (air)
 */

import { Interactable } from "SpectaclesInteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractableManipulation } from "SpectaclesInteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation";
import WorldCameraFinderProvider from "SpectaclesInteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import Event, { PublicApi } from "SpectaclesInteractionKit.lspkg/Utils/Event";
import { BrainDumpCaptureController } from "./BrainDumpCaptureController";
import { BrainDumpResult } from "./BrainDumpParser";
import { Categories } from "./BrainDumpCategories";
import { CreatureKey, CreatureSpec, resolveCreature } from "./BrainDumpCreatures";
import {
  PersistedAchievement,
  PersistedNote,
  SCHEMA_VERSION,
  STORAGE_KEY,
  decodeState,
  encodeState,
} from "./BrainDumpPersistence";
import { generatePairCode, isValidPairCode } from "./BrainDumpPairCode";
import { SyncAchievedIdea, SyncActiveIdea } from "./BrainDumpSyncPlan";
import { SpawnPoint, pickSpawnPosition } from "./BrainDumpSpawnPlanner";
import { BrainDumpCreature, CreatureSetup } from "./BrainDumpCreature";
import { BrainDumpIdeaPanel, setIdeaPanelFontScale } from "./BrainDumpIdeaPanel";
import { Sfx } from "./BrainDumpSfx";
import { HandInputData } from "SpectaclesInteractionKit.lspkg/Providers/HandInputData/HandInputData";
import { InteractionManager } from "SpectaclesInteractionKit.lspkg/Core/InteractionManager/InteractionManager";
import { InteractorInputType } from "SpectaclesInteractionKit.lspkg/Core/Interactor/Interactor";

/** Display font for creature title labels (user's brand font). */
const TITLE_FONT = requireAsset("../Fonts/Butflow.ttf") as Font;

const TAG = "[Bestiary]";

// requireAsset takes string literals only — one line per creature key.
const rabbitPrefab = requireAsset("../GeneratedMeshes/AlebrijeRabbit.glb") as ObjectPrefab;
const jaguarPrefab = requireAsset("../GeneratedMeshes/AlebrijeJaguar.glb") as ObjectPrefab;
const dogPrefab = requireAsset("../GeneratedMeshes/AlebrijeDog.glb") as ObjectPrefab;
const hummingbirdPrefab = requireAsset(
  "../GeneratedMeshes/AlebrijeHummingbird.glb"
) as ObjectPrefab;
const axolotlPrefab = requireAsset("../GeneratedMeshes/AlebrijeAxolotl.glb") as ObjectPrefab;

// SIK's outline material (cloned per creature for the yellow hover rim).
const OUTLINE_MATERIAL = requireAsset(
  "../SpectaclesInteractionKit.lspkg/Assets/Materials/TargetOutlineMaterial.mat"
) as Material;

interface CreatureAssetInfo {
  prefab: ObjectPrefab;
  /** Displayed AABB (cm) at authored 100× scale. */
  aabb: vec3;
  /** true = origin at the feet (min-Y 0); false = origin-centered. */
  grounded: boolean;
}

const CREATURE_ASSETS: Record<CreatureKey, CreatureAssetInfo> = {
  rabbit: { prefab: rabbitPrefab, aabb: new vec3(7.8, 14.0, 11.0), grounded: true },
  jaguar: { prefab: jaguarPrefab, aabb: new vec3(8.5, 16.4, 20.0), grounded: true },
  dog: { prefab: dogPrefab, aabb: new vec3(11.5, 15.7, 18.0), grounded: true },
  hummingbird: {
    prefab: hummingbirdPrefab,
    aabb: new vec3(9.9, 11.0, 13.0),
    grounded: false,
  },
  axolotl: {
    prefab: axolotlPrefab,
    aabb: new vec3(15.0, 11.9, 15.0),
    grounded: false,
  },
};

// Label size lives on the @input labelFontSize (Inspector-editable).
const LABEL_WEIGHT = 500;
const LABEL_COLOR = new vec4(1, 1, 1, 1);
const LABEL_WRAP_HALF_WIDTH_CM = 17;
/** Label gap above the mesh top (cm). */
const LABEL_GAP_CM = 3.5;

// Hitbox padding around the mesh AABB so the collider covers idle motion
// (floor prowl radius 4 cm, air wander ±2.2 cm, hop/bob ≤1.5 cm).
const HITBOX_PAD_XZ_FLOOR = 9;
const HITBOX_PAD_XZ_AIR = 5.5;
const HITBOX_PAD_Y = 3;

/** Restore hatch stagger (Stage 5): one creature every ~0.3 s, not a burst. */
const RESTORE_STAGGER_S = 0.3;

interface CreatureRecord {
  root: SceneObject;
  note: BrainDumpResult;
  pos: SpawnPoint;
  animal: string;
  /** true = debug/test spawn — NEVER persisted (Stage 5). */
  ephemeral: boolean;
  /** Supabase row uuid; "" until the cloud INSERT round-trips. */
  cloudId: string;
  /** Opaque per-session sync handle (assignCloudId targets it). */
  handle: number;
}

/** Which creature a note hatches (shared by fresh spawns and restores). */
interface CreaturePlan {
  animal: string;
  spec: CreatureSpec;
}

@component
export class BrainDumpBestiary extends BaseScriptComponent {
  @input capture!: BrainDumpCaptureController;

  /** Editor verification: hatch a few test creatures on start. Ship = false. */
  @input debugSpawnOnStart: boolean = false;

  /** Development reset: wipe persisted state before restore. Ship = false. */
  @input debugClearStorageOnStart: boolean = false;

  /** Creature title label size (at the 110 cm reference distance). */
  @input labelFontSize: number = 50;
  /** Multiplier on every text size inside the pinch-to-read idea panel. */
  @input ideaPanelFontScale: number = 1.35;

  // Temporary code-side forces for headless editor verification (kept false in
  // the committed default; flipped only during visual verification).
  private static readonly DEBUG_FORCE_SPAWN = false;
  private static readonly DEBUG_FORCE_CLEAR = false;

  private occupied: SpawnPoint[] = [];
  private records: CreatureRecord[] = [];
  /** Completed ideas (bucketlist trophy shelf) — persisted, append-only. */
  private achieved: PersistedAchievement[] = [];
  /** Web pairing code (schema v3). Generated once; SURVIVES resetAll. */
  private pairCode = "";
  /** Onboarding hint ids already shown (schema v3, persisted). */
  private hintsSeen: string[] = [];
  private _onAchievedChanged = new Event<void>();
  /** Fires after every completeIdea append (browse UI refreshes on it). */
  get onAchievedChanged(): PublicApi<void> {
    return this._onAchievedChanged.publicApi();
  }

  // ------------------------------------------------------------- sync seam
  // Public hooks for BrainDumpCloudSync. Events below fire ONLY for
  // user-initiated (lens-side) mutations of non-ephemeral records; the
  // applyCloud* / spawnFromCloud / addAchievedFromCloud methods mutate
  // WITHOUT firing them — that asymmetry is the sync loop prevention.

  /** Monotonic per-session handle source for CreatureRecords. */
  private nextSyncHandle = 1;

  private _onIdeaAdded = new Event<SyncActiveIdea>();
  /** A note was committed in the lens and its creature hatched → INSERT. */
  get onIdeaAdded(): PublicApi<SyncActiveIdea> {
    return this._onIdeaAdded.publicApi();
  }

  private _onIdeaMoved = new Event<SyncActiveIdea>();
  /** A creature drag ended (position already persisted) → PATCH x/y/z. */
  get onIdeaMoved(): PublicApi<SyncActiveIdea> {
    return this._onIdeaMoved.publicApi();
  }

  private _onIdeaCompleted = new Event<string>();
  /** User completed an idea in the lens (payload = cloudId, may be ""). */
  get onIdeaCompleted(): PublicApi<string> {
    return this._onIdeaCompleted.publicApi();
  }

  private _onIdeaDeleted = new Event<string>();
  /** User deleted an idea in the lens (payload = cloudId, may be ""). */
  get onIdeaDeleted(): PublicApi<string> {
    return this._onIdeaDeleted.publicApi();
  }

  private _onResetAll = new Event<void>();
  /** User confirmed the full reset → DELETE every row for this pair code. */
  get onResetAll(): PublicApi<void> {
    return this._onResetAll.publicApi();
  }
  /** Saved notes still waiting for their staggered hatch (Stage 5 restore). */
  private pendingRestore: PersistedNote[] = [];
  private restoreEvent: DelayedCallbackEvent | null = null;
  private rand: () => number = () => Math.random();
  private ideaPanel: BrainDumpIdeaPanel | null = null;
  private camera: WorldCameraFinderProvider | null = null;
  /** Active category filter (normalized name) or null = show everything. */
  private categoryFilter: string | null = null;

  onAwake(): void {
    setIdeaPanelFontScale(this.ideaPanelFontScale);
    this.ideaPanel = new BrainDumpIdeaPanel(this.getSceneObject());
    // SIK-adjacent subscriptions bind in OnStartEvent (init-order rule).
    this.createEvent("OnStartEvent").bind(() => {
      this.camera = WorldCameraFinderProvider.getInstance();
      // Outside-pinch dismiss: any pinch that doesn't land on the idea
      // panel itself closes it (tapping another creature re-opens for it).
      const hands = HandInputData.getInstance();
      hands.getHand("left").onPinchDown.add(() => this.onGlobalPinchDown());
      hands.getHand("right").onPinchDown.add(() => this.onGlobalPinchDown());
      this.capture.onNoteCommitted.add((note: BrainDumpResult) =>
        this.spawnForNote(note)
      );
      if (this.debugClearStorageOnStart || BrainDumpBestiary.DEBUG_FORCE_CLEAR) {
        global.persistentStorageSystem.store.remove(STORAGE_KEY);
        print(TAG + " persistent storage cleared (debugClearStorageOnStart)");
      }
      this.restoreFromStorage();
      print(TAG + " ready — committed notes will hatch creatures");
      if (this.debugSpawnOnStart || BrainDumpBestiary.DEBUG_FORCE_SPAWN) {
        this.debugSpawn();
      }
    });
    this.createEvent("UpdateEvent").bind(() => {
      if (this.ideaPanel !== null && this.ideaPanel.isVisible && this.camera) {
        this.ideaPanel.updateBillboard(this.camera.getWorldPosition());
      }
    });
  }

  /** Public debug hook — hatch a creature as if a note was filed. Debug
   *  spawns are EPHEMERAL: they never touch persistent storage (Stage 5). */
  spawnTest(category: string, title: string, summary: string = ""): void {
    this.spawnForNote(
      { title: title, summary: summary, category: category },
      true
    );
  }

  private debugSpawn(): void {
    // Three of the five fixed categories — the air hummingbird ("plans"),
    // the floor-shuffling axolotl ("dreams"), plus a floor bunny
    // ("random ideas" — post-swap fallback category).
    this.spawnTest(
      "random ideas",
      "Glow-in-the-dark mural",
      "Paint a mural with UV-reactive paint that only reveals itself after sunset."
    );
    this.spawnTest(
      "plans",
      "Book the pottery class",
      "Reserve two spots in the Saturday wheel-throwing class before it fills up."
    );
    this.spawnTest(
      "dreams",
      "Underwater tea house",
      "A dream about sipping jasmine tea in a glass dome on a reef."
    );
  }

  // -------------------------------------------------------- category filter

  /**
   * Show ONLY the creatures filed under `name` (null = show everything).
   * Public + string-keyed on purpose: Stage 4's voice command drives this
   * same API. Unknown names resolve to the fallback category.
   */
  setCategoryFilter(name: string | null): void {
    this.categoryFilter =
      name === null || name.trim().length === 0 ? null : Categories.resolve(name);
    for (const r of this.records) {
      this.applyFilterTo(r);
    }
    print(
      TAG +
        (this.categoryFilter === null
          ? " category filter cleared — showing all creatures"
          : " category filter: showing only '" + this.categoryFilter + "'")
    );
  }

  getCategoryFilter(): string | null {
    return this.categoryFilter;
  }

  private applyFilterTo(record: CreatureRecord): void {
    if (isNull(record.root)) {
      return;
    }
    record.root.enabled =
      this.categoryFilter === null ||
      record.note.category === this.categoryFilter;
  }

  private spawnForNote(note: BrainDumpResult, ephemeral: boolean = false): void {
    const plan = this.planCreature(note);
    const pos = pickSpawnPosition(plan.spec.dwell, this.occupied, this.rand);
    const record = this.spawnPlanned(plan, pos, note, ephemeral);
    Sfx.hatch(); // fresh commits only — restores and cloud spawns stay quiet
    if (!ephemeral) {
      this.saveState(); // note committed → persist (with its final position)
      // Lens-side commit → cloud INSERT (loop-safe: cloud spawns go through
      // spawnFromCloud, which never fires this event).
      this._onIdeaAdded.invoke(this.snapshotOf(record));
    }
  }

  /** Resolve which creature a note hatches — shared by fresh spawns and
   *  restores. The fixed roster always resolves; a defensive fallback keeps
   *  garbage input on the leopard. */
  private planCreature(note: BrainDumpResult): CreaturePlan {
    const category = Categories.get(note.category);
    const animal = category !== null ? category.animal : "leopard";
    return { animal: animal, spec: resolveCreature(animal) };
  }

  /** Hatch a planned creature at an already-decided position. */
  private spawnPlanned(
    plan: CreaturePlan,
    pos: SpawnPoint,
    note: BrainDumpResult,
    ephemeral: boolean,
    cloudId: string = ""
  ): CreatureRecord {
    this.occupied.push(pos);
    const record = this.buildCreature(
      plan.spec.key,
      plan.spec.dwell,
      pos,
      note,
      plan.animal,
      ephemeral,
      cloudId
    );
    print(
      TAG +
        " hatched " +
        plan.spec.key +
        " (" +
        plan.spec.dwell +
        ") for '" +
        note.category +
        "' at (" +
        pos.x.toFixed(1) +
        ", " +
        pos.y.toFixed(1) +
        ", " +
        pos.z.toFixed(1) +
        '): "' +
        note.title +
        '"'
    );
    return record;
  }

  /** Plain-data view of a record for the sync module. */
  private snapshotOf(record: CreatureRecord): SyncActiveIdea {
    return {
      handle: record.handle,
      cloudId: record.cloudId,
      title: record.note.title,
      summary: record.note.summary,
      category: record.note.category,
      x: record.pos.x,
      y: record.pos.y,
      z: record.pos.z,
    };
  }

  // -------------------------------------------------------------- persistence

  /** Serialize every non-ephemeral idea to persistent storage. Includes notes
   *  still waiting in the restore stagger queue, so a save fired mid-restore
   *  never drops unhatched ideas. Categories are NOT persisted (fixed roster). */
  /** The user's web pairing code (always valid after start). */
  getPairCode(): string {
    return this.pairCode;
  }

  /** Onboarding: has this hint been shown before? */
  hasSeenHint(id: string): boolean {
    return this.hintsSeen.indexOf(id) !== -1;
  }

  /** Onboarding: mark a hint as shown (persisted). */
  markHintSeen(id: string): void {
    if (this.hintsSeen.indexOf(id) === -1) {
      this.hintsSeen.push(id);
      this.saveState();
    }
  }

  private ensurePairCode(): void {
    if (!isValidPairCode(this.pairCode)) {
      this.pairCode = generatePairCode();
      print(TAG + " generated web pair code " + this.pairCode);
      this.saveState();
    }
  }

  private saveState(): void {
    const notes: PersistedNote[] = [];
    for (const r of this.records) {
      if (r.ephemeral) {
        continue;
      }
      notes.push({
        title: r.note.title,
        summary: r.note.summary,
        category: r.note.category,
        x: r.pos.x,
        y: r.pos.y,
        z: r.pos.z,
        cloudId: r.cloudId,
      });
    }
    for (const p of this.pendingRestore) {
      notes.push(p);
    }
    global.persistentStorageSystem.store.putString(
      STORAGE_KEY,
      encodeState({
        version: SCHEMA_VERSION,
        notes: notes,
        achieved: this.achieved,
        pairCode: this.pairCode,
        hintsSeen: this.hintsSeen,
      })
    );
  }

  /** Stage 5 launch restore: read the store, then hatch each saved note at
   *  its EXACT saved position (no spawn planner) with a staggered hatch-in.
   *  Off-roster categories (legacy custom categories from the pre-3.0 schema)
   *  are remapped to the fallback — never lose an idea. */
  private restoreFromStorage(): void {
    const state = decodeState(
      global.persistentStorageSystem.store.getString(STORAGE_KEY)
    );
    if (state === null) {
      print(TAG + " no saved state — starting fresh");
      this.ensurePairCode();
      return;
    }
    this.pairCode = state.pairCode;
    this.hintsSeen = state.hintsSeen.slice();
    this.ensurePairCode();
    // Achieved notes restore first (no creatures — just the trophy shelf).
    // Off-roster categories are remapped like live notes (icon lookups rely
    // on roster names).
    this.achieved = [];
    for (const a of state.achieved) {
      this.achieved.push({
        title: a.title,
        summary: a.summary,
        category: Categories.resolve(a.category),
        cloudId: typeof a.cloudId === "string" ? a.cloudId : "",
      });
    }
    if (this.achieved.length > 0) {
      print(TAG + " restored " + this.achieved.length + " achieved idea(s)");
    }
    if (state.notes.length === 0) {
      print(TAG + " no saved creatures to restore");
      return;
    }
    this.pendingRestore = [];
    for (const n of state.notes) {
      const mapped = Categories.resolve(n.category);
      if (mapped !== n.category.trim().toLowerCase()) {
        print(
          TAG +
            " restored note '" +
            n.title +
            "' had off-roster category '" +
            n.category +
            "' — remapped to '" +
            mapped +
            "'"
        );
      }
      this.pendingRestore.push({
        title: n.title,
        summary: n.summary,
        category: mapped,
        x: n.x,
        y: n.y,
        z: n.z,
        cloudId: typeof n.cloudId === "string" ? n.cloudId : "",
      });
    }
    print(
      TAG +
        " restoring " +
        this.pendingRestore.length +
        " saved idea(s), one every " +
        RESTORE_STAGGER_S +
        "s"
    );
    if (this.pendingRestore.length > 0) {
      this.restoreTick();
    }
  }

  /** Hatch the next queued saved note, then re-arm the stagger timer. The
   *  existing hatch-pop runs per creature (BrainDumpCreature.init sets
   *  spawnTime at build) — the stagger is purely delayed spawning. */
  private restoreTick(): void {
    const next = this.pendingRestore.shift();
    if (next === undefined) {
      return;
    }
    const note: BrainDumpResult = {
      title: next.title,
      summary: next.summary,
      category: next.category,
    };
    const plan = this.planCreature(note);
    // EXACT saved position — occupied[] is rebuilt from saved spots by
    // spawnPlanned; the spawn planner is never consulted on restore. The
    // saved cloudId rides along (no onIdeaAdded — restores aren't commits).
    this.spawnPlanned(
      plan,
      { x: next.x, y: next.y, z: next.z },
      note,
      false,
      typeof next.cloudId === "string" ? next.cloudId : ""
    );
    if (this.pendingRestore.length > 0) {
      if (this.restoreEvent === null) {
        this.restoreEvent = this.createEvent(
          "DelayedCallbackEvent"
        ) as DelayedCallbackEvent;
        this.restoreEvent.bind(() => this.restoreTick());
      }
      this.restoreEvent.reset(RESTORE_STAGGER_S);
    }
  }

  // --------------------------------------------------------------- creatures

  private buildCreature(
    key: CreatureKey,
    dwell: "floor" | "air",
    pos: SpawnPoint,
    note: BrainDumpResult,
    animal: string,
    ephemeral: boolean,
    cloudId: string = ""
  ): CreatureRecord {
    const info = CREATURE_ASSETS[key];

    // Root: identity rotation/scale — all motion lives on the wrapper.
    const root = global.scene.createSceneObject("Creature_" + key);
    root.setParent(this.getSceneObject());
    root.getTransform().setWorldPosition(new vec3(pos.x, pos.y, pos.z));

    // Wrapper: hatch scale + idle motion; prefab keeps its authored 100×.
    const wrapper = global.scene.createSceneObject("HatchWrapper");
    wrapper.setParent(root);
    wrapper.getTransform().setLocalScale(new vec3(0.001, 0.001, 0.001));
    const instance = info.prefab.instantiate(wrapper);

    // Seat-lift (generic): a FLOOR dweller whose mesh is origin-centered
    // (grounded: false — e.g. the axolotl) would sink half its height into
    // the floor at the planner's y. Lift the prefab INSTANCE inside the
    // wrapper by aabb.y/2 so the mesh bottom sits exactly at the root's y.
    // The lift lives inside the wrapper so it scales with the hatch pop and
    // never touches a collider-bearing node (Hard Rule 6). After the lift
    // the creature behaves exactly like a grounded one ("seated").
    const seatLift = dwell === "floor" && !info.grounded ? info.aabb.y / 2 : 0;
    if (seatLift > 0) {
      instance.getTransform().setLocalPosition(new vec3(0, seatLift, 0));
    }
    const seated = info.grounded || seatLift > 0;

    // Hitbox: unit scale, identity rotation, centered on the mesh volume.
    const hitbox = global.scene.createSceneObject("Hitbox");
    hitbox.setParent(root);
    hitbox
      .getTransform()
      .setLocalPosition(new vec3(0, seated ? info.aabb.y / 2 : 0, 0));
    const collider = hitbox.createComponent(
      "Physics.ColliderComponent"
    ) as ColliderComponent;
    const box = Shape.createBoxShape();
    const padXZ = dwell === "floor" ? HITBOX_PAD_XZ_FLOOR : HITBOX_PAD_XZ_AIR;
    box.size = new vec3(
      info.aabb.x + padXZ,
      info.aabb.y + HITBOX_PAD_Y,
      info.aabb.z + padXZ
    );
    collider.shape = box;
    const interactable = hitbox.createComponent(
      Interactable.getTypeName()
    ) as Interactable;
    // targetingMode stays at the SIK default 3 (Both): near poke/touch AND
    // far ray+pinch both target the creature (Interactable.ts:257).

    // Drag-to-rearrange: manipulation lives on the hitbox (its onStart —
    // inline for runtime creation — finds the Interactable created above,
    // InteractableManipulation.ts:675) but moves the whole creature root.
    const manipulation = hitbox.createComponent(
      InteractableManipulation.getTypeName()
    ) as InteractableManipulation;
    manipulation.setManipulateRoot(root.getTransform());
    manipulation.setCanRotate(false);
    manipulation.setCanScale(false);
    // Floor dwellers slide on the floor plane only (X/Z) — no lifting them
    // into the air. Air dwellers keep full 3D freedom.
    // enableYTranslation: InteractableManipulation.ts:530 (public setter).
    manipulation.enableYTranslation = dwell === "air";

    // Title label above the mesh, billboarded by BrainDumpCreature.
    const labelY =
      (seated ? info.aabb.y : info.aabb.y / 2) + LABEL_GAP_CM;
    const label = global.scene.createSceneObject("TitleLabel");
    label.setParent(root);
    label.getTransform().setLocalPosition(new vec3(0, labelY, 0));
    this.addLabelText(label, note.title, pos);

    const record: CreatureRecord = {
      root: root,
      note: note,
      pos: pos,
      animal: animal,
      ephemeral: ephemeral,
      cloudId: cloudId,
      handle: this.nextSyncHandle++,
    };
    this.records.push(record);

    const behavior = root.createComponent(
      BrainDumpCreature.getTypeName()
    ) as BrainDumpCreature;
    const setup: CreatureSetup = {
      dwell: dwell,
      wrapper: wrapper,
      label: label,
      interactable: interactable,
      meshVisuals: this.collectMeshVisuals(wrapper),
      outlineMaterial: OUTLINE_MATERIAL,
      manipulation: manipulation,
      onPinched: () => this.openPanelFor(record),
      onMoved: (newPos: vec3) => {
        // Keep the spawn planner's occupied-slot honest after a drag.
        record.pos.x = newPos.x;
        record.pos.y = newPos.y;
        record.pos.z = newPos.z;
        // Dragged → persist the new position (Stage 5).
        if (!record.ephemeral) {
          this.saveState();
          // Drag ended in the lens → PATCH x/y/z (cloudId may still be ""
          // mid-insert; the sync module skips those).
          this._onIdeaMoved.invoke(this.snapshotOf(record));
        }
      },
    };
    behavior.init(setup);

    // A creature hatched while a category filter is active (restore stagger)
    // respects the filter immediately.
    this.applyFilterTo(record);
    return record;
  }

  /** All RenderMeshVisuals in a subtree (outline targets).
   *  getComponentsInDescendants: Support/StudioLib.d.ts:12926. */
  private collectMeshVisuals(so: SceneObject): RenderMeshVisual[] {
    return so.getComponentsInDescendants(
      "Component.RenderMeshVisual",
      false,
      true
    );
  }

  // ------------------------------------------------------------- idea panel

  /** Any pinch that doesn't land on the open idea panel dismisses it. */
  private onGlobalPinchDown(): void {
    if (this.ideaPanel === null || !this.ideaPanel.isVisible) {
      return;
    }
    try {
      const interactors = InteractionManager.getInstance().getInteractorsByType(
        InteractorInputType.BothHands
      );
      for (const interactor of interactors) {
        const current = interactor.currentInteractable;
        if (
          current !== null &&
          this.ideaPanel.containsSceneObject(current.sceneObject)
        ) {
          return; // pinch on the panel's own buttons — let them handle it
        }
      }
    } catch (err) {
      // SIK internals shifted — fail closed (dismiss), never crash a pinch.
    }
    this.ideaPanel.hide();
  }

  private openPanelFor(record: CreatureRecord): void {
    if (this.ideaPanel === null || this.camera === null) {
      return;
    }
    const camPos = this.camera.getWorldPosition();
    // Above the pinched creature; the panel distance-scales itself so far
    // creatures read exactly as well as near ones.
    const anchor = record.root.getTransform().getWorldPosition();
    this.ideaPanel.showFor(record.note, record.animal, anchor, camPos, {
      onClose: () => {
        /* panel hides itself */
      },
      onDelete: () => this.deleteCreature(record),
      onComplete: () => this.completeIdea(record),
    });
    print(TAG + ' idea panel opened: "' + record.note.title + '"');
  }

  /** Shared removal path for delete AND complete: drop the record, free the
   *  spawn slot, destroy the creature. Persistence is the caller's call. */
  private removeCreature(record: CreatureRecord): void {
    const ri = this.records.indexOf(record);
    if (ri >= 0) {
      this.records.splice(ri, 1);
    }
    const oi = this.occupied.indexOf(record.pos);
    if (oi >= 0) {
      this.occupied.splice(oi, 1);
    }
    if (!isNull(record.root)) {
      record.root.destroy();
    }
  }

  /** Delete = remove the creature instance AND its note record. */
  private deleteCreature(record: CreatureRecord): void {
    this.removeCreature(record);
    if (!record.ephemeral) {
      this.saveState(); // idea deleted → persist (Stage 5)
      // Lens-side delete → cloud DELETE ("" = never inserted; the sync
      // module resolves the insert-in-flight race via assignCloudId).
      this._onIdeaDeleted.invoke(record.cloudId);
    }
    print(TAG + ' deleted idea + creature: "' + record.note.title + '"');
  }

  /** Complete (bucketlist) = remove the creature + note like delete, but
   *  append the note to the persisted `achieved` list. Ephemeral (debug)
   *  completions show in the in-memory list but never touch storage. */
  private completeIdea(record: CreatureRecord): void {
    Sfx.achieve();
    this.removeCreature(record);
    this.achieved.push({
      title: record.note.title,
      summary: record.note.summary,
      category: record.note.category,
      cloudId: record.cloudId,
    });
    if (!record.ephemeral) {
      this.saveState(); // achieved → persist (schema v2)
      // Lens-side completion → PATCH achieved=true (skipped for "").
      this._onIdeaCompleted.invoke(record.cloudId);
    }
    this._onAchievedChanged.invoke();
    print(TAG + ' achieved! idea completed: "' + record.note.title + '"');
  }

  /** The persisted bucketlist, oldest → newest (browse-mode Achieved panel). */
  getAchieved(): readonly PersistedAchievement[] {
    return this.achieved;
  }

  // ------------------------------------------- sync seam: reads + cloud-applied
  // Everything below is called by BrainDumpCloudSync ONLY. None of these
  // fire the onIdea* push events — cloud-applied changes never echo back.

  /** Plain-data view of local state for planSync. Ephemeral (debug) records
   *  are invisible to sync entirely. */
  getSyncSnapshot(): { active: SyncActiveIdea[]; achieved: SyncAchievedIdea[] } {
    const active: SyncActiveIdea[] = [];
    for (const r of this.records) {
      if (!r.ephemeral) {
        active.push(this.snapshotOf(r));
      }
    }
    const achieved: SyncAchievedIdea[] = [];
    for (const a of this.achieved) {
      achieved.push({
        cloudId: typeof a.cloudId === "string" ? a.cloudId : "",
        title: a.title,
        summary: a.summary,
        category: a.category,
      });
    }
    return { active: active, achieved: achieved };
  }

  /** True while saved notes are still hatching (restore stagger). The sync
   *  module skips reconciles until this settles — a mid-restore snapshot
   *  would look like the unhatched notes don't exist. */
  isRestoreInFlight(): boolean {
    return this.pendingRestore.length > 0;
  }

  /** True while a capture is recording/processing (poll guard). */
  isCaptureBusy(): boolean {
    return this.capture.currentState !== "idle";
  }

  /** Attach the Supabase row uuid to a record after its INSERT round-trips.
   *  Returns false if the record is gone (deleted mid-flight) — the caller
   *  must DELETE the freshly created cloud row to avoid an orphan. */
  assignCloudId(handle: number, cloudId: string): boolean {
    for (const r of this.records) {
      if (r.handle === handle) {
        r.cloudId = cloudId;
        this.saveState();
        return true;
      }
    }
    return false;
  }

  /** Web-side delete: remove the creature + note WITHOUT pushing back. */
  applyCloudRemoval(cloudId: string): void {
    const record = this.findByCloudId(cloudId);
    if (record === null) {
      return;
    }
    this.removeCreature(record);
    this.saveState();
    print(TAG + ' web delete — creature vanished: "' + record.note.title + '"');
  }

  /** Web-side completion: same as completeIdea but never pushes back. */
  applyCloudComplete(cloudId: string): void {
    const record = this.findByCloudId(cloudId);
    if (record === null) {
      return;
    }
    this.removeCreature(record);
    this.achieved.push({
      title: record.note.title,
      summary: record.note.summary,
      category: record.note.category,
      cloudId: record.cloudId,
    });
    this.saveState();
    this._onAchievedChanged.invoke();
    print(TAG + ' web complete — achieved: "' + record.note.title + '"');
  }

  /** Web-side add: hatch a creature for a cloud row. `pos` null → the spawn
   *  planner picks a spot (returned so the caller can PATCH it back).
   *  Off-roster categories resolve to the fallback, like restores. */
  spawnFromCloud(
    title: string,
    summary: string,
    category: string,
    pos: SpawnPoint | null,
    cloudId: string
  ): SpawnPoint {
    const note: BrainDumpResult = {
      title: title,
      summary: summary,
      category: Categories.resolve(category),
    };
    const plan = this.planCreature(note);
    const spawnPos =
      pos !== null
        ? { x: pos.x, y: pos.y, z: pos.z }
        : pickSpawnPosition(plan.spec.dwell, this.occupied, this.rand);
    this.spawnPlanned(plan, spawnPos, note, false, cloudId);
    this.saveState();
    print(TAG + ' web add — hatched "' + title + '" (' + cloudId + ")");
    return spawnPos;
  }

  /** Web-side achievement (completed on the web before this device ever saw
   *  it): merge into the trophy shelf without a creature. */
  addAchievedFromCloud(
    title: string,
    summary: string,
    category: string,
    cloudId: string
  ): void {
    this.achieved.push({
      title: title,
      summary: summary,
      category: Categories.resolve(category),
      cloudId: cloudId,
    });
    this.saveState();
    this._onAchievedChanged.invoke();
    print(TAG + ' web achieved merged: "' + title + '"');
  }

  private findByCloudId(cloudId: string): CreatureRecord | null {
    if (typeof cloudId !== "string" || cloudId.length === 0) {
      return null;
    }
    for (const r of this.records) {
      if (r.cloudId === cloudId) {
        return r;
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ reset

  /**
   * FULL reset (the hand-anchored reset button, after confirmation):
   * destroy ALL creatures (ephemeral debug spawns included), clear the
   * records / occupied slots / achieved list / pending-restore queue, drop
   * any active category filter, wipe the persisted storage key, and hide
   * the idea panel if it is open. Fires onAchievedChanged so a visible
   * Achieved panel refreshes to its empty state. The capture flow keeps
   * working afterwards — every spawn precondition is reset here, nothing
   * in the capture controller is touched.
   */
  resetAll(): void {
    this.pendingRestore = []; // stops the restore stagger chain
    if (this.ideaPanel !== null) {
      this.ideaPanel.hide();
    }
    for (const r of this.records) {
      if (!isNull(r.root)) {
        r.root.destroy();
      }
    }
    this.records = [];
    this.occupied = [];
    this.achieved = [];
    this.categoryFilter = null;
    this.hintsSeen = []; // reset = fresh experience — onboarding returns
    global.persistentStorageSystem.store.remove(STORAGE_KEY);
    // A reset wipes ideas, NOT identity: re-save immediately so the pair
    // code survives even a restart right after the reset.
    this.saveState();
    this._onAchievedChanged.invoke();
    // Lens-side reset (the confirmation dialog already warned "everything")
    // → the sync module DELETEs every cloud row for this pair code.
    this._onResetAll.invoke();
    print(
      TAG +
        " resetAll — all creatures, notes, achieved list and persisted storage wiped (pair code kept)"
    );
  }

  /** Raw world-space Text (Body role, distance-scaled, white, depthTest). */
  private addLabelText(so: SceneObject, title: string, pos: SpawnPoint): void {
    const t = so.createComponent("Component.Text") as Text;
    t.text = title;
    t.depthTest = true;
    const distanceCm = Math.sqrt(pos.x * pos.x + pos.y * pos.y + pos.z * pos.z);
    t.font = TITLE_FONT; // Butflow — the brand display font
    t.size = this.labelFontSize * (distanceCm / 110);
    (t as Text & { weight?: number }).weight = LABEL_WEIGHT;
    t.textFill.color = LABEL_COLOR;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center; // never Top for multi-line
    t.horizontalOverflow = HorizontalOverflow.Wrap;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(
      -LABEL_WRAP_HALF_WIDTH_CM,
      LABEL_WRAP_HALF_WIDTH_CM,
      -4,
      4
    );
  }
}
