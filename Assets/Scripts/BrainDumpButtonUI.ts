/**
 * BrainDumpButtonUI — capture button + live feedback panel (SpectaclesUIKit).
 *
 * Button: pressing calls BrainDumpCaptureController.toggle(); its label +
 * color mirror the capture state via onStateChanged (pinch captures update
 * it too).
 *
 * Panel (above the button): live transcript while capturing, "Summarizing…"
 * while the AI runs, then the parsed note (title / summary / category).
 * The panel stays enabled the whole time (avoids the UIKit disabled-before-
 * OnStart init trap); idle shows a dim hint instead.
 *
 * Composition per /specs-build-ui: Canvas at root (Hierarchy sort), UIKit
 * Button + width-budgeted raw Text label (+0.08 Z lift), BackPlate panel
 * with a FlexLayout column of stretch rows (detail-card pattern).
 *
 * RESET button (Stage 3.2): a small round icon button that RIDES THE LEFT
 * PALM while the left hand is tracked (per-frame anchor at
 * TrackedHand.getPalmCenter() + a thumbward offset so it sits NEXT TO the
 * system palm button, yaw-billboarded — SIK has no public hand-attachment
 * utility, so per-frame anchoring is the sanctioned approach, verified
 * against SIK source). HAND-ONLY (user feedback): when the left hand is
 * NOT tracked the button is hidden entirely — no panel slot. In the editor
 * preview, drive a left-hand puppet gesture to summon it. Pressing opens a
 * front-center confirmation dialog
 * ("Are you sure you want to reset everything?", check = confirm, X =
 * cancel; one dialog at a time). Confirming closes categories mode if open
 * and calls Bestiary.resetAll() — the full wipe.
 */

import { HandInputData } from "SpectaclesInteractionKit.lspkg/Providers/HandInputData/HandInputData";
import type { BaseHand } from "SpectaclesInteractionKit.lspkg/Providers/HandInputData/BaseHand";
import WorldCameraFinderProvider from "SpectaclesInteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import { BackPlate } from "SpectaclesUIKit.lspkg/Scripts/BackPlate";
import { Button } from "SpectaclesUIKit.lspkg/Scripts/Components/Button/Button";
import { ElementContent } from "SpectaclesUIKit.lspkg/Scripts/Components/Content/ElementContent";
import { FlexItem } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexLayout } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import {
  FlexAlign,
  FlexAlignSelf,
  FlexDirection,
  FlexJustify,
} from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { BrainDumpBestiary } from "./BrainDumpBestiary";
import { Sfx } from "./BrainDumpSfx";
import {
  BrainDumpCaptureController,
  CaptureState,
} from "./BrainDumpCaptureController";
import { BrainDumpCategoryUI } from "./BrainDumpCategoryUI";
import { BrainDumpOnboarding } from "./BrainDumpOnboarding";
import { BrainDumpFollower } from "./BrainDumpFollower";
import { BrainDumpResult } from "./BrainDumpParser";

// ── Icons (reset button + confirmation dialog affordances) ─────────────────
/** Display font for the captured idea's title (user's brand font). */
const TITLE_FONT = requireAsset("../Fonts/Butflow.ttf") as Font;
const ICON_RESET = requireAsset("../Icons/restart_alt.png") as Texture;
const ICON_IDEA = requireAsset("../Icons/lightbulb.png") as Texture;
const ICON_LIST = requireAsset("../Icons/format_list_bulleted.png") as Texture;
const ICON_MIC = requireAsset("../Icons/mic.png") as Texture;
const ICON_WEB = requireAsset("../Icons/language.png") as Texture;
const ICON_SPIN = requireAsset("../Icons/progress_activity.png") as Texture;
const ICON_CHECK = requireAsset("../Icons/check.png") as Texture;
const ICON_CLOSE = requireAsset("../Icons/close.png") as Texture;

// ── Typography: single source of truth for text size + weight ──────────────
// Editable in the Inspector via this component's "Font Scale" input.
let FONT_SIZE_SCALE = 1.25;

type TextRole = "Subheadline" | "Button" | "Body" | "Caption";

const TYPE_SCALE: Record<TextRole, { size: number; weight: number }> = {
  Subheadline: { size: 41, weight: 700 }, // Bold
  Button: { size: 39, weight: 500 }, // Medium
  Body: { size: 39, weight: 500 }, // Medium
  Caption: { size: 38, weight: 500 }, // Medium — floor at 110 cm
};

function roleSize(role: TextRole, distanceCm: number = 110): number {
  return TYPE_SCALE[role].size * FONT_SIZE_SCALE * (distanceCm / 110);
}

function applyTextRole(t: Text, role: TextRole, distanceCm: number = 110): void {
  t.size = roleSize(role, distanceCm);
  (t as Text & { weight?: number }).weight = TYPE_SCALE[role].weight;
}

// Label drawn ON the button face gets lifted forward so its glyphs aren't
// occluded by the face (CONTENT_Z_OFFSET — see specs-build-ui gotchas).
const BUTTON_LABEL_Z = 0.08;

// Icon-only round bubbles (user request: no words, cute UIKit round shape).
const MAIN_BUTTON_D = 5.2;
const MAIN_BUTTON_GAP = 1.6;
const CAPTURE_X = -(MAIN_BUTTON_D + MAIN_BUTTON_GAP) / 2;
const CAT_BUTTON_X = (MAIN_BUTTON_D + MAIN_BUTTON_GAP) / 2;
// Legacy width kept for the label helper used by dialogs.
const BUTTON_W = 12;

// Lazy head-follow (user request: the two buttons drift after you).
const FOLLOW_OFFSET = new vec3(0, -12, 110); // lateral, vertical, forward (cm)
const FOLLOW_SMOOTHING = 1.6; // 1/s — deliberately lazy

// Feedback panel geometry (cm, at the 110 cm focal plane).
const PANEL_W = 26;
const PANEL_H = 10;
const PANEL_PAD = 1.2;
const PANEL_Y = 16; // above the button (local) — clears the centered category list

// Reset button (hand-anchored; HIDDEN while the left hand is untracked).
const RESET_BUTTON_D = 2.6;
/** Palm-center → thumb-side offset (cm) so the button sits NEXT TO the
 *  system palm button area instead of on top of it. */
const RESET_PALM_OFFSET_CM = 6;
/** Web button rides the same palm anchor, lifted above the reset button. */
const WEB_PALM_LIFT_CM = 5;

// Web info panel (front-center) — the pairing instructions + code.
const WEB_URL = "tt.raccoonies.studio";
const WEB_PANEL_W = 24;
const WEB_PANEL_H = 13;

// Reset confirmation dialog (front-center, over the feedback panel).
const DIALOG_W = 20;
const DIALOG_H = 9;
const DIALOG_PAD = 1.2;
const DIALOG_Z = 2.5; // toward the user — Canvas paints it last anyway
/** Confirm / cancel round icon buttons — diameter, cm. */
const DIALOG_ACTION_D = 3.0;

// Additive display: white = boldest; accents stay bright.
const COLOR_IDLE = new vec4(1, 1, 1, 1);
const COLOR_CAPTURING = new vec4(0.45, 0.9, 0.55, 1); // green — recording
const COLOR_PROCESSING = new vec4(1, 1, 1, 0.6); // dimmed — busy
const COLOR_PRIMARY = new vec4(1, 1, 1, 1);
const COLOR_DIM = new vec4(1, 1, 1, 0.55);
const COLOR_ACCENT = new vec4(0.45, 0.9, 0.55, 1);
const COLOR_ALERT = new vec4(0.9, 0.45, 0.45, 1);

const LABELS: Record<CaptureState, string> = {
  idle: "Capture idea",
  capturing: "Stop capture",
  processing: "Thinking…",
};

@component
export class BrainDumpButtonUI extends BaseScriptComponent {
  @input controller!: BrainDumpCaptureController;
  @input categoryUI!: BrainDumpCategoryUI;
  @input bestiary!: BrainDumpBestiary;
  /** Multiplier on every text size in the capture feedback + web panels. */
  @input fontScale: number = 1.4;

  private captureIconEC!: ElementContent;
  private titleText!: Text;
  private bodyText!: Text;
  private captionText!: Text;

  // Categories mode (Stage 3.0): capture UI hidden, category list shown.
  private panelSO!: SceneObject;
  private captureButtonSO!: SceneObject;
  private categoriesBtn!: Button;
  private categoriesBtnSO!: SceneObject;
  private inCategoriesMode = false;

  /** Feedback panel auto-hide: hidden while idle with nothing to say. */
  private panelInitHidden = false;
  private failureHideEvent: DelayedCallbackEvent | null = null;

  // Reset button + confirmation dialog (Stage 3.2).
  private resetButtonSO!: SceneObject;
  private resetBtn!: Button;
  private leftHand: BaseHand | null = null;
  private camera: WorldCameraFinderProvider | null = null;
  private confirmDialogSO: SceneObject | null = null;
  private webButtonSO!: SceneObject;
  private webPanelSO: SceneObject | null = null;

  onAwake(): void {
    if (this.fontScale > 0) {
      FONT_SIZE_SCALE = this.fontScale;
    }
    // Canvas at the root — SortingType.Hierarchy (default): hierarchy order
    // IS render order; no renderOrder anywhere in this subtree.
    this.sceneObject.createComponent("Component.Canvas");

    this.buildPanel();
    this.buildButton();
    this.buildCategoriesButton();
    this.buildResetButton();
    this.buildWebButton();

    // Hand provider handles are safe in onAwake (init-order rule: only
    // SIK EVENT subscriptions must wait for OnStartEvent — we only poll
    // isTracked()/getPalmCenter() per frame, no subscriptions).
    this.leftHand = HandInputData.getInstance().getHand("left");
    this.createEvent("UpdateEvent").bind(() => {
      this.updateResetAnchor();
      // First panel hide happens here — after UIKit init (G3-safe).
      if (!this.panelInitHidden) {
        this.panelInitHidden = true;
        this.updatePanelVisibility();
      }
    });
    const hideDelay = this.createEvent(
      "DelayedCallbackEvent"
    ) as DelayedCallbackEvent;
    hideDelay.bind(() => this.updatePanelVisibility());
    this.failureHideEvent = hideDelay;

    // Lazy head-follow for this root (buttons + panel + dialogs ride along).
    const follower = this.sceneObject.createComponent(
      BrainDumpFollower.getTypeName()
    ) as BrainDumpFollower;
    follower.init(FOLLOW_OFFSET, FOLLOW_SMOOTHING);

    // Mirror controller state once both components have started.
    this.createEvent("OnStartEvent").bind(() => {
      this.controller.onStateChanged.add((state: CaptureState) => {
        this.applyState(state);
        this.updateMainButtonsVisibility();
      });
      this.controller.onTranscriptChanged.add((transcript: string) =>
        this.showTranscript(transcript)
      );
      this.controller.onResult.add((result: BrainDumpResult) => {
        this.showResult(result);
        this.updateMainButtonsVisibility();
      });
      this.controller.onNoteCommitted.add((result: BrainDumpResult) => {
        this.showCommitted(result);
        this.updateMainButtonsVisibility();
      });
      this.controller.onFailure.add((message: string) => {
        this.showFailure(message);
        this.updateMainButtonsVisibility();
      });
      // Selection changes in the category list retitle the "✓ File: <cat>"
      // accept label so both commit paths visibly agree.
      this.controller.onPendingChoiceChanged.add(() =>
        this.applyState(this.controller.currentState)
      );
      // The browse list's own X button exits categories mode through the
      // exact same path as the toggle button (capture UI restored, filter
      // cleared, list + Achieved panel destroyed).
      this.categoryUI.onBrowseCloseRequested.add(() =>
        this.closeCategoriesMode()
      );
      this.camera = WorldCameraFinderProvider.getInstance();
      this.applyState("idle");
      this.showHint();
    });
  }


  // ------------------------------------------------------------------ button

  private buildButton(): void {
    const buttonSO = global.scene.createSceneObject("CaptureButton");
    buttonSO.setParent(this.sceneObject);
    this.captureButtonSO = buttonSO;

    buttonSO.getTransform().setLocalPosition(new vec3(CAPTURE_X, 0, 0));
    const btn = buttonSO.createComponent(Button.getTypeName()) as Button;
    // Round accent bubble ("Primary" = the theme's warm accent style;
    // SnapOS-2.0/Styles: Primary | PrimaryNeutral). Set BEFORE deferred init.
    btn.setVariant({ theme: "SnapOS2", shape: "Round", style: "Primary" });
    btn.size = new vec3(MAIN_BUTTON_D, MAIN_BUTTON_D, 1);

    // Icon-only face; the icon SWAPS with capture state (idle bulb →
    // capturing mic → thinking spinner → pending check) since there are no
    // words anymore — the feedback panel narrates the details.
    const ec = buttonSO.createComponent(
      ElementContent.getTypeName()
    ) as ElementContent;
    ec.leadingIcon = ICON_IDEA;
    ec.leadingIconSize = 2.4;
    this.captureIconEC = ec;

    // Element-level trigger event — NOT btn.interactable.onTriggerStart
    // (undefined until the Element initializes).
    btn.onTriggerUp.add(() => {
      Sfx.click();
      this.onButtonPressed();
    });
  }

  /** Categories mode toggle — round icon bubble right of capture. Hidden
   *  while categories mode is open (the panel's own X is the exit). */
  private buildCategoriesButton(): void {
    const so = global.scene.createSceneObject("CategoriesButton");
    so.setParent(this.sceneObject);
    so.getTransform().setLocalPosition(new vec3(CAT_BUTTON_X, 0, 0));
    this.categoriesBtnSO = so;
    this.categoriesBtn = this.makeRoundIconButton(so, ICON_LIST, MAIN_BUTTON_D, () =>
      this.onCategoriesPressed()
    );
  }

  // ------------------------------------------------------------ reset button

  /** Small round RESET button — rides the left palm while tracked (see
   *  updateResetAnchor), parks at the fallback slot otherwise. */
  private buildResetButton(): void {
    const so = global.scene.createSceneObject("ResetButton");
    so.setParent(this.sceneObject);
    // Starts at the panel origin but is repositioned/hidden on the first
    // UpdateEvent (hand-only visibility — see updateResetAnchor).
    this.resetButtonSO = so;
    this.resetBtn = this.makeRoundIconButton(so, ICON_RESET, RESET_BUTTON_D, () =>
      this.onResetPressed()
    );
  }

  /** Web button — rides the left palm ABOVE the reset button (never
   *  overlapping: same thumbward offset, +WEB_PALM_LIFT_CM up). Shows the
   *  pairing panel for the Tiny Thoughts website. */
  private buildWebButton(): void {
    const so = global.scene.createSceneObject("WebButton");
    so.setParent(this.sceneObject);
    this.webButtonSO = so;
    this.makeRoundIconButton(so, ICON_WEB, RESET_BUTTON_D, () =>
      this.onWebPressed()
    );
  }

  /**
   * Hand anchoring (verified against SIK source — TrackedHand.getPalmCenter
   * averages indexKnuckle / pinkyKnuckle / middleToWrist): while the LEFT
   * hand is tracked, the button follows the palm center offset toward the
   * thumb side (pinkyKnuckle → indexKnuckle direction) so it sits NEXT TO
   * the system palm-button area rather than on top of it, yaw-billboarded
   * at the camera. HAND-ONLY (user feedback): when the left hand is not
   * tracked the button is HIDDEN — no panel/fallback slot. The first
   * visibility toggle happens on UpdateEvent, safely after UIKit init
   * (never disabled before OnStart — G3 rule). In the editor preview, drive
   * a left-hand puppet gesture to make it appear.
   */
  private updateResetAnchor(): void {
    const so = this.resetButtonSO;
    const t = so.getTransform();
    const hand = this.leftHand;
    if (hand !== null && hand.isTracked()) {
      const palm = hand.getPalmCenter();
      if (palm !== null) {
        if (!so.enabled) {
          so.enabled = true;
        }
        const thumbward = hand.indexKnuckle.position.sub(
          hand.pinkyKnuckle.position
        );
        const dir =
          thumbward.length > 0.001 ? thumbward.normalize() : vec3.right();
        const pos = palm.add(dir.uniformScale(RESET_PALM_OFFSET_CM));
        t.setWorldPosition(pos);
        const webT = this.webButtonSO.getTransform();
        webT.setWorldPosition(pos.add(new vec3(0, WEB_PALM_LIFT_CM, 0)));
        if (this.camera !== null) {
          const cam = this.camera.getWorldPosition();
          const yaw = Math.atan2(cam.x - pos.x, cam.z - pos.z);
          const rot = quat.fromEulerAngles(0, yaw, 0);
          t.setWorldRotation(rot);
          webT.setWorldRotation(rot);
        }
        if (!this.webButtonSO.enabled) {
          this.webButtonSO.enabled = true;
        }
        return;
      }
    }
    if (so.enabled) {
      so.enabled = false; // hand lost → buttons hide (open panels stay)
    }
    if (this.webButtonSO.enabled) {
      this.webButtonSO.enabled = false;
    }
  }

  /** 🌐 pressed — toggle the web pairing panel (closes the reset dialog:
   *  one front-center panel at a time). */
  private onWebPressed(): void {
    if (this.webPanelSO !== null) {
      this.destroyWebPanel();
      return;
    }
    this.destroyConfirmDialog();
    this.buildWebPanel();
    print("[BrainDump] web panel opened — code " + this.bestiary.getPairCode());
  }

  private destroyWebPanel(): void {
    if (this.webPanelSO !== null) {
      this.webPanelSO.destroy();
      this.webPanelSO = null;
    }
  }

  /** Front-center pairing panel: instructions + the pair code, X to close. */
  private buildWebPanel(): void {
    const panel = global.scene.createSceneObject("WebInfoPanel");
    panel.setParent(this.sceneObject);
    panel.getTransform().setLocalPosition(new vec3(0, PANEL_Y, DIALOG_Z));
    this.webPanelSO = panel;

    const plate = panel.createComponent(BackPlate.getTypeName()) as BackPlate;
    plate.size = new vec2(WEB_PANEL_W, WEB_PANEL_H);

    const content = global.scene.createSceneObject("Content");
    content.setParent(panel);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = WEB_PANEL_W;
    col.height = WEB_PANEL_H;
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.4;
    col.paddingTop = DIALOG_PAD;
    col.paddingBottom = DIALOG_PAD;
    col.paddingLeft = DIALOG_PAD;
    col.paddingRight = DIALOG_PAD;

    const items: FlexItem[] = [];
    items.push(
      this.addWebPanelRow("Tiny Thoughts on the web", "Subheadline", COLOR_PRIMARY, content, 2.2, false)
    );
    items.push(
      this.addWebPanelRow(
        "Go to " + WEB_URL + " and enter your code to add, complete and delete your ideas from any device.",
        "Caption",
        COLOR_DIM,
        content,
        4.6,
        true
      )
    );
    items.push(
      this.addWebPanelRow(this.bestiary.getPairCode(), "Subheadline", COLOR_ACCENT, content, 3.0, false)
    );
    col.addItems(items); // mandatory — lazily-built content never auto-registers

    // X close pinned at the panel's top-right (absolute child, z-lifted).
    const closeSO = global.scene.createSceneObject("WebClose");
    closeSO.setParent(panel);
    closeSO
      .getTransform()
      .setLocalPosition(
        new vec3(WEB_PANEL_W / 2 - 1.7, WEB_PANEL_H / 2 - 1.7, 0.9)
      );
    this.makeRoundIconButton(closeSO, ICON_CLOSE, 2.6, () =>
      this.destroyWebPanel()
    );
  }

  /** Stretch text row for the web panel (same detail-card pattern). */
  private addWebPanelRow(
    text: string,
    role: TextRole,
    color: vec4,
    parent: SceneObject,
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

  /** RESET pressed → confirmation dialog. One dialog at a time; inactive
   *  while a capture is running/processing (same rule as Categories). */
  private onResetPressed(): void {
    if (this.confirmDialogSO !== null) {
      return; // already confirming
    }
    this.destroyWebPanel(); // one front-center panel at a time
    if (this.controller.currentState !== "idle") {
      return;
    }
    this.buildConfirmDialog();
    print("[BrainDump] reset confirmation opened");
  }

  private destroyConfirmDialog(): void {
    if (this.confirmDialogSO !== null) {
      this.confirmDialogSO.destroy();
      this.confirmDialogSO = null;
    }
  }

  private onResetCanceled(): void {
    this.destroyConfirmDialog();
    print("[BrainDump] reset canceled — nothing changed");
  }

  /** Confirm → close categories mode if open (idempotent — restores the
   *  capture UI and clears the filter), then the full bestiary wipe. */
  private onResetConfirmed(): void {
    this.destroyConfirmDialog();
    this.closeCategoriesMode();
    this.bestiary.resetAll();
    this.applyState(this.controller.currentState);
    this.showHint();
    print("[BrainDump] reset confirmed — everything wiped");
  }

  /** Front-center confirmation dialog: BackPlate + wrapped Body question +
   *  check (confirm) / X (cancel) round icon buttons. Built on demand,
   *  destroyed on either answer (runtime-created UIKit components
   *  initialize at the deferred OnStart, after this scope exits). */
  private buildConfirmDialog(): void {
    const panel = global.scene.createSceneObject("ResetConfirmDialog");
    panel.setParent(this.sceneObject);
    panel.getTransform().setLocalPosition(new vec3(0, PANEL_Y, DIALOG_Z));
    this.confirmDialogSO = panel;

    // BackPlate FIRST so the hierarchy DFS paints it behind the content.
    const plate = panel.createComponent(BackPlate.getTypeName()) as BackPlate;
    plate.size = new vec2(DIALOG_W, DIALOG_H);

    const content = global.scene.createSceneObject("Content");
    content.setParent(panel);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = DIALOG_W;
    col.height = DIALOG_H;
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.5;
    col.paddingTop = DIALOG_PAD;
    col.paddingBottom = DIALOG_PAD;
    col.paddingLeft = DIALOG_PAD;
    col.paddingRight = DIALOG_PAD;

    const items: FlexItem[] = [];

    // Question (Body role, wraps over two lines).
    const msgSO = global.scene.createSceneObject("Message");
    msgSO.setParent(content);
    const t = msgSO.createComponent("Component.Text") as Text;
    t.text = "Are you sure you want to reset everything?";
    t.depthTest = true;
    applyTextRole(t, "Body");
    t.textFill.color = COLOR_PRIMARY;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center; // never Top for multi-line
    t.horizontalOverflow = HorizontalOverflow.Wrap;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5);
    const msgItem = msgSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    msgItem.alignSelf = FlexAlignSelf.Stretch;
    msgItem.overrideHeight = DIALOG_H - DIALOG_PAD * 2 - DIALOG_ACTION_D - 0.9;
    items.push(msgItem);

    items.push(this.addDialogActions(content));
    col.addItems(items); // mandatory — lazily-built content never auto-registers
  }

  /** Confirm/cancel row — FlexItem + INNER FlexLayout on the SAME
   *  SceneObject (composite-row rule: bare-FlexItem rows get scale-smeared
   *  by the Layout2D fallback handler). */
  private addDialogActions(parent: SceneObject): FlexItem {
    const rowSO = global.scene.createSceneObject("Actions");
    rowSO.setParent(parent);
    const rowItem = rowSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    rowItem.alignSelf = FlexAlignSelf.Stretch;
    rowItem.overrideHeight = DIALOG_ACTION_D + 0.4;

    const row = rowSO.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false; // we addItems manually
    row.width = DIALOG_W - DIALOG_PAD * 2;
    row.height = DIALOG_ACTION_D + 0.4;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Center;
    row.columnGap = 3.0;

    const makeAction = (
      name: string,
      icon: Texture,
      onClick: () => void
    ): FlexItem => {
      const so = global.scene.createSceneObject(name);
      so.setParent(rowSO);
      so.getTransform().setLocalPosition(new vec3(0, 0, BUTTON_LABEL_Z));
      this.makeRoundIconButton(so, icon, DIALOG_ACTION_D, onClick);
      const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
      item.overrideWidth = DIALOG_ACTION_D;
      item.overrideHeight = DIALOG_ACTION_D;
      return item;
    };

    row.addItems([
      makeAction("Confirm", ICON_CHECK, () => this.onResetConfirmed()),
      makeAction("Cancel", ICON_CLOSE, () => this.onResetCanceled()),
    ]);
    return rowItem;
  }

  /** Icon-only ROUND Button (proven recipe — BrainDumpIdeaPanel): setVariant
   *  shape "Round" BEFORE the deferred initialize() so every size write
   *  keeps cornerRadius = d/2; theme/style pinned to the resolved defaults
   *  (SnapOS2 / PrimaryNeutral), look unchanged. */
  private makeRoundIconButton(
    so: SceneObject,
    icon: Texture,
    diameter: number,
    onClick: () => void
  ): Button {
    const btn = so.createComponent(Button.getTypeName()) as Button;
    btn.setVariant({ theme: "SnapOS2", shape: "Round", style: "PrimaryNeutral" });
    btn.size = new vec3(diameter, diameter, 1);
    const ec = so.createComponent(ElementContent.getTypeName()) as ElementContent;
    ec.leadingIcon = icon;
    ec.leadingIconSize = diameter >= 4 ? 2.4 : 1.5;
    btn.onTriggerUp.add(() => {
      Sfx.click();
      onClick();
    });
    return btn;
  }

  /**
   * Categories MODE toggle. Entering: any pending note is auto-accepted
   * first (same rule as starting a new capture — nothing is ever lost),
   * the capture button + feedback panel hide, capture toggles are blocked
   * (a free-space pinch must not start an invisible recording), and the
   * browsable list appears. Exiting: filter cleared, list destroyed,
   * capture UI back. Inactive while capturing/processing.
   */
  private onCategoriesPressed(): void {
    if (this.inCategoriesMode) {
      this.closeCategoriesMode();
      return;
    }
    if (this.controller.currentState !== "idle") {
      return; // capture in progress — button is inactive anyway
    }
    // Guard (documented choice): a PENDING note is auto-accepted under its
    // current selection before entering categories mode.
    if (this.controller.hasPendingNote) {
      this.controller.confirmPendingCategory();
    }
    this.inCategoriesMode = true;
    this.controller.setCaptureBlocked(true);
    this.captureButtonSO.enabled = false;
    this.panelSO.enabled = false;
    this.categoriesBtnSO.enabled = false; // the panel's X is the only exit
    this.categoryUI.enterBrowseMode();
    // First-time hint (onboarding component lives on this same SceneObject).
    const onboarding = this.getSceneObject().getComponent(
      BrainDumpOnboarding.getTypeName()
    ) as BrainDumpOnboarding | null;
    if (onboarding !== null) {
      onboarding.notifyCategoriesOpened();
    }
    print("[BrainDump] categories mode open");
  }

  /** Exit categories mode — shared by the toggle button AND the browse
   *  list's X button (CategoryUI.onBrowseCloseRequested). Idempotent. */
  closeCategoriesMode(): void {
    if (!this.inCategoriesMode) {
      return;
    }
    this.categoryUI.exitBrowseMode();
    this.controller.setCaptureBlocked(false);
    this.captureButtonSO.enabled = true;
    this.updatePanelVisibility();
    this.categoriesBtnSO.enabled = true;
    this.inCategoriesMode = false;
    this.applyState(this.controller.currentState);
    print("[BrainDump] categories mode closed");
  }

  private onButtonPressed(): void {
    if (this.controller.hasPendingNote) {
      // Button doubles as "accept the recommended category".
      this.controller.confirmPendingCategory();
      return;
    }
    this.controller.toggle("ui button");
  }

  private applyState(state: CaptureState): void {
    // Categories toggle is unusable while a capture is running/processing.
    if (this.categoriesBtn) {
      this.categoriesBtn.inactive = !this.inCategoriesMode && state !== "idle";
    }
    // Reset follows the same rule (onResetPressed also guards on state).
    if (this.resetBtn) {
      this.resetBtn.inactive = state !== "idle";
    }
    // Icon-only button: the icon carries the state (no words).
    if (state === "idle" && this.controller.hasPendingNote) {
      this.captureIconEC.leadingIcon = ICON_CHECK; // accept affordance
      return;
    }
    this.captureIconEC.leadingIcon =
      state === "capturing"
        ? ICON_MIC
        : state === "processing"
          ? ICON_SPIN
          : ICON_IDEA;

    if (state === "capturing") {
      // Fresh session: clear the previous note, show we're listening.
      this.setPanel("", "Listening…", COLOR_DIM, "");
    } else if (state === "processing") {
      // Keep the transcript visible, dimmed, with a status caption.
      this.bodyText.textFill.color = COLOR_DIM;
      this.captionText.text = "Summarizing…";
      this.captionText.textFill.color = COLOR_ACCENT;
    }
    // idle: showResult / showFailure / showHint decide what the panel says.
    if (this.panelInitHidden) {
      this.updatePanelVisibility();
    }
  }

  // ------------------------------------------------------------------- panel

  /** The feedback panel exists only while it has something to say:
   *  capturing / summarizing / pending confirmation (or a brief failure
   *  flash). Idle with nothing pending — and categories mode — hide it
   *  (user request: only the two buttons live on screen). */
  private updatePanelVisibility(): void {
    if (this.inCategoriesMode) {
      this.panelSO.enabled = false;
      return;
    }
    const state = this.controller.currentState;
    const busy =
      state === "capturing" ||
      state === "processing" ||
      this.controller.hasPendingNote;
    this.panelSO.enabled = busy;
  }

  /** While a note awaits its category (confirm chips below the summary),
   *  the two main bubbles hide — the list IS the interface (user request).
   *  Categories mode manages these buttons itself. */
  private updateMainButtonsVisibility(): void {
    if (this.inCategoriesMode) {
      return;
    }
    const hide = this.controller.hasPendingNote;
    this.captureButtonSO.enabled = !hide;
    this.categoriesBtnSO.enabled = !hide;
  }

  private showHint(): void {
    this.setPanel("", "Speak an idea — press Capture", COLOR_DIM, "");
  }

  private showTranscript(transcript: string): void {
    if (transcript.length > 0) {
      this.bodyText.text = transcript;
      this.bodyText.textFill.color = COLOR_PRIMARY;
    }
  }

  private showResult(result: BrainDumpResult): void {
    this.setPanel(
      result.title,
      result.summary,
      COLOR_PRIMARY,
      "→ " + result.category + "?  ✓ to accept · tap a category to change",
      COLOR_ACCENT
    );
    // applyState("idle") fires right after via onStateChanged and picks up
    // the pending label — but state may already be idle, so refresh here too.
    this.applyState(this.controller.currentState);
    this.updatePanelVisibility(); // pending note → panel visible
  }

  private showCommitted(result: BrainDumpResult): void {
    this.setPanel(
      result.title,
      result.summary,
      COLOR_DIM,
      "✓ filed under " + result.category,
      COLOR_ACCENT
    );
    this.applyState(this.controller.currentState);
    this.updatePanelVisibility(); // filed → panel hides, creature IS the feedback
  }

  private showFailure(message: string): void {
    this.setPanel("", message, COLOR_DIM, "✕", COLOR_ALERT);
    // Flash the failure briefly, then fall back to hidden-when-idle.
    this.updatePanelVisibility();
    if (this.failureHideEvent) {
      this.failureHideEvent.reset(2.5);
    }
  }

  private setPanel(
    title: string,
    body: string,
    bodyColor: vec4,
    caption: string,
    captionColor: vec4 = COLOR_DIM
  ): void {
    this.titleText.text = title;
    this.bodyText.text = body;
    this.bodyText.textFill.color = bodyColor;
    this.captionText.text = caption;
    this.captionText.textFill.color = captionColor;
  }

  private buildPanel(): void {
    const panel = global.scene.createSceneObject("FeedbackPanel");
    panel.setParent(this.sceneObject);
    this.panelSO = panel;
    panel.getTransform().setLocalPosition(new vec3(0, PANEL_Y, 0));

    // BackPlate FIRST so the hierarchy DFS paints it behind the content.
    const plate = panel.createComponent(BackPlate.getTypeName()) as BackPlate;
    plate.size = new vec2(PANEL_W, PANEL_H);

    // Content pushed +0.6 in Z — depth-buffer tie-breaker vs the plate face.
    const content = global.scene.createSceneObject("Content");
    content.setParent(panel);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.width = PANEL_W;
    col.height = PANEL_H;
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.4;
    col.paddingTop = PANEL_PAD;
    col.paddingBottom = PANEL_PAD;
    col.paddingLeft = PANEL_PAD;
    col.paddingRight = PANEL_PAD;

    this.titleText = this.addPanelRow(content, "Subheadline", 2.6);
    this.titleText.font = TITLE_FONT; // Butflow — the brand display font
    this.bodyText = this.addPanelRow(content, "Body", 4.6);
    this.bodyText.horizontalOverflow = HorizontalOverflow.Wrap;
    this.bodyText.verticalOverflow = VerticalOverflow.Overflow;
    this.captionText = this.addPanelRow(content, "Caption", 1.4);
  }

  /** Column row: Text + FlexItem, alignSelf=Stretch (detail-card pattern). */
  private addPanelRow(parent: SceneObject, role: TextRole, h: number): Text {
    const so = global.scene.createSceneObject("Row");
    so.setParent(parent);
    const t = so.createComponent("Component.Text") as Text;
    t.text = "";
    t.depthTest = true;
    applyTextRole(t, role);
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center; // never Top for multi-line
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5); // 1×1 placeholder
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch; // span panel width — centers center
    item.overrideHeight = h;
    return t;
  }

  /** Standalone icon (non-interactive EC, own internal material) pinned at
   *  the left edge of a button face — the lively-buttons pass. */
  private addButtonIcon(parent: SceneObject, icon: Texture): void {
    const so = global.scene.createSceneObject("ButtonIcon");
    so.setParent(parent);
    // Left edge inset; +Z so the icon draws in front of the button face.
    const btn = parent.getComponent(Button.getTypeName()) as Button | null;
    const halfW = btn !== null ? btn.size.x / 2 : BUTTON_W / 2;
    so.getTransform().setLocalPosition(new vec3(-halfW + 2.0, 0, BUTTON_LABEL_Z));
    const ec = so.createComponent(ElementContent.getTypeName()) as ElementContent;
    ec.leadingIcon = icon;
    ec.leadingIconSize = 2.1;
    ec.sizeOverride = new vec2(2.4, 2.4);
  }

  /** Raw Text label on a Button face — addButtonLabel pattern (Button role).
   *  xOffset shifts the label (e.g. right of a leading icon). */
  private addButtonLabel(
    parent: SceneObject,
    text: string,
    widthCM: number,
    xOffset: number = 0
  ): Text {
    const so = global.scene.createSceneObject("ButtonLabel");
    so.setParent(parent);
    so.getTransform().setLocalPosition(new vec3(xOffset, 0, BUTTON_LABEL_Z));
    const t = so.createComponent("Component.Text") as Text;
    t.text = text;
    t.depthTest = true;
    applyTextRole(t, "Button");
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-widthCM / 2, widthCM / 2, -1.2, 1.2);
    so.createComponent(FlexItem.getTypeName());
    return t;
  }
}
