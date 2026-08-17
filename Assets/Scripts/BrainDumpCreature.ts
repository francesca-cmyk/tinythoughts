/**
 * BrainDumpCreature — per-instance creature behavior (idle motion + label).
 *
 * One of these lives on each spawned creature root. It animates:
 * - Hatch pop: wrapper scale 0 → 1 with overshoot ease (~0.5 s). The GLB
 *   prefab keeps its authored 100× scale INSIDE the wrapper; the wrapper's
 *   localScale is a plain 0..1 multiplier (build-mesh prefab-scale-trap
 *   wrapper pattern — never tween the prefab transform directly).
 * - Idle motion per dwell type: air-dwellers bob/wander/sway; floor-dwellers
 *   prowl a small loop with an occasional tiny hop, yawing to face travel
 *   (yaw = atan2(dir.x, -dir.z) — specs-runtime-patterns §10; meshes are
 *   baked to face -Z).
 * - Title label: yaw-billboards toward the camera every frame so the note
 *   title always faces the user and stays upright.
 *
 * Interactivity (hover outline + pinch-to-open):
 * - The manager creates a ColliderComponent + SIK Interactable on a hitbox
 *   child (unit scale, identity rotation — never on the scaled/rotated
 *   wrapper) and passes them into init(). targetingMode stays at the SIK
 *   default 3 (Both) so near poke/touch AND far ray+pinch both target it
 *   (SpectaclesInteractionKit.lspkg/.../Interactable.ts:257).
 * - The yellow hover rim replicates SIK's InteractableOutlineFeedback
 *   (Components/Helpers/InteractableOutlineFeedback.ts) inline: clone the
 *   SIK outline material, set mainPass.lineWeight/lineColor, unshift it onto
 *   each RenderMeshVisual's materials on hoverEnter, remove on hoverExit.
 *   The component itself can't be created at runtime — its startup lifecycle
 *   runs inline at createComponent, before its @input material could be set.
 * - interactable.onTriggerEnd invokes setup.onPinched (opens the idea panel).
 *   Subscriptions happen directly in init(): creatures are runtime-created
 *   long after scene start, so every SIK provider is already live (the
 *   OnStartEvent init-order rule guards scene-load timing only).
 *
 * APIs verified against local source:
 * - WorldCameraFinderProvider.getInstance()/getWorldPosition():
 *   SpectaclesInteractionKit.lspkg/Providers/CameraProvider/
 *   (WorldCameraFinderProvider.ts:16, BaseWorldCameraProvider.ts:46)
 * - quat.fromEulerAngles(x,y,z): Support/StudioLib.d.ts:876 (radians)
 * - Interactable events (onHoverEnter/onHoverExit/onTriggerEnd/
 *   onTriggerCanceled): used exactly as InteractableOutlineFeedback does.
 *
 * The manager (BrainDumpBestiary) builds the scene objects and calls init();
 * this component animates + owns the hover/pinch feedback.
 */

import { Interactable } from "SpectaclesInteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractableManipulation } from "SpectaclesInteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation";
import WorldCameraFinderProvider from "SpectaclesInteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import { DwellType } from "./BrainDumpCreatures";
import { Sfx } from "./BrainDumpSfx";

export interface CreatureSetup {
  dwell: DwellType;
  /** Hatch/motion node — prefab instance lives inside at authored 100×. */
  wrapper: SceneObject;
  /** Title label node (sibling of wrapper, child of the creature root). */
  label: SceneObject;
  /** Interactable on the hitbox child (collider already attached). */
  interactable: Interactable;
  /** The creature's mesh visuals (outline targets). */
  meshVisuals: RenderMeshVisual[];
  /** SIK outline material to clone for the hover rim. */
  outlineMaterial: Material;
  /** Drag-to-rearrange manipulation (on the hitbox, moving the root). */
  manipulation: InteractableManipulation;
  /** Fired when the user pinches the creature (near poke or far ray). */
  onPinched: () => void;
  /** Fired after a drag ends with the creature's new world position. */
  onMoved: (newPos: vec3) => void;
}

// Yellow hover rim (like SIK's UI feedback). The outline shader extrudes in
// object space, and the GLB prefabs carry an authored 100× scale — so the
// SIK default lineWeight (0.25) must be divided by 100 or the rim renders as
// a giant blob (verified visually).
const OUTLINE_COLOR = new vec4(1, 0.85, 0.2, 1);
const OUTLINE_WEIGHT = 0.0025;

// A pinch that traveled less than this is a TAP (opens the idea panel);
// anything farther is a drag (repositions the creature, panel stays shut).
const DRAG_THRESHOLD_CM = 3;

// Motion tuning (cm / radians / seconds) — subtle, alive, non-distracting.
const HATCH_DURATION_S = 0.5;
const AIR_BOB_CM = 1.5;
const AIR_WANDER_CM = 2.2;
const AIR_SWAY_RAD = 0.14; // ~8°
const FLOOR_LOOP_RADIUS_CM = 4;
const FLOOR_LOOP_SPEED = 0.35; // rad/s around the loop
const HOP_PERIOD_S = 3.2;
const HOP_TIME_S = 0.35;
const HOP_HEIGHT_CM = 1.4;

/** Final creature size — the hatch pop settles here instead of 1.0. */
const CREATURE_SCALE = 0.85;

function easeOutBack(x: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const t = x - 1;
  return 1 + c3 * t * t * t + c1 * t * t;
}

@component
export class BrainDumpCreature extends BaseScriptComponent {
  private setup: CreatureSetup | null = null;
  private spawnTime = 0;
  private phase = 0;
  private baseYaw = 0;
  private camera: WorldCameraFinderProvider | null = null;
  private highlightMaterial: Material | null = null;
  private dragStartPos: vec3 | null = null;

  onAwake(): void {
    this.createEvent("UpdateEvent").bind(() => this.onUpdate());
  }

  /** Called by BrainDumpBestiary right after createComponent. */
  init(setup: CreatureSetup): void {
    this.setup = setup;
    this.spawnTime = getTime();
    this.phase = Math.random() * 100; // de-syncs siblings' motion
    this.camera = WorldCameraFinderProvider.getInstance();
    this.setupInteractivity(setup);

    // Meshes are baked to face -Z (into the scene). Creatures should address
    // the viewer, so the resting yaw turns the face toward the camera
    // (Hard Rule 6.5 viewer-addressing carve-out, applied on the wrapper —
    // there are no colliders on this subtree).
    // faceDirection for a -Z-baked mesh: yaw = atan2(dir.x, -dir.z)
    // (specs-runtime-patterns §10 — the SAME formula the floor travel-facing
    // uses). The old atan2(dx, dz) is the +Z-facing text-billboard formula
    // and left resting air-dwellers turned 180° away from the viewer.
    const rootPos = this.getSceneObject().getTransform().getWorldPosition();
    const camPos = this.camera.getWorldPosition();
    this.baseYaw = Math.atan2(
      camPos.x - rootPos.x,
      -(camPos.z - rootPos.z)
    );
    // Start hatched-closed so the first rendered frame is already tiny.
    setup.wrapper.getTransform().setLocalScale(new vec3(0.001, 0.001, 0.001));
  }

  /**
   * Hover rim + pinch callback — inline replication of SIK's
   * InteractableOutlineFeedback material add/remove pattern.
   */
  private setupInteractivity(setup: CreatureSetup): void {
    this.highlightMaterial = setup.outlineMaterial.clone();
    this.highlightMaterial.mainPass.lineWeight = OUTLINE_WEIGHT;
    this.highlightMaterial.mainPass.lineColor = OUTLINE_COLOR;

    setup.interactable.onHoverEnter.add(() => this.addOutline());
    setup.interactable.onHoverExit.add(() => this.removeOutline());
    setup.interactable.onTriggerCanceled.add(() => this.removeOutline());
    // Tap opens the panel; a drag (moved past threshold) doesn't. The root
    // has already been translated by the manipulation when onTriggerEnd
    // fires, so comparing positions here is order-independent.
    setup.interactable.onTriggerEnd.add(() => {
      if (!this.wasDragged()) {
        Sfx.creature();
        setup.onPinched();
      }
    });

    setup.manipulation.onManipulationStart.add(() => {
      this.dragStartPos = this.getSceneObject()
        .getTransform()
        .getWorldPosition();
    });
    setup.manipulation.onManipulationEnd.add(() => {
      if (this.wasDragged()) {
        const t = this.getSceneObject().getTransform();
        const pos = t.getWorldPosition();
        // Re-face the viewer from the new spot (air sway uses baseYaw).
        // Same §10 -Z-mesh formula as init: atan2(dir.x, -dir.z).
        if (this.camera !== null) {
          const camPos = this.camera.getWorldPosition();
          this.baseYaw = Math.atan2(
            camPos.x - pos.x,
            -(camPos.z - pos.z)
          );
        }
        this.setup?.onMoved(pos);
      }
    });
  }

  private wasDragged(): boolean {
    if (this.dragStartPos === null) {
      return false;
    }
    const pos = this.getSceneObject().getTransform().getWorldPosition();
    return pos.distance(this.dragStartPos) > DRAG_THRESHOLD_CM;
  }

  private addOutline(): void {
    if (this.setup === null || this.highlightMaterial === null) {
      return;
    }
    for (const visual of this.setup.meshVisuals) {
      if (isNull(visual)) {
        continue;
      }
      let present = false;
      const count = visual.getMaterialsCount();
      for (let k = 0; k < count; k++) {
        if (visual.getMaterial(k).isSame(this.highlightMaterial)) {
          present = true;
          break;
        }
      }
      if (!present) {
        const materials = visual.materials;
        materials.unshift(this.highlightMaterial);
        visual.materials = materials;
      }
    }
  }

  private removeOutline(): void {
    if (this.setup === null || this.highlightMaterial === null) {
      return;
    }
    for (const visual of this.setup.meshVisuals) {
      if (isNull(visual)) {
        continue;
      }
      const kept: Material[] = [];
      const count = visual.getMaterialsCount();
      for (let k = 0; k < count; k++) {
        const material = visual.getMaterial(k);
        if (!material.isSame(this.highlightMaterial)) {
          kept.push(material);
        }
      }
      visual.clearMaterials();
      for (const material of kept) {
        visual.addMaterial(material);
      }
    }
  }

  private onUpdate(): void {
    if (this.setup === null || this.camera === null) {
      return;
    }
    const now = getTime();
    const t = now + this.phase;
    const wrapperT = this.setup.wrapper.getTransform();

    // ---- hatch pop (0 → 1 with overshoot) --------------------------------
    const age = now - this.spawnTime;
    const k = Math.min(age / HATCH_DURATION_S, 1);
    const s = Math.max(easeOutBack(k), 0.001) * CREATURE_SCALE;
    wrapperT.setLocalScale(new vec3(s, s, s));

    // ---- idle motion per dwell type --------------------------------------
    if (this.setup.dwell === "air") {
      const offset = new vec3(
        Math.sin(t * 0.31) * AIR_WANDER_CM,
        Math.sin(t * 0.9) * AIR_BOB_CM,
        Math.sin(t * 0.23) * AIR_WANDER_CM * 0.7
      );
      wrapperT.setLocalPosition(offset);
      const sway = Math.sin(t * 0.5) * AIR_SWAY_RAD;
      wrapperT.setLocalRotation(quat.fromEulerAngles(0, this.baseYaw + sway, 0));
    } else {
      // Floor: slow prowl around a small loop, facing travel, tiny hops.
      const a = t * FLOOR_LOOP_SPEED;
      const hopPhase = ((t % HOP_PERIOD_S) + HOP_PERIOD_S) % HOP_PERIOD_S;
      const hop =
        hopPhase < HOP_TIME_S
          ? Math.sin((hopPhase / HOP_TIME_S) * Math.PI) * HOP_HEIGHT_CM
          : 0;
      wrapperT.setLocalPosition(
        new vec3(
          Math.cos(a) * FLOOR_LOOP_RADIUS_CM,
          hop,
          Math.sin(a) * FLOOR_LOOP_RADIUS_CM
        )
      );
      // Travel direction = d/da of the loop; face it (§10: atan2(x, -z)).
      const dirX = -Math.sin(a);
      const dirZ = Math.cos(a);
      const yaw = Math.atan2(dirX, -dirZ);
      wrapperT.setLocalRotation(quat.fromEulerAngles(0, yaw, 0));
    }

    // ---- label billboard (yaw-only, stays upright) -----------------------
    const labelT = this.setup.label.getTransform();
    const labelPos = labelT.getWorldPosition();
    const camPos = this.camera.getWorldPosition();
    const yawToCam = Math.atan2(camPos.x - labelPos.x, camPos.z - labelPos.z);
    // Creature root has identity rotation, so local yaw == world yaw.
    labelT.setLocalRotation(quat.fromEulerAngles(0, yawToCam, 0));
  }
}
