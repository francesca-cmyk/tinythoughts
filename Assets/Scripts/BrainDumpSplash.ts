/**
 * BrainDumpSplash — 2D logo splash on the HUD (user spec: shows on every
 * launch, holds ~2 s, then fades out in ~0.1 s).
 *
 * Lives on a SceneObject childed to the Camera, so the image is camera-locked
 * (a true HUD element). Uses Component.Image with a clone of
 * Assets/Materials/ImageMaterial.mat (ImageMaterialPreset — premultiplied-
 * alpha-correct for PNGs) showing Assets/Icons/tt_logo.png.
 *
 * To swap in the real logo: overwrite Assets/Icons/tt_logo.png — no code
 * change needed.
 */

const LOGO_TEXTURE = requireAsset("../Icons/tt_logo.png") as Texture;
const IMAGE_MATERIAL = requireAsset("../Materials/ImageMaterial.mat") as Material;

/** Seconds the splash stays fully visible before fading. */
const HOLD_S = 2.0;
/** Fade-out duration (user spec: fast). */
const FADE_S = 0.1;
/**
 * Image height (cm) at the local HUD distance; width follows the texture's
 * own aspect ratio at runtime, so swapping tt_logo.png never deforms it.
 */
const HEIGHT_CM = 28;

@component
export class BrainDumpSplash extends BaseScriptComponent {
  private pass: Pass | null = null;
  private fading = false;
  private alpha = 1;

  onAwake(): void {
    const so = this.getSceneObject();
    const image = so.createComponent("Component.Image") as Image;
    const material = IMAGE_MATERIAL.clone();
    material.mainPass.baseTex = LOGO_TEXTURE;
    // HUD: draw over the world regardless of depth.
    material.mainPass.depthTest = false;
    material.mainPass.depthWrite = false;
    image.clearMaterials();
    image.addMaterial(material);
    this.pass = material.mainPass;
    const texW = LOGO_TEXTURE.getWidth();
    const texH = LOGO_TEXTURE.getHeight();
    const aspect = texW > 0 && texH > 0 ? texW / texH : 1;
    so.getTransform().setLocalScale(new vec3(HEIGHT_CM * aspect, HEIGHT_CM, 1));

    const hold = this.createEvent("DelayedCallbackEvent") as DelayedCallbackEvent;
    hold.bind(() => {
      this.fading = true;
    });
    hold.reset(HOLD_S);

    this.createEvent("UpdateEvent").bind(() => this.onUpdate());
  }

  private onUpdate(): void {
    if (!this.fading || this.pass === null) {
      return;
    }
    this.alpha -= getDeltaTime() / FADE_S;
    if (this.alpha <= 0) {
      this.getSceneObject().enabled = false; // splash over — free the HUD
      return;
    }
    this.pass.baseColor = new vec4(1, 1, 1, this.alpha);
  }
}
