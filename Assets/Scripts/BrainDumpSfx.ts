/**
 * BrainDumpSfx — the lens's tiny sound board (Stage 6 art pass).
 *
 * Lives once on the BrainDumpSfx SceneObject; the four tracks are @input-
 * wired from the Asset Library packs (UI SFX Pack + Glitter SFX Pack):
 *   click    — every UI button press (bubble_high — light bubbly pop)
 *   creature — tapping an alebrije to open its idea (tap_jump — playful boing)
 *   hatch    — a creature spawning (bubble_low — soft deep pop, kept quiet)
 *   achieve  — completing an idea into the bucketlist (glitter_long_1)
 *
 * Each sound gets its own AudioComponent, so overlapping triggers only
 * restart that one sound. Callers use the static `Sfx` facade, which
 * silently no-ops until this component awakes (or if a track is unset) —
 * no null checks at call sites.
 */

type SfxKey = "click" | "creature" | "hatch" | "achieve";

@component
export class BrainDumpSfx extends BaseScriptComponent {
  @input
  clickTrack: AudioTrackAsset;
  @input
  creatureTrack: AudioTrackAsset;
  @input
  hatchTrack: AudioTrackAsset;
  @input
  achieveTrack: AudioTrackAsset;

  private static instance: BrainDumpSfx | null = null;
  private players: { [key: string]: AudioComponent } = {};

  onAwake(): void {
    BrainDumpSfx.instance = this;
    this.register("click", this.clickTrack, 0.55);
    this.register("creature", this.creatureTrack, 0.6);
    this.register("hatch", this.hatchTrack, 0.45);
    this.register("achieve", this.achieveTrack, 0.75);
  }

  private register(key: SfxKey, track: AudioTrackAsset, volume: number): void {
    if (!track) {
      return; // unset input — that sound just stays silent
    }
    const audio = this.getSceneObject().createComponent(
      "Component.AudioComponent"
    ) as AudioComponent;
    audio.audioTrack = track;
    audio.volume = volume;
    this.players[key] = audio;
  }

  static play(key: SfxKey): void {
    const inst = BrainDumpSfx.instance;
    if (inst === null) {
      return;
    }
    const audio = inst.players[key];
    if (audio !== undefined) {
      audio.play(1);
    }
  }
}

/** Call-site facade: Sfx.click(), Sfx.creature(), Sfx.hatch(), Sfx.achieve(). */
export const Sfx = {
  click: (): void => BrainDumpSfx.play("click"),
  creature: (): void => BrainDumpSfx.play("creature"),
  hatch: (): void => BrainDumpSfx.play("hatch"),
  achieve: (): void => BrainDumpSfx.play("achieve"),
};
