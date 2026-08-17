/**
 * BrainDumpOnboarding — intro moment + one-time contextual hints.
 *
 * Lives on the BrainDumpButton root (same object as BrainDumpButtonUI) so
 * every card it builds rides the lazy follower with the rest of the UI.
 *
 * INTRO: the 2D logo splash is handled by BrainDumpSplash (camera-locked
 * HUD image, 2 s hold then a fast fade). This component owns only the
 * one-time text hints — the welcome card shows on first launch.
 *
 * HINTS (each shown once, persisted via Bestiary hasSeenHint/markHintSeen —
 * schema v3 hintsSeen):
 *   welcome    intro card (above)
 *   confirm    first summary → "Pick a category — or tap ✓"
 *   creature   first committed note → "Pinch your creature… drag it anywhere"
 *   categories first categories-mode open → "Tap a species to filter"
 * Cards never block interaction (no colliders beyond the BackPlate's own),
 * one at a time, auto-dismissed by the relevant action or a timeout.
 */

import { BackPlate } from "SpectaclesUIKit.lspkg/Scripts/BackPlate";
import { FlexItem } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexLayout } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import {
  FlexAlign,
  FlexAlignSelf,
  FlexDirection,
  FlexJustify,
} from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { BrainDumpBestiary } from "./BrainDumpBestiary";
import {
  BrainDumpCaptureController,
  CaptureState,
} from "./BrainDumpCaptureController";
import { BrainDumpResult } from "./BrainDumpParser";

// ── Typography (shared convention) ─────────────────────────────────────────
// Editable in the Inspector via this component's "Font Scale" input.
let FONT_SIZE_SCALE = 1.25;
type TextRole = "Headline2" | "Subheadline" | "Body" | "Caption";
const TYPE_SCALE: Record<TextRole, { size: number; weight: number }> = {
  Headline2: { size: 48, weight: 700 },
  Subheadline: { size: 41, weight: 700 },
  Body: { size: 39, weight: 500 },
  Caption: { size: 38, weight: 500 },
};
function roleSize(role: TextRole, distanceCm: number = 110): number {
  return TYPE_SCALE[role].size * FONT_SIZE_SCALE * (distanceCm / 110);
}
function applyTextRole(t: Text, role: TextRole, distanceCm: number = 110): void {
  t.size = roleSize(role, distanceCm);
  (t as Text & { weight?: number }).weight = TYPE_SCALE[role].weight;
}

const COLOR_PRIMARY = new vec4(1, 1, 1, 1);
const COLOR_DIM = new vec4(1, 1, 1, 0.7);
const COLOR_ACCENT = new vec4(0.45, 0.9, 0.55, 1);

const WELCOME_TIMEOUT_S = 14;
const HINT_TIMEOUT_S = 8;

@component
export class BrainDumpOnboarding extends BaseScriptComponent {
  @input controller!: BrainDumpCaptureController;
  @input bestiary!: BrainDumpBestiary;
  /** Multiplier on every text size in the onboarding hint cards. */
  @input fontScale: number = 1.25;

  private card: SceneObject | null = null;
  private cardHint = "";
  private timeoutEvent: DelayedCallbackEvent | null = null;

  onAwake(): void {
    if (this.fontScale > 0) {
      FONT_SIZE_SCALE = this.fontScale;
    }
    const timeout = this.createEvent(
      "DelayedCallbackEvent"
    ) as DelayedCallbackEvent;
    timeout.bind(() => this.dismissCard());
    this.timeoutEvent = timeout;

    this.createEvent("OnStartEvent").bind(() => {
      this.controller.onStateChanged.add((state: CaptureState) => {
        if (state === "capturing" && this.cardHint === "welcome") {
          this.dismissCard(); // they did the thing — welcome served its job
        }
      });
      this.controller.onResult.add(() => this.onFirstSummary());
      this.controller.onNoteCommitted.add((r: BrainDumpResult) =>
        this.onFirstCommit(r)
      );
      // Give restore + pair-code load a beat, then greet.
      const introDelay = this.createEvent(
        "DelayedCallbackEvent"
      ) as DelayedCallbackEvent;
      introDelay.bind(() => this.maybeShowWelcome());
      introDelay.reset(1.2);
    });
  }

  // ---------------------------------------------------------------- intro

  private maybeShowWelcome(): void {
    if (this.bestiary.hasSeenHint("welcome")) {
      return; // returning user
    }
    print("[Onboarding] welcome card shown");
    this.showCard(
      "welcome",
      "Welcome to Tiny Thoughts",
      "Speak your ideas — they become creatures.\nTap the 💡 to capture your first one.",
      new vec3(0, 9, 2), // ABOVE the buttons — never in front of them
      24,
      WELCOME_TIMEOUT_S
    );
  }

  // ---------------------------------------------------------------- hints

  private onFirstSummary(): void {
    if (this.bestiary.hasSeenHint("confirm")) {
      return;
    }
    this.showCard(
      "confirm",
      "",
      "Pick where this idea lives —\nor tap ✓ to accept the suggestion.",
      new vec3(0, -20, 2),
      22,
      HINT_TIMEOUT_S * 2
    );
  }

  private onFirstCommit(_result: BrainDumpResult): void {
    if (this.cardHint === "confirm") {
      this.dismissCard();
    }
    if (this.bestiary.hasSeenHint("creature")) {
      return;
    }
    // Small delay so the hatch pop gets its moment first.
    const later = this.createEvent(
      "DelayedCallbackEvent"
    ) as DelayedCallbackEvent;
    later.bind(() =>
      this.showCard(
        "creature",
        "",
        "Pinch your creature to read the idea.\nDrag it anywhere you like.",
        new vec3(0, 9, 2), // above the buttons, same slot as the welcome card
        22,
        HINT_TIMEOUT_S
      )
    );
    later.reset(1.2);
  }

  /** Called by BrainDumpButtonUI when categories mode opens. */
  notifyCategoriesOpened(): void {
    if (this.bestiary.hasSeenHint("categories")) {
      return;
    }
    this.showCard(
      "categories",
      "",
      "Tap a species to see only those ideas.",
      new vec3(0, 15, 2),
      20,
      HINT_TIMEOUT_S
    );
  }

  // ---------------------------------------------------------------- cards

  private showCard(
    hint: string,
    title: string,
    body: string,
    localPos: vec3,
    width: number,
    timeoutS: number
  ): void {
    this.dismissCard();
    this.cardHint = hint;

    const bodyLines = body.split("\n").length;
    const titleH = title.length > 0 ? 2.4 : 0;
    const height = 1.6 + titleH + bodyLines * 2.0 + 0.6;

    const card = global.scene.createSceneObject("OnboardingCard-" + hint);
    card.setParent(this.getSceneObject());
    card.getTransform().setLocalPosition(localPos);
    this.card = card;

    const plate = card.createComponent(BackPlate.getTypeName()) as BackPlate;
    plate.size = new vec2(width, height);

    const content = global.scene.createSceneObject("Content");
    content.setParent(card);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = width;
    col.height = height;
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Center;
    col.rowGap = 0.3;
    col.paddingTop = 0.8;
    col.paddingBottom = 0.8;
    col.paddingLeft = 1.0;
    col.paddingRight = 1.0;

    const items: FlexItem[] = [];
    if (title.length > 0) {
      items.push(this.addRow(content, title, "Subheadline", COLOR_ACCENT, 2.4, false));
    }
    items.push(
      this.addRow(content, body, "Caption", title.length > 0 ? COLOR_DIM : COLOR_PRIMARY, bodyLines * 2.0, true)
    );
    col.addItems(items); // mandatory — lazily-built content never auto-registers

    if (this.timeoutEvent !== null) {
      this.timeoutEvent.reset(timeoutS);
    }
  }

  private addRow(
    parent: SceneObject,
    text: string,
    role: TextRole,
    color: vec4,
    h: number,
    wrap: boolean
  ): FlexItem {
    const so = global.scene.createSceneObject("Row");
    so.setParent(parent);
    const t = so.createComponent("Component.Text") as Text;
    t.text = text;
    t.depthTest = true;
    applyTextRole(t, role);
    t.textFill.color = color;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = wrap ? HorizontalOverflow.Wrap : HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = h;
    return item;
  }

  private dismissCard(): void {
    if (this.card !== null) {
      this.card.destroy();
      this.card = null;
    }
    if (this.cardHint.length > 0) {
      this.bestiary.markHintSeen(this.cardHint);
      this.cardHint = "";
    }
  }

}
