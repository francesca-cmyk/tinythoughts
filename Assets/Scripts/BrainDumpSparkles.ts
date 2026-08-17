/**
 * BrainDumpSparkles — ambient twinkles over the creature zone (Stage 6).
 *
 * Hand-rolled star sprites (the Asset Library VFX packs would not emit in
 * the SPECS preview): each sparkle is a small Component.Image quad showing
 * Icons/sparkle_star.png (white 4-point star + glow, alpha PNG) on a clone
 * of Materials/ImageMaterial.mat, tinted from the Tiny Thoughts pastel
 * palette. One UpdateEvent drives every star: gentle scale pulse, alpha
 * twinkle, a slow vertical drift, and a yaw-billboard so they always face
 * the viewer.
 *
 * Layout is deterministic (seeded LCG) inside the bestiary spawn volume
 * (x −20..48, y −45..12, z −155..−85) so the glitter reads as "all over the
 * environment" without a fixed grid. Purely decorative — nothing references
 * this component.
 */

const STAR_TEXTURE = requireAsset("../Icons/sparkle_star.png") as Texture;
const IMAGE_MATERIAL = requireAsset("../Materials/ImageMaterial.mat") as Material;

const STAR_COUNT = 16;

/**
 * Stars stay invisible until the logo splash has fully faded (BrainDumpSplash:
 * 2.0 s hold + 0.1 s fade) — sparkles render after the HUD in hierarchy order,
 * so showing them early would draw them ON TOP of the logo image.
 */
const SPLASH_CLEAR_S = 2.3;

/** Pastel palette (website accent colors), plus plain white for variety. */
const TINTS: [number, number, number][] = [
  [0.73, 0.65, 0.95], // lavender
  [0.5, 0.85, 0.78], // mint
  [1.0, 0.62, 0.54], // peach
  [1.0, 0.82, 0.4], // gold
  [0.63, 0.85, 1.0], // sky
  [1.0, 1.0, 1.0], // white
];

interface Star {
  transform: Transform;
  pass: Pass;
  tint: [number, number, number];
  baseY: number;
  baseScale: number;
  phase: number;
  speed: number;
}

@component
export class BrainDumpSparkles extends BaseScriptComponent {
  private stars: Star[] = [];
  private time = 0;

  onAwake(): void {
    // Deterministic layout — same sky of stars every launch.
    let seed = 1234567;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };

    const parent = this.getSceneObject();
    for (let i = 0; i < STAR_COUNT; i++) {
      const so = global.scene.createSceneObject("Star" + i);
      so.setParent(parent);
      const image = so.createComponent("Component.Image") as Image;
      const material = IMAGE_MATERIAL.clone();
      material.mainPass.baseTex = STAR_TEXTURE;
      material.mainPass.baseColor = new vec4(1, 1, 1, 0); // hidden until splash clears
      image.clearMaterials();
      image.addMaterial(material);

      const x = -20 + rand() * 68;
      const y = -45 + rand() * 57;
      const z = -155 + rand() * 70;
      const t = so.getTransform();
      t.setWorldPosition(new vec3(x, y, z));

      this.stars.push({
        transform: t,
        pass: material.mainPass,
        tint: TINTS[i % TINTS.length],
        baseY: y,
        baseScale: 2 + rand() * 2.5,
        phase: rand() * Math.PI * 2,
        speed: 0.8 + rand() * 1.4,
      });
    }

    this.createEvent("UpdateEvent").bind(() => this.onUpdate());
  }

  private onUpdate(): void {
    this.time += getDeltaTime();
    if (this.time < SPLASH_CLEAR_S) {
      return; // logo splash still on the HUD — stars stay hidden
    }
    const t = this.time;
    for (let i = 0; i < this.stars.length; i++) {
      const star = this.stars[i];
      const pulse = 0.75 + 0.35 * Math.sin(t * star.speed + star.phase);
      const alpha = 0.5 + 0.45 * Math.sin(t * star.speed * 1.3 + star.phase * 1.7);
      const s = star.baseScale * pulse;
      star.transform.setWorldScale(new vec3(s, s, 1));
      star.pass.baseColor = new vec4(
        star.tint[0],
        star.tint[1],
        star.tint[2],
        Math.max(0.08, alpha)
      );
      // slow dreamy drift around the anchor height
      const pos = star.transform.getWorldPosition();
      pos.y = star.baseY + 2.5 * Math.sin(t * 0.35 + star.phase);
      star.transform.setWorldPosition(pos);
    }
  }
}
