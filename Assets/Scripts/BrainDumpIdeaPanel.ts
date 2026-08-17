/**
 * BrainDumpIdeaPanel — the shared idea-summary panel (one open at a time).
 *
 * Built ON DEMAND at runtime (runtime-created UIKit components initialize at
 * the deferred OnStart, after the building scope exits — avoids the
 * disabled-before-OnStart trap) the first time a creature is pinched;
 * subsequent pinches move/refill the same panel. Shows the idea title
 * (Headline2 — big), full summary (Body, wrap) and a "category · animal"
 * caption.
 *
 * Bucketlist restyle: the action affordances are ICON-ONLY round buttons —
 * an X close pinned at the panel's TOP-RIGHT corner (absolute child, not a
 * flex row member), and a bottom row with COMPLETE (check icon → the note
 * moves to the persisted "achieved" list) and DELETE (trash icon). No text
 * labels on any of them.
 *
 * Round buttons: UIKit RoundButton is deprecated ("use Button.ts instead
 * and select your specified shape" — RoundButton.ts:5). Runtime-created
 * Buttons resolve their shape at initialize() (deferred OnStart), so we set
 * the circle by writing RoundedRectangleVisual.cornerRadius (public —
 * RoundedRectangleVisual.ts:486; same move RoundButton itself makes) via
 * the public onInitialized ReplayEvent + public `visual` getter
 * (VisualElement.ts:134). Both possible visual classes expose cornerRadius
 * (Button.ts:166/172), so the structural cast is safe under any theme.
 *
 * Positioned near the pinched creature, offset toward the user, and
 * yaw-billboarded (the owner drives updateBillboard from its UpdateEvent).
 *
 * Plain class (not a @component): BrainDumpBestiary owns the lifecycle and
 * the per-show callbacks (Close hides; Complete achieves; Delete removes).
 */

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
import { BrainDumpResult } from "./BrainDumpParser";
import { Sfx } from "./BrainDumpSfx";

const ICON_CLOSE = requireAsset("../Icons/close.png") as Texture;
const ICON_CHECK = requireAsset("../Icons/check.png") as Texture;
const ICON_DELETE = requireAsset("../Icons/delete.png") as Texture;
/** Display font for the idea title (user's brand font). */
const TITLE_FONT = requireAsset("../Fonts/Butflow.ttf") as Font;

// ── Typography (shared type scale + the panel's big title role) ─────────────
type TextRole = "Headline2" | "Subheadline" | "Button" | "Body" | "Caption";
const TYPE_SCALE: Record<TextRole, { size: number; weight: number }> = {
  Headline2: { size: 48, weight: 700 },
  Subheadline: { size: 41, weight: 700 },
  Button: { size: 39, weight: 500 },
  Body: { size: 39, weight: 500 },
  Caption: { size: 38, weight: 500 },
};

/** Readability boost — the idea text is the thing users actually read.
 *  Editable in the Inspector via BrainDumpBestiary's "Idea Panel Font Scale". */
let FONT_SIZE_SCALE = 1.35;

/** Inspector hook (BrainDumpBestiary @input) — call before the first show. */
export function setIdeaPanelFontScale(scale: number): void {
  if (scale > 0) {
    FONT_SIZE_SCALE = scale;
  }
}

const LAYOUT_Z_LIFT = 0.02;

// Geometry (cm at the reference 110 cm focal plane).
const PANEL_W = 26;
const PANEL_H = 18;
const PANEL_PAD = 1.2;
/** Icon-only round action buttons (check / trash) — diameter, cm. */
const ACTION_BUTTON_D = 3.0;
/** X close button — diameter, cm (small round button at the top-right). */
const CLOSE_BUTTON_D = 2.6;
/** How far the panel sits from the creature, toward the user (cm). */
const OFFSET_TOWARD_USER_CM = 22;
/** Panel center height above the creature's root (cm). */
const LIFT_CM = 14;
/**
 * The panel opens ABOVE the pinched creature, but its root is uniformly
 * scaled by (distance / REFERENCE_DISTANCE_CM) — a far creature's panel
 * grows to keep the SAME apparent size and readability as a near one.
 */
const REFERENCE_DISTANCE_CM = 110;

const COLOR_PRIMARY = new vec4(1, 1, 1, 1);
const COLOR_ACCENT = new vec4(0.45, 0.9, 0.55, 1);

export interface IdeaPanelCallbacks {
  onClose: () => void;
  onDelete: () => void;
  /** Bucketlist: the idea is done — move it to the achieved list. */
  onComplete: () => void;
}

export class BrainDumpIdeaPanel {
  private host: SceneObject;
  private root: SceneObject | null = null;
  private titleText!: Text;
  private bodyText!: Text;
  private captionText!: Text;
  private callbacks: IdeaPanelCallbacks | null = null;

  constructor(host: SceneObject) {
    this.host = host;
  }

  get isVisible(): boolean {
    return this.root !== null && this.root.enabled;
  }

  /**
   * Show (or move + refill) the panel for a pinched creature's note.
   * Opens ABOVE the creature (offset toward the user), yaw-billboarded to
   * face the user, and distance-scaled so the apparent size — and therefore
   * readability — is identical for near and far creatures.
   */
  showFor(
    note: BrainDumpResult,
    animal: string,
    anchorWorldPos: vec3,
    camWorldPos: vec3,
    callbacks: IdeaPanelCallbacks
  ): void {
    if (this.root === null) {
      this.build();
    }
    this.callbacks = callbacks;
    this.titleText.text = note.title;
    this.bodyText.text = note.summary.length > 0 ? note.summary : note.title;
    this.captionText.text = note.category + " · " + animal;

    // Above the creature, nudged toward the user (flat).
    const toCam = camWorldPos.sub(anchorWorldPos);
    toCam.y = 0;
    const dir = toCam.length > 0.001 ? toCam.normalize() : new vec3(0, 0, 1);
    const pos = anchorWorldPos.add(dir.uniformScale(OFFSET_TOWARD_USER_CM));
    pos.y = anchorWorldPos.y + LIFT_CM;
    const t = this.root!.getTransform();
    t.setWorldPosition(pos);

    // Constant apparent size: scale the whole panel with distance.
    const distanceCm = camWorldPos.distance(pos);
    const s = Math.max(0.6, distanceCm / REFERENCE_DISTANCE_CM);
    t.setLocalScale(new vec3(s, s, s));

    this.applyRole(this.titleText, "Headline2");
    this.applyRole(this.bodyText, "Body");
    this.applyRole(this.captionText, "Caption");

    this.root!.enabled = true;
    this.updateBillboard(camWorldPos);
  }

  /** True if `so` lives inside the panel's hierarchy (outside-pinch check). */
  containsSceneObject(so: SceneObject): boolean {
    if (this.root === null) {
      return false;
    }
    let cur: SceneObject | null = so;
    while (cur !== null && !isNull(cur)) {
      if (cur.isSame(this.root)) {
        return true;
      }
      cur = cur.hasParent() ? cur.getParent() : null;
    }
    return false;
  }

  hide(): void {
    if (this.root) {
      this.root.enabled = false;
    }
    this.callbacks = null;
  }

  /** Yaw-billboard toward the camera (owner calls per frame while visible). */
  updateBillboard(camWorldPos: vec3): void {
    if (!this.isVisible) {
      return;
    }
    const t = this.root!.getTransform();
    const p = t.getWorldPosition();
    const yaw = Math.atan2(camWorldPos.x - p.x, camWorldPos.z - p.z);
    t.setWorldRotation(quat.fromEulerAngles(0, yaw, 0));
  }

  private applyRole(t: Text, role: TextRole): void {
    t.size = TYPE_SCALE[role].size * FONT_SIZE_SCALE;
    (t as Text & { weight?: number }).weight = TYPE_SCALE[role].weight;
  }

  // ------------------------------------------------------------------ build

  private build(): void {
    const root = global.scene.createSceneObject("IdeaPanel");
    root.setParent(this.host);
    root.createComponent("Component.Canvas"); // Hierarchy sort = render order
    this.root = root;

    // BackPlate FIRST so the hierarchy DFS paints it behind the content.
    const plate = root.createComponent(BackPlate.getTypeName()) as BackPlate;
    plate.size = new vec2(PANEL_W, PANEL_H);

    const content = global.scene.createSceneObject("Content");
    content.setParent(root);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = PANEL_W;
    col.height = PANEL_H;
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.5;
    col.paddingTop = PANEL_PAD;
    col.paddingBottom = PANEL_PAD;
    col.paddingLeft = PANEL_PAD;
    col.paddingRight = PANEL_PAD;

    const items: FlexItem[] = [];
    const title = this.addRow(content, 3.0); // taller row — Headline2 title
    this.titleText = title.text;
    this.titleText.font = TITLE_FONT; // Butflow — the brand display font
    items.push(title.item);

    const body = this.addRow(content, 7.6);
    this.bodyText = body.text;
    this.bodyText.horizontalOverflow = HorizontalOverflow.Wrap;
    this.bodyText.verticalOverflow = VerticalOverflow.Overflow;
    items.push(body.item);

    const caption = this.addRow(content, 1.6);
    this.captionText = caption.text;
    this.captionText.textFill.color = COLOR_ACCENT;
    items.push(caption.item);

    items.push(this.addActions(content));
    col.addItems(items); // mandatory — lazily-built content never auto-registers

    // X close at the panel's TOP-RIGHT corner — absolute child of the root
    // (NOT a flex member), z-lifted past the content plane. Added last so
    // the hierarchy DFS paints it on top.
    this.addCloseButton(root);
  }

  /** Column row: raw Text + FlexItem, alignSelf=Stretch (detail-card pattern). */
  private addRow(
    parent: SceneObject,
    h: number
  ): { text: Text; item: FlexItem } {
    const so = global.scene.createSceneObject("Row");
    so.setParent(parent);
    const t = so.createComponent("Component.Text") as Text;
    t.text = "";
    t.depthTest = true;
    t.textFill.color = COLOR_PRIMARY;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center; // never Top for multi-line
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = h;
    return { text: t, item: item };
  }

  /** Footer: COMPLETE (check) + DELETE (trash) — icon-only round buttons. */
  private addActions(parent: SceneObject): FlexItem {
    const rowSO = global.scene.createSceneObject("Actions");
    rowSO.setParent(parent);
    const rowItem = rowSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    rowItem.alignSelf = FlexAlignSelf.Stretch;
    rowItem.overrideHeight = ACTION_BUTTON_D + 0.4;

    const row = rowSO.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false; // we addItems manually
    row.width = PANEL_W - PANEL_PAD * 2;
    row.height = ACTION_BUTTON_D + 0.4;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Center;
    row.columnGap = 3.0;

    const items: FlexItem[] = [];
    items.push(
      this.addIconButton(rowSO, "Complete", ICON_CHECK, ACTION_BUTTON_D, () => {
        const cb = this.callbacks;
        this.hide();
        if (cb) {
          cb.onComplete();
        }
      })
    );
    items.push(
      this.addIconButton(rowSO, "Delete", ICON_DELETE, ACTION_BUTTON_D, () => {
        const cb = this.callbacks;
        this.hide();
        if (cb) {
          cb.onDelete();
        }
      })
    );
    row.addItems(items);
    return rowItem;
  }

  /** X close pinned at the top-right corner of the plate. */
  private addCloseButton(root: SceneObject): void {
    const inset = CLOSE_BUTTON_D / 2 + 0.6;
    const so = global.scene.createSceneObject("Close");
    so.setParent(root);
    so.getTransform().setLocalPosition(
      new vec3(PANEL_W / 2 - inset, PANEL_H / 2 - inset, 0.7)
    );
    this.makeIconButton(so, ICON_CLOSE, CLOSE_BUTTON_D, () => {
      const cb = this.callbacks;
      this.hide();
      if (cb) {
        cb.onClose();
      }
    });
  }

  /** Flex-row wrapper around makeIconButton (returns the FlexItem). */
  private addIconButton(
    parent: SceneObject,
    name: string,
    icon: Texture,
    diameter: number,
    onClick: () => void
  ): FlexItem {
    const so = global.scene.createSceneObject(name);
    so.setParent(parent);
    so.getTransform().setLocalPosition(new vec3(0, 0, LAYOUT_Z_LIFT));
    this.makeIconButton(so, icon, diameter, onClick);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.overrideWidth = diameter;
    item.overrideHeight = diameter;
    return item;
  }

  /** Icon-only ROUND Button (no text label — see header for the recipe).
   *  setVariant BEFORE the deferred initialize(): shape "Round" makes every
   *  size write (including flex-layout re-sizing) derive cornerRadius d/2
   *  (Button.ts:356) — a one-shot post-init cornerRadius write gets undone
   *  the next time a layout re-applies size. Theme/style pinned to the
   *  resolved defaults (SnapOS2 / PrimaryNeutral) so the look is unchanged. */
  private makeIconButton(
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
    ec.leadingIconSize = 1.5;
    btn.onTriggerUp.add(() => {
      Sfx.click();
      onClick();
    });
    return btn;
  }
}
