/**
 * BrainDumpFollower — lazy head-follow for UI roots.
 *
 * Keeps its SceneObject at a camera-relative offset (lateral, vertical,
 * forward), smoothly chasing the target with exponential smoothing so the
 * UI drifts after the user instead of being glued to the head. Yaw-only:
 * the follow point is computed parallel to the ground
 * (WorldCameraFinderProvider.getForwardPositionParallelToGround —
 * BaseWorldCameraProvider.ts:99/111), so looking up/down never launches
 * the panels into the ceiling. The root also yaw-billboards toward the
 * camera.
 *
 * Attach at runtime and call init(offset, smoothing):
 *   offset.x  lateral (cm, +right of view)
 *   offset.y  vertical (cm, relative to camera height)
 *   offset.z  forward distance (cm, positive = in front)
 */

import WorldCameraFinderProvider from "SpectaclesInteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";

@component
export class BrainDumpFollower extends BaseScriptComponent {
  private camera: WorldCameraFinderProvider | null = null;
  private offset: vec3 = new vec3(0, 0, 110);
  private smoothing = 1.8; // 1/s — smaller = lazier

  onAwake(): void {
    this.createEvent("UpdateEvent").bind(() => this.onUpdate());
  }

  init(offset: vec3, smoothing: number): void {
    this.offset = offset;
    this.smoothing = smoothing;
    this.camera = WorldCameraFinderProvider.getInstance();
  }

  private onUpdate(): void {
    if (this.camera === null) {
      return;
    }
    const camPos = this.camera.getWorldPosition();
    // Yaw-only anchor in front of the user at the configured distance.
    const anchor = this.camera.getForwardPositionParallelToGround(
      this.offset.z
    );
    const fwd = anchor.sub(camPos);
    const flatLen = Math.sqrt(fwd.x * fwd.x + fwd.z * fwd.z);
    if (flatLen < 0.001) {
      return;
    }
    const fx = fwd.x / flatLen;
    const fz = fwd.z / flatLen;
    // Right vector of the yaw-only frame: forward (fx,0,fz) → right (-fz,0,fx).
    const target = new vec3(
      anchor.x + -fz * this.offset.x,
      camPos.y + this.offset.y,
      anchor.z + fx * this.offset.x
    );

    const t = this.getSceneObject().getTransform();
    const cur = t.getWorldPosition();
    const k = 1 - Math.exp(-this.smoothing * getDeltaTime());
    const next = cur.add(target.sub(cur).uniformScale(k));
    t.setWorldPosition(next);

    // Face the user (yaw only, stays upright).
    const yaw = Math.atan2(camPos.x - next.x, camPos.z - next.z);
    t.setWorldRotation(quat.fromEulerAngles(0, yaw, 0));
  }
}
